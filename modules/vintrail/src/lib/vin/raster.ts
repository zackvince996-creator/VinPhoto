import type { Rgb16 } from "@/lib/vin/types";

export function imageDataToRgb16(data: Uint8ClampedArray, w: number, h: number): Rgb16 {
  const rgb = new Uint16Array(w * h * 3);
  const n = data.length;
  for (let i = 0, j = 0; i < n; i += 4, j += 3) {
    rgb[j] = data[i] * 257;
    rgb[j + 1] = data[i + 1] * 257;
    rgb[j + 2] = data[i + 2] * 257;
  }
  return { width: w, height: h, data: rgb };
}

export async function bitmapFileToRgb(file: Blob, longEdge: number): Promise<Rgb16> {
  let bmp: ImageBitmap;
  try {
    bmp = await createImageBitmap(file, { imageOrientation: "from-image" });
  } catch {
    bmp = await createImageBitmap(file);
  }
  try {
    const edge = Math.max(bmp.width, bmp.height);
    const scale = !longEdge || edge <= longEdge ? 1 : longEdge / edge;
    const w = Math.max(1, Math.round(bmp.width * scale));
    const h = Math.max(1, Math.round(bmp.height * scale));
    const canvas =
      typeof OffscreenCanvas !== "undefined" ? new OffscreenCanvas(w, h) : document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) throw new Error("无法创建画布");
    ctx.drawImage(bmp, 0, 0, w, h);
    const img = ctx.getImageData(0, 0, w, h);
    return imageDataToRgb16(img.data, w, h);
  } finally {
    bmp.close();
  }
}
