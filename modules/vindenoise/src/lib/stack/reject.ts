export type ShotStats = {
  id: string;
  blur: number;
  meanLinear: number;
  psr: number;
  shiftX: number;
  shiftY: number;
};

export type RejectReason = "糊" | "曝光离群" | "对不齐" | null;

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[sorted.length >> 1]!;
}

/** Kappa-sigma is for pixels. This pass rejects whole frames before the stack. */
export function classifyFrames(
  stats: ShotStats[],
  refId: string,
  width: number,
  height: number,
): Map<string, RejectReason> {
  const reasons = new Map<string, RejectReason>();
  if (stats.length === 0) return reasons;
  const medBlur = median(stats.map((s) => s.blur));
  const medMean = median(stats.map((s) => s.meanLinear));
  const limit = 0.12 * Math.max(width, height);
  for (const shot of stats) {
    if (shot.id === refId) {
      reasons.set(shot.id, null);
      continue;
    }
    const shift = Math.hypot(shot.shiftX, shot.shiftY);
    let reason: RejectReason = null;
    if (shot.psr < 6.5 || shift > limit) reason = "对不齐";
    else if (medMean > 0.025) {
      const ratio = (shot.meanLinear + 1e-5) / (medMean + 1e-5);
      if (ratio < 0.45 || ratio > 2.3) reason = "曝光离群";
    }
    if (!reason && medBlur > 1e-6 && shot.blur < medBlur * 0.4) reason = "糊";
    reasons.set(shot.id, reason);
  }
  return reasons;
}

export function pickReference(stats: ShotStats[]): string {
  const medMean = median(stats.map((s) => s.meanLinear));
  let best = stats[0]?.id ?? "";
  let bestBlur = -1;
  for (const shot of stats) {
    if (medMean > 0.025) {
      const ratio = (shot.meanLinear + 1e-5) / (medMean + 1e-5);
      if (ratio < 0.45 || ratio > 2.3) continue;
    }
    if (shot.blur > bestBlur) {
      bestBlur = shot.blur;
      best = shot.id;
    }
  }
  if (bestBlur < 0 && stats[0]) {
    for (const shot of stats) {
      if (shot.blur > bestBlur) {
        bestBlur = shot.blur;
        best = shot.id;
      }
    }
  }
  return best;
}
