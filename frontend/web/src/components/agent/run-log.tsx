"use client";

import type { AgentStatusEvent, AgentStatus, ToolEvent } from "@/hooks/useAgentStream";
import { summarizeOaComplianceArtifact, type CanvasArtifact } from "@/lib/canvas-artifacts";

type RunLogText = {
  intentAnalysis: string;
  legalResearch: string;
  drafting: string;
  generatingReply: string;
  complete: string;
  error: string;
  empty: string;
  processing: string;
};

interface RunLogProps {
  statusEvents: AgentStatusEvent[];
  toolEvents: ToolEvent[];
  agentStatus: AgentStatus;
  isStreaming: boolean;
  oaComplianceArtifact?: CanvasArtifact | null;
  text: RunLogText;
}

function formatLatency(ms?: number): string {
  if (!ms) return "";
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

export function RunLog({ statusEvents, toolEvents, agentStatus, isStreaming, oaComplianceArtifact, text }: RunLogProps) {
  const isEmpty = statusEvents.length === 0 && toolEvents.length === 0;
  const complianceSummary = summarizeOaComplianceArtifact(oaComplianceArtifact, 180);
  const showComplianceMemo = Boolean(oaComplianceArtifact && (complianceSummary || oaComplianceArtifact.progressLabel));
  const complianceStatus = oaComplianceArtifact?.status ?? (oaComplianceArtifact?.content ? "complete" : "pending");

  const agentLabels: Record<string, string> = {
    supervisor: text.intentAnalysis,
    researcher: text.legalResearch,
    drafter: text.drafting,
    assistant: text.generatingReply,
    done: text.complete,
    error: text.error,
  };

  if (isEmpty && !isStreaming && !showComplianceMemo) {
    return <div className="runlog-empty">{text.empty}</div>;
  }

  return (
    <div className="runlog-list">
      {statusEvents.map((ev, i) => (
        <div key={i} className={`runlog-item status ${ev.status}`}>
          <span className="runlog-dot" />
          <span className="runlog-label">{agentLabels[ev.agent] ?? ev.agent}</span>
          {ev.status === "done" && <span className="runlog-check">&#10003;</span>}
          {ev.status === "error" && <span className="runlog-err">&#10007;</span>}
        </div>
      ))}

      {toolEvents.length > 0 && (
        <div className="runlog-tools">
          {toolEvents.map((t, i) => (
            <div key={i} className={`runlog-tool ${t.status}`}>
              <span className="runlog-tool-name">{t.tool_name}</span>
              <span className={`runlog-tool-status ${t.status}`}>
                {t.status === "running" ? (
                  <span className="spin" style={{ fontSize: "0.7rem" }}>→</span>
                ) : t.status === "success" ? (
                  <span>&#10003;</span>
                ) : (
                  <span>&#10007;</span>
                )}
              </span>
              {t.latency_ms !== undefined && (
                <span className="runlog-latency">{formatLatency(t.latency_ms)}</span>
              )}
            </div>
          ))}
        </div>
      )}

      {showComplianceMemo && (
        <div className={`runlog-memo ${complianceStatus}`}>
          <div className="runlog-memo-title">
            <span className={complianceStatus === "complete" ? "runlog-dot" : "runlog-dot pulse"} />
            <span>{oaComplianceArtifact?.title || "一致性与形式合规自查"}</span>
            {complianceStatus === "complete" && <span className="runlog-check">&#10003;</span>}
          </div>
          <div className="runlog-memo-body">
            {complianceSummary || oaComplianceArtifact?.progressLabel || text.processing}
          </div>
        </div>
      )}

      {isStreaming && (
        <div className="runlog-item live">
          <span className="runlog-dot pulse" />
          <span className="runlog-label">{agentLabels[agentStatus] ?? text.processing}</span>
        </div>
      )}
    </div>
  );
}
