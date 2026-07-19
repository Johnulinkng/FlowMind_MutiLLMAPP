"use client";

import React, { useEffect, useState } from "react";
import { Search, Plus, Trash2, Loader2, UploadCloud, CheckCircle, AlertTriangle, Download, Pencil, Save, X } from "lucide-react";
import styles from "./table.module.css";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import {
  preloadTerminology,
  updateTerminologyTerms,
  useTerminologyStore,
  type TerminologyTerm,
} from "@/lib/terminology-store";
import { TerminologySkeleton } from "./terminology-skeleton";

type LanguageCode = "zh" | "en" | "ja" | "ko";
type LanguageTermMap = Partial<Record<LanguageCode, string>>;
type Term = TerminologyTerm;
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

function sourceLabel(source: string | undefined): string {
  const labels: Record<string, string> = {
    source_preflight: "翻译前确认",
    translation: "译文修改确认",
    translation_edit: "译文修改确认",
    manual: "手动添加",
    import: "批量导入",
    system: "系统内置",
  };
  return labels[source ?? "system"] ?? "系统记录";
}

function domainLabel(domain: string | undefined): string {
  const labels: Record<string, string> = {
    patent: "专利通用",
    translation: "翻译通用",
    general: "通用",
  };
  return domain ? labels[domain] ?? domain : "通用";
}

export default function TerminologyPanel() {
  const { terms, status, refresh } = useTerminologyStore();
  const loading = status === "idle" || status === "loading";
  const [search, setSearch] = useState("");
  const [visibleTermCount, setVisibleTermCount] = useState(TERM_PAGE_SIZE);
  const [showAdd, setShowAdd] = useState(false);
  const [form, setForm] = useState<AddForm>(EMPTY);
  const [addLoading, setAddLoading] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editForm, setEditForm] = useState<AddForm>(EMPTY);
  const [editLoading, setEditLoading] = useState(false);

  // Uploader state
  const [uploadLoading, setUploadLoading] = useState(false);
  const [uploadStatus, setUploadStatus] = useState<"idle" | "success" | "error">("idle");
  const [uploadMsg, setUploadMsg] = useState("");
  const fileInputRef = React.useRef<HTMLInputElement>(null);

  // Confirm Dialog State
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [termToDelete, setTermToDelete] = useState<Term | null>(null);

  useEffect(() => {
    void preloadTerminology().catch(() => {});
  }, []);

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
      await refresh();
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

  function beginEdit(term: Term) {
    setEditingId(term.id ?? term._id ?? null);
    setEditForm({
      zh: termValue(term, "zh"),
      en: termValue(term, "en"),
      ja: termValue(term, "ja"),
      ko: termValue(term, "ko"),
      domain: term.domain ?? "",
    });
  }

  async function saveEdit(term: Term) {
    const id = term.id ?? term._id ?? "";
    if (!id || Object.values(editForm).slice(0, 4).filter(value => value.trim()).length < 2) return;
    setEditLoading(true);
    try {
      const termsMap = { zh: editForm.zh.trim(), en: editForm.en.trim(), ja: editForm.ja.trim(), ko: editForm.ko.trim() };
      const response = await fetch(`/api/v1/terminology/${encodeURIComponent(id)}`, {
        method: "PATCH",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ terms: termsMap, ...termsMap, domain: editForm.domain.trim(), confirmationLevel: "confirmed", isPreferred: true }),
      });
      if (!response.ok) throw new Error("Update failed");
      setEditingId(null);
      await refresh();
    } finally {
      setEditLoading(false);
    }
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
      updateTerminologyTerms(prev => prev.filter(t => (t.id ?? t._id) !== id));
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
      await refresh();
      setTimeout(() => setUploadStatus("idle"), 4000);
    } catch (err: any) {
      setUploadStatus("error");
      setUploadMsg(err.message ?? "Unknown error");
    } finally {
      setUploadLoading(false);
    }
  }

  function handleExport() {
    const cell = (value: unknown) => String(value ?? "").replace(/[\t\r\n]+/g, " ").trim();
    const tsv = ["ZH\tEN\tJA\tKO\tDomain\tSource\tConfirmationLevel\tIsPreferred\tConfidence\tSourceLanguage\tTargetLanguage\tProjectId\tPatentFamilyId\tVersion",
      ...terms.map(t => [
        termValue(t, "zh"), termValue(t, "en"), termValue(t, "ja"), termValue(t, "ko"),
        t.domain, t.source ?? "system", t.confirmationLevel, t.isPreferred, t.confidence,
        t.sourceLanguage, t.targetLanguage, t.projectId, t.patentFamilyId, t.version,
      ].map(cell).join("\t"))
    ].join("\n");
    const blob = new Blob([tsv], { type: "text/tab-separated-values" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "terminology_export.tsv";
    a.click();
  }

  if (loading) return <TerminologySkeleton />;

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
        <table className={styles.table}>
            <thead>
              <tr>
                <th>中文 (ZH)</th>
                <th>英文 (EN)</th>
                <th>日文 (JA)</th>
                <th>韩文 (KO)</th>
                <th>领域</th>
                <th>来源</th>
                <th style={{ width: 92 }}></th>
              </tr>
            </thead>
            <tbody>
              {visibleTerms.map(t => {
                const id = t.id ?? t._id ?? "";
                const editing = editingId === id;
                return (
                  <tr key={id}>
                    {LANGUAGE_ORDER.map(language => (
                      <td key={language} className={language === "zh" ? styles.termZh : styles.termEn}>
                        {editing
                          ? <input className={styles.addInput} value={editForm[language]} onChange={event => setEditForm(current => ({ ...current, [language]: event.target.value }))} />
                          : termValue(t, language) || "-"}
                      </td>
                    ))}
                    <td>{editing
                      ? <input className={styles.addInput} value={editForm.domain} onChange={event => setEditForm(current => ({ ...current, domain: event.target.value }))} />
                      : <span className={styles.domainBadge} title={t.domain || "通用"}>{domainLabel(t.domain)}</span>}</td>
                    <td className={styles.sourceCol}>
                      <span title={"来源：" + sourceLabel(t.source)}>{sourceLabel(t.source)}</span>{t.version ? ` · v${t.version}` : ""}
                      {t.conflictGroupId && <span title="存在冲突译法"> · {t.isPreferred === false ? "非首选" : "首选"}</span>}
                    </td>
                    <td>
                      <div style={{ display: "flex", gap: 4 }}>
                        {editing ? <>
                          <button className={styles.deleteBtn} disabled={editLoading} onClick={() => void saveEdit(t)} title="保存修改">{editLoading ? <Loader2 size={13} className={styles.spin} /> : <Save size={13} />}</button>
                          <button className={styles.deleteBtn} onClick={() => setEditingId(null)} title="取消修改"><X size={13} /></button>
                        </> : <>
                          <button className={styles.deleteBtn} onClick={() => beginEdit(t)} title="编辑术语"><Pencil size={13} /></button>
                          <button className={styles.deleteBtn} disabled={deletingId === id} onClick={() => promptDelete(t)} title="删除术语">
                            {deletingId === id ? <Loader2 size={13} className={styles.spin} /> : <Trash2 size={13} />}
                          </button>
                        </>}
                      </div>
                    </td>
                  </tr>
                );
              })}
              {filtered.length === 0 && (
                <tr><td colSpan={7} className={styles.emptyRow}>暂无术语。请新增或上传字典文件以初始化。</td></tr>
              )}
            </tbody>
        </table>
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
