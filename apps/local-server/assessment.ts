import { createHash } from "node:crypto";
import { completion, DomainError } from "../../packages/exam-core/index.ts";
import {
  generateAssessment,
  type AssessmentInput,
} from "../../packages/ai-adapters/assessment.ts";
import { generatePracticeReview } from "../../packages/ai-adapters/practice-review.ts";
import {
  ProviderError,
  type Fetcher,
  type InlineMedia,
} from "../../packages/ai-adapters/providers.ts";
import type {
  AssessmentReport,
  AssessmentView,
  PracticeReview,
} from "../../packages/api-contracts/assessment.ts";
import { PracticeRecords } from "./records.ts";
import type { Service } from "./service.ts";

export class PracticeAssessment {
  private busy = new Set<string>();
  private reviewBusy = new Set<string>();
  private records: PracticeRecords;
  constructor(
    private service: Service,
    private fetcher?: Fetcher,
  ) {
    this.records = new PracticeRecords(service);
    service.db.exec(
      `CREATE TABLE IF NOT EXISTS assessments(session TEXT PRIMARY KEY,evidence TEXT,result TEXT);
       CREATE TABLE IF NOT EXISTS assessment_reviews(session TEXT PRIMARY KEY,evidence TEXT,result TEXT)`,
    );
  }
  private snapshot(id: string) {
    const session = this.service.read(id),
      record = this.records.detail(id);
    const gemini = session.providerConfig?.id === "gemini";
    const turns = session.turns
      .filter((t) => t.status === "answered" && !t.synthetic && !t.excluded)
      .flatMap((turn) => {
        const entry = record.entries.find(
          (e) => e.id === turn.id && e.role === "candidate",
        );
        if (!entry || entry.transcription === "pending") return [];
        const audio = record.assets.filter(
          (a) =>
            a.kind === "candidate" &&
            turn.recordingIds.some((rid) => a.id === `recording:${rid}`),
        );
        const verifiedText =
          entry.source !== "live-transcript" &&
          entry.transcription !== "failed";
        const text = verifiedText ? turn.text.trim() : "";
        if (!text && !(gemini && audio.length)) return [];
        return [
          {
            id: turn.id,
            part: turn.part,
            questionText: entry.questionText,
            text,
            audio: gemini
              ? audio.map((a) => ({ id: a.id, durationMs: a.durationMs }))
              : [],
          },
        ];
      });
    const interactiveTurnIds = turns
      .filter((turn) => {
        const index = record.entries.findIndex(
          (e) => e.id === turn.id && e.role === "candidate",
        );
        const candidate = record.entries[index];
        return (
          turn.part === 3 &&
          record.entries
            .slice(0, index)
            .some(
              (e) =>
                e.role === "partner" &&
                e.part === 3 &&
                e.questionId === candidate?.questionId &&
                e.status === "completed",
            )
        );
      })
      .map((turn) => turn.id);
    const input: AssessmentInput = {
      mode: gemini && turns.some((t) => t.audio.length) ? "audio" : "text",
      partial:
        session.phase !== "FINISHED" ||
        session.endedEarly ||
        !completion(session, this.service.pack(session))
          .allSelectedQuestionsAnswered ||
        turns.length !==
          session.turns.filter((t) => t.status === "answered").length,
      interactive: interactiveTurnIds.length > 0,
      interactiveTurnIds,
      turns,
      context: record.entries
        .filter(
          (e) =>
            (e.role === "candidate" && turns.some((t) => t.id === e.id)) ||
            (e.role !== "candidate" &&
              ["completed", "text-acknowledged", "context"].includes(e.status)),
        )
        .map(({ id, role, part, questionId, text, source, status }) => ({
          id,
          role,
          part,
          questionId,
          // Candidate timeline entries refer to the sanitized evidence in turns.
          text: role === "candidate" ? "" : text,
          source,
          status,
        })),
      images: gemini
        ? record.assets
            .filter(
              (a) => a.kind === "image" && turns.some((t) => t.part === a.part),
            )
            .map(({ id, part }) => ({ id, part }))
        : [],
    };
    const evidence = createHash("sha256")
      .update(JSON.stringify({ record, provider: session.providerConfig }))
      .digest("hex");
    return { session, record, input, evidence };
  }
  view(id: string): AssessmentView {
    const { session, input, evidence } = this.snapshot(id);
    const row = this.service.db
      .prepare("SELECT evidence,result FROM assessments WHERE session=?")
      .get(id) as { evidence: string; result: string } | undefined;
    let reason: string | null = null;
    if (
      !session.providerConfig ||
      session.syntheticMode ||
      session.providerConfig.dataScope !== "adult"
    )
      reason = "DEMO_HAS_NO_ASSESSMENT";
    else if (!input.turns.length)
      reason = this.service.conversations
        .list(id)
        .some((m) => m.role === "candidate" && m.transcription === "pending")
        ? "TRANSCRIPTION_IN_PROGRESS"
        : "NO_REAL_TRANSCRIPT_EVIDENCE";
    else {
      try {
        this.service.providers.config(session.providerConfig);
      } catch (e) {
        reason = e instanceof ProviderError ? e.code : "PROVIDER_UNAVAILABLE";
      }
    }
    const report: AssessmentReport | null =
      row && row.evidence === evidence ? JSON.parse(row.result) : null;
    const reviewRow = this.service.db
      .prepare("SELECT evidence,result FROM assessment_reviews WHERE session=?")
      .get(id) as { evidence: string; result: string } | undefined;
    const reviewReason =
      reason ??
      (!report
        ? "REVIEW_ASSESSMENT_REQUIRED"
        : !input.turns.some((t) => t.text.trim())
          ? "REVIEW_TRANSCRIPT_REQUIRED"
          : null);
    return {
      ready: reason === null,
      reason,
      mode: input.turns.length ? input.mode : null,
      usableTurnCount: input.turns.length,
      busy: this.busy.has(id),
      stale: !!row && row.evidence !== evidence,
      report,
      review:
        report && reviewRow?.evidence === `${evidence}:${report.version}`
          ? JSON.parse(reviewRow.result)
          : null,
      reviewBusy: this.reviewBusy.has(id),
      reviewReady: reviewReason === null,
      reviewReason,
    };
  }
  async generate(id: string): Promise<AssessmentView> {
    const view = this.view(id);
    if (!view.ready) throw new ProviderError(view.reason!);
    if (this.busy.has(id) || this.reviewBusy.has(id))
      throw new DomainError("ASSESSMENT_IN_PROGRESS", 409);
    const { session, record, input, evidence } = this.snapshot(id);
    const config = this.service.providers.config(session.providerConfig!);
    const stamp = this.service.providers.stamp();
    this.busy.add(id);
    try {
      const media: InlineMedia[] = [];
      if (config.id === "gemini") {
        const ids = [
          ...input.turns.flatMap((t) => t.audio.map((a) => a.id)),
          ...input.images.map((a) => a.id),
        ];
        if (
          record.assets
            .filter((a) => ids.includes(a.id))
            .reduce((size, a) => size + a.bytes, 0) > 14_000_000
        )
          throw new ProviderError("ASSESSMENT_SIZE_LIMIT");
        for (const assetId of ids) {
          const asset = record.assets.find((a) => a.id === assetId)!;
          // MP4 must be decoded, never relabelled as a different audio format.
          const file = await this.records.file(
            id,
            assetId,
            asset.mimeType.split(";")[0] === "audio/mp4" ? "wav" : "original",
          );
          media.push({
            id: assetId,
            mimeType: file.mimeType.split(";")[0],
            data: file.data,
          });
        }
      }
      this.service.providers.assertStamp(stamp);
      if (this.snapshot(id).evidence !== evidence)
        throw new DomainError("ASSESSMENT_EVIDENCE_CHANGED", 409);
      const result = await generateAssessment(
        config,
        input,
        media,
        this.fetcher,
        {
          beforeRequest: () => {
            this.service.providers.assertStamp(stamp);
            if (this.snapshot(id).evidence !== evidence)
              throw new DomainError("ASSESSMENT_EVIDENCE_CHANGED", 409);
          },
          onValidationRetry: (error) =>
            console.warn(
              JSON.stringify({
                time: new Date().toISOString(),
                path: `/api/records/${id}/assessment`,
                event: "validation-retry",
                error: error.code,
                diagnostics: error.diagnostics,
              }),
            ),
        },
      );
      this.service.providers.assertStamp(stamp);
      if (this.snapshot(id).evidence !== evidence)
        throw new DomainError("ASSESSMENT_EVIDENCE_CHANGED", 409);
      const previous = this.service.db
        .prepare("SELECT result FROM assessments WHERE session=?")
        .get(id) as { result: string } | undefined;
      const report: AssessmentReport = {
        ...result,
        version: previous
          ? (JSON.parse(previous.result) as AssessmentReport).version + 1
          : 1,
        createdAt: Date.now(),
        provider: config.id,
        model: config.model,
        mode: input.mode,
        rubricVersion: "pet-practice-1",
        partial: input.partial,
        turnCount: input.turns.length,
        officialScorePrediction: null,
      };
      this.service.db
        .prepare("INSERT OR REPLACE INTO assessments VALUES(?,?,?)")
        .run(id, evidence, JSON.stringify(report));
    } finally {
      this.busy.delete(id);
    }
    return this.view(id);
  }
  async generateReview(id: string): Promise<AssessmentView> {
    const view = this.view(id);
    if (!view.reviewReady) throw new ProviderError(view.reviewReason!);
    if (this.reviewBusy.has(id) || this.busy.has(id))
      throw new DomainError("REVIEW_IN_PROGRESS", 409);
    const { session, record, input, evidence } = this.snapshot(id);
    const assessment = view.report!;
    const config = this.service.providers.config(session.providerConfig!);
    const stamp = this.service.providers.stamp();
    const signature = `${evidence}:${assessment.version}`;
    this.reviewBusy.add(id);
    try {
      const media: InlineMedia[] = [];
      const imageIds =
        config.id === "gemini" ? input.images.map((a) => a.id) : [];
      if (
        record.assets
          .filter((a) => imageIds.includes(a.id))
          .reduce((n, a) => n + a.bytes, 0) > 14_000_000
      )
        throw new ProviderError("ASSESSMENT_SIZE_LIMIT");
      for (const assetId of imageIds) {
        const file = await this.records.file(id, assetId);
        media.push({ id: assetId, mimeType: file.mimeType, data: file.data });
      }
      const assertCurrent = () => {
        this.service.providers.assertStamp(stamp);
        if (
          this.snapshot(id).evidence !== evidence ||
          this.view(id).report?.version !== assessment.version
        )
          throw new DomainError("REVIEW_EVIDENCE_CHANGED", 409);
      };
      assertCurrent();
      const result = await generatePracticeReview(
        config,
        {
          ...input,
          turns: input.turns
            .filter((t) => t.text.trim())
            .map((t) => ({ ...t, audio: [] })),
        },
        assessment,
        media,
        this.fetcher,
      );
      assertCurrent();
      const previous = this.service.db
        .prepare("SELECT result FROM assessment_reviews WHERE session=?")
        .get(id) as { result: string } | undefined;
      const review: PracticeReview = {
        ...result,
        version: previous
          ? (JSON.parse(previous.result) as PracticeReview).version + 1
          : 1,
        assessmentVersion: assessment.version,
        createdAt: Date.now(),
      };
      this.service.db
        .prepare("INSERT OR REPLACE INTO assessment_reviews VALUES(?,?,?)")
        .run(id, signature, JSON.stringify(review));
    } finally {
      this.reviewBusy.delete(id);
    }
    return this.view(id);
  }
}
