# Multi-Camera Tracker

Follow one person across four synchronised cameras, entirely in the browser: MediaPipe person detection (WebAssembly), OpenCV.js clothing histograms, floor-plane homographies, IndexedDB and a service worker.

## Techniques and where they live

| Technique (course lab) | Files |
| --- | --- |
| Video frame by frame (Lab 04) | `app.js` (`analyse`, `seekVideo`) |
| Object detection with MediaPipe EfficientDet-Lite2 (Lab 15) | `app.js` (`loadDetector`, `detectCamera`) |
| Homography to the floor plane (Lab 11) | `tracker.js` (`parseCalibration`, `project`, `invert3`) |
| Colour histograms with OpenCV.js (Lab 03) | `app.js` (`appearance`), `tracker.js` (`similarity`) |
| Object tracking across cameras (Lab 16) | `tracker.js` (`fuse`, `Tracker`) |

The app's `how.html` page lists these, the 20-image test set results (`evaluation/results.csv`) and two failure cases.

## Footage

`demo/` holds a one-minute excerpt of EPFL footage that loads automatically (see `demo/README.md`; non-commercial research, keep private).

For other footage, choose four videos and a calibration file in the app. The full EPFL sequence is at
<https://www.epfl.ch/labs/cvlab/data/data-pom-index-php/>; browsers cannot play its AVI files, so convert each one:

```bash
ffmpeg -i 4p-c0.avi -an -c:v libx264 -crf 20 -pix_fmt yuv420p -g 25 -movflags +faststart cam0.mp4
```

## Run

```bash
python3 -m http.server 4180
```

## Limits

Each camera is matched separately by floor position and clothing colour (one stored look per camera). Checked by eye on the EPFL 4-person sequence: four identities over the whole video, with no swap seen in samples every 6 s; there is no ground truth for that sequence, so this is not a measured accuracy. Similar clothes and crossings can swap identities; click the right person to correct it. The code assumes 360×288 calibration coordinates.

Bump `VERSION` in `sw.js` after changing any file.
