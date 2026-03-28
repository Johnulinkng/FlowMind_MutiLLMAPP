"use client";

import { useState } from "react";

interface ArtifactsPanelProps {
    draft: string;
    sources: string;
    isGenerating: boolean;
}

export function ArtifactsPanel({ draft, sources, isGenerating }: ArtifactsPanelProps) {
    const [activeTab, setActiveTab] = useState<"document" | "sources">("document");
    const [copied, setCopied] = useState(false);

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

    return (
        <aside className="artifacts-panel">
            {/* Header */}
            <div className="artifacts-header">
                <div className="art-icon">
                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="var(--brand)" strokeWidth="2">
                        <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                        <polyline points="14 2 14 8 20 8" />
                    </svg>
                </div>
                <span className="art-name">Draft Legal Document</span>
                <span className={`art-indicator${isGenerating ? " live" : ""}`} title={isGenerating ? "Generating" : "Complete"} />

                <div className="artifacts-tabs">
                    <button className={`art-tab${activeTab === "document" ? " active" : ""}`} onClick={() => setActiveTab("document")}>
                        Document
                    </button>
                    <button className={`art-tab${activeTab === "sources" ? " active" : ""}`} onClick={() => setActiveTab("sources")}>
                        Sources {sourceBlocks.length > 0 && `(${sourceBlocks.length})`}
                    </button>
                </div>
            </div>

            {/* Toolbar */}
            {activeTab === "document" && (
                <div className="artifacts-toolbar">
                    <button className="art-tool-btn" onClick={handleCopy} disabled={!draft}>
                        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                            {copied
                                ? <polyline points="20 6 9 17 4 12" />
                                : <><rect x="9" y="9" width="13" height="13" rx="2" ry="2" /><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" /></>
                            }
                        </svg>
                        {copied ? "Copied" : "Copy"}
                    </button>

                    <button className="art-tool-btn" disabled={!draft || isGenerating} onClick={() => {
                        const blob = new Blob([draft], { type: "text/plain" });
                        const url = URL.createObjectURL(blob);
                        const a = document.createElement("a");
                        a.href = url;
                        a.download = "legal-draft.md";
                        a.click();
                        URL.revokeObjectURL(url);
                    }}>
                        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                            <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                            <polyline points="7 10 12 15 17 10" />
                            <line x1="12" y1="15" x2="12" y2="3" />
                        </svg>
                        Export
                    </button>

                    <a href="/workbench/current/editor" className="art-tool-btn" style={{ textDecoration: 'none' }} target="_blank" rel="noopener noreferrer">
                        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                            <path d="M12 20h9" />
                            <path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z" />
                        </svg>
                        Open Editor
                    </a>

                    <div style={{ flex: 1 }} />

                    <span style={{ fontSize: "0.72rem", color: "var(--ink-faint)" }}>
                        {draft ? `${draft.split(/\s+/).filter(Boolean).length} words` : ""}
                    </span>
                </div>
            )}

            {/* Body */}
            <div className="artifacts-body">
                {activeTab === "document" ? (
                    <div className="doc-preview">
                        {isGenerating && (
                            <div className="doc-generating-overlay">
                                <span className="spin" style={{ fontSize: "0.85rem" }}>↻</span>
                                Drafting Agent writing...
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
                            <div className="doc-preview-content">
                                {draft}
                                {isGenerating && <span className="typewriter-caret" />}
                            </div>
                        )}
                    </div>
                ) : (
                    <div className="sources-body">
                        {sourceBlocks.length === 0 ? (
                            <div className="sources-empty">
                                {isGenerating || !sources ? "Waiting for research agent..." : "No sources retrieved."}
                            </div>
                        ) : (
                            sourceBlocks.map((block, i) => {
                                const type = detectSourceType(block);
                                return (
                                    <div key={i} className="source-card">
                                        <div className={`source-type ${type}`}>
                                            {type === "law" ? "Statute" : type === "case" ? "Case Precedent" : "Patent"}
                                        </div>
                                        <div className="source-text">{block.length > 300 ? block.slice(0, 300) + "..." : block}</div>
                                        <div className="source-meta">
                                            <span>Source {i + 1}</span>
                                            <span>Research Agent</span>
                                        </div>
                                    </div>
                                );
                            })
                        )}
                    </div>
                )}
            </div>
        </aside>
    );
}
