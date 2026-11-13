import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Service, digest } from "../apps/local-server/service.ts";
import { PracticeRecords } from "../apps/local-server/records.ts";
import { ProviderSettingsStore } from "../apps/local-server/provider-settings.ts";
import { current } from "../packages/exam-core/index.ts";
import type { ConversationMessage } from "../packages/api-contracts/providers.ts";

function fixture(part: number) {
  const service = new Service(
    ":memory:",
    new ProviderSettingsStore(".local", {}, false),
  );
  const { state } = service.create(
    "SET-00",
    "test-device",
    "single",
    part,
    "A",
    true,
  );
  const id = state.id;
  const act = (type: string, payload: Record<string, unknown> = {}) => {
    const s = service.read(id);
    return service.event(id, {
      eventId: randomUUID(),
      deviceId: s.deviceId,
      epoch: s.epoch,
      revision: s.revision,
      type,
      payload,
    });
  };
  const finish = (skipFirst = false) => {
    const expected: string[] = [];
    while (service.read(id).phase !== "FINISHED") {
      let s = service.read(id);
      expected.push(s.utteranceId, s.turnId);
      act("TEXT_ACKNOWLEDGED", { utteranceId: s.utteranceId });
      const questionId = current(s, service.pack(s)).questionId;
      if (skipFirst && expected.length === 2) {
        act("QUESTION_SKIPPED", { turnId: s.turnId, questionId });
        continue;
      }
      act("ANSWER_STARTED", { turnId: s.turnId });
      s = service.read(id);
      const recording = service.startRecording(
        id,
        s.deviceId,
        s.epoch,
        "text/x-synthetic",
        true,
      );
      const text = `Answer to ${questionId}${s.followup ? " follow-up" : ""}`;
      const bytes = Buffer.from(text);
      service.chunk(recording.recordingId, 0, bytes, digest(bytes));
      service.finalize(recording.recordingId, 1, 1000);
      service.submit(id, {
        eventId: randomUUID(),
        deviceId: s.deviceId,
        epoch: s.epoch,
        revision: s.revision,
        type: "ANSWER_SUBMITTED",
        payload: {
          turnId: s.turnId,
          questionId,
          recordingIds: [recording.recordingId],
          text,
        },
      });
    }
    return expected;
  };
  return { service, id, act, finish };
}

function storedMessages(service: Service, id: string): ConversationMessage[] {
  return (
    service.db
      .prepare(
        "SELECT data FROM conversation_messages WHERE session=? ORDER BY seq",
      )
      .all(id) as { data: string }[]
  ).map((r) => JSON.parse(r.data));
}

function restoreLegacyOrder(service: Service, id: string) {
  const messages = storedMessages(service, id);
  for (const answer of messages.filter((m) => m.role === "candidate")) {
    const index = messages.indexOf(answer);
    if (messages[index + 1]?.role === "examiner")
      [messages[index], messages[index + 1]] = [messages[index + 1], answer];
  }
  service.db
    .prepare("DELETE FROM conversation_messages WHERE session=?")
    .run(id);
  for (const message of messages) service.conversations.put(id, message);
}

for (const part of [1, 4]) {
  test(`Part ${part} persists each answer before the next question, including follow-ups`, () => {
    const f = fixture(part);
    try {
      const expected = f.finish();
      assert.ok(f.service.read(f.id).turns.some((t) => t.followup));
      assert.deepEqual(
        storedMessages(f.service, f.id).map((m) => m.id),
        expected,
      );
      assert.deepEqual(
        f.service.view(f.service.read(f.id)).messages.map((m) => m.id),
        expected,
      );
      // Syncing again must preserve both order and message count.
      f.service.save(f.service.read(f.id));
      assert.deepEqual(
        storedMessages(f.service, f.id).map((m) => m.id),
        expected,
      );
    } finally {
      f.service.db.close();
    }
  });

  test(`Part ${part} repairs historical ordering in the session and record exports`, () => {
    const f = fixture(part);
    try {
      f.finish();
      const expected = storedMessages(f.service, f.id);
      restoreLegacyOrder(f.service, f.id);
      assert.notDeepEqual(storedMessages(f.service, f.id), expected);
      assert.deepEqual(f.service.conversations.list(f.id), expected);
      assert.deepEqual(f.service.view(f.service.read(f.id)).messages, expected);
      const records = new PracticeRecords(f.service);
      const detail = records.detail(f.id);
      assert.deepEqual(
        detail.entries.map((e) => e.id),
        expected.map((m) => m.id),
      );
      const markdown = records.markdown(detail);
      let offset = 0;
      for (const message of expected) {
        const index = markdown.indexOf(message.text, offset);
        assert.ok(
          index >= offset,
          `Missing or misplaced message: ${message.id}`,
        );
        offset = index + message.text.length;
      }
      // Corrections update the same answer without moving it or its recording.
      const answer = expected.find((m) => m.role === "candidate")!;
      f.service.conversations.patch(f.id, answer.id, {
        text: "Corrected transcript",
      });
      const corrected = f.service.conversations.list(f.id);
      assert.deepEqual(
        corrected.map((m) => m.id),
        expected.map((m) => m.id),
      );
      assert.deepEqual(
        corrected.find((m) => m.id === answer.id)?.recordingIds,
        answer.recordingIds,
      );
    } finally {
      f.service.db.close();
    }
  });
}

test("skipping a question logs the skipped turn before the next prompt", () => {
  const f = fixture(1);
  try {
    const expected = f.finish(true);
    assert.equal(f.service.read(f.id).turns[0].status, "skipped");
    assert.deepEqual(
      storedMessages(f.service, f.id).map((m) => m.id),
      expected,
    );
    restoreLegacyOrder(f.service, f.id);
    assert.deepEqual(
      f.service.conversations.list(f.id).map((m) => m.id),
      expected,
    );
  } finally {
    f.service.db.close();
  }
});

test("historical repair keeps repeated prompts after pause/resume before their answer", () => {
  const f = fixture(1);
  try {
    f.act("PAUSE");
    f.act("RESUME");
    f.finish();
    const expected = storedMessages(f.service, f.id);
    assert.deepEqual(
      expected.slice(0, 3).map((m) => m.role),
      ["examiner", "examiner", "candidate"],
    );
    restoreLegacyOrder(f.service, f.id);
    assert.deepEqual(f.service.conversations.list(f.id), expected);
  } finally {
    f.service.db.close();
  }
});

test("partner and Live messages retain their order regardless of transcript timestamps", () => {
  const f = fixture(3);
  try {
    const s = f.service.read(f.id);
    const messages: ConversationMessage[] = [
      { id: s.utteranceId, role: "examiner", source: "script" },
      { id: s.turnId, role: "candidate", source: "transcript" },
      { id: `${f.id}:partner:2`, role: "partner", source: "model" },
      {
        id: `${f.id}:live:${randomUUID()}`,
        role: "candidate",
        source: "live-transcript",
      },
      { id: "live-partner-output", role: "partner", source: "live-transcript" },
    ].map(
      (m, index) =>
        ({
          ...m,
          part: 3,
          questionId: f.service.pack(s).p3.id,
          text: `Message ${index}`,
          status: "completed",
          createdAt: 100 - index,
          playedMs: 0,
          recordingIds: [],
        }) as ConversationMessage,
    );
    for (const m of messages) f.service.conversations.put(f.id, m);
    assert.deepEqual(f.service.conversations.list(f.id), messages);
  } finally {
    f.service.db.close();
  }
});
