import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { request } from "node:http";
import { Service } from "../apps/local-server/service.ts";
import { ProviderSettingsStore } from "../apps/local-server/provider-settings.ts";
import { createApp } from "../apps/local-server/http.ts";
import { pcmWav } from "../packages/ai-adapters/gemini-audio.ts";
import type { Fetcher } from "../packages/ai-adapters/providers.ts";
import {
  generateAssessment,
  validateAssessment,
  type AssessmentInput,
} from "../packages/ai-adapters/assessment.ts";
import { ProviderError } from "../packages/ai-adapters/providers.ts";
import type {
  AssessmentReport,
  DimensionAssessment,
} from "../packages/api-contracts/assessment.ts";

const wav = pcmWav(Buffer.alloc(16000), 16000);
const quote = "I can see a child writing.";
const unsupported = (): DimensionAssessment => ({
  score: null,
  reason: "缺少相关证据。",
  evidence: [],
});
function output(
  turnId: string,
  assetId?: string,
): Pick<AssessmentReport, "summary" | "nextPracticeTarget" | "dimensions"> {
  const ref = { turnId, quote, assetId: null, startMs: null, endMs: null };
  return {
    summary: "能清楚描述正在发生的活动。",
    nextPracticeTarget: "下次补充一个具体细节。",
    dimensions: {
      grammarVocabulary: {
        score: 3,
        reason: "用现在进行时描述动作。",
        evidence: [ref],
      },
      discourseManagement: { score: 3, reason: "意思清楚。", evidence: [ref] },
      pronunciation: assetId
        ? {
            score: 3,
            reason: "主要词语可辨。",
            evidence: [{ turnId, quote: "", assetId, startMs: 0, endMs: 300 }],
          }
        : unsupported(),
      interactiveCommunication: unsupported(),
    },
  };
}
function response(value: unknown, gemini: boolean) {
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
    { headers: { "Content-Type": "application/json" } },
  );
}
function fixture(provider: "gemini" | "openai" = "gemini", fetcher?: Fetcher) {
  const settings = new ProviderSettingsStore(".local", {}, false);
  settings.update({
    enabled: true,
    adultOrSyntheticOnly: true,
    selectedProvider: provider,
    keys: { gemini: "fixture", openai: "fixture" },
    voice: { enabled: false, live: false },
    transcription: { enabled: true },
  });
  let calls = 0;
  const bodies: any[] = [];
  const service: Service = new Service(
    ":memory:",
    settings,
    async (url, init): Promise<Response> => {
      calls++;
      const body = JSON.parse(init!.body as string);
      bodies.push(body);
      if (fetcher) return fetcher(url, init);
      return response(
        output(turnId, provider === "gemini" ? `recording:${rid}` : undefined),
        provider === "gemini",
      );
    },
  );
  const created = service.create("SET-00", "fixture", "single", 2, "A", false, {
    providerMode: "api",
  });
  const s = service.read(created.state.id),
    turnId = s.turnId,
    rid = randomUUID();
  s.turns.push({
    id: turnId,
    part: 2,
    questionId: s.cardId,
    status: "answered",
    text: quote,
    recordingIds: [rid],
    synthetic: false,
    excluded: false,
    followup: false,
  });
  s.phase = "PAUSED";
  service.db
    .prepare(
      "INSERT INTO recordings(id,session,turn,mime,finalized,count,duration,synthetic) VALUES(?,?,?,?,1,1,500,0)",
    )
    .run(rid, s.id, turnId, "audio/wav");
  service.db
    .prepare("INSERT INTO chunks VALUES(?,?,?,?)")
    .run(rid, 0, "fixture", wav);
  service.save(s);
  return {
    service,
    settings,
    id: s.id,
    rid,
    turnId,
    bodies,
    calls: () => calls,
  };
}

test("score quotations preserve the original wording across case, whitespace and quote formatting", () => {
  const input: AssessmentInput = {
    mode: "text",
    partial: false,
    interactive: false,
    interactiveTurnIds: [],
    turns: [
      {
        id: "turn",
        part: 1,
        questionText: "What can you see?",
        text: "I'm describing a picture.\nI can see a child writing.",
        audio: [],
      },
    ],
    context: [],
    images: [],
  };
  const value = output("turn");
  value.dimensions.grammarVocabulary.evidence[0].quote =
    "i’m describing a picture.";
  value.dimensions.discourseManagement.evidence = [
    {
      turnId: "turn",
      quote: "picture.  I can see",
      assetId: null,
      startMs: null,
      endMs: null,
    },
  ];
  const result = validateAssessment(value, input, []);
  assert.equal(
    result.dimensions.grammarVocabulary.evidence[0].quote,
    "I'm describing a picture.",
  );
  assert.equal(
    result.dimensions.discourseManagement.evidence[0].quote,
    "picture.\nI can see",
  );
  for (const ref of Object.values(result.dimensions).flatMap((v) => v.evidence))
    assert.ok(input.turns[0].text.includes(ref.quote));
});

test("valid audio references work when the checked text differs, without displaying invented transcript quotes", () => {
  const input: AssessmentInput = {
    mode: "audio",
    partial: false,
    interactive: false,
    interactiveTurnIds: [],
    turns: [
      {
        id: "turn",
        part: 2,
        questionText: "Describe the picture.",
        text: "",
        audio: [{ id: "audio", durationMs: 500 }],
      },
    ],
    context: [],
    images: [],
  };
  const value = output("turn", "audio");
  const audioRef = {
    turnId: "turn",
    quote: "Words heard in the audio, absent from checked ASR",
    assetId: "audio",
    startMs: 0,
    endMs: 300,
  };
  value.dimensions.grammarVocabulary.evidence = [{ ...audioRef }];
  value.dimensions.discourseManagement.evidence = [{ ...audioRef }];
  value.dimensions.pronunciation.evidence = [{ ...audioRef }];
  const result = validateAssessment(value, input, [
    { id: "audio", mimeType: "audio/wav", data: wav },
  ]);
  assert.ok(
    Object.values(result.dimensions)
      .flatMap((d) => d.evidence)
      .every((ref) => ref.quote === "" && ref.assetId === "audio"),
  );
});

test("invalid score references receive one targeted correction and still require exact verified evidence", async () => {
  const input: AssessmentInput = {
    mode: "text",
    partial: false,
    interactive: false,
    interactiveTurnIds: [],
    turns: [
      {
        id: "turn",
        part: 2,
        questionText: "Describe the picture.",
        text: quote,
        audio: [],
      },
    ],
    context: [],
    images: [],
  };
  for (const repairSucceeds of [true, false]) {
    let calls = 0;
    const retries: ProviderError[] = [];
    const run = generateAssessment(
      { id: "openai", model: "fixture", key: "fixture" },
      input,
      [],
      async (_url, init) => {
        calls++;
        const body = JSON.parse(String(init?.body));
        const sent = JSON.parse(body.input);
        const value = output("turn");
        if (calls === 1 || !repairSucceeds)
          value.dimensions.grammarVocabulary.evidence[0].quote =
            "Invented words.";
        if (calls === 2) {
          assert.equal(
            sent.repair.validationFailure.dimension,
            "grammarVocabulary",
          );
          assert.equal(sent.repair.validationFailure.field, "transcript-quote");
          assert.ok(sent.repair.previousAssessment);
        }
        return response(value, false);
      },
      { onValidationRetry: (error) => retries.push(error) },
    );
    if (repairSucceeds)
      assert.equal(
        (await run).dimensions.grammarVocabulary.evidence[0].quote,
        quote,
      );
    else await assert.rejects(run, /UNSUPPORTED_EVIDENCE/);
    assert.equal(calls, 2);
    assert.equal(retries.length, 1);
    assert.ok(
      !JSON.stringify(retries[0].diagnostics).includes("Invented words"),
    );
  }
});

test("configuration/evidence changes before automatic correction prevent another provider call", async () => {
  let changed = false;
  const f = fixture("openai", async () => {
    changed = true;
    const value = output(f.turnId);
    value.dimensions.grammarVocabulary.evidence[0].quote = "Invented words.";
    f.settings.update({ enabled: false });
    return response(value, false);
  });
  try {
    await assert.rejects(
      f.service.assessments.generate(f.id),
      /PROVIDER_CONFIGURATION_CHANGED/,
    );
    assert.equal(changed, true);
    assert.equal(f.calls(), 1);
  } finally {
    f.service.db.close();
  }
});

test("direct scoring uses saved audio, transcript and image without exporting or finishing, and persists a reference report", async () => {
  const f = fixture();
  try {
    // Demonstration/excluded/skipped/draft audio never becomes candidate evidence.
    const s = f.service.read(f.id);
    for (const [id, synthetic, excluded, status] of [
      ["synthetic", true, false, "answered"],
      ["excluded", false, true, "answered"],
      ["skipped", false, false, "skipped"],
    ] as const) {
      s.turns.push({
        ...s.turns[0],
        id,
        text: `must not score ${id}`,
        recordingIds: [],
        synthetic,
        excluded,
        status,
      });
    }
    f.service.save(s);
    const before = f.service.assessments.view(f.id);
    assert.equal(before.ready, true);
    assert.equal(before.usableTurnCount, 1);
    assert.equal(f.calls(), 0);
    const result = await f.service.assessments.generate(f.id);
    assert.equal(result.report?.mode, "audio");
    assert.equal(result.report?.partial, true);
    assert.equal(result.report?.dimensions.pronunciation.score, 3);
    assert.equal(
      result.report?.dimensions.interactiveCommunication.score,
      null,
    );
    assert.equal(result.report?.officialScorePrediction, null);
    assert.equal(
      Object.hasOwn(f.bodies[0].generationConfig, "maxOutputTokens"),
      false,
    );
    const parts = f.bodies[0].contents[0].parts;
    const input = JSON.parse(parts[0].text);
    assert.equal(input.turns.length, 1);
    assert.equal(input.turns[0].text, quote);
    const audio = parts.find(
      (p: any) => p.inlineData?.mimeType === "audio/wav",
    );
    assert.deepEqual(Buffer.from(audio.inlineData.data, "base64"), wav);
    assert.ok(
      parts.some((p: any) => p.inlineData?.mimeType.startsWith("image/")),
    );
    assert.ok(!JSON.stringify(input).includes("must not score"));
    assert.deepEqual(f.service.assessments.view(f.id).report, result.report);
    assert.equal(f.calls(), 1);
    assert.equal(f.service.read(f.id).phase, "PAUSED");
    f.service.exclude(f.id, f.turnId);
    assert.equal(f.service.assessments.view(f.id).stale, true);
    assert.equal(f.service.assessments.view(f.id).report, null);
  } finally {
    f.service.db.close();
  }
});

test("text providers score supported dimensions without uploading audio or inventing pronunciation", async () => {
  const f = fixture("openai");
  try {
    const result = await f.service.assessments.generate(f.id);
    assert.equal(result.report?.mode, "text");
    assert.equal(result.report?.dimensions.pronunciation.score, null);
    const input = JSON.parse(f.bodies[0].input);
    assert.deepEqual(input.turns[0].audio, []);
    assert.deepEqual(input.images, []);
    assert.equal(f.bodies[0].store, false);
    assert.equal(Object.hasOwn(f.bodies[0], "max_output_tokens"), false);
    assert.ok(!JSON.stringify(f.bodies).includes(wav.toString("base64")));
  } finally {
    f.service.db.close();
  }
});

test("interaction evidence retains the dialogue order and must reference a candidate response after the partner", async () => {
  const f = fixture("openai", async (_url, init) => {
    const input = JSON.parse(JSON.parse(init!.body as string).input);
    assert.equal(input.interactive, true);
    assert.deepEqual(input.interactiveTurnIds, ["response-turn"]);
    assert.deepEqual(
      input.context
        .filter((e: any) => e.part === 3)
        .map((e: any) => [e.id, e.role]),
      [
        [f.turnId, "candidate"],
        ["partner-turn", "partner"],
        ["response-turn", "candidate"],
      ],
    );
    const value = output("response-turn");
    value.dimensions.interactiveCommunication = {
      score: 3,
      reason: "回应了搭档。",
      evidence: [
        {
          turnId: "response-turn",
          quote,
          assetId: null,
          startMs: null,
          endMs: null,
        },
      ],
    };
    return response(value, false);
  });
  try {
    const s = f.service.read(f.id);
    const questionId = f.service.pack(s).p3.id;
    s.part = 3;
    s.selectedPart = 3;
    s.cardId = questionId;
    s.turns[0].part = 3;
    s.turns[0].questionId = questionId;
    f.service.conversations.patch(f.id, f.turnId, { part: 3, questionId });
    f.service.conversations.put(f.id, {
      id: "partner-turn",
      role: "partner",
      part: 3,
      questionId,
      text: "What else can you see?",
      source: "model",
      status: "completed",
      createdAt: Date.now(),
      playedMs: 1000,
      recordingIds: [],
    });
    s.turns.push({ ...s.turns[0], id: "response-turn", recordingIds: [] });
    f.service.save(s);
    const report = (await f.service.assessments.generate(f.id)).report;
    assert.equal(report?.dimensions.interactiveCommunication.score, 3);
  } finally {
    f.service.db.close();
  }
});

test("unverified live text needs saved audio and cannot be scored through a text provider", () => {
  for (const provider of ["gemini", "openai"] as const) {
    const f = fixture(provider);
    try {
      f.service.conversations.patch(f.id, f.turnId, {
        source: "live-transcript",
        transcription: "failed",
      });
      assert.equal(
        f.service.assessments.view(f.id).ready,
        provider === "gemini",
      );
      f.service.db
        .prepare("UPDATE recordings SET finalized=0 WHERE id=?")
        .run(f.rid);
      assert.equal(f.service.assessments.view(f.id).ready, false);
      assert.equal(f.calls(), 0);
    } finally {
      f.service.db.close();
    }
  }
});

test("unsupported quotations, foreign clips, out-of-range timestamps and text pronunciation are rejected", async () => {
  for (const kind of [
    "quote",
    "foreign-audio",
    "timestamp",
    "pronunciation",
    "interaction",
  ]) {
    const provider = kind === "pronunciation" ? "openai" : "gemini";
    const f = fixture(provider, async () => {
      const value = output(
        f.turnId,
        provider === "gemini" ? `recording:${f.rid}` : undefined,
      );
      if (kind === "quote")
        value.dimensions.grammarVocabulary.evidence[0].quote =
          "Invented words.";
      if (kind === "foreign-audio")
        value.dimensions.pronunciation.evidence[0].assetId =
          "recording:other-session";
      if (kind === "timestamp")
        value.dimensions.pronunciation.evidence[0].endMs = 501;
      if (kind === "pronunciation")
        value.dimensions.pronunciation = value.dimensions.grammarVocabulary;
      if (kind === "interaction")
        value.dimensions.interactiveCommunication =
          value.dimensions.grammarVocabulary;
      return response(value, provider === "gemini");
    });
    try {
      await assert.rejects(
        f.service.assessments.generate(f.id),
        /UNSUPPORTED_EVIDENCE/,
      );
      assert.equal(f.service.assessments.view(f.id).report, null);
    } finally {
      f.service.db.close();
    }
  }
});

test("concurrent scores are blocked and evidence/config changes or deletion revoke delayed results", async () => {
  for (const action of ["exclude", "configuration", "delete"]) {
    let release!: (response: Response) => void;
    const f = fixture(
      "gemini",
      async () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    try {
      const running = f.service.assessments.generate(f.id);
      // File preparation is asynchronous; wait until the stub request has started.
      for (let tries = 0; !release && tries < 200; tries++)
        await new Promise((resolve) => setTimeout(resolve, 5));
      assert.ok(release, "Provider request must start");
      await assert.rejects(
        f.service.assessments.generate(f.id),
        /ASSESSMENT_IN_PROGRESS/,
      );
      if (action === "exclude") f.service.exclude(f.id, f.turnId);
      if (action === "configuration") f.settings.update({ enabled: false });
      if (action === "delete") f.service.delete(f.id);
      release(response(output(f.turnId, `recording:${f.rid}`), true));
      await assert.rejects(
        running,
        /ASSESSMENT_EVIDENCE_CHANGED|PROVIDER_CONFIGURATION_CHANGED|SESSION_UNAVAILABLE/,
      );
      assert.equal(
        (
          f.service.db.prepare("SELECT count(*) n FROM assessments").get() as {
            n: number;
          }
        ).n,
        0,
      );
    } finally {
      f.service.db.close();
    }
  }
});

test("pending verification and disabled providers don't trigger network calls", async () => {
  const f = fixture();
  try {
    f.settings.update({ enabled: false });
    assert.equal(f.service.assessments.view(f.id).ready, false);
    await assert.rejects(
      f.service.assessments.generate(f.id),
      /PROVIDER_DISABLED/,
    );
    assert.equal(f.calls(), 0);
    f.settings.update({ enabled: true });
    f.service.conversations.patch(f.id, f.turnId, { transcription: "pending" });
    assert.equal(
      f.service.assessments.view(f.id).reason,
      "TRANSCRIPTION_IN_PROGRESS",
    );
    assert.equal(f.calls(), 0);
  } finally {
    f.service.db.close();
  }
});

test("assessment HTTP route requires the local records header and keeps failed regeneration's existing report", async () => {
  let fail = false;
  const f = fixture("gemini", async () =>
    fail
      ? new Response("{}", { status: 503 })
      : response(output(f.turnId, `recording:${f.rid}`), true),
  );
  const server = createApp(f.service).listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = (server.address() as { port: number }).port;
  function call(method: string, headers: Record<string, string> = {}) {
    return new Promise<{ status: number; body: any }>((resolve, reject) => {
      const req = request(
        {
          hostname: "127.0.0.1",
          port,
          method,
          path: `/api/records/${f.id}/assessment`,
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
  }
  try {
    assert.equal((await call("POST")).status, 403);
    assert.equal(
      (
        await call("POST", {
          "X-PET-Records": "1",
          "sec-fetch-site": "cross-site",
        })
      ).status,
      403,
    );
    assert.equal(f.calls(), 0);
    const result = await call("POST", { "X-PET-Records": "1" });
    assert.equal(result.status, 200);
    assert.equal(result.body.report.version, 1);
    fail = true;
    assert.equal((await call("POST", { "X-PET-Records": "1" })).status, 503);
    const restored = await call("GET", { "X-PET-Records": "1" });
    assert.deepEqual(restored.body.report, result.body.report);
  } finally {
    server.close();
    f.service.db.close();
  }
});
