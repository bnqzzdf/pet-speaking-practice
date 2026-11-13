import type { DatabaseSync } from "node:sqlite";
import type { ConversationMessage } from "../../packages/api-contracts/providers.ts";
import {
  current,
  type Session,
  type SetPack,
  DomainError,
} from "../../packages/exam-core/index.ts";
import { createHash, randomUUID } from "node:crypto";
import type {
  SpeechPlan,
  SpeechProfile,
} from "../../packages/api-contracts/library.ts";
import { synthesizeGemini } from "../../packages/ai-adapters/gemini-audio.ts";
import type { Fetcher } from "../../packages/ai-adapters/providers.ts";
import type { ProviderSettingsStore } from "./provider-settings.ts";

export class ConversationStore {
  private pending = new Map<string, Promise<{ id: string; data: Buffer }>>();
  constructor(
    private db: DatabaseSync,
    private providers: ProviderSettingsStore,
    private fetcher?: Fetcher,
  ) {
    db.exec(`CREATE TABLE IF NOT EXISTS conversation_messages(seq INTEGER PRIMARY KEY AUTOINCREMENT, session TEXT, id TEXT, data TEXT, UNIQUE(session,id));
      CREATE TABLE IF NOT EXISTS speech_assets(id TEXT PRIMARY KEY, data BLOB, text TEXT, model TEXT, voice TEXT);
      CREATE TABLE IF NOT EXISTS speech_attempts(id TEXT PRIMARY KEY, n INTEGER);
      CREATE TABLE IF NOT EXISTS speech_aliases(key TEXT PRIMARY KEY, audio TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS session_speech(session TEXT, key TEXT, audio TEXT NOT NULL, PRIMARY KEY(session,key));
      CREATE TABLE IF NOT EXISTS speech_reviews(audio TEXT PRIMARY KEY, reviewed_at INTEGER NOT NULL);`);
  }
  list(session: string): ConversationMessage[] {
    const messages: ConversationMessage[] = (
      this.db
        .prepare(
          "SELECT data FROM conversation_messages WHERE session=? ORDER BY seq",
        )
        .all(session) as { data: string }[]
    ).map((r) => JSON.parse(r.data));
    // Older sync() calls inserted the next prompt before the answer just submitted.
    // Match the original turn/utterance binding, including follow-ups that share
    // a questionId. Keep repeated prompts from pause/resume before their answer.
    for (const answer of messages.filter((m) => m.role === "candidate")) {
      const prefix = `${session}:turn:`;
      if (!answer.id.startsWith(prefix)) continue;
      const epoch = answer.id.slice(prefix.length);
      if (!/^\d+$/.test(epoch)) continue; // Live turns have a separate timeline.
      const promptIndex = messages.findIndex(
        (m) =>
          m.id === `${session}:utterance:${epoch}` &&
          m.role === "examiner" &&
          m.part === answer.part &&
          m.questionId === answer.questionId,
      );
      if (promptIndex < 0) continue;
      const prompt = messages[promptIndex];
      const answerIndex = messages.indexOf(answer);
      const nextPromptIndex = messages.findIndex(
        (m, index) =>
          index > promptIndex &&
          index < answerIndex &&
          m.role === "examiner" &&
          (m.part !== prompt.part ||
            m.questionId !== prompt.questionId ||
            m.text !== prompt.text),
      );
      if (nextPromptIndex < 0) continue;
      messages.splice(answerIndex, 1);
      messages.splice(nextPromptIndex, 0, answer);
    }
    return messages;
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
    // Persist completed turns before the new prompt created by the transition.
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
    const profile: SpeechProfile = {
      model: config.model,
      voice,
      style: "speech-v1",
    };
    const key = this.key(profile, text);
    const bound =
      role === "examiner"
        ? (this.db
            .prepare(
              "SELECT audio FROM session_speech WHERE session=? AND key=?",
            )
            .get(s.id, key) as { audio: string } | undefined)
        : undefined;
    if (bound) return { id: bound.audio, data: this.asset(bound.audio) };
    const result = await this.render(profile, text);
    if (
      role === "examiner" &&
      this.db
        .prepare("SELECT 1 FROM sessions WHERE id=? AND deleted=0")
        .get(s.id)
    )
      this.db
        .prepare("INSERT OR IGNORE INTO session_speech VALUES(?,?,?)")
        .run(s.id, key, result.id);
    return result;
  }
  key(profile: SpeechProfile, text: string) {
    return createHash("sha256")
      .update(
        JSON.stringify([
          "gemini",
          profile.model,
          profile.voice,
          "en-GB",
          text,
          profile.style,
        ]),
      )
      .digest("hex");
  }
  cached(profile: SpeechProfile, text: string) {
    const key = this.key(profile, text);
    const alias = this.db
      .prepare("SELECT audio FROM speech_aliases WHERE key=?")
      .get(key) as { audio: string } | undefined;
    if (alias) return alias.audio;
    // All pre-library TTS assets used this exact speech-v1 style. Live audio is excluded.
    const old = this.db
      .prepare(
        "SELECT id FROM speech_assets WHERE model=? AND voice=? AND text=? AND id NOT LIKE 'live:%' ORDER BY rowid LIMIT 1",
      )
      .get(profile.model, profile.voice, text) as { id: string } | undefined;
    if (old)
      this.db
        .prepare("INSERT OR IGNORE INTO speech_aliases VALUES(?,?)")
        .run(key, old.id);
    return old?.id ?? null;
  }
  plan(profile: SpeechProfile, texts: string[]): SpeechPlan {
    const items = [...new Set(texts)].filter(Boolean).map((text) => ({
      text,
      key: this.key(profile, text),
      audioId: this.cached(profile, text),
    }));
    const missing = items.filter((i) => !i.audioId);
    return {
      profile,
      items,
      total: items.length,
      ready: items.length - missing.length,
      missing: missing.length,
      characters: missing.reduce((n, i) => n + i.text.length, 0),
    };
  }
  bind(s: Session, pack: SetPack) {
    const config = s.providerConfig?.voice;
    if (!config?.enabled) return;
    const profile: SpeechProfile = {
      model: config.model,
      voice: config.examiner,
      style: "speech-v1",
    };
    // Upgrade old sessions from their actual examiner message assets before binding remaining scripts.
    for (const message of this.list(s.id)) {
      if (message.role === "examiner" && message.audioId)
        this.db
          .prepare("INSERT OR IGNORE INTO session_speech VALUES(?,?,?)")
          .run(s.id, this.key(profile, message.text), message.audioId);
    }
    for (const item of this.plan(profile, this.scripts(s, pack)).items)
      if (item.audioId)
        this.db
          .prepare("INSERT OR IGNORE INTO session_speech VALUES(?,?,?)")
          .run(s.id, item.key, item.audioId);
  }
  async render(profile: SpeechProfile, text: string, force = false) {
    const key = this.key(profile, text);
    if (!force) {
      const id = this.cached(profile, text);
      if (id) return { id, data: this.asset(id) };
    }
    const pending = this.pending.get(key);
    if (pending) return pending;
    const stamp = this.providers.stamp();
    const apiKey = this.providers.speechKey();
    const promise = synthesizeGemini(
      apiKey,
      profile.model,
      profile.voice,
      text,
      this.fetcher,
    )
      .then((data) => {
        this.providers.assertStamp(stamp);
        const id = `tts-${randomUUID()}`;
        this.db
          .prepare("INSERT INTO speech_assets VALUES(?,?,?,?,?)")
          .run(id, data, text, profile.model, profile.voice);
        this.db
          .prepare(
            "INSERT INTO speech_aliases VALUES(?,?) ON CONFLICT(key) DO UPDATE SET audio=excluded.audio",
          )
          .run(key, id);
        return { id, data };
      })
      .finally(() => this.pending.delete(key));
    this.pending.set(key, promise);
    return promise;
  }
  asset(id: string) {
    const row = this.db
      .prepare("SELECT data FROM speech_assets WHERE id=?")
      .get(id) as { data: Uint8Array } | undefined;
    if (!row) throw new DomainError("AUDIO_UNAVAILABLE", 404);
    return Buffer.from(row.data);
  }
  review(id: string) {
    this.asset(id);
    this.db
      .prepare("INSERT OR REPLACE INTO speech_reviews VALUES(?,?)")
      .run(id, Date.now());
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
