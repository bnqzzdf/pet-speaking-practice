import { test } from "node:test";
import assert from "node:assert/strict";
import {
  defaultAvatarPreferences,
  parseAvatarPreferences,
} from "../apps/web/src/components/avatar-preferences.ts";
import {
  mouthGeometry,
  smoothSpeech,
  speechTarget,
} from "../apps/web/src/components/avatar-motion.ts";

test("avatar preferences recover from damaged storage and reject remote or executable images", () => {
  for (const raw of [null, "{", "[]", '{"version":2}'])
    assert.deepEqual(parseAvatarPreferences(raw), defaultAvatarPreferences());
  for (const image of [
    "https://example.com/image.png",
    "data:image/svg+xml;base64,PHN2Zz4=",
    "javascript:alert(1)",
  ]) {
    const parsed = parseAvatarPreferences(
      JSON.stringify({ version: 1, examiner: { kind: "custom", image } }),
    );
    assert.equal(parsed.examiner.kind, "teacher");
    assert.equal(parsed.examiner.image, undefined);
  }
});

test("independent role choices and retained custom images survive storage", () => {
  const original = {
    ...defaultAvatarPreferences(),
    motion: false,
    examiner: { kind: "cat", image: "data:image/png;base64,YQ==" },
    partner: { kind: "robot" },
  };
  assert.deepEqual(parseAvatarPreferences(JSON.stringify(original)), original);
});

test("speech gate ignores invalid or quiet levels without chatter", () => {
  for (const level of [0, -1, NaN, Infinity, 0.02]) {
    assert.equal(speechTarget(level, true), 0);
    assert.equal(speechTarget(level, false), 0);
  }
  assert.equal(speechTarget(0.04, false), 0);
  assert.ok(speechTarget(0.04, true) > 0);
  assert.equal(speechTarget(100, true), 1);
});

test("mouth opens smoothly, is bounded, and settles closed during silence", () => {
  let amount = 0;
  for (let elapsed = 0; elapsed < 200; elapsed += 16) {
    const next = smoothSpeech(amount, 1, 16);
    assert.ok(next > amount && next <= 1);
    assert.ok(mouthGeometry(next).height <= 11);
    amount = next;
  }
  assert.ok(amount > 0.9);
  for (let elapsed = 0; elapsed < 600; elapsed += 16)
    amount = smoothSpeech(amount, 0, 16);
  assert.equal(amount, 0);
  assert.equal(mouthGeometry(amount).height, 0);
});
