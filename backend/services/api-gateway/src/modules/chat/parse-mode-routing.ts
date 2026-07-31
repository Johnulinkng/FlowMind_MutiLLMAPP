import type { ParseMode } from "../cases/parse-mode";

export type ParsedBusinessIntent =
    | "translation"
    | "patent_oa_strategy"
    | "patent_oa_draft"
    | "document_drafting"
    | "canvas_paragraph_revision"
    | "other";

/**
 * Full layout OCR exists only to preserve a translation's visual structure.
 * Every other business flow reads document content through the lightweight API path.
 */
export function resolveBusinessParseMode(intent: ParsedBusinessIntent): ParseMode {
    return intent === "translation" ? "exact" : "default";
}
