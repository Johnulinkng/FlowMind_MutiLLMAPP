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
            <BookOpen size={16} /> 机构术语库
          </button>
          <button className={styles.navItem}>
            <Scale size={16} /> 内部裁决先例
          </button>
          <button className={styles.navItem}>
            <FileText size={16} /> 专利技术底座
          </button>
          
          <div className={styles.navSection} style={{ marginTop: 24 }}>SYSTEM INTEGRATION</div>
          <button className={styles.navItem}>
            <ShieldAlert size={16} /> RAG 检索诊断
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
            <h1>机构术语库 (Terminology)</h1>
            <span className={styles.subtitle}>跨语种双向校准引擎</span>
          </div>
          
          <div className={styles.actions}>
            <button className={styles.btnSecondary}>导出字典</button>
            <TerminologyUploader />
          </div>
        </header>

        <section className={styles.contentArea}>
          <div className={styles.instructions}>
            <p>
              知识库数据受 <strong>Tenant Isolation</strong> 硬件级隔离保护。
              您可以通过上传 Excel (.xlsx) 批量导入公司专属法言法语规范，代理大模型在执行双栏翻译或拟稿时，将严格遵循此处的词汇对齐策略。
            </p>
          </div>
          
          <TerminologyTable />
        </section>
      </main>
    </div>
  );
}
