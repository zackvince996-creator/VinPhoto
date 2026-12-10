export function srgbToLinear(u: number): number {
  return u <= 0.04045 ? u / 12.92 : ((u + 0.055) / 1.055) ** 2.4;
}

export function linearToSrgb(u: number): number {
  const x = u < 0 ? 0 : u > 1 ? 1 : u;
  return x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055;
}

export function luma709(r: number, g: number, b: number): number {
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function formatShutter(seconds: number | null): string {
  if (seconds == null || !Number.isFinite(seconds) || seconds <= 0) return "";
  if (seconds >= 0.5) {
    const text = seconds >= 10 ? seconds.toFixed(0) : seconds.toFixed(seconds >= 1 ? 1 : 2);
    return `${text}s`;
  }
  return `1/${Math.max(1, Math.round(1 / seconds))}s`;
}

export function formatEv(ev: number | null): string {
  if (ev == null || !Number.isFinite(ev)) return "";
  const rounded = Math.round(ev * 10) / 10;
  return `EV ${rounded > 0 ? "+" : ""}${rounded.toFixed(1)}`;
}

/** Brightness rank: higher means the frame collected more light. */
export function exposureRank(
  iso: number | null,
  shutter: number | null,
  fnumber: number | null,
): number | null {
  if (iso && shutter && iso > 0 && shutter > 0) {
    const f = fnumber && fnumber > 0 ? fnumber : 1;
    return Math.log2((iso * shutter) / (f * f));
  }
  return null;
}
