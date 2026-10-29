export type LibraryStatus = "draft" | "enabled" | "archived";
export interface LibraryQuestion {
  id: string;
  version: number;
  part: 2 | 3;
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
