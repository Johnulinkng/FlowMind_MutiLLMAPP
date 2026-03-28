"use client";

import React, { useEffect, useState, useCallback } from "react";
import { Activity, Loader2, CheckCircle, AlertCircle, XCircle, RefreshCw } from "lucide-react";
import styles from "./health-panel.module.css";

type CollectionHealth = { status: "ok" | "empty" | "unreachable"; docCount: number };
type HealthData = {
  status: "ok" | "degraded";
  collections: {
    laws: CollectionHealth;
    cases: CollectionHealth;
    patents: CollectionHealth;
  };
  error?: string;
};

const COLLECTION_META: Record<string, { label: string; description: string; dataSource: string }> = {
  laws:    { label: "Statutes & Laws",   description: "Chinese-Laws dataset",    dataSource: "Chinese-Laws · STARD" },
  cases:   { label: "Case Precedents",   description: "Judicial decisions index", dataSource: "LeCaRDv2 · STARD" },
  patents: { label: "Patent IP Base",    description: "Prior art library",        dataSource: "PatentMatch · Private" },
};

function StatusIcon({ status }: { status: CollectionHealth["status"] }) {
  if (status === "ok")          return <CheckCircle size={18} style={{ color: "var(--teal)" }} />;
  if (status === "empty")       return <AlertCircle size={18} style={{ color: "var(--amber, #e8a838)" }} />;
  return                               <XCircle size={18} style={{ color: "var(--red)" }} />;
}

function statusLabel(s: CollectionHealth["status"]) {
  return s === "ok" ? "Healthy" : s === "empty" ? "Empty — awaiting data ingestion" : "Unreachable";
}

export default function RAGHealthPanel() {
  const [data, setData] = useState<HealthData | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  const fetchHealth = useCallback(async (isRefresh = false) => {
    if (isRefresh) setRefreshing(true);
    else setLoading(true);
    try {
      const res = await fetch("/api/v1/knowledge/health", { credentials: "include" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json();
      setData(json);
    } catch (err: any) {
      setData({
        status: "degraded",
        collections: {
          laws:    { status: "unreachable", docCount: 0 },
          cases:   { status: "unreachable", docCount: 0 },
          patents: { status: "unreachable", docCount: 0 },
        },
        error: err.message,
      });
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
          <span>Vector Database Health</span>
          {data && (
            <span className={`${styles.overallBadge} ${data.status === "ok" ? styles.badgeOk : styles.badgeDegraded}`}>
              {data.status === "ok" ? "All Systems Operational" : "Degraded"}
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
          Checking collection status...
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
                    <span className={styles.docLabel}>vectors indexed</span>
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
                  ? `Connection error: ${data.error}`
                  : "Some collections are empty or unreachable. Data ingestion may be pending."}
              </span>
            </div>
          )}

          <div className={styles.infoBox}>
            <p><strong>Empty collections</strong> mean data has not yet been ingested. The AI agent will still function using its training knowledge and will add a disclaimer in its output.</p>
            <p style={{ marginTop: 8 }}><strong>Unreachable</strong> means the Qdrant service itself cannot be contacted. Check the <code>qdrant</code> container status.</p>
          </div>
        </>
      )}
    </div>
  );
}
