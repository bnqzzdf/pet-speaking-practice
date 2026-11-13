import type { DatabaseSync } from "node:sqlite";
import { createHash, randomUUID } from "node:crypto";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import ffprobe from "@ffprobe-installer/ffprobe";
import ffmpeg from "@ffmpeg-installer/ffmpeg";
import { z } from "zod";
import {
  DomainError,
  type Card,
  type SetPack,
} from "../../packages/exam-core/index.ts";
import type { LibraryQuestion } from "../../packages/api-contracts/library.ts";

const hash = (data: Buffer | string) =>
  createHash("sha256").update(data).digest("hex");
export const questionSchema = z.object({
  part: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]),
  title: z.string().trim().min(1).max(160),
  intro: z.string().trim().max(6000),
  assetId: z.string().max(100),
  situation: z.string().trim().max(3000).default(""),
  goal: z.string().trim().max(2000).default(""),
  options: z.array(z.string().trim().max(200)).max(20).default([]),
  tags: z.string().trim().max(500).default(""),
  source: z.string().trim().max(2000).default(""),
  notes: z.string().trim().max(5000).default(""),
  status: z.enum(["draft", "enabled", "archived"]),
  version: z.number().int().positive().optional(),
  followup: z.string().trim().max(6000).default(""),
  optionImages: z.array(z.string().max(100)).max(12).default([]),
  compositionKey: z.string().max(10000).default(""),
});
type StoredAsset = {
  id: string;
  mime: string;
  data: Uint8Array;
  sha256: string;
};
type SetRow = { id: string; data: string };

export class LibraryStore {
  constructor(
    private db: DatabaseSync,
    seeds: SetPack[],
  ) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS library_assets(id TEXT PRIMARY KEY, mime TEXT NOT NULL, sha256 TEXT NOT NULL, data BLOB NOT NULL);
      CREATE TABLE IF NOT EXISTS library_questions(id TEXT PRIMARY KEY, version INTEGER NOT NULL, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS library_question_versions(id TEXT, version INTEGER, data TEXT NOT NULL, PRIMARY KEY(id,version));
      CREATE TABLE IF NOT EXISTS library_sets(id TEXT PRIMARY KEY, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS session_content(session TEXT PRIMARY KEY, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS library_meta(key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS library_set_versions(id TEXT, revision INTEGER, data TEXT NOT NULL, PRIMARY KEY(id,revision));
    `);
    if (
      !db.prepare("SELECT 1 FROM library_meta WHERE key='migrated-v1'").get()
    ) {
      this.transaction(() => {
        for (const pack of seeds) {
          const migrated = structuredClone(pack);
          migrated.p2Sides = {};
          for (const [id, card] of Object.entries(migrated.p2)) {
            this.migrateCard(
              card,
              2,
              `${pack.title} · 图片 ${id.endsWith("B") ? "B" : "A"}`,
            );
            migrated.p2Sides[id.endsWith("B") ? "B" : "A"] = id;
          }
          this.migrateCard(
            migrated.p3,
            3,
            `${pack.title} · 搭档讨论`,
            migrated.p3.options,
          );
          db.prepare("INSERT OR IGNORE INTO library_sets VALUES(?,?)").run(
            pack.id,
            JSON.stringify(migrated),
          );
        }
        const old = db.prepare("SELECT id,state FROM sessions").all() as {
          id: string;
          state: string;
        }[];
        for (const row of old) {
          const state = JSON.parse(row.state);
          const pack = this.sets().find((p) => p.id === state.setId);
          if (pack) this.snapshot(row.id, pack);
        }
        db.prepare("INSERT INTO library_meta VALUES('migrated-v1',?)").run(
          new Date().toISOString(),
        );
      });
    }
    if (
      !db
        .prepare("SELECT 1 FROM library_meta WHERE key='text-questions-v2'")
        .get()
    ) {
      this.transaction(() => {
        for (const row of db.prepare("SELECT data FROM library_sets").all() as {
          data: string;
        }[]) {
          const p: SetPack = JSON.parse(row.data);
          for (const part of [1, 4] as const)
            for (const [index, q] of (part === 1 ? p.p1 : p.p4).entries()) {
              if (
                db
                  .prepare("SELECT 1 FROM library_questions WHERE id=?")
                  .get(q.id)
              )
                continue;
              this.write({
                id: q.id,
                version: 1,
                part,
                title: `${p.title} · Part ${part} · ${index + 1}`,
                intro: q.text,
                followup: q.followup ?? "",
                assetId: "",
                situation: "",
                goal: "",
                options: [],
                tags: "",
                source: q.source,
                notes: "",
                status: "enabled",
                updatedAt: Date.now(),
              });
            }
          db.prepare(
            "INSERT OR IGNORE INTO library_set_versions VALUES(?,?,?)",
          ).run(p.id, p.setRevision ?? 1, row.data);
        }
        db.prepare(
          "INSERT INTO library_meta VALUES('text-questions-v2',?)",
        ).run(new Date().toISOString());
      });
    }
  }
  transaction<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = fn();
      this.db.exec("COMMIT");
      return result;
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }
  private migrateCard(
    card: Card,
    part: 2 | 3,
    title: string,
    options: string[] = [],
  ) {
    const path = `content/private/images/${card.id}.jpg`;
    if (existsSync(path)) {
      const data = readFileSync(path);
      if (hash(data) !== card.asset.sha256)
        throw new DomainError("IMAGE_HASH_MISMATCH");
      card.asset = this.storeAsset(data, "image/jpeg");
    }
    if (
      this.db.prepare("SELECT 1 FROM library_questions WHERE id=?").get(card.id)
    )
      return;
    const q: LibraryQuestion = {
      id: card.id,
      version: 1,
      part,
      title,
      intro: card.intro,
      assetId: card.asset.id ?? "",
      situation: part === 3 ? card.intro : "",
      goal: "",
      options,
      tags: "",
      source: card.source,
      notes: "",
      status: "enabled",
      updatedAt: Date.now(),
    };
    this.write(q);
  }
  private storeAsset(data: Buffer, mime: string) {
    const sha256 = hash(data),
      id = `img-${sha256}`;
    this.db
      .prepare("INSERT OR IGNORE INTO library_assets VALUES(?,?,?,?)")
      .run(id, mime, sha256, data);
    return { id, sha256, mime };
  }
  upload(data: Buffer, persist = true) {
    if (
      !Buffer.isBuffer(data) ||
      !data.length ||
      data.length > 10 * 1024 * 1024
    )
      throw new DomainError("IMAGE_SIZE_LIMIT", 413);
    const mime = data
      .subarray(0, 8)
      .equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
      ? "image/png"
      : data[0] === 255 && data[1] === 216 && data[2] === 255
        ? "image/jpeg"
        : data.toString("ascii", 0, 4) === "RIFF" &&
            data.toString("ascii", 8, 12) === "WEBP"
          ? "image/webp"
          : "";
    if (!mime) throw new DomainError("IMAGE_FORMAT_INVALID");
    // APNG demuxing can seek even for a single still frame. A pipe is not
    // seekable, so validate through a temporary file without changing the bytes.
    const directory = mkdtempSync(join(tmpdir(), "pet-image-"));
    try {
      const path = join(directory, "image");
      writeFileSync(path, data);
      const probe = spawnSync(
        ffprobe.path,
        [
          "-v",
          "error",
          "-show_entries",
          "stream=width,height",
          "-of",
          "json",
          "-i",
          path,
        ],
        { timeout: 10000, maxBuffer: 256000, windowsHide: true },
      );
      let width = 0,
        height = 0;
      try {
        ({ width, height } = JSON.parse(probe.stdout.toString()).streams[0]);
      } catch {
        /* invalid image */
      }
      if (
        probe.status !== 0 ||
        !width ||
        !height ||
        width * height > 25_000_000
      )
        throw new DomainError("IMAGE_DECODE_FAILED");
      const decoded = spawnSync(
        ffmpeg.path,
        [
          "-v",
          "error",
          "-xerror",
          "-i",
          path,
          "-frames:v",
          "1",
          "-f",
          "null",
          "-",
        ],
        { timeout: 10000, maxBuffer: 256000, windowsHide: true },
      );
      if (decoded.status !== 0) throw new DomainError("IMAGE_DECODE_FAILED");
      return {
        ...(persist
          ? this.storeAsset(data, mime)
          : { id: `img-${hash(data)}`, sha256: hash(data), mime }),
        width,
        height,
      };
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  }
  asset(id: string): StoredAsset {
    const row = this.db
      .prepare("SELECT * FROM library_assets WHERE id=?")
      .get(id) as StoredAsset | undefined;
    if (!row) throw new DomainError("ASSET_UNAVAILABLE", 404);
    return row;
  }
  image(card: Card) {
    if (card.asset.id) {
      const a = this.asset(card.asset.id);
      return { data: Buffer.from(a.data), mime: a.mime };
    }
    if (!/^[a-zA-Z0-9_-]+$/.test(card.id))
      throw new DomainError("ASSET_UNAVAILABLE", 404);
    return {
      data: readFileSync(`content/private/images/${card.id}.jpg`),
      mime: "image/jpeg",
    };
  }
  list(): LibraryQuestion[] {
    return (
      this.db
        .prepare("SELECT data FROM library_questions ORDER BY rowid DESC")
        .all() as { data: string }[]
    ).map((r) => JSON.parse(r.data));
  }
  get(id: string): LibraryQuestion {
    const row = this.db
      .prepare("SELECT data FROM library_questions WHERE id=?")
      .get(id) as { data: string } | undefined;
    if (!row) throw new DomainError("QUESTION_UNAVAILABLE", 404);
    return JSON.parse(row.data);
  }
  private write(q: LibraryQuestion) {
    const data = JSON.stringify(q);
    this.db
      .prepare("INSERT INTO library_question_versions VALUES(?,?,?)")
      .run(q.id, q.version, data);
    this.db
      .prepare(
        "INSERT INTO library_questions VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET version=excluded.version,data=excluded.data",
      )
      .run(q.id, q.version, data);
  }
  save(input: unknown, id?: string, atomic = true, newId?: string) {
    const parsed = questionSchema.safeParse(input);
    if (!parsed.success) throw new DomainError("INVALID_QUESTION");
    const data = parsed.data,
      previous = id ? this.get(id) : undefined;
    if (
      previous &&
      (previous.version !== data.version || previous.part !== data.part)
    )
      throw new DomainError("QUESTION_VERSION_CONFLICT", 409);
    if (data.assetId) this.asset(data.assetId);
    for (const assetId of data.optionImages) if (assetId) this.asset(assetId);
    if (
      data.status === "enabled" &&
      (([2, 3].includes(data.part) && !data.assetId) ||
        !data.intro ||
        (data.part === 3 &&
          (!data.situation ||
            !data.goal ||
            data.options.length < 2 ||
            data.options.some((s) => !s) ||
            new Set(data.options.map((s) => s.toLowerCase())).size !==
              data.options.length)))
    )
      throw new DomainError("QUESTION_INCOMPLETE");
    if (
      data.status === "enabled" &&
      data.optionImages.length &&
      (data.part !== 3 ||
        data.optionImages.length !== data.options.length ||
        data.optionImages.some((id) => !id) ||
        data.compositionKey !==
          JSON.stringify([data.options, data.optionImages]))
    )
      throw new DomainError("COMPOSITION_OUTDATED");
    const q: LibraryQuestion = {
      ...data,
      id: id ?? newId ?? `q-${randomUUID()}`,
      version: (previous?.version ?? 0) + 1,
      updatedAt: Date.now(),
    };
    if (atomic) this.transaction(() => this.write(q));
    else this.write(q);
    return q;
  }
  card(q: LibraryQuestion): Card {
    const a = this.db
      .prepare("SELECT id,sha256,mime FROM library_assets WHERE id=?")
      .get(q.assetId) as Omit<StoredAsset, "data"> | undefined;
    if (!a) throw new DomainError("ASSET_UNAVAILABLE", 404);
    return {
      id: q.id,
      intro: q.intro,
      source: q.source,
      version: q.version,
      asset: { id: a.id, sha256: a.sha256, mime: a.mime },
    };
  }
  private hydrate(pack: SetPack) {
    const p = structuredClone(pack);
    for (const part of [1, 4] as const) {
      const key = part === 1 ? "p1" : "p4";
      p[key] = p[key].map((old) => {
        const q = this.published(old.id);
        return q ? this.textQuestion(q) : old;
      });
    }
    for (const id of Object.keys(p.p2)) {
      const q = this.get(id);
      // Draft edits must not replace the published version used by a set.
      const published = this.published(q.id);
      if (published) p.p2[id] = this.card(published);
    }
    const q = this.published(p.p3.id);
    if (q)
      p.p3 = {
        ...this.card(q),
        options: q.options,
        situation: q.situation,
        goal: q.goal,
      };
    delete p.version;
    p.version = hash(JSON.stringify(p));
    return p;
  }
  private published(id: string): LibraryQuestion | undefined {
    const rows = this.db
      .prepare(
        "SELECT data FROM library_question_versions WHERE id=? ORDER BY version DESC",
      )
      .all(id) as { data: string }[];
    return rows
      .map((r) => JSON.parse(r.data) as LibraryQuestion)
      .find((q) => q.status === "enabled");
  }
  sets(): SetPack[] {
    return (
      this.db
        .prepare("SELECT * FROM library_sets ORDER BY rowid")
        .all() as SetRow[]
    ).map((r) => this.hydrate(JSON.parse(r.data)));
  }
  packs(): SetPack[] {
    const result = this.sets().filter((p) => this.available(p));
    for (const q of this.list().filter((q) => q.status === "enabled")) {
      const card = [2, 3].includes(q.part)
        ? this.card(q)
        : { id: "", intro: "", asset: { sha256: "" }, source: "" };
      const p: SetPack = {
        id: `question:${q.id}`,
        title: q.title,
        singlePart: q.part,
        version: `${q.id}:v${q.version}`,
        p1: q.part === 1 ? [this.textQuestion(q)] : [],
        p4: q.part === 4 ? [this.textQuestion(q)] : [],
        p2: q.part === 2 ? { [q.id]: card } : {},
        p2Sides: q.part === 2 ? { A: q.id, B: q.id } : {},
        p3: {
          ...card,
          options: q.options,
          situation: q.situation,
          goal: q.goal,
        },
      };
      result.push(p);
    }
    return result;
  }
  textQuestion(q: LibraryQuestion) {
    return {
      id: q.id,
      text: q.intro,
      followup: q.followup || null,
      source: q.source,
    };
  }
  available(p: SetPack) {
    if (
      (p.status ?? "enabled") !== "enabled" ||
      !p.p1.length ||
      !p.p4.length ||
      !p.p2Sides?.A ||
      !p.p2Sides?.B ||
      !p.p3.id
    )
      return false;
    return [
      ...p.p1.map((q) => q.id),
      ...Object.keys(p.p2),
      p.p3.id,
      ...p.p4.map((q) => q.id),
    ].every((id) => this.get(id).status !== "archived" && !!this.published(id));
  }
  saveSet(input: unknown, id?: string) {
    const schema = z.object({
      title: z.string().trim().min(1).max(160),
      status: z.enum(["draft", "enabled", "archived"]),
      p1: z.array(z.string()).max(30),
      p2A: z.string(),
      p2B: z.string(),
      p3: z.string(),
      p4: z.array(z.string()).max(30),
      version: z.string().optional(),
    });
    const parsed = schema.safeParse(input);
    if (!parsed.success) throw new DomainError("INVALID_SET");
    const v = parsed.data,
      previous = id ? this.sets().find((p) => p.id === id) : undefined;
    if (id && (!previous || v.version !== previous.version))
      throw new DomainError("QUESTION_VERSION_CONFLICT", 409);
    const resolve = (key: string, part: number) => {
      const q = this.get(key),
        published = this.published(key);
      if (
        q.part !== part ||
        (v.status === "enabled" && (q.status === "archived" || !published))
      )
        throw new DomainError("SET_QUESTION_INVALID");
      return v.status === "enabled" ? published! : q;
    };
    if (
      new Set(v.p1).size !== v.p1.length ||
      new Set(v.p4).size !== v.p4.length
    )
      throw new DomainError("INVALID_SET");
    if (
      v.status === "enabled" &&
      (!v.p1.length || !v.p4.length || !v.p2A || !v.p2B || !v.p3)
    )
      throw new DomainError("SET_INCOMPLETE");
    const p: SetPack = {
      id: id ?? `set-${randomUUID()}`,
      title: v.title,
      status: v.status,
      setRevision: (previous?.setRevision ?? (previous ? 1 : 0)) + 1,
      p1: v.p1.map((id) => this.textQuestion(resolve(id, 1))),
      p4: v.p4.map((id) => this.textQuestion(resolve(id, 4))),
      p2: {},
      p2Sides: {},
      p3: { id: "", intro: "", asset: { sha256: "" }, source: "", options: [] },
    };
    for (const [side, key] of [
      ["A", v.p2A],
      ["B", v.p2B],
    ] as const)
      if (key) {
        const q = resolve(key, 2);
        p.p2[key] = this.card(q);
        p.p2Sides![side] = key;
      }
    if (v.p3) {
      const q = resolve(v.p3, 3);
      p.p3 = {
        ...this.card(q),
        options: q.options,
        situation: q.situation,
        goal: q.goal,
      };
    }
    this.transaction(() => this.writeSet(p));
    return this.hydrate(p);
  }
  private writeSet(p: SetPack) {
    delete p.version;
    const data = JSON.stringify(p);
    this.db
      .prepare(
        "INSERT INTO library_sets VALUES(?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data",
      )
      .run(p.id, data);
    this.db
      .prepare("INSERT INTO library_set_versions VALUES(?,?,?)")
      .run(p.id, p.setRevision ?? 1, data);
  }
  setQuestion(
    setId: string,
    questionId: string,
    side: "A" | "B",
    expectedVersion: string,
  ) {
    const row = this.db
      .prepare("SELECT * FROM library_sets WHERE id=?")
      .get(setId) as SetRow | undefined;
    const q = this.get(questionId);
    if (!row || q.status !== "enabled" || !["A", "B"].includes(side))
      throw new DomainError("INVALID_SETUP");
    const p = this.hydrate(JSON.parse(row.data));
    if (p.version !== expectedVersion)
      throw new DomainError("QUESTION_VERSION_CONFLICT", 409);
    const card = [2, 3].includes(q.part) ? this.card(q) : undefined;
    if (q.part === 1 || q.part === 4) {
      const key = q.part === 1 ? "p1" : "p4";
      if (!p[key].some((x) => x.id === q.id)) {
        if (p[key].length >= 30) throw new DomainError("INVALID_SET");
        p[key].push(this.textQuestion(q));
      }
    } else if (q.part === 3)
      p.p3 = {
        ...card!,
        options: q.options,
        situation: q.situation,
        goal: q.goal,
      };
    else {
      p.p2Sides = { ...p.p2Sides, [side]: q.id };
      p.p2[q.id] = card!;
      for (const id of Object.keys(p.p2))
        if (!Object.values(p.p2Sides).includes(id)) delete p.p2[id];
    }
    p.setRevision = (p.setRevision ?? 1) + 1;
    this.transaction(() => this.writeSet(p));
    return this.hydrate(p);
  }
  snapshot(session: string, pack: SetPack) {
    this.db
      .prepare("INSERT OR IGNORE INTO session_content VALUES(?,?)")
      .run(session, JSON.stringify(pack));
  }
  sessionPack(session: string): SetPack | undefined {
    const row = this.db
      .prepare("SELECT data FROM session_content WHERE session=?")
      .get(session) as { data: string } | undefined;
    return row ? JSON.parse(row.data) : undefined;
  }
}
