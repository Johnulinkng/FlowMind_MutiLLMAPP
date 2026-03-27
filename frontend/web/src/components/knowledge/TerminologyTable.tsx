"use client";

import React, { useEffect, useState } from "react";
import { Search, Loader2 } from "lucide-react";
import styles from "./table.module.css";

type Term = {
  _id: string;
  zh: string;
  en: string;
  domain?: string;
  source?: string;
};

export default function TerminologyTable() {
  const [terms, setTerms] = useState<Term[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");

  useEffect(() => {
    fetchTerms();
  }, []);

  const fetchTerms = async () => {
    try {
      const token = localStorage.getItem("token") || "";
      const res = await fetch("/api/v1/terminology", {
        headers: { "Authorization": `Bearer ${token}` }
      });
      if (!res.ok) throw new Error("Failed to fetch");
      const data = await res.json();
      setTerms(data.terms || []);
    } catch (e) {
      console.error(e);
    } finally {
      setLoading(false);
    }
  };

  const filtered = terms.filter(t => 
    t.zh.includes(search) || t.en.toLowerCase().includes(search.toLowerCase())
  );

  return (
    <div className={styles.tablePanel}>
      <header className={styles.tableHead}>
        <div className={styles.searchBox}>
          <Search size={16} className={styles.searchIcon} />
          <input 
            type="text" 
            placeholder="搜索原生术语或英文映射..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className={styles.searchInput}
          />
        </div>
        <div className={styles.countBadge}>
          已收录 {terms.length} 条核心规范
        </div>
      </header>

      <div className={styles.tableWrapper}>
        {loading ? (
          <div className={styles.loadingBox}>
            <Loader2 className={styles.spin} size={24} /> 正在同步云端词库
          </div>
        ) : (
          <table className={styles.table}>
            <thead>
              <tr>
                <th>原学术语 (ZH)</th>
                <th>权威映射 (EN)</th>
                <th>技术图谱领域</th>
                <th>数据源追溯</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map(t => (
                <tr key={t._id}>
                  <td className={styles.termZh}>{t.zh}</td>
                  <td className={styles.termEn}>{t.en}</td>
                  <td>
                    {t.domain && <span className={styles.domainBadge}>{t.domain}</span>}
                  </td>
                  <td className={styles.sourceCol}>{t.source || "System"}</td>
                </tr>
              ))}
              {filtered.length === 0 && (
                <tr>
                  <td colSpan={4} className={styles.emptyRow}>
                    未命中任何机构词汇，请放宽搜索维度。
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
