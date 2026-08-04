import { BadRequestException, Injectable, NotFoundException, ForbiddenException } from "@nestjs/common";
import * as crypto from "node:crypto";
import { StoreService, type StoredCase, type StoredSession, type StoredMessage, type StoredUserPreference, type StoredCaseArtifact } from "../storage/store.service";

const SIDEBAR_LIST_LIMIT = 100;
export const CASE_ARTIFACT_INDEX_VERSION = 2;

type SessionWorkflowContext = NonNullable<StoredSession["workflowContext"]>;
export type SessionWorkflowContextPatch = Omit<Partial<SessionWorkflowContext>, "activeIntent"> & {
    activeIntent?: string | null;
};

export function mergeSessionWorkflowContext(
    current: SessionWorkflowContext | null | undefined,
    patch: SessionWorkflowContextPatch,
    updatedAt: string,
): SessionWorkflowContext {
    const { activeIntent, ...rest } = patch;
    const workflowContext: SessionWorkflowContext = {
        ...(current ?? {}),
        ...rest,
        ...(typeof activeIntent === "string" && activeIntent.trim() ? { activeIntent: activeIntent.trim() } : {}),
        updatedAt,
    };
    if (activeIntent === null) delete workflowContext.activeIntent;
    return workflowContext;
}

export type CaseArtifactDescriptor = {
    artifactId: string;
    title: string;
    summary?: string;
    kind: string;
    canvasIntent: string;
};

export type CaseWorkbenchKind = "oa" | "translation";

export function deriveCaseWorkbenchKinds(
    item: Pick<StoredCase, "workflowStatus" | "patentNo" | "inventor" | "patentAgency" | "patentAgent" | "filingDate" | "oaIssueDate" | "examiner" | "examType" | "techField">,
    artifacts: Array<Pick<StoredCaseArtifact, "kind" | "canvasIntent">>,
): CaseWorkbenchKind[] {
    const kinds = new Set<CaseWorkbenchKind>();
    if (["oa_pending", "draft_review", "authorized"].includes(String(item.workflowStatus || ""))) {
        kinds.add("oa");
    }
    if (item.workflowStatus === "translation_review") {
        kinds.add("translation");
    }
    if (item.patentNo || item.inventor || item.patentAgency || item.patentAgent || item.filingDate || item.oaIssueDate || item.examiner || item.examType || item.techField) {
        kinds.add("oa");
    }
    for (const artifact of artifacts) {
        const artifactKind = String(artifact.kind || "");
        const canvasIntent = String(artifact.canvasIntent || "");
        if (canvasIntent === "translation" || artifactKind === "translation") {
            kinds.add("translation");
        }
        if (canvasIntent === "oa_drafting" || artifactKind.startsWith("oa_")) {
            kinds.add("oa");
        }
    }
    return ["oa", "translation"].filter((kind): kind is CaseWorkbenchKind => kinds.has(kind as CaseWorkbenchKind));
}

export type CaseTimelineEvent = {
    id: string;
    label: string;
    date: string;
    tone: "complete" | "current" | "upcoming" | "attention";
    detail?: string;
};

export type CaseWorkflowTask = {
    id: string;
    label: string;
    status: "done" | "running" | "pending" | "attention";
    detail?: string;
};

function decodeArtifactCanvasFiles(raw: string): Record<string, string> {
    try {
        const parsed = JSON.parse(Buffer.from(raw, "base64").toString("utf8"));
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
        return Object.fromEntries(
            Object.entries(parsed).filter((entry): entry is [string, string] => typeof entry[1] === "string")
        );
    } catch {
        return {};
    }
}

function readArtifactEnvelope(
    content: string,
    resolvedFiles?: Record<string, string>,
): { intent: string; files: Record<string, string>; fallbackDraft: string; vfsRef?: string } | null {
    const markerIndex = content.indexOf("__DRAFT_READY__");
    if (markerIndex < 0) return null;
    const lines = content.slice(markerIndex).replaceAll("\r\n", "\n").replaceAll("\r", "\n").split("\n");
    let intent = "document_drafting";
    let encodedFiles = "";
    let vfsRef = "";
    let draftStartIndex = lines.length;
    for (let index = 1; index < lines.length; index += 1) {
        const line = lines[index] ?? "";
        if (line.startsWith("__INTENT__:")) intent = line.slice("__INTENT__:".length).trim() || intent;
        else if (line.startsWith("__VFS_FILES__:")) encodedFiles = line.slice("__VFS_FILES__:".length).trim();
        else if (line.startsWith("__VFS_REF__:")) vfsRef = line.slice("__VFS_REF__:".length).trim();
        else if (line.startsWith("__DOC_ID__:")) continue;
        else if (line.trim() === "") {
            draftStartIndex = index + 1;
            break;
        } else {
            draftStartIndex = index;
            break;
        }
    }
    return {
        intent,
        files: resolvedFiles ?? (encodedFiles ? decodeArtifactCanvasFiles(encodedFiles) : {}),
        fallbackDraft: lines.slice(draftStartIndex).join("\n").trim(),
        ...(vfsRef ? { vfsRef } : {}),
    };
}

export function compactCanvasMessageForHistory(content: string, payloadId: string): string {
    const normalized = String(content || "").replaceAll("\r\n", "\n").replaceAll("\r", "\n");
    const marker = "__DRAFT_READY__";
    const markerIndex = normalized.indexOf(marker);
    if (markerIndex < 0 || !payloadId) return normalized;

    const reply = normalized.slice(0, markerIndex).trimEnd();
    const lines = normalized.slice(markerIndex).split("\n");
    const metadata: string[] = [];
    for (const line of lines.slice(1)) {
        if (line.startsWith("__DOC_ID__:") || line.startsWith("__INTENT__:")) {
            metadata.push(line.trim());
            continue;
        }
        if (line.startsWith("__VFS_FILES__:") || line.startsWith("__VFS_REF__:")) {
            continue;
        }
        break;
    }
    metadata.push(`__VFS_REF__:${payloadId}`);
    const canvasMarker = `${marker}\n${metadata.join("\n")}`;
    return `${reply ? `${reply}\n\n` : ""}${canvasMarker}`.trim();
}

export function compactCanvasPayloadFilesForTransport(files: Record<string, string>): Record<string, string> {
    const result = { ...files };
    const hasSourceSegments = (raw: string | undefined) => {
        try {
            const parsed = JSON.parse(raw || "null");
            return Array.isArray(parsed) && parsed.length > 0;
        } catch {
            return false;
        }
    };
    const hasDraftSegments = (raw: string | undefined) => {
        try {
            const parsed = JSON.parse(raw || "null");
            return Boolean(parsed && typeof parsed === "object" && !Array.isArray(parsed)
                && Object.keys(parsed).some(key => key !== "__qaStatus"));
        } catch {
            return false;
        }
    };

    if (hasSourceSegments(result["segments.json"]) && hasDraftSegments(result["draft_segments.json"])) {
        delete result["source.txt"];
        delete result["draft.txt"];
    }

    try {
        const manifest = JSON.parse(result["translation_manifest.json"] || "{}");
        const documents = Array.isArray(manifest?.documents) ? manifest.documents : [];
        for (const document of documents) {
            const sourcePath = typeof document?.sourcePath === "string" ? document.sourcePath.trim() : "";
            const draftPath = typeof document?.draftPath === "string" ? document.draftPath.trim() : "";
            const segmentsPath = typeof document?.segmentsPath === "string" ? document.segmentsPath.trim() : "";
            const draftSegmentsPath = typeof document?.draftSegmentsPath === "string" ? document.draftSegmentsPath.trim() : "";
            if (sourcePath && segmentsPath && hasSourceSegments(result[segmentsPath])) delete result[sourcePath];
            if (draftPath && draftSegmentsPath && hasDraftSegments(result[draftSegmentsPath])) delete result[draftPath];
        }
    } catch {
        // A legacy or malformed optional manifest should not block Canvas recovery.
    }
    return result;
}

function isInternalCanvasArtifact(artifact: { id: string; kind: string }): boolean {
    const internalTypes = new Set(["strategy_memo", "quality_memo", "oa_compliance"]);
    return internalTypes.has(artifact.id.toLowerCase()) || internalTypes.has(artifact.kind.toLowerCase());
}

function compactArtifactTitle(value: unknown, maxChars = 72): string {
    const text = typeof value === "string" ? value.replaceAll("\r", " ").replaceAll("\n", " ").trim() : "";
    return text.length <= maxChars ? text : `${text.slice(0, maxChars - 1).trim()}…`;
}

function contentTitleFromCanvasFiles(files: Record<string, string>, prefix = ""): string {
    const segmentsPath = prefix ? `${prefix}/segments.json` : "segments.json";
    try {
        const segments = JSON.parse(files[segmentsPath] || "[]");
        if (Array.isArray(segments)) {
            const headings = segments.filter(segment => segment?.type === "heading");
            const candidates = [...headings, ...segments];
            for (const segment of candidates) {
                const title = compactArtifactTitle(segment?.source || segment?.target);
                if (title) return title;
            }
        }
    } catch {
        // Older messages may have only the Markdown draft.
    }
    const draftPath = prefix ? `${prefix}/draft.txt` : "draft.txt";
    const firstContentLine = String(files[draftPath] || "")
        .split("\n")
        .map(line => line.trim())
        .find(Boolean);
    return compactArtifactTitle(firstContentLine);
}

export function extractCaseArtifactDescriptors(
    content: string,
    resolvedFiles?: Record<string, string>,
): CaseArtifactDescriptor[] {
    const envelope = readArtifactEnvelope(content, resolvedFiles);
    if (!envelope) return [];
    const descriptors: CaseArtifactDescriptor[] = [];
    const canvasPayload = envelope.files["canvas_artifacts.json"];
    if (canvasPayload) {
        try {
            const parsed = JSON.parse(canvasPayload);
            const artifacts = Array.isArray(parsed?.artifacts) ? parsed.artifacts : [];
            for (let index = 0; index < artifacts.length; index += 1) {
                const artifact = artifacts[index];
                const descriptor = {
                    artifactId: String(artifact?.id || `artifact_${index + 1}`),
                    title: typeof artifact?.title === "string" ? artifact.title.trim() : "",
                    ...(typeof artifact?.summary === "string" && artifact.summary.trim()
                        ? { summary: artifact.summary.trim() }
                        : {}),
                    kind: String(artifact?.kind || "document"),
                    canvasIntent: String(parsed?.intent || envelope.intent),
                };
                let artifactContent = typeof artifact?.content === "string" ? artifact.content.trim() : "";
                const hasExplicitOpinion = Object.prototype.hasOwnProperty.call(envelope.files, "opinion_response.txt");
                const hasExplicitClaims = Object.prototype.hasOwnProperty.call(envelope.files, "claims_amendment.txt");
                if ((descriptor.kind === "oa_opinion" || descriptor.artifactId === "oa_opinion") && hasExplicitOpinion) {
                    artifactContent = envelope.files["opinion_response.txt"]!.trim();
                }
                if ((descriptor.kind === "oa_claims" || descriptor.artifactId === "oa_claims") && hasExplicitClaims) {
                    artifactContent = envelope.files["claims_amendment.txt"]!.trim();
                }
                if (!descriptor.title || !artifactContent || isInternalCanvasArtifact({ id: descriptor.artifactId, kind: descriptor.kind })) continue;
                descriptors.push(descriptor);
            }
        } catch {
            // A malformed optional artifact payload can still use the legacy draft fallback.
        }
    }

    const translationManifest = envelope.files["translation_manifest.json"];
    if (translationManifest) {
        try {
            const parsed = JSON.parse(translationManifest);
            let translationSummary = "";
            let reportDocuments: any[] = [];
            try {
                const report = JSON.parse(envelope.files["translation_report.json"] || "{}");
                translationSummary = typeof report?.summary === "string" ? report.summary.trim() : "";
                reportDocuments = Array.isArray(report?.documents) ? report.documents : [];
            } catch {
                // The translated document still remains usable without an optional summary.
            }
            const documents = Array.isArray(parsed?.documents) ? parsed.documents : [];
            for (let index = 0; index < documents.length; index += 1) {
                const document = documents[index];
                const artifactId = String(document?.id || `translation_${index + 1}`);
                const draftPath = typeof document?.draftPath === "string" ? document.draftPath.trim() : "";
                if (descriptors.some(item => item.artifactId === artifactId) || !draftPath || !envelope.files[draftPath]?.trim()) continue;
                const reportDocument = reportDocuments.find(item => String(item?.id || "") === artifactId);
                const basePath = draftPath.endsWith("/draft.txt") ? draftPath.slice(0, -"/draft.txt".length) : "";
                const title = compactArtifactTitle(reportDocument?.displayTitle)
                    || contentTitleFromCanvasFiles(envelope.files, basePath)
                    || compactArtifactTitle(document?.title);
                if (!title) continue;
                descriptors.push({
                    artifactId,
                    title,
                    ...(translationSummary ? { summary: translationSummary } : {}),
                    kind: "translation",
                    canvasIntent: "translation",
                });
            }
        } catch {
            // A malformed optional manifest can still use the legacy draft fallback.
        }
    }

    if (descriptors.length > 0) return descriptors;
    if (canvasPayload || translationManifest) return [];
    if (envelope.intent === "translation" && envelope.files["draft.txt"]?.trim()) {
        try {
            const report = JSON.parse(envelope.files["translation_report.json"] || "{}");
            const firstDocument = Array.isArray(report?.documents) ? report.documents[0] : null;
            const title = compactArtifactTitle(report?.title)
                || compactArtifactTitle(firstDocument?.displayTitle)
                || contentTitleFromCanvasFiles(envelope.files)
                || compactArtifactTitle(firstDocument?.title);
            const summary = typeof report?.summary === "string" ? report.summary.trim() : "";
            if (!title) return [];
            return [{
                artifactId: "primary",
                title,
                ...(summary ? { summary } : {}),
                kind: "translation",
                canvasIntent: "translation",
            }];
        } catch {
            // Fall through to the legacy translated draft descriptor.
        }
    }
    const hasFallbackContent = [
        envelope.files["draft.txt"],
        envelope.files["opinion_response.txt"],
        envelope.files["claims_amendment.txt"],
        envelope.fallbackDraft,
    ].some(value => typeof value === "string" && value.trim().length > 0);
    if (!hasFallbackContent) return [];

    if (envelope.intent === "translation") {
        const title = contentTitleFromCanvasFiles(envelope.files)
            || compactArtifactTitle(envelope.fallbackDraft.split("\n").find(line => line.trim()));
        return title ? [{ artifactId: "primary", title, kind: envelope.intent, canvasIntent: envelope.intent }] : [];
    }
    const fallbackTitle = envelope.intent === "translation"
        ? ""
        : envelope.intent === "oa_drafting" ? "OA 答复文书" : "文书草稿";
    return [{ artifactId: "primary", title: fallbackTitle, kind: envelope.intent, canvasIntent: envelope.intent }];
}

@Injectable()
export class CasesService {
    constructor(private readonly store: StoreService) { }

    private createId(prefix: string) {
        return `${prefix}_${crypto.randomUUID().replace(/-/g, "")}`;
    }

    private encodeCanvasFiles(files: Record<string, string>) {
        return Buffer.from(JSON.stringify(files), "utf8").toString("base64");
    }

    private decodeCanvasFiles(raw: string): Record<string, string> {
        try {
            const parsed = JSON.parse(Buffer.from(raw, "base64").toString("utf8"));
            if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
            return Object.fromEntries(
                Object.entries(parsed)
                    .filter((entry): entry is [string, string] => typeof entry[0] === "string" && typeof entry[1] === "string")
            );
        } catch {
            return {};
        }
    }

    private canvasPayloadId(messageId: string): string {
        return `canvas_${messageId}`;
    }

    private readCanvasPayloadRef(content: string): string {
        for (const line of String(content || "").replaceAll("\r\n", "\n").replaceAll("\r", "\n").split("\n")) {
            if (line.startsWith("__VFS_REF__:")) return line.slice("__VFS_REF__:".length).trim();
        }
        return "";
    }

    private async detachCanvasPayload(
        messageId: string,
        sessionId: string,
        content: string,
    ): Promise<{ content: string; canvasPayloadId?: string }> {
        if (!String(content || "").includes("__DRAFT_READY__")) return { content };
        const lines = String(content || "").replaceAll("\r\n", "\n").replaceAll("\r", "\n").split("\n");
        const inlineIndex = lines.findIndex(line => line.startsWith("__VFS_FILES__:"));
        if (inlineIndex < 0) {
            const existingRef = this.readCanvasPayloadRef(content);
            return existingRef
                ? { content: compactCanvasMessageForHistory(content, existingRef), canvasPayloadId: existingRef }
                : { content };
        }

        const encoded = lines[inlineIndex]!.slice("__VFS_FILES__:".length).trim();
        const files = this.decodeCanvasFiles(encoded);
        const payloadId = this.canvasPayloadId(messageId);
        const now = new Date().toISOString();
        await this.store.canvasPayloads.updateOne(
            { messageId },
            {
                $set: { id: payloadId, sessionId, messageId, files, updatedAt: now },
                $setOnInsert: { createdAt: now },
            },
            { upsert: true },
        );
        lines[inlineIndex] = `__VFS_REF__:${payloadId}`;
        return {
            content: compactCanvasMessageForHistory(lines.join("\n"), payloadId),
            canvasPayloadId: payloadId,
        };
    }

    async getCanvasFilesForMessage(message: Pick<StoredMessage, "id" | "sessionId" | "content">): Promise<Record<string, string>> {
        const ref = this.readCanvasPayloadRef(message.content);
        if (ref) {
            const payload = await this.store.canvasPayloads.findOne({ id: ref, messageId: message.id, sessionId: message.sessionId });
            return payload?.files ?? {};
        }
        const envelope = readArtifactEnvelope(message.content);
        return envelope?.files ?? {};
    }

    async getCanvasPayload(sessionId: string, messageId: string): Promise<{ files: Record<string, string> }> {
        const message = await this.store.messages.findOne({ id: messageId, sessionId, role: "assistant" });
        if (!message) throw new NotFoundException("Canvas message not found");
        return { files: compactCanvasPayloadFilesForTransport(await this.getCanvasFilesForMessage(message)) };
    }

    private async indexCanvasMessage(message: StoredMessage): Promise<void> {
        if (message.role !== "assistant") return;
        const files = await this.getCanvasFilesForMessage(message);
        const descriptors = extractCaseArtifactDescriptors(message.content, files);
        if (descriptors.length === 0) {
            await this.store.caseArtifacts.deleteMany({ messageId: message.id });
            return;
        }
        const session = await this.store.sessions.findOne({ id: message.sessionId });
        if (!session?.caseId) return;

        const artifactIds: string[] = [];
        const indexedAt = new Date().toISOString();
        for (const descriptor of descriptors) {
            const id = `artifact_${crypto.createHash("sha256").update(`${message.id}:${descriptor.artifactId}`).digest("hex").slice(0, 32)}`;
            artifactIds.push(descriptor.artifactId);
            const artifact: StoredCaseArtifact = {
                id,
                caseId: session.caseId,
                sessionId: session.id,
                messageId: message.id,
                artifactId: descriptor.artifactId,
                title: descriptor.title,
                ...(descriptor.summary ? { summary: descriptor.summary } : {}),
                kind: descriptor.kind,
                canvasIntent: descriptor.canvasIntent,
                indexVersion: CASE_ARTIFACT_INDEX_VERSION,
                createdAt: message.createdAt,
                updatedAt: indexedAt,
            };
            await this.store.caseArtifacts.updateOne(
                { messageId: message.id, artifactId: descriptor.artifactId },
                { $set: artifact },
                { upsert: true }
            );
        }
        await this.store.caseArtifacts.deleteMany({ messageId: message.id, artifactId: { $nin: artifactIds } });

        const hasOaDraft = descriptors.some((item) => item.canvasIntent === "oa_drafting" || item.kind.startsWith("oa_"));
        const hasTranslation = descriptors.some((item) => item.canvasIntent === "translation" || item.kind === "translation");
        if (hasOaDraft || hasTranslation) {
            await this.store.cases.updateOne(
                { id: session.caseId, status: { $nin: ["closed", "archived"] } },
                { $set: { status: "active", workflowStatus: hasOaDraft ? "draft_review" : "translation_review", updatedAt: indexedAt } }
            );
        }
    }

    private async decorateCases(cases: StoredCase[]) {
        if (cases.length === 0) return [];
        const caseIds = cases.map((item) => item.id);
        const [documents, sessions, activeStreams, artifacts] = await Promise.all([
            this.store.documents.find({
                $or: [
                    { caseId: { $in: caseIds } },
                    { workspaceCaseId: { $in: caseIds } },
                ],
            }).project({
                caseId: 1,
                workspaceCaseId: 1,
                filename: 1,
                catalogStatus: 1,
                catalogUpdatedAt: 1,
                uploadedAt: 1,
            }).toArray(),
            this.store.sessions.find({ caseId: { $in: caseIds } }).project({
                id: 1,
                caseId: 1,
                threadId: 1,
                title: 1,
                createdAt: 1,
                updatedAt: 1,
            }).toArray(),
            this.store.activeStreams.find({}).project({ threadId: 1 }).toArray(),
            this.store.caseArtifacts.find({
                caseId: { $in: caseIds },
                indexVersion: CASE_ARTIFACT_INDEX_VERSION,
            }).project<Pick<StoredCaseArtifact, "id" | "caseId" | "title" | "kind" | "canvasIntent" | "createdAt">>({
                id: 1,
                caseId: 1,
                title: 1,
                kind: 1,
                canvasIntent: 1,
                createdAt: 1,
            }).toArray(),
        ]);
        const activeThreadIds = new Set(activeStreams.map((item) => item.threadId));
        const activeCaseIds = new Set(sessions.filter((item) => activeThreadIds.has(item.threadId)).map((item) => item.caseId));
        const docsByCase = new Map<string, typeof documents>();
        for (const document of documents) {
            const documentCaseId = document.workspaceCaseId || document.caseId;
            docsByCase.set(documentCaseId, [...(docsByCase.get(documentCaseId) ?? []), document]);
        }
        const sessionsByCase = new Map<string, typeof sessions>();
        for (const session of sessions) {
            if (!session.caseId) continue;
            sessionsByCase.set(session.caseId, [...(sessionsByCase.get(session.caseId) ?? []), session]);
        }
        const artifactsByCase = new Map<string, typeof artifacts>();
        for (const artifact of artifacts) {
            artifactsByCase.set(artifact.caseId, [...(artifactsByCase.get(artifact.caseId) ?? []), artifact]);
        }

        return cases.map((item) => {
            const caseDocuments = docsByCase.get(item.id) ?? [];
            const caseSessions = sessionsByCase.get(item.id) ?? [];
            const caseArtifacts = artifactsByCase.get(item.id) ?? [];
            const workbenchKinds = deriveCaseWorkbenchKinds(item, caseArtifacts);
            const deadline = item.deadlineAt || item.replyDeadline;
            const deadlineDays = deadline ? Math.ceil((Date.parse(deadline) - Date.now()) / 86_400_000) : null;
            let caseStage = "ready";
            if (item.status === "archived") caseStage = "archived";
            else if (item.status === "closed") caseStage = "closed";
            else if (activeCaseIds.has(item.id)) caseStage = "processing";
            else if (deadlineDays !== null && deadlineDays < 0 && item.workflowStatus === "oa_pending") caseStage = "deadline_overdue";
            else if (item.workflowStatus === "oa_pending") caseStage = "oa_pending";
            else if (item.workflowStatus === "draft_review") caseStage = "draft_review";
            else if (item.workflowStatus === "translation_review") caseStage = "translation_review";
            else if (item.workflowStatus === "authorized") caseStage = "authorized";
            else if (caseDocuments.length === 0) caseStage = "empty";
            else if (caseDocuments.some((document) => document.catalogStatus !== "completed")) caseStage = "cataloging";
            else if (caseArtifacts.length > 0) caseStage = "draft_review";

            const timelineEvents: CaseTimelineEvent[] = [
                {
                    id: "case_created",
                    label: "案件工作区已创建",
                    date: item.createdAt,
                    tone: "complete",
                },
            ];
            if (caseDocuments.length > 0) {
                const latestUpload = [...caseDocuments]
                    .map(document => document.uploadedAt)
                    .filter((value): value is string => Boolean(value))
                    .sort()
                    .at(-1) || item.updatedAt;
                timelineEvents.push({
                    id: "documents_uploaded",
                    label: `已归集 ${caseDocuments.length} 份案件文件`,
                    date: latestUpload,
                    tone: "complete",
                });
            }
            if (caseDocuments.length > 0 && caseDocuments.every(document => document.catalogStatus === "completed")) {
                const latestCatalog = [...caseDocuments]
                    .map(document => document.catalogUpdatedAt)
                    .filter((value): value is string => Boolean(value))
                    .sort()
                    .at(-1) || item.updatedAt;
                timelineEvents.push({
                    id: "catalog_completed",
                    label: "文件目录与关键字段已整理",
                    date: latestCatalog,
                    tone: "complete",
                });
            }
            const latestArtifact = [...caseArtifacts].sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))[0];
            if (latestArtifact) {
                timelineEvents.push({
                    id: "artifact_created",
                    label: `已生成 ${latestArtifact.title}`,
                    date: latestArtifact.createdAt,
                    tone: "current",
                    detail: caseArtifacts.length > 1 ? `案件内共 ${caseArtifacts.length} 份产物` : undefined,
                });
            }
            if (deadline) {
                timelineEvents.push({
                    id: "reply_deadline",
                    label: deadlineDays !== null && deadlineDays < 0 ? "答复期限已过" : "答复期限",
                    date: deadline,
                    tone: deadlineDays !== null && deadlineDays < 0 ? "attention" : "upcoming",
                });
            }

            const workflowTasks: CaseWorkflowTask[] = [];
            if (caseDocuments.length === 0) {
                workflowTasks.push({
                    id: "add_documents",
                    label: "补充案件资料",
                    status: "pending",
                    detail: "上传文件后会自动形成目录和关键字段",
                });
            } else if (caseDocuments.some(document => document.catalogStatus !== "completed")) {
                const pendingCatalogCount = caseDocuments.filter(document => document.catalogStatus !== "completed").length;
                workflowTasks.push({
                    id: "catalog_documents",
                    label: "整理文件目录",
                    status: "running",
                    detail: `${pendingCatalogCount} 份文件仍在轻量提取`,
                });
            } else {
                workflowTasks.push({
                    id: "catalog_documents",
                    label: "案件资料已就绪",
                    status: "done",
                    detail: `${caseDocuments.length} 份文件可按需读取`,
                });
            }

            const runningSessions = caseSessions.filter(session => activeThreadIds.has(session.threadId));
            for (const session of runningSessions) {
                workflowTasks.push({
                    id: `session_${session.id}`,
                    label: session.title || "AI 任务",
                    status: "running",
                    detail: "后台持续处理，离开页面不会重新执行",
                });
            }
            if (runningSessions.length === 0 && caseSessions.length > 0) {
                const latestSession = [...caseSessions].sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)))[0];
                workflowTasks.push({
                    id: "latest_session",
                    label: latestSession?.title || "最近一次 AI 处理",
                    status: "done",
                    detail: "处理记录已保存到案件会话",
                });
            }
            for (const artifact of [...caseArtifacts].sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt))).slice(0, 3)) {
                workflowTasks.push({
                    id: `artifact_${artifact.id}`,
                    label: `复核 ${artifact.title}`,
                    status: "pending",
                    detail: "产物已保存，可继续编辑或导出",
                });
            }
            if (deadline && deadlineDays !== null && deadlineDays < 0) {
                workflowTasks.push({
                    id: "overdue_deadline",
                    label: "处理已逾期的答复期限",
                    status: "attention",
                    detail: deadline,
                });
            }

            return {
                ...item,
                caseStage,
                deadlineDays,
                documentCount: caseDocuments.length,
                artifactCount: caseArtifacts.length,
                workbenchKinds,
                timelineEvents: timelineEvents.sort((a, b) => Date.parse(a.date) - Date.parse(b.date)),
                workflowTasks,
            };
        });
    }

    private async touchCaseForSession(sessionId: string, updatedAt: string) {
        const session = await this.store.sessions.findOne({ id: sessionId });
        if (!session?.caseId) return;
        await this.store.cases.updateOne(
            { id: session.caseId },
            { $set: { updatedAt } }
        );
    }

    private updateDraftReadyBlock(
        content: string,
        patch: { intent?: string; draft?: string; vfsFiles?: Record<string, string> },
        existingVfs: Record<string, string>,
        payloadId: string,
    ): { content: string; files: Record<string, string> } | null {
        const marker = "__DRAFT_READY__";
        const markerIndex = content.indexOf(marker);
        if (markerIndex < 0) return null;

        const before = content.slice(0, markerIndex).trimEnd();
        const lines = content.slice(markerIndex).split(/\r?\n/);
        let docIdLine = "";
        let currentIntent = "";

        for (const line of lines.slice(1)) {
            if (line.startsWith("__DOC_ID__:")) docIdLine = line.trim();
            else if (line.startsWith("__INTENT__:")) currentIntent = line.slice("__INTENT__:".length).trim();
            else if (line.startsWith("__VFS_FILES__:") || line.startsWith("__VFS_REF__:")) continue;
            else if (line.trim() === "") break;
            else break;
        }

        const nextVfs = { ...existingVfs, ...(patch.vfsFiles ?? {}) };
        const intent = String(patch.intent || currentIntent || "document_drafting").trim();
        const metaLines = [
            ...(docIdLine ? [docIdLine] : []),
            `__INTENT__:${intent}`,
            `__VFS_REF__:${payloadId}`,
        ];

        return {
            content: `${before ? `${before}\n\n` : ""}${marker}\n${metaLines.join("\n")}`.trim(),
            files: nextVfs,
        };
    }

    // --- Cases ---

    async createCase(
        orgId: string,
        lawyerId: string,
        title: string,
        titleSource: NonNullable<StoredCase["titleSource"]> = "user",
    ): Promise<StoredCase> {
        const newCase: StoredCase = {
            id: this.createId("case"),
            orgId,
            lawyerId,
            title,
            titleSource,
            status: "open",
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
        };
        await this.store.cases.insertOne(newCase);
        return newCase;
    }

    async listCases(orgId: string, lawyerId: string) {
        const cases = await this.store.cases.find({ orgId, lawyerId }).sort({ updatedAt: -1 }).limit(SIDEBAR_LIST_LIMIT).toArray();
        return this.decorateCases(cases);
    }

    async updateCase(id: string, orgId: string, lawyerId: string, title: string): Promise<void> {
        await this.store.cases.updateOne(
            { id, orgId, lawyerId },
            { $set: { title, titleSource: "user", updatedAt: new Date().toISOString() } }
        );
    }

    async updateCaseTimeline(
        id: string,
        orgId: string,
        lawyerId: string,
        patch: Record<string, string | null>
    ): Promise<StoredCase> {
        await this.getCase(id, orgId, lawyerId);
        const set: Record<string, any> = { updatedAt: new Date().toISOString() };
        const unset: Record<string, ""> = {};

        const ALLOWED_FIELDS = ["filingDate", "oaIssueDate", "replyDeadline", "signingDate", "effectiveDate"];
        for (const field of ALLOWED_FIELDS) {
            if (!(field in patch)) continue;
            const value = typeof patch[field] === "string" ? patch[field]!.trim() : "";
            if (!value) {
                unset[field] = "";
                continue;
            }
            const timestamp = Date.parse(`${value}T00:00:00Z`);
            if (Number.isNaN(timestamp)) throw new BadRequestException(`Invalid ${field}`);
            set[field] = value;
        }

        await this.store.cases.updateOne(
            { id, orgId, lawyerId },
            { $set: set as Partial<StoredCase>, ...(Object.keys(unset).length > 0 ? { $unset: unset } : {}) }
        );
        return this.getCase(id, orgId, lawyerId);
    }

    async getCase(id: string, orgId: string, lawyerId: string) {
        const c = await this.store.cases.findOne({ id, orgId, lawyerId });
        if (!c) throw new NotFoundException("Case not found");
        return (await this.decorateCases([c]))[0]!;
    }

    async listCaseArtifacts(caseId: string, orgId: string, lawyerId: string) {
        await this.getCase(caseId, orgId, lawyerId);
        const artifacts = await this.store.caseArtifacts.find({
            caseId,
            indexVersion: CASE_ARTIFACT_INDEX_VERSION,
        }).sort({ createdAt: -1 }).toArray();
        const sessionIds = Array.from(new Set(artifacts.map((item) => item.sessionId)));
        const sessions = await this.store.sessions.find({ id: { $in: sessionIds }, lawyerId }).project({ id: 1, title: 1 }).toArray();
        const sessionTitles = new Map(sessions.map((session) => [session.id, session.title]));
        return artifacts.map((artifact) => ({ ...artifact, sessionTitle: sessionTitles.get(artifact.sessionId) || "历史会话" }));
    }

    // --- Sessions ---

    async createSession(
        caseId: string | undefined,
        lawyerId: string,
        title: string,
        threadId?: string,
        titleSource: NonNullable<StoredSession["titleSource"]> = "user",
    ): Promise<StoredSession> {
        const session: StoredSession = {
            id: this.createId("session"),
            ...(caseId ? { caseId } : {}),
            lawyerId,
            threadId: threadId || this.createId("thread"), // Give it a unique AgentBus threadId
            title,
            titleSource,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
        };
        await this.store.sessions.insertOne(session);
        return session;
    }

    async promoteSessionToCase(
        sessionId: string,
        orgId: string,
        lawyerId: string,
        title: string
    ): Promise<StoredCase> {
        const session = await this.getSession(sessionId, lawyerId);
        if (session.caseId) return this.getCase(session.caseId, orgId, lawyerId);

        const createdCase = await this.createCase(
            orgId,
            lawyerId,
            title || session.title || "未命名工作区",
            session.titleSource === "generated" ? "generated" : "placeholder",
        );
        const result = await this.store.sessions.updateOne(
            { id: sessionId, lawyerId, caseId: { $exists: false } },
            { $set: { caseId: createdCase.id, updatedAt: new Date().toISOString() } }
        );
        if (result.modifiedCount > 0) return createdCase;

        const current = await this.getSession(sessionId, lawyerId);
        if (current.caseId) {
            await this.store.cases.deleteOne({ id: createdCase.id, orgId, lawyerId });
            return this.getCase(current.caseId, orgId, lawyerId);
        }
        throw new Error("Session promotion did not bind a case");
    }

    async listSessions(caseId: string, lawyerId: string) {
        const sessions = await this.store.sessions.find({ caseId, lawyerId }).sort({ updatedAt: -1 }).limit(SIDEBAR_LIST_LIMIT).toArray();
        const activeStreams = await this.store.activeStreams.find({ userId: lawyerId }).toArray();
        const activeThreadIds = new Set(activeStreams.map(s => s.threadId));
        return sessions.map(s => ({
            ...s,
            isActive: s.threadId ? activeThreadIds.has(s.threadId) : false
        }));
    }

    async listAllSessions(lawyerId: string) {
        const sessions = await this.store.sessions.find({ lawyerId }).sort({ updatedAt: -1 }).limit(SIDEBAR_LIST_LIMIT).toArray();
        const activeStreams = await this.store.activeStreams.find({ userId: lawyerId }).toArray();
        const activeThreadIds = new Set(activeStreams.map(s => s.threadId));
        return sessions.map(s => ({
            ...s,
            isActive: s.threadId ? activeThreadIds.has(s.threadId) : false
        }));
    }

    async getSession(id: string, lawyerId: string) {
        const s = await this.store.sessions.findOne({ id, lawyerId });
        if (!s) throw new NotFoundException("Session not found");
        return s;
    }

    async updateSessionTitle(id: string, lawyerId: string, title: string) {
        await this.store.sessions.updateOne(
            { id, lawyerId },
            { $set: { title, titleSource: "user", updatedAt: new Date().toISOString() } }
        );
    }

    async updateGeneratedSessionTitle(id: string, lawyerId: string, title: string) {
        const session = await this.getSession(id, lawyerId);
        const updatedAt = new Date().toISOString();
        await this.store.sessions.updateOne(
            { id, lawyerId, titleSource: { $ne: "user" } },
            { $set: { title, titleSource: "generated", updatedAt } },
        );
        if (!session.caseId) return;
        await this.store.cases.updateOne(
            {
                id: session.caseId,
                lawyerId,
                $or: [
                    { titleSource: "placeholder" },
                    { titleSource: { $exists: false }, title: { $in: ["新建案件", "New Case", "未命名工作区"] } },
                ],
            },
            { $set: { title, titleSource: "generated", updatedAt } },
        );
    }

    async updateSessionThreadId(id: string, threadId: string) {
        await this.store.sessions.updateOne(
            { id },
            { $set: { threadId, updatedAt: new Date().toISOString() } }
        );
    }

    async updateSessionWorkflowContext(
        id: string,
        lawyerId: string,
        patch: SessionWorkflowContextPatch
    ) {
        const session = await this.getSession(id, lawyerId);
        const workflowContext = mergeSessionWorkflowContext(
            session.workflowContext,
            patch,
            new Date().toISOString(),
        );
        await this.store.sessions.updateOne(
            { id, lawyerId },
            { $set: { workflowContext } }
        );
        return workflowContext;
    }

    // --- Messages ---

    async saveMessage(sessionId: string, role: string, content: string, metadata?: any, threadId?: string) {
        const workflowTaskId = typeof metadata?.workflowTaskId === "string" ? metadata.workflowTaskId.trim() : "";
        if (workflowTaskId) {
            const now = new Date().toISOString();
            const existing = await this.store.messages.findOne({
                "metadata.workflowTaskId": workflowTaskId,
                role: role as StoredMessage["role"],
            });
            const messageId = existing?.id || this.createId("msg");
            const detached = await this.detachCanvasPayload(messageId, sessionId, content);
            const nextMetadata = detached.canvasPayloadId
                ? { ...(metadata || {}), canvasPayloadId: detached.canvasPayloadId }
                : metadata;
            await this.store.messages.updateOne(
                { "metadata.workflowTaskId": workflowTaskId, role: role as StoredMessage["role"] },
                {
                    $set: {
                        sessionId,
                        content: detached.content,
                        metadata: nextMetadata,
                        ...(threadId ? { threadId } : {}),
                    },
                    $setOnInsert: {
                        id: messageId,
                        role: role as StoredMessage["role"],
                        createdAt: now,
                    },
                },
                { upsert: true },
            );
            const persisted = await this.store.messages.findOne({
                "metadata.workflowTaskId": workflowTaskId,
                role: role as StoredMessage["role"],
            });
            if (!persisted) throw new Error(`Workflow message persistence failed for task ${workflowTaskId}`);
            await this.indexCanvasMessage(persisted);
            await this.touchSessionAndCase(sessionId, now);
            return persisted;
        }
        const messageId = this.createId("msg");
        const detached = await this.detachCanvasPayload(messageId, sessionId, content);
        const nextMetadata = detached.canvasPayloadId
            ? { ...(metadata || {}), canvasPayloadId: detached.canvasPayloadId }
            : metadata;
        const msg: StoredMessage = {
            id: messageId,
            sessionId,
            role: role as "user" | "assistant" | "system" | "tool",
            content: detached.content,
            createdAt: new Date().toISOString(),
            ...(nextMetadata ? { metadata: nextMetadata } : {}),
            ...(threadId ? { threadId } : {})
        };
        await this.store.messages.insertOne(msg);
        await this.indexCanvasMessage(msg);

        await this.touchSessionAndCase(sessionId, msg.createdAt);
        return msg;
    }

    async purgeWorkflowTaskOutputs(taskId: string) {
        const messages = await this.store.messages
            .find({ "metadata.workflowTaskId": taskId }, { projection: { id: 1 } })
            .toArray();
        const messageIds = messages.map(message => message.id);
        if (messageIds.length > 0) {
            await Promise.all([
                this.store.caseArtifacts.deleteMany({ messageId: { $in: messageIds } }),
                this.store.canvasPayloads.deleteMany({ messageId: { $in: messageIds } }),
            ]);
        }
        await Promise.all([
            this.store.messages.deleteMany({ "metadata.workflowTaskId": taskId }),
            this.store.usageLogs.deleteMany({ workflowTaskId: taskId }),
        ]);
    }

    private async touchSessionAndCase(sessionId: string, updatedAt: string) {
        await this.store.sessions.updateOne(
            { id: sessionId },
            { $set: { updatedAt } }
        );
        const session = await this.store.sessions.findOne({ id: sessionId });
        if (session?.caseId) {
            await this.store.cases.updateOne(
                { id: session.caseId },
                { $set: { updatedAt } }
            );
        }
    }

    async getMessages(sessionId: string) {
        // A session contains the whole conversation, while threadId identifies one durable
        // workflow execution inside that conversation. New turns intentionally receive new
        // threadIds, so filtering by the session's latest thread would hide earlier replies
        // and their Canvas payloads. Cancelled/late outputs are already rejected or purged by
        // the workflow write lease and cancellation path; history must therefore stay complete.
        const messages = await this.store.messages.find({ sessionId }).sort({ createdAt: 1 }).toArray();
        for (const message of messages) {
            if (message.role !== "assistant" || !message.content.includes("__DRAFT_READY__")) continue;
            const detached = await this.detachCanvasPayload(message.id, sessionId, message.content);
            if (!detached.canvasPayloadId || detached.content === message.content) continue;
            await this.store.messages.updateOne(
                { id: message.id, sessionId },
                { $set: { content: detached.content, "metadata.canvasPayloadId": detached.canvasPayloadId } },
            );
            message.content = detached.content;
            message.metadata = { ...(message.metadata || {}), canvasPayloadId: detached.canvasPayloadId };
        }
        return messages;
    }

    async getWorkflowTaskAssistantMessage(taskId: string): Promise<StoredMessage | null> {
        return this.store.messages.findOne({
            "metadata.workflowTaskId": taskId,
            role: "assistant",
        });
    }

    async updateCanvasMessage(
        sessionId: string,
        lawyerId: string,
        patch: { messageId?: string; intent?: string; draft?: string; vfsFiles?: Record<string, string> }
    ) {
        await this.getSession(sessionId, lawyerId);
        const baseFilter: Record<string, any> = {
            sessionId,
            role: "assistant",
            content: { $regex: "__DRAFT_READY__" }
        };
        const message = patch.messageId
            ? await this.store.messages.findOne({ ...baseFilter, id: patch.messageId })
            : await this.store.messages.find(baseFilter).sort({ createdAt: -1 }).limit(1).next();
        if (!message) throw new NotFoundException("Canvas message not found");

        const existingFiles = await this.getCanvasFilesForMessage(message);
        const payloadId = this.canvasPayloadId(message.id);
        const updated = this.updateDraftReadyBlock(message.content, patch, existingFiles, payloadId);
        if (!updated) throw new NotFoundException("Canvas marker not found");
        const updatedAt = new Date().toISOString();
        await this.store.canvasPayloads.updateOne(
            { messageId: message.id },
            {
                $set: { id: payloadId, sessionId, messageId: message.id, files: updated.files, updatedAt },
                $setOnInsert: { createdAt: message.createdAt || updatedAt },
            },
            { upsert: true },
        );

        await this.store.messages.updateOne(
            { id: message.id, sessionId },
            { $set: { content: updated.content, "metadata.canvasPayloadId": payloadId } }
        );
        await this.store.sessions.updateOne(
            { id: sessionId, lawyerId },
            { $set: { updatedAt } }
        );
        await this.indexCanvasMessage({ ...message, content: updated.content });
        await this.touchCaseForSession(sessionId, updatedAt);
        return { id: message.id };
    }

    async updateCanvasMessageInternal(
        sessionIdOrThreadId: string,
        patch: { messageId?: string; intent?: string; draft?: string; vfsFiles?: Record<string, string> }
    ) {
        let session = await this.store.sessions.findOne({ id: sessionIdOrThreadId });
        if (!session) {
            session = await this.store.sessions.findOne({ threadId: sessionIdOrThreadId });
        }
        if (!session) throw new NotFoundException("Session not found");

        const sessionId = session.id;

        const baseFilter: Record<string, any> = {
            sessionId,
            role: "assistant",
            content: { $regex: "__DRAFT_READY__" }
        };
        const message = patch.messageId
            ? await this.store.messages.findOne({ ...baseFilter, id: patch.messageId })
            : await this.store.messages.find(baseFilter).sort({ createdAt: -1 }).limit(1).next();
        if (!message) throw new NotFoundException("Canvas message not found");

        const existingFiles = await this.getCanvasFilesForMessage(message);
        const payloadId = this.canvasPayloadId(message.id);
        const updated = this.updateDraftReadyBlock(message.content, patch, existingFiles, payloadId);
        if (!updated) throw new NotFoundException("Canvas marker not found");
        const updatedAt = new Date().toISOString();
        await this.store.canvasPayloads.updateOne(
            { messageId: message.id },
            {
                $set: { id: payloadId, sessionId, messageId: message.id, files: updated.files, updatedAt },
                $setOnInsert: { createdAt: message.createdAt || updatedAt },
            },
            { upsert: true },
        );

        await this.store.messages.updateOne(
            { id: message.id, sessionId },
            { $set: { content: updated.content, "metadata.canvasPayloadId": payloadId } }
        );
        await this.store.sessions.updateOne(
            { id: sessionId },
            { $set: { updatedAt } }
        );
        await this.indexCanvasMessage({ ...message, content: updated.content });
        await this.touchCaseForSession(sessionId, updatedAt);
        return { id: message.id };
    }

    // --- User Preferences (Long Term Memory) ---

    async getUserPreferences(lawyerId: string) {
        return this.store.userPreferences.findOne({ lawyerId });
    }

    async updateUserPreferences(lawyerId: string, preferences: string) {
        const now = new Date().toISOString();
        await this.store.userPreferences.updateOne(
            { lawyerId },
            { $set: { preferences, lastUpdated: now }, $setOnInsert: { id: this.createId("pref") } },
            { upsert: true }
        );
    }
}
