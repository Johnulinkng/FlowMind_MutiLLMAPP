export interface IntentHistoryMessage {
    role: string;
    content: string;
}

export interface IntentDocumentRef {
    docId: string;
    filename: string;
    scope: "current" | "previous";
}

export interface CanvasWorkspaceArtifactSummary {
    id: string;
    title: string;
    kind: string;
    status: string;
    contentChars: number;
}

export interface CanvasWorkspaceSummary {
    intent?: string;
    artifacts: CanvasWorkspaceArtifactSummary[];
    files: string[];
}

export interface SessionWorkflowState {
    activeIntent?: string;
    lastIntent?: string;
    canvasIntent?: string;
    artifactTitles?: string[];
}

export type LegalStreamIntent = "translation" | "patent_oa_strategy" | "patent_oa_draft" | "document_drafting" | "canvas_paragraph_revision" | "other";

export function normalizeLegalStreamIntent(value: unknown): LegalStreamIntent {
    const normalized = String(value || "").trim();
    if (
        normalized === "translation" ||
        normalized === "patent_oa_strategy" ||
        normalized === "patent_oa_draft" ||
        normalized === "document_drafting" ||
        normalized === "canvas_paragraph_revision"
    ) {
        return normalized;
    }
    return "other";
}

function clipContextText(value: string, maxChars: number): string {
    const text = value.trim();
    if (text.length <= maxChars) return text;
    const marker = "\n... (上下文已压缩) ...\n";
    const available = Math.max(0, maxChars - marker.length);
    const head = Math.ceil(available * 0.65);
    const tail = Math.max(0, available - head);
    return `${text.slice(0, head)}${marker}${tail ? text.slice(-tail) : ""}`.trim();
}

export function cleanIntentHistoryContent(content: string, maxChars = 1_600): string {
    let clean = String(content || "");
    const draftMarker = clean.indexOf("__DRAFT_READY__");
    if (draftMarker >= 0) clean = clean.slice(0, draftMarker);

    for (const marker of ["\n\n[Attached documents]:", "\n\n[附加文档]:"]) {
        const markerIndex = clean.indexOf(marker);
        if (markerIndex >= 0) clean = clean.slice(0, markerIndex);
    }

    return clipContextText(clean, maxChars);
}

export function buildRecentIntentContext(
    messages: IntentHistoryMessage[],
    maxMessages = 6,
    maxChars = 6_000,
): string {
    const rows: string[] = [];
    let remaining = maxChars;

    for (let i = messages.length - 1; i >= 0 && rows.length < maxMessages; i -= 1) {
        const message = messages[i]!;
        const content = cleanIntentHistoryContent(message.content);
        if (!content) continue;
        const role = message.role === "assistant" ? "Assistant" : "User";
        const row = `${role}: ${content}`;
        if (row.length > remaining && rows.length > 0) break;
        rows.unshift(clipContextText(row, Math.max(1, remaining)));
        remaining -= Math.min(row.length, remaining);
    }

    return rows.join("\n\n");
}

export function summarizeCanvasWorkspace(vfsFiles: Record<string, string> | null | undefined): CanvasWorkspaceSummary {
    const files = vfsFiles ?? {};
    const summary: CanvasWorkspaceSummary = {
        artifacts: [],
        files: Object.keys(files).sort(),
    };

    const rawArtifacts = files["canvas_artifacts.json"];
    if (rawArtifacts) {
        try {
            const parsed = JSON.parse(rawArtifacts);
            if (typeof parsed?.intent === "string") summary.intent = parsed.intent.trim();
            if (Array.isArray(parsed?.artifacts)) {
                summary.artifacts = parsed.artifacts
                    .map((artifact: any, index: number) => ({
                        id: String(artifact?.id || `artifact_${index + 1}`).trim(),
                        title: String(artifact?.title || `文档 ${index + 1}`).trim(),
                        kind: String(artifact?.kind || "document").trim(),
                        status: String(artifact?.status || (artifact?.content ? "complete" : "pending")).trim(),
                        contentChars: typeof artifact?.content === "string" ? artifact.content.length : 0,
                    }))
                    .filter((artifact: CanvasWorkspaceArtifactSummary) => artifact.id && artifact.title);
            }
        } catch {
            // Other VFS paths below still provide a useful workspace summary.
        }
    }

    const rawManifest = files["translation_manifest.json"];
    if (rawManifest) {
        try {
            const parsed = JSON.parse(rawManifest);
            if (!summary.intent && typeof parsed?.intent === "string") summary.intent = parsed.intent.trim();
            if (Array.isArray(parsed?.documents)) {
                for (const [index, document] of parsed.documents.entries()) {
                    const draftPath = String(document?.draftPath || "").trim();
                    const id = String(document?.id || document?.docId || `translation_${index + 1}`).trim();
                    const title = String(document?.title || document?.filename || `译文 ${index + 1}`).trim();
                    if (!id || !title) continue;
                    summary.artifacts.push({
                        id,
                        title,
                        kind: "translation",
                        status: files[draftPath]?.trim() ? "complete" : "pending",
                        contentChars: files[draftPath]?.length ?? 0,
                    });
                }
            }
        } catch {
            // Ignore malformed legacy manifests.
        }
    }

    if (summary.artifacts.length === 0) {
        const fallbackArtifacts = [
            ["opinion_response.txt", "意见陈述书", "oa_opinion"],
            ["claims_amendment.txt", "权利要求修改稿", "oa_claims"],
            ["draft.txt", "当前草稿", "document"],
        ] as const;
        for (const [path, title, kind] of fallbackArtifacts) {
            const content = files[path];
            if (!content?.trim()) continue;
            summary.artifacts.push({ id: path, title, kind, status: "complete", contentChars: content.length });
        }
    }

    const unique = new Map<string, CanvasWorkspaceArtifactSummary>();
    for (const artifact of summary.artifacts) unique.set(`${artifact.kind}:${artifact.id}`, artifact);
    summary.artifacts = Array.from(unique.values());
    return summary;
}

export function buildIntentClassifierQuery(input: {
    latestRequest: string;
    recentConversation?: string;
    workflow?: SessionWorkflowState | null;
    workspace?: CanvasWorkspaceSummary | null;
    documents?: IntentDocumentRef[];
}): string {
    const sections: string[] = ["[Latest User Request]", input.latestRequest.trim()];

    const current = (input.documents ?? []).filter((document) => document.scope === "current");
    const previous = (input.documents ?? []).filter((document) => document.scope === "previous");
    if (current.length > 0) {
        sections.push("[Current Attached Documents]", current.map((document) => `- ${document.filename} (${document.docId})`).join("\n"));
    }
    if (input.workflow || input.workspace?.artifacts.length) {
        sections.push("[Session Workflow State]", JSON.stringify({
            activeIntent: input.workflow?.activeIntent || null,
            lastIntent: input.workflow?.lastIntent || null,
            canvasIntent: input.workspace?.intent || input.workflow?.canvasIntent || null,
            artifacts: input.workspace?.artifacts.map(({ id, title, kind, status, contentChars }) => ({ id, title, kind, status, contentChars })) || [],
        }));
    }
    if (input.recentConversation?.trim()) {
        sections.push("[Recent Conversation Context]", input.recentConversation.trim());
    }
    if (previous.length > 0) {
        sections.push("[Previously Available Documents]", previous.map((document) => `- ${document.filename} (${document.docId})`).join("\n"));
    }
    return sections.join("\n");
}

export function limitDocumentContextBlocks(blocks: string[], maxChars: number): string[] {
    const normalized = blocks.map((block) => String(block || "").trim()).filter(Boolean);
    const total = normalized.reduce((sum, block) => sum + block.length, 0);
    if (total <= maxChars) return normalized;

    const marker = "\n\n...(该文档仅保留当前上下文预算内的片段，可按需继续读取)...";
    const ratio = maxChars / total;
    const limited = normalized.map((block) => {
        const target = Math.max(200, Math.floor(block.length * ratio) - marker.length);
        return block.length <= target ? block : `${block.slice(0, target)}${marker}`;
    });

    let remaining = maxChars;
    return limited.map((block) => {
        if (remaining <= 0) return "";
        const clipped = block.slice(0, remaining);
        remaining -= clipped.length;
        return clipped;
    }).filter(Boolean);
}
