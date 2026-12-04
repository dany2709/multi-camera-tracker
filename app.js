const $ = (id) => document.getElementById(id);
const W = 360, H = 288; // the calibration is defined in these pixel coordinates
const MAP_MIN = -40, MAP_SPAN = 440; // floor units shown by the map
const COLORS = ['#4e9bff', '#52d68a', '#ffb23f', '#d687ff', '#4fd8e0', '#ff7ab8', '#c4d94e'];
const TARGET = '#ff3b30';

const views = [0, 1, 2, 3].map((i) => $(`cam${i}`));
const frames = views.map(() => Object.assign(document.createElement('canvas'), { width: W, height: H }));
const videos = views.map(() => Object.assign(document.createElement('video'), { muted: true, preload: 'auto', playsInline: true }));

const tracker = new Tracker();
let homographies = null;
let inverses = null;
let detector = null;
let detections = [];
let path = [];
let shown = null; // a saved path drawn on the map
let time = 0;
let duration = 0;
let playing = false;
let busy = Promise.resolve();

const ready = () => !!(detector && window.cv?.Mat && homographies && duration);

function chip(id, text, state) {
  $(id).textContent = text;
  $(id).className = `chip ${state}`;
}
const say = (text, kind = '') => { $('message').textContent = text; $('message').className = `message ${kind}`; };
const color = (id) => (id === tracker.targetId ? TARGET : COLORS[id % COLORS.length]);

/* ---------- libraries ---------- */

async function loadOpenCV() {
  try {
    await new Promise((resolve, reject) => {
      const script = Object.assign(document.createElement('script'), { src: ASSETS.opencv, onload: resolve });
      script.onerror = () => reject(new Error('download failed'));
      document.head.append(script);
    });
    let mod = window.cv;
    if (!mod.Mat) {
      await new Promise((resolve) => {
        if (typeof mod.then === 'function') mod.then((m) => { delete m.then; mod = m; resolve(); });
        else mod.onRuntimeInitialized = resolve;
      });
    }
    window.cv = mod;
    chip('st-cv', 'OpenCV.js: ready', 'ok');
    onReady();
  } catch {
    chip('st-cv', 'OpenCV.js: failed', 'bad');
  }
}

async function loadDetector() {
  try {
    const { FilesetResolver, ObjectDetector } = await import(ASSETS.bundle);
    const fileset = await FilesetResolver.forVisionTasks(ASSETS.wasm);
    const create = (delegate) => ObjectDetector.createFromOptions(fileset, {
      baseOptions: { modelAssetPath: ASSETS.model, delegate },
      runningMode: 'IMAGE', scoreThreshold: 0.2, categoryAllowlist: ['person'], maxResults: 15,
    });
    let delegate = 'GPU';
    try { detector = await create('GPU'); } catch { delegate = 'CPU'; detector = await create('CPU'); }
    chip('st-det', `Person detector: ready (Wasm, ${delegate})`, 'ok');
    onReady();
  } catch (err) {
    console.error(err);
    chip('st-det', 'Person detector: failed', 'bad');
    say('The person detector could not start. Check your connection and reload.', 'bad');
  }
}

/* ---------- files ---------- */

async function useFiles(files, remember) {
  const calibration = files.find((f) => f.name.endsWith('.txt'));
  const clips = files.filter((f) => !f.name.endsWith('.txt')).sort((a, b) => a.name.localeCompare(b.name));
  if (!calibration || clips.length !== 4) return say('Choose exactly four videos and one calibration .txt file.', 'bad');
  const cams = parseCalibration(await calibration.text());
  if (cams.length !== 4) return say('That calibration file does not contain four ground-plane homographies.', 'bad');

  pause();
  try {
    await Promise.all(videos.map((video, i) => new Promise((resolve, reject) => {
      if (video.src) URL.revokeObjectURL(video.src);
      video.onloadeddata = resolve;
      video.onerror = () => reject(new Error(`${clips[i].name} cannot be played; convert it to MP4 (H.264)`));
      video.src = URL.createObjectURL(clips[i]);
      video.load();
    })));
  } catch (err) {
    duration = 0;
    return say(err.message, 'bad');
  }
  homographies = cams;
  inverses = cams.map(invert3);
  duration = Math.min(...videos.map((v) => v.duration));
  $('seek').max = duration.toFixed(1);
  $('forget').hidden = false;
  chip('st-videos', `Videos: ${duration.toFixed(0)} s × 4`, 'ok');

  if (remember) {
    try {
      await DB.forgetFiles();
      await DB.saveFiles([...clips, calibration].map((f) => ({ key: f.name, file: f })));
    } catch {
      say('Videos loaded, but the browser had no room to keep them for the next visit.');
    }
  }
  restart(0);
  onReady();
}

function onReady() {
  for (const id of ['play', 'step', 'seek']) $(id).disabled = !ready();
  if (ready()) {
    say('Ready. Click a person to follow them, or press Play first.', 'ok');
    analyse();
  }
}

const DEMO = ['cam0.mp4', 'cam1.mp4', 'cam2.mp4', 'cam3.mp4', 'calibration-4p.txt'];

// The bundled clip. It has its own cache so it downloads once and also works offline.
async function demoFile(name) {
  const url = `demo/${name}`;
  const cache = await window.caches?.open('demo-footage-1');
  let response = await cache?.match(url);
  if (!response) {
    response = await fetch(url);
    if (!response.ok) throw new Error(`${name}: ${response.status}`);
    await cache?.put(url, response.clone()).catch(() => {}); // no room: still usable online
  }
  return new File([await response.blob()], name);
}

async function loadDemo() {
  say('Loading the demo videos…');
  chip('st-videos', 'Videos: loading demo…', 'wait');
  try {
    const files = await Promise.all(DEMO.map(demoFile));
    await DB.forgetFiles(); // the demo replaces any videos stored earlier
    await useFiles(files, false);
  } catch {
    chip('st-videos', 'Videos: none', 'wait');
    say('The demo videos could not be loaded. Choose your own five files.', 'bad');
  }
}

/* ---------- vision ---------- */

function seekVideo(video, t) {
  if (Math.abs(video.currentTime - t) < 0.001 && video.readyState >= 2) return Promise.resolve();
  return new Promise((resolve) => {
    video.addEventListener('seeked', resolve, { once: true });
    video.currentTime = t;
  });
}

// Clothing colour of the torso and legs, as HSV histograms computed by OpenCV.
function appearance(hsv, box) {
  const parts = [[0.18, 0.32], [0.55, 0.32]]; // [top, height] as fractions of the box
  const out = [];
  for (const [top, height] of parts) {
    const x = Math.max(0, Math.round(box.x + box.w * 0.25));
    const y = Math.max(0, Math.round(box.y + box.h * top));
    const w = Math.min(W - x, Math.round(box.w * 0.5));
    const h = Math.min(H - y, Math.round(box.h * height));
    if (w < 2 || h < 2) { out.push(...new Array(56).fill(0)); continue; }
    const roi = hsv.roi(new cv.Rect(x, y, w, h));
    const vector = new cv.MatVector();
    const mask = new cv.Mat();
    const colour = new cv.Mat();
    const light = new cv.Mat();
    try {
      vector.push_back(roi);
      cv.calcHist(vector, [0, 1], mask, colour, [12, 4], [0, 180, 0, 256]);
      cv.calcHist(vector, [2], mask, light, [8], [0, 256]);
      // Each region sums to 0.5: half hue/saturation, half brightness.
      for (const hist of [colour, light]) out.push(...Array.from(hist.data32F, (v) => v / (w * h) / 4));
    } finally {
      [roi, vector, mask, colour, light].forEach((m) => m.delete());
    }
  }
  return Float32Array.from(out);
}

function detectCamera(cam) {
  const minScore = +$('conf').value;
  const found = detector.detect(frames[cam]).detections;
  const rgba = cv.imread(frames[cam]);
  const rgb = new cv.Mat();
  const hsv = new cv.Mat();
  try {
    cv.cvtColor(rgba, rgb, cv.COLOR_RGBA2RGB);
    cv.cvtColor(rgb, hsv, cv.COLOR_RGB2HSV);
    return found.filter((d) => d.categories[0].score >= minScore).map((d) => {
      const b = d.boundingBox;
      const box = { x: b.originX, y: b.originY, w: b.width, h: b.height };
      const foot = { x: box.x + box.w / 2, y: box.y + box.h };
      let ground = null;
      // A box cut by the bottom edge has no visible feet, so it has no floor position.
      if (foot.y < H - 4) {
        const p = project(homographies[cam], foot.x, foot.y);
        if (p.x > MAP_MIN && p.x < MAP_MIN + MAP_SPAN && p.y > MAP_MIN && p.y < MAP_MIN + MAP_SPAN) ground = p;
      }
      return { cam, box, foot, ground, score: d.categories[0].score, hist: appearance(hsv, box) };
    });
  } finally {
    [rgba, rgb, hsv].forEach((m) => m.delete());
  }
}

// One analysed instant: seek all cameras to the same time, detect, fuse, track, draw.
function analyse() {
  busy = busy.then(async () => {
    if (!ready()) return;
    const t = time;
    const t0 = performance.now();
    await Promise.all(videos.map((v) => seekVideo(v, t)));
    frames.forEach((f, i) => f.getContext('2d', { willReadFrequently: true }).drawImage(videos[i], 0, 0, W, H));
    detections = frames.flatMap((_, i) => detectCamera(i));
    tracker.update(t, detections, +$('radius').value);
    record(t);
    render();
    $('perf').textContent =
      `${detections.length} detections · ${tracker.tracks.length} people tracked · ${(performance.now() - t0).toFixed(0)} ms for 4 cameras`;
  }).catch((err) => {
    console.error(err);
    pause();
    say(`Analysis stopped: ${err.message ?? err}`, 'bad');
  });
  return busy;
}

function record(t) {
  const target = tracker.target;
  if (!target || !target.members.length || (path.length && t <= path.at(-1).t)) return;
  path.push({ t: +t.toFixed(2), x: +target.x.toFixed(1), y: +target.y.toFixed(1), cameras: target.members.map((m) => m.cam) });
  $('points').textContent = path.length;
  $('save').disabled = false;
}

/* ---------- drawing ---------- */

function drawBox(ctx, box, stroke, label, width) {
  ctx.strokeStyle = stroke;
  ctx.lineWidth = width;
  ctx.strokeRect(box.x, box.y, box.w, box.h);
  if (!label) return;
  ctx.fillStyle = stroke;
  ctx.fillRect(box.x, Math.max(0, box.y - 14), ctx.measureText(label).width + 8, 14);
  ctx.fillStyle = '#000';
  ctx.fillText(label, box.x + 4, Math.max(11, box.y - 3));
}

function render() {
  const target = tracker.target;
  views.forEach((view, cam) => {
    const ctx = view.getContext('2d');
    ctx.drawImage(frames[cam], 0, 0);
    ctx.font = 'bold 11px system-ui, sans-serif';
    for (const track of tracker.tracks) {
      const member = track.members.find((m) => m.cam === cam);
      const isTarget = track.id === tracker.targetId;
      if (member) {
        drawBox(ctx, member.box, color(track.id), isTarget ? 'TARGET' : `#${track.id}`, isTarget ? 3 : 1.5);
      }
    }
    // The other cameras know where the target stands, even if this one cannot see them.
    if (target && !target.members.some((m) => m.cam === cam)) {
      const p = project(inverses[cam], target.x, target.y);
      const front = project(homographies[cam], p.x, p.y).w * project(homographies[cam], W / 2, H - 10).w > 0;
      if (front && p.x >= 0 && p.x <= W && p.y >= 0 && p.y <= H) {
        ctx.strokeStyle = TARGET;
        ctx.lineWidth = 2;
        ctx.setLineDash([4, 3]);
        ctx.beginPath();
        ctx.ellipse(p.x, p.y, 18, 7, 0, 0, Math.PI * 2);
        ctx.stroke();
        ctx.setLineDash([]);
      }
    }
  });
  drawMap();
  describeTarget();
  $('clock').textContent = `${time.toFixed(1)} s`;
  $('seek').value = time;
}

const toMap = (v) => ((v - MAP_MIN) / MAP_SPAN) * 400;

function drawPath(ctx, points, stroke) {
  ctx.strokeStyle = stroke;
  ctx.lineWidth = 2;
  ctx.beginPath();
  points.forEach((p, i) => {
    // A gap in time is a gap in knowledge: do not draw across it.
    if (!i || p.t - points[i - 1].t > 1.5) ctx.moveTo(toMap(p.x), toMap(p.y));
    else ctx.lineTo(toMap(p.x), toMap(p.y));
  });
  ctx.stroke();
}

function drawMap() {
  const ctx = $('map').getContext('2d');
  ctx.fillStyle = '#15181f';
  ctx.fillRect(0, 0, 400, 400);
  ctx.strokeStyle = '#2b303b';
  ctx.lineWidth = 1;
  for (let v = 0; v <= 360; v += 60) {
    ctx.beginPath();
    ctx.moveTo(toMap(v), toMap(0)); ctx.lineTo(toMap(v), toMap(360));
    ctx.moveTo(toMap(0), toMap(v)); ctx.lineTo(toMap(360), toMap(v));
    ctx.stroke();
  }
  if (shown) drawPath(ctx, shown, '#ffd60a');
  drawPath(ctx, path.slice(-400), TARGET);
  ctx.font = 'bold 12px system-ui, sans-serif';
  for (const track of tracker.tracks) {
    const stale = !track.members.length;
    ctx.globalAlpha = stale ? 0.35 : 1;
    ctx.fillStyle = color(track.id);
    ctx.beginPath();
    ctx.arc(toMap(track.x), toMap(track.y), track.id === tracker.targetId ? 9 : 6, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillText(`#${track.id}`, toMap(track.x) + 10, toMap(track.y) + 4);
    ctx.globalAlpha = 1;
  }
}

function describeTarget() {
  const target = tracker.target;
  let text = 'No one selected. Click a person in any camera or on the map.';
  if (tracker.targetId && !target) text = 'Target lost. Click the person again to continue the path.';
  else if (target?.members.length) {
    text = `Following #${target.id} · floor (${target.x.toFixed(0)}, ${target.y.toFixed(0)}) · seen by camera ${target.members.map((m) => m.cam).sort().join(', ')}`;
  } else if (target) text = `Searching for #${target.id}: not visible for ${(time - target.lastSeen).toFixed(1)} s`;
  $('target').textContent = text;
  $('clear').disabled = !tracker.targetId;
}

/* ---------- selection ---------- */

function follow(track) {
  if (!track) return say('That person has no position yet. Try another camera or step forward.');
  tracker.targetId = track.id;
  shown = null;
  say(`Following #${track.id}. If the box jumps to someone else, click the right person.`, 'ok');
  render();
}

function canvasPoint(event) {
  const rect = event.target.getBoundingClientRect();
  return {
    x: ((event.clientX - rect.left) / rect.width) * event.target.width,
    y: ((event.clientY - rect.top) / rect.height) * event.target.height,
  };
}

views.forEach((view, cam) => view.addEventListener('click', (event) => {
  const p = canvasPoint(event);
  const hits = tracker.tracks.flatMap((track) => track.members
    .filter((m) => m.cam === cam && p.x >= m.box.x && p.x <= m.box.x + m.box.w && p.y >= m.box.y && p.y <= m.box.y + m.box.h)
    .map((m) => ({ track, area: m.box.w * m.box.h })));
  if (ready()) follow(hits.sort((a, b) => a.area - b.area)[0]?.track);
}));

$('map').addEventListener('click', (event) => {
  const p = canvasPoint(event);
  const near = tracker.tracks
    .map((track) => ({ track, d: Math.hypot(toMap(track.x) - p.x, toMap(track.y) - p.y) }))
    .sort((a, b) => a.d - b.d)[0];
  if (near && near.d < 20) follow(near.track);
});

/* ---------- playback ---------- */

async function play() {
  if (playing) return pause();
  playing = true;
  $('play').textContent = 'Pause';
  if (time >= duration - 0.1) restart(0);
  while (playing) {
    const started = performance.now();
    const every = +$('every').value;
    time = Math.min(time + every, duration - 0.05);
    await analyse();
    if (time >= duration - 0.05) pause();
    // Never run faster than the recording.
    await new Promise((r) => setTimeout(r, Math.max(0, every * 1000 - (performance.now() - started))));
  }
}

function pause() {
  playing = false;
  $('play').textContent = 'Play';
}

// Jumping in time invalidates identities and the path being recorded.
function restart(t) {
  time = t;
  tracker.reset();
  path = [];
  $('points').textContent = 0;
  $('save').disabled = true;
}

/* ---------- saved paths ---------- */

function download(name, text, type) {
  const link = Object.assign(document.createElement('a'), { href: URL.createObjectURL(new Blob([text], { type })), download: name });
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

function button(text, onclick) {
  return Object.assign(document.createElement('button'), { type: 'button', textContent: text, onclick });
}

async function listSessions() {
  const sessions = await DB.sessions();
  $('sessions').replaceChildren(...sessions.map((s) => {
    const li = document.createElement('li');
    const label = document.createElement('span');
    const first = s.points[0].t, last = s.points.at(-1).t;
    label.textContent = `${s.name} · ${s.points.length} points · ${first.toFixed(1)}–${last.toFixed(1)} s · ${new Date(s.createdAt).toLocaleString()}`;
    li.append(label,
      button('Show on map', () => { shown = s.points; drawMap(); }),
      button('Export CSV', () => download('path.csv',
        ['seconds,floor_x,floor_y,cameras', ...s.points.map((p) => `${p.t},${p.x},${p.y},${p.cameras.join(' ')}`)].join('\n'), 'text/csv')),
      button('Delete', async () => {
        if (!confirm(`Delete “${s.name}”?`)) return;
        await DB.deleteSession(s.id);
        shown = null;
        drawMap();
        listSessions();
      }));
    return li;
  }));
  if (!sessions.length) $('sessions').innerHTML = '<li>No paths saved yet.</li>';
}

/* ---------- start ---------- */

$('files').onchange = (e) => { useFiles([...e.target.files], true); e.target.value = ''; };
$('demo').onclick = loadDemo;
$('forget').onclick = async () => { await DB.forgetFiles(); location.reload(); };
$('play').onclick = play;
$('step').onclick = () => { pause(); time = Math.min(time + +$('every').value, duration - 0.05); analyse(); };
$('seek').onchange = () => { pause(); restart(+$('seek').value); analyse(); };
$('clear').onclick = () => { tracker.targetId = null; render(); };
for (const id of ['conf', 'radius', 'every']) {
  $(id).oninput = () => { $(`${id}-out`).textContent = $(id).value; };
}
$('save-form').onsubmit = async (e) => {
  e.preventDefault();
  if (!path.length) return;
  await DB.saveSession({ id: crypto.randomUUID(), createdAt: Date.now(), name: $('name').value.trim(), points: path });
  $('name').value = '';
  say('Path saved in this browser.', 'ok');
  listSessions();
};

drawMap();
loadOpenCV();
loadDetector();
listSessions();
// Your own videos from an earlier visit win; otherwise the demo loads by itself.
DB.files().catch(() => []).then((entries) =>
  (entries.length === 5 ? useFiles(entries.map((e) => e.file), false) : loadDemo()));

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('sw.js')
    .then(() => navigator.serviceWorker.ready)
    .then(() => chip('st-offline', 'Offline cache: ready', 'ok'))
    .catch(() => chip('st-offline', 'Offline cache: failed', 'bad'));
}
