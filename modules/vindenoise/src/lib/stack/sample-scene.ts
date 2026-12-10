function mulberry32(seed: number) {
  let state = seed;
  return () => {
    state |= 0;
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function gauss(rng: () => number): number {
  const u = Math.max(1e-8, rng());
  const v = rng();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(Math.PI * 2 * v);
}

function drawScene(
  ctx: OffscreenCanvasRenderingContext2D,
  width: number,
  height: number,
  spec: { shiftX: number; shiftY: number; blur: number; dark: number; spike: boolean; noise: number; seed: number },
) {
  ctx.save();
  ctx.filter = spec.blur > 0 ? `blur(${spec.blur}px)` : "none";
  ctx.translate(spec.shiftX, spec.shiftY);
  ctx.fillStyle = "#241f1a";
  ctx.fillRect(-40, -40, width + 80, height + 80);
  ctx.fillStyle = "#d7c4a4";
  ctx.fillRect(70, 48, 180, 250);
  ctx.fillStyle = "#8ea4b5";
  ctx.fillRect(92, 74, 136, 90);
  ctx.fillStyle = "#6d8a72";
  ctx.beginPath();
  ctx.arc(430, 250, 74, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = "#3c342c";
  ctx.fillRect(0, 330, width + 40, 80);
  ctx.fillStyle = "#c47b45";
  ctx.fillRect(300, 150, 46, 160);
  if (spec.spike) {
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(390, 180, 8, 8);
  }
  ctx.restore();
  const image = ctx.getImageData(0, 0, width, height);
  const rng = mulberry32(spec.seed);
  const data = image.data;
  for (let i = 0; i < data.length; i += 4) {
    const n = gauss(rng) * spec.noise;
    const gain = spec.dark;
    data[i] = Math.max(0, Math.min(255, data[i]! * gain + n));
    data[i + 1] = Math.max(0, Math.min(255, data[i + 1]! * gain + n));
    data[i + 2] = Math.max(0, Math.min(255, data[i + 2]! * gain + n));
  }
  ctx.putImageData(image, 0, 0);
}

const SPECS = [
  { name: "示例-清晰-1.jpg", shiftX: 0, shiftY: 0, blur: 0, dark: 1, spike: false, noise: 26, seed: 3 },
  { name: "示例-平移.jpg", shiftX: 12, shiftY: -8, blur: 0, dark: 1, spike: false, noise: 26, seed: 9 },
  { name: "示例-清晰-2.jpg", shiftX: -4, shiftY: 3, blur: 0, dark: 1, spike: false, noise: 24, seed: 11 },
  { name: "示例-坏点.jpg", shiftX: 2, shiftY: -2, blur: 0, dark: 1, spike: true, noise: 22, seed: 15 },
  { name: "示例-清晰-3.jpg", shiftX: 0, shiftY: 5, blur: 0, dark: 1, spike: false, noise: 26, seed: 21 },
  { name: "示例-清晰-4.jpg", shiftX: -6, shiftY: 1, blur: 0, dark: 1, spike: false, noise: 26, seed: 27 },
  { name: "示例-糊帧.jpg", shiftX: 0, shiftY: 0, blur: 8, dark: 1, spike: false, noise: 8, seed: 33 },
  { name: "示例-欠曝.jpg", shiftX: 0, shiftY: 0, blur: 0, dark: 0.12, spike: false, noise: 6, seed: 41 },
];

export async function makeSampleFiles(): Promise<File[]> {
  const width = 640;
  const height = 400;
  const base = Date.now() - 20_000;
  const files: File[] = [];
  for (let index = 0; index < SPECS.length; index++) {
    const spec = SPECS[index]!;
    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("无法生成示例。");
    drawScene(ctx, width, height, spec);
    const blob = await canvas.convertToBlob({ type: "image/jpeg", quality: 0.92 });
    files.push(new File([blob], spec.name, { type: "image/jpeg", lastModified: base + index * 350 }));
  }
  return files;
}
