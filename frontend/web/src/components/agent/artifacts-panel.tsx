"use client";

import { useState } from "react";
import dynamic from "next/dynamic";

const MonacoEditor = dynamic(() => import('@monaco-editor/react').then(mod => mod.Editor), { 
    ssr: false, 
    loading: () => <div style={{padding: '20px', textAlign: 'center', color: 'var(--ink-muted)'}}><span className="spin">↻</span> 装载 Monaco Core...</div> 
});

const MonacoDiffEditor = dynamic(() => import('@monaco-editor/react').then(mod => mod.DiffEditor), { 
    ssr: false, 
    loading: () => <div style={{padding: '20px', textAlign: 'center', color: 'var(--ink-muted)'}}><span className="spin">↻</span> 装载 Monaco Diff Core...</div> 
});

interface ArtifactsPanelProps {
    caseId?: string | null;
    draft: string;
    sources: string;
    isGenerating: boolean;
}

export function ArtifactsPanel({ caseId, draft, sources, isGenerating }: ArtifactsPanelProps) {
    const [activeTab, setActiveTab] = useState<"document" | "sources">("document");
    const [editorMode, setEditorMode] = useState<"preview" | "monaco" | "diff">("preview");
    const [editedDraft, setEditedDraft] = useState<string>("");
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
        return <div style={{ whiteSpace: "pre-wrap" }}>{text}</div>;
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
                <span className="art-name">起草区 / 最终文档</span>
                <span className={`art-indicator${isGenerating ? " live" : ""}`} title={isGenerating ? "生成中" : "就绪"} />

                <div className="artifacts-tabs">
                    <button className={`art-tab${activeTab === "document" ? " active" : ""}`} onClick={() => setActiveTab("document")}>
                        正文
                    </button>
                    <button className={`art-tab${activeTab === "sources" ? " active" : ""}`} onClick={() => setActiveTab("sources")}>
                        溯源依据 {sourceBlocks.length > 0 && `(${sourceBlocks.length})`}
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
                        {copied ? "已复制" : "复制"}
                    </button>

                    <button className="art-tool-btn" disabled={!draft || isGenerating || !caseId} onClick={async () => {
                        try {
                            const res = await fetch(`/api/v1/cases/${caseId}/export/docx`, {
                                method: 'POST',
                                headers: { 'Content-Type': 'application/json' },
                                body: JSON.stringify({ draftContent: editedDraft || draft })
                            });
                            if (!res.ok) throw new Error("Export failed");
                            const blob = await res.blob();
                            const url = URL.createObjectURL(blob);
                            const windowExt = window as any;
                            const a = document.createElement("a");
                            a.href = url;
                            a.download = `Draft_Export_${new Date().getTime()}.docx`;
                            document.body.appendChild(a);
                            a.click();
                            document.body.removeChild(a);
                            URL.revokeObjectURL(url);
                        } catch (err) {
                            console.error(err);
                            alert("导出失败，请重试");
                        }
                    }}>
                        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                            <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                            <polyline points="7 10 12 15 17 10" />
                            <line x1="12" y1="15" x2="12" y2="3" />
                        </svg>
                        Word 导出
                    </button>

                    <button className={`art-tool-btn ${editorMode === 'monaco' ? 'active' : ''}`} disabled={!draft || isGenerating} onClick={() => {
                        if (editorMode !== "monaco") {
                            setEditedDraft(editedDraft || draft);
                            setEditorMode("monaco");
                        } else {
                            setEditorMode("preview");
                        }
                    }}>
                        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                            <path d="M12 20h9" />
                            <path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z" />
                        </svg>
                        单栏修改
                    </button>

                    <button className={`art-tool-btn ${editorMode === 'diff' ? 'active' : ''}`} disabled={!draft || isGenerating} onClick={() => {
                        if (editorMode !== "diff") {
                            setEditedDraft(editedDraft || draft);
                            setEditorMode("diff");
                        } else {
                            setEditorMode("preview");
                        }
                    }}>
                        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                            <rect x="3" y="3" width="18" height="18" rx="2" ry="2" />
                            <line x1="12" y1="3" x2="12" y2="21" />
                        </svg>
                        双栏对比 (Diff)
                    </button>

                    <div style={{ flex: 1 }} />
                    
                    {(editorMode === "monaco" || editorMode === "diff") && (
                        <button className="art-tool-btn primary" style={{ background: 'var(--brand)', color: 'white', border: 'none' }} onClick={() => setEditorMode("preview")}>
                            完成并预览
                        </button>
                    )}

                    <span style={{ fontSize: "0.72rem", color: "var(--ink-faint)" }}>
                        {draft ? `${draft.split(/\s+/).filter(Boolean).length} 字` : ""}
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
                                智能体起草中...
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
                            <div className="doc-preview-content" style={{ height: editorMode !== "preview" ? '100%' : 'auto', padding: editorMode !== "preview" ? 0 : '16px', overflow: editorMode !== "preview" ? "hidden" : "auto" }}>
                                {editorMode === "preview" ? (
                                    <>
                                        {renderDraftContent(editedDraft || draft)}
                                        {isGenerating && <span className="typewriter-caret" />}
                                    </>
                                ) : editorMode === "diff" ? (
                                    <div style={{ height: '100%', width: '100%', minHeight: '500px' }}>
                                        <MonacoDiffEditor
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
                                    <div style={{ height: '100%', width: '100%', minHeight: '500px' }}>
                                        <MonacoEditor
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
