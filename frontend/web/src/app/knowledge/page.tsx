"use client";

import React, { useState, useCallback, useEffect } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { Database, BookOpen, Scale, FileText, Activity, ArrowLeft } from "lucide-react";
import TerminologyPanel from "@/components/knowledge/TerminologyPanel";
import CasePrecedentsPanel from "@/components/knowledge/CasePrecedentsPanel";
import PatentIPPanel from "@/components/knowledge/PatentIPPanel";
import RAGHealthPanel from "@/components/knowledge/RAGHealthPanel";
import styles from "./knowledge.module.css";

type Section = "terminology" | "cases" | "patents" | "health";

const NAV_ITEMS: { id: Section; icon: React.ReactNode; label: string; sublabel: string }[] = [
  { id: "terminology", icon: <BookOpen size={16} />, label: "专利翻译词典", sublabel: "双语术语库" },
  { id: "cases",       icon: <Scale size={16} />,      label: "类案判例库",    sublabel: "民事与刑事卷宗" },
  { id: "patents",     icon: <FileText size={16} />,   label: "专利参考库",    sublabel: "现有技术文献" },
  { id: "health",      icon: <Activity size={16} />,   label: "RAG 健康监控",  sublabel: "向量集连通状态" },
];

export default function KnowledgeBasePage() {
  const [active, setActive] = useState<Section>("terminology");
  const router = useRouter();

  useEffect(() => {
    void (async () => {
      try {
        const res = await fetch("/api/session", { credentials: "include" });
        if (res.ok) {
          const data = await res.json();
          if (!data?.user) {
            router.push("/login");
          }
        } else {
          router.push("/login");
        }
      } catch { /* non-blocking */ }
    })();
  }, [router]);

  const renderPanel = useCallback(() => {
    switch (active) {
      case "terminology": return <TerminologyPanel />;
      case "cases":       return <CasePrecedentsPanel />;
      case "patents":     return <PatentIPPanel />;
      case "health":      return <RAGHealthPanel />;
    }
  }, [active]);

  const current = NAV_ITEMS.find(n => n.id === active)!;

  return (
    <div className={styles.container}>
      {/* Sidebar */}
      <aside className={styles.sidebar}>
        <div className={styles.sidebarHeader}>
          <Database size={18} className={styles.brandIcon} />
          <h2>律所知识引擎</h2>
        </div>

        {/* Back navigation */}
        <Link href="/workbench" className={styles.backLink}>
          <ArrowLeft size={14} />
          返回工作台
        </Link>

        <nav className={styles.nav}>
          <div className={styles.navSection}>律所知识资产库</div>
          {NAV_ITEMS.slice(0, 3).map(item => (
            <button
              key={item.id}
              className={`${styles.navItem}${active === item.id ? ` ${styles.active}` : ""}`}
              onClick={() => setActive(item.id)}
            >
              {item.icon}
              <span className={styles.navLabel}>
                <span className={styles.navMain}>{item.label}</span>
                <span className={styles.navSub}>{item.sublabel}</span>
              </span>
            </button>
          ))}

          <div className={styles.navSection} style={{ marginTop: 24 }}>系统监控</div>
          {NAV_ITEMS.slice(3).map(item => (
            <button
              key={item.id}
              className={`${styles.navItem}${active === item.id ? ` ${styles.active}` : ""}`}
              onClick={() => setActive(item.id)}
            >
              {item.icon}
              <span className={styles.navLabel}>
                <span className={styles.navMain}>{item.label}</span>
                <span className={styles.navSub}>{item.sublabel}</span>
              </span>
            </button>
          ))}
        </nav>
      </aside>

      {/* Main Board */}
      <main className={styles.mainBoard}>
        <header className={styles.topbar}>
          <div className={styles.titleArea}>
            <h1>{current.label}</h1>
            <span className={styles.subtitle}>{current.sublabel}</span>
          </div>
        </header>

        <section className={styles.contentArea}>
          {renderPanel()}
        </section>
      </main>
    </div>
  );
}
