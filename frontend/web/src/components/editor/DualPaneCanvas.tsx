"use client";

import React, { useState, useEffect, useRef } from "react";
import { ArrowLeft, Check, Save, Share, ZoomIn, Search } from "lucide-react";
import styles from "./editor.module.css";
import Link from "next/link";

interface Segment {
  id: string;
  source: string;
  target?: string;
}

export default function DualPaneCanvas({ caseId }: { caseId: string }) {
  const [segments, setSegments] = useState<Segment[]>([]);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  
  useEffect(() => {
    fetchTranslations();
  }, [caseId]);

  const fetchTranslations = async () => {
    try {
      setLoading(true);
      const token = localStorage.getItem("token") || "";
      const res = await fetch(`/api/v1/cases/${caseId}/translations`, {
        headers: { "Authorization": `Bearer ${token}` }
      });
      if (!res.ok) throw new Error("Fetch failed");
      const data = await res.json();
      
      // Usually there is one main translation per case for demonstration
      if (data && data.length > 0) {
        setSegments(data[0].sections || []);
      } else {
        setSegments([]);
      }
    } catch (err) {
      console.error(err);
    } finally {
      setLoading(false);
    }
  };
  
  const handleUpdate = (id: string, newText: string) => {
    setSegments(prev => prev.map(s => s.id === id ? { ...s, target: newText } : s));
  };

  return (
    <div className={styles.editorContainer}>
      
      <header className={styles.header}>
        <div className={styles.headerLeft}>
          <Link href={`/workbench/${caseId}`} className={styles.backBtn}>
            <ArrowLeft size={16} /> 退出控制台
          </Link>
          <div className={styles.divider} />
          <h1 className={styles.title}>专利卷宗 / <span>发明名称 (草稿)</span></h1>
        </div>

        <div className={styles.headerRight}>
          <div className={styles.statusBadge}>
            <Check size={14} className={styles.successIcon} /> 自动保存已同步
          </div>
          <button className={styles.iconBtn}><ZoomIn size={16}/></button>
          <button className={styles.primaryBtn}><Share size={15}/> 导出文件</button>
        </div>
      </header>
      
      <div className={styles.canvasSplit}>
        
        <div className={styles.pane}>
          <div className={styles.paneHeader}>
            <h3>原文件提取 (Read-only)</h3>
            <span className={styles.langBadge}>EN / 原文</span>
          </div>
          <div className={styles.paneScroll}>
            {segments.map((seg) => (
              <div 
                key={seg.id}
                className={`${styles.blockRow} ${hoveredId === seg.id ? styles.rowHover : ""}`}
                onMouseEnter={() => setHoveredId(seg.id)}
                onMouseLeave={() => setHoveredId(null)}
              >
                <div className={styles.blockId}>{seg.id}</div>
                <div className={styles.blockContentReadonly}>{seg.source}</div>
              </div>
            ))}
            <div className={styles.bottomPadding} />
          </div>
        </div>

        <div className={styles.pane}>
          <div className={styles.paneHeader}>
            <h3>自动化回译 / 双向校验</h3>
            <span className={styles.langBadge}>ZH / 译本</span>
          </div>
          <div className={styles.paneScroll}>
            {segments.map((seg) => (
              <div 
                key={`tgt-${seg.id}`}
                className={`${styles.blockRow} ${hoveredId === seg.id ? styles.rowHover : ""}`}
                onMouseEnter={() => setHoveredId(seg.id)}
                onMouseLeave={() => setHoveredId(null)}
              >
                <div className={styles.blockId}>{seg.id}</div>
                <textarea 
                  className={styles.blockInput}
                  value={seg.target || ""}
                  onChange={(e) => handleUpdate(seg.id, e.target.value)}
                  rows={2}
                />
              </div>
            ))}
             <div className={styles.bottomPadding} />
          </div>
        </div>
      </div>
    </div>
  );
}
