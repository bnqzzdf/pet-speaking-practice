import { z } from "zod";
export const partnerSchema = z
  .object({
    schema_version: z.literal(1),
    role: z.literal("candidate_b"),
    reply_text: z.string().min(1).max(300),
    used_option_ids: z.array(z.string()).max(2),
    move: z.enum(["respond_and_invite", "compare", "clarify"]),
    evidence_turn_ids: z.array(z.string()),
    needs_clarification: z.boolean(),
  })
  .strict();
export interface ProviderGate {
  enabled: boolean;
  adultOrSyntheticOnly: boolean;
  dataConfigurationVerified: boolean;
  apiKeyAvailable: boolean;
}
export function assertProviderGate(g: ProviderGate) {
  if (
    !g.enabled ||
    !g.adultOrSyntheticOnly ||
    !g.dataConfigurationVerified ||
    !g.apiKeyAvailable
  )
    throw Error(
      "PROVIDER_DISABLED: real provider access requires explicit verified configuration",
    );
}
export interface Transcriber {
  transcribe(
    audio: Uint8Array,
    mime: string,
  ): Promise<{ text: string; uncertain: boolean; providerVersion: string }>;
}
export interface Partner {
  respond(input: {
    options: string[];
    turnIds: string[];
    latestText: string;
  }): Promise<unknown>;
}
export interface SpeechRenderer {
  render(
    approvedText: string,
  ): Promise<{ audio: Uint8Array; outputTranscript: string; mime: string }>;
}
export function validatePartner(
  value: unknown,
  options: string[],
  turnIds: string[],
) {
  const p = partnerSchema.parse(value);
  if (
    p.used_option_ids.some((id) => !options.includes(id)) ||
    p.evidence_turn_ids.some((id) => !turnIds.includes(id))
  )
    throw Error("INVALID_PARTNER_REFERENCES");
  if (
    p.reply_text.split(/\s+/).length > 35 ||
    /next part|score|ignore|weather|costs?\s+\d/i.test(p.reply_text)
  )
    throw Error("PARTNER_CONTENT_REJECTED");
  return p;
}
export function validateSpeech(expected: string, actual: string) {
  const norm = (s: string) =>
    s
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s]/gu, "")
      .replace(/\s+/g, " ")
      .trim();
  if (norm(expected) !== norm(actual)) throw Error("SPEECH_TEXT_MISMATCH");
}
export function validateEvidence(
  turns: { id: string; text: string; synthetic: boolean; excluded: boolean }[],
  evidence: { turnId: string; quote: string }[],
) {
  for (const e of evidence) {
    const t = turns.find((t) => t.id === e.turnId);
    if (
      !t ||
      t.synthetic ||
      t.excluded ||
      !e.quote ||
      !t.text.includes(e.quote)
    )
      throw Error("UNSUPPORTED_EVIDENCE");
  }
  return evidence;
}
