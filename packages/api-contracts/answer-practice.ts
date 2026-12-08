import type { ReviewAnswer } from "./assessment.ts";
import type { RecordAsset } from "./records.ts";

export interface AnswerRetry {
  id: string;
  createdAt: number;
  durationMs: number;
}
export interface AnswerPracticeTurn {
  id: string;
  part: number;
  questionId: string;
  questionText: string;
  originalAnswer: string;
  partnerText: string | null;
  image: RecordAsset | null;
  recordings: RecordAsset[];
  reference: (ReviewAnswer & { createdAt: number; imageUsed: boolean }) | null;
  retries: AnswerRetry[];
}
export interface AnswerPracticeView {
  ready: boolean;
  reason: string | null;
  busyTurnIds: string[];
  pendingTranscription: boolean;
  turns: AnswerPracticeTurn[];
}
