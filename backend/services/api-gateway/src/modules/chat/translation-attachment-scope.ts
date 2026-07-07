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
