import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { DomainError } from "../../packages/exam-core/index.ts";
import { ProviderError } from "../../packages/ai-adapters/providers.ts";
import type {
  SpeechJob,
  SpeechPlan,
} from "../../packages/api-contracts/library.ts";
import type { ConversationStore } from "./conversation.ts";
import type { ProviderSettingsStore } from "./provider-settings.ts";

export class SpeechJobs {
  private busy = false;
  constructor(
    private db: DatabaseSync,
    private speech: ConversationStore,
    private providers: ProviderSettingsStore,
  ) {
    db.exec(
      `CREATE TABLE IF NOT EXISTS library_speech_jobs(id TEXT PRIMARY KEY, request TEXT UNIQUE, fingerprint TEXT, data TEXT NOT NULL);
       CREATE TABLE IF NOT EXISTS library_speech_requests(request TEXT PRIMARY KEY, job TEXT NOT NULL, fingerprint TEXT NOT NULL);
       INSERT OR IGNORE INTO library_speech_requests SELECT request,id,fingerprint FROM library_speech_jobs;`,
    );
    for (const job of this.list()) {
      if (job.status === "running") {
        job.status = "queued";
        for (const item of job.items)
          if (item.status === "running") {
            item.status = item.attempts >= 3 ? "failed" : "queued";
            if (item.status === "failed") item.error = "SPEECH_RETRY_LIMIT";
          }
        if (!job.items.some((i) => i.status === "queued"))
          job.status = job.items.some((i) => i.status === "failed")
            ? "failed"
            : "completed";
        this.save(job);
      }
    }
  }
  list(): SpeechJob[] {
    return (
      this.db
        .prepare("SELECT data FROM library_speech_jobs ORDER BY rowid DESC")
        .all() as { data: string }[]
    ).map((r) => JSON.parse(r.data));
  }
  get(id: string): SpeechJob {
    const row = this.db
      .prepare("SELECT data FROM library_speech_jobs WHERE id=?")
      .get(id) as { data: string } | undefined;
    if (!row) throw new DomainError("JOB_UNAVAILABLE", 404);
    return JSON.parse(row.data);
  }
  private save(job: SpeechJob) {
    this.db
      .prepare("UPDATE library_speech_jobs SET data=? WHERE id=?")
      .run(JSON.stringify(job), job.id);
  }
  create(plan: SpeechPlan, request: string, force = false) {
    if (
      typeof request !== "string" ||
      !/^[a-zA-Z0-9_-]{8,100}$/.test(request) ||
      (force && plan.items.length !== 1)
    )
      throw new DomainError("INVALID_SPEECH_JOB");
    const fingerprint = createHash("sha256")
      .update(
        JSON.stringify([
          plan.profile,
          plan.items.map((i) => i.text).sort(),
          force,
        ]),
      )
      .digest("hex");
    const old = this.db
      .prepare(
        "SELECT j.data,r.fingerprint FROM library_speech_requests r JOIN library_speech_jobs j ON j.id=r.job WHERE r.request=?",
      )
      .get(request) as { data: string; fingerprint: string } | undefined;
    if (old) {
      if (old.fingerprint !== fingerprint)
        throw new DomainError("REQUEST_CONFLICT", 409);
      return JSON.parse(old.data) as SpeechJob;
    }
    const active = (
      this.db
        .prepare(
          "SELECT data FROM library_speech_jobs WHERE fingerprint=? ORDER BY rowid DESC",
        )
        .all(fingerprint) as { data: string }[]
    )
      .map((r) => JSON.parse(r.data) as SpeechJob)
      .find((j) => ["queued", "running"].includes(j.status));
    if (active) {
      this.db
        .prepare("INSERT INTO library_speech_requests VALUES(?,?,?)")
        .run(request, active.id, fingerprint);
      return active;
    }
    if (plan.missing || force) this.providers.speechKey();
    const job: SpeechJob = {
      id: randomUUID(),
      createdAt: Date.now(),
      profile: plan.profile,
      force,
      status: plan.missing || force ? "queued" : "completed",
      items: plan.items.map((i) => ({
        text: i.text,
        status: i.audioId && !force ? "ready" : "queued",
        attempts: 0,
        ...(i.audioId && !force ? { audioId: i.audioId } : {}),
      })),
    };
    this.db
      .prepare("INSERT INTO library_speech_jobs VALUES(?,?,?,?)")
      .run(job.id, request, fingerprint, JSON.stringify(job));
    this.db
      .prepare("INSERT INTO library_speech_requests VALUES(?,?,?)")
      .run(request, job.id, fingerprint);
    return job;
  }
  cancel(id: string) {
    const job = this.get(id);
    if (["queued", "running"].includes(job.status)) {
      job.status = "cancelled";
      this.save(job);
    }
    return job;
  }
  retry(id: string, request: string) {
    const job = this.get(id);
    if (!["failed", "cancelled"].includes(job.status))
      throw new DomainError("INVALID_SPEECH_STATE");
    // Retry uses the current profile; never mix old and new settings inside one job.
    return this.create(
      this.speech.plan(
        this.providers.speechProfile(),
        job.items.filter((i) => i.status !== "ready").map((i) => i.text),
      ),
      request,
      job.force,
    );
  }
  async tick() {
    if (this.busy) return;
    const job = this.list()
      .reverse()
      .find(
        (j) =>
          ["queued", "running"].includes(j.status) &&
          j.items.some(
            (i) => i.status === "queued" && (i.nextAt ?? 0) <= Date.now(),
          ),
      );
    if (!job) return;
    this.busy = true;
    const index = job.items.findIndex(
      (i) => i.status === "queued" && (i.nextAt ?? 0) <= Date.now(),
    );
    const item = job.items[index];
    try {
      if (
        JSON.stringify(job.profile) !==
        JSON.stringify(this.providers.speechProfile())
      ) {
        for (const i of job.items)
          if (i.status === "queued") {
            i.status = "failed";
            i.error = "PROVIDER_CONFIGURATION_CHANGED";
          }
        job.status = "failed";
        this.save(job);
        return;
      }
      job.status = "running";
      item.status = "running";
      item.attempts++;
      this.save(job);
      try {
        const result = await this.speech.render(
          job.profile,
          item.text,
          job.force,
        );
        item.audioId = result.id;
        item.status = "ready";
        delete item.error;
      } catch (e) {
        item.error =
          e instanceof DomainError || e instanceof ProviderError
            ? e.code
            : "SPEECH_GENERATION_FAILED";
        const permanent =
          /KEY|CONFIGURATION|DISABLED|CONFIGURED|AUTH|INVALID|UNSUPPORTED/.test(
            item.error,
          );
        item.status = !permanent && item.attempts < 3 ? "queued" : "failed";
        item.nextAt = Date.now() + 1000 * 2 ** item.attempts;
        if (permanent)
          for (const i of job.items)
            if (i.status === "queued") {
              i.status = "failed";
              i.error = item.error;
            }
      }
      const latest = this.get(job.id);
      if (latest.status === "cancelled") job.status = "cancelled";
      else
        job.status = job.items.some((i) => i.status === "queued")
          ? "queued"
          : job.items.some((i) => i.status === "failed")
            ? "failed"
            : "completed";
      this.save(job);
    } finally {
      this.busy = false;
    }
  }
}
