"use client";

import React, { useEffect, useState, useCallback } from "react";
import { Activity, Loader2, CheckCircle, AlertCircle, XCircle, RefreshCw, Server, FileText, ChevronDown, ChevronRight, Eye } from "lucide-react";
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
  id: string; caseId: string; filename: string; type: string;
  parseStatus: string; sizeBytes: number; uploadedAt: string;
};

const COLLECTION_META: Record<string, { label: string; description: string; dataSource: string }> = {
  laws:    { label: "法律法规库",    description: "Chinese-Laws dataset",    dataSource: "Chinese-Laws · STARD" },
  cases:   { label: "类案判例库",    description: "Judicial decisions index", dataSource: "LeCaRDv2 · STARD" },
  patents: { label: "专利参考库",    description: "Prior art library",        dataSource: "PatentMatch · Private" },
};

function StatusIcon({ status }: { status: CollectionHealth["status"] }) {
  if (status === "ok")    return <CheckCircle size={18} style={{ color: "var(--teal)" }} />;
  if (status === "empty") return <AlertCircle size={18} style={{ color: "var(--amber, #e8a838)" }} />;
  return                         <XCircle size={18} style={{ color: "var(--red)" }} />;
}

function statusLabel(s: CollectionHealth["status"]) {
  return s === "ok" ? "运行正常" : s === "empty" ? "表为空 — 等待数据索引" : "服务断联";
}

function parseStatusColor(s: string) {
  return s === "completed" ? "#4f8b7f" : s === "failed" ? "var(--red)" : "#e8a838";
}
function formatBytes(b: number) {
  if (b < 1024) return `${b} B`;
  if (b < 1048576) return `${(b / 1024).toFixed(1)} KB`;
  return `${(b / 1048576).toFixed(1)} MB`;
}

export default function RAGHealthPanel() {
  const [data, setData] = useState<VectorHealthData | null>(null);
  const [sysHealth, setSysHealth] = useState<SystemHealthData | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [caseFiles, setCaseFiles] = useState<CaseFile[]>([]);
  const [caseFilesExpanded, setCaseFilesExpanded] = useState(false);
  const [previewFile, setPreviewFile] = useState<CaseFile | null>(null);
  const [previewText, setPreviewText] = useState<string | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);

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

  const handlePreview = async (f: CaseFile) => {
    if (previewFile?.id === f.id) { setPreviewFile(null); return; }
    setPreviewFile(f);
    setPreviewLoading(true);
    try {
      const res = await fetch(`/api/v1/internal/documents/${f.id}/text`, { credentials: "include" });
      if (res.ok) {
        const d = await res.json();
        setPreviewText(d.text || "（无文本内容）");
      } else if (res.status === 401) {
        setPreviewText("请先登录后再查看文档。");
      } else if (res.status === 403) {
        setPreviewText("无权限查看该文档。");
      } else if (res.status === 409) {
        setPreviewText("文档正在处理中，请稍后重试。");
      } else {
        setPreviewText("获取预览失败");
      }
    } catch { setPreviewText("网络错误"); }
    finally { setPreviewLoading(false); }
  };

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
        <button className={styles.refreshBtn} onClick={() => fetchHealth(true)} disabled={refreshing} title="刷新">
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
          {/* 3 public RAG collections */}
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
                </div>
              );
            })}
          </div>

          {/* Cases collection — user uploaded documents, same card style */}
          <div className={`${styles.card} ${styles.card_ok}`} style={{ marginTop: 4 }}>
            <div className={styles.cardHeader} style={{ cursor: "pointer" }} onClick={() => setCaseFilesExpanded(e => !e)}>
              {caseFilesExpanded ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
              <FileText size={18} style={{ color: "var(--brand)" }} />
              <span className={styles.cardTitle}>案件文档索引库</span>
            </div>
            <div className={styles.docCount}>
              {caseFiles.length}
              <span className={styles.docLabel}>份已索引文档</span>
            </div>
            <div className={styles.cardMeta}>
              <span className={styles.statusText}>{caseFiles.length > 0 ? "运行正常" : "暂无文档 — 上传文件到案件后自动索引"}</span>
              <span className={styles.dataSource}>cases_collection · 按用户隔离</span>
            </div>

            {caseFilesExpanded && (
              <div style={{ marginTop: 8, display: "flex", flexDirection: "column", gap: 6, maxHeight: 280, overflowY: "auto" }}>
                {caseFiles.length === 0 ? (
                  <div style={{ padding: "20px 0", textAlign: "center", color: "var(--paper-ink-faint)", fontSize: "0.82rem" }}>
                    暂无已索引文档。通过案件面板上传文件后将自动进行向量化入库。
                  </div>
                ) : caseFiles.map(f => (
                  <div key={f.id}>
                    <div
                      style={{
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
                      <span style={{ flex: 1, fontSize: "0.82rem", fontWeight: 500, color: "var(--paper-ink-strong)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{f.filename}</span>
                      <span style={{ fontSize: "0.72rem", color: "var(--paper-ink-faint)", flexShrink: 0 }}>{formatBytes(f.sizeBytes)}</span>
                      <span style={{ fontSize: "0.72rem", color: "var(--paper-ink-faint)", flexShrink: 0 }}>{new Date(f.uploadedAt).toLocaleDateString("zh-CN")}</span>
                      <Eye size={13} style={{ color: "var(--paper-ink-faint)", flexShrink: 0 }} />
                    </div>
                    {previewFile?.id === f.id && (
                      <div style={{ margin: "4px 0 4px 32px", padding: "12px 16px", borderRadius: 12, background: "rgba(255,252,247,0.8)", border: "1px solid var(--paper-line-soft)", fontSize: "0.8rem", color: "var(--paper-ink-soft)", maxHeight: 200, overflowY: "auto", lineHeight: 1.6, whiteSpace: "pre-wrap", wordBreak: "break-word" }}>
                        {previewLoading ? <Loader2 size={14} className={styles.spin} /> : previewText}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>

          {data?.status === "degraded" && (
            <div className={styles.notice}>
              <AlertCircle size={14} />
              <span>{data.error ? `网络错误: ${data.error}` : "部分知识库可能为空或不可达，RAG 节点可能正在自我修复。"}</span>
            </div>
          )}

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
                      : <XCircle size={12} style={{ color: "var(--red)" }} />}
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
