export interface CanvasArtifact {
  id: string;
  title: string;
  summary?: string;
  kind: string;
  content: string;
  status?: "pending" | "streaming" | "complete";
  progressLabel?: string;
}

export interface CanvasArtifactsPayload {
  intent?: string;
  artifacts: CanvasArtifact[];
}

export interface TranslationCanvasDocument {
  id: string;
  title: string;
  docId?: string;
  sourcePath: string;
  draftPath: string;
  segmentsPath?: string;
  draftSegmentsPath?: string;
  translationEditsPath?: string;
  layoutPath?: string;
}

export interface TranslationManifestPayload {
  version?: number;
  intent?: string;
  documents: TranslationCanvasDocument[];
}

export interface TranslationArtifactMetadata {
  title?: string;
  summary?: string;
}

export function preferredTranslationCanvasIndex(
  canvases: Array<{ translationDocId?: string }>,
  requestedArtifactId?: string | null,
): number {
  if (!requestedArtifactId) return 0;
  const index = canvases.findIndex((canvas) => canvas.translationDocId === requestedArtifactId);
  return index >= 0 ? index : 0;
}

export function parseTranslationManifest(raw: string | null | undefined): TranslationManifestPayload | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    const documents = Array.isArray(parsed?.documents)
      ? parsed.documents
          .map((doc: any, index: number) => ({
            id: String(doc?.id || doc?.docId || `translation_${index + 1}`).trim(),
            title: String(doc?.title || doc?.filename || "").trim(),
            docId: typeof doc?.docId === "string" ? doc.docId.trim() : undefined,
            sourcePath: String(doc?.sourcePath || "").trim(),
            draftPath: String(doc?.draftPath || "").trim(),
            segmentsPath: typeof doc?.segmentsPath === "string" ? doc.segmentsPath.trim() : undefined,
            draftSegmentsPath: typeof doc?.draftSegmentsPath === "string" ? doc.draftSegmentsPath.trim() : undefined,
            translationEditsPath: typeof doc?.translationEditsPath === "string" ? doc.translationEditsPath.trim() : undefined,
            layoutPath: typeof doc?.layoutPath === "string" ? doc.layoutPath.trim() : undefined,
          }))
          .filter((doc: TranslationCanvasDocument) => doc.id && doc.sourcePath && doc.draftPath)
      : [];
    if (documents.length === 0) return null;
    return {
      version: typeof parsed?.version === "number" ? parsed.version : undefined,
      intent: typeof parsed?.intent === "string" ? parsed.intent : undefined,
      documents,
    };
  } catch {
    return null;
  }
}

function compactArtifactTitle(value: unknown, maxChars = 72): string | undefined {
  const text = typeof value === "string" ? value.replaceAll("\r", " ").replaceAll("\n", " ").trim() : "";
  if (!text) return undefined;
  return text.length <= maxChars ? text : `${text.slice(0, maxChars - 1).trim()}…`;
}

function contentTitleFromTranslationVfs(vfsFiles: Record<string, string>): string | undefined {
  try {
    const segments = JSON.parse(vfsFiles["segments.json"] || "[]");
    if (Array.isArray(segments)) {
      const candidates = [
        ...segments.filter(segment => segment?.type === "heading"),
        ...segments,
      ];
      for (const segment of candidates) {
        const title = compactArtifactTitle(segment?.source || segment?.target);
        if (title) return title;
      }
    }
  } catch {
    // Legacy Canvas messages may only contain a Markdown draft.
  }
  const firstContentLine = String(vfsFiles["draft.txt"] || vfsFiles["source.txt"] || "")
    .split("\n")
    .map(line => line.trim())
    .find(Boolean);
  return compactArtifactTitle(firstContentLine);
}

export function getTranslationArtifactMetadata(
  vfsFiles: Record<string, string> | null | undefined,
  documentId?: string,
): TranslationArtifactMetadata {
  const files = vfsFiles ?? {};
  try {
    const report = JSON.parse(files["translation_report.json"] || "{}");
    const documents = Array.isArray(report?.documents) ? report.documents : [];
    const document = documentId
      ? documents.find((item: any) => String(item?.id || "") === documentId)
      : documents[0];
    const contentAwareTitle = compactArtifactTitle(document?.displayTitle)
      || (!documentId || documents.length === 1 ? compactArtifactTitle(report?.title) : undefined);
    const title = contentAwareTitle
      || contentTitleFromTranslationVfs(files)
      || compactArtifactTitle(document?.title);
    const summary = compactArtifactTitle(report?.summary, 240);
    return { title, summary };
  } catch {
    return { title: contentTitleFromTranslationVfs(files) };
  }
}

export function buildTranslationDocumentVfs(
  vfsFiles: Record<string, string> | null | undefined,
  document: TranslationCanvasDocument,
): Record<string, string> {
  const files = vfsFiles ?? {};
  const draft = files[document.draftPath] ?? "";
  const source = files[document.sourcePath] ?? "";
  const draftSegments = document.draftSegmentsPath ? files[document.draftSegmentsPath] : undefined;
  const segments = document.segmentsPath ? files[document.segmentsPath] : undefined;
  const edits = document.translationEditsPath ? files[document.translationEditsPath] : undefined;
  const layout = document.layoutPath ? files[document.layoutPath] : undefined;
  return {
    ...files,
    "draft.txt": draft,
    "source.txt": source,
    ...(draftSegments ? { "draft_segments.json": draftSegments } : {}),
    ...(segments ? { "segments.json": segments } : {}),
    ...(edits ? { "translation_edits.json": edits } : {}),
    ...(layout ? { "translation_layout.json": layout } : {}),
    "translation_active_doc.json": JSON.stringify(document),
  };
}

function getArtifactSearchText(artifact: CanvasArtifact): string {
  return `${artifact.id} ${artifact.kind} ${artifact.title}`.toLowerCase();
}

export function isOaComplianceArtifact(artifact: CanvasArtifact): boolean {
  const searchText = getArtifactSearchText(artifact);
  return (
    searchText.includes("strategy_memo") ||
    searchText.includes("quality_memo") ||
    searchText.includes("compliance") ||
    searchText.includes("self-check") ||
    artifact.title.includes("一致性") ||
    artifact.title.includes("形式合规") ||
    artifact.title.includes("自查")
  );
}

export function getOaComplianceArtifact(artifacts: CanvasArtifact[]): CanvasArtifact | null {
  return artifacts.find(isOaComplianceArtifact) ?? null;
}

export function getVisibleCanvasArtifacts(
  artifacts: CanvasArtifact[],
  intent: string | null | undefined,
): CanvasArtifact[] {
  if (!isOaDraftingIntent(intent)) return artifacts;
  return artifacts.filter((artifact) => {
    if (isOaComplianceArtifact(artifact)) return false;
    if (artifact.kind === "oa_claims" && !artifact.content.trim()) return false;
    return true;
  });
}

export function extractOaComplianceArtifactFromVfs(
  vfsFiles: Record<string, string> | null | undefined,
  intent?: string | null,
): CanvasArtifact | null {
  const parsed = parseCanvasArtifacts(vfsFiles?.["canvas_artifacts.json"]);
  if (!parsed || !isOaDraftingIntent(parsed.intent ?? intent)) return null;
  return getOaComplianceArtifact(parsed.artifacts);
}

export function summarizeOaComplianceArtifact(
  artifact: CanvasArtifact | null | undefined,
  maxChars = 160,
): string {
  if (!artifact) return "";
  const source = artifact.content || artifact.progressLabel || "";
  const normalized = source
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/^#{1,6}\s*/gm, "")
    .replace(/^- \[[ xX]\]\s*/gm, "")
    .replace(/^\s*[-*+]\s*/gm, "")
    .replace(/\s+/g, " ")
    .trim();
  if (/\b(orchestrator|draft_oa_reply|geminiFileRefs|strategyInstruction)\b|Stage\s*[0-9]/i.test(normalized)) {
    return "已完成附件/文本读取、策略确认、法律推理提取和原文证据核对；正式提交前仍建议复核申请信息、权利要求编号和修改依据。";
  }
  if (!normalized) return artifact.progressLabel || "";
  const chars = Array.from(normalized);
  return chars.length > maxChars ? `${chars.slice(0, maxChars).join("")}...` : normalized;
}

export interface OaDualDocs {
  opinionResponse: string;
  claimsAmendment: string;
}

const OA_OPINION_KIND_TOKENS = [
  "oa_opinion",
  "opinion_response",
  "opinion",
  "response",
  "argument",
  "statement",
];

const OA_CLAIMS_KIND_TOKENS = [
  "oa_claims",
  "claims_amendment",
  "claim_amendment",
  "amended_claims",
  "claims",
  "amendment",
];

const OA_OPINION_TITLE_TOKENS = [
  "意见陈述",
  "意见书",
  "陈述书",
  "答复意见",
  "审查意见答复",
  "response",
  "opinion",
];

const OA_CLAIMS_TITLE_TOKENS = [
  "权利要求修改",
  "权利要求书修改",
  "修改稿",
  "修正稿",
  "claim amendment",
  "claims amendment",
  "amended claims",
];

function hasToken(value: string, tokens: string[]): boolean {
  const normalized = value.trim().toLowerCase();
  if (!normalized) return false;
  return tokens.some((token) => normalized.includes(token));
}

function isOpinionByKind(kind: string): boolean {
  return hasToken(kind, OA_OPINION_KIND_TOKENS);
}

function isClaimsByKind(kind: string): boolean {
  return hasToken(kind, OA_CLAIMS_KIND_TOKENS);
}

function isOpinionByTitle(title: string): boolean {
  return hasToken(title, OA_OPINION_TITLE_TOKENS);
}

function isClaimsByTitle(title: string): boolean {
  return hasToken(title, OA_CLAIMS_TITLE_TOKENS);
}

export function isOaDraftingIntent(intent: string | null | undefined): boolean {
  const normalized = String(intent || "").trim().toLowerCase();
  if (normalized === "oa_drafting" || normalized === "oa") return true;
  if (normalized.includes("office action") || normalized.includes("审查意见")) return true;
  return /(^|[\s:_-])oa([\s:_-]|$)/.test(normalized);
}

export function parseCanvasArtifacts(raw: string | null | undefined): CanvasArtifactsPayload | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    const artifacts = Array.isArray(parsed?.artifacts)
      ? parsed.artifacts
          .map((artifact: any, index: number) => ({
            id: String(artifact?.id || `artifact_${index + 1}`),
            title: String(artifact?.title || `文档 ${index + 1}`).trim(),
            summary: typeof artifact?.summary === "string" ? artifact.summary.trim() : undefined,
            kind: String(artifact?.kind || "document").trim(),
            content: String(artifact?.content || "").trim(),
            status: normalizeArtifactStatus(artifact?.status),
            progressLabel: typeof artifact?.progressLabel === "string" ? artifact.progressLabel.trim() : undefined,
          }))
          .filter((artifact: CanvasArtifact) => artifact.title && (artifact.content || artifact.status === "pending" || artifact.status === "streaming"))
      : [];
    if (artifacts.length === 0) return null;
    return { intent: typeof parsed?.intent === "string" ? parsed.intent : undefined, artifacts };
  } catch {
    return null;
  }
}

function normalizeArtifactStatus(value: unknown): CanvasArtifact["status"] | undefined {
  return value === "pending" || value === "streaming" || value === "complete" ? value : undefined;
}

export function mapOaArtifactsToDualDocs(artifacts: CanvasArtifact[]): OaDualDocs {
  let opinionResponse = "";
  let claimsAmendment = "";
  const usedIndexes = new Set<number>();

  for (let i = 0; i < artifacts.length; i++) {
    const artifact = artifacts[i]!;
    if (!opinionResponse && isOpinionByKind(artifact.kind)) {
      opinionResponse = artifact.content;
      usedIndexes.add(i);
      continue;
    }
    if (!claimsAmendment && isClaimsByKind(artifact.kind)) {
      claimsAmendment = artifact.content;
      usedIndexes.add(i);
    }
  }

  for (let i = 0; i < artifacts.length; i++) {
    if (usedIndexes.has(i)) continue;
    const artifact = artifacts[i]!;
    if (!opinionResponse && isOpinionByTitle(artifact.title)) {
      opinionResponse = artifact.content;
      usedIndexes.add(i);
      continue;
    }
    if (!claimsAmendment && isClaimsByTitle(artifact.title)) {
      claimsAmendment = artifact.content;
      usedIndexes.add(i);
    }
  }

  return { opinionResponse, claimsAmendment };
}

export function resolveOaDualDocsFromVfs(vfsFiles: Record<string, string> | null | undefined): OaDualDocs {
  const files = vfsFiles ?? {};
  const hasExplicitOpinion = Object.prototype.hasOwnProperty.call(files, "opinion_response.txt");
  const hasExplicitClaims = Object.prototype.hasOwnProperty.call(files, "claims_amendment.txt");
  const explicitOpinion = files["opinion_response.txt"] ?? "";
  const explicitClaims = files["claims_amendment.txt"] ?? "";
  const parsedArtifacts = parseCanvasArtifacts(files["canvas_artifacts.json"]);
  const mapped = mapOaArtifactsToDualDocs(parsedArtifacts?.artifacts ?? []);
  return {
    opinionResponse: hasExplicitOpinion ? explicitOpinion : mapped.opinionResponse,
    claimsAmendment: hasExplicitClaims ? explicitClaims : mapped.claimsAmendment,
  };
}

export function selectCanvasDraftFromVfs(
  vfsFiles: Record<string, string> | null | undefined,
  intent: string | null | undefined,
  fallbackDraft = "",
): string {
  const files = vfsFiles ?? {};
  const draftTxt = files["draft.txt"] ?? "";
  const parsedArtifacts = parseCanvasArtifacts(files["canvas_artifacts.json"]);
  const firstArtifactContent = parsedArtifacts?.artifacts[0]?.content ?? "";
  const oaDocs = resolveOaDualDocsFromVfs(files);

  if (isOaDraftingIntent(intent)) {
    // Strict OA mode: no fallback to generic draft/fallbackDraft.
    return oaDocs.opinionResponse || oaDocs.claimsAmendment || "";
  }

  return draftTxt || firstArtifactContent || oaDocs.opinionResponse || oaDocs.claimsAmendment || fallbackDraft;
}

export type DraftReadyMessageLike = {
  id: string;
  role: "user" | "assistant";
  text: string;
  canvasContent?: unknown;
};

export function findLastUnboundDraftReadyMessageId(messages: DraftReadyMessageLike[]): string | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i]!;
    if (msg.role === "assistant" && msg.text === "__DRAFT_READY__" && !msg.canvasContent) {
      return msg.id;
    }
  }
  return null;
}
