import UTIF from "utif";

/** Inverse of Sony's cube-mod-249 maker-note cipher (ExifTool Decipher). */
const SONY_DECIPHER = Uint8Array.from([
  0, 1, 50, 177, 10, 14, 135, 40, 2, 204, 202, 173, 27, 220, 8, 237, 100, 134, 240, 79, 140, 108, 184, 203, 105, 196, 44, 3, 151, 182, 147, 124, 20, 243, 226, 62, 48, 142, 215, 96, 28, 161, 171, 55, 236, 117, 190, 35, 21, 106, 89, 63, 208, 185, 150, 181, 80, 39, 136, 227, 129, 148, 224, 192, 4, 92, 198, 232, 95, 75, 112, 56, 159, 130, 128, 81, 43, 197, 69, 73, 155, 33, 82, 83, 84, 133, 11, 93, 97, 218, 123, 85, 38, 36, 7, 110, 54, 91, 71, 183, 217, 74, 162, 223, 191, 18, 37, 188, 30, 127, 86, 234, 16, 230, 207, 103, 77, 60, 145, 131, 225, 49, 179, 111, 244, 5, 138, 70, 200, 24, 118, 104, 189, 172, 146, 42, 19, 233, 15, 163, 122, 219, 61, 212, 231, 58, 26, 87, 175, 32, 66, 178, 158, 195, 139, 242, 213, 211, 164, 126, 31, 152, 156, 238, 116, 165, 166, 167, 216, 94, 176, 180, 52, 206, 168, 121, 119, 90, 193, 137, 174, 154, 17, 51, 157, 245, 57, 25, 101, 120, 22, 113, 210, 169, 68, 99, 64, 41, 186, 160, 143, 228, 214, 59, 132, 13, 194, 78, 88, 221, 153, 34, 107, 201, 187, 23, 6, 229, 125, 102, 67, 98, 246, 205, 53, 144, 46, 65, 141, 109, 170, 9, 115, 149, 12, 241, 29, 222, 76, 47, 45, 247, 209, 114, 235, 239, 72, 199, 248, 249, 250, 251, 252, 253, 254, 255,
]);

const TAG9400_PREFIX = new Set([0x23, 0x24, 0x26, 0x28, 0x31, 0x32, 0x33, 0x41, 0x43]);

export { SONY_DECIPHER };

/** Official still sizes. LibRaw 0.22 does not know ILCE-7RM6 and reports the padded raw width. */
const KNOWN: { test: RegExp; frames: [number, number][] }[] = [
  { test: /7RM6/i, frames: [[9984, 6656], [6528, 4352], [4992, 3328]] },
];

export type CaptureMeta = {
  model: string;
  exifWidth: number | null;
  exifHeight: number | null;
  mark: string | null;
  burst: string | null;
};

export type OutputFrame = { width: number; height: number; x0: number; y0: number };

const EMPTY: CaptureMeta = { model: "", exifWidth: null, exifHeight: null, mark: null, burst: null };

function u32(bytes: Uint8Array, offset: number): number {
  return (
    (bytes[offset]! |
      (bytes[offset + 1]! << 8) |
      (bytes[offset + 2]! << 16) |
      (bytes[offset + 3]! << 24)) >>>
    0
  );
}

export function decipherSony(bytes: Uint8Array): Uint8Array {
  const out = new Uint8Array(bytes.length);
  for (let i = 0; i < bytes.length; i++) out[i] = SONY_DECIPHER[bytes[i]!]!;
  return out;
}

function modeLabel(mode: number): string | null {
  if (mode === 20) return "降噪拍摄";
  if (mode === 8) return "手持夜景";
  if (mode === 9) return "HDR连拍";
  return null;
}

function burstText(label: string, index: number | null, count: number | null): { mark: string; burst: string } {
  const indexed = index && count && index > 0 && count > 1 && index <= count ? `${label} ${index}/${count}` : label;
  return { mark: indexed, burst: label };
}

/** Tag9400c, used by ILCE-7RM6 (enciphered first byte 0x43) and other recent bodies. */
export function burstFrom9400(raw: Uint8Array): { mark: string; burst: string } | null {
  if (raw.length < 0x20 || !TAG9400_PREFIX.has(raw[0]!)) return null;
  const plain = decipherSony(raw);
  const mode = plain[0x09] ?? 0;
  const label = modeLabel(mode);
  if (!label) return null;
  const count = u32(plain, 0x12) + 1;
  const index = u32(plain, 0x1a) + 1;
  if (count > 64 || index > 64) return burstText(label, null, null);
  return burstText(label, index, count);
}

/** Tag9416. ILCE-7RM6 shifts offsets after byte 0 by +4. */
export function burstFrom9416(raw: Uint8Array, model: string): { mark: string; burst: string } | null {
  const shift = /7RM6|7M5/i.test(model) ? 4 : 0;
  if (raw.length < 0x2b + shift + 1) return null;
  const plain = decipherSony(raw);
  const mode = plain[0x2b + shift] ?? 0;
  const label = modeLabel(mode);
  if (!label) return null;
  const count = raw.length >= 0x1d + shift + 4 ? u32(plain, 0x1d + shift) + 1 : 0;
  return burstText(label, null, count > 1 && count <= 64 ? count : null);
}

function asBytes(value: unknown): Uint8Array | null {
  if (value instanceof Uint8Array && value.length > 0) return value;
  return null;
}

function asNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) return value;
  if (Array.isArray(value) && typeof value[0] === "number" && value[0] > 0) return value[0];
  return null;
}

function ascii(value: unknown): string {
  if (typeof value === "string") return value.replace(/\0+$/, "").trim();
  if (Array.isArray(value) && typeof value[0] === "string") return value[0].replace(/\0+$/, "").trim();
  return "";
}

function exifTiff(bytes: Uint8Array): Uint8Array | null {
  if (bytes.length > 8 && (bytes[0] === 0x49 || bytes[0] === 0x4d)) return bytes;
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  let offset = 2;
  while (offset + 4 < bytes.length) {
    if (bytes[offset] !== 0xff) break;
    const marker = bytes[offset + 1]!;
    if (marker === 0xda || marker === 0xd9) break;
    const size = (bytes[offset + 2]! << 8) | bytes[offset + 3]!;
    if (size < 2) break;
    if (marker === 0xe1 && size > 16) {
      const start = offset + 4;
      if (
        bytes[start] === 0x45 &&
        bytes[start + 1] === 0x78 &&
        bytes[start + 2] === 0x69 &&
        bytes[start + 3] === 0x66 &&
        bytes[start + 4] === 0 &&
        bytes[start + 5] === 0
      ) {
        return bytes.subarray(start + 6, offset + 2 + size);
      }
    }
    offset += 2 + size;
  }
  return null;
}

function sonyTags(note: Uint8Array): Map<number, Uint8Array> | null {
  let ifdAt = 0;
  if (note.length > 16 && note[0] === 0x53 && note[1] === 0x4f && note[2] === 0x4e && note[3] === 0x59) ifdAt = 12;
  if (ifdAt + 2 > note.length) return null;
  const view = new DataView(note.buffer, note.byteOffset, note.byteLength);
  const count = view.getUint16(ifdAt, true);
  if (count === 0 || count > 400) return null;
  const tags = new Map<number, Uint8Array>();
  for (let i = 0; i < count; i++) {
    const entry = ifdAt + 2 + i * 12;
    if (entry + 12 > note.length) break;
    const tag = view.getUint16(entry, true);
    const type = view.getUint16(entry + 2, true);
    const num = view.getUint32(entry + 4, true);
    const unit = type === 3 ? 2 : type === 4 ? 4 : type === 1 || type === 2 || type === 7 ? 1 : 0;
    const bytes = unit * num;
    if (!bytes || bytes > 8_000_000) continue;
    const at = bytes <= 4 ? entry + 8 : view.getUint32(entry + 8, true);
    if (at + bytes > note.length) continue;
    tags.set(tag, note.subarray(at, at + bytes));
  }
  return tags;
}

export function readCaptureMeta(bytes: Uint8Array): CaptureMeta {
  const tiff = exifTiff(bytes);
  if (!tiff) return EMPTY;
  let ifds;
  try {
    ifds = UTIF.decode(tiff);
  } catch {
    return EMPTY;
  }
  const root = ifds[0];
  if (!root) return EMPTY;
  const exif = root.exifIFD;
  const model = ascii(root.t272) || ascii(exif?.t272);
  const exifWidth = asNumber(exif?.t40962);
  const exifHeight = asNumber(exif?.t40963);
  const note = asBytes(exif?.t37500);
  let found: { mark: string; burst: string } | null = null;
  if (note) {
    const tags = sonyTags(note);
    const tag9400 = tags?.get(0x9400) ?? null;
    const tag9416 = tags?.get(0x9416) ?? null;
    if (tag9400) found = burstFrom9400(tag9400);
    if (!found && tag9416) found = burstFrom9416(tag9416, model);
  }
  return {
    model,
    exifWidth,
    exifHeight,
    mark: found?.mark ?? null,
    burst: found?.burst ?? null,
  };
}

function orient(width: number, height: number, decodedW: number, decodedH: number): [number, number] {
  if (width === height || decodedW === decodedH) return [width, height];
  if (decodedW > decodedH !== width > height) return [height, width];
  return [width, height];
}

function place(decodedW: number, decodedH: number, width: number, height: number): OutputFrame | null {
  const [tw, th] = orient(width, height, decodedW, decodedH);
  if (tw > decodedW || th > decodedH || tw < 64 || th < 64) return null;
  const dw = decodedW - tw;
  const dh = decodedH - th;
  if (dw === 0 && dh === 0) return { width: decodedW, height: decodedH, x0: 0, y0: 0 };
  if (dw > decodedW * 0.12 || dh > decodedH * 0.12) return null;
  return { width: tw, height: th, x0: Math.floor(dw / 2), y0: Math.floor(dh / 2) };
}

function modelKnown(model: string): boolean {
  return /7RM6/i.test(model);
}

function modelOpen(model: string): boolean {
  const trimmed = model.trim();
  return trimmed === "" || /^unknown$/i.test(trimmed);
}

/** Crop padded sensor borders down to the size Sony actually writes. */
export function fitOutput(decodedW: number, decodedH: number, meta: CaptureMeta): OutputFrame {
  const full = { width: decodedW, height: decodedH, x0: 0, y0: 0 };
  if (decodedW < 32 || decodedH < 32) return full;
  const knownModel = modelKnown(meta.model);
  const open = modelOpen(meta.model);
  let known: OutputFrame | null = null;
  if (knownModel || open) {
    for (const row of KNOWN) {
      if (!knownModel && !row.test.test("ILCE-7RM6")) continue;
      if (knownModel && !row.test.test(meta.model)) continue;
      for (const [w, h] of row.frames) {
        const fit = place(decodedW, decodedH, w, h);
        if (!fit) continue;
        const padW = (decodedW - fit.width) / decodedW;
        const padH = (decodedH - fit.height) / decodedH;
        if (open && !knownModel && (padW < 0.008 || padH < 0.008 || padW > 0.1 || padH > 0.1)) continue;
        if (!known || fit.width * fit.height > known.width * known.height) known = fit;
      }
    }
  }
  const exif =
    meta.exifWidth && meta.exifHeight ? place(decodedW, decodedH, meta.exifWidth, meta.exifHeight) : null;
  if (known && exif && known.width * known.height < exif.width * exif.height) return known;
  return exif ?? known ?? full;
}

export function cropRgb(rgb: Uint16Array, width: number, height: number, frame: OutputFrame): Uint16Array {
  if (frame.x0 === 0 && frame.y0 === 0 && frame.width === width && frame.height === height) return rgb;
  const out = new Uint16Array(frame.width * frame.height * 3);
  for (let y = 0; y < frame.height; y++) {
    const src = ((frame.y0 + y) * width + frame.x0) * 3;
    out.set(rgb.subarray(src, src + frame.width * 3), y * frame.width * 3);
  }
  return out;
}
