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
        {(
          [
            { key: "terminology", label: "Terms" },
            { key: "documents",   label: "Docs" },
            { key: "cases",       label: "Cases" },
            { key: "patents",     label: "Patents" },
            { key: "health",      label: "Health" },
            { key: "ask",         label: "Ask" },
          ] as { key: KnowledgeTab; label: string }[]
        ).map(({ key, label }) => (
          <button
            key={key}
            className={`kb-tab${tab === key ? " active" : ""}`}
            onClick={() => setTab(key)}
          >
            {label}
          </button>
        ))}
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
