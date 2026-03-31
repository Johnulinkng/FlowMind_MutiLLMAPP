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
          从 <strong>patents_collection</strong> 向量库中检索相似专利与现有技术库。
          审查意见（OA）答复起草与新颖性判定 Agent 均会调用该底层能力。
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
              placeholder="例如: 神经网络推理优化方法"
            />
          </div>
          <button type="submit" className={styles.searchBtn} disabled={loading || !query.trim()}>
            {loading ? <Loader2 size={15} className={styles.spin} /> : <Search size={15} />}
            {loading ? "检索中..." : "检索专利库"}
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
            <span>正在从 <strong>patents_collection</strong> 提取专利片区</span>
            <span className={styles.resultNote}>这些片段将直接作为 Agent 分析事实的确切依据</span>
          </div>
          <pre className={styles.resultsPre}>{results || "库内暂无命中的相关专利文献。"}</pre>
        </div>
      )}

      {results === null && !loading && !error && (
        <div className={styles.emptyState}>
          <FileText size={32} style={{ color: "var(--ink-faint)", marginBottom: 12 }} />
          <p>从底层测试 Agent 专利起草时所使用的私有知识产权图谱与现有技术池。</p>
          <p className={styles.emptyHint}>尝试搜索："机器学习图推理" · "5G 无线通信协议架构" · "大分子化学合成工艺"</p>
        </div>
      )}
    </div>
  );
}
