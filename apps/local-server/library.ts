import type { DatabaseSync } from "node:sqlite";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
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
const questionSchema = z.object({
  part: z.union([z.literal(2), z.literal(3)]),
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
          const pack = this.packs().find((p) => p.id === state.setId);
          if (pack) this.snapshot(row.id, pack);
        }
        db.prepare("INSERT INTO library_meta VALUES('migrated-v1',?)").run(
          new Date().toISOString(),
        );
      });
    }
  }
  private transaction<T>(fn: () => T): T {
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
  upload(data: Buffer) {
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
        "pipe:0",
      ],
      { input: data, timeout: 10000, maxBuffer: 256000, windowsHide: true },
    );
    let width = 0,
      height = 0;
    try {
      ({ width, height } = JSON.parse(probe.stdout.toString()).streams[0]);
    } catch {
      /* invalid image */
    }
    if (probe.status !== 0 || !width || !height || width * height > 25_000_000)
      throw new DomainError("IMAGE_DECODE_FAILED");
    const decoded = spawnSync(
      ffmpeg.path,
      [
        "-v",
        "error",
        "-xerror",
        "-i",
        "pipe:0",
        "-frames:v",
        "1",
        "-f",
        "null",
        "-",
      ],
      { input: data, timeout: 10000, maxBuffer: 256000, windowsHide: true },
    );
    if (decoded.status !== 0) throw new DomainError("IMAGE_DECODE_FAILED");
    return { ...this.storeAsset(data, mime), width, height };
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
  save(input: unknown, id?: string) {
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
    if (
      data.status === "enabled" &&
      (!data.assetId ||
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
    const q: LibraryQuestion = {
      ...data,
      id: id ?? `q-${randomUUID()}`,
      version: (previous?.version ?? 0) + 1,
      updatedAt: Date.now(),
    };
    this.transaction(() => this.write(q));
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
    const result = this.sets().filter((p) =>
      [...Object.keys(p.p2), p.p3.id].every(
        (id) => this.get(id).status !== "archived",
      ),
    );
    for (const q of this.list().filter((q) => q.status === "enabled")) {
      const card = this.card(q);
      const p: SetPack = {
        id: `question:${q.id}`,
        title: q.title,
        singlePart: q.part,
        version: `${q.id}:v${q.version}`,
        p1: [],
        p4: [],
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
    const card = this.card(q);
    if (q.part === 3)
      p.p3 = {
        ...card,
        options: q.options,
        situation: q.situation,
        goal: q.goal,
      };
    else {
      p.p2Sides = { ...p.p2Sides, [side]: q.id };
      p.p2[q.id] = card;
      for (const id of Object.keys(p.p2))
        if (!Object.values(p.p2Sides).includes(id)) delete p.p2[id];
    }
    delete p.version;
    this.db
      .prepare("UPDATE library_sets SET data=? WHERE id=?")
      .run(JSON.stringify(p), setId);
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
