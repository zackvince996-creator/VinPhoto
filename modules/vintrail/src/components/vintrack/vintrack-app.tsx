import { useEffect, useMemo, useRef, useState } from "react";
import {
  Download,
  FolderOpen,
  ImagePlus,
  LoaderCircle,
  RotateCcw,
  Share2,
  TriangleAlert,
} from "lucide-react";
import { deviceProfile } from "@/lib/vin/device";
import { beginBackgroundRun, notifyIfHidden, setBackgroundLabel } from "@/lib/vin/background";
import { isStandaloneApp, requestInstall } from "@/lib/vin/install";
import { makeDemoFiles } from "@/lib/vin/demo";
import { probeHeader } from "@/lib/vin/exif";
import { downloadBlob, encodeExport, exportName, shareOrDownload } from "@/lib/vin/export";
import {
  estimateMemoryMB,
  fileAccepted,
  fileKind,
  formatBytes,
  makeGroups,
  sortFrames,
} from "@/lib/vin/group";
import { runStack, type GroupPreview, type StackOutput } from "@/lib/vin/pipeline";
import {
  DEFAULT_SETTINGS,
  LONG_EDGE_OPTIONS,
  type AlignMode,
  type BlendMode,
  type ExportFormat,
  type FrameInfo,
  type GroupMode,
  type Settings,
  type SortMode,
} from "@/lib/vin/types";

const STORE_KEY = "vintrack-settings-v1";
const MAX_FILES = 8000;

function clock(ms: number) {
  const s = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

function ChoiceGrid<T extends string | number>({
  label,
  value,
  options,
  onChange,
  cols,
}: {
  label: string;
  value: T;
  options: { value: T; label: string; hint?: string }[];
  onChange: (value: T) => void;
  cols: string;
}) {
  return (
    <fieldset>
      <legend className="mb-2 text-sm font-medium">{label}</legend>
      <div className={`grid gap-2 ${cols}`} role="radiogroup" aria-label={label}>
        {options.map((option) => {
          const on = option.value === value;
          return (
            <button
              key={String(option.value)}
              type="button"
              role="radio"
              aria-checked={on}
              onClick={() => onChange(option.value)}
              className={`min-h-11 rounded-lg border px-3 py-2 text-left ${on ? "border-primary bg-primary/15 text-fg" : "border-border bg-surface text-fg"}`}
            >
              <span className="block text-sm font-medium">{option.label}</span>
              {option.hint ? <span className="mt-0.5 block text-xs text-muted">{option.hint}</span> : null}
            </button>
          );
        })}
      </div>
    </fieldset>
  );
}

function ToggleRow({
  on,
  label,
  hint,
  onChange,
}: {
  on: boolean;
  label: string;
  hint: string;
  onChange: (on: boolean) => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      onClick={() => onChange(!on)}
      className="flex w-full items-center justify-between gap-4 rounded-lg border border-border bg-surface px-4 py-3 text-left"
    >
      <span>
        <span className="block text-sm font-medium">{label}</span>
        <span className="mt-1 block text-sm text-muted">{hint}</span>
      </span>
      <span className={`relative h-7 w-12 shrink-0 rounded-full ${on ? "switch-on bg-primary" : "bg-border"}`}>
        <span className="switch-knob absolute top-0.5 h-6 w-6 rounded-full bg-fg" />
      </span>
    </button>
  );
}

type RunState = {
  done: number;
  total: number;
  name: string;
  message: string;
  group: number;
  groups: number;
  kept: number;
  skipped: number;
  started: number;
};

export function VintrackApp() {
  const [settings, setSettings] = useState<Settings>(DEFAULT_SETTINGS);
  const [ready, setReady] = useState(false);
  const [mobile, setMobile] = useState(false);
  const [frames, setFrames] = useState<FrameInfo[]>([]);
  const [step, setStep] = useState(0);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [drag, setDrag] = useState(false);
  const [probing, setProbing] = useState("");
  const [busy, setBusy] = useState("");
  const [preview, setPreview] = useState("");
  const [shots, setShots] = useState<GroupPreview[]>([]);
  const [output, setOutput] = useState<StackOutput | null>(null);
  const [run, setRun] = useState<RunState | null>(null);
  const [zoom, setZoom] = useState(1);
  const [exporting, setExporting] = useState(false);
  const [installMode, setInstallMode] = useState<"unknown" | "web" | "app">("unknown");
  const [iosHelp, setIosHelp] = useState(false);
  const albumRef = useRef<HTMLInputElement>(null);
  const rawRef = useRef<HTMLInputElement>(null);
  const idRef = useRef(1);
  const epochRef = useRef(0);
  const framesRef = useRef(frames);
  const abortRef = useRef<AbortController | null>(null);
  const savedBeforeDemo = useRef<Settings | null>(null);
  framesRef.current = frames;

  useEffect(() => {
    const profile = deviceProfile();
    setMobile(profile.mobile);
    try {
      const saved = localStorage.getItem(STORE_KEY);
      const hotOn = localStorage.getItem("vintrack-hotpixel-v2");
      if (saved) {
        const parsed = JSON.parse(saved) as Partial<Settings>;
        if (!hotOn) parsed.hotPixel = true;
        setSettings({ ...DEFAULT_SETTINGS, ...parsed });
      } else setSettings((s) => ({ ...s, longEdge: profile.longEdge, groupValue: profile.perGroup }));
      if (!hotOn) localStorage.setItem("vintrack-hotpixel-v2", "1");
    } catch {
      setSettings((s) => ({ ...s, longEdge: profile.longEdge, groupValue: profile.perGroup }));
    }
    setReady(true);
  }, []);

  useEffect(() => {
    const sync = () => setInstallMode(isStandaloneApp() ? "app" : "web");
    sync();
    window.addEventListener("appinstalled", sync);
    const mq = window.matchMedia("(display-mode: standalone)");
    mq.addEventListener("change", sync);
    return () => {
      window.removeEventListener("appinstalled", sync);
      mq.removeEventListener("change", sync);
    };
  }, []);

  useEffect(() => {
    if (!ready) return;
    if (savedBeforeDemo.current) {
      const held = savedBeforeDemo.current;
      const demo: Settings = {
        ...held,
        align: "translation",
        streakReject: true,
        blend: "max",
        longEdge: 960,
        groupMode: "perGroup",
        groupValue: 4,
        mergeGroups: true,
        rejectOutliers: true,
        exposureMatch: true,
        autoCrop: true,
      };
      if (JSON.stringify(settings) === JSON.stringify(demo)) return;
      savedBeforeDemo.current = null;
    }
    localStorage.setItem(STORE_KEY, JSON.stringify(settings));
  }, [settings, ready]);

  const ordered = useMemo(() => sortFrames(frames, settings.sort), [frames, settings.sort]);
  const groups = useMemo(
    () => makeGroups(ordered, settings.groupMode, settings.groupValue),
    [ordered, settings.groupMode, settings.groupValue],
  );
  const totalBytes = frames.reduce((n, f) => n + f.size, 0);
  const sized = frames.find((f) => f.width && f.height);
  const hasRaw = frames.some((f) => fileKind(f.file) !== "bitmap");
  const memory = estimateMemoryMB(settings.longEdge, sized?.width ?? null, sized?.height ?? null, hasRaw);
  const counts = groups.map((g) => g.length);
  const edgeLabel = LONG_EDGE_OPTIONS.some((o) => o.value === settings.longEdge)
    ? null
    : `当前长边 ${settings.longEdge}`;

  async function probeSome(list: FrameInfo[], deepFirst: boolean) {
    const token = ++epochRef.current;
    const batch = new Map<string, { time: number | null; width: number | null; height: number | null }>();
    for (let i = 0; i < list.length; i++) {
      if (epochRef.current !== token) return;
      try {
        const meta = await probeHeader(list[i].file, deepFirst && i === 0);
        batch.set(list[i].id, meta);
      } catch {
        /* header probe is best-effort */
      }
      if (batch.size >= 16 || i === list.length - 1) {
        const snap = new Map(batch);
        batch.clear();
        setFrames((curr) =>
          curr.map((f) => {
            const meta = snap.get(f.id);
            if (!meta) return f;
            return {
              ...f,
              time: meta.time ?? f.time,
              width: meta.width ?? f.width,
              height: meta.height ?? f.height,
            };
          }),
        );
        setProbing(i + 1 < list.length ? `正在读拍摄时间 ${i + 1}/${list.length}` : "");
        await new Promise<void>((r) => setTimeout(r, 0));
      }
    }
    if (epochRef.current === token) setProbing("");
  }

  function addFiles(list: FileList | File[]) {
    const incoming = Array.from(list);
    const rejected = incoming.filter((f) => !fileAccepted(f)).length;
    const accepted = incoming.filter(fileAccepted);
    setError("");
    setFrames((curr) => {
      const room = Math.max(0, MAX_FILES - curr.length);
      const next = accepted.slice(0, room).map((file) => ({
        id: `f${idRef.current++}`,
        file,
        name: file.name || "未命名",
        size: file.size,
        time: null,
        width: null,
        height: null,
      }));
      const ignored = accepted.length - next.length;
      if (rejected || ignored) {
        setNotice(
          `${rejected ? `${rejected} 个文件格式不支持。` : ""}${ignored ? ` 超出 ${MAX_FILES} 张上限，已忽略 ${ignored} 张。` : ""}`,
        );
      }
      const merged = curr.concat(next);
      if (next.length) void probeSome(next, !curr.some((f) => f.width && f.height));
      return merged;
    });
  }

  function resetAll() {
    epochRef.current++;
    abortRef.current?.abort();
    const back = savedBeforeDemo.current;
    savedBeforeDemo.current = null;
    setFrames([]);
    setOutput(null);
    setPreview("");
    setShots([]);
    setRun(null);
    setStep(0);
    setError("");
    setNotice("");
    setZoom(1);
    if (back) setSettings(back);
  }

  async function loadDemo() {
    setBusy("正在生成一段可试合成的示例星空…");
    setError("");
    try {
      const files = await makeDemoFiles();
      epochRef.current++;
      const next = files.map((file) => ({
        id: `f${idRef.current++}`,
        file,
        name: file.name,
        size: file.size,
        time: file.lastModified,
        width: 720,
        height: 480,
      }));
      setFrames(next);
      savedBeforeDemo.current = settings;
      setSettings((s) => ({
        ...s,
        align: "translation",
        streakReject: true,
        blend: "max",
        longEdge: 960,
        groupMode: "perGroup",
        groupValue: 4,
        mergeGroups: true,
        rejectOutliers: true,
        exposureMatch: true,
        autoCrop: true,
      }));
      setNotice("示例里后半段有 5 像素位移，并有一条飞机划痕。已替你打开平移对齐和划痕去除，三脚架实拍可以关掉对齐。");
      setStep(1);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "示例生成失败");
    } finally {
      setBusy("");
    }
  }

  async function start() {
    if (!ordered.length || !groups.length) return;
    setStep(2);
    setOutput(null);
    setPreview("");
    setShots([]);
    setError("");
    setZoom(1);
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    const started = performance.now();
    const previousTitle = document.title;
    const stopBackground = beginBackgroundRun();
    setRun({
      done: 0,
      total: ordered.length,
      name: "",
      message: "准备解码",
      group: 0,
      groups: groups.length,
      kept: 0,
      skipped: 0,
      started,
    });
    try {
      const result = await runStack({
        groups,
        settings,
        signal: ctrl.signal,
        onProgress: (p) => {
          const pctNow = p.totalCount ? Math.round((p.totalDone / p.totalCount) * 100) : 0;
          document.title = `合成 ${pctNow}% · VinTrail`;
          setBackgroundLabel(`正在合成 ${pctNow}%`);
          setRun({
            done: p.totalDone,
            total: p.totalCount,
            name: p.currentName,
            message: p.message,
            group: p.groupIndex,
            groups: p.groupCount,
            kept: p.kept,
            skipped: p.skipped,
            started,
          });
        },
        onPreview: setPreview,
        onGroupPreview: (g) => setShots((prev) => [...prev.filter((x) => x.index !== g.index), g].sort((a, b) => a.index - b.index)),
      });
      setOutput(result);
      setPreview(result.previewUrl);
      setShots(result.groups);
      setStep(3);
      notifyIfHidden("星轨已合成", "可以回来导出成片。");
    } catch (reason) {
      if (reason instanceof DOMException && reason.name === "AbortError") setNotice("已取消。");
      else setError(reason instanceof Error ? reason.message : "合成失败");
      setStep(1);
    } finally {
      stopBackground();
      document.title = previousTitle;
      setRun(null);
    }
  }

  async function exportMerged(kind: "download" | "share") {
    if (!output?.rgb) return;
    setExporting(true);
    setError("");
    try {
      const blob = await encodeExport(output.rgb, output.width, output.height, settings.exportFormat, settings.jpgQuality);
      const name = exportName(settings.exportFormat);
      if (kind === "share") {
        const how = await shareOrDownload(blob, name);
        setNotice(how === "shared" ? "已调起系统分享。" : how === "downloaded" ? "当前浏览器不能分享文件，已改为下载。" : "");
      } else {
        downloadBlob(blob, name);
        setNotice("已开始下载。");
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "导出失败");
    } finally {
      setExporting(false);
    }
  }

  const pct = run && run.total ? Math.round((run.done / run.total) * 100) : 0;
  const remain = run && run.done > 0 ? ((run.total - run.done) * (performance.now() - run.started)) / run.done : 0;

  return (
    <div className="relative min-h-screen text-fg">
      <div className="night-glow pointer-events-none fixed inset-0" />
      <div className="relative z-10 mx-auto max-w-3xl px-4 pb-16 pt-6 sm:pt-10">
        <header className="mb-6">
          <div className="flex items-start justify-between gap-3">
            <h1 className="font-display text-4xl leading-none text-fg sm:text-5xl">VinTrail</h1>
            {installMode === "web" ? (
              <button
                type="button"
                className="mt-1 min-h-11 shrink-0 rounded-lg border border-border bg-surface px-4 text-sm font-medium"
                onClick={() => {
                  const result = requestInstall();
                  if (result === "ios") setIosHelp(true);
                  else if (result === "retry") setNotice("安装窗口已关闭。刷新后再点安装，或用浏览器菜单里的「安装应用」。");
                  else if (result === "missing") setNotice("安装还在准备。等一两秒再点一次；若仍没有，用 Chrome 菜单里的「安装应用」。");
                  else setIosHelp(false);
                }}
              >
                安装
              </button>
            ) : null}
          </div>
          <p className="mt-3 max-w-xl text-sm leading-relaxed text-muted">把连拍叠成星轨。</p>
          {iosHelp ? (
            <p className="mt-3 rounded-lg border border-border bg-surface px-4 py-3 text-sm">
              点 Safari 底部的分享按钮，再选「添加到主屏幕」。
              <button type="button" className="ml-3 min-h-11 text-primary" onClick={() => setIosHelp(false)}>
                知道了
              </button>
            </p>
          ) : null}
        </header>

        <ol className="mb-5 grid grid-cols-4 gap-2 text-xs">
          {["导入", "参数", "合成", "成片"].map((label, index) => (
            <li
              key={label}
              className={`border-t-2 pt-2 ${index === step ? "border-primary text-fg" : index < step ? "border-ok text-ok" : "border-border text-muted"}`}
            >
              <span className="tabular-nums">{index + 1}</span> {label}
            </li>
          ))}
        </ol>

        {notice ? (
          <p className="mb-4 rounded-lg border border-border bg-surface px-4 py-3 text-sm text-fg">{notice}</p>
        ) : null}
        {error ? (
          <p className="mb-4 flex gap-2 rounded-lg border border-danger/50 bg-surface px-4 py-3 text-sm text-danger">
            <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            {error}
          </p>
        ) : null}

        {step === 0 ? (
          <section className="space-y-4">
            <div
              className={`rounded-lg border border-dashed px-4 py-8 text-center ${drag ? "border-primary bg-primary/10" : "border-border bg-surface/80"}`}
              onDragOver={(event) => {
                event.preventDefault();
                setDrag(true);
              }}
              onDragLeave={() => setDrag(false)}
              onDrop={(event) => {
                event.preventDefault();
                setDrag(false);
                addFiles(event.dataTransfer.files);
              }}
            >
              <p className="font-display text-2xl">把连拍拖到这里</p>
              <p className="mx-auto mt-2 max-w-md text-sm text-muted">
                支持 JPG、PNG、WebP、TIFF，以及索尼 ARW（含 A7R VI）和常见 RAW（DNG、NEF、CR2、CR3 等）。单批最多 {MAX_FILES} 张。
              </p>
              <div className="mt-5 flex flex-col gap-2 sm:flex-row sm:justify-center">
                <button type="button" className="min-h-11 rounded-lg bg-primary px-4 text-sm font-medium text-primary-fg" onClick={() => albumRef.current?.click()}>
                  <span className="inline-flex items-center gap-2">
                    <ImagePlus className="h-4 w-4" aria-hidden="true" />
                    从相册选照片
                  </span>
                </button>
                <button type="button" className="min-h-11 rounded-lg border border-border bg-surface-2 px-4 text-sm font-medium" onClick={() => rawRef.current?.click()}>
                  <span className="inline-flex items-center gap-2">
                    <FolderOpen className="h-4 w-4" aria-hidden="true" />
                    RAW / TIFF 文件
                  </span>
                </button>
              </div>
            </div>
            <input ref={albumRef} className="sr-only" type="file" accept="image/*" multiple onChange={(e) => { if (e.target.files) addFiles(e.target.files); e.target.value = ""; }} />
            <input ref={rawRef} className="sr-only" type="file" accept=".arw,.dng,.nef,.nrw,.cr2,.cr3,.orf,.rw2,.raf,.pef,.srw,.raw,.tif,.tiff,image/tiff" multiple onChange={(e) => { if (e.target.files) addFiles(e.target.files); e.target.value = ""; }} />

            <button type="button" className="min-h-11 w-full rounded-lg border border-border bg-surface px-4 text-sm" onClick={() => void loadDemo()} disabled={!!busy}>
              {busy || "没有照片？生成 12 张示例星空"}
            </button>

            {frames.length > 0 ? (
              <div className="rounded-lg border border-border bg-surface p-4">
                <div className="flex flex-wrap items-end justify-between gap-3">
                  <div>
                    <p className="font-display text-3xl tabular-nums">{frames.length}</p>
                    <p className="text-sm text-muted">张 · {formatBytes(totalBytes)}{sized ? ` · 首张约 ${sized.width}×${sized.height}` : ""}</p>
                  </div>
                  <div className="flex gap-2">
                    {(["name", "time"] as SortMode[]).map((mode) => (
                      <button
                        key={mode}
                        type="button"
                        className={`min-h-11 rounded-lg px-3 text-sm ${settings.sort === mode ? "bg-primary text-primary-fg" : "border border-border"}`}
                        onClick={() => {
                          setSettings((s) => ({ ...s, sort: mode }));
                          if (mode === "time" && frames.length > 400) void probeSome(framesRef.current, false);
                        }}
                      >
                        {mode === "name" ? "按文件名" : "按拍摄时间"}
                      </button>
                    ))}
                  </div>
                </div>
                {probing ? <p className="mt-2 text-xs text-muted">{probing}</p> : null}
                {frames.length <= 24 ? (
                  <ul className="mt-3 max-h-64 space-y-1 overflow-auto">
                    {ordered.map((f) => (
                      <li key={f.id} className="flex items-center justify-between gap-3 text-sm">
                        <span className="min-w-0 truncate">{f.name}</span>
                        <button type="button" className="min-h-11 shrink-0 px-2 text-xs text-muted" onClick={() => setFrames((curr) => curr.filter((x) => x.id !== f.id))}>
                          移除
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="mt-3 text-sm text-muted">
                    开头是 {ordered[0]?.name}，结尾是 {ordered[ordered.length - 1]?.name}。
                  </p>
                )}
                <div className="mt-4 flex gap-2">
                  <button type="button" className="min-h-11 flex-1 rounded-lg bg-primary px-4 text-sm font-medium text-primary-fg" onClick={() => setStep(1)}>
                    下一步：分组
                  </button>
                  <button type="button" className="min-h-11 rounded-lg border border-border px-4 text-sm" onClick={resetAll}>
                    清空
                  </button>
                </div>
              </div>
            ) : null}
          </section>
        ) : null}

        {step === 1 ? (
          <section className="space-y-5">
            <ChoiceGrid<GroupMode>
              label="分组方式"
              value={settings.groupMode}
              cols="grid-cols-1 sm:grid-cols-3"
              onChange={(groupMode) => setSettings((s) => ({ ...s, groupMode }))}
              options={[
                { value: "perGroup", label: "每组张数", hint: "固定一组多少张" },
                { value: "groupCount", label: "总组数", hint: "均分整段序列" },
                { value: "time", label: "按间隔", hint: "停拍太久就切开" },
              ]}
            />
            <label className="block">
              <span className="mb-2 flex items-center justify-between text-sm">
                <span>{settings.groupMode === "time" ? "间隔超过" : settings.groupMode === "perGroup" ? "每组张数" : "分成几组"}</span>
                <span className="tabular-nums text-primary">
                  {settings.groupValue}
                  {settings.groupMode === "time" ? " 秒" : settings.groupMode === "perGroup" ? " 张" : " 组"}
                </span>
              </span>
              <input
                className="vin-range"
                type="range"
                min={settings.groupMode === "time" ? 2 : 1}
                max={settings.groupMode === "time" ? 180 : Math.max(1, ordered.length)}
                value={Math.min(settings.groupValue, settings.groupMode === "time" ? 180 : Math.max(1, ordered.length))}
                onChange={(e) => setSettings((s) => ({ ...s, groupValue: Number(e.target.value) }))}
              />
            </label>
            <p className="text-sm text-muted">
              共 <span className="tabular-nums text-primary">{groups.length}</span> 组
              {counts.length ? `，每组 ${Math.min(...counts)}–${Math.max(...counts)} 张` : ""}。
              {settings.mergeGroups ? " 各组叠进同一张成片。" : " 每组各自导出一张 JPG。"}
            </p>
            <ToggleRow
              on={settings.mergeGroups}
              onChange={(mergeGroups) => setSettings((s) => ({ ...s, mergeGroups }))}
              label="跨组叠成一张最终成片"
              hint="关掉后，换构图或中途停拍的片段会各自成片。"
            />
            <ChoiceGrid<BlendMode>
              label="叠加模式"
              value={settings.blend}
              cols="grid-cols-1 sm:grid-cols-2"
              onChange={(blend) => setSettings((s) => ({ ...s, blend }))}
              options={[
                { value: "max", label: "最大值", hint: "星轨标准，保留每帧最亮的像素" },
                { value: "mean", label: "平均值", hint: "接近长曝光，画面更干净" },
              ]}
            />
            <ChoiceGrid<AlignMode>
              label="帧间对齐"
              value={settings.align}
              cols="grid-cols-2 sm:grid-cols-4"
              onChange={(align) => setSettings((s) => ({ ...s, align }))}
              options={[
                { value: "off", label: "关闭", hint: "固定三脚架" },
                { value: "translation", label: "平移", hint: "地景位移" },
                { value: "similarity", label: "广角", hint: "旋转和轻微畸变" },
                { value: "distortion", label: "鱼眼", hint: "按地景网格校正" },
              ]}
            />
            <p className="text-sm text-muted">
              只用地面和建筑算出对齐，再把同一套校正套到整张画面，星星跟着地景走。对不上就放弃这一帧的校正。
            </p>
            <ChoiceGrid<number>
              label="处理长边"
              value={settings.longEdge}
              cols="grid-cols-2 sm:grid-cols-3"
              onChange={(longEdge) => setSettings((s) => ({ ...s, longEdge }))}
              options={LONG_EDGE_OPTIONS.map((o) => ({ value: o.value, label: o.label, hint: o.hint }))}
            />
            {edgeLabel ? <p className="text-sm text-primary">{edgeLabel}</p> : null}
            {sized?.width && sized.height ? (
              <button
                type="button"
                className="min-h-11 rounded-lg border border-border px-4 text-sm"
                onClick={() =>
                  setSettings((s) => ({
                    ...s,
                    longEdge: Math.max(640, Math.round(Math.max(sized.width ?? 0, sized.height ?? 0) / 2)),
                  }))
                }
              >
                按首张的一半：长边 {Math.max(640, Math.round(Math.max(sized.width, sized.height) / 2))}
              </button>
            ) : null}
            <p className={`text-sm ${memory > 280 ? "text-danger" : "text-muted"}`}>
              粗算峰值内存约 <span className="tabular-nums">{memory} MB</span>
              {memory > 280 ? "。这个尺寸在手机上很容易中断，建议降到 1600 或更低。" : ""}
              {mobile && (settings.longEdge === 0 || settings.longEdge >= 3840) ? " 原尺寸或超高清在手机上风险很高。" : ""}
            </p>
            <div className="space-y-2">
              <ToggleRow on={settings.exposureMatch} onChange={(exposureMatch) => setSettings((s) => ({ ...s, exposureMatch }))} label="曝光均衡" hint="按地景亮度把每帧拉齐，避免一张特别亮的画面主导星轨。" />
              <ToggleRow on={settings.rejectOutliers} onChange={(rejectOutliers) => setSettings((s) => ({ ...s, rejectOutliers }))} label="剔除异常帧" hint="跳过几乎全黑或亮到不像同一组的照片，例如闪光灯和误入的白天帧。" />
              <ToggleRow on={settings.autoCrop} onChange={(autoCrop) => setSettings((s) => ({ ...s, autoCrop }))} label="对齐后裁掉黑边" hint="只裁校正产生的空边，最多不超过短边的 12%。" />
              <ToggleRow on={settings.hotPixel} onChange={(hotPixel) => setSettings((s) => ({ ...s, hotPixel }))} label="去除热像素" hint="去掉孤立的红、绿、蓝坏点，星点和星轨会留下。" />
              <ToggleRow on={settings.streakReject} onChange={(streakReject) => setSettings((s) => ({ ...s, streakReject }))} label="去除飞机 / 卫星划痕" hint="只在短曝光的细亮线条上生效，会多花一点时间。厚云不会被当成划痕。" />
            </div>
            <div className="flex gap-2">
              <button type="button" className="min-h-11 rounded-lg border border-border px-4 text-sm" onClick={() => setStep(0)}>
                上一步
              </button>
              <button type="button" className="min-h-11 flex-1 rounded-lg bg-primary px-4 text-sm font-medium text-primary-fg" onClick={() => void start()} disabled={!frames.length}>
                开始合成 {frames.length} 张
              </button>
            </div>
          </section>
        ) : null}

        {step === 2 && run ? (
          <section className="space-y-4">
            <div className="rounded-lg border border-border bg-surface p-4">
              <div className="mb-2 flex items-center justify-between gap-3 text-sm">
                <span className="inline-flex items-center gap-2">
                  <LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" />
                  {run.message}
                </span>
                <span className="tabular-nums text-primary">{pct}%</span>
              </div>
              <div className="h-2 overflow-hidden rounded-full bg-border" role="progressbar" aria-valuenow={run.done} aria-valuemin={0} aria-valuemax={run.total} aria-label="合成进度">
                <div className="h-full bg-primary transition-all" style={{ width: `${pct}%` }} />
              </div>
              <p className="mt-3 truncate text-sm text-muted">{run.name || "准备中"}</p>
              <p className="mt-1 text-sm tabular-nums text-muted">
                {run.done}/{run.total} · 保留 {run.kept} · 跳过 {run.skipped}
                {run.done > 1 ? ` · 剩余约 ${clock(remain)}` : ""}
              </p>
              <p className="mt-2 text-sm text-muted">可以切到别的应用，合成会继续。完成时如果页面不在前台，会通知你。</p>
            </div>
            {preview ? (
              <img src={preview} alt="合成实时预览" className="w-full rounded-lg border border-border bg-surface" />
            ) : (
              <p className="rounded-lg border border-border bg-surface px-4 py-8 text-center text-sm text-muted">正在解码第一张…</p>
            )}
            <button
              type="button"
              className="min-h-11 w-full rounded-lg border border-danger/60 px-4 text-sm text-danger"
              onClick={() => abortRef.current?.abort()}
            >
              取消合成
            </button>
          </section>
        ) : null}

        {step === 3 && output ? (
          <section className="space-y-4">
            <div className="overflow-auto rounded-lg border border-border bg-surface">
              <img
                src={preview || output.previewUrl}
                alt={output.merged ? "最终星轨成片" : "当前组预览"}
                className="max-w-none"
                style={{ width: `${Math.round(zoom * 100)}%` }}
              />
            </div>
            <div className="flex gap-2">
              {[1, 1.5, 2].map((z) => (
                <button key={z} type="button" className={`min-h-11 rounded-lg px-3 text-sm ${zoom === z ? "bg-primary text-primary-fg" : "border border-border"}`} onClick={() => setZoom(z)}>
                  {z === 1 ? "适应" : `${z}×`}
                </button>
              ))}
            </div>
            <dl className="grid grid-cols-2 gap-2 text-sm sm:grid-cols-4">
              {[
                ["保留", `${output.stats.kept}`],
                ["跳过", `${output.stats.skipped}`],
                ["校正", settings.align === "off" ? "关闭" : `${output.stats.warped}`],
                ["放弃校正", `${output.stats.alignDropped}`],
                ["划痕", `${output.stats.streaks}`],
                ["用时", clock(output.stats.ms)],
                ["尺寸", `${output.width}×${output.height}`],
                ["组", `${output.groups.length}`],
              ].map(([k, v]) => (
                <div key={k} className="rounded-lg border border-border bg-surface px-3 py-2">
                  <dt className="text-xs text-muted">{k}</dt>
                  <dd className="tabular-nums">{v}</dd>
                </div>
              ))}
            </dl>
            {output.stats.skipSamples.length ? (
              <ul className="space-y-1 text-xs text-muted">
                {output.stats.skipSamples.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            ) : null}
            {output.merged && output.rgb ? (
              <div className="space-y-3 rounded-lg border border-border bg-surface p-4">
                <ChoiceGrid<ExportFormat>
                  label="导出格式"
                  value={settings.exportFormat}
                  cols="grid-cols-2 sm:grid-cols-4"
                  onChange={(exportFormat) => setSettings((s) => ({ ...s, exportFormat }))}
                  options={[
                    { value: "jpg", label: "JPG" },
                    { value: "png", label: "PNG" },
                    { value: "tiff8", label: "TIFF 8bit" },
                    { value: "tiff16", label: "TIFF 16bit" },
                  ]}
                />
                {settings.exportFormat === "jpg" ? (
                  <label className="block text-sm">
                    <span className="mb-2 flex justify-between">
                      JPG 质量 <span className="tabular-nums text-primary">{Math.round(settings.jpgQuality * 100)}</span>
                    </span>
                    <input className="vin-range" type="range" min={80} max={98} value={Math.round(settings.jpgQuality * 100)} onChange={(e) => setSettings((s) => ({ ...s, jpgQuality: Number(e.target.value) / 100 }))} />
                  </label>
                ) : null}
                <div className="flex flex-col gap-2 sm:flex-row">
                  <button type="button" className="min-h-11 flex-1 rounded-lg bg-primary px-4 text-sm font-medium text-primary-fg" disabled={exporting} onClick={() => void exportMerged("download")}>
                    <span className="inline-flex items-center gap-2">
                      <Download className="h-4 w-4" aria-hidden="true" />
                      {exporting ? "正在编码…" : "下载成片"}
                    </span>
                  </button>
                  <button type="button" className="min-h-11 flex-1 rounded-lg border border-border px-4 text-sm" disabled={exporting} onClick={() => void exportMerged("share")}>
                    <span className="inline-flex items-center gap-2">
                      <Share2 className="h-4 w-4" aria-hidden="true" />
                      分享
                    </span>
                  </button>
                </div>
              </div>
            ) : (
              <div className="space-y-2">
                <p className="text-sm text-muted">每组已各自导出。点某一组即可保存，不需要再合成一次。</p>
                {shots.map((shot) => (
                  <div key={shot.index} className="flex items-center gap-3 rounded-lg border border-border bg-surface p-2">
                    <img src={shot.url} alt="" className="h-16 w-24 rounded-md object-cover" />
                    <div className="min-w-0 flex-1 text-sm">
                      <p>第 {shot.index + 1} 组</p>
                      <p className="text-xs text-muted tabular-nums">{shot.frames} 张</p>
                    </div>
                    <button
                      type="button"
                      className="min-h-11 rounded-lg bg-primary px-3 text-sm font-medium text-primary-fg disabled:opacity-50"
                      disabled={!shot.blob}
                      onClick={() => {
                        if (!shot.blob) return;
                        downloadBlob(shot.blob, exportName(settings.exportFormat, shot.index));
                      }}
                    >
                      下载
                    </button>
                  </div>
                ))}
              </div>
            )}
            {output.merged && shots.length > 1 ? (
              <div className="flex gap-2 overflow-x-auto pb-1">
                {shots.map((shot) => (
                  <button key={shot.index} type="button" className="shrink-0" onClick={() => setPreview(shot.url)}>
                    <img src={shot.url} alt={`第 ${shot.index + 1} 组检查点`} className="h-16 w-24 rounded-md border border-border object-cover" />
                  </button>
                ))}
              </div>
            ) : null}
            <div className="flex gap-2">
              <button type="button" className="min-h-11 flex-1 rounded-lg border border-border px-4 text-sm" onClick={() => { setOutput(null); setStep(1); }}>
                调整参数再合成
              </button>
              <button type="button" className="min-h-11 rounded-lg border border-border px-4 text-sm" onClick={resetAll}>
                <span className="inline-flex items-center gap-2">
                  <RotateCcw className="h-4 w-4" aria-hidden="true" />
                  重新开始
                </span>
              </button>
            </div>
          </section>
        ) : null}
      </div>
    </div>
  );
}
