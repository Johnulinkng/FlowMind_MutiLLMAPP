"use client";

import { cloneElement, isValidElement, useState, useEffect, useRef, useMemo, type ReactNode } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { preprocessMarkdownMath } from "@/lib/format";
import rehypeRaw from "rehype-raw";
import rehypeSanitize, { defaultSchema } from "rehype-sanitize";
import { MarkdownCodeBlock } from "./markdown-code";
import { getVisibleCanvasArtifacts, isOaDraftingIntent, parseCanvasArtifacts, resolveOaDualDocsFromVfs } from "@/lib/canvas-artifacts";
import { cleanTranslationText, normalizeSpacing, normalizeTranslationSegmentText, prepareTranslationCheckpointForCanvas } from "@/lib/translation-text";
import { useStreamingLayout } from "@/lib/canvas-layout/useStreamingLayout";
import { computePairedSegmentHeight } from "@/lib/canvas-layout/translation-alignment";
import { derivePageBreaksFromSegments, parsePageBreakAnnotatedText, stripPageBreakMarkers, type ParsedPageBreak } from "@/lib/page-breaks";
import { isSameCanvasParagraph, type CanvasParagraphContext, type PendingCanvasParagraphRevision } from "@/lib/canvas-revision";
import { BookOpen, Check, ChevronDown, ChevronUp, Download, EyeOff, FileText, Loader2, Pencil, Sparkles, Star, X } from "lucide-react";
import { usePaneScrollSync } from "@/hooks/usePaneScrollSync";
import { updateTerminologyTerms, useTerminologyStore } from "@/lib/terminology-store";
import type { TranslationLayoutDocument } from "@flowmind/contracts";
import TiptapEditor from "../editor/TiptapEditor";
import { TranslationLayoutView } from "./translation-layout-view";
import editorStyles from "../editor/editor.module.css";
import layoutStyles from "./artifacts-panel.module.css";

const riskSanitizeSchema = {
    ...defaultSchema,
    tagNames: [...(defaultSchema.tagNames || []), "mark", "center"],
    attributes: {
        ...(defaultSchema.attributes || {}),
        mark: [
            ...((defaultSchema.attributes?.mark as any[]) || []),
            ["risk", /^(safe|warn|danger)$/],
        ],
    },
} as unknown as Parameters<typeof rehypeSanitize>[0];

const generalSanitizeSchema = {
    ...defaultSchema,
    tagNames: [...(defaultSchema.tagNames || []), "mark", "span", "font", "center"],
    attributes: {
        ...(defaultSchema.attributes || {}),
        center: [...(defaultSchema.attributes?.center || []), "style"],
        p: [...(defaultSchema.attributes?.p || []), "align", "style"],
        div: [...(defaultSchema.attributes?.div || []), "align", "style"],
        h1: [...(defaultSchema.attributes?.h1 || []), "align", "style"],
        h2: [...(defaultSchema.attributes?.h2 || []), "align", "style"],
        h3: [...(defaultSchema.attributes?.h3 || []), "align", "style"],
        h4: [...(defaultSchema.attributes?.h4 || []), "align", "style"],
        h5: [...(defaultSchema.attributes?.h5 || []), "align", "style"],
        h6: [...(defaultSchema.attributes?.h6 || []), "align", "style"],
        span: [...(defaultSchema.attributes?.span || []), "style", "class", "className", "title"],
        mark: [
            ...((defaultSchema.attributes?.mark as any[]) || []),
            ["risk", /^(safe|warn|danger)$/],
        ],
    },
} as unknown as Parameters<typeof rehypeSanitize>[0];

// Inline splitParagraphs to break potential circular bundle chain (avoids TDZ errors)
function splitParagraphsSafe(text: string): string[] {
    const result: string[] = [];
    let inFence = false;
    let fenceMark = "";
    let buffer: string[] = [];
    for (const line of text.split("\n")) {
        const fenceMatch = line.match(/^(`{3,}|~{3,})/);
        if (!inFence && fenceMatch) {
            inFence = true;
            fenceMark = fenceMatch[1] || "";
            buffer.push(line);
        } else if (inFence && line.startsWith(fenceMark)) {
            inFence = false;
            buffer.push(line);
            const chunk = buffer.join("\n").trim();
            if (chunk) result.push(chunk);
            buffer = [];
            fenceMark = "";
        } else if (inFence) {
            buffer.push(line);
        } else if (line.trim() === "") {
            const chunk = buffer.join("\n").trim();
            if (chunk) result.push(chunk);
            buffer = [];
        } else {
            buffer.push(line);
        }
    }
    if (buffer.length > 0) {
        const chunk = buffer.join("\n").trim();
        if (chunk) result.push(chunk);
    }
    return result;
}

function AsyncMarkdown({ content, remarkPlugins, rehypePlugins, components }: any) {
    const [renderedHtml, setRenderedHtml] = useState<ReactNode | null>(null);

    useEffect(() => {
        let isMounted = true;
        
        async function processMarkdown() {
            // Wait for 1 tick so React can flush other renders (like streaming text arriving)
            await new Promise(r => setTimeout(r, 0));
            if (!isMounted) return;

            const lines = content.split("\n");
            let inCodeBlock = false;
            let inTable = false;
            let currentBlock = "";
            let finalContent = "";

            // Yield control to the browser periodically to avoid main thread blocking
            let lastYield = performance.now();

            for (let i = 0; i < lines.length; i++) {
                const line = lines[i];
                const trimmed = line.trim();

                // State machine for code blocks
                if (trimmed.startsWith("```")) {
                    if (!inTable) {
                        inCodeBlock = !inCodeBlock;
                    }
                }

                // State machine for tables (robust against boundary empty lines as requested by user)
                if (!inCodeBlock) {
                    if (trimmed.startsWith("|") && trimmed.includes("|", 1)) {
                        inTable = true;
                    } else if (inTable && trimmed === "") {
                        // User feedback: "遇到连续空行才算退出 table 状态"
                        inTable = false;
                    }
                }

                currentBlock += line + "\n";

                // Only yield if we are at a safe boundary (not inside a code block, not inside a table)
                if (!inCodeBlock && !inTable) {
                    finalContent += currentBlock;
                    currentBlock = "";

                    // If we've spent more than 8ms processing, yield back to main thread
                    if (performance.now() - lastYield > 8) {
                        await new Promise(r => setTimeout(r, 0));
                        lastYield = performance.now();
                        if (!isMounted) return;
                    }
                }
            }

            // Append whatever is left over (e.g. if the markdown ended while inside a code block)
            if (currentBlock) {
                finalContent += currentBlock;
            }

            if (isMounted) {
                setRenderedHtml(
                    <ReactMarkdown
                        remarkPlugins={remarkPlugins}
                        rehypePlugins={rehypePlugins}
                        components={components}
                    >
                        {finalContent}
                    </ReactMarkdown>
                );
            }
        }

        processMarkdown();

        return () => {
            isMounted = false;
        };
    }, [content, remarkPlugins, rehypePlugins, components]);

    return renderedHtml || <div className="markdown-loading-skeleton" />;
}

function TranslationPanePending({
    side,
    sourceReady,
    active,
}: {
    side: "source" | "target";
    sourceReady?: boolean;
    active: boolean;
}) {
    const isSource = side === "source";
    const title = !active
        ? (isSource ? "尚未载入原文" : "尚未生成译文")
        : isSource
            ? "正在读取并整理原文"
            : sourceReady
                ? "原文已就绪，正在启动逐段翻译"
                : "等待原文解析完成";
    const detail = isSource
        ? "正在识别标题、正文与段落结构；页眉、页脚、页码和无关角标会在结构化提取时过滤。"
        : "译文会按原始段落 ID 逐段生成，完成后自动执行输入输出段落对账。";
    return (
        <div className={layoutStyles.translationPending} role="status" aria-live="polite">
            <div className={layoutStyles.translationPendingHead}>
                <span className={active ? layoutStyles.translationPendingPulse : layoutStyles.translationPendingDot} />
                <div>
                    <strong>{title}</strong>
                    <span>{detail}</span>
                </div>
            </div>
            <div className={layoutStyles.translationPendingPage} aria-hidden="true">
                {[88, 96, 72, 91, 64].map((width, index) => (
                    <span key={`${side}-${width}-${index}`} style={{ width: `${width}%`, animationDelay: `${index * 90}ms` }} />
                ))}
            </div>
        </div>
    );
}

type SourceSegment = {
    id: string;
    order: number;
    type: "heading" | "paragraph" | "list_item" | "table_row";
    source?: string;
    pageNumber?: number | null;
    headingLevel?: number;
    listKind?: "ordered" | "unordered" | "chinese_ordered";
    tableRowIndex?: number;
};
type DraftSegment = {
    id: string;
    order: number;
    target: string;
    batchId: string;
    userOverridden?: boolean;
    changes?: Array<{ type: string; before: string; after: string; reason: string }>;
    reviewIssues?: Array<{ type: string; severity: string; message: string; conflictSegments: string[] }>;
    status?: string;
};
type DraftSegments = Record<string, DraftSegment>;

function normalizeSourceSegmentType(value: unknown): SourceSegment["type"] {
    return value === "heading" || value === "paragraph" || value === "list_item" || value === "table_row"
        ? value
        : "paragraph";
}

function parseSourceSegmentsFromVfs(raw: string | null | undefined): SourceSegment[] {
    if (!raw) return [];
    try {
        const parsed = JSON.parse(raw);
        if (!Array.isArray(parsed)) return [];
        return parsed
            .map((item, index): SourceSegment | null => {
                if (!item || typeof item !== "object") return null;
                const record = item as Record<string, unknown>;
                const id = typeof record.id === "string" && record.id.trim() ? record.id : `seg_${String(index + 1).padStart(4, "0")}`;
                const order = typeof record.order === "number" && Number.isFinite(record.order) ? record.order : index;
                const source = typeof record.source === "string" ? record.source : "";
                const pageNumber = typeof record.pageNumber === "number" && Number.isFinite(record.pageNumber) ? record.pageNumber : null;
                const headingLevel = typeof record.headingLevel === "number" && Number.isFinite(record.headingLevel) ? record.headingLevel : undefined;
                const listKind = record.listKind === "ordered" || record.listKind === "unordered" || record.listKind === "chinese_ordered" ? record.listKind : undefined;
                const tableRowIndex = typeof record.tableRowIndex === "number" && Number.isFinite(record.tableRowIndex) ? record.tableRowIndex : undefined;
                return {
                    id,
                    order,
                    type: normalizeSourceSegmentType(record.type),
                    source,
                    pageNumber,
                    headingLevel,
                    listKind,
                    tableRowIndex,
                };
            })
            .filter((segment): segment is SourceSegment => Boolean(segment));
    } catch {
        return [];
    }
}

function parseDraftSegmentsFromVfs(raw: string | null | undefined, sourceSegments: SourceSegment[]): DraftSegments | undefined {
    if (!raw) return undefined;
    try {
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
        const sourceOrder = new Map(sourceSegments.map((segment) => [segment.id, segment.order]));
        const result: DraftSegments = {};
        Object.entries(parsed as Record<string, any>).forEach(([id, value], index) => {
            if (id === "__qaStatus") {
                result[id] = value;
                return;
            }
            if (typeof value === "string") {
                result[id] = {
                    id,
                    order: sourceOrder.get(id) ?? index,
                    target: value,
                    batchId: "vfs",
                };
                return;
            }
            if (!value || typeof value !== "object") return;
            const record = value as Record<string, any>;
            const target = typeof record.target === "string" ? record.target : "";
            if (!target && !("target" in record)) return;
            result[id] = {
                id: typeof record.id === "string" && record.id ? record.id : id,
                order: typeof record.order === "number" && Number.isFinite(record.order) ? record.order : (sourceOrder.get(id) ?? index),
                target,
                batchId: typeof record.batchId === "string" && record.batchId ? record.batchId : "vfs",
                userOverridden: !!record.userOverridden,
                changes: Array.isArray(record.changes) ? record.changes : undefined,
                reviewIssues: Array.isArray(record.reviewIssues) ? record.reviewIssues : undefined,
                status: typeof record.status === "string" ? record.status : undefined,
            };
        });
        return Object.keys(result).length > 0 ? result : undefined;
    } catch {
        return undefined;
    }
}

function hasDraftSegmentsValue(value: DraftSegments | undefined): value is DraftSegments {
    return Boolean(value && Object.keys(value).length > 0);
}

type TranslationDraftPatch = {
    draft: string;
    draftSegments?: DraftSegments;
    vfsFiles?: Record<string, string>;
};

interface ArtifactsPanelProps {
    caseId?: string | null;
    documentKey?: string | null;
    requestedArtifactId?: string | null;
    draft: string;
    sources: string;
    /** Source document text — populated for translation so left pane shows original */
    sourceDocText?: string;
    isGenerating: boolean;
    /** Sync height from chat column so canvas matches chat area height */
    syncHeight?: number;
    /** Intent signal from backend — "translation" triggers dual-pane view */
    canvasIntent?: string | null;
    /** Structured source segments emitted by backend segmented translation pipeline */
    segments?: SourceSegment[];
    /** Structured translated segments emitted by backend segmented translation pipeline */
    draftSegments?: DraftSegments;
    /** Translation progress for segmented pipeline */
    translationProgress?: { done: number; total: number; percent: number } | null;
    /** Close handler — allows user to dismiss the canvas */
    onClose?: () => void;
    /** All VFS files — used for OA dual-document tabs (opinion_response.txt / claims_amendment.txt) */
    vfsFiles?: Record<string, string>;
    /** Selects a paragraph as context for the right-side AI composer. */
    onDiscuss?: (context: CanvasParagraphContext) => void;
    /** Only this paragraph shows a busy state during an AI revision request. */
    paragraphRevisionPending?: CanvasParagraphContext | null;
    paragraphRevision?: PendingCanvasParagraphRevision | null;
    onDismissParagraphRevision?: () => void;
    saveStatus?: "idle" | "saving" | "saved" | "error";
    onCanvasDraftChange?: (patch: TranslationDraftPatch) => void | boolean | Promise<void | boolean>;
    onTranslationDraftChange?: (patch: TranslationDraftPatch) => void | boolean | Promise<void | boolean>;
    onSelectTranslationDoc?: (docId: string) => void;
}

type ParagraphBlock = { kind: "paragraph"; paragraphIndex: number; text: string };
type PageBreakBlock = { kind: "page_break"; pageNumber: number | null; position: number };
type RenderBlock = ParagraphBlock | PageBreakBlock;
type LanguageCode = "zh" | "en" | "ja" | "ko";
type LanguageTermMap = Partial<Record<LanguageCode, string>>;
type TermEntry = { id?: string; _id?: string; zh?: string; en?: string; ja?: string; ko?: string; terms?: LanguageTermMap; domain?: string; source?: string };
type EditDiff = { before: string; after: string };
type PatentOfficeExportFormat = "USPTO" | "EPO" | "JPO" | "KIPO";
type ExportFileFormat = "docx" | "pdf";
const PATENT_OFFICE_EXPORT_OPTIONS: { value: PatentOfficeExportFormat; label: string }[] = [
    { value: "USPTO", label: "USPTO" },
    { value: "EPO", label: "EPO" },
    { value: "JPO", label: "JPO" },
    { value: "KIPO", label: "KIPO" },
];
type TermCandidate = {
    id: string;
    terms: LanguageTermMap;
    sourceLanguage: LanguageCode;
    targetLanguage: LanguageCode;
    sourceTerm: string;
    targetTerm: string;
    zh?: string;
    en?: string;
    ja?: string;
    ko?: string;
    previousTarget?: string;
    previousEn?: string;
    domain?: string;
    confidence?: number;
    note?: string;
    status: "suggested" | "saved" | "skipped";
};
type ParagraphTermSuggestion = {
    paragraphIndex: number;
    sourceParagraph: string;
    originalTarget: string;
    revisedTarget: string;
    diffs: EditDiff[];
    candidates: TermCandidate[];
    loading: boolean;
    error?: string;
};

function countReadableChars(text: string): number {
    if (!text) return 0;
    const withoutImages = text.replace(/!\[.*?\]\(.*?\)/g, "");
    const withoutLinks = withoutImages.replace(/\[([^\]]+)\]\(.*?\)/g, "$1");
    const withoutCodeFences = withoutLinks.replace(/```[\s\S]*?```/g, " ");
    const withoutTags = withoutCodeFences.replace(/<[^>]+>/g, " ");
    const cleanText = withoutTags.replace(/[#>*_`~\[\]()[\]{}|\\]/g, "");
    
    // Count CJK characters (each counts as 1 word)
    const cjkMatches = cleanText.match(/[\u3400-\u9fff\u3040-\u30ff\uac00-\ud7af]/g);
    const cjkCount = cjkMatches ? cjkMatches.length : 0;
    
    // Count Latin/Western words (consecutive letters/numbers count as 1 word)
    const latinMatches = cleanText.match(/[a-zA-Z0-9]+/g);
    const latinCount = latinMatches ? latinMatches.length : 0;
    
    return cjkCount + latinCount;
}

function MeasuredVirtualRow({
    top,
    width,
    onHeight,
    children,
}: {
    top: number;
    width: string;
    onHeight: (height: number) => void;
    children: ReactNode;
}) {
    const rowRef = useRef<HTMLDivElement>(null);
    useEffect(() => {
        const element = rowRef.current;
        if (!element) return;
        const publish = () => onHeight(Math.max(72, Math.ceil(element.getBoundingClientRect().height)));
        publish();
        const observer = new ResizeObserver(publish);
        observer.observe(element);
        return () => observer.disconnect();
    }, [onHeight]);
    return (
        <div ref={rowRef} style={{ position: "absolute", top, left: 0, width }}>
            {children}
        </div>
    );
}

function VirtualizedTranslationCanvas({
    count,
    mode,
    renderSource,
    renderTarget,
}: {
    count: number;
    mode: "compare" | "source" | "target";
    renderSource: (index: number) => ReactNode;
    renderTarget: (index: number) => ReactNode;
}) {
    const viewportRef = useRef<HTMLDivElement>(null);
    const heightsRef = useRef(new Map<number, number>());
    const [layoutVersion, setLayoutVersion] = useState(0);
    const [viewport, setViewport] = useState({ top: 0, height: 720 });
    const estimatedHeight = 150;
    const offsets = useMemo(() => {
        const next = new Array<number>(count + 1);
        next[0] = 0;
        for (let index = 0; index < count; index += 1) {
            next[index + 1] = next[index]! + (heightsRef.current.get(index) || estimatedHeight);
        }
        return next;
    }, [count, layoutVersion]);
    const overscan = 900;
    let start = 0;
    while (start < count && offsets[start + 1]! < viewport.top - overscan) start += 1;
    let end = start;
    while (end < count && offsets[end]! < viewport.top + viewport.height + overscan) end += 1;
    const indices = Array.from({ length: Math.max(0, end - start) }, (_, offset) => start + offset);

    useEffect(() => {
        const element = viewportRef.current;
        if (!element) return;
        const update = () => setViewport({ top: element.scrollTop, height: element.clientHeight || 720 });
        update();
        const observer = new ResizeObserver(update);
        observer.observe(element);
        return () => observer.disconnect();
    }, []);

    return (
        <div
            ref={viewportRef}
            onScroll={(event) => setViewport({
                top: event.currentTarget.scrollTop,
                height: event.currentTarget.clientHeight || 720,
            })}
            style={{ flex: 1, minHeight: 0, overflowY: "auto", overflowX: "hidden" }}
            data-virtualized-segments={count}
        >
            <div
                className="translation-pane-heading"
                style={{
                    position: "sticky",
                    top: 0,
                    zIndex: 4,
                    display: "grid",
                    gridTemplateColumns: mode === "compare" ? "minmax(0, 1fr) minmax(0, 1fr)" : "minmax(0, 1fr)",
                    background: "var(--paper)",
                }}
            >
                {mode !== "target" && <span style={{ textAlign: "center" }}>原文 Source</span>}
                {mode !== "source" && <span style={{ textAlign: "center" }}>译文 Translation</span>}
            </div>
            <div style={{ position: "relative", height: offsets[count] || 0 }}>
                {indices.map(index => (
                    <MeasuredVirtualRow
                        key={index}
                        top={offsets[index] || 0}
                        width="100%"
                        onHeight={(height) => {
                            if (heightsRef.current.get(index) === height) return;
                            heightsRef.current.set(index, height);
                            setLayoutVersion(version => version + 1);
                        }}
                    >
                        <div style={{
                            display: "grid",
                            gridTemplateColumns: mode === "compare" ? "minmax(0, 1fr) minmax(0, 1fr)" : "minmax(0, 1fr)",
                            alignItems: "stretch",
                        }}>
                            {mode !== "target" && <div style={{ minWidth: 0, borderRight: mode === "compare" ? "1px solid var(--paper-border)" : undefined }}>{renderSource(index)}</div>}
                            {mode !== "source" && <div style={{ minWidth: 0 }}>{renderTarget(index)}</div>}
                        </div>
                    </MeasuredVirtualRow>
                ))}
            </div>
        </div>
    );
}

export function ArtifactsPanel({ caseId, documentKey, requestedArtifactId, draft, sources, sourceDocText, isGenerating, syncHeight, canvasIntent, segments, draftSegments, translationProgress, onClose, vfsFiles, onDiscuss, paragraphRevisionPending, paragraphRevision, onDismissParagraphRevision, saveStatus = "idle", onCanvasDraftChange, onTranslationDraftChange, onSelectTranslationDoc }: ArtifactsPanelProps) {
    const MAX_TRANSLATION_EDIT_HEIGHT = 320;
    const [activeTab, setActiveTab] = useState<"document" | "sources">("document");
    const [translationViewMode, setTranslationViewMode] = useState<"layout" | "compare" | "source" | "target">("compare");
    const [copied, setCopied] = useState(false);
    const [isExpanded, setIsExpanded] = useState(false);
    const previewRef = useRef<HTMLDivElement>(null);

    // Canvas freeze fix: defer heavy content rendering by 2 animation frames
    // so the browser can complete the initial layout/paint before committing
    // the large DOM tree. Shows a shimmer skeleton in the meantime.
    const [isContentReady, setIsContentReady] = useState(false);
    useEffect(() => {
        setIsContentReady(false);
        const id1 = requestAnimationFrame(() => {
            const id2 = requestAnimationFrame(() => {
                setIsContentReady(true);
            });
            return () => cancelAnimationFrame(id2);
        });
        return () => cancelAnimationFrame(id1);
    }, []);

    // OA dual-tab state — for switching between opinion_response.txt and claims_amendment.txt
    const [oaActiveDoc, setOaActiveDoc] = useState<"opinion" | "claims">("opinion");
    const [activeArtifactId, setActiveArtifactId] = useState<string | null>(null);
    // Paragraph click action bar state
    const [activeParaIdx, setActiveParaIdx] = useState<number | null>(null);
    const [starredParaKeys, setStarredParaKeys] = useState<Set<string>>(new Set());
    const [editingOaParagraph, setEditingOaParagraph] = useState<{ documentId: string; paragraphIndex: number } | null>(null);
    const [editingOaParagraphText, setEditingOaParagraphText] = useState("");
    const [isApplyingRevision, setIsApplyingRevision] = useState(false);
    // Ref to the source-text pane (left) and translation pane (right) for bidirectional scroll
    const sourcePaneRef = useRef<HTMLDivElement>(null);
    const transPaneRef = useRef<HTMLDivElement>(null);

    // Translation dual-pane state — chunked by paragraphs
    const [translatedParas, setTranslatedParas] = useState<string[]>([]);
    const [translatedBreaks, setTranslatedBreaks] = useState<ParsedPageBreak[]>([]);
    
    // Separate active states for bidirectional proportional highlight
    const [activeSourceIndex, setActiveSourceIndex] = useState<number | null>(null);
    const [activeTransIndex, setActiveTransIndex] = useState<number | null>(null);
    const [srcToTransMap, setSrcToTransMap] = useState<number[]>([]);
    const [transToSrcMap, setTransToSrcMap] = useState<number[]>([]);
    const { handleScroll, alignPeerToIndex } = usePaneScrollSync(sourcePaneRef, transPaneRef, srcToTransMap, transToSrcMap);
    // Which paragraph is currently being edited in textarea
    const [editingParagraph, setEditingParagraph] = useState<number | null>(null);
    const [editingParagraphText, setEditingParagraphText] = useState<string>("");
    const [editStartSnapshots, setEditStartSnapshots] = useState<Record<number, string>>({});
    const [translationOverrides, setTranslationOverrides] = useState<Record<number, string>>({});
    const [termSuggestions, setTermSuggestions] = useState<Record<number, ParagraphTermSuggestion>>({});
    const termExtractionSeqRef = useRef(0);
    const latestTermExtractionRef = useRef<Record<number, number>>({});
    const skippedTermKeysRef = useRef<Record<number, Set<string>>>({});
    const [openSuggestionIndex, setOpenSuggestionIndex] = useState<number | null>(null);
    const [savedTermParaIndices, setSavedTermParaIndices] = useState<Set<number>>(new Set());
    const [bulkSavingTerms, setBulkSavingTerms] = useState(false);
    const [terminologyAutoSave, setTerminologyAutoSave] = useState(false);
    const [terminologySaveError, setTerminologySaveError] = useState<string | null>(null);
    const [savingTermCandidateIds, setSavingTermCandidateIds] = useState<Set<string>>(new Set());
    const savingTermCandidateIdsRef = useRef<Set<string>>(new Set());
    const autoSavingTermParagraphsRef = useRef<Set<number>>(new Set());
    const failedAutoSaveBatchesRef = useRef<Set<string>>(new Set());

    // Click-outside to close term suggestion popover
    useEffect(() => {
        if (openSuggestionIndex === null) return;
        const handler = (e: MouseEvent) => {
            const target = e.target as HTMLElement;
            if (target.closest(".term-suggestion-wrap")) return;
            setOpenSuggestionIndex(null);
        };
        document.addEventListener("mousedown", handler, true);
        return () => document.removeEventListener("mousedown", handler, true);
    }, [openSuggestionIndex]);

    // Track which paragraphs have been edited to highlight them
    const [editedParaIndices, setEditedParaIndices] = useState<Set<number>>(new Set());
    const isInitialLoadCompletedRef = useRef(false);
    const lastLoadedEditsRef = useRef<string>("");
    const lastLoadedCaseIdRef = useRef<string | null | undefined>(null);
    const lastLoadedIntentRef = useRef<string | null | undefined>(null);

    // Latest state tracking refs to prevent stale closure issues in async callbacks
    const translationOverridesRef = useRef(translationOverrides);
    const termSuggestionsRef = useRef(termSuggestions);
    const savedTermParaIndicesRef = useRef(savedTermParaIndices);
    const editedParaIndicesRef = useRef(editedParaIndices);
    const translatedParasRef = useRef(translatedParas);

    useEffect(() => { translationOverridesRef.current = translationOverrides; }, [translationOverrides]);
    useEffect(() => { termSuggestionsRef.current = termSuggestions; }, [termSuggestions]);
    useEffect(() => { savedTermParaIndicesRef.current = savedTermParaIndices; }, [savedTermParaIndices]);
    useEffect(() => { editedParaIndicesRef.current = editedParaIndices; }, [editedParaIndices]);
    useEffect(() => { translatedParasRef.current = translatedParas; }, [translatedParas]);

    // Login-time preload and the terminology page share this snapshot, so a
    // translation canvas never starts with a misleading zero count.
    const { terms: terminologyTerms, status: terminologyStatus, refresh: refreshTerminology } = useTerminologyStore();
    const terminologyCount = terminologyTerms.length;

    function candidateIdentity(candidate: Pick<TermCandidate, "sourceLanguage" | "targetLanguage" | "sourceTerm" | "targetTerm">): string {
        return candidate.sourceLanguage + ":" + normalizeTermText(candidate.sourceTerm) + "\u0000" +
            candidate.targetLanguage + ":" + normalizeTermText(candidate.targetTerm);
    }



    // Export dropdown state
    const [exportFormatMenuOpen, setExportFormatMenuOpen] = useState(false);


    // Text-selection floating menu state
    // Detect translation or audit intent
    const isTranslation = canvasIntent === "translation" || canvasIntent?.includes("translat") || canvasIntent?.includes("audit") || canvasIntent?.includes("review") || canvasIntent?.includes("审核");
    useEffect(() => {
        if (isTranslation) setActiveTab("document");
    }, [isTranslation]);
    const parsedCanvasArtifacts = useMemo(() => parseCanvasArtifacts(vfsFiles?.["canvas_artifacts.json"]), [vfsFiles]);
    // Detect OA drafting intent from either the stream marker or the artifact payload.
    const isOaDrafting = isOaDraftingIntent(canvasIntent) || isOaDraftingIntent(parsedCanvasArtifacts?.intent);
    const canvasArtifacts = useMemo(
        () => getVisibleCanvasArtifacts(parsedCanvasArtifacts?.artifacts ?? [], isOaDrafting ? "oa_drafting" : parsedCanvasArtifacts?.intent),
        [isOaDrafting, parsedCanvasArtifacts],
    );
    const hasCanvasArtifacts = !isTranslation && !isOaDrafting && canvasArtifacts.length > 0;
    const activeArtifact = useMemo(() => {
        if (canvasArtifacts.length === 0) return null;
        return canvasArtifacts.find((artifact) => artifact.id === activeArtifactId) ?? canvasArtifacts[0]!;
    }, [canvasArtifacts, activeArtifactId]);
    const translationActiveDocTitle = useMemo(() => {
        const raw = vfsFiles?.["translation_active_doc.json"];
        if (!raw) return "";
        try {
            const parsed = JSON.parse(raw);
            return typeof parsed?.title === "string" ? parsed.title.trim() : "";
        } catch {
            return "";
        }
    }, [vfsFiles]);
    const translationManifest = useMemo(() => {
        if (!isTranslation) return null;
        try {
            return JSON.parse(vfsFiles?.["translation_manifest.json"] || "null");
        } catch { return null; }
    }, [isTranslation, vfsFiles]);
    const canvasDisplayName = useMemo(() => {
        const clip = (value: string) => {
            const clean = value.replace(/\s+/g, " ").trim();
            const chars = Array.from(clean);
            return chars.length > 36 ? `${chars.slice(0, 36).join("")}...` : clean;
        };
        if (isTranslation) return translationActiveDocTitle ? `翻译工作区 · ${clip(translationActiveDocTitle)}` : "翻译工作区";
        if (activeArtifact?.title) {
            if (isOaDrafting && canvasArtifacts.length > 1) return `OA 答复 · ${clip(activeArtifact.title)}`;
            if (canvasArtifacts.length > 1) return `${clip(activeArtifact.title)} 等 ${canvasArtifacts.length} 份`;
            return clip(activeArtifact.title);
        }
        if (isOaDrafting) return "OA 答复工作台";
        if (hasCanvasArtifacts) return "结构化文档";
        return "文档与草稿";
    }, [activeArtifact?.title, canvasArtifacts.length, hasCanvasArtifacts, isOaDrafting, isTranslation, translationActiveDocTitle]);
    const oaDocs = useMemo(() => resolveOaDualDocsFromVfs(vfsFiles), [vfsFiles]);
    const opinionDoc = oaDocs.opinionResponse;
    const claimsDoc = oaDocs.claimsAmendment;
    const currentOaDoc = oaActiveDoc === "opinion" ? opinionDoc : claimsDoc;
    const editableDocumentKey = activeArtifact?.id
        ? `${documentKey || caseId || "local"}:${activeArtifact.id}`
        : `${documentKey || caseId || "local"}:${canvasIntent || "document"}:${oaActiveDoc}`;
    useEffect(() => {
        setEditingOaParagraph(null);
        setEditingOaParagraphText("");
    }, [editableDocumentKey]);
    useEffect(() => {
        if (oaActiveDoc === "claims" && !claimsDoc) setOaActiveDoc("opinion");
    }, [claimsDoc, oaActiveDoc]);
    useEffect(() => {
        setActiveParaIdx(null);
    }, [oaActiveDoc, currentOaDoc]);
    useEffect(() => {
        if (canvasArtifacts.length === 0) {
            setActiveArtifactId(null);
            return;
        }
        if (!activeArtifactId || !canvasArtifacts.some((artifact) => artifact.id === activeArtifactId)) {
            setActiveArtifactId(canvasArtifacts[0]!.id);
        }
    }, [canvasArtifacts, activeArtifactId]);
    useEffect(() => {
        if (!requestedArtifactId) return;
        if (canvasArtifacts.some((artifact) => artifact.id === requestedArtifactId)) {
            setActiveArtifactId(requestedArtifactId);
            return;
        }
        const normalized = requestedArtifactId.toLowerCase();
        if (normalized.includes("claim")) setOaActiveDoc("claims");
        if (normalized.includes("opinion")) setOaActiveDoc("opinion");
    }, [canvasArtifacts, requestedArtifactId]);
    const vfsSourceSegments = useMemo(() => parseSourceSegmentsFromVfs(vfsFiles?.["segments.json"]), [vfsFiles]);
    const translationLayout = useMemo<TranslationLayoutDocument | null>(() => {
        try {
            const parsed = JSON.parse(vfsFiles?.["translation_layout.json"] || "null");
            if (parsed?.version !== 1 || !parsed?.docId || !Array.isArray(parsed?.pages) || parsed.pages.length === 0) return null;
            return parsed as TranslationLayoutDocument;
        } catch {
            return null;
        }
    }, [vfsFiles]);
    const effectiveSegments = useMemo(() => {
        if (segments && segments.length > 0) return segments;
        return vfsSourceSegments;
    }, [segments, vfsSourceSegments]);
    const rawOrderedSegments = useMemo(() => {
        if (!effectiveSegments || effectiveSegments.length === 0) return [];
        return [...effectiveSegments].sort((a, b) => a.order - b.order);
    }, [effectiveSegments]);
    const vfsDraftSegments = useMemo(() => parseDraftSegmentsFromVfs(vfsFiles?.["draft_segments.json"], rawOrderedSegments), [vfsFiles, rawOrderedSegments]);

    const rawEffectiveDraftSegments = useMemo(() => {
        if (vfsDraftSegments && (vfsDraftSegments as any).__qaStatus) {
            return vfsDraftSegments;
        }
        if (hasDraftSegmentsValue(draftSegments)) return draftSegments;
        return vfsDraftSegments;
    }, [draftSegments, vfsDraftSegments]);
    const normalizedTranslationCheckpoint = useMemo(
        () => prepareTranslationCheckpointForCanvas(rawOrderedSegments, rawEffectiveDraftSegments),
        [rawEffectiveDraftSegments, rawOrderedSegments],
    );
    const orderedSegments = normalizedTranslationCheckpoint.sourceSegments;
    const effectiveDraftSegments = normalizedTranslationCheckpoint.draftSegments as DraftSegments | undefined;
    const layoutSegmentIndexById = useMemo(
        () => Object.fromEntries(orderedSegments.map((segment, index) => [segment.id, index])),
        [orderedSegments],
    );
    const canRenderTranslationLayout = Boolean(translationLayout?.docId && orderedSegments.length > 0);
    const autoSelectedLayoutRef = useRef("");
    useEffect(() => {
        const layoutKey = translationLayout ? `${translationLayout.docId}:${translationLayout.pages.length}` : "";
        if (canRenderTranslationLayout && layoutKey && autoSelectedLayoutRef.current !== layoutKey) {
            autoSelectedLayoutRef.current = layoutKey;
            setTranslationViewMode("layout");
        } else if (!canRenderTranslationLayout && translationViewMode === "layout") {
            setTranslationViewMode("compare");
        }
    }, [canRenderTranslationLayout, translationLayout, translationViewMode]);
    const qaStats = useMemo(() => {
        let autoFixes = 0;
        let reviewIssues = 0;
        let status = "none";

        if (effectiveDraftSegments) {
            const qaStatus = (effectiveDraftSegments as any).__qaStatus;
            if (qaStatus && typeof qaStatus === "object") {
                status = qaStatus.status || "none";
            }

            Object.keys(effectiveDraftSegments).forEach((key) => {
                if (key === "__qaStatus") return;
                const seg = effectiveDraftSegments[key];
                if (seg) {
                    if (Array.isArray(seg.changes)) {
                        autoFixes += seg.changes.length;
                    }
                    if (Array.isArray(seg.reviewIssues)) {
                        reviewIssues += seg.reviewIssues.length;
                    }
                }
            });

            if (status === "none" && (autoFixes > 0 || reviewIssues > 0)) {
                status = "complete";
            }
        }

        return { autoFixes, reviewIssues, status };
    }, [effectiveDraftSegments]);
    const segmentedMode = isTranslation && orderedSegments.length > 0;

    // Translation pane data:
    //   LEFT  pane = sourceDocText  (original document text, fetched from API gateway → VFS source.txt)
    //   RIGHT pane = draft          (translation output written by LLM to draft.txt — should be pure target language)
    // No fallback parsing — each column has a single source of truth.

    function sameStringArray(a: string[], b: string[]): boolean {
        if (a === b) return true;
        if (a.length !== b.length) return false;
        for (let i = 0; i < a.length; i++) {
            if (a[i] !== b[i]) return false;
        }
        return true;
    }

    function autoSizeTranslationTextarea(textarea: HTMLTextAreaElement | null) {
        if (!textarea) return;
        textarea.style.height = "auto";
        const nextHeight = Math.min(textarea.scrollHeight, MAX_TRANSLATION_EDIT_HEIGHT);
        textarea.style.height = `${nextHeight}px`;
        textarea.style.overflowY = textarea.scrollHeight > MAX_TRANSLATION_EDIT_HEIGHT ? "auto" : "hidden";
    }

    const parsedDraft = useMemo(() => {
        if (isTranslation && segmentedMode) {
            return { paragraphs: [], breaks: [] };
        }
        const cleanedDraft = cleanTranslationText(draft);
        return parsePageBreakAnnotatedText(cleanedDraft);
    }, [draft, isTranslation, segmentedMode]);

    // Sync editable translation text state while preserving user paragraph edits.
    useEffect(() => {
        if (!isTranslation) return;
        if (editingParagraph !== null) return; // Pause sync while editing

        if (!segmentedMode) {
            const translated = parsedDraft.paragraphs.map((para) => stripPageBreakMarkers(para));
            setTranslatedParas((prev) => sameStringArray(prev, translated) ? prev : translated);
            setTranslatedBreaks(parsedDraft.breaks);
            return;
        }

        const baseParagraphs = orderedSegments.map((seg) => stripPageBreakMarkers(normalizeTranslationSegmentText(effectiveDraftSegments?.[seg.id]?.target ?? "", seg.type)));
        const translated = baseParagraphs.map((para, idx) => translationOverrides[idx] ?? para);

        setTranslatedParas((prev) => sameStringArray(prev, translated) ? prev : translated);
        setTranslatedBreaks([]);
    }, [effectiveDraftSegments, isTranslation, editingParagraph, segmentedMode, orderedSegments, parsedDraft, translationOverrides]);

    // Split source doc into paragraphs (by blank line or heading boundary)
    const sourceParagraphs = useMemo((): string[] => {
        if (segmentedMode) {
            return orderedSegments.map((s) => normalizeTranslationSegmentText(s.source ?? "", s.type));
        }
        if (!sourceDocText) return [];
        const normalized = normalizeSpacing(sourceDocText);
        return parsePageBreakAnnotatedText(normalized).paragraphs;
    }, [sourceDocText, segmentedMode, orderedSegments]);

    const sourceBreaks = useMemo((): ParsedPageBreak[] => {
        if (segmentedMode) return derivePageBreaksFromSegments(orderedSegments);
        if (!sourceDocText) return [];
        const normalized = normalizeSpacing(sourceDocText);
        return parsePageBreakAnnotatedText(normalized).breaks;
    }, [sourceDocText, segmentedMode, orderedSegments]);

    const displayParagraphs = useMemo((): string[] => {
        if (isTranslation) {
            return translatedParas.map((p) => stripPageBreakMarkers(p));
        }
        return parsedDraft.paragraphs.map((p) => stripPageBreakMarkers(p));
    }, [isTranslation, translatedParas, parsedDraft]);

    const displayBreaks = useMemo((): ParsedPageBreak[] => {
        if (segmentedMode) return derivePageBreaksFromSegments(orderedSegments);
        if (isTranslation) return translatedBreaks;
        return parsedDraft.breaks;
    }, [isTranslation, segmentedMode, translatedBreaks, parsedDraft, orderedSegments]);

    const sourceFullMarkdown = useMemo(() => {
        return normalizeSpacing(sourceDocText || sourceParagraphs.join("\n\n"));
    }, [sourceDocText, sourceParagraphs]);

    const translationFullMarkdown = useMemo(() => {
        return cleanTranslationText(draft || displayParagraphs.join("\n\n"));
    }, [draft, displayParagraphs]);

    const renderSourceAsFullMarkdown = isTranslation && !segmentedMode && sourceParagraphs.length === 0 && hasStructuralMarkdown(sourceFullMarkdown);
    const renderTargetAsFullMarkdown = isTranslation && !segmentedMode && displayParagraphs.length === 0 && editingParagraph === null && hasStructuralMarkdown(translationFullMarkdown);
    const useVirtualizedTranslation = segmentedMode && orderedSegments.length >= 200;

    useEffect(() => {
        const activeDoc = readActiveTranslationDoc();
        const editsPath = activeDoc?.translationEditsPath || "translation_edits.json";
        const rawEdits = vfsFiles?.[editsPath] || vfsFiles?.["translation_edits.json"];

        const isContextUnchanged = caseId === lastLoadedCaseIdRef.current && canvasIntent === lastLoadedIntentRef.current;
        const isEditsUnchanged = rawEdits ? (rawEdits === lastLoadedEditsRef.current) : (lastLoadedEditsRef.current === "{}");

        if (isContextUnchanged && isEditsUnchanged) {
            return;
        }

        lastLoadedCaseIdRef.current = caseId;
        lastLoadedIntentRef.current = canvasIntent;

        let loadedOverrides: Record<number, string> = {};
        let loadedSuggestions: Record<number, ParagraphTermSuggestion> = {};
        let loadedSavedIndices = new Set<number>();
        let loadedEditedIndices = new Set<number>();

        if (rawEdits) {
            try {
                const parsed = JSON.parse(rawEdits);
                if (parsed.translationOverrides) {
                    Object.entries(parsed.translationOverrides).forEach(([k, v]) => {
                        loadedOverrides[Number(k)] = String(v);
                    });
                }
                if (parsed.termSuggestions) {
                    Object.entries(parsed.termSuggestions).forEach(([k, v]) => {
                        loadedSuggestions[Number(k)] = v as ParagraphTermSuggestion;
                    });
                }
                if (Array.isArray(parsed.savedTermParaIndices)) {
                    loadedSavedIndices = new Set(parsed.savedTermParaIndices.map(Number));
                }
                if (Array.isArray(parsed.editedParaIndices)) {
                    loadedEditedIndices = new Set(parsed.editedParaIndices.map(Number));
                }
            } catch (e) {
                console.error(`Failed to parse ${editsPath} from VFS`, e);
            }
        }

        setTranslationOverrides(loadedOverrides);
        setEditStartSnapshots({});
        setTermSuggestions(loadedSuggestions);
        latestTermExtractionRef.current = {};
        setOpenSuggestionIndex(null);
        setSavedTermParaIndices(loadedSavedIndices);
        setEditedParaIndices(loadedEditedIndices);
        
        lastLoadedEditsRef.current = rawEdits || "{}";
        
        isInitialLoadCompletedRef.current = true;
    }, [caseId, sourceDocText, canvasIntent, vfsFiles, segmentedMode, orderedSegments, effectiveDraftSegments, parsedDraft]);

    async function saveCurrentStateToVfs(
        customOverrides?: Record<number, string>,
        customSuggestions?: Record<number, ParagraphTermSuggestion>,
        customSavedIndices?: Set<number>,
        customEditedIndices?: Set<number>,
        customParas?: string[]
    ): Promise<boolean> {
        if (!onTranslationDraftChange) return false;

        const overrides = customOverrides ?? translationOverridesRef.current;
        const suggestions = customSuggestions ?? termSuggestionsRef.current;
        const savedIndices = customSavedIndices ?? savedTermParaIndicesRef.current;
        const editedIndices = customEditedIndices ?? editedParaIndicesRef.current;
        const paras = customParas ?? translatedParasRef.current;

        const nextDraft = paras.join("\n\n");
        let nextDraftSegments = effectiveDraftSegments;
        if (segmentedMode) {
            const nextSegs = { ...(effectiveDraftSegments ?? {}) };
            orderedSegments.forEach((seg, i) => {
                if (seg.id && paras[i] !== undefined) {
                    const isEdited = Array.isArray(editedIndices) ? editedIndices.includes(i) : editedIndices.has(i);
                    nextSegs[seg.id] = {
                        ...(nextSegs[seg.id] ?? { id: seg.id, order: seg.order, target: "", batchId: "manual-edit" }),
                        target: paras[i],
                        ...(isEdited ? { userOverridden: true } : {}),
                    };
                }
            });
            nextDraftSegments = nextSegs;
        }

        const editsData = {
            translationOverrides: overrides,
            termSuggestions: suggestions,
            savedTermParaIndices: Array.from(savedIndices),
            editedParaIndices: Array.from(editedIndices),
        };

        const activeDoc = readActiveTranslationDoc();
        const editsPath = activeDoc?.translationEditsPath || "translation_edits.json";
        const serializedEdits = JSON.stringify(editsData, null, 2);

        // Update tracking ref so load effect knows they are saved
        lastLoadedEditsRef.current = serializedEdits;

        const nextVfsFiles: Record<string, string> = {
            ...(vfsFiles ?? {}),
            "draft.txt": nextDraft,
            "translation_edits.json": serializedEdits,
            ...(nextDraftSegments ? { "draft_segments.json": JSON.stringify(nextDraftSegments, null, 2) } : {}),
            ...(activeDoc?.draftPath ? { [activeDoc.draftPath]: nextDraft } : {}),
            ...(activeDoc?.draftSegmentsPath && nextDraftSegments ? { [activeDoc.draftSegmentsPath]: JSON.stringify(nextDraftSegments, null, 2) } : {}),
        };
        nextVfsFiles[editsPath] = serializedEdits;

        const saved = await onTranslationDraftChange({
            draft: nextDraft,
            draftSegments: nextDraftSegments,
            vfsFiles: nextVfsFiles,
        });
        return saved !== false;
    }

    const LANGUAGE_ORDER: LanguageCode[] = ["zh", "en", "ja", "ko"];

    function detectTextLanguage(text: string): LanguageCode {
        const sample = String(text || "");
        const japaneseKana = (sample.match(/[\u3040-\u30ff]/g) ?? []).length;
        const korean = (sample.match(/[\uac00-\ud7af]/g) ?? []).length;
        const han = (sample.match(/[\u3400-\u9fff]/g) ?? []).length;
        const latin = (sample.match(/[A-Za-z]/g) ?? []).length;
        if (korean > 0 && korean >= japaneseKana && korean >= han * 0.35) return "ko";
        if (japaneseKana > 0 && japaneseKana >= korean) return "ja";
        if (han >= latin) return "zh";
        return "en";
    }

    const sourceLanguage = useMemo(() => {
        const sample = sourceParagraphs.join("\n").slice(0, 8000);
        return detectTextLanguage(sample);
    }, [sourceParagraphs]);

    const targetLanguage = useMemo(() => {
        const sample = displayParagraphs.join("\n").slice(0, 8000);
        const detected = detectTextLanguage(sample);
        return detected === sourceLanguage ? (sourceLanguage === "zh" ? "en" : "zh") : detected;
    }, [displayParagraphs, sourceLanguage]);

    function termsForEntry(term: TermEntry | TermCandidate): LanguageTermMap {
        return {
            zh: String(term.terms?.zh ?? term.zh ?? "").trim(),
            en: String(term.terms?.en ?? term.en ?? "").trim(),
            ja: String(term.terms?.ja ?? term.ja ?? "").trim(),
            ko: String(term.terms?.ko ?? term.ko ?? "").trim(),
        };
    }

    function termValue(term: TermEntry | TermCandidate, language: LanguageCode): string {
        return String(termsForEntry(term)[language] || "").trim();
    }

    function termForSide(term: TermEntry, side: "source" | "target"): string {
        return side === "source" ? termValue(term, sourceLanguage) : termValue(term, targetLanguage);
    }

    function termTooltip(term: TermEntry): string {
        const pairs = LANGUAGE_ORDER
            .map(lang => {
                const value = termValue(term, lang);
                return value ? `${lang.toUpperCase()}: ${value}` : "";
            })
            .filter(Boolean)
            .join(" / ");
        const meta = [term.domain, term.source].filter(Boolean).join(" / ");
        return `${pairs}${meta ? ` (${meta})` : ""}`;
    }

    function isLatinTerm(text: string): boolean {
        return /[A-Za-z0-9]/.test(text);
    }

    function isLatinWordChar(ch: string): boolean {
        return /[A-Za-z0-9]/.test(ch);
    }

    function hasWordBoundary(text: string, index: number, length: number): boolean {
        const before = index > 0 ? text[index - 1] : "";
        const after = index + length < text.length ? text[index + length] : "";
        return (!before || !isLatinWordChar(before)) && (!after || !isLatinWordChar(after));
    }

    function findTerminologyIndex(text: string, termText: string, cursor: number): number {
        const latin = isLatinTerm(termText);
        const haystack = latin ? text.toLowerCase() : text;
        const needle = latin ? termText.toLowerCase() : termText;
        let from = cursor;
        while (from < text.length) {
            const index = haystack.indexOf(needle, from);
            if (index < 0) return -1;
            if (!latin || hasWordBoundary(text, index, termText.length)) return index;
            from = index + 1;
        }
        return -1;
    }

    function renderTextWithTerminology(text: string, side: "source" | "target", sourceContext = ""): ReactNode {
        const entries = terminologyTerms
            .map((term) => ({ term, text: termForSide(term, side), sourceText: termForSide(term, "source") }))
            .filter((entry) => entry.text && entry.text.trim().length > 0)
            .filter((entry) => {
                if (side !== "target" || !sourceContext.trim()) return true;
                return findTerminologyIndex(sourceContext, entry.sourceText, 0) >= 0;
            })
            .sort((a, b) => b.text.length - a.text.length);
        if (entries.length === 0) return text;

        const parts: ReactNode[] = [];
        let cursor = 0;
        while (cursor < text.length) {
            let best: { term: TermEntry; text: string; index: number } | null = null;
            for (const entry of entries) {
                const index = findTerminologyIndex(text, entry.text, cursor);
                if (index < 0) continue;
                if (!best || index < best.index || (index === best.index && entry.text.length > best.text.length)) {
                    best = { term: entry.term, text: text.slice(index, index + entry.text.length), index };
                }
            }

            if (!best) {
                parts.push(text.slice(cursor));
                break;
            }
            if (best.index > cursor) parts.push(text.slice(cursor, best.index));
            parts.push(
                <span key={`${best.index}-${best.text}`} className="term-underline" title={termTooltip(best.term)}>
                    {best.text}
                </span>
            );
            cursor = best.index + best.text.length;
        }
        return parts;
    }

    function enhanceTerminologyChildren(children: ReactNode, side: "source" | "target", sourceContext = ""): ReactNode {
        if (typeof children === "string") return renderTextWithTerminology(children, side, sourceContext);
        if (Array.isArray(children)) {
            return children.map((child, index) => (
                <span key={index}>{enhanceTerminologyChildren(child, side, sourceContext)}</span>
            ));
        }
        if (isValidElement(children)) {
            return cloneElement(children as React.ReactElement<any>, {}, enhanceTerminologyChildren((children.props as any)?.children, side, sourceContext));
        }
        return children;
    }

    function renderTerminologyMarkdown(content: string, side: "source" | "target", sourceContext = "") {
        const cleanContent = (content || "").replace(/\\n/g, "\n");
        return (
            <ReactMarkdown
                remarkPlugins={[remarkGfm]}
                rehypePlugins={[rehypeRaw, [rehypeSanitize, generalSanitizeSchema]]}
                components={{
                    p: ({ children }) => <p>{enhanceTerminologyChildren(children, side, sourceContext)}</p>,
                    li: ({ children }) => <li>{enhanceTerminologyChildren(children, side, sourceContext)}</li>,
                    span: ({ node, children, ...props }: any) => <span {...props}>{enhanceTerminologyChildren(children, side, sourceContext)}</span>,
                    strong: ({ children }) => <strong>{enhanceTerminologyChildren(children, side, sourceContext)}</strong>,
                    em: ({ children }) => <em>{enhanceTerminologyChildren(children, side, sourceContext)}</em>,
                    td: ({ children }) => <td>{enhanceTerminologyChildren(children, side, sourceContext)}</td>,
                    th: ({ children }) => <th>{enhanceTerminologyChildren(children, side, sourceContext)}</th>,
                    code: MarkdownCodeBlock,
                }}
            >
                {preprocessMarkdownMath(cleanContent)}
            </ReactMarkdown>
        );
    }

    function tokenizeDiffText(text: string): string[] {
        return text.match(/[\u3400-\u9fff]|[A-Za-z0-9]+(?:[-'][A-Za-z0-9]+)?|[^\s]/g) ?? [];
    }

    function isMeaningfulDiffText(text: string): boolean {
        return /[\u3400-\u9fffA-Za-z0-9]/.test(text);
    }

    function buildWordDiffs(beforeText: string, afterText: string): EditDiff[] {
        const before = tokenizeDiffText(beforeText);
        const after = tokenizeDiffText(afterText);
        if (before.length === 0 || after.length === 0) return [];

        const dp = Array.from({ length: before.length + 1 }, () => Array(after.length + 1).fill(0) as number[]);
        for (let i = before.length - 1; i >= 0; i--) {
            for (let j = after.length - 1; j >= 0; j--) {
                dp[i]![j] = before[i] === after[j]
                    ? (dp[i + 1]![j + 1] ?? 0) + 1
                    : Math.max(dp[i + 1]![j] ?? 0, dp[i]![j + 1] ?? 0);
            }
        }

        const diffs: EditDiff[] = [];
        let i = 0;
        let j = 0;
        let oldChunk: string[] = [];
        let newChunk: string[] = [];
        const flush = () => {
            const oldText = oldChunk.join(" ").replace(/\s+([,.;:!?，。；：！？、])/g, "$1").trim();
            const newText = newChunk.join(" ").replace(/\s+([,.;:!?，。；：！？、])/g, "$1").trim();
            oldChunk = [];
            newChunk = [];
            if (!oldText || !newText || oldText === newText) return;
            if (!isMeaningfulDiffText(oldText) || !isMeaningfulDiffText(newText)) return;
            if (oldText.length > 160 || newText.length > 160) return;
            diffs.push({ before: oldText, after: newText });
        };

        while (i < before.length && j < after.length) {
            if (before[i] === after[j]) {
                flush();
                i++;
                j++;
            } else if ((dp[i + 1]![j] ?? 0) >= (dp[i]![j + 1] ?? 0)) {
                oldChunk.push(before[i]!);
                i++;
            } else {
                newChunk.push(after[j]!);
                j++;
            }
        }
        while (i < before.length) oldChunk.push(before[i++]!);
        while (j < after.length) newChunk.push(after[j++]!);
        flush();
        return diffs.slice(0, 8);
    }

    function renderParagraphWithDiffs(text: string, diffs: EditDiff[]): ReactNode {
        if (!diffs || diffs.length === 0) return renderTerminologyMarkdown(text, "target");
        const searchEntries = diffs
            .map(d => {
                const foundIdx = text.toLowerCase().indexOf(d.after.toLowerCase());
                return { ...d, foundIdx };
            })
            .filter(d => d.foundIdx >= 0)
            .sort((a, b) => a.foundIdx - b.foundIdx);
        if (searchEntries.length === 0) return renderTerminologyMarkdown(text, "target");
        
        let parts = "";
        let cursor = 0;
        for (let i = 0; i < searchEntries.length; i++) {
            const entry = searchEntries[i]!;
            if (entry.foundIdx < cursor) continue;
            parts += text.slice(cursor, entry.foundIdx);
            parts += `<span class="diff-inserted" title="原译: ${entry.before.replace(/"/g, "&quot;")}">`;
            parts += entry.after;
            parts += `</span>`;
            cursor = entry.foundIdx + entry.after.length;
        }
        if (cursor < text.length) parts += text.slice(cursor);
        return renderTerminologyMarkdown(parts, "target");
    }

    function hasStructuralMarkdown(text: string): boolean {
        const value = String(text || "");
        return (
            value.includes("```") ||
            value.includes("~~~") ||
            /<\/?[A-Za-z][^>]*>/.test(value) ||
            /\n\s*:?-{3,}:?\s*(?:\||$)/.test(value) ||
            /\|[^\n]*\n\s*:?-{3,}:?\s*\|?/.test(value)
        );
    }

    function mergeTerminologyTerms(current: TermEntry[], incoming: TermEntry[]): TermEntry[] {
        const identity = (term: TermEntry) => LANGUAGE_ORDER.map(lang => `${lang}:${termValue(term, lang)}`).filter(part => !part.endsWith(":")).join("\u0000");
        const seen = new Set(current.map(identity).filter(Boolean));
        const next = [...current];
        for (const term of incoming) {
            const key = identity(term);
            if (seen.has(key)) continue;
            seen.add(key);
            next.push(term);
        }
        return next;
    }

    function normalizeTermText(value: string): string {
        return String(value || "").trim().replace(/\s+/g, " ").toLowerCase();
    }

    function isReusableChineseTerm(value: string): boolean {
        const text = String(value || "").trim();
        if (!/[\u3400-\u9fff]/.test(text)) return false;
        if (text.length === 0 || text.length > 16) return false;
        return !/[。！？!?；;\n\r]/.test(text);
    }

    function looksEnglishTerm(value: string): boolean {
        const text = String(value || "").trim();
        if (!/[A-Za-z]/.test(text) || text.length > 120) return false;
        const words = text.toLowerCase().match(/[a-z]+/g) ?? [];
        if (words.length === 0) return false;
        const functionWords = new Set([
            "a", "an", "and", "are", "as", "at", "be", "by", "for", "from", "if", "in", "into", "is", "of", "on",
            "or", "per", "than", "that", "the", "then", "to", "was", "were", "when", "where", "which", "with",
            "according", "based", "following", "pursuant", "said", "such",
        ]);
        return words.some((word) => !functionWords.has(word));
    }

    function isReusableTermForLanguage(value: string, language: LanguageCode): boolean {
        const text = String(value || "").trim();
        if (!text || text.length > 120 || /[。！？!?；;\n\r]/.test(text)) return false;
        if (language === "zh") return isReusableChineseTerm(text);
        if (language === "en") return looksEnglishTerm(text);
        if (language === "ja") return /[\u3040-\u30ff\u3400-\u9fff]/.test(text) && text.length <= 60;
        if (language === "ko") return /[\uac00-\ud7af]/.test(text) && text.length <= 80;
        return false;
    }

    function buildCandidate(sourceTerm: string, targetTerm: string, previousTarget: string, confidence: number, note: string): Omit<TermCandidate, "id" | "status"> {
        const terms: LanguageTermMap = {
            [sourceLanguage]: sourceTerm,
            [targetLanguage]: targetTerm,
        };
        return {
            terms,
            sourceLanguage,
            targetLanguage,
            sourceTerm,
            targetTerm,
            ...(terms.zh ? { zh: terms.zh } : {}),
            ...(terms.en ? { en: terms.en } : {}),
            ...(terms.ja ? { ja: terms.ja } : {}),
            ...(terms.ko ? { ko: terms.ko } : {}),
            previousTarget,
            ...(targetLanguage === "en" ? { previousEn: previousTarget } : {}),
            confidence,
            note,
        };
    }

    function splitParallelTermParts(value: string): string[] {
        return String(value || "")
            .split(/[,\uFF0C、/|()（）\[\]【】]+/g)
            .map((part) => part.trim())
            .filter(Boolean);
    }

    function inferSourceTermFromParallelParts(sourceParagraph: string, originalTarget: string, before: string): string | null {
        const sourceParts = splitParallelTermParts(sourceParagraph);
        const targetParts = splitParallelTermParts(originalTarget);
        if (sourceParts.length < 2 || sourceParts.length !== targetParts.length) return null;

        const beforeNorm = normalizeTermText(before);
        const targetIndex = targetParts.findIndex((part) => normalizeTermText(part) === beforeNorm);
        if (targetIndex < 0) return null;

        const sourceTerm = sourceParts[targetIndex] ?? "";
        return isReusableTermForLanguage(sourceTerm, sourceLanguage) ? sourceTerm : null;
    }

    function buildAnchoredTermCandidates(
        sourceParagraph: string,
        originalTarget: string,
        diffs: EditDiff[],
    ): Omit<TermCandidate, "id" | "status">[] {
        const seen = new Set<string>();
        const candidates: Omit<TermCandidate, "id" | "status">[] = [];

        for (const diff of diffs) {
            const before = diff.before.trim();
            const after = diff.after.trim();
            if (!before || !after || before === after || !isReusableTermForLanguage(after, targetLanguage)) continue;

            const existingTerm = terminologyTerms.find((term) => {
                const sourceTerm = termForSide(term, "source").trim();
                const targetTerm = termForSide(term, "target").trim();
                return sourceTerm &&
                    targetTerm &&
                    normalizeTermText(targetTerm) === normalizeTermText(before) &&
                    sourceParagraph.includes(sourceTerm);
            });
            const inferredSourceTerm = existingTerm
                ? termForSide(existingTerm, "source").trim()
                : inferSourceTermFromParallelParts(sourceParagraph, originalTarget, before);
            if (!isReusableTermForLanguage(inferredSourceTerm || "", sourceLanguage)) continue;

            const sourceTerm = inferredSourceTerm!;
            const key = `${sourceLanguage}:${sourceTerm}\u0000${targetLanguage}:${after}`;
            if (seen.has(key)) continue;
            seen.add(key);
            candidates.push(buildCandidate(
                sourceTerm,
                after,
                before,
                existingTerm ? 0.96 : 0.78,
                existingTerm ? "已按现有术语库匹配原文术语。" : "已按原文/译文并列位置匹配。"
            ));
        }

        return candidates.slice(0, 5);
    }

    function replaceTargetTerm(text: string, before: string, after: string): string {
        if (!before || before === after) return text;
        const latin = isLatinTerm(before);
        let cursor = 0;
        let output = "";
        let changed = false;
        const haystack = latin ? text.toLowerCase() : text;
        const needle = latin ? before.toLowerCase() : before;

        while (cursor < text.length) {
            const index = haystack.indexOf(needle, cursor);
            if (index < 0) {
                output += text.slice(cursor);
                break;
            }
            if (latin && !hasWordBoundary(text, index, before.length)) {
                output += text.slice(cursor, index + 1);
                cursor = index + 1;
                continue;
            }
            output += text.slice(cursor, index) + after;
            cursor = index + before.length;
            changed = true;
        }
        return changed ? output : text;
    }

    function propagateTermEdits(idx: number, nextParas: string[], candidates: Omit<TermCandidate, "id" | "status">[]) {
        const usable = candidates
            .map(candidate => ({
                source: String(candidate.sourceTerm || termValue(candidate, candidate.sourceLanguage)).trim(),
                before: String(candidate.previousTarget || candidate.previousEn || "").trim(),
                after: String(candidate.targetTerm || termValue(candidate, candidate.targetLanguage)).trim(),
            }))
            .filter(candidate => candidate.source && candidate.before && candidate.after && candidate.before !== candidate.after);
        if (usable.length === 0) return { paragraphs: nextParas, changedIndices: [] as number[] };

        const changedIndices: number[] = [];
        const paragraphs = nextParas.map((paragraph, paraIndex) => {
            if (paraIndex === idx) return paragraph;
            const sourceIndex = transToSrcMap[paraIndex] ?? paraIndex;
            const sourceParagraph = sourceParagraphs[sourceIndex] ?? "";
            let nextParagraph = paragraph;
            for (const candidate of usable) {
                if (!sourceParagraph.includes(candidate.source)) continue;
                nextParagraph = replaceTargetTerm(nextParagraph, candidate.before, candidate.after);
            }
            if (nextParagraph !== paragraph) changedIndices.push(paraIndex);
            return nextParagraph;
        });
        return { paragraphs, changedIndices };
    }

    async function extractTermsForEditedParagraph(
        idx: number,
        originalTarget: string,
        revisedTarget: string,
        diffs: EditDiff[],
        currentOverrides: Record<number, string>,
        currentSuggestions: Record<number, ParagraphTermSuggestion>,
        currentSavedIndices: Set<number>,
        currentEditedIndices: Set<number>
    ) {
        const sourceParagraph = sourceParagraphs[transToSrcMap[idx] ?? idx] ?? sourceParagraphs[idx] ?? "";
        const anchoredCandidates = buildAnchoredTermCandidates(sourceParagraph, originalTarget, diffs);
        const requestId = ++termExtractionSeqRef.current;
        latestTermExtractionRef.current[idx] = requestId;
        const pending: ParagraphTermSuggestion = {
            paragraphIndex: idx,
            sourceParagraph,
            originalTarget,
            revisedTarget,
            diffs,
            candidates: anchoredCandidates.map((term, candIndex) => ({
                id: `${idx}-${Date.now()}-${candIndex}`,
                ...term,
                status: "suggested" as const,
            })),
            loading: true,
        };

        try {
            const res = await fetch("/api/v1/terminology/extract-edit", {
                method: "POST",
                credentials: "include",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ sourceParagraph, originalTarget, revisedTarget, edits: diffs, sourceLanguage, targetLanguage }),
            });
            if (!res.ok) throw new Error("Term extraction failed");
            const data = await res.json();
            const remoteCandidates: Omit<TermCandidate, "id" | "status">[] = (Array.isArray(data?.terms) ? data.terms : [])
                .map((term: any) => {
                    const remoteSourceLanguage = (LANGUAGE_ORDER.includes(term.sourceLanguage) ? term.sourceLanguage : sourceLanguage) as LanguageCode;
                    const remoteTargetLanguage = (LANGUAGE_ORDER.includes(term.targetLanguage) ? term.targetLanguage : targetLanguage) as LanguageCode;
                    const terms = {
                        zh: String(term.terms?.zh ?? term.zh ?? "").trim(),
                        en: String(term.terms?.en ?? term.en ?? "").trim(),
                        ja: String(term.terms?.ja ?? term.ja ?? "").trim(),
                        ko: String(term.terms?.ko ?? term.ko ?? "").trim(),
                    } satisfies LanguageTermMap;
                    const sourceTerm = String(term.sourceTerm ?? terms[remoteSourceLanguage] ?? "").trim();
                    const targetTerm = String(term.targetTerm ?? terms[remoteTargetLanguage] ?? "").trim();
                    if (sourceTerm) terms[remoteSourceLanguage] = sourceTerm;
                    if (targetTerm) terms[remoteTargetLanguage] = targetTerm;
                    return {
                        terms,
                        sourceLanguage: remoteSourceLanguage,
                        targetLanguage: remoteTargetLanguage,
                        sourceTerm,
                        targetTerm,
                        ...(terms.zh ? { zh: terms.zh } : {}),
                        ...(terms.en ? { en: terms.en } : {}),
                        ...(terms.ja ? { ja: terms.ja } : {}),
                        ...(terms.ko ? { ko: terms.ko } : {}),
                        previousTarget: typeof term.previousTarget === "string" ? term.previousTarget : term.previousEn,
                        previousEn: typeof term.previousEn === "string" ? term.previousEn : undefined,
                        domain: typeof term.domain === "string" && term.domain.trim() ? term.domain.trim().slice(0, 40) : undefined,
                        confidence: typeof term.confidence === "number" ? term.confidence : undefined,
                        note: typeof term.note === "string" ? term.note : undefined,
                    };
                })
                .filter((term: Omit<TermCandidate, "id" | "status">) =>
                    isReusableTermForLanguage(term.sourceTerm, term.sourceLanguage) &&
                    isReusableTermForLanguage(term.targetTerm, term.targetLanguage)
                );
            const merged = [...anchoredCandidates];
            const seen = new Set(merged.map(term => `${term.sourceLanguage}:${normalizeTermText(term.sourceTerm)}\u0000${term.targetLanguage}:${normalizeTermText(term.targetTerm)}`));
            for (const term of remoteCandidates) {
                const key = `${term.sourceLanguage}:${normalizeTermText(term.sourceTerm)}\u0000${term.targetLanguage}:${normalizeTermText(term.targetTerm)}`;
                if (seen.has(key)) {
                    const existingIndex = merged.findIndex(candidate =>
                        candidate.sourceLanguage === term.sourceLanguage &&
                        candidate.targetLanguage === term.targetLanguage &&
                        normalizeTermText(candidate.sourceTerm) === normalizeTermText(term.sourceTerm) &&
                        normalizeTermText(candidate.targetTerm) === normalizeTermText(term.targetTerm)
                    );
                    if (existingIndex >= 0) {
                        merged[existingIndex] = {
                            ...merged[existingIndex],
                            domain: term.domain ?? merged[existingIndex]?.domain,
                            confidence: term.confidence ?? merged[existingIndex]?.confidence,
                            note: term.note ?? merged[existingIndex]?.note,
                        } as Omit<TermCandidate, "id" | "status">;
                    }
                    continue;
                }
                seen.add(key);
                merged.push(term);
            }
            const skippedKeys = skippedTermKeysRef.current[idx] ?? new Set<string>();
            const visibleMerged = merged.filter(term => !skippedKeys.has(candidateIdentity(term)));
            if (latestTermExtractionRef.current[idx] !== requestId) return;

            let nextOverrides = { ...currentOverrides };
            let nextParas = [...translatedParasRef.current];
            if (remoteCandidates.length > 0) {
                const { paragraphs: propagatedParas, changedIndices } = propagateTermEdits(idx, nextParas, remoteCandidates);
                nextParas = propagatedParas;
                if (changedIndices.length > 0) {
                    for (const changedIdx of changedIndices) {
                        nextOverrides[changedIdx] = nextParas[changedIdx] ?? "";
                    }
                    setTranslationOverrides(nextOverrides);
                    setTranslatedParas(nextParas);
                }
            }

            const nextSuggestions = {
                ...currentSuggestions,
                [idx]: {
                    ...pending,
                    candidates: visibleMerged.slice(0, 5).map((term, candIndex) => ({
                        id: `${idx}-${Date.now()}-${candIndex}`,
                        ...term,
                        status: "suggested" as const,
                    })),
                    loading: false,
                },
            };
            setTermSuggestions(nextSuggestions);

            saveCurrentStateToVfs(nextOverrides, nextSuggestions, currentSavedIndices, currentEditedIndices, nextParas);
        } catch (err: any) {
            if (latestTermExtractionRef.current[idx] !== requestId) return;
            const nextSuggestions = {
                ...currentSuggestions,
                [idx]: {
                    ...pending,
                    loading: false,
                    error: err?.message || "Term extraction failed",
                },
            };
            setTermSuggestions(nextSuggestions);
            saveCurrentStateToVfs(currentOverrides, nextSuggestions, currentSavedIndices, currentEditedIndices, translatedParasRef.current);
        }
    }

    function focusSourceParagraph(idx: number) {
        setActiveSourceIndex(idx);
        const mappedTransIdx = segmentedMode ? idx : (srcToTransMap[idx] ?? -1);
        setActiveTransIndex(mappedTransIdx >= 0 ? mappedTransIdx : null);
        // The clicked source block is already visible. Move only its peer pane,
        // and keep scrolling local to the two panes (never the outer canvas).
        requestAnimationFrame(() => alignPeerToIndex("left", idx));
    }

    function focusTranslationParagraph(idx: number) {
        setActiveTransIndex(idx);
        const mappedSourceIdx = segmentedMode ? idx : (transToSrcMap[idx] ?? -1);
        setActiveSourceIndex(mappedSourceIdx >= 0 ? mappedSourceIdx : null);
        requestAnimationFrame(() => alignPeerToIndex("right", idx));
    }

    function isInteractiveParagraphTarget(target: EventTarget | null): boolean {
        return target instanceof HTMLElement && Boolean(target.closest("button, textarea, input, select, a, .term-suggestion-wrap, [contenteditable=\"true\"]"));
    }

    function startParagraphEdit(idx: number, para: string) {
        // If we are already editing another paragraph, flush it before switching!
        if (editingParagraph !== null && editingParagraph !== idx) {
            finishParagraphEdit(editingParagraph, editingParagraphText);
        }
        setEditingParagraphText(para);
        setEditStartSnapshots(prev => ({ ...prev, [idx]: para }));
        focusTranslationParagraph(idx);
        setEditingParagraph(idx);
    }

    function readActiveTranslationDoc(): { draftPath?: string; draftSegmentsPath?: string; reconciliationPath?: string; translationEditsPath?: string } | null {
        try {
            const raw = vfsFiles?.["translation_active_doc.json"];
            if (!raw) return null;
            const parsed = JSON.parse(raw);
            return {
                draftPath: typeof parsed?.draftPath === "string" ? parsed.draftPath : undefined,
                draftSegmentsPath: typeof parsed?.draftSegmentsPath === "string" ? parsed.draftSegmentsPath : undefined,
                reconciliationPath: typeof parsed?.reconciliationPath === "string" ? parsed.reconciliationPath : undefined,
                translationEditsPath: typeof parsed?.translationEditsPath === "string" ? parsed.translationEditsPath : undefined,
            };
        } catch {
            return null;
        }
    }

    function finishParagraphEdit(idx: number, revisedTarget: string) {
        const currentTarget = editStartSnapshots[idx] ?? displayParagraphs[idx] ?? "";
        const existingSuggestion = savedTermParaIndices.has(idx) ? undefined : termSuggestions[idx];
        const originalTarget = existingSuggestion?.originalTarget ?? currentTarget;
        const cleanedTarget = revisedTarget.trim();
        setEditStartSnapshots(prev => {
            const next = { ...prev };
            delete next[idx];
            return next;
        });
        // Normalize both sides by stripping markdown syntax so rendered-text comparison is fair
        const stripMd = (t: string) => t.replace(/[`*_~#>\-|]/g, "").replace(/\[([^\]]+)\]\([^)]+\)/g, "$1").replace(/\s+/g, " ").trim();
        if (!cleanedTarget || stripMd(cleanedTarget) === stripMd(currentTarget)) {
            setEditingParagraph(null);
            return;
        }

        const diffs = buildWordDiffs(originalTarget, cleanedTarget);
        const sourceParagraph = sourceParagraphs[transToSrcMap[idx] ?? idx] ?? sourceParagraphs[idx] ?? "";
        const localTermCandidates = buildAnchoredTermCandidates(sourceParagraph, originalTarget, diffs);
        const baseNextParas = [...displayParagraphs];
        baseNextParas[idx] = cleanedTarget;
        const { paragraphs: nextParas, changedIndices } = propagateTermEdits(idx, baseNextParas, localTermCandidates);
        
        const nextOverrides = { ...translationOverrides, [idx]: cleanedTarget };
        for (const changedIdx of changedIndices) {
            nextOverrides[changedIdx] = nextParas[changedIdx] ?? "";
        }

        const nextEditedParaIndices = new Set(editedParaIndices).add(idx);
        const nextSavedTermParaIndices = new Set(savedTermParaIndices);
        nextSavedTermParaIndices.delete(idx);
        delete skippedTermKeysRef.current[idx];

        let nextSuggestions = { ...termSuggestions };
        if (diffs.length > 0) {
            const pending = {
                paragraphIndex: idx,
                sourceParagraph,
                originalTarget,
                revisedTarget: cleanedTarget,
                diffs,
                candidates: localTermCandidates.map((term, candIndex) => ({
                    id: `${idx}-${Date.now()}-${candIndex}`,
                    ...term,
                    status: "suggested" as const,
                })),
                loading: true,
            };
            nextSuggestions[idx] = pending;
            setTermSuggestions(nextSuggestions);
        } else {
            delete nextSuggestions[idx];
            setTermSuggestions(nextSuggestions);
        }

        setTranslatedParas(nextParas);
        setTranslationOverrides(nextOverrides);
        setEditingParagraph(null);
        setEditedParaIndices(nextEditedParaIndices);
        setSavedTermParaIndices(nextSavedTermParaIndices);
        setOpenSuggestionIndex(null);

        saveCurrentStateToVfs(nextOverrides, nextSuggestions, nextSavedTermParaIndices, nextEditedParaIndices, nextParas);

        if (diffs.length > 0) {
            void extractTermsForEditedParagraph(
                idx,
                originalTarget,
                cleanedTarget,
                diffs,
                nextOverrides,
                nextSuggestions,
                nextSavedTermParaIndices,
                nextEditedParaIndices
            );
        }
    }

    function updateCandidate(idx: number, candidateId: string, field: "zh" | "en", value: string) {
        const suggestion = termSuggestions[idx];
        if (!suggestion) return;
        const nextSuggestion: ParagraphTermSuggestion = {
            ...suggestion,
            candidates: suggestion.candidates.map(candidate =>
                candidate.id === candidateId
                    ? { ...candidate, [field]: value } as TermCandidate
                    : candidate
            ),
        };
        const nextSuggestions: Record<number, ParagraphTermSuggestion> = {
            ...termSuggestions,
            [idx]: nextSuggestion
        };
        setTermSuggestions(nextSuggestions);
        saveCurrentStateToVfs(undefined, nextSuggestions, undefined, undefined, undefined);
    }

    function markCandidateSkipped(idx: number, candidateId: string) {
        const suggestion = termSuggestions[idx];
        if (!suggestion) return;
        const skippedCandidate = suggestion.candidates.find(candidate => candidate.id === candidateId);
        if (skippedCandidate) {
            const skippedKeys = skippedTermKeysRef.current[idx] ?? new Set<string>();
            skippedKeys.add(candidateIdentity(skippedCandidate));
            skippedTermKeysRef.current[idx] = skippedKeys;
        }
        const remainingCandidates = suggestion.candidates.filter(candidate => candidate.id !== candidateId);
        const nextSuggestion: ParagraphTermSuggestion = {
            ...suggestion,
            candidates: remainingCandidates,
        };
        const nextSuggestions: Record<number, ParagraphTermSuggestion> = { ...termSuggestions };
        if (remainingCandidates.length > 0 || nextSuggestion.loading) nextSuggestions[idx] = nextSuggestion;
        else delete nextSuggestions[idx];
        if (remainingCandidates.length === 0) setOpenSuggestionIndex(null);
        setTermSuggestions(nextSuggestions);
        saveCurrentStateToVfs(undefined, nextSuggestions, undefined, undefined, undefined);
    }

    async function saveCandidatesForParagraph(idx: number, candidateIds?: string[]): Promise<boolean> {
        const suggestion = termSuggestionsRef.current[idx];
        if (!suggestion) return true;
        const idSet = candidateIds ? new Set(candidateIds) : null;
        const candidates = suggestion.candidates.filter(candidate =>
            candidate.status === "suggested" &&
            (!idSet || idSet.has(candidate.id)) &&
            !savingTermCandidateIdsRef.current.has(candidate.id) &&
            candidate.sourceTerm.trim() &&
            candidate.targetTerm.trim()
        );
        if (candidates.length === 0) return true;

        const savingIds = new Set(savingTermCandidateIdsRef.current);
        for (const candidate of candidates) savingIds.add(candidate.id);
        savingTermCandidateIdsRef.current = savingIds;
        setSavingTermCandidateIds(savingIds);
        setTerminologySaveError(null);

        try {
            const res = await fetch("/api/v1/terminology/bulk", {
                method: "POST",
                credentials: "include",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    terms: candidates.map(candidate => ({
                        terms: termsForEntry(candidate),
                        zh: termValue(candidate, "zh") || undefined,
                        en: termValue(candidate, "en") || undefined,
                        ja: termValue(candidate, "ja") || undefined,
                        ko: termValue(candidate, "ko") || undefined,
                        domain: candidate.domain?.trim() || "通用",
                        source: "translation",
                        sourceLanguage: candidate.sourceLanguage,
                        targetLanguage: candidate.targetLanguage,
                        confidence: candidate.confidence,
                        confirmationLevel: "confirmed",
                    })),
                }),
            });
            if (!res.ok) {
                const message = await res.text().catch(() => "");
                throw new Error(message || `术语库返回 ${res.status}`);
            }
            const data = await res.json();
            updateTerminologyTerms(prev => mergeTerminologyTerms(prev as TermEntry[], data.terms ?? []));

            const nextSavedIndices = new Set(savedTermParaIndicesRef.current).add(idx);
            savedTermParaIndicesRef.current = nextSavedIndices;
            setSavedTermParaIndices(nextSavedIndices);
            setOpenSuggestionIndex(null);

            const latestSuggestion = termSuggestionsRef.current[idx] ?? suggestion;
            const savedIds = new Set(candidates.map(candidate => candidate.id));
            const nextSuggestion: ParagraphTermSuggestion = {
                ...latestSuggestion,
                candidates: latestSuggestion.candidates.map(candidate =>
                    savedIds.has(candidate.id)
                        ? { ...candidate, status: "saved" as const }
                        : candidate
                ),
            };
            const nextSuggestions: Record<number, ParagraphTermSuggestion> = {
                ...termSuggestionsRef.current,
                [idx]: nextSuggestion,
            };
            termSuggestionsRef.current = nextSuggestions;
            setTermSuggestions(nextSuggestions);
            saveCurrentStateToVfs(undefined, nextSuggestions, nextSavedIndices, undefined, undefined);
            return true;
        } catch (error) {
            const message = error instanceof Error ? error.message : "术语保存失败";
            setTerminologySaveError(`术语未保存：${message}`);
            return false;
        } finally {
            const remainingIds = new Set(savingTermCandidateIdsRef.current);
            for (const candidate of candidates) remainingIds.delete(candidate.id);
            savingTermCandidateIdsRef.current = remainingIds;
            setSavingTermCandidateIds(remainingIds);
        }
    }

    async function saveAllSuggestedTerms() {
        const entries = Object.entries(termSuggestions)
            .filter(([, suggestion]) => suggestion.candidates.some(candidate => candidate.status === "suggested"));
        if (entries.length === 0) return;
        setBulkSavingTerms(true);
        try {
            for (const [idx] of entries) {
                await saveCandidatesForParagraph(Number(idx));
            }
        } finally {
            setBulkSavingTerms(false);
            setOpenSuggestionIndex(null);
        }
    }

    function pendingSuggestionCount(): number {
        return Object.values(termSuggestions).reduce((sum, suggestion) =>
            sum + suggestion.candidates.filter(candidate => candidate.status === "suggested").length,
            0
        );
    }

    function renderTermSuggestion(idx: number) {
        const suggestion = termSuggestions[idx];
        if (!suggestion) return null;
        const pending = suggestion.candidates.filter(c => c.status === "suggested");
        const saved = suggestion.candidates.filter(c => c.status === "saved");
        const allCandidates = suggestion.candidates;
        const isOpen = openSuggestionIndex === idx;
        const diffCount = suggestion.diffs?.length || allCandidates.length;

        // After save: show applied-terms badge only
        if (savedTermParaIndices.has(idx) && saved.length > 0 && pending.length === 0) {
            return (
                <div className="term-applied-badge">
                    <Check size={12} />
                    <span>{saved.length} 个术语已加入词库并应用</span>
                </div>
            );
        }

        const badgeLabel = suggestion.loading
            ? (pending.length > 0 ? `检测到 ${diffCount} 处术语修改` : "检测术语修改中...")
            : pending.length > 0
                ? `检测到 ${diffCount} 处术语修改`
                : suggestion.error
                    ? "术语提取失败"
                    : saved.length > 0
                        ? `✓ ${saved.length} 个术语已保存`
                        : suggestion.diffs?.length
                            ? `已检查 ${diffCount} 处修改`
                            : "";
        if (!badgeLabel) return null;

        return (
            <div className="term-suggestion-wrap">
                <button
                    type="button"
                    className={`term-suggestion-badge${saved.length > 0 && pending.length === 0 ? " saved" : ""}`}
                    onClick={() => setOpenSuggestionIndex(prev => prev === idx ? null : idx)}
                >
                    <span className="term-badge-sparkle">✦</span>
                    {badgeLabel}
                    {isOpen ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
                </button>

                {isOpen && (
                    <div className="term-suggestion-popover">
                        <div className="term-popover-header">术语对照</div>
                        {suggestion.error && <div className="term-suggestion-error">{suggestion.error}</div>}
                        {terminologySaveError && <div className="term-suggestion-error">{terminologySaveError}</div>}
                        {suggestion.loading && <div className="term-suggestion-empty">正在从修改中提取可复用表达...</div>}
                        {!suggestion.loading && allCandidates.length === 0 && (
                            <div className="term-suggestion-empty">{suggestion.diffs && suggestion.diffs.length > 0 ? "检测到修改内容，但未能匹配到原文对应术语。" : "这次修改更像语气或格式调整，暂未生成词库项。"}</div>
                        )}
                        {allCandidates.map(candidate => (
                            <div key={candidate.id} className={`term-flow-card ${candidate.status}`}>
                                <div className="term-flow-row">
                                    {/* Source term — editable when suggested */}
                                    {candidate.status === "suggested" ? (
                                        <input
                                            className="term-flow-input zh"
                                            value={candidate.sourceTerm}
                                            onChange={e => updateCandidate(idx, candidate.id, "zh", e.target.value)}
                                            onMouseDown={e => e.stopPropagation()}
                                            placeholder="源术语"
                                        />
                                    ) : (
                                        <span className="term-flow-chip zh">{candidate.sourceTerm}</span>
                                    )}
                                    <span className="term-flow-arrow">→</span>
                                    {/* Previous term (old) — always readonly */}
                                    <span className="term-flow-chip old">{candidate.previousTarget || candidate.previousEn || candidate.targetTerm}</span>
                                    {(candidate.previousTarget || candidate.previousEn) && (
                                        <>
                                            <span className="term-flow-arrow">→</span>
                                            {/* New/target term — editable when suggested */}
                                            {candidate.status === "suggested" ? (
                                                <input
                                                    className="term-flow-input new"
                                                    value={candidate.targetTerm}
                                                    onChange={e => updateCandidate(idx, candidate.id, "en", e.target.value)}
                                                    onMouseDown={e => e.stopPropagation()}
                                                    placeholder="新术语"
                                                />
                                            ) : (
                                                <span className="term-flow-chip new">{candidate.targetTerm}</span>
                                            )}
                                        </>
                                    )}
                                </div>
                                <div className="term-candidate-actions">
                                    {candidate.status === "saved" ? (
                                        <span className="term-saved-label"><Check size={12} /> 已保存</span>
                                    ) : candidate.status === "skipped" ? (
                                        <span className="term-skipped-label">已跳过</span>
                                    ) : (
                                        <>
                                            <button
                                                type="button"
                                                className="term-action-save"
                                                disabled={terminologyAutoSave || savingTermCandidateIds.has(candidate.id)}
                                                onClick={() => void saveCandidatesForParagraph(idx, [candidate.id])}
                                                title={terminologyAutoSave ? "术语自动保存已开启" : "保存到术语库"}
                                            >
                                                {savingTermCandidateIds.has(candidate.id) ? <Loader2 size={12} className="spin" /> : <Check size={12} />}
                                                {terminologyAutoSave ? "自动模式" : savingTermCandidateIds.has(candidate.id) ? "保存中" : "保存到词库"}
                                            </button>
                                            <button type="button" className="term-action-skip" onClick={() => markCandidateSkipped(idx, candidate.id)}>
                                                跳过
                                            </button>
                                        </>
                                    )}
                                </div>
                            </div>
                        ))}
                        {pending.length > 1 && (
                            <button
                                className="term-save-all-popover"
                                type="button"
                                disabled={terminologyAutoSave || bulkSavingTerms}
                                onClick={() => void saveCandidatesForParagraph(idx)}
                            >
                                {terminologyAutoSave ? "已开启术语自动保存" : "全部保存到词库"}
                            </button>
                        )}
                    </div>
                )}
            </div>
        );
    }

    function buildRenderBlocks(paragraphs: string[], breaks: ParsedPageBreak[]): RenderBlock[] {
        if (paragraphs.length === 0 && breaks.length === 0) return [];
        const blocks: RenderBlock[] = [];
        const breaksByIndex = new Map<number, ParsedPageBreak[]>();
        for (const br of breaks) {
            const arr = breaksByIndex.get(br.index) ?? [];
            arr.push(br);
            breaksByIndex.set(br.index, arr);
        }
        for (let idx = 0; idx <= paragraphs.length; idx++) {
            const hit = breaksByIndex.get(idx) ?? [];
            for (const br of hit) {
                blocks.push({ kind: "page_break", pageNumber: br.pageNumber, position: idx });
            }
            if (idx < paragraphs.length) {
                blocks.push({ kind: "paragraph", paragraphIndex: idx, text: paragraphs[idx] ?? "" });
            }
        }
        return blocks;
    }

    function PageBreakCard({ pageNumber }: { pageNumber: number | null }) {
        return (
            <div
                style={{
                    display: "flex",
                    alignItems: "center",
                    margin: "32px 0",
                    color: "var(--ink-faint, rgba(0,0,0,0.3))",
                    fontSize: "0.7rem",
                    fontWeight: 500,
                    letterSpacing: "0.1em",
                    textTransform: "uppercase",
                }}
            >
                <div style={{ flex: 1, height: "1px", background: "var(--border-subtle, rgba(0,0,0,0.06))" }} />
                <span style={{ padding: "0 16px" }}>
                    {pageNumber ? `PAGE ${pageNumber}` : "PAGE BREAK"}
                </span>
                <div style={{ flex: 1, height: "1px", background: "var(--border-subtle, rgba(0,0,0,0.06))" }} />
            </div>
        );
    }

    function extractAgnosticTokens(text: string): string[] {
        const numbers = text.match(/\d+(?:\.\d+)?%?/g) ?? [];
        const properNames = text.match(/[A-Z]{2,}/g) ?? [];
        const codeTokens = text.match(/[a-zA-Z0-9_\-\.]+\.[a-zA-Z0-9]+/g) ?? [];
        return [...numbers, ...properNames, ...codeTokens];
    }

    function computeSimilarity(
        a: string,
        b: string,
        aPos: number,
        bPos: number,
        aLen: number,
        bLen: number,
        totalALen: number,
        totalBLen: number
    ): number {
        const aTokens = extractAgnosticTokens(a);
        const bTokens = extractAgnosticTokens(b);
        let lexical = 0;
        if (aTokens.length > 0 && bTokens.length > 0) {
            const setA = new Set(aTokens);
            const setB = new Set(bTokens);
            const overlap = [...setA].filter(t => setB.has(t)).length;
            const union = new Set([...setA, ...setB]).size;
            lexical = union > 0 ? overlap / union : 0;
        }

        const position = 1 - Math.min(1, Math.abs(aPos - bPos));
        
        const aRelLen = totalALen > 0 ? aLen / totalALen : 0;
        const bRelLen = totalBLen > 0 ? bLen / totalBLen : 0;
        const lengthMatch = 1 - Math.min(1, Math.abs(aRelLen - bRelLen));

        if (aTokens.length > 0 && bTokens.length > 0 && lexical > 0) {
            return lexical * 0.4 + position * 0.4 + lengthMatch * 0.2;
        }
        return position * 0.7 + lengthMatch * 0.3;
    }

    function buildParagraphMap(fromParas: string[], toParas: string[]): number[] {
        if (fromParas.length === 0) return [];
        if (toParas.length === 0) return fromParas.map(() => -1);

        // Similarity matching is O(n×m); for very large documents fall back to
        // plain proportional mapping to keep the canvas responsive.
        if (fromParas.length * toParas.length > 250_000) {
            const ratio = toParas.length / Math.max(1, fromParas.length);
            return fromParas.map((_, i) =>
                Math.min(toParas.length - 1, Math.max(0, Math.round(i * ratio)))
            );
        }

        const map = fromParas.map(() => -1);
        let lowerBound = 0;
        const fromDen = Math.max(1, fromParas.length - 1);
        const toDen = Math.max(1, toParas.length - 1);

        const totalFromLen = fromParas.reduce((acc, p) => acc + p.length, 0);
        const totalToLen = toParas.reduce((acc, p) => acc + p.length, 0);

        for (let i = 0; i < fromParas.length; i++) {
            let bestScore = -1;
            let bestIdx = -1;
            const fromPos = i / fromDen;

            for (let j = lowerBound; j < toParas.length; j++) {
                const toPos = j / toDen;
                const score = computeSimilarity(
                    fromParas[i] ?? "",
                    toParas[j] ?? "",
                    fromPos,
                    toPos,
                    (fromParas[i] ?? "").length,
                    (toParas[j] ?? "").length,
                    totalFromLen,
                    totalToLen
                );
                if (score > bestScore) {
                    bestScore = score;
                    bestIdx = j;
                }
            }

            if (bestScore < 0.1) {
                map[i] = -1;
                continue;
            }

            map[i] = bestIdx;
            if (bestIdx >= 0) lowerBound = bestIdx;
        }

        return map;
    }

    useEffect(() => {
        const rawSrcToTrans = segmentedMode
            ? sourceParagraphs.map((_, idx) => (displayParagraphs.length > idx ? idx : -1))
            : buildParagraphMap(sourceParagraphs, displayParagraphs);
        const rawTransToSrc = segmentedMode
            ? displayParagraphs.map((_, idx) => (sourceParagraphs.length > idx ? idx : -1))
            : buildParagraphMap(displayParagraphs, sourceParagraphs);

        // Apply clamping and nearest fallback rules for unmatched paragraphs
        const srcToTrans = [...rawSrcToTrans];
        if (!segmentedMode) {
            for (let i = 0; i < srcToTrans.length; i++) {
                if (srcToTrans[i] === -1) {
                    let nearestMatch = -1;
                    let minDistance = Infinity;
                    for (let k = 0; k < srcToTrans.length; k++) {
                        if (rawSrcToTrans[k] !== -1) {
                            const dist = Math.abs(i - k);
                            if (dist < minDistance) {
                                minDistance = dist;
                                nearestMatch = rawSrcToTrans[k]!;
                            }
                        }
                    }
                    if (nearestMatch !== -1) {
                        srcToTrans[i] = nearestMatch;
                    } else {
                        const ratio = displayParagraphs.length / Math.max(1, sourceParagraphs.length);
                        srcToTrans[i] = Math.min(
                            displayParagraphs.length - 1,
                            Math.max(0, Math.round(i * ratio))
                        );
                    }
                }
            }
        }

        const transToSrc = [...rawTransToSrc];
        if (!segmentedMode) {
            for (let j = 0; j < transToSrc.length; j++) {
                if (transToSrc[j] === -1) {
                    let matchedSourceIdx = -1;
                    for (let k = j - 1; k >= 0; k--) {
                        if (rawTransToSrc[k] !== -1) {
                            matchedSourceIdx = rawTransToSrc[k]!;
                            break;
                        }
                    }
                    if (matchedSourceIdx === -1) {
                        for (let k = j + 1; k < transToSrc.length; k++) {
                            if (rawTransToSrc[k] !== -1) {
                                matchedSourceIdx = rawTransToSrc[k]!;
                                break;
                            }
                        }
                    }
                    transToSrc[j] = matchedSourceIdx !== -1 ? matchedSourceIdx : 0;
                }
            }
        }

        setSrcToTransMap(srcToTrans);
        setTransToSrcMap(transToSrc);
    }, [sourceParagraphs, displayParagraphs, segmentedMode]);

    useEffect(() => {
        if (activeSourceIndex !== null && activeSourceIndex >= sourceParagraphs.length) {
            setActiveSourceIndex(null);
        }
        if (activeTransIndex !== null && activeTransIndex >= displayParagraphs.length) {
            setActiveTransIndex(null);
        }
    }, [activeSourceIndex, activeTransIndex, sourceParagraphs.length, displayParagraphs.length]);

    // Handle text selection in translation area → show floating menu
    // Streaming layout measurement via pretext — no DOM reflow
    const [panelWidth, setPanelWidth] = useState(420);
    const { measureBlock, getHeight } = useStreamingLayout({
        font: "14px Inter, system-ui, sans-serif",
        lineHeight: 22,
        maxWidth: panelWidth - 64, // subtract padding
    });

    // Measure draft text on every streaming token
    useEffect(() => {
        if (draft && isGenerating) {
            measureBlock("draft", draft);
        }
    }, [draft, isGenerating, measureBlock]);

    // Track panel width for accurate line measurement
    useEffect(() => {
        if (!previewRef.current) return;
        const ro = new ResizeObserver(entries => {
            const w = entries[0]?.contentRect.width;
            if (w) setPanelWidth(w);
        });
        ro.observe(previewRef.current);
        return () => ro.disconnect();
    }, []);

    const estimatedHeight = draft && isGenerating ? getHeight("draft") : undefined;

    useEffect(() => {
        if (useVirtualizedTranslation || translationViewMode !== "compare" || renderSourceAsFullMarkdown || renderTargetAsFullMarkdown) {
            return;
        }

        const sourcePane = sourcePaneRef.current;
        const targetPane = transPaneRef.current;
        if (!sourcePane || !targetPane) return;

        const verticalInsets = (element: HTMLElement): number => {
            const style = window.getComputedStyle(element);
            return [style.paddingTop, style.paddingBottom, style.borderTopWidth, style.borderBottomWidth]
                .reduce((sum, value) => sum + (Number.parseFloat(value) || 0), 0);
        };
        const targetByIndex = new Map<number, { outer: HTMLElement; measure: HTMLElement; insets: number }>();
        targetPane.querySelectorAll<HTMLElement>("[data-trans-idx]").forEach(outer => {
            const index = Number(outer.dataset.transIdx);
            const measureElement = outer.querySelector<HTMLElement>("[data-segment-measure]");
            if (Number.isFinite(index) && measureElement) {
                targetByIndex.set(index, { outer, measure: measureElement, insets: verticalInsets(outer) });
            }
        });
        const pairs: Array<{
            sourceOuter: HTMLElement;
            sourceMeasure: HTMLElement;
            sourceInsets: number;
            targetOuter: HTMLElement;
            targetMeasure: HTMLElement;
            targetInsets: number;
        }> = [];
        sourcePane.querySelectorAll<HTMLElement>("[data-para-idx]").forEach(sourceOuter => {
            const index = Number(sourceOuter.dataset.paraIdx);
            const sourceMeasure = sourceOuter.querySelector<HTMLElement>("[data-segment-measure]");
            const target = targetByIndex.get(index);
            if (Number.isFinite(index) && sourceMeasure && target) {
                pairs.push({
                    sourceOuter,
                    sourceMeasure,
                    sourceInsets: verticalInsets(sourceOuter),
                    targetOuter: target.outer,
                    targetMeasure: target.measure,
                    targetInsets: target.insets,
                });
            }
        });
        sourcePane.dataset.pairedAlignment = String(pairs.length);
        targetPane.dataset.pairedAlignment = String(pairs.length);

        let frame = 0;
        const applyMeasurement = () => {
            frame = 0;
            // Batch every layout read before writing styles so a 1945-segment
            // document does not alternate between forced reflow and mutation.
            const measured = pairs.map(({ sourceOuter, sourceMeasure, sourceInsets, targetOuter, targetMeasure, targetInsets }) => {
                // Measure unconstrained inner content rather than the outer
                // blocks carrying the previous min-height. This lets a pair
                // shrink after editing, selection changes, or pane widening.
                const sourceHeight = sourceMeasure.scrollHeight + sourceInsets;
                const targetHeight = targetMeasure.scrollHeight + targetInsets;
                return {
                    height: computePairedSegmentHeight(sourceHeight, targetHeight),
                    sourceOuter,
                    targetOuter,
                };
            });
            measured.forEach(({ height, sourceOuter, targetOuter }) => {
                const value = `${height}px`;
                if (sourceOuter.style.minHeight !== value) sourceOuter.style.minHeight = value;
                if (targetOuter.style.minHeight !== value) targetOuter.style.minHeight = value;
            });
        };
        const scheduleMeasurement = () => {
            if (frame) return;
            frame = requestAnimationFrame(applyMeasurement);
        };
        const observer = new ResizeObserver(scheduleMeasurement);
        pairs.forEach(({ sourceMeasure, targetMeasure }) => {
            observer.observe(sourceMeasure);
            observer.observe(targetMeasure);
        });
        // Do not defer the first pass: a burst of initial ResizeObserver
        // notifications can otherwise keep cancelling the scheduled frame and
        // leave a long document without any paired heights at all.
        applyMeasurement();
        return () => {
            cancelAnimationFrame(frame);
            observer.disconnect();
            delete sourcePane.dataset.pairedAlignment;
            delete targetPane.dataset.pairedAlignment;
            pairs.forEach(({ sourceOuter, targetOuter }) => {
                sourceOuter.style.removeProperty("min-height");
                targetOuter.style.removeProperty("min-height");
            });
        };
    }, [displayParagraphs.length, documentKey, isContentReady, isExpanded, renderSourceAsFullMarkdown, renderTargetAsFullMarkdown, sourceParagraphs.length, translationViewMode, useVirtualizedTranslation]);

    const uploadedSourceContent = sourceDocText || vfsFiles?.["source.txt"] || "";
    const referenceContent = (isTranslation || isOaDrafting)
        ? uploadedSourceContent || sources
        : sources || uploadedSourceContent;
    const sourceBlocks = referenceContent
        ? referenceContent.split("\n\n").filter(Boolean)
        : [];
    const exportContent = isOaDrafting
        ? (canvasArtifacts.length > 0 ? (activeArtifact?.content || "") : currentOaDoc)
        : isTranslation
            ? translatedParas.join("\n\n")
            : hasCanvasArtifacts
                ? (activeArtifact?.content || "")
                : draft;

    async function persistOaParagraph(context: CanvasParagraphContext, revisedText: string): Promise<boolean> {
        if (!onCanvasDraftChange) return false;
        const nextVfs: Record<string, string> = { ...(vfsFiles ?? {}) };
        let nextDraft = "";

        const artifact = parsedCanvasArtifacts?.artifacts.find((item) => item.id === context.documentId);
        if (parsedCanvasArtifacts && artifact) {
            const paragraphs = splitParagraphsSafe(artifact.content || "");
            if (context.paragraphIndex < 0 || context.paragraphIndex >= paragraphs.length) return false;
            paragraphs[context.paragraphIndex] = revisedText;
            nextDraft = paragraphs.join("\n\n");
            nextVfs["canvas_artifacts.json"] = JSON.stringify({
                ...parsedCanvasArtifacts,
                artifacts: parsedCanvasArtifacts.artifacts.map((item) =>
                    item.id === artifact.id ? { ...item, content: nextDraft, status: "complete" as const } : item
                ),
            }, null, 2);
            if (artifact.kind === "oa_opinion") nextVfs["opinion_response.txt"] = nextDraft;
            if (artifact.kind === "oa_claims") nextVfs["claims_amendment.txt"] = nextDraft;
        } else {
            const target = context.documentId === "oa:claims" ? "claims" : "opinion";
            const original = target === "claims" ? claimsDoc : opinionDoc;
            const paragraphs = splitParagraphsSafe(original || "");
            if (context.paragraphIndex < 0 || context.paragraphIndex >= paragraphs.length) return false;
            paragraphs[context.paragraphIndex] = revisedText;
            nextDraft = paragraphs.join("\n\n");
            nextVfs[target === "claims" ? "claims_amendment.txt" : "opinion_response.txt"] = nextDraft;
        }

        nextVfs["draft.txt"] = nextDraft;
        const saved = await onCanvasDraftChange({ draft: nextDraft, vfsFiles: nextVfs });
        return saved !== false;
    }

    function startOaParagraphEdit(context: CanvasParagraphContext) {
        setEditingOaParagraph({ documentId: context.documentId, paragraphIndex: context.paragraphIndex });
        setEditingOaParagraphText(context.paragraphText);
        setActiveParaIdx(context.paragraphIndex);
    }

    async function finishOaParagraphEdit(context: CanvasParagraphContext, value: string) {
        const revisedText = value.trim();
        setEditingOaParagraph(null);
        if (!revisedText || revisedText === context.paragraphText.trim()) return;
        await persistOaParagraph(context, revisedText);
    }

    async function acceptCanvasParagraphRevision() {
        if (!paragraphRevision || isApplyingRevision) return;
        setIsApplyingRevision(true);
        try {
            if (paragraphRevision.context.mode === "translation") {
                const idx = paragraphRevision.context.paragraphIndex;
                if (idx < 0 || idx >= displayParagraphs.length) return;
                const nextParas = [...displayParagraphs];
                nextParas[idx] = paragraphRevision.revisedText;
                const nextOverrides = { ...translationOverrides, [idx]: paragraphRevision.revisedText };
                const nextEditedIndices = new Set(editedParaIndices);
                nextEditedIndices.add(idx);
                setTranslatedParas(nextParas);
                translatedParasRef.current = nextParas;
                setTranslationOverrides(nextOverrides);
                setEditedParaIndices(nextEditedIndices);
                const saved = await saveCurrentStateToVfs(nextOverrides, termSuggestions, savedTermParaIndices, nextEditedIndices, nextParas);
                if (!saved) return;
            } else {
                const saved = await persistOaParagraph(paragraphRevision.context, paragraphRevision.revisedText);
                if (!saved) return;
            }
            onDismissParagraphRevision?.();
        } finally {
            setIsApplyingRevision(false);
        }
    }

    function renderCanvasParagraphRevision() {
        if (!paragraphRevision) return null;
        return (
            <div className="canvas-paragraph-diff" onClick={(event) => event.stopPropagation()}>
                <div className="canvas-diff-before">{paragraphRevision.context.paragraphText}</div>
                <div className="canvas-diff-after">{paragraphRevision.revisedText}</div>
                {paragraphRevision.rationale && <p>{paragraphRevision.rationale}</p>}
                <div className="canvas-diff-actions">
                    <button type="button" onClick={onDismissParagraphRevision}><X size={13} /> 保留原文</button>
                    <button type="button" className="accept" onClick={() => void acceptCanvasParagraphRevision()} disabled={isApplyingRevision}>
                        {isApplyingRevision ? <Loader2 size={13} className="spin" /> : <Check size={13} />} 接受修改
                    </button>
                </div>
            </div>
        );
    }

    async function exportDraftFile(format: ExportFileFormat, patentOffice?: PatentOfficeExportFormat) {
        try {
            const cId = caseId || "temp_export";
            const res = await fetch(`/api/v1/cases/${cId}/export/${format}`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                credentials: "include",
                body: JSON.stringify({
                    draftContent: exportContent,
                    ...(patentOffice ? { patentOffice } : {}),
                    ...(isTranslation && translationLayout?.docId ? {
                        translationLayoutDocId: translationLayout.docId,
                        translationTargets: Object.fromEntries(
                            orderedSegments.map((segment, index) => [
                                segment.id,
                                displayParagraphs[index] || "",
                            ]),
                        ),
                        translationBlockTargets: Object.fromEntries(
                            translationLayout.pages.flatMap(page =>
                                page.blocks
                                    .filter(block => block.segmentId)
                                    .map(block => {
                                        const segmentIndex = block.segmentId
                                            ? layoutSegmentIndexById[block.segmentId]
                                            : undefined;
                                        return [
                                            block.id,
                                            typeof segmentIndex === "number"
                                                ? displayParagraphs[segmentIndex] || ""
                                                : "",
                                        ];
                                    })
                            ),
                        ),
                    } : {}),
                })
            });
            if (!res.ok) throw new Error("Export failed");
            const blob = await res.blob();
            const dateStr = new Date().toISOString().slice(0, 10);
            const filename = patentOffice
                ? `Patent_Application_${patentOffice}_${dateStr}.${format}`
                : `FlowMind_Draft_${dateStr}.${format}`;
            const reader = new FileReader();
            reader.onload = () => {
                const a = document.createElement("a");
                a.href = reader.result as string;
                a.download = filename;
                document.body.appendChild(a);
                a.click();
                document.body.removeChild(a);
            };
            reader.readAsDataURL(blob);
        } catch (err) {
            console.error(err);
            alert(`${format.toUpperCase()} Export failed, please try again.`);
        }
    }
    const statusBarContent = activeTab === "sources" ? referenceContent : exportContent;
    const statusBarCharCount = useMemo(() => countReadableChars(statusBarContent), [statusBarContent]);
    const translationCompareReady = isTranslation && !isGenerating && displayParagraphs.some((paragraph) => paragraph.trim().length > 0);

    function getParagraphKey(idx: number, para: string) {
        return `${oaActiveDoc}:${idx}:${para.slice(0, 80)}`;
    }

    function toggleParagraphStar(key: string) {
        setStarredParaKeys(prev => {
            const next = new Set(prev);
            if (next.has(key)) next.delete(key);
            else next.add(key);
            return next;
        });
    }

    // Naive type detector from text prefix
    function detectSourceType(text: string): "law" | "case" | "patent" {
        const t = text.toLowerCase();
        if (t.includes("judgment") || t.includes("court") || t.includes("判决") || t.includes("案件")) return "case";
        if (t.includes("patent") || t.includes("专利")) return "patent";
        return "law";
    }

    async function handleCopy() {
        await navigator.clipboard.writeText(draft);
        setCopied(true);
        setTimeout(() => setCopied(false), 1800);
    }

    function renderDraftContent(text: string) {
        // Try to parse as JSON if it looks like OA structured output
        const cleanText = text.replace(/```json/g, '').replace(/```/g, '').trim();
        if (cleanText.startsWith("{") && cleanText.endsWith("}")) {
            try {
                const data = JSON.parse(cleanText);
                if (data.opinions && Array.isArray(data.opinions)) {
                    return (
                        <div className="oa-table-wrapper">
                            <table className="legal-table">
                                <thead>
                                    <tr>
                                        <th>驳回类型 (Type)</th>
                                        <th>涉案权项 (Claim No.)</th>
                                        <th>核心问题指出 (Core Issue)</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {data.opinions.map((o: any, idx: number) => (
                                        <tr key={idx}>
                                            <td className="opinion-type">{o.opinionType}</td>
                                            <td className="claim-col">{o.claimNo}</td>
                                            <td>{o.coreIssue}</td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                            <style>{`
                                .oa-table-wrapper { width: 100%; overflow-x: auto; margin-top: 10px; }
                                .oa-table-wrapper .legal-table { width: 100%; border-collapse: collapse; text-align: left; font-size: 0.85rem; }
                                .oa-table-wrapper .legal-table th, .oa-table-wrapper .legal-table td { border: 1px solid var(--border); padding: 8px 12px; }
                                .oa-table-wrapper .legal-table th { background: var(--bg-elevated); color: var(--ink); font-weight: 600; }
                                .oa-table-wrapper .opinion-type { color: var(--brand); font-weight: 500; }
                                .oa-table-wrapper .claim-col { font-family: monospace; }
                            `}</style>
                        </div>
                    );
                }
            } catch (e) {
                // If parsing fails mid-stream or it's just invalid JSON, fall back to string
            }
        }
        const safeText = stripPageBreakMarkers(text);
        return (
            <div className="doc-markdown">
                <ReactMarkdown
                    remarkPlugins={[remarkGfm]}
                    rehypePlugins={[rehypeRaw, [rehypeSanitize, generalSanitizeSchema]]}
                    components={{ code: MarkdownCodeBlock }}
                >
                    {preprocessMarkdownMath(safeText)}
                </ReactMarkdown>
            </div>
        );
    }

    /** Parse <mark risk="...">text</mark> into highlighted spans */
    function renderRiskAwareMarkdown(text: string) {
        const safeText = stripPageBreakMarkers(text);
        const countRiskMarks = (risk: "danger" | "warn" | "safe") => {
            const pattern = new RegExp(
                `<mark\\b[^>]*\\brisk\\s*=\\s*["']${risk}["'][^>]*>[\\s\\S]*?<\\/mark>`,
                "g",
            );
            return (safeText.match(pattern) || []).length;
        };
        const riskCounts = {
            danger: countRiskMarks("danger"),
            warn: countRiskMarks("warn"),
            safe: countRiskMarks("safe"),
        };

        return (
            <div className="doc-markdown risk-aware-content">
                <ReactMarkdown
                    remarkPlugins={[remarkGfm]}
                    rehypePlugins={[rehypeRaw, [rehypeSanitize, riskSanitizeSchema]]}
                    components={{
                        mark({ children, ...props }: { children?: React.ReactNode; risk?: string }) {
                            const risk = props?.risk === "danger" || props?.risk === "warn" || props?.risk === "safe"
                                ? props.risk
                                : "safe";
                            const bgColor = risk === "danger" ? "#fee2e2" : risk === "warn" ? "#fef08a" : "#dcfce7";
                            const borderColor = risk === "danger" ? "#fca5a5" : risk === "warn" ? "#fde047" : "#86efac";
                            return (
                                <span
                                    className="risk-highlight"
                                    style={{
                                        background: bgColor,
                                        borderBottom: `2px solid ${borderColor}`,
                                        padding: "1px 4px",
                                        borderRadius: 3,
                                        position: "relative",
                                        transition: "all 0.3s ease",
                                    }}
                                >
                                    {children}
                                </span>
                            );
                        },
                        code: MarkdownCodeBlock,
                    }}
                >
                    {preprocessMarkdownMath(safeText)}
                </ReactMarkdown>
                {riskCounts.danger + riskCounts.warn > 0 && (
                    <div className="risk-stats-bar">
                        {riskCounts.danger > 0 && <span className="risk-stat danger">🔴 {riskCounts.danger} 高风险</span>}
                        {riskCounts.warn > 0 && <span className="risk-stat warn">🟡 {riskCounts.warn} 待确认</span>}
                        {riskCounts.safe > 0 && <span className="risk-stat safe">🟢 {riskCounts.safe} 已支撑</span>}
                    </div>
                )}
            </div>
        );
    }

    function renderOaProgressPlaceholder(label?: string) {
        return (
            <div className="oa-progress-empty">
                <div className="oa-progress-orbit">
                    <span />
                </div>
                <div className="oa-progress-copy">
                    <strong>{label || "正在生成该文档..."}</strong>
                    <span>生成完成后会自动填入当前 tab，不需要刷新页面。</span>
                </div>
                <div className="oa-progress-skeleton" aria-hidden="true">
                    {[88, 72, 94, 58, 80].map((width, idx) => (
                        <i key={idx} style={{ width: `${width}%`, animationDelay: `${idx * 0.12}s` }} />
                    ))}
                </div>
            </div>
        );
    }

    function renderOaProgressFooter(label?: string) {
        if (!isGenerating) return null;
        return (
            <div className="oa-progress-footer">
                <span className="spin">↻</span>
                <span>{label || "仍在继续生成后续交付内容..."}</span>
            </div>
        );
    }

    /** Render OA dual-document view with tabs */
    function renderOaView() {
        if (!isOaDrafting && canvasArtifacts.length === 0 && !opinionDoc && !claimsDoc && isGenerating && draft && draft.length > 0) {
            return (
                <div style={{ display: "flex", flexDirection: "column", flex: 1, overflow: "hidden", padding: "24px 20px" }}>
                    <div style={{ marginBottom: 16, color: "var(--brand)", fontSize: "0.85rem", fontWeight: 500, display: "flex", alignItems: "center", gap: 6 }}>
                        <Loader2 size={14} className="spin" />
                        正在撰写答复逻辑，请稍候...
                    </div>
                    <div className="doc-markdown" style={{ flex: 1, overflowY: "auto" }}>
                        <AsyncMarkdown
                            content={draft}
                            remarkPlugins={[remarkGfm]}
                            rehypePlugins={[rehypeRaw, [rehypeSanitize, generalSanitizeSchema]]}
                            components={{ code: MarkdownCodeBlock }}
                        />
                    </div>
                </div>
            );
        }

        // If there are dynamic canvas artifacts, render them as tabs
        if (canvasArtifacts.length > 0) {
            const docText = activeArtifact?.content || "";
            const paragraphs = splitParagraphsSafe(docText).filter(Boolean);
            const kindLower = (activeArtifact?.kind || "").toLowerCase();
            const titleLower = (activeArtifact?.title || "").toLowerCase();
            const isClaimsTab = kindLower.includes("claim") || titleLower.includes("权利要求");
            const activeStatus = activeArtifact?.status ?? (docText ? "complete" : "pending");
            const activeIsStillGenerating = isGenerating && activeStatus !== "complete";
            const shouldShowArtifactTabs = canvasArtifacts.some((artifact) => artifact.content.trim().length > 0);

            return (
                <div style={{ display: "flex", flexDirection: "column", flex: 1, overflow: "hidden" }}>
                    {/* Dynamic OA Tab bar */}
                    {shouldShowArtifactTabs && <div className="oa-tab-bar" style={{ display: "flex", overflowX: "auto" }}>
                        {canvasArtifacts.map(artifact => {
                            const artKindLower = artifact.kind.toLowerCase();
                            const artTitleLower = artifact.title.toLowerCase();
                            const isOpinion = artKindLower.includes("opinion") || artTitleLower.includes("意见陈述");
                            const isClaims = artKindLower.includes("claim") || artTitleLower.includes("权利要求");
                            const status = artifact.status ?? (artifact.content ? "complete" : "pending");
                            const isActiveTab = activeArtifactId === artifact.id;
                            return (
                                <button
                                    key={artifact.id}
                                    className={`oa-tab ${isActiveTab ? "active" : ""} ${status}`}
                                    onClick={() => setActiveArtifactId(artifact.id)}
                                    style={{ flexShrink: 0 }}
                                    title={artifact.progressLabel || artifact.title}
                                >
                                    {isOpinion ? <FileText size={14} /> : isClaims ? <Pencil size={14} /> : <Check size={14} />}
                                    <span>{artifact.title}</span>
                                    {status === "complete" && artifact.content && <span className="oa-tab-dot" />}
                                    {status !== "complete" && <span className="oa-tab-live" />}
                                </button>
                            );
                        })}
                    </div>}

                    {/* Document body with paragraph hover actions */}
                    <div style={{ flex: 1, overflowY: "auto", padding: "24px 20px" }}>
                        {docText ? (
                            <div className="doc-markdown">
                                {paragraphs.map((para, idx) => (
                                    (() => {
                                         const paraKey = `${activeArtifactId}:${idx}:${para.slice(0, 80)}`;
                                         const isActive = activeParaIdx === idx;
                                         const isStarred = starredParaKeys.has(paraKey);
                                         const paragraphContext: CanvasParagraphContext = {
                                             mode: "oa",
                                             documentId: activeArtifact?.id || "oa:opinion",
                                             documentTitle: activeArtifact?.title || "意见陈述书",
                                             paragraphIndex: idx,
                                             paragraphText: para,
                                         };
                                         const isEditing = editingOaParagraph?.documentId === paragraphContext.documentId && editingOaParagraph.paragraphIndex === idx;
                                         const hasRevision = paragraphRevision?.context.mode === "oa" && paragraphRevision.context.documentId === paragraphContext.documentId && paragraphRevision.context.paragraphIndex === idx;

                                        return (
                                            <div
                                                key={paraKey}
                                                className={`oa-paragraph-block${isActive ? " active" : ""}${isStarred ? " starred" : ""}`}
                                                onClick={(event) => {
                                                    if (isInteractiveParagraphTarget(event.target)) return;
                                                    if (isActive && !isEditing && !hasRevision) startOaParagraphEdit(paragraphContext);
                                                    else setActiveParaIdx(idx);
                                                }}
                                                onKeyDown={(e) => {
                                                    if (e.key === "Enter" || e.key === " ") {
                                                        e.preventDefault();
                                                        setActiveParaIdx(prev => prev === idx ? null : idx);
                                                    }
                                                }}
                                                tabIndex={0}
                                                style={{ position: "relative" }}
                                            >
                                                {isEditing ? (
                                                    <TiptapEditor
                                                        initialContent={editingOaParagraphText}
                                                        onChange={setEditingOaParagraphText}
                                                        onBlur={() => void finishOaParagraphEdit(paragraphContext, editingOaParagraphText)}
                                                        terms={[]}
                                                        onHoverTerm={() => {}}
                                                    />
                                                ) : hasRevision ? renderCanvasParagraphRevision() : isClaimsTab ? renderRiskAwareMarkdown(para) : (
                                                    <ReactMarkdown
                                                        remarkPlugins={[remarkGfm]}
                                                        rehypePlugins={[rehypeRaw, [rehypeSanitize, generalSanitizeSchema]]}
                                                        components={{ code: MarkdownCodeBlock }}
                                                    >
                                                        {preprocessMarkdownMath(para)}
                                                    </ReactMarkdown>
                                                )}

                                                {isStarred && (
                                                    <span className="para-star-indicator" title="已标记星号">
                                                        <Star size={13} fill="currentColor" />
                                                    </span>
                                                )}

                                                {/* Paragraph click action bar */}
                                                {isActive && !isEditing && !hasRevision && (
                                                    <div className="para-action-bar" onClick={(e) => e.stopPropagation()}>
                                                        <button
                                                            className="para-action-btn"
                                                            onClick={() => onDiscuss?.(paragraphContext)}
                                                            title="在右侧输入要求后让 AI 修改这一段"
                                                        >
                                                            <Sparkles size={13} />
                                                            询问 AI
                                                        </button>
                                                        <button
                                                            className="para-action-btn"
                                                            onClick={() => startOaParagraphEdit(paragraphContext)}
                                                            title="直接编辑这一段"
                                                        >
                                                            <Pencil size={13} />
                                                            编辑
                                                        </button>
                                                        <button
                                                            className={`para-action-btn${isStarred ? " active" : ""}`}
                                                            onClick={() => toggleParagraphStar(paraKey)}
                                                            title={isStarred ? "取消星标" : "标记星号"}
                                                        >
                                                            <Star size={13} fill={isStarred ? "currentColor" : "none"} />
                                                            {isStarred ? "已星标" : "星标"}
                                                        </button>
                                                    </div>
                                                )}
                                            </div>
                                        );
                                    })()
                                ))}
                                {activeIsStillGenerating && renderOaProgressFooter(activeArtifact?.progressLabel)}
                            </div>
                        ) : (
                            activeIsStillGenerating
                                ? renderOaProgressPlaceholder(activeArtifact?.progressLabel)
                                : (
                                    <div style={{ padding: "40px 0", textAlign: "center", color: "var(--ink-faint)", fontSize: "0.85rem" }}>
                                        该文档为空。
                                    </div>
                                )
                        )}
                    </div>
                </div>
            );
        }

        // Fallback to legacy VFS explicit OA docs (if no dynamic artifacts array)
        const docText = currentOaDoc;
        const paragraphs = splitParagraphsSafe(docText).filter(Boolean);
        const isClaimsTab = oaActiveDoc === "claims";

        return (
            <div style={{ display: "flex", flexDirection: "column", flex: 1, overflow: "hidden" }}>
                {/* OA Tab bar */}
                <div className="oa-tab-bar">
                    <button
                        className={`oa-tab ${oaActiveDoc === "opinion" ? "active" : ""}`}
                        onClick={() => setOaActiveDoc("opinion")}
                    >
                        <FileText size={14} />
                        意见陈述书
                        {opinionDoc && <span className="oa-tab-dot" />}
                    </button>
                    {claimsDoc && (
                        <button
                            className={`oa-tab ${oaActiveDoc === "claims" ? "active" : ""}`}
                            onClick={() => setOaActiveDoc("claims")}
                        >
                            <Pencil size={14} />
                            权利要求修改稿
                            <span className="oa-tab-dot" />
                        </button>
                    )}
                </div>

                {/* Document body with paragraph hover actions */}
                <div style={{ flex: 1, overflowY: "auto", padding: "24px 20px" }}>
                    {docText ? (
                        <div className="doc-markdown">
                            {paragraphs.map((para, idx) => (
                                (() => {
                                         const paraKey = getParagraphKey(idx, para);
                                         const isActive = activeParaIdx === idx;
                                         const isStarred = starredParaKeys.has(paraKey);
                                         const paragraphContext: CanvasParagraphContext = {
                                             mode: "oa",
                                             documentId: oaActiveDoc === "claims" ? "oa:claims" : "oa:opinion",
                                             documentTitle: oaActiveDoc === "claims" ? "权利要求修改稿" : "意见陈述书",
                                             paragraphIndex: idx,
                                             paragraphText: para,
                                         };
                                         const isEditing = editingOaParagraph?.documentId === paragraphContext.documentId && editingOaParagraph.paragraphIndex === idx;
                                         const hasRevision = paragraphRevision?.context.mode === "oa" && paragraphRevision.context.documentId === paragraphContext.documentId && paragraphRevision.context.paragraphIndex === idx;

                                    return (
                                        <div
                                            key={paraKey}
                                            className={`oa-paragraph-block${isActive ? " active" : ""}${isStarred ? " starred" : ""}`}
                                            onClick={(event) => {
                                                if (isInteractiveParagraphTarget(event.target)) return;
                                                if (isActive && !isEditing && !hasRevision) startOaParagraphEdit(paragraphContext);
                                                else setActiveParaIdx(idx);
                                            }}
                                            onKeyDown={(e) => {
                                                if (e.key === "Enter" || e.key === " ") {
                                                    e.preventDefault();
                                                    setActiveParaIdx(prev => prev === idx ? null : idx);
                                                }
                                            }}
                                            tabIndex={0}
                                            style={{ position: "relative" }}
                                        >
                                            {isEditing ? (
                                                <TiptapEditor
                                                    initialContent={editingOaParagraphText}
                                                    onChange={setEditingOaParagraphText}
                                                    onBlur={() => void finishOaParagraphEdit(paragraphContext, editingOaParagraphText)}
                                                    terms={[]}
                                                    onHoverTerm={() => {}}
                                                />
                                            ) : hasRevision ? renderCanvasParagraphRevision() : isClaimsTab ? renderRiskAwareMarkdown(para) : (
                                                <ReactMarkdown
                                                    remarkPlugins={[remarkGfm]}
                                                    rehypePlugins={[rehypeRaw, [rehypeSanitize, generalSanitizeSchema]]}
                                                    components={{ code: MarkdownCodeBlock }}
                                                >
                                                    {preprocessMarkdownMath(para)}
                                                </ReactMarkdown>
                                            )}

                                            {isStarred && (
                                                    <span className="para-star-indicator" title="已标记星号">
                                                        <Star size={13} fill="currentColor" />
                                                    </span>
                                            )}

                                            {/* Paragraph click action bar */}
                                            {isActive && !isEditing && !hasRevision && (
                                                <div className="para-action-bar" onClick={(e) => e.stopPropagation()}>
                                                    <button
                                                        className="para-action-btn"
                                                        onClick={() => onDiscuss?.(paragraphContext)}
                                                        title="在右侧输入要求后让 AI 修改这一段"
                                                    >
                                                        <Sparkles size={13} />
                                                        询问 AI
                                                    </button>
                                                    <button
                                                        className="para-action-btn"
                                                        onClick={() => startOaParagraphEdit(paragraphContext)}
                                                        title="直接编辑这一段"
                                                    >
                                                        <Pencil size={13} />
                                                        编辑
                                                    </button>
                                                    <button
                                                        className={`para-action-btn${isStarred ? " active" : ""}`}
                                                        onClick={() => toggleParagraphStar(paraKey)}
                                                        title={isStarred ? "取消星标" : "标记星号"}
                                                    >
                                                        <Star size={13} fill={isStarred ? "currentColor" : "none"} />
                                                        {isStarred ? "已星标" : "星标"}
                                                    </button>
                                                </div>
                                            )}
                                        </div>
                                    );
                                })()
                            ))}
                        </div>
                    ) : (
                        <div style={{ padding: "40px 0", textAlign: "center", color: "var(--ink-faint)", fontSize: "0.85rem" }}>
                            {isGenerating ? (
                                <span style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}><Loader2 size={14} className="spin" /> 正在撰写{oaActiveDoc === "opinion" ? "意见陈述书" : "权利要求修改稿"}...</span>
                            ) : "该文档尚未生成，请先在对话中选择答复策略。"}
                        </div>
                    )}
                </div>
            </div>
        );
    }

    function renderTextWithPropagatedEdits(text: string, paraIdx: number, sourceContext: string): ReactNode {
        const activeCandidates: EditDiff[] = [];
        Object.values(termSuggestions).forEach(suggestion => {
            if (suggestion.candidates) {
                suggestion.candidates.forEach(cand => {
                    const before = String(cand.previousTarget || cand.previousEn || "").trim();
                    const after = String(cand.targetTerm || termValue(cand, cand.targetLanguage)).trim();
                    const sourceTerm = String(cand.sourceTerm || termValue(cand, cand.sourceLanguage)).trim();
                    if ((cand.status === "suggested" || cand.status === "saved") && before && after && sourceTerm) {
                        if (sourceContext.toLowerCase().includes(sourceTerm.toLowerCase()) && text.toLowerCase().includes(after.toLowerCase())) {
                            if (!activeCandidates.some(c => c.after.toLowerCase() === after.toLowerCase())) {
                                activeCandidates.push({ before, after });
                            }
                        }
                    }
                });
            }
        });

        if (activeCandidates.length === 0) {
            return renderTerminologyMarkdown(text, "target", sourceContext);
        }

        return renderParagraphWithDiffs(text, activeCandidates);
    }

    useEffect(() => {
        if (!terminologyAutoSave) return;
        for (const [rawIndex, suggestion] of Object.entries(termSuggestions)) {
            const idx = Number(rawIndex);
            const candidates = suggestion.candidates.filter(candidate =>
                candidate.status === "suggested"
                && candidate.sourceTerm.trim()
                && candidate.targetTerm.trim()
            );
            if (suggestion.loading || candidates.length === 0 || autoSavingTermParagraphsRef.current.has(idx)) {
                continue;
            }
            const batchKey = `${idx}:${candidates.map(candidate => candidate.id).join("|")}`;
            if (failedAutoSaveBatchesRef.current.has(batchKey)) continue;
            autoSavingTermParagraphsRef.current.add(idx);
            void saveCandidatesForParagraph(idx, candidates.map(candidate => candidate.id))
                .then(saved => {
                    if (!saved) failedAutoSaveBatchesRef.current.add(batchKey);
                })
                .finally(() => autoSavingTermParagraphsRef.current.delete(idx));
        }
    }, [terminologyAutoSave, termSuggestions]);

    function renderInteractiveTranslationParagraph(
        idx: number,
        para: string,
        options: { minHeight?: string } = {},
    ): ReactNode {
        const sourceContext = sourceParagraphs[transToSrcMap[idx] ?? idx] ?? sourceParagraphs[idx] ?? "";
        const isActiveTranslation = activeTransIndex === idx;
        const isEditedTranslation = editedParaIndices.has(idx);
        const hasSavedTerm = savedTermParaIndices.has(idx);
        const segment = orderedSegments[idx];
        const draftSeg = segment ? effectiveDraftSegments?.[segment.id] : undefined;
        const isAutoFixed = Boolean(draftSeg?.changes?.length);
        const isRequiresReview = Boolean(draftSeg?.reviewIssues?.length);
        const paragraphContext: CanvasParagraphContext = {
            mode: "translation",
            documentId: readActiveTranslationDoc()?.draftPath || documentKey || "translation:draft",
            documentTitle: translationActiveDocTitle || "译文",
            paragraphIndex: idx,
            paragraphText: displayParagraphs[idx] ?? para,
            sourceText: sourceContext,
        };
        const hasRevision = paragraphRevision?.context.mode === "translation"
            && paragraphRevision.context.documentId === paragraphContext.documentId
            && paragraphRevision.context.paragraphIndex === idx;
        const isRevisionPending = isSameCanvasParagraph(paragraphRevisionPending, paragraphContext);

        const activate = () => {
            if (isRevisionPending) {
                focusTranslationParagraph(idx);
            } else if (isActiveTranslation && editingParagraph !== idx && !hasRevision) {
                startParagraphEdit(idx, displayParagraphs[idx] ?? para);
            } else {
                focusTranslationParagraph(idx);
            }
        };

        return (
            <div
                key={`trans-para-${idx}`}
                className={[
                    "translation-paragraph-block",
                    layoutStyles.block,
                    isGenerating ? "stream-para-fade" : "",
                    isActiveTranslation ? "active" : "",
                    editingParagraph === idx ? "editing" : "",
                    isEditedTranslation ? "edited" : "",
                    hasSavedTerm ? "saved-term" : "",
                    isAutoFixed ? "auto-fixed" : "",
                    isRequiresReview ? "requires-review" : "",
                    isRevisionPending ? "revision-pending" : "",
                    segment ? `segment-${segment.type}` : "",
                    segment?.headingLevel ? `heading-level-${segment.headingLevel}` : "",
                ].filter(Boolean).join(" ")}
                data-trans-idx={idx}
                role="group"
                aria-label={`译文段落 ${idx + 1}`}
                tabIndex={editingParagraph === idx ? undefined : 0}
                style={options.minHeight ? { minHeight: options.minHeight } : undefined}
                onKeyDown={(event) => {
                    if (event.target !== event.currentTarget) return;
                    if (event.key !== "Enter" && event.key !== " ") return;
                    event.preventDefault();
                    activate();
                }}
                onClick={(event) => {
                    if (isInteractiveParagraphTarget(event.target)) {
                        focusTranslationParagraph(idx);
                        return;
                    }
                    activate();
                }}
            >
                <div data-segment-measure>
                    {isRevisionPending && (
                        <div className="canvas-paragraph-revision-pending" role="status" aria-live="polite">
                            <Loader2 size={14} className="spin" />
                            <span>AI 正在修改这一段，其他段落仍可继续查看和编辑</span>
                        </div>
                    )}
                    {hasRevision ? renderCanvasParagraphRevision() : editingParagraph === idx ? (
                        <>
                            <TiptapEditor
                                initialContent={editingParagraphText}
                                onChange={(markdown) => setEditingParagraphText(markdown)}
                                onBlur={() => finishParagraphEdit(idx, editingParagraphText)}
                                terms={[]}
                                onHoverTerm={() => {}}
                            />
                            <div className="translation-edit-hint" aria-hidden="true">
                                <span>正在编辑</span>
                                <em>失焦保存 · Esc 退出</em>
                            </div>
                        </>
                    ) : para ? (
                        <div className={editorStyles.blockContentReadonly} style={{ cursor: "text" }}>
                            {isEditedTranslation && termSuggestions[idx]?.diffs && !hasSavedTerm
                                ? renderParagraphWithDiffs(stripPageBreakMarkers(para), termSuggestions[idx]!.diffs)
                                : renderTextWithPropagatedEdits(stripPageBreakMarkers(para), idx, sourceContext)}
                        </div>
                    ) : (
                        <div style={{ color: "var(--paper-ink-muted)", fontSize: 12 }}>等待该段译文…</div>
                    )}
                    {renderTermSuggestion(idx)}
                    {editingParagraph !== idx && (
                        <>
                            {draftSeg?.changes && draftSeg.changes.length > 0 && (
                                <div style={{
                                    fontSize: "11px",
                                    color: "#059669",
                                    backgroundColor: "rgba(16, 185, 129, 0.08)",
                                    border: "1px solid rgba(16, 185, 129, 0.2)",
                                    borderRadius: "4px",
                                    padding: "6px 10px",
                                    marginTop: "8px",
                                    display: "flex",
                                    flexDirection: "column",
                                    gap: "4px",
                                    textAlign: "left",
                                }}>
                                    <div style={{ fontWeight: 600 }}>✓ 质检已自动修正：</div>
                                    {draftSeg.changes.map((change, changeIndex) => (
                                        <div key={changeIndex} style={{ paddingLeft: "8px", borderLeft: "2px solid rgba(16, 185, 129, 0.3)" }}>
                                            <span style={{ textDecoration: "line-through", color: "#ef4444", marginRight: "6px" }}>{change.before}</span>
                                            <span style={{ fontWeight: 500, color: "#10b981" }}>{change.after}</span>
                                            <span style={{ opacity: 0.7, marginLeft: "8px" }}>({change.reason})</span>
                                        </div>
                                    ))}
                                </div>
                            )}
                            {draftSeg?.reviewIssues && draftSeg.reviewIssues.length > 0 && (
                                <div style={{
                                    fontSize: "11px",
                                    color: "#d97706",
                                    backgroundColor: "rgba(245, 158, 11, 0.08)",
                                    border: "1px solid rgba(245, 158, 11, 0.2)",
                                    borderRadius: "4px",
                                    padding: "6px 10px",
                                    marginTop: "8px",
                                    display: "flex",
                                    flexDirection: "column",
                                    gap: "4px",
                                    textAlign: "left",
                                }}>
                                    <div style={{ fontWeight: 600 }}>⚠ 质检待确认问题：</div>
                                    {draftSeg.reviewIssues.map((issue, issueIndex) => (
                                        <div key={issueIndex} style={{ paddingLeft: "8px", borderLeft: "2px solid rgba(245, 158, 11, 0.3)" }}>
                                            <span>{issue.message}</span>
                                        </div>
                                    ))}
                                </div>
                            )}
                        </>
                    )}
                </div>
                {isActiveTranslation && editingParagraph !== idx && !hasRevision && !isRevisionPending && (
                    <div className="para-action-bar" onClick={(event) => event.stopPropagation()}>
                        <button className="para-action-btn" type="button" onClick={() => onDiscuss?.(paragraphContext)} title="在右侧输入要求后让 AI 调整这段译文">
                            <Sparkles size={13} /> 询问 AI
                        </button>
                        <button className="para-action-btn" type="button" onClick={() => startParagraphEdit(idx, displayParagraphs[idx] ?? para)} title="直接编辑这段译文">
                            <Pencil size={13} /> 编辑
                        </button>
                    </div>
                )}
            </div>
        );
    }

    function renderTranslationView() {
        if (translationViewMode === "layout" && translationLayout && canRenderTranslationLayout) {
            return (
                <TranslationLayoutView
                    layout={translationLayout}
                    segmentIndexById={layoutSegmentIndexById}
                    targetTexts={displayParagraphs}
                    activeSourceIndex={activeSourceIndex}
                    activeTargetIndex={activeTransIndex}
                    onSelectSourceBlock={focusSourceParagraph}
                    renderTargetBlock={(idx) => renderInteractiveTranslationParagraph(idx, displayParagraphs[idx] ?? "")}
                />
            );
        }
        const sourceRenderBlocks = buildRenderBlocks(sourceParagraphs, sourceBreaks);
        const translatedRenderBlocks = buildRenderBlocks(displayParagraphs, displayBreaks);
        const showSourcePane = translationViewMode !== "target";
        const showTargetPane = translationViewMode !== "source";
        if (useVirtualizedTranslation) {
            return (
                <div className={`translation-canvas view-${translationViewMode}${isExpanded ? " expanded" : ""}`} style={{ display: "flex", flex: 1, minHeight: 0, overflow: "hidden" }}>
                    <VirtualizedTranslationCanvas
                        count={orderedSegments.length}
                        mode={translationViewMode as "compare" | "source" | "target"}
                        renderSource={(idx) => {
                            const segment = orderedSegments[idx];
                            const para = sourceParagraphs[idx] ?? segment?.source ?? "";
                            const startsPage = segment?.pageNumber && (idx === 0 || orderedSegments[idx - 1]?.pageNumber !== segment.pageNumber);
                            return (
                                <div
                                    data-para-idx={idx}
                                    onClick={() => focusSourceParagraph(idx)}
                                    className={[
                                        "translation-source-block",
                                        layoutStyles.block,
                                        segment ? `segment-${segment.type}` : "",
                                        segment?.headingLevel ? `heading-level-${segment.headingLevel}` : "",
                                        activeSourceIndex === idx ? "active" : "",
                                    ].filter(Boolean).join(" ")}
                                    style={{ minHeight: "100%" }}
                                >
                                    {startsPage ? <div style={{ fontSize: 11, color: "var(--paper-ink-muted)", marginBottom: 6 }}>第 {segment.pageNumber} 页</div> : null}
                                    <div>{renderTerminologyMarkdown(stripPageBreakMarkers(para), "source")}</div>
                                </div>
                            );
                        }}
                        renderTarget={(idx) => renderInteractiveTranslationParagraph(idx, displayParagraphs[idx] ?? "", { minHeight: "100%" })}
                    />
                </div>
            );
        }
        return (
            <div className={`translation-canvas view-${translationViewMode}${isExpanded ? " expanded" : ""}`} style={{ display: "flex", flexDirection: "row", flex: 1, overflow: "hidden", minHeight: 0 }}>
                {showSourcePane && (
                    <div
                        className={`source-pane translation-pane translation-source-pane ${layoutStyles.pane}`}
                        ref={sourcePaneRef}
                        onScroll={() => handleScroll("left")}
                        style={{
                            flex: 1,
                            minWidth: 0,
                            overflowY: "auto",
                            overflowX: "hidden",
                            display: "flex",
                            flexDirection: "column"
                        }}
                    >
                        <div className={`translation-pane-heading source ${layoutStyles.paneHeading}`}>
                            <span />
                            原文 Source
                        </div>
                        {(sourceParagraphs.length > 0 || sourceFullMarkdown.trim()) ? (
                            <div style={{ flex: 1, minWidth: 0 }}>
                                {renderSourceAsFullMarkdown ? (
                                    <div className={`translation-source-block structural-markdown-block ${layoutStyles.block}`}>
                                        {renderTerminologyMarkdown(stripPageBreakMarkers(sourceFullMarkdown), "source")}
                                    </div>
                                ) : sourceRenderBlocks.map((block, blockIndex) => {
                                    if (block.kind === "page_break") {
                                        return <PageBreakCard key={`source-break-${blockIndex}-${block.position}`} pageNumber={block.pageNumber} />;
                                    }
                                    const para = block.text;
                                    const idx = block.paragraphIndex;
                                    const segment = orderedSegments[idx];
                                    return (
                                        <div
                                            key={`source-para-${idx}`}
                                            data-para-idx={idx}
                                            onClick={() => focusSourceParagraph(idx)}
                                            className={[
                                                "translation-source-block",
                                                layoutStyles.block,
                                                segment ? `segment-${segment.type}` : "",
                                                segment?.headingLevel ? `heading-level-${segment.headingLevel}` : "",
                                                activeSourceIndex === idx ? "active" : "",
                                            ].filter(Boolean).join(" ")}
                                        >
                                            <div data-segment-measure>
                                                {renderTerminologyMarkdown(stripPageBreakMarkers(para), "source")}
                                            </div>
                                        </div>
                                    );
                                })}
                            </div>
                        ) : (
                            <TranslationPanePending side="source" active={isGenerating} />
                        )}
                    </div>
                )}
                
                {showTargetPane && <div
                    ref={transPaneRef}
                    className={`translation-pane translation-target-pane ${layoutStyles.pane}`}
                    onScroll={() => handleScroll("right")}
                    style={{ display: "flex", flexDirection: "column", flex: 1, minWidth: 0, overflowY: "auto", overflowX: "hidden", position: "relative" }}
                >
                    {isTranslation && (
                        <div className={`translation-pane-heading target ${layoutStyles.paneHeading}`} style={{ display: "flex", alignItems: "center", width: "100%", justifyContent: "flex-start", gap: "8px" }}>
                            {isExpanded && <span />}
                            译文 Translation
                            {translationProgress && translationProgress.done > 0 && (
                                <em>
                                    {translationProgress.done}/{translationProgress.total} ({translationProgress.percent}%)
                                </em>
                            )}
                        </div>
                    )}
                    {isTranslation && translationProgress && translationProgress.done === 0 && translationProgress.total > 0 && (
                        <div className="segment-parsed-banner">
                            <div className="banner-left">
                                <div className="banner-icon">✓</div>
                                <span className="banner-label">解析完成</span>
                            </div>
                            <div className="banner-right">
                                翻译进度 0/{translationProgress.total}
                            </div>
                        </div>
                    )}
                    {isTranslation && qaStats.status === "in_progress" && (
                        <div style={{
                            margin: "0 0 16px 0",
                            padding: "10px 16px",
                            borderRadius: "12px",
                            background: "linear-gradient(135deg, rgba(59,130,246,0.08) 0%, rgba(59,130,246,0.03) 100%)",
                            border: "1px solid rgba(59, 130, 246, 0.15)",
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "space-between",
                            boxShadow: "0 4px 12px rgba(59, 130, 246, 0.03)",
                            backdropFilter: "blur(4px)"
                        }}>
                            <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                                <span className="spin" style={{ color: "#3b82f6", display: "inline-block" }}>↻</span>
                                <span style={{ fontSize: "0.8rem", fontWeight: 600, color: "var(--paper-ink-strong)" }}>专利译文智能质检中...</span>
                            </div>
                            <span style={{ fontSize: "0.72rem", color: "var(--paper-ink-muted)" }}>正在交叉校验指代一致性与术语漂移</span>
                        </div>
                    )}
                    {isTranslation && qaStats.status === "failed" && (
                        <div style={{
                            margin: "0 0 16px 0",
                            padding: "10px 16px",
                            borderRadius: "12px",
                            background: "linear-gradient(135deg, rgba(239,68,68,0.08) 0%, rgba(239,68,68,0.03) 100%)",
                            border: "1px solid rgba(239, 68, 68, 0.15)",
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "space-between",
                            boxShadow: "0 4px 12px rgba(239, 68, 68, 0.03)",
                            backdropFilter: "blur(4px)"
                        }}>
                            <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                                <span style={{ color: "#ef4444", fontSize: "1rem" }}>⚠️</span>
                                <span style={{ fontSize: "0.8rem", fontWeight: 600, color: "var(--paper-ink-strong)" }}>智能质检未完成</span>
                            </div>
                            <span style={{ fontSize: "0.72rem", color: "var(--paper-ink-muted)" }}>质检分析执行时遇到了异常错误</span>
                        </div>
                    )}
                    {isTranslation && qaStats.status === "complete" && (
                        <div style={{
                            margin: "0 0 16px 0",
                            padding: "10px 16px",
                            borderRadius: "12px",
                            background: "linear-gradient(135deg, rgba(16,185,129,0.08) 0%, rgba(16,185,129,0.03) 100%)",
                            border: "1px solid rgba(16, 185, 129, 0.15)",
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "space-between",
                            boxShadow: "0 4px 12px rgba(16, 185, 129, 0.03)",
                            backdropFilter: "blur(4px)"
                        }}>
                            <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                                <span style={{ color: "#10b981", fontSize: "1rem" }}>✓</span>
                                <span style={{ fontSize: "0.8rem", fontWeight: 600, color: "var(--paper-ink-strong)" }}>智能质检完成</span>
                            </div>
                            <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
                                <span style={{
                                    fontSize: "0.72rem",
                                    fontWeight: 500,
                                    color: "#10b981",
                                    backgroundColor: "rgba(16, 185, 129, 0.1)",
                                    padding: "2px 6px",
                                    borderRadius: "4px"
                                }}>
                                    自动修正 {qaStats.autoFixes} 处
                                </span>
                                <span style={{
                                    fontSize: "0.72rem",
                                    fontWeight: 500,
                                    color: qaStats.reviewIssues > 0 ? "#f59e0b" : "#888",
                                    backgroundColor: qaStats.reviewIssues > 0 ? "rgba(245, 158, 11, 0.1)" : "rgba(120, 120, 120, 0.1)",
                                    padding: "2px 6px",
                                    borderRadius: "4px"
                                }}>
                                    待确认 {qaStats.reviewIssues} 处
                                </span>
                            </div>
                        </div>
                    )}
                    {(draft || displayParagraphs.length > 0 || displayBreaks.length > 0) ? (
                        <div style={{ flex: 1, minWidth: 0 }}>
                            <div className={`doc-markdown translation-doc-markdown ${layoutStyles.compactDoc}`} style={{ fontSize: "0.88rem", color: "var(--ink)" }}>
                                {renderTargetAsFullMarkdown ? (
                                    <div className={`translation-paragraph-block structural-markdown-block ${layoutStyles.block}`}>
                                        {renderTerminologyMarkdown(stripPageBreakMarkers(translationFullMarkdown), "target", sourceFullMarkdown)}
                                    </div>
                                ) : translatedRenderBlocks.map((block, blockIndex) => {
                                    if (block.kind === "page_break") {
                                        return <PageBreakCard key={`trans-break-${blockIndex}-${block.position}`} pageNumber={block.pageNumber} />;
                                    }
                                    return renderInteractiveTranslationParagraph(block.paragraphIndex, block.text);
                                })}
                            </div>
                        </div>
                    ) : (
                        <TranslationPanePending
                            side="target"
                            sourceReady={sourceParagraphs.length > 0 || Boolean(sourceFullMarkdown.trim())}
                            active={isGenerating}
                        />
                    )}
                    {isGenerating && draft && (
                        <span className="typewriter-caret" />
                    )}
                </div>}
            </div>
        );
    }

    /** Render standard document view for both drafting and translation */
    function renderContent() {
        if (isOaDrafting) {
            return renderOaView();
        }
        if (canvasIntent === "translation" || isTranslation) {
            return renderTranslationView();
        }
        if (hasCanvasArtifacts) {
            // Generic canvas artifacts (write_canvas_artifacts with a non-OA
            // intent, e.g. contract drafts / legal opinions) reuse the tabbed
            // artifacts view — without it they would render an empty draft.
            return renderOaView();
        }
        return (
            <div className="doc-content" style={{ display: "flex", flexDirection: "column", height: "100%", position: "relative" }}>
                {renderDraftContent(isTranslation ? displayParagraphs.join("\n\n") : draft)}
                {isGenerating && (
                    <div className="doc-generating-overlay">
                        <Loader2 size={14} className="spin" />
                        Translating...
                    </div>
                )}
            </div>
        );
    }

    return (
        <aside 
            className="artifacts-panel" 
            style={isExpanded ? {
                position: "absolute",
                inset: 0,
                zIndex: 100,
                width: "100%",
                height: "100%",
                background: "#fffdf8",
                borderLeft: "none",
                display: "flex",
                flexDirection: "column"
            } : (!isExpanded && syncHeight ? { minHeight: syncHeight } : undefined)}
        >
            {/* Header */}
            <div className="artifacts-header">
                <div className="art-icon">
                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="var(--brand)" strokeWidth="2">
                        <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                        <polyline points="14 2 14 8 20 8" />
                    </svg>
                </div>
                <span className="art-name">{canvasDisplayName}</span>
                <span className={`art-indicator${isGenerating ? " live" : ""}`} title={isGenerating ? "Generating" : "Ready"} />
                {!isGenerating && saveStatus !== "idle" && (
                    <span className={`canvas-save-indicator ${saveStatus}`}>
                        {saveStatus === "saving" ? "草稿同步中" : saveStatus === "error" ? "草稿未同步" : "草稿已同步"}
                    </span>
                )}

                {translationManifest && translationManifest.documents && translationManifest.documents.length > 1 && (
                    <div className="oa-tab-bar" style={{ display: "flex", overflowX: "auto", marginLeft: 16 }}>
                        {translationManifest.documents.map((doc: any) => {
                            const isActive = doc.title === translationActiveDocTitle;
                            return (
                                <button
                                    key={doc.id}
                                    className={`oa-tab ${isActive ? "active" : ""}`}
                                    onClick={() => onSelectTranslationDoc?.(doc.id)}
                                    style={{ flexShrink: 0, height: 28, padding: "0 10px", fontSize: "0.78rem" }}
                                    title={doc.title}
                                >
                                    <FileText size={13} />
                                    <span>{doc.title}</span>
                                </button>
                            );
                        })}
                    </div>
                )}

                {isTranslation ? (
                    <div className="artifacts-tabs translation-view-tabs" role="tablist" aria-label="翻译视图">
                        {([
                            ...(canRenderTranslationLayout ? ([["layout", "版式还原"]] as const) : []),
                            ["compare", "原译对照"],
                            ["source", "原文"],
                            ["target", "译文"],
                        ] as const).map(([mode, label]) => (
                            <button
                                key={mode}
                                role="tab"
                                aria-selected={translationViewMode === mode}
                                className={`art-tab${translationViewMode === mode ? " active" : ""}`}
                                onClick={() => { setActiveTab("document"); setTranslationViewMode(mode); }}
                            >
                                {label}
                            </button>
                        ))}
                    </div>
                ) : (
                    <div className="artifacts-tabs">
                        <button className={`art-tab${activeTab === "document" ? " active" : ""}`} onClick={() => setActiveTab("document")}>
                            正文
                        </button>
                        <button className={`art-tab${activeTab === "sources" ? " active" : ""}`} onClick={() => setActiveTab("sources")}>
                            参考 {sourceBlocks.length > 0 && `(${sourceBlocks.length})`}
                        </button>
                    </div>
                )}
                
                <div style={{ flex: 1 }} />

                {activeTab === "document" && isTranslation && (
                    <button
                        className={`art-header-command term-auto-save-toggle${terminologyAutoSave ? " active" : ""}`}
                        type="button"
                        aria-pressed={terminologyAutoSave}
                        onClick={() => {
                            failedAutoSaveBatchesRef.current.clear();
                            setTerminologySaveError(null);
                            setTerminologyAutoSave(value => !value);
                        }}
                        title={`术语自动保存：${terminologyAutoSave ? "已开启" : "已关闭"}`}
                    >
                        <Sparkles size={13} />
                        <span>自动</span>
                    </button>
                )}

                {activeTab === "document" && isTranslation && pendingSuggestionCount() > 0 && (
                    <button
                        className={`art-header-command term-manual-save${!terminologyAutoSave ? " active" : ""}`}
                        type="button"
                        disabled={terminologyAutoSave || bulkSavingTerms}
                        onClick={() => void saveAllSuggestedTerms()}
                        title={terminologyAutoSave ? "术语自动保存已开启" : "手动保存检测到的术语修改"}
                    >
                        <BookOpen size={14} />
                        <span>{pendingSuggestionCount()}</span>
                    </button>
                )}

                {activeTab === "document" && (
                    <div className="art-export-menu">
                        <button
                            className="art-header-command"
                            type="button"
                            disabled={!exportContent || isGenerating}
                            onClick={() => setExportFormatMenuOpen(!exportFormatMenuOpen)}
                            onBlur={() => setTimeout(() => setExportFormatMenuOpen(false), 200)}
                            title="导出文件"
                            aria-label="导出文件"
                        >
                            <Download size={14} />
                            <ChevronDown size={11} />
                        </button>
                        {exportFormatMenuOpen && (
                            <div className="art-export-dropdown">
                                <button className="dropdown-item" onMouseDown={(event) => { event.preventDefault(); setExportFormatMenuOpen(false); void exportDraftFile("docx"); }}>导出为 Word</button>
                                <button className="dropdown-item" onMouseDown={(event) => { event.preventDefault(); setExportFormatMenuOpen(false); void exportDraftFile("pdf"); }}>导出为 PDF</button>
                                <div className="art-export-divider" />
                                <div className="art-export-label">专利局格式</div>
                                {PATENT_OFFICE_EXPORT_OPTIONS.map((office) => (
                                    <div className="art-export-office" key={office.value}>
                                        <span>{office.label}</span>
                                        <button className="dropdown-item" onMouseDown={(event) => { event.preventDefault(); setExportFormatMenuOpen(false); void exportDraftFile("docx", office.value); }}>Word</button>
                                        <button className="dropdown-item" onMouseDown={(event) => { event.preventDefault(); setExportFormatMenuOpen(false); void exportDraftFile("pdf", office.value); }}>PDF</button>
                                    </div>
                                ))}
                            </div>
                        )}
                    </div>
                )}

                {/* Expand / Collapse button */}
                <button
                    className={`art-expand-btn${translationCompareReady ? " translation-compare-ready" : ""}${isExpanded ? " active" : ""}`}
                    onClick={() => {
                        // Expanded translation review is most useful in the
                        // aligned source-target comparison view.
                        if (isTranslation && !isExpanded) {
                            setActiveTab("document");
                            setTranslationViewMode(canRenderTranslationLayout ? "layout" : "compare");
                        }
                        setIsExpanded(v => !v);
                    }}
                    title={isExpanded ? "Restore panel" : "Expand to full screen"}
                    aria-label={isExpanded ? "Restore panel" : "Expand to full screen"}
                >
                    {isExpanded ? (
                        /* Collapse icon — two arrows pointing inward */
                        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                            <polyline points="4 14 10 14 10 20" />
                            <polyline points="20 10 14 10 14 4" />
                            <line x1="10" y1="14" x2="3" y2="21" />
                            <line x1="21" y1="3" x2="14" y2="10" />
                        </svg>
                    ) : translationCompareReady ? (
                        <BookOpen size={14} />
                    ) : (
                        /* Expand icon — two arrows pointing outward */
                        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                            <polyline points="15 3 21 3 21 9" />
                            <polyline points="9 21 3 21 3 15" />
                            <line x1="21" y1="3" x2="14" y2="10" />
                            <line x1="3" y1="21" x2="10" y2="14" />
                        </svg>
                    )}
                </button>

                {onClose && (
                    <button className="art-close-btn" onClick={onClose} title="Close canvas" aria-label="Close canvas">
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                            <line x1="18" y1="6" x2="6" y2="18" />
                            <line x1="6" y1="6" x2="18" y2="18" />
                        </svg>
                    </button>
                )}
            </div>

            {/* Body */}
            <div className="artifacts-body" ref={previewRef}>
                {!isContentReady ? (
                    <div className="canvas-skeleton-body" aria-label="加载中">
                        <div className="canvas-skeleton-toolbar">
                            <div className="canvas-skel-pill" style={{ width: "80px" }} />
                            <div className="canvas-skel-pill" style={{ width: "60px" }} />
                            <div className="canvas-skel-pill" style={{ width: "100px" }} />
                        </div>
                        {[90, 75, 85, 60, 70, 50, 80, 65].map((w, i) => (
                            <div key={i} className="canvas-skel-line" style={{ width: `${w}%`, animationDelay: `${i * 0.1}s` }} />
                        ))}
                    </div>
                ) : (isTranslation || activeTab === "document") ? (
                    (isTranslation || isOaDrafting || hasCanvasArtifacts) ? (
                        renderContent()
                    ) : (
                    <div className="doc-preview">
                        {isGenerating && (
                            <div className="doc-generating-overlay">
                                <Loader2 size={14} className="spin" />
                                Drafting...
                            </div>
                        )}

                        {!draft && isGenerating && (
                            <div style={{ display: "flex", flexDirection: "column", gap: "10px", marginTop: "48px" }}>
                                {[80, 65, 90, 45, 70].map((w, i) => (
                                    <div key={i} style={{ height: "12px", borderRadius: "4px", background: "var(--bg-elevated)", width: `${w}%`, animation: `badge-pulse 1.5s ${i * 0.2}s infinite` }} />
                                ))}
                            </div>
                        )}

                        {draft && (
                            <div
                                className="doc-preview-content"
                                style={{
                                    minHeight: estimatedHeight ? `${estimatedHeight}px` : undefined,
                                    padding: '16px',
                                }}
                            >
                                {renderDraftContent(draft)}
                                {isGenerating && <span className="typewriter-caret" />}
                            </div>
                        )}
                    </div>
                    )
                ) : (
                    <div className="sources-body">
                        {!referenceContent ? (
                            <div className="sources-empty">
                                {isGenerating ? "正在整理参考内容..." : "暂无参考内容。"}
                            </div>
                        ) : referenceContent.startsWith("__LAZY_DOC__:") ? (
                            <div className="source-markdown-body" style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', height: '100%', color: 'var(--ink-muted)' }}>
                                <Loader2 className="spin" size={24} style={{ marginRight: 8 }} />
                                正在加载源文档...
                            </div>
                        ) : (
                            <div className="source-markdown-body">
                                <AsyncMarkdown
                                    content={preprocessMarkdownMath(referenceContent)}
                                    remarkPlugins={[remarkGfm]}
                                    rehypePlugins={[rehypeRaw, [rehypeSanitize, generalSanitizeSchema]]}
                                    components={{ code: MarkdownCodeBlock }}
                                />
                            </div>
                        )}
                    </div>
                )}
            </div>
            
            {/* Status Bar */}
            <div className="artifacts-status-bar" style={{
                display: "flex", justifyContent: "space-between", alignItems: "center",
                padding: "8px 16px", background: "var(--bg-base)", borderTop: "1px solid var(--border)",
                fontSize: "0.75rem", color: "var(--ink-faint)"
            }}>
                <div style={{ display: "flex", gap: "16px" }}>
                    <span className={isTranslation && terminologyCount > 0 ? "term-status-active" : ""}>
                        {isTranslation && terminologyCount > 0 && <BookOpen size={11} style={{ marginRight: 4, verticalAlign: "-1px" }} />}
                        术语库: {terminologyStatus === "idle" || terminologyStatus === "loading" ? <strong>同步中</strong> : <><strong style={{ color: isTranslation && terminologyCount > 0 ? "#6d28d9" : "var(--ink-muted)" }}>{terminologyCount}</strong> 条{isTranslation && terminologyCount > 0 && " 已启用"}</>}
                    </span>
                </div>
                <span>{`${statusBarCharCount} 字`}</span>
            </div>

            <style>{`
                .artifacts-panel .dropdown-item {
                    display: block; width: 100%; text-align: left; padding: 6px 10px; background: none; border: none; font-size: 0.8rem; color: var(--ink); cursor: pointer; border-radius: 4px; transition: background 0.15s;
                }
                .artifacts-panel .dropdown-item:hover { background: var(--bg-hover); color: var(--brand); }
            `}</style>
        </aside>
    );
}
