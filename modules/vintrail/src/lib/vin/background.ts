let toneUrl: string | null = null;

function quietToneUrl() {
  if (toneUrl) return toneUrl;
  const sampleRate = 8000;
  const count = sampleRate;
  const pcm = new Int16Array(count);
  for (let i = 0; i < count; i++) {
    pcm[i] = Math.round(Math.sin((2 * Math.PI * 46 * i) / sampleRate) * 180);
  }
  const buffer = new ArrayBuffer(44 + pcm.byteLength);
  const view = new DataView(buffer);
  const write = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i));
  };
  write(0, "RIFF");
  view.setUint32(4, 36 + pcm.byteLength, true);
  write(8, "WAVE");
  write(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  write(36, "data");
  view.setUint32(40, pcm.byteLength, true);
  new Int16Array(buffer, 44).set(pcm);
  toneUrl = URL.createObjectURL(new Blob([buffer], { type: "audio/wav" }));
  return toneUrl;
}

function labelSession(title: string) {
  if (!("mediaSession" in navigator)) return;
  navigator.mediaSession.metadata = new MediaMetadata({ title, artist: "VinTrail", album: "星轨合成" });
  navigator.mediaSession.playbackState = "playing";
}

export function setBackgroundLabel(title: string) {
  labelSession(title);
}

export function notifyIfHidden(title: string, body: string) {
  if (typeof document === "undefined" || document.visibilityState === "visible") return;
  if (!("Notification" in window) || Notification.permission !== "granted") return;
  try {
    new Notification(title, { body, silent: false });
  } catch {
    /* some browsers only allow notifications from a service worker */
  }
}

/** Keeps a stack running after the user leaves the tab. Returns a stop function. */
export function beginBackgroundRun(): () => void {
  const audio = new Audio(quietToneUrl());
  audio.loop = true;
  audio.preload = "auto";
  audio.volume = 0.02;
  audio.setAttribute("playsinline", "true");
  void audio.play().catch(() => {});

  const session = (navigator as Navigator & { audioSession?: { type: string } }).audioSession;
  if (session) session.type = "playback";

  let wake: WakeLockSentinel | null = null;
  let stopped = false;

  const holdWake = () => {
    if (stopped || document.visibilityState !== "visible" || !("wakeLock" in navigator)) return;
    void navigator.wakeLock
      .request("screen")
      .then((lock) => {
        if (stopped) void lock.release();
        else wake = lock;
      })
      .catch(() => {});
  };

  holdWake();
  if ("Notification" in window && Notification.permission === "default") {
    void Notification.requestPermission().catch(() => {});
  }
  labelSession("正在合成星轨");

  const resume = () => {
    if (stopped) return;
    if (audio.paused) void audio.play().catch(() => {});
    if ("mediaSession" in navigator) navigator.mediaSession.playbackState = "playing";
    holdWake();
  };
  document.addEventListener("visibilitychange", resume);

  const badgeNav = navigator as Navigator & {
    setAppBadge?: () => Promise<void>;
    clearAppBadge?: () => Promise<void>;
  };
  void badgeNav.setAppBadge?.().catch(() => {});

  if ("mediaSession" in navigator) {
    const keep = () => resume();
    try {
      navigator.mediaSession.setActionHandler("pause", keep);
      navigator.mediaSession.setActionHandler("stop", keep);
    } catch {
      /* ignore unsupported actions */
    }
  }

  return () => {
    stopped = true;
    try {
      document.removeEventListener("visibilitychange", resume);
      audio.pause();
      audio.src = "";
    } catch {
      /* leaving the page mid-decode should still unwind */
    }
    void wake?.release().catch(() => {});
    if ("mediaSession" in navigator) {
      navigator.mediaSession.playbackState = "none";
      try {
        navigator.mediaSession.setActionHandler("pause", null);
        navigator.mediaSession.setActionHandler("stop", null);
      } catch {
        /* ignore */
      }
    }
    void badgeNav.clearAppBadge?.().catch(() => {});
  };
}
