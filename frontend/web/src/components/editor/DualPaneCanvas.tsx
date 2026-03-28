"use client";

import React, { useState, useEffect, useRef, useCallback } from "react";
import { ArrowLeft, Check, Save, Download, Loader2 } from "lucide-react";
import styles from "./editor.module.css";
import Link from "next/link";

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

  if (loading) {
    return (
      <div className={styles.editorContainer}>
        <div className={styles.loaderBox}>
          <Loader2 size={28} className={styles.spin} />
          <span>Loading document segments...</span>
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
            <ArrowLeft size={16} /> Back to Workbench
          </Link>
          <div className={styles.divider} />
          <h1 className={styles.title}>
            {title}
            {modifiedCount > 0 && <span className={styles.unsavedBadge}>{modifiedCount} unsaved</span>}
          </h1>
        </div>

        <div className={styles.headerRight}>
          <div className={styles.statusBadge}>
            {saveStatus === "saving" ? (
              <><Loader2 size={14} className={styles.spin} /> Saving...</>
            ) : saveStatus === "saved" ? (
              <><Check size={14} className={styles.successIcon} /> Saved</>
            ) : (
              <span>Ready</span>
            )}
          </div>
          <button className={styles.primaryBtn} onClick={handleSave} disabled={modifiedCount === 0}>
            <Save size={15} /> Save
          </button>
          <button className={styles.secondaryBtn}>
            <Download size={15} /> Export
          </button>
        </div>
      </header>

      <div className={styles.canvasSplit}>
        {/* Left: Source (read-only) */}
        <div className={styles.pane}>
          <div className={styles.paneHeader}>
            <h3>Source Document (Read-only)</h3>
            <span className={styles.langBadge}>EN / Source</span>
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
                  {renderWithTermHighlight(seg.source)}
                </div>
              </div>
            ))}
            <div className={styles.bottomPadding} />
          </div>
        </div>

        {/* Right: Translation (editable) */}
        <div className={styles.pane}>
          <div className={styles.paneHeader}>
            <h3>Translation / Review</h3>
            <span className={styles.langBadge}>ZH / Target</span>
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
                  className={styles.blockInput}
                  value={seg.target || ""}
                  onChange={(e) => handleUpdate(seg.id, e.target.value)}
                  rows={2}
                  placeholder="Enter translation..."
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
