import UTIF from "utif";

import type { ExifInfo } from "./exif.ts";

export type DecodedRaster = {
  rgb: Uint16Array;
  width: number;
  height: number;
  exif: ExifInfo;
};

export async function decodeTiff(bytes: Uint8Array): Promise<DecodedRaster> {
  const copy = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  if (isBigTiff(bytes)) throw new Error("这张是 BigTIFF，请另存为普通 TIFF 后再导入");
  const ifds = UTIF.decode(copy) as TiffPage[];
  let best: TiffPage | null = null;
  let bestArea = 0;
  let sawRaw = false;
  const pages = flattenPages(ifds);
  for (const ifd of pages) {
    const photo = ifd.t262?.[0];
    if (photo === 32803 || photo === 34892) {
      sawRaw = true;
      continue;
    }
    try {
      UTIF.decodeImage(copy, ifd, ifds);
    } catch {
      continue;
    }
    const area = (ifd.width ?? 0) * (ifd.height ?? 0);
    if (area > bestArea && ifd.data && ifd.width && ifd.height) {
      best = ifd;
      bestArea = area;
    }
  }
  if (!best?.data || !best.width || !best.height) {
    if (sawRaw) throw rawTiffError();
    throw new Error("无法读取这张 TIFF");
  }
  const rgb = rasterToRgb(best);
  const orientation = best.t274?.[0] ?? 1;
  const oriented = orientRgb(rgb, best.width, best.height, orientation);
  return {
    rgb: oriented.rgb,
    width: oriented.width,
    height: oriented.height,
    exif: {
      orientation: 1,
      shutter: null,
      iso: null,
      fnumber: null,
      make: null,
      model: null,
    },
  };
}

type TiffPage = {
  data?: Uint8Array;
  width?: number;
  height?: number;
  isLE?: boolean;
  t258?: number[];
  t262?: number[];
  t266?: number[];
  t274?: number[];
  t277?: number[];
  t284?: number[];
  t320?: number[];
  t339?: number[];
  subIFD?: TiffPage[];
};

function flattenPages(pages: TiffPage[]): TiffPage[] {
  const out: TiffPage[] = [];
  const walk = (list: TiffPage[]) => {
    for (const page of list) {
      out.push(page);
      if (page.subIFD?.length) walk(page.subIFD);
    }
  };
  walk(pages);
  return out;
}

function isBigTiff(bytes: Uint8Array): boolean {
  if (bytes.length < 4) return false;
  const le = bytes[0] === 0x49 && bytes[1] === 0x49 && bytes[2] === 43 && bytes[3] === 0;
  const be = bytes[0] === 0x4d && bytes[1] === 0x4d && bytes[2] === 0 && bytes[3] === 43;
  return le || be;
}

function rawTiffError(): Error {
  const err = new Error("RAW_TIFF");
  (err as Error & { code?: string }).code = "RAW_TIFF";
  return err;
}

function rasterToRgb(ifd: TiffPage): Uint16Array {
  const photo = ifd.t262?.[0] ?? 2;
  if (photo === 32803 || photo === 34892) throw rawTiffError();
  const w = ifd.width ?? 0;
  const h = ifd.height ?? 0;
  const bps = ifd.t258?.[0] ?? 8;
  const spp = ifd.t277?.[0] ?? ifd.t258?.length ?? (photo === 2 ? 3 : photo === 5 ? 4 : 1);
  const format = ifd.t339?.[0] ?? 1;
  let data = ifd.data;
  if (!data || !w || !h || spp < 1) throw new Error("TIFF 像素数据不完整");
  if ((ifd.t284?.[0] ?? 1) === 2) data = deplanar(data, w, h, bps, spp);
  if ((photo === 1 || photo === 2) && (bps === 8 || bps === 16) && format === 1) {
    return unpack(data, w, h, bps, spp === 1 && photo === 2 ? 3 : spp);
  }
  return convertRaster(data, w, h, photo, bps, spp, format, ifd.isLE !== false, (ifd.t266?.[0] ?? 1) !== 2, ifd.t320);
}

function deplanar(data: Uint8Array, w: number, h: number, bps: number, spp: number): Uint8Array {
  const sampleBytes = bps > 16 ? 4 : bps > 8 ? 2 : 1;
  const plane = w * h * sampleBytes;
  const out = new Uint8Array(plane * spp);
  for (let i = 0; i < w * h; i++) {
    for (let s = 0; s < spp; s++) {
      const src = s * plane + i * sampleBytes;
      out.set(data.subarray(src, src + sampleBytes), (i * spp + s) * sampleBytes);
    }
  }
  return out;
}

function unpack(data: Uint8Array, w: number, h: number, bps: number, spp: number): Uint16Array {
  const rgb = new Uint16Array(w * h * 3);
  const stride = spp * (bps === 16 ? 2 : 1);
  if (data.length < w * h * stride) throw new Error("TIFF 像素数据不完整");
  if (bps === 8) {
    for (let i = 0, p = 0; i < w * h; i++, p += stride) {
      const r = (data[p] ?? 0) * 257;
      const g = spp === 1 ? r : (data[p + 1] ?? 0) * 257;
      const b = spp === 1 ? r : (data[p + 2] ?? 0) * 257;
      rgb[i * 3] = r;
      rgb[i * 3 + 1] = g;
      rgb[i * 3 + 2] = b;
    }
    return rgb;
  }
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  for (let i = 0, p = 0; i < w * h; i++, p += stride) {
    const r = view.getUint16(p, true);
    const g = spp === 1 ? r : view.getUint16(p + 2, true);
    const b = spp === 1 ? r : view.getUint16(p + 4, true);
    rgb[i * 3] = r;
    rgb[i * 3 + 1] = g;
    rgb[i * 3 + 2] = b;
  }
  return rgb;
}

function convertRaster(
  data: Uint8Array,
  w: number,
  h: number,
  photo: number,
  bps: number,
  spp: number,
  format: number,
  le: boolean,
  msb: boolean,
  palette: number[] | undefined,
): Uint16Array {
  const rgb = new Uint16Array(w * h * 3);
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const sampleBytes = bps === 32 ? 4 : bps > 8 ? 2 : bps === 8 ? 1 : 0;
  for (let i = 0; i < w * h; i++) {
    const samples: number[] = [];
    for (let s = 0; s < spp; s++) {
      samples.push(readSample(data, view, i, s, spp, bps, format, le, msb, sampleBytes));
    }
    const px = colorOf(photo, samples, bps, palette);
    rgb[i * 3] = px[0];
    rgb[i * 3 + 1] = px[1];
    rgb[i * 3 + 2] = px[2];
  }
  return rgb;
}

function readSample(
  data: Uint8Array,
  view: DataView,
  index: number,
  channel: number,
  spp: number,
  bps: number,
  format: number,
  le: boolean,
  msb: boolean,
  sampleBytes: number,
): number {
  if (sampleBytes === 0) {
    const bit = (index * spp + channel) * bps;
    const max = (1 << bps) - 1;
    const v = readBits(data, bit, bps, msb);
    return Math.round((v / max) * 65535);
  }
  const off = (index * spp + channel) * sampleBytes;
  if (bps === 32 && format === 3) return clamp16(view.getFloat32(off, le) * 65535);
  if (bps === 32) return clamp16((view.getUint32(off, le) / 0xffffffff) * 65535);
  if (bps === 8) return (data[off] ?? 0) * 257;
  const raw = view.getUint16(off, true);
  if (bps >= 16) return raw;
  const max = (1 << bps) - 1;
  return Math.round((Math.min(raw, max) / max) * 65535);
}

function readBits(data: Uint8Array, bit: number, n: number, msb: boolean): number {
  let v = 0;
  for (let i = 0; i < n; i++) {
    const at = bit + i;
    const byte = data[at >> 3] ?? 0;
    const shift = msb ? 7 - (at & 7) : at & 7;
    const bitValue = (byte >> shift) & 1;
    v = msb ? (v << 1) | bitValue : v | (bitValue << i);
  }
  return v;
}

function colorOf(photo: number, samples: number[], bps: number, palette: number[] | undefined): [number, number, number] {
  const s0 = samples[0] ?? 0;
  if (photo === 0) {
    const v = 65535 - s0;
    return [v, v, v];
  }
  if (photo === 1 || photo === 4) return [s0, s0, s0];
  if (photo === 3 && palette) {
    const levels = 1 << Math.min(bps, 12);
    const index = Math.min(levels - 1, Math.round((s0 / 65535) * (levels - 1)));
    const r = palette[index] ?? 0;
    const g = palette[levels + index] ?? 0;
    const b = palette[levels * 2 + index] ?? 0;
    return [clamp16(r), clamp16(g), clamp16(b)];
  }
  if (photo === 5) {
    const c = (samples[0] ?? 0) / 65535;
    const m = (samples[1] ?? 0) / 65535;
    const y = (samples[2] ?? 0) / 65535;
    const k = (samples[3] ?? 0) / 65535;
    return [
      clamp16((1 - c) * (1 - k) * 65535),
      clamp16((1 - m) * (1 - k) * 65535),
      clamp16((1 - y) * (1 - k) * 65535),
    ];
  }
  if (photo === 6) {
    const y = (samples[0] ?? 0) / 65535;
    const cb = (samples[1] ?? 32768) / 65535 - 0.5;
    const cr = (samples[2] ?? 32768) / 65535 - 0.5;
    return [
      clamp16((y + 1.402 * cr) * 65535),
      clamp16((y - 0.344136 * cb - 0.714136 * cr) * 65535),
      clamp16((y + 1.772 * cb) * 65535),
    ];
  }
  if (photo !== 2) throw new Error("无法读取这种 TIFF 色彩模式");
  const r = samples[0] ?? 0;
  const g = samples[1] ?? r;
  const b = samples[2] ?? r;
  return [r, g, b];
}

function clamp16(v: number): number {
  if (!Number.isFinite(v) || v <= 0) return 0;
  if (v >= 65535) return 65535;
  return Math.round(v);
}

export function orientRgb(
  rgb: Uint16Array,
  w: number,
  h: number,
  orientation: number,
): { rgb: Uint16Array; width: number; height: number } {
  if (!orientation || orientation === 1) return { rgb, width: w, height: h };
  const swap = orientation >= 5;
  const dw = swap ? h : w;
  const dh = swap ? w : h;
  const out = new Uint16Array(dw * dh * 3);
  for (let y = 0; y < dh; y++) {
    for (let x = 0; x < dw; x++) {
      let sx = x;
      let sy = y;
      switch (orientation) {
        case 2:
          sx = w - 1 - x;
          sy = y;
          break;
        case 3:
          sx = w - 1 - x;
          sy = h - 1 - y;
          break;
        case 4:
          sx = x;
          sy = h - 1 - y;
          break;
        case 5:
          sx = y;
          sy = x;
          break;
        case 6:
          sx = y;
          sy = h - 1 - x;
          break;
        case 7:
          sx = w - 1 - y;
          sy = h - 1 - x;
          break;
        case 8:
          sx = w - 1 - y;
          sy = x;
          break;
        default:
          break;
      }
      const dp = (y * dw + x) * 3;
      const sp = (sy * w + sx) * 3;
      out[dp] = rgb[sp]!;
      out[dp + 1] = rgb[sp + 1]!;
      out[dp + 2] = rgb[sp + 2]!;
    }
  }
  return { rgb: out, width: dw, height: dh };
}

export function to8bit(rgb: Uint16Array, w: number, h: number): Uint8Array {
  const work = new Float32Array(rgb.length);
  for (let i = 0; i < rgb.length; i++) work[i] = rgb[i]!;
  const out = new Uint8Array(rgb.length);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      for (let c = 0; c < 3; c++) {
        const i = (y * w + x) * 3 + c;
        const v = work[i]!;
        let q = Math.round(v / 257);
        if (q < 0) q = 0;
        else if (q > 255) q = 255;
        out[i] = q;
        const err = v - q * 257;
        if (x + 1 < w) work[i + 3]! += (err * 7) / 16;
        if (y + 1 < h) {
          if (x > 0) work[i + w * 3 - 3]! += (err * 3) / 16;
          work[i + w * 3]! += (err * 5) / 16;
          if (x + 1 < w) work[i + w * 3 + 3]! += err / 16;
        }
      }
    }
  }
  return out;
}

async function deflateRaw(bytes: Uint8Array): Promise<Uint8Array | null> {
  if (typeof CompressionStream === "undefined") return null;
  try {
    const stream = new Blob([
      bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
    ])
      .stream()
      .pipeThrough(new CompressionStream("deflate"));
    const buf = await new Response(stream).arrayBuffer();
    return new Uint8Array(buf);
  } catch {
    return null;
  }
}

/** Lossless TIFF. 16-bit is written as integer samples; 8-bit is dithered from the 16-bit master. */
export async function encodeTiff(
  rgb: Uint16Array,
  w: number,
  h: number,
  depth: 8 | 16,
): Promise<Uint8Array> {
  const rowsPerStrip = 64;
  const stripCount = Math.ceil(h / rowsPerStrip);
  const sampleBytes = depth === 16 ? 2 : 1;
  const rowBytes = w * 3 * sampleBytes;
  const eight = depth === 8 ? to8bit(rgb, w, h) : null;
  const rawStrips: Uint8Array[] = [];
  for (let s = 0; s < stripCount; s++) {
    const y0 = s * rowsPerStrip;
    const rows = Math.min(rowsPerStrip, h - y0);
    const raw = new Uint8Array(rows * rowBytes);
    if (depth === 16) {
      const view = new DataView(raw.buffer);
      for (let row = 0; row < rows; row++) {
        const src = ((y0 + row) * w) * 3;
        const dst = row * rowBytes;
        for (let i = 0; i < w * 3; i++) view.setUint16(dst + i * 2, rgb[src + i]!, true);
      }
    } else {
      raw.set(eight!.subarray((y0 * w) * 3, ((y0 + rows) * w) * 3));
    }
    rawStrips.push(raw);
  }

  const strips = rawStrips;
  const compression = 1;

  const software = "VinHDR\0";
  const nTags = 14;
  const ifdBytes = 2 + nTags * 12 + 4;
  const bitsBytes = 6;
  const xresBytes = 8;
  const yresBytes = 8;
  const softBytes = software.length;
  const offsetsBytes = stripCount * 4;
  const countsBytes = stripCount * 4;
  let extra = bitsBytes + xresBytes + yresBytes + softBytes + offsetsBytes + countsBytes;
  if (extra % 2) extra += 1;
  const header = 8 + ifdBytes + extra;
  let dataBytes = 0;
  for (const s of strips) dataBytes += s.length;
  const file = new Uint8Array(header + dataBytes);
  const view = new DataView(file.buffer);
  file[0] = 0x49;
  file[1] = 0x49;
  view.setUint16(2, 42, true);
  view.setUint32(4, 8, true);
  view.setUint16(8, nTags, true);

  let cursor = 8 + ifdBytes;
  const bitsAt = cursor;
  view.setUint16(cursor, depth, true);
  view.setUint16(cursor + 2, depth, true);
  view.setUint16(cursor + 4, depth, true);
  cursor += 6;
  const xresAt = cursor;
  view.setUint32(cursor, 72, true);
  view.setUint32(cursor + 4, 1, true);
  cursor += 8;
  const yresAt = cursor;
  view.setUint32(cursor, 72, true);
  view.setUint32(cursor + 4, 1, true);
  cursor += 8;
  const softAt = cursor;
  for (let i = 0; i < software.length; i++) file[cursor + i] = software.charCodeAt(i);
  cursor += software.length;
  if (cursor % 2) cursor += 1;
  const stripOffAt = cursor;
  cursor += offsetsBytes;
  const stripCntAt = cursor;
  cursor += countsBytes;

  let dataAt = header;
  for (let s = 0; s < stripCount; s++) {
    view.setUint32(stripOffAt + s * 4, dataAt, true);
    view.setUint32(stripCntAt + s * 4, strips[s]!.length, true);
    file.set(strips[s]!, dataAt);
    dataAt += strips[s]!.length;
  }

  const tags: [number, number, number, number][] = [
    [256, 4, 1, w],
    [257, 4, 1, h],
    [258, 3, 3, bitsAt],
    [259, 3, 1, compression],
    [262, 3, 1, 2],
    [273, 4, stripCount, stripCount === 1 ? view.getUint32(stripOffAt, true) : stripOffAt],
    [277, 3, 1, 3],
    [278, 4, 1, rowsPerStrip],
    [279, 4, stripCount, stripCount === 1 ? strips[0]!.length : stripCntAt],
    [282, 5, 1, xresAt],
    [283, 5, 1, yresAt],
    [296, 3, 1, 2],
    [305, 2, software.length, softAt],
    [317, 3, 1, 1],
  ];
  let pos = 10;
  for (const [tag, type, count, value] of tags) {
    view.setUint16(pos, tag, true);
    view.setUint16(pos + 2, type, true);
    view.setUint32(pos + 4, count, true);
    if (type === 3 && count === 1) {
      view.setUint16(pos + 8, value, true);
      view.setUint16(pos + 10, 0, true);
    } else {
      view.setUint32(pos + 8, value, true);
    }
    pos += 12;
  }
  view.setUint32(pos, 0, true);
  return file;
}

/** 16-bit samples are 8-bit values scaled by 257. The file is filled in place, without a second full-frame copy. */
export async function encodeTiffFromU8(
  src: Uint8Array,
  w: number,
  h: number,
  depth: 8 | 16,
): Promise<Uint8Array> {
  const rowsPerStrip = 64;
  const stripCount = Math.ceil(h / rowsPerStrip);
  const sampleBytes = depth === 16 ? 2 : 1;
  const rowBytes = w * 3 * sampleBytes;
  const software = "VinHDR\0";
  const nTags = 14;
  const ifdBytes = 2 + nTags * 12 + 4;
  const bitsBytes = 6;
  const xresBytes = 8;
  const yresBytes = 8;
  const softBytes = software.length;
  const offsetsBytes = stripCount * 4;
  const countsBytes = stripCount * 4;
  let extra = bitsBytes + xresBytes + yresBytes + softBytes + offsetsBytes + countsBytes;
  if (extra % 2) extra += 1;
  const header = 8 + ifdBytes + extra;
  const file = new Uint8Array(header + h * rowBytes);
  const view = new DataView(file.buffer);
  file[0] = 0x49;
  file[1] = 0x49;
  view.setUint16(2, 42, true);
  view.setUint32(4, 8, true);
  view.setUint16(8, nTags, true);

  let cursor = 8 + ifdBytes;
  const bitsAt = cursor;
  view.setUint16(cursor, depth, true);
  view.setUint16(cursor + 2, depth, true);
  view.setUint16(cursor + 4, depth, true);
  cursor += 6;
  const xresAt = cursor;
  view.setUint32(cursor, 72, true);
  view.setUint32(cursor + 4, 1, true);
  cursor += 8;
  const yresAt = cursor;
  view.setUint32(cursor, 72, true);
  view.setUint32(cursor + 4, 1, true);
  cursor += 8;
  const softAt = cursor;
  for (let i = 0; i < software.length; i++) file[cursor + i] = software.charCodeAt(i);
  cursor += software.length;
  if (cursor % 2) cursor += 1;
  const stripOffAt = cursor;
  cursor += offsetsBytes;
  const stripCntAt = cursor;

  let dataAt = header;
  for (let s = 0; s < stripCount; s++) {
    const y0 = s * rowsPerStrip;
    const rows = Math.min(rowsPerStrip, h - y0);
    const bytes = rows * rowBytes;
    view.setUint32(stripOffAt + s * 4, dataAt, true);
    view.setUint32(stripCntAt + s * 4, bytes, true);
    if (depth === 16) {
      for (let row = 0; row < rows; row++) {
        const sp = (y0 + row) * w * 3;
        const dp = dataAt + row * rowBytes;
        for (let i = 0; i < w * 3; i++) view.setUint16(dp + i * 2, src[sp + i]! * 257, true);
      }
    } else {
      file.set(src.subarray(y0 * w * 3, (y0 + rows) * w * 3), dataAt);
    }
    dataAt += bytes;
  }

  const tags: [number, number, number, number][] = [
    [256, 4, 1, w],
    [257, 4, 1, h],
    [258, 3, 3, bitsAt],
    [259, 3, 1, 1],
    [262, 3, 1, 2],
    [273, 4, stripCount, stripCount === 1 ? view.getUint32(stripOffAt, true) : stripOffAt],
    [277, 3, 1, 3],
    [278, 4, 1, rowsPerStrip],
    [279, 4, stripCount, stripCount === 1 ? view.getUint32(stripCntAt, true) : stripCntAt],
    [282, 5, 1, xresAt],
    [283, 5, 1, yresAt],
    [296, 3, 1, 2],
    [305, 2, software.length, softAt],
    [317, 3, 1, 1],
  ];
  let pos = 10;
  for (const [tag, type, count, value] of tags) {
    view.setUint16(pos, tag, true);
    view.setUint16(pos + 2, type, true);
    view.setUint32(pos + 4, count, true);
    if (type === 3 && count === 1) {
      view.setUint16(pos + 8, value, true);
      view.setUint16(pos + 10, 0, true);
    } else {
      view.setUint32(pos + 8, value, true);
    }
    pos += 12;
  }
  view.setUint32(pos, 0, true);
  return file;
}
