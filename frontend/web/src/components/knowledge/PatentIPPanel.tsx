"use client";

import React, { useState } from "react";
import { Search, Loader2, FileText } from "lucide-react";
import styles from "./search-panel.module.css";

export default function PatentIPPanel() {
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(false);
  const [results, setResults] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function handleSearch(e: React.FormEvent) {
    e.preventDefault();
    if (!query.trim()) return;
    setLoading(true);
    setError(null);
    setResults(null);
    try {
      const res = await fetch(
        `/api/v1/knowledge/search?q=${encodeURIComponent(query)}&collection=patents`,
        { credentials: "include" }
      );
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error((body as any).message ?? `HTTP ${res.status}`);
      }
      const data = await res.json();
      setResults(data.results ?? "No results returned.");
    } catch (err: any) {
      setError(err.message ?? "Search failed");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className={styles.panelRoot}>
      <div className={styles.description}>
        <FileText size={16} style={{ color: "var(--brand)", flexShrink: 0 }} />
        <p>
          Search the <strong>patents_collection</strong> vector database for prior art and IP precedents.
          The Research Agent uses this during patent OA reply generation and novelty analysis.
        </p>
      </div>

      <form className={styles.searchForm} onSubmit={handleSearch}>
        <div className={styles.inputRow}>
          <div className={styles.inputWrap}>
            <Search size={15} className={styles.inputIcon} />
            <input
              className={styles.queryInput}
              type="text"
              value={query}
              onChange={e => setQuery(e.target.value)}
              placeholder="e.g. neural network inference optimization method"
            />
          </div>
          <button type="submit" className={styles.searchBtn} disabled={loading || !query.trim()}>
            {loading ? <Loader2 size={15} className={styles.spin} /> : <Search size={15} />}
            {loading ? "Searching..." : "Search Patents"}
          </button>
        </div>
      </form>

      {error && (
        <div className={styles.errorBox}>
          <strong>Search error:</strong> {error}
        </div>
      )}

      {results !== null && !error && (
        <div className={styles.resultsBox}>
          <div className={styles.resultsHeader}>
            <span>Retrieved context from <strong>patents_collection</strong></span>
            <span className={styles.resultNote}>This is the exact context your AI agent sees</span>
          </div>
          <pre className={styles.resultsPre}>{results || "No matching patents found in this collection."}</pre>
        </div>
      )}

      {results === null && !loading && !error && (
        <div className={styles.emptyState}>
          <FileText size={32} style={{ color: "var(--ink-faint)", marginBottom: 12 }} />
          <p>Search the patent prior art database used by the AI agent during OA reply drafting.</p>
          <p className={styles.emptyHint}>Try: "machine learning inference" · "wireless communication protocol" · "chemical synthesis"</p>
        </div>
      )}
    </div>
  );
}
