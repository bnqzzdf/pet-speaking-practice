import type { DatabaseSync } from "node:sqlite";
import type { ConversationMessage } from "../../packages/api-contracts/providers.ts";
import {
  current,
  type Session,
  type SetPack,
  DomainError,
} from "../../packages/exam-core/index.ts";
import { createHash } from "node:crypto";
import { synthesizeGemini } from "../../packages/ai-adapters/gemini-audio.ts";
import type { Fetcher } from "../../packages/ai-adapters/providers.ts";
import type { ProviderSettingsStore } from "./provider-settings.ts";

export class ConversationStore {
  private pending = new Map<string, Promise<Buffer>>();
  constructor(
    private db: DatabaseSync,
    private providers: ProviderSettingsStore,
    private fetcher?: Fetcher,
  ) {
    db.exec(`CREATE TABLE IF NOT EXISTS conversation_messages(seq INTEGER PRIMARY KEY AUTOINCREMENT, session TEXT, id TEXT, data TEXT, UNIQUE(session,id));
      CREATE TABLE IF NOT EXISTS speech_assets(id TEXT PRIMARY KEY, data BLOB, text TEXT, model TEXT, voice TEXT);
      CREATE TABLE IF NOT EXISTS speech_attempts(id TEXT PRIMARY KEY, n INTEGER);`);
  }
  list(session: string): ConversationMessage[] {
    return (
      this.db
        .prepare(
          "SELECT data FROM conversation_messages WHERE session=? ORDER BY seq",
        )
        .all(session) as { data: string }[]
    ).map((r) => JSON.parse(r.data));
  }
  get(session: string, id: string): ConversationMessage | undefined {
    const row = this.db
      .prepare(
        "SELECT data FROM conversation_messages WHERE session=? AND id=?",
      )
      .get(session, id) as { data: string } | undefined;
    return row ? JSON.parse(row.data) : undefined;
  }
  put(session: string, message: ConversationMessage) {
    this.db
      .prepare(
        "INSERT INTO conversation_messages(session,id,data) VALUES(?,?,?) ON CONFLICT(session,id) DO UPDATE SET data=excluded.data",
      )
      .run(session, message.id, JSON.stringify(message));
  }
  patch(session: string, id: string, patch: Partial<ConversationMessage>) {
    const old = this.get(session, id);
    if (old) this.put(session, { ...old, ...patch, id: old.id });
  }
  sync(s: Session, pack: SetPack) {
    if (
      ["PROMPT", "PARTNER_PLAYING"].includes(s.phase) &&
      !this.get(s.id, s.utteranceId)
    ) {
      const c = current(s, pack);
      this.put(s.id, {
        id: s.utteranceId,
        role: s.phase === "PROMPT" ? "examiner" : "partner",
        part: s.part,
        questionId: c.questionId,
        text: c.text,
        source: s.phase === "PROMPT" ? "script" : "model",
        status: "prepared",
        createdAt: Date.now(),
        playedMs: 0,
        recordingIds: [],
      });
    }
    for (const t of s.turns) {
      if (!this.get(s.id, t.id))
        this.put(s.id, {
          id: t.id,
          role: "candidate",
          part: t.part,
          questionId: t.questionId,
          text: t.text,
          source: "transcript",
          status: t.status === "answered" ? "completed" : "failed",
          createdAt: Date.now(),
          playedMs: 0,
          recordingIds: t.recordingIds,
        });
    }
  }
  playback(s: Session, type: string, payload: Record<string, unknown>) {
    const status = (
      {
        PLAYBACK_STARTED: "started",
        PLAYBACK_COMPLETED: "completed",
        PLAYBACK_INTERRUPTED: "interrupted",
        TEXT_ACKNOWLEDGED: "text-acknowledged",
      } as const
    )[type as "PLAYBACK_STARTED"];
    if (status) this.patch(s.id, s.utteranceId, { status });
    if (["PAUSE", "END_SESSION", "DISCUSSION_END_REQUESTED"].includes(type)) {
      for (const m of this.list(s.id))
        if (m.status === "started")
          this.patch(s.id, m.id, { status: "interrupted" });
    }
  }
  scripts(s: Session, p: SetPack): string[] {
    const parts = s.mode === "full" ? [1, 2, 3, 4] : [s.selectedPart];
    return [
      ...new Set(
        parts.flatMap((part) =>
          part === 1 || part === 4
            ? (part === 1 ? p.p1 : p.p4).flatMap((q) => [
                q.text,
                ...(q.followup ? [q.followup] : []),
              ])
            : [part === 2 ? p.p2[s.cardId].intro : p.p3.intro],
        ),
      ),
    ];
  }
  async speech(s: Session, text: string, role: "examiner" | "partner") {
    if (!s.providerConfig) throw new DomainError("VOICE_NOT_CONFIGURED");
    const config = this.providers.voiceConfig(s.providerConfig);
    const voice = role === "examiner" ? config.examiner : config.partner;
    const id = createHash("sha256")
      .update(
        JSON.stringify([
          s.contentVersion,
          config.model,
          voice,
          text,
          "speech-v1",
        ]),
      )
      .digest("hex");
    const cached = this.db
      .prepare("SELECT data FROM speech_assets WHERE id=?")
      .get(id) as { data: Uint8Array } | undefined;
    if (cached) return { id, data: Buffer.from(cached.data) };
    let job = this.pending.get(id);
    if (!job) {
      const n =
        (
          this.db
            .prepare("SELECT n FROM speech_attempts WHERE id=?")
            .get(id) as { n: number } | undefined
        )?.n ?? 0;
      if (n >= 3) throw new DomainError("SPEECH_RETRY_LIMIT");
      this.db
        .prepare(
          "INSERT INTO speech_attempts VALUES(?,?) ON CONFLICT(id) DO UPDATE SET n=excluded.n",
        )
        .run(id, n + 1);
      const stamp = this.providers.stamp();
      job = synthesizeGemini(
        config.key,
        config.model,
        voice,
        text,
        this.fetcher,
      )
        .then((data) => {
          this.providers.assertStamp(stamp);
          this.db
            .prepare("INSERT OR REPLACE INTO speech_assets VALUES(?,?,?,?,?)")
            .run(id, data, text, config.model, voice);
          return data;
        })
        .finally(() => this.pending.delete(id));
      this.pending.set(id, job);
    }
    return { id, data: await job };
  }
  audio(session: string, messageId: string) {
    const m = this.get(session, messageId);
    if (!m?.audioId) throw new DomainError("AUDIO_UNAVAILABLE", 404);
    const row = this.db
      .prepare("SELECT data FROM speech_assets WHERE id=?")
      .get(m.audioId) as { data: Uint8Array } | undefined;
    if (!row) throw new DomainError("AUDIO_UNAVAILABLE", 404);
    return Buffer.from(row.data);
  }
  saveLiveAudio(session: string, id: string, data: Buffer) {
    const asset = `live:${session}:${id}`;
    this.db
      .prepare("INSERT OR REPLACE INTO speech_assets VALUES(?,?,?,?,?)")
      .run(asset, data, "", "gemini-live", "partner");
    this.patch(session, id, { audioId: asset });
  }
  delete(session: string) {
    for (const m of this.list(session))
      if (m.audioId?.startsWith(`live:${session}:`))
        this.db.prepare("DELETE FROM speech_assets WHERE id=?").run(m.audioId);
    this.db
      .prepare("DELETE FROM conversation_messages WHERE session=?")
      .run(session);
  }
}
