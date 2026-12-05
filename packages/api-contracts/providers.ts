export type ProviderId = "openai" | "deepseek" | "gemini";
export type CredentialProvider = ProviderId | "qwen";
export interface RealtimeSettings {
  provider: "gemini" | "qwen";
  endpoint: string;
  model: string;
  voice: string;
}
export const DEFAULT_REALTIME: RealtimeSettings = {
  provider: "gemini",
  endpoint:
    "https://llm-example.cn-beijing.maas.aliyuncs.com/compatible-mode/v1",
  model: "qwen3.8-omni-flash-realtime",
  voice: "Tina",
};
export type KeySource = "env" | "dpapi" | "memory" | "none";
export type TranscriptionProvider = "openai" | "gemini";
export type ModelCapability = "text" | "transcription" | "speech" | "realtime";
export interface ProviderModelOption {
  id: string;
  label?: string;
  capabilities: ModelCapability[];
}
export const GEMINI_THINKING_LEVELS = [
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
] as const;
export type GeminiThinkingLevel = (typeof GEMINI_THINKING_LEVELS)[number];

const standardThinking = ["low", "medium", "high"] as const;
const extendedThinking = [...standardThinking, "xhigh"] as const;
const thinkingByModel: Record<string, readonly GeminiThinkingLevel[]> = {
  "gemini-4-carbon": standardThinking,
  "gemini-4-argon": standardThinking,
  "gemini-4-neon": extendedThinking,
  "gemini-4-hydrogen": extendedThinking,
  "gemini-3.8-flash": standardThinking,
  "gemini-3.6-flash": ["minimal", ...standardThinking],
  "gemini-3.5-flash-lite": ["minimal", ...standardThinking],
};

// The Gemini model catalog reports whether thinking is supported, not its available levels.
export function geminiThinkingLevels(
  model: string,
): readonly GeminiThinkingLevel[] {
  return Object.hasOwn(thinkingByModel, model) ? thinkingByModel[model] : [];
}

export interface VoiceSettings {
  enabled: boolean;
  model: string;
  examiner: string;
  partner: string;
  live: boolean;
  liveModel: string;
}
export const DEFAULT_VOICE: VoiceSettings = {
  enabled: true,
  model: "gemini-3.8-flash-tts",
  examiner: "Kore",
  partner: "Puck",
  live: true,
  liveModel: "gemini-3.8-live",
};
export interface ConversationMessage {
  id: string;
  role: "examiner" | "candidate" | "partner";
  part: number;
  questionId: string;
  text: string;
  source: "script" | "transcript" | "model" | "live-transcript";
  status:
    | "prepared"
    | "started"
    | "completed"
    | "interrupted"
    | "text-acknowledged"
    | "failed";
  createdAt: number;
  playedMs: number;
  audioId?: string;
  recordingIds: string[];
  transcription?: "pending" | "verified" | "failed";
}
export interface ProviderSettings {
  selectedProvider: ProviderId;
  enabled: boolean;
  adultOrSyntheticOnly: boolean;
  models: Record<ProviderId, string>;
  geminiThinkingLevels?: Record<string, GeminiThinkingLevel>;
  hasKey: Record<CredentialProvider, boolean>;
  keySource: Record<CredentialProvider, KeySource>;
  storage: "dpapi" | "memory";
  transcription: {
    enabled: boolean;
    model: string;
    hasKey: boolean;
    provider: TranscriptionProvider;
  };
  voice: VoiceSettings;
  realtime: RealtimeSettings;
  configVersion: number;
  geminiPracticeAllowed: boolean;
}
export interface ProviderSettingsUpdate {
  selectedProvider?: ProviderId;
  enabled?: boolean;
  adultOrSyntheticOnly?: boolean;
  models?: Partial<Record<ProviderId, string>>;
  geminiThinkingLevels?: ProviderSettings["geminiThinkingLevels"];
  keys?: Partial<Record<CredentialProvider, string>>;
  clearKeys?: CredentialProvider[];
  transcription?: {
    enabled?: boolean;
    model?: string;
    provider?: TranscriptionProvider;
  };
  voice?: Partial<VoiceSettings>;
  realtime?: Partial<RealtimeSettings>;
}
export interface ProviderSessionSetup {
  providerMode?: "demo" | "api";
}
export interface LockedProvider {
  mode: "api";
  id: ProviderId;
  model: string;
  thinkingLevel?: GeminiThinkingLevel;
  transcriptionModel: string;
  transcriptionProvider?: TranscriptionProvider;
  voice?: VoiceSettings;
  realtime?: RealtimeSettings;
  configVersion: number;
  dataScope: "adult" | "synthetic";
}
export interface PartnerJobView {
  status: "pending" | "running" | "failed" | "done" | "stale" | "cancelled";
  attempt: number;
  error?: string;
  retryable: boolean;
}
export interface FeedbackItem {
  turnId: string;
  quote: string;
  observation: string;
}
export interface Feedback {
  status: "ready" | "unavailable";
  version: number;
  provider?: ProviderId;
  model?: string;
  strengths: FeedbackItem[];
  improvements: FeedbackItem[];
  nextPracticeTarget: string;
  pronunciation: "not-assessed";
  officialScorePrediction: null;
  error?: string;
}
