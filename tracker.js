// Pure geometry and tracking logic: no DOM, so it can be tested with Node.

// Reads the "Ground plane homography" 3×3 block of each camera, in file order.
function parseCalibration(text) {
  const lines = text.split(/\r?\n/);
  const cameras = [];
  lines.forEach((line, i) => {
    if (!/^#\s*Ground plane homography/i.test(line)) return;
    const h = lines.slice(i + 1, i + 4).join(' ').trim().split(/\s+/).map(Number);
    if (h.length === 9 && h.every(Number.isFinite)) cameras.push(h);
  });
  return cameras;
}

function project(h, x, y) {
  const w = h[6] * x + h[7] * y + h[8];
  return { x: (h[0] * x + h[1] * y + h[2]) / w, y: (h[3] * x + h[4] * y + h[5]) / w, w };
}

function invert3([a, b, c, d, e, f, g, h, i]) {
  const A = e * i - f * h, B = f * g - d * i, C = d * h - e * g;
  const det = a * A + b * B + c * C;
  return [A, c * h - b * i, b * f - c * e, B, a * i - c * g, c * d - a * f, C, b * g - a * h, a * e - b * d]
    .map((v) => v / det);
}

// Bhattacharyya coefficient between two normalised histograms: 1 = identical.
function similarity(a, b) {
  if (!a || !b) return 0.5;
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += Math.sqrt(a[i] * b[i]);
  return Math.min(1, sum);
}

const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

function mixHist(a, b, k) {
  if (!a) return b && Float32Array.from(b);
  if (!b) return a;
  return a.map((v, i) => v * (1 - k) + b[i] * k);
}

// Joins detections from different cameras that stand on the same floor spot.
function fuse(detections, radius) {
  const clusters = [];
  for (const det of [...detections].sort((a, b) => b.score - a.score)) {
    let best = null;
    for (const c of clusters) {
      if (c.members.some((m) => m.cam === det.cam)) continue;
      const d = dist(c, det.ground);
      if (d <= radius && (!best || d < best.d)) best = { c, d };
    }
    if (!best) {
      clusters.push({ x: det.ground.x, y: det.ground.y, weight: det.score, hist: det.hist, members: [det] });
      continue;
    }
    const c = best.c;
    const k = det.score / (c.weight + det.score);
    c.x += (det.ground.x - c.x) * k;
    c.y += (det.ground.y - c.y) * k;
    c.hist = mixHist(c.hist, det.hist, k);
    c.weight += det.score;
    c.members.push(det);
  }
  return clusters;
}

// Weighted mean of the floor points, ignoring cameras that disagree with the median.
function consensus(members) {
  const mid = (key) => members.map((m) => m.ground[key]).sort((a, b) => a - b)[Math.floor(members.length / 2)];
  const centre = { x: mid('x'), y: mid('y') };
  let good = members.filter((m) => dist(m.ground, centre) <= 35);
  if (!good.length) good = members;
  const total = good.reduce((sum, m) => sum + m.score, 0);
  return {
    x: good.reduce((sum, m) => sum + m.ground.x * m.score, 0) / total,
    y: good.reduce((sum, m) => sum + m.ground.y * m.score, 0) / total,
    members: good,
  };
}

// Greedy one-to-one matching, cheapest pairs first.
function assign(pairs) {
  const left = new Set();
  const right = new Set();
  return pairs.sort((a, b) => a.cost - b.cost).filter(({ track, item }) => {
    if (left.has(track) || right.has(item)) return false;
    left.add(track);
    right.add(item);
    return true;
  });
}

// Each camera colours clothes differently, so a track remembers one look per camera.
function resemblance(track, det) {
  if (track.looks[det.cam]) return similarity(track.looks[det.cam], det.hist);
  const others = Object.values(track.looks).map((look) => similarity(look, det.hist));
  return others.length ? Math.max(...others) : 0.5;
}

class Tracker {
  constructor() { this.reset(); }

  reset() {
    this.tracks = [];
    this.nextId = 1;
    this.targetId = null;
  }

  predict(track, t) {
    const lead = Math.min(t - track.lastSeen, 0.6); // do not extrapolate far
    return { x: track.x + track.vx * lead, y: track.y + track.vy * lead };
  }

  update(t, detections, radius = 32) {
    const grounded = detections.filter((d) => d.ground);
    const matched = new Map(this.tracks.map((track) => [track, []]));
    const used = new Set();

    // 1. Every camera votes on its own, so one bad view cannot drag the others along.
    for (const cam of new Set(grounded.map((d) => d.cam))) {
      const pairs = [];
      for (const track of this.tracks) {
        const age = t - track.lastSeen;
        const guess = this.predict(track, t);
        const gate = Math.min(40 + 25 * age, 90);
        for (const item of grounded) {
          if (item.cam !== cam) continue;
          const d = dist(guess, item.ground);
          if (d <= gate) pairs.push({ track, item, cost: d / gate + 1.5 * (1 - resemblance(track, item)) + 0.15 * Math.min(age, 4) });
        }
      }
      for (const { track, item } of assign(pairs)) {
        matched.get(track).push(item);
        used.add(item);
      }
    }

    for (const [track, members] of matched) {
      if (members.length) this.move(track, t, consensus(members));
      else track.members = [];
    }

    // 2. Leftovers seen by two or more cameras are either a lost person or a new one.
    let spare = fuse(grounded.filter((d) => !used.has(d)), radius)
      .filter((c) => c.members.length > 1 && !this.tracks.some((track) => track.members.length && dist(track, c) < 40));

    const lost = this.tracks.filter((track) => t - track.lastSeen > 1 && track.hits >= 5);
    const pairs = [];
    for (const track of lost) {
      for (const item of spare) {
        const look = item.members.reduce((sum, d) => sum + resemblance(track, d), 0) / item.members.length;
        // The longer someone is missing, the farther they may have walked.
        const reach = 60 + 50 * (t - track.lastSeen);
        if (dist(track, item) <= reach && look > 0.65) pairs.push({ track, item, cost: 1 - look + dist(track, item) / 1000 });
      }
    }
    for (const { track, item } of assign(pairs)) {
      Object.assign(track, { x: item.x, y: item.y, vx: 0, vy: 0 });
      this.move(track, t, consensus(item.members));
      spare = spare.filter((c) => c !== item);
    }

    for (const cluster of spare) {
      if (this.tracks.some((track) => dist(track, cluster) < 45 && t - track.lastSeen < 1)) continue;
      const track = { id: this.nextId++, x: cluster.x, y: cluster.y, vx: 0, vy: 0, hits: 0, lastSeen: t, looks: {}, members: [] };
      this.move(track, t, consensus(cluster.members));
      this.tracks.push(track);
    }

    // New tracks must prove themselves; confirmed ones survive short disappearances.
    this.tracks = this.tracks.filter((track) => {
      const age = t - track.lastSeen;
      if (track.hits < 5) return age <= 0.8;
      return age <= (track.id === this.targetId ? 12 : 5);
    });
    return this.tracks;
  }

  move(track, t, seen) {
    const dt = Math.max(t - track.lastSeen, 0.04);
    const fresh = track.hits === 0;
    const x = fresh ? seen.x : track.x + (seen.x - track.x) * 0.7;
    const y = fresh ? seen.y : track.y + (seen.y - track.y) * 0.7;
    if (!fresh) {
      track.vx = 0.5 * track.vx + (0.5 * (x - track.x)) / dt;
      track.vy = 0.5 * track.vy + (0.5 * (y - track.y)) / dt;
    }
    Object.assign(track, { x, y, lastSeen: t, hits: track.hits + 1, members: seen.members });
    // Do not learn a look while someone else stands close enough to hide this person.
    const crowded = this.tracks.some((other) => other !== track && dist(other, track) < 45);
    for (const d of seen.members) {
      if (!track.looks[d.cam]) track.looks[d.cam] = Float32Array.from(d.hist);
      else if (!crowded && seen.members.length > 1) track.looks[d.cam] = mixHist(track.looks[d.cam], d.hist, 0.05);
    }
  }

  get target() { return this.tracks.find((track) => track.id === this.targetId) ?? null; }
}

if (typeof module !== 'undefined') module.exports = { parseCalibration, project, invert3, similarity, fuse, Tracker };
