import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { once } from "node:events";
import { request as httpRequest } from "node:http";
import ExcelJS from "exceljs";
import { zipSync, unzipSync, strToU8, strFromU8 } from "fflate";
import { Service } from "../apps/local-server/service.ts";
import { ProviderSettingsStore } from "../apps/local-server/provider-settings.ts";
import {
  LibraryTransfer,
  boundedUnzip,
} from "../apps/local-server/library-transfer.ts";
import { createApp } from "../apps/local-server/http.ts";
import { current } from "../packages/exam-core/index.ts";

function fixture() {
  let calls = 0;
  const s = new Service(
    ":memory:",
    new ProviderSettingsStore(".local", {}, false),
    async () => {
      calls++;
      throw Error("No model calls expected");
    },
  );
  return { s, t: new LibraryTransfer(s.db, s.library), calls: () => calls };
}
const row = (id = "new-question", title = "Imported question") => ({
  id,
  part: 1,
  title,
  intro: "What do you do at weekends?",
  followup: "Who do you go with?",
});
const archive = (
  questions: unknown[],
  images: Record<string, Uint8Array> = {},
) =>
  Buffer.from(
    zipSync({
      "manifest.json": strToU8(JSON.stringify({ schemaVersion: 1, questions })),
      ...images,
    }),
  );
const question = (s: Service, part: 1 | 4, text: string) =>
  s.library.save({
    part,
    title: text,
    intro: text,
    followup: "Why?",
    assetId: "",
    status: "enabled",
  });

test("Part 1/4 migration, independent practice and ordered sets preserve historical sessions", () => {
  const { s } = fixture();
  try {
    const a = question(s, 1, "What is your favourite subject?"),
      b = question(s, 1, "Where do you live?"),
      c = question(s, 4, "What makes a good friend?");
    const single = s.create(`question:${c.id}`, "device", "single", 4, "A");
    assert.equal(
      current(s.read(single.state.id), s.pack(s.read(single.state.id))).text,
      c.intro,
    );
    const source = s.library.sets()[0];
    const input = {
      title: "Ordered set",
      status: "enabled",
      p1: [b.id, a.id],
      p2A: source.p2Sides!.A!,
      p2B: source.p2Sides!.B!,
      p3: source.p3.id,
      p4: [c.id],
    };
    const p = s.library.saveSet(input);
    assert.deepEqual(
      p.p1.map((q) => q.id),
      [b.id, a.id],
    );
    assert.equal(s.library.available(p), true);
    const old = s.create(p.id, "device", "full", 1, "A");
    const edited = s.library.save(
      { ...b, intro: "What is your home like?" },
      b.id,
    );
    const fresh = s.library.sets().find((x) => x.id === p.id)!;
    assert.notEqual(fresh.version, p.version);
    assert.equal(s.pack(s.read(old.state.id)).p1[0].text, b.intro);
    assert.equal(fresh.p1[0].text, edited.intro);
    assert.throws(
      () => s.library.saveSet({ ...input, version: p.version }, p.id),
      /QUESTION_VERSION_CONFLICT/,
    );
    const reordered = s.library.saveSet(
      { ...input, p1: [a.id, b.id], version: fresh.version },
      p.id,
    );
    assert.deepEqual(
      reordered.p1.map((q) => q.id),
      [a.id, b.id],
    );
    s.library.save({ ...edited, status: "draft", intro: "Unpublished" }, b.id);
    assert.equal(
      s.library.sets().find((x) => x.id === p.id)!.p1[1].text,
      edited.intro,
    );
    assert.throws(
      () => s.library.saveSet({ ...input, p1: [] }),
      /SET_INCOMPLETE/,
    );
    assert.throws(
      () => s.library.saveSet({ ...input, p1: [c.id] }),
      /SET_QUESTION_INVALID/,
    );
    assert.throws(
      () => s.library.saveSet({ ...input, p1: [a.id, a.id] }),
      /INVALID_SET/,
    );
    const draft = s.library.saveSet({
      title: "Empty draft",
      status: "draft",
      p1: [],
      p4: [],
      p2A: "",
      p2B: "",
      p3: "",
    });
    assert.equal(s.library.available(draft), false);
    s.library.save({ ...c, status: "archived" }, c.id);
    assert.equal(
      s.library.available(s.library.sets().find((x) => x.id === p.id)!),
      false,
    );
    assert.equal(s.pack(s.read(old.state.id)).p4[0].text, c.intro);
  } finally {
    s.db.close();
  }
});

test("JSON import previews without writes or speech; commit is idempotent and duplicates skip", async () => {
  const { s, t, calls } = fixture();
  try {
    const before = s.library.list().length,
      bytes = archive([row()]);
    const p = await t.preview(bytes, "questions.zip");
    assert.deepEqual(p.errors, []);
    assert.equal(p.entries[0].kind, "new");
    assert.equal(s.library.list().length, before);
    const result = t.commit(p.id, {});
    assert.equal(result.added, 1);
    assert.equal(s.library.get("new-question").status, "draft");
    assert.equal(s.library.get("new-question").followup, row().followup);
    assert.deepEqual(t.commit(p.id, {}), result);
    assert.throws(
      () => t.commit(p.id, { "new-question": "copy" }),
      /REQUEST_CONFLICT/,
    );
    const again = await t.preview(bytes, "questions.zip");
    assert.equal(again.entries[0].kind, "duplicate");
    assert.equal(t.commit(again.id, {}).skipped, 1);
    const conflict = await t.preview(
      archive([row("new-question", "Changed title")]),
      "q.zip",
    );
    assert.equal(conflict.entries[0].kind, "conflict");
    t.commit(conflict.id, { "new-question": "update" });
    assert.equal(s.library.get("new-question").version, 2);
    assert.equal(calls(), 0);
  } finally {
    s.db.close();
  }
});

test("import conflict after preview rolls back the entire batch and copy preserves the original", async () => {
  const { s, t } = fixture();
  try {
    const p = await t.preview(archive([row()]), "q.zip");
    t.commit(p.id, {});
    const batch = await t.preview(
      archive([row("fresh-first"), row("new-question", "Changed")]),
      "q.zip",
    );
    const q = s.library.get("new-question");
    s.library.save({ ...q, title: "Concurrent edit" }, q.id);
    assert.throws(
      () => t.commit(batch.id, { "new-question": "update" }),
      /QUESTION_VERSION_CONFLICT/,
    );
    assert.throws(() => s.library.get("fresh-first"), /QUESTION_UNAVAILABLE/);
    const copied = t.commit(batch.id, { "new-question": "copy" });
    assert.equal(copied.added, 2);
    assert.equal(s.library.get(q.id).title, "Concurrent edit");
    const noId = { ...row() };
    delete (noId as { id?: string }).id;
    const first = await t.preview(archive([noId]), "q.zip");
    t.commit(first.id, {});
    const repeat = await t.preview(archive([noId]), "q.zip");
    assert.equal(repeat.entries[0].kind, "duplicate");
  } finally {
    s.db.close();
  }
});

test("bad paths, expanded size, duplicate names, missing images and repeated IDs are rejected", async () => {
  assert.throws(
    () => boundedUnzip(Buffer.from(zipSync({ "../bad": strToU8("x") }))),
    /IMPORT_UNSAFE_PATH/,
  );
  assert.throws(
    () =>
      boundedUnzip(
        Buffer.from(zipSync({ "A.txt": strToU8("x"), "a.txt": strToU8("y") })),
      ),
    /IMPORT_DUPLICATE_FILE/,
  );
  assert.throws(
    () =>
      boundedUnzip(Buffer.from(zipSync({ big: new Uint8Array(4096) })), 1024),
    /IMPORT_SIZE_LIMIT/,
  );
  assert.throws(
    () => boundedUnzip(Buffer.from("broken")),
    /IMPORT_INVALID_ARCHIVE/,
  );
  const { s, t } = fixture();
  try {
    const missing = await t.preview(
      archive([{ ...row(), part: 2, image: "images/missing.png" }]),
      "q.zip",
    );
    assert.match(missing.errors[0], /缺少图片/);
    assert.throws(() => t.commit(missing.id, {}), /IMPORT_HAS_ERRORS/);
    const dup = await t.preview(archive([row(), row()]), "q.zip");
    assert.match(dup.errors[0], /重复/);
    const expired = await t.preview(archive([row()]), "q.zip");
    s.db
      .prepare("UPDATE library_imports SET created=0 WHERE id=?")
      .run(expired.id);
    assert.throws(() => t.commit(expired.id, {}), /IMPORT_EXPIRED/);
  } finally {
    s.db.close();
  }
});

test("JSON and Excel ZIP round trips preserve original images, option images and multiline text", async () => {
  const { s, t } = fixture();
  try {
    const original = s.library.list().find((q) => q.part === 3)!;
    const q = s.library.save({
      ...original,
      id: undefined,
      title: "中文题目",
      status: "enabled",
      goal: "Choose one together.",
      options: ["a picnic", "a museum"],
      optionImages: [original.assetId, original.assetId],
      compositionKey: JSON.stringify([
        ["a picnic", "a museum"],
        [original.assetId, original.assetId],
      ]),
    });
    const text = question(s, 1, "A line\nAnother line");
    const unfinished = s.library.save({
      part: 2,
      title: "未完成图题",
      intro: "",
      assetId: "",
      status: "draft",
    });
    const partial = s.library.save({
      ...q,
      title: "未完成排版",
      optionImages: [q.assetId, ""],
      compositionKey: "",
      status: "draft",
    });
    for (const format of ["json", "xlsx"] as const) {
      const bytes = await t.export(
          [q.id, text.id, unfinished.id, partial.id],
          format,
        ),
        files = unzipSync(bytes);
      const images = Object.entries(files).filter(([p]) =>
        p.startsWith("images/"),
      );
      if (format === "xlsx") {
        const exported = new ExcelJS.Workbook();
        await exported.xlsx.load(
          Buffer.from(files["questions.xlsx"]) as unknown as ExcelJS.Buffer,
        );
        assert.equal(
          exported.getWorksheet("题目")!.getCell("C2").text,
          q.title,
        );
      }
      assert.equal(images.length, 1);
      assert.deepEqual(
        Buffer.from(images[0][1]),
        Buffer.from(s.library.asset(q.assetId).data),
      );
      const preview = await t.preview(bytes, "export.zip");
      assert.deepEqual(preview.errors, []);
      assert.deepEqual(
        preview.entries.map((e) => e.kind),
        ["duplicate", "duplicate", "duplicate", "duplicate"],
      );
      t.discard(preview.id);
      if (format === "json") {
        const manifest = JSON.parse(strFromU8(files["manifest.json"]));
        assert.match(manifest.questions[0].layoutSignature, /^[a-f0-9]{64}$/);
        assert.equal(manifest.questions[0].optionImages.length, 2);
        assert.equal(manifest.questions[0].status, undefined);
        manifest.questions[0].options[0] = "visiting a park";
        files["manifest.json"] = strToU8(JSON.stringify(manifest));
        const changed = await t.preview(
          Buffer.from(zipSync(files)),
          "modified.zip",
        );
        const imported = t.commit(changed.id, { [q.id]: "copy" });
        const changedQuestion = s.library.get(imported.ids[0]);
        assert.equal(changedQuestion.compositionKey, "");
        assert.throws(
          () =>
            s.library.save(
              { ...changedQuestion, status: "enabled" },
              changedQuestion.id,
            ),
          /COMPOSITION_OUTDATED/,
        );
      }
    }
    assert.throws(
      () => s.library.save({ ...q, options: ["new option", "a museum"] }, q.id),
      /COMPOSITION_OUTDATED/,
    );
  } finally {
    s.db.close();
  }
});

test("Excel template accepts text questions and rejects formulas before committing", async () => {
  const { s, t } = fixture();
  try {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(
      readFileSync(
        "content/templates/questions.xlsx",
      ) as unknown as ExcelJS.Buffer,
    );
    const sheet = wb.getWorksheet("题目")!;
    sheet.getCell("B2").value = 4;
    sheet.getCell("C2").value = "Weekend activities";
    sheet.getCell("D2").value = "Do you prefer staying home?";
    sheet.getCell("E2").value = "Why?";
    const p = await t.preview(
      Buffer.from(await wb.xlsx.writeBuffer()),
      "questions.xlsx",
    );
    assert.deepEqual(p.errors, []);
    assert.equal(p.entries.length, 1);
    t.commit(p.id, {});
    sheet.getCell("D2").value = { formula: "1+1", result: 2 };
    const formula = Buffer.from(await wb.xlsx.writeBuffer());
    await assert.rejects(
      () => t.preview(formula, "questions.xlsx"),
      /IMPORT_FORMULAS_UNSUPPORTED/,
    );
  } finally {
    s.db.close();
  }
});

test("HTTP plans isolate main/followup and transfer endpoints preserve local access checks", async () => {
  const { s, calls } = fixture(),
    server = createApp(s).listen(0, "127.0.0.1");
  await once(server, "listening");
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/library`;
  try {
    const q = question(s, 4, "What do you enjoy about travel?");
    const localFetch = (path: string, init: RequestInit = {}) =>
      new Promise<Response>((resolve, reject) => {
        const req = httpRequest(
          url + path,
          {
            method: init.method ?? "GET",
            headers: {
              host: "127.0.0.1:8787",
              ...(init.headers as Record<string, string>),
            },
          },
          (res) => {
            const chunks: Buffer[] = [];
            res.on("data", (b) => chunks.push(b));
            res.on("end", () =>
              resolve(
                new Response(Buffer.concat(chunks), {
                  status: res.statusCode!,
                  headers: res.headers as Record<string, string>,
                }),
              ),
            );
          },
        );
        req.on("error", reject);
        req.end(
          init.body instanceof ArrayBuffer ? Buffer.from(init.body) : init.body,
        );
      });
    const post = (path: string, body: unknown) =>
      localFetch(path, {
        method: "POST",
        headers: { "X-PET-Library": "1", "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
    for (const [script, count] of [
      [undefined, 2],
      ["main", 1],
      ["followup", 1],
    ] as const) {
      const response = await post("/speech/plan", {
        questionIds: [q.id],
        script,
      });
      assert.equal(response.status, 200);
      const plan = await response.json();
      assert.equal(plan.total, count);
      if (script === "followup") assert.equal(plan.items[0].text, "Why?");
    }
    assert.equal((await localFetch("/template")).status, 403);
    const template = await localFetch("/template", {
      headers: { "X-PET-Library": "1" },
    });
    assert.equal(template.status, 200);
    assert.match(template.headers.get("content-type")!, /spreadsheetml/);
    const exported = await post("/exports", { ids: [q.id], format: "json" });
    assert.equal(exported.status, 200);
    const preview = await localFetch("/imports", {
      method: "POST",
      headers: { "X-PET-Library": "1", "Content-Type": "application/zip" },
      body: await exported.arrayBuffer(),
    });
    assert.equal(preview.status, 200);
    assert.equal((await preview.json()).entries[0].kind, "duplicate");
    assert.equal(calls(), 0);
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
    s.db.close();
  }
});
