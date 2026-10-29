import { test } from "node:test";
import assert from "node:assert/strict";
import { zipSync, strToU8 } from "fflate";
import {
  readAvatarArchive,
  exportAvatarPack,
} from "../apps/web/src/components/avatar-pack.ts";
import {
  adjustMouth,
  mouthPoseWeights,
  mouthPoses,
  parseAvatarManifest,
  parseStoredAvatarPack,
  type LayeredAvatar,
} from "../apps/web/src/components/avatar-pack-format.ts";
import {
  defaultAvatarPreferences,
  parseAvatarPreferences,
} from "../apps/web/src/components/avatar-preferences.ts";

const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==",
  "base64",
);
const source = `data:image/png;base64,${png.toString("base64")}`;
const pack: LayeredAvatar = {
  version: 1,
  name: "Test robot",
  canvas: { width: 480, height: 520 },
  base: source,
  mouths: { closed: source, small: source, medium: source, round: source },
  mouth: { x: 240, y: 300, width: 90, height: 45 },
};
const manifest = {
  ...pack,
  format: "pet-avatar",
  base: "base.png",
  mouths: {
    closed: "closed.png",
    small: "small.png",
    medium: "medium.png",
    round: "round.png",
  },
};
const archive = (
  config: unknown = manifest,
  extra: Record<string, Uint8Array> = {},
) =>
  zipSync({
    "avatar.json": strToU8(JSON.stringify(config)),
    "base.png": png,
    ...Object.fromEntries(mouthPoses.map((pose) => [`${pose}.png`, png])),
    ...extra,
  });

test("avatar archives round-trip settings and preserve original v1 image preferences", () => {
  const exported = readAvatarArchive(exportAvatarPack(pack));
  assert.deepEqual(exported.manifest.mouth, pack.mouth);
  assert.deepEqual(exported.files[exported.manifest.base], new Uint8Array(png));
  const preferences = {
    ...defaultAvatarPreferences(),
    examiner: { kind: "layered", image: source, pack },
    partner: { kind: "custom", image: source },
  };
  assert.deepEqual(
    parseAvatarPreferences(JSON.stringify(preferences)),
    preferences,
  );
});

test("archive preflight rejects path escapes, duplicate names, scripts and inflated limits", () => {
  for (const path of [
    "../base.png",
    "/base.png",
    "C:/base.png",
    "assets\\base.png",
    "__proto__/base.png",
    "BASE.png",
  ])
    assert.throws(
      () => readAvatarArchive(archive(manifest, { [path]: png })),
      /文件名/,
    );
  assert.throws(
    () =>
      readAvatarArchive(
        archive(manifest, { "script.js": strToU8("alert(1)") }),
      ),
    /脚本/,
  );
  assert.throws(
    () =>
      readAvatarArchive(
        archive(manifest, { "huge.png": new Uint8Array(4 * 1024 * 1024 + 1) }),
      ),
    /过大/,
  );
  assert.throws(
    () => readAvatarArchive(new Uint8Array(10 * 1024 * 1024 + 1)),
    /10 MB/,
  );
  assert.throws(() => readAvatarArchive(strToU8("broken zip")), /ZIP/);
});

test("manifest rejects missing layers, unknown versions, external images and invalid geometry", () => {
  for (const config of [
    { ...manifest, version: 2 },
    { ...manifest, base: "https://example.com/base.png" },
    { ...manifest, mouths: { ...manifest.mouths, round: undefined } },
    { ...manifest, mouth: { ...manifest.mouth, x: -50 } },
    { ...manifest, mouth: { ...manifest.mouth, width: 0 } },
    { ...manifest, mouth: { ...manifest.mouth, y: Infinity } },
  ])
    assert.throws(() => parseAvatarManifest(config));
  assert.throws(
    () => readAvatarArchive(archive({ ...manifest, base: "missing.png" })),
    /缺少图片/,
  );
  assert.throws(
    () =>
      readAvatarArchive(archive(manifest, { "base.png": strToU8("<svg/>") })),
    /图片格式/,
  );
  assert.equal(
    parseStoredAvatarPack({
      ...pack,
      mouths: { ...pack.mouths, round: "https://example.com/round.png" },
    }),
    undefined,
  );
  const prefs = parseAvatarPreferences(
    JSON.stringify({
      ...defaultAvatarPreferences(),
      examiner: { kind: "layered", pack: { ...pack, base: "broken" } },
    }),
  );
  assert.equal(prefs.examiner.kind, "teacher");
});

test("mouth placement stays inside canvas with its aspect ratio preserved", () => {
  const moved = adjustMouth(pack, { x: -100, y: 10000, width: 10000 });
  assert.equal(
    moved.height / moved.width,
    pack.mouth.height / pack.mouth.width,
  );
  assert.ok(moved.x - moved.width / 2 >= 0);
  assert.ok(moved.y + moved.height / 2 <= pack.canvas.height);
  assert.ok(moved.width <= pack.canvas.width * 0.5);
  assert.equal(pack.mouth.x, 240);
});

test("layer blending uses at most two neighboring poses and always closes when idle", () => {
  for (let amount = 0; amount <= 1; amount += 0.01) {
    const weights = Object.values(mouthPoseWeights(amount));
    assert.ok(Math.abs(weights.reduce((sum, w) => sum + w, 0) - 1) < 1e-10);
    assert.ok(weights.filter((w) => w > 0).length <= 2);
  }
  for (const input of [0, -10, NaN])
    assert.deepEqual(mouthPoseWeights(input), {
      closed: 1,
      small: 0,
      medium: 0,
      round: 0,
    });
});
