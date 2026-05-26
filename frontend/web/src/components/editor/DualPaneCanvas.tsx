"use client";

import React, { useState, useEffect, useRef, useCallback } from "react";
import { ArrowLeft, Check, Save, Download, Loader2 } from "lucide-react";
import styles from "./editor.module.css";
import Link from "next/link";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { preprocessMarkdownMath } from "@/lib/format";

interface Segment {
  id: string;
  source: string;
  target?: string;
  modified?: boolean;
}

interface TermEntry {
  zh: string;
  en: string;
  domain?: string;
}

export default function DualPaneCanvas({ caseId }: { caseId: string }) {
  const MAX_TRANSLATION_EDIT_HEIGHT = 320;
  const [segments, setSegments] = useState<Segment[]>([]);
  const [terms, setTerms] = useState<TermEntry[]>([]);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [hoveredTerm, setHoveredTerm] = useState<{ text: string; translation: string; x: number; y: number } | null>(null);
  const [loading, setLoading] = useState(true);
  const [saveStatus, setSaveStatus] = useState<"idle" | "saving" | "saved">("idle");
  const [title, setTitle] = useState("Document Editor");

  const leftPaneRef = useRef<HTMLDivElement>(null);
  const rightPaneRef = useRef<HTMLDivElement>(null);
  const isSyncing = useRef(false);

  // Fetch translation segments
  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        setLoading(true);
        const res = await fetch(`/api/v1/cases/${caseId}/translations`, {
          credentials: "include",
        });
        if (!res.ok) throw new Error("Fetch failed");
        const data = await res.json();
        if (active && data && data.length > 0) {
          setSegments(
            (data[0].sections || []).map((s: any, i: number) => ({
              id: s.id || `seg_${i + 1}`,
              source: s.source || s.srcText || "",
              target: s.target || s.tgtText || "",
            }))
          );
          setTitle(data[0].documentTitle || "Document Editor");
        }
      } catch (err) {
        console.error(err);
        // Provide demo segments when API has no data yet
        if (active) {
          setSegments([
            { id: "1", source: "The parties agree that the terms of this agreement shall be governed by the laws of the People's Republic of China.", target: "" },
            { id: "2", source: "Any dispute arising from or in connection with this agreement shall be submitted to the competent court in Beijing.", target: "" },
            { id: "3", source: "The licensee shall not sublicense, assign, or transfer any rights granted under this agreement without prior written consent.", target: "" },
          ]);
        }
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => { active = false; };
  }, [caseId]);

  // Fetch terminology for inline highlighting
  useEffect(() => {
    void (async () => {
      try {
        const res = await fetch("/api/v1/terminology", { credentials: "include" });
        if (res.ok) {
          const data = await res.json();
          setTerms(data.terms || []);
        }
      } catch { /* terminology unavailable is non-blocking */ }
    })();
  }, []);

  // Synced scrolling
  const handleScroll = useCallback((source: "left" | "right") => {
    if (isSyncing.current) return;
    isSyncing.current = true;
    const from = source === "left" ? leftPaneRef.current : rightPaneRef.current;
    const to = source === "left" ? rightPaneRef.current : leftPaneRef.current;
    if (from && to) {
      const ratio = from.scrollTop / (from.scrollHeight - from.clientHeight || 1);
      to.scrollTop = ratio * (to.scrollHeight - to.clientHeight || 1);
    }
    requestAnimationFrame(() => { isSyncing.current = false; });
  }, []);

  const handleUpdate = useCallback((id: string, newText: string) => {
    setSegments(prev => prev.map(s => s.id === id ? { ...s, target: newText, modified: true } : s));
    setSaveStatus("idle");
  }, []);

  const autoSizeTranslationTextarea = useCallback((textarea: HTMLTextAreaElement | null) => {
    if (!textarea) return;
    textarea.style.height = "auto";
    const nextHeight = Math.min(textarea.scrollHeight, MAX_TRANSLATION_EDIT_HEIGHT);
    textarea.style.height = `${nextHeight}px`;
    textarea.style.overflowY = textarea.scrollHeight > MAX_TRANSLATION_EDIT_HEIGHT ? "auto" : "hidden";
  }, [MAX_TRANSLATION_EDIT_HEIGHT]);

  useEffect(() => {
    if (!rightPaneRef.current) return;
    const textareas = rightPaneRef.current.querySelectorAll<HTMLTextAreaElement>(".translation-edit-textarea");
    textareas.forEach((textarea) => autoSizeTranslationTextarea(textarea));
  }, [segments, autoSizeTranslationTextarea]);

  async function handleSave() {
    setSaveStatus("saving");
    try {
      await fetch(`/api/v1/cases/${caseId}/translations`, {
        method: "PUT",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sections: segments }),
      });
      setSaveStatus("saved");
      setSegments(prev => prev.map(s => ({ ...s, modified: false })));
      setTimeout(() => setSaveStatus("idle"), 3000);
    } catch {
      setSaveStatus("idle");
    }
  }

  // Highlight matching terminology terms in source text
  function renderWithTermHighlight(text: string) {
    if (terms.length === 0) return text;
    // Build a naive regex from all terms (sorted longest first for best matching)
    const sorted = [...terms].sort((a, b) => b.en.length - a.en.length);
    const escaped = sorted.map(t => t.en.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
    if (escaped.length === 0) return text;
    const regex = new RegExp(`(${escaped.join("|")})`, "gi");
    const parts = text.split(regex);
    return parts.map((part, i) => {
      const match = sorted.find(t => t.en.toLowerCase() === part.toLowerCase());
      if (match) {
        return (
          <span
            key={i}
            className={styles.termGlow}
            onMouseEnter={(e) => {
              const rect = (e.target as HTMLElement).getBoundingClientRect();
              setHoveredTerm({ text: match.en, translation: match.zh, x: rect.left, y: rect.bottom + 6 });
            }}
            onMouseLeave={() => setHoveredTerm(null)}
          >
            {part}
          </span>
        );
      }
      return part;
    });
  }

  const enhanceChildren = (node: React.ReactNode): React.ReactNode => {
    if (typeof node === "string") return renderWithTermHighlight(node);
    if (Array.isArray(node)) return node.map((child, i) => <React.Fragment key={i}>{enhanceChildren(child)}</React.Fragment>);
    if (React.isValidElement(node)) {
        return React.cloneElement(node as React.ReactElement<any>, {}, enhanceChildren((node.props as any).children));
    }
    return node;
  };

  const renderMarkdownWithHighlight = (content: string) => {
    return (
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          p: ({ children }) => <p style={{ margin: "0 0 10px 0" }}>{enhanceChildren(children)}</p>,
          span: ({ children }) => <span>{enhanceChildren(children)}</span>,
          li: ({ children }) => <li>{enhanceChildren(children)}</li>,
          h1: ({ children }) => <h1>{enhanceChildren(children)}</h1>,
          h2: ({ children }) => <h2>{enhanceChildren(children)}</h2>,
          h3: ({ children }) => <h3>{enhanceChildren(children)}</h3>,
          h4: ({ children }) => <h4>{enhanceChildren(children)}</h4>,
          h5: ({ children }) => <h5>{enhanceChildren(children)}</h5>,
          h6: ({ children }) => <h6>{enhanceChildren(children)}</h6>,
          strong: ({ children }) => <strong>{enhanceChildren(children)}</strong>,
          em: ({ children }) => <em>{enhanceChildren(children)}</em>,
          td: ({ children }) => <td>{enhanceChildren(children)}</td>,
          th: ({ children }) => <th>{enhanceChildren(children)}</th>,
        }}
      >
        {preprocessMarkdownMath(content)}
      </ReactMarkdown>
    );
  };

  if (loading) {
    return (
      <div className={styles.editorContainer}>
        <div className={styles.loaderBox}>
          <Loader2 size={28} className={styles.spin} />
          <span>正在加载文档段落...</span>
        </div>
      </div>
    );
  }

  const modifiedCount = segments.filter(s => s.modified).length;

  return (
    <div className={styles.editorContainer}>
      <header className={styles.header}>
        <div className={styles.headerLeft}>
          <Link href="/workbench" className={styles.backBtn}>
            <ArrowLeft size={16} /> 返回工作台
          </Link>
          <div className={styles.divider} />
          <h1 className={styles.title}>
            {title === "Document Editor" ? "文档编辑器" : title}
            {modifiedCount > 0 && <span className={styles.unsavedBadge}>{modifiedCount} 未保存</span>}
          </h1>
        </div>

        <div className={styles.headerRight}>
          <div className={styles.statusBadge}>
            {saveStatus === "saving" ? (
              <><Loader2 size={14} className={styles.spin} /> 保存中...</>
            ) : saveStatus === "saved" ? (
              <><Check size={14} className={styles.successIcon} /> 已保存</>
            ) : (
              <span>就绪</span>
            )}
          </div>
          <button className={styles.primaryBtn} onClick={handleSave} disabled={modifiedCount === 0}>
            <Save size={15} /> 保存
          </button>
          <button className={styles.secondaryBtn}>
            <Download size={15} /> 导出
          </button>
        </div>
      </header>

      <div className={styles.canvasSplit}>
        {/* Left: Source (read-only) */}
        <div className={styles.pane}>
          <div className={styles.paneHeader}>
            <h3>原文文档 (只读)</h3>
            <span className={styles.langBadge}>英文 / 源文件</span>
          </div>
          <div
            className={styles.paneScroll}
            ref={leftPaneRef}
            onScroll={() => handleScroll("left")}
          >
            {segments.map((seg) => (
              <div
                key={seg.id}
                className={`${styles.blockRow} ${hoveredId === seg.id ? styles.rowHover : ""}`}
                onMouseEnter={() => setHoveredId(seg.id)}
                onMouseLeave={() => setHoveredId(null)}
              >
                <div className={styles.blockId}>{seg.id}</div>
                <div className={styles.blockContentReadonly}>
                  {renderMarkdownWithHighlight(seg.source)}
                </div>
              </div>
            ))}
            <div className={styles.bottomPadding} />
          </div>
        </div>

        {/* Right: Translation (editable) */}
        <div className={styles.pane}>
          <div className={styles.paneHeader}>
            <h3>翻译 / 审校</h3>
            <span className={styles.langBadge}>中文 / 目标文件</span>
          </div>
          <div
            className={styles.paneScroll}
            ref={rightPaneRef}
            onScroll={() => handleScroll("right")}
          >
            {segments.map((seg) => (
              <div
                key={`tgt-${seg.id}`}
                className={`${styles.blockRow} ${hoveredId === seg.id ? styles.rowHover : ""} ${seg.modified ? styles.rowModified : ""}`}
                onMouseEnter={() => setHoveredId(seg.id)}
                onMouseLeave={() => setHoveredId(null)}
              >
                <div className={styles.blockId}>{seg.id}</div>
                <textarea
                  className={`${styles.blockInput} translation-edit-textarea`}
                  value={seg.target || ""}
                  onChange={(e) => {
                    handleUpdate(seg.id, e.target.value);
                    autoSizeTranslationTextarea(e.currentTarget);
                  }}
                  ref={(el) => autoSizeTranslationTextarea(el)}
                  rows={2}
                  placeholder="请输入翻译内容..."
                />
              </div>
            ))}
            <div className={styles.bottomPadding} />
          </div>
        </div>
      </div>

      {/* Terminology tooltip */}
      {hoveredTerm && (
        <div
          className={styles.termTooltip}
          style={{ left: hoveredTerm.x, top: hoveredTerm.y }}
        >
          <strong>{hoveredTerm.text}</strong>
          <span>{hoveredTerm.translation}</span>
        </div>
      )}
    </div>
  );
}
