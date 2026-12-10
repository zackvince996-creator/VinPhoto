export type DeviceProfile = {
  mobile: boolean;
  threads: number;
  cores: number;
};

export function deviceProfile(): DeviceProfile {
  const cores = navigator.hardwareConcurrency || 4;
  const narrow = window.matchMedia("(max-width: 800px)").matches;
  const touch = navigator.maxTouchPoints > 1;
  const mobile = narrow && touch;
  const threads = mobile ? 1 : Math.max(1, Math.min(6, cores > 1 ? cores - 1 : 1));
  return { mobile, threads, cores };
}
