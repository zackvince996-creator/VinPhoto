import { encodeTiffRgb } from "@/lib/vin/tiff";
import type { ExportFormat } from "@/lib/vin/types";

function to8(v: number): number {
  return Math.max(0, Math.min(255, Math.round(v / 257)));
}

function renderPreview(data: Uint16Array | Float32Array, w: number, h: number, maxEdge: number): string {
  const long = Math.max(w, h);
  const scale = maxEdge > 0 ? Math.min(1, maxEdge / long) : 1;
  const dw = Math.max(1, Math.round(w * scale));
  const dh = Math.max(1, Math.round(h * scale));
  const canvas = document.createElement("canvas");
  canvas.width = dw;
  canvas.height = dh;
  const ctx = canvas.getContext("2d");
  if (!ctx) return "";
  const img = ctx.createImageData(dw, dh);
  const px = img.data;
  for (let y = 0; y < dh; y++) {
    const sy = Math.min(h - 1, ((y * h) / dh) | 0);
    for (let x = 0; x < dw; x++) {
      const sx = Math.min(w - 1, ((x * w) / dw) | 0);
      const i = (sy * w + sx) * 3;
      const o = (y * dw + x) * 4;
      px[o] = to8(data[i]);
      px[o + 1] = to8(data[i + 1]);
      px[o + 2] = to8(data[i + 2]);
      px[o + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return canvas.toDataURL("image/jpeg", 0.86);
}

export function previewDataUrl(data: Uint16Array | Float32Array, w: number, h: number, maxEdge = 2048): string {
  const long = Math.max(w, h);
  const caps = maxEdge > 0 ? [maxEdge] : [Math.min(long, 4096), 2048, 1280];
  const seen = new Set<number>();
  for (const cap of caps) {
    const edge = Math.max(1, Math.round(cap));
    if (seen.has(edge)) continue;
    seen.add(edge);
    try {
      const url = renderPreview(data, w, h, edge);
      if (url) return url;
    } catch {
      /* this browser refused a canvas that large */
    }
  }
  return "";
}

export async function encodeExport(
  rgb: Uint16Array,
  w: number,
  h: number,
  format: ExportFormat,
  quality: number,
): Promise<Blob> {
  if (format === "tiff8" || format === "tiff16") {
    const bytes = encodeTiffRgb(rgb, w, h, format === "tiff16" ? 16 : 8);
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    return new Blob([copy.buffer], { type: "image/tiff" });
  }
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("这张成片太大，浏览器画布放不下。请把处理长边调低后再合成。");
  const img = ctx.createImageData(w, h);
  const px = img.data;
  for (let i = 0, j = 0; i < rgb.length; i += 3, j += 4) {
    px[j] = to8(rgb[i]);
    px[j + 1] = to8(rgb[i + 1]);
    px[j + 2] = to8(rgb[i + 2]);
    px[j + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  const mime = format === "png" ? "image/png" : "image/jpeg";
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, mime, quality));
  if (!blob) throw new Error("编码失败");
  return blob;
}

export function downloadBlob(blob: Blob, filename: string) {
  const a = document.createElement("a");
  const url = URL.createObjectURL(blob);
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

export async function shareOrDownload(blob: Blob, filename: string): Promise<"shared" | "downloaded" | "cancelled"> {
  const file = new File([blob], filename, { type: blob.type || "application/octet-stream" });
  const nav = navigator as Navigator & { canShare?: (data: ShareData) => boolean };
  if (nav.share && nav.canShare?.({ files: [file] })) {
    try {
      await nav.share({ files: [file], title: "VinTrail 星轨" });
      return "shared";
    } catch (error) {
      if (error instanceof Error && error.name === "AbortError") return "cancelled";
    }
  }
  downloadBlob(blob, filename);
  return "downloaded";
}

export function exportName(format: ExportFormat, index?: number): string {
  const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, "");
  const suffix = index == null ? "" : `-g${String(index + 1).padStart(2, "0")}`;
  const ext = format === "jpg" ? "jpg" : format === "png" ? "png" : "tif";
  return `vintrail-${stamp}${suffix}.${ext}`;
}
