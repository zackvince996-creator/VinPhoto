type InstallPromptEvent = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
};

let stashed: InstallPromptEvent | null = null;
let offered = false;

function isIosBrowser() {
  const ua = navigator.userAgent;
  const iPadOs = navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1;
  return /iphone|ipad|ipod/i.test(ua) || iPadOs;
}

export function isStandaloneApp() {
  return (
    window.matchMedia("(display-mode: standalone)").matches ||
    window.matchMedia("(display-mode: fullscreen)").matches ||
    ("standalone" in navigator && (navigator as Navigator & { standalone?: boolean }).standalone === true)
  );
}

if (typeof window !== "undefined") {
  if ("serviceWorker" in navigator) {
    void navigator.serviceWorker.register("/sw.js", { scope: "/" }).catch(() => {});
  }
  window.addEventListener("beforeinstallprompt", (event) => {
    event.preventDefault();
    stashed = event as InstallPromptEvent;
    offered = true;
  });
}

export function requestInstall(): "prompted" | "ios" | "retry" | "missing" {
  if (stashed) {
    const event = stashed;
    stashed = null;
    void event.prompt();
    return "prompted";
  }
  if (isIosBrowser() && !isStandaloneApp()) return "ios";
  if (offered) return "retry";
  return "missing";
}
