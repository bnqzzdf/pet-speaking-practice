import {
  isRasterDataUrl,
  parseStoredAvatarPack,
  type LayeredAvatar,
} from "./avatar-pack-format";

export const avatarOptions = [
  { id: "teacher", name: "温柔老师" },
  { id: "friend", name: "阳光伙伴" },
  { id: "cat", name: "小橘猫" },
  { id: "robot", name: "小机器人" },
] as const;

export type AvatarKind = (typeof avatarOptions)[number]["id"];
export type AvatarRole = "examiner" | "partner";
export type AvatarChoice = {
  kind: AvatarKind | "custom" | "layered";
  image?: string;
  pack?: LayeredAvatar;
};
export type AvatarPreferences = {
  version: 1;
  motion: boolean;
  examiner: AvatarChoice;
  partner: AvatarChoice;
};
export const avatarStorageKey = "pet:avatars:v1";

export function defaultAvatarPreferences(): AvatarPreferences {
  return {
    version: 1,
    motion: true,
    examiner: { kind: "teacher" },
    partner: { kind: "friend" },
  };
}

export function parseAvatarPreferences(raw: string | null): AvatarPreferences {
  const defaults = defaultAvatarPreferences();
  try {
    const value = JSON.parse(raw ?? "null");
    if (!value || value.version !== 1) return defaults;
    function choice(role: AvatarRole): AvatarChoice {
      const item = value[role];
      const image = isRasterDataUrl(item?.image) ? item.image : undefined;
      const pack = parseStoredAvatarPack(item?.pack);
      const kind = avatarOptions.some((option) => option.id === item?.kind)
        ? (item.kind as AvatarKind)
        : item?.kind === "custom" && image
          ? "custom"
          : item?.kind === "layered" && pack
            ? "layered"
            : defaults[role].kind;
      return { kind, ...(image ? { image } : {}), ...(pack ? { pack } : {}) };
    }
    return {
      version: 1,
      motion: value.motion !== false,
      examiner: choice("examiner"),
      partner: choice("partner"),
    };
  } catch {
    return defaults;
  }
}

export function loadAvatarPreferences(): AvatarPreferences {
  try {
    return parseAvatarPreferences(localStorage.getItem(avatarStorageKey));
  } catch {
    return defaultAvatarPreferences();
  }
}

/** Decode and normalize locally; imported files never leave the browser. */
export async function importAvatarImage(file: File): Promise<string> {
  if (!["image/png", "image/jpeg", "image/webp"].includes(file.type))
    throw Error("请选择 PNG、JPG 或 WebP 图片。");
  if (file.size > 5 * 1024 * 1024) throw Error("图片不能超过 5 MB。");
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode().catch(() => {
      throw Error("这张图片无法读取，请换一张图片。");
    });
    if (
      !image.naturalWidth ||
      !image.naturalHeight ||
      image.naturalWidth * image.naturalHeight > 16_000_000
    )
      throw Error("请使用不超过 1600 万像素的图片。");
    const scale = Math.min(
      1,
      512 / Math.max(image.naturalWidth, image.naturalHeight),
    );
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const context = canvas.getContext("2d");
    if (!context) throw Error("当前浏览器暂时无法处理图片。");
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/webp", 0.88);
  } finally {
    URL.revokeObjectURL(url);
  }
}
