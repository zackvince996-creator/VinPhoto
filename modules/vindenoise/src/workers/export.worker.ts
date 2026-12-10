import { LINEAR_TO_SRGB16, LINEAR_TO_SRGB8 } from "../lib/stack/color.ts";
import type { ExportRequest, ExportResponse } from "../lib/stack/protocol.ts";
import { cloneBuffer, readRange } from "../lib/stack/store.ts";
import { planTiff } from "../lib/stack/tiff-write.ts";

function post(message: ExportResponse) {
  self.postMessage(message);
}

self.onmessage = (event: MessageEvent<ExportRequest>) => {
  const job = event.data;
  void (async () => {
    try {
      if (job.format === "jpeg") post({ kind: "exported", blob: await exportJpeg(job) });
      else post({ kind: "exported", blob: await exportTiff(job, job.format === "raw16" ? 16 : 8) });
    } catch (error) {
      post({ kind: "error", id: "export", message: error instanceof Error ? error.message : "导出失败。" });
    }
  })();
};

async function readStrip(name: string, width: number, rows: number): Promise<Uint16Array> {
  const bytes = await readRange(name, 0, rows * width * 3 * 2);
  return new Uint16Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
}

async function exportJpeg(job: ExportRequest): Promise<Blob> {
  const canvas = new OffscreenCanvas(job.width, job.height);
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("无法创建导出画布。");
  let y = 0;
  let index = 0;
  for (const strip of job.strips) {
    const linear = await readStrip(strip.name, job.width, strip.rows);
    const view = new Uint8ClampedArray(job.width * strip.rows * 4);
    for (let i = 0, p = 0; i < linear.length; i += 3, p += 4) {
      view[p] = LINEAR_TO_SRGB8[linear[i]!]!;
      view[p + 1] = LINEAR_TO_SRGB8[linear[i + 1]!]!;
      view[p + 2] = LINEAR_TO_SRGB8[linear[i + 2]!]!;
      view[p + 3] = 255;
    }
    const image = new ImageData(view, job.width, strip.rows);
    ctx.putImageData(image, 0, y);
    y += strip.rows;
    index++;
    post({ kind: "note", id: "export", detail: `编码 JPEG ${index}/${job.strips.length}` });
  }
  const blob = await canvas.convertToBlob({ type: "image/jpeg", quality: 0.95 });
  if (!blob) throw new Error("JPEG 编码失败。");
  return blob;
}

async function exportTiff(job: ExportRequest, bits: 8 | 16): Promise<Blob> {
  const rowsPerStrip = job.strips[0]?.rows ?? job.height;
  const plan = planTiff(job.width, job.height, bits, rowsPerStrip);
  if (plan.stripHeights.length !== job.strips.length || plan.stripHeights.some((rows, index) => rows !== job.strips[index]?.rows)) {
    throw new Error("导出分块和合成结果对不上。");
  }
  const parts: BlobPart[] = [cloneBuffer(plan.preamble)];
  let index = 0;
  for (const strip of job.strips) {
    const linear = await readStrip(strip.name, job.width, strip.rows);
    if (bits === 16) {
      const out = new Uint16Array(linear.length);
      for (let i = 0; i < linear.length; i++) out[i] = LINEAR_TO_SRGB16[linear[i]!]!;
      parts.push(cloneBuffer(new Uint8Array(out.buffer, out.byteOffset, out.byteLength)));
    } else {
      const out = new Uint8Array((linear.length / 3) * 3);
      for (let i = 0, p = 0; i < linear.length; i += 3, p += 3) {
        out[p] = LINEAR_TO_SRGB8[linear[i]!]!;
        out[p + 1] = LINEAR_TO_SRGB8[linear[i + 1]!]!;
        out[p + 2] = LINEAR_TO_SRGB8[linear[i + 2]!]!;
      }
      parts.push(cloneBuffer(out));
    }
    index++;
    post({ kind: "note", id: "export", detail: `写出 RAW ${index}/${job.strips.length}` });
  }
  return new Blob(parts, { type: "image/tiff" });
}
