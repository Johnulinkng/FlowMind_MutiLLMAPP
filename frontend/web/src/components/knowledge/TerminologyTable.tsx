"use client";

import React, { useEffect, useState, useCallback } from "react";
import { Search, Loader2, Plus, Trash2 } from "lucide-react";
import styles from "./table.module.css";

type Term = {
  _id: string;
  zh: string;
  en: string;
  domain?: string;
  source?: string;
};

type AddFormState = { zh: string; en: string; domain: string };

const EMPTY_FORM: AddFormState = { zh: "", en: "", domain: "" };

export default function TerminologyTable() {
  const [terms, setTerms] = useState<Term[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [showAdd, setShowAdd] = useState(false);
  const [form, setForm] = useState<AddFormState>(EMPTY_FORM);
  const [addLoading, setAddLoading] = useState(false);

  const fetchTerms = useCallback(async () => {
    try {
      const res = await fetch("/api/v1/terminology", {
        credentials: "include",
      });
      if (!res.ok) throw new Error("Failed to fetch");
      const data = await res.json();
      setTerms(data.terms || []);
    } catch (e) {
      console.error(e);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { fetchTerms(); }, [fetchTerms]);

  const filtered = terms.filter(t =>
    t.zh.includes(search) || t.en.toLowerCase().includes(search.toLowerCase())
  );

  async function handleAdd(e: React.FormEvent) {
    e.preventDefault();
    if (!form.zh.trim() || !form.en.trim()) return;
    setAddLoading(true);
    try {
      const res = await fetch("/api/v1/terminology", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ zh: form.zh.trim(), en: form.en.trim(), domain: form.domain.trim() || undefined }),
      });
      if (!res.ok) throw new Error("Failed to add term");
      setForm(EMPTY_FORM);
      setShowAdd(false);
      await fetchTerms();
    } catch (err) {
      console.error(err);
    } finally {
      setAddLoading(false);
    }
  }

  return (
    <div className={styles.tablePanel}>
      <header className={styles.tableHead}>
        <div className={styles.searchBox}>
          <Search size={16} className={styles.searchIcon} />
          <input
            type="text"
            placeholder="Search term or mapping..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className={styles.searchInput}
          />
        </div>
        <div className={styles.headRight}>
          <div className={styles.countBadge}>
            {terms.length} terms indexed
          </div>
          <button className={styles.addBtn} onClick={() => setShowAdd(s => !s)}>
            <Plus size={14} />
            Add term
          </button>
        </div>
      </header>

      {showAdd && (
        <form className={styles.addRow} onSubmit={handleAdd}>
          <input
            className={styles.addInput}
            placeholder="Chinese term (ZH)"
            value={form.zh}
            onChange={e => setForm(f => ({ ...f, zh: e.target.value }))}
            required
          />
          <input
            className={styles.addInput}
            placeholder="English mapping (EN)"
            value={form.en}
            onChange={e => setForm(f => ({ ...f, en: e.target.value }))}
            required
          />
          <input
            className={styles.addInput}
            placeholder="Domain (optional)"
            value={form.domain}
            onChange={e => setForm(f => ({ ...f, domain: e.target.value }))}
          />
          <button type="submit" className={styles.addSubmit} disabled={addLoading}>
            {addLoading ? <Loader2 size={14} className={styles.spin} /> : "Save"}
          </button>
          <button type="button" className={styles.addCancel} onClick={() => setShowAdd(false)}>
            Cancel
          </button>
        </form>
      )}

      <div className={styles.tableWrapper}>
        {loading ? (
          <div className={styles.loadingBox}>
            <Loader2 className={styles.spin} size={24} />
            Syncing terminology database...
          </div>
        ) : (
          <table className={styles.table}>
            <thead>
              <tr>
                <th>Source Term (ZH)</th>
                <th>Canonical Mapping (EN)</th>
                <th>Domain</th>
                <th>Source</th>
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
                  <td className={styles.sourceCol}>{t.source || "system"}</td>
                </tr>
              ))}
              {filtered.length === 0 && (
                <tr>
                  <td colSpan={4} className={styles.emptyRow}>
                    No terms matched. Try a different search.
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
