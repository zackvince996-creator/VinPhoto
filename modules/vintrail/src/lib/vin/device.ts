export function deviceProfile(): { mobile: boolean; memory: number; longEdge: number; perGroup: number } {
  const nav = navigator as Navigator & { deviceMemory?: number };
  const memory = nav.deviceMemory ?? 4;
  const mobile = window.matchMedia("(pointer: coarse)").matches || window.matchMedia("(max-width: 800px)").matches;
  if (mobile && memory <= 4) return { mobile: true, memory, longEdge: 1280, perGroup: 16 };
  if (mobile) return { mobile: true, memory, longEdge: 1600, perGroup: 24 };
  if (memory <= 4) return { mobile: false, memory, longEdge: 1920, perGroup: 30 };
  if (memory >= 8) return { mobile: false, memory, longEdge: 3200, perGroup: 48 };
  return { mobile: false, memory, longEdge: 2048, perGroup: 36 };
}

export function cpuBudget(frames: number, longEdge: number, raw: boolean) {
  const cores = navigator.hardwareConcurrency || 2;
  const memory = (navigator as Navigator & { deviceMemory?: number }).deviceMemory;
  const mobile = window.matchMedia("(pointer: coarse)").matches || window.matchMedia("(max-width: 800px)").matches;
  let prep = 1;
  let rawPool = 1;
  if (mobile) {
    prep = cores >= 6 ? 2 : 1;
  } else {
    const coreCap = Math.min(8, Math.max(2, cores - 1));
    prep = memory == null ? Math.min(6, Math.max(2, cores - 1)) : memory >= 8 ? coreCap : memory >= 4 ? Math.min(4, coreCap) : 2;
    rawPool = memory != null && memory < 8 ? 1 : cores >= 8 ? 3 : 2;
    if (longEdge === 0 || longEdge >= 4096) rawPool = Math.min(rawPool, memory != null && memory >= 16 ? 2 : 1);
  }
  if (frames <= 3) {
    prep = 1;
    rawPool = 1;
  } else if (!raw && longEdge > 0 && longEdge < 1400 && frames < 16) {
    prep = Math.min(prep, 2);
  }
  return {
    prep: Math.max(1, Math.min(prep, Math.max(1, frames))),
    raw: Math.max(1, Math.min(rawPool, Math.max(1, frames))),
    recycleOnGroup: mobile,
    previewEdge: mobile ? 960 : 1280,
    previewGap: mobile ? 850 : 400,
    yieldGap: mobile ? 28 : 70,
  };
}
