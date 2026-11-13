import { test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { request } from "node:http";
import { Service } from "../apps/local-server/service.ts";
import { ProviderSettingsStore } from "../apps/local-server/provider-settings.ts";
import { createApp } from "../apps/local-server/http.ts";
import { pcmWav } from "../packages/ai-adapters/gemini-audio.ts";
import type { Fetcher } from "../packages/ai-adapters/providers.ts";
import type { AssessmentReport } from "../packages/api-contracts/assessment.ts";

const quote = "I can see a child writing.";
function reviewOutput(turnId: string) {
  return {
    summary:
      "你已经说清楚了人物在做什么。这次练习把两个观察连起来，用自己的话说，不要背答案。",
    priorities: [
      {
        dimension: "discourseManagement",
        title: "把观察连起来",
        reason: "这次只说了一句动作。",
        action: "用 1 分钟重说，用 and 连接两个观察，录一次再听。",
        turnIds: [turnId],
      },
    ],
    answers: [
      {
        turnId,
        strength: "你正确使用了现在进行时。",
        improvedAnswer: "I can see a child. The child is writing.",
        referenceAnswer: "In this picture, I can see a child writing.",
        whyBetter: "先介绍人物，再说明动作，顺序更清楚。",
        corrections: [
          {
            quote: "I can see",
            better: "In this picture, I can see",
            reason: "加上开头说明你在描述图片。",
          },
        ],
        phrases: [{ english: "In this picture", chinese: "在这张图中" }],
        retryTask: "合上参考回答，用 1 分钟重新介绍人物和动作。",
        selfCheck: ["有没有说清楚谁在做什么？", "有没有使用自己的话？"],
      },
    ],
  };
}
function scoreOutput(
  turnId: string,
): Pick<AssessmentReport, "summary" | "dimensions" | "nextPracticeTarget"> {
  const scored = {
    score: 3,
    reason: "能表达动作，还可以多说一些。",
    evidence: [{ turnId, quote, assetId: null, startMs: null, endMs: null }],
  };
  const missing = { score: null, reason: "缺少证据。", evidence: [] };
  return {
    summary: "可以描述人物动作。",
    dimensions: {
      grammarVocabulary: scored,
      discourseManagement: scored,
      pronunciation: missing,
      interactiveCommunication: missing,
    },
    nextPracticeTarget: "把观察连起来。",
  };
}
function json(value: unknown, gemini: boolean) {
  const text = JSON.stringify(value);
  return new Response(
    JSON.stringify(
      gemini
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
}
function fixture(provider: "openai" | "gemini" = "openai") {
  const settings = new ProviderSettingsStore(".local", {}, false);
  settings.update({
    enabled: true,
    adultOrSyntheticOnly: true,
    selectedProvider: provider,
    keys: { openai: "fixture", gemini: "fixture" },
    voice: { enabled: false, live: false },
  });
  const requests: any[] = [];
  let override: Fetcher | undefined;
  const service: Service = new Service(
    ":memory:",
    settings,
    async (url, init): Promise<Response> => {
      const body = JSON.parse(String(init?.body));
      const input = JSON.parse(
        provider === "gemini" ? body.contents[0].parts[0].text : body.input,
      );
      requests.push({ body, input });
      return override
        ? override(url, init)
        : json(
            input.assessment ? reviewOutput(turnId) : scoreOutput(turnId),
            provider === "gemini",
          );
    },
  );
  const created = service.create("SET-00", "fixture", "single", 2, "A", false, {
    providerMode: "api",
    adultDataConfirmed: true,
  });
  const s = service.read(created.state.id),
    turnId = s.turnId;
  s.turns.push({
    id: turnId,
    part: 2,
    questionId: s.cardId,
    text: quote,
    status: "answered",
    recordingIds: [],
    synthetic: false,
    excluded: false,
    followup: false,
  });
  s.phase = "FINISHED";
  service.save(s);
  return {
    service,
    settings,
    id: s.id,
    turnId,
    requests,
    override: (value?: Fetcher) => {
      override = value;
    },
  };
}

test("review requires a current score, uses verified answers and saves trusted question metadata", async () => {
  const f = fixture();
  try {
    assert.equal(
      f.service.assessments.view(f.id).reviewReason,
      "REVIEW_ASSESSMENT_REQUIRED",
    );
    await assert.rejects(
      f.service.assessments.generateReview(f.id),
      /REVIEW_ASSESSMENT_REQUIRED/,
    );
    assert.equal(f.requests.length, 0);
    const assessment = (await f.service.assessments.generate(f.id)).report;
    assert.equal(f.service.assessments.view(f.id).reviewReady, true);
    assert.equal(f.requests.length, 1); // Viewing a score never automatically spends a review call.
    const result = await f.service.assessments.generateReview(f.id);
    assert.deepEqual(result.report, assessment);
    assert.equal(result.review?.assessmentVersion, assessment?.version);
    assert.equal(result.review?.answers[0].originalAnswer, quote);
    assert.equal(
      result.review?.answers[0].questionText,
      f.service.pack(f.service.read(f.id)).p2[f.service.read(f.id).cardId]
        .intro,
    );
    assert.equal(result.review?.answers[0].part, 2);
    assert.deepEqual(f.service.assessments.view(f.id).review, result.review);
    const { input, body } = f.requests[1];
    assert.equal(input.turns.length, 1);
    assert.ok(!("audio" in input.turns[0]));
    assert.deepEqual(input.images, []);
    assert.equal(body.store, false);
    assert.ok(body.instructions.includes("NEVER invent personal"));
    // A new score invalidates only the review made from its predecessor.
    await f.service.assessments.generate(f.id);
    assert.equal(f.service.assessments.view(f.id).review, null);
    assert.equal(f.service.assessments.view(f.id).report?.version, 2);
    assert.equal(
      (await f.service.assessments.generateReview(f.id)).review
        ?.assessmentVersion,
      2,
    );
    f.service.delete(f.id);
    assert.equal(
      (
        f.service.db
          .prepare("SELECT count(*) n FROM assessment_reviews")
          .get() as { n: number }
      ).n,
      0,
    );
  } finally {
    f.service.db.close();
  }
});

test("Gemini review receives original picture context but does not re-upload the child's audio", async () => {
  const f = fixture("gemini");
  try {
    const s = f.service.read(f.id);
    const rid = "review-audio-fixture";
    const wav = pcmWav(Buffer.alloc(16000), 16000);
    f.service.db
      .prepare(
        "INSERT INTO recordings(id,session,turn,mime,finalized,count,duration,synthetic) VALUES(?,?,?,?,1,1,500,0)",
      )
      .run(rid, f.id, f.turnId, "audio/wav");
    f.service.db
      .prepare("INSERT INTO chunks VALUES(?,?,?,?)")
      .run(rid, 0, "fixture", wav);
    s.turns[0].recordingIds = [rid];
    f.service.save(s);
    f.service.conversations.patch(f.id, f.turnId, { recordingIds: [rid] });
    await f.service.assessments.generate(f.id);
    const result = await f.service.assessments.generateReview(f.id);
    const parts = f.requests[1].body.contents[0].parts;
    assert.ok(
      parts.some((p: any) => p.inlineData?.mimeType.startsWith("image/")),
    );
    assert.ok(
      !parts.some((p: any) => p.inlineData?.mimeType.startsWith("audio/")),
    );
    assert.equal(result.review?.answers[0].originalAnswer, quote);
  } finally {
    f.service.db.close();
  }
});

test("review rejects invented quotations, foreign/duplicate turns and unsupported advice", async () => {
  for (const kind of [
    "quote",
    "foreign",
    "duplicate",
    "dimension",
    "interaction",
    "omitted",
  ]) {
    const f = fixture();
    try {
      if (kind === "omitted") {
        const s = f.service.read(f.id);
        s.turns.push({ ...s.turns[0], id: "second-verified-turn" });
        f.service.save(s);
      }
      await f.service.assessments.generate(f.id);
      const value = reviewOutput(f.turnId);
      if (kind === "quote")
        value.answers[0].corrections[0].quote = "Invented mistake";
      if (kind === "foreign") value.answers[0].turnId = "other-session-turn";
      if (kind === "duplicate") value.answers.push(value.answers[0]);
      if (kind === "dimension") value.priorities[0].dimension = "pronunciation";
      if (kind === "interaction")
        value.priorities[0].dimension = "interactiveCommunication";
      f.override(async () => json(value, false));
      await assert.rejects(
        f.service.assessments.generateReview(f.id),
        /UNSUPPORTED_EVIDENCE/,
      );
      assert.equal(f.service.assessments.view(f.id).review, null);
      assert.ok(f.service.assessments.view(f.id).report);
    } finally {
      f.service.db.close();
    }
  }
});

test("optional phrases tolerate formatting and discard unmatched entries without losing verified reviews", async () => {
  for (const kind of [
    "mixed",
    "unmatched",
    "empty",
    "apostrophe",
    "whole-word",
  ]) {
    const f = fixture();
    try {
      await f.service.assessments.generate(f.id);
      const value = reviewOutput(f.turnId);
      const answer = value.answers[0];
      if (kind === "mixed")
        answer.phrases = [
          { english: "in this   PICTURE", chinese: "在图中" },
          { english: "Not actually in the examples", chinese: "不应保留" },
        ];
      if (kind === "unmatched")
        answer.phrases = [
          { english: "Not actually in the examples", chinese: "不应保留" },
        ];
      if (kind === "empty") answer.phrases = [];
      if (kind === "apostrophe") {
        answer.referenceAnswer = "I'm describing a picture.";
        answer.phrases = [{ english: "I’m describing", chinese: "我在描述" }];
      }
      if (kind === "whole-word")
        answer.phrases = [{ english: "he", chinese: "不能匹配 The 里的字母" }];
      f.override(async () => json(value, false));
      const result = await f.service.assessments.generateReview(f.id);
      assert.equal(result.review?.answers[0].originalAnswer, quote);
      assert.equal(
        result.review?.answers[0].referenceAnswer,
        answer.referenceAnswer,
      );
      assert.equal(
        result.review?.answers[0].phrases.length,
        ["mixed", "apostrophe"].includes(kind) ? 1 : 0,
      );
      assert.deepEqual(f.service.assessments.view(f.id).review, result.review);
    } finally {
      f.service.db.close();
    }
  }
});

test("unverified text cannot become invented original answers", async () => {
  const f = fixture();
  try {
    await f.service.assessments.generate(f.id);
    f.service.conversations.patch(f.id, f.turnId, {
      source: "live-transcript",
      transcription: "failed",
    });
    assert.equal(f.service.assessments.view(f.id).reviewReady, false);
    await assert.rejects(
      f.service.assessments.generateReview(f.id),
      /NO_REAL_TRANSCRIPT_EVIDENCE/,
    );
    assert.equal(f.requests.length, 1);
  } finally {
    f.service.db.close();
  }
});

test("an audio-only score requests verified text before offering answer rewrites", async () => {
  const f = fixture("gemini");
  try {
    const s = f.service.read(f.id);
    const rid = "audio-only-review";
    f.service.db
      .prepare(
        "INSERT INTO recordings(id,session,turn,mime,finalized,count,duration,synthetic) VALUES(?,?,?,?,1,1,500,0)",
      )
      .run(rid, f.id, f.turnId, "audio/wav");
    f.service.db
      .prepare("INSERT INTO chunks VALUES(?,?,?,?)")
      .run(rid, 0, "fixture", pcmWav(Buffer.alloc(16000), 16000));
    s.turns[0].recordingIds = [rid];
    f.service.save(s);
    f.service.conversations.patch(f.id, f.turnId, {
      recordingIds: [rid],
      source: "live-transcript",
      transcription: "failed",
    });
    const value = scoreOutput(f.turnId);
    for (const key of ["grammarVocabulary", "discourseManagement"] as const)
      value.dimensions[key].evidence = [
        {
          turnId: f.turnId,
          quote: "",
          assetId: `recording:${rid}`,
          startMs: 0,
          endMs: 300,
        },
      ];
    f.override(async () => json(value, true));
    await f.service.assessments.generate(f.id);
    assert.equal(
      f.service.assessments.view(f.id).reviewReason,
      "REVIEW_TRANSCRIPT_REQUIRED",
    );
    await assert.rejects(
      f.service.assessments.generateReview(f.id),
      /REVIEW_TRANSCRIPT_REQUIRED/,
    );
    assert.equal(f.requests.length, 1);
  } finally {
    f.service.db.close();
  }
});

test("failed regeneration preserves the previous review and concurrent score/review calls are blocked", async () => {
  const f = fixture();
  try {
    await f.service.assessments.generate(f.id);
    const existing = (await f.service.assessments.generateReview(f.id)).review;
    let release!: (value: Response) => void;
    f.override(
      async () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    const running = f.service.assessments.generateReview(f.id);
    assert.equal(f.service.assessments.view(f.id).reviewBusy, true);
    await assert.rejects(
      f.service.assessments.generateReview(f.id),
      /REVIEW_IN_PROGRESS/,
    );
    await assert.rejects(
      f.service.assessments.generate(f.id),
      /ASSESSMENT_IN_PROGRESS/,
    );
    release(new Response("{}", { status: 503 }));
    await assert.rejects(running, /PROVIDER/);
    assert.deepEqual(f.service.assessments.view(f.id).review, existing);
    assert.equal(f.service.assessments.view(f.id).reviewBusy, false);
  } finally {
    f.service.db.close();
  }
});

test("changing evidence/configuration or deleting a session revokes a delayed review", async () => {
  for (const action of ["exclude", "configuration", "delete"]) {
    const f = fixture();
    try {
      await f.service.assessments.generate(f.id);
      let release!: (value: Response) => void;
      f.override(
        async () =>
          new Promise((resolve) => {
            release = resolve;
          }),
      );
      const running = f.service.assessments.generateReview(f.id);
      if (action === "exclude") f.service.exclude(f.id, f.turnId);
      if (action === "configuration") f.settings.update({ enabled: false });
      if (action === "delete") f.service.delete(f.id);
      release(json(reviewOutput(f.turnId), false));
      await assert.rejects(
        running,
        /REVIEW_EVIDENCE_CHANGED|PROVIDER_CONFIGURATION_CHANGED|SESSION_UNAVAILABLE/,
      );
      assert.equal(
        (
          f.service.db
            .prepare("SELECT count(*) n FROM assessment_reviews")
            .get() as { n: number }
        ).n,
        0,
      );
    } finally {
      f.service.db.close();
    }
  }
});

test("review HTTP endpoint enforces local access and returns a saved review without changing scores", async () => {
  const f = fixture();
  const server = createApp(f.service).listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = (server.address() as { port: number }).port;
  const call = (headers: Record<string, string>) =>
    new Promise<{ status: number; body: any }>((resolve, reject) => {
      const req = request(
        {
          hostname: "127.0.0.1",
          port,
          method: "POST",
          path: `/api/records/${f.id}/review`,
          headers: { host: "127.0.0.1:8787", ...headers },
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (chunk) => chunks.push(chunk));
          res.on("end", () =>
            resolve({
              status: res.statusCode!,
              body: JSON.parse(Buffer.concat(chunks).toString()),
            }),
          );
        },
      );
      req.on("error", reject);
      req.end();
    });
  try {
    await f.service.assessments.generate(f.id);
    assert.equal((await call({})).status, 403);
    assert.equal(
      (await call({ "X-PET-Records": "1", "sec-fetch-site": "cross-site" }))
        .status,
      403,
    );
    assert.equal(f.requests.length, 1);
    const result = await call({ "X-PET-Records": "1" });
    assert.equal(result.status, 200);
    assert.equal(result.body.report.version, 1);
    assert.equal(result.body.review.answers[0].originalAnswer, quote);
  } finally {
    server.close();
    f.service.db.close();
  }
});
