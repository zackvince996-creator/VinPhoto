import UTIF, { type UtifIfd } from "utif";
import { SRGB16_TO_LINEAR, SRGB8_TO_LINEAR } from "./color.ts";

export class MosaicTiffError extends Error {
  constructor() {
    super("这是马赛克 RAW，改用 RAW 解码。");
    this.name = "MosaicTiffError";
  }
}

function asciiTag(value: Array<string | Uint8Array> | undefined): string | null {
  const first = value?.[0];
  if (typeof first === "string" && first) return first;
  return null;
}

export function parseExifDate(text: string | null | undefined): number | null {
  if (!text) return null;
  const match = /^(\d{4}):(\d{2}):(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/.exec(text.trim());
  if (!match) return null;
  const date = new Date(
    Number(match[1]),
    Number(match[2]) - 1,
    Number(match[3]),
    Number(match[4]),
    Number(match[5]),
    Number(match[6]),
  );
  const time = date.getTime();
  return Number.isFinite(time) ? time : null;
}

export function timeFromIfd(ifd: UtifIfd | undefined): number | null {
  if (!ifd) return null;
  return parseExifDate(asciiTag(ifd.exifIFD?.t36867) ?? asciiTag(ifd.t306));
}

export function inspectTiff(buffer: ArrayBuffer): { width: number; height: number; time: number | null } {
  const ifds = UTIF.decode(buffer);
  const ifd = ifds[0];
  if (!ifd?.t256?.[0] || !ifd.t257?.[0]) throw new Error("读不到 TIFF 尺寸。");
  return { width: ifd.t256[0], height: ifd.t257[0], time: timeFromIfd(ifd) };
}

function orient(
  rgb: Uint16Array,
  width: number,
  height: number,
  orientation: number,
): { rgb: Uint16Array; width: number; height: number } {
  if (orientation === 3) {
    const out = new Uint16Array(rgb.length);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const s = (y * width + x) * 3;
        const d = ((height - 1 - y) * width + (width - 1 - x)) * 3;
        out[d] = rgb[s]!;
        out[d + 1] = rgb[s + 1]!;
        out[d + 2] = rgb[s + 2]!;
      }
    }
    return { rgb: out, width, height };
  }
  if (orientation !== 6 && orientation !== 8) return { rgb, width, height };
  const out = new Uint16Array(rgb.length);
  const dw = height;
  const dh = width;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const s = (y * width + x) * 3;
      const nx = orientation === 6 ? height - 1 - y : y;
      const ny = orientation === 6 ? x : width - 1 - x;
      const d = (ny * dw + nx) * 3;
      out[d] = rgb[s]!;
      out[d + 1] = rgb[s + 1]!;
      out[d + 2] = rgb[s + 2]!;
    }
  }
  return { rgb: out, width: dw, height: dh };
}

export function decodeTiffToLinear(buffer: ArrayBuffer): { rgb: Uint16Array; width: number; height: number } {
  const ifds = UTIF.decode(buffer);
  const img = ifds[0];
  if (!img) throw new Error("空的 TIFF。");
  const photo = img.t262?.[0] ?? 2;
  if (photo === 32803) throw new MosaicTiffError();
  if (photo === 5) throw new Error("不支持 CMYK TIFF。");
  UTIF.decodeImage(buffer, img, ifds);
  const width = img.width ?? img.t256?.[0];
  const height = img.height ?? img.t257?.[0];
  const data = img.data;
  if (!width || !height || !data) throw new Error("TIFF 没有像素。");
  if (img.t284?.[0] === 2) throw new Error("不支持分通道平面 TIFF。");
  const bits = img.t258?.[0] ?? 8;
  const spp = img.t277?.[0] ?? img.t258?.length ?? 1;
  if (bits !== 8 && bits !== 16) throw new Error(`不支持 ${bits} bit TIFF。`);
  const rgb = new Uint16Array(width * height * 3);
  const bytesPer = bits >> 3;
  const rowBytes = Math.floor(data.length / height);
  const le = img.isLE !== false;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const base = y * rowBytes + x * spp * bytesPer;
      const sample = (channel: number) => {
        const at = base + channel * bytesPer;
        if (bits === 8) return SRGB8_TO_LINEAR[data[at] ?? 0] ?? 0;
        const raw = le ? view.getUint16(at, true) : view.getUint16(at, false);
        return SRGB16_TO_LINEAR[raw] ?? 0;
      };
      const o = (y * width + x) * 3;
      if (spp === 1) {
        const v = sample(0);
        rgb[o] = v;
        rgb[o + 1] = v;
        rgb[o + 2] = v;
      } else {
        rgb[o] = sample(0);
        rgb[o + 1] = sample(Math.min(1, spp - 1));
        rgb[o + 2] = sample(Math.min(2, spp - 1));
      }
    }
  }
  return orient(rgb, width, height, img.t274?.[0] ?? 1);
}
