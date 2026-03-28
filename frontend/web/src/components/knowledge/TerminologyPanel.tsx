"use client";

import React, { useEffect, useState, useCallback } from "react";
import { Search, Plus, Trash2, Loader2, UploadCloud, CheckCircle, AlertTriangle, Download } from "lucide-react";
import styles from "./table.module.css";

type Term = { _id?: string; id?: string; zh: string; en: string; domain?: string; source?: string };
type AddForm = { zh: string; en: string; domain: string };
const EMPTY: AddForm = { zh: "", en: "", domain: "" };

export default function TerminologyPanel() {
  const [terms, setTerms] = useState<Term[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [showAdd, setShowAdd] = useState(false);
  const [form, setForm] = useState<AddForm>(EMPTY);
  const [addLoading, setAddLoading] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  // Uploader state
  const [uploadLoading, setUploadLoading] = useState(false);
  const [uploadStatus, setUploadStatus] = useState<"idle" | "success" | "error">("idle");
  const [uploadMsg, setUploadMsg] = useState("");
  const fileInputRef = React.useRef<HTMLInputElement>(null);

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

  async function handleDelete(term: Term) {
    const id = term.id ?? term._id ?? "";
    if (!id) return;
    if (!confirm(`Delete "${term.zh} → ${term.en}"?`)) return;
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
    const tsv = ["ZH\tEN\tDomain\tSource",
      ...terms.map(t => `${t.zh}\t${t.en}\t${t.domain ?? ""}\t${t.source ?? "system"}`)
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
            placeholder="Search term or mapping..."
            value={search}
            onChange={e => setSearch(e.target.value)}
            className={styles.searchInput}
          />
        </div>
        <div className={styles.actionRight}>
          <span className={styles.countBadge}>{terms.length} terms indexed</span>
          <button className={styles.btnIcon} onClick={handleExport} title="Export as TSV">
            <Download size={14} /> Export
          </button>
          <label
            className={`${styles.btnIcon} ${uploadLoading ? styles.uploading : ""}`}
            style={{ cursor: "pointer" }}
            title="Import .xlsx dictionary"
          >
            {uploadLoading
              ? <Loader2 size={14} className={styles.spin} />
              : uploadStatus === "success"
              ? <CheckCircle size={14} style={{ color: "var(--teal)" }} />
              : uploadStatus === "error"
              ? <AlertTriangle size={14} style={{ color: "var(--red)" }} />
              : <UploadCloud size={14} />
            }
            {uploadLoading ? "Importing..." : uploadStatus === "success" ? uploadMsg : uploadStatus === "error" ? uploadMsg : "Import .xlsx"}
            <input
              ref={fileInputRef}
              type="file"
              accept=".xlsx,.csv"
              hidden
              onChange={e => { const f = e.target.files?.[0]; if (f) handleUpload(f); }}
            />
          </label>
          <button className={styles.btnPrimary} onClick={() => setShowAdd(s => !s)}>
            <Plus size={14} /> Add term
          </button>
        </div>
      </div>

      {/* Add row */}
      {showAdd && (
        <form className={styles.addRow} onSubmit={handleAdd}>
          <input className={styles.addInput} placeholder="中文术语" value={form.zh} onChange={e => setForm(f => ({ ...f, zh: e.target.value }))} required />
          <input className={styles.addInput} placeholder="English mapping" value={form.en} onChange={e => setForm(f => ({ ...f, en: e.target.value }))} required />
          <input className={styles.addInput} placeholder="Domain (optional)" value={form.domain} onChange={e => setForm(f => ({ ...f, domain: e.target.value }))} />
          <button type="submit" className={styles.addSubmit} disabled={addLoading}>
            {addLoading ? <Loader2 size={14} className={styles.spin} /> : "Save"}
          </button>
          <button type="button" className={styles.addCancel} onClick={() => setShowAdd(false)}>Cancel</button>
        </form>
      )}

      {/* Table */}
      <div className={styles.tableWrapper}>
        {loading ? (
          <div className={styles.loadingBox}><Loader2 className={styles.spin} size={22} /> Syncing terminology base...</div>
        ) : (
          <table className={styles.table}>
            <thead>
              <tr>
                <th>Source Term (ZH)</th>
                <th>Canonical Mapping (EN)</th>
                <th>Domain</th>
                <th>Source</th>
                <th style={{ width: 48 }}></th>
              </tr>
            </thead>
            <tbody>
              {filtered.map(t => {
                const id = t.id ?? t._id ?? "";
                return (
                  <tr key={id}>
                    <td className={styles.termZh}>{t.zh}</td>
                    <td className={styles.termEn}>{t.en}</td>
                    <td>{t.domain && <span className={styles.domainBadge}>{t.domain}</span>}</td>
                    <td className={styles.sourceCol}>{t.source ?? "system"}</td>
                    <td>
                      <button
                        className={styles.deleteBtn}
                        disabled={deletingId === id}
                        onClick={() => handleDelete(t)}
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
                <tr><td colSpan={5} className={styles.emptyRow}>No terms found. Add or import a dictionary to get started.</td></tr>
              )}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
