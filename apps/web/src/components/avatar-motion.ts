/** Hysteresis prevents quiet syllables from repeatedly opening/closing the mouth. */
export function speechTarget(level: number, wasOpen: boolean): number {
  if (!Number.isFinite(level)) return 0;
  const bounded = Math.max(0, Math.min(1, level));
  if (bounded < (wasOpen ? 0.025 : 0.055)) return 0;
  return Math.min(1, (bounded - 0.025) / 0.75);
}

export function smoothSpeech(
  current: number,
  target: number,
  elapsedMs: number,
) {
  const timeConstant = target > current ? 55 : 85;
  const next =
    current + (target - current) * (1 - Math.exp(-elapsedMs / timeConstant));
  return target === 0 && next < 0.008 ? 0 : next;
}

/** Four compatible curve poses: smile, small opening, medium opening, rounded. */
export function mouthGeometry(amount: number) {
  const poses = [
    { width: 10, height: 0, arch: 2.5 },
    { width: 10.5, height: 3.5, arch: 1.5 },
    { width: 11, height: 7, arch: 0.5 },
    { width: 8, height: 11, arch: -1.5 },
  ];
  const position = Math.max(0, Math.min(1, amount)) * 3;
  const index = Math.min(2, Math.floor(position));
  const fraction = position - index;
  const mix = (key: "width" | "height" | "arch") =>
    poses[index][key] + (poses[index + 1][key] - poses[index][key]) * fraction;
  const width = mix("width"),
    height = mix("height"),
    arch = mix("arch");
  return {
    height,
    path: `M${120 - width} 151 Q120 ${151 + arch - height * 0.35} ${120 + width} 151 Q120 ${151 + arch + height * 1.65} ${120 - width} 151Z`,
  };
}
