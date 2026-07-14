export type LegalModelRole =
  | "supervisor"
  | "intent"
  | "sessionTitle"
  | "research"
  | "drafting"
  | "translation"
  | "review"
  | "vision"
  | "unified"
  | "extraction";

export function resolveModelByRole(role: LegalModelRole): string {
  const modelMap: Record<LegalModelRole, string | undefined> = {
    supervisor: process.env.LEGAL_MODEL_SUPERVISOR,
    intent: process.env.LEGAL_MODEL_INTENT,
    sessionTitle: process.env.LEGAL_MODEL_SESSION_TITLE || process.env.LEGAL_MODEL_INTENT,
    research: process.env.LEGAL_MODEL_RESEARCH,
    drafting: process.env.LEGAL_MODEL_DRAFTING,
    translation: process.env.LEGAL_MODEL_TRANSLATION,
    review: process.env.LEGAL_MODEL_REVIEW,
    vision: process.env.LEGAL_MODEL_VISION || "legal-vision",
    unified: process.env.LEGAL_MODEL_UNIFIED,
    // Extraction uses intent model if not explicitly specified
    extraction: process.env.LEGAL_MODEL_EXTRACTION || process.env.LEGAL_MODEL_INTENT
  };

  const model = modelMap[role];
  if (!model) {
    throw new Error(`Model routing error: Environment variable for role '${role}' is not configured. Please check your .env file.`);
  }
  return model;
}
