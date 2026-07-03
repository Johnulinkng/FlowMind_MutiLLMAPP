"use client";

import React, { useState, useEffect, useRef, useCallback } from "react";
import { Search, Loader2, Scale, BookOpen, Upload, FileText, ChevronDown, ChevronRight, Eye } from "lucide-react";
import styles from "./search-panel.module.css";

type SearchCollection = "laws" | "cases";

type LibraryFile = {
  id: string; caseId: string; filename: string; type: string;
  parseStatus: string; sizeBytes: number; uploadedAt: string;
};

function parseStatusColor(s: string) {
  return s === "completed" ? "#4f8b7f" : s === "failed" ? "var(--red)" : "#e8a838";
}
function formatBytes(b: number) {
  if (b < 1024) return `${b} B`;
  if (b < 1048576) return `${(b / 1024).toFixed(1)} KB`;
  return `${(b / 1048576).toFixed(1)} MB`;
}

export default function CasePrecedentsPanel() {
  const [query, setQuery] = useState("");
  const [collection, setCollection] = useState<SearchCollection>("laws");
  const [loading, setLoading] = useState(false);
  const [results, setResults] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Upload & file list state
  const [files, setFiles] = useState<LibraryFile[]>([]);
  const [filesExpanded, setFilesExpanded] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [previewFile, setPreviewFile] = useState<LibraryFile | null>(null);
  const [previewText, setPreviewText] = useState<string | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const fetchFiles = useCallback(async () => {
    try {
      const res = await fetch("/api/v1/knowledge/case-files", { credentials: "include" });
      if (res.ok) {
        const all: LibraryFile[] = await res.json();
        // Show files from kb_cases namespace
        setFiles(all.filter(f => f.caseId.startsWith("kb_cases")));
      }
    } catch { /* non-blocking */ }
  }, []);

  useEffect(() => { if (filesExpanded) fetchFiles(); }, [filesExpanded, fetchFiles]);

  const FRONTEND_MAX_FILE_SIZE_BYTES = 35 * 1024 * 1024;

  const handleUpload = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;

    const validFiles = [];
    for (const file of Array.from(fileList)) {
      if (file.size > FRONTEND_MAX_FILE_SIZE_BYTES) {
        alert(`文件 ${file.name} 超过了 35MB 限制，请重新上传。`);
      } else {
        validFiles.push(file);
      }
    }
    if (validFiles.length === 0) return;

    setUploading(true);
    try {
      for (const file of validFiles) {
        const b64 = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve((reader.result as string).split(",")[1]!);
          reader.onerror = reject;
          reader.readAsDataURL(file);
        });
        await fetch("/api/v1/knowledge/upload", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          credentials: "include",
          body: JSON.stringify({ collection: "cases", filename: file.name, base64Content: b64 }),
        });
      }
      await fetchFiles();
    } catch (err) {
      console.error("Upload failed:", err);
    } finally {
      setUploading(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  };

  const handlePreview = async (f: LibraryFile) => {
    if (previewFile?.id === f.id) { setPreviewFile(null); return; }
    setPreviewFile(f);
    setPreviewLoading(true);
    try {
      const res = await fetch(`/api/v1/internal/documents/${f.id}/text`, { credentials: "include" });
      if (res.ok) {
        const data = await res.json();
        setPreviewText(data.text || "（无文本内容）");
      } else {
        setPreviewText("获取预览失败");
      }
    } catch {
      setPreviewText("网络错误");
    } finally {
      setPreviewLoading(false);
    }
  };

  async function handleSearch(e: React.FormEvent) {
    e.preventDefault();
    if (!query.trim()) return;
    setLoading(true); setError(null); setResults(null);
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

      {/* Upload & Library Section */}
      <div className={styles.resultsBox} style={{ overflow: "visible" }}>
        <div className={styles.resultsHeader} style={{ cursor: "pointer" }} onClick={() => setFilesExpanded(e => !e)}>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            {filesExpanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
            <FileText size={14} style={{ color: "var(--brand)" }} />
            <span><strong>类案判例文件库</strong></span>
            <span style={{ fontSize: "0.75rem", color: "var(--paper-ink-faint)" }}>({files.length} 份文件)</span>
          </div>
          <div style={{ display: "flex", gap: 8 }}>
            <input ref={fileRef} type="file" multiple accept=".pdf,.docx,.doc,.txt,.xml" style={{ display: "none" }}
              onChange={e => { e.stopPropagation(); handleUpload(e.target.files); }} />
            <button
              onClick={(e) => { e.stopPropagation(); fileRef.current?.click(); }}
              disabled={uploading}
              style={{
                display: "flex", alignItems: "center", gap: 5, fontSize: "0.78rem", padding: "5px 12px",
                borderRadius: 999, background: "var(--paper-accent-gradient)", color: "var(--paper-accent-ink)",
                border: "none", cursor: "pointer", fontWeight: 600, opacity: uploading ? 0.6 : 1,
                boxShadow: "0 4px 12px rgba(240,146,45,0.15)", transition: "all 0.15s",
              }}
              onMouseEnter={e => { if (!uploading) e.currentTarget.style.transform = "translateY(-1px)"; }}
              onMouseLeave={e => { e.currentTarget.style.transform = "none"; }}
            >
              {uploading ? <Loader2 size={12} style={{ animation: "spin 1s linear infinite" }} /> : <Upload size={12} />}
              {uploading ? "上传中..." : "上传文件"}
            </button>
          </div>
        </div>
        {filesExpanded && (
          <div style={{ padding: "12px 18px", display: "flex", flexDirection: "column", gap: 6, maxHeight: 320, overflowY: "auto" }}>
            {files.length === 0 ? (
              <div style={{ padding: "28px 0", textAlign: "center", color: "var(--paper-ink-faint)", fontSize: "0.84rem" }}>
                暂无文件。点击「上传文件」将民事/刑事卷宗添加到类案判例库。
              </div>
            ) : files.map(f => (
              <div key={f.id}>
                <div style={{
                  display: "flex", alignItems: "center", gap: 10, padding: "10px 14px",
                  borderRadius: 14, background: "var(--paper-surface)", border: "1px solid var(--paper-line)",
                  boxShadow: "var(--paper-shadow-md)", transition: "all 0.15s", cursor: "pointer",
                }}
                  onClick={() => handlePreview(f)}
                  onMouseEnter={e => { e.currentTarget.style.transform = "translateY(-1px)"; e.currentTarget.style.boxShadow = "var(--paper-shadow-lg)"; }}
                  onMouseLeave={e => { e.currentTarget.style.transform = "none"; e.currentTarget.style.boxShadow = "var(--paper-shadow-md)"; }}
                >
                  <span style={{ width: 8, height: 8, borderRadius: "50%", background: parseStatusColor(f.parseStatus), flexShrink: 0 }} />
                  <FileText size={14} style={{ color: "var(--paper-ink-soft)", flexShrink: 0 }} />
                  <span style={{ flex: 1, fontSize: "0.84rem", fontWeight: 500, color: "var(--paper-ink-strong)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{f.filename}</span>
                  <span style={{ fontSize: "0.72rem", color: "var(--paper-ink-faint)", flexShrink: 0 }}>{formatBytes(f.sizeBytes)}</span>
                  <span style={{ fontSize: "0.72rem", color: "var(--paper-ink-faint)", flexShrink: 0 }}>{new Date(f.uploadedAt).toLocaleDateString("zh-CN")}</span>
                  <Eye size={13} style={{ color: "var(--paper-ink-faint)", flexShrink: 0 }} />
                </div>
                {previewFile?.id === f.id && (
                  <div style={{ margin: "4px 0 4px 32px", padding: "12px 16px", borderRadius: 12, background: "rgba(255,252,247,0.8)", border: "1px solid var(--paper-line-soft)", fontSize: "0.8rem", color: "var(--paper-ink-soft)", maxHeight: 200, overflowY: "auto", lineHeight: 1.6, whiteSpace: "pre-wrap", wordBreak: "break-word" }}>
                    {previewLoading ? <Loader2 size={14} style={{ animation: "spin 1s linear infinite" }} /> : previewText}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Search */}
      <form className={styles.searchForm} onSubmit={handleSearch}>
        <div className={styles.collectionToggle}>
          {(["laws", "cases"] as SearchCollection[]).map(c => (
            <button key={c} type="button"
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
            <input className={styles.queryInput} type="text" value={query} onChange={e => setQuery(e.target.value)}
              placeholder={collection === "laws" ? "e.g. 违约金上限 合同法" : "e.g. 劳动合同解除 经济补偿金"} />
          </div>
          <button type="submit" className={styles.searchBtn} disabled={loading || !query.trim()}>
            {loading ? <Loader2 size={15} className={styles.spin} /> : <Search size={15} />}
            {loading ? "检索中..." : "语义检索"}
          </button>
        </div>
      </form>

      {error && (<div className={styles.errorBox}><strong>检索异常：</strong> {error}</div>)}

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
