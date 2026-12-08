import { createHash } from "node:crypto";
import type {
  AnswerPracticeView,
  AnswerRetry,
} from "../../packages/api-contracts/answer-practice.ts";
import { generateAnswerReference } from "../../packages/ai-adapters/answer-reference.ts";
import {
  ProviderError,
  type InlineMedia,
} from "../../packages/ai-adapters/providers.ts";
import { DomainError } from "../../packages/exam-core/index.ts";
import { PracticeRecords } from "./records.ts";
import type { Service } from "./service.ts";

export class AnswerPractice {
  private busy = new Map<string, Set<string>>();
  constructor(private service: Service) {
    service.db
      .exec(`CREATE TABLE IF NOT EXISTS answer_references(session TEXT,turn TEXT,evidence TEXT,result TEXT,PRIMARY KEY(session,turn));
      CREATE TABLE IF NOT EXISTS answer_retries(id TEXT PRIMARY KEY,session TEXT,turn TEXT,createdAt INTEGER,durationMs INTEGER,mime TEXT,hash TEXT,data BLOB);
      CREATE INDEX IF NOT EXISTS answer_retries_by_turn ON answer_retries(session,turn,createdAt);`);
  }
  view(id: string): AnswerPracticeView {
    const { session, record, input, evidence } =
      this.service.assessments.snapshot(id);
    const reason =
      session.phase !== "FINISHED"
        ? "FINISH_PRACTICE_FIRST"
        : (this.service.assessments.view(id).reason ??
          (!input.turns.some((t) => t.text.trim())
            ? "REVIEW_TRANSCRIPT_REQUIRED"
            : null));
    return {
      ready: reason === null,
      reason,
      busyTurnIds: [...(this.busy.get(id) ?? [])],
      pendingTranscription: record.entries.some(
        (e) =>
          e.role === "candidate" &&
          !e.excluded &&
          !e.synthetic &&
          e.transcription === "pending",
      ),
      turns: input.turns
        .filter((t) => t.text.trim())
        .map((t) => {
          const entryIndex = record.entries.findIndex(
            (e) => e.id === t.id && e.role === "candidate",
          );
          const entry = record.entries[entryIndex];
          const previousTurn =
            t.part === 3
              ? record.entries.slice(0, entryIndex).findLast(
                  (e) =>
                    e.part === 3 &&
                    e.questionId === entry?.questionId &&
                    (e.role === "candidate" ||
                      (e.role === "partner" && e.status === "completed")),
                )
              : undefined;
          const row = this.service.db
            .prepare(
              "SELECT evidence,result FROM answer_references WHERE session=? AND turn=?",
            )
            .get(id, t.id) as { evidence: string; result: string } | undefined;
          return {
            id: t.id,
            part: t.part,
            questionId: entry?.questionId ?? "",
            questionText: t.questionText,
            originalAnswer: t.text,
            partnerText:
              previousTurn?.role === "partner" ? previousTurn.text : null,
            image:
              record.assets.find(
                (a) => a.kind === "image" && a.part === t.part,
              ) ?? null,
            recordings: record.assets.filter(
              (a) => a.kind === "candidate" && entry?.assetIds.includes(a.id),
            ),
            reference:
              row?.evidence === evidence ? JSON.parse(row.result) : null,
            retries: this.service.db
              .prepare(
                "SELECT id,createdAt,durationMs FROM answer_retries WHERE session=? AND turn=? ORDER BY createdAt,id",
              )
              .all(id, t.id) as unknown as AnswerRetry[],
          };
        }),
    };
  }
  async generate(id: string, turnId: string) {
    const view = this.view(id);
    const target = view.turns.find((t) => t.id === turnId);
    if (!target) throw new DomainError("REFERENCE_TURN_UNAVAILABLE", 404);
    if (target.reference) return view;
    if (!view.ready) throw new ProviderError(view.reason!);
    if (view.busyTurnIds.length)
      throw new DomainError("REFERENCE_IN_PROGRESS", 409);
    const { session, record, input, evidence } =
      this.service.assessments.snapshot(id);
    const config = this.service.providers.config(session.providerConfig!);
    const stamp = this.service.providers.stamp();
    this.busy.set(id, new Set([turnId]));
    try {
      const turn = input.turns.find((t) => t.id === turnId)!;
      const index = input.context.findIndex(
        (e) => e.id === turnId && e.role === "candidate",
      );
      const questionId = input.context[index]?.questionId;
      const context = input.context
        .slice(0, index + 1)
        .filter((e) => e.part === turn.part && e.questionId === questionId)
        .map((e) => ({
          ...e,
          text:
            e.role === "candidate"
              ? (input.turns.find((t) => t.id === e.id)?.text ?? "")
              : e.text,
        }));
      const images = input.images.filter((a) => a.part === turn.part);
      if (
        record.assets
          .filter((a) => images.some((i) => i.id === a.id))
          .reduce((n, a) => n + a.bytes, 0) > 14_000_000
      )
        throw new ProviderError("ASSESSMENT_SIZE_LIMIT");
      const records = new PracticeRecords(this.service);
      const media: InlineMedia[] = [];
      for (const asset of images) {
        const file = await records.file(id, asset.id);
        media.push({ id: asset.id, mimeType: file.mimeType, data: file.data });
      }
      const assertCurrent = () => {
        this.service.providers.assertStamp(stamp);
        if (this.service.assessments.snapshot(id).evidence !== evidence)
          throw new DomainError("REFERENCE_EVIDENCE_CHANGED", 409);
      };
      assertCurrent();
      const result = await generateAnswerReference(
        config,
        {
          ...input,
          mode: "text",
          turns: [{ ...turn, audio: [] }],
          context,
          images,
          interactiveTurnIds: input.interactiveTurnIds.filter(
            (t) => t === turnId,
          ),
        },
        media,
        this.service.fetcher,
      );
      assertCurrent();
      this.service.db
        .prepare("INSERT OR REPLACE INTO answer_references VALUES(?,?,?,?)")
        .run(
          id,
          turnId,
          evidence,
          JSON.stringify({
            ...result,
            createdAt: Date.now(),
            imageUsed: media.length > 0,
          }),
        );
    } finally {
      this.busy.delete(id);
    }
    return this.view(id);
  }
  saveRetry(
    id: string,
    turnId: string,
    retryId: string,
    durationMs: number,
    mime: string,
    data: Buffer,
  ) {
    const view = this.view(id);
    if (this.service.read(id).phase !== "FINISHED")
      throw new DomainError("FINISH_PRACTICE_FIRST");
    if (!view.turns.some((t) => t.id === turnId))
      throw new DomainError("REFERENCE_TURN_UNAVAILABLE", 404);
    const base = mime.split(";")[0].toLowerCase();
    const valid =
      Buffer.isBuffer(data) &&
      data.length >= 16 &&
      data.length <= 16 * 1024 * 1024 &&
      ((base === "audio/webm" &&
        data.subarray(0, 4).toString("hex") === "1a45dfa3") ||
        (base === "audio/ogg" && data.subarray(0, 4).toString() === "OggS") ||
        (base === "audio/mp4" && data.subarray(4, 8).toString() === "ftyp") ||
        (base === "audio/wav" &&
          data.subarray(0, 4).toString() === "RIFF" &&
          data.subarray(8, 12).toString() === "WAVE"));
    if (
      !valid ||
      !/^[0-9a-f-]{36}$/i.test(retryId) ||
      !Number.isInteger(durationMs) ||
      durationMs < 1 ||
      durationMs > 125_000
    )
      throw new DomainError("INVALID_RETRY_RECORDING");
    const hash = createHash("sha256").update(data).digest("hex");
    const existing = this.service.db
      .prepare(
        "SELECT session,turn,hash,durationMs,mime FROM answer_retries WHERE id=?",
      )
      .get(retryId) as
      | {
          session: string;
          turn: string;
          hash: string;
          durationMs: number;
          mime: string;
        }
      | undefined;
    if (existing) {
      if (
        existing.session !== id ||
        existing.turn !== turnId ||
        existing.hash !== hash ||
        existing.durationMs !== durationMs ||
        existing.mime !== base
      )
        throw new DomainError("REQUEST_CONFLICT", 409);
    } else {
      this.service.db
        .prepare("INSERT INTO answer_retries VALUES(?,?,?,?,?,?,?,?)")
        .run(retryId, id, turnId, Date.now(), durationMs, base, hash, data);
    }
    return this.view(id);
  }
  retryFile(id: string, retryId: string) {
    this.service.read(id);
    const row = this.service.db
      .prepare("SELECT mime,data FROM answer_retries WHERE session=? AND id=?")
      .get(id, retryId) as { mime: string; data: Uint8Array } | undefined;
    if (!row) throw new DomainError("ASSET_UNAVAILABLE", 404);
    return { mime: row.mime, data: Buffer.from(row.data) };
  }
}
