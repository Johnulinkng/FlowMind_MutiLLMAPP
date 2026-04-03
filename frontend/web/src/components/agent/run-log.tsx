"use client";

/**
 * RunLog — compact sidebar run log panel.
 * Shows agent status events and tool calls as a timeline.
 * Replaces the verbose ThinkingTrace in the chat column.
 */

import type { AgentStatusEvent, AgentStatus, ToolEvent } from "@/hooks/useAgentStream";

interface RunLogProps {
  statusEvents: AgentStatusEvent[];
  toolEvents: ToolEvent[];
  agentStatus: AgentStatus;
  isStreaming: boolean;
}

const AGENT_LABELS: Record<string, string> = {
  supervisor: "Intent Analysis",
  researcher: "Legal Research",
  drafter: "Drafting",
  assistant: "Generating Reply",
  done: "Complete",
  error: "Error",
};

function formatLatency(ms?: number): string {
  if (!ms) return "";
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

export function RunLog({ statusEvents, toolEvents, agentStatus, isStreaming }: RunLogProps) {
  const isEmpty = statusEvents.length === 0 && toolEvents.length === 0;

  if (isEmpty && !isStreaming) {
    return (
      <div className="runlog-empty">
        Run log will appear here during agent execution.
      </div>
    );
  }

  return (
    <div className="runlog-list">
      {/* Agent status steps */}
      {statusEvents.map((ev, i) => (
        <div key={i} className={`runlog-item status ${ev.status}`}>
          <span className="runlog-dot" />
          <span className="runlog-label">
            {AGENT_LABELS[ev.agent] ?? ev.agent}
          </span>
          {ev.status === "done" && <span className="runlog-check">&#10003;</span>}
          {ev.status === "error" && <span className="runlog-err">&#10007;</span>}
        </div>
      ))}

      {/* Tool calls */}
      {toolEvents.length > 0 && (
        <div className="runlog-tools">
          {toolEvents.map((t, i) => (
            <div key={i} className={`runlog-tool ${t.status}`}>
              <span className="runlog-tool-name">{t.tool_name}</span>
              <span className={`runlog-tool-status ${t.status}`}>
                {t.status === "running" ? (
                  <span className="spin" style={{ fontSize: "0.7rem" }}>↻</span>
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

      {/* Live indicator */}
      {isStreaming && (
        <div className="runlog-item live">
          <span className="runlog-dot pulse" />
          <span className="runlog-label">
            {AGENT_LABELS[agentStatus] ?? "Processing..."}
          </span>
        </div>
      )}
    </div>
  );
}
