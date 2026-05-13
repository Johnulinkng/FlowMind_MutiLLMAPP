"use client";

import { cloneElement, isValidElement, useState, useEffect, useRef, useMemo, type ReactNode } from "react";
import dynamic from "next/dynamic";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import rehypeRaw from "rehype-raw";
import rehypeSanitize, { defaultSchema } from "rehype-sanitize";
import { isOaDraftingIntent, parseCanvasArtifacts, resolveOaDualDocsFromVfs } from "@/lib/canvas-artifacts";
import { useStreamingLayout } from "@/lib/canvas-layout/useStreamingLayout";
import { parsePageBreakAnnotatedText, stripPageBreakMarkers, type ParsedPageBreak } from "@/lib/page-breaks";
import { BookOpen, Check, ChevronDown, ChevronUp, Download, EyeOff, MessageSquare, Pencil, Star, X } from "lucide-react";

const riskSanitizeSchema = {
    ...defaultSchema,
    tagNames: [...(defaultSchema.tagNames || []), "mark"],
    attributes: {
        ...(defaultSchema.attributes || {}),
        mark: [
            ...((defaultSchema.attributes?.mark as any[]) || []),
            ["risk", /^(safe|warn|danger)$/],
        ],
    },
} as unknown as Parameters<typeof rehypeSanitize>[0];

const MonacoEditor = dynamic(() => import('@monaco-editor/react').then(mod => mod.Editor), {
    ssr: false,
    loading: () => <div style={{padding: '20px', textAlign: 'center', color: 'var(--ink-muted)'}}><span className="spin">↻</span> Loading Monaco...</div>
});

const MonacoDiffEditor = dynamic(() => import('@monaco-editor/react').then(mod => mod.DiffEditor), {
    ssr: false,
    loading: () => <div style={{padding: '20px', textAlign: 'center', color: 'var(--ink-muted)'}}><span className="spin">↻</span> Loading Monaco Diff...</div>
});

interface ArtifactsPanelProps {
    caseId?: string | null;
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
    segments?: { id: string; order: number; type: "heading" | "paragraph" | "list_item" | "table_row"; source?: string }[];
    /** Structured translated segments emitted by backend segmented translation pipeline */
    draftSegments?: Record<string, { id: string; order: number; target: string; batchId: string }>;
    /** Translation progress for segmented pipeline */
    translationProgress?: { done: number; total: number; percent: number } | null;
    /** Close handler — allows user to dismiss the canvas */
    onClose?: () => void;
    /** All VFS files — used for OA dual-document tabs (opinion_response.txt / claims_amendment.txt) */
    vfsFiles?: Record<string, string>;
    /** Callback when user clicks "Discuss" on a paragraph — sends text to chat input */
    onDiscuss?: (paragraphText: string) => void;
}

type ParagraphBlock = { kind: "paragraph"; paragraphIndex: number; text: string };
type PageBreakBlock = { kind: "page_break"; pageNumber: number | null; position: number };
type RenderBlock = ParagraphBlock | PageBreakBlock;
type TermEntry = { id?: string; _id?: string; zh: string; en: string; domain?: string; source?: string };
type EditDiff = { before: string; after: string };
type TermCandidate = {
    id: string;
    zh: string;
    en: string;
    previousEn?: string;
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

export function ArtifactsPanel({ caseId, draft, sources, sourceDocText, isGenerating, syncHeight, canvasIntent, segments, draftSegments, translationProgress, onClose, vfsFiles, onDiscuss }: ArtifactsPanelProps) {
    const MAX_TRANSLATION_EDIT_HEIGHT = 320;
    const [activeTab, setActiveTab] = useState<"document" | "sources">("document");
    const [editorMode, setEditorMode] = useState<"preview" | "monaco" | "diff">("preview");
    const [editedDraft, setEditedDraft] = useState<string>("");
    const [copied, setCopied] = useState(false);
    const [isExpanded, setIsExpanded] = useState(false);
    const previewRef = useRef<HTMLDivElement>(null);

    // OA dual-tab state — for switching between opinion_response.txt and claims_amendment.txt
    const [oaActiveDoc, setOaActiveDoc] = useState<"opinion" | "claims">("opinion");
    const [activeArtifactId, setActiveArtifactId] = useState<string | null>(null);
    // Paragraph click action bar state
    const [activeParaIdx, setActiveParaIdx] = useState<number | null>(null);
    const [starredParaKeys, setStarredParaKeys] = useState<Set<string>>(new Set());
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
    // Which paragraph is currently being edited in textarea
    const [editingParagraph, setEditingParagraph] = useState<number | null>(null);
    const [editStartSnapshots, setEditStartSnapshots] = useState<Record<number, string>>({});
    const [termSuggestions, setTermSuggestions] = useState<Record<number, ParagraphTermSuggestion>>({});
    const [openSuggestionIndex, setOpenSuggestionIndex] = useState<number | null>(null);
    const [savedTermParaIndices, setSavedTermParaIndices] = useState<Set<number>>(new Set());
    const [bulkSavingTerms, setBulkSavingTerms] = useState(false);

    // Track which paragraphs have been edited to highlight them
    const [editedParaIndices, setEditedParaIndices] = useState<Set<number>>(new Set());

    // Personal terminology glossary.
    const [terminologyTerms, setTerminologyTerms] = useState<TermEntry[]>([]);
    useEffect(() => {
        fetch("/api/v1/terminology", { credentials: "include" })
            .then(res => res.json())
            .then(data => {
                if (data && data.terms) {
                    setTerminologyTerms(data.terms);
                }
            })
            .catch(() => {});
    }, []);
    const terminologyCount = terminologyTerms.length;

    // Export dropdown state
    const [exportFormatMenuOpen, setExportFormatMenuOpen] = useState(false);

    // Text-selection floating menu state
    const [selectionMenu, setSelectionMenu] = useState<{
        text: string;
        x: number;
        y: number;
        saving: boolean;
        saved: boolean;
    } | null>(null);

    // Detect translation intent
    const isTranslation = canvasIntent === "translation" || canvasIntent?.includes("translat");
    // Detect OA drafting intent
    const isOaDrafting = isOaDraftingIntent(canvasIntent);
    const parsedCanvasArtifacts = useMemo(() => parseCanvasArtifacts(vfsFiles?.["canvas_artifacts.json"]), [vfsFiles]);
    const canvasArtifacts = parsedCanvasArtifacts?.artifacts ?? [];
    const hasCanvasArtifacts = !isTranslation && !isOaDrafting && canvasArtifacts.length > 0;
    const activeArtifact = useMemo(() => {
        if (canvasArtifacts.length === 0) return null;
        return canvasArtifacts.find((artifact) => artifact.id === activeArtifactId) ?? canvasArtifacts[0]!;
    }, [canvasArtifacts, activeArtifactId]);
    const oaDocs = useMemo(() => resolveOaDualDocsFromVfs(vfsFiles), [vfsFiles]);
    const opinionDoc = oaDocs.opinionResponse;
    const claimsDoc = oaDocs.claimsAmendment;
    const currentOaDoc = oaActiveDoc === "opinion" ? opinionDoc : claimsDoc;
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
    const orderedSegments = useMemo(() => {
        if (!segments || segments.length === 0) return [];
        return [...segments].sort((a, b) => a.order - b.order);
    }, [segments]);
    const segmentedMode = isTranslation && orderedSegments.length > 0;

    // Translation pane data:
    //   LEFT  pane = sourceDocText  (original document text, fetched from API gateway → VFS source.txt)
    //   RIGHT pane = draft          (translation output written by LLM to draft.txt — should be pure target language)
    // No fallback parsing — each column has a single source of truth.

    // Helper to normalize lists so they don't break paragraph chunking parity
    const normalizeSpacing = (text: string) => {
        if (!text) return "";
        let t = text.replace(/\r\n/g, "\n");
        // Remove empty lines between Markdown bullet lists (*, -, +)
        t = t.replace(/^([ \t]*[-*+]\s+[^\n]+)\n+(?=[ \t]*[-*+]\s+)/gm, "$1\n");
        // Remove empty lines between numbered lists (1. )
        t = t.replace(/^([ \t]*\d+\.\s+[^\n]+)\n+(?=[ \t]*\d+\.\s+)/gm, "$1\n");
        // Remove empty lines between Chinese numbered lists (一、, （一）)
        t = t.replace(/^([ \t]*[一二三四五六七八九十]+\s*[、）\.]\s+[^\n]+)\n+(?=[ \t]*[一二三四五六七八九十]+\s*[、）\.]\s+)/gm, "$1\n");
        return t;
    };

    function cleanTranslationText(text: string): string {
        if (!text) return "";
        const withoutLineNumbers = text.replace(/^(?:\s*\d+[\s:\|]+)(.*)/gm, "$1").replace(/^(?:\s*\d+\s+)(.*)/gm, "$1");
        return normalizeSpacing(withoutLineNumbers);
    }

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
        const cleanedDraft = cleanTranslationText(draft);
        return parsePageBreakAnnotatedText(cleanedDraft);
    }, [draft]);

    // Sync editable translation text state; render path uses parsedDraft/displayParagraphs.
    useEffect(() => {
        if (!isTranslation) return;
        if (editingParagraph !== null) return; // Pause sync while editing

        if (segmentedMode) {
            const translated = orderedSegments.map((seg) => {
                return stripPageBreakMarkers(cleanTranslationText(draftSegments?.[seg.id]?.target ?? ""));
            });
            setTranslatedParas((prev) => sameStringArray(prev, translated) ? prev : translated);
            setTranslatedBreaks([]);
            return;
        }

        setTranslatedParas((prev) => sameStringArray(prev, parsedDraft.paragraphs) ? prev : parsedDraft.paragraphs);
        setTranslatedBreaks(parsedDraft.breaks);
    }, [draftSegments, isTranslation, editingParagraph, segmentedMode, orderedSegments, parsedDraft]);

    // Split source doc into paragraphs (by blank line or heading boundary)
    const sourceParagraphs = useMemo((): string[] => {
        if (segmentedMode) {
            return orderedSegments.map((s) => s.source ?? "");
        }
        if (!sourceDocText) return [];
        const normalized = normalizeSpacing(sourceDocText);
        return parsePageBreakAnnotatedText(normalized).paragraphs;
    }, [sourceDocText, segmentedMode, orderedSegments]);

    const sourceBreaks = useMemo((): ParsedPageBreak[] => {
        if (segmentedMode || !sourceDocText) return [];
        const normalized = normalizeSpacing(sourceDocText);
        return parsePageBreakAnnotatedText(normalized).breaks;
    }, [sourceDocText, segmentedMode]);

    const displayParagraphs = useMemo((): string[] => {
        if (segmentedMode || editingParagraph !== null) {
            return translatedParas.map((p) => stripPageBreakMarkers(p));
        }
        return parsedDraft.paragraphs.map((p) => stripPageBreakMarkers(p));
    }, [segmentedMode, editingParagraph, translatedParas, parsedDraft]);

    const displayBreaks = useMemo((): ParsedPageBreak[] => {
        if (segmentedMode) return [];
        if (editingParagraph !== null) return translatedBreaks;
        return parsedDraft.breaks;
    }, [segmentedMode, editingParagraph, translatedBreaks, parsedDraft]);

    const sourceLooksChinese = useMemo(() => {
        const sample = sourceParagraphs.join("\n").slice(0, 8000);
        const cjk = (sample.match(/[\u3400-\u9fff]/g) ?? []).length;
        const latin = (sample.match(/[A-Za-z]/g) ?? []).length;
        return cjk >= latin;
    }, [sourceParagraphs]);

    function termForSide(term: TermEntry, side: "source" | "target"): string {
        const sourceField = sourceLooksChinese ? "zh" : "en";
        const targetField = sourceField === "zh" ? "en" : "zh";
        return side === "source" ? term[sourceField] : term[targetField];
    }

    function termTooltip(term: TermEntry): string {
        const meta = [term.domain, term.source].filter(Boolean).join(" / ");
        return `${term.zh} -> ${term.en}${meta ? ` (${meta})` : ""}`;
    }

    function renderTextWithTerminology(text: string, side: "source" | "target"): ReactNode {
        const entries = terminologyTerms
            .map((term) => ({ term, text: termForSide(term, side) }))
            .filter((entry) => entry.text && entry.text.trim().length > 0)
            .sort((a, b) => b.text.length - a.text.length);
        if (entries.length === 0) return text;

        const parts: ReactNode[] = [];
        let cursor = 0;
        while (cursor < text.length) {
            let best: { term: TermEntry; text: string; index: number } | null = null;
            for (const entry of entries) {
                const haystack = /[A-Za-z]/.test(entry.text) ? text.toLowerCase() : text;
                const needle = /[A-Za-z]/.test(entry.text) ? entry.text.toLowerCase() : entry.text;
                const index = haystack.indexOf(needle, cursor);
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

    function enhanceTerminologyChildren(children: ReactNode, side: "source" | "target"): ReactNode {
        if (typeof children === "string") return renderTextWithTerminology(children, side);
        if (Array.isArray(children)) {
            return children.map((child, index) => (
                <span key={index}>{enhanceTerminologyChildren(child, side)}</span>
            ));
        }
        if (isValidElement(children)) {
            return cloneElement(children as React.ReactElement<any>, {}, enhanceTerminologyChildren((children.props as any)?.children, side));
        }
        return children;
    }

    function renderTerminologyMarkdown(content: string, side: "source" | "target") {
        return (
            <ReactMarkdown
                remarkPlugins={[remarkGfm]}
                components={{
                    p: ({ children }) => <p>{enhanceTerminologyChildren(children, side)}</p>,
                    li: ({ children }) => <li>{enhanceTerminologyChildren(children, side)}</li>,
                    span: ({ children }) => <span>{enhanceTerminologyChildren(children, side)}</span>,
                    strong: ({ children }) => <strong>{enhanceTerminologyChildren(children, side)}</strong>,
                    em: ({ children }) => <em>{enhanceTerminologyChildren(children, side)}</em>,
                    td: ({ children }) => <td>{enhanceTerminologyChildren(children, side)}</td>,
                    th: ({ children }) => <th>{enhanceTerminologyChildren(children, side)}</th>,
                }}
            >
                {content}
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
        if (!diffs || diffs.length === 0) return text;
        const searchEntries = diffs
            .map(d => {
                const foundIdx = text.toLowerCase().indexOf(d.after.toLowerCase());
                return { ...d, foundIdx };
            })
            .filter(d => d.foundIdx >= 0)
            .sort((a, b) => a.foundIdx - b.foundIdx);
        if (searchEntries.length === 0) return text;
        const parts: ReactNode[] = [];
        let cursor = 0;
        for (let i = 0; i < searchEntries.length; i++) {
            const entry = searchEntries[i]!;
            if (entry.foundIdx < cursor) continue;
            if (entry.foundIdx > cursor) parts.push(text.slice(cursor, entry.foundIdx));
            parts.push(<span key={`del-${i}`} className="diff-deleted">{entry.before}</span>);
            parts.push(<span key={`ins-${i}`} className="diff-inserted">{entry.after}</span>);
            cursor = entry.foundIdx + entry.after.length;
        }
        if (cursor < text.length) parts.push(text.slice(cursor));
        return <p style={{ margin: "0 0 10px 0", lineHeight: 1.85 }}>{parts}</p>;
    }

    function mergeTerminologyTerms(current: TermEntry[], incoming: TermEntry[]): TermEntry[] {
        const seen = new Set(current.map((term) => `${term.zh}\u0000${term.en}`));
        const next = [...current];
        for (const term of incoming) {
            const key = `${term.zh}\u0000${term.en}`;
            if (seen.has(key)) continue;
            seen.add(key);
            next.push(term);
        }
        return next;
    }

    async function extractTermsForEditedParagraph(idx: number, originalTarget: string, revisedTarget: string, diffs: EditDiff[]) {
        const sourceParagraph = sourceParagraphs[transToSrcMap[idx] ?? idx] ?? sourceParagraphs[idx] ?? "";
        const pending: ParagraphTermSuggestion = {
            paragraphIndex: idx,
            sourceParagraph,
            originalTarget,
            revisedTarget,
            diffs,
            candidates: [],
            loading: true,
        };
        setTermSuggestions(prev => ({ ...prev, [idx]: pending }));

        try {
            const res = await fetch("/api/v1/terminology/extract-edit", {
                method: "POST",
                credentials: "include",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ sourceParagraph, originalTarget, revisedTarget, edits: diffs }),
            });
            if (!res.ok) throw new Error("Term extraction failed");
            const data = await res.json();
            const candidates: TermCandidate[] = (Array.isArray(data?.terms) ? data.terms : [])
                .map((term: any, candIndex: number) => ({
                    id: `${idx}-${Date.now()}-${candIndex}`,
                    zh: String(term.zh || "").trim(),
                    en: String(term.en || "").trim(),
                    previousEn: typeof term.previousEn === "string" ? term.previousEn : undefined,
                    confidence: typeof term.confidence === "number" ? term.confidence : undefined,
                    note: typeof term.note === "string" ? term.note : undefined,
                    status: "suggested" as const,
                }))
                .filter((term: TermCandidate) => term.zh && term.en);

            setTermSuggestions(prev => ({
                ...prev,
                [idx]: { ...pending, candidates, loading: false },
            }));
            if (candidates.length > 0) setOpenSuggestionIndex(idx);
        } catch (err: any) {
            setTermSuggestions(prev => ({
                ...prev,
                [idx]: { ...pending, loading: false, error: err?.message || "Term extraction failed" },
            }));
        }
    }

    function startParagraphEdit(idx: number, para: string) {
        setEditStartSnapshots(prev => ({ ...prev, [idx]: para }));
        setActiveTransIndex(idx);
        setEditingParagraph(idx);
        const mappedSourceIdx = transToSrcMap[idx] ?? -1;
        setActiveSourceIndex(mappedSourceIdx >= 0 ? mappedSourceIdx : null);
    }

    function finishParagraphEdit(idx: number, revisedTarget: string) {
        const originalTarget = editStartSnapshots[idx] ?? displayParagraphs[idx] ?? "";
        const cleanedTarget = revisedTarget.trim();
        setEditStartSnapshots(prev => {
            const next = { ...prev };
            delete next[idx];
            return next;
        });
        if (!cleanedTarget || cleanedTarget === originalTarget.trim()) {
            setEditingParagraph(null);
            return;
        }

        const nextParas = [...displayParagraphs];
        nextParas[idx] = cleanedTarget;
        setTranslatedParas(nextParas);
        setEditingParagraph(null);
        setEditedParaIndices(prev => new Set(prev).add(idx));

        const diffs = buildWordDiffs(originalTarget, cleanedTarget);
        if (diffs.length > 0) {
            void extractTermsForEditedParagraph(idx, originalTarget, cleanedTarget, diffs);
        }
    }

    function updateCandidate(idx: number, candidateId: string, field: "zh" | "en", value: string) {
        setTermSuggestions(prev => {
            const suggestion = prev[idx];
            if (!suggestion) return prev;
            return {
                ...prev,
                [idx]: {
                    ...suggestion,
                    candidates: suggestion.candidates.map(candidate =>
                        candidate.id === candidateId ? { ...candidate, [field]: value } : candidate
                    ),
                },
            };
        });
    }

    function markCandidateSkipped(idx: number, candidateId: string) {
        setTermSuggestions(prev => {
            const suggestion = prev[idx];
            if (!suggestion) return prev;
            return {
                ...prev,
                [idx]: {
                    ...suggestion,
                    candidates: suggestion.candidates.map(candidate =>
                        candidate.id === candidateId ? { ...candidate, status: "skipped" } : candidate
                    ),
                },
            };
        });
    }

    async function saveCandidatesForParagraph(idx: number, candidateIds?: string[]) {
        const suggestion = termSuggestions[idx];
        if (!suggestion) return;
        const idSet = candidateIds ? new Set(candidateIds) : null;
        const candidates = suggestion.candidates.filter(candidate =>
            candidate.status === "suggested" &&
            (!idSet || idSet.has(candidate.id)) &&
            candidate.zh.trim() &&
            candidate.en.trim()
        );
        if (candidates.length === 0) return;

        const res = await fetch("/api/v1/terminology/bulk", {
            method: "POST",
            credentials: "include",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                terms: candidates.map(candidate => ({
                    zh: candidate.zh.trim(),
                    en: candidate.en.trim(),
                    domain: "translation",
                    source: "translation",
                })),
            }),
        });
        if (!res.ok) throw new Error("Failed to save terminology");
        const data = await res.json();
        setTerminologyTerms(prev => mergeTerminologyTerms(prev, data.terms ?? []));
        setSavedTermParaIndices(prev => new Set(prev).add(idx));
        setOpenSuggestionIndex(null);
        setTermSuggestions(prev => {
            const current = prev[idx];
            if (!current) return prev;
            const savedIds = new Set(candidates.map(candidate => candidate.id));
            return {
                ...prev,
                [idx]: {
                    ...current,
                    candidates: current.candidates.map(candidate =>
                        savedIds.has(candidate.id) ? { ...candidate, status: "saved" } : candidate
                    ),
                },
            };
        });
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
                    <span>{saved.length} 个词库词已自动应用</span>
                </div>
            );
        }

        const badgeLabel = suggestion.loading
            ? "提取术语中..."
            : suggestion.error
                ? "术语提取失败"
                : pending.length > 0
                    ? `检测到 ${diffCount} 处术语修改`
                    : saved.length > 0
                        ? `✓ ${saved.length} 个术语已保存`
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
                    <div className="term-suggestion-popover" onMouseDown={(e) => e.stopPropagation()}>
                        {suggestion.error && <div className="term-suggestion-error">{suggestion.error}</div>}
                        {suggestion.loading && <div className="term-suggestion-empty">正在从修改中提取可复用表达...</div>}
                        {!suggestion.loading && allCandidates.length === 0 && (
                            <div className="term-suggestion-empty">这次修改更像语气或格式调整，暂未生成词库项。</div>
                        )}
                        {allCandidates.map(candidate => (
                            <div key={candidate.id} className={`term-flow-card ${candidate.status}`}>
                                <div className="term-flow-row">
                                    <span className="term-flow-chip zh">{candidate.zh}</span>
                                    <span className="term-flow-arrow">→</span>
                                    <span className="term-flow-chip old">{candidate.previousEn || candidate.en}</span>
                                    {candidate.previousEn && (
                                        <>
                                            <span className="term-flow-arrow">→</span>
                                            <span className="term-flow-chip new">{candidate.en}</span>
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
                                            <button type="button" className="term-action-save" onClick={() => void saveCandidatesForParagraph(idx, [candidate.id])}>
                                                <Check size={12} /> 保存到词库
                                            </button>
                                            <button type="button" className="term-action-edit" onClick={() => {
                                                setOpenSuggestionIndex(null);
                                                startParagraphEdit(idx, displayParagraphs[idx] ?? "");
                                            }}>
                                                编辑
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
                            <button className="term-save-all-popover" type="button" onClick={() => void saveCandidatesForParagraph(idx)}>
                                全部保存到词库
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
                    margin: "16px 0 18px",
                    padding: "10px 14px",
                    borderRadius: "10px",
                    border: "1px solid rgba(180, 140, 80, 0.28)",
                    background: "linear-gradient(180deg, #fdf7ea 0%, #f7efe0 100%)",
                    color: "var(--ink-muted)",
                    fontSize: "0.76rem",
                    fontWeight: 700,
                    letterSpacing: "0.06em",
                    textTransform: "uppercase",
                    boxShadow: "0 1px 0 rgba(120, 90, 40, 0.06)",
                }}
            >
                {pageNumber ? `Page ${pageNumber}` : "Page Break"}
            </div>
        );
    }

    function tokenizeForMapping(text: string): string[] {
        const lower = text.toLowerCase();
        const latinTokens = lower.match(/[a-z0-9]+/g) ?? [];
        const cjkTokens = Array.from(lower).filter(ch => /[\u3400-\u9fff]/.test(ch));
        return [...latinTokens, ...cjkTokens];
    }

    function computeSimilarity(a: string, b: string, aPos: number, bPos: number): number {
        const aTokens = tokenizeForMapping(a);
        const bTokens = tokenizeForMapping(b);

        const setA = new Set(aTokens);
        const setB = new Set(bTokens);
        const overlap = [...setA].filter(t => setB.has(t)).length;
        const union = new Set([...setA, ...setB]).size;
        const lexical = union > 0 ? overlap / union : 0;

        const position = 1 - Math.min(1, Math.abs(aPos - bPos));
        return lexical * 0.75 + position * 0.25;
    }

    function buildParagraphMap(fromParas: string[], toParas: string[]): number[] {
        if (fromParas.length === 0) return [];
        if (toParas.length === 0) return fromParas.map(() => -1);

        const map = fromParas.map(() => -1);
        let lowerBound = 0;
        const fromDen = Math.max(1, fromParas.length - 1);
        const toDen = Math.max(1, toParas.length - 1);

        for (let i = 0; i < fromParas.length; i++) {
            let bestScore = -1;
            let bestIdx = -1;
            const fromPos = i / fromDen;

            for (let j = lowerBound; j < toParas.length; j++) {
                const toPos = j / toDen;
                const score = computeSimilarity(fromParas[i] ?? "", toParas[j] ?? "", fromPos, toPos);
                if (score > bestScore) {
                    bestScore = score;
                    bestIdx = j;
                }
            }

            // Weak matches are treated as "no reliable alignment".
            if (bestScore < 0.12) {
                map[i] = -1;
                continue;
            }

            map[i] = bestIdx;
            if (bestIdx >= 0) lowerBound = bestIdx;
        }

        return map;
    }

    useEffect(() => {
        const srcToTrans = segmentedMode
            ? sourceParagraphs.map((_, idx) => (displayParagraphs.length > idx ? idx : -1))
            : buildParagraphMap(sourceParagraphs, displayParagraphs);
        const transToSrc = segmentedMode
            ? displayParagraphs.map((_, idx) => (sourceParagraphs.length > idx ? idx : -1))
            : buildParagraphMap(displayParagraphs, sourceParagraphs);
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

    useEffect(() => {
        if (activeSourceIndex !== null) {
            const srcEl = sourcePaneRef.current?.querySelector<HTMLElement>(`[data-para-idx="${activeSourceIndex}"]`);
            srcEl?.scrollIntoView({ behavior: "smooth", block: "center" });
        }
    }, [activeSourceIndex]);

    useEffect(() => {
        if (activeTransIndex !== null) {
            const safeTransIdx = Math.min(activeTransIndex, Math.max(0, displayParagraphs.length - 1));
            const transEl = transPaneRef.current?.querySelector<HTMLElement>(`[data-trans-idx="${safeTransIdx}"]`);
            transEl?.scrollIntoView({ behavior: "smooth", block: "center" });
        }
    }, [activeTransIndex, displayParagraphs.length]);

    // Handle text selection in translation area → show floating menu
    function handleTranslationMouseUp(e: React.MouseEvent) {
        const selection = window.getSelection();
        const text = selection?.toString().trim() ?? "";
        if (text.length < 2) {
            setSelectionMenu(null);
            return;
        }
        setSelectionMenu({ text, x: e.clientX, y: e.clientY, saving: false, saved: false });
    }

    // Save selected term to knowledge base
    async function saveTermToKB() {
        if (!selectionMenu) return;
        setSelectionMenu(prev => prev ? { ...prev, saving: true } : null);
        try {
            // Detect if selected text is Chinese or English and fill both fields accordingly
            const isChinese = /[\u4e00-\u9fa5]/.test(selectionMenu.text);
            const payload = isChinese
                ? { zh: selectionMenu.text, en: selectionMenu.text, source: "translation" }
                : { zh: selectionMenu.text, en: selectionMenu.text, source: "translation" };
            await fetch("/api/v1/terminology", {
                method: "POST",
                credentials: "include",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(payload),
            });
            setSelectionMenu(prev => prev ? { ...prev, saving: false, saved: true } : null);
            setTimeout(() => setSelectionMenu(null), 1200);
        } catch {
            setSelectionMenu(null);
        }
    }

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
                : (editedDraft || draft);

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
                            <style jsx>{`
                                .oa-table-wrapper { width: 100%; overflow-x: auto; margin-top: 10px; }
                                .legal-table { width: 100%; border-collapse: collapse; text-align: left; font-size: 0.85rem; }
                                .legal-table th, .legal-table td { border: 1px solid var(--border); padding: 8px 12px; }
                                .legal-table th { background: var(--bg-elevated); color: var(--ink); font-weight: 600; }
                                .opinion-type { color: var(--brand); font-weight: 500; }
                                .claim-col { font-family: monospace; }
                            `}</style>
                        </div>
                    );
                }
            } catch (e) {
                // If parsing fails mid-stream or it's just invalid JSON, fall back to string
            }
        }
        const safeText = stripPageBreakMarkers(text);
        return <div className="doc-markdown"><ReactMarkdown remarkPlugins={[remarkGfm]}>{safeText}</ReactMarkdown></div>;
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
                    }}
                >
                    {safeText}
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

    /** Render OA dual-document view with tabs */
    function renderOaView() {
        // If there are dynamic canvas artifacts, render them as tabs
        if (canvasArtifacts.length > 0) {
            const docText = activeArtifact?.content || "";
            const paragraphs = docText.split(/\n{2,}/).filter(Boolean);
            const kindLower = (activeArtifact?.kind || "").toLowerCase();
            const titleLower = (activeArtifact?.title || "").toLowerCase();
            const isClaimsTab = kindLower.includes("claim") || titleLower.includes("权利要求");

            return (
                <div style={{ display: "flex", flexDirection: "column", flex: 1, overflow: "hidden" }}>
                    {/* Dynamic OA Tab bar */}
                    <div className="oa-tab-bar" style={{ display: "flex", overflowX: "auto" }}>
                        {canvasArtifacts.map(artifact => {
                            const artKindLower = artifact.kind.toLowerCase();
                            const artTitleLower = artifact.title.toLowerCase();
                            const isOpinion = artKindLower.includes("opinion") || artTitleLower.includes("意见陈述");
                            const isClaims = artKindLower.includes("claim") || artTitleLower.includes("权利要求");
                            const icon = isOpinion ? "📝" : isClaims ? "📋" : "📄";
                            return (
                                <button
                                    key={artifact.id}
                                    className={`oa-tab ${activeArtifactId === artifact.id ? "active" : ""}`}
                                    onClick={() => setActiveArtifactId(artifact.id)}
                                    style={{ flexShrink: 0 }}
                                >
                                    {icon} {artifact.title}
                                    {artifact.content && <span className="oa-tab-dot" />}
                                </button>
                            );
                        })}
                    </div>

                    {/* Document body with paragraph hover actions */}
                    <div style={{ flex: 1, overflowY: "auto", padding: "24px 20px" }}>
                        {docText ? (
                            <div className="doc-markdown">
                                {paragraphs.map((para, idx) => (
                                    (() => {
                                        const paraKey = `${activeArtifactId}:${idx}:${para.slice(0, 80)}`;
                                        const isActive = activeParaIdx === idx;
                                        const isStarred = starredParaKeys.has(paraKey);

                                        return (
                                            <div
                                                key={paraKey}
                                                className={`oa-paragraph-block${isActive ? " active" : ""}${isStarred ? " starred" : ""}`}
                                                onClick={() => setActiveParaIdx(prev => prev === idx ? null : idx)}
                                                onKeyDown={(e) => {
                                                    if (e.key === "Enter" || e.key === " ") {
                                                        e.preventDefault();
                                                        setActiveParaIdx(prev => prev === idx ? null : idx);
                                                    }
                                                }}
                                                tabIndex={0}
                                                style={{ position: "relative" }}
                                            >
                                                {isClaimsTab ? renderRiskAwareMarkdown(para) : (
                                                    <ReactMarkdown remarkPlugins={[remarkGfm]}>{para}</ReactMarkdown>
                                                )}

                                                {isStarred && (
                                                    <span className="para-star-indicator" title="已标记星号">
                                                        <Star size={13} fill="currentColor" />
                                                    </span>
                                                )}

                                                {/* Paragraph click action bar */}
                                                {isActive && (
                                                    <div className="para-action-bar" onClick={(e) => e.stopPropagation()}>
                                                        <button
                                                            className="para-action-btn"
                                                            onClick={() => onDiscuss?.(para)}
                                                            title="围绕这一段继续探讨"
                                                        >
                                                            <MessageSquare size={13} />
                                                            探讨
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
                                    <span><span className="spin">↻</span> 正在撰写文档...</span>
                                ) : "该文档为空。"}
                            </div>
                        )}
                    </div>
                </div>
            );
        }

        // Fallback to legacy VFS explicit OA docs (if no dynamic artifacts array)
        const docText = currentOaDoc;
        const paragraphs = docText.split(/\n{2,}/).filter(Boolean);
        const isClaimsTab = oaActiveDoc === "claims";

        return (
            <div style={{ display: "flex", flexDirection: "column", flex: 1, overflow: "hidden" }}>
                {/* OA Tab bar */}
                <div className="oa-tab-bar">
                    <button
                        className={`oa-tab ${oaActiveDoc === "opinion" ? "active" : ""}`}
                        onClick={() => setOaActiveDoc("opinion")}
                    >
                        📝 意见陈述书
                        {opinionDoc && <span className="oa-tab-dot" />}
                    </button>
                    <button
                        className={`oa-tab ${oaActiveDoc === "claims" ? "active" : ""}`}
                        onClick={() => setOaActiveDoc("claims")}
                    >
                        📋 权利要求修改稿
                        {claimsDoc && <span className="oa-tab-dot" />}
                    </button>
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

                                    return (
                                        <div
                                            key={paraKey}
                                            className={`oa-paragraph-block${isActive ? " active" : ""}${isStarred ? " starred" : ""}`}
                                            onClick={() => setActiveParaIdx(prev => prev === idx ? null : idx)}
                                            onKeyDown={(e) => {
                                                if (e.key === "Enter" || e.key === " ") {
                                                    e.preventDefault();
                                                    setActiveParaIdx(prev => prev === idx ? null : idx);
                                                }
                                            }}
                                            tabIndex={0}
                                            style={{ position: "relative" }}
                                        >
                                            {isClaimsTab ? renderRiskAwareMarkdown(para) : (
                                                <ReactMarkdown remarkPlugins={[remarkGfm]}>{para}</ReactMarkdown>
                                            )}

                                            {isStarred && (
                                                    <span className="para-star-indicator" title="已标记星号">
                                                        <Star size={13} fill="currentColor" />
                                                    </span>
                                            )}

                                            {/* Paragraph click action bar */}
                                            {isActive && (
                                                <div className="para-action-bar" onClick={(e) => e.stopPropagation()}>
                                                    <button
                                                        className="para-action-btn"
                                                        onClick={() => onDiscuss?.(para)}
                                                        title="围绕这一段继续探讨"
                                                    >
                                                        <MessageSquare size={13} />
                                                        探讨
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
                                <span><span className="spin">↻</span> 正在撰写{oaActiveDoc === "opinion" ? "意见陈述书" : "权利要求修改稿"}...</span>
                            ) : "该文档尚未生成，请先在对话中选择答复策略。"}
                        </div>
                    )}
                </div>
            </div>
        );
    }

    function renderTranslationView() {
        const sourceRenderBlocks = buildRenderBlocks(sourceParagraphs, sourceBreaks);
        const translatedRenderBlocks = buildRenderBlocks(displayParagraphs, displayBreaks);
        return (
            <div style={{ display: "flex", flexDirection: "row", flex: 1, overflow: "hidden", minHeight: 0 }}>
                {isExpanded && (
                    <div
                        className="source-pane"
                        ref={sourcePaneRef}
                        style={{
                            flex: 1,
                            borderRight: "1px solid rgba(180, 140, 80, 0.18)",
                            overflowY: "auto",
                            padding: "24px 20px",
                            display: "flex",
                            flexDirection: "column",
                            background: "#faf7f0"
                        }}
                    >
                        <div style={{ fontSize: "0.72rem", fontWeight: 700, color: "var(--ink-faint)", marginBottom: "20px", textTransform: "uppercase", letterSpacing: "1.5px", flexShrink: 0, display: "flex", alignItems: "center", gap: 6 }}>
                            <span style={{ display: "inline-block", width: 8, height: 8, borderRadius: "50%", background: "var(--ink-faint)" }} />
                            原文 Source
                        </div>
                        {sourceParagraphs.length > 0 ? (
                            <div style={{ flex: 1, overflowX: "hidden" }}>
                                {sourceRenderBlocks.map((block, blockIndex) => {
                                    if (block.kind === "page_break") {
                                        return <PageBreakCard key={`source-break-${blockIndex}-${block.position}`} pageNumber={block.pageNumber} />;
                                    }
                                    const para = block.text;
                                    const idx = block.paragraphIndex;
                                    return (
                                        <div
                                            key={`source-para-${idx}`}
                                            data-para-idx={idx}
                                            onClick={() => {
                                                setActiveSourceIndex(idx);
                                                const mappedTransIdx = srcToTransMap[idx] ?? -1;
                                                setActiveTransIndex(mappedTransIdx >= 0 ? mappedTransIdx : null);
                                            }}
                                            style={{
                                                fontSize: "0.87rem",
                                                lineHeight: 1.8,
                                                wordBreak: "break-word",
                                                marginBottom: "12px",
                                                padding: "8px 12px",
                                                borderRadius: "8px",
                                                cursor: "pointer",
                                                transition: "background 0.2s, border-left 0.2s",
                                                borderLeft: activeSourceIndex === idx
                                                    ? "3px solid var(--brand)"
                                                    : "3px solid transparent",
                                                background: activeSourceIndex === idx
                                                    ? "var(--brand-soft)"
                                                    : "transparent",
                                                color: "var(--ink)",
                                            }}
                                        >
                                            {renderTerminologyMarkdown(stripPageBreakMarkers(para), "source")}
                                        </div>
                                    );
                                })}
                            </div>
                        ) : (
                            <span style={{ color: "var(--ink-faint)", fontStyle: "italic", fontSize: "0.82rem" }}>（暂无原文）</span>
                        )}
                    </div>
                )}
                
                <div ref={transPaneRef} style={{ display: "flex", flexDirection: "column", flex: 1, overflowY: "auto", padding: "24px 20px", position: "relative", background: "#fffdf8" }}>
                    {isExpanded && (
                        <div style={{ fontSize: "0.72rem", fontWeight: 700, color: "var(--brand)", marginBottom: "20px", textTransform: "uppercase", letterSpacing: "1.5px", flexShrink: 0, display: "flex", alignItems: "center", gap: 6 }}>
                            <span style={{ display: "inline-block", width: 8, height: 8, borderRadius: "50%", background: "var(--brand)" }} />
                            译文 Translation
                            {translationProgress && (
                                <span style={{ marginLeft: 8, fontWeight: 500, color: "var(--ink-faint)", letterSpacing: 0, textTransform: "none" }}>
                                    {translationProgress.done}/{translationProgress.total} ({translationProgress.percent}%)
                                </span>
                            )}
                        </div>
                    )}
                    {(draft || displayParagraphs.length > 0 || displayBreaks.length > 0) ? (
                        <div className="doc-markdown" style={{ fontSize: "0.88rem", lineHeight: 1.85, color: "var(--ink)" }}>
                            {translatedRenderBlocks.map((block, blockIndex) => {
                                if (block.kind === "page_break") {
                                    return <PageBreakCard key={`trans-break-${blockIndex}-${block.position}`} pageNumber={block.pageNumber} />;
                                }
                                const para = block.text;
                                const idx = block.paragraphIndex;
                                return (
                                <div 
                                    key={`trans-para-${idx}`}
                                    data-trans-idx={idx}
                                    style={{
                                        position: "relative",
                                        marginBottom: "14px",
                                        padding: "4px 8px",
                                        borderRadius: "6px",
                                        transition: "background 0.25s, border-left 0.25s",
                                        borderLeft: activeTransIndex === idx
                                            ? "4px solid var(--brand)"
                                            : (editedParaIndices.has(idx) ? "3px solid #22c55e" : "4px solid transparent"),
                                        borderRight: savedTermParaIndices.has(idx)
                                            ? "3px solid #38bdf8"
                                            : "3px solid transparent",
                                        background: activeTransIndex === idx
                                            ? "var(--bg-elevated)"
                                            : (editedParaIndices.has(idx) ? "rgba(34, 197, 94, 0.06)" : "transparent"),
                                    }}
                                    onMouseEnter={(e) => {
                                        if (editingParagraph !== idx && activeTransIndex !== idx) {
                                            e.currentTarget.style.backgroundColor = "var(--bg-elevated)";
                                        }
                                    }}
                                    onMouseLeave={(e) => {
                                        if (editingParagraph !== idx && activeTransIndex !== idx) {
                                            e.currentTarget.style.backgroundColor = editedParaIndices.has(idx) ? "rgba(34, 197, 94, 0.06)" : "transparent";
                                        }
                                    }}
                                >
                                    {editingParagraph === idx ? (
                                        <>
                                        <div
                                            className="translation-edit-surface"
                                            contentEditable
                                            suppressContentEditableWarning
                                            ref={(el) => {
                                                if (!el) return;
                                                window.requestAnimationFrame(() => {
                                                    el.focus();
                                                    const range = document.createRange();
                                                    range.selectNodeContents(el);
                                                    range.collapse(false);
                                                    const selection = window.getSelection();
                                                    selection?.removeAllRanges();
                                                    selection?.addRange(range);
                                                });
                                            }}
                                            onFocus={() => {
                                                setEditStartSnapshots(prev => ({ ...prev, [idx]: para }));
                                                setActiveTransIndex(idx);
                                                const mappedSourceIdx = transToSrcMap[idx] ?? -1;
                                                setActiveSourceIndex(mappedSourceIdx >= 0 ? mappedSourceIdx : null);
                                            }}
                                            onBlur={(e) => {
                                                finishParagraphEdit(idx, e.currentTarget.innerText);
                                            }}
                                        >
                                            {para}
                                        </div>
                                        </>
                                     ) : (
                                        <div 
                                            onClick={() => startParagraphEdit(idx, para)}
                                            style={{ cursor: "text" }}
                                        >
                                            {editedParaIndices.has(idx) && termSuggestions[idx]?.diffs && !savedTermParaIndices.has(idx)
                                                ? renderParagraphWithDiffs(stripPageBreakMarkers(para), termSuggestions[idx]!.diffs)
                                                : renderTerminologyMarkdown(stripPageBreakMarkers(para), "target")}
                                        </div>
                                    )}
                                    {renderTermSuggestion(idx)}
                                </div>
                            )})}
                        </div>
                    ) : (
                        <div style={{ padding: "24px 0", color: "var(--ink-faint)", fontSize: "0.82rem", fontStyle: "italic" }}>
                            {isGenerating ? (
                                <span><span className="spin">↻</span> 翻译中...</span>
                            ) : "（尚无译文）"}
                        </div>
                    )}
                    {isGenerating && draft && (
                        <span className="typewriter-caret" />
                    )}
                </div>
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
        return (
            <div className="doc-content" style={{ display: "flex", flexDirection: "column", height: "100%", position: "relative" }}>
                {renderDraftContent(isTranslation ? displayParagraphs.join("\n\n") : (draft || editedDraft))}
                {isGenerating && (
                    <div className="doc-generating-overlay">
                        <span className="spin" style={{ fontSize: "0.85rem" }}>↻</span>
                        Translating...
                    </div>
                )}
                {/* Floating selection menu */}
                {selectionMenu && (
                    <div
                        className="translation-selection-menu"
                        style={{ position: "fixed", left: selectionMenu.x, top: selectionMenu.y - 44, zIndex: 9999 }}
                        onMouseDown={e => e.preventDefault()}
                    >
                        {selectionMenu.saved ? (
                            <span className="tsm-saved">✓ 已存入知识库</span>
                        ) : (
                            <button className="tsm-btn" onClick={saveTermToKB} disabled={selectionMenu.saving}>
                                {selectionMenu.saving ? "保存中..." : "📚 存入知识库"}
                            </button>
                        )}
                        <button className="tsm-close" onClick={() => setSelectionMenu(null)}>✕</button>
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
                <span className="art-name">{isOaDrafting ? "OA 答复工作台" : isTranslation ? "译文对比" : "文档与草稿"}</span>
                <span className={`art-indicator${isGenerating ? " live" : ""}`} title={isGenerating ? "Generating" : "Ready"} />

                <div className="artifacts-tabs">
                    <button className={`art-tab${activeTab === "document" ? " active" : ""}`} onClick={() => setActiveTab("document")}>
                        {isTranslation ? "译文内容" : "文档明细"}
                    </button>
                    <button className={`art-tab${activeTab === "sources" ? " active" : ""}`} onClick={() => setActiveTab("sources")}>
                        {isTranslation ? "原文内容" : "参考内容"} {sourceBlocks.length > 0 && `(${sourceBlocks.length})`}
                    </button>
                </div>
                
                <div style={{ flex: 1 }} />

                {/* Expand / Collapse button */}
                <button
                    className="art-expand-btn"
                    onClick={() => setIsExpanded(v => !v)}
                    title={isExpanded ? "Restore panel" : "Expand to full screen"}
                    aria-label={isExpanded ? "Restore panel" : "Expand to full screen"}
                >
                    {isExpanded ? (
                        /* Collapse icon — two arrows pointing inward */
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                            <polyline points="4 14 10 14 10 20" />
                            <polyline points="20 10 14 10 14 4" />
                            <line x1="10" y1="14" x2="3" y2="21" />
                            <line x1="21" y1="3" x2="14" y2="10" />
                        </svg>
                    ) : (
                        /* Expand icon — two arrows pointing outward */
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                            <polyline points="15 3 21 3 21 9" />
                            <polyline points="9 21 3 21 3 15" />
                            <line x1="21" y1="3" x2="14" y2="10" />
                            <line x1="3" y1="21" x2="10" y2="14" />
                        </svg>
                    )}
                    <span style={{ fontSize: "0.75rem", marginLeft: 6, fontWeight: 500 }}>
                        {isExpanded ? "收起对照" : "原文译文对照"}
                    </span>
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

            {/* Toolbar */}
            {activeTab === "document" && (
                <div className="artifacts-toolbar">
                    {isTranslation && (
                        <button
                            className="art-tool-btn"
                            disabled={pendingSuggestionCount() === 0 || bulkSavingTerms}
                            onClick={() => void saveAllSuggestedTerms()}
                            title="Save all suggested translation terms"
                        >
                            <BookOpen size={12} style={{ marginRight: 6 }} />
                            {bulkSavingTerms ? "保存中..." : `保存术语${pendingSuggestionCount() > 0 ? ` (${pendingSuggestionCount()})` : ""}`}
                        </button>
                    )}
                    <div style={{ position: "relative" }}>
                        <button 
                            className="art-tool-btn" 
                            disabled={!exportContent || isGenerating}
                            onClick={() => setExportFormatMenuOpen(!exportFormatMenuOpen)}
                            onBlur={() => setTimeout(() => setExportFormatMenuOpen(false), 200)}
                        >
                            <Download size={12} style={{ marginRight: 6 }} />
                            导出文件
                            <ChevronDown size={12} style={{ marginLeft: 4 }} />
                        </button>
                        
                        {exportFormatMenuOpen && (
                            <div style={{ 
                                position: "absolute", top: "100%", left: 0, marginTop: 4, 
                                background: "var(--bg-elevated)", border: "1px solid var(--border)", 
                                borderRadius: 6, padding: 4, display: "flex", flexDirection: "column", 
                                gap: 2, zIndex: 50, boxShadow: "var(--shadow-md)", minWidth: 120 
                            }}>
                                <button className="dropdown-item" onMouseDown={async (e) => {
                                    e.preventDefault();
                                    setExportFormatMenuOpen(false);
                                    try {
                                        const cId = caseId || "temp_export";
                                        const res = await fetch(`/api/v1/cases/${cId}/export/docx`, {
                                            method: 'POST',
                                            headers: { 'Content-Type': 'application/json' },
                                            credentials: 'include',
                                            body: JSON.stringify({ draftContent: exportContent })
                                        });
                                        if (!res.ok) throw new Error("Export failed");
                                        const blob = await res.blob();
                                        const dateStr = new Date().toISOString().slice(0, 10);
                                        const filename = `FlowMind_Draft_${dateStr}.docx`;
                                        // Use FileReader to convert to data: URL — avoids blob UUID filename bug in Chrome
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
                                        alert("Word Export failed, please try again.");
                                    }
                                }}>导出为 Word</button>
                                
                                <button className="dropdown-item" onMouseDown={async (e) => {
                                    e.preventDefault();
                                    setExportFormatMenuOpen(false);
                                    try {
                                        const cId = caseId || "temp_export";
                                        const res = await fetch(`/api/v1/cases/${cId}/export/pdf`, {
                                            method: 'POST',
                                            headers: { 'Content-Type': 'application/json' },
                                            credentials: 'include',
                                            body: JSON.stringify({ draftContent: exportContent })
                                        });
                                        if (!res.ok) throw new Error("Export failed");
                                        const blob = await res.blob();
                                        const dateStrPdf = new Date().toISOString().slice(0, 10);
                                        const filenamePdf = `FlowMind_Draft_${dateStrPdf}.pdf`;
                                        const readerPdf = new FileReader();
                                        readerPdf.onload = () => {
                                            const a = document.createElement("a");
                                            a.href = readerPdf.result as string;
                                            a.download = filenamePdf;
                                            document.body.appendChild(a);
                                            a.click();
                                            document.body.removeChild(a);
                                        };
                                        readerPdf.readAsDataURL(blob);
                                    } catch (err) {
                                        console.error(err);
                                        alert("PDF Export failed, please try again.");
                                    }
                                }}>导出为 PDF</button>
                            </div>
                        )}
                    </div>

                    {isTranslation && pendingSuggestionCount() > 0 && (
                        <button
                            className="art-tool-btn art-tool-btn-accent"
                            disabled={bulkSavingTerms}
                            onClick={() => void saveAllSuggestedTerms()}
                            title="将所有检测到的术语修改一键保存到词库"
                        >
                            <BookOpen size={12} style={{ marginRight: 4 }} />
                            {bulkSavingTerms ? "保存中..." : `全部保存到术语库 (${pendingSuggestionCount()})`}
                        </button>
                    )}

                    <div style={{ flex: 1 }} />
                </div>
            )}

            {/* Body */}
            <div className="artifacts-body" ref={previewRef}>
                {activeTab === "document" ? (
                    (isTranslation || isOaDrafting) ? (
                        renderContent()
                    ) : (
                    <div className="doc-preview" style={editorMode !== "preview" ? { padding: 0, height: "100%", display: "flex", flexDirection: "column" } : undefined}>
                        {isGenerating && (
                            <div className="doc-generating-overlay">
                                <span className="spin" style={{ fontSize: "0.85rem" }}>↻</span>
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
                                    flex: editorMode !== "preview" ? 1 : undefined,
                                    height: editorMode !== "preview" ? '100%' : 'auto',
                                    minHeight: estimatedHeight ? `${estimatedHeight}px` : undefined,
                                    padding: editorMode === "preview" ? '16px' : 0,
                                    overflow: editorMode !== "preview" ? "hidden" : "auto"
                                }}
                            >
                                {editorMode === "preview" ? (
                                    <>
                                        {renderDraftContent(editedDraft || draft)}
                                        {isGenerating && <span className="typewriter-caret" />}
                                    </>
                                ) : editorMode === "diff" ? (
                                    <div style={{ height: 'calc(100vh - 200px)', width: '100%' }}>
                                        <MonacoDiffEditor
                                            key={`diff-${draft.length}`}
                                            height="100%"
                                            language="markdown"
                                            original={draft}
                                            modified={editedDraft || draft}
                                            theme="vs-light"
                                            options={{
                                                wordWrap: "on",
                                                minimap: { enabled: false },
                                                fontSize: 14,
                                                lineHeight: 24,
                                                padding: { top: 16 },
                                                renderSideBySide: true,
                                                readOnly: false
                                            }}
                                            onMount={(editor) => {
                                                const modifiedEditor = editor.getModifiedEditor();
                                                modifiedEditor.onDidChangeModelContent(() => {
                                                    setEditedDraft(modifiedEditor.getValue());
                                                });
                                            }}
                                        />
                                    </div>
                                ) : (
                                    <div style={{ height: 'calc(100vh - 200px)', width: '100%' }}>
                                        <MonacoEditor
                                            key={`editor-${editorMode}`}
                                            height="100%"
                                            defaultLanguage="markdown"
                                            defaultValue={editedDraft || draft}
                                            theme="vs-light"
                                            onChange={(val) => setEditedDraft(val || "")}
                                            options={{
                                                wordWrap: "on",
                                                minimap: { enabled: false },
                                                fontSize: 14,
                                                lineHeight: 24,
                                                padding: { top: 16 }
                                            }}
                                        />
                                    </div>
                                )}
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
                        ) : (
                            <div className="source-markdown-body">
                                <ReactMarkdown remarkPlugins={[remarkGfm]}>{referenceContent}</ReactMarkdown>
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
                    <span>术语库: <strong style={{ color: "var(--ink-muted)" }}>{terminologyCount}</strong> 条</span>
                </div>
                <span>{draft ? `${draft.split(/\s+/).filter(Boolean).length} 字` : "0 字"}</span>
            </div>

            <style jsx>{`
                .term-underline {
                    color: #1d4ed8;
                    border-bottom: 1px solid rgba(37, 99, 235, 0.65);
                    text-decoration: none;
                    cursor: help;
                    background: rgba(219, 234, 254, 0.35);
                    border-radius: 2px;
                    padding: 0 1px;
                }
                .translation-edit-surface {
                    width: 100%;
                    min-height: 96px;
                    max-height: 320px;
                    overflow-y: auto;
                    padding: 12px;
                    font-family: inherit;
                    font-size: 0.88rem;
                    line-height: 1.85;
                    border: 1px solid rgba(37, 99, 235, 0.55);
                    border-radius: 6px;
                    outline: none;
                    background: var(--bg-elevated);
                    color: var(--ink);
                    box-shadow: 0 0 0 2px rgba(37, 99, 235, 0.12);
                    white-space: pre-wrap;
                }
                .diff-deleted {
                    background-color: rgba(239, 68, 68, 0.15);
                    color: #b91c1c;
                    text-decoration: line-through;
                    padding: 0 2px;
                    border-radius: 3px;
                }
                .diff-inserted {
                    background-color: rgba(34, 197, 94, 0.18);
                    color: #15803d;
                    padding: 0 2px;
                    border-radius: 3px;
                }
                .term-suggestion-wrap {
                    position: relative;
                    margin: 8px 0 2px 8px;
                }
                .term-suggestion-badge {
                    display: inline-flex;
                    align-items: center;
                    gap: 6px;
                    border: 1px solid rgba(139, 92, 246, 0.25);
                    background: rgba(243, 232, 255, 0.6);
                    color: #6d28d9;
                    border-radius: 999px;
                    padding: 4px 10px;
                    font-size: 0.74rem;
                    line-height: 1;
                    cursor: pointer;
                    transition: all 0.2s;
                }
                .term-suggestion-badge:hover {
                    background: rgba(243, 232, 255, 0.9);
                }
                .term-suggestion-badge.saved {
                    border-color: rgba(20, 184, 166, 0.28);
                    background: rgba(240, 253, 250, 0.95);
                    color: #0f766e;
                }
                .term-badge-sparkle {
                    color: #8b5cf6;
                    font-size: 0.8rem;
                }
                .term-applied-badge {
                    display: inline-flex;
                    align-items: center;
                    gap: 5px;
                    padding: 4px 10px;
                    margin: 8px 0 2px 8px;
                    background: rgba(34, 197, 94, 0.08);
                    border: 1px solid rgba(34, 197, 94, 0.2);
                    border-radius: 999px;
                    color: #15803d;
                    font-size: 0.74rem;
                    font-weight: 500;
                }
                .term-suggestion-popover {
                    position: absolute;
                    left: 0;
                    top: calc(100% + 8px);
                    z-index: 60;
                    width: min(480px, calc(100vw - 80px));
                    border: 1px solid var(--border);
                    background: #fff;
                    border-radius: 12px;
                    box-shadow: 0 10px 30px rgba(0, 0, 0, 0.08);
                    padding: 12px;
                }
                .term-suggestion-empty,
                .term-suggestion-error {
                    font-size: 0.74rem;
                    color: var(--ink-muted);
                    padding: 8px;
                    text-align: center;
                }
                .term-suggestion-error { color: #b91c1c; }
                .term-flow-card {
                    border: 1px solid var(--border);
                    border-radius: 8px;
                    padding: 10px;
                    margin-bottom: 8px;
                    background: #fafafa;
                }
                .term-flow-card.saved { background: rgba(240, 253, 250, 0.6); }
                .term-flow-card.skipped { opacity: 0.6; }
                .term-flow-row {
                    display: flex;
                    align-items: center;
                    flex-wrap: wrap;
                    gap: 6px;
                    margin-bottom: 12px;
                }
                .term-flow-chip {
                    padding: 3px 8px;
                    border-radius: 6px;
                    font-size: 0.78rem;
                    font-weight: 500;
                }
                .term-flow-chip.zh { background: rgba(59, 130, 246, 0.1); color: #1d4ed8; }
                .term-flow-chip.old { background: rgba(239, 68, 68, 0.1); color: #b91c1c; text-decoration: line-through; }
                .term-flow-chip.new { background: rgba(34, 197, 94, 0.1); color: #15803d; }
                .term-flow-arrow {
                    color: var(--ink-faint);
                    font-size: 0.8rem;
                }
                .term-candidate-actions {
                    display: flex;
                    justify-content: flex-end;
                    gap: 6px;
                }
                .term-candidate-actions button {
                    display: inline-flex;
                    align-items: center;
                    gap: 4px;
                    border: none;
                    border-radius: 6px;
                    padding: 4px 10px;
                    font-size: 0.72rem;
                    font-weight: 500;
                    cursor: pointer;
                }
                .term-action-save { background: #3b82f6; color: white; }
                .term-action-save:hover { background: #2563eb; }
                .term-action-edit { background: var(--bg-elevated); color: var(--ink); }
                .term-action-edit:hover { background: var(--bg-hover); }
                .term-action-skip { background: transparent; color: var(--ink-muted); }
                .term-action-skip:hover { background: var(--bg-elevated); color: var(--ink); }
                .term-save-all-popover {
                    display: block;
                    width: 100%;
                    text-align: center;
                    border: 1px solid #3b82f6;
                    background: rgba(59, 130, 246, 0.05);
                    color: #3b82f6;
                    border-radius: 6px;
                    padding: 6px;
                    font-size: 0.78rem;
                    cursor: pointer;
                    margin-top: 8px;
                    transition: all 0.2s;
                }
                .term-save-all-popover:hover {
                    background: #3b82f6;
                    color: white;
                }
                .term-saved-label,
                .term-skipped-label {
                    display: inline-flex;
                    align-items: center;
                    gap: 4px;
                    font-size: 0.72rem;
                    color: #0f766e;
                    padding: 4px 8px;
                }
                .dropdown-item {
                    display: block; width: 100%; text-align: left; padding: 6px 10px; background: none; border: none; font-size: 0.8rem; color: var(--ink); cursor: pointer; border-radius: 4px; transition: background 0.15s;
                }
                .dropdown-item:hover { background: var(--bg-hover); color: var(--brand); }
            `}</style>
        </aside>
    );
}
