import type { Rgb16 } from "@/lib/vin/types";

type Entry = [tag: number, type: number, count: number, value: number];

export function encodeTiffRgb(rgb: Uint16Array, width: number, height: number, bits: 8 | 16): Uint8Array {
  const rowsPerStrip = 32;
  const strips = Math.ceil(height / rowsPerStrip);
  const bytesPerStrip: number[] = [];
  const bpp = bits === 16 ? 6 : 3;
  for (let s = 0; s < strips; s++) {
    const rows = Math.min(rowsPerStrip, height - s * rowsPerStrip);
    bytesPerStrip.push(rows * width * bpp);
  }
  const software = "VinTrail\0";
  const ifdStart = 8;
  const entries: Entry[] = [];
  const extraStart = () => {
    const ifdBytes = 2 + 13 * 12 + 4;
    return ifdStart + ifdBytes;
  };
  let extra = extraStart();
  const bitsPos = extra;
  extra += 8;
  const xresPos = extra;
  extra += 8;
  const yresPos = extra;
  extra += 8;
  const stripOffPos = extra;
  extra += strips * 4;
  const stripCntPos = extra;
  extra += strips * 4;
  const softPos = extra;
  extra += software.length;
  if (extra & 1) extra++;
  const dataPos = extra;

  entries.push(
    [256, 4, 1, width],
    [257, 4, 1, height],
    [258, 3, 3, bitsPos],
    [259, 3, 1, 1],
    [262, 3, 1, 2],
    [273, 4, strips, strips === 1 ? dataPos : stripOffPos],
    [277, 3, 1, 3],
    [278, 4, 1, rowsPerStrip],
    [279, 4, strips, strips === 1 ? bytesPerStrip[0] : stripCntPos],
    [282, 5, 1, xresPos],
    [283, 5, 1, yresPos],
    [296, 3, 1, 2],
    [305, 2, software.length, softPos],
  );

  const dataBytes = bytesPerStrip.reduce((a, b) => a + b, 0);
  const buf = new Uint8Array(dataPos + dataBytes);
  const view = new DataView(buf.buffer);
  buf[0] = 0x49;
  buf[1] = 0x49;
  view.setUint16(2, 42, true);
  view.setUint32(4, ifdStart, true);
  view.setUint16(ifdStart, entries.length, true);
  let ep = ifdStart + 2;
  for (const [tag, type, count, value] of entries) {
    view.setUint16(ep, tag, true);
    view.setUint16(ep + 2, type, true);
    view.setUint32(ep + 4, count, true);
    view.setUint32(ep + 8, value, true);
    ep += 12;
  }
  view.setUint32(ep, 0, true);
  view.setUint16(bitsPos, bits, true);
  view.setUint16(bitsPos + 2, bits, true);
  view.setUint16(bitsPos + 4, bits, true);
  view.setUint32(xresPos, 72, true);
  view.setUint32(xresPos + 4, 1, true);
  view.setUint32(yresPos, 72, true);
  view.setUint32(yresPos + 4, 1, true);
  for (let i = 0; i < software.length; i++) buf[softPos + i] = software.charCodeAt(i);

  if (strips > 1) {
    let cursor = dataPos;
    for (let s = 0; s < strips; s++) {
      view.setUint32(stripOffPos + s * 4, cursor, true);
      view.setUint32(stripCntPos + s * 4, bytesPerStrip[s], true);
      cursor += bytesPerStrip[s];
    }
  }

  let cursor = dataPos;
  if (bits === 16) {
    for (let i = 0; i < rgb.length; i++) {
      view.setUint16(cursor, rgb[i], true);
      cursor += 2;
    }
  } else {
    for (let i = 0; i < rgb.length; i++) {
      buf[cursor++] = Math.max(0, Math.min(255, Math.round(rgb[i] / 257)));
    }
  }
  return buf;
}

type TiffIfd = {
  width?: number;
  height?: number;
  data?: Uint8Array;
  t258?: number[];
  t262?: number[];
  t274?: number[];
  t277?: number[];
  t284?: number[];
};

export async function decodeTiffRgb(buffer: ArrayBuffer): Promise<Rgb16> {
  const UTIF = (await import("utif")).default;
  const ifds = UTIF.decode(buffer);
  const ifd = ifds[0];
  if (!ifd) throw new Error("无法解析 TIFF");
  const photo = ifd.t262?.[0];
  if (photo === 32803) throw new Error("这是未去马赛克的 RAW，请按 RAW 导入");
  if (ifd.t284?.[0] === 2) throw new Error("不支持平面分开的 TIFF");
  UTIF.decodeImage(buffer, ifd);
  const width = ifd.width ?? 0;
  const height = ifd.height ?? 0;
  if (!width || !height) throw new Error("TIFF 缺少尺寸");
  const samples = ifd.t277?.[0] ?? ifd.t258?.length ?? 3;
  const bits = ifd.t258?.[0] ?? 8;
  const raw = ifd.data;
  let rgb: Rgb16;
  if (raw && bits >= 16 && raw.length >= width * height * samples * 2) {
    const out = new Uint16Array(width * height * 3);
    const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
    const le = new Uint8Array(buffer)[0] === 0x49;
    for (let p = 0; p < width * height; p++) {
      for (let c = 0; c < 3; c++) {
        const srcC = Math.min(c, samples - 1);
        out[p * 3 + c] = view.getUint16((p * samples + srcC) * 2, le);
      }
    }
    rgb = { width, height, data: out };
  } else {
    const rgba = UTIF.toRGBA8(ifd);
    const out = new Uint16Array(width * height * 3);
    for (let p = 0, j = 0; p < width * height; p++, j += 4) {
      out[p * 3] = rgba[j] * 257;
      out[p * 3 + 1] = rgba[j + 1] * 257;
      out[p * 3 + 2] = rgba[j + 2] * 257;
    }
    rgb = { width, height, data: out };
  }
  return orientRgb(rgb, ifd.t274?.[0] ?? 1);
}

function orientRgb(src: Rgb16, ori: number): Rgb16 {
  if (ori === 1 || !ori) return src;
  const { width: w, height: h, data } = src;
  if (ori === 3) {
    const out = new Uint16Array(data.length);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const s = ((h - 1 - y) * w + (w - 1 - x)) * 3;
        const d = (y * w + x) * 3;
        out[d] = data[s];
        out[d + 1] = data[s + 1];
        out[d + 2] = data[s + 2];
      }
    }
    return { width: w, height: h, data: out };
  }
  if (ori === 6 || ori === 8) {
    const out = new Uint16Array(data.length);
    const dw = h;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const dx = ori === 6 ? h - 1 - y : y;
        const dy = ori === 6 ? x : w - 1 - x;
        const s = (y * w + x) * 3;
        const d = (dy * dw + dx) * 3;
        out[d] = data[s];
        out[d + 1] = data[s + 1];
        out[d + 2] = data[s + 2];
      }
    }
    return { width: h, height: w, data: out };
  }
  return src;
}
