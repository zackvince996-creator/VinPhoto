export function srgbToLinear(u: number): number {
  return u <= 0.04045 ? u / 12.92 : ((u + 0.055) / 1.055) ** 2.4;
}

export function linearToSrgb(u: number): number {
  const x = u < 0 ? 0 : u > 1 ? 1 : u;
  return x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055;
}

export const SRGB8_TO_LINEAR = new Uint16Array(256);
export const SRGB16_TO_LINEAR = new Uint16Array(65536);
export const LINEAR_TO_SRGB8 = new Uint8Array(65536);
export const LINEAR_TO_SRGB16 = new Uint16Array(65536);

for (let i = 0; i < 256; i++) {
  SRGB8_TO_LINEAR[i] = Math.round(srgbToLinear(i / 255) * 65535);
}
for (let i = 0; i < 65536; i++) {
  SRGB16_TO_LINEAR[i] = Math.round(srgbToLinear(i / 65535) * 65535);
  const s = linearToSrgb(i / 65535);
  LINEAR_TO_SRGB8[i] = Math.round(s * 255);
  LINEAR_TO_SRGB16[i] = Math.round(s * 65535);
}

export function clamp16(value: number): number {
  if (value <= 0) return 0;
  if (value >= 65535) return 65535;
  return Math.round(value);
}
