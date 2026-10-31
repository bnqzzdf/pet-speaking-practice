import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { WebSocket, WebSocketServer } from "ws";
import { DEFAULT_REALTIME } from "../packages/api-contracts/providers.ts";
import {
  qwenRealtimeUrl,
  QwenRealtimeProtocol,
  testQwenRealtime,
} from "../packages/ai-adapters/qwen-realtime.ts";
import { ProviderSettingsStore } from "../apps/local-server/provider-settings.ts";
import { Service } from "../apps/local-server/service.ts";
import { attachLive } from "../apps/local-server/live.ts";

test("Qwen converts workspace HTTP paths and rejects destinations that could leak credentials", () => {
  assert.equal(
    qwenRealtimeUrl(DEFAULT_REALTIME.endpoint, DEFAULT_REALTIME.model),
    "wss://llm-example.cn-beijing.maas.aliyuncs.com/api-ws/v1/realtime?model=qwen3.8-omni-flash-realtime",
  );
  for (const endpoint of [
    "http://127.0.0.1",
    "wss://evil.example/api-ws/v1/realtime",
    DEFAULT_REALTIME.endpoint + "?key=secret",
    DEFAULT_REALTIME.endpoint + "/chat/completions",
    DEFAULT_REALTIME.endpoint.replace("https://", "https://user:secret@"),
    DEFAULT_REALTIME.endpoint.replace(".com/", ".com.evil.example/"),
  ])
    assert.throws(
      () => qwenRealtimeUrl(endpoint, DEFAULT_REALTIME.model),
      /INVALID_QWEN_ENDPOINT/,
    );
});

test("Qwen credentials and live selection are independent of text and speech settings", () => {
  const store = new ProviderSettingsStore(".local", {}, false);
  store.update({
    enabled: true,
    adultOrSyntheticOnly: true,
    keys: { gemini: "gemini-secret" },
    realtime: { provider: "qwen" },
  });
  assert.throws(() => store.lock(false, true), /QWEN_KEY_REQUIRED/);
  store.update({ keys: { qwen: "qwen-secret" } });
  const locked = store.lock(false, true);
  assert.equal(locked.id, "gemini");
  assert.equal(locked.voice?.enabled, true);
  assert.equal(locked.voice?.live, false);
  assert.equal(locked.realtime?.model, DEFAULT_REALTIME.model);
  assert.equal(store.liveConfig(locked).key, "qwen-secret");
  assert.equal(store.voiceConfig(locked).key, "gemini-secret");
  assert.ok(!JSON.stringify([store.view(), locked]).includes("-secret"));
  store.update({ realtime: { model: "another-model" } });
  assert.equal(locked.realtime?.model, DEFAULT_REALTIME.model);
  store.update({ clearKeys: ["qwen"] });
  assert.throws(() => store.liveConfig(locked), /QWEN_KEY_REQUIRED/);
  const envStore = new ProviderSettingsStore(
    ".local",
    { DASHSCOPE_API_KEY: "env-qwen" },
    false,
  );
  assert.equal(envStore.view().keySource.qwen, "env");
  assert.throws(
    () => envStore.update({ clearKeys: ["qwen"] }),
    /ENV_KEY_CANNOT_BE_CLEARED/,
  );
});

test("Qwen waits for commit, suppresses cancelled frames, and attaches delayed ASR by item ID", () => {
  const sent: any[] = [];
  const protocol = new QwenRealtimeProtocol((p) => sent.push(p));
  protocol.start();
  protocol.audio("AAAA");
  protocol.end("first-turn", 6400);
  assert.equal(
    sent.some((p) => p.type === "response.create"),
    false,
  );
  protocol.receive({
    type: "input_audio_buffer.committed",
    item_id: "first-item",
  });
  assert.equal(sent.at(-1).type, "response.create");
  // Interrupt before response.created, then commit the next turn.
  protocol.start();
  protocol.end("second-turn", 6400);
  protocol.receive({
    type: "response.created",
    response: { id: "first-response" },
  });
  assert.equal(sent.at(-1).type, "response.cancel");
  protocol.receive({
    type: "input_audio_buffer.committed",
    item_id: "second-item",
  });
  assert.equal(sent.filter((p) => p.type === "response.create").length, 1);
  assert.equal(
    protocol.receive({
      type: "response.audio.delta",
      response_id: "first-response",
      delta: "AAAA",
    }),
    undefined,
  );
  protocol.receive({
    type: "response.done",
    response: { id: "first-response", status: "cancelled" },
  });
  assert.equal(sent.filter((p) => p.type === "response.create").length, 2);
  protocol.receive({
    type: "response.created",
    response: { id: "second-response" },
  });
  assert.equal(
    protocol.receive({
      type: "response.audio.delta",
      response_id: "first-response",
      delta: "AAAA",
    }),
    undefined,
  );
  assert.ok(
    protocol.receive({
      type: "response.audio.delta",
      response_id: "second-response",
      delta: "AAAA",
    }).serverContent.modelTurn,
  );
  protocol.receive({
    type: "response.done",
    response: { id: "second-response", status: "completed" },
  });
  for (const n of ["second", "first"]) {
    const packet = protocol.receive({
      type: "conversation.item.input_audio_transcription.completed",
      item_id: `${n}-item`,
      transcript: n,
    });
    assert.equal(packet.serverContent.inputTranscription.turnId, `${n}-turn`);
  }
  protocol.start();
  protocol.end("short-turn", 0);
  assert.notEqual(sent.at(-1).type, "input_audio_buffer.commit");
});

test("Qwen provider errors are sanitized and incomplete output never reports completion", () => {
  const protocol = new QwenRealtimeProtocol(() => {});
  assert.throws(
    () =>
      protocol.receive({
        type: "error",
        error: { message: "secret raw error" },
      }),
    /^Error: QWEN_PROVIDER_ERROR$/,
  );
  protocol.invite();
  protocol.receive({ type: "response.created", response: { id: "r" } });
  assert.throws(
    () =>
      protocol.receive({
        type: "response.done",
        response: { id: "r", status: "failed" },
      }),
    /QWEN_RESPONSE_INCOMPLETE/,
  );
});

async function eventually(check: () => boolean) {
  const until = Date.now() + 5000;
  while (!check()) {
    if (Date.now() > until) throw Error("condition timed out");
    await new Promise((r) => setTimeout(r, 10));
  }
}

test("Qwen gateway keeps recordings, late transcripts, interrupted output and resume context", async () => {
  const settings = new ProviderSettingsStore(".local", {}, false);
  settings.update({
    enabled: true,
    adultOrSyntheticOnly: true,
    keys: { gemini: "g-secret", qwen: "q-secret" },
    realtime: { provider: "qwen" },
  });
  const service = new Service(":memory:", settings),
    http = createServer();
  const provider = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  await once(provider, "listening");
  const providerPort = (provider.address() as { port: number }).port;
  const sent: any[] = [];
  let remote!: WebSocket;
  provider.on("connection", (ws) => {
    remote = ws;
    ws.on("message", (raw) => {
      const packet = JSON.parse(raw.toString());
      sent.push(packet);
      if (packet.type === "session.update")
        ws.send(JSON.stringify({ type: "session.updated" }));
    });
  });
  const gateway = attachLive(http, service, (key, config) => {
    assert.equal(key, "q-secret");
    assert.equal(config?.model, DEFAULT_REALTIME.model);
    return new WebSocket(`ws://127.0.0.1:${providerPort}`);
  });
  http.listen(0, "127.0.0.1");
  await once(http, "listening");
  const port = (http.address() as { port: number }).port;
  const created = service.create(
    "SET-00",
    "test-device",
    "single",
    3,
    "A",
    false,
    { providerMode: "api", adultDataConfirmed: true },
  );
  const id = created.state.id;
  const act = (type: string, payload: Record<string, unknown> = {}) => {
    const s = service.read(id);
    return service.event(id, {
      eventId: crypto.randomUUID(),
      deviceId: s.deviceId,
      epoch: s.epoch,
      revision: s.revision,
      type,
      payload,
    });
  };
  const s = service.read(id),
    p = service.pack(s).p3;
  const image = {
    cardId: p.id,
    hash: p.asset.sha256,
    displayRevision: s.displayRevision,
  };
  act("IMAGE_DECODED", image);
  act("IMAGE_CONFIRMED", image);
  act("PLAYBACK_COMPLETED", { utteranceId: service.read(id).utteranceId });
  act("LIVE_STARTED");
  const clients: WebSocket[] = [];
  async function open() {
    const client = new WebSocket(`ws://127.0.0.1:${port}/api/live`, {
      origin: "http://127.0.0.1:5173",
    });
    clients.push(client);
    const received: any[] = [];
    client.on("message", (raw) => received.push(JSON.parse(raw.toString())));
    await once(client, "open");
    client.send(
      JSON.stringify({
        type: "auth",
        sessionId: id,
        token: created.token,
        deviceId: s.deviceId,
        epoch: service.read(id).epoch,
      }),
    );
    await eventually(() => received.some((p) => p.type === "ready"));
    return { send: (p: object) => client.send(JSON.stringify(p)), received };
  }
  const upstream = (packet: object) => remote.send(JSON.stringify(packet));
  try {
    const { send, received } = await open();
    assert.equal(sent[0].session.turn_detection, null);
    assert.equal(sent[0].session.audio.output.voice, "Tina");
    send({ type: "start" });
    send({ type: "audio", data: Buffer.alloc(6400).toString("base64") });
    send({ type: "end" });
    await eventually(() =>
      sent.some((p) => p.type === "input_audio_buffer.commit"),
    );
    upstream({ type: "input_audio_buffer.committed", item_id: "input-1" });
    await eventually(() => sent.some((p) => p.type === "response.create"));
    upstream({ type: "response.created", response: { id: "r1" } });
    upstream({
      type: "response.audio_transcript.delta",
      response_id: "r1",
      delta: "The park sounds good.",
    });
    upstream({
      type: "response.audio.delta",
      response_id: "r1",
      delta: Buffer.alloc(4800).toString("base64"),
    });
    await eventually(() => received.some((p) => p.type === "audio"));
    const mid = received.find((p) => p.type === "audio").messageId;
    send({ type: "start" });
    send({ type: "audio", data: Buffer.alloc(6400).toString("base64") });
    await eventually(() => sent.some((p) => p.type === "response.cancel"));
    upstream({
      type: "response.done",
      response: { id: "r1", status: "cancelled" },
    });
    upstream({
      type: "conversation.item.input_audio_transcription.completed",
      item_id: "input-1",
      transcript: "I prefer the park.",
    });
    await eventually(
      () => service.read(id).turns[0].text === "I prefer the park.",
    );
    const transcript = service.db
      .prepare("SELECT provider FROM transcripts")
      .get() as { provider: string };
    assert.equal(transcript.provider, "qwen");
    send({ type: "control", action: "PAUSE" });
    await eventually(() => received.some((p) => p.type === "control-complete"));
    assert.equal(service.read(id).phase, "PAUSED");
    assert.equal(service.read(id).turns.length, 2);
    assert.equal(service.conversations.get(id, mid)?.status, "interrupted");
    assert.equal(
      service.conversations.audio(id, mid).subarray(0, 4).toString(),
      "RIFF",
    );
    assert.ok(!JSON.stringify(received).includes("q-secret"));
    act("RESUME");
    const next = await open();
    assert.match(
      sent.filter((p) => p.type === "session.update").at(-1).session
        .instructions,
      /I prefer the park/,
    );
    next.send({ type: "control", action: "DISCUSSION_END_REQUESTED" });
    await eventually(() =>
      next.received.some((p) => p.type === "control-complete"),
    );
    assert.equal(service.read(id).phase, "PART_END_CONFIRM");
  } finally {
    clients.forEach((c) => c.terminate());
    for (const c of gateway.clients) c.terminate();
    for (const c of provider.clients) c.terminate();
    await new Promise((r) => setTimeout(r, 20));
    gateway.close();
    await new Promise<void>((r) => http.close(() => r()));
    await new Promise<void>((r) => provider.close(() => r()));
    service.db.close();
  }
});

test("Qwen connection test requires configured session and complete audio, returning only WAV", async () => {
  const provider = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  await once(provider, "listening");
  const port = (provider.address() as { port: number }).port;
  provider.on("connection", (ws) => {
    let hasInput = false;
    ws.on("message", (raw) => {
      const p = JSON.parse(raw.toString());
      if (p.type === "conversation.item.create" && p.item?.content?.[0]?.text)
        hasInput = true;
      if (p.type === "session.update")
        ws.send(JSON.stringify({ type: "session.updated" }));
      if (p.type === "response.create") {
        if (!hasInput) {
          ws.send(
            JSON.stringify({
              type: "error",
              error: {
                message:
                  "Cannot create response without input, history, or instructions",
              },
            }),
          );
          return;
        }
        for (const data of [
          { type: "response.created", response: { id: "test-r" } },
          {
            type: "response.audio.delta",
            response_id: "test-r",
            delta: Buffer.alloc(4800).toString("base64"),
          },
          {
            type: "response.done",
            response: { id: "test-r", status: "completed" },
          },
        ])
          ws.send(JSON.stringify(data));
      }
    });
  });
  try {
    const result = await testQwenRealtime(
      "unused-secret",
      DEFAULT_REALTIME,
      () => new WebSocket(`ws://127.0.0.1:${port}`),
    );
    assert.equal(result.ok, true);
    assert.equal(result.mime, "audio/wav");
    assert.equal(
      Buffer.from(result.audio, "base64").subarray(0, 4).toString(),
      "RIFF",
    );
    assert.ok(!JSON.stringify(result).includes("secret"));
  } finally {
    for (const c of provider.clients) c.terminate();
    await new Promise<void>((r) => provider.close(() => r()));
  }
});
