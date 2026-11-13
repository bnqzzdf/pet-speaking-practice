import type { ProviderId } from "./providers.ts";

export const assessmentDimensions = [
  "grammarVocabulary",
  "discourseManagement",
  "pronunciation",
  "interactiveCommunication",
] as const;
export type AssessmentDimension = (typeof assessmentDimensions)[number];
export interface AssessmentEvidence {
  turnId: string;
  quote: string;
  assetId: string | null;
  startMs: number | null;
  endMs: number | null;
}
export interface DimensionAssessment {
  score: number | null;
  reason: string;
  evidence: AssessmentEvidence[];
}
export interface AssessmentReport {
  version: number;
  createdAt: number;
  provider: ProviderId;
  model: string;
  mode: "audio" | "text";
  rubricVersion: "pet-practice-1";
  partial: boolean;
  turnCount: number;
  summary: string;
  dimensions: Record<AssessmentDimension, DimensionAssessment>;
  nextPracticeTarget: string;
  officialScorePrediction: null;
}
export interface AssessmentView {
  ready: boolean;
  reason: string | null;
  mode: "audio" | "text" | null;
  usableTurnCount: number;
  busy: boolean;
  stale: boolean;
  report: AssessmentReport | null;
  review: PracticeReview | null;
  reviewBusy: boolean;
  reviewReady: boolean;
  reviewReason: string | null;
}

export interface ReviewPriority {
  dimension: AssessmentDimension;
  title: string;
  reason: string;
  action: string;
  turnIds: string[];
}
export interface ReviewAnswer {
  turnId: string;
  part: number;
  questionText: string;
  originalAnswer: string;
  strength: string;
  improvedAnswer: string;
  referenceAnswer: string;
  whyBetter: string;
  corrections: { quote: string; better: string; reason: string }[];
  phrases: { english: string; chinese: string }[];
  retryTask: string;
  selfCheck: string[];
}
export interface PracticeReview {
  version: number;
  assessmentVersion: number;
  createdAt: number;
  summary: string;
  priorities: ReviewPriority[];
  answers: ReviewAnswer[];
}
