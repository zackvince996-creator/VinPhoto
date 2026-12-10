/* Build with the browser entry point of the pinned FlashRaw npm package. */
import { FlashRaw } from "flashraw";
import wasm from "./flashraw.wasm";

let raw;
let settings = {};
let initialized;

async function open(bytes, options = {}) {
  raw?.close();
  raw = undefined;
  // Embed the scalar binary for compatibility with offline WebViews and
  // nested Blob workers that lack cross-origin isolation.
  initialized ??= FlashRaw.init({
    simd: false,
    threads: false,
    jpegxl: "never",
    wasm: fetch(wasm),
  });
  await initialized;
  raw = await FlashRaw.open(bytes);
  settings = options;
}

async function imageData() {
  const output = settings.gamm?.[0] === 1 && settings.gamm?.[1] === 1
    ? "linear-rgb16" : "rgb16";
  const decoded = await raw.decode({
    output,
    demosaic: settings.halfSize ? "half-size" : "edge-aware",
    whiteBalance: settings.useCameraWb === false ? "daylight" : "as-shot",
    crop: true,
    previewFallback: false,
    corruptionPolicy: "strict",
  });
  if (decoded.source !== "sensor" || decoded.incomplete) {
    throw new Error("RAW 传感器像素不完整");
  }
  return {
    width: decoded.width,
    height: decoded.height,
    colors: decoded.channels,
    bits: 16,
    data: decoded.data,
  };
}

function metadata() {
  const info = raw.metadata;
  const milliseconds = Date.parse(info.captureTime);
  return {
    width: info.width,
    height: info.height,
    camera_make: info.camera.make,
    camera_model: info.camera.model,
    timestamp: Number.isFinite(milliseconds) ? milliseconds / 1000 : null,
  };
}

async function thumbnailData() {
  const image = await raw.thumbnail();
  return image ? {data: image.data} : null;
}

const operations = {open, metadata, imageData, thumbnailData};
self.onmessage = async ({data: {id, fn, args}}) => {
  try {
    if (!Object.hasOwn(operations, fn)) throw new Error("未知 RAW 解码操作");
    const out = await operations[fn](...args);
    const transfer = out?.data ? [out.data.buffer] : [];
    self.postMessage({id, out}, transfer);
  } catch (error) {
    self.postMessage({id, error: error.message || String(error)});
  }
};
