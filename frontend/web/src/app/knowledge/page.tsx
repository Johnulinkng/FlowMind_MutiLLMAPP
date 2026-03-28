"use client";

import React, { useState, useCallback } from "react";
import Link from "next/link";
import { Database, BookOpen, Scale, FileText, Activity, ArrowLeft } from "lucide-react";
import TerminologyPanel from "@/components/knowledge/TerminologyPanel";
import CasePrecedentsPanel from "@/components/knowledge/CasePrecedentsPanel";
import PatentIPPanel from "@/components/knowledge/PatentIPPanel";
import RAGHealthPanel from "@/components/knowledge/RAGHealthPanel";
import styles from "./knowledge.module.css";

type Section = "terminology" | "cases" | "patents" | "health";

const NAV_ITEMS: { id: Section; icon: React.ReactNode; label: string; sublabel: string }[] = [
  { id: "terminology", icon: <BookOpen size={16} />, label: "Terminology Base", sublabel: "Bilingual glossary" },
  { id: "cases",       icon: <Scale size={16} />,      label: "Case Precedents",  sublabel: "Laws & judgments" },
  { id: "patents",     icon: <FileText size={16} />,   label: "Patent IP Base",   sublabel: "Prior art library" },
  { id: "health",      icon: <Activity size={16} />,   label: "RAG Health",       sublabel: "Collection status" },
];

export default function KnowledgeBasePage() {
  const [active, setActive] = useState<Section>("terminology");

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
          <h2>Knowledge Engine</h2>
        </div>

        {/* Back navigation */}
        <Link href="/workbench" className={styles.backLink}>
          <ArrowLeft size={14} />
          Back to Workbench
        </Link>

        <nav className={styles.nav}>
          <div className={styles.navSection}>CORPORATE MEMORY</div>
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

          <div className={styles.navSection} style={{ marginTop: 24 }}>SYSTEM</div>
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
