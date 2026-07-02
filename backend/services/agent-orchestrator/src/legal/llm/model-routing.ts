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
  translation: process.env.LEGAL_MODEL_TRANSLATION || "ds-v4-flash",
  review: process.env.LEGAL_MODEL_REVIEW || "legal-review",
  unified: process.env.LEGAL_MODEL_UNIFIED || "ds-v4-flash",
  // Extraction uses ds-v4-flash for performance after quality regression testing confirmed
  // it provides equivalent recall/precision and well-formatted JSON outputs compared to core models.
  extraction: process.env.LEGAL_MODEL_EXTRACTION || "ds-v4-flash"
};

export function resolveModelByRole(role: LegalModelRole): string {
  return CORE_ROLE_MODEL_MAP[role];
}
