import type { Rgb16 } from "@/lib/vin/types";
import { fitLongEdge } from "@/lib/vin/image";
import { bitmapFileToRgb } from "@/lib/vin/raster";
import { decodeTiffRgb } from "@/lib/vin/tiff";
import { fileKind } from "@/lib/vin/group";

type RawImage = {
  width: number;
  height: number;
  colors: number;
  bits: number;
  data: Uint8Array | Uint16Array;
};

type RawDecoder = {
  open: (bytes: BufferSource, settings?: Record<string, unknown>) => Promise<void>;
  imageData: () => Promise<RawImage | undefined>;
  dispose: () => void;
};

let poolTarget = 1;
const decoders: RawDecoder[] = [];
const busy = new Set<RawDecoder>();
const rawWaiters: Array<(decoder: RawDecoder) => void> = [];
let creating: Promise<void> | null = null;

export function configureRawPool(pool: number) {
  poolTarget = Math.max(1, pool | 0);
}

async function acquireRaw(): Promise<RawDecoder> {
  for (;;) {
    const free = decoders.find((decoder) => !busy.has(decoder));
    if (free) return claim(free);
    if (decoders.length < poolTarget) {
      if (!creating) {
        creating = import("libraw-wasm")
          .then((mod) => {
            decoders.push(new mod.default() as RawDecoder);
          })
          .finally(() => {
            creating = null;
          });
      }
      await creating;
      continue;
    }
    return new Promise((resolve) => rawWaiters.push(resolve));
  }
}

function claim(decoder: RawDecoder) {
  busy.add(decoder);
  return decoder;
}

function releaseRaw(decoder: RawDecoder) {
  const next = rawWaiters.shift();
  if (next) next(decoder);
  else busy.delete(decoder);
}

export async function recycleRawDecoder() {
  rawWaiters.length = 0;
  const all = decoders.splice(0, decoders.length);
  busy.clear();
  for (const decoder of all) decoder.dispose();
}

function rawToRgb(img: RawImage): Rgb16 {
  const { width, height, colors, bits, data } = img;
  const spp = Math.max(1, colors);
  if (data instanceof Uint16Array && spp === 3) {
    return { width, height, data: data.slice(0, width * height * 3) };
  }
  const out = new Uint16Array(width * height * 3);
  if (data instanceof Uint16Array) {
    for (let p = 0; p < width * height; p++) {
      const s = p * spp;
      out[p * 3] = data[s] ?? 0;
      out[p * 3 + 1] = data[s + 1] ?? data[s] ?? 0;
      out[p * 3 + 2] = data[s + 2] ?? data[s] ?? 0;
    }
    return { width, height, data: out };
  }
  if (bits > 8) {
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    for (let p = 0; p < width * height; p++) {
      for (let c = 0; c < 3; c++) {
        const o = (p * spp + Math.min(c, spp - 1)) * 2;
        out[p * 3 + c] = o + 1 < data.byteLength ? view.getUint16(o, true) : 0;
      }
    }
    return { width, height, data: out };
  }
  for (let p = 0; p < width * height; p++) {
    const s = p * spp;
    out[p * 3] = (data[s] ?? 0) * 257;
    out[p * 3 + 1] = (data[s + 1] ?? data[s] ?? 0) * 257;
    out[p * 3 + 2] = (data[s + 2] ?? data[s] ?? 0) * 257;
  }
  return { width, height, data: out };
}

async function decodeBitmap(file: File, longEdge: number): Promise<Rgb16> {
  return bitmapFileToRgb(file, longEdge);
}

async function decodeRaw(file: File, longEdge: number): Promise<Rgb16> {
  const dec = await acquireRaw();
  try {
    const buf = await file.arrayBuffer();
    const half =
      longEdge > 0 &&
      (longEdge <= 2560 || (file.size >= 32 * 1024 * 1024 && longEdge <= 4096));
    await dec.open(new Uint8Array(buf), {
      halfSize: half,
      useCameraWb: true,
      noAutoBright: true,
      outputBps: 16,
      userQual: 0,
      userFlip: -1,
      outputColor: 1,
    });
    const img = await dec.imageData();
    if (!img) throw new Error("RAW 没有输出图像");
    return fitLongEdge(rawToRgb(img), longEdge);
  } finally {
    releaseRaw(dec);
  }
}

export async function decodeFrame(file: File, longEdge: number): Promise<Rgb16> {
  const kind = fileKind(file);
  if (kind === "raw") return decodeRaw(file, longEdge);
  if (kind === "tiff") return fitLongEdge(await decodeTiffRgb(await file.arrayBuffer()), longEdge);
  return decodeBitmap(file, longEdge);
}
