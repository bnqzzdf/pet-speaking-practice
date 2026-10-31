import type { LockedProvider } from "../api-contracts/providers.ts";
export interface Question {
  id: string;
  text: string;
  followup: string | null;
  source: string;
}
export interface Card {
  id: string;
  intro: string;
  asset: { sha256: string; id?: string; mime?: string };
  source: string;
  version?: number;
}
export interface SetPack {
  id: string;
  title: string;
  p1: Question[];
  p2: Record<string, Card>;
  p3: Card & { options: string[]; situation?: string; goal?: string };
  p4: Question[];
  p2Sides?: Partial<Record<"A" | "B", string>>;
  singlePart?: 1 | 2 | 3 | 4;
  version?: string;
  status?: "draft" | "enabled" | "archived";
  setRevision?: number;
}
export type Phase =
  | "WAIT_IMAGE"
  | "WAIT_READY"
  | "PROMPT"
  | "AWAITING_ANSWER"
  | "RECORDING"
  | "PARTNER_PENDING"
  | "PARTNER_PLAYING"
  | "PART_END_CONFIRM"
  | "LIVE_DISCUSSION"
  | "PAUSED"
  | "FINISHED";
export interface Turn {
  id: string;
  questionId: string;
  part: number;
  status: "answered" | "skipped";
  recordingIds: string[];
  text: string;
  synthetic: boolean;
  excluded: boolean;
  followup: boolean;
}
export interface Session {
  providerConfig?: LockedProvider;
  syntheticMode?: boolean;
  id: string;
  setId: string;
  contentVersion: string;
  cardId: string;
  mode: "full" | "single";
  selectedPart: number;
  part2Seconds?: number;
  part: number;
  index: number;
  followup: boolean;
  phase: Phase;
  resumePhase?: Phase;
  revision: number;
  epoch: number;
  deviceId: string;
  displayRevision: number;
  utteranceId: string;
  turnId: string;
  turns: Turn[];
  partnerText?: string;
  interruptions: number;
  endedEarly: boolean;
  deleted: boolean;
}
export interface Event {
  eventId: string;
  revision: number;
  epoch: number;
  deviceId: string;
  type: string;
  payload: Record<string, unknown>;
}
export class DomainError extends Error {
  constructor(
    public code: string,
    public status = 422,
  ) {
    super(code);
  }
}
export function createSession(
  id: string,
  pack: SetPack,
  deviceId: string,
  mode: "full" | "single",
  part: number,
  side: "A" | "B",
): Session {
  const s: Session = {
    id,
    setId: pack.id,
    contentVersion: pack.version ?? "pet-local-0.1.0",
    cardId: pack.p2Sides?.[side] ?? `P2-${pack.id.slice(-2)}${side}`,
    mode,
    selectedPart: part,
    part: mode === "single" ? part : 1,
    index: 0,
    followup: false,
    phase: "PROMPT",
    revision: 0,
    epoch: 0,
    deviceId,
    displayRevision: 0,
    utteranceId: "",
    turnId: "",
    turns: [],
    interruptions: 0,
    endedEarly: false,
    deleted: false,
  };
  enter(s);
  return s;
}
function enter(s: Session) {
  s.epoch++;
  s.turnId = `${s.id}:turn:${s.epoch}`;
  s.utteranceId = `${s.id}:utterance:${s.epoch}`;
  s.displayRevision++;
  s.phase = s.part === 2 || s.part === 3 ? "WAIT_IMAGE" : "PROMPT";
  s.partnerText = undefined;
}
export function current(s: Session, p: SetPack) {
  const q =
    s.part === 1 ? p.p1[s.index] : s.part === 4 ? p.p4[s.index] : undefined;
  const card = s.part === 2 ? p.p2[s.cardId] : s.part === 3 ? p.p3 : undefined;
  return {
    questionId: q?.id ?? card?.id ?? "",
    text:
      s.phase === "PARTNER_PLAYING"
        ? (s.partnerText ?? "")
        : q
          ? s.followup
            ? q.followup!
            : q.text
          : (card?.intro ?? ""),
    card,
  };
}
export function allowed(s: Session): string[] {
  if (s.deleted) return [];
  if (s.phase === "FINISHED") return [];
  if (s.phase === "PAUSED") return ["RESUME", "END_SESSION"];
  const a = ["PAUSE", "END_SESSION"];
  switch (s.phase) {
    case "WAIT_IMAGE":
      return [...a, "IMAGE_DECODED", "IMAGE_RETRY"];
    case "WAIT_READY":
      return [...a, "IMAGE_CONFIRMED", "IMAGE_RETRY"];
    case "PROMPT":
    case "PARTNER_PLAYING":
      return [
        ...a,
        "PLAYBACK_STARTED",
        "PLAYBACK_COMPLETED",
        "PLAYBACK_INTERRUPTED",
        "TEXT_ACKNOWLEDGED",
      ];
    case "LIVE_DISCUSSION":
      return [...a, "DISCUSSION_END_REQUESTED"];
    case "AWAITING_ANSWER":
      return [
        ...a,
        "ANSWER_STARTED",
        "QUESTION_SKIPPED",
        ...(s.part === 3 &&
        (s.providerConfig?.voice?.live ||
          s.providerConfig?.realtime?.provider === "qwen") &&
        !s.syntheticMode
          ? ["LIVE_STARTED"]
          : []),
        ...(s.part === 3 ? ["DISCUSSION_END_REQUESTED"] : []),
      ];
    case "RECORDING":
      return [...a, "ANSWER_SUBMITTED"];
    case "PARTNER_PENDING":
      return [...a, "DISCUSSION_END_REQUESTED"];
    case "PART_END_CONFIRM":
      return [...a, "DISCUSSION_END_CONFIRMED", "DISCUSSION_END_CANCELLED"];
    default:
      return a;
  }
}
function nextPart(s: Session) {
  if (s.mode === "single" || s.part === 4) {
    s.phase = "FINISHED";
    s.epoch++;
    return;
  }
  s.part++;
  s.index = 0;
  s.followup = false;
  enter(s);
}
export function reduce(
  state: Session,
  event: Event,
  pack: SetPack,
  internal = false,
): Session {
  if (state.deleted) throw new DomainError("SESSION_GONE", 404);
  if (event.deviceId !== state.deviceId)
    throw new DomainError("DEVICE_TAKEN_OVER", 409);
  const stop = event.type === "PAUSE" || event.type === "END_SESSION";
  if (event.epoch !== state.epoch) throw new DomainError("STALE_EPOCH", 409);
  if (!stop && event.revision !== state.revision)
    throw new DomainError("REVISION_CONFLICT", 409);
  if (event.type === "PARTNER_VALIDATED") {
    if (!internal) throw new DomainError("INTERNAL_EVENT_FORBIDDEN", 403);
    if (state.phase !== "PARTNER_PENDING")
      throw new DomainError("STALE_JOB", 409);
  } else if (!allowed(state).includes(event.type))
    throw new DomainError("INVALID_TRANSITION");
  const s = structuredClone(state),
    v = event.payload,
    c = current(s, pack);
  const match = (key: string, expected: unknown) => {
    if (v[key] !== expected) throw new DomainError("BINDING_MISMATCH");
  };
  switch (event.type) {
    case "PAUSE":
      s.resumePhase =
        s.phase === "RECORDING"
          ? "AWAITING_ANSWER"
          : s.phase === "PARTNER_PENDING" || s.phase === "PARTNER_PLAYING"
            ? "AWAITING_ANSWER"
            : s.phase;
      s.phase = "PAUSED";
      s.epoch++;
      if (s.turns.some((t) => t.id === s.turnId))
        s.turnId = `${s.id}:turn:${s.epoch}`;
      s.interruptions++;
      break;
    case "RESUME":
      s.phase = s.resumePhase!;
      s.resumePhase = undefined;
      s.epoch++;
      s.utteranceId = `${s.id}:utterance:${s.epoch}`;
      break;
    case "END_SESSION":
      s.phase = "FINISHED";
      s.endedEarly = true;
      s.epoch++;
      break;
    case "IMAGE_RETRY":
      s.phase = "WAIT_IMAGE";
      s.displayRevision++;
      break;
    case "IMAGE_DECODED":
    case "IMAGE_CONFIRMED":
      match("cardId", c.card!.id);
      match("hash", c.card!.asset.sha256);
      match("displayRevision", s.displayRevision);
      s.phase = event.type === "IMAGE_DECODED" ? "WAIT_READY" : "PROMPT";
      break;
    case "PLAYBACK_COMPLETED":
    case "TEXT_ACKNOWLEDGED":
      match("utteranceId", s.utteranceId);
      s.phase = "AWAITING_ANSWER";
      break;
    case "PLAYBACK_STARTED":
    case "PLAYBACK_INTERRUPTED":
      match("utteranceId", s.utteranceId);
      break;
    case "LIVE_STARTED":
      s.phase = "LIVE_DISCUSSION";
      break;
    case "ANSWER_STARTED":
      match("turnId", s.turnId);
      s.phase = "RECORDING";
      break;
    case "ANSWER_SUBMITTED":
    case "QUESTION_SKIPPED": {
      match("turnId", s.turnId);
      match("questionId", c.questionId);
      if (event.type === "ANSWER_SUBMITTED" && !internal)
        throw new DomainError("RECORDING_NOT_FINALIZED");
      s.turns.push({
        id: s.turnId,
        questionId: c.questionId,
        part: s.part,
        status: event.type === "QUESTION_SKIPPED" ? "skipped" : "answered",
        recordingIds: (v.recordingIds as string[]) ?? [],
        text: (v.text as string) ?? "",
        synthetic: v.synthetic === true,
        excluded: false,
        followup: s.followup,
      });
      s.epoch++;
      if (s.part === 3) {
        s.phase = "PARTNER_PENDING";
        break;
      }
      if (
        (s.part === 1 || s.part === 4) &&
        !s.followup &&
        (s.part === 1 ? pack.p1 : pack.p4)[s.index].followup &&
        event.type !== "QUESTION_SKIPPED"
      ) {
        s.followup = true;
        s.turnId = `${s.id}:turn:${s.epoch}`;
        s.utteranceId = `${s.id}:utterance:${s.epoch}`;
        s.phase = "PROMPT";
        break;
      }
      s.followup = false;
      s.index++;
      if (
        s.part === 2 ||
        s.index === (s.part === 1 ? pack.p1.length : pack.p4.length)
      )
        nextPart(s);
      else enter(s);
      break;
    }
    case "PARTNER_VALIDATED":
      s.partnerText = String(v.text);
      s.utteranceId = `${s.id}:partner:${s.epoch}`;
      s.phase = "PARTNER_PLAYING";
      s.turnId = `${s.id}:turn:${s.epoch}`;
      break;
    case "DISCUSSION_END_REQUESTED":
      s.resumePhase = s.phase;
      s.phase = "PART_END_CONFIRM";
      s.epoch++;
      break;
    case "DISCUSSION_END_CANCELLED":
      s.phase = "AWAITING_ANSWER";
      s.resumePhase = undefined;
      s.turnId = `${s.id}:turn:${s.epoch}`;
      break;
    case "DISCUSSION_END_CONFIRMED":
      s.resumePhase = undefined;
      nextPart(s);
      break;
  }
  s.revision++;
  return s;
}
export function completion(s: Session, p: SetPack) {
  const parts = s.mode === "full" ? [1, 2, 3, 4] : [s.selectedPart];
  const required = parts.flatMap((n) =>
    n === 1
      ? p.p1.map((q) => q.id)
      : n === 4
        ? p.p4.map((q) => q.id)
        : [n === 2 ? s.cardId : p.p3.id],
  );
  return {
    workflowFinished: s.phase === "FINISHED" && !s.endedEarly,
    allSelectedQuestionsAnswered: required.every((id) =>
      s.turns.some(
        (t) => t.questionId === id && t.status === "answered" && !t.followup,
      ),
    ),
    evidenceComplete: required.every((id) =>
      s.turns.some(
        (t) =>
          t.questionId === id &&
          t.status === "answered" &&
          !t.followup &&
          !t.synthetic &&
          !t.excluded,
      ),
    ),
    officialScorePrediction: null,
    technicalInterruptions: s.interruptions,
  };
}
