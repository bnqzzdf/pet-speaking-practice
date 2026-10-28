export type ProviderId = "openai" | "deepseek" | "gemini";
export type KeySource = "env" | "dpapi" | "memory" | "none";
export type TranscriptionProvider = "openai" | "gemini";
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
  hasKey: Record<ProviderId, boolean>;
  keySource: Record<ProviderId, KeySource>;
  storage: "dpapi" | "memory";
  transcription: {
    enabled: boolean;
    model: string;
    hasKey: boolean;
    provider: TranscriptionProvider;
  };
  voice: VoiceSettings;
  configVersion: number;
  geminiPracticeAllowed: boolean;
}
export interface ProviderSettingsUpdate {
  selectedProvider?: ProviderId;
  enabled?: boolean;
  adultOrSyntheticOnly?: boolean;
  models?: Partial<Record<ProviderId, string>>;
  keys?: Partial<Record<ProviderId, string>>;
  clearKeys?: ProviderId[];
  transcription?: {
    enabled?: boolean;
    model?: string;
    provider?: TranscriptionProvider;
  };
  voice?: Partial<VoiceSettings>;
}
export interface ProviderSessionSetup {
  providerMode?: "demo" | "api";
  adultDataConfirmed?: boolean;
}
export interface LockedProvider {
  mode: "api";
  id: ProviderId;
  model: string;
  transcriptionModel: string;
  transcriptionProvider?: TranscriptionProvider;
  voice?: VoiceSettings;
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
