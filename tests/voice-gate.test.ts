import { test } from "node:test";
import assert from "node:assert/strict";
import { VoiceGate } from "../apps/web/src/audio/voice-gate.ts";
import { LiveClient } from "../apps/web/src/audio/live-client.ts";
import type { AudioEngine } from "../apps/web/src/audio/engine.ts";

test("partner playback ignores quiet echo and brief loud noises", () => {
  const gate = new VoiceGate(1600);
  for (let i = 0; i < 100; i++)
    assert.equal(gate.feed(0.02, 100, true), undefined);
  for (let burst = 0; burst < 3; burst++) {
    for (let i = 0; i < 4; i++)
      assert.equal(gate.feed(0.08, 100, true), undefined);
    assert.equal(gate.feed(0.005, 100, true), undefined);
  }
  assert.equal(gate.speaking, false);
});

test("sustained speech can still interrupt and quiet speech keeps the turn active", () => {
  const gate = new VoiceGate(1600);
  for (let i = 0; i < 5; i++)
    assert.equal(gate.feed(0.05, 100, true), undefined);
  assert.equal(gate.feed(0.05, 100, true), "start");
  for (let i = 0; i < 20; i++) assert.equal(gate.feed(0.018, 100), undefined);
  assert.equal(gate.speaking, true);
  for (let i = 0; i < 15; i++) assert.equal(gate.feed(0, 100), undefined);
  assert.equal(gate.feed(0, 100), "end");
  assert.equal(gate.feed(0, 100), undefined);
});

test("playback echo tail is guarded, then normal soft speech starts promptly", () => {
  const gate = new VoiceGate(1600);
  assert.equal(gate.feed(0, 100, true), undefined);
  for (let i = 0; i < 3; i++) assert.equal(gate.feed(0.02, 100), undefined);
  assert.equal(gate.feed(0.018, 100), undefined);
  assert.equal(gate.feed(0.018, 100), "start");
});

test("playback does not teach the noise floor to ignore the next soft answer", () => {
  const gate = new VoiceGate(1600);
  for (let i = 0; i < 300; i++)
    assert.equal(gate.feed(0.02, 100, true), undefined);
  for (let i = 0; i < 3; i++) gate.feed(0, 100);
  assert.equal(gate.feed(0.018, 100), undefined);
  assert.equal(gate.feed(0.018, 100), "start");
});

test("Live client confirms interruption before stopping audio and preserves speech onset", () => {
  let stops = 0;
  const audio = {
    playing: true,
    stop() {
      stops++;
      this.playing = false;
    },
  };
  const packets: { type: string; data?: string }[] = [];
  const client = new LiveClient(
    audio as AudioEngine,
    () => {},
    () => {},
    (error) => assert.fail(error),
  );
  const harness = client as unknown as {
    frame: (pcm: Int16Array, rms: number) => void;
    send: (packet: { type: string; data?: string }) => void;
  };
  harness.send = (packet) => packets.push(packet);
  const frame = (value: number, rms: number) =>
    harness.frame(new Int16Array(1600).fill(value), rms);

  for (let i = 0; i < 20; i++) frame(0, 0.02);
  frame(0, 0.08);
  frame(0, 0.08);
  frame(0, 0);
  assert.equal(stops, 0);
  assert.equal(packets.length, 0);

  for (let i = 1; i <= 5; i++) frame(i, 0.05);
  assert.equal(stops, 0);
  frame(6, 0.05);
  assert.equal(stops, 1);
  assert.equal(packets[0].type, "start");
  const recorded = packets
    .filter((p) => p.type === "audio")
    .map((p) => Buffer.from(p.data!, "base64").readInt16LE(0));
  assert.deepEqual(recorded.slice(-6), [1, 2, 3, 4, 5, 6]);
  for (let i = 0; i < 16; i++) frame(0, 0);
  assert.equal(packets.filter((p) => p.type === "end").length, 1);
  assert.equal(stops, 1);

  const starts = packets.filter((p) => p.type === "start").length;
  frame(1, 0.018);
  frame(2, 0.018);
  assert.equal(packets.filter((p) => p.type === "start").length, starts + 1);
});
