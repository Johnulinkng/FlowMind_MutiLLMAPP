export type LegalModelRole =
  | "supervisor"
  | "intent"
  | "research"
  | "drafting"
  | "review"
  | "unified"
  | "extraction";

const CORE_ROLE_MODEL_MAP: Record<LegalModelRole, string> = {
  supervisor: process.env.LEGAL_MODEL_SUPERVISOR || "gemini-3.1-pro",
  intent: process.env.LEGAL_MODEL_INTENT || "gemini-3.1-pro",
  research: process.env.LEGAL_MODEL_RESEARCH || "gemini-3.1-pro",
  drafting: process.env.LEGAL_MODEL_DRAFTING || "gemini-3.1-pro",
  review: process.env.LEGAL_MODEL_REVIEW || "gemini-3.1-pro",
  unified: process.env.LEGAL_MODEL_UNIFIED || "gemini-3.1-pro",
  extraction: process.env.LEGAL_MODEL_EXTRACTION || "gemini-3.1-pro"
};

export function resolveModelByRole(role: LegalModelRole): string {
  return CORE_ROLE_MODEL_MAP[role];
}
