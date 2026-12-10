import { useEffect, useState } from "react";
import { Download } from "lucide-react";

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

export function InstallButton() {
  const [promptEvent, setPromptEvent] = useState<BeforeInstallPromptEvent | null>(null);
  const [installed, setInstalled] = useState(false);
  const [help, setHelp] = useState(false);
  const [ios, setIos] = useState(false);

  useEffect(() => {
    const standalone =
      window.matchMedia("(display-mode: standalone)").matches ||
      ("standalone" in navigator && Boolean((navigator as Navigator & { standalone?: boolean }).standalone));
    if (standalone) setInstalled(true);
    setIos(/iPad|iPhone|iPod/.test(navigator.userAgent));
    const onPrompt = (event: Event) => {
      event.preventDefault();
      setPromptEvent(event as BeforeInstallPromptEvent);
    };
    const onInstalled = () => {
      setInstalled(true);
      setPromptEvent(null);
    };
    window.addEventListener("beforeinstallprompt", onPrompt);
    window.addEventListener("appinstalled", onInstalled);
    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.register("/sw.js").catch(() => {});
    }
    return () => {
      window.removeEventListener("beforeinstallprompt", onPrompt);
      window.removeEventListener("appinstalled", onInstalled);
    };
  }, []);

  if (installed) {
    return <span className="text-sm text-muted">已安装</span>;
  }

  return (
    <div className="relative">
      <button
        type="button"
        className="inline-flex h-11 items-center gap-2 rounded-lg bg-primary px-4 text-sm font-semibold text-primary-fg"
        onClick={() => {
          if (!promptEvent) {
            setHelp((open) => !open);
            return;
          }
          void promptEvent.prompt().then(async () => {
            const choice = await promptEvent.userChoice;
            if (choice.outcome === "accepted") setInstalled(true);
            setPromptEvent(null);
          });
        }}
      >
        <Download className="size-4" aria-hidden="true" />
        安装
      </button>
      {help ? (
        <div className="absolute right-0 z-20 mt-2 w-72 rounded-xl border border-border bg-surface p-4 text-sm text-fg shadow-none">
          <p className="font-semibold">安装到设备</p>
          <p className="mt-2 text-muted">
            {ios
              ? "在 Safari 点分享，再选「添加到主屏幕」。"
              : "若没有弹出安装，用地址栏右侧的安装图标，或浏览器菜单里的「安装应用」。"}
          </p>
          <button type="button" className="mt-3 text-sm font-semibold text-primary" onClick={() => setHelp(false)}>
            知道了
          </button>
        </div>
      ) : null}
    </div>
  );
}
