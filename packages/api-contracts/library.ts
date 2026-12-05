export type LibraryStatus = "draft" | "enabled" | "archived";
export interface LibraryQuestion {
  id: string;
  version: number;
  part: 1 | 2 | 3 | 4;
  title: string;
  intro: string;
  assetId: string;
  situation: string;
  goal: string;
  options: string[];
  tags: string;
  source: string;
  notes: string;
  status: LibraryStatus;
  updatedAt: number;
  followup?: string;
  optionImages?: string[];
  compositionKey?: string;
}
export type Part3Draft = Pick<
  LibraryQuestion,
  "title" | "situation" | "goal" | "options"
>;
export interface LibrarySetSummary {
  id: string;
  title: string;
  version: string;
  status: LibraryStatus;
  p1: string[];
  p2Sides: Partial<Record<"A" | "B", string>>;
  p3: string;
  p4: string[];
  available: boolean;
}
export interface ImportPreview {
  id: string;
  entries: {
    key: string;
    title: string;
    part: number;
    kind: "new" | "duplicate" | "conflict";
    currentVersion?: number;
  }[];
  errors: string[];
}
export interface SpeechProfile {
  model: string;
  voice: string;
  style: "speech-v1";
}
export interface SpeechPlan {
  profile: SpeechProfile;
  items: { text: string; key: string; audioId: string | null }[];
  total: number;
  ready: number;
  missing: number;
  characters: number;
}
export interface SpeechJob {
  id: string;
  profile: SpeechProfile;
  status: "queued" | "running" | "completed" | "failed" | "cancelled";
  items: {
    text: string;
    status: "queued" | "running" | "ready" | "failed";
    attempts: number;
    audioId?: string;
    error?: string;
    nextAt?: number;
  }[];
  force: boolean;
  createdAt: number;
}
