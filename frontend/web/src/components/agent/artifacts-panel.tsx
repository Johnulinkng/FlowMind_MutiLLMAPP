"use client";

import { useState, useEffect, useRef, useMemo, useCallback } from "react";
import dynamic from "next/dynamic";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { useStreamingLayout } from "@/lib/canvas-layout/useStreamingLayout";
import { ChevronDown, ChevronUp, Download, EyeOff } from "lucide-react";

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
}

export function ArtifactsPanel({ caseId, draft, sources, sourceDocText, isGenerating, syncHeight, canvasIntent, segments, draftSegments, translationProgress, onClose }: ArtifactsPanelProps) {
    const [activeTab, setActiveTab] = useState<"document" | "sources">("document");
    const [editorMode, setEditorMode] = useState<"preview" | "monaco" | "diff">("preview");
    const [editedDraft, setEditedDraft] = useState<string>("");
    const [copied, setCopied] = useState(false);
    const [isExpanded, setIsExpanded] = useState(false);
    const previewRef = useRef<HTMLDivElement>(null);
    // Ref to the source-text pane (left) and translation pane (right) for bidirectional scroll
    const sourcePaneRef = useRef<HTMLDivElement>(null);
    const transPaneRef = useRef<HTMLDivElement>(null);
    const [sourceScrollTop, setSourceScrollTop] = useState(0);
    const [sourceViewportHeight, setSourceViewportHeight] = useState(720);
    const [transScrollTop, setTransScrollTop] = useState(0);
    const [transViewportHeight, setTransViewportHeight] = useState(720);

    // Translation dual-pane state — chunked by paragraphs
    const [translatedParas, setTranslatedParas] = useState<string[]>([]);
    
    // Separate active states for bidirectional proportional highlight
    const [activeSourceIndex, setActiveSourceIndex] = useState<number | null>(null);
    const [activeTransIndex, setActiveTransIndex] = useState<number | null>(null);
    const [srcToTransMap, setSrcToTransMap] = useState<number[]>([]);
    const [transToSrcMap, setTransToSrcMap] = useState<number[]>([]);
    // Which paragraph is currently being edited in textarea
    const [editingParagraph, setEditingParagraph] = useState<number | null>(null);

    // Track which paragraphs have been edited to highlight them
    const [editedParaIndices, setEditedParaIndices] = useState<Set<number>>(new Set());

    // Terminology count state
    const [terminologyCount, setTerminologyCount] = useState<number>(0);
    useEffect(() => {
        fetch("/api/v1/terminology", { credentials: "include" })
            .then(res => res.json())
            .then(data => {
                if (data && data.terms) {
                    setTerminologyCount(data.terms.length);
                }
            })
            .catch(() => {});
    }, []);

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

    // Sync editable translation text whenever draft updates during streaming
    const prevDraftRef = useRef(draft);
    useEffect(() => {
        if (!isTranslation) return;
        if (editingParagraph !== null) return; // Pause sync while editing

        if (segmentedMode) {
            const translated = orderedSegments.map((seg) => {
                return draftSegments?.[seg.id]?.target ?? "";
            });
            setTranslatedParas(translated);
            return;
        }

        if (draft && !(draft === prevDraftRef.current && translatedParas.length > 0)) {
            prevDraftRef.current = draft;
            // Strip any hallucinated line numbers from AI (e.g. "  5    " or "12: ") to keep UI clean
            let cleanedDraft = draft.replace(/^(?:\s*\d+[\s:\|]+)(.*)/gm, "$1").replace(/^(?:\s*\d+\s+)(.*)/gm, "$1");
            cleanedDraft = normalizeSpacing(cleanedDraft);
            const draftParas = cleanedDraft.split(/\n{2,}/).map(p => p.trim()).filter(Boolean);
            setTranslatedParas(draftParas);
        }
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [draft, draftSegments, isTranslation, editingParagraph, segmentedMode, orderedSegments]);

    // Split source doc into paragraphs (by blank line or heading boundary)
    const sourceParagraphs = useMemo((): string[] => {
        if (segmentedMode) {
            return orderedSegments.map((s) => s.source ?? "");
        }
        if (!sourceDocText) return [];
        const normalized = normalizeSpacing(sourceDocText);
        return normalized
            .split(/\n{2,}/)
            .map(p => p.trim())
            .filter(Boolean);
    }, [sourceDocText, segmentedMode, orderedSegments]);

    // Variable-height virtualization for long translation documents.
    // We measure real row heights and compute prefix sums to avoid scroll drift.
    const ENABLE_TRANSLATION_VIRTUALIZATION = false;
    const ENABLE_SOURCE_VIRTUALIZATION = false;
    const VIRTUAL_THRESHOLD = 220;
    const VIRTUAL_ROW_ESTIMATE = 120;
    const VIRTUAL_OVERSCAN_PX = 960;

    const sourceHeightsRef = useRef<Map<number, number>>(new Map());
    const transHeightsRef = useRef<Map<number, number>>(new Map());
    const sourceObserversRef = useRef<Map<number, ResizeObserver>>(new Map());
    const transObserversRef = useRef<Map<number, ResizeObserver>>(new Map());
    const [sourceMeasureVersion, setSourceMeasureVersion] = useState(0);
    const [transMeasureVersion, setTransMeasureVersion] = useState(0);

    const getOuterHeight = useCallback((node: HTMLElement) => {
        const style = window.getComputedStyle(node);
        const mt = Number.parseFloat(style.marginTop || "0") || 0;
        const mb = Number.parseFloat(style.marginBottom || "0") || 0;
        return node.offsetHeight + mt + mb;
    }, []);

    const makeMeasureRef = useCallback((
        idx: number,
        heightsRef: { current: Map<number, number> },
        observersRef: { current: Map<number, ResizeObserver> },
        bump: (updater: (prev: number) => number) => void,
    ) => {
        return (node: HTMLDivElement | null) => {
            const prev = observersRef.current.get(idx);
            if (prev) {
                prev.disconnect();
                observersRef.current.delete(idx);
            }
            if (!node) return;

            const measure = () => {
                const next = getOuterHeight(node);
                const prevHeight = heightsRef.current.get(idx);
                if (prevHeight === undefined || Math.abs(prevHeight - next) > 1) {
                    heightsRef.current.set(idx, next);
                    bump(v => v + 1);
                }
            };

            measure();
            const ro = new ResizeObserver(() => measure());
            ro.observe(node);
            observersRef.current.set(idx, ro);
        };
    }, [getOuterHeight]);

    const sourceItemRef = useCallback((idx: number) => {
        return makeMeasureRef(idx, sourceHeightsRef, sourceObserversRef, setSourceMeasureVersion);
    }, [makeMeasureRef]);

    const transItemRef = useCallback((idx: number) => {
        return makeMeasureRef(idx, transHeightsRef, transObserversRef, setTransMeasureVersion);
    }, [makeMeasureRef]);

    useEffect(() => {
        return () => {
            sourceObserversRef.current.forEach((ro) => ro.disconnect());
            transObserversRef.current.forEach((ro) => ro.disconnect());
            sourceObserversRef.current.clear();
            transObserversRef.current.clear();
        };
    }, []);

    // Prune stale measured entries when list lengths shrink.
    useEffect(() => {
        const max = sourceParagraphs.length;
        for (const k of sourceHeightsRef.current.keys()) {
            if (k >= max) sourceHeightsRef.current.delete(k);
        }
    }, [sourceParagraphs.length]);

    useEffect(() => {
        const max = translatedParas.length;
        for (const k of transHeightsRef.current.keys()) {
            if (k >= max) transHeightsRef.current.delete(k);
        }
    }, [translatedParas.length]);

    const sourcePrefix = useMemo(() => {
        const len = sourceParagraphs.length;
        const prefix = new Array<number>(len + 1);
        prefix[0] = 0;
        for (let i = 0; i < len; i++) {
            const current = prefix[i] ?? 0;
            prefix[i + 1] = current + (sourceHeightsRef.current.get(i) ?? VIRTUAL_ROW_ESTIMATE);
        }
        return prefix;
    }, [sourceParagraphs.length, sourceMeasureVersion]);

    const transPrefix = useMemo(() => {
        const len = translatedParas.length;
        const prefix = new Array<number>(len + 1);
        prefix[0] = 0;
        for (let i = 0; i < len; i++) {
            const current = prefix[i] ?? 0;
            prefix[i + 1] = current + (transHeightsRef.current.get(i) ?? VIRTUAL_ROW_ESTIMATE);
        }
        return prefix;
    }, [translatedParas.length, transMeasureVersion]);

    const locateIndexByOffset = useCallback((prefix: number[], offset: number) => {
        let lo = 0;
        let hi = Math.max(0, prefix.length - 1);
        while (lo < hi) {
            const mid = Math.floor((lo + hi + 1) / 2);
            if ((prefix[mid] ?? Number.POSITIVE_INFINITY) <= offset) lo = mid;
            else hi = mid - 1;
        }
        return lo;
    }, []);

    const sourceWindow = useMemo(() => {
        if (!ENABLE_TRANSLATION_VIRTUALIZATION || !ENABLE_SOURCE_VIRTUALIZATION) {
            return {
                start: 0,
                end: sourceParagraphs.length,
                topPad: 0,
                bottomPad: 0,
            };
        }
        if (sourceParagraphs.length < VIRTUAL_THRESHOLD) {
            return {
                start: 0,
                end: sourceParagraphs.length,
                topPad: 0,
                bottomPad: 0,
            };
        }
        const startOffset = Math.max(0, sourceScrollTop - VIRTUAL_OVERSCAN_PX);
        const endOffset = sourceScrollTop + sourceViewportHeight + VIRTUAL_OVERSCAN_PX;
        const start = Math.max(0, locateIndexByOffset(sourcePrefix, startOffset) - 1);
        const end = Math.min(sourceParagraphs.length, locateIndexByOffset(sourcePrefix, endOffset) + 2);
        const total = sourcePrefix[sourcePrefix.length - 1] ?? 0;
        return {
            start,
            end,
            topPad: sourcePrefix[start] ?? 0,
            bottomPad: Math.max(0, total - (sourcePrefix[end] ?? 0)),
        };
    }, [sourceParagraphs.length, sourcePrefix, sourceViewportHeight, sourceScrollTop, locateIndexByOffset]);

    const transWindow = useMemo(() => {
        if (!ENABLE_TRANSLATION_VIRTUALIZATION) {
            return {
                start: 0,
                end: translatedParas.length,
                topPad: 0,
                bottomPad: 0,
            };
        }
        if (translatedParas.length < VIRTUAL_THRESHOLD) {
            return {
                start: 0,
                end: translatedParas.length,
                topPad: 0,
                bottomPad: 0,
            };
        }
        const startOffset = Math.max(0, transScrollTop - VIRTUAL_OVERSCAN_PX);
        const endOffset = transScrollTop + transViewportHeight + VIRTUAL_OVERSCAN_PX;
        const start = Math.max(0, locateIndexByOffset(transPrefix, startOffset) - 1);
        const end = Math.min(translatedParas.length, locateIndexByOffset(transPrefix, endOffset) + 2);
        const total = transPrefix[transPrefix.length - 1] ?? 0;
        return {
            start,
            end,
            topPad: transPrefix[start] ?? 0,
            bottomPad: Math.max(0, total - (transPrefix[end] ?? 0)),
        };
    }, [translatedParas.length, transPrefix, transViewportHeight, transScrollTop, locateIndexByOffset]);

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
            ? sourceParagraphs.map((_, idx) => (translatedParas.length > idx ? idx : -1))
            : buildParagraphMap(sourceParagraphs, translatedParas);
        const transToSrc = segmentedMode
            ? translatedParas.map((_, idx) => (sourceParagraphs.length > idx ? idx : -1))
            : buildParagraphMap(translatedParas, sourceParagraphs);
        setSrcToTransMap(srcToTrans);
        setTransToSrcMap(transToSrc);
    }, [sourceParagraphs, translatedParas, segmentedMode]);

    useEffect(() => {
        if (activeSourceIndex !== null && activeSourceIndex >= sourceParagraphs.length) {
            setActiveSourceIndex(null);
        }
        if (activeTransIndex !== null && activeTransIndex >= translatedParas.length) {
            setActiveTransIndex(null);
        }
    }, [activeSourceIndex, activeTransIndex, sourceParagraphs.length, translatedParas.length]);

    useEffect(() => {
        if (activeSourceIndex !== null) {
            const srcEl = sourcePaneRef.current?.querySelector<HTMLElement>(`[data-para-idx="${activeSourceIndex}"]`);
            srcEl?.scrollIntoView({ behavior: "smooth", block: "center" });
        }
    }, [activeSourceIndex]);

    useEffect(() => {
        if (activeTransIndex !== null) {
            const safeTransIdx = Math.min(activeTransIndex, Math.max(0, translatedParas.length - 1));
            const transEl = transPaneRef.current?.querySelector<HTMLElement>(`[data-trans-idx="${safeTransIdx}"]`);
            transEl?.scrollIntoView({ behavior: "smooth", block: "center" });
        }
    }, [activeTransIndex, translatedParas.length]);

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

    const sourceBlocks = sources
        ? sources.split("\n\n").filter(Boolean)
        : [];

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
        return <div className="doc-markdown"><ReactMarkdown remarkPlugins={[remarkGfm]}>{text}</ReactMarkdown></div>;
    }

    function renderTranslationView() {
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
                        onScroll={(e) => {
                            const node = e.currentTarget;
                            setSourceScrollTop(node.scrollTop);
                            setSourceViewportHeight(node.clientHeight);
                        }}
                    >
                        <div style={{ fontSize: "0.72rem", fontWeight: 700, color: "var(--ink-faint)", marginBottom: "20px", textTransform: "uppercase", letterSpacing: "1.5px", flexShrink: 0, display: "flex", alignItems: "center", gap: 6 }}>
                            <span style={{ display: "inline-block", width: 8, height: 8, borderRadius: "50%", background: "var(--ink-faint)" }} />
                            原文 Source
                        </div>
                        {sourceDocText ? (
                            <div style={{ flex: 1, overflowX: "hidden" }}>
                                {sourceWindow.topPad > 0 && <div style={{ height: sourceWindow.topPad }} />}
                                {sourceParagraphs.slice(sourceWindow.start, sourceWindow.end).map((para, localIdx) => {
                                    const idx = sourceWindow.start + localIdx;
                                    return (
                                    <div
                                        key={idx}
                                        data-para-idx={idx}
                                        ref={sourceItemRef(idx)}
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
                                        <ReactMarkdown remarkPlugins={[remarkGfm]}>{para}</ReactMarkdown>
                                    </div>
                                )})}
                                {sourceWindow.bottomPad > 0 && <div style={{ height: sourceWindow.bottomPad }} />}
                            </div>
                        ) : (
                            <span style={{ color: "var(--ink-faint)", fontStyle: "italic", fontSize: "0.82rem" }}>（暂无原文）</span>
                        )}
                    </div>
                )}
                
                <div
                    ref={transPaneRef}
                    style={{ display: "flex", flexDirection: "column", flex: 1, overflowY: "auto", padding: "24px 20px", position: "relative", background: "#fffdf8" }}
                    onScroll={(e) => {
                        const node = e.currentTarget;
                        setTransScrollTop(node.scrollTop);
                        setTransViewportHeight(node.clientHeight);
                    }}
                >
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
                    {draft ? (
                        <div className="doc-markdown" style={{ fontSize: "0.88rem", lineHeight: 1.85, color: "var(--ink)" }}>
                            {transWindow.topPad > 0 && <div style={{ height: transWindow.topPad }} />}
                            {translatedParas.slice(transWindow.start, transWindow.end).map((para, localIdx) => {
                                const idx = transWindow.start + localIdx;
                                return (
                                <div 
                                    key={idx}
                                    data-trans-idx={idx}
                                    ref={transItemRef(idx)}
                                    style={{
                                        position: "relative",
                                        marginBottom: "14px",
                                        padding: "4px 8px",
                                        borderRadius: "6px",
                                        transition: "background 0.25s, border-left 0.25s",
                                        borderLeft: activeTransIndex === idx
                                            ? "4px solid var(--brand)"
                                            : (editedParaIndices.has(idx) ? "3px solid #EAB308" : "4px solid transparent"),
                                        background: activeTransIndex === idx
                                            ? "var(--bg-elevated)"
                                            : (editedParaIndices.has(idx) ? "rgba(234, 179, 8, 0.05)" : "transparent"),
                                    }}
                                    onMouseEnter={(e) => {
                                        if (editingParagraph !== idx && activeTransIndex !== idx) {
                                            e.currentTarget.style.backgroundColor = "var(--bg-elevated)";
                                        }
                                    }}
                                    onMouseLeave={(e) => {
                                        if (editingParagraph !== idx && activeTransIndex !== idx) {
                                            e.currentTarget.style.backgroundColor = editedParaIndices.has(idx) ? "rgba(234, 179, 8, 0.05)" : "transparent";
                                        }
                                    }}
                                >
                                    {editingParagraph === idx ? (
                                        <>
                                        <textarea
                                            value={para}
                                            autoFocus
                                            style={{
                                                width: "100%",
                                                minHeight: "100px",
                                                padding: "12px",
                                                fontFamily: "inherit",
                                                fontSize: "0.88rem",
                                                lineHeight: 1.85,
                                                border: "1px dashed var(--brand)",
                                                borderRadius: "4px",
                                                resize: "vertical",
                                                outline: "none",
                                                background: "var(--bg-elevated)",
                                                color: "var(--ink)",
                                                boxShadow: "0 0 0 2px rgba(99,102,241,0.15)"
                                            }}
                                            onChange={(e) => {
                                                const newParas = [...translatedParas];
                                                newParas[idx] = e.target.value;
                                                setTranslatedParas(newParas);
                                            }}
                                            onFocus={() => {
                                                setActiveTransIndex(idx);
                                                const mappedSourceIdx = transToSrcMap[idx] ?? -1;
                                                setActiveSourceIndex(mappedSourceIdx >= 0 ? mappedSourceIdx : null);
                                            }}
                                            onBlur={(e) => {
                                                // Prevent blurring if clicking the Save button which is right below
                                                if (e.relatedTarget && (e.relatedTarget as HTMLElement).id === "save-para-btn") return;
                                                setEditingParagraph(null);
                                            }}
                                        />
                                        <div style={{ display: "flex", justifyContent: "flex-end", marginTop: 8 }}>
                                            <button 
                                                id="save-para-btn"
                                                onMouseDown={(e) => { 
                                                    e.preventDefault(); 
                                                    e.stopPropagation(); 
                                                    setEditingParagraph(null);
                                                    setEditedParaIndices(prev => new Set(prev).add(idx));
                                                }}
                                                style={{ padding: "4px 12px", background: "var(--brand)", color: "white", border: "none", borderRadius: "4px", fontSize: "0.8rem", cursor: "pointer", transition: "opacity 0.2s" }}
                                                onMouseOver={(e) => (e.currentTarget.style.opacity = "0.85")}
                                                onMouseOut={(e) => (e.currentTarget.style.opacity = "1")}
                                            >保存修改</button>
                                        </div>
                                        </>
                                     ) : (
                                        <div 
                                            onClick={() => {
                                                setActiveTransIndex(idx);
                                                setEditingParagraph(idx);
                                                const mappedSourceIdx = transToSrcMap[idx] ?? -1;
                                                setActiveSourceIndex(mappedSourceIdx >= 0 ? mappedSourceIdx : null);
                                            }}
                                            style={{ cursor: "text" }}
                                        >
                                            <ReactMarkdown remarkPlugins={[remarkGfm]}>{para}</ReactMarkdown>
                                        </div>
                                    )}
                                </div>
                            )})}
                            {transWindow.bottomPad > 0 && <div style={{ height: transWindow.bottomPad }} />}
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
        if (canvasIntent === "translation" || isTranslation) {
            return renderTranslationView();
        }
        return (
            <div className="doc-content" style={{ display: "flex", flexDirection: "column", height: "100%", position: "relative" }}>
                {renderDraftContent(isTranslation ? translatedParas.join("\n\n") : (draft || editedDraft))}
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
                <span className="art-name">{isTranslation ? "译文对比" : "文档与草稿"}</span>
                <span className={`art-indicator${isGenerating ? " live" : ""}`} title={isGenerating ? "Generating" : "Ready"} />

                <div className="artifacts-tabs">
                    <button className={`art-tab${activeTab === "document" ? " active" : ""}`} onClick={() => setActiveTab("document")}>
                        {isTranslation ? "全屏译文" : "文档明细"}
                    </button>
                    <button className={`art-tab${activeTab === "sources" ? " active" : ""}`} onClick={() => setActiveTab("sources")}>
                        参考内容 {sourceBlocks.length > 0 && `(${sourceBlocks.length})`}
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
                    <div style={{ position: "relative" }}>
                        <button 
                            className="art-tool-btn" 
                            disabled={!draft || isGenerating} 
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
                                            body: JSON.stringify({ draftContent: isTranslation ? translatedParas.join('\n\n') : (editedDraft || draft) })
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
                                            body: JSON.stringify({ draftContent: isTranslation ? translatedParas.join('\n\n') : (editedDraft || draft) })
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

                    <div style={{ flex: 1 }} />
                </div>
            )}

            {/* Body */}
            <div
                className="artifacts-body"
                ref={previewRef}
                style={isTranslation && activeTab === "document" ? { overflow: "hidden" } : undefined}
            >
                {activeTab === "document" ? (
                    isTranslation ? (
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
                        {!sources ? (
                            <div className="sources-empty">
                                {isGenerating ? "研究代理正在检索中..." : "暂无引用来源。"}
                            </div>
                        ) : (
                            <div className="source-markdown-body">
                                <ReactMarkdown remarkPlugins={[remarkGfm]}>{sources}</ReactMarkdown>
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
                .dropdown-item {
                    display: block; width: 100%; text-align: left; padding: 6px 10px; background: none; border: none; font-size: 0.8rem; color: var(--ink); cursor: pointer; border-radius: 4px; transition: background 0.15s;
                }
                .dropdown-item:hover { background: var(--bg-hover); color: var(--brand); }
            `}</style>
        </aside>
    );
}
