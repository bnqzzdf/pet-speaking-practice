import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { spawnSync } from "node:child_process";
import ffmpeg from "@ffmpeg-installer/ffmpeg";
import { mkdtempSync, existsSync, unlinkSync, rmdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WebSocket, WebSocketServer } from "ws";
import {
  transcribeGemini,
  synthesizeGemini,
  pcmWav,
} from "../packages/ai-adapters/gemini-audio.ts";
import { ProviderSettingsStore } from "../apps/local-server/provider-settings.ts";
import { Service } from "../apps/local-server/service.ts";
import { attachLive } from "../apps/local-server/live.ts";
import { VoiceGate } from "../apps/web/src/audio/voice-gate.ts";
import type { Session, Event } from "../packages/exam-core/index.ts";

const json = (content: unknown[], status = "completed") =>
  new Response(
    JSON.stringify({ status, steps: [{ type: "model_output", content }] }),
  );
const wav = pcmWav(Buffer.alloc(16000 * 2), 16000);
const audio = () =>
  json([
    { type: "audio", data: wav.toString("base64"), mime_type: "audio/wav" },
  ]);
const text = () =>
  json([{ type: "text", text: "Um, I think the park is better." }]);
function settings() {
  const p = new ProviderSettingsStore(".local", {}, false);
  p.update({
    enabled: true,
    adultOrSyntheticOnly: true,
    keys: { gemini: "synthetic-gemini-key" },
  });
  return p;
}
function event(
  s: Session,
  type: string,
  payload: Record<string, unknown> = {},
): Event {
  return {
    eventId: crypto.randomUUID(),
    deviceId: s.deviceId,
    epoch: s.epoch,
    revision: s.revision,
    type,
    payload,
  };
}
function start(service: Service, part = 1) {
  return service.create("SET-00", "test-device", "single", part, "A", false, {
    providerMode: "api",
    adultDataConfirmed: true,
  });
}
function liveSession(service: Service) {
  const created = start(service, 3),
    id = created.state.id;
  const act = (type: string, payload: Record<string, unknown> = {}) =>
    service.event(id, event(service.read(id), type, payload));
  const s = service.read(id),
    p = service.pack(s).p3,
    gate = {
      cardId: p.id,
      hash: p.asset.sha256,
      displayRevision: s.displayRevision,
    };
  act("IMAGE_DECODED", gate);
  act("IMAGE_CONFIRMED", gate);
  act("PLAYBACK_COMPLETED", { utteranceId: service.read(id).utteranceId });
  act("LIVE_STARTED");
  return { ...created, state: service.read(id), act };
}
async function eventually(check: () => boolean) {
  const until = Date.now() + 4000;
  while (!check()) {
    if (Date.now() > until) throw Error("condition timed out");
    await new Promise((r) => setTimeout(r, 10));
  }
}

test("Gemini-only defaults lock ASR, speech and Live without an OpenAI key", () => {
  const p = settings(),
    locked = p.lock(false, true);
  assert.equal(locked.id, "gemini");
  assert.equal(locked.transcriptionProvider, "gemini");
  assert.equal(locked.transcriptionModel, "gemini-3.5-transcribe");
  assert.equal(p.view().hasKey.openai, false);
  assert.equal(p.view().transcription.hasKey, true);
  assert.equal(locked.voice?.live, true);
  assert.ok(!JSON.stringify(locked).includes("synthetic-gemini-key"));
  p.update({
    voice: { liveModel: "changed" },
    transcription: { model: "changed" },
  });
  assert.equal(locked.voice?.liveModel, "gemini-3.8-live");
});

test("Gemini audio adapters use REST steps, verbatim ASR and exact-text TTS", async () => {
  const recognized = await transcribeGemini(
    "secret",
    "asr",
    wav,
    "audio/wav",
    async (url, init) => {
      assert.equal(
        url,
        "https://generativelanguage.googleapis.com/v1beta/interactions",
      );
      assert.equal(new Headers(init?.headers).get("x-goog-api-key"), "secret");
      const b = JSON.parse(String(init?.body));
      assert.equal(b.store, false);
      assert.deepEqual(b.generation_config.transcription_config, {
        mode: { type: "verbatim" },
        language_codes: ["en-GB"],
      });
      assert.equal(b.input[0].mime_type, "audio/wav");
      assert.equal(b.input[0].data, wav.toString("base64"));
      return text();
    },
  );
  assert.equal(recognized, "Um, I think the park is better.");
  const spoken = await synthesizeGemini(
    "secret",
    "tts",
    "Kore",
    "A fixed question?",
    async (_url, init) => {
      const b = JSON.parse(String(init?.body));
      assert.equal(b.input[0].content[0].text, "A fixed question?");
      assert.deepEqual(b.generation_config.speech_config, [{ voice: "Kore" }]);
      return audio();
    },
  );
  assert.deepEqual(spoken, wav);
});

test("invalid, oversized, empty and incomplete Gemini audio never become successful output", async () => {
  let calls = 0;
  const fetcher = async () => {
    calls++;
    return text();
  };
  await assert.rejects(
    transcribeGemini("k", "m", Buffer.alloc(14_000_001), "audio/wav", fetcher),
    /SIZE_LIMIT/,
  );
  await assert.rejects(
    transcribeGemini("k", "m", wav, "text/plain", fetcher),
    /FORMAT_UNSUPPORTED/,
  );
  assert.equal(calls, 0);
  await assert.rejects(
    transcribeGemini("k", "m", wav, "audio/wav", async () => json([])),
    /TRANSCRIPT_EMPTY/,
  );
  await assert.rejects(
    transcribeGemini("k", "m", wav, "audio/wav", async () =>
      json([], "in_progress"),
    ),
    /INCOMPLETE/,
  );
  await assert.rejects(
    synthesizeGemini("k", "m", "Kore", "hello", async () =>
      json([{ type: "audio", data: "bm90LXdhdg==" }]),
    ),
    /AUDIO_INVALID/,
  );
});

test("MP4 recorder audio is decoded to WAV before Gemini upload, never merely relabelled", async () => {
  const converted = spawnSync(
    ffmpeg.path,
    [
      "-v",
      "error",
      "-i",
      "pipe:0",
      "-c:a",
      "aac",
      "-f",
      "mp4",
      "-movflags",
      "frag_keyframe+empty_moov",
      "pipe:1",
    ],
    { input: wav, windowsHide: true, timeout: 10000 },
  );
  assert.equal(converted.status, 0);
  assert.equal(converted.stdout.subarray(4, 8).toString(), "ftyp");
  await transcribeGemini(
    "k",
    "m",
    converted.stdout,
    "audio/mp4",
    async (_url, init) => {
      const b = JSON.parse(String(init?.body));
      assert.equal(b.input[0].mime_type, "audio/wav");
      assert.equal(
        Buffer.from(b.input[0].data, "base64").subarray(0, 4).toString(),
        "RIFF",
      );
      return text();
    },
  );
});

test("speech cache deduplicates calls, keeps exact question logs, and text confirmation is not playback", async () => {
  let calls = 0;
  const svc = new Service(":memory:", settings(), async () => {
    calls++;
    return audio();
  });
  try {
    const x = start(svc),
      s = svc.read(x.state.id),
      m = svc.conversations.list(s.id)[0];
    assert.equal(m.text, svc.pack(s).p1[0].text);
    assert.equal(m.status, "prepared");
    const [a, b] = await Promise.all([
      svc.conversations.speech(s, m.text, "examiner"),
      svc.conversations.speech(s, m.text, "examiner"),
    ]);
    assert.equal(calls, 1);
    assert.equal(a.id, b.id);
    await svc.conversations.speech(s, m.text, "examiner");
    assert.equal(calls, 1);
    svc.event(
      s.id,
      event(s, "TEXT_ACKNOWLEDGED", { utteranceId: s.utteranceId }),
    );
    assert.equal(
      svc.conversations.get(s.id, m.id)?.status,
      "text-acknowledged",
    );
    assert.equal(svc.read(s.id).phase, "AWAITING_ANSWER");
  } finally {
    svc.db.close();
  }
});

test("live audio is atomic, replayable, idempotent and independently transcribed with Gemini", async () => {
  const svc = new Service(":memory:", settings(), async () => text());
  try {
    const { state: s } = liveSession(svc),
      t = svc.startLiveTurn(s.id, s.deviceId, s.epoch);
    svc.saveLiveChunk(t.recordingId, 0, Buffer.alloc(16000));
    svc.saveLiveChunk(t.recordingId, 1, Buffer.alloc(16000));
    svc.liveTranscript(s.id, t.turnId, "provisional words");
    svc.finishLiveTurn(s.id, t.turnId, t.recordingId);
    svc.finishLiveTurn(s.id, t.turnId, t.recordingId);
    assert.equal(svc.read(s.id).turns.length, 1);
    assert.equal(svc.recording(t.recordingId).mime, "audio/wav");
    assert.equal(svc.recording(t.recordingId).duration, 1000);
    const data = svc.db
      .prepare("SELECT data FROM chunks WHERE recording=?")
      .get(t.recordingId) as { data: Uint8Array };
    assert.deepEqual(Buffer.from(data.data), wav);
    await svc.runJobs();
    assert.equal(
      svc.conversations.get(s.id, t.turnId)?.transcription,
      "verified",
    );
    svc.liveTranscript(
      s.id,
      t.turnId,
      "late provisional text must not overwrite verification",
    );
    assert.equal(
      svc.read(s.id).turns[0].text,
      "Um, I think the park is better.",
    );
    const row = svc.db
      .prepare("SELECT provider,source,mode FROM transcripts")
      .get();
    assert.deepEqual(
      { ...row },
      { provider: "gemini", source: "file", mode: "verbatim" },
    );
  } finally {
    svc.db.close();
  }
});

test("late speech generation cannot cache after key revocation", async () => {
  let release!: (r: Response) => void;
  const p = settings(),
    svc = new Service(
      ":memory:",
      p,
      async () => new Promise((r) => (release = r)),
    );
  try {
    const { state } = start(svc),
      s = svc.read(state.id),
      pending = svc.conversations.speech(s, "hello", "examiner");
    p.update({ enabled: false });
    release(audio());
    await assert.rejects(pending, /CONFIGURATION_CHANGED/);
    assert.equal(
      (
        svc.db.prepare("SELECT count(*) n FROM speech_assets").get() as {
          n: number;
        }
      ).n,
      0,
    );
  } finally {
    svc.db.close();
  }
});

test("late Live transcript verification cannot recreate a deleted session", async () => {
  let release!: (r: Response) => void;
  const svc = new Service(
    ":memory:",
    settings(),
    async () => new Promise((r) => (release = r)),
  );
  try {
    const { state: s } = liveSession(svc),
      t = svc.startLiveTurn(s.id, s.deviceId, s.epoch);
    svc.saveLiveChunk(t.recordingId, 0, Buffer.alloc(16000));
    svc.finishLiveTurn(s.id, t.turnId, t.recordingId);
    const running = svc.runJobs();
    svc.delete(s.id);
    release(text());
    await running;
    assert.equal(svc.conversations.list(s.id).length, 0);
    assert.equal(
      (
        svc.db.prepare("SELECT count(*) n FROM transcripts").get() as {
          n: number;
        }
      ).n,
      0,
    );
  } finally {
    svc.db.close();
  }
});

test("restart preserves received Live PCM as an interrupted recording and pauses the session", () => {
  const directory = mkdtempSync(join(tmpdir(), "pet-live-recovery-")),
    path = join(directory, "test.sqlite");
  let svc = new Service(path, settings(), async () => text());
  try {
    const { state: s } = liveSession(svc),
      t = svc.startLiveTurn(s.id, s.deviceId, s.epoch);
    svc.saveLiveChunk(t.recordingId, 0, Buffer.alloc(6400));
    svc.db.close();
    svc = new Service(path, settings(), async () => text());
    assert.equal(svc.read(s.id).phase, "PAUSED");
    assert.equal(svc.recording(t.recordingId).finalized, 1);
    assert.equal(svc.read(s.id).turns[0].excluded, true);
    assert.equal(svc.conversations.get(s.id, t.turnId)?.status, "interrupted");
  } finally {
    svc.db.close();
    for (const file of [path, `${path}-wal`, `${path}-shm`])
      if (existsSync(file)) unlinkSync(file);
    rmdirSync(directory);
  }
});

test("VAD waits for real speech, tolerates short pauses, and ends a turn once", () => {
  const gate = new VoiceGate(1600);
  for (let i = 0; i < 100; i++) assert.equal(gate.feed(0, 100), undefined);
  assert.equal(gate.feed(0.1, 100), undefined);
  assert.equal(gate.feed(0.1, 100), "start");
  for (let i = 0; i < 15; i++) assert.equal(gate.feed(0, 100), undefined);
  assert.equal(gate.feed(0.1, 100), undefined);
  for (let i = 0; i < 15; i++) assert.equal(gate.feed(0, 100), undefined);
  assert.equal(gate.feed(0, 100), "end");
  assert.equal(gate.feed(0, 100), undefined);
});

test("Live gateway streams every audio part, separates turns, records interruption and saves before pause", async () => {
  const svc = new Service(":memory:", settings(), async () => text()),
    http = createServer(),
    provider = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  await once(provider, "listening");
  const providerPort = (provider.address() as { port: number }).port;
  let remote!: WebSocket;
  const upstreamPackets: any[] = [];
  provider.on("connection", (ws) => {
    remote = ws;
    ws.on("message", (raw) => {
      const m = JSON.parse(raw.toString());
      upstreamPackets.push(m);
      if (m.setup) ws.send(JSON.stringify({ setupComplete: {} }));
    });
  });
  const gateway = attachLive(http, svc, (key) => {
    assert.equal(key, "synthetic-gemini-key");
    return new WebSocket(`ws://127.0.0.1:${providerPort}`);
  });
  http.listen(0, "127.0.0.1");
  await once(http, "listening");
  const port = (http.address() as { port: number }).port;
  const client = new WebSocket(`ws://127.0.0.1:${port}/api/live`, {
      origin: "http://127.0.0.1:5173",
    }),
    messages: any[] = [];
  client.on("message", (raw) => messages.push(JSON.parse(raw.toString())));
  const send = (m: object) => client.send(JSON.stringify(m)),
    fromProvider = (m: object) =>
      remote.send(JSON.stringify({ serverContent: m }));
  try {
    const { state: s, token } = liveSession(svc);
    await once(client, "open");
    send({
      type: "auth",
      sessionId: s.id,
      token,
      deviceId: s.deviceId,
      epoch: s.epoch,
    });
    await eventually(() => messages.some((m) => m.type === "ready"));
    assert.equal(
      upstreamPackets[0].setup.realtimeInputConfig.automaticActivityDetection
        .disabled,
      true,
    );
    for (const phrase of ["First thought.", "Second thought."]) {
      send({ type: "start" });
      send({ type: "audio", data: Buffer.alloc(6400).toString("base64") });
      send({ type: "end" });
      await eventually(
        () =>
          svc.read(s.id).turns.length === (phrase.startsWith("First") ? 1 : 2),
      );
      fromProvider({ inputTranscription: { text: phrase } });
      fromProvider({ turnComplete: true });
      await eventually(() => svc.read(s.id).turns.at(-1)?.text === phrase);
    }
    fromProvider({
      outputTranscription: { text: "I agree. What about the other option?" },
      modelTurn: {
        parts: [
          {
            inlineData: {
              mimeType: "audio/pcm;rate=24000",
              data: Buffer.alloc(4800).toString("base64"),
            },
          },
          {
            inlineData: {
              mimeType: "audio/pcm;rate=24000",
              data: Buffer.alloc(4800).toString("base64"),
            },
          },
        ],
      },
    });
    await eventually(
      () => messages.filter((m) => m.type === "audio").length === 2,
    );
    const mid = messages.find((m) => m.type === "audio").messageId;
    send({ type: "playback", messageId: mid, status: "started", playedMs: 0 });
    send({ type: "start" });
    send({ type: "audio", data: Buffer.alloc(6400).toString("base64") });
    await eventually(
      () => svc.conversations.get(s.id, mid)?.status === "interrupted",
    );
    send({
      type: "playback",
      messageId: mid,
      status: "completed",
      playedMs: 100,
    });
    send({ type: "control", action: "PAUSE" });
    await eventually(() => messages.some((m) => m.type === "control-complete"));
    assert.equal(svc.read(s.id).phase, "PAUSED");
    assert.equal(svc.read(s.id).turns.length, 3);
    assert.equal(svc.read(s.id).turns[2].excluded, true);
    assert.equal(svc.conversations.get(s.id, mid)?.status, "interrupted");
    assert.equal(
      svc.conversations.audio(s.id, mid).subarray(0, 4).toString(),
      "RIFF",
    );
    assert.ok(!JSON.stringify(messages).includes("synthetic-gemini-key"));
    assert.equal(
      upstreamPackets.some((p) => p.realtimeInput?.audioStreamEnd),
      false,
    );
  } finally {
    client.terminate();
    for (const ws of gateway.clients) ws.terminate();
    for (const ws of provider.clients) ws.terminate();
    await new Promise<void>((r) => setTimeout(r, 20));
    gateway.close();
    await new Promise<void>((r) => http.close(() => r()));
    await new Promise<void>((r) => provider.close(() => r()));
    svc.db.close();
  }
});
