import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { request } from "node:http";
import { once } from "node:events";
import { spawnSync } from "node:child_process";
import ffmpeg from "@ffmpeg-installer/ffmpeg";
import { unzipSync, strFromU8 } from "fflate";
import { Service } from "../apps/local-server/service.ts";
import { PracticeRecords } from "../apps/local-server/records.ts";
import { ProviderSettingsStore } from "../apps/local-server/provider-settings.ts";
import { createApp } from "../apps/local-server/http.ts";
import { pcmWav } from "../packages/ai-adapters/gemini-audio.ts";

const wav = pcmWav(Buffer.alloc(16000), 16000);
function fixture() {
  const service = new Service(
    ":memory:",
    new ProviderSettingsStore(".local", {}, false),
    async () => {
      throw Error("No provider calls allowed");
    },
  );
  const records = new PracticeRecords(service),
    created = service.create("SET-00", "private-device", "single", 2, "A");
  const s = service.read(created.state.id);
  s.phase = "PROMPT";
  service.save(s);
  const prompt = service.conversations.list(s.id)[0];
  service.db
    .prepare("INSERT INTO speech_assets VALUES(?,?,?,?,?)")
    .run("test-prompt", wav, prompt.text, "test-model", "test-voice");
  service.conversations.patch(s.id, prompt.id, {
    audioId: "test-prompt",
    status: "completed",
  });
  const rid = randomUUID(),
    turn = {
      id: s.turnId,
      questionId: s.cardId,
      part: 2,
      status: "answered" as const,
      text: "I can see a child writing.",
      recordingIds: [rid],
      synthetic: false,
      excluded: false,
      followup: false,
    };
  service.db
    .prepare(
      "INSERT INTO recordings(id,session,turn,mime,finalized,count,duration,synthetic) VALUES(?,?,?,?,1,1,500,0)",
    )
    .run(rid, s.id, turn.id, "audio/wav");
  service.db
    .prepare("INSERT INTO chunks VALUES(?,?,?,?)")
    .run(rid, 0, "fixture", wav);
  s.turns.push(turn);
  s.phase = "FINISHED";
  service.save(s);
  return { service, records, id: s.id, rid, token: created.token };
}

test("record library keeps old sessions without exposing credentials and excludes deleted records", () => {
  const f = fixture();
  try {
    let summaries = f.records.list();
    assert.equal(summaries.length, 1);
    assert.equal(summaries[0].timeSource, "session");
    assert.equal(summaries[0].recordingCount, 1);
    assert.equal(summaries[0].durationMs, 500);
    assert.equal(summaries[0].status, "completed");
    assert.ok(!JSON.stringify(summaries).includes(f.token));
    assert.ok(!JSON.stringify(summaries).includes("private-device"));
    f.service.db
      .prepare("UPDATE sessions SET created_at=NULL,updated_at=NULL WHERE id=?")
      .run(f.id);
    assert.equal(f.records.list()[0].timeSource, "message");
    f.service.db
      .prepare("DELETE FROM conversation_messages WHERE session=?")
      .run(f.id);
    assert.equal(f.records.list()[0].createdAt, null);
    const reconstructed = f.records.detail(f.id).entries;
    assert.equal(reconstructed[0].source, "reconstructed-script");
    assert.equal(reconstructed[1].questionText, reconstructed[0].text);
    f.service.delete(f.id);
    assert.deepEqual(f.records.list(), []);
    assert.throws(() => f.records.detail(f.id), /SESSION_UNAVAILABLE/);
  } finally {
    f.service.db.close();
  }
});

test("Part 3 exports keep the task once and retain every candidate turn", () => {
  const f = fixture();
  try {
    const { state } = f.service.create("SET-00", "d", "single", 3, "A", true);
    const s = f.service.read(state.id);
    const questionId = f.service.pack(s).p3.id;
    s.phase = "PROMPT";
    f.service.save(s);
    s.turns = ["I prefer the bus.", "Yes, it is cheaper."].map((text, i) => ({
      id: `discussion-${i}`,
      part: 3,
      questionId,
      status: "answered" as const,
      text,
      recordingIds: [],
      synthetic: true,
      excluded: false,
      followup: false,
    }));
    s.phase = "FINISHED";
    f.service.save(s);
    const prompt = f.service.pack(s).p3.intro;
    const verify = () => {
      const detail = f.records.detail(s.id);
      const markdown = f.records.markdown(detail);
      assert.equal(markdown.split(prompt).length - 1, 1);
      assert.ok(!markdown.includes(`题目：${prompt}`));
      assert.equal(
        detail.entries.filter((e) => e.role === "candidate").length,
        2,
      );
      for (const t of s.turns) assert.ok(markdown.includes(t.text));
      // Keep the task association in machine-readable exports.
      assert.ok(detail.entries.every((e) => e.questionText === prompt));
    };
    verify();
    // Older records have turns without conversation_messages.
    f.service.db
      .prepare("DELETE FROM conversation_messages WHERE session=?")
      .run(s.id);
    verify();
    // Existing examiner context must also prevent duplicate reconstruction.
    f.service.conversations.put(s.id, {
      id: "discussion-prompt",
      role: "examiner",
      part: 3,
      questionId,
      text: prompt,
      source: "script",
      status: "completed",
      createdAt: Date.now(),
      playedMs: 0,
      recordingIds: [],
    });
    verify();
    assert.equal(
      f.records.markdown(f.records.detail(f.id)).includes("题目："),
      true,
    );
  } finally {
    f.service.db.close();
  }
});

test("assessment ZIP maps all audio and images to dialogue, preserves bytes and never contains tokens", async () => {
  const f = fixture();
  try {
    const bundle = await f.records.bundle(f.id, "original"),
      files = unzipSync(bundle.data),
      manifest = JSON.parse(strFromU8(files["manifest.json"]));
    assert.ok(files["conversation.md"]);
    assert.ok(files["assessment-guide.md"]);
    assert.equal(manifest.schemaVersion, 1);
    assert.equal(manifest.audioFormat, "original");
    assert.equal(manifest.entries.length, 2);
    assert.equal(manifest.assets.length, 3);
    for (const asset of manifest.assets) {
      assert.ok(files[asset.filename]);
      assert.equal(
        asset.sha256,
        createHash("sha256").update(files[asset.filename]).digest("hex"),
      );
      assert.ok(!asset.filename.includes(".."));
    }
    const candidate = manifest.entries.find((e: any) => e.role === "candidate"),
      file = manifest.assets.find((a: any) => a.id === candidate.assetIds[0]);
    assert.deepEqual(Buffer.from(files[file.filename]), wav);
    assert.ok(candidate.questionText);
    assert.ok(manifest.parts[0].imageAssetId);
    assert.ok(!strFromU8(files["manifest.json"]).includes(f.token));
    assert.ok(!strFromU8(files["manifest.json"]).includes("private-device"));
    assert.ok(strFromU8(files["conversation.md"]).includes(file.filename));
  } finally {
    f.service.db.close();
  }
});

test("exports distinguish excluded, synthetic, unsubmitted and incomplete recordings", async () => {
  const f = fixture();
  try {
    const s = f.service.read(f.id);
    s.turns[0].excluded = true;
    s.turns.push({
      ...s.turns[0],
      id: "synthetic-turn",
      synthetic: true,
      excluded: false,
      recordingIds: ["synthetic-recording"],
    });
    f.service.save(s);
    f.service.db
      .prepare(
        "INSERT INTO recordings(id,session,turn,mime,finalized,count,duration,synthetic) VALUES(?,?,?,?,1,1,500,1)",
      )
      .run("synthetic-recording", f.id, "synthetic-turn", "text/x-synthetic");
    f.service.db
      .prepare("INSERT INTO chunks VALUES(?,?,?,?)")
      .run("synthetic-recording", 0, "fixture", Buffer.from("NOT-REAL-AUDIO"));
    f.service.db
      .prepare(
        "INSERT INTO recordings(id,session,turn,mime,finalized,count,duration,synthetic) VALUES(?,?,?,?,1,1,500,0)",
      )
      .run("orphan-recording", f.id, "unsubmitted-turn", "audio/wav");
    f.service.db
      .prepare("INSERT INTO chunks VALUES(?,?,?,?)")
      .run("orphan-recording", 0, "fixture", wav);
    f.service.db
      .prepare(
        "INSERT INTO recordings(id,session,turn,mime,finalized,synthetic) VALUES(?,?,?,?,0,0)",
      )
      .run("incomplete-recording", f.id, "unfinished-turn", "audio/webm");
    const detail = f.records.detail(f.id);
    assert.equal(detail.incompleteRecordingCount, 1);
    assert.equal(
      detail.entries.find((e) => e.id === s.turns[0].id)?.excluded,
      true,
    );
    assert.equal(
      detail.entries.find((e) => e.id === "synthetic-turn")?.synthetic,
      true,
    );
    assert.equal(
      detail.entries.find((e) => e.status === "not-submitted")?.excluded,
      true,
    );
    assert.ok(
      !detail.assets.some(
        (a) => a.id.includes("synthetic") || a.id.includes("incomplete"),
      ),
    );
    const files = unzipSync((await f.records.bundle(f.id, "original")).data);
    assert.ok(
      !Object.values(files).some((bytes) =>
        Buffer.from(bytes).includes(Buffer.from("NOT-REAL-AUDIO")),
      ),
    );
  } finally {
    f.service.db.close();
  }
});

test("WAV export decodes WebM bytes, preserves original download and rejects cross-session assets", async () => {
  const f = fixture();
  try {
    const result = spawnSync(
      ffmpeg.path,
      [
        "-v",
        "error",
        "-i",
        "pipe:0",
        "-c:a",
        "libopus",
        "-f",
        "webm",
        "pipe:1",
      ],
      { input: wav, windowsHide: true, timeout: 10000 },
    );
    assert.equal(result.status, 0);
    f.service.db
      .prepare("UPDATE recordings SET mime='audio/webm;codecs=opus' WHERE id=?")
      .run(f.rid);
    f.service.db
      .prepare("UPDATE chunks SET data=? WHERE recording=?")
      .run(result.stdout, f.rid);
    const original = await f.records.file(
      f.id,
      `recording:${f.rid}`,
      "original",
    );
    assert.match(original.filename, /\.webm$/);
    assert.deepEqual(original.data, result.stdout);
    const converted = await f.records.file(f.id, `recording:${f.rid}`, "wav");
    assert.match(converted.filename, /\.wav$/);
    assert.equal(converted.mimeType, "audio/wav");
    assert.equal(converted.data.subarray(0, 4).toString(), "RIFF");
    const other = f.service.create("SET-00", "d", "single", 1, "A").state.id;
    await assert.rejects(
      f.records.file(other, `recording:${f.rid}`),
      /ASSET_UNAVAILABLE/,
    );
    const pending = f.records.file(f.id, `recording:${f.rid}`, "wav");
    f.service.delete(f.id);
    await assert.rejects(pending, /SESSION_UNAVAILABLE/);
  } finally {
    f.service.db.close();
  }
});

test("local records HTTP requires custom same-origin access and serves downloadable files", async () => {
  const f = fixture(),
    server = createApp(f.service).listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = (server.address() as { port: number }).port;
  const get = (path: string, extra: Record<string, string> = {}) =>
    new Promise<{ status: number; headers: any; body: Buffer }>(
      (resolve, reject) => {
        const req = request(
          {
            hostname: "127.0.0.1",
            port,
            path,
            headers: { Host: "127.0.0.1:8787", ...extra },
          },
          (res) => {
            const chunks: Buffer[] = [];
            res.on("data", (b) => chunks.push(b));
            res.on("end", () =>
              resolve({
                status: res.statusCode!,
                headers: res.headers,
                body: Buffer.concat(chunks),
              }),
            );
          },
        );
        req.on("error", reject);
        req.end();
      },
    );
  try {
    assert.equal((await get("/api/records")).status, 403);
    assert.equal(
      (
        await get("/api/records", {
          "X-PET-Records": "1",
          Origin: "https://example.com",
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await get("/api/records", {
          "X-PET-Records": "1",
          "Sec-Fetch-Site": "cross-site",
        })
      ).status,
      403,
    );
    const list = await get("/api/records", { "X-PET-Records": "1" });
    assert.equal(list.status, 200);
    assert.equal(JSON.parse(list.body.toString()).length, 1);
    const audio = await get(
      `/api/records/${f.id}/files/${encodeURIComponent(`recording:${f.rid}`)}?download=1`,
      { "X-PET-Records": "1" },
    );
    assert.equal(audio.status, 200);
    assert.match(
      audio.headers["content-disposition"],
      /attachment; filename=.*\.wav/,
    );
    assert.deepEqual(audio.body, wav);
    assert.equal(
      (
        await get(`/api/records/${f.id}/export?format=bad`, {
          "X-PET-Records": "1",
        })
      ).status,
      422,
    );
    f.service.delete(f.id);
    assert.equal(
      (await get(`/api/records/${f.id}`, { "X-PET-Records": "1" })).status,
      404,
    );
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
    f.service.db.close();
  }
});
