let wakeLock: WakeLockSentinel | null = null;

export async function holdAwake() {
  if (!("wakeLock" in navigator)) return false;
  if (wakeLock) return true;
  try {
    wakeLock = await navigator.wakeLock.request("screen");
    wakeLock.addEventListener("release", () => {
      wakeLock = null;
    });
    return true;
  } catch {
    return false;
  }
}

export async function releaseAwake() {
  const current = wakeLock;
  wakeLock = null;
  try {
    await current?.release();
  } catch {
    // already released by the browser
  }
}

export function notifySupported() {
  return typeof Notification !== "undefined";
}

export async function ensureNotify() {
  if (!notifySupported()) return false;
  if (Notification.permission === "granted") return true;
  if (Notification.permission === "denied") return false;
  try {
    return (await Notification.requestPermission()) === "granted";
  } catch {
    return false;
  }
}

export async function ping(title: string, body: string) {
  const ok = await ensureNotify();
  if (!ok) return;
  const icon = "/icons/icon-192.png";
  try {
    const reg = await navigator.serviceWorker?.ready;
    if (reg) {
      await reg.showNotification(title, {
        body,
        icon,
        badge: icon,
        tag: "vinhdr",
      });
      return;
    }
  } catch {
    // fall through to the page notification
  }
  try {
    new Notification(title, { body, icon, tag: "vinhdr" });
  } catch {
    // permission or platform refused
  }
}

export function installed() {
  return (
    window.matchMedia("(display-mode: standalone)").matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true
  );
}
