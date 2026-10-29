import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import {
  mouthPoses,
  parseAvatarManifest,
  parseStoredAvatarPack,
  safeAvatarPath,
  type AvatarManifest,
  type LayeredAvatar,
  type MouthPose,
} from "./avatar-pack-format";

const maxZipSize = 10 * 1024 * 1024;
const maxExpandedSize = 16 * 1024 * 1024;

/** Two passes: validate the archive directory before inflating any entries. */
export function readAvatarArchive(bytes: Uint8Array) {
  if (bytes.length > maxZipSize) throw Error("形象包不能超过 10 MB。");
  let expanded = 0,
    count = 0;
  const names = new Set<string>();
  try {
    unzipSync(bytes, {
      filter(entry) {
        const directory = entry.name.endsWith("/");
        const name = directory ? entry.name.slice(0, -1) : entry.name;
        if (!safeAvatarPath(name) || names.has(name.toLowerCase()))
          throw Error("形象包包含不安全或重复的文件名。");
        names.add(name.toLowerCase());
        if (++count > 16) throw Error("形象包最多包含 16 个文件或文件夹。");
        if (!directory && !/\.(json|txt|png|jpe?g|webp)$/i.test(name))
          throw Error("形象包只能包含配置、说明和图片，不能包含脚本。");
        expanded += entry.originalSize;
        const limit = /\.(json|txt)$/i.test(name) ? 64 * 1024 : 4 * 1024 * 1024;
        if (
          entry.originalSize > limit ||
          expanded > maxExpandedSize ||
          (directory && entry.originalSize)
        )
          throw Error("形象包解压后的文件过大。");
        return false;
      },
    });
    const files = unzipSync(bytes);
    if (!files["avatar.json"])
      throw Error("形象包根目录缺少 avatar.json，请参考模板。");
    let config: unknown;
    try {
      config = JSON.parse(strFromU8(files["avatar.json"]));
    } catch {
      throw Error("avatar.json 不是有效的 JSON 配置。");
    }
    const manifest = parseAvatarManifest(config);
    for (const path of [manifest.base, ...Object.values(manifest.mouths)]) {
      if (!files[path]?.length) throw Error(`形象包缺少图片：${path}`);
      const data = files[path];
      const png = data[0] === 137 && strFromU8(data.subarray(1, 4)) === "PNG";
      const jpeg = data[0] === 255 && data[1] === 216 && data[2] === 255;
      const webp =
        strFromU8(data.subarray(0, 4)) === "RIFF" &&
        strFromU8(data.subarray(8, 12)) === "WEBP";
      if (!(png || jpeg || webp)) throw Error(`图片格式不正确：${path}`);
    }
    return { manifest, files };
  } catch (error) {
    if (error instanceof Error && /[\u4e00-\u9fff]/.test(error.message))
      throw error;
    throw Error("无法读取形象包，请选择完整的 ZIP 文件。");
  }
}

async function normalizeLayer(
  bytes: Uint8Array,
  path: string,
  maxSide: number,
  transparent: boolean,
) {
  const mime = /\.png$/i.test(path)
    ? "image/png"
    : /\.webp$/i.test(path)
      ? "image/webp"
      : "image/jpeg";
  const url = URL.createObjectURL(
    new Blob([new Uint8Array(bytes)], { type: mime }),
  );
  try {
    const image = new Image();
    image.src = url;
    try {
      await image.decode();
    } catch {
      throw Error(`无法读取图片：${path}`);
    }
    if (
      image.naturalWidth * image.naturalHeight > 16_000_000 ||
      !image.naturalWidth ||
      !image.naturalHeight
    )
      throw Error(`图片尺寸过大或无效：${path}`);
    const scale = Math.min(
      1,
      maxSide / Math.max(image.naturalWidth, image.naturalHeight),
    );
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const context = canvas.getContext("2d")!;
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    if (transparent) {
      const pixels = context.getImageData(
        0,
        0,
        canvas.width,
        canvas.height,
      ).data;
      let clear = false,
        visible = false;
      for (let i = 3; i < pixels.length; i += 4) {
        clear ||= pixels[i] === 0;
        visible ||= pixels[i] > 32;
      }
      if (!clear || !visible)
        throw Error(`嘴型需有透明背景且包含可见图案：${path}`);
    }
    return {
      source: canvas.toDataURL("image/webp", 0.9),
      width: canvas.width,
      height: canvas.height,
      originalWidth: image.naturalWidth,
      originalHeight: image.naturalHeight,
    };
  } finally {
    URL.revokeObjectURL(url);
  }
}

export async function importAvatarPack(file: File): Promise<LayeredAvatar> {
  if (file.size > maxZipSize) throw Error("形象包不能超过 10 MB。");
  const { manifest, files } = readAvatarArchive(
    new Uint8Array(await file.arrayBuffer()),
  );
  const base = await normalizeLayer(
    files[manifest.base],
    manifest.base,
    512,
    false,
  );
  if (
    base.originalWidth !== manifest.canvas.width ||
    base.originalHeight !== manifest.canvas.height
  )
    throw Error("底图尺寸与 avatar.json 中的画布尺寸不一致。");
  const mouths = {} as Record<MouthPose, string>;
  let mouthWidth = 0,
    mouthHeight = 0;
  for (const pose of mouthPoses) {
    const path = manifest.mouths[pose];
    const layer = await normalizeLayer(files[path], path, 128, true);
    if (
      mouthWidth &&
      (layer.originalWidth !== mouthWidth ||
        layer.originalHeight !== mouthHeight)
    )
      throw Error("四张嘴型必须使用相同尺寸的透明画布。");
    mouthWidth = layer.originalWidth;
    mouthHeight = layer.originalHeight;
    mouths[pose] = layer.source;
  }
  if (
    Math.abs(
      manifest.mouth.width / manifest.mouth.height - mouthWidth / mouthHeight,
    ) > 0.01
  )
    throw Error("嘴巴区域与嘴型图片的宽高比不一致，会导致变形。");
  const sx = base.width / manifest.canvas.width,
    sy = base.height / manifest.canvas.height;
  const pack = parseStoredAvatarPack({
    version: 1,
    name: manifest.name,
    canvas: { width: base.width, height: base.height },
    base: base.source,
    mouths,
    mouth: {
      x: manifest.mouth.x * sx,
      y: manifest.mouth.y * sy,
      width: manifest.mouth.width * sx,
      height: manifest.mouth.height * sy,
    },
  });
  if (!pack) throw Error("处理后的形象包过大或比例无效，请缩小素材后重试。");
  return pack;
}

export function exportAvatarPack(pack: LayeredAvatar): Uint8Array {
  const files: Record<string, Uint8Array> = {};
  function asset(name: string, source: string) {
    const extension = source.slice(11, source.indexOf(";"));
    const path = `${name}.${extension}`;
    files[path] = Uint8Array.from(atob(source.split(",")[1]), (char) =>
      char.charCodeAt(0),
    );
    return path;
  }
  const manifest: AvatarManifest = {
    ...pack,
    format: "pet-avatar",
    base: asset("base", pack.base),
    mouths: Object.fromEntries(
      mouthPoses.map((pose) => [pose, asset(pose, pack.mouths[pose])]),
    ) as Record<MouthPose, string>,
  };
  files["avatar.json"] = strToU8(JSON.stringify(manifest, null, 2));
  files["README.txt"] = strToU8(
    "PET 形象包 v1\n底图不画嘴巴；四张嘴型使用相同尺寸的透明画布。\ncanvas 为底图像素尺寸。mouth.x/y 为嘴巴中心，width/height 为显示尺寸，单位为底图像素。\n替换图片后，将 avatar.json 和图片文件一起压缩为 ZIP，avatar.json 须位于根目录。\n可在「虚拟形象」中导入、预览和调整位置。素材只在本机处理。\n",
  );
  return zipSync(files, { level: 6 });
}

export function downloadAvatarPack(bytes: Uint8Array, name: string) {
  const url = URL.createObjectURL(
    new Blob([new Uint8Array(bytes)], { type: "application/zip" }),
  );
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Code-drawn template: an editable, mouth-free robot and four transparent sprites. */
export function createAvatarTemplate(): Uint8Array {
  const canvas = document.createElement("canvas");
  canvas.width = 480;
  canvas.height = 520;
  const ctx = canvas.getContext("2d")!;
  const roundRect = (
    x: number,
    y: number,
    w: number,
    h: number,
    r: number,
    color: string,
  ) => {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, r);
    ctx.fill();
  };
  ctx.fillStyle = "#e5eeeb";
  ctx.beginPath();
  ctx.arc(240, 240, 205, 0, Math.PI * 2);
  ctx.fill();
  roundRect(132, 382, 216, 138, 58, "#85aba5");
  roundRect(201, 348, 78, 54, 22, "#a7c7be");
  roundRect(232, 56, 16, 55, 8, "#85aba5");
  ctx.fillStyle = "#e9bc75";
  ctx.beginPath();
  ctx.arc(240, 53, 17, 0, Math.PI * 2);
  ctx.fill();
  roundRect(104, 193, 40, 79, 17, "#85aba5");
  roundRect(336, 193, 40, 79, 17, "#85aba5");
  roundRect(130, 104, 220, 262, 78, "#bad5c9");
  roundRect(150, 144, 180, 196, 58, "#fff8e9");
  for (const x of [194, 286]) {
    roundRect(x - 9, 231, 18, 25, 9, "#4d5249");
    roundRect(x - 24, 270, 30, 10, 5, "#ecd2b7");
  }
  ctx.fillStyle = "#e9bc75";
  ctx.beginPath();
  ctx.arc(240, 446, 18, 0, Math.PI * 2);
  ctx.fill();
  const base = canvas.toDataURL("image/png");
  canvas.width = 128;
  canvas.height = 64;
  const mouths = {} as Record<MouthPose, string>;
  for (const [index, pose] of mouthPoses.entries()) {
    ctx.clearRect(0, 0, 128, 64);
    ctx.strokeStyle = "#926659";
    ctx.fillStyle = "#926659";
    ctx.lineWidth = 5;
    ctx.lineCap = "round";
    ctx.beginPath();
    if (!index) {
      ctx.moveTo(39, 29);
      ctx.quadraticCurveTo(64, 41, 89, 29);
      ctx.stroke();
    } else {
      const width = index === 3 ? 17 : 25;
      const height = [0, 6, 11, 15][index];
      ctx.ellipse(64, 32, width, height, 0, 0, Math.PI * 2);
      ctx.fill();
    }
    mouths[pose] = canvas.toDataURL("image/png");
  }
  return exportAvatarPack({
    version: 1,
    name: "薄荷机器人",
    canvas: { width: 480, height: 520 },
    base,
    mouths,
    mouth: { x: 240, y: 303, width: 90, height: 45 },
  });
}
