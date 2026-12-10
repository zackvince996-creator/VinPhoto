function readU16(b: Uint8Array, o: number, le: boolean): number {
  if (o + 2 > b.length) return 0;
  return le ? b[o] | (b[o + 1] << 8) : (b[o] << 8) | b[o + 1];
}

function readU32(b: Uint8Array, o: number, le: boolean): number {
  if (o + 4 > b.length) return 0;
  return le
    ? (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0
    : ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
}

function readAscii(b: Uint8Array, type: number, count: number, valOff: number, le: boolean): string | null {
  if (type !== 2 || count <= 1 || count > 64) return null;
  let start = valOff;
  if (count > 4) start = readU32(b, valOff, le);
  if (start < 0 || start + count > b.length) return null;
  let s = "";
  for (let i = 0; i < count; i++) {
    const c = b[start + i];
    if (c === 0) break;
    s += String.fromCharCode(c);
  }
  return s;
}

function dateToMs(s: string): number | null {
  const m = /^(\d{4}):(\d{2}):(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/.exec(s);
  if (!m) return null;
  const ms = new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime();
  return Number.isFinite(ms) ? ms : null;
}

function walkIfd(b: Uint8Array, ifdOff: number, le: boolean, depth: number): string | null {
  if (depth > 4 || ifdOff <= 0 || ifdOff + 2 > b.length) return null;
  const n = readU16(b, ifdOff, le);
  if (n <= 0 || n > 80) return null;
  let date: string | null = null;
  let exifPtr = 0;
  for (let i = 0; i < n; i++) {
    const e = ifdOff + 2 + i * 12;
    if (e + 12 > b.length) break;
    const tag = readU16(b, e, le);
    const type = readU16(b, e + 2, le);
    const count = readU32(b, e + 4, le);
    if (tag === 0x0132 || tag === 0x9003 || tag === 0x9004) {
      const s = readAscii(b, type, count, e + 8, le);
      if (s && /^\d{4}:/.test(s)) date = s;
    }
    if (tag === 0x8769 && count === 1) exifPtr = readU32(b, e + 8, le);
  }
  if (date) return date;
  if (exifPtr) return walkIfd(b, exifPtr, le, depth + 1);
  return null;
}

export function parseCaptureTime(bytes: Uint8Array): number | null {
  if (bytes.length < 8) return null;
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    let p = 2;
    while (p + 4 < bytes.length) {
      if (bytes[p] !== 0xff) {
        p++;
        continue;
      }
      const marker = bytes[p + 1];
      if (marker === 0xda || marker === 0xd9) break;
      const len = (bytes[p + 2] << 8) | bytes[p + 3];
      if (len < 2) break;
      if (marker === 0xe1 && len > 14) {
        if (
          bytes[p + 4] === 0x45 &&
          bytes[p + 5] === 0x78 &&
          bytes[p + 6] === 0x69 &&
          bytes[p + 7] === 0x66
        ) {
          const s = walkTiff(bytes.subarray(p + 10, p + 2 + len));
          if (s) return dateToMs(s);
        }
      }
      p += 2 + len;
    }
    return null;
  }
  const s = walkTiff(bytes);
  return s ? dateToMs(s) : null;
}

function walkTiff(bytes: Uint8Array): string | null {
  if (bytes.length < 8) return null;
  const le = bytes[0] === 0x49 && bytes[1] === 0x49;
  const be = bytes[0] === 0x4d && bytes[1] === 0x4d;
  if (!le && !be) return null;
  if (readU16(bytes, 2, le) !== 42) return null;
  const off = readU32(bytes, 4, le);
  return walkIfd(bytes, off, le, 0);
}

export function parsePixelSize(bytes: Uint8Array): { width: number | null; height: number | null } {
  if (bytes.length >= 24 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return { width: readU32(bytes, 16, false), height: readU32(bytes, 20, false) };
  }
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    let p = 2;
    while (p + 9 < bytes.length) {
      if (bytes[p] !== 0xff) {
        p++;
        continue;
      }
      const marker = bytes[p + 1];
      if (marker === 0xda || marker === 0xd9) break;
      const len = (bytes[p + 2] << 8) | bytes[p + 3];
      if (len < 2) break;
      if (marker >= 0xc0 && marker <= 0xc3) {
        return {
          height: (bytes[p + 5] << 8) | bytes[p + 6],
          width: (bytes[p + 7] << 8) | bytes[p + 8],
        };
      }
      p += 2 + len;
    }
  }
  const le = bytes[0] === 0x49 && bytes[1] === 0x49;
  const be = bytes[0] === 0x4d && bytes[1] === 0x4d;
  if ((le || be) && bytes.length > 16 && readU16(bytes, 2, le) === 42) {
    const off = readU32(bytes, 4, le);
    const n = readU16(bytes, off, le);
    let width: number | null = null;
    let height: number | null = null;
    if (n > 0 && n < 80) {
      for (let i = 0; i < n; i++) {
        const e = off + 2 + i * 12;
        if (e + 12 > bytes.length) break;
        const tag = readU16(bytes, e, le);
        const type = readU16(bytes, e + 2, le);
        const count = readU32(bytes, e + 4, le);
        if (count !== 1) continue;
        const v = type === 3 ? readU16(bytes, e + 8, le) : readU32(bytes, e + 8, le);
        if (tag === 256) width = v;
        if (tag === 257) height = v;
      }
    }
    return { width, height };
  }
  return { width: null, height: null };
}

export async function probeHeader(
  file: File,
  deep: boolean,
): Promise<{ time: number | null; width: number | null; height: number | null }> {
  const first = Math.min(file.size, 256 * 1024);
  const head = new Uint8Array(await file.slice(0, first).arrayBuffer());
  let time = parseCaptureTime(head);
  let dim = parsePixelSize(head);
  if (deep && (!time || !dim.width) && file.size > first) {
    const more = new Uint8Array(await file.slice(0, Math.min(file.size, 2 * 1024 * 1024)).arrayBuffer());
    time = time ?? parseCaptureTime(more);
    if (!dim.width) dim = parsePixelSize(more);
  }
  return { time, width: dim.width, height: dim.height };
}
