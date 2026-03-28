"use client";

import React from "react";
import { BookOpen, Scale, FileText, Database, ShieldAlert, Cpu } from "lucide-react";
import TerminologyUploader from "@/components/knowledge/TerminologyUploader";
import TerminologyTable from "@/components/knowledge/TerminologyTable";
import styles from "./knowledge.module.css";

export default function KnowledgeBasePage() {
  return (
    <div className={styles.container}>
      {/* Knowledge Sidebar */}
      <aside className={styles.sidebar}>
        <div className={styles.sidebarHeader}>
          <Database size={18} className={styles.brandIcon} />
          <h2>Knowledge Engine</h2>
        </div>

        <nav className={styles.nav}>
          <div className={styles.navSection}>CORPORATE MEMORY</div>
          <button className={`${styles.navItem} ${styles.active}`}>
            <BookOpen size={16} /> Terminology Base
          </button>
          <button className={styles.navItem}>
            <Scale size={16} /> Case Precedents
          </button>
          <button className={styles.navItem}>
            <FileText size={16} /> Patent IP Base
          </button>

          <div className={styles.navSection} style={{ marginTop: 24 }}>SYSTEM INTEGRATION</div>
          <button className={styles.navItem}>
            <ShieldAlert size={16} /> RAG Diagnostics
          </button>
          <button className={styles.navItem}>
            <Cpu size={16} /> DashVector Cluster
          </button>
        </nav>
      </aside>

      {/* Main Board */}
      <main className={styles.mainBoard}>
        <header className={styles.topbar}>
          <div className={styles.titleArea}>
            <h1>Terminology Management</h1>
            <span className={styles.subtitle}>Cross-language bilingual calibration engine</span>
          </div>

          <div className={styles.actions}>
            <button className={styles.btnSecondary}>Export Dictionary</button>
            <TerminologyUploader />
          </div>
        </header>

        <section className={styles.contentArea}>
          <div className={styles.instructions}>
            <p>
              Knowledge base data is protected by <strong>Tenant Isolation</strong> at the infrastructure level.
              Upload Excel (.xlsx) to bulk-import institutional legal terminology. The AI agent will strictly
              follow vocabulary alignment policies defined here during bilingual translation and document drafting.
            </p>
          </div>

          <TerminologyTable />
        </section>
      </main>
    </div>
  );
}
