export type ExportFormat = "original" | "wav";
export interface PracticeSummary {
  id: string;
  setId: string;
  title: string;
  mode: "full" | "single";
  selectedPart: number;
  phase: string;
  status: "completed" | "ended-early" | "in-progress";
  synthetic: boolean;
  createdAt: number | null;
  updatedAt: number | null;
  timeSource: "session" | "message" | "unknown";
  answeredCount: number;
  recordingCount: number;
  durationMs: number;
}
export interface RecordAsset {
  id: string;
  kind: "candidate" | "examiner" | "partner" | "image";
  part: number;
  filename: string;
  mimeType: string;
  bytes: number;
  durationMs: number | null;
}
export interface RecordEntry {
  id: string;
  role: "examiner" | "candidate" | "partner";
  part: number;
  questionId: string;
  questionText: string;
  text: string;
  source: string;
  status: string;
  excluded: boolean;
  synthetic: boolean;
  followup: boolean;
  createdAt: number | null;
  transcription: string | null;
  assetIds: string[];
}
export interface PracticeRecord {
  schemaVersion: 1;
  summary: PracticeSummary;
  revision: number;
  contentVersion: string;
  entries: RecordEntry[];
  assets: RecordAsset[];
  parts: { part: number; imageAssetId?: string; introduction?: string }[];
  incompleteRecordingCount: number;
}
