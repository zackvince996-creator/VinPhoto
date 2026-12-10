import { alignInset, estimateAlign, warpRgb } from "@/lib/vin/align";
import { configureRawPool, decodeFrame, recycleRawDecoder } from "@/lib/vin/decode";
import { cpuBudget } from "@/lib/vin/device";
import { encodeExport, previewDataUrl } from "@/lib/vin/export";
import { fileKind } from "@/lib/vin/group";
import {
  blendMax,
  blendMean,
  coverTo,
  cropBuffer,
  cropFloat,
  floatToUint16,
  landscapeMask,
  makeLuma,
  medianLuma,
  scaleRgb,
  streakMaskFromLuma,
  suppressHotPixels,
  type Luma,
} from "@/lib/vin/image";
import { loadPrepared } from "@/lib/vin/prep-pool";
import type { FrameInfo, Rgb16, Settings } from "@/lib/vin/types";

export type StackProgress = {
  groupIndex: number;
  groupCount: number;
  frameIndex: number;
  frameCount: number;
  totalDone: number;
  totalCount: number;
  currentName: string;
  kept: number;
  skipped: number;
  message: string;
};

export type GroupPreview = { index: number; frames: number; url: string; blob?: Blob };

export type StackStats = {
  total: number;
  kept: number;
  skipped: number;
  warped: number;
  stable: number;
  alignDropped: number;
  streaks: number;
  ms: number;
  skipSamples: string[];
};

export type StackOutput = {
  width: number;
  height: number;
  rgb: Uint16Array | null;
  previewUrl: string;
  groups: GroupPreview[];
  merged: boolean;
  stats: StackStats;
};

function yieldUi(ms = 0) {
  if (typeof document !== "undefined" && document.visibilityState === "hidden") {
    return new Promise<void>((resolve) => {
      const channel = new MessageChannel();
      channel.port1.onmessage = () => resolve();
      channel.port2.postMessage(0);
    });
  }
  return new Promise<void>((resolve) => setTimeout(resolve, ms));
}

class StackSession {
  private acc: Uint16Array | Float32Array | null = null;
  private width = 0;
  private height = 0;
  private count = 0;
  private refLuma: Luma | null = null;
  private refMask: Uint8Array | null = null;
  private refMedian: number | null = null;
  private crop = { l: 0, t: 0, r: 0, b: 0 };
  kept = 0;
  skipped = 0;
  warped = 0;
  stable = 0;
  alignDropped = 0;
  streaks = 0;
  skipSamples: string[] = [];

  constructor(
    private settings: Settings,
    private signal: AbortSignal,
  ) {}

  private note(name: string, reason: string) {
    this.skipped++;
    if (this.skipSamples.length < 8) this.skipSamples.push(`${name}：${reason}`);
  }

  async add(frame: FrameInfo, prepared?: Rgb16, hotDone = false): Promise<void> {
    if (this.signal.aborted) throw new DOMException("取消", "AbortError");
    let rgb = prepared ?? (await decodeFrame(frame.file, this.settings.longEdge));
    if (!this.width) {
      this.width = rgb.width;
      this.height = rgb.height;
    } else if (rgb.width !== this.width || rgb.height !== this.height) {
      rgb = coverTo(rgb, this.width, this.height);
    }
    if (this.settings.hotPixel && !hotDone) suppressHotPixels(rgb.data, rgb.width, rgb.height);
    const med = medianLuma(rgb.data, rgb.width, rgb.height);
    if (this.settings.rejectOutliers) {
      if (this.refMedian == null && med > 50000) {
        this.note(frame.name, "过亮，已跳过");
        return;
      }
      if (this.refMedian != null && med > this.refMedian * 3 && med > 22000) {
        this.note(frame.name, "明显过亮，已跳过");
        return;
      }
      if (this.refMedian != null && med < 400 && this.refMedian > 3000) {
        this.note(frame.name, "几乎全黑，已跳过");
        return;
      }
    }
    if (this.settings.align !== "off") {
      const alignWork = this.settings.align === "distortion" ? 720 : this.settings.align === "similarity" ? 560 : 480;
      const luma = makeLuma(rgb.data, rgb.width, rgb.height, Math.min(alignWork, rgb.width));
      if (!this.refLuma) {
        this.refLuma = luma;
        this.refMask = landscapeMask(luma);
        this.stable++;
      } else if (this.refMask) {
        const model = estimateAlign(this.refLuma, luma, this.refMask, this.settings.align, rgb.width, rgb.height);
        if (model.kind === "warp") {
          const data = await warpRgb(rgb.data, rgb.width, rgb.height, model, () => this.signal.aborted);
          rgb = { width: rgb.width, height: rgb.height, data };
          if (this.settings.autoCrop) {
            const inset = alignInset(model, rgb.width, rgb.height);
            this.crop.l = Math.max(this.crop.l, inset.l);
            this.crop.t = Math.max(this.crop.t, inset.t);
            this.crop.r = Math.max(this.crop.r, inset.r);
            this.crop.b = Math.max(this.crop.b, inset.b);
          }
          this.warped++;
        } else if (model.kind === "drop") this.alignDropped++;
        else this.stable++;
      }
    }
    if (this.settings.exposureMatch && this.refMedian != null && med > 200) {
      scaleRgb(rgb.data, Math.min(1.6, Math.max(0.6, this.refMedian / med)));
    }
    if (this.refMedian == null) this.refMedian = med;

    let mask: Uint8Array | null = null;
    let mw = 0;
    let mh = 0;
    if (this.settings.streakReject && this.acc) {
      const luma = makeLuma(rgb.data, rgb.width, rgb.height, Math.min(360, rgb.width));
      mask = streakMaskFromLuma(luma);
      if (mask) {
        this.streaks++;
        mw = luma.w;
        mh = luma.h;
      }
    }

    if (!this.acc) {
      this.acc = this.settings.blend === "max" ? rgb.data.slice() : Float32Array.from(rgb.data);
      this.count = 1;
    } else if (this.acc instanceof Uint16Array) {
      blendMax(this.acc, rgb.data, mask, this.width, this.height, mw, mh);
      this.count++;
    } else {
      blendMean(this.acc, rgb.data, this.count, mask, this.width, this.height, mw, mh);
      this.count++;
    }
    this.kept++;
  }

  liveUrl(maxEdge = 1280): string {
    if (!this.acc || !this.width) return "";
    return previewDataUrl(this.acc, this.width, this.height, maxEdge);
  }

  finish(): Rgb16 {
    if (!this.acc || !this.kept) throw new Error("没有成功合成的帧");
    let out: Rgb16;
    if (this.acc instanceof Float32Array) {
      const cropped = this.settings.autoCrop
        ? cropFloat(this.acc, this.width, this.height, this.crop.l, this.crop.t, this.crop.r, this.crop.b)
        : { data: this.acc, width: this.width, height: this.height };
      out = { width: cropped.width, height: cropped.height, data: floatToUint16(cropped.data) };
    } else {
      out = this.settings.autoCrop
        ? cropBuffer(this.acc, this.width, this.height, this.crop.l, this.crop.t, this.crop.r, this.crop.b)
        : { width: this.width, height: this.height, data: this.acc };
    }
    if (this.settings.hotPixel) suppressHotPixels(out.data, out.width, out.height);
    return out;
  }
}

export async function runStack(opts: {
  groups: FrameInfo[][];
  settings: Settings;
  signal: AbortSignal;
  onProgress: (progress: StackProgress) => void;
  onPreview: (url: string) => void;
  onGroupPreview: (group: GroupPreview) => void;
}): Promise<StackOutput> {
  const started = performance.now();
  const { groups, settings, signal } = opts;
  const total = groups.reduce((n, g) => n + g.length, 0);
  const previews: GroupPreview[] = [];
  let done = 0;
  const session = settings.mergeGroups ? new StackSession(settings, signal) : null;
  let lastRgb: Rgb16 | null = null;
  const anyRaw = groups.some((group) => group.some((frame) => fileKind(frame.file) === "raw"));
  const budget = cpuBudget(total, settings.longEdge, anyRaw);
  configureRawPool(anyRaw ? budget.raw : 1);

  const pushStats = (into: StackStats, part: StackSession) => {
    into.kept += part.kept;
    into.skipped += part.skipped;
    into.warped += part.warped;
    into.stable += part.stable;
    into.alignDropped += part.alignDropped;
    into.streaks += part.streaks;
    for (const sample of part.skipSamples) if (into.skipSamples.length < 8) into.skipSamples.push(sample);
  };

  const stats: StackStats = {
    total,
    kept: 0,
    skipped: 0,
    warped: 0,
    stable: 0,
    alignDropped: 0,
    streaks: 0,
    ms: 0,
    skipSamples: [],
  };

  let lastPreview = 0;
  let lastYield = performance.now();

  try {
    for (let g = 0; g < groups.length; g++) {
      const bucket = session ?? new StackSession(settings, signal);
      const beforeKept = bucket.kept;
      const group = groups[g];
      const rawCount = group.filter((frame) => fileKind(frame.file) === "raw").length;
      const width =
        rawCount === group.length
          ? Math.min(group.length, budget.raw + 1)
          : rawCount === 0
            ? Math.min(group.length, Math.max(1, budget.prep))
            : Math.min(group.length, Math.max(budget.prep, budget.raw + 1));
      const pending: Array<Promise<{ frame: FrameInfo; rgb: Rgb16; hotDone: boolean }>> = [];
      let cursor = 0;
      const schedule = () => {
        while (pending.length < width && cursor < group.length) {
          if (signal.aborted) return;
          const frame = group[cursor++];
          pending.push(
            loadPrepared(frame.file, settings.longEdge, settings.hotPixel, budget.prep).then((prepared) => ({
              frame,
              ...prepared,
            })),
          );
        }
      };
      schedule();
      for (let i = 0; i < group.length; i++) {
        if (signal.aborted) throw new DOMException("取消", "AbortError");
        const frame = group[i];
        opts.onProgress({
          groupIndex: g,
          groupCount: groups.length,
          frameIndex: i,
          frameCount: group.length,
          totalDone: done,
          totalCount: total,
          currentName: frame.name,
          kept: session ? session.kept : stats.kept + bucket.kept,
          skipped: session ? session.skipped : stats.skipped + bucket.skipped,
          message: settings.mergeGroups ? `第 ${g + 1} / ${groups.length} 组` : `第 ${g + 1} 组`,
        });
        try {
          const prepared = await pending.shift();
          schedule();
          if (!prepared) throw new Error("解码失败");
          await bucket.add(prepared.frame, prepared.rgb, prepared.hotDone);
        } catch (error) {
          if (error instanceof DOMException && error.name === "AbortError") throw error;
          schedule();
          bucket.skipped++;
          if (bucket.skipSamples.length < 8) {
            bucket.skipSamples.push(`${frame.name}：${error instanceof Error ? error.message : "解码失败"}`);
          }
        }
        done++;
        const now = performance.now();
        if (bucket.kept > 0 && (i === group.length - 1 || now - lastPreview > budget.previewGap)) {
          lastPreview = now;
          const url = bucket.liveUrl(budget.previewEdge);
          if (url) opts.onPreview(url);
        }
        if (now - lastYield > budget.yieldGap || signal.aborted) {
          await yieldUi(0);
          lastYield = performance.now();
        }
      }
      const gained = bucket.kept - beforeKept;
      if (!session) {
        if (!bucket.kept) {
          pushStats(stats, bucket);
          if (budget.recycleOnGroup) await recycleRawDecoder();
          continue;
        }
        const rgb = bucket.finish();
        lastRgb = rgb;
        const url = previewDataUrl(rgb.data, rgb.width, rgb.height, 0);
        let blob: Blob | undefined;
        try {
          blob = await encodeExport(rgb.data, rgb.width, rgb.height, settings.exportFormat, settings.jpgQuality);
        } catch (error) {
          if (bucket.skipSamples.length < 8) {
            bucket.skipSamples.push(`第 ${g + 1} 组导出失败：${error instanceof Error ? error.message : "编码失败"}`);
          }
        }
        const item = { index: g, frames: gained, url, blob };
        previews.push(item);
        opts.onGroupPreview(item);
        opts.onPreview(url);
        pushStats(stats, bucket);
        if (budget.recycleOnGroup) await recycleRawDecoder();
        await yieldUi(0);
      } else {
        const url = bucket.liveUrl(budget.previewEdge);
        if (url && (g % Math.max(1, Math.ceil(groups.length / 18)) === 0 || g === groups.length - 1)) {
          const item = { index: g, frames: gained, url };
          previews.push(item);
          opts.onGroupPreview(item);
        }
        if (budget.recycleOnGroup) await recycleRawDecoder();
      }
    }
  } catch (error) {
    await recycleRawDecoder();
    throw error;
  } finally {
    if (!budget.recycleOnGroup) await recycleRawDecoder();
  }

  if (session) {
    const rgb = session.finish();
    lastRgb = rgb;
    pushStats(stats, session);
    const url = previewDataUrl(rgb.data, rgb.width, rgb.height, 0);
    opts.onPreview(url);
    stats.ms = performance.now() - started;
    return {
      width: rgb.width,
      height: rgb.height,
      rgb: rgb.data,
      previewUrl: url,
      groups: previews.length ? previews : [{ index: 0, frames: rgb.width ? session.kept : 0, url }],
      merged: true,
      stats,
    };
  }

  if (!lastRgb) throw new Error("没有成功合成的帧");
  stats.ms = performance.now() - started;
  const lastPreviewUrl = previews[previews.length - 1];
  return {
    width: lastRgb.width,
    height: lastRgb.height,
    rgb: null,
    previewUrl: lastPreviewUrl?.url ?? "",
    groups: previews,
    merged: false,
    stats,
  };
}
