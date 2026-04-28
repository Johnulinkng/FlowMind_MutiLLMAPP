export type LegalModelRole =
  | "supervisor"
  | "research"
  | "drafting"
  | "review"
  | "unified"
  | "extraction";

const CORE_ROLE_MODEL_MAP: Record<LegalModelRole, string> = {
  supervisor: process.env.LEGAL_MODEL_SUPERVISOR || "gemini/gemini-3.1-pro-preview",
  research: process.env.LEGAL_MODEL_RESEARCH || "gemini/gemini-3.1-pro-preview",
  drafting: process.env.LEGAL_MODEL_DRAFTING || "gemini/gemini-3.1-pro-preview",
  review: process.env.LEGAL_MODEL_REVIEW || "gemini/gemini-3.1-pro-preview",
  unified: process.env.LEGAL_MODEL_UNIFIED || "gemini/gemini-3.1-pro-preview",
  extraction: process.env.LEGAL_MODEL_EXTRACTION || "gemini/gemini-3.1-pro-preview"
};

export function resolveModelByRole(role: LegalModelRole): string {
  return CORE_ROLE_MODEL_MAP[role];
}
