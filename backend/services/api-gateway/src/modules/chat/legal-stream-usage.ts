export function assistantVisibleTextForUsage(content: string): string {
    const text = String(content || "");
    const markers = ["\n\n__DRAFT_READY__", "\n__VFS_FILES__:", "\n__VFS_REF__:"];
    let end = text.length;
    for (const marker of markers) {
        const index = text.indexOf(marker);
        if (index >= 0 && index < end) end = index;
    }
    return text.slice(0, end).trim();
}

export function estimateVisibleAgentUsage(input: {
    expandedQuery: string;
    historyContents: string[];
    persistedAssistantContent: string;
}) {
    const promptChars = String(input.expandedQuery || "").length
        + input.historyContents.reduce((sum, content) => sum + assistantVisibleTextForUsage(content).length, 0);
    const responseChars = assistantVisibleTextForUsage(input.persistedAssistantContent).length;
    const promptTokens = Math.ceil(promptChars * 0.75) || 10;
    const completionTokens = Math.ceil(responseChars * 0.75) || 10;
    return { promptTokens, completionTokens, totalTokens: promptTokens + completionTokens };
}
