export type ProviderId = "openai" | "deepseek" | "gemini";
export type KeySource = "env" | "dpapi" | "memory" | "none";
export interface ProviderSettings {
  selectedProvider: ProviderId;
  enabled: boolean;
  adultOrSyntheticOnly: boolean;
  models: Record<ProviderId, string>;
  hasKey: Record<ProviderId, boolean>;
  keySource: Record<ProviderId, KeySource>;
  storage: "dpapi" | "memory";
  transcription: { enabled: boolean; model: string; hasKey: boolean };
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
  transcription?: { enabled?: boolean; model?: string };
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
