export function uniqueDocIds(docIds: readonly string[]): string[] {
    const seen = new Set<string>();
    const result: string[] = [];
    for (const docId of docIds) {
        const normalized = String(docId || "").trim();
        if (!normalized || seen.has(normalized)) continue;
        seen.add(normalized);
        result.push(normalized);
    }
    return result;
}

export function selectAttachmentDocIdsForTranslation(
    currentTurnDocIds: readonly string[],
    availableDocIds: readonly string[]
): string[] {
    const current = uniqueDocIds(currentTurnDocIds);
    if (current.length > 0) return current;
    return uniqueDocIds(availableDocIds);
}

export type TranslationSourceScope = "attached_files" | "inline_text" | "none";

export function resolveTranslationSourceScope(
    modelScope: unknown,
    currentTurnDocIds: readonly string[],
): TranslationSourceScope {
    if (uniqueDocIds(currentTurnDocIds).length > 0) return "attached_files";
    return modelScope === "attached_files" || modelScope === "inline_text"
        ? modelScope
        : "none";
}
