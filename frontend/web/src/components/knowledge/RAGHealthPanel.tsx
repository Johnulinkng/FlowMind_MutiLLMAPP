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
          <span>向量数据库状态与健康度监控</span>
          {data && (
            <span className={`${styles.overallBadge} ${data.status === "ok" ? styles.badgeOk : styles.badgeDegraded}`}>
              {data.status === "ok" ? "全部系统节点正常 (All Operational)" : "部分降级 (Degraded)"}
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
          {refreshing ? "刷新中..." : "刷新状态"}
        </button>
      </div>

      {loading ? (
        <div className={styles.loadingBox}>
          <Loader2 size={22} className={styles.spin} />
          正在检查数据集合连通状态...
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
                    <span className={styles.docLabel}>条向量关联结</span>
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
                  ? `网络层拦截或报错: ${data.error}`
                  : "部分表结构可能为空或不可直连，后台 RAG 节点可能正处于自愈期。"}
              </span>
            </div>
          )}

          <div className={styles.infoBox}>
            <p><strong>自动补全与自愈机制：</strong>系统底层网关检测到异常断空（Empty）表名时，将自动下发补建指令适配基于 DashScope V3 维度的向量模型支持，您依然可以正常继续业务交互而不会导致崩溃宕机。</p>
            <p style={{ marginTop: 8 }}><strong>无响应（Unreachable）</strong> 意为 Qdrant TCP 连接断裂，您可能需要检查 Docker 的持久卷配置是否存在权限拦截。</p>
          </div>
        </>
      )}
    </div>
  );
}
