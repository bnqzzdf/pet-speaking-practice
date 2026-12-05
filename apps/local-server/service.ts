import { DatabaseSync } from "node:sqlite";
import { spawnSync } from "node:child_process";
import ffprobe from "@ffprobe-installer/ffprobe";
import { randomUUID, createHash, timingSafeEqual } from "node:crypto";
import { readFileSync, mkdirSync, existsSync } from "node:fs";
import { LibraryStore } from "./library.ts";
import { SpeechJobs } from "./speech-jobs.ts";
import {
  allowed,
  completion,
  createSession,
  current,
  DomainError,
  reduce,
  type Event,
  type Session,
  type SetPack,
} from "../../packages/exam-core/index.ts";
import { validatePartner } from "../../packages/ai-adapters/index.ts";
import { ConversationStore } from "./conversation.ts";
import { PracticeAssessment } from "./assessment.ts";
import { AnswerPractice } from "./answer-practice.ts";
import {
  transcribeGemini,
  pcmWav,
} from "../../packages/ai-adapters/gemini-audio.ts";
import { ProviderSettingsStore } from "./provider-settings.ts";
import {
  ProviderError,
  generatePartner,
  generateFeedback,
  transcribeAudio,
  type Fetcher,
} from "../../packages/ai-adapters/providers.ts";
import type {
  Feedback,
  ProviderSessionSetup,
} from "../../packages/api-contracts/providers.ts";
export const digest = (b: Buffer | string) =>
  createHash("sha256").update(b).digest("hex");
export class Service {
  db: DatabaseSync;
  library: LibraryStore;
  speechJobs: SpeechJobs;
  get packs(): SetPack[] {
    return this.library.packs();
  }
  providers: ProviderSettingsStore;
  conversations: ConversationStore;
  assessments: PracticeAssessment;
  answerPractice: AnswerPractice;
  private processing = new Set<string>();
  private feedbackBusy = new Set<string>();
  constructor(
    path = ".local/pet.sqlite",
    providers?: ProviderSettingsStore,
    readonly fetcher?: Fetcher,
  ) {
    this.providers =
      providers ??
      new ProviderSettingsStore(".local", process.env, path !== ":memory:");
    mkdirSync(".local", { recursive: true });
    const existed = path !== ":memory:" && existsSync(path);
    this.db = new DatabaseSync(path);
    if (
      existed &&
      (!this.db
        .prepare("SELECT 1 FROM sqlite_master WHERE name='library_meta'")
        .get() ||
        !this.db
          .prepare("SELECT 1 FROM library_meta WHERE key='text-questions-v2'")
          .get())
    ) {
      const backup = `${path}.before-library-${Date.now()}.sqlite`;
      this.db.exec(`VACUUM INTO '${backup.replaceAll("'", "''")}'`);
    }
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;
 CREATE TABLE IF NOT EXISTS sessions(id TEXT PRIMARY KEY, token TEXT, state TEXT, deleted INTEGER DEFAULT 0);
 CREATE TABLE IF NOT EXISTS events(session TEXT,id TEXT,hash TEXT,response TEXT,PRIMARY KEY(session,id));
 CREATE TABLE IF NOT EXISTS recordings(id TEXT PRIMARY KEY,session TEXT,turn TEXT,mime TEXT,finalized INTEGER DEFAULT 0,count INTEGER,duration INTEGER,synthetic INTEGER DEFAULT 0);
 CREATE TABLE IF NOT EXISTS chunks(recording TEXT,seq INTEGER,hash TEXT,data BLOB,PRIMARY KEY(recording,seq));
 CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY,session TEXT,epoch INTEGER,status TEXT,attempt INTEGER DEFAULT 0,lease INTEGER DEFAULT 0);
 CREATE TABLE IF NOT EXISTS job_errors(id TEXT PRIMARY KEY,error TEXT,retryable INTEGER);
 CREATE TABLE IF NOT EXISTS transcripts(recording TEXT PRIMARY KEY,text TEXT,model TEXT);
 CREATE TABLE IF NOT EXISTS live_transcriptions(id TEXT PRIMARY KEY,session TEXT,recording TEXT,status TEXT);
 CREATE TABLE IF NOT EXISTS feedback(session TEXT PRIMARY KEY,version INTEGER,evidence TEXT,result TEXT);
 CREATE TABLE IF NOT EXISTS provider_attempts(id TEXT PRIMARY KEY,session TEXT,n INTEGER);
 `);
    const sessionColumns = new Set(
      (
        this.db.prepare("PRAGMA table_info(sessions)").all() as {
          name: string;
        }[]
      ).map((row) => row.name),
    );
    for (const name of ["created_at", "updated_at"])
      if (!sessionColumns.has(name))
        this.db.exec(`ALTER TABLE sessions ADD COLUMN ${name} INTEGER`);
    const transcriptColumns = new Set(
      (
        this.db.prepare("PRAGMA table_info(transcripts)").all() as {
          name: string;
        }[]
      ).map((x) => x.name),
    );
    for (const name of ["provider", "source", "mode"])
      if (!transcriptColumns.has(name))
        this.db.exec(`ALTER TABLE transcripts ADD COLUMN ${name} TEXT`);
    this.conversations = new ConversationStore(
      this.db,
      this.providers,
      fetcher,
    );
    const seeds: SetPack[] = existsSync("content/private/pack.json")
      ? JSON.parse(readFileSync("content/private/pack.json", "utf8")).sets
      : [];
    this.library = new LibraryStore(this.db, seeds);
    this.speechJobs = new SpeechJobs(
      this.db,
      this.conversations,
      this.providers,
    );
    this.assessments = new PracticeAssessment(this, fetcher);
    this.answerPractice = new AnswerPractice(this);
    for (const row of this.db
      .prepare("SELECT state FROM sessions WHERE deleted=0")
      .all() as { state: string }[]) {
      const session: Session = JSON.parse(row.state);
      const pack = this.pack(session);
      if (pack) this.conversations.bind(session, pack);
    }
    this.recoverLiveSessions();
  }
  transaction<T>(f: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = f();
      this.db.exec("COMMIT");
      return result;
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }
  pack(s: Session) {
    return (
      this.library.sessionPack(s.id) ??
      this.packs.find((p) => p.id === s.setId)!
    );
  }
  read(id: string): Session {
    const r = this.db
      .prepare("SELECT state,deleted FROM sessions WHERE id=?")
      .get(id) as { state: string; deleted: number } | undefined;
    if (!r || r.deleted) throw new DomainError("SESSION_UNAVAILABLE", 404);
    return JSON.parse(r.state);
  }
  authorize(id: string, token: string) {
    const row = this.db
      .prepare("SELECT token,deleted FROM sessions WHERE id=?")
      .get(id) as { token: string; deleted: number } | undefined;
    const actual = digest(token ?? ""),
      expected = row?.token ?? digest(randomUUID());
    if (
      !timingSafeEqual(Buffer.from(actual), Buffer.from(expected)) ||
      !row ||
      row.deleted
    )
      throw new DomainError("SESSION_UNAVAILABLE", 404);
    return this.read(id);
  }
  create(
    setId: string,
    deviceId: string,
    mode: "full" | "single",
    part: number,
    side: "A" | "B",
    syntheticMode = false,
    providerSetup: ProviderSessionSetup = {},
    part2Seconds?: number,
    expectedContentVersion?: string,
    expectedConfigVersion?: number,
  ) {
    const pack = this.packs.find((p) => p.id === setId);
    if (
      !pack ||
      (pack.singlePart && (mode !== "single" || part !== pack.singlePart)) ||
      !deviceId ||
      !["full", "single"].includes(mode) ||
      ![1, 2, 3, 4].includes(part) ||
      !["A", "B"].includes(side) ||
      (part2Seconds !== undefined && ![60, 120, 180].includes(part2Seconds))
    )
      throw new DomainError("INVALID_SETUP");
    if (expectedContentVersion && expectedContentVersion !== pack.version)
      throw new DomainError("QUESTION_VERSION_CONFLICT", 409);
    const id = randomUUID(),
      token = randomUUID() + randomUUID(),
      s = createSession(id, pack, deviceId, mode, part, side);
    s.syntheticMode = syntheticMode;
    s.part2Seconds = part2Seconds ?? (mode === "single" ? 180 : 60);
    if (providerSetup.providerMode === "api")
      s.providerConfig = this.providers.lock(syntheticMode);
    else if (
      providerSetup.providerMode &&
      providerSetup.providerMode !== "demo"
    )
      throw new DomainError("INVALID_PROVIDER_MODE");
    if (expectedConfigVersion !== undefined) {
      if (expectedConfigVersion !== this.providers.view().configVersion)
        throw new DomainError("QUESTION_VERSION_CONFLICT", 409);
      const v = s.providerConfig?.voice;
      if (
        v?.enabled &&
        this.conversations.plan(
          { model: v.model, voice: v.examiner, style: "speech-v1" },
          this.conversations.scripts(s, pack),
        ).missing
      )
        throw new DomainError("SPEECH_NOT_READY", 409);
    }
    this.transaction(() => {
      this.db
        .prepare(
          "INSERT INTO sessions(id,token,state,created_at,updated_at) VALUES(?,?,?,?,?)",
        )
        .run(id, digest(token), JSON.stringify(s), Date.now(), Date.now());
      this.library.snapshot(id, pack);
      this.conversations.bind(s, pack);
      this.conversations.sync(s, pack);
    });
    return { token, state: this.view(s) };
  }
  view(s: Session) {
    const p = this.pack(s),
      c = current(s, p),
      image =
        [
          "WAIT_IMAGE",
          "WAIT_READY",
          "PROMPT",
          "AWAITING_ANSWER",
          "RECORDING",
          "PAUSED",
          "PARTNER_PENDING",
          "PARTNER_PLAYING",
          "PART_END_CONFIRM",
          "LIVE_DISCUSSION",
        ].includes(s.phase) && c.card;
    return {
      ...s,
      turns: s.turns.map((t) => ({ ...t })),
      messages: this.conversations.list(s.id),
      current: {
        questionId: c.questionId,
        text: ["WAIT_IMAGE", "WAIT_READY"].includes(s.phase) ? "" : c.text,
        card: image
          ? {
              id: c.card!.id,
              hash: c.card!.asset.sha256,
              displayRevision: s.displayRevision,
            }
          : null,
      },
      allowed: allowed(s),
      completion: completion(s, p),
      provider: s.providerConfig ?? { mode: "demo" },
      partnerJob: this.partnerJob(s.id, s.epoch),
      savedOn: "this-computer",
    };
  }
  save(s: Session) {
    this.db
      .prepare(
        "UPDATE sessions SET state=?,updated_at=? WHERE id=? AND deleted=0",
      )
      .run(JSON.stringify(s), Date.now(), s.id);
    this.conversations.sync(s, this.pack(s));
  }
  event(id: string, e: Event, internal = false, requestHash?: string) {
    return this.transaction(() => {
      const h = requestHash ?? digest(JSON.stringify(e)),
        prior = this.db
          .prepare("SELECT hash,response FROM events WHERE session=? AND id=?")
          .get(id, e.eventId) as { hash: string; response: string } | undefined;
      if (prior) {
        if (prior.hash !== h)
          throw new DomainError("EVENT_PAYLOAD_CONFLICT", 409);
        return { ...JSON.parse(prior.response), duplicate: true };
      }
      const s = this.read(id);
      if (
        s.phase === "FINISHED" &&
        (e.type === "PAUSE" || e.type === "END_SESSION")
      )
        return { state: this.view(s), duplicate: false };
      const n = reduce(s, e, this.pack(s), internal);
      this.conversations.playback(s, e.type, e.payload);
      this.save(n);
      if (n.phase === "PARTNER_PENDING")
        this.db
          .prepare(
            "INSERT OR IGNORE INTO jobs(id,session,epoch,status) VALUES(?,?,?,?)",
          )
          .run(`${id}:${n.epoch}`, id, n.epoch, "pending");
      const response = { state: this.view(n), duplicate: false };
      this.db
        .prepare("INSERT INTO events VALUES(?,?,?,?)")
        .run(id, e.eventId, h, JSON.stringify(response));
      return response;
    });
  }
  startRecording(
    id: string,
    device: string,
    epoch: number,
    mime: string,
    synthetic = false,
    recordingRequestId?: string,
  ) {
    return this.transaction(() => {
      const s = this.read(id);
      if (s.phase !== "RECORDING" || s.deviceId !== device || s.epoch !== epoch)
        throw new DomainError("INVALID_RECORDING_STATE");
      if (s.syntheticMode !== undefined && synthetic !== s.syntheticMode)
        throw new DomainError("SESSION_MODALITY_LOCKED");
      if (
        ![
          "audio/webm",
          "audio/webm;codecs=opus",
          "audio/mp4",
          "audio/ogg;codecs=opus",
          "text/x-synthetic",
        ].includes(mime) ||
        (mime === "text/x-synthetic" && !synthetic)
      )
        throw new DomainError("UNSUPPORTED_MIME");
      const active = this.db
        .prepare(
          "SELECT id,turn,mime FROM recordings WHERE session=? AND finalized=0 AND count IS NULL",
        )
        .get(id) as { id: string; turn: string; mime: string } | undefined;
      if (active) {
        if (
          active.id === recordingRequestId &&
          active.turn === s.turnId &&
          active.mime === mime
        )
          return { recordingId: active.id, turnId: s.turnId };
        throw new DomainError("ACTIVE_RECORDING_EXISTS", 409);
      }
      if (recordingRequestId && !/^[0-9a-f-]{36}$/i.test(recordingRequestId))
        throw new DomainError("INVALID_RECORDING_ID");
      const recordingId = recordingRequestId ?? randomUUID();
      this.db
        .prepare(
          "INSERT INTO recordings(id,session,turn,mime,synthetic) VALUES(?,?,?,?,?)",
        )
        .run(recordingId, id, s.turnId, mime, synthetic ? 1 : 0);
      return { recordingId, turnId: s.turnId };
    });
  }
  recording(id: string) {
    const r = this.db.prepare("SELECT * FROM recordings WHERE id=?").get(id) as
      | {
          id: string;
          session: string;
          turn: string;
          mime: string;
          finalized: number;
          count: number;
          duration: number;
          synthetic: number;
        }
      | undefined;
    if (!r) throw new DomainError("RECORDING_UNAVAILABLE", 404);
    this.read(r.session);
    return r;
  }
  chunk(rid: string, seq: number, bytes: Buffer, hash: string) {
    return this.transaction(() => {
      const r = this.recording(rid);
      if (r.count === -1) throw new DomainError("RECORDING_ABANDONED", 409);
      if (
        !Number.isInteger(seq) ||
        seq < 0 ||
        seq > 150 ||
        !bytes.length ||
        bytes.length > 5_000_000 ||
        digest(bytes) !== hash
      )
        throw new DomainError("INVALID_CHUNK");
      const old = this.db
        .prepare("SELECT hash FROM chunks WHERE recording=? AND seq=?")
        .get(rid, seq) as { hash: string } | undefined;
      if (old) {
        if (old.hash !== hash) throw new DomainError("CHUNK_CONFLICT", 409);
        return { saved: true, duplicate: true };
      }
      if (r.finalized) throw new DomainError("ALREADY_FINALIZED", 409);
      this.db
        .prepare("INSERT INTO chunks VALUES(?,?,?,?)")
        .run(rid, seq, hash, bytes);
      return { saved: true, duplicate: false };
    });
  }
  finalize(rid: string, count: number, duration: number) {
    return this.transaction(() => {
      const r = this.recording(rid);
      if (r.count === -1) throw new DomainError("RECORDING_ABANDONED", 409);
      const rows = this.db
        .prepare("SELECT seq,data FROM chunks WHERE recording=? ORDER BY seq")
        .all(rid) as { seq: number; data: Uint8Array }[];
      if (
        !Number.isInteger(count) ||
        count < 1 ||
        rows.length !== count ||
        rows.some((x, i) => x.seq !== i) ||
        !Number.isFinite(duration) ||
        !Number.isInteger(duration) ||
        duration < 100 ||
        duration > 300_000
      )
        throw new DomainError("RECORDING_INCOMPLETE");
      if (r.finalized) {
        if (r.count !== count || r.duration !== duration)
          throw new DomainError("FINALIZE_CONFLICT", 409);
        return { saved: true };
      }
      const data = Buffer.concat(rows.map((x) => Buffer.from(x.data)));
      if (!r.synthetic) {
        const webm = data
            .subarray(0, 4)
            .equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3])),
          mp4 = data.subarray(4, 8).toString() === "ftyp",
          ogg = data.subarray(0, 4).toString() === "OggS";
        if (
          !(
            (r.mime.includes("webm") && webm) ||
            (r.mime.includes("mp4") && mp4) ||
            (r.mime.includes("ogg") && ogg) ||
            (r.mime === "audio/wav" &&
              data.subarray(0, 4).toString() === "RIFF" &&
              data.subarray(8, 12).toString() === "WAVE")
          ) ||
          data.length < 512
        )
          throw new DomainError("AUDIO_CONTAINER_INVALID");
        const probe = spawnSync(
          ffprobe.path,
          [
            "-v",
            "error",
            "-select_streams",
            "a",
            "-count_frames",
            "-show_entries",
            "stream=codec_type,nb_read_frames",
            "-of",
            "json",
            "-i",
            "pipe:0",
          ],
          {
            input: data,
            timeout: 10_000,
            maxBuffer: 100_000,
            windowsHide: true,
          },
        );
        let result: {
          streams?: { codec_type: string; nb_read_frames: string }[];
        };
        try {
          result = JSON.parse(probe.stdout?.toString() ?? "");
        } catch {
          throw new DomainError("AUDIO_DECODE_FAILED");
        }
        if (
          probe.status !== 0 ||
          probe.error ||
          probe.stderr?.toString().trim() ||
          !result.streams?.some(
            (x) => x.codec_type === "audio" && Number(x.nb_read_frames) > 0,
          )
        )
          throw new DomainError("AUDIO_DECODE_FAILED");
      }
      this.db
        .prepare(
          "UPDATE recordings SET finalized=1,count=?,duration=? WHERE id=?",
        )
        .run(count, duration, rid);
      return {
        saved: true,
        validation: r.synthetic
          ? "synthetic"
          : "ffprobe-audio-frames-verified; real device listening pending",
      };
    });
  }
  submit(id: string, e: Event, transcripts?: string[]) {
    e = structuredClone(e);
    const requestHash = digest(JSON.stringify(e));
    const prior = this.db
      .prepare("SELECT hash,response FROM events WHERE session=? AND id=?")
      .get(id, e.eventId) as { hash: string; response: string } | undefined;
    if (prior) {
      if (prior.hash !== requestHash)
        throw new DomainError("EVENT_PAYLOAD_CONFLICT", 409);
      return { ...JSON.parse(prior.response), duplicate: true };
    }
    const ids = e.payload.recordingIds;
    if (!Array.isArray(ids) || !ids.length || new Set(ids).size !== ids.length)
      throw new DomainError("RECORDING_INCOMPLETE");
    const recordings = ids.map((r) => this.recording(String(r)));
    const s = this.read(id);
    if (
      recordings.some(
        (r) =>
          r.session !== id ||
          r.turn !== String(e.payload.turnId) ||
          !r.finalized,
      )
    )
      throw new DomainError("RECORDING_INCOMPLETE");
    e.payload.synthetic = recordings.some((r) => r.synthetic === 1);
    e.payload.text = e.payload.synthetic
      ? String(e.payload.text ?? "").slice(0, 12000)
      : (transcripts?.join("\n") ?? "");
    if (s.providerConfig && !e.payload.synthetic && !transcripts)
      throw new DomainError("TRANSCRIPT_REQUIRED");
    return this.event(id, e, true, requestHash);
  }
  async submitWithProvider(id: string, e: Event) {
    const s = this.read(id);
    if (!s.providerConfig || s.syntheticMode) return this.submit(id, e);
    const requestHash = digest(JSON.stringify(e));
    const previous = this.db
      .prepare("SELECT hash,response FROM events WHERE session=? AND id=?")
      .get(id, e.eventId) as { hash: string; response: string } | undefined;
    if (previous) {
      if (previous.hash !== requestHash)
        throw new DomainError("EVENT_PAYLOAD_CONFLICT", 409);
      return { ...JSON.parse(previous.response), duplicate: true };
    }
    if (
      s.epoch !== e.epoch ||
      s.revision !== e.revision ||
      s.deviceId !== e.deviceId ||
      s.phase !== "RECORDING"
    )
      throw new DomainError("STALE_EPOCH", 409);
    if (
      e.payload.turnId !== s.turnId ||
      e.payload.questionId !== current(s, this.pack(s)).questionId
    )
      throw new DomainError("BINDING_MISMATCH");
    const ids = e.payload.recordingIds;
    if (
      !Array.isArray(ids) ||
      !ids.length ||
      ids.length > 12 ||
      new Set(ids).size !== ids.length
    )
      throw new DomainError("RECORDING_INCOMPLETE");
    const rows = ids.map((x) => this.recording(String(x)));
    if (
      rows.some(
        (r) =>
          r.session !== id ||
          r.turn !== s.turnId ||
          !r.finalized ||
          r.synthetic,
      ) ||
      rows.reduce((n, r) => n + r.duration, 0) > 300_000
    )
      throw new DomainError("RECORDING_INCOMPLETE");
    const processingKey = `transcript:${id}:${s.turnId}`;
    if (this.processing.has(processingKey))
      throw new DomainError("TRANSCRIPTION_IN_PROGRESS", 409);
    this.processing.add(processingKey);
    try {
      const stamp = this.providers.stamp(),
        texts: string[] = [];
      for (const r of rows) {
        const cached = this.db
          .prepare("SELECT text FROM transcripts WHERE recording=?")
          .get(r.id) as { text: string } | undefined;
        if (cached) {
          texts.push(cached.text);
          continue;
        }
        const attempts =
          (
            this.db
              .prepare("SELECT n FROM provider_attempts WHERE id=?")
              .get(`transcript:${r.id}`) as { n: number } | undefined
          )?.n ?? 0;
        if (attempts >= 2) throw new ProviderError("TRANSCRIPTION_RETRY_LIMIT");
        const data = this.db
          .prepare("SELECT data FROM chunks WHERE recording=? ORDER BY seq")
          .all(r.id) as { data: Uint8Array }[];
        const key = this.providers.transcriptionKey(s.providerConfig);
        this.db
          .prepare("INSERT OR REPLACE INTO provider_attempts VALUES(?,?,?)")
          .run(`transcript:${r.id}`, id, attempts + 1);
        const transcribe =
          s.providerConfig.transcriptionProvider === "gemini"
            ? transcribeGemini
            : transcribeAudio;
        const text = await transcribe(
          key,
          s.providerConfig.transcriptionModel,
          Buffer.concat(data.map((x) => Buffer.from(x.data))),
          r.mime,
          this.fetcher,
        );
        this.providers.assertStamp(stamp);
        const now = this.read(id);
        if (
          now.epoch !== s.epoch ||
          now.deviceId !== s.deviceId ||
          now.phase !== "RECORDING"
        )
          throw new DomainError("STALE_EPOCH", 409);
        this.db
          .prepare(
            "INSERT OR REPLACE INTO transcripts(recording,text,model,provider,source,mode) VALUES(?,?,?,?,?,?)",
          )
          .run(
            r.id,
            text,
            s.providerConfig.transcriptionModel,
            s.providerConfig.transcriptionProvider ?? "openai",
            "file",
            "verbatim",
          );
        texts.push(text);
      }
      this.providers.assertStamp(stamp);
      return this.submit(id, e, texts);
    } finally {
      this.processing.delete(processingKey);
    }
  }
  abandonIncomplete(id: string, deviceId: string) {
    return this.transaction(() => {
      const s = this.read(id);
      if (s.deviceId !== deviceId)
        throw new DomainError("DEVICE_TAKEN_OVER", 409);
      this.db
        .prepare(
          "DELETE FROM chunks WHERE recording IN (SELECT id FROM recordings WHERE session=? AND finalized=0)",
        )
        .run(id);
      this.db
        .prepare(
          "UPDATE recordings SET count=-1 WHERE session=? AND finalized=0",
        )
        .run(id);
      return { discarded: true };
    });
  }
  partnerJob(id: string, epoch: number) {
    const job = this.db
      .prepare("SELECT id,status,attempt FROM jobs WHERE session=? AND epoch=?")
      .get(id, epoch) as
      { id: string; status: string; attempt: number } | undefined;
    if (!job) return null;
    const error = this.db
      .prepare("SELECT error,retryable FROM job_errors WHERE id=?")
      .get(job.id) as { error: string; retryable: number } | undefined;
    return {
      status: job.status,
      attempt: job.attempt,
      ...(error ? { error: error.error } : {}),
      retryable:
        job.status === "failed" && job.attempt < 2 && !!error?.retryable,
    };
  }
  retryPartner(id: string, deviceId: string) {
    const s = this.read(id),
      job = this.partnerJob(id, s.epoch);
    if (s.deviceId !== deviceId)
      throw new DomainError("DEVICE_TAKEN_OVER", 409);
    if (s.phase !== "PARTNER_PENDING" || !job?.retryable)
      throw new DomainError("PARTNER_RETRY_UNAVAILABLE");
    this.db
      .prepare(
        "UPDATE jobs SET status='pending',lease=0 WHERE session=? AND epoch=?",
      )
      .run(id, s.epoch);
    return { state: this.view(s) };
  }
  async runJobs() {
    this.runDemoJobs();
    const jobs = this.db
      .prepare(
        "SELECT id,session,epoch,attempt FROM jobs WHERE status='pending' OR (status='running' AND lease<?)",
      )
      .all(Date.now()) as {
      id: string;
      session: string;
      epoch: number;
      attempt: number;
    }[];
    await Promise.all([
      ...jobs.map(async (j) => {
        if (this.processing.has(j.id)) return;
        let s: Session;
        try {
          s = this.read(j.session);
        } catch {
          return;
        }
        if (!s.providerConfig) return;
        if (
          s.epoch !== j.epoch ||
          s.phase !== "PARTNER_PENDING" ||
          j.attempt >= 2
        ) {
          this.db
            .prepare("UPDATE jobs SET status='stale' WHERE id=?")
            .run(j.id);
          return;
        }
        let config: ReturnType<ProviderSettingsStore["config"]>;
        try {
          config = this.providers.config(s.providerConfig);
        } catch (e) {
          this.db
            .prepare("UPDATE jobs SET status='failed' WHERE id=?")
            .run(j.id);
          this.db
            .prepare("INSERT OR REPLACE INTO job_errors VALUES(?,?,1)")
            .run(
              j.id,
              e instanceof ProviderError ? e.code : "PROVIDER_DISABLED",
            );
          return;
        }
        const claim = this.db
          .prepare(
            "UPDATE jobs SET status='running',attempt=attempt+1,lease=? WHERE id=? AND (status='pending' OR (status='running' AND lease<?))",
          )
          .run(Date.now() + 120_000, j.id, Date.now());
        if (!claim.changes) return;
        this.processing.add(j.id);
        const stamp = this.providers.stamp();
        try {
          const p = this.pack(s),
            turns = s.turns
              .filter(
                (t) =>
                  t.part === 3 &&
                  t.status === "answered" &&
                  !t.excluded &&
                  t.text.trim(),
              )
              .slice(-6)
              .map((t) => ({ id: t.id, text: t.text }));
          const response = await generatePartner(
            config,
            {
              situation: [p.p3.situation || p.p3.intro, p.p3.goal]
                .filter(Boolean)
                .join("\n"),
              options: p.p3.options,
              turns,
              previousPartnerText: s.partnerText,
              conversation: this.conversations
                .list(s.id)
                .filter((m) => m.part === 3 && m.status === "completed")
                .slice(-12)
                .map(({ role, text }) => ({ role, text })),
            },
            this.fetcher,
          );
          this.providers.assertStamp(stamp);
          this.transaction(() => {
            const now = this.read(j.session);
            if (
              now.epoch !== j.epoch ||
              now.phase !== "PARTNER_PENDING" ||
              now.deviceId !== s.deviceId
            ) {
              this.db
                .prepare("UPDATE jobs SET status='stale' WHERE id=?")
                .run(j.id);
              return;
            }
            const n = reduce(
              now,
              {
                eventId: j.id,
                revision: now.revision,
                epoch: now.epoch,
                deviceId: now.deviceId,
                type: "PARTNER_VALIDATED",
                payload: { text: response.reply_text },
              },
              p,
              true,
            );
            this.save(n);
            this.db
              .prepare("UPDATE jobs SET status='done' WHERE id=?")
              .run(j.id);
            this.db.prepare("DELETE FROM job_errors WHERE id=?").run(j.id);
          });
        } catch (e) {
          let active = false;
          try {
            const now = this.read(j.session);
            active = now.epoch === j.epoch && now.phase === "PARTNER_PENDING";
          } catch {}
          this.db
            .prepare("UPDATE jobs SET status=? WHERE id=?")
            .run(active ? "failed" : "stale", j.id);
          if (active)
            this.db
              .prepare("INSERT OR REPLACE INTO job_errors VALUES(?,?,?)")
              .run(
                j.id,
                e instanceof ProviderError ? e.code : "PARTNER_FAILED",
                e instanceof ProviderError && e.retryable ? 1 : 0,
              );
        } finally {
          this.processing.delete(j.id);
        }
      }),
      this.runLiveTranscriptions(),
    ]);
  }
  runDemoJobs() {
    const jobs = this.db
      .prepare(
        "SELECT * FROM jobs WHERE status='pending' OR (status='running' AND lease<?)",
      )
      .all(Date.now()) as {
      id: string;
      session: string;
      epoch: number;
      attempt: number;
    }[];
    for (const j of jobs) {
      try {
        if (this.read(j.session).providerConfig) continue;
      } catch {}
      this.transaction(() => {
        const claim = this.db
          .prepare(
            "UPDATE jobs SET status='running',attempt=attempt+1,lease=? WHERE id=? AND (status='pending' OR lease<?)",
          )
          .run(Date.now() + 10_000, j.id, Date.now());
        if (!claim.changes) return;
        let s: Session;
        try {
          s = this.read(j.session);
        } catch {
          this.db
            .prepare("UPDATE jobs SET status='cancelled' WHERE id=?")
            .run(j.id);
          return;
        }
        if (
          s.epoch !== j.epoch ||
          s.phase !== "PARTNER_PENDING" ||
          j.attempt >= 2
        ) {
          this.db
            .prepare("UPDATE jobs SET status='stale' WHERE id=?")
            .run(j.id);
          return;
        }
        const p = this.pack(s);
        const response = validatePartner(
          {
            schema_version: 1,
            role: "candidate_b",
            reply_text: `What do you think about ${p.p3.options[s.turns.filter((t) => t.part === 3).length % p.p3.options.length]}? We could compare that with your suggestion.`,
            used_option_ids: [
              p.p3.options[
                s.turns.filter((t) => t.part === 3).length % p.p3.options.length
              ],
            ],
            move: "respond_and_invite",
            evidence_turn_ids: [],
            needs_clarification: false,
          },
          p.p3.options,
          [],
        );
        const n = reduce(
          s,
          {
            eventId: j.id,
            revision: s.revision,
            epoch: s.epoch,
            deviceId: s.deviceId,
            type: "PARTNER_VALIDATED",
            payload: { text: response.reply_text },
          },
          p,
          true,
        );
        this.save(n);
        this.db.prepare("UPDATE jobs SET status='done' WHERE id=?").run(j.id);
      });
    }
  }
  takeover(id: string, deviceId: string) {
    return this.transaction(() => {
      const s = this.read(id);
      s.deviceId = deviceId;
      s.epoch++;
      s.revision++;
      s.resumePhase =
        s.phase === "PAUSED"
          ? s.resumePhase
          : s.phase === "RECORDING" || s.phase.startsWith("PARTNER")
            ? "AWAITING_ANSWER"
            : s.phase;
      if (s.phase !== "FINISHED") s.phase = "PAUSED";
      this.save(s);
      return this.view(s);
    });
  }
  exclude(id: string, turnId: string) {
    let s = this.read(id);
    const t = s.turns.find((t) => t.id === turnId);
    if (!t) throw new DomainError("TURN_UNAVAILABLE");
    t.excluded = true;
    if (s.phase === "PARTNER_PENDING" || s.phase === "PARTNER_PLAYING") {
      s = reduce(
        s,
        {
          eventId: randomUUID(),
          revision: s.revision,
          epoch: s.epoch,
          deviceId: s.deviceId,
          type: "PAUSE",
          payload: {},
        },
        this.pack(s),
      );
    }
    this.db.prepare("DELETE FROM feedback WHERE session=?").run(id);
    s.revision++;
    this.save(s);
    return this.view(s);
  }
  delete(id: string) {
    this.transaction(() => {
      this.read(id);
      this.db
        .prepare("UPDATE jobs SET status='cancelled' WHERE session=?")
        .run(id);
      this.db
        .prepare(
          "DELETE FROM chunks WHERE recording IN (SELECT id FROM recordings WHERE session=?)",
        )
        .run(id);
      this.db.prepare("DELETE FROM recordings WHERE session=?").run(id);
      this.db
        .prepare(
          "DELETE FROM transcripts WHERE recording NOT IN (SELECT id FROM recordings)",
        )
        .run();
      this.db
        .prepare(
          "DELETE FROM job_errors WHERE id IN (SELECT id FROM jobs WHERE session=?)",
        )
        .run(id);
      this.db.prepare("DELETE FROM feedback WHERE session=?").run(id);
      this.db.prepare("DELETE FROM assessments WHERE session=?").run(id);
      this.db.prepare("DELETE FROM assessment_reviews WHERE session=?").run(id);
      this.db.prepare("DELETE FROM answer_references WHERE session=?").run(id);
      this.db.prepare("DELETE FROM answer_retries WHERE session=?").run(id);
      this.db.prepare("DELETE FROM provider_attempts WHERE session=?").run(id);
      this.db.prepare("DELETE FROM events WHERE session=?").run(id);
      this.conversations.delete(id);
      this.db.prepare("DELETE FROM session_content WHERE session=?").run(id);
      this.db.prepare("DELETE FROM session_speech WHERE session=?").run(id);
      this.db
        .prepare("DELETE FROM live_transcriptions WHERE session=?")
        .run(id);
      this.db
        .prepare("UPDATE sessions SET deleted=1,state='{}',token='' WHERE id=?")
        .run(id);
    });
  }
  assertLive(id: string, device: string, epoch: number) {
    const s = this.read(id);
    if (
      s.deviceId !== device ||
      s.epoch !== epoch ||
      s.phase !== "LIVE_DISCUSSION" ||
      !(
        s.providerConfig?.voice?.live ||
        s.providerConfig?.realtime?.provider === "qwen"
      ) ||
      s.syntheticMode
    )
      throw new DomainError("STALE_LIVE_SESSION", 409);
    this.providers.liveConfig(s.providerConfig!);
    return s;
  }
  startLiveTurn(id: string, device: string, epoch: number) {
    return this.transaction(() => {
      const s = this.assertLive(id, device, epoch);
      const turnId = `${id}:live:${randomUUID()}`,
        recordingId = randomUUID();
      this.db
        .prepare(
          "INSERT INTO recordings(id,session,turn,mime,synthetic) VALUES(?,?,?,?,0)",
        )
        .run(recordingId, id, turnId, "audio/pcm");
      this.conversations.put(id, {
        id: turnId,
        role: "candidate",
        part: 3,
        questionId: this.pack(s).p3.id,
        text: "",
        source: "live-transcript",
        status: "started",
        createdAt: Date.now(),
        playedMs: 0,
        recordingIds: [recordingId],
      });
      return { turnId, recordingId };
    });
  }
  saveLiveChunk(recordingId: string, seq: number, data: Buffer) {
    const r = this.recording(recordingId);
    if (
      r.finalized ||
      r.mime !== "audio/pcm" ||
      !Number.isInteger(seq) ||
      seq < 0 ||
      seq > 8000 ||
      !data.length ||
      data.length > 32000 ||
      data.length % 2
    )
      throw new DomainError("INVALID_LIVE_AUDIO");
    this.db
      .prepare("INSERT INTO chunks VALUES(?,?,?,?)")
      .run(recordingId, seq, digest(data), data);
  }
  finishLiveTurn(
    id: string,
    turnId: string,
    recordingId: string,
    interrupted = false,
  ) {
    const s = this.read(id),
      r = this.recording(recordingId);
    if (r.session !== id || r.turn !== turnId || r.finalized) return;
    const chunks = this.db
      .prepare("SELECT data FROM chunks WHERE recording=? ORDER BY seq")
      .all(recordingId) as { data: Uint8Array }[];
    const pcm = Buffer.concat(chunks.map((x) => Buffer.from(x.data)));
    if (pcm.length < 3200) {
      this.conversations.patch(id, turnId, { status: "failed" });
      this.db
        .prepare("UPDATE recordings SET count=-1 WHERE id=?")
        .run(recordingId);
      return;
    }
    const wav = pcmWav(pcm, 16000);
    this.transaction(() => {
      this.db.prepare("DELETE FROM chunks WHERE recording=?").run(recordingId);
      this.db
        .prepare("INSERT INTO chunks VALUES(?,?,?,?)")
        .run(recordingId, 0, digest(wav), wav);
      // This is our own validated PCM, so duration and WAV format are exact.
      this.db
        .prepare(
          "UPDATE recordings SET mime='audio/wav',finalized=1,count=1,duration=? WHERE id=?",
        )
        .run(Math.round(pcm.length / 32), recordingId);
      const m = this.conversations.get(id, turnId)!;
      s.turns.push({
        id: turnId,
        questionId: this.pack(s).p3.id,
        part: 3,
        status: "answered",
        recordingIds: [recordingId],
        text: m.text,
        synthetic: false,
        excluded: interrupted,
        followup: false,
      });
      s.revision++;
      this.conversations.patch(id, turnId, {
        status: interrupted ? "interrupted" : "completed",
        transcription: "pending",
      });
      this.db
        .prepare(
          "INSERT OR IGNORE INTO live_transcriptions VALUES(?,?,?,'pending')",
        )
        .run(turnId, id, recordingId);
      this.save(s);
    });
  }
  liveTranscript(id: string, turnId: string, text: string) {
    if (text.length > 12000) throw new DomainError("TRANSCRIPT_TOO_LARGE");
    const s = this.read(id),
      t = s.turns.find((x) => x.id === turnId);
    if (this.conversations.get(id, turnId)?.source === "transcript") return;
    this.conversations.patch(id, turnId, { text });
    const message = this.conversations.get(id, turnId);
    for (const recording of message?.recordingIds ?? [])
      this.db
        .prepare(
          "INSERT OR REPLACE INTO transcripts(recording,text,model,provider,source,mode) VALUES(?,?,?,?,?,?)",
        )
        .run(
          recording,
          text,
          s.providerConfig?.realtime?.model ??
            s.providerConfig?.voice?.liveModel ??
            "gemini-live",
          s.providerConfig?.realtime?.provider ?? "gemini",
          "live",
          "live-transcript",
        );
    if (t) {
      t.text = text;
      s.revision++;
      this.save(s);
    }
  }
  async runLiveTranscriptions() {
    const jobs = this.db
      .prepare("SELECT * FROM live_transcriptions WHERE status='pending'")
      .all() as { id: string; session: string; recording: string }[];
    for (const job of jobs) {
      if (this.processing.has(job.id)) continue;
      this.processing.add(job.id);
      try {
        const s = this.read(job.session),
          locked = s.providerConfig!,
          stamp = this.providers.stamp();
        const key = this.providers.transcriptionKey(locked);
        const rows = this.db
          .prepare("SELECT data FROM chunks WHERE recording=? ORDER BY seq")
          .all(job.recording) as { data: Uint8Array }[];
        const transcribe =
          locked.transcriptionProvider === "gemini"
            ? transcribeGemini
            : transcribeAudio;
        const text = await transcribe(
          key,
          locked.transcriptionModel,
          Buffer.concat(rows.map((r) => Buffer.from(r.data))),
          "audio/wav",
          this.fetcher,
        );
        this.providers.assertStamp(stamp);
        // This job only corrects its own saved recording; it never advances a live session.
        const now = this.read(job.session),
          turn = now.turns.find((t) => t.id === job.id);
        if (!turn) throw new DomainError("SESSION_UNAVAILABLE");
        this.transaction(() => {
          turn.text = text;
          now.revision++;
          this.db
            .prepare(
              "INSERT OR REPLACE INTO transcripts(recording,text,model,provider,source,mode) VALUES(?,?,?,?,?,?)",
            )
            .run(
              job.recording,
              text,
              locked.transcriptionModel,
              locked.transcriptionProvider ?? "openai",
              "file",
              "verbatim",
            );
          this.conversations.patch(now.id, job.id, {
            text,
            source: "transcript",
            transcription: "verified",
          });
          this.db
            .prepare("UPDATE live_transcriptions SET status='done' WHERE id=?")
            .run(job.id);
          this.save(now);
        });
      } catch {
        this.db
          .prepare("UPDATE live_transcriptions SET status='failed' WHERE id=?")
          .run(job.id);
        this.conversations.patch(job.session, job.id, {
          transcription: "failed",
        });
      } finally {
        this.processing.delete(job.id);
      }
    }
  }
  private recoverLiveSessions() {
    const rows = this.db
      .prepare("SELECT id FROM sessions WHERE deleted=0")
      .all() as { id: string }[];
    for (const { id } of rows) {
      const snapshot = this.read(id);
      if (snapshot.phase !== "LIVE_DISCUSSION") continue;
      const drafts = this.db
        .prepare(
          "SELECT id,turn FROM recordings WHERE session=? AND mime='audio/pcm' AND finalized=0 AND (count IS NULL OR count>=0)",
        )
        .all(id) as { id: string; turn: string }[];
      for (const draft of drafts)
        this.finishLiveTurn(id, draft.turn, draft.id, true);
      const s = this.read(id);
      this.event(id, {
        eventId: randomUUID(),
        deviceId: s.deviceId,
        epoch: s.epoch,
        revision: s.revision,
        type: "PAUSE",
        payload: {},
      });
    }
  }
  feedback(id: string): Feedback {
    const s = this.read(id);
    const row = this.db
      .prepare("SELECT result,evidence FROM feedback WHERE session=?")
      .get(id) as { result: string; evidence: string } | undefined;
    if (row && row.evidence === digest(JSON.stringify(s.turns)))
      return JSON.parse(row.result);
    return {
      status: "unavailable",
      version: 0,
      strengths: [],
      improvements: [],
      nextPracticeTarget: "",
      pronunciation: "not-assessed",
      officialScorePrediction: null,
      error: s.providerConfig
        ? "FEEDBACK_NOT_GENERATED"
        : "DEMO_HAS_NO_ASSESSMENT",
    };
  }
  async rebuildFeedback(id: string): Promise<Feedback> {
    const s = this.read(id);
    if (!s.providerConfig) throw new ProviderError("DEMO_HAS_NO_ASSESSMENT");
    if (s.phase !== "FINISHED") throw new DomainError("FINISH_PRACTICE_FIRST");
    if (this.conversations.list(id).some((m) => m.transcription === "pending"))
      throw new ProviderError("TRANSCRIPTION_IN_PROGRESS");
    if (this.feedbackBusy.has(id))
      throw new DomainError("FEEDBACK_IN_PROGRESS", 409);
    const evidence = digest(JSON.stringify(s.turns)),
      attemptKey = `${id}:${evidence}`;
    const attempts =
      (
        this.db
          .prepare("SELECT n FROM provider_attempts WHERE id=?")
          .get(`feedback:${attemptKey}`) as { n: number } | undefined
      )?.n ?? 0;
    if (attempts >= 2) throw new ProviderError("FEEDBACK_RETRY_LIMIT");
    if (!s.turns.some((t) => !t.synthetic && !t.excluded && t.text.trim()))
      throw new ProviderError("NO_REAL_TRANSCRIPT_EVIDENCE");
    const config = this.providers.config(s.providerConfig);
    this.db
      .prepare("INSERT OR REPLACE INTO provider_attempts VALUES(?,?,?)")
      .run(`feedback:${attemptKey}`, id, attempts + 1);
    this.feedbackBusy.add(id);
    const stamp = this.providers.stamp();
    const previous = this.db
      .prepare("SELECT version FROM feedback WHERE session=?")
      .get(id) as { version: number } | undefined;
    try {
      const result = await generateFeedback(
        config,
        s.turns.filter(
          (t) => this.conversations.get(id, t.id)?.source !== "live-transcript",
        ),
        this.fetcher,
      );
      this.providers.assertStamp(stamp);
      const now = this.read(id);
      if (
        now.phase !== "FINISHED" ||
        digest(JSON.stringify(now.turns)) !== evidence
      )
        throw new DomainError("FEEDBACK_EVIDENCE_CHANGED", 409);
      const report: Feedback = {
        status: "ready",
        version: (previous?.version ?? 0) + 1,
        provider: s.providerConfig.id,
        model: s.providerConfig.model,
        ...result,
        pronunciation: "not-assessed",
        officialScorePrediction: null,
      };
      this.db
        .prepare("INSERT OR REPLACE INTO feedback VALUES(?,?,?,?)")
        .run(id, report.version, evidence, JSON.stringify(report));
      return report;
    } finally {
      this.feedbackBusy.delete(id);
    }
  }
  diagnostics(id: string) {
    const s = this.read(id);
    return {
      sessionId: id,
      phase: s.phase,
      revision: s.revision,
      epoch: s.epoch,
      contentVersion: s.contentVersion,
      interruptions: s.interruptions,
      eventCount: (
        this.db
          .prepare("SELECT COUNT(*) AS n FROM events WHERE session=?")
          .get(id) as { n: number }
      ).n,
      jobs: this.db
        .prepare(
          "SELECT status,COUNT(*) AS n FROM jobs WHERE session=? GROUP BY status",
        )
        .all(id),
      provider: s.providerConfig
        ? {
            id: s.providerConfig.id,
            model: s.providerConfig.model,
            configVersion: s.providerConfig.configVersion,
          }
        : "demo",
      cost: s.providerConfig ? "not-reconciled" : 0,
    };
  }
}
