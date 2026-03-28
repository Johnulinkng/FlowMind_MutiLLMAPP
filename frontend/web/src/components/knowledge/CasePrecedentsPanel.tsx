"use client";

import React, { useState } from "react";
import { Search, Loader2, Scale, BookOpen, ExternalLink } from "lucide-react";
import styles from "./search-panel.module.css";

type SearchCollection = "laws" | "cases";

export default function CasePrecedentsPanel() {
  const [query, setQuery] = useState("");
  const [collection, setCollection] = useState<SearchCollection>("laws");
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
        `/api/v1/knowledge/search?q=${encodeURIComponent(query)}&collection=${collection}`,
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
        <Scale size={16} style={{ color: "var(--brand)", flexShrink: 0 }} />
        <p>
          Search the <strong>RAG knowledge base</strong> directly. The AI agent uses these same collections when
          researching your legal queries. Use this panel to verify coverage, audit retrieved context, or explore precedents.
        </p>
      </div>

      <form className={styles.searchForm} onSubmit={handleSearch}>
        <div className={styles.collectionToggle}>
          {(["laws", "cases"] as SearchCollection[]).map(c => (
            <button
              key={c}
              type="button"
              className={`${styles.toggleBtn}${collection === c ? ` ${styles.toggleActive}` : ""}`}
              onClick={() => setCollection(c)}
            >
              {c === "laws" ? <BookOpen size={13} /> : <Scale size={13} />}
              {c === "laws" ? "Statutes & Laws" : "Case Precedents"}
            </button>
          ))}
        </div>

        <div className={styles.inputRow}>
          <div className={styles.inputWrap}>
            <Search size={15} className={styles.inputIcon} />
            <input
              className={styles.queryInput}
              type="text"
              value={query}
              onChange={e => setQuery(e.target.value)}
              placeholder={collection === "laws" ? "e.g. 违约金上限 合同法" : "e.g. 劳动合同解除 经济补偿金"}
            />
          </div>
          <button type="submit" className={styles.searchBtn} disabled={loading || !query.trim()}>
            {loading ? <Loader2 size={15} className={styles.spin} /> : <Search size={15} />}
            {loading ? "Searching..." : "Search"}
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
            <span>Retrieved context from <strong>{collection === "laws" ? "laws_collection" : "cases_collection"}</strong></span>
            <span className={styles.resultNote}>This is the exact context your AI agent sees</span>
          </div>
          <pre className={styles.resultsPre}>{results || "No matching documents found in this collection."}</pre>
        </div>
      )}

      {results === null && !loading && !error && (
        <div className={styles.emptyState}>
          <Scale size={32} style={{ color: "var(--ink-faint)", marginBottom: 12 }} />
          <p>Enter a legal query to search statutes or case precedents from the vector database.</p>
          <p className={styles.emptyHint}>Try: "合同违约金" · "劳动争议" · "知识产权侵权"</p>
        </div>
      )}
    </div>
  );
}
