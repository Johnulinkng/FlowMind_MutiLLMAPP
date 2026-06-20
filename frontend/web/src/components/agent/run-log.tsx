"use client";

import { useEffect, useState } from "react";
import type { AgentStatusEvent, AgentStatus, ProcessingStageEvent, ToolEvent } from "@/hooks/useAgentStream";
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
  processingEvents: ProcessingStageEvent[];
  agentStatus: AgentStatus;
  isStreaming: boolean;
  oaComplianceArtifact?: CanvasArtifact | null;
  text: RunLogText;
}

type TimelineItem = {
  key: string;
  label: string;
  detail?: string;
  status: "running" | "done" | "error";
  latency?: string;
};

const STAGE_ORDER = [
  "intent_classifying",
  "file_parsing",
  "business_processing",
  "translation",
  "oa_planning",
  "reply_generation",
  "compliance_check",
];

const STAGE_LABELS: Record<ProcessingStageEvent["stage"], string> = {
  intent_classifying: "意图识别",
  file_parsing: "文件读取",
  business_processing: "业务处理",
  translation: "文档翻译",
  oa_planning: "OA 答复生成",
  reply_generation: "回复整理",
};

function formatLatency(ms?: number): string {
  if (!ms) return "";
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

function latestStatusMessage(statusEvents: AgentStatusEvent[], agent: string): string {
  for (let i = statusEvents.length - 1; i >= 0; i -= 1) {
    const event = statusEvents[i];
    if (event?.agent === agent && event.message) return event.message;
  }
  return "";
}

function sanitizeStatusMessage(message: string): string {
  const text = message.trim();
  if (!text) return "";
  if (/reasoning step/i.test(text) || /response complete/i.test(text) || /drafting complete/i.test(text)) return "";
  if (/一致性与形式合规自查|geminiFileRefs|strategyInstruction|Stage\s*[0-9]/i.test(text)) return "";
  return text
    .replace(/\bdraft_oa_reply\b/g, "OA 答复生成")
    .replace(/\borchestrator\b/gi, "系统")
    .replace(/\bgeminiFileRefs\b/g, "原文引用")
    .replace(/\bStage\s*0\b/gi, "法律推理")
    .replace(/\bStage\s*1-3\b/gi, "正文生成阶段");
}

function describeStage(stage: ProcessingStageEvent, statusEvents: AgentStatusEvent[]): string {
  if (stage.stage === "file_parsing") {
    const done = typeof stage.done === "number" ? stage.done : undefined;
    const total = typeof stage.total === "number" ? stage.total : undefined;
    if (typeof done === "number" && typeof total === "number" && total > 0) {
      return stage.status === "done"
        ? `已读取 ${Math.min(done, total)}/${total} 个附件`
        : `正在读取 ${Math.min(done, total)}/${total} 个附件`;
    }
    return stage.status === "done" ? "附件文本已准备" : "正在读取附件文本";
  }

  if (stage.stage === "oa_planning") {
    const liveMessage = sanitizeStatusMessage(latestStatusMessage(statusEvents, "drafter"));
    if (stage.status === "running" && liveMessage) return liveMessage;
    if (stage.status === "done") return "已完成法律推理、争辩正文、修改方案和最终整合";
    return "进行法律推理、争辩正文、修改方案和最终整合";
  }

  if (stage.stage === "business_processing") {
    return stage.status === "done" ? "案件上下文已整理" : "正在整理案件上下文并调度专业流程";
  }

  if (stage.stage === "intent_classifying") {
    return stage.status === "done" ? "已确认任务类型和处理路径" : "正在判断任务类型和所需画布";
  }

  if (stage.stage === "translation") {
    return stage.status === "done" ? "译文已生成" : "正在生成译文";
  }

  if (stage.stage === "reply_generation") {
    return stage.status === "done" ? "回复与画布入口已整理" : "正在整理回复与画布入口";
  }

  return "";
}

function toolLatencyForStage(stage: ProcessingStageEvent["stage"], toolEvents: ToolEvent[]): string {
  const toolName = stage === "oa_planning"
    ? "draft_oa_reply"
    : stage === "translation"
      ? "translate_document"
      : "";
  if (!toolName) return "";
  for (let i = toolEvents.length - 1; i >= 0; i -= 1) {
    const event = toolEvents[i];
    if (event?.tool_name === toolName && event.status === "success" && typeof event.latency_ms === "number") {
      return formatLatency(event.latency_ms);
    }
  }
  return "";
}

function complianceArtifactStatusToTimelineStatus(artifact: CanvasArtifact): TimelineItem["status"] {
  if (artifact.status === "complete" || (!artifact.status && artifact.content.trim())) return "done";
  return "running";
}

function completedDetailForStage(key: string, currentDetail?: string): string | undefined {
  if (key === "intent_classifying") return "已确认任务类型和处理路线";
  if (key === "file_parsing") return "附件文本已准备";
  if (key === "business_processing") return "案件上下文已整理";
  if (key === "translation") return "译文已生成";
  if (key === "oa_planning") return "已完成法律推理、争辩正文、修改方案和最终整合";
  if (key === "reply_generation") return "回复与画布入口已整理";
  return currentDetail;
}

function normalizeTimelineStatuses(
  items: TimelineItem[],
  isStreaming: boolean,
  agentStatus: AgentStatus,
): TimelineItem[] {
  const latestKnownOrder = items.reduce((latest, item) => {
    const order = STAGE_ORDER.indexOf(item.key);
    return order >= 0 ? Math.max(latest, order) : latest;
  }, -1);

  return items.map((item) => {
    if (item.status !== "running") return item;
    const order = STAGE_ORDER.indexOf(item.key);
    const hasLaterStage = order >= 0 && order < latestKnownOrder;
    if (hasLaterStage || (!isStreaming && agentStatus === "done")) {
      return { ...item, status: "done" as const, detail: completedDetailForStage(item.key, item.detail) };
    }
    return item;
  });
}

function buildTimelineItems(
  processingEvents: ProcessingStageEvent[],
  statusEvents: AgentStatusEvent[],
  toolEvents: ToolEvent[],
  isStreaming: boolean,
  agentStatus: AgentStatus,
  oaComplianceArtifact?: CanvasArtifact | null,
  processingFallback = "",
  now = Date.now(),
): TimelineItem[] {
  const items: TimelineItem[] = processingEvents.map((stage) => {
    let latency = toolLatencyForStage(stage.stage, toolEvents);
    if (!latency && stage.status === "running" && stage.ts) {
      const seconds = Math.floor((now - stage.ts) / 1000);
      latency = seconds > 0 ? `${seconds}s` : "";
    }

    return {
      key: stage.stage,
      label: STAGE_LABELS[stage.stage],
      detail: describeStage(stage, statusEvents),
      status: stage.status,
      latency,
    };
  });

  const complianceSummary = summarizeOaComplianceArtifact(oaComplianceArtifact, 120);
  if (oaComplianceArtifact && (complianceSummary || oaComplianceArtifact.progressLabel)) {
    items.push({
      key: "compliance_check",
      label: oaComplianceArtifact.title || "一致性与形式合规自查",
      detail: complianceSummary || oaComplianceArtifact.progressLabel || processingFallback,
      status: complianceArtifactStatusToTimelineStatus(oaComplianceArtifact),
    });
  }

  if (items.length === 0 && statusEvents.some((event) => event.status === "error")) {
    return [{
      key: "error",
      label: "处理异常",
      detail: sanitizeStatusMessage(statusEvents.find((event) => event.status === "error")?.message ?? ""),
      status: "error",
    }];
  }

  if (items.length === 0 && isStreaming) {
    items.push({
      key: "processing",
      label: agentStatus === "researcher" ? "资料检索" : "处理中",
      detail: "正在整理请求并准备下一步",
      status: "running",
    });
  }

  return normalizeTimelineStatuses(items, isStreaming, agentStatus);
}

export function RunLog({ statusEvents, toolEvents, processingEvents, agentStatus, isStreaming, oaComplianceArtifact, text }: RunLogProps) {
  const [now, setNow] = useState(Date.now());
  
  useEffect(() => {
    let interval: NodeJS.Timeout;
    if (isStreaming) {
      interval = setInterval(() => setNow(Date.now()), 1000);
    }
    return () => clearInterval(interval);
  }, [isStreaming]);

  const timelineItems = buildTimelineItems(processingEvents, statusEvents, toolEvents, isStreaming, agentStatus, oaComplianceArtifact, text.processing, now);

  if (timelineItems.length === 0) {
    return <div className="runlog-empty">{text.empty}</div>;
  }

  return (
    <div className="runlog-list">
      {timelineItems.map((item) => (
        <div key={item.key} className={`runlog-step ${item.status}`}>
          <div className="runlog-step-head">
            <span className={`runlog-dot${item.status === "running" ? " pulse" : ""}`} />
            <span className="runlog-label">{item.label}</span>
            {item.latency && <span className={`runlog-latency${item.status === "running" ? " runlog-elapsed" : ""}`}>{item.latency}</span>}
            {item.status === "done" && <span className="runlog-check">&#10003;</span>}
            {item.status === "error" && <span className="runlog-err">&#10007;</span>}
          </div>
          {item.detail && <div className="runlog-detail">{item.detail}</div>}
        </div>
      ))}
    </div>
  );
}
