import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import ExcelJS from "exceljs";
import { unzipSync, zipSync, strToU8, strFromU8 } from "fflate";
import { z } from "zod";
import { DomainError } from "../../packages/exam-core/index.ts";
import type {
  ImportPreview,
  LibraryQuestion,
} from "../../packages/api-contracts/library.ts";
import { LibraryStore, questionSchema } from "./library.ts";

const digest = (data: Buffer | string) =>
  createHash("sha256").update(data).digest("hex");
const mb = 1024 * 1024;
export const workbookColumns = [
  ["id", "题目ID"],
  ["part", "Part"],
  ["title", "题名"],
  ["intro", "考官台词"],
  ["followup", "固定追问"],
  ["image", "图片文件"],
  ["situation", "任务情境"],
  ["goal", "讨论目标"],
  ["options", "选项（逐行）"],
  ["tags", "主题"],
  ["source", "出处"],
  ["notes", "备注"],
  ["optionImages", "选项图片（逐行）"],
  ["layoutSignature", "排版校验（自动）"],
] as const;
const portableSchema = questionSchema
  .omit({
    assetId: true,
    status: true,
    version: true,
    optionImages: true,
    compositionKey: true,
  })
  .extend({
    id: z
      .string()
      .regex(/^[a-zA-Z0-9_-]{1,100}$/)
      .refine((id) => !["__proto__", "constructor", "prototype"].includes(id))
      .optional(),
    image: z.string().max(240).default(""),
    optionImages: z.array(z.string().max(240)).max(12).default([]),
    layoutSignature: z.string().max(64).default(""),
  });
type Portable = z.infer<typeof portableSchema>;
type Draft = {
  key: string;
  q: LibraryQuestion;
  media: { id: string; path: string }[];
  kind: "new" | "duplicate" | "conflict";
  currentVersion?: number;
};
type Stage = { entries: Draft[]; errors: string[] };

function safeName(name: string) {
  if (
    !name ||
    name.length > 240 ||
    name.startsWith("/") ||
    /[\\:\x00-\x1f]/.test(name) ||
    name
      .split("/")
      .some((p) =>
        ["..", ".", "__proto__", "constructor", "prototype"].includes(p),
      )
  )
    throw new DomainError("IMPORT_UNSAFE_PATH");
}
export function boundedUnzip(
  data: Buffer,
  limit = 200 * mb,
): Record<string, Uint8Array> {
  if (!Buffer.isBuffer(data) || !data.length || data.length > 50 * mb)
    throw new DomainError("IMPORT_SIZE_LIMIT", 413);
  let total = 0,
    count = 0;
  const names = new Set<string>();
  try {
    unzipSync(data, {
      filter: (file) => {
        safeName(file.name);
        const name = file.name.toLowerCase();
        if (names.has(name)) throw new DomainError("IMPORT_DUPLICATE_FILE");
        names.add(name);
        total += file.originalSize;
        count++;
        if (
          count > 500 ||
          total > limit ||
          file.originalSize > limit ||
          !Number.isSafeInteger(file.originalSize)
        )
          throw new DomainError("IMPORT_SIZE_LIMIT", 413);
        return false;
      },
    });
    const files = unzipSync(data);
    if (Object.values(files).reduce((n, f) => n + f.length, 0) > limit)
      throw new DomainError("IMPORT_SIZE_LIMIT", 413);
    return files;
  } catch (e) {
    if (e instanceof DomainError) throw e;
    throw new DomainError("IMPORT_INVALID_ARCHIVE");
  }
}
function content(q: LibraryQuestion) {
  const { version, status, ...rest } = questionSchema.parse(q);
  return JSON.stringify(rest);
}

export class LibraryTransfer {
  constructor(
    private db: DatabaseSync,
    private library: LibraryStore,
  ) {
    db.exec(
      "CREATE TABLE IF NOT EXISTS library_imports(id TEXT PRIMARY KEY,created INTEGER,data TEXT,archive BLOB,result TEXT)",
    );
  }
  private async readWorkbook(data: Buffer): Promise<unknown[]> {
    const files = boundedUnzip(data, 50 * mb);
    if (
      Object.keys(files).some((name) =>
        /vbaProject|externalLinks|xl\/media\//i.test(name),
      )
    )
      throw new DomainError("IMPORT_WORKBOOK_UNSUPPORTED");
    const wb = new ExcelJS.Workbook();
    try {
      await wb.xlsx.load(data as unknown as ExcelJS.Buffer);
    } catch {
      throw new DomainError("IMPORT_INVALID_WORKBOOK");
    }
    const sheet = wb.getWorksheet("题目");
    if (!sheet || sheet.rowCount > 1001 || sheet.columnCount > 30)
      throw new DomainError("IMPORT_WORKBOOK_LAYOUT");
    const headers = workbookColumns.map(([, label]) => label);
    for (let i = 0; i < headers.length; i++)
      if (sheet.getCell(1, i + 1).text !== headers[i])
        throw new DomainError("IMPORT_WORKBOOK_LAYOUT");
    const rows: Record<string, unknown>[] = [];
    for (let r = 2; r <= sheet.rowCount; r++) {
      const row: Record<string, unknown> = {};
      let populated = false;
      for (let c = 0; c < workbookColumns.length; c++) {
        const cell = sheet.getCell(r, c + 1),
          key = workbookColumns[c][0];
        if (cell.type === ExcelJS.ValueType.Formula)
          throw new DomainError("IMPORT_FORMULAS_UNSUPPORTED");
        if (
          cell.value &&
          typeof cell.value === "object" &&
          !("richText" in cell.value)
        )
          throw new DomainError("IMPORT_WORKBOOK_CELL");
        const text = cell.text.trim();
        if (text) populated = true;
        row[key] =
          key === "optionImages"
            ? cell.text
              ? cell.text.split(/\r?\n/).map((x) => x.trim())
              : []
            : key === "part"
              ? Number(text)
              : key === "options"
                ? text
                    .split(/\r?\n/)
                    .map((x) => x.trim())
                    .filter(Boolean)
                : text;
      }
      if (populated) {
        if (!row.id) delete row.id;
        rows.push(row);
      }
    }
    return rows;
  }
  async preview(data: Buffer, filename: string): Promise<ImportPreview> {
    this.db
      .prepare("DELETE FROM library_imports WHERE created<?")
      .run(Date.now() - 3600000);
    if (
      (
        this.db
          .prepare(
            "SELECT count(*) n FROM library_imports WHERE result IS NULL",
          )
          .get() as { n: number }
      ).n >= 5
    )
      throw new DomainError("IMPORT_TOO_MANY");
    let files: Record<string, Uint8Array>, rows: unknown[];
    if (filename.toLowerCase().endsWith(".xlsx")) {
      files = { "questions.xlsx": data };
      rows = await this.readWorkbook(data);
    } else {
      files = boundedUnzip(data);
      if (!!files["manifest.json"] === !!files["questions.xlsx"])
        throw new DomainError("IMPORT_MANIFEST_REQUIRED");
      if (files["manifest.json"]) {
        if (files["manifest.json"].length > 2 * mb)
          throw new DomainError("IMPORT_SIZE_LIMIT", 413);
        let manifest;
        try {
          manifest = JSON.parse(strFromU8(files["manifest.json"]));
        } catch {
          throw new DomainError("IMPORT_MANIFEST_INVALID");
        }
        if (
          !manifest ||
          manifest.schemaVersion !== 1 ||
          !Array.isArray(manifest.questions)
        )
          throw new DomainError("IMPORT_MANIFEST_INVALID");
        rows = manifest.questions;
      } else
        rows = await this.readWorkbook(Buffer.from(files["questions.xlsx"]));
    }
    if (!rows.length || rows.length > 1000)
      throw new DomainError("IMPORT_EMPTY");
    const stage: Stage = { entries: [], errors: [] },
      seen = new Set<string>(),
      checked = new Map<string, ReturnType<LibraryStore["upload"]>>();
    const image = (path: string) => {
      safeName(path);
      const bytes = files[path];
      if (!bytes) throw Error(`缺少图片 ${path}`);
      if (!checked.has(path))
        checked.set(path, this.library.upload(Buffer.from(bytes), false));
      return checked.get(path)!;
    };
    rows.forEach((row, index) => {
      try {
        const parse = portableSchema.safeParse(row);
        if (!parse.success)
          throw Error(
            parse.error.issues
              .map((i) => `${i.path.join(".")}: ${i.message}`)
              .join("；"),
          );
        const v = parse.data,
          media: Draft["media"] = [];
        const asset = (path: string) => {
          if (!path) return "";
          const a = image(path);
          media.push({ id: a.id, path });
          return a.id;
        };
        const optionImages = v.optionImages.map(asset);
        const assetId = asset(v.image);
        const base = {
          ...v,
          assetId,
          optionImages,
          compositionKey:
            v.layoutSignature ===
            digest(JSON.stringify([v.options, optionImages, assetId]))
              ? JSON.stringify([v.options, optionImages])
              : "",
          status: "draft" as const,
        };
        const normalized = questionSchema.parse(base);
        const key =
          v.id ?? `import-${digest(JSON.stringify(normalized)).slice(0, 32)}`;
        if (seen.has(key)) throw Error(`题目ID重复：${key}`);
        seen.add(key);
        const q: LibraryQuestion = {
          ...normalized,
          id: key,
          version: 1,
          updatedAt: 0,
        };
        const old = this.library.list().find((q) => q.id === key);
        stage.entries.push({
          key,
          q,
          media,
          kind: old
            ? content(old) === content(q)
              ? "duplicate"
              : "conflict"
            : "new",
          currentVersion: old?.version,
        });
      } catch (e) {
        stage.errors.push(`第 ${index + 1} 题：${(e as Error).message}`);
      }
    });
    const id = randomUUID();
    const archive = filename.toLowerCase().endsWith(".xlsx")
      ? Buffer.from(zipSync(files))
      : data;
    this.db
      .prepare("INSERT INTO library_imports VALUES(?,?,?,?,NULL)")
      .run(id, Date.now(), JSON.stringify(stage), archive);
    return {
      id,
      errors: stage.errors,
      entries: stage.entries.map(({ key, q, kind, currentVersion }) => ({
        key,
        title: q.title,
        part: q.part,
        kind,
        currentVersion,
      })),
    };
  }
  discard(id: string) {
    this.db
      .prepare("DELETE FROM library_imports WHERE id=? AND result IS NULL")
      .run(id);
  }
  commit(id: string, choices: Record<string, string>) {
    const row = this.db
      .prepare("SELECT * FROM library_imports WHERE id=?")
      .get(id) as
      | {
          created: number;
          data: string;
          archive: Uint8Array;
          result: string | null;
        }
      | undefined;
    if (!row || row.created < Date.now() - 3600000)
      throw new DomainError("IMPORT_EXPIRED", 410);
    if (!choices || typeof choices !== "object" || Array.isArray(choices))
      throw new DomainError("IMPORT_CHOICES_INVALID");
    const fingerprint = digest(
      JSON.stringify(
        Object.entries(choices).sort(([a], [b]) => a.localeCompare(b)),
      ),
    );
    if (row.result) {
      const old = JSON.parse(row.result);
      if (old.fingerprint !== fingerprint)
        throw new DomainError("REQUEST_CONFLICT", 409);
      return old;
    }
    const stage: Stage = JSON.parse(row.data);
    if (stage.errors.length) throw new DomainError("IMPORT_HAS_ERRORS");
    if (
      Object.keys(choices).some(
        (key) => !stage.entries.some((e) => e.key === key),
      )
    )
      throw new DomainError("IMPORT_CHOICES_INVALID");
    const files = boundedUnzip(Buffer.from(row.archive));
    return this.library.transaction(() => {
      let added = 0,
        updated = 0,
        skipped = 0;
      const ids: string[] = [],
        stored = new Set<string>();
      for (const entry of stage.entries) {
        const action =
          choices[entry.key] ?? (entry.kind === "new" ? "new" : "skip");
        if (
          !["new", "skip", "update", "copy"].includes(action) ||
          (action === "new" && entry.kind !== "new") ||
          (action === "update" && entry.kind !== "conflict")
        )
          throw new DomainError("IMPORT_CHOICES_INVALID");
        if (action === "skip") {
          skipped++;
          continue;
        }
        const now = this.library.list().find((q) => q.id === entry.key);
        if (
          (action === "new" && now) ||
          (action === "update" &&
            (!now || now.version !== entry.currentVersion))
        )
          throw new DomainError("QUESTION_VERSION_CONFLICT", 409);
        for (const m of entry.media)
          if (!stored.has(m.id)) {
            this.library.upload(Buffer.from(files[m.path]));
            stored.add(m.id);
          }
        const value = { ...entry.q, version: now?.version, status: "draft" };
        const q = this.library.save(
          value,
          action === "update" ? entry.key : undefined,
          false,
          action === "new" ? entry.key : undefined,
        );
        ids.push(q.id);
        if (action === "update") updated++;
        else added++;
      }
      const result = { fingerprint, added, updated, skipped, ids };
      this.db
        .prepare("UPDATE library_imports SET result=?,archive=X'' WHERE id=?")
        .run(JSON.stringify(result), id);
      return result;
    });
  }
  async export(ids: string[], format: "json" | "xlsx") {
    if (
      !Array.isArray(ids) ||
      !ids.length ||
      ids.length > 1000 ||
      ids.some((id) => typeof id !== "string") ||
      !["json", "xlsx"].includes(format)
    )
      throw new DomainError("IMPORT_CHOICES_INVALID");
    const files: Record<string, Uint8Array> = {},
      questions: Portable[] = [];
    let bytes = 0;
    const image = (id: string) => {
      if (!id) return "";
      const a = this.library.asset(id),
        path = `images/${a.sha256}.${a.mime === "image/png" ? "png" : a.mime === "image/webp" ? "webp" : "jpg"}`;
      if (!files[path]) {
        files[path] = a.data;
        bytes += a.data.length;
      }
      if (bytes > 180 * mb || Object.keys(files).length > 490)
        throw new DomainError("LIBRARY_EXPORT_TOO_LARGE", 413);
      return path;
    };
    for (const id of new Set(ids)) {
      const q = this.library.get(id);
      questions.push({
        id: q.id,
        part: q.part,
        title: q.title,
        intro: q.intro,
        followup: q.followup ?? "",
        image: image(q.assetId),
        situation: q.situation,
        goal: q.goal,
        options: q.options,
        tags: q.tags,
        source: q.source,
        notes: q.notes,
        optionImages: (q.optionImages ?? []).map(image),
        layoutSignature:
          !!q.compositionKey &&
          q.compositionKey === JSON.stringify([q.options, q.optionImages])
            ? digest(JSON.stringify([q.options, q.optionImages, q.assetId]))
            : "",
      });
    }
    if (format === "json")
      files["manifest.json"] = strToU8(
        JSON.stringify({ schemaVersion: 1, questions }, null, 2),
      );
    else files["questions.xlsx"] = await this.workbook(questions);
    files["使用说明.txt"] = strToU8(
      "编辑后将清单与 images 文件夹一起压缩为 ZIP，再从题库导入。导入后保存为草稿，不会自动启用或生成语音。不要同时放入 manifest.json 和 questions.xlsx。题目ID用于重复及冲突检测，新题可留空。选项与选项图片每行一个。导出仅包含题目及图片，不包含录音、密钥或练习记录。",
    );
    if (files["manifest.json"]?.length > 2 * mb)
      throw new DomainError("LIBRARY_EXPORT_TOO_LARGE", 413);
    if (files["questions.xlsx"])
      boundedUnzip(Buffer.from(files["questions.xlsx"]), 50 * mb);
    const archive = Buffer.from(zipSync(files, { level: 1 }));
    if (archive.length > 50 * mb)
      throw new DomainError("LIBRARY_EXPORT_TOO_LARGE", 413);
    return archive;
  }
  private async workbook(questions: Portable[]) {
    // Runtime export fills the shipped, visually verified input template.
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(
      readFileSync(
        "content/templates/questions.xlsx",
      ) as unknown as ExcelJS.Buffer,
    );
    const sheet = wb.getWorksheet("题目")!;
    if (sheet.rowCount > 1) sheet.spliceRows(2, sheet.rowCount - 1);
    for (const [index, q] of questions.entries()) {
      const row = sheet.getRow(index + 2);
      row.values = workbookColumns.map(([key]) =>
        key === "options" || key === "optionImages"
          ? q[key].join("\n")
          : (q[key] ?? ""),
      );
      row.alignment = { vertical: "top", wrapText: true };
      row.height = 70;
    }
    return Buffer.from(await wb.xlsx.writeBuffer());
  }
}
