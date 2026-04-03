"use client";

import React, { useEffect, useState, useCallback } from "react";
import { Activity, Loader2, CheckCircle, AlertCircle, XCircle, RefreshCw, Server } from "lucide-react";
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

const COLLECTION_META: Record<string, { label: string; description: string; dataSource: string }> = {
  laws:    { label: "法律法规表",   description: "Chinese-Laws dataset",    dataSource: "Chinese-Laws · STARD" },
  cases:   { label: "类案判例库",   description: "Judicial decisions index", dataSource: "LeCaRDv2 · STARD" },
  patents: { label: "专利产权库",    description: "Prior art library",        dataSource: "PatentMatch · Private" },
};

function StatusIcon({ status }: { status: CollectionHealth["status"] }) {
  if (status === "ok")          return <CheckCircle size={18} style={{ color: "var(--teal)" }} />;
  if (status === "empty")       return <AlertCircle size={18} style={{ color: "var(--amber, #e8a838)" }} />;
  return                               <XCircle size={18} style={{ color: "var(--red)" }} />;
}

function statusLabel(s: CollectionHealth["status"]) {
  return s === "ok" ? "运行正常" : s === "empty" ? "表为空 — 等待数据索引" : "服务断联";
}

export default function RAGHealthPanel() {
  const [data, setData] = useState<VectorHealthData | null>(null);
  const [sysHealth, setSysHealth] = useState<SystemHealthData | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  const fetchHealth = useCallback(async (isRefresh = false) => {
    if (isRefresh) setRefreshing(true);
    else setLoading(true);
    try {
      // Fetch both vector DB health and system health in parallel
      const [vectorRes, sysRes] = await Promise.allSettled([
        fetch("/api/v1/knowledge/health", { credentials: "include" }),
        fetch("/api/health"),
      ]);

      if (vectorRes.status === "fulfilled" && vectorRes.value.ok) {
        setData(await vectorRes.value.json());
      } else {
        setData({ status: "degraded", collections: { laws: { status: "unreachable", docCount: 0 }, cases: { status: "unreachable", docCount: 0 }, patents: { status: "unreachable", docCount: 0 } } });
      }

      if (sysRes.status === "fulfilled" && sysRes.value.ok) {
        setSysHealth(await sysRes.value.json());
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
          <span>Vector DB &amp; System Health</span>
          {data && (
            <span className={`${styles.overallBadge} ${data.status === "ok" ? styles.badgeOk : styles.badgeDegraded}`}>
              {data.status === "ok" ? "All Operational" : "Degraded"}
            </span>
          )}
        </div>
        <button
          className={styles.refreshBtn}
          onClick={() => fetchHealth(true)}
          disabled={refreshing}
          title="Refresh"
        >
          <RefreshCw size={14} className={refreshing ? styles.spin : ""} />
          {refreshing ? "Refreshing..." : "Refresh"}
        </button>
      </div>

      {loading ? (
        <div className={styles.loadingBox}>
          <Loader2 size={22} className={styles.spin} />
          Checking collection connectivity...
        </div>
      ) : (
        <>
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
                    <span className={styles.docLabel}>vector docs</span>
                  </div>
                  <div className={styles.cardMeta}>
                    <span className={styles.statusText}>{statusLabel(col.status)}</span>
                    <span className={styles.dataSource}>{meta.dataSource}</span>
                  </div>
                </div>
              );
            })}
          </div>

          {data?.status === "degraded" && (
            <div className={styles.notice}>
              <AlertCircle size={14} />
              <span>
                {data.error
                  ? `Network error: ${data.error}`
                  : "Some collections may be empty or unreachable. The RAG node may be in self-healing mode."}
              </span>
            </div>
          )}

          {/* System services section from /api/health */}
          {sysHealth && (
            <div style={{ marginTop: 12 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: "0.78rem", color: "var(--ink-muted)", marginBottom: 6 }}>
                <Server size={13} />
                <span>Backend Services ({sysHealth.ok ? "All Operational" : "Degraded"})</span>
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
            <p><strong>Auto-recovery:</strong> When the gateway detects empty collections, it automatically triggers re-indexing. You can continue working without interruption.</p>
            <p style={{ marginTop: 8 }}><strong>Unreachable</strong> means the Qdrant TCP connection is broken. Check Docker volume permissions.</p>
          </div>
        </>
      )}
    </div>
  );
}
