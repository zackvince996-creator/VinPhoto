import type { FrameInfo, GroupMode } from "@/lib/vin/types";

export function sortFrames(frames: FrameInfo[], by: "name" | "time"): FrameInfo[] {
  const out = frames.slice();
  out.sort((a, b) => {
    if (by === "time") {
      const ta = a.time ?? a.file.lastModified;
      const tb = b.time ?? b.file.lastModified;
      if (ta !== tb) return ta - tb;
    }
    return a.name.localeCompare(b.name, "zh", { numeric: true });
  });
  return out;
}

export function makeGroups(frames: FrameInfo[], mode: GroupMode, value: number): FrameInfo[][] {
  if (frames.length === 0) return [];
  if (mode === "time") {
    const gap = Math.max(2, value) * 1000;
    const groups: FrameInfo[][] = [];
    let cur: FrameInfo[] = [];
    let last: number | null = null;
    for (const f of frames) {
      const t = f.time ?? f.file.lastModified;
      if (cur.length && last != null && t - last > gap) {
        groups.push(cur);
        cur = [];
      }
      cur.push(f);
      last = t;
    }
    if (cur.length) groups.push(cur);
    return groups;
  }
  const size =
    mode === "perGroup"
      ? Math.max(1, Math.min(frames.length, Math.round(value)))
      : Math.max(1, Math.ceil(frames.length / Math.max(1, Math.round(value))));
  const groups: FrameInfo[][] = [];
  for (let i = 0; i < frames.length; i += size) groups.push(frames.slice(i, i + size));
  return groups;
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function estimateMemoryMB(longEdge: number, width: number | null, height: number | null, raw: boolean): number {
  const aspect = width && height ? width / height : 3 / 2;
  const edge = longEdge || Math.max(width ?? 6000, height ?? 4000);
  const w = aspect >= 1 ? edge : Math.round(edge * aspect);
  const h = aspect >= 1 ? Math.round(edge / aspect) : edge;
  const acc = w * h * 3 * 2;
  const frame = acc;
  const wasm = raw ? 96 * 1024 * 1024 : 16 * 1024 * 1024;
  return Math.round((acc + frame + wasm) / (1024 * 1024));
}

export function fileKind(file: File): "raw" | "tiff" | "bitmap" {
  const n = file.name.toLowerCase();
  if (/\.(tif|tiff)$/.test(n) || file.type === "image/tiff") return "tiff";
  if (/\.(arw|srf|sr2|dng|nef|nrw|cr2|cr3|orf|rw2|raf|pef|srw|raw|rwl|3fr|fff|iiq|erf|k25|kdc|mef|mos|x3f)$/.test(n)) {
    return "raw";
  }
  return "bitmap";
}

export function fileAccepted(file: File): boolean {
  const kind = fileKind(file);
  if (kind !== "bitmap") return true;
  if (!file.type) return /\.(jpe?g|png|webp|heic|heif|bmp|gif)$/i.test(file.name);
  return file.type.startsWith("image/");
}
