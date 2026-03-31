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
          直接检索 <strong>RAG 知识库</strong> 内部向量片段。智能体会利用这些集合的数据支撑法律决策。
          您可以使用此面板验证涵盖范围、审计 Agent 检索到的上下文，或探索类案。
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
              {c === "laws" ? "法律法规" : "类案判卷"}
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
            {loading ? "检索中..." : "语义检索"}
          </button>
        </div>
      </form>

      {error && (
        <div className={styles.errorBox}>
          <strong>检索异常：</strong> {error}
        </div>
      )}

      {results !== null && !error && (
        <div className={styles.resultsBox}>
          <div className={styles.resultsHeader}>
            <span>正在从 <strong>{collection === "laws" ? "laws_collection" : "cases_collection"}</strong> 提取上下文</span>
            <span className={styles.resultNote}>这些片段将直接作为 Agent 分析事实的确切依据</span>
          </div>
          <pre className={styles.resultsPre}>{results || "该集合下暂未命中高相关度档案。"}</pre>
        </div>
      )}

      {results === null && !loading && !error && (
        <div className={styles.emptyState}>
          <Scale size={32} style={{ color: "var(--ink-faint)", marginBottom: 12 }} />
          <p>输入自然语言提问，以高维语义检索法律条文或真实类案卷宗。</p>
          <p className={styles.emptyHint}>建议尝试: "不当得利的构成要件" · "劳动争议中经济补偿金的计算标准" · "外观设计专利侵权判定原则"</p>
        </div>
      )}
    </div>
  );
}
