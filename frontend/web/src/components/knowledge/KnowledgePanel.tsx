"use client";

/**
 * KnowledgePanel — inline sidebar panel for knowledge base management.
 * Replaces the separate /knowledge page. Renders inside the workbench sidebar.
 */

import { useState } from "react";
import { X, BookOpen } from "lucide-react";
import TerminologyPanel from "@/components/knowledge/TerminologyPanel";
import { DocumentsSidebar } from "@/components/cases/documents-sidebar";
import CasePrecedentsPanel from "@/components/knowledge/CasePrecedentsPanel";
import PatentIPPanel from "@/components/knowledge/PatentIPPanel";
import RAGHealthPanel from "@/components/knowledge/RAGHealthPanel";
import QuickAskPanel from "@/components/knowledge/QuickAskPanel";

interface KnowledgePanelProps {
  caseId: string | null;
  onClose: () => void;
}

type KnowledgeTab = "terminology" | "documents" | "cases" | "patents" | "health" | "ask";

export function KnowledgePanel({ caseId, onClose }: KnowledgePanelProps) {
  const [tab, setTab] = useState<KnowledgeTab>("terminology");

  return (
    <div className="kb-panel">
      <div className="kb-panel-header">
        <div className="kb-panel-title">
          <BookOpen size={14} />
          <span>Knowledge Base</span>
        </div>
        <button className="kb-panel-close" onClick={onClose} aria-label="Close knowledge panel">
          <X size={14} />
        </button>
      </div>

      <div className="kb-panel-tabs">
        <button className={`kb-tab${tab === "terminology" ? " active" : ""}`} onClick={() => setTab("terminology")}>
          Terminology
        </button>
        <button className={`kb-tab${tab === "documents" ? " active" : ""}`} onClick={() => setTab("documents")}>
          Documents
        </button>
        <button className={`kb-tab${tab === "cases" ? " active" : ""}`} onClick={() => setTab("cases")}>
          Cases
        </button>
        <button className={`kb-tab${tab === "patents" ? " active" : ""}`} onClick={() => setTab("patents")}>
          Patents
        </button>
        <button className={`kb-tab${tab === "health" ? " active" : ""}`} onClick={() => setTab("health")}>
          Health
        </button>
        <button className={`kb-tab${tab === "ask" ? " active" : ""}`} onClick={() => setTab("ask")}>
          Quick Ask
        </button>
      </div>

      <div className="kb-panel-body">
        {tab === "terminology" && <TerminologyPanel />}
        {tab === "documents" && <DocumentsSidebar caseId={caseId} open={true} onClose={() => setTab("terminology")} />}
        {tab === "cases" && <CasePrecedentsPanel />}
        {tab === "patents" && <PatentIPPanel />}
        {tab === "health" && <RAGHealthPanel />}
        {tab === "ask" && <QuickAskPanel />}
      </div>
    </div>
  );
}
