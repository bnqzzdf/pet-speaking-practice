import { test } from "node:test";
import assert from "node:assert/strict";
import { z } from "zod";
import {
  requestJson,
  listProviderModels,
  ProviderError,
  generateFeedback,
  transcribeAudio,
  type Fetcher,
} from "../packages/ai-adapters/providers.ts";
import { ProviderSettingsStore } from "../apps/local-server/provider-settings.ts";
import { Service } from "../apps/local-server/service.ts";
import type { Event, Session } from "../packages/exam-core/index.ts";

const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), {
    status,
    headers: { "Content-Type": "application/json" },
  });
const output = {
  schema_version: 1,
  role: "candidate_b",
  reply_text: "That sounds interesting. Which option would you prefer?",
  used_option_ids: [],
  move: "respond_and_invite",
  evidence_turn_ids: [],
  needs_clarification: false,
};
function settings() {
  const p = new ProviderSettingsStore(".local", {}, false);
  p.update({
    selectedProvider: "openai",
    enabled: true,
    adultOrSyntheticOnly: true,
    keys: { openai: "test-secret", deepseek: "other-secret" },
    transcription: {
      enabled: true,
      provider: "openai",
      model: "gpt-transcribe",
    },
  });
  return p;
}
const ev = (
  s: Session,
  type: string,
  payload: Record<string, unknown> = {},
): Event => ({
  eventId: crypto.randomUUID(),
  deviceId: s.deviceId,
  revision: s.revision,
  epoch: s.epoch,
  type,
  payload,
});
function pending(service: Service) {
  const x = service.create("SET-00", "d", "single", 3, "A", true, {
    providerMode: "api",
  });
  let s = service.read(x.state.id);
  const card = service.pack(s).p3;
  service.event(
    s.id,
    ev(s, "IMAGE_DECODED", {
      cardId: card.id,
      hash: card.asset.sha256,
      displayRevision: s.displayRevision,
    }),
  );
  s = service.read(s.id);
  service.event(
    s.id,
    ev(s, "IMAGE_CONFIRMED", {
      cardId: card.id,
      hash: card.asset.sha256,
      displayRevision: s.displayRevision,
    }),
  );
  s = service.read(s.id);
  service.event(
    s.id,
    ev(s, "PLAYBACK_COMPLETED", { utteranceId: s.utteranceId }),
  );
  s = service.read(s.id);
  service.event(s.id, ev(s, "ANSWER_STARTED", { turnId: s.turnId }));
  s = service.read(s.id);
  const r = service.startRecording(
    s.id,
    "d",
    s.epoch,
    "text/x-synthetic",
    true,
  );
  const data = Buffer.from("I like this option.");
  service.chunk(r.recordingId, 0, data, awaitDigest(data));
  service.finalize(r.recordingId, 1, 1000);
  service.submit(
    s.id,
    ev(s, "ANSWER_SUBMITTED", {
      turnId: s.turnId,
      questionId: card.id,
      recordingIds: [r.recordingId],
      text: "I like this option.",
    }),
  );
  return service.read(s.id);
}
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, unlinkSync, rmdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const awaitDigest = (data: Buffer) =>
  createHash("sha256").update(data).digest("hex");

test("structured response diagnostics identify invalid fields without recording learner text or keys", async () => {
  const secret = "private-learner-text";
  await assert.rejects(
    requestJson(
      { id: "openai", model: "fixture", key: "private-api-key" },
      "fixture",
      {},
      z.object({ answers: z.array(z.object({ quote: z.number() })) }),
      async () =>
        json({
          status: "completed",
          output: [
            {
              content: [
                {
                  type: "output_text",
                  text: JSON.stringify({ answers: [{ quote: secret }] }),
                },
              ],
            },
          ],
        }),
    ),
    (error: unknown) => {
      assert.ok(error instanceof ProviderError);
      assert.equal(error.code, "PROVIDER_INVALID_OUTPUT");
      assert.equal(error.diagnostics?.stage, "schema");
      assert.equal(error.diagnostics?.issues, "answers.0.quote:invalid_type");
      assert.ok(!JSON.stringify(error.diagnostics).includes(secret));
      assert.ok(!JSON.stringify(error.diagnostics).includes("private-api-key"));
      return true;
    },
  );
});

test("Gemini diagnostics distinguish output limits, prompt blocking, and HTTP rate limits", async () => {
  const config = { id: "gemini", model: "fixture", key: "secret" } as const;
  const schema = z.object({ ok: z.boolean() });
  const base = {
    stage: "gemini-generation",
    model: "fixture",
    thinkingLevel: "default",
    maxOutputTokens: 5000,
  };
  const cases = [
    {
      response: json({
        candidates: [
          { finishReason: "MAX_TOKENS", finishMessage: "private text" },
        ],
        usageMetadata: { thoughtsTokenCount: 5000, promptTokenCount: 8000 },
      }),
      code: "PROVIDER_REFUSED_OR_INCOMPLETE",
      retryable: false,
      diagnostics: {
        ...base,
        candidateCount: 1,
        finishReason: "MAX_TOKENS",
        thoughtsTokenCount: 5000,
        promptTokenCount: 8000,
      },
    },
    {
      response: json({
        promptFeedback: {
          blockReason: "SAFETY",
          blockReasonMessage: "private text",
        },
        usageMetadata: { promptTokenCount: "private text" },
      }),
      code: "PROVIDER_REFUSED_OR_INCOMPLETE",
      retryable: false,
      diagnostics: {
        ...base,
        candidateCount: 0,
        finishReason: "MISSING",
        promptBlockReason: "SAFETY",
      },
    },
    {
      response: json({ error: { message: "private text" } }, 429),
      code: "PROVIDER_RATE_LIMIT",
      retryable: true,
      diagnostics: { stage: "provider-http", upstreamStatus: 429 },
    },
  ];
  for (const { response, code, retryable, diagnostics } of cases) {
    await assert.rejects(
      requestJson(config, "fixture", {}, schema, async () => response, 1000, {
        maxOutputTokens: 5000,
      }),
      (error: unknown) => {
        assert.ok(error instanceof ProviderError);
        assert.equal(error.code, code);
        assert.equal(error.retryable, retryable);
        assert.deepEqual(error.diagnostics, diagnostics);
        return true;
      },
    );
  }
});

test("three providers use distinct official endpoints and enforce completion contracts", async () => {
  const schema = z.object({ ok: z.literal(true) }).strict();
  for (const id of ["openai", "deepseek", "gemini"] as const) {
    let called = "",
      body: any,
      headers: Headers | undefined;
    const fetcher: Fetcher = async (url, init) => {
      called = String(url);
      body = JSON.parse(String(init?.body));
      headers = new Headers(init?.headers);
      return json(
        id === "openai"
          ? {
              status: "completed",
              output: [
                {
                  type: "message",
                  content: [{ type: "output_text", text: '{"ok":true}' }],
                },
              ],
            }
          : id === "deepseek"
            ? {
                choices: [
                  {
                    finish_reason: "stop",
                    message: { content: '{"ok":true}' },
                  },
                ],
              }
            : {
                candidates: [
                  {
                    finishReason: "STOP",
                    content: { parts: [{ text: '{"ok":true}' }] },
                  },
                ],
              },
      );
    };
    assert.deepEqual(
      await requestJson(
        { id, model: "example-model", key: "secret" },
        "Check JSON",
        {},
        schema,
        fetcher,
      ),
      { ok: true },
    );
    assert.ok(!called.includes("secret"));
    if (id === "openai") {
      assert.equal(called, "https://api.openai.com/v1/responses");
      assert.equal(body.store, false);
      assert.equal(body.text.format.strict, true);
      assert.equal(headers!.get("authorization"), "Bearer secret");
    }
    if (id === "deepseek") {
      assert.equal(called, "https://api.deepseek.com/chat/completions");
      assert.equal(body.response_format.type, "json_object");
    }
    if (id === "gemini") {
      assert.match(called, /v1beta\/models\/example-model:generateContent$/);
      assert.equal(headers!.get("x-goog-api-key"), "secret");
      assert.equal(
        body.generationConfig.responseFormat.text.mimeType,
        "APPLICATION_JSON",
      );
      assert.deepEqual(
        body.generationConfig.responseFormat.text.schema.required,
        ["ok"],
      );
    }
  }
  await assert.rejects(
    requestJson(
      { id: "deepseek", model: "m", key: "secret" },
      "JSON",
      {},
      schema,
      async () =>
        json({
          choices: [
            { finish_reason: "length", message: { content: '{"ok":true}' } },
          ],
        }),
    ),
    /PROVIDER_INCOMPLETE/,
  );
  await assert.rejects(
    requestJson(
      { id: "openai", model: "m", key: "secret" },
      "JSON",
      {},
      schema,
      async () => json({ error: { message: "secret" } }, 401),
    ),
    /PROVIDER_AUTH_FAILED/,
  );
});
test("settings never expose keys, blank preserves, env cannot be falsely cleared, adult and Gemini gates", () => {
  const p = settings();
  assert.ok(!JSON.stringify(p.view()).includes("test-secret"));
  assert.equal(p.view().keySource.openai, "memory");
  p.update({ keys: { openai: "  " } });
  assert.equal(p.view().hasKey.openai, true);
  assert.equal(p.lock(false).dataScope, "adult");
  p.update({ selectedProvider: "gemini", keys: { gemini: "g" } });
  assert.equal(p.lock(true).id, "gemini");
  p.update({ selectedProvider: "deepseek", clearKeys: ["openai"] });
  assert.throws(() => p.lock(false), /TRANSCRIPTION_REQUIRED/);
  assert.equal(p.lock(true).id, "deepseek");
  const env = new ProviderSettingsStore(
    ".local",
    { OPENAI_API_KEY: "env-secret" },
    false,
  );
  assert.equal(env.view().keySource.openai, "env");
  assert.throws(
    () => env.update({ clearKeys: ["openai"] }),
    /ENV_KEY_CANNOT_BE_CLEARED/,
  );
  assert.ok(env.view().hasKey.openai);
});
test("API P3 late response after pause or deletion cannot change state or resurrect data", async () => {
  for (const action of ["pause", "delete"]) {
    let release!: (r: Response) => void;
    const p = settings();
    const svc = new Service(
      ":memory:",
      p,
      async () => new Promise((r) => (release = r)),
    );
    const s = pending(svc);
    const running = svc.runJobs();
    await Promise.resolve();
    if (action === "pause") svc.event(s.id, ev(s, "PAUSE"));
    else svc.delete(s.id);
    release(
      json({
        status: "completed",
        output: [
          {
            type: "message",
            content: [{ type: "output_text", text: JSON.stringify(output) }],
          },
        ],
      }),
    );
    await running;
    if (action === "pause") assert.equal(svc.read(s.id).phase, "PAUSED");
    else assert.throws(() => svc.read(s.id), /SESSION_UNAVAILABLE/);
    svc.db.close();
  }
});
test("P3 failures retain current turn; explicit retry is bounded and config revoke blocks later calls", async () => {
  let calls = 0;
  const p = settings(),
    svc = new Service(":memory:", p, async () => {
      calls++;
      return json({}, 503);
    });
  const s = pending(svc);
  await svc.runJobs();
  assert.equal(svc.read(s.id).phase, "PARTNER_PENDING");
  assert.equal(svc.partnerJob(s.id, s.epoch)?.retryable, true);
  svc.retryPartner(s.id, "d");
  await svc.runJobs();
  assert.equal(calls, 2);
  assert.equal(svc.partnerJob(s.id, s.epoch)?.retryable, false);
  assert.throws(() => svc.retryPartner(s.id, "d"));
  svc.db.close();
  const blocked = new Service(":memory:", p, async () => {
    calls++;
    return json({
      status: "completed",
      output: [
        { content: [{ type: "output_text", text: JSON.stringify(output) }] },
      ],
    });
  });
  const b = pending(blocked);
  p.update({ enabled: false });
  await blocked.runJobs();
  assert.equal(calls, 2);
  assert.equal(blocked.read(b.id).phase, "PARTNER_PENDING");
  assert.equal(blocked.partnerJob(b.id, b.epoch)?.attempt, 0);
  p.update({ enabled: true });
  blocked.retryPartner(b.id, "d");
  await blocked.runJobs();
  assert.equal(calls, 3);
  assert.equal(blocked.read(b.id).phase, "PARTNER_PLAYING");
  blocked.db.close();
});
test("transcription uses separate multipart endpoint and never fills failures with placeholder text", async () => {
  let form: FormData | undefined;
  const text = await transcribeAudio(
    "secret",
    "gpt-transcribe",
    new Uint8Array([1, 2]),
    "audio/webm",
    async (url, init) => {
      assert.equal(url, "https://api.openai.com/v1/audio/transcriptions");
      form = init!.body as FormData;
      return json({ text: "I went to school." });
    },
  );
  assert.equal(text, "I went to school.");
  assert.equal(form!.get("model"), "gpt-transcribe");
  assert.ok(form!.get("file") instanceof Blob);
  await assert.rejects(
    transcribeAudio(
      "secret",
      "m",
      new Uint8Array([1]),
      "audio/webm",
      async () => json({ text: "" }),
    ),
    /TRANSCRIPT_EMPTY/,
  );
});
test("feedback rejects synthetic, excluded and fabricated quotations", async () => {
  const config = { id: "openai" as const, model: "m", key: "s" };
  let calls = 0;
  const fetcher: Fetcher = async () => {
    calls++;
    return json({
      status: "completed",
      output: [
        {
          content: [
            {
              type: "output_text",
              text: JSON.stringify({
                strengths: [
                  {
                    turnId: "t",
                    quote: "invented",
                    observation: "Unsupported",
                  },
                ],
                improvements: [],
                nextPracticeTarget: "Practise",
              }),
            },
          ],
        },
      ],
    });
  };
  await assert.rejects(
    generateFeedback(
      config,
      [{ id: "t", text: "hello", synthetic: true, excluded: false }],
      fetcher,
    ),
    /NO_REAL_TRANSCRIPT_EVIDENCE/,
  );
  assert.equal(calls, 0);
  await assert.rejects(
    generateFeedback(
      config,
      [{ id: "t", text: "hello", synthetic: false, excluded: false }],
      fetcher,
    ),
    /UNSUPPORTED_EVIDENCE/,
  );
});
test("feedback cannot return an unsupported target when all quoted observations are empty", async () => {
  const config = { id: "openai" as const, model: "m", key: "synthetic-secret" };
  await assert.rejects(
    generateFeedback(
      config,
      [
        {
          id: "t",
          text: "I enjoy reading.",
          synthetic: false,
          excluded: false,
        },
      ],
      async () =>
        json({
          status: "completed",
          output: [
            {
              content: [
                {
                  type: "output_text",
                  text: JSON.stringify({
                    strengths: [],
                    improvements: [],
                    nextPracticeTarget:
                      "Invented advice without cited observations",
                  }),
                },
              ],
            },
          ],
        }),
    ),
    /UNSUPPORTED_EVIDENCE/,
  );
});
test("transcription response after pause or deletion is discarded, preserving saved audio without fake words", async () => {
  for (const action of ["pause", "delete"]) {
    let release!: (r: Response) => void;
    const p = settings(),
      svc = new Service(
        ":memory:",
        p,
        async () => new Promise((r) => (release = r)),
      );
    const created = svc.create("SET-00", "d", "single", 1, "A", false, {
      providerMode: "api",
    });
    let s = svc.read(created.state.id);
    svc.event(
      s.id,
      ev(s, "PLAYBACK_COMPLETED", { utteranceId: s.utteranceId }),
    );
    s = svc.read(s.id);
    svc.event(s.id, ev(s, "ANSWER_STARTED", { turnId: s.turnId }));
    s = svc.read(s.id);
    const rid = crypto.randomUUID();
    svc.db
      .prepare(
        "INSERT INTO recordings(id,session,turn,mime,finalized,count,duration,synthetic) VALUES(?,?,?,?,1,1,1000,0)",
      )
      .run(rid, s.id, s.turnId, "audio/webm");
    svc.db
      .prepare("INSERT INTO chunks VALUES(?,?,?,?)")
      .run(rid, 0, "test", Buffer.from("fixture"));
    const event = ev(s, "ANSWER_SUBMITTED", {
      turnId: s.turnId,
      questionId: svc.pack(s).p1[0].id,
      recordingIds: [rid],
    });
    const submission = svc.submitWithProvider(s.id, event);
    await Promise.resolve();
    if (action === "pause") svc.event(s.id, ev(s, "PAUSE"));
    else svc.delete(s.id);
    release(json({ text: "These words arrived too late." }));
    await assert.rejects(submission, /STALE_EPOCH|SESSION_UNAVAILABLE/);
    assert.equal(
      (
        svc.db.prepare("SELECT COUNT(*) n FROM transcripts").get() as {
          n: number;
        }
      ).n,
      0,
    );
    if (action === "pause") {
      assert.equal(svc.read(s.id).phase, "PAUSED");
      assert.equal(svc.read(s.id).turns.length, 0);
      assert.equal(svc.recording(rid).finalized, 1);
    } else assert.throws(() => svc.read(s.id));
    svc.db.close();
  }
});
test("transcription successful submission is idempotent, never trusts caller text, and uses frozen model", async () => {
  let calls = 0;
  const p = settings(),
    svc = new Service(":memory:", p, async (_url, init) => {
      calls++;
      assert.equal((init?.body as FormData).get("model"), "gpt-transcribe");
      return json({ text: "Actual adult transcript." });
    });
  const created = svc.create("SET-00", "d", "single", 1, "A", false, {
    providerMode: "api",
  });
  let s = svc.read(created.state.id);
  p.update({
    models: { openai: "another-model" },
    transcription: { model: "another-transcriber" },
  });
  svc.event(s.id, ev(s, "PLAYBACK_COMPLETED", { utteranceId: s.utteranceId }));
  s = svc.read(s.id);
  svc.event(s.id, ev(s, "ANSWER_STARTED", { turnId: s.turnId }));
  s = svc.read(s.id);
  const rid = crypto.randomUUID();
  svc.db
    .prepare(
      "INSERT INTO recordings(id,session,turn,mime,finalized,count,duration,synthetic) VALUES(?,?,?,?,1,1,1000,0)",
    )
    .run(rid, s.id, s.turnId, "audio/webm");
  svc.db
    .prepare("INSERT INTO chunks VALUES(?,?,?,?)")
    .run(rid, 0, "test", Buffer.from("fixture"));
  const e = ev(s, "ANSWER_SUBMITTED", {
    turnId: s.turnId,
    questionId: svc.pack(s).p1[0].id,
    recordingIds: [rid],
    text: "forged words",
  });
  await svc.submitWithProvider(s.id, e);
  assert.equal(svc.read(s.id).turns[0].text, "Actual adult transcript.");
  assert.equal((await svc.submitWithProvider(s.id, e)).duplicate, true);
  assert.equal(calls, 1);
  svc.db.close();
});
test(
  "Windows DPAPI persists only encrypted synthetic keys and supports restart/clear",
  { skip: process.platform !== "win32" },
  () => {
    const dir = mkdtempSync(join(tmpdir(), "pet-keystore-test-"));
    try {
      const secret = `synthetic-${crypto.randomUUID()}`;
      const p = new ProviderSettingsStore(dir, {}, true);
      p.update({
        keys: { openai: secret, qwen: secret },
        realtime: { provider: "qwen" },
      });
      assert.equal(p.view().keySource.openai, "dpapi");
      assert.ok(
        !readFileSync(join(dir, "provider-keys.dpapi"), "utf8").includes(
          secret,
        ),
      );
      assert.ok(
        !readFileSync(join(dir, "provider-settings.json"), "utf8").includes(
          secret,
        ),
      );
      const restored = new ProviderSettingsStore(dir, {}, true);
      assert.equal(restored.view().hasKey.openai, true);
      assert.equal(restored.view().hasKey.qwen, true);
      assert.equal(restored.view().realtime.provider, "qwen");
      restored.update({ clearKeys: ["openai", "qwen"] });
      assert.equal(
        new ProviderSettingsStore(dir, {}, true).view().hasKey.qwen,
        false,
      );
      assert.equal(
        new ProviderSettingsStore(dir, {}, true).view().hasKey.openai,
        false,
      );
    } finally {
      for (const name of ["provider-keys.dpapi", "provider-settings.json"])
        unlinkSync(join(dir, name));
      rmdirSync(dir);
    }
  },
);
test("excluding P3 evidence invalidates in-flight reply and leaves a resumable practice", async () => {
  let release!: (r: Response) => void;
  const svc = new Service(
      ":memory:",
      settings(),
      async () => new Promise((r) => (release = r)),
    ),
    s = pending(svc);
  const run = svc.runJobs();
  await Promise.resolve();
  svc.exclude(s.id, s.turns[0].id);
  release(
    json({
      status: "completed",
      output: [
        { content: [{ type: "output_text", text: JSON.stringify(output) }] },
      ],
    }),
  );
  await run;
  let now = svc.read(s.id);
  assert.equal(now.phase, "PAUSED");
  assert.equal(now.turns[0].excluded, true);
  assert.equal(now.partnerText, undefined);
  svc.event(s.id, ev(now, "RESUME"));
  now = svc.read(s.id);
  assert.equal(now.phase, "AWAITING_ANSWER");
  svc.db.close();
});
test("feedback disabled precheck does not spend attempts and changed evidence invalidates report", async () => {
  let release!: (r: Response) => void;
  const p = settings(),
    svc = new Service(
      ":memory:",
      p,
      async () => new Promise((r) => (release = r)),
    );
  const created = svc.create("SET-00", "d", "single", 1, "A", false, {
    providerMode: "api",
  });
  const s = svc.read(created.state.id);
  s.phase = "FINISHED";
  s.turns = [
    {
      id: "adult-turn",
      questionId: "q",
      part: 1,
      status: "answered",
      recordingIds: [],
      text: "I enjoy reading.",
      synthetic: false,
      excluded: false,
      followup: false,
    },
  ];
  svc.save(s);
  p.update({ enabled: false });
  await assert.rejects(svc.rebuildFeedback(s.id), /PROVIDER_DISABLED/);
  assert.equal(
    (
      svc.db.prepare("SELECT COUNT(*) n FROM provider_attempts").get() as {
        n: number;
      }
    ).n,
    0,
  );
  p.update({ enabled: true });
  const request = svc.rebuildFeedback(s.id);
  await Promise.resolve();
  svc.exclude(s.id, "adult-turn");
  release(
    json({
      status: "completed",
      output: [
        {
          content: [
            {
              type: "output_text",
              text: JSON.stringify({
                strengths: [
                  {
                    turnId: "adult-turn",
                    quote: "I enjoy reading.",
                    observation: "Clear preference",
                  },
                ],
                improvements: [],
                nextPracticeTarget: "Expand one reason.",
              }),
            },
          ],
        },
      ],
    }),
  );
  await assert.rejects(request, /FEEDBACK_EVIDENCE_CHANGED/);
  assert.equal(svc.feedback(s.id).status, "unavailable");
  svc.db.close();
});

test("listModels discovers capability-tagged models per provider and enforces key and Qwen endpoint allowlist", async () => {
  const store = new ProviderSettingsStore(".local", {}, false);
  await assert.rejects(
    store.listModels("openai", undefined, async () => json({})),
    /PROVIDER_KEY_REQUIRED/,
  );
  await assert.rejects(
    store.listModels("qwen", undefined, async () => json({})),
    /QWEN_KEY_REQUIRED/,
  );
  store.update({
    keys: {
      openai: "sk-openai",
      deepseek: "sk-deepseek",
      gemini: "sk-gemini",
      qwen: "sk-qwen",
    },
  });
  await assert.rejects(
    store.listModels(
      "qwen",
      "https://evil.example/compatible-mode/v1",
      async () => json({ data: [] }),
    ),
    /INVALID_QWEN_ENDPOINT/,
  );

  const seen: { url: string; auth: string | null; goog: string | null }[] = [];
  const fetcher: Fetcher = async (url, init) => {
    const h = new Headers(init?.headers);
    seen.push({
      url: String(url),
      auth: h.get("Authorization"),
      goog: h.get("x-goog-api-key"),
    });
    if (String(url) === "https://api.openai.com/v1/models")
      return json({
        data: [
          { id: "gpt-4o-mini" },
          { id: "gpt-4o-transcribe" },
          { id: "gpt-4o-realtime-preview" },
          { id: "text-embedding-3-small" },
        ],
      });
    if (String(url) === "https://api.deepseek.com/models")
      return json({
        data: [{ id: "deepseek-chat" }, { id: "deepseek-reasoner" }],
      });
    if (String(url).startsWith("https://generativelanguage.googleapis.com/"))
      return new URL(String(url)).searchParams.has("pageToken")
        ? json({
            models: [
              {
                name: "models/gemini-4-hydrogen",
                supportedGenerationMethods: ["generateContent"],
              },
              {
                name: "models/gemini-2.5-flash",
                supportedGenerationMethods: ["generateContent"],
              },
              {
                name: "models/gemini-4-live-translate",
                supportedGenerationMethods: ["bidiGenerateContent"],
              },
              {
                name: "models/gemini-3.8-live-extended-thinking",
                supportedGenerationMethods: ["bidiGenerateContent"],
              },
              { name: "models/gemini-3.5-transcribe" },
              {
                name: "models/gemini-4-image",
                supportedGenerationMethods: ["generateContent"],
              },
              {
                name: "models/gemini-unknown",
                supportedGenerationMethods: ["countTokens"],
              },
            ],
          })
        : json({
            nextPageToken: "next+/=",
            models: [
              {
                name: "models/gemini-2.5-flash",
                displayName: "Gemini 2.5 Flash",
                supportedGenerationMethods: ["generateContent"],
              },
              {
                name: "models/gemini-2.5-flash-preview-tts",
                displayName: "Gemini 2.5 Flash TTS",
                supportedGenerationMethods: ["generateContent"],
              },
              {
                name: "models/gemini-2.0-flash-live-001",
                supportedGenerationMethods: ["bidiGenerateContent"],
              },
              {
                name: "models/text-embedding-004",
                supportedGenerationMethods: ["embedContent"],
              },
            ],
          });
    if (
      String(url) ===
      "https://llm-example.cn-beijing.maas.aliyuncs.com/compatible-mode/v1/models"
    )
      return json({
        data: [
          { id: "qwen-omni-turbo-realtime" },
          { id: "qwen-omni-turbo" },
          { id: "qwen-plus" },
        ],
      });
    throw Error(`Unexpected URL: ${url}`);
  };

  assert.deepEqual(await store.listModels("openai", undefined, fetcher), [
    { id: "gpt-4o-mini", capabilities: ["text"] },
    { id: "gpt-4o-realtime-preview", capabilities: ["realtime"] },
    { id: "gpt-4o-transcribe", capabilities: ["transcription"] },
  ]);
  assert.deepEqual(await store.listModels("deepseek", undefined, fetcher), [
    { id: "deepseek-chat", capabilities: ["text"] },
    { id: "deepseek-reasoner", capabilities: ["text"] },
  ]);
  assert.deepEqual(await store.listModels("gemini", undefined, fetcher), [
    {
      id: "gemini-2.5-flash",
      label: "Gemini 2.5 Flash",
      capabilities: ["text"],
    },
    {
      id: "gemini-2.5-flash-preview-tts",
      label: "Gemini 2.5 Flash TTS",
      capabilities: ["speech"],
    },
    {
      id: "gemini-2.0-flash-live-001",
      label: undefined,
      capabilities: ["realtime"],
    },
    { id: "gemini-4-hydrogen", label: undefined, capabilities: ["text"] },
    {
      id: "gemini-3.5-transcribe",
      label: undefined,
      capabilities: ["transcription"],
    },
  ]);
  assert.deepEqual(await store.listModels("qwen", undefined, fetcher), [
    { id: "qwen-omni-turbo-realtime", capabilities: ["realtime"] },
  ]);
  assert.equal(seen[0].auth, "Bearer sk-openai");
  assert.equal(seen[1].auth, "Bearer sk-deepseek");
  assert.equal(seen[2].goog, "sk-gemini");
  assert.equal(seen[3].goog, "sk-gemini");
  assert.equal(new URL(seen[3].url).searchParams.get("pageToken"), "next+/=");
  assert.equal(seen[4].auth, "Bearer sk-qwen");
});

test("model discovery rejects repeated page tokens and empty compatible lists stay empty", async () => {
  let pages = 0;
  await assert.rejects(
    listProviderModels({ id: "gemini", key: "fixture" }, async () => {
      pages++;
      return json({ nextPageToken: "same" });
    }),
    /PROVIDER_INVALID_OUTPUT/,
  );
  assert.equal(pages, 2);
  assert.deepEqual(
    await listProviderModels({ id: "openai", key: "fixture" }, async () =>
      json({ data: [{ id: "text-embedding-3-small" }] }),
    ),
    [],
  );
});

test("Gemini thinking levels are model-specific and flow through locked sessions and new requests", async () => {
  const store = new ProviderSettingsStore(".local", {}, false);
  store.update({
    enabled: true,
    adultOrSyntheticOnly: true,
    keys: { gemini: "fixture" },
  });
  const before = store.lock(false);
  assert.deepEqual(store.view().geminiThinkingLevels, {});
  assert.throws(
    () =>
      store.update({ geminiThinkingLevels: { "gemini-3.8-flash": "xhigh" } }),
    /INVALID_PROVIDER_SETTINGS/,
  );
  assert.throws(
    () => store.update({ geminiThinkingLevels: { "gemini-4-live": "low" } }),
    /INVALID_PROVIDER_SETTINGS/,
  );
  store.update({
    models: { gemini: "gemini-4-hydrogen" },
    geminiThinkingLevels: {
      "gemini-4-hydrogen": "xhigh",
      "gemini-3.8-flash": "medium",
    },
  });
  const hydrogen = store.lock(false);
  assert.equal(store.config(before).thinkingLevel, undefined);
  assert.equal(store.config(hydrogen).thinkingLevel, "xhigh");
  assert.equal(store.geminiImageConfig().thinkingLevel, "xhigh");
  const sent: Array<{ url: string; thinking?: { thinkingLevel: string } }> = [];
  const fetcher: Fetcher = async (url, init) => {
    const body = JSON.parse(String(init?.body));
    sent.push({
      url: String(url),
      thinking: body.generationConfig.thinkingConfig,
    });
    return json({
      candidates: [
        { finishReason: "STOP", content: { parts: [{ text: '{"ok":true}' }] } },
      ],
    });
  };
  await store.test("gemini", fetcher);
  store.update({ models: { gemini: "gemini-3.8-flash" } });
  await store.test("gemini", fetcher);
  store.update({ geminiThinkingLevels: { "gemini-4-hydrogen": "xhigh" } });
  await store.test("gemini", fetcher);
  assert.deepEqual(
    sent.map(({ thinking }) => thinking?.thinkingLevel),
    ["XHIGH", "MEDIUM", undefined],
  );
  assert.match(sent[0].url, /gemini-4-hydrogen:generateContent$/);
  assert.equal(store.config(hydrogen).thinkingLevel, "xhigh");
  store.update({ models: { gemini: "constructor" } });
  assert.equal(store.geminiImageConfig().thinkingLevel, undefined);
});
