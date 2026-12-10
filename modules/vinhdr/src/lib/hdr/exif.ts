export type ExifInfo = {
  orientation: number;
  shutter: number | null;
  iso: number | null;
  fnumber: number | null;
  make: string | null;
  model: string | null;
};

const EMPTY: ExifInfo = {
  orientation: 1,
  shutter: null,
  iso: null,
  fnumber: null,
  make: null,
  model: null,
};

export function parseJpegExif(bytes: Uint8Array): ExifInfo {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return { ...EMPTY };
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let o = 2;
  while (o + 4 < bytes.length && o < 2_000_000) {
    if (bytes[o] !== 0xff) {
      o++;
      continue;
    }
    const marker = bytes[o + 1]!;
    if (marker === 0xda || marker === 0xd9) break;
    if (marker === 0x00 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) {
      o += 2;
      continue;
    }
    const len = view.getUint16(o + 2, false);
    if (len < 2 || o + 2 + len > bytes.length) break;
    if (marker === 0xe1 && len > 14) {
      const start = o + 4;
      if (
        bytes[start] === 0x45 &&
        bytes[start + 1] === 0x78 &&
        bytes[start + 2] === 0x69 &&
        bytes[start + 3] === 0x66 &&
        bytes[start + 4] === 0 &&
        bytes[start + 5] === 0
      ) {
        return readExifTiff(bytes.subarray(start + 6, o + 2 + len));
      }
    }
    o += 2 + len;
  }
  return { ...EMPTY };
}

function readExifTiff(tiff: Uint8Array): ExifInfo {
  const info: ExifInfo = { ...EMPTY };
  if (tiff.length < 8) return info;
  const le = tiff[0] === 0x49 && tiff[1] === 0x49;
  if (!le && !(tiff[0] === 0x4d && tiff[1] === 0x4d)) return info;
  const view = new DataView(tiff.buffer, tiff.byteOffset, tiff.byteLength);
  if (view.getUint16(2, le) !== 42) return info;
  const readIfd = (offset: number, intoExif: boolean) => {
    if (offset < 0 || offset + 2 > tiff.length) return;
    const count = view.getUint16(offset, le);
    for (let i = 0; i < count; i++) {
      const e = offset + 2 + i * 12;
      if (e + 12 > tiff.length) break;
      const tag = view.getUint16(e, le);
      const type = view.getUint16(e + 2, le);
      const n = view.getUint32(e + 4, le);
      const value = readValue(view, tiff, e + 8, type, n, le);
      if (!intoExif && tag === 0x0112 && typeof value === "number") info.orientation = value || 1;
      if (!intoExif && tag === 0x010f && typeof value === "string") info.make = value;
      if (!intoExif && tag === 0x0110 && typeof value === "string") info.model = value;
      if (!intoExif && tag === 0x8769 && typeof value === "number") readIfd(value, true);
      if (intoExif && tag === 0x829a && typeof value === "number") info.shutter = value;
      if (intoExif && tag === 0x829d && typeof value === "number") info.fnumber = value;
      if (intoExif && tag === 0x8827 && typeof value === "number") info.iso = value;
      if (intoExif && tag === 0x0112 && typeof value === "number" && info.orientation === 1) {
        info.orientation = value || 1;
      }
    }
  };
  readIfd(view.getUint32(4, le), false);
  return info;
}

function readValue(
  view: DataView,
  bytes: Uint8Array,
  at: number,
  type: number,
  count: number,
  le: boolean,
): number | string | null {
  const size = typeSize(type);
  if (!size || count < 1) return null;
  const total = size * count;
  let off = at;
  if (total > 4) {
    off = view.getUint32(at, le);
    if (off < 0 || off + total > bytes.length) return null;
  }
  if (type === 2) {
    const end = Math.min(bytes.length, off + count);
    let s = "";
    for (let i = off; i < end; i++) {
      if (bytes[i] === 0) break;
      s += String.fromCharCode(bytes[i]!);
    }
    return s.trim();
  }
  if (type === 5 || type === 10) {
    const num = type === 5 ? view.getUint32(off, le) : view.getInt32(off, le);
    const den = type === 5 ? view.getUint32(off + 4, le) : view.getInt32(off + 4, le);
    if (!den) return 0;
    return num / den;
  }
  if (type === 3) return view.getUint16(off, le);
  if (type === 4) return view.getUint32(off, le);
  if (type === 1) return bytes[off] ?? 0;
  return null;
}

function typeSize(type: number): number {
  switch (type) {
    case 1:
    case 2:
    case 6:
    case 7:
      return 1;
    case 3:
    case 8:
      return 2;
    case 4:
    case 9:
    case 11:
      return 4;
    case 5:
    case 10:
    case 12:
      return 8;
    default:
      return 0;
  }
}
