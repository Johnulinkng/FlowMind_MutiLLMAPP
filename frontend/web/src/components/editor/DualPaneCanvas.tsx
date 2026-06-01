"use client";

import React, { useState, useEffect, useRef, useCallback } from "react";
import { ArrowLeft, Check, Save, Download, Loader2 } from "lucide-react";
import styles from "./editor.module.css";
import Link from "next/link";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { preprocessMarkdownMath } from "@/lib/format";
import { usePaneScrollSync } from "@/hooks/usePaneScrollSync";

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

function htmlToMarkdown(html: string, originalPara: string): string {
  let temp = html
    .replace(/<strong\b[^>]*>([\s\S]*?)<\/strong>/gi, "**$1**")
    .replace(/<b\b[^>]*>([\s\S]*?)<\/b>/gi, "**$1**")
    .replace(/<em\b[^>]*>([\s\S]*?)<\/em>/gi, "*$1*")
    .replace(/<i\b[^>]*>([\s\S]*?)<\/i>/gi, "*$1*")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/p>/gi, "\n")
    .replace(/<\/h[1-6]>/gi, "\n")
    .replace(/<[^>]+>/g, "");

  temp = temp
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'");

  let text = temp.trim();

  // Check headings
  const headingMatch = originalPara.match(/^(#{1,6}\s+)/);
  if (headingMatch && headingMatch[1] && !text.startsWith(headingMatch[1])) {
    text = text.replace(/^#{1,6}\s+/, "");
    text = headingMatch[1] + text;
  }

  // Check lists
  const listMatch = originalPara.match(/^([\s]*[-*+]\s+)/);
  if (listMatch && listMatch[1] && !text.startsWith(listMatch[1])) {
    text = text.replace(/^[\s]*[-*+]\s+/, "");
    text = listMatch[1] + text;
  }

  const numListMatch = originalPara.match(/^([\s]*\d+\.\s+)/);
  if (numListMatch && numListMatch[1] && !text.startsWith(numListMatch[1])) {
    text = text.replace(/^[\s]*\d+\.\s+/, "");
    text = numListMatch[1] + text;
  }

  // Check code blocks (e.g. ```mermaid)
  const codeBlockMatch = originalPara.match(/^(```\w*\n?)/);
  if (codeBlockMatch && codeBlockMatch[1] && !text.startsWith("```")) {
    text = text.replace(/^```\w*\n?/, "").replace(/```$/, "");
    const opening = codeBlockMatch[1].endsWith("\n") ? codeBlockMatch[1] : (codeBlockMatch[1] + "\n");
    text = opening + text + "\n```";
  }

  return text;
}

export default function DualPaneCanvas({ caseId }: { caseId: string }) {
  const [segments, setSegments] = useState<Segment[]>([]);
  const [terms, setTerms] = useState<TermEntry[]>([]);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [hoveredTerm, setHoveredTerm] = useState<{ text: string; translation: string; x: number; y: number } | null>(null);
  const [loading, setLoading] = useState(true);
  const [saveStatus, setSaveStatus] = useState<"idle" | "saving" | "saved">("idle");
  const [title, setTitle] = useState("Document Editor");
  const [activeSegmentId, setActiveSegmentId] = useState<string | null>(null);

  const leftPaneRef = useRef<HTMLDivElement>(null);
  const rightPaneRef = useRef<HTMLDivElement>(null);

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
  const handleScroll = usePaneScrollSync(leftPaneRef, rightPaneRef, null, null);

  const handleUpdate = useCallback((id: string, newText: string) => {
    setSegments(prev => prev.map(s => s.id === id ? { ...s, target: newText, modified: true } : s));
    setSaveStatus("idle");
  }, []);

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
          code({ className, children, ...props }) {
            const match = /language-(\w+)/.exec(className || '');
            return match ? (
              <pre style={{ background: '#1e1e1e', color: '#d4d4d4', padding: '12px 16px', borderRadius: '8px', overflowX: 'auto', fontFamily: 'monospace', fontSize: '0.85rem', lineHeight: '1.5', margin: '8px 0', width: '100%' }}>
                <code className={className} {...props}>{children}</code>
              </pre>
            ) : (
              <code className={className} {...props} style={{ background: 'rgba(0,0,0,0.06)', padding: '2px 4px', borderRadius: '4px', fontFamily: 'monospace' }}>{children}</code>
            );
          }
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
            {saveStatus === "saving" && (
              <>
                <Loader2 size={14} className={styles.spin} />
                <span>正在保存...</span>
              </>
            )}
            {saveStatus === "saved" && (
              <>
                <Check size={14} className={styles.successIcon} />
                <span>修改已保存</span>
              </>
            )}
          </div>

          <button
            className={styles.primaryBtn}
            onClick={handleSave}
            disabled={modifiedCount === 0 || saveStatus === "saving"}
          >
            <Save size={16} /> 保存修改
          </button>
        </div>
      </header>

      <div className={styles.canvasSplit}>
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
            {segments.map((seg, idx) => (
              <div
                key={seg.id}
                data-para-idx={idx}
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
            {segments.map((seg, idx) => (
              <div
                key={`tgt-${seg.id}`}
                data-trans-idx={idx}
                className={`${styles.blockRow} ${hoveredId === seg.id ? styles.rowHover : ""} ${seg.modified ? styles.rowModified : ""}`}
                onMouseEnter={() => setHoveredId(seg.id)}
                onMouseLeave={() => setHoveredId(null)}
              >
                <div className={styles.blockId}>{seg.id}</div>
                {activeSegmentId === seg.id ? (
                  <div
                    className={`${styles.blockContentReadonly} translation-edit-surface`}
                    contentEditable
                    suppressContentEditableWarning
                    ref={(el) => {
                      if (el) {
                        window.requestAnimationFrame(() => {
                          el.focus();
                          const range = document.createRange();
                          range.selectNodeContents(el);
                          range.collapse(false);
                          const selection = window.getSelection();
                          selection?.removeAllRanges();
                          selection?.addRange(range);
                        });
                      }
                    }}
                    onBlur={(e) => {
                      const html = e.currentTarget.innerHTML;
                      const md = htmlToMarkdown(html, seg.target || "");
                      handleUpdate(seg.id, md);
                      setActiveSegmentId(null);
                    }}
                    style={{ outline: "none", cursor: "text", width: "100%" }}
                  >
                    {renderMarkdownWithHighlight(seg.target || "")}
                  </div>
                ) : (
                  <div
                    className={styles.blockContentReadonly}
                    onClick={() => setActiveSegmentId(seg.id)}
                    style={{ cursor: "text" }}
                  >
                    {renderMarkdownWithHighlight(seg.target || "")}
                  </div>
                )}
              </div>
            ))}
            <div className={styles.bottomPadding} />
          </div>
        </div>
      </div>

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
