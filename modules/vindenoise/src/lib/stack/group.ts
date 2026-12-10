export type TimedShot = { id: string; time: number; kind?: string | null };

/** Split a burst when the capture gap exceeds `gapMs`. Equal timestamps stay together.
 *  Frames the camera marked as the same multi-frame set stay together a bit longer,
 *  and are not mixed with unmarked shots. */
export function groupIdsByTime(items: TimedShot[], gapMs = 3000): string[][] {
  const order = items.map((item, index) => ({ ...item, index }));
  order.sort((a, b) => a.time - b.time || a.index - b.index);
  const groups: string[][] = [];
  let lastTime = Number.NEGATIVE_INFINITY;
  let lastKind: string | null = null;
  for (const item of order) {
    const kind = item.kind || null;
    const current = groups[groups.length - 1];
    const kindChanged = kind !== lastKind && (kind !== null || lastKind !== null);
    const limit = kind && kind === lastKind ? 20_000 : gapMs;
    if (!current || kindChanged || (Number.isFinite(lastTime) && item.time - lastTime > limit)) {
      groups.push([item.id]);
    } else {
      current.push(item.id);
    }
    lastTime = item.time;
    lastKind = kind;
  }
  return groups;
}
