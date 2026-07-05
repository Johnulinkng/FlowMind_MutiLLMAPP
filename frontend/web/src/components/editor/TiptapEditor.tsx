"use client";

import React, { useEffect } from "react";
import { Bold, Italic, Underline as UnderlineIcon, List, ListOrdered } from "lucide-react";
import styles from "./editor.module.css";
import { useEditor, EditorContent } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import Underline from '@tiptap/extension-underline';
import { Markdown } from '@tiptap/markdown';
import { Extension } from '@tiptap/core';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';

export interface TermEntry {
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
                  if (!term.en || !term.en.trim()) return;
                  const escapedTerm = term.en.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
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

export default function TiptapEditor({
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

  // Helper to prevent onBlur when clicking toolbar buttons
  const preventBlur = (e: React.MouseEvent) => e.preventDefault();

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', width: '100%' }}>
      <div className={styles.editorToolbar}>
        <button
          type="button"
          onMouseDown={preventBlur}
          onClick={() => editor.chain().focus().toggleBold().run()}
          className={`${styles.toolbarBtn} ${editor.isActive('bold') ? styles.toolbarBtnActive : ''}`}
          title="加粗 (Ctrl+B)"
        >
          <Bold size={14} />
        </button>
        <button
          type="button"
          onMouseDown={preventBlur}
          onClick={() => editor.chain().focus().toggleItalic().run()}
          className={`${styles.toolbarBtn} ${editor.isActive('italic') ? styles.toolbarBtnActive : ''}`}
          title="斜体 (Ctrl+I)"
        >
          <Italic size={14} />
        </button>
        <button
          type="button"
          onMouseDown={preventBlur}
          onClick={() => editor.chain().focus().toggleUnderline().run()}
          className={`${styles.toolbarBtn} ${editor.isActive('underline') ? styles.toolbarBtnActive : ''}`}
          title="下划线 (Ctrl+U)"
        >
          <UnderlineIcon size={14} />
        </button>
        <div className={styles.toolbarDivider} />
        <button
          type="button"
          onMouseDown={preventBlur}
          onClick={() => editor.chain().focus().toggleBulletList().run()}
          className={`${styles.toolbarBtn} ${editor.isActive('bulletList') ? styles.toolbarBtnActive : ''}`}
          title="无序列表"
        >
          <List size={14} />
        </button>
        <button
          type="button"
          onMouseDown={preventBlur}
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
