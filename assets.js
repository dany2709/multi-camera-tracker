// Third-party code and model, shared by the page and the service worker. Nothing here is a server API.
const MEDIAPIPE = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.3.0';
const ASSETS = {
  opencv: 'https://docs.opencv.org/4.13.0/opencv.js',
  bundle: `${MEDIAPIPE}/vision_bundle.mjs`,
  wasm: `${MEDIAPIPE}/wasm`,
  model: 'https://storage.googleapis.com/mediapipe-models/object_detector/efficientdet_lite2/float16/1/efficientdet_lite2.tflite',
};
