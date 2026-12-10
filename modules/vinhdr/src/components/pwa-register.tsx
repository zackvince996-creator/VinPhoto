import { useEffect, useState } from "react";

import { Button } from "@/components/ui/button";
import { installed } from "@/lib/background";

type InstallPrompt = Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: string }> };

export function PwaRegister() {
  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;
    void navigator.serviceWorker.register("/sw.js").catch(() => undefined);
  }, []);
  return null;
}

export function InstallAppButton() {
  const [prompt, setPrompt] = useState<InstallPrompt | null>(null);
  const [standalone, setStandalone] = useState(false);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setStandalone(installed());
    const stored = (window as Window & { __vinhdrInstall?: InstallPrompt }).__vinhdrInstall;
    if (stored) setPrompt(stored);
    const onPrompt = (event: Event) => {
      event.preventDefault();
      const next = event as InstallPrompt;
      (window as Window & { __vinhdrInstall?: InstallPrompt }).__vinhdrInstall = next;
      setPrompt(next);
    };
    const onInstalled = () => {
      setNote("已安装。到手机的应用列表里找 VinHDR，长按可拖到桌面。");
      setPrompt(null);
    };
    window.addEventListener("beforeinstallprompt", onPrompt);
    window.addEventListener("appinstalled", onInstalled);
    return () => {
      window.removeEventListener("beforeinstallprompt", onPrompt);
      window.removeEventListener("appinstalled", onInstalled);
    };
  }, []);

  if (standalone) return null;

  async function install() {
    setNote("");
    if (!prompt) {
      setNote("这个浏览器不能一键安装。点 Chrome 右上角 ⋮ ，选「添加到主屏幕」或「安装应用」。");
      return;
    }
    setBusy(true);
    let accepted = false;
    try {
      if ("serviceWorker" in navigator) await navigator.serviceWorker.ready.catch(() => undefined);
      await prompt.prompt();
      const choice = await prompt.userChoice;
      accepted = choice.outcome === "accepted";
    } catch {
      accepted = false;
    } finally {
      setBusy(false);
    }
    if (!accepted) {
      setNote("没有装上。点 Chrome 右上角 ⋮ ，选「添加到主屏幕」。");
      return;
    }
    const landed = await new Promise<boolean>((resolve) => {
      const timer = window.setTimeout(() => resolve(false), 6000);
      const onInstalled = () => {
        window.clearTimeout(timer);
        resolve(true);
      };
      window.addEventListener("appinstalled", onInstalled, { once: true });
    });
    setPrompt(null);
    setNote(
      landed
        ? "已安装。到应用列表里找 VinHDR，长按拖到桌面。"
        : "系统安装没完成，桌面不会出现。点 Chrome 右上角 ⋮ ，选「添加到主屏幕」。",
    );
  }

  return (
    <>
      <Button type="button" variant="ghost" className="px-3" onClick={() => void install()} disabled={busy}>
        {busy ? "安装中" : "安装"}
      </Button>
      {note ? (
        <div className="fixed inset-x-4 bottom-4 z-50 rounded-xl bg-bg-elev p-4 text-sm text-fg shadow-lg">
          <p>{note}</p>
          <Button type="button" className="mt-3 w-full" onClick={() => setNote("")}>
            知道了
          </Button>
        </div>
      ) : null}
    </>
  );
}
