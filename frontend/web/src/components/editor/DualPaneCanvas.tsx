"use client";

import React, { useState, useEffect, useRef, useCallback } from "react";
import { ArrowLeft, Check, Save, Download, Loader2, Bold, Italic, Underline as UnderlineIcon, List, ListOrdered } from "lucide-react";
import styles from "./editor.module.css";
import Link from "next/link";
import { useEditor, EditorContent } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import Underline from '@tiptap/extension-underline';
import { Markdown } from '@tiptap/markdown';
import { Extension } from '@tiptap/core';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { preprocessMarkdownMath } from "@/lib/format";
import { usePaneScrollSync } from "@/hooks/usePaneScrollSync";
import rehypeRaw from "rehype-raw";
import rehypeSanitize, { defaultSchema } from "rehype-sanitize";
import { MarkdownCodeBlock } from "@/components/agent/markdown-code";
import { useInView } from "react-intersection-observer";

function LazyRow({ children, forceRender }: { children: React.ReactNode, forceRender?: boolean }) {
  const { ref, inView, entry } = useInView({
    rootMargin: "2000px 0px", // Load slightly ahead to prevent flickering
  });
  
  const [height, setHeight] = useState<number | undefined>(undefined);

  useEffect(() => {
    if (!inView && !forceRender && entry?.target) {
      setHeight(entry.target.getBoundingClientRect().height);
    }
  }, [inView, forceRender, entry]);

  const shouldRender = inView || forceRender;

  return (
    <div ref={ref} style={{ minHeight: shouldRender ? undefined : (height || 60), height: shouldRender ? undefined : (height || 60) }}>
      {shouldRender ? children : null}
    </div>
  );
}

const generalSanitizeSchema = {
    ...defaultSchema,
    tagNames: [...(defaultSchema.tagNames || []), "mark", "span", "font", "center", "br", "hr"],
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
        span: [...(defaultSchema.attributes?.span || []), "style", "class"],
        mark: [
            ...((defaultSchema.attributes?.mark as any[]) || []),
            ["risk", /^(safe|warn|danger)$/],
        ],
    },
} as unknown as Parameters<typeof rehypeSanitize>[0];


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

const TerminologyHighlight = Extension.create({
  name: 'terminologyHighlight',

  addOptions() {
    return {
      terms: [] as TermEntry[],
      onHover: null as ((hoverData: { text: string; translation: string; x: number; y: number } | null) => void) | null,
    };
  },

  addProseMirrorPlugins() {
    const { terms, onHover } = this.options;

    return [
      new Plugin({
        key: new PluginKey('terminologyHighlight'),
        state: {
          init() {
            return DecorationSet.empty;
          },
          apply(tr, oldState) {
            const doc = tr.doc;
            const decorations: Decoration[] = [];

            if (!terms || terms.length === 0) return DecorationSet.empty;

            const sortedTerms = [...terms].sort((a, b) => b.en.length - a.en.length);
            
            doc.descendants((node, pos) => {
              if (node.isText && node.text) {
                const text = node.text;
                sortedTerms.forEach(term => {
                  if (!term.en || !term.en.trim()) return; // Fix infinite loop
                  const escapedTerm = term.en.replace(/[.*+?^${}()|[\\]\\\\]/g, "\\\\$&");
                  const regex = new RegExp(`(${escapedTerm})`, 'gi');
                  let match;
                  while ((match = regex.exec(text)) !== null) {
                    const start = pos + match.index;
                    const end = start + match[0].length;
                    decorations.push(
                      Decoration.inline(start, end, {
                        class: styles.termGlow,
                        'data-term': term.en,
                        'data-translation': term.zh,
                      })
                    );
                  }
                });
              }
            });

            return DecorationSet.create(doc, decorations);
          },
        },
        props: {
          decorations(state) {
            return this.getState(state);
          },
          handleDOMEvents: {
            mouseover(view, event) {
              const target = event.target as HTMLElement;
              if (target && target.classList.contains(styles.termGlow || "")) {
                const term = target.getAttribute('data-term') || '';
                const translation = target.getAttribute('data-translation') || '';
                const rect = target.getBoundingClientRect();
                onHover?.({
                  text: term,
                  translation,
                  x: rect.left,
                  y: rect.bottom + 6
                });
              }
              return false;
            },
            mouseout(view, event) {
              const target = event.target as HTMLElement;
              if (target && target.classList.contains(styles.termGlow || "")) {
                onHover?.(null);
              }
              return false;
            }
          }
        }
      })
    ];
  }
});

function TiptapEditor({
  initialContent,
  onChange,
  onBlur,
  terms,
  onHoverTerm
}: {
  initialContent: string;
  onChange: (markdown: string) => void;
  onBlur: () => void;
  terms: TermEntry[];
  onHoverTerm: (hoverData: { text: string; translation: string; x: number; y: number } | null) => void;
}) {
  const [isReady, setIsReady] = React.useState(false);

  const editor = useEditor({
    extensions: [
      StarterKit,
      Underline,
      Markdown,
      TerminologyHighlight.configure({
        terms,
        onHover: onHoverTerm,
      })
    ],
    content: initialContent,
    contentType: 'markdown',
    onUpdate: ({ editor }) => {
      onChange(editor.getMarkdown());
    },
    onBlur: () => {
      onBlur();
    },
    editorProps: {
      attributes: {
        class: `${styles.blockContentReadonly} translation-edit-surface`,
        style: 'outline: none; min-height: 40px;'
      }
    }
  });

  // Auto focus and move cursor to end
  useEffect(() => {
    if (editor && !isReady) {
      // Force setContent so @tiptap/markdown parses it (bypasses useEditor's default HTML parser)
      editor.commands.setContent(initialContent, { emitUpdate: false, contentType: 'markdown' });
      editor.commands.focus('end');
      setIsReady(true);
    }
  }, [editor, isReady, initialContent]);

  if (!editor) {
    return null;
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', width: '100%' }}>
      <div className={styles.editorToolbar}>
        <button
          type="button"
          onClick={() => editor.chain().focus().toggleBold().run()}
          className={`${styles.toolbarBtn} ${editor.isActive('bold') ? styles.toolbarBtnActive : ''}`}
          title="加粗 (Ctrl+B)"
        >
          <Bold size={14} />
        </button>
        <button
          type="button"
          onClick={() => editor.chain().focus().toggleItalic().run()}
          className={`${styles.toolbarBtn} ${editor.isActive('italic') ? styles.toolbarBtnActive : ''}`}
          title="斜体 (Ctrl+I)"
        >
          <Italic size={14} />
        </button>
        <button
          type="button"
          onClick={() => editor.chain().focus().toggleUnderline().run()}
          className={`${styles.toolbarBtn} ${editor.isActive('underline') ? styles.toolbarBtnActive : ''}`}
          title="下划线 (Ctrl+U)"
        >
          <UnderlineIcon size={14} />
        </button>
        <div className={styles.toolbarDivider} />
        <button
          type="button"
          onClick={() => editor.chain().focus().toggleBulletList().run()}
          className={`${styles.toolbarBtn} ${editor.isActive('bulletList') ? styles.toolbarBtnActive : ''}`}
          title="无序列表"
        >
          <List size={14} />
        </button>
        <button
          type="button"
          onClick={() => editor.chain().focus().toggleOrderedList().run()}
          className={`${styles.toolbarBtn} ${editor.isActive('orderedList') ? styles.toolbarBtnActive : ''}`}
          title="有序列表"
        >
          <ListOrdered size={14} />
        </button>
      </div>
      <div className={styles.editableAreaWrapper} onKeyDown={(e) => {
        if (e.key === 'Escape') {
          editor.commands.blur();
        }
      }}>
        <EditorContent editor={editor} />
      </div>
    </div>
  );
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
  const [activeSegmentText, setActiveSegmentText] = useState<string>("");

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
    // Flush any active edits to the segments array before saving to backend
    let segmentsToSave = segments;
    if (activeSegmentId) {
      segmentsToSave = segments.map((s) =>
        s.id === activeSegmentId ? { ...s, target: activeSegmentText, modified: true } : s
      );
      setSegments(segmentsToSave);
      // Optional: exit edit mode on save
      setActiveSegmentId(null);
    }

    setSaveStatus("saving");
    try {
      const res = await fetch(`/api/v1/cases/${caseId}/translations`, {
        method: "PUT",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sections: segmentsToSave }),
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

  const normalizeMarkdown = (text: string) => {
    if (!text) return "";
    // Unescape markdown characters that might have been serialized by previous versions
    return text.replace(/\\\*/g, '*').replace(/\\_/g, '_');
  };

  const renderMarkdownWithHighlight = (content: string) => {
    return (
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        rehypePlugins={[rehypeRaw, [rehypeSanitize, generalSanitizeSchema]]}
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
          code: MarkdownCodeBlock,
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
                  <LazyRow>
                    {renderMarkdownWithHighlight(normalizeMarkdown(seg.source))}
                  </LazyRow>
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
                <LazyRow forceRender={activeSegmentId === seg.id}>
                  {activeSegmentId === seg.id ? (
                    <TiptapEditor
                      initialContent={activeSegmentText}
                      onChange={(markdown) => setActiveSegmentText(markdown)}
                      onBlur={() => {
                        handleUpdate(seg.id, activeSegmentText);
                      }}
                      terms={terms}
                      onHoverTerm={setHoveredTerm}
                    />
                  ) : (
                    <div
                      className={styles.blockContentReadonly}
                      onClick={() => {
                        if (activeSegmentId && activeSegmentId !== seg.id) {
                          handleUpdate(activeSegmentId, activeSegmentText);
                        }
                        setActiveSegmentId(seg.id);
                        setActiveSegmentText(normalizeMarkdown(seg.target || ""));
                      }}
                      style={{ cursor: "text" }}
                    >
                      {renderMarkdownWithHighlight(normalizeMarkdown(seg.target || ""))}
                    </div>
                  )}
                </LazyRow>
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
