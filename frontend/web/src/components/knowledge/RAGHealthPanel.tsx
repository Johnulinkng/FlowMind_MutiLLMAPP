"use client";

import React, { useEffect, useState, useCallback, useRef } from "react";
import { Activity, Loader2, CheckCircle, AlertCircle, XCircle, RefreshCw, Server, Upload, ChevronDown, ChevronRight, FileText } from "lucide-react";
import styles from "./health-panel.module.css";

type CollectionHealth = { status: "ok" | "empty" | "unreachable"; docCount: number };
type VectorHealthData = {
  status: "ok" | "degraded";
  collections: {
    laws: CollectionHealth;
    cases: CollectionHealth;
    patents: CollectionHealth;
  };
  error?: string;
};

type ServiceState = "healthy" | "degraded" | "offline" | "unknown";
type SystemHealthData = {
  ok: boolean;
  checkedAt: string;
  services: Array<{ name: string; state: ServiceState; detail: string }>;
  modelStatuses: Record<string, { ok: boolean | null; label: string; error: string }>;
};

type CaseFile = {
  id: string;
  caseId: string;
  filename: string;
  type: string;
  parseStatus: string;
  sizeBytes: number;
  uploadedAt: string;
};

const COLLECTION_META: Record<string, { label: string; description: string; dataSource: string; uploadable?: boolean }> = {
  laws:    { label: "法律法规库",    description: "Chinese-Laws dataset",    dataSource: "Chinese-Laws · STARD" },
  cases:   { label: "类案判例库",    description: "Judicial decisions index", dataSource: "LeCaRDv2 · STARD", uploadable: true },
  patents: { label: "专利参考库",    description: "Prior art library",        dataSource: "PatentMatch · Private", uploadable: true },
};

function StatusIcon({ status }: { status: CollectionHealth["status"] }) {
  if (status === "ok")          return <CheckCircle size={18} style={{ color: "var(--teal)" }} />;
  if (status === "empty")       return <AlertCircle size={18} style={{ color: "var(--amber, #e8a838)" }} />;
  return                               <XCircle size={18} style={{ color: "var(--red)" }} />;
}

function statusLabel(s: CollectionHealth["status"]) {
  return s === "ok" ? "运行正常" : s === "empty" ? "表为空 — 等待数据索引" : "服务断联";
}

function parseStatusColor(s: string) {
  return s === "completed" ? "var(--teal)" : s === "failed" ? "var(--red)" : "var(--amber, #e8a838)";
}

function UploadButton({ collection, onUploaded }: { collection: string; onUploaded: () => void }) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);

  const handleFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setUploading(true);
    try {
      for (const file of Array.from(files)) {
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
          body: JSON.stringify({ collection, filename: file.name, base64Content: b64 }),
        });
      }
      onUploaded();
    } catch (err) {
      console.error("Upload failed:", err);
    } finally {
      setUploading(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  };

  return (
    <>
      <input ref={fileRef} type="file" multiple accept=".pdf,.docx,.doc,.txt,.xml,.png,.jpg,.jpeg" style={{ display: "none" }}
        onChange={e => handleFiles(e.target.files)} />
      <button
        onClick={() => fileRef.current?.click()}
        disabled={uploading}
        style={{
          display: "flex", alignItems: "center", gap: 4, fontSize: "0.72rem", padding: "3px 8px",
          borderRadius: 4, background: "var(--brand)", color: "#fff", border: "none", cursor: "pointer",
          opacity: uploading ? 0.6 : 1, marginTop: 4,
        }}
      >
        {uploading ? <Loader2 size={11} className={styles.spin} /> : <Upload size={11} />}
        {uploading ? "上传中..." : "上传文件到此库"}
      </button>
    </>
  );
}

export default function RAGHealthPanel() {
  const [data, setData] = useState<VectorHealthData | null>(null);
  const [sysHealth, setSysHealth] = useState<SystemHealthData | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [caseFiles, setCaseFiles] = useState<CaseFile[]>([]);
  const [caseFilesExpanded, setCaseFilesExpanded] = useState(false);

  const fetchHealth = useCallback(async (isRefresh = false) => {
    if (isRefresh) setRefreshing(true);
    else setLoading(true);
    try {
      const [vectorRes, sysRes, cfRes] = await Promise.allSettled([
        fetch("/api/v1/knowledge/health", { credentials: "include" }),
        fetch("/api/health"),
        fetch("/api/v1/knowledge/case-files", { credentials: "include" }),
      ]);

      if (vectorRes.status === "fulfilled" && vectorRes.value.ok) {
        setData(await vectorRes.value.json());
      } else {
        setData({ status: "degraded", collections: { laws: { status: "unreachable", docCount: 0 }, cases: { status: "unreachable", docCount: 0 }, patents: { status: "unreachable", docCount: 0 } } });
      }

      if (sysRes.status === "fulfilled" && sysRes.value.ok) {
        setSysHealth(await sysRes.value.json());
      }

      if (cfRes.status === "fulfilled" && cfRes.value.ok) {
        setCaseFiles(await cfRes.value.json());
      }
    } catch (err: any) {
      setData({ status: "degraded", collections: { laws: { status: "unreachable", docCount: 0 }, cases: { status: "unreachable", docCount: 0 }, patents: { status: "unreachable", docCount: 0 } }, error: err.message });
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => { fetchHealth(); }, [fetchHealth]);

  return (
    <div className={styles.panelRoot}>
      <div className={styles.headerRow}>
        <div className={styles.headerLeft}>
          <Activity size={16} style={{ color: "var(--brand)" }} />
          <span>知识库 &amp; 系统健康</span>
          {data && (
            <span className={`${styles.overallBadge} ${data.status === "ok" ? styles.badgeOk : styles.badgeDegraded}`}>
              {data.status === "ok" ? "运行正常" : "部分降级"}
            </span>
          )}
        </div>
        <button
          className={styles.refreshBtn}
          onClick={() => fetchHealth(true)}
          disabled={refreshing}
          title="刷新"
        >
          <RefreshCw size={14} className={refreshing ? styles.spin : ""} />
          {refreshing ? "刷新中..." : "刷新"}
        </button>
      </div>

      {loading ? (
        <div className={styles.loadingBox}>
          <Loader2 size={22} className={styles.spin} />
          检查知识库连通性...
        </div>
      ) : (
        <>
          {/* RAG collections grid */}
          <div className={styles.cardsGrid}>
            {(["laws", "cases", "patents"] as const).map(key => {
              const col = data?.collections[key] ?? { status: "unreachable", docCount: 0 };
              const meta = COLLECTION_META[key]!;
              return (
                <div key={key} className={`${styles.card} ${styles[`card_${col.status}`]}`}>
                  <div className={styles.cardHeader}>
                    <StatusIcon status={col.status} />
                    <span className={styles.cardTitle}>{meta.label}</span>
                  </div>
                  <div className={styles.docCount}>
                    {col.docCount.toLocaleString()}
                    <span className={styles.docLabel}>向量文档</span>
                  </div>
                  <div className={styles.cardMeta}>
                    <span className={styles.statusText}>{statusLabel(col.status)}</span>
                    <span className={styles.dataSource}>{meta.dataSource}</span>
                  </div>
                  {meta.uploadable && (
                    <UploadButton collection={key} onUploaded={() => fetchHealth(true)} />
                  )}
                </div>
              );
            })}
          </div>

          {/* User's case files (cases_collection) */}
          <div style={{ marginTop: 12, border: "1px solid var(--border)", borderRadius: 6, padding: "8px 10px", background: "var(--bg-elevated)" }}>
            <button
              onClick={() => setCaseFilesExpanded(e => !e)}
              style={{ display: "flex", alignItems: "center", gap: 6, width: "100%", background: "none", border: "none", cursor: "pointer", color: "var(--ink)", fontSize: "0.82rem", fontWeight: 600, padding: 0 }}
            >
              {caseFilesExpanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
              <FileText size={14} style={{ color: "var(--brand)" }} />
              <span>案件文档索引库</span>
              <span style={{ marginLeft: "auto", fontSize: "0.72rem", color: "var(--ink-muted)", fontWeight: 400 }}>{caseFiles.length} 份文档</span>
            </button>
            {caseFilesExpanded && (
              <div style={{ marginTop: 8, display: "flex", flexDirection: "column", gap: 4, maxHeight: 240, overflowY: "auto" }}>
                {caseFiles.length === 0 ? (
                  <span style={{ fontSize: "0.75rem", color: "var(--ink-faint)", fontStyle: "italic" }}>暂无已索引文档。上传文件到案件后将自动进行向量化索引。</span>
                ) : caseFiles.map(f => (
                  <div key={f.id} style={{ display: "flex", alignItems: "center", gap: 8, padding: "5px 8px", borderRadius: 4, background: "var(--bg)", border: "1px solid var(--border)", fontSize: "0.75rem" }}>
                    <span style={{ color: parseStatusColor(f.parseStatus), fontSize: 10 }}>●</span>
                    <span style={{ flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontWeight: 500, color: "var(--ink)" }}>{f.filename}</span>
                    <span style={{ color: "var(--ink-muted)", flexShrink: 0 }}>{f.type}</span>
                    <span style={{ color: "var(--ink-faint)", flexShrink: 0 }}>{new Date(f.uploadedAt).toLocaleDateString("zh-CN")}</span>
                  </div>
                ))}
              </div>
            )}
          </div>

          {data?.status === "degraded" && (
            <div className={styles.notice}>
              <AlertCircle size={14} />
              <span>
                {data.error
                  ? `网络错误: ${data.error}`
                  : "部分知识库可能为空或不可达，RAG 节点可能正在自我修复。"}
              </span>
            </div>
          )}

          {/* System services section from /api/health */}
          {sysHealth && (
            <div style={{ marginTop: 12 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: "0.78rem", color: "var(--ink-muted)", marginBottom: 6 }}>
                <Server size={13} />
                <span>后端服务 ({sysHealth.ok ? "全部正常" : "部分降级"})</span>
              </div>
              <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                {sysHealth.services.map(svc => (
                  <div key={svc.name} style={{ display: "flex", alignItems: "center", gap: 8, fontSize: "0.75rem", padding: "4px 8px", borderRadius: 4, background: "var(--bg-elevated)" }}>
                    {svc.state === "healthy"
                      ? <CheckCircle size={12} style={{ color: "var(--teal)" }} />
                      : svc.state === "degraded"
                      ? <AlertCircle size={12} style={{ color: "var(--amber, #e8a838)" }} />
                      : <XCircle size={12} style={{ color: "var(--red)" }} />
                    }
                    <span style={{ fontWeight: 500 }}>{svc.name}</span>
                    <span style={{ color: "var(--ink-muted)", flex: 1 }}>{svc.detail}</span>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className={styles.infoBox}>
            <p><strong>自动恢复：</strong>当系统检测到空的知识库集合时，会自动触发重新索引。您可以继续正常工作。</p>
            <p style={{ marginTop: 8 }}><strong>服务断联</strong>表示 Qdrant TCP 连接中断，请检查 Docker 卷权限。</p>
          </div>
        </>
      )}
    </div>
  );
}
