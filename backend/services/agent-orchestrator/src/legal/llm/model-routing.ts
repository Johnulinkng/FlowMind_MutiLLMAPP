export type LegalModelRole =
  | "supervisor"
  | "intent"
  | "sessionTitle"
  | "research"
  | "drafting"
  | "translation"
  | "review"
  | "unified"
  | "extraction";

const CORE_ROLE_MODEL_MAP: Record<LegalModelRole, string> = {
  supervisor: process.env.LEGAL_MODEL_SUPERVISOR || "legal-supervisor",
  intent: process.env.LEGAL_MODEL_INTENT || "legal-intent",
  sessionTitle: process.env.LEGAL_MODEL_SESSION_TITLE || process.env.LEGAL_MODEL_INTENT || "legal-intent",
  research: process.env.LEGAL_MODEL_RESEARCH || "legal-research",
  drafting: process.env.LEGAL_MODEL_DRAFTING || "legal-drafting",
  translation: process.env.LEGAL_MODEL_TRANSLATION || process.env.LEGAL_MODEL_DRAFTING || "legal-drafting",
  review: process.env.LEGAL_MODEL_REVIEW || "legal-review",
  unified: process.env.LEGAL_MODEL_UNIFIED || "legal-supervisor",
  extraction: process.env.LEGAL_MODEL_EXTRACTION || process.env.LEGAL_MODEL_INTENT || process.env.LEGAL_MODEL_TRANSLATION || "openai/gpt-5.4"
};

export function resolveModelByRole(role: LegalModelRole): string {
  return CORE_ROLE_MODEL_MAP[role];
}
