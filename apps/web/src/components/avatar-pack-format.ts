export const mouthPoses = ["closed", "small", "medium", "round"] as const;
export type MouthPose = (typeof mouthPoses)[number];
export type AvatarCanvas = { width: number; height: number };
/** Placement uses the centre of the mouth, in canvas coordinates. */
export type MouthPlacement = {
  x: number;
  y: number;
  width: number;
  height: number;
};
export type LayeredAvatar = {
  version: 1;
  name: string;
  canvas: AvatarCanvas;
  base: string;
  mouths: Record<MouthPose, string>;
  mouth: MouthPlacement;
};
export type AvatarManifest = LayeredAvatar & { format: "pet-avatar" };

export function isRasterDataUrl(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length <= 1_500_000 &&
    /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(value)
  );
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw Error("形象包配置格式不正确。");
  return value as Record<string, unknown>;
}

function dimension(value: unknown): number {
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value < 16 ||
    value > 4096
  )
    throw Error("形象画布的宽高需为 16–4096 像素。");
  return value;
}

export function validateAvatarGeometry(value: unknown) {
  const item = record(value),
    size = record(item.canvas),
    box = record(item.mouth);
  if (item.version !== 1) throw Error("暂不支持这个版本的形象包。");
  if (
    typeof item.name !== "string" ||
    !item.name.trim() ||
    item.name.length > 40
  )
    throw Error("形象名称需为 1–40 个字符。");
  const canvas = {
    width: dimension(size.width),
    height: dimension(size.height),
  };
  const mouth = {} as MouthPlacement;
  for (const key of ["x", "y", "width", "height"] as const) {
    const number = box[key];
    if (typeof number !== "number" || !Number.isFinite(number))
      throw Error("嘴巴的位置或大小不正确。");
    mouth[key] = number;
  }
  if (
    mouth.width < canvas.width * 0.02 ||
    mouth.width > canvas.width * 0.5 ||
    mouth.height <= 0 ||
    mouth.height > canvas.height * 0.5 ||
    mouth.x - mouth.width / 2 < -0.001 ||
    mouth.x + mouth.width / 2 > canvas.width + 0.001 ||
    mouth.y - mouth.height / 2 < -0.001 ||
    mouth.y + mouth.height / 2 > canvas.height + 0.001
  )
    throw Error("嘴巴需位于画布内，宽度为画布的 2%–50%，高度不超过一半。");
  return { version: 1 as const, name: item.name.trim(), canvas, mouth };
}

export function safeAvatarPath(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length <= 120 &&
    /^[a-zA-Z0-9_-][a-zA-Z0-9_./-]*$/.test(value) &&
    value
      .split("/")
      .every(
        (part) =>
          part !== "." &&
          part !== ".." &&
          part !== "__proto__" &&
          part !== "constructor" &&
          part !== "prototype" &&
          part.length > 0,
      )
  );
}

export function parseAvatarManifest(value: unknown): AvatarManifest {
  const item = record(value),
    geometry = validateAvatarGeometry(item);
  if (item.format !== "pet-avatar")
    throw Error("请选择 PET 形象包，或下载模板后制作。");
  const paths = record(item.mouths);
  const rasterPath = (path: unknown) => {
    if (!safeAvatarPath(path) || !/\.(png|jpe?g|webp)$/i.test(path))
      throw Error("形象包图片必须是包内的 PNG、JPG 或 WebP 文件。");
    return path;
  };
  const base = rasterPath(item.base);
  const mouths = Object.fromEntries(
    mouthPoses.map((pose) => [pose, rasterPath(paths[pose])]),
  ) as Record<MouthPose, string>;
  if (new Set([base, ...Object.values(mouths)]).size !== 5)
    throw Error("底图和四张嘴型需要使用五个独立文件。");
  return { ...geometry, format: "pet-avatar", base, mouths };
}

export function parseStoredAvatarPack(
  value: unknown,
): LayeredAvatar | undefined {
  try {
    const item = record(value),
      geometry = validateAvatarGeometry(item),
      sources = record(item.mouths);
    if (
      !isRasterDataUrl(item.base) ||
      !mouthPoses.every((pose) => isRasterDataUrl(sources[pose]))
    )
      return;
    const mouths = Object.fromEntries(
      mouthPoses.map((pose) => [pose, sources[pose]]),
    ) as Record<MouthPose, string>;
    if (
      item.base.length +
        Object.values(mouths).reduce((sum, data) => sum + data.length, 0) >
      1_500_000
    )
      return;
    return { ...geometry, base: item.base, mouths };
  } catch {
    return;
  }
}

export function adjustMouth(
  pack: LayeredAvatar,
  change: Partial<Pick<MouthPlacement, "x" | "y" | "width">>,
): MouthPlacement {
  const ratio = pack.mouth.height / pack.mouth.width;
  const width = Math.max(
    pack.canvas.width * 0.02,
    Math.min(
      change.width ?? pack.mouth.width,
      pack.canvas.width * 0.5,
      (pack.canvas.height * 0.5) / ratio,
    ),
  );
  const height = width * ratio;
  return {
    width,
    height,
    x: Math.max(
      width / 2,
      Math.min(pack.canvas.width - width / 2, change.x ?? pack.mouth.x),
    ),
    y: Math.max(
      height / 2,
      Math.min(pack.canvas.height - height / 2, change.y ?? pack.mouth.y),
    ),
  };
}

export function mouthPoseWeights(amount: number): Record<MouthPose, number> {
  const position =
    Math.max(0, Math.min(1, Number.isFinite(amount) ? amount : 0)) * 3;
  return Object.fromEntries(
    mouthPoses.map((pose, index) => [
      pose,
      Math.max(0, 1 - Math.abs(position - index)),
    ]),
  ) as Record<MouthPose, number>;
}
