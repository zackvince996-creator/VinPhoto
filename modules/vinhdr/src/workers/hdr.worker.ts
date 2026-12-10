import { buildDemoShots } from "@/lib/hdr/demo.ts";
import { decodeImage, type DecodedShot } from "@/lib/hdr/decode.ts";
import { mergeU8 } from "@/lib/hdr/opencv-merge.ts";
import type { ExportOptions, MergeOptions, ReadyPayload, WorkerIn, WorkerOut } from "@/lib/hdr/protocol.ts";
import { encodeTiffFromU8 } from "@/lib/hdr/tiff.ts";

type Meta = Omit<DecodedShot, "rgb">;

type Stored = Meta & { id: string; name: string; u8: Uint8Array };

const MAX_PIXELS = 100_000_000;
const MAX_BYTES = 900 * 1024 * 1024;

const shots = new Map<string, Stored>();
let chain: Promise<void> = Promise.resolve();
let fused: { u8: Uint8Array; width: number; height: number } | null = null;

function post(message: WorkerOut, transfer: ArrayBuffer[] = []) {
  (self as unknown as Worker).postMessage(message, transfer);
}

function tick() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function copyBuffer(bytes: Uint8Array): ArrayBuffer {
  const buffer = bytes.buffer;
  if (buffer instanceof ArrayBuffer && bytes.byteOffset === 0 && bytes.byteLength === buffer.byteLength) {
    return buffer;
  }
  return buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

function fit(w: number, h: number, edge: number) {
  const scale = Math.min(1, edge / Math.max(w, h));
  return {
    dw: Math.max(1, Math.round(w * scale)),
    dh: Math.max(1, Math.round(h * scale)),
  };
}

function usedBytes(exceptId?: string) {
  let total = 0;
  for (const shot of shots.values()) {
    if (shot.id === exceptId) continue;
    total += shot.u8.byteLength;
  }
  return total;
}

function pack8(rgb: Uint16Array) {
  const out = new Uint8Array(rgb.length);
  for (let i = 0; i < rgb.length; i++) out[i] = rgb[i]! >> 8;
  return out;
}

function boxDownU8(src: Uint8Array, w: number, h: number, dw: number, dh: number) {
  if (dw === w && dh === h) return src;
  const out = new Uint8Array(dw * dh * 3);
  for (let y = 0; y < dh; y++) {
    const y0 = Math.floor((y * h) / dh);
    const y1 = Math.max(y0 + 1, Math.min(h, Math.floor(((y + 1) * h) / dh)));
    for (let x = 0; x < dw; x++) {
      const x0 = Math.floor((x * w) / dw);
      const x1 = Math.max(x0 + 1, Math.min(w, Math.floor(((x + 1) * w) / dw)));
      let r = 0;
      let g = 0;
      let b = 0;
      let n = 0;
      for (let yy = y0; yy < y1; yy++) {
        for (let xx = x0; xx < x1; xx++) {
          const p = (yy * w + xx) * 3;
          r += src[p]!;
          g += src[p + 1]!;
          b += src[p + 2]!;
          n++;
        }
      }
      const q = (y * dw + x) * 3;
      out[q] = Math.round(r / n);
      out[q + 1] = Math.round(g / n);
      out[q + 2] = Math.round(b / n);
    }
  }
  return out;
}

async function jpegU8(rgb: Uint8Array, w: number, h: number, quality: number): Promise<Uint8Array> {
  try {
    const rgba = new Uint8ClampedArray(w * h * 4);
    for (let i = 0, p = 0; i < w * h; i++, p += 3) {
      rgba[i * 4] = rgb[p]!;
      rgba[i * 4 + 1] = rgb[p + 1]!;
      rgba[i * 4 + 2] = rgb[p + 2]!;
      rgba[i * 4 + 3] = 255;
    }
    const canvas = new OffscreenCanvas(w, h);
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("无法编码 JPEG");
    ctx.putImageData(new ImageData(rgba, w, h), 0, 0);
    const blob = await canvas.convertToBlob({ type: "image/jpeg", quality });
    return new Uint8Array(await blob.arrayBuffer());
  } catch (error) {
    if (error instanceof Error && error.message === "无法编码 JPEG") throw error;
    throw new Error("这台设备无法导出此尺寸的 JPEG，请改用 TIFF");
  }
}

async function thumbOf(rgb: Uint8Array, w: number, h: number): Promise<ArrayBuffer> {
  const { dw, dh } = fit(w, h, 480);
  const small = boxDownU8(rgb, w, h, dw, dh);
  return copyBuffer(await jpegU8(small, dw, dh, 0.82));
}

function payload(shot: Stored, thumb: ArrayBuffer): ReadyPayload {
  return {
    type: "ready",
    id: shot.id,
    name: shot.name,
    width: shot.width,
    height: shot.height,
    kindLabel: shot.kindLabel,
    camera: shot.camera,
    shutter: shot.shutter,
    iso: shot.iso,
    fnumber: shot.fnumber,
    ev: shot.ev,
    meanLuma: shot.meanLuma,
    thumb,
  };
}

async function remember(shot: Stored) {
  const pixels = shot.width * shot.height;
  if (!Number.isFinite(pixels) || pixels <= 0) throw new Error("照片尺寸无效");
  if (pixels > MAX_PIXELS) throw new Error("单张超过 1 亿像素，这台设备放不下");
  if (usedBytes(shot.id) + shot.u8.byteLength > MAX_BYTES) {
    throw new Error("照片合计太大。四张 A7R6 全尺寸是上限，请先移除一张");
  }
  if (!shots.has(shot.id) && shots.size >= 7) throw new Error("最多七张");
  shots.set(shot.id, shot);
  const thumb = await thumbOf(shot.u8, shot.width, shot.height);
  post(payload(shot, thumb), [thumb]);
}

async function ingest(id: string, name: string, buffer: ArrayBuffer) {
  fused = null;
  try {
    post({ type: "progress", ratio: 0.08, stage: `正在打开 ${name}` });
    await tick();
    const decoded = await decodeImage(name, new Uint8Array(buffer));
    post({ type: "progress", ratio: 0.72, stage: `生成预览 ${decoded.width}×${decoded.height}` });
    await tick();
    const u8 = pack8(decoded.rgb);
    decoded.rgb = new Uint16Array(0);
    const { rgb: _rgb, ...meta } = decoded;
    void _rgb;
    await remember({ ...meta, u8, id, name });
    post({ type: "progress", ratio: 1, stage: "已打开" });
  } catch (error) {
    shots.delete(id);
    post({
      type: "error",
      id,
      message: error instanceof Error ? error.message : "无法读取这张照片",
    });
  }
}

async function demo() {
  shots.clear();
  fused = null;
  post({ type: "progress", ratio: 0.15, stage: "生成示例" });
  const built = buildDemoShots();
  for (let i = 0; i < built.length; i++) {
    const shot = built[i]!;
    const id = `demo-${shot.name}`;
    const { rgb, ...meta } = shot;
    shots.set(id, { ...meta, u8: pack8(rgb), id, name: shot.name });
  }
  for (let i = 0; i < built.length; i++) {
    const shot = [...shots.values()][i]!;
    post({ type: "progress", ratio: 0.2 + (0.7 * (i + 1)) / built.length, stage: "生成预览" });
    const thumb = await thumbOf(shot.u8, shot.width, shot.height);
    post(payload(shot, thumb), [thumb]);
  }
  post({ type: "done" });
}

async function merge(options: MergeOptions) {
  const order = [...shots.values()];
  const refIndex = order.findIndex((shot) => shot.id === options.refId);
  if (order.length < 2 || refIndex < 0) throw new Error("至少需要两张照片");
  const ref = order[refIndex]!;
  const result = await mergeU8(
    order.map((shot) => ({ u8: shot.u8, width: shot.width, height: shot.height })),
    {
      refIndex,
      align: options.align,
      deghost: options.deghost,
      deghostStrength: options.deghostStrength ?? 0.45,
      onProgress: (ratio, stage) => post({ type: "progress", ratio: Math.min(0.9, ratio), stage }),
    },
  );
  if (result.width !== ref.width || result.height !== ref.height) {
    throw new Error("输出尺寸与基准照片不一致");
  }
  post({ type: "progress", ratio: 0.9, stage: "生成预览" });
  fused = { u8: result.u8, width: result.width, height: result.height };
  const { dw, dh } = fit(result.width, result.height, 1400);
  const preview = await jpegU8(boxDownU8(result.u8, result.width, result.height, dw, dh), dw, dh, 0.9);
  const reference = await jpegU8(boxDownU8(ref.u8, ref.width, ref.height, dw, dh), dw, dh, 0.9);
  const previewBuffer = copyBuffer(preview);
  const referenceBuffer = copyBuffer(reference);
  post(
    {
      type: "result",
      width: result.width,
      height: result.height,
      preview: previewBuffer,
      reference: referenceBuffer,
      skyCoverage: 0,
      alignConfidence: result.alignConfidence,
    },
    [previewBuffer, referenceBuffer],
  );
  post({ type: "done" });
}

async function exportFile(options: ExportOptions) {
  if (!fused) throw new Error("请先完成合成");
  post({ type: "progress", ratio: 0.4, stage: "编码" });
  const depth: 8 | 16 = options.format === "jpeg" || options.depth === 8 ? 8 : 16;
  let file: Uint8Array;
  let mime: string;
  let ext: string;
  if (options.format === "jpeg") {
    const { dw, dh } = fit(fused.width, fused.height, 1400);
    const full = fused.width * fused.height <= 8_000_000;
    const w = full ? fused.width : dw;
    const h = full ? fused.height : dh;
    const pixels = full ? fused.u8 : boxDownU8(fused.u8, fused.width, fused.height, dw, dh);
    file = await jpegU8(pixels, w, h, 0.92);
    mime = "image/jpeg";
    ext = "jpg";
  } else {
    const depth: 8 | 16 = options.depth === 8 ? 8 : 16;
    file = await encodeTiffFromU8(fused.u8, fused.width, fused.height, depth);
    mime = "image/tiff";
    ext = "tif";
  }
  const fileBuffer = copyBuffer(file);
  const savedW = options.format === "jpeg" && fused.width * fused.height > 8_000_000 ? fit(fused.width, fused.height, 1400).dw : fused.width;
  const savedH = options.format === "jpeg" && fused.width * fused.height > 8_000_000 ? fit(fused.width, fused.height, 1400).dh : fused.height;
  const bitLabel = options.format === "jpeg" ? "8bit" : `${depth}bit`;
  post(
    {
      type: "file",
      file: fileBuffer,
      filename: `VinHDR-${savedW}x${savedH}-${bitLabel}.${ext}`,
      mime,
    },
    [fileBuffer],
  );
  post({ type: "done" });
}

self.onmessage = (event: MessageEvent<WorkerIn>) => {
  const msg = event.data;
  chain = chain
    .then(async () => {
      if (msg.type === "ingest") await ingest(msg.id, msg.name, msg.buffer);
      else if (msg.type === "drop") {
        fused = null;
        shots.delete(msg.id);
      } else if (msg.type === "clear") {
        shots.clear();
        fused = null;
        post({ type: "cleared" });
      } else if (msg.type === "demo") await demo();
      else if (msg.type === "merge") await merge(msg.options);
      else await exportFile(msg.options);
    })
    .catch((error) => {
      post({
        type: "error",
        id: msg.type === "ingest" ? msg.id : undefined,
        message: error instanceof Error ? error.message : "处理失败",
      });
      if (msg.type === "demo" || msg.type === "merge" || msg.type === "export") post({ type: "done" });
    });
};
