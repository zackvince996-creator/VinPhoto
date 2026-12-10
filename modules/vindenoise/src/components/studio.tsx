import { useEffect, useMemo, useRef, useState } from "react";
import { Aperture, Ban, ImagePlus, Layers, Trash2 } from "lucide-react";
import { InstallButton } from "@/components/install-button";
import { groupIdsByTime } from "@/lib/stack/group";
import { ACCEPT, MAX_FRAMES, fileKind } from "@/lib/stack/kinds";
import { makeSampleFiles } from "@/lib/stack/sample-scene";
import type { DeviceProfile } from "@/lib/stack/device";
import type { DecodedFrame, Runner, StackResult } from "@/lib/stack/engine";
import type { ExportFormat, StackMethod } from "@/lib/stack/protocol";

type Shot = {
  id: string;
  file: File;
  groupId: string;
  included: boolean;
  pinned: boolean;
  width: number;
  height: number;
  time: number;
  camera: string;
  mark?: string | null;
  burst?: string | null;
  thumb?: string;
  error?: string;
  reason?: string | null;
  shift?: string;
  decoded?: DecodedFrame;
};

type Group = { id: string };

type ResultView = {
  groupId: string;
  title: string;
  previewUrl: string;
  singleUrl: string;
  width: number;
  height: number;
  used: number;
  total: number;
  strips: { name: string; rows: number }[];
  kicked: string[];
};

type Progress = { fraction: number; stage: string; detail: string } | null;

const METHODS: { id: StackMethod; label: string; explain: string }[] = [
  {
    id: "mean",
    label: "均值",
    explain: "把对齐后的像素加起来再除以张数。随机噪点大约按 √张数下降，最快。走动的人或晃动的树叶会留下淡影。",
  },
  {
    id: "median",
    label: "中值",
    explain: "每个像素取所有帧里排在中间的那个值。走动的物体和热坏点不容易留下来，比均值慢。",
  },
  {
    id: "sigma",
    label: "σ 裁剪",
    explain:
      "先算均值和标准差，丢掉离均值超过 κ 倍标准差的像素，再用剩下的平均。和 Siril、DeepSkyStacker 的 kappa-sigma 一样。树叶晃动时比均值干净。",
  },
];

const EXPORTS: { id: ExportFormat; label: string }[] = [
  { id: "jpeg", label: "JPEG 8-bit" },
  { id: "raw8", label: "RAW 8-bit" },
  { id: "raw16", label: "RAW 16-bit" },
];

function freshId(prefix: string): string {
  return `${prefix}-${crypto.randomUUID().slice(0, 8)}`;
}

function bytesLabel(bytes: number): string {
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(1)} GB`;
  if (bytes >= 1e6) return `${Math.round(bytes / 1e6)} MB`;
  return `${Math.max(1, Math.round(bytes / 1e3))} KB`;
}

async function paintUrl(rgba: Uint8ClampedArray, width: number, height: number): Promise<string> {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return "";
  ctx.putImageData(new ImageData(new Uint8ClampedArray(rgba), width, height), 0, 0);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.9));
  return blob ? URL.createObjectURL(blob) : "";
}

function groupLabel(index: number, members: { burst?: string | null }[]): string {
  const burst = members[0]?.burst;
  if (burst && members.every((member) => member.burst === burst)) return burst;
  return `第 ${index + 1} 组`;
}

function shiftLabel(shiftX: number, shiftY: number, angle: number): string {
  const base = `${shiftX.toFixed(1)}, ${shiftY.toFixed(1)} px`;
  const degrees = (angle * 180) / Math.PI;
  if (Math.abs(degrees) < 0.05) return base;
  return `${base} · ${degrees.toFixed(2)}°`;
}

function objectUrl(bytes: Uint8Array, type: string): string {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return URL.createObjectURL(new Blob([copy], { type: type || "image/jpeg" }));
}

export function Studio() {
  const [shots, setShots] = useState<Shot[]>([]);
  const [groups, setGroups] = useState<Group[]>([]);
  const [method, setMethod] = useState<StackMethod>("sigma");
  const [kappa, setKappa] = useState(2);
  const [autoReject, setAutoReject] = useState(true);
  const [format, setFormat] = useState<ExportFormat>("raw16");
  const [profile, setProfile] = useState<DeviceProfile | null>(null);
  const [progress, setProgress] = useState<Progress>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [results, setResults] = useState<ResultView[]>([]);
  const [activeResult, setActiveResult] = useState<string | null>(null);
  const [split, setSplit] = useState(58);
  const runnerRef = useRef<Runner | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let gone = false;
    void import("@/lib/stack/device").then(({ deviceProfile }) => {
      if (!gone) setProfile(deviceProfile());
    });
    void import("@/lib/stack/store").then(({ wipeStore }) => wipeStore());
    return () => {
      gone = true;
    };
  }, []);

  const active = results.find((item) => item.groupId === activeResult) ?? results[0] ?? null;
  const cacheBytes = useMemo(() => {
    return shots.reduce((sum, shot) => {
      if (!shot.width || !shot.height) return sum;
      return sum + shot.width * shot.height * 6;
    }, 0);
  }, [shots]);

  function revokeShot(shot: Shot) {
    if (shot.thumb) URL.revokeObjectURL(shot.thumb);
  }

  async function addFiles(incoming: File[]) {
    const supported = incoming.filter((file) => fileKind(file.name) !== "unknown" || file.type.startsWith("image/"));
    const room = MAX_FRAMES - shots.length;
    if (room <= 0) {
      setNotice("先清掉一些再加。");
      return;
    }
    const take = supported.slice(0, room);
    if (supported.length > room) setNotice("这次放不下了，多出来的没有加入。");
    else if (supported.length < incoming.length) setNotice("有文件不是 JPG、TIFF 或 RAW，已跳过。");
    else setNotice(null);
    if (take.length === 0) return;

    const stamped = take.map((file) => ({
      id: freshId("f"),
      file,
      time: file.lastModified || Date.now(),
    }));
    const buckets = groupIdsByTime(stamped.map((item) => ({ id: item.id, time: item.time })));
    const nextGroups = buckets.map(() => ({ id: freshId("g") }));
    const groupOf = new Map<string, string>();
    buckets.forEach((bucket, index) => {
      const group = nextGroups[index]!;
      for (const id of bucket) groupOf.set(id, group.id);
    });
    const created: Shot[] = stamped.map((item) => ({
      id: item.id,
      file: item.file,
      groupId: groupOf.get(item.id) ?? nextGroups[0]!.id,
      included: true,
      pinned: false,
      width: 0,
      height: 0,
      time: item.time,
      camera: "",
    }));
    setGroups((current) => [...current, ...nextGroups]);
    setShots((current) => [...current, ...created]);

    const noted = new Map<string, { mark: string | null; burst: string | null; time: number }>();
    const { createRunner, inspectOne, Cancelled } = await import("@/lib/stack/engine");
    const runner = createRunner();
    for (const shot of created) {
      try {
        const info = await inspectOne(runner, shot.id, shot.file);
        if (runner.cancelled) return;
        const thumb = info.thumb ? objectUrl(info.thumb, info.thumbType) : undefined;
        const time = info.time || shot.time;
        noted.set(shot.id, { mark: info.mark, burst: info.burst, time });
        setShots((current) =>
          current.map((item) =>
            item.id === shot.id
              ? {
                  ...item,
                  width: info.width || item.width,
                  height: info.height || item.height,
                  time,
                  camera: info.camera,
                  mark: info.mark,
                  burst: info.burst,
                  thumb: thumb ?? item.thumb,
                }
              : item,
          ),
        );
      } catch (error) {
        if (error instanceof Cancelled) return;
        const message = error instanceof Error ? error.message : "读不了这张。";
        setShots((current) => current.map((item) => (item.id === shot.id ? { ...item, error: message, included: false } : item)));
      }
    }
    const timed = created.map((shot) => ({
      id: shot.id,
      time: noted.get(shot.id)?.time ?? shot.time,
      kind: noted.get(shot.id)?.burst ?? null,
    }));
    const burstBuckets = groupIdsByTime(timed);
    const key = (rows: string[][]) => rows.map((row) => [...row].sort().join(",")).sort().join("|");
    const same = key(burstBuckets) === key(buckets);
    if (!same) {
      const fresh = burstBuckets.map(() => ({ id: freshId("g") }));
      const moved = new Map<string, string>();
      burstBuckets.forEach((bucket, index) => {
        for (const id of bucket) moved.set(id, fresh[index]!.id);
      });
      const dropped = new Set(nextGroups.map((group) => group.id));
      setGroups((current) => [...current.filter((group) => !dropped.has(group.id)), ...fresh]);
      setShots((current) => current.map((shot) => (moved.has(shot.id) ? { ...shot, groupId: moved.get(shot.id)! } : shot)));
    }
  }

  function moveShot(id: string, groupId: string) {
    setShots((current) => current.map((shot) => (shot.id === id ? { ...shot, groupId } : shot)));
    setResults((current) => current.filter((item) => item.groupId !== groupId));
  }

  function toggleShot(id: string) {
    setShots((current) =>
      current.map((shot) => (shot.id === id ? { ...shot, included: !shot.included, pinned: true, error: undefined } : shot)),
    );
  }

  function removeShot(id: string) {
    setShots((current) => {
      const shot = current.find((item) => item.id === id);
      if (shot) revokeShot(shot);
      return current.filter((item) => item.id !== id);
    });
  }

  function regroup() {
    const buckets = groupIdsByTime(
      shots.map((shot) => ({ id: shot.id, time: shot.time || shot.file.lastModified, kind: shot.burst })),
    );
    const nextGroups = buckets.map(() => ({ id: freshId("g") }));
    const groupOf = new Map<string, string>();
    buckets.forEach((bucket, index) => {
      for (const id of bucket) groupOf.set(id, nextGroups[index]!.id);
    });
    setGroups(nextGroups);
    setShots((current) => current.map((shot) => ({ ...shot, groupId: groupOf.get(shot.id) ?? shot.groupId })));
    setResults([]);
  }

  async function clearAll() {
    runnerRef.current?.cancel();
    for (const shot of shots) revokeShot(shot);
    for (const result of results) {
      URL.revokeObjectURL(result.previewUrl);
      if (result.singleUrl.startsWith("blob:")) URL.revokeObjectURL(result.singleUrl);
    }
    setShots([]);
    setGroups([]);
    setResults([]);
    setProgress(null);
    setNotice(null);
    setBusy(false);
    const { wipeStore } = await import("@/lib/stack/store");
    await wipeStore();
  }

  async function runGroups(groupIds: string[]) {
    if (busy) {
      runnerRef.current?.cancel();
      return;
    }
    setBusy(true);
    setNotice(null);
    const { Cancelled, createRunner, stackGroup } = await import("@/lib/stack/engine");
    const runner = createRunner();
    runnerRef.current = runner;
    try {
      for (const groupId of groupIds) {
        const members = shots.filter((shot) => shot.groupId === groupId);
        if (members.length === 0) continue;
        const title = groupLabel(
          groups.findIndex((group) => group.id === groupId),
          members,
        );
        setProgress({ fraction: 0.02, stage: "准备", detail: title });
        const result: StackResult = await stackGroup(
          runner,
          members.map((shot) => ({
            id: shot.id,
            file: shot.file,
            included: shot.included,
            pinned: shot.pinned,
            decoded: shot.decoded,
          })),
          {
            method,
            kappa,
            autoReject,
            onProgress: (update) => setProgress({ ...update, detail: `${title} · ${update.detail}` }),
          },
        );
        const decisionOf = new Map(result.decisions.map((decision) => [decision.id, decision]));
        const decodedOf = new Map(result.decoded.map((frame) => [frame.id, frame]));
        const previewUrl = await paintUrl(result.preview, result.previewW, result.previewH);
        const kept = result.decisions.find((decision) => decision.included);
        const singleUrl = members.find((shot) => shot.id === kept?.id)?.thumb ?? members.find((shot) => shot.thumb)?.thumb ?? "";
        setShots((current) =>
          current.map((shot) => {
            if (shot.groupId !== groupId) return shot;
            const decision = decisionOf.get(shot.id);
            const decoded = decodedOf.get(shot.id) ?? shot.decoded;
            return {
              ...shot,
              included: decision?.included ?? shot.included,
              decoded,
              error: decision?.error,
              reason: decision?.error ?? decision?.reason ?? null,
              blur: decision?.blur,
              shift: decision ? shiftLabel(decision.shiftX, decision.shiftY, decision.angle) : shot.shift,
            };
          }),
        );
        for (const shot of members) {
          const decoded = decodedOf.get(shot.id);
          if (!decoded || decoded === shot.decoded) continue;
          void paintUrl(decoded.rgba, decoded.grayW, decoded.grayH).then((url) => {
            if (!url) return;
            setShots((latest) =>
              latest.map((item) => {
                if (item.id !== shot.id) return item;
                if (item.thumb && item.thumb !== url) URL.revokeObjectURL(item.thumb);
                return { ...item, thumb: url };
              }),
            );
          });
        }
        const kicked = result.decisions
          .filter((decision) => decision.error || decision.reason)
          .map((decision) => {
            const name = members.find((shot) => shot.id === decision.id)?.file.name ?? "一张";
            return `${name} · ${decision.error ?? decision.reason}`;
          });
        const ref = members.find((shot) => decisionOf.get(shot.id)?.included)?.thumb ?? "";
        setResults((current) => [
          ...current.filter((item) => item.groupId !== groupId),
          {
            groupId,
            title,
            previewUrl,
            singleUrl,
            width: result.width,
            height: result.height,
            used: result.used,
            total: members.length,
            strips: result.strips,
            kicked,
          },
        ]);
        setActiveResult(groupId);
      }
      setProgress({ fraction: 1, stage: "完成", detail: "可以导出，或改参数再合成一次。已解码的帧会直接复用。" });
    } catch (error) {
      if (!(error instanceof Cancelled)) setNotice(error instanceof Error ? error.message : "合成没有完成。");
      setProgress(null);
    } finally {
      setBusy(false);
      runnerRef.current = null;
    }
  }

  async function download(result: ResultView) {
    setBusy(true);
    setNotice(null);
    const { Cancelled, createRunner, exportResult } = await import("@/lib/stack/engine");
    const runner = createRunner();
    runnerRef.current = runner;
    try {
      const blob = await exportResult(runner, format, result.width, result.height, result.strips, (update) => setProgress(update));
      const ext = format === "jpeg" ? "jpg" : "tif";
      const bit = format === "raw16" ? "16bit" : "8bit";
      const link = document.createElement("a");
      link.href = URL.createObjectURL(blob);
      link.download = `VinDenoise-${result.title}-${bit}.${ext}`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 4000);
      setProgress({ fraction: 1, stage: "导出", detail: format === "jpeg" ? "JPEG 已下载。" : "无压缩 TIFF 已下载，按 RAW 位深保存。" });
    } catch (error) {
      if (!(error instanceof Cancelled)) setNotice(error instanceof Error ? error.message : "导出失败。");
    } finally {
      setBusy(false);
      runnerRef.current = null;
    }
  }

  return (
    <div className="min-h-screen bg-bg text-fg">
      <header className="sticky top-0 z-10 flex items-center gap-3 border-b border-border bg-bg px-4 py-3">
        <img src="/icon-192.png" alt="" className="size-9 rounded-md object-cover" />
        <div className="min-w-0">
          <h1 className="font-display text-xl leading-none font-semibold">VinDenoise</h1>
          <p className="hidden text-sm text-muted sm:block">多帧对齐，全尺寸把噪点合成掉</p>
        </div>
        <div className="ml-auto flex items-center gap-3">
          <p className="hidden text-sm text-muted md:block">
            {profile ? (profile.mobile ? "手机 · 单线程，不卡界面" : `电脑 · ${profile.threads} 线程`) : "检测设备"}
          </p>
          <InstallButton />
        </div>
      </header>

      <main className="mx-auto grid min-w-0 max-w-6xl gap-6 px-4 py-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.05fr)]">
        <section className="flex min-w-0 flex-col gap-4">
          <div
            className={`rounded-xl border border-dashed px-4 py-6 ${dragOver ? "border-primary bg-surface" : "border-border bg-surface"}`}
            onDragOver={(event) => {
              event.preventDefault();
              setDragOver(true);
            }}
            onDragLeave={() => setDragOver(false)}
            onDrop={(event) => {
              event.preventDefault();
              setDragOver(false);
              void addFiles(Array.from(event.dataTransfer.files));
            }}
          >
            <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <p className="font-semibold">导入 JPG、TIFF、RAW</p>
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  className="inline-flex h-11 items-center gap-2 rounded-lg bg-primary px-4 text-sm font-semibold text-primary-fg"
                  onClick={() => inputRef.current?.click()}
                  disabled={busy}
                >
                  <ImagePlus className="size-4" aria-hidden="true" />
                  选择文件
                </button>
                <button
                  type="button"
                  className="inline-flex h-11 items-center rounded-lg border border-border px-4 text-sm font-semibold"
                  disabled={busy}
                  onClick={() => {
                    void makeSampleFiles().then((files) => addFiles(files));
                  }}
                >
                  载入示例
                </button>
              </div>
            </div>
            <input
              ref={inputRef}
              className="sr-only"
              type="file"
              accept={ACCEPT}
              multiple
              onChange={(event) => {
                void addFiles(Array.from(event.target.files ?? []));
                event.target.value = "";
              }}
            />
          </div>

          <div className="rounded-xl border border-border bg-surface p-4">
            <div className="grid grid-cols-3 gap-1 rounded-lg bg-surface-2 p-1">
              {METHODS.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  disabled={busy}
                  className={`h-11 rounded-md text-sm font-semibold ${method === item.id ? "bg-primary text-primary-fg" : "text-muted"}`}
                  onClick={() => setMethod(item.id)}
                >
                  {item.label}
                </button>
              ))}
            </div>
            <ul className="mt-3 space-y-2 text-sm">
              {METHODS.map((item) => (
                <li key={item.id} className={method === item.id ? "text-fg" : "text-muted"}>
                  <span className="font-semibold">{item.label}。</span>
                  {item.explain}
                </li>
              ))}
            </ul>
            {method === "sigma" ? (
              <label className="mt-4 block text-sm">
                <span className="flex justify-between">
                  <span>κ</span>
                  <span className="text-muted">{kappa.toFixed(1)}</span>
                </span>
                <input
                  className="mt-2 w-full"
                  type="range"
                  min={0.8}
                  max={4}
                  step={0.1}
                  value={kappa}
                  disabled={busy}
                  onChange={(event) => setKappa(Number(event.target.value))}
                />
              </label>
            ) : null}
            <label className="mt-4 flex items-center justify-between gap-3 text-sm">
              <span>自动踢出糊帧、曝光离群和对不齐的帧</span>
              <input type="checkbox" checked={autoReject} disabled={busy} onChange={(event) => setAutoReject(event.target.checked)} />
            </label>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              className="inline-flex h-11 items-center gap-2 rounded-lg bg-primary px-4 text-sm font-semibold text-primary-fg"
              disabled={shots.length === 0 && !busy}
              onClick={() => void runGroups(groups.map((group) => group.id))}
            >
              <Layers className="size-4" aria-hidden="true" />
              {busy ? "取消" : groups.length > 1 ? "合成全部分组" : "开始合成"}
            </button>
            <button type="button" className="h-11 rounded-lg border border-border px-4 text-sm" disabled={busy || shots.length === 0} onClick={regroup}>
              按时间重分组
            </button>
            <button type="button" className="inline-flex h-11 items-center gap-2 rounded-lg border border-border px-4 text-sm" onClick={() => void clearAll()}>
              <Trash2 className="size-4" aria-hidden="true" />
              清除
            </button>
            {cacheBytes > 0 ? <p className="text-sm text-muted">全尺寸缓存约 {bytesLabel(cacheBytes)}</p> : null}
          </div>

          {notice ? <p className="rounded-lg border border-danger px-3 py-2 text-sm text-danger">{notice}</p> : null}

          {groups.length === 0 ? (
            <p className="text-sm text-muted">放下一组连拍。相隔几秒的会自动拆成不同组，每组各自合成。</p>
          ) : (
            groups.map((group, index) => {
              const members = shots.filter((shot) => shot.groupId === group.id);
              if (members.length === 0) return null;
              return (
                <article key={group.id} className="min-w-0 rounded-xl border border-border bg-surface p-4">
                  <div className="flex items-center justify-between gap-3">
                    <h2 className="font-semibold">
                      {groupLabel(index, members)} · {members.length} 张
                    </h2>
                    <button
                      type="button"
                      className="h-11 rounded-lg border border-border px-3 text-sm font-semibold"
                      disabled={busy}
                      onClick={() => void runGroups([group.id])}
                    >
                      合成这组
                    </button>
                  </div>
                  <ul className="mt-3 flex min-w-0 gap-3 overflow-x-auto pb-1">
                    {members.map((shot) => (
                      <li key={shot.id} className="w-36 shrink-0">
                        <div className={`relative aspect-video overflow-hidden rounded-lg bg-surface-2 ${shot.included ? "" : "opacity-50"}`}>
                          {shot.thumb ? (
                            <img src={shot.thumb} alt="" className="h-full w-full object-cover" />
                          ) : (
                            <span className="flex h-full items-center justify-center text-muted">
                              <Aperture className="size-5" aria-hidden="true" />
                            </span>
                          )}
                          {shot.mark ? (
                            <span className="absolute top-1 right-1 max-w-[calc(100%-0.5rem)] truncate rounded bg-primary px-1.5 py-0.5 text-[10px] font-semibold text-primary-fg">
                              {shot.mark}
                            </span>
                          ) : null}
                          {shot.reason || shot.error ? (
                            <span className="absolute top-1 left-1 rounded bg-bg px-1.5 py-0.5 text-xs text-danger">{shot.error ?? shot.reason}</span>
                          ) : null}
                        </div>
                        <p className="mt-2 truncate text-xs text-muted" title={shot.file.name}>
                          {shot.file.name}
                        </p>
                        <p className="text-xs text-muted">
                          {shot.width ? `${shot.width}×${shot.height}` : "读取中"}
                          {shot.shift ? ` · ${shot.shift}` : ""}
                        </p>
                        <div className="mt-2 flex gap-1">
                          <button type="button" className="h-9 flex-1 rounded-md border border-border text-xs" onClick={() => toggleShot(shot.id)}>
                            {shot.included ? "参与" : "不参与"}
                          </button>
                          <button type="button" className="inline-flex size-9 items-center justify-center rounded-md border border-border" onClick={() => removeShot(shot.id)} aria-label="移除">
                            <Ban className="size-3.5" aria-hidden="true" />
                          </button>
                        </div>
                        {groups.length > 1 ? (
                          <label className="mt-2 block text-xs text-muted">
                            分组
                            <select
                              className="mt-1 h-9 w-full rounded-md border border-border bg-bg px-2 text-fg"
                              value={shot.groupId}
                              onChange={(event) => moveShot(shot.id, event.target.value)}
                            >
                              {groups.map((item, groupIndex) => (
                                <option key={item.id} value={item.id}>
                                  第 {groupIndex + 1} 组
                                </option>
                              ))}
                            </select>
                          </label>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                </article>
              );
            })
          )}
        </section>

        <section className="flex min-w-0 flex-col gap-4">
          {progress ? (
            <div className="rounded-xl border border-border bg-surface p-4" aria-live="polite">
              <div className="flex items-baseline justify-between gap-3">
                <p className="font-semibold">{progress.stage}</p>
                <p className="text-sm text-muted">{Math.round(progress.fraction * 100)}%</p>
              </div>
              <div className="mt-3 h-2 overflow-hidden rounded-full bg-surface-2" role="progressbar" aria-valuenow={Math.round(progress.fraction * 100)} aria-valuemin={0} aria-valuemax={100}>
                <div className="progress-bar h-full bg-primary transition-transform" style={{ transform: `scaleX(${Math.max(0.02, progress.fraction)})`, transformOrigin: "left" }} />
              </div>
              <p className="mt-3 text-sm text-muted">{progress.detail}</p>
            </div>
          ) : null}

          {active ? (
            <div className="rounded-xl border border-border bg-surface p-4">
              <div className="flex flex-wrap items-end justify-between gap-3">
                <div>
                  <h2 className="font-display text-2xl font-semibold">{active.title}</h2>
                  <p className="text-sm text-muted">
                    用了 {active.used}/{active.total} 张 · {active.width}×{active.height} · 未缩放
                  </p>
                </div>
                {results.length > 1 ? (
                  <select
                    className="h-11 rounded-lg border border-border bg-bg px-3 text-sm"
                    value={active.groupId}
                    onChange={(event) => setActiveResult(event.target.value)}
                  >
                    {results.map((item) => (
                      <option key={item.groupId} value={item.groupId}>
                        {item.title}
                      </option>
                    ))}
                  </select>
                ) : null}
              </div>
              <div className="relative mt-4 aspect-video overflow-hidden rounded-xl bg-bg">
                {active.singleUrl ? <img src={active.singleUrl} alt="单帧" className="absolute inset-0 h-full w-full object-contain" /> : null}
                <img
                  src={active.previewUrl}
                  alt="合成结果"
                  className="absolute inset-0 h-full w-full object-contain"
                  style={{ clipPath: `inset(0 ${100 - split}% 0 0)` }}
                />
                <input
                  className="absolute inset-x-4 bottom-3"
                  type="range"
                  min={0}
                  max={100}
                  value={split}
                  aria-label="对比单帧和合成"
                  onChange={(event) => setSplit(Number(event.target.value))}
                />
              </div>
              <p className="mt-2 text-xs text-muted">左边是单帧，拖动看合成。预览是缩小的，导出仍是全尺寸。</p>
              {active.kicked.length > 0 ? (
                <ul className="mt-3 text-sm text-danger">
                  {active.kicked.map((line) => (
                    <li key={line}>{line}</li>
                  ))}
                </ul>
              ) : (
                <p className="mt-3 text-sm text-ok">这组没有踢出帧。</p>
              )}
              <div className="mt-4 grid grid-cols-3 gap-1 rounded-lg bg-surface-2 p-1">
                {EXPORTS.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    className={`h-11 rounded-md text-sm font-semibold ${format === item.id ? "bg-primary text-primary-fg" : "text-muted"}`}
                    onClick={() => setFormat(item.id)}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
              <p className="mt-3 text-sm text-muted">
                JPEG 只有 8-bit。RAW 是无压缩 TIFF，8-bit 或 16-bit，按合成后的全尺寸写出，不再压质量。
              </p>
              <button
                type="button"
                className="mt-4 h-11 rounded-lg bg-primary px-4 text-sm font-semibold text-primary-fg"
                disabled={busy}
                onClick={() => void download(active)}
              >
                下载{format === "jpeg" ? " JPEG" : format === "raw16" ? " 16-bit RAW" : " 8-bit RAW"}
              </button>
            </div>
          ) : (
            <div className="rounded-xl border border-border bg-surface p-6">
              <h2 className="font-display text-2xl font-semibold">先对齐，再合成</h2>
              <ol className="mt-4 list-decimal space-y-2 pl-5 text-sm text-muted">
                <li>导入一组连拍，或点「载入示例」看踢帧和降噪。</li>
                <li>糊的、曝光差太多的、对不齐的会被标出来。</li>
                <li>合成在原始像素上做。桌面多线程，手机让界面保持能点。</li>
              </ol>
            </div>
          )}

          <p className="text-xs text-muted">解码使用 LibRaw。对齐是分块相位相关，带小角度旋转。像素合成是均值、中值，或 σ 裁剪。</p>
        </section>
      </main>
    </div>
  );
}
