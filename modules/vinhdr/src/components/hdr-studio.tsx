import * as Slider from "@radix-ui/react-slider";
import * as Switch from "@radix-ui/react-switch";
import { Download, ImagePlus, Loader2, Moon, Trash2 } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { InstallAppButton } from "@/components/pwa-register";
import { ensureNotify, holdAwake, ping, releaseAwake } from "@/lib/background";
import { formatEv, formatShutter } from "@/lib/hdr/color";
import type { ExportOptions, MergeOptions, ReadyPayload, WorkerOut } from "@/lib/hdr/protocol";

type Item = {
  id: string;
  name: string;
  status: "loading" | "ready" | "error";
  error?: string;
  width?: number;
  height?: number;
  thumbUrl?: string;
  kindLabel?: string;
  camera?: string | null;
  shutter?: number | null;
  iso?: number | null;
  fnumber?: number | null;
  ev?: number | null;
  meanLuma?: number;
};

type ResultView = {
  width: number;
  height: number;
  previewUrl: string;
  referenceUrl: string;
  skyCoverage: number;
  alignConfidence: number;
};

const ACCEPT =
  ".jpg,.jpeg,.tif,.tiff,.dng,.arw,.sr2,.srf,.arq,.cr2,.cr3,.crw,.nef,.nrw,.raf,.orf,.ori,.rw2,.rwl,.pef,.srw,.mrw,.iiq,.mos,.3fr,.fff,.erf,.mef,.x3f,.dcr,.kdc,.k25,.dcs,.raw,.ari,image/jpeg,image/tiff";

export function HdrStudio() {
  const workerRef = useRef<Worker | null>(null);
  const [items, setItems] = useState<Item[]>([]);
  const [refId, setRefId] = useState("");
  const refTouched = useRef(false);
  const [align, setAlign] = useState(true);
  const [deghost, setDeghost] = useState(true);
  const [ghost, setGhost] = useState(45);
  const [format, setFormat] = useState<"tiff" | "jpeg">("tiff");
  const [depth, setDepth] = useState<8 | 16>(16);
  const [busy, setBusy] = useState<"idle" | "demo" | "merge" | "export" | "open">("idle");
  const [progress, setProgress] = useState({ ratio: 0, stage: "" });
  const [error, setError] = useState("");
  const [result, setResult] = useState<ResultView | null>(null);
  const [compare, setCompare] = useState(68);
  const urls = useRef<string[]>([]);

  useEffect(() => {
    const worker = new Worker(new URL("../workers/hdr.worker.ts", import.meta.url), {
      type: "module",
    });
    workerRef.current = worker;
    worker.onmessage = (event: MessageEvent<WorkerOut>) => {
      const msg = event.data;
      if (msg.type === "ready") onReady(msg);
      else if (msg.type === "progress") setProgress({ ratio: msg.ratio, stage: msg.stage });
      else if (msg.type === "done") {
        setBusy("idle");
        void releaseAwake();
      }
      else if (msg.type === "result") {
        const previewUrl = URL.createObjectURL(new Blob([msg.preview], { type: "image/jpeg" }));
        const referenceUrl = URL.createObjectURL(new Blob([msg.reference], { type: "image/jpeg" }));
        urls.current.push(previewUrl, referenceUrl);
        setResult({
          width: msg.width,
          height: msg.height,
          previewUrl,
          referenceUrl,
          skyCoverage: msg.skyCoverage,
          alignConfidence: msg.alignConfidence,
        });
        setBusy("idle");
        setProgress({ ratio: 1, stage: "完成" });
        void releaseAwake();
        if (document.hidden) void ping("VinHDR 合成完成", `${msg.width} × ${msg.height}`);
      } else if (msg.type === "file") {
        const url = URL.createObjectURL(new Blob([msg.file], { type: msg.mime }));
        const link = document.createElement("a");
        link.href = url;
        link.download = msg.filename;
        link.click();
        URL.revokeObjectURL(url);
        setBusy("idle");
        setProgress({ ratio: 1, stage: "已导出" });
        void releaseAwake();
        if (document.hidden) void ping("VinHDR 已导出", msg.filename);
      } else if (msg.type === "error") {
        setBusy("idle");
        setError(msg.message);
        void releaseAwake();
        if (document.hidden) void ping("VinHDR 没完成", msg.message);
        if (msg.id) {
          setItems((prev) =>
            prev.map((item) =>
              item.id === msg.id ? { ...item, status: "error", error: msg.message } : item,
            ),
          );
        }
      }
    };
    return () => {
      worker.terminate();
      void releaseAwake();
      for (const url of urls.current) URL.revokeObjectURL(url);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function onReady(msg: ReadyPayload) {
    const thumbUrl = URL.createObjectURL(new Blob([msg.thumb], { type: "image/jpeg" }));
    urls.current.push(thumbUrl);
    setItems((prev) => {
      const next = prev.some((item) => item.id === msg.id)
        ? prev.map((item) =>
            item.id === msg.id
              ? {
                  ...item,
                  status: "ready" as const,
                  name: msg.name,
                  width: msg.width,
                  height: msg.height,
                  thumbUrl,
                  kindLabel: msg.kindLabel,
                  camera: msg.camera,
                  shutter: msg.shutter,
                  iso: msg.iso,
                  fnumber: msg.fnumber,
                  ev: msg.ev,
                  meanLuma: msg.meanLuma,
                }
              : item,
          )
        : [
            ...prev,
            {
              id: msg.id,
              name: msg.name,
              status: "ready" as const,
              width: msg.width,
              height: msg.height,
              thumbUrl,
              kindLabel: msg.kindLabel,
              camera: msg.camera,
              shutter: msg.shutter,
              iso: msg.iso,
              fnumber: msg.fnumber,
              ev: msg.ev,
              meanLuma: msg.meanLuma,
            },
          ];
      return next.slice(0, 7);
    });
  }

  const ready = items.filter((item) => item.status === "ready");
  const opening = items.some((item) => item.status === "loading");

  useEffect(() => {
    if (busy === "open" && !opening) {
      setBusy("idle");
      void releaseAwake();
    }
  }, [busy, opening]);

  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === "visible" && busy !== "idle") void holdAwake();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [busy]);

  function keepRunning() {
    void holdAwake();
    void ensureNotify();
  }

  useEffect(() => {
    if (!ready.length) return;
    if (!refTouched.current || !ready.some((item) => item.id === refId)) {
      const mid = ready[Math.floor((ready.length - 1) / 2)]!;
      setRefId(mid.id);
    }
  }, [ready, refId]);

  const refShot = ready.find((item) => item.id === refId) ?? ready[0];

  function addFiles(files: FileList | File[]) {
    const list = [...files];
    const room = 7 - items.length;
    if (room <= 0) {
      setError("最多七张。先移除一张再导入。");
      return;
    }
    setResult(null);
    const take = list.slice(0, room);
    if (list.length > room) setError("已保留前七张，其余未导入。");
    else setError("");
    setBusy("open");
    setProgress({ ratio: 0.04, stage: "正在打开" });
    keepRunning();
    for (const file of take) {
      const id = crypto.randomUUID();
      setItems((prev) => [
        ...prev,
        { id, name: file.name, status: "loading" as const },
      ].slice(0, 7));
      void file.arrayBuffer().then((buffer) => {
        workerRef.current?.postMessage({ type: "ingest", id, name: file.name, buffer }, [buffer]);
      });
    }
  }

  function remove(id: string) {
    workerRef.current?.postMessage({ type: "drop", id });
    setItems((prev) => prev.filter((item) => item.id !== id));
    setResult(null);
  }

  function loadDemo() {
    setError("");
    setResult(null);
    setItems([]);
    refTouched.current = false;
    setBusy("demo");
    setProgress({ ratio: 0.1, stage: "生成示例" });
    keepRunning();
    workerRef.current?.postMessage({ type: "demo" });
  }

  function merge() {
    if (ready.length < 2 || !refShot) {
      setError("至少需要两张照片。");
      return;
    }
    setError("");
    setResult(null);
    setBusy("merge");
    setProgress({ ratio: 0.02, stage: "开始合成" });
    keepRunning();
    const options: MergeOptions = {
      refId: refShot.id,
      skyId: refShot.id,
      starry: false,
      horizonBias: 0,
      feather: 28,
      align,
      mesh: align,
      deghost,
      deghostStrength: deghost ? ghost / 100 : 0,
    };
    workerRef.current?.postMessage({ type: "merge", options });
  }

  function download() {
    if (!result || busy !== "idle") return;
    setError("");
    setBusy("export");
    setProgress({ ratio: 0.2, stage: "编码" });
    keepRunning();
    const options: ExportOptions = {
      format,
      depth,
      jpegQuality: 1,
    };
    workerRef.current?.postMessage({ type: "export", options });
  }

  const exposureLine = useMemo(() => {
    return (item: Item) => {
      const bits = [formatShutter(item.shutter ?? null), item.fnumber ? `f/${item.fnumber}` : "", item.iso ? `ISO ${item.iso}` : ""]
        .filter(Boolean)
        .join(" · ");
      return bits || formatEv(item.ev ?? null) || item.kindLabel || "";
    };
  }, []);

  return (
    <div className="min-h-dvh bg-bg text-fg">
      <header className="border-b border-border">
        <div className="mx-auto flex max-w-5xl items-end justify-between gap-4 px-4 py-5">
          <div>
            <p className="font-display text-2xl leading-tight tracking-tight">VinHDR</p>
          </div>
          <div className="flex items-center gap-3">
            <InstallAppButton />
            <p className="font-mono text-sm text-subtle">{ready.length}/7</p>
          </div>
        </div>
      </header>

      <main className="mx-auto flex max-w-5xl flex-col gap-6 px-4 py-6">
        <section className="rounded-xl border border-border bg-bg-elev p-4">
          <div
            className="flex flex-col items-start gap-4 rounded-md border border-dashed border-border bg-bg p-4"
            onDragOver={(event) => event.preventDefault()}
            onDrop={(event) => {
              event.preventDefault();
              if (event.dataTransfer.files.length) addFiles(event.dataTransfer.files);
            }}
          >
            <div>
              <h1 className="font-display text-lg">照片</h1>
            </div>
            {busy === "open" ? (
              <div className="w-full">
                <p className="text-sm text-muted">{progress.stage || "正在打开"}</p>
                <div className="mt-2 h-1 overflow-hidden rounded-full bg-bg-subtle">
                  <div
                    className="h-full origin-left bg-accent transition-transform duration-150"
                    style={{ transform: `scaleX(${Math.max(0.04, Math.min(1, progress.ratio))})` }}
                  />
                </div>
              </div>
            ) : null}
            <div className="flex flex-wrap gap-3">
              <Button asChild className="relative">
                <label>
                  <ImagePlus className="size-4" aria-hidden="true" />
                  从相册选择
                  <input
                    className="absolute inset-0 z-10 cursor-pointer opacity-0"
                    type="file"
                    accept="image/*"
                    multiple
                    aria-label="从系统相册选择照片"
                    onChange={(event) => {
                      if (event.target.files?.length) addFiles(event.target.files);
                      event.target.value = "";
                    }}
                  />
                </label>
              </Button>
              <Button asChild variant="ghost" className="relative">
                <label>
                  文件
                  <input
                    className="absolute inset-0 z-10 cursor-pointer opacity-0"
                    type="file"
                    accept={ACCEPT}
                    multiple
                    aria-label="从文件选择 TIFF 或相机 RAW"
                    onChange={(event) => {
                      if (event.target.files?.length) addFiles(event.target.files);
                      event.target.value = "";
                    }}
                  />
                </label>
              </Button>
              <Button type="button" variant="ghost" onClick={loadDemo} disabled={busy !== "idle"}>
                <Moon className="size-4" aria-hidden="true" />
                载入示例
              </Button>
            </div>
          </div>

          {items.length > 0 ? (
            <ul className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
              {items.map((item) => {
                const isRef = item.id === refShot?.id;
                return (
                  <li key={item.id} className="min-w-0 rounded-lg bg-bg p-2">
                    <div className="relative aspect-[3/2] overflow-hidden rounded-sm bg-bg-subtle">
                      {item.thumbUrl ? (
                        <img src={item.thumbUrl} alt="" className="h-full w-full object-cover" />
                      ) : (
                        <div className="flex h-full items-center justify-center text-subtle">
                          {item.status === "error" ? "无法读取" : <Loader2 className="size-5 animate-spin" />}
                        </div>
                      )}
                      <div className="absolute top-2 left-2 flex gap-1">
                        {isRef ? <span className="rounded-sm bg-accent px-2 py-1 text-sm text-accent-fg">基准</span> : null}
                      </div>
                    </div>
                    <p className="mt-2 truncate text-sm">{item.name}</p>
                    <p className="truncate text-sm text-subtle">
                      {item.width && item.height ? `${item.width} × ${item.height}` : item.error || "读取中"}
                    </p>
                    <p className="truncate text-sm text-muted">{exposureLine(item)}</p>
                    <div className="mt-2 flex flex-wrap gap-2">
                      <Button
                        type="button"
                        variant={isRef ? "primary" : "quiet"}
                        className="min-h-11 flex-1 px-2"
                        disabled={item.status !== "ready"}
                        onClick={() => {
                          refTouched.current = true;
                          setRefId(item.id);
                          setResult(null);
                        }}
                      >
                        基准
                      </Button>
                      <Button type="button" variant="ghost" className="min-h-11 px-3" onClick={() => remove(item.id)} aria-label={`移除 ${item.name}`}>
                        <Trash2 className="size-4" />
                      </Button>
                    </div>
                  </li>
                );
              })}
            </ul>
          ) : null}
        </section>

        <section className="rounded-xl border border-border bg-bg-elev p-4">
          <h2 className="font-display text-lg">合成</h2>
          <div className="mt-4 flex flex-col gap-4">
            <Toggle label="对齐" checked={align} onChange={setAlign} />
            <Toggle label="去鬼影" checked={deghost} onChange={setDeghost} />
            {deghost ? (
              <Field label="去鬼影强度">
                <Range value={ghost} min={0} max={100} step={1} onChange={setGhost} />
              </Field>
            ) : null}
            <Button type="button" onClick={merge} disabled={busy !== "idle" || ready.length < 2}>
              {busy === "merge" ? <Loader2 className="size-4 animate-spin" /> : null}
              {busy === "merge" ? progress.stage || "合成中" : "开始合成"}
            </Button>
            {busy === "merge" || busy === "demo" ? (
              <div className="h-1 overflow-hidden rounded-full bg-bg-subtle">
                <div
                  className="h-full origin-left bg-accent transition-transform duration-150"
                  style={{ transform: `scaleX(${Math.max(0.04, Math.min(1, progress.ratio))})` }}
                />
              </div>
            ) : null}
            {busy === "merge" || busy === "demo" || busy === "open" || busy === "export" ? (
              <p className="text-sm text-muted">屏幕保持亮起。可切到其他应用，完成后会通知。请勿划掉本页。</p>
            ) : null}
            {!result && error ? (
              <p role="alert" className="text-sm text-danger">
                {error}
              </p>
            ) : null}
          </div>
        </section>

        {result ? (
          <section className="rounded-xl border border-border bg-bg-elev p-4">
            <div className="flex flex-wrap items-end justify-between gap-3">
              <div>
                <h2 className="font-display text-lg">结果</h2>
                <p className="mt-1 font-mono text-sm text-muted">
                  预览 {result.width} × {result.height}
                  {align ? ` · 对齐 ${Math.round(result.alignConfidence * 100)}%` : ""}
                </p>
              </div>
            </div>
            <div
              className="relative mt-4 overflow-hidden rounded-lg bg-bg"
              style={{ aspectRatio: `${result.width} / ${result.height}` }}
            >
              <img src={result.referenceUrl} alt="基准照片" className="absolute inset-0 h-full w-full object-cover" />
              <img
                src={result.previewUrl}
                alt="合成结果"
                className="absolute inset-0 h-full w-full object-cover"
                style={{ clipPath: `inset(0 ${100 - compare}% 0 0)` }}
              />
              <div
                className="absolute inset-y-0 w-px bg-accent"
                style={{ left: `${compare}%` }}
              />
            </div>
            <Field label="对比">
              <Range value={compare} min={0} max={100} step={1} onChange={setCompare} />
            </Field>
            <div className="mt-6 flex flex-col gap-4 border-t border-border pt-4">
              <div>
                <h3 className="font-display text-lg">导出</h3>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button type="button" variant={format === "tiff" ? "primary" : "ghost"} onClick={() => setFormat("tiff")}>
                  TIFF
                </Button>
                <Button type="button" variant={format === "jpeg" ? "primary" : "ghost"} onClick={() => setFormat("jpeg")}>
                  JPEG
                </Button>
                <Button
                  type="button"
                  variant={format === "tiff" && depth === 16 ? "primary" : "ghost"}
                  disabled={format === "jpeg"}
                  onClick={() => setDepth(16)}
                >
                  16-bit
                </Button>
                <Button
                  type="button"
                  variant={format === "jpeg" || depth === 8 ? "primary" : "ghost"}
                  disabled={format === "jpeg"}
                  onClick={() => setDepth(8)}
                >
                  8-bit
                </Button>
              </div>
              <Button type="button" onClick={download} disabled={busy !== "idle"}>
                {busy === "export" ? <Loader2 className="size-4 animate-spin" /> : <Download className="size-4" aria-hidden="true" />}
                {busy === "export" ? progress.stage || "导出中" : "导出"}
              </Button>
              {busy === "export" ? (
                <div className="h-1 overflow-hidden rounded-full bg-bg-subtle">
                  <div
                    className="h-full origin-left bg-accent transition-transform duration-150"
                    style={{ transform: `scaleX(${Math.max(0.04, Math.min(1, progress.ratio))})` }}
                  />
                </div>
              ) : null}
              {result && error ? (
                <p role="alert" className="text-sm text-danger">
                  {error}
                </p>
              ) : null}
            </div>
          </section>
        ) : null}
      </main>
    </div>
  );
}

function Toggle({
  label,
  checked,
  disabled,
  onChange,
}: {
  label: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (value: boolean) => void;
}) {
  return (
    <label className={`flex items-center justify-between gap-4 ${disabled ? "opacity-40" : ""}`}>
      <span className="text-sm">{label}</span>
      <Switch.Root
        checked={checked}
        disabled={disabled}
        onCheckedChange={onChange}
        className="relative flex h-7 w-12 shrink-0 items-center rounded-full border border-border bg-bg-subtle data-[state=checked]:bg-accent"
      >
        <Switch.Thumb className="block size-5 translate-x-1 rounded-full bg-fg transition-transform duration-150 data-[state=checked]:translate-x-6 data-[state=checked]:bg-accent-fg" />
      </Switch.Root>
    </label>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="flex flex-col gap-2">
      <span className="text-sm text-muted">{label}</span>
      {children}
    </label>
  );
}

function Range({
  value,
  min,
  max,
  step,
  onChange,
}: {
  value: number;
  min: number;
  max: number;
  step: number;
  onChange: (value: number) => void;
}) {
  return (
    <Slider.Root
      className="relative flex h-11 touch-none items-center"
      min={min}
      max={max}
      step={step}
      value={[value]}
      onValueChange={(next) => onChange(next[0] ?? value)}
    >
      <Slider.Track className="relative h-1 grow rounded-full bg-bg-subtle">
        <Slider.Range className="absolute h-full rounded-full bg-accent" />
      </Slider.Track>
      <Slider.Thumb
        className="block size-5 rounded-full border border-border bg-accent focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
        aria-label="调节"
      />
    </Slider.Root>
  );
}
