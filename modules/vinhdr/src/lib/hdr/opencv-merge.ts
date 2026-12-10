type Shot = { rgb: Uint16Array; width: number; height: number };

export type MertensOptions = {
  refIndex: number;
  align: boolean;
  deghost: boolean;
  deghostStrength: number;
  onProgress?: (ratio: number, stage: string) => void;
};

export type MertensResult = {
  rgb: Uint16Array;
  width: number;
  height: number;
  alignConfidence: number;
};

type Cv = any;

let cvPromise: Promise<Cv> | null = null;

function inBrowserWorker() {
  const scope = globalThis as { DedicatedWorkerGlobalScope?: unknown };
  return typeof scope.DedicatedWorkerGlobalScope === "function";
}

async function loadCv(): Promise<Cv> {
  if (!cvPromise) cvPromise = inBrowserWorker() ? loadCvInWorker() : loadCvInNode();
  return cvPromise;
}

/** Node's CJS interop can await the package. The browser worker cannot: Vite unwraps the same Promise with the wrong then. */
async function loadCvInNode(): Promise<Cv> {
  const mod = await import("@techstark/opencv-js");
  const loaded = mod.default as unknown;
  if (typeof loaded === "function") return (loaded as () => Promise<Cv>)();
  return loaded as Cv;
}

async function loadCvInWorker(): Promise<Cv> {
  const mod = await import("@techstark/opencv-js/dist/opencv.js?raw");
  const code = mod.default as string;
  const start = new Function(`${code}\nreturn globalThis.cv;`) as () => unknown;
  const loaded = start();
  if (typeof loaded === "function") return (loaded as () => Promise<Cv>)();
  return loaded as Cv;
}

function toBgr(cv: Cv, rgb: Uint16Array, sw: number, sh: number, dw: number, dh: number) {
  const data = new Uint8Array(dw * dh * 3);
  for (let y = 0; y < dh; y++) {
    const sy = Math.min(sh - 1, Math.floor(((y + 0.5) * sh) / dh));
    for (let x = 0; x < dw; x++) {
      const sx = Math.min(sw - 1, Math.floor(((x + 0.5) * sw) / dw));
      const p = (sy * sw + sx) * 3;
      const q = (y * dw + x) * 3;
      data[q] = rgb[p + 2]! >> 8;
      data[q + 1] = rgb[p + 1]! >> 8;
      data[q + 2] = rgb[p]! >> 8;
    }
  }
  return cv.matFromArray(dh, dw, cv.CV_8UC3, data);
}

function grayOf(cv: Cv, bgr: Cv) {
  const gray = new cv.Mat();
  cv.cvtColor(bgr, gray, cv.COLOR_BGR2GRAY);
  return gray;
}

/** ECC on a small gray pair. Translation is scaled back to the full frame. */
function alignFrame(cv: Cv, src: Cv, refGraySmall: Cv, smallW: number, smallH: number) {
  const small = new cv.Mat();
  const gray = new cv.Mat();
  const warp = cv.Mat.eye(2, 3, cv.CV_32F);
  const mask = new cv.Mat();
  try {
    cv.resize(src, small, new cv.Size(smallW, smallH), 0, 0, cv.INTER_AREA);
    cv.cvtColor(small, gray, cv.COLOR_BGR2GRAY);
    const criteria = new cv.TermCriteria(cv.TermCriteria_EPS + cv.TermCriteria_COUNT, 40, 1e-4);
    const cc = cv.findTransformECC(refGraySmall, gray, warp, cv.MOTION_EUCLIDEAN, criteria, mask, 5) as number;
    if (!(cc > 0.85)) return { mat: src, cc: 0, replace: false };
    const m = warp.data32F as Float32Array;
    m[2]! *= src.cols / smallW;
    m[5]! *= src.rows / smallH;
    const aligned = new cv.Mat();
    cv.warpAffine(
      src,
      aligned,
      warp,
      new cv.Size(src.cols, src.rows),
      cv.INTER_LINEAR + cv.WARP_INVERSE_MAP,
      cv.BORDER_REPLICATE,
    );
    return { mat: aligned, cc, replace: true };
  } catch {
    return { mat: src, cc: 0, replace: false };
  } finally {
    small.delete();
    gray.delete();
    warp.delete();
    mask.delete();
  }
}

function srgbToLin(v: number) {
  const x = v / 255;
  return x * x;
}

function blurMask(src: Float32Array, w: number, h: number, radius: number) {
  const tmp = new Float32Array(w * h);
  const out = new Float32Array(w * h);
  const div = radius * 2 + 1;
  const clamp = (v: number, n: number) => (v < 0 ? 0 : v >= n ? n - 1 : v);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let acc = 0;
    for (let x = -radius; x <= radius; x++) acc += src[row + clamp(x, w)]!;
    for (let x = 0; x < w; x++) {
      tmp[row + x] = acc / div;
      acc += src[row + clamp(x + radius + 1, w)]! - src[row + clamp(x - radius, w)]!;
    }
  }
  for (let x = 0; x < w; x++) {
    let acc = 0;
    for (let y = -radius; y <= radius; y++) acc += tmp[clamp(y, h) * w + x]!;
    for (let y = 0; y < h; y++) {
      out[y * w + x] = acc / div;
      acc += tmp[clamp(y + radius + 1, h) * w + x]! - tmp[clamp(y - radius, h) * w + x]!;
    }
  }
  return out;
}

/** Motion only: difference left after exposure matching. The mask is blurred so it cannot cut a cloud. */
function suppressGhosts(aligned: Cv, ref: Cv, strength: number) {
  const a = aligned.data as Uint8Array;
  const b = ref.data as Uint8Array;
  const w = aligned.cols as number;
  const h = aligned.rows as number;
  const n = w * h;
  const ratios: number[] = [];
  for (let i = 0; i < n; i += 29) {
    const p = i * 3;
    const fa = (a[p]! + a[p + 1]! + a[p + 2]!) / 3;
    const fb = (b[p]! + b[p + 1]! + b[p + 2]!) / 3;
    if (fa > 24 && fa < 220 && fb > 24 && fb < 220) ratios.push(srgbToLin(fb) / srgbToLin(fa));
  }
  if (ratios.length < 80) return;
  ratios.sort((x, y) => x - y);
  const gain = ratios[ratios.length >> 1]!;
  const mask = new Float32Array(n);
  const pull = Math.min(1, Math.max(0, strength));
  let marked = 0;
  for (let i = 0, p = 0; i < n; i++, p += 3) {
    const fa = (a[p]! + a[p + 1]! + a[p + 2]!) / 3;
    const fb = (b[p]! + b[p + 1]! + b[p + 2]!) / 3;
    if (fa > 242 || fb > 242 || fa < 8 || fb < 8) continue;
    const pred = srgbToLin(fa) * gain;
    const got = srgbToLin(fb);
    const err = Math.abs(pred - got) / (pred + got + 0.04);
    if (err > 0.55) {
      mask[i] = Math.min(1, (err - 0.55) / 0.35) * pull;
      marked++;
    }
  }
  if (marked < 32 || marked / n > 0.25) return;
  const soft = blurMask(mask, w, h, 28);
  for (let i = 0, p = 0; i < n; i++, p += 3) {
    const m = soft[i]!;
    if (m < 0.02) continue;
    a[p] = Math.round(a[p]! + (b[p]! - a[p]!) * m);
    a[p + 1] = Math.round(a[p + 1]! + (b[p + 1]! - a[p + 1]!) * m);
    a[p + 2] = Math.round(a[p + 2]! + (b[p + 2]! - a[p + 2]!) * m);
  }
}

export async function mertensMerge(images: Shot[], opts: MertensOptions): Promise<MertensResult> {
  const ref = images[opts.refIndex];
  if (!ref) throw new Error("缺少基准照片");
  if (images.length < 2) throw new Error("至少需要两张照片");
  opts.onProgress?.(0.05, "加载 OpenCV");
  const cv = await loadCv();
  const dw = ref.width;
  const dh = ref.height;
  const mats: Cv[] = [];
  const owned: Cv[] = [];
  try {
    opts.onProgress?.(0.12, "准备照片");
    for (let i = 0; i < images.length; i++) {
      const shot = images[i]!;
      const mat = toBgr(cv, shot.rgb, shot.width, shot.height, dw, dh);
      mats.push(mat);
      owned.push(mat);
    }
    const refMat = mats[opts.refIndex]!;
    let confSum = 0;
    let confN = 0;
    if (opts.align && images.length > 1) {
      const long = Math.max(dw, dh);
      const smallScale = Math.min(1, 640 / long);
      const smallW = Math.max(16, Math.round(dw * smallScale));
      const smallH = Math.max(16, Math.round(dh * smallScale));
      const refSmall = new cv.Mat();
      cv.resize(refMat, refSmall, new cv.Size(smallW, smallH), 0, 0, cv.INTER_AREA);
      const refGray = grayOf(cv, refSmall);
      refSmall.delete();
      for (let i = 0; i < mats.length; i++) {
        if (i === opts.refIndex) continue;
        opts.onProgress?.(0.2 + (0.35 * i) / mats.length, `对齐 ${i + 1}/${mats.length}`);
        const aligned = alignFrame(cv, mats[i]!, refGray, smallW, smallH);
        if (aligned.replace) {
          mats[i]!.delete();
          mats[i] = aligned.mat;
          owned.push(aligned.mat);
        }
        if (aligned.cc > 0) {
          confSum += aligned.cc;
          confN++;
        }
      }
      refGray.delete();
    }
    if (opts.deghost && opts.deghostStrength > 0) {
      opts.onProgress?.(0.62, "去鬼影");
      for (let i = 0; i < mats.length; i++) {
        if (i === opts.refIndex) continue;
        suppressGhosts(mats[i]!, refMat, opts.deghostStrength);
      }
    }
    opts.onProgress?.(0.7, "Mertens 融合");
    const vec = new cv.MatVector();
    for (const mat of mats) vec.push_back(mat);
    const mertens = new cv.MergeMertens();
    const dst = new cv.Mat();
    const times = new cv.Mat();
    const response = new cv.Mat();
    mertens.process(vec, dst, times, response);
    const rgb = new Uint16Array(dw * dh * 3);
    const srcF = dst.data32F as Float32Array;
    for (let i = 0, p = 0; i < dw * dh; i++, p += 3) {
      const b = srcF[p]!;
      const g = srcF[p + 1]!;
      const r = srcF[p + 2]!;
      rgb[p] = to16(r);
      rgb[p + 1] = to16(g);
      rgb[p + 2] = to16(b);
    }
    dst.delete();
    times.delete();
    response.delete();
    mertens.delete();
    vec.delete();
    return {
      rgb,
      width: dw,
      height: dh,
      alignConfidence: confN ? confSum / confN : 1,
    };
  } finally {
    for (const mat of owned) {
      if (!mat.isDeleted?.()) mat.delete();
    }
  }
}

function to16(value: number) {
  if (!Number.isFinite(value)) return 0;
  const x = Math.round(Math.max(0, Math.min(1, value)) * 65535);
  return x;
}

function to8(value: number) {
  if (!Number.isFinite(value)) return 0;
  const x = Math.round(Math.max(0, Math.min(1, value)) * 255);
  return x;
}

function sleepTick() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

export type U8Frame = { u8: Uint8Array; width: number; height: number };

const TILE_PIXELS = 6_000_000;

/** Small frames use one MergeMertens pass. A7R6-sized frames are fused in tiles so the tab is not killed. */
export async function mergeU8(
  frames: U8Frame[],
  opts: MertensOptions & { forceTiles?: boolean },
): Promise<{ u8: Uint8Array; width: number; height: number; alignConfidence: number }> {
  const ref = frames[opts.refIndex];
  if (!ref) throw new Error("缺少基准照片");
  const pixels = ref.width * ref.height;
  if (!opts.forceTiles && pixels <= TILE_PIXELS) {
    const images = frames.map((frame) => ({
      rgb: u8ToU16(frame.u8),
      width: frame.width,
      height: frame.height,
    }));
    const out = await mertensMerge(images, opts);
    return {
      u8: u16ToU8(out.rgb),
      width: out.width,
      height: out.height,
      alignConfidence: out.alignConfidence,
    };
  }
  return mergeTiled(frames, opts);
}

function u8ToU16(src: Uint8Array) {
  const out = new Uint16Array(src.length);
  for (let i = 0; i < src.length; i++) out[i] = src[i]! * 257;
  return out;
}

function u16ToU8(src: Uint16Array) {
  const out = new Uint8Array(src.length);
  for (let i = 0; i < src.length; i++) out[i] = src[i]! >> 8;
  return out;
}

async function mergeTiled(frames: U8Frame[], opts: MertensOptions) {
  const ref = frames[opts.refIndex]!;
  const width = ref.width;
  const height = ref.height;
  const plan = planStrips(width, height, frames.length);
  opts.onProgress?.(0.04, `按内存分 ${plan.strips} 段`);
  await sleepTick();
  opts.onProgress?.(0.08, "加载 OpenCV");
  const cv = await loadCv();
  const longEdge = Math.max(width, height);
  const alignEdge = Math.min(longEdge, 2200);
  const fit = Math.min(1, alignEdge / longEdge);
  const baseW = Math.max(16, Math.round(width * fit));
  const baseH = Math.max(16, Math.round(height * fit));
  const bases = frames.map((frame) => boxDownFrame(frame, baseW, baseH));
  const warps: (Float32Array | null)[] = frames.map(() => null);
  let confSum = 0;
  let confN = 0;
  if (opts.align) {
    const mats = bases.map((rgb) => rgbToMat(cv, rgb, baseW, baseH));
    try {
      for (let i = 0; i < frames.length; i++) {
        if (i === opts.refIndex) continue;
        opts.onProgress?.(0.1 + (0.1 * i) / frames.length, `对齐 ${i + 1}/${frames.length}`);
        await sleepTick();
        const found = alignPair(cv, mats[opts.refIndex]!, mats[i]!);
        if (found && found.cc > 0.92) {
          const warp = cv.matFromArray(2, 3, cv.CV_32FC1, Array.from(found.warp));
          const aligned = new cv.Mat();
          cv.warpAffine(
            mats[i]!,
            aligned,
            warp,
            new cv.Size(baseW, baseH),
            cv.INTER_LINEAR + cv.WARP_INVERSE_MAP,
            cv.BORDER_REPLICATE,
          );
          bases[i] = matToRgb(aligned);
          aligned.delete();
          warp.delete();
          warps[i] = scaleWarp(found.warp, width / baseW, height / baseH);
          confSum += found.cc;
          confN++;
        }
      }
    } finally {
      for (const mat of mats) mat.delete();
    }
  }

  const flows: ({ dx: Float32Array; dy: Float32Array } | null)[] = frames.map(() => null);
  const ghosts: Float32Array[] = frames.map(() => new Float32Array(baseW * baseH));
  opts.onProgress?.(0.18, "局部对齐");
  await sleepTick();
  for (let i = 0; i < frames.length; i++) {
    if (i === opts.refIndex) continue;
    opts.onProgress?.(0.18 + (0.06 * i) / frames.length, `局部对齐 ${i + 1}/${frames.length}`);
    await sleepTick();
    const flow = localFlow(cv, bases[opts.refIndex]!, bases[i]!, baseW, baseH);
    flows[i] = flow;
    bases[i] = warpRgb(bases[i]!, baseW, baseH, flow);
    ghosts[i] = residualMask(bases[i]!, bases[opts.refIndex]!, baseW, baseH);
    bases[i] = rejectGhosts(bases[i]!, bases[opts.refIndex]!, ghosts[i]!);
  }
  const weights = exposureWeights(bases, baseW, baseH);
  const lowW = weightedAverage(bases, weights, baseW, baseH);
  opts.onProgress?.(0.24, "融合整体曝光");
  await sleepTick();
  const low = mertensBase(cv, bases, baseW, baseH);
  const out = new Uint8Array(width * height * 3);
  let done = 0;
  for (let y0 = 0; y0 < height; y0 += plan.stripH) {
    const rows = Math.min(plan.stripH, height - y0);
    opts.onProgress?.(0.3 + (0.65 * done) / plan.strips, `无缝合成 ${done + 1}/${plan.strips}`);
    await sleepTick();
    writeStrip(out, frames, warps, flows, ghosts, weights, low, lowW, width, height, baseW, baseH, y0, rows);
    done++;
  }
  return {
    u8: out,
    width,
    height,
    alignConfidence: confN ? confSum / confN : 1,
  };
}

function planStrips(width: number, height: number, images: number) {
  const perf = performance as Performance & {
    memory?: { jsHeapSizeLimit: number; usedJSHeapSize: number };
  };
  const heap = perf.memory?.jsHeapSizeLimit ?? 0;
  const used = perf.memory?.usedJSHeapSize ?? 0;
  const deviceGB = (navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? 0;
  let free = 160 * 1024 * 1024;
  if (heap > used + 64 * 1024 * 1024) free = Math.max(free, (heap - used) * 0.28);
  else if (deviceGB > 0) free = Math.max(free, deviceGB * 0.08 * 1024 * 1024 * 1024);
  const started = performance.now();
  let sink = 0;
  for (let i = 0; i < 1_200_000; i++) sink = (sink + (i & 255)) | 0;
  const ms = performance.now() - started;
  if (sink === -1) free += 1;
  let baseEdge = ms < 14 ? 1800 : ms < 32 ? 1300 : 900;
  if (free < 140 * 1024 * 1024) baseEdge = Math.min(baseEdge, 1000);
  const rowBytes = Math.max(1, width * 3);
  let stripH = Math.floor(free / (rowBytes * (images + 2)));
  stripH = Math.max(16, Math.min(256, stripH));
  stripH -= stripH % 8;
  if (stripH < 16) stripH = 16;
  return { strips: Math.ceil(height / stripH), stripH, baseEdge };
}

function boxDownFrame(frame: U8Frame, dw: number, dh: number) {
  if (dw === frame.width && dh === frame.height) return frame.u8;
  const out = new Uint8Array(dw * dh * 3);
  for (let y = 0; y < dh; y++) {
    const y0 = Math.floor((y * frame.height) / dh);
    const y1 = Math.max(y0 + 1, Math.min(frame.height, Math.floor(((y + 1) * frame.height) / dh)));
    for (let x = 0; x < dw; x++) {
      const x0 = Math.floor((x * frame.width) / dw);
      const x1 = Math.max(x0 + 1, Math.min(frame.width, Math.floor(((x + 1) * frame.width) / dw)));
      let r = 0;
      let g = 0;
      let b = 0;
      let n = 0;
      for (let yy = y0; yy < y1; yy++) {
        for (let xx = x0; xx < x1; xx++) {
          const p = (yy * frame.width + xx) * 3;
          r += frame.u8[p]!;
          g += frame.u8[p + 1]!;
          b += frame.u8[p + 2]!;
          n++;
        }
      }
      const q = (y * dw + x) * 3;
      out[q] = Math.round(r / n);
      out[q + 1] = Math.round(g / n);
      out[q + 2] = Math.round(b / n);
    }
  }
  return out;
}

function rgbToMat(cv: Cv, rgb: Uint8Array, w: number, h: number) {
  const data = new Uint8Array(w * h * 3);
  for (let i = 0, p = 0; i < w * h; i++, p += 3) {
    data[p] = rgb[p + 2]!;
    data[p + 1] = rgb[p + 1]!;
    data[p + 2] = rgb[p]!;
  }
  return cv.matFromArray(h, w, cv.CV_8UC3, data);
}

function matToRgb(mat: Cv) {
  const w = mat.cols as number;
  const h = mat.rows as number;
  const src = mat.data as Uint8Array;
  const out = new Uint8Array(w * h * 3);
  for (let i = 0, p = 0; i < w * h; i++, p += 3) {
    out[p] = src[p + 2]!;
    out[p + 1] = src[p + 1]!;
    out[p + 2] = src[p]!;
  }
  return out;
}

function alignPair(cv: Cv, refBgr: Cv, srcBgr: Cv) {
  const width = refBgr.cols as number;
  const height = refBgr.rows as number;
  const scales = [0.2, 0.45, 1];
  let current: Float32Array | null = null;
  let cc = 0;
  let prevW = width;
  for (const scale of scales) {
    const dw = Math.max(32, Math.round(width * scale));
    const dh = Math.max(32, Math.round(height * scale));
    const refG = resizeGray(cv, refBgr, dw, dh);
    const srcG = resizeGray(cv, srcBgr, dw, dh);
    const warp = cv.Mat.eye(2, 3, cv.CV_32F);
    const mask = new cv.Mat();
    try {
      if (current) {
        const s = dw / prevW;
        const data = warp.data32F as Float32Array;
        data[0] = current[0]!;
        data[1] = current[1]!;
        data[2] = current[2]! * s;
        data[3] = current[3]!;
        data[4] = current[4]!;
        data[5] = current[5]! * s;
      }
      const motion = scale < 0.35 ? cv.MOTION_EUCLIDEAN : cv.MOTION_AFFINE;
      const criteria = new cv.TermCriteria(
        cv.TermCriteria_EPS + cv.TermCriteria_COUNT,
        scale < 1 ? 50 : 100,
        scale < 1 ? 1e-4 : 1e-6,
      );
      cc = cv.findTransformECC(refG, srcG, warp, motion, criteria, mask, 5) as number;
      const next = copyAffine(warp);
      const tx = next[2]!;
      const ty = next[5]!;
      if (Math.abs(tx) > dw * 0.2 || Math.abs(ty) > dh * 0.2) break;
      current = next;
      prevW = dw;
    } catch {
      break;
    } finally {
      refG.delete();
      srcG.delete();
      warp.delete();
      mask.delete();
    }
  }
  if (!current || !(cc > 0.92)) return null;
  return { warp: current, cc };
}

function resizeGray(cv: Cv, bgr: Cv, dw: number, dh: number) {
  const small = new cv.Mat();
  const gray = new cv.Mat();
  cv.resize(bgr, small, new cv.Size(dw, dh), 0, 0, cv.INTER_AREA);
  cv.cvtColor(small, gray, cv.COLOR_BGR2GRAY);
  small.delete();
  return gray;
}

function scaleWarp(inv: Float32Array, sx: number, sy: number) {
  return Float32Array.from([
    inv[0]!,
    inv[1]! * (sx / sy),
    inv[2]! * sx,
    inv[3]! * (sy / sx),
    inv[4]!,
    inv[5]! * sy,
  ]);
}

function exposureWeights(bases: Uint8Array[], w: number, h: number) {
  const n = bases.length;
  const weights = bases.map(() => new Float32Array(w * h));
  for (let i = 0; i < w * h; i++) {
    let sum = 0;
    const p = i * 3;
    for (let k = 0; k < n; k++) {
      const src = bases[k]!;
      const r = src[p]! / 255;
      const g = src[p + 1]! / 255;
      const b = src[p + 2]! / 255;
      const y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      const span = Math.max(r, g, b) - Math.min(r, g, b);
      let weight = 0;
      if (y > 0.04 && y < 0.96) {
        const t = (y - 0.5) / 0.5;
        weight = (1 - t * t) * (0.25 + span);
      }
      weights[k]![i] = weight;
      sum += weight;
    }
    if (sum < 1e-6) {
      for (let k = 0; k < n; k++) weights[k]![i] = 1 / n;
    } else {
      for (let k = 0; k < n; k++) weights[k]![i] = weights[k]![i]! / sum;
    }
  }
  const radius = Math.max(2, Math.round(Math.min(w, h) / 180));
  for (let k = 0; k < n; k++) weights[k] = blurGray(weights[k]!, w, h, radius);
  for (let i = 0; i < w * h; i++) {
    let sum = 0;
    for (let k = 0; k < n; k++) sum += weights[k]![i]!;
    if (sum < 1e-6) {
      for (let k = 0; k < n; k++) weights[k]![i] = 1 / n;
    } else {
      for (let k = 0; k < n; k++) weights[k]![i] = weights[k]![i]! / sum;
    }
  }
  return weights;
}

function blurGray(src: Float32Array, w: number, h: number, radius: number) {
  const tmp = new Float32Array(w * h);
  const out = new Float32Array(w * h);
  const div = radius * 2 + 1;
  for (let y = 0; y < h; y++) {
    let acc = 0;
    for (let x = -radius; x <= radius; x++) acc += src[y * w + clampi(x, w)]!;
    for (let x = 0; x < w; x++) {
      tmp[y * w + x] = acc / div;
      acc += src[y * w + clampi(x + radius + 1, w)]! - src[y * w + clampi(x - radius, w)]!;
    }
  }
  for (let x = 0; x < w; x++) {
    let acc = 0;
    for (let y = -radius; y <= radius; y++) acc += tmp[clampi(y, h) * w + x]!;
    for (let y = 0; y < h; y++) {
      out[y * w + x] = acc / div;
      acc += tmp[clampi(y + radius + 1, h) * w + x]! - tmp[clampi(y - radius, h) * w + x]!;
    }
  }
  return out;
}

function clampi(v: number, n: number) {
  if (v < 0) return 0;
  if (v >= n) return n - 1;
  return v;
}

function weightedAverage(bases: Uint8Array[], weights: Float32Array[], w: number, h: number) {
  const out = new Float32Array(w * h * 3);
  for (let i = 0; i < w * h; i++) {
    let r = 0;
    let g = 0;
    let b = 0;
    for (let k = 0; k < bases.length; k++) {
      const weight = weights[k]![i]!;
      const p = i * 3;
      r += weight * bases[k]![p]!;
      g += weight * bases[k]![p + 1]!;
      b += weight * bases[k]![p + 2]!;
    }
    const q = i * 3;
    out[q] = r;
    out[q + 1] = g;
    out[q + 2] = b;
  }
  return out;
}

function localFlow(cv: Cv, refRgb: Uint8Array, srcRgb: Uint8Array, w: number, h: number) {
  const refG = grayMat(cv, refRgb, w, h);
  const srcG = grayMat(cv, srcRgb, w, h);
  const flow = new cv.Mat();
  try {
    cv.calcOpticalFlowFarneback(refG, srcG, flow, 0.5, 3, 21, 3, 5, 1.2, 0);
    const data = flow.data32F as Float32Array;
    const dx = new Float32Array(w * h);
    const dy = new Float32Array(w * h);
    const limit = Math.max(8, Math.round(Math.min(w, h) * 0.04));
    for (let i = 0; i < w * h; i++) {
      const x = data[i * 2]!;
      const y = data[i * 2 + 1]!;
      dx[i] = Math.abs(x) > limit ? 0 : x;
      dy[i] = Math.abs(y) > limit ? 0 : y;
    }
    return { dx, dy };
  } finally {
    refG.delete();
    srcG.delete();
    flow.delete();
  }
}

function grayMat(cv: Cv, rgb: Uint8Array, w: number, h: number) {
  const bgr = rgbToMat(cv, rgb, w, h);
  const gray = new cv.Mat();
  cv.cvtColor(bgr, gray, cv.COLOR_BGR2GRAY);
  bgr.delete();
  return gray;
}

function warpRgb(
  src: Uint8Array,
  w: number,
  h: number,
  flow: { dx: Float32Array; dy: Float32Array },
) {
  const out = new Uint8Array(w * h * 3);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const pix = sampleU8(src, w, h, x + flow.dx[i]!, y + flow.dy[i]!);
      const q = i * 3;
      out[q] = Math.round(pix[0]);
      out[q + 1] = Math.round(pix[1]);
      out[q + 2] = Math.round(pix[2]);
    }
  }
  return out;
}

function residualMask(src: Uint8Array, ref: Uint8Array, w: number, h: number) {
  const ratios: number[] = [];
  for (let i = 0; i < w * h; i += 17) {
    const p = i * 3;
    const a = (src[p]! + src[p + 1]! + src[p + 2]!) / 3;
    const b = (ref[p]! + ref[p + 1]! + ref[p + 2]!) / 3;
    if (a > 24 && a < 220 && b > 24 && b < 220) ratios.push((b * b) / (a * a));
  }
  ratios.sort((x, y) => x - y);
  const gain = ratios.length ? ratios[ratios.length >> 1]! : 1;
  const mask = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) {
    const p = i * 3;
    const a = (src[p]! + src[p + 1]! + src[p + 2]!) / 3;
    const b = (ref[p]! + ref[p + 1]! + ref[p + 2]!) / 3;
    if (a > 245 || b > 245 || a < 6 || b < 6) continue;
    const pred = ((a / 255) * (a / 255)) * gain;
    const got = (b / 255) * (b / 255);
    const err = Math.abs(pred - got) / (pred + got + 0.04);
    mask[i] = err > 0.22 ? Math.min(1, (err - 0.22) / 0.28) : 0;
  }
  return blurGray(mask, w, h, Math.max(3, Math.round(Math.min(w, h) / 140)));
}

function rejectGhosts(src: Uint8Array, ref: Uint8Array, mask: Float32Array) {
  const out = new Uint8Array(src.length);
  for (let i = 0, p = 0; i < mask.length; i++, p += 3) {
    const m = mask[i]!;
    out[p] = Math.round(src[p]! + (ref[p]! - src[p]!) * m);
    out[p + 1] = Math.round(src[p + 1]! + (ref[p + 1]! - src[p + 1]!) * m);
    out[p + 2] = Math.round(src[p + 2]! + (ref[p + 2]! - src[p + 2]!) * m);
  }
  return out;
}

function mertensBase(cv: Cv, bases: Uint8Array[], w: number, h: number) {
  const mats = bases.map((rgb) => rgbToMat(cv, rgb, w, h));
  const vec = new cv.MatVector();
  for (const mat of mats) vec.push_back(mat);
  const mertens = new cv.MergeMertens();
  const dst = new cv.Mat();
  const times = new cv.Mat();
  const response = new cv.Mat();
  try {
    mertens.process(vec, dst, times, response);
    const src = dst.data32F as Float32Array;
    const out = new Float32Array(w * h * 3);
    for (let i = 0, p = 0; i < w * h; i++, p += 3) {
      out[p] = Math.max(0, Math.min(1, src[p + 2]!)) * 255;
      out[p + 1] = Math.max(0, Math.min(1, src[p + 1]!)) * 255;
      out[p + 2] = Math.max(0, Math.min(1, src[p]!)) * 255;
    }
    return out;
  } finally {
    dst.delete();
    times.delete();
    response.delete();
    mertens.delete();
    vec.delete();
    for (const mat of mats) mat.delete();
  }
}

function writeStrip(
  out: Uint8Array,
  frames: U8Frame[],
  warps: (Float32Array | null)[],
  flows: ({ dx: Float32Array; dy: Float32Array } | null)[],
  ghosts: Float32Array[],
  weights: Float32Array[],
  low: Float32Array,
  lowW: Float32Array,
  width: number,
  height: number,
  baseW: number,
  baseH: number,
  y0: number,
  rows: number,
) {
  const n = frames.length;
  const sx = width / baseW;
  const sy = height / baseH;
  for (let row = 0; row < rows; row++) {
    const y = y0 + row;
    const by = ((y + 0.5) * baseH) / height - 0.5;
    for (let x = 0; x < width; x++) {
      const bx = ((x + 0.5) * baseW) / width - 0.5;
      let r = 0;
      let g = 0;
      let b = 0;
      let wsum = 0;
      for (let k = 0; k < n; k++) {
        const keep = 1 - sampleWeight(ghosts[k]!, baseW, baseH, bx, by);
        const weight = sampleWeight(weights[k]!, baseW, baseH, bx, by) * keep;
        if (weight < 0.001) continue;
        const flow = flows[k];
        let fx = x;
        let fy = y;
        if (flow) {
          fx += sampleWeight(flow.dx, baseW, baseH, bx, by) * sx;
          fy += sampleWeight(flow.dy, baseW, baseH, bx, by) * sy;
        }
        const src = sampleFrame(frames[k]!, warps[k] ?? null, fx, fy, width, height);
        r += weight * src[0];
        g += weight * src[1];
        b += weight * src[2];
        wsum += weight;
      }
      if (wsum < 1e-4) wsum = 1;
      const base = sampleRgb(low, baseW, baseH, bx, by);
      const avg = sampleRgb(lowW, baseW, baseH, bx, by);
      const q = (y * width + x) * 3;
      out[q] = clamp8(base[0] + r / wsum - avg[0]);
      out[q + 1] = clamp8(base[1] + g / wsum - avg[1]);
      out[q + 2] = clamp8(base[2] + b / wsum - avg[2]);
    }
  }
}

function sampleWeight(src: Float32Array, w: number, h: number, x: number, y: number) {
  const x0 = clampi(Math.floor(x), w);
  const y0 = clampi(Math.floor(y), h);
  const x1 = clampi(x0 + 1, w);
  const y1 = clampi(y0 + 1, h);
  const tx = x <= 0 ? 0 : x >= w - 1 ? 0 : x - Math.floor(x);
  const ty = y <= 0 ? 0 : y >= h - 1 ? 0 : y - Math.floor(y);
  const v00 = src[y0 * w + x0]!;
  const v10 = src[y0 * w + x1]!;
  const v01 = src[y1 * w + x0]!;
  const v11 = src[y1 * w + x1]!;
  return v00 * (1 - tx) * (1 - ty) + v10 * tx * (1 - ty) + v01 * (1 - tx) * ty + v11 * tx * ty;
}

function sampleRgb(src: Float32Array, w: number, h: number, x: number, y: number) {
  const x0 = clampi(Math.floor(x), w);
  const y0 = clampi(Math.floor(y), h);
  const x1 = clampi(x0 + 1, w);
  const y1 = clampi(y0 + 1, h);
  const tx = x <= 0 ? 0 : x >= w - 1 ? 0 : x - Math.floor(x);
  const ty = y <= 0 ? 0 : y >= h - 1 ? 0 : y - Math.floor(y);
  const out = [0, 0, 0];
  for (let c = 0; c < 3; c++) {
    const v00 = src[(y0 * w + x0) * 3 + c]!;
    const v10 = src[(y0 * w + x1) * 3 + c]!;
    const v01 = src[(y1 * w + x0) * 3 + c]!;
    const v11 = src[(y1 * w + x1) * 3 + c]!;
    out[c] = v00 * (1 - tx) * (1 - ty) + v10 * tx * (1 - ty) + v01 * (1 - tx) * ty + v11 * tx * ty;
  }
  return out;
}

function sampleFrame(
  frame: U8Frame,
  warp: Float32Array | null,
  x: number,
  y: number,
  refW: number,
  refH: number,
) {
  let sx = (x * frame.width) / Math.max(1, refW);
  let sy = (y * frame.height) / Math.max(1, refH);
  if (warp) {
    const mx = warp[0]! * x + warp[1]! * y + warp[2]!;
    const my = warp[3]! * x + warp[4]! * y + warp[5]!;
    sx = (mx * frame.width) / Math.max(1, refW);
    sy = (my * frame.height) / Math.max(1, refH);
  }
  return sampleU8(frame.u8, frame.width, frame.height, sx, sy);
}

function sampleU8(src: Uint8Array, w: number, h: number, x: number, y: number) {
  const x0 = clampi(Math.floor(x), w);
  const y0 = clampi(Math.floor(y), h);
  const x1 = clampi(x0 + 1, w);
  const y1 = clampi(y0 + 1, h);
  const tx = x <= 0 ? 0 : x >= w - 1 ? 0 : x - Math.floor(x);
  const ty = y <= 0 ? 0 : y >= h - 1 ? 0 : y - Math.floor(y);
  const out = [0, 0, 0];
  for (let c = 0; c < 3; c++) {
    const v00 = src[(y0 * w + x0) * 3 + c]!;
    const v10 = src[(y0 * w + x1) * 3 + c]!;
    const v01 = src[(y1 * w + x0) * 3 + c]!;
    const v11 = src[(y1 * w + x1) * 3 + c]!;
    out[c] = v00 * (1 - tx) * (1 - ty) + v10 * tx * (1 - ty) + v01 * (1 - tx) * ty + v11 * tx * ty;
  }
  return out;
}

function clamp8(v: number) {
  const x = Math.round(v);
  if (x < 0) return 0;
  if (x > 255) return 255;
  return x;
}

function copyAffine(mat: Cv) {
  const data = (mat.data32F ?? mat.data64F) as Float32Array | Float64Array;
  return Float32Array.from([data[0]!, data[1]!, data[2]!, data[3]!, data[4]!, data[5]!]);
}

