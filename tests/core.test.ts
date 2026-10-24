import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, unlinkSync, rmdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Service } from "../apps/local-server/service.ts";
import { digest } from "../apps/local-server/service.ts";
import {
  allowed,
  completion,
  createSession,
  current,
  reduce,
  type Session,
  type SetPack,
} from "../packages/exam-core/index.ts";
import {
  assertProviderGate,
  validateEvidence,
  validatePartner,
  validateSpeech,
} from "../packages/ai-adapters/index.ts";
const packs: SetPack[] = JSON.parse(
  readFileSync("content/private/pack.json", "utf8"),
).sets;
test("T16: restart retains committed snapshot and event receipt", () => {
  const dir = mkdtempSync(join(tmpdir(), "pet-local-test-")),
    path = join(dir, "state.sqlite");
  let svc = new Service(path);
  const x = svc.create("SET-00", "d", "full", 1, "A");
  const s = svc.read(x.state.id),
    e = ev(s, "PLAYBACK_COMPLETED", { utteranceId: s.utteranceId });
  const first = svc.event(s.id, e);
  svc.db.close();
  svc = new Service(path);
  assert.equal(svc.authorize(s.id, x.token).revision, first.state.revision);
  assert.equal(svc.event(s.id, e).duplicate, true);
  svc.db.close();
  unlinkSync(path);
  rmdirSync(dir);
});
test("T27/T28/T29: chunk manifests, corruption rejected, abandoned recorder never concatenates with new instance", () => {
  const svc = new Service(":memory:");
  const x = svc.create("SET-00", "d", "single", 1, "A");
  let s = svc.read(x.state.id);
  svc.event(s.id, ev(s, "PLAYBACK_COMPLETED", { utteranceId: s.utteranceId }));
  s = svc.read(s.id);
  svc.event(s.id, ev(s, "ANSWER_STARTED", { turnId: s.turnId }));
  s = svc.read(s.id);
  const rid = crypto.randomUUID(),
    r = svc.startRecording(s.id, "d", s.epoch, "audio/webm", false, rid);
  assert.equal(
    svc.startRecording(s.id, "d", s.epoch, "audio/webm", false, rid)
      .recordingId,
    rid,
  );
  assert.throws(
    () =>
      svc.startRecording(
        s.id,
        "d",
        s.epoch,
        "audio/webm",
        false,
        crypto.randomUUID(),
      ),
    /ACTIVE_RECORDING_EXISTS/,
  );
  const bytes = Buffer.concat([
    Buffer.from([0x1a, 0x45, 0xdf, 0xa3]),
    Buffer.alloc(700),
  ]);
  svc.chunk(r.recordingId, 1, bytes, digest(bytes));
  assert.throws(
    () => svc.finalize(r.recordingId, 2, 1000),
    /RECORDING_INCOMPLETE/,
  );
  svc.chunk(r.recordingId, 0, bytes, digest(bytes));
  assert.throws(
    () => svc.finalize(r.recordingId, 2, 1000),
    /AUDIO_DECODE_FAILED/,
  );
  assert.equal(svc.read(s.id).turns.length, 0);
  svc.abandonIncomplete(s.id, "d");
  assert.throws(
    () => svc.finalize(r.recordingId, 2, 1000),
    /RECORDING_ABANDONED/,
  );
  assert.notEqual(
    svc.startRecording(
      s.id,
      "d",
      s.epoch,
      "audio/webm",
      false,
      crypto.randomUUID(),
    ).recordingId,
    rid,
  );
  svc.db.close();
});
function ev(s: Session, type: string, payload: Record<string, unknown> = {}) {
  return {
    eventId: crypto.randomUUID(),
    deviceId: s.deviceId,
    revision: s.revision,
    epoch: s.epoch,
    type,
    payload,
  };
}
function step(
  s: Session,
  p: SetPack,
  type: string,
  payload: Record<string, unknown> = {},
  internal = false,
) {
  return reduce(s, ev(s, type, payload), p, internal);
}
test("T14/T16/T28: synthetic recording finalize, submission retry and real evidence boundary", () => {
  const svc = new Service(":memory:");
  const x = svc.create("SET-00", "d", "single", 1, "A", true);
  let s = svc.read(x.state.id);
  svc.event(s.id, ev(s, "PLAYBACK_COMPLETED", { utteranceId: s.utteranceId }));
  s = svc.read(s.id);
  svc.event(s.id, ev(s, "ANSWER_STARTED", { turnId: s.turnId }));
  s = svc.read(s.id);
  const r = svc.startRecording(s.id, "d", s.epoch, "text/x-synthetic", true),
    b = Buffer.from("Synthetic answer");
  svc.chunk(r.recordingId, 0, b, digest(b));
  assert.equal(svc.chunk(r.recordingId, 0, b, digest(b)).duplicate, true);
  assert.throws(
    () => svc.finalize(r.recordingId, 1, Number.NaN),
    /RECORDING_INCOMPLETE/,
  );
  assert.throws(
    () => svc.finalize(r.recordingId, 1, 1000.5),
    /RECORDING_INCOMPLETE/,
  );
  svc.finalize(r.recordingId, 1, 1000);
  const e = ev(s, "ANSWER_SUBMITTED", {
    turnId: s.turnId,
    questionId: current(s, svc.pack(s)).questionId,
    recordingIds: [r.recordingId],
    text: "Synthetic answer",
  });
  const raw = structuredClone(e);
  const first = svc.submit(s.id, e);
  assert.deepEqual(e, raw);
  assert.equal(svc.submit(s.id, raw).duplicate, true);
  assert.equal(svc.read(s.id).turns.length, 1);
  assert.equal(svc.read(s.id).turns[0].synthetic, true);
  assert.throws(
    () => svc.submit(s.id, { ...raw, payload: { recordingIds: [] } }),
    /EVENT_PAYLOAD_CONFLICT/,
  );
  assert.equal(first.state.completion.evidenceComplete, false);
  svc.db.close();
});
function auto(s: Session, p: SetPack) {
  const c = current(s, p);
  switch (s.phase) {
    case "WAIT_IMAGE":
      return step(s, p, "IMAGE_DECODED", {
        cardId: c.card!.id,
        hash: c.card!.asset.sha256,
        displayRevision: s.displayRevision,
      });
    case "WAIT_READY":
      return step(s, p, "IMAGE_CONFIRMED", {
        cardId: c.card!.id,
        hash: c.card!.asset.sha256,
        displayRevision: s.displayRevision,
      });
    case "PROMPT":
    case "PARTNER_PLAYING":
      return step(s, p, "PLAYBACK_COMPLETED", { utteranceId: s.utteranceId });
    case "AWAITING_ANSWER":
      return step(s, p, "ANSWER_STARTED", { turnId: s.turnId });
    case "RECORDING":
      return step(
        s,
        p,
        "ANSWER_SUBMITTED",
        {
          turnId: s.turnId,
          questionId: c.questionId,
          synthetic: true,
          recordingIds: ["fixture"],
        },
        true,
      );
    case "PARTNER_PENDING":
      return step(
        s,
        p,
        "PARTNER_VALIDATED",
        { text: "What do you think?" },
        true,
      );
    default:
      throw Error(s.phase);
  }
}
test("T50: all 12 fixed paths retain set/card, 18 assets covered, followups separate", () => {
  const cards = new Set<string>();
  for (const p of packs)
    for (const side of ["A", "B"] as const) {
      let s = createSession(crypto.randomUUID(), p, "d", "full", 1, side);
      let iterations = 0;
      while (s.phase !== "FINISHED") {
        assert.ok(iterations++ < 150);
        const c = current(s, p);
        if (c.card) cards.add(c.card.id);
        if (
          s.part === 3 &&
          s.phase === "AWAITING_ANSWER" &&
          s.turns.some((t) => t.part === 3)
        ) {
          s = step(s, p, "DISCUSSION_END_REQUESTED");
          s = step(s, p, "DISCUSSION_END_CONFIRMED");
        } else s = auto(s, p);
      }
      assert.equal(s.turns.filter((t) => !t.followup).length, 15);
      assert.equal(completion(s, p).allSelectedQuestionsAnswered, true);
      assert.equal(completion(s, p).evidenceComplete, false);
      assert.equal(new Set(s.turns.map((t) => t.id)).size, s.turns.length);
      assert.equal(s.cardId, `P2-${p.id.slice(-2)}${side}`);
    }
  assert.equal(cards.size, 18);
});
test("T02/T03/T04/T08: exact image identity gate and full P3 introduction", () => {
  const p = packs[0];
  let s = createSession("s", p, "d", "single", 3, "A");
  assert.throws(() =>
    step(s, p, "IMAGE_CONFIRMED", {
      cardId: p.p3.id,
      hash: p.p3.asset.sha256,
      displayRevision: s.displayRevision,
    }),
  );
  assert.throws(() =>
    step(s, p, "IMAGE_DECODED", {
      cardId: p.p3.id,
      hash: "bad",
      displayRevision: s.displayRevision,
    }),
  );
  s = auto(s, p);
  s = auto(s, p);
  assert.equal(s.phase, "PROMPT");
  assert.equal(current(s, p).text, p.p3.intro);
  assert.match(current(s, p).text, /museum/);
  assert.match(current(s, p).text, /All right\? Now, talk together\./);
  assert.throws(() => step(s, p, "ANSWER_STARTED", { turnId: s.turnId }));
});
test("T09/T10/T13/T18: pause epoch rejects old playback and partner result; unique next turn", () => {
  const p = packs[0];
  let s = createSession("s", p, "d", "single", 3, "A");
  while (s.phase !== "RECORDING") s = auto(s, p);
  s = auto(s, p);
  const submitted = s.turnId,
    old = ev(s, "PARTNER_VALIDATED", { text: "late" });
  s = step(s, p, "PAUSE");
  assert.throws(() => reduce(s, old, p, true));
  s = step(s, p, "RESUME");
  assert.notEqual(s.turnId, submitted);
  s = auto(s, p);
  s = auto(s, p);
  assert.equal(new Set(s.turns.map((t) => t.id)).size, 2);
  assert.equal(s.phase, "PARTNER_PENDING");
});
test("T14/T15/T16/T18: durable service idempotency before revision, stale stop accepted", () => {
  const svc = new Service(":memory:");
  const x = svc.create("SET-00", "d", "full", 1, "A"),
    id = x.state.id;
  let s = svc.read(id);
  const e = ev(s, "PLAYBACK_COMPLETED", { utteranceId: s.utteranceId });
  const first = svc.event(id, e);
  assert.deepEqual(svc.event(id, e).state, first.state);
  assert.throws(
    () => svc.event(id, { ...e, payload: { utteranceId: "different" } }),
    /EVENT_PAYLOAD_CONFLICT/,
  );
  s = svc.read(id);
  const pause = ev(s, "PAUSE");
  pause.revision = 0;
  assert.equal(svc.event(id, pause).state.phase, "PAUSED");
  svc.db.close();
});
test("T19/T25/T26/T27/T45: owner, device, internal results, missing recording and tombstone", () => {
  const svc = new Service(":memory:");
  const x = svc.create("SET-00", "d", "single", 2, "B"),
    s = svc.read(x.state.id);
  assert.throws(() => svc.authorize(s.id, "wrong"), /SESSION_UNAVAILABLE/);
  assert.throws(() =>
    svc.event(s.id, ev(s, "PARTNER_VALIDATED", { text: "forged" })),
  );
  assert.throws(
    () => svc.event(s.id, { ...ev(s, "PAUSE"), deviceId: "old" }),
    /DEVICE_TAKEN_OVER/,
  );
  assert.throws(
    () => svc.submit(s.id, ev(s, "ANSWER_SUBMITTED", { recordingIds: [] })),
    /RECORDING_INCOMPLETE/,
  );
  svc.delete(s.id);
  svc.runJobs();
  assert.throws(() => svc.read(s.id));
  assert.equal(
    (
      svc.db.prepare("SELECT deleted FROM sessions WHERE id=?").get(s.id) as {
        deleted: number;
      }
    ).deleted,
    1,
  );
  svc.db.close();
});
test("T20/T21/T38/T39: synthetic, excluded and nonexistent evidence cannot become assessment", () => {
  assert.throws(() =>
    validateEvidence(
      [{ id: "t", text: "real words", synthetic: true, excluded: false }],
      [{ turnId: "t", quote: "real" }],
    ),
  );
  assert.throws(() =>
    validateEvidence(
      [{ id: "t", text: "real words", synthetic: false, excluded: false }],
      [{ turnId: "t", quote: "invented" }],
    ),
  );
  assert.throws(() =>
    validateEvidence([], [{ turnId: "partner", quote: "hello" }]),
  );
  assert.throws(() =>
    assertProviderGate({
      enabled: false,
      adultOrSyntheticOnly: true,
      dataConfigurationVerified: true,
      apiKeyAvailable: true,
    }),
  );
  assert.throws(() =>
    validateSpeech("Approved text.", "Approved text. Next question?"),
  );
  assert.throws(() =>
    validatePartner(
      {
        schema_version: 1,
        role: "candidate_b",
        reply_text: "Try swimming",
        used_option_ids: ["swimming"],
        move: "compare",
        evidence_turn_ids: [],
        needs_clarification: false,
      },
      ["bus"],
      [],
    ),
  );
});
test("1000 generated event sequences preserve rejected state and unique turns", () => {
  for (let seed = 1; seed <= 1000; seed++) {
    const p = packs[seed % 6];
    let s = createSession(`s${seed}`, p, "d", "full", 1, seed % 2 ? "A" : "B"),
      random = seed;
    for (let i = 0; i < 40; i++) {
      random = (random * 1664525 + 1013904223) >>> 0;
      if (random % 5 === 0) {
        const before = JSON.stringify(s);
        assert.throws(() =>
          step(s, p, "MODEL_NEXT_QUESTION", { next: "other set" }),
        );
        assert.equal(JSON.stringify(s), before);
      } else if (s.phase === "PAUSED") s = step(s, p, "RESUME");
      else if (random % 7 === 0 && s.phase !== "FINISHED")
        s = step(s, p, "PAUSE");
      else if (s.phase === "PARTNER_PENDING") {
        s = step(s, p, "DISCUSSION_END_REQUESTED");
        s = step(s, p, "DISCUSSION_END_CONFIRMED");
      } else if (s.phase !== "FINISHED") s = auto(s, p);
      assert.equal(new Set(s.turns.map((t) => t.id)).size, s.turns.length);
      assert.equal(s.setId, p.id);
      assert.ok(s.revision >= 0);
      assert.equal(allowed(s).includes("MODEL_NEXT_QUESTION"), false);
    }
  }
});
