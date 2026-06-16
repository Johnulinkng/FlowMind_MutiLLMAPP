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
  intent: process.env.LEGAL_MODEL_INTENT || "ds-v4-flash",
  sessionTitle: process.env.LEGAL_MODEL_SESSION_TITLE || process.env.LEGAL_MODEL_INTENT || "ds-v4-flash",
  research: process.env.LEGAL_MODEL_RESEARCH || "legal-research",
  drafting: process.env.LEGAL_MODEL_DRAFTING || "legal-drafting",
  translation: process.env.LEGAL_MODEL_TRANSLATION || "claude-4.6-sonnet",
  review: process.env.LEGAL_MODEL_REVIEW || "legal-review",
  unified: process.env.LEGAL_MODEL_UNIFIED || "ds-v4-flash",
  // Extraction must emit strict JSON; small fast models (e.g. ds-v4-flash) produce
  // truncated/invalid JSON, so prefer a strong reasoning model over the intent model.
  extraction: process.env.LEGAL_MODEL_EXTRACTION || process.env.LEGAL_MODEL_SUPERVISOR || process.env.LEGAL_MODEL_TRANSLATION || "claude-4.6-sonnet"
};

export function resolveModelByRole(role: LegalModelRole): string {
  return CORE_ROLE_MODEL_MAP[role];
}
