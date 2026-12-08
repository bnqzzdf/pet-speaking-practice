import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { request } from "node:http";
import { Service } from "../apps/local-server/service.ts";
import { ProviderSettingsStore } from "../apps/local-server/provider-settings.ts";
import { createApp } from "../apps/local-server/http.ts";
import { pcmWav } from "../packages/ai-adapters/gemini-audio.ts";

function example(turnId: string) {
  return {
    turnId,
    strength: "你说清楚了人物的动作。",
    improvedAnswer: "I can see a child. The child is writing.",
    referenceAnswer: "In this picture, I can see a child writing.",
    whyBetter: "先介绍人物，再介绍动作。",
    corrections: [
      {
        quote: "I can see",
        better: "In this picture, I can see",
        reason: "明确正在描述图片。",
      },
    ],
    phrases: [{ english: "In this picture", chinese: "在这张图片里" }],
    retryTask: "合上参考，用一分钟重新描述这张图。",
    selfCheck: ["说清楚人物了吗？", "说清楚动作了吗？"],
  };
}
function fixture(
  provider: "openai" | "gemini" = "openai",
  count = 1,
  part: 2 | 3 = 2,
) {
  const settings = new ProviderSettingsStore(".local", {}, false);
  settings.update({
    enabled: true,
    adultOrSyntheticOnly: true,
    selectedProvider: provider,
    keys: { openai: "fixture", gemini: "fixture" },
    voice: { enabled: false, live: false },
  });
  const calls: any[] = [];
  let change: ((answer: ReturnType<typeof example>) => void) | undefined;
  let wait: Promise<void> | undefined;
  const service = new Service(":memory:", settings, async (_url, init) => {
    const body = JSON.parse(String(init?.body));
    const input = JSON.parse(
      provider === "gemini" ? body.contents[0].parts[0].text : body.input,
    );
    calls.push({ body, input });
    const answer = example(input.turns[0].id);
    change?.(answer);
    if (wait) await wait;
    const text = JSON.stringify(answer);
    return new Response(
      JSON.stringify(
        provider === "gemini"
          ? {
              candidates: [
                { finishReason: "STOP", content: { parts: [{ text }] } },
              ],
            }
          : {
              status: "completed",
              output: [{ content: [{ type: "output_text", text }] }],
            },
      ),
    );
  });
  const created = service.create(
    "SET-00",
    "fixture",
    "single",
    part,
    "A",
    false,
    { providerMode: "api" },
  );
  const session = service.read(created.state.id);
  for (let i = 0; i < count; i++)
    session.turns.push({
      id: `answer-${i}`,
      part,
      questionId: session.cardId,
      text: "I can see a child writing.",
      status: "answered",
      recordingIds: [],
      synthetic: false,
      excluded: false,
      followup: false,
    });
  session.phase = "FINISHED";
  service.save(session);
  return {
    service,
    settings,
    id: session.id,
    calls,
    change: (value: typeof change) => {
      change = value;
    },
    wait: (value: Promise<void>) => {
      wait = value;
    },
  };
}

test("per-answer references work without assessment, cover a seventh answer and reuse saved output", async () => {
  const f = fixture("openai", 7);
  try {
    const before = f.service.answerPractice.view(f.id);
    assert.equal(before.ready, true);
    assert.equal(before.turns.length, 7);
    assert.equal(f.calls.length, 0);
    assert.equal(f.service.assessments.view(f.id).report, null);
    const view = await f.service.answerPractice.generate(f.id, "answer-6");
    const reference = view.turns[6].reference!;
    assert.equal(reference.originalAnswer, before.turns[6].originalAnswer);
    assert.equal(reference.questionText, before.turns[6].questionText);
    assert.equal(reference.imageUsed, false);
    assert.equal(f.calls[0].input.task, "answer-reference");
    assert.equal(f.calls[0].input.turns.length, 1);
    assert.ok(!("audio" in f.calls[0].input.turns[0]));
    assert.ok(!("assessment" in f.calls[0].input));
    assert.equal(f.service.assessments.view(f.id).report, null);
    assert.deepEqual(
      (await f.service.answerPractice.generate(f.id, "answer-6")).turns[6]
        .reference,
      reference,
    );
    assert.equal(f.calls.length, 1);
    // A score version alone never invalidates independent references.
    f.service.db
      .prepare("INSERT INTO assessments VALUES(?,?,?)")
      .run(f.id, "old", JSON.stringify({ version: 2 }));
    assert.deepEqual(
      f.service.answerPractice.view(f.id).turns[6].reference,
      reference,
    );
  } finally {
    f.service.db.close();
  }
});

test("picture reference uses Gemini image without uploading original audio", async () => {
  const f = fixture("gemini");
  try {
    const s = f.service.read(f.id);
    const rid = randomUUID();
    f.service.db
      .prepare(
        "INSERT INTO recordings(id,session,turn,mime,finalized,count,duration,synthetic) VALUES(?,?,?,?,1,1,500,0)",
      )
      .run(rid, f.id, "answer-0", "audio/wav");
    f.service.db
      .prepare("INSERT INTO chunks VALUES(?,?,?,?)")
      .run(rid, 0, "fixture", pcmWav(Buffer.alloc(16000), 16000));
    s.turns[0].recordingIds = [rid];
    f.service.save(s);
    f.service.conversations.patch(f.id, "answer-0", { recordingIds: [rid] });
    const view = await f.service.answerPractice.generate(f.id, "answer-0");
    assert.equal(view.turns[0].reference?.imageUsed, true);
    assert.equal(view.turns[0].recordings.length, 1);
    const parts = f.calls[0].body.contents[0].parts;
    assert.ok(
      parts.some((p: any) => p.inlineData?.mimeType.startsWith("image/")),
    );
    assert.ok(
      !parts.some((p: any) => p.inlineData?.mimeType.startsWith("audio/")),
    );
  } finally {
    f.service.db.close();
  }
});

test("Part 3 reference includes actual preceding dialogue but never future partner replies", async () => {
  const f = fixture("openai", 1, 3);
  try {
    const s = f.service.read(f.id);
    const entry = f.service.conversations
      .list(f.id)
      .find((m) => m.id === "answer-0")!;
    f.service.conversations.put(f.id, {
      ...entry,
      id: "before",
      role: "partner",
      source: "model",
      status: "completed",
      text: "What do you think about walking?",
      createdAt: 1,
    });
    s.turns.push(
      { ...s.turns[0], id: "answer-response" },
      { ...s.turns[0], id: "answer-followup" },
    );
    f.service.save(s);
    f.service.conversations.put(f.id, {
      ...entry,
      id: "future",
      role: "partner",
      source: "model",
      status: "completed",
      text: "A future reply must not leak.",
      createdAt: 3,
    });
    const view = await f.service.answerPractice.generate(
      s.id,
      "answer-response",
    );
    assert.ok(view.turns.every((turn) => turn.questionId === s.cardId));
    assert.deepEqual(
      view.turns.map((turn) => turn.partnerText),
      [null, "What do you think about walking?", null],
    );
    assert.ok(f.calls[0].input.context.some((e: any) => e.id === "before"));
    assert.ok(!f.calls[0].input.context.some((e: any) => e.id === "future"));
  } finally {
    f.service.db.close();
  }
});

test("unverified, synthetic and excluded answers cannot acquire references", async () => {
  const f = fixture("openai", 3);
  try {
    const s = f.service.read(f.id);
    s.turns[0].excluded = true;
    s.turns[1].synthetic = true;
    f.service.save(s);
    f.service.conversations.patch(f.id, "answer-2", {
      source: "live-transcript",
      transcription: "pending",
    });
    assert.equal(f.service.answerPractice.view(f.id).turns.length, 0);
    assert.equal(
      f.service.answerPractice.view(f.id).pendingTranscription,
      true,
    );
    await assert.rejects(
      f.service.answerPractice.generate(f.id, "answer-0"),
      /REFERENCE_TURN_UNAVAILABLE/,
    );
    assert.equal(f.calls.length, 0);
    f.service.conversations.patch(f.id, "answer-2", {
      source: "transcript",
      transcription: "verified",
    });
    assert.equal(
      f.service.answerPractice.view(f.id).pendingTranscription,
      false,
    );
    assert.equal(f.service.answerPractice.view(f.id).turns.length, 1);
  } finally {
    f.service.db.close();
  }
});

test("references reject invented quotes and wrong turn IDs, and discard ungrounded phrases", async () => {
  const f = fixture();
  try {
    f.change((a) => {
      a.corrections[0].quote = "invented";
    });
    await assert.rejects(
      f.service.answerPractice.generate(f.id, "answer-0"),
      /UNSUPPORTED_EVIDENCE/,
    );
    f.change((a) => {
      a.turnId = "foreign";
    });
    await assert.rejects(
      f.service.answerPractice.generate(f.id, "answer-0"),
      /UNSUPPORTED_EVIDENCE/,
    );
    assert.equal(f.service.answerPractice.view(f.id).turns[0].reference, null);
    f.change((a) => {
      a.phrases.push({ english: "invented", chinese: "无依据" });
    });
    const view = await f.service.answerPractice.generate(f.id, "answer-0");
    assert.equal(view.turns[0].reference?.phrases.length, 1);
  } finally {
    f.service.db.close();
  }
});

test("concurrent generation is blocked and changed evidence or deletion revokes late output", async () => {
  for (const kind of ["answer", "settings", "delete"]) {
    const f = fixture();
    let release!: () => void;
    f.wait(
      new Promise<void>((r) => {
        release = r;
      }),
    );
    try {
      const running = f.service.answerPractice.generate(f.id, "answer-0");
      assert.deepEqual(f.service.answerPractice.view(f.id).busyTurnIds, [
        "answer-0",
      ]);
      await assert.rejects(
        f.service.answerPractice.generate(f.id, "answer-0"),
        /REFERENCE_IN_PROGRESS/,
      );
      if (kind === "answer") {
        const s = f.service.read(f.id);
        s.turns[0].text = "Changed answer.";
        f.service.save(s);
      }
      if (kind === "settings") f.settings.update({ enabled: false });
      if (kind === "delete") f.service.delete(f.id);
      release();
      await assert.rejects(
        running,
        /REFERENCE_EVIDENCE_CHANGED|PROVIDER_CONFIGURATION_CHANGED|SESSION_UNAVAILABLE/,
      );
      assert.equal(
        (
          f.service.db
            .prepare("SELECT count(*) n FROM answer_references")
            .get() as { n: number }
        ).n,
        0,
      );
    } finally {
      f.service.db.close();
    }
  }
});

test("retries persist idempotently without changing original evidence, and are deleted with the session", async () => {
  const f = fixture();
  try {
    await f.service.answerPractice.generate(f.id, "answer-0");
    const evidence = f.service.assessments.snapshot(f.id).evidence;
    const data = pcmWav(Buffer.alloc(32000), 16000),
      rid = randomUUID();
    f.service.answerPractice.saveRetry(
      f.id,
      "answer-0",
      rid,
      1000,
      "audio/wav",
      data,
    );
    const view = f.service.answerPractice.saveRetry(
      f.id,
      "answer-0",
      rid,
      1000,
      "audio/wav",
      data,
    );
    assert.equal(view.turns[0].retries.length, 1);
    assert.ok(view.turns[0].reference);
    assert.equal(f.service.assessments.snapshot(f.id).evidence, evidence);
    assert.deepEqual(f.service.answerPractice.retryFile(f.id, rid).data, data);
    assert.throws(
      () =>
        f.service.answerPractice.saveRetry(
          f.id,
          "answer-0",
          rid,
          999,
          "audio/wav",
          data,
        ),
      /REQUEST_CONFLICT/,
    );
    assert.throws(
      () =>
        f.service.answerPractice.saveRetry(
          f.id,
          "answer-0",
          randomUUID(),
          1000,
          "audio/wav",
          Buffer.from("not valid audio content"),
        ),
      /INVALID_RETRY_RECORDING/,
    );
    assert.throws(
      () =>
        f.service.answerPractice.saveRetry(
          f.id,
          "foreign",
          randomUUID(),
          1000,
          "audio/wav",
          data,
        ),
      /REFERENCE_TURN_UNAVAILABLE/,
    );
    assert.equal(f.calls.length, 1);
    f.service.delete(f.id);
    assert.equal(
      (
        f.service.db.prepare("SELECT count(*) n FROM answer_retries").get() as {
          n: number;
        }
      ).n,
      0,
    );
    assert.throws(
      () => f.service.answerPractice.retryFile(f.id, rid),
      /SESSION_UNAVAILABLE/,
    );
  } finally {
    f.service.db.close();
  }
});

test("reference and retry HTTP routes enforce local access and round-trip audio", async () => {
  const f = fixture();
  const server = createApp(f.service).listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = (server.address() as { port: number }).port;
  const call = (
    path: string,
    method = "GET",
    body?: Buffer,
    extra: Record<string, string> = {},
  ) =>
    new Promise<{ status: number; data: Buffer }>((resolve, reject) => {
      const req = request(
        {
          hostname: "127.0.0.1",
          port,
          path: `/api/records/${f.id}${path}`,
          method,
          headers: { host: "127.0.0.1:8787", ...extra },
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (c) => chunks.push(c));
          res.on("end", () =>
            resolve({ status: res.statusCode!, data: Buffer.concat(chunks) }),
          );
        },
      );
      req.on("error", reject);
      req.end(body);
    });
  try {
    assert.equal((await call("/references")).status, 403);
    assert.equal((await call("/references/answer-0", "POST")).status, 403);
    assert.equal((await call("/retries/answer-0", "POST")).status, 403);
    const access = { "X-PET-Records": "1" };
    assert.equal(
      (await call("/references/answer-0", "POST", undefined, access)).status,
      200,
    );
    const rid = randomUUID(),
      data = pcmWav(Buffer.alloc(32000), 16000);
    const saved = await call("/retries/answer-0", "POST", data, {
      ...access,
      "Content-Type": "audio/wav",
      "X-PET-Retry-Id": rid,
      "X-PET-Duration-Ms": "1000",
    });
    assert.equal(saved.status, 200);
    assert.equal(JSON.parse(saved.data.toString()).turns[0].retries.length, 1);
    assert.equal((await call(`/retries/${rid}/audio`)).status, 403);
    assert.deepEqual(
      (await call(`/retries/${rid}/audio`, "GET", undefined, access)).data,
      data,
    );
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
    f.service.db.close();
  }
});
