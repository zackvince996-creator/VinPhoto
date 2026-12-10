import { exposureRank, luma709 } from "./color.ts";
import { parseJpegExif, type ExifInfo } from "./exif.ts";
import { decodeTiff } from "./tiff.ts";

export type Kind = "jpeg" | "tiff" | "raw";

export type DecodedShot = {
  rgb: Uint16Array;
  width: number;
  height: number;
  kind: Kind;
  kindLabel: string;
  camera: string | null;
  shutter: number | null;
  iso: number | null;
  fnumber: number | null;
  ev: number | null;
  meanLuma: number;
};

function meanLuma(rgb: Uint16Array): number {
  const pixels = rgb.length / 3;
  const step = Math.max(1, Math.floor(pixels / 24000));
  let s = 0;
  let n = 0;
  for (let i = 0; i < pixels; i += step) {
    const p = i * 3;
    s += luma709(rgb[p]!, rgb[p + 1]!, rgb[p + 2]!);
    n++;
  }
  return s / Math.max(1, n) / 65535;
}

function finish(
  rgb: Uint16Array,
  width: number,
  height: number,
  kind: Kind,
  kindLabel: string,
  camera: string | null,
  exif: Pick<ExifInfo, "shutter" | "iso" | "fnumber">,
): DecodedShot {
  return {
    rgb,
    width,
    height,
    kind,
    kindLabel,
    camera,
    shutter: exif.shutter,
    iso: exif.iso,
    fnumber: exif.fnumber,
    ev: exposureRank(exif.iso, exif.shutter, exif.fnumber),
    meanLuma: meanLuma(rgb),
  };
}

const RAW_EXT = new Set([
  "3fr",
  "ari",
  "arq",
  "arw",
  "cr2",
  "cr3",
  "crw",
  "dcr",
  "dcs",
  "dng",
  "erf",
  "fff",
  "iiq",
  "k25",
  "kdc",
  "mef",
  "mos",
  "mrw",
  "nef",
  "nrw",
  "orf",
  "ori",
  "pef",
  "raf",
  "raw",
  "rw2",
  "rwl",
  "sr2",
  "srf",
  "srw",
  "x3f",
]);

function extOf(name: string): string {
  return name.toLowerCase().split(".").pop() ?? "";
}

function isClassicTiff(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 4 &&
    ((bytes[0] === 0x49 && bytes[1] === 0x49 && bytes[2] === 42 && bytes[3] === 0) ||
      (bytes[0] === 0x4d && bytes[1] === 0x4d && bytes[2] === 0 && bytes[3] === 42))
  );
}

function looksLikeRaw(name: string, bytes: Uint8Array): boolean {
  if (RAW_EXT.has(extOf(name))) return true;
  if (bytes.length >= 8 && bytes[0] === 0x46 && bytes[1] === 0x55 && bytes[2] === 0x4a && bytes[3] === 0x49) return true;
  if (bytes.length >= 12) {
    const box = String.fromCharCode(bytes[4]!, bytes[5]!, bytes[6]!, bytes[7]!);
    const brand = String.fromCharCode(bytes[8]!, bytes[9]!, bytes[10]!, bytes[11]!);
    if (box === "ftyp" && (brand === "crx " || brand.startsWith("crx"))) return true;
  }
  return false;
}

export function classify(name: string, bytes: Uint8Array): Kind | "unknown" {
  const ext = extOf(name);
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xd8) return "jpeg";
  if (isClassicTiff(bytes) || isBigTiff(bytes)) {
    if (RAW_EXT.has(ext)) return "raw";
    return "tiff";
  }
  if (RAW_EXT.has(ext) || looksLikeRaw(name, bytes)) return "raw";
  if (ext === "jpg" || ext === "jpeg") return "jpeg";
  if (ext === "tif" || ext === "tiff") return "tiff";
  return "unknown";
}

function isBigTiff(bytes: Uint8Array): boolean {
  if (bytes.length < 4) return false;
  const le = bytes[0] === 0x49 && bytes[1] === 0x49 && bytes[2] === 43 && bytes[3] === 0;
  const be = bytes[0] === 0x4d && bytes[1] === 0x4d && bytes[2] === 0 && bytes[3] === 43;
  return le || be;
}

export async function decodeImage(name: string, bytes: Uint8Array): Promise<DecodedShot> {
  const kind = classify(name, bytes);
  if (kind === "unknown") {
    const ext = extOf(name);
    if (PHOTO_EXT.has(ext)) return decodePhotoBitmap(bytes, ext);
    if (looksLikeRaw(name, bytes)) return decodeRaw(bytes, name);
    throw new Error("无法读取这张照片。请使用 JPG、TIFF，或常见相机 RAW");
  }
  if (kind === "jpeg") return decodeJpeg(bytes);
  if (kind === "tiff") {
    try {
      const tiff = await decodeTiff(bytes);
      return finish(tiff.rgb, tiff.width, tiff.height, "tiff", "TIFF", null, tiff.exif);
    } catch (error) {
      const code = (error as { code?: string }).code;
      if (code === "RAW_TIFF" || isClassicTiff(bytes)) {
        try {
          return await decodeRaw(bytes, name);
        } catch (rawError) {
          if (code === "RAW_TIFF") throw rawError;
        }
      }
      throw error;
    }
  }
  return decodeRaw(bytes, name);
}

const PHOTO_EXT = new Set(["png", "webp", "heic", "heif", "gif", "bmp", "avif"]);

const PHOTO_MIME: Record<string, string> = {
  png: "image/png",
  webp: "image/webp",
  heic: "image/heic",
  heif: "image/heif",
  gif: "image/gif",
  bmp: "image/bmp",
  avif: "image/avif",
};

async function decodePhotoBitmap(bytes: Uint8Array, ext: string): Promise<DecodedShot> {
  const copy = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  let bmp: ImageBitmap;
  try {
    bmp = await createImageBitmap(new Blob([copy], { type: PHOTO_MIME[ext] ?? "image/*" }));
  } catch {
    throw new Error("相册里的这张照片无法读取，请先导出为 JPG");
  }
  try {
    const canvas = new OffscreenCanvas(bmp.width, bmp.height);
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) throw new Error("相册里的这张照片无法读取，请先导出为 JPG");
    ctx.drawImage(bmp, 0, 0);
    const img = ctx.getImageData(0, 0, bmp.width, bmp.height);
    const rgb = new Uint16Array(bmp.width * bmp.height * 3);
    const src = img.data;
    for (let i = 0, p = 0, q = 0; i < bmp.width * bmp.height; i++, p += 4, q += 3) {
      rgb[q] = src[p]! * 257;
      rgb[q + 1] = src[p + 1]! * 257;
      rgb[q + 2] = src[p + 2]! * 257;
    }
    return finish(rgb, bmp.width, bmp.height, "jpeg", ext.toUpperCase(), null, {
      shutter: null,
      iso: null,
      fnumber: null,
    });
  } finally {
    bmp.close();
  }
}

async function decodeJpeg(bytes: Uint8Array): Promise<DecodedShot> {
  const exif = parseJpegExif(bytes);
  const blob = new Blob([bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer], {
    type: "image/jpeg",
  });
  let bmp: ImageBitmap;
  try {
    bmp = await createImageBitmap(blob);
  } catch {
    if (isClassicTiff(bytes) || isBigTiff(bytes)) {
      const tiff = await decodeTiff(bytes);
      return finish(tiff.rgb, tiff.width, tiff.height, "tiff", "TIFF", null, tiff.exif);
    }
    throw new Error("无法读取这张照片");
  }
  try {
    const canvas = new OffscreenCanvas(bmp.width, bmp.height);
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) throw new Error("无法解码 JPEG");
    ctx.drawImage(bmp, 0, 0);
    const img = ctx.getImageData(0, 0, bmp.width, bmp.height);
    const rgb = new Uint16Array(bmp.width * bmp.height * 3);
    const src = img.data;
    for (let i = 0, p = 0, q = 0; i < bmp.width * bmp.height; i++, p += 4, q += 3) {
      rgb[q] = src[p]! * 257;
      rgb[q + 1] = src[p + 1]! * 257;
      rgb[q + 2] = src[p + 2]! * 257;
    }
    const camera = [exif.make, exif.model].filter(Boolean).join(" ") || null;
    return finish(rgb, bmp.width, bmp.height, "jpeg", "JPEG", camera, exif);
  } finally {
    bmp.close();
  }
}

async function decodeRaw(bytes: Uint8Array, name: string): Promise<DecodedShot> {
  const { FlashRaw } = await import("flashraw");
  let raw: Awaited<ReturnType<typeof FlashRaw.open>>;
  try {
    raw = await FlashRaw.open(bytes, { init: { threads: false, jpegxl: "auto" } });
  } catch {
    throw new Error(`无法读取这张 RAW（${name}）`);
  }
  try {
    const meta = raw.metadata;
    const frame = await raw.decode({
      output: "rgb16",
      demosaic: "ahd",
      highlights: "blend",
      whiteBalance: "as-shot",
      noiseReduction: "off",
      colorSpace: "srgb",
      crop: true,
    });
    if (!("data" in frame) || frame.channels !== 3) throw new Error("RAW 解码结果无法使用");
    const rgb = new Uint16Array(frame.data);
    const camera = meta.camera.name || `${meta.camera.make} ${meta.camera.model}`.trim() || null;
    const label = meta.format ? `RAW · ${meta.format}` : "RAW";
    return finish(rgb, frame.width, frame.height, "raw", label, camera, {
      shutter: meta.exposure.exposureTime,
      iso: meta.exposure.iso,
      fnumber: meta.exposure.fNumber,
    });
  } finally {
    raw.close();
  }
}
