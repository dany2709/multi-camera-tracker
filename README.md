# Multi-Camera Tracker

Follow one person across four synchronised cameras, entirely in the browser: MediaPipe person detection (WebAssembly), OpenCV.js clothing histograms, floor-plane homographies, IndexedDB and a service worker.

## Footage

Not included. Get the 4-person laboratory sequence and `calibration-4p.txt` from
<https://www.epfl.ch/labs/cvlab/data/data-pom-index-php/> (research use; cite Fleuret et al., TPAMI 2008).
Browsers cannot play the AVI files, so convert each one:

```bash
ffmpeg -i 4p-c0.avi -an -c:v libx264 -crf 20 -pix_fmt yuv420p -g 25 -movflags +faststart cam0.mp4
```

Put `cam0.mp4`…`cam3.mp4` and the calibration in `data/` (ignored by git), or choose them in the app.

## Run

```bash
python3 -m http.server 4180
```

## Limits

Each camera is matched separately by floor position and clothing colour (one stored look per camera). Checked by eye on the EPFL 4-person sequence: four identities over the whole video, with no swap seen in samples every 6 s; there is no ground truth for that sequence, so this is not a measured accuracy. Similar clothes and crossings can swap identities; click the right person to correct it. The code assumes 360×288 calibration coordinates.

Bump `VERSION` in `sw.js` after changing any file.
