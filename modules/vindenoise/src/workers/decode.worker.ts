import wasmUrl from "../lib/stack/wlibraw.wasm?url";
import { OutputColor, initWLibraw, type WLibraw } from "@wasmedia/wlibraw";
import { SRGB8_TO_LINEAR } from "../lib/stack/color.ts";
import { fileKind, type FileKind } from "../lib/stack/kinds.ts";
import { jpegSize, timestampFromJpeg } from "../lib/stack/meta.ts";
import { previewFromLinear } from "../lib/stack/preview.ts";
import type { DecodeOut, DecodeRequest, InspectRequest } from "../lib/stack/protocol.ts";
import { bytesOf, cloneBuffer, writeBytes } from "../lib/stack/store.ts";
import { MosaicTiffError, decodeTiffToLinear, inspectTiff } from "../lib/stack/tiff-read.ts";
import { cropRgb, fitOutput, readCaptureMeta } from "../lib/stack/sony.ts";

let rawLib: WLibraw | null = null;

async function libraw(): Promise<WLibraw> {
  rawLib ??= await initWLibraw({ locateFile: () => wasmUrl });
  return rawLib;
}

function post(message: DecodeOut, transfer: Transferable[] = []) {
  self.postMessage(message, { transfer });
}

function sniff(name: string, bytes: Uint8Array, hinted: FileKind): FileKind {
  if (hinted !== "unknown") return hinted;
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return "jpeg";
  if ((bytes[0] === 0x49 && bytes[1] === 0x49) || (bytes[0] === 0x4d && bytes[1] === 0x4d)) return "tiff";
  return fileKind(name) === "unknown" ? "raw" : fileKind(name);
}

function toRgb(data: Uint16Array | Uint8Array, width: number, height: number, colors: number, bits: number): Uint16Array {
  const out = new Uint16Array(width * height * 3);
  const scale = bits === 8;
  const sample = (index: number) => {
    const value = data[index] ?? 0;
    return scale ? value * 257 : value;
  };
  if (colors === 1) {
    for (let i = 0; i < width * height; i++) {
      const v = sample(i);
      out[i * 3] = v;
      out[i * 3 + 1] = v;
      out[i * 3 + 2] = v;
    }
    return out;
  }
  const step = colors >= 4 ? 4 : 3;
  for (let i = 0; i < width * height; i++) {
    out[i * 3] = sample(i * step);
    out[i * 3 + 1] = sample(i * step + 1);
    out[i * 3 + 2] = sample(i * step + 2);
  }
  return out;
}

async function decodeRaw(bytes: Uint8Array, id: string, storeName: string) {
  post({ kind: "note", id, detail: "LibRaw 正在全尺寸解码" });
  const raw = await libraw();
  const opened = raw.open(bytes);
  try {
    const meta = opened.metadata;
    const image = opened.decode({
      halfSize: false,
      outputBps: 16,
      outputColor: OutputColor.SRGB,
      useCameraWb: true,
      noAutoBright: true,
      linear: true,
      userQual: 3,
    });
    try {
      const rawPixels = image.bits === 16 ? image.toUint16Array() : image.toUint8Array();
      const pixels: Uint16Array =
        image.colors === 3 && image.bits === 16 && rawPixels instanceof Uint16Array
          ? rawPixels
          : toRgb(rawPixels, image.width, image.height, image.colors, image.bits);
      const capture = readCaptureMeta(bytes);
      const model = capture.model || meta.normalizedModel || meta.model || "";
      const frame = fitOutput(image.width, image.height, { ...capture, model });
      const cropped = cropRgb(pixels, image.width, image.height, frame);
      const preview = previewFromLinear(cropped, frame.width, frame.height, 960);
      post({ kind: "note", id, detail: "写入全尺寸缓存" });
      await writeBytes(storeName, bytesOf(cropped));
      const camera = `${meta.normalizedMake} ${meta.normalizedModel}`.trim() || capture.model;
      post(
        {
          kind: "decoded",
          id,
          width: frame.width,
          height: frame.height,
          time: meta.timestamp > 0 ? meta.timestamp * 1000 : null,
          camera,
          gray: preview.gray,
          rgba: preview.rgba,
          grayW: preview.pw,
          grayH: preview.ph,
          blur: preview.blur,
          meanLinear: preview.meanLinear,
        },
        [preview.gray.buffer, preview.rgba.buffer],
      );
    } finally {
      image.free();
    }
  } finally {
    opened.close();
  }
}

async function jpegThumb(bytes: Uint8Array): Promise<Uint8Array | null> {
  try {
    const bitmap = await createImageBitmap(new Blob([cloneBuffer(bytes)], { type: "image/jpeg" }), {
      resizeWidth: 480,
      resizeQuality: "low",
    });
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      bitmap.close();
      return null;
    }
    ctx.drawImage(bitmap, 0, 0);
    bitmap.close();
    const blob = await canvas.convertToBlob({ type: "image/jpeg", quality: 0.82 });
    return new Uint8Array(await blob.arrayBuffer());
  } catch {
    return null;
  }
}

async function inspectRaw(bytes: Uint8Array, id: string) {
  const raw = await libraw();
  const opened = raw.open(bytes);
  try {
    const meta = opened.metadata;
    let thumb: Uint8Array | null = null;
    let thumbType = "image/jpeg";
    try {
      const embedded = opened.thumbnail();
      thumb = embedded.data.slice();
      thumbType = embedded.mime || "image/jpeg";
    } catch {
      thumb = null;
    }
    const camera = `${meta.normalizedMake} ${meta.normalizedModel}`.trim();
    const capture = readCaptureMeta(bytes);
    const model = capture.model || meta.normalizedModel || meta.model || camera;
    let reportedW = meta.outWidth || meta.width || meta.rawWidth;
    let reportedH = meta.outHeight || meta.height || meta.rawHeight;
    if (
      meta.width >= 64 &&
      meta.height >= 64 &&
      meta.rawWidth > meta.width + 16 &&
      meta.rawHeight > meta.height + 16 &&
      meta.leftMargin >= 0 &&
      meta.topMargin >= 0
    ) {
      reportedW = meta.width;
      reportedH = meta.height;
    }
    const frame = fitOutput(reportedW, reportedH, { ...capture, model });
    post(
      {
        kind: "inspected",
        id,
        width: frame.width,
        height: frame.height,
        time: meta.timestamp > 0 ? meta.timestamp * 1000 : null,
        camera: camera || capture.model,
        thumb,
        thumbType,
        mark: capture.mark,
        burst: capture.burst,
      },
      thumb ? [thumb.buffer] : [],
    );
  } finally {
    opened.close();
  }
}

async function decodeJpeg(bytes: Uint8Array, id: string, storeName: string) {
  post({ kind: "note", id, detail: "解码 JPEG" });
  const bitmap = await createImageBitmap(new Blob([cloneBuffer(bytes)], { type: "image/jpeg" }));
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("画布不可用。");
  ctx.drawImage(bitmap, 0, 0);
  bitmap.close();
  const image = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const rgb = new Uint16Array(canvas.width * canvas.height * 3);
  for (let i = 0, p = 0; i < image.data.length; i += 4, p += 3) {
    rgb[p] = SRGB8_TO_LINEAR[image.data[i]!]!;
    rgb[p + 1] = SRGB8_TO_LINEAR[image.data[i + 1]!]!;
    rgb[p + 2] = SRGB8_TO_LINEAR[image.data[i + 2]!]!;
  }
  const preview = previewFromLinear(rgb, canvas.width, canvas.height, 960);
  post({ kind: "note", id, detail: "写入全尺寸缓存" });
  await writeBytes(storeName, bytesOf(rgb));
  post(
    {
      kind: "decoded",
      id,
      width: canvas.width,
      height: canvas.height,
      time: timestampFromJpeg(bytes),
      camera: "",
      gray: preview.gray,
      rgba: preview.rgba,
      grayW: preview.pw,
      grayH: preview.ph,
      blur: preview.blur,
      meanLinear: preview.meanLinear,
    },
    [preview.gray.buffer, preview.rgba.buffer],
  );
}

async function decodeTiff(bytes: Uint8Array, id: string, storeName: string) {
  post({ kind: "note", id, detail: "解码 TIFF" });
  const copy = cloneBuffer(bytes);
  let linear;
  try {
    linear = decodeTiffToLinear(copy);
  } catch (error) {
    if (error instanceof MosaicTiffError) {
      await decodeRaw(bytes, id, storeName);
      return;
    }
    throw error;
  }
  const preview = previewFromLinear(linear.rgb, linear.width, linear.height, 960);
  post({ kind: "note", id, detail: "写入全尺寸缓存" });
  await writeBytes(storeName, bytesOf(linear.rgb));
  const info = inspectTiff(copy);
  post(
    {
      kind: "decoded",
      id,
      width: linear.width,
      height: linear.height,
      time: info.time,
      camera: "",
      gray: preview.gray,
      rgba: preview.rgba,
      grayW: preview.pw,
      grayH: preview.ph,
      blur: preview.blur,
      meanLinear: preview.meanLinear,
    },
    [preview.gray.buffer, preview.rgba.buffer],
  );
}

self.onmessage = (event: MessageEvent<InspectRequest | DecodeRequest>) => {
  const message = event.data;
  const bytes = new Uint8Array(message.buffer);
  const kind = sniff(message.name, bytes, message.fileKind);
  void (async () => {
    try {
      if (message.kind === "inspect") {
        if (kind === "raw") await inspectRaw(bytes, message.id);
        else if (kind === "jpeg") {
          const size = jpegSize(bytes);
          const thumb = await jpegThumb(bytes);
          const capture = readCaptureMeta(bytes);
          post(
            {
              kind: "inspected",
              id: message.id,
              width: size?.width ?? 0,
              height: size?.height ?? 0,
              time: timestampFromJpeg(bytes),
              camera: capture.model,
              thumb,
              thumbType: "image/jpeg",
              mark: capture.mark,
              burst: capture.burst,
            },
            thumb ? [thumb.buffer] : [],
          );
        } else if (kind === "tiff") {
  const info = inspectTiff(cloneBuffer(bytes));
          post({
            kind: "inspected",
            id: message.id,
            width: info.width,
            height: info.height,
            time: info.time,
            camera: "",
            thumb: null,
            thumbType: "",
          });
        } else {
          throw new Error("不认识这个文件。");
        }
        return;
      }
      if (kind === "raw") await decodeRaw(bytes, message.id, message.storeName);
      else if (kind === "jpeg") await decodeJpeg(bytes, message.id, message.storeName);
      else if (kind === "tiff") await decodeTiff(bytes, message.id, message.storeName);
      else throw new Error("不认识这个文件。");
    } catch (error) {
      post({
        kind: "error",
        id: message.id,
        message: error instanceof Error ? error.message : "解码失败。",
      });
    }
  })();
};
