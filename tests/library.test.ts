import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { request as httpRequest } from "node:http";
import { spawnSync } from "node:child_process";
import { crc32 } from "node:zlib";
import ffmpeg from "@ffmpeg-installer/ffmpeg";
import { Service } from "../apps/local-server/service.ts";
import { ProviderSettingsStore } from "../apps/local-server/provider-settings.ts";
import { createApp } from "../apps/local-server/http.ts";
import { PracticeRecords } from "../apps/local-server/records.ts";
import { pcmWav } from "../packages/ai-adapters/gemini-audio.ts";
import type { LibraryQuestion } from "../packages/api-contracts/library.ts";

const png = (color = "green", pixelFormat = "rgb24") => {
  const output = spawnSync(
    ffmpeg.path,
    [
      "-v",
      "error",
      "-f",
      "lavfi",
      "-i",
      `color=${color}:s=320x240`,
      "-frames:v",
      "1",
      "-f",
      "image2pipe",
      "-vcodec",
      "png",
      "-pix_fmt",
      pixelFormat,
      "pipe:1",
    ],
    { windowsHide: true },
  );
  assert.equal(output.status, 0);
  return output.stdout;
};
const picture = png();
// A valid single-frame APNG, as produced by some image editors even for stills.
function singleFrameApng() {
  const still = png("green", "rgba");
  const chunk = (type: string, data: Buffer) => {
    const bytes = Buffer.alloc(data.length + 12);
    bytes.writeUInt32BE(data.length);
    bytes.write(type, 4);
    data.copy(bytes, 8);
    bytes.writeUInt32BE(crc32(bytes.subarray(4, -4)), bytes.length - 4);
    return bytes;
  };
  const animation = Buffer.alloc(8);
  animation.writeUInt32BE(1); // One frame, infinite loop.
  const frame = Buffer.alloc(26);
  frame.writeUInt32BE(still.readUInt32BE(16), 4);
  frame.writeUInt32BE(still.readUInt32BE(20), 8);
  frame.writeUInt16BE(1, 20);
  frame.writeUInt16BE(10, 22);
  let imageOffset = 8;
  while (still.toString("ascii", imageOffset + 4, imageOffset + 8) !== "IDAT")
    imageOffset += still.readUInt32BE(imageOffset) + 12;
  return Buffer.concat([
    still.subarray(0, imageOffset),
    chunk("acTL", animation),
    chunk("fcTL", frame),
    still.subarray(imageOffset),
  ]);
}
const wav = pcmWav(Buffer.alloc(16000), 16000);
const response = () =>
  new Response(
    JSON.stringify({
      status: "completed",
      steps: [
        {
          type: "model_output",
          content: [{ type: "audio", data: wav.toString("base64") }],
        },
      ],
    }),
  );
function fixture(path = ":memory:", fetcher?: typeof fetch) {
  const settings = new ProviderSettingsStore(".local", {}, false);
  settings.update({
    enabled: true,
    adultOrSyntheticOnly: true,
    keys: { gemini: "library-test-key" },
  });
  let calls = 0;
  const service = new Service(
    path,
    settings,
    fetcher ??
      (async () => {
        calls++;
        return response();
      }),
  );
  return { service, settings, calls: () => calls };
}
function question(service: Service, part: 2 | 3 = 2) {
  return service.library.save({
    part,
    title: "My custom question",
    intro: "Please describe the photograph.",
    assetId: service.library.upload(picture).id,
    situation: part === 3 ? "A friend is visiting." : "",
    goal: part === 3 ? "Choose an activity together." : "",
    options: part === 3 ? ["a picnic", "a museum"] : [],
    status: "enabled",
  });
}
const start = (s: Service, q: LibraryQuestion) =>
  s.create(`question:${q.id}`, "device", "single", q.part, "A", false, {
    providerMode: "api",
    adultDataConfirmed: true,
  });

test("library uploads decode real bytes, reject spoofed/oversized data and deduplicate assets", () => {
  const f = fixture();
  try {
    const a = f.service.library.upload(picture),
      b = f.service.library.upload(picture);
    assert.equal(a.id, b.id);
    assert.equal(a.mime, "image/png");
    assert.equal(a.width, 320);
    assert.throws(
      () => f.service.library.upload(Buffer.from("<svg/>")),
      /IMAGE_FORMAT_INVALID/,
    );
    assert.throws(
      () => f.service.library.upload(picture.subarray(0, 30)),
      /IMAGE_DECODE_FAILED/,
    );
    assert.throws(
      () => f.service.library.upload(Buffer.alloc(10 * 1024 * 1024 + 1)),
      /IMAGE_SIZE_LIMIT/,
    );
    assert.equal(f.calls(), 0);
  } finally {
    f.service.db.close();
  }
});

test("library uploads accept single-frame APNG photos and preserve their original bytes", () => {
  const f = fixture();
  try {
    const data = singleFrameApng();
    const preview = f.service.library.upload(data, false);
    assert.equal(preview.mime, "image/png");
    assert.equal(preview.width, 320);
    assert.equal(preview.height, 240);
    assert.throws(
      () => f.service.library.asset(preview.id),
      /ASSET_UNAVAILABLE/,
    );
    const uploaded = f.service.library.upload(data);
    assert.deepEqual(uploaded, preview);
    assert.equal(f.service.library.upload(data).id, uploaded.id);
    assert.deepEqual(
      Buffer.from(f.service.library.asset(uploaded.id).data),
      data,
    );
    assert.equal(f.calls(), 0);
  } finally {
    f.service.db.close();
  }
});

test("independent questions, optimistic edits, archival and set changes preserve session text and original PNG exports", async () => {
  const f = fixture(),
    service = f.service;
  try {
    const q = question(service),
      x = start(service, q),
      s = service.read(x.state.id);
    assert.equal(s.cardId, q.id);
    assert.equal(service.pack(s).p1.length, 0);
    const set = service.library.sets()[0],
      before = service.create(set.id, "device", "single", 2, "A");
    service.library.setQuestion(set.id, q.id, "A", set.version!);
    const setSession = service.create(set.id, "device", "single", 2, "A");
    assert.equal(setSession.state.current.card?.id, q.id);
    assert.notEqual(
      service.pack(service.read(before.state.id)).p2Sides!.A,
      q.id,
    );
    const edited = service.library.save(
      {
        ...q,
        title: "Updated title",
        intro: "New introduction.",
        assetId: service.library.upload(png("blue")).id,
      },
      q.id,
    );
    assert.throws(
      () => service.library.save({ ...q, intro: "Stale tab edit" }, q.id),
      /QUESTION_VERSION_CONFLICT/,
    );
    assert.equal(service.pack(s).p2[q.id].intro, q.intro);
    assert.equal(
      service.pack(service.read(start(service, edited).state.id)).p2[q.id]
        .intro,
      "New introduction.",
    );
    const records = new PracticeRecords(service),
      detail = records.detail(s.id),
      image = detail.assets.find((a) => a.kind === "image")!;
    assert.equal(image.mimeType, "image/png");
    assert.match(image.filename, /\.png$/);
    assert.deepEqual((await records.file(s.id, image.id)).data, picture);
    service.library.save({ ...edited, status: "archived" }, q.id);
    assert.throws(() => start(service, q), /INVALID_SETUP/);
    assert.ok(!service.packs.some((p) => p.id === set.id));
    assert.deepEqual((await records.file(s.id, image.id)).data, picture);
    assert.equal(f.calls(), 0);
  } finally {
    service.db.close();
  }
});

test("drafts allow incomplete data, enabled Part 3 requires matching structured fields and unique options", () => {
  const f = fixture();
  try {
    const draft = f.service.library.save({
      part: 3,
      title: "Draft",
      intro: "",
      assetId: "",
      status: "draft",
      options: [""],
    });
    assert.ok(!f.service.packs.some((p) => p.id === `question:${draft.id}`));
    assert.throws(
      () => f.service.library.save({ ...draft, status: "enabled" }, draft.id),
      /QUESTION_INCOMPLETE/,
    );
    const q = question(f.service, 3);
    assert.throws(
      () =>
        f.service.library.save({ ...q, options: ["Museum", "museum"] }, q.id),
      /QUESTION_INCOMPLETE/,
    );
    const s = f.service.read(start(f.service, q).state.id);
    assert.deepEqual(f.service.pack(s).p3.options, ["a picnic", "a museum"]);
    assert.equal(f.service.pack(s).p3.goal, "Choose an activity together.");
  } finally {
    f.service.db.close();
  }
});

test("speech plans deduplicate across questions, cache metadata edits and keep old audio takes frozen", async () => {
  const f = fixture(),
    service = f.service;
  try {
    const q = question(service),
      profile = f.settings.speechProfile();
    const plan = service.conversations.plan(profile, [q.intro, q.intro]);
    assert.equal(plan.total, 1);
    assert.equal(plan.missing, 1);
    assert.equal(f.calls(), 0);
    const job = service.speechJobs.create(plan, randomUUID());
    assert.equal(service.speechJobs.create(plan, randomUUID()).id, job.id);
    await service.speechJobs.tick();
    assert.equal(service.speechJobs.get(job.id).status, "completed");
    assert.equal(f.calls(), 1);
    const session = service.read(start(service, q).state.id);
    const audio = await service.conversations.speech(
      session,
      q.intro,
      "examiner",
    );
    assert.equal(f.calls(), 1);
    const changed = service.library.save(
      {
        ...q,
        title: "Renamed",
        tags: "food",
        assetId: service.library.upload(png("red")).id,
      },
      q.id,
    );
    assert.equal(
      service.conversations.plan(profile, [changed.intro]).missing,
      0,
    );
    const force = service.speechJobs.create(
      service.conversations.plan(profile, [q.intro]),
      randomUUID(),
      true,
    );
    const duplicateRequest = randomUUID();
    assert.equal(
      service.speechJobs.create(
        service.conversations.plan(profile, [q.intro]),
        duplicateRequest,
        true,
      ).id,
      force.id,
    );
    await service.speechJobs.tick();
    assert.equal(
      service.speechJobs.create(
        service.conversations.plan(profile, [q.intro]),
        duplicateRequest,
        true,
      ).id,
      force.id,
    );
    const latest = service.conversations.cached(profile, q.intro);
    assert.notEqual(latest, audio.id);
    assert.equal(f.calls(), 2);
    assert.equal(
      (await service.conversations.speech(session, q.intro, "examiner")).id,
      audio.id,
    );
    assert.equal(
      (
        await service.conversations.speech(
          service.read(start(service, changed).state.id),
          q.intro,
          "examiner",
        )
      ).id,
      latest,
    );
    service.library.save({ ...changed, intro: "A different task." }, q.id);
    assert.equal(
      service.conversations.plan(profile, ["A different task."]).missing,
      1,
    );
    f.settings.update({ voice: { examiner: "Puck" } });
    assert.equal(
      service.conversations.plan(f.settings.speechProfile(), [q.intro]).missing,
      1,
    );
  } finally {
    service.db.close();
  }
});

test("speech cancellation preserves completed response; config changes fail queue, explicit retries are fresh", async () => {
  let release!: () => void;
  const f = fixture(":memory:", async () => {
    await new Promise<void>((r) => {
      release = r;
    });
    return response();
  });
  try {
    const s = f.service,
      job = s.speechJobs.create(
        s.conversations.plan(f.settings.speechProfile(), ["first", "second"]),
        randomUUID(),
      );
    const tick = s.speechJobs.tick();
    s.speechJobs.cancel(job.id);
    release();
    await tick;
    const cancelled = s.speechJobs.get(job.id);
    assert.equal(cancelled.status, "cancelled");
    assert.equal(cancelled.items[0].status, "ready");
    assert.equal(cancelled.items[1].status, "queued");
    await s.speechJobs.tick();
    assert.equal(s.speechJobs.get(job.id).items[1].attempts, 0);
    const retry = s.speechJobs.retry(job.id, randomUUID());
    f.settings.update({ voice: { examiner: "Puck" } });
    await s.speechJobs.tick();
    assert.equal(s.speechJobs.get(retry.id).status, "failed");
    const next = s.speechJobs.retry(retry.id, randomUUID());
    assert.equal(next.profile.voice, "Puck");
    const run = s.speechJobs.tick();
    release();
    await run;
    assert.equal(s.speechJobs.get(next.id).status, "completed");
  } finally {
    f.service.db.close();
  }
});

test("failed speech is bounded per job and explicit retry can recover without changing text or voice", async () => {
  let calls = 0,
    failing = true;
  const f = fixture(":memory:", async () => {
    calls++;
    return failing ? new Response("temporary", { status: 503 }) : response();
  });
  try {
    const job = f.service.speechJobs.create(
      f.service.conversations.plan(f.settings.speechProfile(), [
        "Please talk about the picture.",
      ]),
      randomUUID(),
    );
    for (let i = 0; i < 3; i++) {
      await f.service.speechJobs.tick();
      const saved = f.service.speechJobs.get(job.id);
      saved.items[0].nextAt = 0;
      f.service.db
        .prepare("UPDATE library_speech_jobs SET data=? WHERE id=?")
        .run(JSON.stringify(saved), saved.id);
    }
    assert.equal(calls, 3);
    assert.equal(f.service.speechJobs.get(job.id).status, "failed");
    await f.service.speechJobs.tick();
    assert.equal(calls, 3);
    failing = false;
    const retry = f.service.speechJobs.retry(job.id, randomUUID());
    await f.service.speechJobs.tick();
    assert.equal(calls, 4);
    assert.equal(f.service.speechJobs.get(retry.id).status, "completed");
  } finally {
    f.service.db.close();
  }
});

test("old examiner messages bind their actual audio on restart even after a new take is generated", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pet-audio-upgrade-")),
    path = join(dir, "test.sqlite");
  let f = fixture(path);
  try {
    const q = question(f.service),
      s = f.service.read(start(f.service, q).state.id);
    s.phase = "PROMPT";
    f.service.save(s);
    const original = await f.service.conversations.speech(
      s,
      q.intro,
      "examiner",
    );
    f.service.conversations.patch(s.id, s.utteranceId, {
      audioId: original.id,
      status: "completed",
    });
    await f.service.conversations.render(
      f.settings.speechProfile(),
      q.intro,
      true,
    );
    f.service.db.exec("DELETE FROM session_speech");
    f.service.db.close();
    f = fixture(path);
    assert.equal(
      (
        await f.service.conversations.speech(
          f.service.read(s.id),
          q.intro,
          "examiner",
        )
      ).id,
      original.id,
    );
    assert.equal(f.calls(), 0);
  } finally {
    f.service.db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("durable queue resumes after restart; migration backs up a legacy DB and stays idempotent", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pet-library-")),
    path = join(dir, "test.sqlite");
  let f = fixture(path);
  try {
    const q = question(f.service),
      oldSession = start(f.service, q).state.id;
    const job = f.service.speechJobs.create(
      f.service.conversations.plan(f.settings.speechProfile(), [q.intro]),
      randomUUID(),
    );
    // Simulate shutdown after a persisted claim and before completion.
    job.status = "running";
    job.items[0].status = "running";
    f.service.db
      .prepare("UPDATE library_speech_jobs SET data=? WHERE id=?")
      .run(JSON.stringify(job), job.id);
    f.service.db.close();
    f = fixture(path);
    assert.equal(f.service.speechJobs.get(job.id).status, "queued");
    await f.service.speechJobs.tick();
    assert.equal(f.service.speechJobs.get(job.id).status, "completed");
    assert.equal(
      f.service.pack(f.service.read(oldSession)).p2[q.id].intro,
      q.intro,
    );
    assert.equal(
      f.service.library.list().filter((x) => x.id === q.id).length,
      1,
    );
    f.service.db.close();
    // Separate fixture resembling a pre-library database, with an old session.
    f = fixture(join(dir, "legacy.sqlite"));
    const old = f.service.create("SET-00", "old", "single", 2, "A");
    f.service.db.exec(
      "DROP TABLE library_meta; DELETE FROM session_content; DELETE FROM library_questions; DELETE FROM library_question_versions; DELETE FROM library_sets;",
    );
    f.service.db.close();
    f = fixture(join(dir, "legacy.sqlite"));
    assert.ok(readdirSync(dir).some((name) => name.includes("before-library")));
    assert.equal(
      f.service.pack(f.service.read(old.state.id)).p2[
        old.state.current.card!.id
      ].intro.length > 0,
      true,
    );
    assert.equal(
      f.service.library.list().filter((q) => q.part === 2 || q.part === 3)
        .length,
      18,
    );
    assert.ok(f.service.library.list().some((q) => q.part === 1));
    assert.ok(f.service.library.list().some((q) => q.part === 4));
    // Simulate the already-shipped phase-one schema, then upgrade text questions once.
    const total = f.service.library.list().length;
    const oldPack = JSON.stringify(
      f.service.pack(f.service.read(old.state.id)),
    );
    f.service.db.exec(
      "DELETE FROM library_meta WHERE key='text-questions-v2'; DELETE FROM library_question_versions WHERE id IN (SELECT id FROM library_questions WHERE json_extract(data,'$.part') IN (1,4)); DELETE FROM library_questions WHERE json_extract(data,'$.part') IN (1,4);",
    );
    const backups = readdirSync(dir).filter((n) =>
      n.includes("before-library"),
    ).length;
    f.service.db.close();
    f = fixture(join(dir, "legacy.sqlite"));
    assert.equal(f.service.library.list().length, total);
    assert.equal(
      JSON.stringify(f.service.pack(f.service.read(old.state.id))),
      oldPack,
    );
    assert.equal(
      readdirSync(dir).filter((n) => n.includes("before-library")).length,
      backups + 1,
    );
    f.service.db.close();
    f = fixture(join(dir, "legacy.sqlite"));
    assert.equal(
      readdirSync(dir).filter((n) => n.includes("before-library")).length,
      backups + 1,
    );
  } finally {
    f.service.db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("HTTP library requires local header, plans do not call model, stale plan rejected before spending", async () => {
  const f = fixture(),
    server = createApp(f.service).listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const request = (path: string, body?: unknown, authenticated = true) =>
    new Promise<{ status: number; json: () => Promise<any> }>(
      (resolve, reject) => {
        const req = httpRequest(
          base + path,
          {
            method: body ? "POST" : "GET",
            headers: {
              host: "127.0.0.1:8787",
              ...(authenticated ? { "X-PET-Library": "1" } : {}),
              "Content-Type": "application/json",
            },
          },
          (res) => {
            const chunks: Buffer[] = [];
            res.on("data", (b) => chunks.push(b));
            res.on("end", () =>
              resolve({
                status: res.statusCode!,
                json: async () => JSON.parse(Buffer.concat(chunks).toString()),
              }),
            );
          },
        );
        req.on("error", reject);
        req.end(body ? JSON.stringify(body) : undefined);
      },
    );
  try {
    const forbidden = await request("/api/library/questions", undefined, false);
    assert.equal(forbidden.status, 403);
    const q = question(f.service);
    const scope = { questionIds: [q.id] },
      plan = await (await request("/api/library/speech/plan", scope)).json();
    assert.ok(plan.items, JSON.stringify(plan));
    assert.equal(f.calls(), 0);
    f.service.library.save({ ...q, intro: "Edited after preview." }, q.id);
    const stale = await request("/api/library/speech/jobs", {
      ...scope,
      configVersion: plan.configVersion,
      keys: plan.items.map((i: { key: string }) => i.key),
      requestId: randomUUID(),
    });
    assert.equal(stale.status, 409);
    assert.equal(f.calls(), 0);
    const all = await (
      await request("/api/library/speech/plan", { all: true })
    ).json();
    assert.ok(all.total > 78); // Both A/B pictures, fixed questions and followups.
    const setup = {
      setId: `question:${q.id}`,
      mode: "single",
      part: 2,
      side: "A",
      deviceId: "test",
      providerMode: "api",
      adultDataConfirmed: true,
      requirePrepared: true,
      configVersion: f.settings.view().configVersion,
    };
    const notReady = await request("/api/sessions", setup);
    assert.equal(notReady.status, 409);
    assert.equal(
      (
        f.service.db.prepare("SELECT count(*) n FROM sessions").get() as {
          n: number;
        }
      ).n,
      0,
    );
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    f.service.db.close();
  }
});
