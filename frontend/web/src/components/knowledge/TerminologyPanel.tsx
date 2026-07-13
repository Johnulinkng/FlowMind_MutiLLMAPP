"use client";

import React, { useEffect, useState, useCallback } from "react";
import { Search, Plus, Trash2, Loader2, UploadCloud, CheckCircle, AlertTriangle, Download } from "lucide-react";
import styles from "./table.module.css";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";

type LanguageCode = "zh" | "en" | "ja" | "ko";
type LanguageTermMap = Partial<Record<LanguageCode, string>>;
type Term = { _id?: string; id?: string; zh?: string; en?: string; ja?: string; ko?: string; terms?: LanguageTermMap; domain?: string; source?: string };
type AddForm = { zh: string; en: string; ja: string; ko: string; domain: string };
const EMPTY: AddForm = { zh: "", en: "", ja: "", ko: "", domain: "" };
const LANGUAGE_ORDER: LanguageCode[] = ["zh", "en", "ja", "ko"];
const TERM_PAGE_SIZE = 50;

function termValue(term: Term, language: LanguageCode): string {
  return String(term.terms?.[language] ?? term[language] ?? "").trim();
}

function termSummary(term: Term): string {
  return LANGUAGE_ORDER
    .map(lang => {
      const value = termValue(term, lang);
      return value ? `${lang.toUpperCase()}: ${value}` : "";
    })
    .filter(Boolean)
    .join(" / ");
}

export default function TerminologyPanel() {
  const [terms, setTerms] = useState<Term[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [visibleTermCount, setVisibleTermCount] = useState(TERM_PAGE_SIZE);
  const [showAdd, setShowAdd] = useState(false);
  const [form, setForm] = useState<AddForm>(EMPTY);
  const [addLoading, setAddLoading] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  // Uploader state
  const [uploadLoading, setUploadLoading] = useState(false);
  const [uploadStatus, setUploadStatus] = useState<"idle" | "success" | "error">("idle");
  const [uploadMsg, setUploadMsg] = useState("");
  const fileInputRef = React.useRef<HTMLInputElement>(null);

  // Confirm Dialog State
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [termToDelete, setTermToDelete] = useState<Term | null>(null);

  const fetchTerms = useCallback(async () => {
    try {
      const res = await fetch("/api/v1/terminology", { credentials: "include" });
      if (!res.ok) throw new Error("Failed");
      const data = await res.json();
      setTerms(data.terms ?? []);
    } catch {
      setTerms([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { fetchTerms(); }, [fetchTerms]);

  const filtered = terms.filter(t => {
    const needle = search.trim().toLowerCase();
    if (!needle) return true;
    return LANGUAGE_ORDER.some(lang => termValue(t, lang).toLowerCase().includes(needle));
  });
  const visibleTerms = filtered.slice(0, visibleTermCount);

  useEffect(() => {
    setVisibleTermCount(TERM_PAGE_SIZE);
  }, [search]);

  async function handleAdd(e: React.FormEvent) {
    e.preventDefault();
    const termsMap = {
      zh: form.zh.trim(),
      en: form.en.trim(),
      ja: form.ja.trim(),
      ko: form.ko.trim(),
    };
    if (Object.values(termsMap).filter(Boolean).length < 2) return;
    setAddLoading(true);
    try {
      const res = await fetch("/api/v1/terminology", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...termsMap,
          terms: termsMap,
          domain: form.domain.trim() || undefined,
        }),
      });
      if (!res.ok) throw new Error("Failed to add");
      setForm(EMPTY);
      setShowAdd(false);
      await fetchTerms();
    } catch (err) {
      console.error(err);
    } finally {
      setAddLoading(false);
    }
  }

  function promptDelete(term: Term) {
    setTermToDelete(term);
    setConfirmOpen(true);
  }

  async function handleDeleteConfirm() {
    if (!termToDelete) return;
    const term = termToDelete;
    const id = term.id ?? term._id ?? "";
    if (!id) return;
    
    setConfirmOpen(false);
    setTermToDelete(null);
    setDeletingId(id);
    try {
      const res = await fetch(`/api/v1/terminology/${id}`, {
        method: "DELETE",
        credentials: "include",
      });
      if (!res.ok) throw new Error("Delete failed");
      setTerms(prev => prev.filter(t => (t.id ?? t._id) !== id));
    } catch (err) {
      console.error(err);
    } finally {
      setDeletingId(null);
    }
  }

  async function handleUpload(file: File) {
    if (!file.name.endsWith(".xlsx") && !file.name.endsWith(".csv")) {
      setUploadStatus("error");
      setUploadMsg("Only .xlsx or .csv files are accepted");
      return;
    }
    setUploadLoading(true);
    setUploadStatus("idle");
    try {
      const base64 = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.readAsDataURL(file);
        reader.onload = () => resolve((reader.result?.toString() ?? "").split(",")[1] ?? "");
        reader.onerror = reject;
      });
      const res = await fetch("/api/v1/terminology/import", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ base64Content: base64 }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error((err as any).error ?? "Upload failed");
      }
      const data = await res.json();
      setUploadStatus("success");
      setUploadMsg(`Imported ${data.imported ?? data.insertedCount ?? "?"} terms`);
      await fetchTerms();
      setTimeout(() => setUploadStatus("idle"), 4000);
    } catch (err: any) {
      setUploadStatus("error");
      setUploadMsg(err.message ?? "Unknown error");
    } finally {
      setUploadLoading(false);
    }
  }

  function handleExport() {
    const tsv = ["ZH\tEN\tJA\tKO\tDomain\tSource",
      ...terms.map(t => `${termValue(t, "zh")}\t${termValue(t, "en")}\t${termValue(t, "ja")}\t${termValue(t, "ko")}\t${t.domain ?? ""}\t${t.source ?? "system"}`)
    ].join("\n");
    const blob = new Blob([tsv], { type: "text/tab-separated-values" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "terminology_export.tsv";
    a.click();
  }

  return (
    <div className={styles.panelRoot}>
      {/* Action bar */}
      <div className={styles.actionBar}>
        <div className={styles.searchBox}>
          <Search size={14} className={styles.searchIcon} />
          <input
            type="text"
            placeholder="搜索原文或翻译..."
            value={search}
            onChange={e => setSearch(e.target.value)}
            className={styles.searchInput}
          />
        </div>
        <div className={styles.actionRight}>
          <span className={styles.countBadge}>{terms.length} 条术语</span>
          <button className={styles.btnIcon} onClick={handleExport} title="导出为 TSV">
            <Download size={14} /> 导出
          </button>
          <label
            className={`${styles.btnIcon} ${uploadLoading ? styles.uploading : ""}`}
            style={{ cursor: "pointer" }}
            title="导入 Excel/CSV 字典"
          >
            {uploadLoading
              ? <Loader2 size={14} className={styles.spin} />
              : uploadStatus === "success"
              ? <CheckCircle size={14} style={{ color: "var(--teal)" }} />
              : uploadStatus === "error"
              ? <AlertTriangle size={14} style={{ color: "var(--red)" }} />
              : <UploadCloud size={14} />
            }
            {uploadLoading ? "导入中..." : uploadStatus === "success" ? uploadMsg : uploadStatus === "error" ? uploadMsg : "导入 .xlsx"}
            <input
              ref={fileInputRef}
              type="file"
              accept=".xlsx,.csv"
              hidden
              onChange={e => { const f = e.target.files?.[0]; if (f) handleUpload(f); }}
            />
          </label>
          <button className={styles.btnPrimary} onClick={() => setShowAdd(s => !s)}>
            <Plus size={14} /> 新增术语
          </button>
        </div>
      </div>

      {/* Add row */}
      {showAdd && (
        <form className={styles.addRow} onSubmit={handleAdd}>
          <input className={styles.addInput} placeholder="中文术语" value={form.zh} onChange={e => setForm(f => ({ ...f, zh: e.target.value }))} />
          <input className={styles.addInput} placeholder="英文术语" value={form.en} onChange={e => setForm(f => ({ ...f, en: e.target.value }))} />
          <input className={styles.addInput} placeholder="日文术语" value={form.ja} onChange={e => setForm(f => ({ ...f, ja: e.target.value }))} />
          <input className={styles.addInput} placeholder="韩文术语" value={form.ko} onChange={e => setForm(f => ({ ...f, ko: e.target.value }))} />
          <input className={styles.addInput} placeholder="适用领域 (选填)" value={form.domain} onChange={e => setForm(f => ({ ...f, domain: e.target.value }))} />
          <button type="submit" className={styles.addSubmit} disabled={addLoading}>
            {addLoading ? <Loader2 size={14} className={styles.spin} /> : "保存"}
          </button>
          <button type="button" className={styles.addCancel} onClick={() => setShowAdd(false)}>取消</button>
        </form>
      )}

      {/* Table */}
      <div className={styles.tableWrapper}>
        {loading ? (
          <div className={styles.loadingBox}><Loader2 className={styles.spin} size={22} /> 正在同步字典库...</div>
        ) : (
          <table className={styles.table}>
            <thead>
              <tr>
                <th>中文 (ZH)</th>
                <th>英文 (EN)</th>
                <th>日文 (JA)</th>
                <th>韩文 (KO)</th>
                <th>领域</th>
                <th>来源</th>
                <th style={{ width: 48 }}></th>
              </tr>
            </thead>
            <tbody>
              {visibleTerms.map(t => {
                const id = t.id ?? t._id ?? "";
                return (
                  <tr key={id}>
                    <td className={styles.termZh}>{termValue(t, "zh") || "-"}</td>
                    <td className={styles.termEn}>{termValue(t, "en") || "-"}</td>
                    <td className={styles.termEn}>{termValue(t, "ja") || "-"}</td>
                    <td className={styles.termEn}>{termValue(t, "ko") || "-"}</td>
                    <td>{t.domain && <span className={styles.domainBadge}>{t.domain}</span>}</td>
                    <td className={styles.sourceCol}>{t.source ?? "system"}</td>
                    <td>
                      <button
                        className={styles.deleteBtn}
                        disabled={deletingId === id}
                        onClick={() => promptDelete(t)}
                        title="Delete term"
                      >
                        {deletingId === id
                          ? <Loader2 size={13} className={styles.spin} />
                          : <Trash2 size={13} />
                        }
                      </button>
                    </td>
                  </tr>
                );
              })}
              {filtered.length === 0 && (
                <tr><td colSpan={7} className={styles.emptyRow}>暂无术语。请新增或上传字典文件以初始化。</td></tr>
              )}
            </tbody>
          </table>
        )}
      </div>
      {!loading && visibleTerms.length < filtered.length && (
        <div className={styles.tableFooter}>
          <button
            className={styles.loadMoreButton}
            onClick={() => setVisibleTermCount((count) => count + TERM_PAGE_SIZE)}
          >
            显示更多（剩余 {filtered.length - visibleTerms.length} 条）
          </button>
        </div>
      )}

      <ConfirmDialog
        isOpen={confirmOpen}
        title="删除术语确认"
        message={`您确定要永久删除字典项目 "${termToDelete ? termSummary(termToDelete) : ""}" 吗？此操作将同步至大模型知识库且无法撤销。`}
        onConfirm={handleDeleteConfirm}
        onCancel={() => setConfirmOpen(false)}
      />
    </div>
  );
}
