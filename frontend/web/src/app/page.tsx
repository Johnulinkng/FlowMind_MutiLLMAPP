"use client";

import { useState, useEffect, useCallback, useRef, useMemo, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import dynamic from "next/dynamic";
import { useAgentStream } from "@/hooks/useAgentStream";
import { ChatColumn } from "@/components/agent/chat-column";
import type { CanvasContent, ChatMsg } from "@/components/agent/chat-types";
import {
  buildTranslationDocumentVfs,
  findLastUnboundDraftReadyMessageId,
  getTranslationArtifactMetadata,
  getVisibleCanvasArtifacts,
  parseCanvasArtifacts,
  parseTranslationManifest,
  preferredTranslationCanvasIndex,
  selectCanvasDraftFromVfs,
} from "@/lib/canvas-artifacts";
import { stripPageBreakMarkers } from "@/lib/page-breaks";
import { normalizeNextRouterPath } from "@/lib/app-paths";
import { isCompleteWorkbenchSessionUser } from "@/lib/session-profile";
import { boundDocumentPreview } from "@/lib/document-preview";
import { reconcileSessionActivity } from "@/lib/session-activity";
import { activeCanvasAfterSubmission, resolveCanvasPresentation } from "@/lib/canvas-presentation";
import { preloadTerminology, useTerminologyStore } from "@/lib/terminology-store";
import type { CanvasParagraphContext, PendingCanvasParagraphRevision } from "@/lib/canvas-revision";
import { useI18n } from "@/components/providers/i18n-provider";
import {
  MessageSquare, BookOpen, FolderOpen, Plus, Activity, LogOut, Bell, FileText, Loader2,
  Languages, Search, Sparkles, ArrowLeft, ArrowRight, FileCheck2, History, ClipboardList, Check, PackageOpen, Save, X, Download, RotateCcw, Upload, ArrowDownUp
} from "lucide-react";
import { ReleaseNotesModal, CURRENT_VERSION, RELEASE_NOTES } from "@/components/ui/ReleaseNotesModal";
import { TerminologySkeleton } from "@/components/knowledge/terminology-skeleton";
import { TimelineDatePicker } from "@/components/cases/timeline-date-picker";
import metadataStyles from "./workbench-metadata.module.css";

const TerminologyPanel = dynamic(() => import("@/components/knowledge/TerminologyPanel"), { loading: TerminologySkeleton });
const ArtifactsPanel = dynamic(
  () => import("@/components/agent/artifacts-panel").then((mod) => mod.ArtifactsPanel),
  { loading: () => <div style={{ padding: 24, color: "var(--ink-muted)", fontSize: "0.85rem" }}>Loading canvas...</div> },
);

const DISPLAY_TIME_ZONE = "Asia/Shanghai";

type TranslationCanvasPatch = {
  draft: string;
  draftSegments?: CanvasContent["draftSegments"];
  vfsFiles?: Record<string, string>;
};
interface Session {
  id: string;
  caseId?: string;
  title: string;
  updatedAt: string;
  isActive?: boolean;
}

type SessionTaskStatus = "processing" | "awaiting_input" | "completed" | "degraded" | "review_required" | "failed" | "cancelled";

function toSessionTaskStatus(value: unknown): SessionTaskStatus | undefined {
  switch (String(value || "")) {
    case "queued":
    case "running":
    case "retryable":
      return "processing";
    case "awaiting_input":
    case "degraded":
    case "review_required":
    case "failed":
    case "cancelled":
      return String(value) as SessionTaskStatus;
    case "success":
      return "completed";
    default:
      return undefined;
  }
}

function sessionTaskLabel(status: SessionTaskStatus | undefined) {
  if (status === "awaiting_input") return "待确认术语";
  if (status === "review_required") return "待律师复核";
  if (status === "degraded") return "有降级项";
  if (status === "failed") return "失败";
  return "";
}

function toAgentTaskStatus(status: SessionTaskStatus | undefined): Parameters<typeof ChatColumn>[0]["taskStatus"] {
  if (status === "processing") return "running";
  if (status === "completed") return "success";
  return status ?? null;
}

interface Case {
  id: string;
  title: string;
  status?: string;
  workflowStatus?: "oa_pending" | "translation_review" | "draft_review" | "authorized";
  caseStage?: "processing" | "deadline_overdue" | "oa_pending" | "draft_review" | "translation_review" | "authorized" | "cataloging" | "ready" | "empty" | "closed" | "archived";
  deadlineDays?: number | null;
  documentCount?: number;
  artifactCount?: number;
  workbenchKinds?: Array<"oa" | "translation">;
  patentNo?: string;
  applicant?: string;
  inventor?: string;
  patentAgency?: string;
  patentAgent?: string;
  filingDate?: string;
  oaIssueDate?: string;
  replyDeadline?: string;
  examiner?: string;
  examType?: string;
  techField?: string;
  summary?: string;
  updatedAt?: string;
  deadlineAt?: string;  // OA reply deadline (ISO 8601)
  timelineEvents?: Array<{
    id: string;
    label: string;
    date: string;
    tone: "complete" | "current" | "upcoming" | "attention";
    detail?: string;
  }>;
  workflowTasks?: Array<{
    id: string;
    label: string;
    status: "done" | "running" | "pending" | "attention";
    detail?: string;
  }>;
  [key: string]: any; // Allow dynamic fields for schema rendering
}

const TIMELINE_SCHEMA: Record<string, Array<{ key: string; label: string }>> = {
  patent_oa: [
    { key: "filingDate", label: "专利申请提交" },
    { key: "oaIssueDate", label: "收到审查意见通知书" },
  ],
  contract_review: [
    { key: "signingDate", label: "合同签署日" },
    { key: "effectiveDate", label: "合同生效日" },
  ],
  general: []
};

function inferCaseType(c?: Case | null) {
  if (!c) return "general";
  if (c.patentNo || c.inventor || c.patentAgency || c.patentAgent || c.filingDate || c.oaIssueDate || c.examiner || c.examType || c.techField || c.workflowStatus === "oa_pending") {
    return "patent_oa";
  }
  return "general";
}

type ShellView = "dashboard" | "cases" | "filecenter" | "knowledge" | "case";
type CaseLeftTab = "info" | "files" | "sessions" | "artifacts" | "timeline" | "tasks";
type CanvasSaveStatus = "idle" | "saving" | "saved" | "error";
type QuickFlow = "oa" | "translation" | "qa";
type FlowLauncherMode = "menu" | QuickFlow;

type CaseDocument = {
  id: string;
  caseId: string;
  workspaceCaseId?: string;
  filename: string;
  type?: string;
  parseStatus?: string;
  parseError?: string;
  deepRequestedAt?: string;
  ragStatus?: "indexed" | "pending" | "not_indexed";
  catalogStatus?: "pending" | "processing" | "completed" | "failed";
  catalogError?: string;
  caseNumber?: string;
  replyDeadline?: string;
  extractedMeta?: {
    documentKind?: string;
    category?: string;
    summary?: string;
    keyContent?: string[];
    caseFields?: Partial<Record<
      "caseNumber" | "caseTitle" | "applicant" | "inventor" | "patentAgency" | "patentAgent" | "filingDate" | "oaIssueDate" | "replyDeadline" | "examiner" | "examinationRound",
      { value: string; evidence: string; verified: boolean; reviewed?: boolean }
    >>;
    citedReferences?: Array<{ label: string; publicationNumber: string; relatedClaims: string[]; notes?: string }>;
    workflowSignal?: { value: string; evidence: string; verified: boolean };
    confidence?: number;
    sourceScope?: "catalog" | "full";
    notes?: string;
    needsReview?: boolean;
    additionalFields?: Array<{ label: string; value: string }>;
  };
  reviewStatus?: string;
  sizeBytes?: number;
  uploadedAt?: string;
  deduplicated?: boolean;
  linkedCaseIds?: string[];
  duplicateCount?: number;
  processingStage?: "catalog_queued" | "catalog_extracting" | "text_extracting" | "indexing" | "completed" | "failed";
  processingProgress?: { label: string; percent: number; current?: number; total?: number };
  autoArchiveStatus?: "pending" | "processing" | "linked" | "unfiled" | "failed";
  autoArchiveReason?: string;
};

type WorkspaceDocument = {
  key: string;
  messageId: string;
  sessionId?: string;
  persistedMessageId?: string;
  artifactId?: string;
  title: string;
  summary?: string;
  kind: string;
  createdAt?: string;
  sessionTitle?: string;
};

type CaseArtifact = {
  id: string;
  caseId: string;
  sessionId: string;
  messageId: string;
  artifactId: string;
  title: string;
  summary?: string;
  kind: string;
  canvasIntent: string;
  createdAt: string;
  sessionTitle: string;
};

function documentWorkspaceCaseId(document: CaseDocument): string {
  return document.workspaceCaseId || document.caseId;
}

function reconcileCaseDocuments(current: CaseDocument[], incoming: CaseDocument[]): CaseDocument[] {
  const currentById = new Map(current.map(document => [document.id, document]));
  let changed = current.length !== incoming.length;
  const next = incoming.map(document => {
    const existing = currentById.get(document.id);
    if (existing && JSON.stringify(existing) === JSON.stringify(document)) return existing;
    changed = true;
    return document;
  });
  return changed ? next : current;
}

type StoredMessageAttachment = {
  uri: string;
  caseId: string;
  docId: string;
  filename?: string;
  mimeType?: string;
};

type SessionMessagePayload = {
  id: string;
  role: string;
  content: string;
  attachments?: StoredMessageAttachment[];
  metadata?: any;
};

const ATTACHMENT_BLOCK_REGEX = /(?:^|\n\n)\[(?:Attached documents|附加文档)\]:[\s\S]*/m;
const STORAGE_URI_REGEX = /storage:\/\/([^\s/]+)\/([\.\w:-]+)/g;

function extractStorageDocId(text: string): string | null {
  const match = text.match(/storage:\/\/[^/\s]+\/([^\s\n]+)/);
  return match?.[1] ?? null;
}

function extractStorageAttachments(text: string): StoredMessageAttachment[] {
  const attachments: StoredMessageAttachment[] = [];
  const seen = new Set<string>();
  let match: RegExpExecArray | null;
  const regex = new RegExp(STORAGE_URI_REGEX);

  while ((match = regex.exec(text)) !== null) {
    const caseId = match[1];
    const docId = match[2];
    if (!caseId || !docId) continue;
    const uri = `storage://${caseId}/${docId}`;
    if (seen.has(uri)) continue;
    seen.add(uri);
    attachments.push({ uri, caseId, docId });
  }

  return attachments;
}

function normalizeStoredAttachments(attachments?: StoredMessageAttachment[]): StoredMessageAttachment[] {
  if (!attachments || attachments.length === 0) return [];

  const normalized: StoredMessageAttachment[] = [];
  const seen = new Set<string>();

  for (const attachment of attachments) {
    const rawUri = (attachment.uri ?? "").trim();
    let uri = rawUri;
    let caseId = (attachment.caseId ?? "").trim();
    let docId = (attachment.docId ?? "").trim();

    if ((!caseId || !docId) && rawUri) {
      const parsed = extractStorageAttachments(rawUri)[0];
      if (parsed) {
        caseId ||= parsed.caseId;
        docId ||= parsed.docId;
        uri ||= parsed.uri;
      }
    }

    if (!uri && caseId && docId) {
      uri = `storage://${caseId}/${docId}`;
    }
    if (!uri || !caseId || !docId || seen.has(uri)) continue;

    seen.add(uri);
    normalized.push({
      ...attachment,
      uri,
      caseId,
      docId
    });
  }

  return normalized;
}

function stripAttachmentBlock(content: string): string {
  return content.replace(ATTACHMENT_BLOCK_REGEX, "").trim();
}

function parseLegacyAttachments(content: string): { cleanText: string; attachments: StoredMessageAttachment[] } {
  const blockMatch = content.match(ATTACHMENT_BLOCK_REGEX);
  if (!blockMatch) return { cleanText: content.trim(), attachments: [] };

  const block = blockMatch[0];
  const cleanText = content.slice(0, blockMatch.index).trim();
  return {
    cleanText,
    attachments: extractStorageAttachments(block)
  };
}

function toAttachmentFilename(attachment: StoredMessageAttachment): string {
  const filename = (attachment.filename ?? "").trim();
  if (filename) return filename;
  const shortDocId = attachment.docId.slice(0, 8);
  return shortDocId ? `doc_${shortDocId}` : "document";
}

function normalizeCanvasIntent(intent?: string | null): string {
  const normalized = (intent ?? "").trim().toLowerCase();
  if (!normalized) return "document_drafting";
  if (normalized.includes("translat") || normalized.includes("翻译") || normalized.includes("双语")) return "translation";
  if (
    normalized.includes("oa_drafting") ||
    normalized.includes("office action") ||
    normalized.includes("审查意见") ||
    normalized === "oa"
  ) return "oa_drafting";
  return normalized;
}

function decodeCanvasFiles(encoded: string): Record<string, string> {
  try {
    const normalized = encoded.trim().replace(/-/g, "+").replace(/_/g, "/");
    const padded = normalized.padEnd(normalized.length + ((4 - (normalized.length % 4)) % 4), "=");
    const binary = window.atob(padded);
    const bytes = Uint8Array.from(binary, (ch) => ch.charCodeAt(0));
    const parsed = JSON.parse(new TextDecoder().decode(bytes));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return Object.fromEntries(
      Object.entries(parsed).filter((entry): entry is [string, string] => typeof entry[1] === "string")
    );
  } catch {
    return {};
  }
}

function canvasTitleForIntent(intent: string): string {
  if (intent === "translation") return "译文";
  if (intent === "oa_drafting") return "意见陈述书";
  return "文书草稿";
}

function buildWorkspaceDocuments(messages: ChatMsg[]): WorkspaceDocument[] {
  const documents = new Map<string, WorkspaceDocument>();
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    const canvas = message?.canvasContent;
    if (!message || !canvas) continue;
    const intent = normalizeCanvasIntent(canvas.intent);
    const translationMetadata = getTranslationArtifactMetadata(canvas.vfsFiles, canvas.translationDocId);
    if (canvas.translationDocId) {
      const key = `translation:${canvas.translationDocId}`;
      if (!documents.has(key)) {
        documents.set(key, {
          key,
          messageId: message.id,
          artifactId: canvas.translationDocId,
          title: translationMetadata.title || canvas.title || canvas.translationDocId,
          summary: translationMetadata.summary,
          kind: "translation",
        });
      }
      continue;
    }

    const payload = parseCanvasArtifacts(canvas.vfsFiles?.["canvas_artifacts.json"]);
    const artifacts = getVisibleCanvasArtifacts(payload?.artifacts ?? [], payload?.intent ?? intent);
    if (artifacts.length > 0) {
      for (const artifact of artifacts) {
        const key = `artifact:${message.id}:${artifact.kind}:${artifact.id}`;
        if (!documents.has(key)) {
          documents.set(key, {
            key,
            messageId: message.id,
            artifactId: artifact.id,
            title: artifact.title,
            summary: artifact.summary,
            kind: artifact.kind,
          });
        }
      }
      continue;
    }

    const title = intent === "translation"
      ? translationMetadata.title || canvas.title || message.id
      : canvas.title || canvasTitleForIntent(intent);
    const key = `canvas:${intent}:${title}`;
    if (!documents.has(key)) {
      documents.set(key, { key, messageId: message.id, title, kind: intent });
    }
  }
  return Array.from(documents.values());
}

function workspaceArtifactIdentity(item: Pick<WorkspaceDocument, "kind" | "title">): string {
  return `${String(item.kind || "document").trim().toLowerCase()}\u0000${String(item.title || "").trim().toLowerCase().split(/\s+/).join(" ")}`;
}

function createLazyCanvasContent(params: {
  intent: string;
  encodedVfs: string;
  fallbackDraft: string;
  docId: string | null;
}): CanvasContent {
  return {
    intent: params.intent,
    title: canvasTitleForIntent(params.intent),
    draft: "",
    sourceDocText: params.docId ? `__LAZY_DOC__:${params.docId}` : "",
    lazyVfsEncoded: params.encodedVfs,
    lazyFallbackDraft: params.fallbackDraft,
    lazyDocId: params.docId,
  };
}

function yieldToMainThread(): Promise<void> {
  return new Promise((resolve) => {
    if (typeof window === "undefined") {
      resolve();
      return;
    }
    window.setTimeout(resolve, 0);
  });
}

function createRemoteCanvasContent(params: {
  intent: string;
  vfsRef: string;
  fallbackDraft: string;
  docId: string | null;
}): CanvasContent {
  return {
    intent: params.intent,
    title: canvasTitleForIntent(params.intent),
    draft: params.fallbackDraft,
    sourceDocText: params.docId ? `__LAZY_DOC__:${params.docId}` : "",
    lazyVfsRef: params.vfsRef,
    lazyFallbackDraft: params.fallbackDraft,
    lazyDocId: params.docId,
  };
}

function hydrateCanvasContentsFromFiles(content: CanvasContent, vfsFiles: Record<string, string>): CanvasContent[] {
  const intent = normalizeCanvasIntent(content.intent);
  const translationCanvases = intent === "translation"
    ? buildTranslationCanvasContents(vfsFiles, intent)
    : [];
  if (translationCanvases.length > 0) return translationCanvases;

  const draft = selectCanvasDraftFromVfs(vfsFiles, intent, content.lazyFallbackDraft ?? content.draft ?? "");
  const sourceDocText = vfsFiles["source.txt"] || (content.lazyDocId ? `__LAZY_DOC__:${content.lazyDocId}` : content.sourceDocText ?? "");
  return [{
    ...content,
    title: intent === "translation"
      ? getTranslationArtifactMetadata(vfsFiles).title || content.title
      : content.title,
    draft,
    sourceDocText,
    vfsFiles,
    segments: parseSegments(vfsFiles["segments.json"]),
    draftSegments: parseDraftSegments(vfsFiles["draft_segments.json"]),
    lazyVfsEncoded: undefined,
    lazyVfsRef: undefined,
    lazyFallbackDraft: undefined,
    lazyDocId: undefined,
  }];
}

function hydrateLazyCanvasContents(content: CanvasContent): CanvasContent[] {
  if (!content.lazyVfsEncoded) return [content];
  const vfsFiles = decodeCanvasFiles(content.lazyVfsEncoded);
  return hydrateCanvasContentsFromFiles(content, vfsFiles);
}

function hydrateLazyCanvasContent(content: CanvasContent): CanvasContent {
  return hydrateLazyCanvasContents(content)[0] ?? content;
}

function inferCanvasIntent(text: string): string {
  const normalized = text.toLowerCase();
  if (normalized.includes("翻译") || normalized.includes("translate") || normalized.includes("双语")) {
    return "translation";
  }
  if (normalized.includes("oa") || normalized.includes("审查意见") || normalized.includes("office action")) {
    return "oa_drafting";
  }
  return "document_drafting";
}

function isTranslationIntent(intent: string | null | undefined): boolean {
  return typeof intent === "string" && intent.toLowerCase().includes("translat");
}

function normalizeCanvasText(text: string | null | undefined): string {
  return stripPageBreakMarkers(String(text ?? ""));
}

function parseDraftSegments(raw: string | null | undefined): CanvasContent["draftSegments"] {
  if (!raw) return undefined;
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
    return parsed as CanvasContent["draftSegments"];
  } catch {
    return undefined;
  }
}

function hasDraftSegments(value: CanvasContent["draftSegments"] | undefined): value is NonNullable<CanvasContent["draftSegments"]> {
  return Boolean(value && Object.keys(value).length > 0);
}

function parseSegments(raw: string | null | undefined): CanvasContent["segments"] {
  if (!raw) return undefined;
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return undefined;
    return parsed as CanvasContent["segments"];
  } catch {
    return undefined;
  }
}

function hasSegments(value: CanvasContent["segments"] | undefined): value is NonNullable<CanvasContent["segments"]> {
  return Boolean(value && value.length > 0);
}

function buildTranslationCanvasContents(
  vfsFiles: Record<string, string>,
  fallbackIntent: string,
): CanvasContent[] {
  const manifest = parseTranslationManifest(vfsFiles["translation_manifest.json"]);
  if (!manifest || manifest.documents.length <= 1) return [];
  return manifest.documents.map((doc) => {
    const docVfs = buildTranslationDocumentVfs(vfsFiles, doc);
    const metadata = getTranslationArtifactMetadata(docVfs, doc.id);
    return {
      intent: normalizeCanvasIntent(manifest.intent ?? fallbackIntent ?? "translation"),
      title: metadata.title || doc.title || doc.id,
      translationDocId: doc.id,
      draft: docVfs["draft.txt"] ?? "",
      sourceDocText: docVfs["source.txt"] ?? "",
      vfsFiles: docVfs,
      segments: parseSegments(docVfs["segments.json"]),
      draftSegments: parseDraftSegments(docVfs["draft_segments.json"]),
    };
  });
}

function formatDate(value?: string | null): string {
  if (!value) return "未设置";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "未设置";
  return date.toLocaleDateString("zh-CN", { year: "numeric", month: "2-digit", day: "2-digit", timeZone: DISPLAY_TIME_ZONE });
}

function formatDateTime(value?: string | null): string {
  if (!value) return "暂无记录";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "暂无记录";
  return date.toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", timeZone: DISPLAY_TIME_ZONE });
}

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function daysUntil(value?: string | null): number | null {
  if (!value) return null;
  const deadline = new Date(value).getTime();
  if (Number.isNaN(deadline)) return null;
  return Math.ceil((deadline - Date.now()) / 86400000);
}

function caseStatusLabel(status?: string): string {
  const normalized = String(status || "open").toLowerCase();
  if (normalized === "draft") return "草稿";
  if (normalized === "active" || normalized === "open") return "进行中";
  if (normalized === "closed") return "已结案";
  if (normalized === "archived") return "已归档";
  return status || "进行中";
}

function caseWorkflowLabel(caseItem?: Case | null): string {
  if (caseItem?.caseStage === "processing") return "AI 处理中";
  if (caseItem?.caseStage === "deadline_overdue") return "答复已逾期";
  if (caseItem?.caseStage === "cataloging") return "资料整理中";
  if (caseItem?.caseStage === "empty") return "待补充文件";
  if (caseItem?.caseStage === "draft_review") return "文书待复核";
  if (caseItem?.caseStage === "translation_review") return "译文待复核";
  if (caseItem?.caseStage === "authorized") return "已授权";
  if (caseItem?.caseStage === "ready") return "资料就绪";
  if (caseItem?.caseStage === "closed") return "已结案";
  if (caseItem?.caseStage === "archived") return "已归档";
  if (caseItem?.workflowStatus === "oa_pending") return "待起草答复";
  if (caseItem?.workflowStatus === "draft_review") return "文书待复核";
  if (caseItem?.workflowStatus === "translation_review") return "翻译审核中";
  if (caseItem?.workflowStatus === "authorized") return "已授权";
  return caseStatusLabel(caseItem?.status);
}

function caseTone(caseItem?: Case | null): "urgent" | "normal" | "calm" {
  if (caseItem?.caseStage === "deadline_overdue") return "urgent";
  const days = daysUntil(caseItem?.deadlineAt || caseItem?.replyDeadline);
  if (typeof days === "number" && days >= 0 && days <= 7) return "urgent";
  if (caseItem?.status === "closed" || caseItem?.status === "archived") return "calm";
  return "normal";
}

function docTypeLabel(type?: string): string {
  if (type === "oa_notice") return "OA";
  if (type === "patent_app") return "申请文件";
  if (type === "oa_reply") return "答复稿";
  if (type === "translation") return "翻译";
  return type || "文件";
}

function parseStatusLabel(status?: string): string {
  if (status === "completed") return "已解析";
  if (status === "processing") return "解析中";
  if (status === "failed") return "解析失败";
  return "待解析";
}

function documentTreeStatus(document: CaseDocument): { label: string; detail: string; tone: string } {
  if (document.catalogStatus === "failed") {
    return { label: "目录失败", detail: document.catalogError || "可在文件中心重试", tone: "failed" };
  }
  if (document.catalogStatus !== "completed") {
    return { label: document.catalogStatus === "processing" ? "正在提取目录" : "等待目录提取", detail: "轻量读取前 3 页及末页", tone: "processing" };
  }
  if (document.parseStatus === "completed" && document.ragStatus === "indexed") {
    return { label: "全文可用", detail: `${document.extractedMeta?.category || "已分类"} · 已建立检索索引`, tone: "completed" };
  }
  return { label: "目录已提取", detail: `${document.extractedMeta?.category || "已分类"} · 全文按需读取`, tone: "catalog" };
}

function caseSessions(caseId: string, sessions: Session[]): Session[] {
  return sessions.filter((session) => session.caseId === caseId);
}

function recentCases(cases: Case[]): Case[] {
  return [...cases]
    .sort((a, b) => new Date(b.updatedAt || 0).getTime() - new Date(a.updatedAt || 0).getTime())
    .slice(0, 6);
}

function DashboardSkeleton({ variant }: { variant: "banner" | "todo" | "case" }) {
  if (variant === "banner") {
    return (
      <span className="fm-dashboard-skeleton banner" role="status" aria-live="polite">
        <span className="fm-skeleton-line wide" aria-hidden="true" />
        <span className="fm-skeleton-line short" aria-hidden="true" />
        <span className="fm-skeleton-status">正在同步案件、文件与术语</span>
      </span>
    );
  }
  if (variant === "todo") {
    return (
      <div className="fm-dashboard-skeleton todo" aria-hidden="true">
        <span className="fm-skeleton-circle" />
        <span className="fm-skeleton-copy"><span /><span /></span>
        <span className="fm-skeleton-pill" />
      </div>
    );
  }
  return (
    <div className="fm-dashboard-skeleton case" aria-hidden="true">
      <span className="fm-skeleton-card-top"><span /><span /></span>
      <span className="fm-skeleton-card-title"><span /><span /></span>
      <span className="fm-skeleton-card-meta" />
      <span className="fm-skeleton-card-foot" />
    </div>
  );
}

function DashboardSurface({
  userName,
  cases,
  sessions,
  documents,
  documentsLoading,
  loading,
  terminologyCount,
  terminologyLoading,
  sessionTaskStatus,
  onNavigate,
  onOpenCase,
  onOpenSession,
  onStartFlow,
}: {
  userName: string;
  cases: Case[];
  sessions: Session[];
  documents: CaseDocument[];
  documentsLoading: boolean;
  loading: boolean;
  terminologyCount: number;
  terminologyLoading: boolean;
  sessionTaskStatus: Record<string, SessionTaskStatus>;
  onNavigate: (view: ShellView) => void;
  onOpenCase: (caseId: string) => void;
  onOpenSession: (session: Session) => void;
  onStartFlow: (flow: QuickFlow) => void;
}) {
  const [dashboardDateLabel, setDashboardDateLabel] = useState("");
  useEffect(() => {
    setDashboardDateLabel(new Intl.DateTimeFormat("zh-CN", {
      year: "numeric",
      month: "long",
      day: "numeric",
      timeZone: DISPLAY_TIME_ZONE,
    }).format(new Date()));
  }, []);

  const activeSessions = sessions.filter((session) => session.isActive || sessionTaskStatus[session.id] === "processing");
  const caseIds = new Set(cases.map((item) => item.id));
  const filedDocuments = documents.filter((document) => caseIds.has(documentWorkspaceCaseId(document)));
  const unfiledDocuments = documents.filter((document) => !caseIds.has(documentWorkspaceCaseId(document)));
  const casesWithDocuments = new Set(filedDocuments.map(documentWorkspaceCaseId)).size;
  const deadlineCases = cases
    .map((item) => ({ item, days: daysUntil(item.deadlineAt) }))
    .filter((entry): entry is { item: Case; days: number } => typeof entry.days === "number")
    .sort((a, b) => a.days - b.days)
    .slice(0, 4);
  const hasTodos = activeSessions.length > 0 || deadlineCases.length > 0;
  const bannerTarget: ShellView = deadlineCases.length > 0 || activeSessions.length > 0 ? "cases" : unfiledDocuments.length > 0 ? "filecenter" : "cases";

  return (
    <main className="fm-page fm-dashboard">
      <div className="fm-dash-date">{dashboardDateLabel || "\u00A0"}</div>
      <div className="fm-dash-greet">欢迎回来，{userName || "FlowMind 用户"}</div>

      <button className={`fm-ai-banner${loading ? " loading" : ""}`} onClick={() => onNavigate(bannerTarget)} disabled={loading}>
        <span className="fm-pulse-dot" />
        <span className="fm-ai-banner-copy">
          <span className="fm-ai-banner-kicker">AI 主动提醒</span>
          {loading ? <DashboardSkeleton variant="banner" /> : <span>
            {deadlineCases[0]
              ? <>最近期限为 <b>{deadlineCases[0].item.title}</b>，剩余 <b>{deadlineCases[0].days} 天</b>。</>
              : activeSessions.length > 0
                ? <>当前有 <b>{activeSessions.length}</b> 个 AI 任务正在处理。</>
                : unfiledDocuments.length > 0
                  ? <>检测到 <b>{unfiledDocuments.length}</b> 份历史文件尚未归档到当前案件。</>
                  : <>当前有 <b>{cases.length}</b> 个案件可以继续处理。</>}
          </span>}
        </span>
        {!loading && <span className="fm-banner-action">{bannerTarget === "filecenter" ? "整理文件" : "查看案件"}</span>}
      </button>

      <section className="fm-section">
        <div className="fm-section-title">核心工作台</div>
        <div className="fm-flagship-grid">
          <article className="fm-flagship-card">
            <div className="fm-flagship-icon"><FileCheck2 size={19} /></div>
            <h2>OA 答复工作台</h2>
            <p>解析审查意见，比对对比文件，生成可编辑的意见陈述与权利要求修改稿。</p>
            <div className="fm-card-metrics">
              <span>{casesWithDocuments} 个案件已关联文件</span>
              <span>{activeSessions.length} 个任务处理中</span>
            </div>
            <button className="fm-primary-btn" onClick={() => onStartFlow("oa")}>开始处理 OA</button>
          </article>
          <article className="fm-flagship-card">
            <div className="fm-flagship-icon"><Languages size={19} /></div>
            <h2>专利翻译工作台</h2>
            <p>上传说明书、权利要求或往来文件，生成分段对照译文并保留术语和修改历史。</p>
            <div className="fm-card-metrics">
              <span>{documentsLoading ? "文件同步中" : `${documents.length} 份文件可访问`}</span>
              <span>{terminologyLoading ? "术语库同步中" : `${terminologyCount} 条术语已加载`}</span>
            </div>
            <button className="fm-secondary-btn" onClick={() => onStartFlow("translation")}>上传或选择案件</button>
          </article>
        </div>
      </section>

      <section className="fm-section">
        <div className="fm-section-title-row">
          <div className="fm-section-title">待办和状态</div>
          <button className="fm-link-btn" onClick={() => onNavigate("cases")}>查看案件库</button>
        </div>
        <div className="fm-todo-list">
          {loading && Array.from({ length: 3 }, (_, index) => <DashboardSkeleton key={index} variant="todo" />)}
          {!loading && !hasTodos && <div className="fm-empty-line">暂无紧急期限或进行中的任务。</div>}
          {!loading && activeSessions.slice(0, 4).map((session) => (
            <button key={session.id} className="fm-todo-item" onClick={() => onOpenSession(session)}>
              <span className="fm-todo-check active"><Loader2 size={13} /></span>
              <span className="fm-todo-body">
                <span className="fm-todo-label">{session.title}</span>
                <span className="fm-todo-meta">AI 任务进行中 · {formatDateTime(session.updatedAt)}</span>
              </span>
              <span className="fm-badge normal">处理中</span>
            </button>
          ))}
          {!loading && deadlineCases.map(({ item, days }) => (
            <button key={item.id} className="fm-todo-item" onClick={() => onOpenCase(item.id)}>
              <span className="fm-todo-check" />
              <span className="fm-todo-body">
                <span className="fm-todo-label">{days < 0 ? "期限已过" : "处理案件期限"}</span>
                <span className="fm-todo-meta">{item.title} · {formatDate(item.deadlineAt)}</span>
              </span>
              <span className={`fm-badge ${days <= 7 ? "urgent" : "normal"}`}>{days < 0 ? "逾期" : `${days} 天`}</span>
            </button>
          ))}
        </div>
      </section>

      <section className="fm-section">
        <div className="fm-section-title-row">
          <div className="fm-section-title">最近案件</div>
          <button className="fm-link-btn" onClick={() => onNavigate("cases")}>查看全部</button>
        </div>
        <div className="fm-case-grid">
          {!loading && recentCases(cases).map((item) => (
            <CaseCard key={item.id} item={item} onOpen={() => onOpenCase(item.id)} />
          ))}
          {loading && Array.from({ length: 3 }, (_, index) => <DashboardSkeleton key={index} variant="case" />)}
          {!loading && cases.length === 0 && <div className="fm-empty-line">还没有案件，先新建一个工作区。</div>}
        </div>
      </section>
    </main>
  );
}

function CaseCard({ item, onOpen }: { item: Case; onOpen: () => void }) {
  const tone = caseTone(item);
  const days = daysUntil(item.deadlineAt);
  return (
    <button className="fm-case-card" onClick={onOpen}>
      <span className="fm-card-top">
        <span className="fm-case-number">{item.patentNo || "案号待提取"}</span>
        <span className={`fm-status-pill ${tone}`}>{caseWorkflowLabel(item)}</span>
      </span>
      <span className="fm-case-title">{item.title}</span>
      <span className="fm-case-meta">更新于 {formatDateTime(item.updatedAt)}</span>
      <span className="fm-case-cluster-meta">
        <span><FolderOpen size={12} /> {item.documentCount ?? 0} 份文件</span>
        <span><PackageOpen size={12} /> {item.artifactCount ?? 0} 份产物</span>
      </span>
      <span className="fm-card-foot">
        {typeof days === "number" ? `期限：${days < 0 ? "已过期" : `${days} 天后`}` : "暂未设置期限"}
      </span>
    </button>
  );
}

function CaseLibrarySurface({
  cases,
  onOpenCase,
  onCreateCase,
}: {
  cases: Case[];
  onOpenCase: (caseId: string) => void;
  onCreateCase: () => void;
}) {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("全部");
  const filters = ["全部", "待起草答复", "翻译审核中", "进行中", "草稿", "已授权", "已结案", "已归档"];
  const visible = cases.filter((item) => {
    const matchesQuery = !query.trim() || `${item.title} ${item.patentNo || ""} ${item.applicant || ""} ${item.status || ""} ${item.workflowStatus || ""}`.toLowerCase().includes(query.trim().toLowerCase());
    const label = caseWorkflowLabel(item);
    const matchesFilter = filter === "全部" || label === filter;
    return matchesQuery && matchesFilter;
  });

  return (
    <main className="fm-page">
      <div className="fm-page-head">
        <div>
          <h1>案件库</h1>
          <p>每个案件是一组关联文件、会话与产物组成的工作簇，共 {cases.length} 个案件。</p>
        </div>
        <button className="fm-primary-btn" onClick={onCreateCase}><Plus size={15} /> 新建案件</button>
      </div>
      <div className="fm-toolbar" role="search" aria-label="案件搜索与筛选">
        <label className="fm-search">
          <Search size={15} />
          <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="搜索案号 / 标题 / 状态" />
        </label>
        <div className="fm-toolbar-controls">
          <div className="fm-sort-summary" aria-label="当前排序：最近更新">
            <ArrowDownUp size={14} />
            <span>排序</span>
            <strong>最近更新</strong>
          </div>
          <span className="fm-toolbar-divider" aria-hidden="true" />
          <div className="fm-filter-row" aria-label="案件状态">
            {filters.map((item) => (
              <button key={item} className={`fm-filter-chip${filter === item ? " active" : ""}`} onClick={() => setFilter(item)}>{item}</button>
            ))}
          </div>
          <span className="fm-filter-result">{visible.length} 个案件</span>
        </div>
      </div>
      <div className="fm-case-grid">
        {visible.map((item) => <CaseCard key={item.id} item={item} onOpen={() => onOpenCase(item.id)} />)}
        {visible.length === 0 && <div className="fm-empty-line">没有找到匹配的案件。</div>}
      </div>
    </main>
  );
}

type CatalogReviewPayload = {
  category?: string;
  summary?: string;
  notes?: string;
  caseFields?: Record<string, string>;
};

type BatchImportProgress = {
  index: number;
  filename: string;
  status: "queued" | "uploading" | "password_required" | "cataloging" | "completed" | "failed";
  documentId?: string;
  documentIds?: string[];
  message?: string;
};

type BatchImportDestination =
  | { mode: "auto" }
  | { mode: "case"; caseId: string };

type ArchiveImportResponse = {
  status: "password_required" | "completed";
  importId: string;
  error?: string;
  imported?: number;
  skipped?: number;
  failed?: number;
  entries?: Array<{ filename: string; sizeBytes: number; encrypted: boolean; supported: boolean }>;
  results?: Array<{ filename: string; status: "imported" | "skipped" | "failed"; documentId?: string; deduplicated?: boolean; message?: string }>;
};

async function readFileAsBase64(file: File): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || "").split(",")[1] || "");
    reader.onerror = () => reject(reader.error || new Error("文件读取失败"));
    reader.readAsDataURL(file);
  });
}

function FileCenterSurface({
  cases,
  documents,
  loading,
  onOpenCase,
  onLinkDocument,
  onBatchImport,
  onArchiveImport,
  onArchiveUnlock,
  onArchiveCancel,
  onPreviewDocument,
  onDeepParse,
  onRetryCatalog,
  onReviewCatalog,
}: {
  cases: Case[];
  documents: CaseDocument[];
  loading: boolean;
  onOpenCase: (caseId: string) => void;
  onLinkDocument: (documentId: string, caseId: string) => Promise<boolean>;
  onBatchImport: (caseId: string, files: File[], onProgress: (progress: BatchImportProgress) => void, autoArchive?: boolean) => Promise<{ succeeded: number; failed: number }>;
  onArchiveImport: (caseId: string, file: File, autoArchive?: boolean) => Promise<ArchiveImportResponse>;
  onArchiveUnlock: (importId: string, password: string) => Promise<ArchiveImportResponse>;
  onArchiveCancel: (importId: string) => Promise<void>;
  onPreviewDocument: (document: CaseDocument) => void;
  onDeepParse: (documentId: string) => Promise<boolean>;
  onRetryCatalog: (documentId: string) => Promise<boolean>;
  onReviewCatalog: (documentId: string, payload: CatalogReviewPayload) => Promise<boolean>;
}) {
  const [visibleDocumentCount, setVisibleDocumentCount] = useState(50);
  const [query, setQuery] = useState("");
  const [scope, setScope] = useState<"all" | "linked" | "unfiled">("all");
  const [linkingDocumentId, setLinkingDocumentId] = useState<string | null>(null);
  const [actionDocumentId, setActionDocumentId] = useState<string | null>(null);
  const [linkError, setLinkError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [reviewingDocument, setReviewingDocument] = useState<CaseDocument | null>(null);
  const [reviewSaving, setReviewSaving] = useState(false);
  const [pendingImportFiles, setPendingImportFiles] = useState<File[]>([]);
  const [importDestinationMode, setImportDestinationMode] = useState<"auto" | "case">("auto");
  const [selectedImportCaseId, setSelectedImportCaseId] = useState("");
  const [importing, setImporting] = useState(false);
  const [importMessage, setImportMessage] = useState("");
  const [importRows, setImportRows] = useState<BatchImportProgress[]>([]);
  const [pendingArchive, setPendingArchive] = useState<{ importId: string; filename: string; index: number; entries: ArchiveImportResponse["entries"] } | null>(null);
  const [archivePassword, setArchivePassword] = useState("");
  const [archivePasswordError, setArchivePasswordError] = useState("");
  const [archivePasswordBusy, setArchivePasswordBusy] = useState(false);
  const archivePasswordResolverRef = useRef<((result: ArchiveImportResponse | null) => void) | null>(null);
  const importInputRef = useRef<HTMLInputElement>(null);
  const caseById = new Map(cases.map((item) => [item.id, item]));
  const findLinkedCase = (document: CaseDocument) =>
    caseById.get(documentWorkspaceCaseId(document)) ||
    (document.linkedCaseIds || []).map(caseId => caseById.get(caseId)).find((item): item is Case => Boolean(item));
  const linkedDocumentCount = documents.filter(document => Boolean(findLinkedCase(document))).length;
  const normalizedQuery = query.trim().toLowerCase();
  const visibleDocuments = documents.filter(document => {
    const linkedCase = findLinkedCase(document);
    if (scope === "linked" && !linkedCase) return false;
    if (scope === "unfiled" && linkedCase) return false;
    if (!normalizedQuery) return true;
    const searchable = [
      document.filename,
      document.extractedMeta?.category,
      document.extractedMeta?.summary,
      document.extractedMeta?.keyContent?.join(" "),
      linkedCase?.title,
      linkedCase?.patentNo,
    ].filter(Boolean).join(" ").toLowerCase();
    return searchable.includes(normalizedQuery);
  });

  useEffect(() => {
    if (selectedImportCaseId && !cases.some(item => item.id === selectedImportCaseId)) setSelectedImportCaseId("");
  }, [cases, selectedImportCaseId]);

  useEffect(() => setVisibleDocumentCount(50), [query, scope]);

  useEffect(() => {
    const byId = new Map(documents.map(document => [document.id, document]));
    setImportRows(current => {
      let changed = false;
      const next = current.map(row => {
        const documentIds = row.documentIds || (row.documentId ? [row.documentId] : []);
        if (documentIds.length === 0 || row.status === "failed") return row;
        const tracked = documentIds.map(id => byId.get(id)).filter((item): item is CaseDocument => Boolean(item));
        if (tracked.length === 0) return row;
        const failedCount = tracked.filter(document => document.catalogStatus === "failed").length;
        const completedCount = tracked.filter(document =>
          document.catalogStatus === "completed" &&
          !["pending", "processing"].includes(document.autoArchiveStatus || "")
        ).length;
        const allFinished = tracked.length === documentIds.length && completedCount + failedCount === documentIds.length;
        const status: BatchImportProgress["status"] = allFinished
          ? (completedCount > 0 ? "completed" : "failed")
          : "cataloging";
        const message = allFinished
          ? `已完成 ${completedCount}/${documentIds.length} 份文件${failedCount ? `，${failedCount} 份失败` : ""}`
          : `后台处理中 ${completedCount + failedCount}/${documentIds.length}`;
        if (status === row.status && message === row.message) return row;
        changed = true;
        return { ...row, status, message };
      });
      return changed ? next : current;
    });
  }, [documents]);

  useEffect(() => {
    if (importing || importRows.length === 0 || importRows.some(row => !["completed", "failed"].includes(row.status))) return;
    const timer = window.setTimeout(() => {
      setImportRows([]);
      setImportMessage("");
    }, 6_000);
    return () => window.clearTimeout(timer);
  }, [importRows, importing]);

  async function linkDocument(documentId: string, caseId: string) {
    if (!caseId) return;
    setLinkingDocumentId(documentId);
    setLinkError(null);
    const linked = await onLinkDocument(documentId, caseId);
    if (!linked) setLinkError("文件归档失败，请稍后重试。");
    setLinkingDocumentId(null);
  }

  async function runDocumentAction(documentId: string, action: () => Promise<boolean>, errorMessage: string) {
    setActionDocumentId(documentId);
    setActionError(null);
    const ok = await action();
    if (!ok) setActionError(errorMessage);
    setActionDocumentId(null);
  }

  async function importFiles(files: File[], destination: BatchImportDestination) {
    if (files.length === 0) return;
    const autoArchive = destination.mode === "auto";
    const importCaseId = destination.mode === "case"
      ? destination.caseId
      : `temp_import_${crypto.randomUUID().replaceAll("-", "")}`;
    setImporting(true);
    setImportRows(files.map((file, index) => ({ index, filename: file.name, status: "queued" })));
    setImportMessage(`正在导入 ${files.length} 份文件并建立轻量目录...`);
    let succeeded = 0;
    let failed = 0;
    try {
      const indexedFiles = files.map((file, index) => ({ file, index }));
      const regularFiles = indexedFiles.filter(({ file }) => {
        const lowerName = file.name.toLowerCase();
        return !lowerName.endsWith(".zip") && !lowerName.endsWith(".rar");
      });
      if (regularFiles.length > 0) {
        const result = await onBatchImport(importCaseId, regularFiles.map(({ file }) => file), progress => {
          const originalIndex = regularFiles[progress.index]?.index;
          if (originalIndex === undefined) return;
          setImportRows(current => current.map(row => row.index === originalIndex ? { ...progress, index: originalIndex } : row));
        }, autoArchive);
        succeeded += result.succeeded;
        failed += result.failed;
      }

      const archives = indexedFiles.filter(({ file }) => {
        const lowerName = file.name.toLowerCase();
        return lowerName.endsWith(".zip") || lowerName.endsWith(".rar");
      });
      for (const { file, index } of archives) {
        if (file.size > 30 * 1024 * 1024) {
          failed += 1;
          setImportRows(current => current.map(row => row.index === index ? { ...row, status: "failed", message: "压缩包超过 30MB 上传上限" } : row));
          continue;
        }
        setImportRows(current => current.map(row => row.index === index ? { ...row, status: "uploading" } : row));
        try {
          const response = await onArchiveImport(importCaseId, file, autoArchive);
          if (response.status === "password_required") {
            setImportRows(current => current.map(row => row.index === index ? { ...row, status: "password_required", message: "压缩包需要密码" } : row));
            setArchivePassword("");
            setArchivePasswordError(response.error || "");
            setPendingArchive({ importId: response.importId, filename: file.name, index, entries: response.entries });
            const unlocked = await new Promise<ArchiveImportResponse | null>(resolve => { archivePasswordResolverRef.current = resolve; });
            if (unlocked) {
              succeeded += unlocked.imported || 0;
              failed += unlocked.failed || 0;
            } else {
              failed += 1;
            }
          } else {
            const imported = response.imported || 0;
            const archiveFailed = response.failed || 0;
            succeeded += imported;
            failed += archiveFailed;
            setImportRows(current => current.map(row => row.index === index ? {
              ...row,
              status: imported > 0 ? "cataloging" : "failed",
              documentIds: (response.results || []).flatMap(item => item.status === "imported" && item.documentId ? [item.documentId] : []),
              message: imported > 0
                ? `已解压并导入 ${imported} 份文件${archiveFailed ? `，${archiveFailed} 份失败` : ""}，轻量目录继续后台提取`
                : "压缩包内没有成功导入的文件",
            } : row));
          }
        } catch (error: any) {
          failed += 1;
          setImportRows(current => current.map(row => row.index === index ? { ...row, status: "failed", message: error?.message || "压缩包导入失败" } : row));
        }
      }
      setImportMessage(`已接收 ${succeeded} 份${failed ? `，${failed} 份处理失败` : ""}；轻量抽取会在后台持续更新。`);
    } finally {
      setImporting(false);
    }
  }

  function confirmImportDestination() {
    if (pendingImportFiles.length === 0) return;
    if (importDestinationMode === "case" && !selectedImportCaseId) return;
    const files = pendingImportFiles;
    setPendingImportFiles([]);
    void importFiles(files, importDestinationMode === "auto"
      ? { mode: "auto" }
      : { mode: "case", caseId: selectedImportCaseId });
  }

  function closeArchivePasswordDialog(result: ArchiveImportResponse | null) {
    setPendingArchive(null);
    setArchivePassword("");
    setArchivePasswordError("");
    archivePasswordResolverRef.current?.(result);
    archivePasswordResolverRef.current = null;
  }

  async function unlockPendingArchive() {
    if (!pendingArchive || !archivePassword || archivePasswordBusy) return;
    setArchivePasswordBusy(true);
    setArchivePasswordError("");
    try {
      const response = await onArchiveUnlock(pendingArchive.importId, archivePassword);
      if (response.status === "password_required") {
        setArchivePasswordError(response.error || "密码不正确，请重新输入");
        return;
      }
      const imported = response.imported || 0;
      const archiveFailed = response.failed || 0;
      setImportRows(current => current.map(row => row.index === pendingArchive.index ? {
        ...row,
        status: imported > 0 ? "cataloging" : "failed",
        documentIds: (response.results || []).flatMap(item => item.status === "imported" && item.documentId ? [item.documentId] : []),
        message: imported > 0
          ? `密码校验成功，已导入 ${imported} 份文件${archiveFailed ? `，${archiveFailed} 份失败` : ""}，轻量目录继续后台提取`
          : "压缩包内没有成功导入的文件",
      } : row));
      closeArchivePasswordDialog(response);
    } catch (error: any) {
      setArchivePasswordError(error?.message || "解压失败，请检查密码或压缩包");
    } finally {
      setArchivePasswordBusy(false);
    }
  }

  async function cancelPendingArchive() {
    if (!pendingArchive || archivePasswordBusy) return;
    setArchivePasswordBusy(true);
    try {
      await onArchiveCancel(pendingArchive.importId);
      setImportRows(current => current.map(row => row.index === pendingArchive.index ? { ...row, status: "failed", message: "已取消并清除上传的压缩包" } : row));
      closeArchivePasswordDialog(null);
    } catch (error: any) {
      setArchivePasswordError(error?.message || "临时压缩包清理失败，请稍后重试");
    } finally {
      setArchivePasswordBusy(false);
    }
  }

  function renderDocumentRow(document: CaseDocument, linkedCase?: Case) {
    const needsReview = document.extractedMeta?.needsReview === true;
    const catalogLabel = document.catalogStatus === "failed"
      ? "目录提取失败"
      : needsReview ? "待人工核对"
        : document.catalogStatus === "completed" ? "目录已提取" : "目录提取中";
    const catalogClass = document.catalogStatus === "failed" ? "failed" : needsReview ? "warning" : document.catalogStatus || "pending";
    const deepLabel = document.parseStatus === "completed" && document.ragStatus === "indexed"
      ? "全文与索引已就绪"
      : document.parseStatus === "completed" && document.deepRequestedAt && document.ragStatus === "not_indexed"
        ? "全文已就绪，索引失败"
        : document.parseStatus === "completed"
          ? "全文已就绪"
          : document.parseStatus === "processing" ? "全文解析中"
            : document.parseStatus === "failed" ? "全文解析失败" : "轻量目录";
    const deepClass = document.deepRequestedAt && document.ragStatus === "not_indexed"
      ? "failed"
      : document.parseStatus === "completed" ? "completed" : document.parseStatus || "pending";
    const busy = actionDocumentId === document.id;
    const linkedCaseCount = (document.linkedCaseIds || []).filter(caseId => caseById.has(caseId)).length;
    return (
      <div className="fm-file-row" key={document.id}>
        <span className="fm-file-name">
          <FileText size={14} />
          <span className="fm-file-copy">
            <strong>{document.filename}</strong>
            <em>{formatDateTime(document.uploadedAt)}</em>
            {document.extractedMeta?.summary && <small>{document.extractedMeta.summary}</small>}
            {(document.catalogError || document.parseError) && <small className="fm-file-error">{document.catalogError || document.parseError}</small>}
            {document.processingProgress && document.processingProgress.percent < 100 && (
              <span className="fm-file-row-progress" aria-label={`${document.processingProgress.label} ${document.processingProgress.percent}%`}>
                <span><i style={{ width: `${document.processingProgress.percent}%` }} /></span>
                <em>{document.processingProgress.label}{document.processingProgress.total ? ` · ${document.processingProgress.current || 0}/${document.processingProgress.total}` : ` · ${document.processingProgress.percent}%`}</em>
              </span>
            )}
          </span>
        </span>
        <span className="fm-file-tags">
          <span className={`fm-file-case-tag${linkedCase ? " linked" : " unfiled"}`}>
            {linkedCaseCount > 1 ? `已关联 ${linkedCaseCount} 个案件` : linkedCase ? `所属案件 · ${linkedCase.title}` : "待归档"}
          </span>
          {document.autoArchiveStatus && (
            <span className={`fm-parse-tag ${["pending", "processing"].includes(document.autoArchiveStatus) ? "processing" : document.autoArchiveStatus === "linked" ? "completed" : "warning"}`} title={document.autoArchiveReason}>
              {document.autoArchiveStatus === "pending" || document.autoArchiveStatus === "processing" ? "AI 归档中" : document.autoArchiveStatus === "linked" ? "AI 已归档" : "待人工归档"}
            </span>
          )}
          <span className="fm-doc-tag">{document.extractedMeta?.category || docTypeLabel(document.type)}</span>
          <span className={`fm-parse-tag ${catalogClass}`}>{catalogLabel}</span>
          <span className={`fm-parse-tag ${deepClass}`}>{deepLabel}</span>
        </span>
        <span className="fm-file-actions">
          <button onClick={() => onPreviewDocument(document)}>预览</button>
          {document.catalogStatus === "failed" && (
            <button disabled={busy} onClick={() => void runDocumentAction(document.id, () => onRetryCatalog(document.id), "目录重试失败，请稍后再试。")}>重试目录</button>
          )}
          {document.catalogStatus === "completed" && (
            <button disabled={busy} onClick={() => void runDocumentAction(document.id, () => onRetryCatalog(document.id), "信息重新提取失败，请稍后再试。")}>重新提取信息</button>
          )}
          {needsReview && <button onClick={() => setReviewingDocument(document)}>核对信息</button>}
          {document.catalogStatus === "completed" && document.parseStatus !== "processing" && (document.parseStatus !== "completed" || document.ragStatus !== "indexed") && (
            <button disabled={busy} onClick={() => void runDocumentAction(document.id, () => onDeepParse(document.id), "深度解析未能启动，请稍后再试。")}>{document.parseStatus === "completed" && document.ragStatus === "not_indexed" ? "重试索引" : document.parseStatus === "failed" ? "重试全文" : "补充深度解析"}</button>
          )}
          {linkedCase ? (
            <button title={`打开案件：${linkedCase.title}`} onClick={() => onOpenCase(linkedCase.id)}>打开所属案件</button>
          ) : (
            <select
              aria-label={`将 ${document.filename} 归档到案件`}
              defaultValue=""
              disabled={linkingDocumentId === document.id || cases.length === 0}
              onChange={(event) => void linkDocument(document.id, event.target.value)}
            >
              <option value="" disabled>{linkingDocumentId === document.id ? "归档中..." : "归档到案件"}</option>
              {cases.map((item) => <option key={item.id} value={item.id}>{item.title}</option>)}
            </select>
          )}
        </span>
      </div>
    );
  }

  return (
    <>
      <main className="fm-page">
        <div className="fm-page-head">
          <div>
            <h1>文件中心</h1>
            <p>这里收录全部文件，包括已关联案件和待归档文件；轻量目录负责检索，任务需要时再按需读取全文。</p>
          </div>
          <div className="fm-file-import-actions">
            <input
              ref={importInputRef}
              type="file"
              multiple
              hidden
              accept=".pdf,.doc,.docx,.txt,.md,.csv,.xml,.zip,.rar,image/*"
              onChange={event => {
                const files = Array.from(event.currentTarget.files || []);
                event.currentTarget.value = "";
                if (files.length > 0) {
                  setPendingImportFiles(files);
                  setImportDestinationMode("auto");
                  setSelectedImportCaseId("");
                }
              }}
            />
            <button className="fm-primary-btn" disabled={importing} onClick={() => importInputRef.current?.click()}>
              {importing ? <Loader2 size={15} className="spin" /> : <Upload size={15} />} 批量导入
            </button>
            <span className="fm-page-count">{loading ? "同步中" : `${documents.length} 个文件`}</span>
          </div>
        </div>
        {importMessage && <div className="fm-rbac-note">{importMessage}</div>}
        {importRows.length > 0 && (
          <div className="fm-import-progress-list">
            {importRows.map(row => (
              <div key={`${row.index}-${row.filename}`} className={`fm-import-progress-row ${row.status}`}>
                <strong>{row.filename}</strong>
                <span>{row.message || (row.status === "queued" ? "排队中" : row.status === "uploading" ? "正在上传并校验" : row.status === "password_required" ? "等待输入解压密码" : row.status === "cataloging" ? "正在轻量识别前 3 页及末页" : row.status === "completed" ? "轻量目录已归档" : "处理失败")}</span>
              </div>
            ))}
          </div>
        )}
        <div className="fm-rbac-note">文件正文不会无差别注入 Agent；模型先读取案件目录，必要时再按文件 ID 触发全文读取。</div>
        {actionError && <div className="fm-inline-error">{actionError}</div>}
        <div className="fm-toolbar fm-file-center-toolbar">
          <label className="fm-search">
            <Search size={15} />
            <input value={query} onChange={event => setQuery(event.target.value)} placeholder="搜索文件名 / 类别 / 摘要 / 所属案件" />
          </label>
          <div className="fm-filter-row" aria-label="文件范围">
            <button className={`fm-filter-chip${scope === "all" ? " active" : ""}`} onClick={() => setScope("all")}>全部 {documents.length}</button>
            <button className={`fm-filter-chip${scope === "linked" ? " active" : ""}`} onClick={() => setScope("linked")}>已关联 {linkedDocumentCount}</button>
            <button className={`fm-filter-chip${scope === "unfiled" ? " active" : ""}`} onClick={() => setScope("unfiled")}>待归档 {documents.length - linkedDocumentCount}</button>
          </div>
        </div>
        <div className="fm-file-groups">
          {loading && <div className="fm-empty-line">正在同步文件目录...</div>}
          {!loading && visibleDocuments.length > 0 && (
            <section className="fm-file-group fm-file-repository">
              <div className="fm-file-group-head">
                <span className="fm-file-group-label">
                  <span className="fm-file-group-name">全量文件目录</span>
                  <span className="fm-file-group-count">当前显示 {Math.min(visibleDocumentCount, visibleDocuments.length)} / {visibleDocuments.length} 份</span>
                </span>
              </div>
              {linkError && <div className="fm-inline-error">{linkError}</div>}
              {visibleDocuments.slice(0, visibleDocumentCount).map(document => renderDocumentRow(
                document,
                findLinkedCase(document),
              ))}
              {visibleDocumentCount < visibleDocuments.length && (
                <button className="fm-load-more" onClick={() => setVisibleDocumentCount(count => count + 50)}>显示更多</button>
              )}
            </section>
          )}
          {!loading && documents.length > 0 && visibleDocuments.length === 0 && <div className="fm-empty-line">没有匹配当前筛选条件的文件。</div>}
          {!loading && documents.length === 0 && <div className="fm-empty-line">暂无文件。进入案件工作区后可上传 PDF、Word 或文本文件。</div>}
        </div>
      </main>
      {pendingImportFiles.length > 0 && (
        <div className="fm-review-backdrop" role="presentation" onMouseDown={event => { if (event.target === event.currentTarget) setPendingImportFiles([]); }}>
          <section className="fm-import-destination-dialog" role="dialog" aria-modal="true" aria-labelledby="fm-import-destination-title">
            <header>
              <div>
                <span className="fm-dialog-kicker">批量导入 · {pendingImportFiles.length} 份文件</span>
                <h2 id="fm-import-destination-title">这些文件要归档到哪里？</h2>
                <p>文件会先建立轻量目录，全文解析仍按需进行。</p>
              </div>
              <button type="button" className="fm-dialog-close" onClick={() => setPendingImportFiles([])} aria-label="关闭"><X size={17} /></button>
            </header>
            <div className="fm-import-file-summary">
              <FileText size={18} />
              <span>{pendingImportFiles.slice(0, 2).map(file => file.name).join("、")}{pendingImportFiles.length > 2 ? ` 等 ${pendingImportFiles.length} 份` : ""}</span>
              <em>{formatFileSize(pendingImportFiles.reduce((total, file) => total + file.size, 0))}</em>
            </div>
            <div className="fm-import-destination-options">
              <button type="button" className={`fm-import-destination-card${importDestinationMode === "auto" ? " selected" : ""}`} onClick={() => setImportDestinationMode("auto")}>
                <span className="fm-import-destination-icon ai"><Sparkles size={19} /></span>
                <span><strong>AI 自动归档</strong><small>根据轻量目录匹配已有案件；证据不足时保留为待归档。</small></span>
                <span className="fm-import-choice-mark">{importDestinationMode === "auto" ? <Check size={14} /> : null}</span>
              </button>
              <button type="button" className={`fm-import-destination-card${importDestinationMode === "case" ? " selected" : ""}`} onClick={() => setImportDestinationMode("case")}>
                <span className="fm-import-destination-icon"><FolderOpen size={19} /></span>
                <span><strong>指定案件</strong><small>把本次选择的全部文件归入同一个案件。</small></span>
                <span className="fm-import-choice-mark">{importDestinationMode === "case" ? <Check size={14} /> : null}</span>
              </button>
            </div>
            {importDestinationMode === "case" && (
              <label className="fm-import-case-field">
                <span>归档案件</span>
                <select autoFocus value={selectedImportCaseId} onChange={event => setSelectedImportCaseId(event.target.value)}>
                  <option value="">选择一个案件</option>
                  {cases.map(item => <option key={item.id} value={item.id}>{item.patentNo ? `${item.patentNo} · ` : ""}{item.title}</option>)}
                </select>
              </label>
            )}
            <footer>
              <button type="button" onClick={() => setPendingImportFiles([])}>取消</button>
              <button type="button" className="fm-primary-btn" disabled={importDestinationMode === "case" && !selectedImportCaseId} onClick={confirmImportDestination}>
                <Upload size={15} /> 开始导入
              </button>
            </footer>
          </section>
        </div>
      )}
      {reviewingDocument && (
        <DocumentCatalogReviewDialog
          document={reviewingDocument}
          saving={reviewSaving}
          onClose={() => setReviewingDocument(null)}
          onSubmit={async payload => {
            setReviewSaving(true);
            const ok = await onReviewCatalog(reviewingDocument.id, payload);
            setReviewSaving(false);
            if (ok) setReviewingDocument(null);
            return ok;
          }}
        />
      )}
      {pendingArchive && (
        <div className="fm-review-backdrop" role="presentation">
          <form className="fm-review-dialog fm-archive-password-dialog" onSubmit={event => { event.preventDefault(); void unlockPendingArchive(); }}>
            <header>
              <div><strong>输入压缩包密码</strong><span>{pendingArchive.filename}</span></div>
              <button type="button" onClick={() => void cancelPendingArchive()} disabled={archivePasswordBusy} aria-label="取消导入"><X size={16} /></button>
            </header>
            <p>文件已上传并确认需要密码。密码只用于本次解压，不会保存；取消后会立即删除服务器上的临时压缩包。</p>
            {pendingArchive.entries && pendingArchive.entries.length > 0 && <div className="fm-archive-entry-summary">检测到 {pendingArchive.entries.length} 个文件，其中 {pendingArchive.entries.filter(entry => entry.supported).length} 个可进入轻量目录。</div>}
            <label className="fm-archive-password-field"><span>解压密码</span><input autoFocus type="password" value={archivePassword} onChange={event => setArchivePassword(event.target.value)} autoComplete="off" /></label>
            {archivePasswordError && <div className="fm-inline-error">{archivePasswordError}</div>}
            <footer><button type="button" onClick={() => void cancelPendingArchive()} disabled={archivePasswordBusy}>取消并清除</button><button className="fm-primary-btn" type="submit" disabled={archivePasswordBusy || !archivePassword}>{archivePasswordBusy ? <Loader2 size={14} className="spin" /> : <PackageOpen size={14} />} 校验并导入</button></footer>
          </form>
        </div>
      )}
    </>
  );
}

function DocumentCatalogReviewDialog({
  document,
  saving,
  onClose,
  onSubmit,
}: {
  document: CaseDocument;
  saving: boolean;
  onClose: () => void;
  onSubmit: (payload: CatalogReviewPayload) => Promise<boolean>;
}) {
  const meta = document.extractedMeta;
  type CatalogCaseFieldName = keyof NonNullable<NonNullable<CaseDocument["extractedMeta"]>["caseFields"]>;
  const field = (name: CatalogCaseFieldName) => meta?.caseFields?.[name]?.value || "";
  const [category, setCategory] = useState(meta?.category || "");
  const [summary, setSummary] = useState(meta?.summary || "");
  const [notes, setNotes] = useState(meta?.notes || "");
  const [caseNumber, setCaseNumber] = useState(field("caseNumber"));
  const [caseTitle, setCaseTitle] = useState(field("caseTitle"));
  const [applicant, setApplicant] = useState(field("applicant"));
  const [inventor, setInventor] = useState(field("inventor"));
  const [patentAgency, setPatentAgency] = useState(field("patentAgency"));
  const [patentAgent, setPatentAgent] = useState(field("patentAgent"));
  const [filingDate, setFilingDate] = useState(field("filingDate"));
  const [oaIssueDate, setOaIssueDate] = useState(field("oaIssueDate"));
  const [replyDeadline, setReplyDeadline] = useState(field("replyDeadline"));
  const [examiner, setExaminer] = useState(field("examiner"));
  const [examinationRound, setExaminationRound] = useState(field("examinationRound"));
  const [error, setError] = useState("");

  return (
    <div className="fm-review-backdrop" role="presentation" onMouseDown={event => { if (event.target === event.currentTarget && !saving) onClose(); }}>
      <form className="fm-review-dialog" onSubmit={event => {
        event.preventDefault();
        setError("");
        void onSubmit({
          category,
          summary,
          notes,
          caseFields: { caseNumber, caseTitle, applicant, inventor, patentAgency, patentAgent, filingDate, oaIssueDate, replyDeadline, examiner, examinationRound },
        }).then(ok => { if (!ok) setError("保存失败，请检查后重试。"); });
      }}>
        <header><div><strong>人工核对文件信息</strong><span>{document.filename}</span></div><button type="button" onClick={onClose} disabled={saving}><X size={16} /></button></header>
        <p>只填写文件中能确认的字段；非专利文件可以只修正类别、摘要和备注，不必硬填案号。</p>
        <div className="fm-review-grid">
          <label><span>类别</span><input value={category} onChange={event => setCategory(event.target.value)} /></label>
          <label className="wide"><span>关键摘要</span><textarea value={summary} onChange={event => setSummary(event.target.value)} rows={3} /></label>
          <label><span>案号</span><input value={caseNumber} onChange={event => setCaseNumber(event.target.value)} /></label>
          <label><span>案件标题</span><input value={caseTitle} onChange={event => setCaseTitle(event.target.value)} /></label>
          <label><span>申请人</span><input value={applicant} onChange={event => setApplicant(event.target.value)} /></label>
          <label><span>发明人</span><input value={inventor} onChange={event => setInventor(event.target.value)} /></label>
          <label><span>专利代理机构</span><input value={patentAgency} onChange={event => setPatentAgency(event.target.value)} /></label>
          <label><span>专利代理人</span><input value={patentAgent} onChange={event => setPatentAgent(event.target.value)} /></label>
          <label><span>申请日</span><input type="date" value={filingDate} onChange={event => setFilingDate(event.target.value)} /></label>
          <label><span>OA 发文日</span><input type="date" value={oaIssueDate} onChange={event => setOaIssueDate(event.target.value)} /></label>
          <label><span>答复期限</span><input type="date" value={replyDeadline} onChange={event => setReplyDeadline(event.target.value)} /></label>
          <label><span>审查员</span><input value={examiner} onChange={event => setExaminer(event.target.value)} /></label>
          <label><span>审查轮次</span><input value={examinationRound} onChange={event => setExaminationRound(event.target.value)} /></label>
          <label className="wide"><span>备注</span><textarea value={notes} onChange={event => setNotes(event.target.value)} rows={2} /></label>
        </div>
        {meta?.additionalFields && meta.additionalFields.length > 0 && <div className="fm-review-extras">{meta.additionalFields.map(item => <span key={`${item.label}-${item.value}`}><b>{item.label}</b>{item.value}</span>)}</div>}
        {error && <div className="fm-inline-error">{error}</div>}
        <footer><button type="button" onClick={onClose} disabled={saving}>取消</button><button className="fm-primary-btn" type="submit" disabled={saving}>{saving ? <Loader2 size={14} className="spin" /> : <Check size={14} />} 确认并回填案件</button></footer>
      </form>
    </div>
  );
}

function GlobalAiEntry({
  mode,
  cases,
  documents,
  chatText,
  onModeChange,
  onClose,
  onLaunch,
  onPrepareCase,
  onCreateCase,
  onPromotedCase,
}: {
  mode: FlowLauncherMode | null;
  cases: Case[];
  documents: CaseDocument[];
  chatText: Parameters<typeof ChatColumn>[0]["text"];
  onModeChange: (mode: FlowLauncherMode) => void;
  onClose: () => void;
  onLaunch: (caseId: string, flow: QuickFlow) => void;
  onPrepareCase: (caseId: string) => void;
  onCreateCase: () => Promise<Case | null>;
  onPromotedCase: (caseId: string, sessionId: string) => void;
}) {
  const [creating, setCreating] = useState(false);
  const [messages, setMessages] = useState<ChatMsg[]>([]);
  const promotedCaseRef = useRef<string | null>(null);
  const globalAgent = useAgentStream();
  const flowCopy: Record<QuickFlow, { title: string; description: string; icon: ReactNode }> = {
    oa: { title: "起草 OA 答复", description: "解析案件文件，形成可编辑的意见陈述与权利要求修改稿。", icon: <FileCheck2 size={16} /> },
    translation: { title: "翻译专利文件", description: "进入案件后上传或选择文件，生成分段对照译文。", icon: <Languages size={16} /> },
    qa: { title: "案件问答", description: "进入案件工作区，围绕文件和历史继续提问。", icon: <MessageSquare size={16} /> },
  };

  useEffect(() => {
    const promoted = globalAgent.state.promotedCase;
    const sessionId = globalAgent.state.sessionId;
    if (!promoted || !sessionId || promotedCaseRef.current === promoted.id) return;
    promotedCaseRef.current = promoted.id;
    onPromotedCase(promoted.id, sessionId);
  }, [globalAgent.state.promotedCase, globalAgent.state.sessionId, onPromotedCase]);

  if (!mode) {
    return (
      <button className="fm-ai-fab" onClick={() => onModeChange("menu")} aria-label="打开 AI 助手" title="打开 AI 助手">
        <Sparkles size={20} />
      </button>
    );
  }

  const selectedFlow = mode === "menu" ? null : mode;
  const selectedTitle = selectedFlow ? flowCopy[selectedFlow].title : "AI 助手";
  const documentCountByCase = new Map<string, number>();
  for (const document of documents) {
    const caseId = documentWorkspaceCaseId(document);
    documentCountByCase.set(caseId, (documentCountByCase.get(caseId) ?? 0) + 1);
  }
  const selectableCases = selectedFlow === "qa"
    ? cases
    : cases.filter((item) => item.workbenchKinds?.includes(selectedFlow));
  return (
    <>
      <button className="fm-ai-fab active" onClick={onClose} aria-label="关闭 AI 助手" title="关闭 AI 助手">
        <X size={20} />
      </button>
      <aside className={`fm-ai-drawer${mode === "menu" ? " compact" : ""}`} aria-label="AI 助手">
        <div className="fm-ai-drawer-head">
          <div>
            <strong>{selectedTitle}</strong>
            <span>{selectedFlow ? "选择案件后进入工作台，不会自动发起任务" : "日常问答与附件阅读，正式交付请进入工作台"}</span>
          </div>
          <button onClick={onClose} aria-label="关闭"><X size={16} /></button>
        </div>

        {!selectedFlow ? (
          <div className="fm-global-chat-shell">
            <div className="fm-ai-workbench-entry">
              <span><Sparkles size={14} /> 日常问题可以直接问我</span>
              <button
                disabled={creating}
                onClick={() => {
                  setCreating(true);
                  void onCreateCase().finally(() => setCreating(false));
                }}
              >
                {creating ? "正在创建..." : "新建案件/事务"}
                <ArrowRight size={14} />
              </button>
            </div>
            <div className="fm-global-chat-body">
              <ChatColumn
                variant="compact"
                statusEvents={globalAgent.state.statusEvents}
                toolEvents={globalAgent.state.toolEvents}
                processingEvents={globalAgent.state.processingEvents}
                isStreaming={globalAgent.state.isStreaming}
                agentStatus={globalAgent.state.agentStatus}
                draft={globalAgent.state.draft}
                directReply={globalAgent.state.directReply}
                visibleReply={globalAgent.state.visibleReply}
                error={globalAgent.state.error}
                suggestions={[]}
                hasDraft={Boolean(globalAgent.state.canvasIntent || globalAgent.state.draft)}
                activeConvId={globalAgent.state.sessionId}
                activeCaseId={null}
                messages={messages}
                setMessages={setMessages}
                onSubmit={(query, transientCaseId) => {
                  void globalAgent.run(query, globalAgent.state.sessionId ?? undefined, transientCaseId);
                }}
                onAbort={globalAgent.abort}
                onToggleCanvas={() => {}}
                canvasDismissed={false}
                oaOptions={globalAgent.state.oaOptions}
                oaOptionsLoading={globalAgent.state.oaOptionsLoading}
                currentStage={globalAgent.state.currentStage}
                sessionLoading={false}
                terminologyPreflight={globalAgent.state.terminologyPreflight}
                onConfirmTerminology={globalAgent.confirmTerminology}
                taskStatus={globalAgent.state.taskStatus}
                onClearCanvasParagraphContext={() => {}}
                text={chatText}
              />
            </div>
          </div>
        ) : (
          <div className="fm-case-picker">
            <button
              className="fm-picker-new"
              disabled={creating}
              onClick={() => {
                setCreating(true);
                void onCreateCase().finally(() => {
                  setCreating(false);
                  onClose();
                });
              }}
            >
              <Plus size={16} />
              <span><strong>{creating ? "正在创建..." : "新建案件"}</strong><em>进入工作区后在右侧上传文件</em></span>
            </button>
            <div className="fm-picker-divider">
              {selectedFlow === "oa" ? "OA / 专利案件" : selectedFlow === "translation" ? "翻译案件" : "已有案件"}
              <span>{selectableCases.length}</span>
            </div>
            <div className="fm-picker-list">
              {selectableCases.map((item) => (
                <button
                  key={item.id}
                  onClick={() => {
                    const fileCount = documentCountByCase.get(item.id) ?? 0;
                    const requiresSource = selectedFlow === "oa" || selectedFlow === "translation";
                    if (requiresSource && fileCount === 0) {
                      onPrepareCase(item.id);
                      return;
                    }
                    onLaunch(item.id, selectedFlow);
                  }}
                >
                  <span>
                    <strong>{item.title}</strong>
                    <em>
                      {(documentCountByCase.get(item.id) ?? 0) > 0
                        ? `${documentCountByCase.get(item.id)} 份文件`
                        : selectedFlow === "oa" || selectedFlow === "translation" ? "暂无文件 · 进入上传" : item.patentNo || item.id}
                    </em>
                  </span>
                  <span className={`fm-status-pill ${caseTone(item)}`}>{caseWorkflowLabel(item)}</span>
                </button>
              ))}
              {selectableCases.length === 0 && (
                <div className="fm-empty-left">
                  {selectedFlow === "oa"
                    ? "暂无已归类的 OA / 专利案件，请新建案件后上传相关文件。"
                    : selectedFlow === "translation"
                      ? "暂无已有翻译产物的案件，请新建案件开始翻译。"
                      : "暂无案件，请先新建案件。"}
                </div>
              )}
            </div>
            <button className="fm-picker-back" onClick={() => onModeChange("menu")}><ArrowLeft size={14} /> 返回工作流</button>
          </div>
        )}
      </aside>
    </>
  );
}

function CaseLeftPanel({
  activeTab,
  setActiveTab,
  activeCase,
  docs,
  sessions,
  workspaceDocuments,
  activeSessionId,
  sessionTaskStatus,
  onSelectSession,
  onViewDocument,
  onPreviewSource,
  onUpdateTimeline,
}: {
  activeTab: CaseLeftTab;
  setActiveTab: (tab: CaseLeftTab) => void;
  activeCase: Case | null;
  docs: CaseDocument[];
  sessions: Session[];
  workspaceDocuments: WorkspaceDocument[];
  activeSessionId: string | null;
  sessionTaskStatus: Record<string, SessionTaskStatus>;
  onSelectSession: (sessionId: string) => void;
  onViewDocument: (document: WorkspaceDocument) => void;
  onPreviewSource: (document: CaseDocument) => void;
  onUpdateTimeline: (patch: Record<string, string | null>) => Promise<boolean>;
}) {
  const tabs: Array<{ id: CaseLeftTab; label: string; icon: ReactNode }> = [
    { id: "info", label: "案件信息", icon: <FileCheck2 size={15} /> },
    { id: "files", label: "文件", icon: <FolderOpen size={15} /> },
    { id: "sessions", label: "会话", icon: <MessageSquare size={15} /> },
    { id: "artifacts", label: "产物", icon: <PackageOpen size={15} /> },
    { id: "timeline", label: "时间线", icon: <History size={15} /> },
    { id: "tasks", label: "任务", icon: <ClipboardList size={15} /> },
  ];

  // ── 无案件时：整个左栏变为引导面板，不渲染任何 Tab 内容 ──
  if (!activeCase) {
    return (
      <aside className="fm-case-left">
        <div className="fm-left-no-case">
          <div className="fm-left-no-case-icon">
            <FolderOpen size={28} />
          </div>
          <p className="fm-left-no-case-title">轻量会话模式</p>
          <p className="fm-left-no-case-desc">
            当前会话独立于案件之外运行。如需文件管理、任务追踪和时间线等完整功能，请前往案件库选择或新建案件。
          </p>
          {sessions.length > 0 && (
            <div className="fm-left-no-case-sessions">
              <p className="fm-left-no-case-sessions-label">当前轻量会话</p>
              {sessions.map((session) => {
                const status = sessionTaskStatus[session.id] ?? (session.isActive ? "processing" : undefined);
                return (
                  <button key={session.id} className={`fm-left-session${session.id === activeSessionId ? " active" : ""}`} onClick={() => {
                    if (session.id !== activeSessionId) onSelectSession(session.id);
                  }}>
                    {status === "processing" ? <Loader2 size={13} className="history-status-spinner" /> : <MessageSquare size={13} />}
                    <span>{session.title}</span>
                    {sessionTaskLabel(status) && <small className={`history-task-label ${status}`}>{sessionTaskLabel(status)}</small>}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </aside>
    );
  }

  const metadataDocuments = docs.filter(document => Boolean(document.extractedMeta));
  const isPristineWorkspace = docs.length === 0 && sessions.length === 0 && workspaceDocuments.length === 0;
  const hasPatentMetadata = metadataDocuments.some(document =>
    Object.values(document.extractedMeta?.caseFields ?? {}).some(field => Boolean(field?.value?.trim()))
  );
  const showPatentFields = inferCaseType(activeCase) === "patent_oa" || hasPatentMetadata;

  // ── 有案件时：正常的 6-Tab 布局 ──
  return (
    <aside className="fm-case-left">
      <div className="fm-left-tabs">
        {tabs.map((tab) => (
          <button key={tab.id} className={`fm-left-tab${activeTab === tab.id ? " active" : ""}`} onClick={() => setActiveTab(tab.id)}>
            {tab.icon}
            <span>{tab.label}</span>
          </button>
        ))}
      </div>
      <div className="fm-left-content">
        {activeTab === "info" && (
          <div className="fm-info-stack">
            {isPristineWorkspace ? (
              <div className={metadataStyles.pristineNote}>
                <strong>这是一个空工作区</strong>
                <span>发起第一项任务或上传文件后，系统会按实际内容生成标题并补充文件信息。</span>
              </div>
            ) : (
              <>
                <InfoRow label="工作区标题" value={activeCase.title || "未命名工作区"} />
                <InfoRow label="状态" value={caseWorkflowLabel(activeCase)} />
                <InfoRow label="最近更新" value={formatDateTime(activeCase.updatedAt)} />
              </>
            )}

            {showPatentFields && (
              <section className={metadataStyles.patentSection} aria-label="专利案件字段">
                <div className={metadataStyles.sectionTitle}>专利案件字段</div>
                <InfoRow label="案号" value={activeCase.patentNo || "待从专利文件确认"} mono />
                <InfoRow label="申请人" value={activeCase.applicant || "待从专利文件确认"} />
                <InfoRow label="发明人" value={activeCase.inventor || "待从专利文件确认"} />
                <InfoRow label="专利代理机构" value={activeCase.patentAgency || "-"} />
                <InfoRow label="专利代理人" value={activeCase.patentAgent || "-"} />
                <InfoRow label="申请日" value={formatDate(activeCase.filingDate)} mono />
                <InfoRow label="OA 发文日" value={formatDate(activeCase.oaIssueDate)} mono />
                <InfoRow label="审查员" value={activeCase.examiner || "-"} />
                <InfoRow label="审查轮次" value={activeCase.examType || "-"} />
                <InfoRow label="答复期限" value={formatDate(activeCase.deadlineAt || activeCase.replyDeadline)} mono />
              </section>
            )}

            {metadataDocuments.length > 0 && (
              <section className={metadataStyles.documentSection} aria-label="文件提取信息">
                <div className={metadataStyles.sectionTitle}>文件提取信息</div>
                {metadataDocuments.map(document => {
                  const meta = document.extractedMeta!;
                  return (
                    <article className={metadataStyles.documentCard} key={document.id}>
                      <div className={metadataStyles.documentHeader}>
                        <strong title={document.filename}>{document.filename}</strong>
                        <span>{meta.category || meta.documentKind || "已识别文件"}</span>
                      </div>
                      {meta.summary && <p className={metadataStyles.summary}>{meta.summary}</p>}
                      {(meta.keyContent?.length ?? 0) > 0 && (
                        <ul className={metadataStyles.keyPoints}>
                          {meta.keyContent!.slice(0, 4).map((item, index) => <li key={`${document.id}-key-${index}`}>{item}</li>)}
                        </ul>
                      )}
                      {(meta.additionalFields?.length ?? 0) > 0 && (
                        <dl className={metadataStyles.additionalFields}>
                          {meta.additionalFields!.slice(0, 4).map((field, index) => (
                            <div key={`${document.id}-field-${index}`}>
                              <dt>{field.label}</dt>
                              <dd>{field.value}</dd>
                            </div>
                          ))}
                        </dl>
                      )}
                      {(meta.needsReview || meta.notes) && (
                        <div className={`${metadataStyles.reviewNote}${meta.needsReview ? ` ${metadataStyles.needsReview}` : ""}`}>
                          {meta.needsReview ? "待核对" : "说明"} · {meta.notes || "部分字段需要人工确认"}
                        </div>
                      )}
                    </article>
                  );
                })}
              </section>
            )}

            {metadataDocuments.length === 0 && activeCase.summary && (
              <div className={metadataStyles.caseSummary}>{activeCase.summary}</div>
            )}
          </div>
        )}
        {activeTab === "files" && (
          <div className="fm-info-stack fm-file-tree">
            {docs.map((doc) => {
              const status = documentTreeStatus(doc);
              return (
                <button className="fm-left-file" key={doc.id} onClick={() => onPreviewSource(doc)} title={`在画布区打开 ${doc.filename}`}>
                  <span className="fm-file-tree-icon"><FileText size={15} /></span>
                  <span className="fm-file-tree-copy">
                    <strong>{doc.filename}</strong>
                    <em>{status.detail}</em>
                  </span>
                  <span className={`fm-file-tree-status ${status.tone}`}>{status.label}</span>
                </button>
              );
            })}
            {docs.length === 0 && <div className="fm-empty-left">暂无文件，右侧 AI 输入框可拖拽上传。</div>}
          </div>
        )}
        {activeTab === "sessions" && (
          <div className="fm-info-stack">
            {sessions.map((session) => {
              const status = sessionTaskStatus[session.id] ?? (session.isActive ? "processing" : undefined);
              return (
                <button key={session.id} className={`fm-left-session${session.id === activeSessionId ? " active" : ""}`} onClick={() => {
                  if (session.id !== activeSessionId) onSelectSession(session.id);
                }}>
                    {status === "processing" ? <Loader2 size={13} className="history-status-spinner" /> : <MessageSquare size={13} />}
                    <span>{session.title}</span>
                    {sessionTaskLabel(status) && <small className={`history-task-label ${status}`}>{sessionTaskLabel(status)}</small>}
                </button>
              );
            })}
            {sessions.length === 0 && <div className="fm-empty-left">暂无对话历史。</div>}
          </div>
        )}
        {activeTab === "artifacts" && (
          <div className="fm-info-stack">
            {workspaceDocuments.map((document) => (
              <button key={document.key} className="fm-left-artifact" onClick={() => onViewDocument(document)}>
                <PackageOpen size={14} />
                <div className={metadataStyles.artifactCopy}>
                  <strong>{document.title}</strong>
                  {document.summary && <small>{document.summary}</small>}
                  <div className={metadataStyles.artifactMeta}>{[document.sessionTitle, document.createdAt ? formatDateTime(document.createdAt) : ""].filter(Boolean).join(" · ")}</div>
                </div>
                <em>打开</em>
              </button>
            ))}
            {workspaceDocuments.length === 0 && <div className="fm-empty-left">暂无生成产物，可在右侧发起任务。</div>}
          </div>
        )}
        {activeTab === "timeline" && (
          <div className="fm-timeline">
            {(TIMELINE_SCHEMA[inferCaseType(activeCase)] ?? []).map((item) => (
              <TimelineDateRow
                key={item.key}
                label={item.label}
                value={activeCase?.[item.key]}
                onSave={(value) => onUpdateTimeline({ [item.key]: value || null })}
              />
            ))}
            {(activeCase.timelineEvents ?? []).map(event => (
              <TimelineRow
                key={event.id}
                label={event.label}
                date={formatDateTime(event.date)}
                detail={event.detail}
                tone={event.tone}
              />
            ))}
            {(activeCase.timelineEvents ?? []).length === 0 && <div className="fm-empty-left">案件事件正在同步。</div>}
          </div>
        )}
        {activeTab === "tasks" && (
          <div className="fm-dynamic-tasks">
            {(activeCase.workflowTasks ?? []).map(task => (
              <div key={task.id} className={`fm-dynamic-task-row ${task.status}`}>
                <span className="fm-dynamic-task-icon">
                  {task.status === "done" ? <Check size={13} /> : task.status === "running" ? <Loader2 size={13} className="spin" /> : task.status === "attention" ? <Bell size={13} /> : <ClipboardList size={13} />}
                </span>
                <span className="fm-dynamic-task-copy">
                  <strong>{task.label}</strong>
                  {task.detail && <em>{task.detail}</em>}
                </span>
                {task.status === "running" && <span className="fm-dynamic-task-dot" />}
              </div>
            ))}
            {(activeCase.workflowTasks ?? []).length === 0 && <div className="fm-empty-left">暂无待处理事项。</div>}
          </div>
        )}
      </div>
    </aside>
  );
}

function InfoRow({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="fm-info-row">
      <span>{label}</span>
      <strong className={mono ? "mono" : undefined}>{value}</strong>
    </div>
  );
}

function TimelineRow({ date, label, detail, tone = "current" }: { date: string; label: string; detail?: string; tone?: "complete" | "current" | "upcoming" | "attention" }) {
  return (
    <div className={`fm-timeline-row ${tone}`}>
      <span />
      <div>
        <em>{date}</em>
        <strong>{label}</strong>
        {detail && <small>{detail}</small>}
      </div>
    </div>
  );
}

function TimelineDateRow({ label, value, onSave }: { label: string; value?: string; onSave: (value: string) => Promise<boolean> }) {
  const normalizedValue = value ? value.slice(0, 10) : "";
  const [date, setDate] = useState(normalizedValue);
  const [status, setStatus] = useState<"idle" | "saving" | "error">("idle");

  useEffect(() => setDate(normalizedValue), [normalizedValue]);

  const save = async () => {
    if (date === normalizedValue || status === "saving") return;
    setStatus("saving");
    const saved = await onSave(date);
    setStatus(saved ? "idle" : "error");
  };

  return (
    <div className={`fm-timeline-row fm-timeline-date${date ? " active" : ""}`}>
      <span />
      <div>
        <strong>{label}</strong>
        <div className="fm-timeline-date-control">
          <TimelineDatePicker label={label} value={date} onChange={(nextDate) => { setDate(nextDate); setStatus("idle"); }} />
          <button type="button" onClick={() => void save()} disabled={date === normalizedValue || status === "saving"} title="保存日期" aria-label="保存日期">
            {status === "saving" ? <Loader2 size={13} className="spin" /> : <Check size={13} />}
          </button>
        </div>
        {status === "error" && <em>保存失败，请重试</em>}
      </div>
    </div>
  );
}

function TaskRow({ label, done }: { label: string; done: boolean }) {
  return (
    <div className={`fm-task-row${done ? " done" : ""}`}>
      <span>{done ? <Check size={12} /> : null}</span>
      <strong>{label}</strong>
    </div>
  );
}

function SourceDocumentPreview({ document, onClose }: { document: CaseDocument; onClose: () => void }) {
  const [text, setText] = useState("");
  const [partial, setPartial] = useState(false);
  const [status, setStatus] = useState<"idle" | "loading" | "processing" | "error">("idle");
  const [reloadKey, setReloadKey] = useState(0);
  const extension = document.filename.split(".").pop()?.toLowerCase() || "";
  const isPdf = extension === "pdf";
  const isImage = ["png", "jpg", "jpeg", "webp", "gif"].includes(extension);
  const rawUrl = `/api/v1/documents/${encodeURIComponent(document.id)}/raw`;

  useEffect(() => {
    if (isImage) return;
    const controller = new AbortController();
    let pollTimer: ReturnType<typeof setTimeout> | undefined;
    let attempts = 0;
    setStatus("loading");
    setText("");
    setPartial(false);
    const loadPreview = async () => {
      try {
        const response = await fetch(`/api/v1/documents/${encodeURIComponent(document.id)}/text?parseMode=default`, {
          credentials: "include",
          signal: controller.signal,
        });
        const payload = await response.json().catch(() => null) as { text?: string; ready?: boolean; partial?: boolean } | null;
        if (response.status === 202 || payload?.ready === false) {
          attempts += 1;
          if (attempts >= 60) {
            setStatus("error");
            return;
          }
          setStatus("processing");
          pollTimer = setTimeout(() => { void loadPreview(); }, 2_000);
          return;
        }
        if (!response.ok) throw new Error("preview failed");
        const boundedPreview = boundDocumentPreview(payload?.text || "");
        setText(boundedPreview.text);
        setPartial(payload?.partial === true || boundedPreview.truncated);
        setStatus("idle");
      } catch (error: any) {
        if (error?.name !== "AbortError") setStatus("error");
      }
    };
    void loadPreview();
    return () => {
      controller.abort();
      if (pollTimer) clearTimeout(pollTimer);
    };
  }, [document.id, isImage, reloadKey]);

  const previewStatus = isImage
    ? "图片预览"
    : status === "loading"
      ? "读取预览"
      : status === "processing"
        ? "准备预览"
        : status === "error"
          ? "预览不可用"
          : "快速预览";

  return (
    <div className="fm-source-preview">
      <header className="fm-source-preview-head">
        <div>
          <FileText size={17} />
          <span>
            <strong>{document.filename}</strong>
            <em>{previewStatus}</em>
          </span>
        </div>
        <nav>
          {!isPdf && !isImage && (
            <button type="button" onClick={() => setReloadKey((value) => value + 1)} title="重新读取" aria-label="重新读取">
              <RotateCcw size={15} />
            </button>
          )}
          <a className="fm-source-preview-open" href={rawUrl} target="_blank" rel="noreferrer" title="打开原文件" aria-label="打开原文件">
            <Download size={15} />
            <span>打开原文件</span>
          </a>
          <button type="button" onClick={onClose} title="关闭预览" aria-label="关闭预览">
            <X size={16} />
          </button>
        </nav>
      </header>
      <div className="fm-source-preview-body">
        {isImage ? (
          <img src={rawUrl} alt={document.filename} />
        ) : status === "loading" ? (
          <div className="fm-source-preview-state"><Loader2 size={17} className="spin" /> 正在读取文件</div>
        ) : status === "processing" ? (
          <div className="fm-source-preview-state"><Loader2 size={17} className="spin" /> 正在建立轻量预览，完成后会自动显示。</div>
        ) : status === "error" ? (
          <div className="fm-source-preview-state error">文件预览失败，请重新读取或打开原文件。</div>
        ) : (
          <>
            {isPdf && (
              <div className="fm-source-preview-note">
                {partial
                  ? "快速预览仅展示部分已提取内容，避免反复加载整份 PDF。需要查看完整内容或核对版式时，请点击右上角“打开原文件”。"
                  : "快速预览使用已提取的文本内容，避免反复加载整份 PDF。需要核对原始版式时，请点击右上角“打开原文件”。"}
              </div>
            )}
            {!isPdf && partial && <div className="fm-source-preview-note">轻量预览：展示文件前 3 页及末页；真正用于生成任务时才会按需读取全文。</div>}
            <pre>{stripPageBreakMarkers(text) || "文件中暂无可预览文本。"}</pre>
          </>
        )}
      </div>
    </div>
  );
}

function CaseCanvasHome({
  activeCase,
  docs,
  sessions,
  workspaceDocuments,
  isLoading,
  onViewDocument,
  onPreviewSource,
}: {
  activeCase: Case | null;
  docs: CaseDocument[];
  sessions: Session[];
  workspaceDocuments: WorkspaceDocument[];
  isLoading: boolean;
  onViewDocument: (document: WorkspaceDocument) => void;
  onPreviewSource: (document: CaseDocument) => void;
}) {
  const tone = caseTone(activeCase);
  const deadlineDays = daysUntil(activeCase?.deadlineAt || activeCase?.replyDeadline);
  const workflowTasks = activeCase?.workflowTasks ?? [];
  const preferredMetadataDocument = docs.find(document => document.extractedMeta?.sourceScope === "full" && document.extractedMeta.summary)
    ?? docs.find(document => document.extractedMeta?.summary);
  const documentSummary = preferredMetadataDocument?.extractedMeta?.summary;

  // ── Loading skeleton ──
  if (isLoading) {
    return (
      <div className="fm-canvas-home fm-canvas-home--loading">
        <div className="fm-canvas-home-skeleton">
          <div className="fm-canvas-skeleton-hero" />
          <div className="fm-canvas-skeleton-section">
            <div className="fm-canvas-skeleton-label" />
            <div className="fm-canvas-skeleton-grid">
              <div className="fm-canvas-skeleton-card" />
              <div className="fm-canvas-skeleton-card" />
              <div className="fm-canvas-skeleton-card" />
            </div>
          </div>
          <div className="fm-canvas-skeleton-section">
            <div className="fm-canvas-skeleton-label" />
            <div className="fm-canvas-skeleton-files">
              <div className="fm-canvas-skeleton-file" />
              <div className="fm-canvas-skeleton-file" />
              <div className="fm-canvas-skeleton-file" />
            </div>
          </div>
        </div>
      </div>
    );
  }

  // ── No case selected ──
  if (!activeCase) {
    return (
      <div className="fm-canvas-home fm-canvas-home--empty">
        <div className="fm-canvas-home-empty-icon"><Sparkles size={40} /></div>
        <h2>选择案件后开始工作</h2>
        <p>请从左侧面板选择一个案件，或在案件库中新建案件后返回此工作台。</p>
      </div>
    );
  }

  if (docs.length === 0 && sessions.length === 0 && workspaceDocuments.length === 0) {
    return (
      <div className="fm-canvas-home fm-canvas-home--empty">
        <div className="fm-canvas-home-empty-icon"><Sparkles size={40} /></div>
        <h2>空工作区已创建</h2>
        <p>在右侧描述要处理的工作，或直接上传文件。第一项有效任务会自动生成工作区标题和内容概览。</p>
      </div>
    );
  }

  return (
    <div className="fm-canvas-home">
      {/* ── Hero Banner ── */}
      <div className={`fm-canvas-hero ${tone}`}>
        <div className="fm-canvas-hero-main">
          <h2 className="fm-canvas-hero-title">{activeCase.title}</h2>
          <p className="fm-canvas-hero-meta">
            {[activeCase.applicant, activeCase.patentNo, activeCase.techField].filter(Boolean).join(" · ") || documentSummary || activeCase.summary || "文件信息尚待 AI 提取"}
          </p>
        </div>
        <div className="fm-canvas-hero-aside">
          <span className={`fm-status-pill ${tone}`}>{caseWorkflowLabel(activeCase)}</span>
          {typeof deadlineDays === "number" && (
            <span className={`fm-canvas-deadline ${tone}`}>
              {deadlineDays < 0 ? `逾期 ${Math.abs(deadlineDays)} 天` : `剩余 ${deadlineDays} 天`}
            </span>
          )}
        </div>
      </div>

      {/* ── Progress Track ── */}
      {workflowTasks.length > 0 && <div className="fm-progress-track">
        {workflowTasks.slice(0, 4).map((task, index) => {
          const isDone = task.status === "done";
          const isActive = task.status === "running";
          const isUrgent = task.status === "attention";
          return (
            <div key={task.id} className={`fm-progress-node${isDone ? " done" : isActive ? " active" : ""}${isUrgent ? " urgent" : ""}`}>
              <div className="fm-progress-node-circle">
                {isDone ? <Check size={14} /> : isActive ? <Loader2 size={14} className="spin" /> : isUrgent ? <Bell size={14} /> : <ClipboardList size={14} />}
              </div>
              {index < Math.min(workflowTasks.length, 4) - 1 && <div className={`fm-progress-connector${isDone ? " done" : ""}`} />}
              <p className="fm-progress-node-label">{task.label}</p>
              {task.detail && <p className="fm-progress-node-sub">{task.detail}</p>}
            </div>
          );
        })}
      </div>}

      {/* ── Recent Artifacts ── */}
      {workspaceDocuments.length > 0 && (
        <div className="fm-canvas-section">
          <div className="fm-canvas-section-title"><PackageOpen size={14} />最近生成的文档</div>
          <div className="fm-canvas-doc-grid">
            {workspaceDocuments.slice(0, 6).map((document) => (
              <button key={document.key} className="fm-canvas-doc-card" onClick={() => onViewDocument(document)}>
                <span className="fm-canvas-doc-kind">{document.kind === "translation" ? "译文" : document.kind === "oa_drafting" ? "陈述书" : "文书"}</span>
                <span className="fm-canvas-doc-title">{document.title}</span>
                {document.summary && <span className={metadataStyles.artifactSummary}>{document.summary}</span>}
                {(document.sessionTitle || document.createdAt) && (
                  <span className={metadataStyles.artifactMeta}>
                    {[document.sessionTitle, document.createdAt ? formatDateTime(document.createdAt) : ""].filter(Boolean).join(" · ")}
                  </span>
                )}
                <span className="fm-canvas-doc-open">打开 →</span>
              </button>
            ))}
          </div>
        </div>
      )}

      {/* ── Case Files ── */}
      {docs.length > 0 && (
        <div className="fm-canvas-section">
          <div className="fm-canvas-section-title"><FileText size={14} />案件文件</div>
          <div className="fm-canvas-file-list">
            {docs.slice(0, 6).map((doc) => {
              const status = documentTreeStatus(doc);
              return (
                <button key={doc.id} className="fm-canvas-file-row" onClick={() => onPreviewSource(doc)}>
                  <FileText size={13} />
                  <span>{doc.filename}</span>
                  <span className={`fm-canvas-file-status ${status.tone}`}>{status.label}</span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* ── Empty State (no files, no docs) ── */}
      {docs.length === 0 && workspaceDocuments.length === 0 && (
        <div className="fm-canvas-empty-hint">
          <Upload size={22} />
          <p>暂无文件和生成产物。请在右侧 AI 输入框上传文件或发起第一个任务。</p>
        </div>
      )}
    </div>
  );
}

function upsertActiveSession(prev: Session[], session: Session, removeSessionId?: string | null): Session[] {
  const rest = prev
    .filter((item) => item.id !== session.id && item.id !== removeSessionId)
    .map((item) => item.isActive ? { ...item, isActive: false } : item);
  return [session, ...rest].slice(0, 100);
}

const KnowledgeFullView = () => {
  return (
    <main className="fm-page fm-terminology-page">
      <div className="fm-page-head">
        <div>
          <h1>专利翻译词典</h1>
          <p>全所共享 · 双语术语持续积累</p>
        </div>
        <span className="fm-page-count"><BookOpen size={14} /> 双语术语库</span>
      </div>
      <section className="fm-terminology-surface">
        <TerminologyPanel />
      </section>
    </main>
  );
};

export default function WorkbenchPage() {
  const { state, run, abort, reset, clearCanvasParagraphRevision, confirmTerminology } = useAgentStream();
  const terminology = useTerminologyStore();
  const { messages } = useI18n();
  const text = messages.workbench;
  const attachmentOnlyPlaceholder = messages.chatColumn.filesAttached;

  const [sessions, setSessions] = useState<Session[]>([]);
  const [cases, setCases] = useState<Case[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [isSessionLoading, setIsSessionLoading] = useState(false);
  const [isSidebarLoading, setIsSidebarLoading] = useState(true);
  const [sessionTaskStatus, setSessionTaskStatus] = useState<Record<string, SessionTaskStatus>>({});
  const [activeCaseId, setActiveCaseId] = useState<string | null>(null);
  const [activeCaseDetail, setActiveCaseDetail] = useState<Case | null>(null);
  const [chatMessages, setChatMessages] = useState<ChatMsg[]>([]);
  const [shellView, setShellView] = useState<ShellView>("dashboard");
  const [caseLeftTab, setCaseLeftTab] = useState<CaseLeftTab>("info");
  const [activeCaseDocuments, setActiveCaseDocuments] = useState<CaseDocument[]>([]);
  const [workspaceDocuments, setWorkspaceDocuments] = useState<CaseDocument[]>([]);
  const [caseArtifacts, setCaseArtifacts] = useState<CaseArtifact[]>([]);
  const [workspaceDocumentsLoading, setWorkspaceDocumentsLoading] = useState(true);
  const [isCaseDataLoading, setIsCaseDataLoading] = useState(false);
  const [flowLauncherMode, setFlowLauncherMode] = useState<FlowLauncherMode | null>(null);
  const [canvasSaveStatus, setCanvasSaveStatus] = useState<CanvasSaveStatus>("idle");
  const [userName, setUserName] = useState("");
  const [userRole, setUserRole] = useState<string>("");
  const [showUserMenu, setShowUserMenu] = useState(false);
  const [authReady, setAuthReady] = useState(false);
  const [canvasDismissed, setCanvasDismissed] = useState(false);
  /** Currently selected canvas message ID — when set, ArtifactsPanel shows that message's canvasContent */
  const [activeCanvasMsgId, setActiveCanvasMsgId] = useState<string | null>(null);
  const [requestedArtifactId, setRequestedArtifactId] = useState<string | null>(null);
  const [activeSourceDocument, setActiveSourceDocument] = useState<CaseDocument | null>(null);
  const [canvasContentOverrides, setCanvasContentOverrides] = useState<Record<string, CanvasContent>>({});
  const [canvasParagraphContext, setCanvasParagraphContext] = useState<CanvasParagraphContext | null>(null);
  const [submittedCanvasParagraphContext, setSubmittedCanvasParagraphContext] = useState<CanvasParagraphContext | null>(null);
  const [aiPanelWidth, setAiPanelWidth] = useState(400);
  const router = useRouter();
  const didInitialActiveSessionSelectRef = useRef(false);
  const pendingSessionIdRef = useRef<string | null>(null);
  const canvasSaveRequestRef = useRef(0);
  const canvasSaveQueueRef = useRef<Promise<void>>(Promise.resolve());
  const adoptedPromotedCaseRef = useRef<string | null>(null);

  const navigateToShell = useCallback((view: ShellView) => {
    setActiveSourceDocument(null);
    setShellView(view);
  }, []);

  const clampAiPanelWidth = useCallback((value: number, containerWidth = typeof window === "undefined" ? 1440 : window.innerWidth) => {
    const minimum = containerWidth <= 1200 ? 300 : 320;
    const leftColumn = containerWidth <= 1200 ? 224 : 250;
    const middleMinimum = containerWidth <= 1200 ? 360 : 420;
    const maximum = Math.max(minimum, Math.min(560, containerWidth - leftColumn - middleMinimum - 6));
    return Math.min(maximum, Math.max(minimum, Math.round(value)));
  }, []);

  useEffect(() => {
    const stored = Number(window.localStorage.getItem("flowmind_ai_panel_width"));
    setAiPanelWidth(clampAiPanelWidth(Number.isFinite(stored) ? stored : 400));
    const handleWindowResize = () => setAiPanelWidth((current) => clampAiPanelWidth(current));
    window.addEventListener("resize", handleWindowResize);
    return () => window.removeEventListener("resize", handleWindowResize);
  }, [clampAiPanelWidth]);

  useEffect(() => {
    window.localStorage.setItem("flowmind_ai_panel_width", String(aiPanelWidth));
  }, [aiPanelWidth]);

  const handleAiPanelResizeStart = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    if (window.innerWidth <= 960) return;
    const divider = event.currentTarget;
    const container = divider.parentElement;
    if (!container) return;

    event.preventDefault();
    divider.setPointerCapture(event.pointerId);
    document.body.classList.add("fm-resizing-ai-panel");
    const updateWidth = (clientX: number) => {
      const bounds = container.getBoundingClientRect();
      setAiPanelWidth(clampAiPanelWidth(bounds.right - clientX, bounds.width));
    };
    const stopResize = () => {
      document.body.classList.remove("fm-resizing-ai-panel");
      window.removeEventListener("pointermove", moveResize);
      window.removeEventListener("pointerup", stopResize);
      window.removeEventListener("pointercancel", stopResize);
    };
    const moveResize = (moveEvent: PointerEvent) => updateWidth(moveEvent.clientX);
    updateWidth(event.clientX);
    window.addEventListener("pointermove", moveResize);
    window.addEventListener("pointerup", stopResize);
    window.addEventListener("pointercancel", stopResize);
  }, [clampAiPanelWidth]);

  const handleAiPanelResizeKeyDown = useCallback((event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    const delta = event.key === "ArrowLeft" ? 24 : -24;
    setAiPanelWidth((current) => clampAiPanelWidth(current + delta));
  }, [clampAiPanelWidth]);

  // Release Notes State
  const [isReleaseNotesOpen, setIsReleaseNotesOpen] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => {
      const dismissedVersion = localStorage.getItem("flowmind_dismissed_version");
      if (dismissedVersion !== CURRENT_VERSION) {
        setIsReleaseNotesOpen(true);
      }
    }, 1500);
    return () => clearTimeout(timer);
  }, []);

  const intentCards = [
    { label: text.intent1Label, body: text.intent1Body },
    { label: text.intent2Label, body: text.intent2Body },
  ];

  const collapseCanvas = useCallback(() => {
    setCanvasDismissed(true);
    setActiveCanvasMsgId(null);
    setRequestedArtifactId(null);
    setActiveSourceDocument(null);
  }, []);

  const redirectToLogin = useCallback(async () => {
    const next = typeof window !== "undefined"
      ? normalizeNextRouterPath(`${window.location.pathname}${window.location.search}`)
      : "/";
    try {
      await fetch("/api/auth/logout", {
        method: "POST",
        credentials: "include",
        cache: "no-store",
      });
    } catch {
      // The login page remains reachable even if best-effort cookie cleanup fails.
    }
    router.replace(`/login?next=${encodeURIComponent(next)}`);
  }, [router]);

  const handleLogout = async () => {
    try {
      await fetch("/api/auth/logout", { method: "POST" });
    } catch {
      // ignore
    } finally {
      router.push("/login");
    }
  };

  const refreshSessions = useCallback(async (markCompletedTransitions = true) => {
    const [sessRes, activeRes] = await Promise.all([
      fetch("/api/v1/sessions", { credentials: "include" }),
      fetch("/api/v1/legal/sessions/active", { credentials: "include", cache: "no-store" }).catch(() => null),
    ]);
    if (!sessRes.ok) return [];
    let activeSessionIds: string[] | null = null;
    let remoteTaskStatuses: Record<string, SessionTaskStatus> = {};
    if (activeRes?.ok) {
      const payload = await activeRes.json().catch(() => null) as { activeSessionIds?: unknown; sessionTaskStatuses?: unknown } | null;
      if (Array.isArray(payload?.activeSessionIds)) {
        activeSessionIds = payload.activeSessionIds.filter((id): id is string => typeof id === "string");
      }
      if (payload?.sessionTaskStatuses && typeof payload.sessionTaskStatuses === "object") {
        remoteTaskStatuses = Object.fromEntries(
          Object.entries(payload.sessionTaskStatuses as Record<string, unknown>)
            .map(([sessionId, status]) => [sessionId, toSessionTaskStatus(status)] as const)
            .filter((entry): entry is readonly [string, SessionTaskStatus] => Boolean(entry[1]))
        );
      }
    }
    const remoteSessions = reconcileSessionActivity(
      (await sessRes.json() as Session[]).slice(0, 100),
      activeSessionIds,
    );
    let visibleSessions = remoteSessions;
    setSessions((prev) => {
      const remoteIds = new Set(remoteSessions.map((session) => session.id));
      const optimisticSessions = prev.filter((session) => session.id.startsWith("pending_") && !remoteIds.has(session.id));
      visibleSessions = [...optimisticSessions, ...remoteSessions].slice(0, 100);
      return visibleSessions;
    });
    setSessionTaskStatus((prev) => {
      const nextIds = new Set(visibleSessions.map((session) => session.id));
      const activeIds = new Set(visibleSessions.filter((session) => session.isActive).map((session) => session.id));
      const next: Record<string, SessionTaskStatus> = {};
      let changed = false;

      for (const [sessionId, status] of Object.entries(prev)) {
        if (!nextIds.has(sessionId)) {
          changed = true;
          continue;
        }
        const remoteStatus = remoteTaskStatuses[sessionId];
        if (remoteStatus) {
          next[sessionId] = remoteStatus;
          if (status !== remoteStatus) changed = true;
          continue;
        }
        if (activeIds.has(sessionId)) {
          next[sessionId] = "processing";
          if (status !== "processing") changed = true;
          continue;
        }
        if (status === "processing" && markCompletedTransitions) {
          next[sessionId] = "completed";
          changed = true;
          continue;
        }
        if (["completed", "degraded", "review_required", "failed", "cancelled", "awaiting_input"].includes(status)) {
          next[sessionId] = status;
        }
      }

      for (const sessionId of activeIds) {
        const remoteStatus = remoteTaskStatuses[sessionId] || "processing";
        if (next[sessionId] !== remoteStatus) {
          next[sessionId] = remoteStatus;
          changed = true;
        }
      }

      for (const [sessionId, remoteStatus] of Object.entries(remoteTaskStatuses)) {
        if (!nextIds.has(sessionId) || next[sessionId] === remoteStatus) continue;
        next[sessionId] = remoteStatus;
        changed = true;
      }

      if (Object.keys(next).length !== Object.keys(prev).length) changed = true;
      return changed ? next : prev;
    });
    return visibleSessions;
  }, []);

  const refreshWorkspaceDocuments = useCallback(async (options?: { showLoading?: boolean }) => {
    const showLoading = options?.showLoading === true;
    if (showLoading) setWorkspaceDocumentsLoading(true);
    try {
      const response = await fetch("/api/v1/documents", { credentials: "include" });
      if (!response.ok) return [];
      const documents = await response.json() as CaseDocument[];
      setWorkspaceDocuments(current => reconcileCaseDocuments(current, documents));
      return documents;
    } catch {
      return [];
    } finally {
      if (showLoading) setWorkspaceDocumentsLoading(false);
    }
  }, []);

  // Verify the signed session before any protected request or workbench render.
  // Cookie presence alone does not prove that its JWT or backing user is valid.
  useEffect(() => {
    let active = true;

    void (async () => {
      try {
        const authResponse = await fetch("/api/session", {
          credentials: "include",
          cache: "no-store",
        });
        const authPayload = authResponse.ok
          ? await authResponse.json().catch(() => null) as { user?: unknown } | null
          : null;
        if (!isCompleteWorkbenchSessionUser(authPayload?.user)) {
          throw new Error("unauthorized");
        }
        if (!active) return;
        setUserName(authPayload.user.displayName);
        setUserRole(authPayload.user.role);
        setAuthReady(true);

        void preloadTerminology().catch(() => {});
        const [_, casesData] = await Promise.all([
          refreshSessions(false),
          fetch("/api/v1/cases", { credentials: "include" })
            .then((res) => res.ok ? res.json() as Promise<Case[]> : null),
          refreshWorkspaceDocuments({ showLoading: true }),
        ]);
        if (!active) return;
        if (casesData) setCases(casesData);
      } catch (err) {
        if (!active) return;
        if (err instanceof Error && err.message === "unauthorized") {
          await redirectToLogin();
        }
      } finally {
        if (active) {
          setIsSidebarLoading(false);
        }
      }
    })();

    return () => {
      active = false;
    };
  }, [redirectToLogin, refreshSessions, refreshWorkspaceDocuments]);

  useEffect(() => {
    if (!authReady || !activeCaseId) {
      setActiveCaseDocuments([]);
      setCaseArtifacts([]);
      setIsCaseDataLoading(false);
      return;
    }
    let active = true;
    setIsCaseDataLoading(true);
    void (async () => {
      try {
        const [caseRes, docsRes, artifactsRes] = await Promise.all([
          fetch(`/api/v1/cases/${encodeURIComponent(activeCaseId)}`, { credentials: "include" }),
          fetch(`/api/v1/cases/${encodeURIComponent(activeCaseId)}/documents`, { credentials: "include" }),
          fetch(`/api/v1/cases/${encodeURIComponent(activeCaseId)}/artifacts`, { credentials: "include" }),
        ]);
        if (!active) return;
        if (caseRes.ok) {
          setActiveCaseDetail(await caseRes.json() as Case);
        }
        if (docsRes.ok) {
          setActiveCaseDocuments(await docsRes.json() as CaseDocument[]);
        } else {
          setActiveCaseDocuments([]);
        }
        if (artifactsRes.ok) setCaseArtifacts(await artifactsRes.json() as CaseArtifact[]);
      } catch {
        if (active) {
          setActiveCaseDocuments([]);
          setCaseArtifacts([]);
        }
      } finally {
        if (active) setIsCaseDataLoading(false);
      }
    })();
    return () => { active = false; };
  }, [authReady, activeCaseId]);

  useEffect(() => {
    if (!authReady) return;
    const timer = window.setInterval(() => {
      void refreshSessions(true).catch(() => {});
    }, 5000);
    return () => window.clearInterval(timer);
  }, [authReady, refreshSessions]);

  // NOTE: Auto-select of active session on initial load has been intentionally
  // removed. Active sessions are surfaced via the dashboard todo list and the
  // user must explicitly click to resume them. Auto-opening caused the
  // translation canvas to pop up immediately after login without any user
  // interaction, and also caused the page to freeze.

  useEffect(() => {
    if (!authReady || !activeSessionId) return;
    if (state.isStreaming || state.agentStatus !== "done") return;
    void (async () => {
      try {
        await refreshSessions(true);
      } catch {
        // non-blocking
      }
    })();
  }, [authReady, activeSessionId, state.isStreaming, state.agentStatus, refreshSessions]);

  useEffect(() => {
    const sessionId = state.sessionId;
    if (!sessionId) return;
    if (state.isStreaming || state.agentStatus !== "done") {
      setSessionTaskStatus((prev) => prev[sessionId] === "processing" ? prev : { ...prev, [sessionId]: "processing" });
      return;
    }
    setSessionTaskStatus((prev) => prev[sessionId] === "completed" ? prev : { ...prev, [sessionId]: "completed" });
  }, [state.sessionId, state.isStreaming, state.agentStatus]);

  useEffect(() => {
    if (state.sessionId && state.sessionId !== activeSessionId) {
      const pendingSessionId = pendingSessionIdRef.current;
      if (pendingSessionId && pendingSessionId !== state.sessionId) {
        pendingSessionIdRef.current = null;
        setSessionTaskStatus((prev) => {
          const next = { ...prev };
          delete next[pendingSessionId];
          return next[state.sessionId!] === "processing" ? next : { ...next, [state.sessionId!]: "processing" };
        });
      }
      setActiveSessionId(state.sessionId);
      setSessions((prev) => {
        const existing = prev.find((s) => s.id === state.sessionId);
        const first = chatMessages.find((m) => m.role === "user");
        const pendingTitle = pendingSessionId ? prev.find((s) => s.id === pendingSessionId)?.title : undefined;
        const parseTitle = (raw: string) => {
          const clean = raw.replace(/[\n#*`\-]/g, " ").replace(/\s+/g, " ").trim();
          return clean.length > 20 ? clean.slice(0, 20) + "..." : clean;
        };
        return upsertActiveSession(prev, {
          id: state.sessionId!,
          caseId: existing?.caseId ?? activeCaseId ?? undefined,
          title: existing?.title || (first?.text ? parseTitle(first.text) : pendingTitle || text.newSession),
          updatedAt: new Date().toISOString(),
          isActive: true,
        }, pendingSessionId);
      });
    }
  }, [state.sessionId, activeSessionId, activeCaseId, chatMessages, text.newSession]);

  const handleSubmit = useCallback((query: string, caseId?: string, forceNewSession = false, revisionContext?: CanvasParagraphContext) => {
    setCanvasDismissed(false);
    // Paragraph-only AI revisions render a reviewable diff over the current
    // artifact. Keep that artifact mounted while the non-canvas stream runs.
    setActiveCanvasMsgId((current) => activeCanvasAfterSubmission(current, Boolean(revisionContext)));
    setRequestedArtifactId(null);
    setActiveSourceDocument(null);
    if (caseId || activeCaseId) {
      setShellView("case");
    }
    setFlowLauncherMode(null);
    if (caseId) setActiveCaseId(caseId);
    setSubmittedCanvasParagraphContext(revisionContext ?? null);
    const targetCaseId = caseId ?? activeCaseId ?? undefined;
    const selectedSession = sessions.find((session) => session.id === activeSessionId);
    const sessionMatchesCase = !targetCaseId || selectedSession?.caseId === targetCaseId;
    const runSessionId = forceNewSession || !sessionMatchesCase || activeSessionId?.startsWith("pending_")
      ? undefined
      : activeSessionId ?? undefined;
    const submittedAt = new Date().toISOString();
    const cleanTitle = query.replace(/[\n#*`\-]/g, " ").replace(/\s+/g, " ").trim();
    const title = cleanTitle ? (cleanTitle.length > 20 ? `${cleanTitle.slice(0, 20)}...` : cleanTitle) : text.newSession;
    if (!runSessionId) {
      const pendingSessionId = `pending_${Date.now()}`;
      pendingSessionIdRef.current = pendingSessionId;
      setActiveSessionId(pendingSessionId);
      setSessions((prev) => upsertActiveSession(prev.filter((session) => !session.id.startsWith("pending_")), {
        id: pendingSessionId,
        caseId: targetCaseId,
        title,
        updatedAt: submittedAt,
        isActive: true,
      }));
      setSessionTaskStatus((prev) => ({ ...prev, [pendingSessionId]: "processing" }));
    } else {
      setSessions((prev) => {
        const existing = prev.find((session) => session.id === runSessionId);
        return upsertActiveSession(prev, {
          id: runSessionId,
          caseId: targetCaseId ?? existing?.caseId,
          title: existing?.title || title,
          updatedAt: submittedAt,
          isActive: true,
        });
      });
      setSessionTaskStatus((prev) => ({ ...prev, [runSessionId]: "processing" }));
    }
    void run(query, runSessionId, targetCaseId);
  }, [run, activeSessionId, activeCaseId, sessions, text.newSession]);

  const handleCanvasDiscuss = useCallback((context: CanvasParagraphContext) => {
    if (!context.paragraphText.trim()) return;
    setCanvasParagraphContext(context);
    clearCanvasParagraphRevision();
    setSubmittedCanvasParagraphContext(null);
  }, [clearCanvasParagraphRevision]);

  const handleNewChat = useCallback(() => {
    collapseCanvas();
    abort();
    reset();
    pendingSessionIdRef.current = null;
    setActiveSessionId(null);
    setChatMessages([]);
    setCanvasContentOverrides({});
    setCanvasParagraphContext(null);
    setSubmittedCanvasParagraphContext(null);
    clearCanvasParagraphRevision();
    setCanvasSaveStatus("idle");
  }, [collapseCanvas, abort, reset, clearCanvasParagraphRevision]);

  const handleSelectSession = useCallback(async (
    sessionId: string,
    focusArtifact?: { messageId: string; artifactId?: string }
  ) => {
    collapseCanvas();
    abort();
    reset();
    setCanvasParagraphContext(null);
    setSubmittedCanvasParagraphContext(null);
    clearCanvasParagraphRevision();
    setShellView("case");
    setActiveSessionId(sessionId);
    setCanvasSaveStatus("idle");
    setSessionTaskStatus((prev) => {
      if (prev[sessionId] !== "completed") return prev;
      const next = { ...prev };
      delete next[sessionId];
      return next;
    });
    setChatMessages([]);
    setIsSessionLoading(true);

    const selectedSession = sessions.find((session) => session.id === sessionId);
    if (selectedSession?.caseId) {
      setActiveCaseId(selectedSession.caseId);
    }

    try {
      const res = await fetch(`/api/v1/sessions/${sessionId}/messages`, { credentials: "include" });
      if (res.ok) {
        const data: SessionMessagePayload[] = await res.json();
        const hydratedMessages: ChatMsg[] = [];
        for (let i = 0; i < data.length; i++) {
          if (i > 0 && i % 20 === 0) await yieldToMainThread();
          const m = data[i]!;
          let text = m.content;
          let messageAttachments = normalizeStoredAttachments(m.attachments);
          if (messageAttachments.length === 0) {
            const legacy = parseLegacyAttachments(text);
            messageAttachments = legacy.attachments;
            text = legacy.cleanText;
          } else {
            text = stripAttachmentBlock(text);
          }
          if (!text && messageAttachments.length > 0) {
            text = attachmentOnlyPlaceholder;
          }

          // Backward/forward-compatible parser:
          // "__DRAFT_READY__" may appear as the whole assistant message OR as a tail block
          // after a normal assistant reply.
          const marker = "__DRAFT_READY__";
          const markerIdx = m.role === "assistant" ? text.indexOf(marker) : -1;
          if (m.role === "assistant" && markerIdx >= 0) {
            const plainReply = text.slice(0, markerIdx).trim();
            const markerBlock = text.slice(markerIdx);
            const lines = markerBlock.split("\n");

            // New format: __DRAFT_READY__\n__DOC_ID__:<id>\n__INTENT__:<intent>\n\n<draft>
            // Legacy format: __DRAFT_READY__\n\n<draft>
            let embeddedDocId: string | null = null;
            let embeddedIntent: string | null = null;
            let embeddedVfsEncoded = "";
            let embeddedVfsRef = "";
            let draftStartIdx = 1; // default: content starts after first line
            for (let li = 1; li < lines.length; li++) {
              const line = lines[li] ?? "";
              if (line.startsWith("__DOC_ID__:")) {
                embeddedDocId = line.slice("__DOC_ID__:".length).trim();
                draftStartIdx = li + 1;
              } else if (line.startsWith("__INTENT__:")) {
                embeddedIntent = line.slice("__INTENT__:".length).trim();
                draftStartIdx = li + 1;
              } else if (line.startsWith("__VFS_FILES__:")) {
                embeddedVfsEncoded = line.slice("__VFS_FILES__:".length).trim();
                draftStartIdx = li + 1;
              } else if (line.startsWith("__VFS_REF__:")) {
                embeddedVfsRef = line.slice("__VFS_REF__:".length).trim();
                draftStartIdx = li + 1;
              } else if (line.trim() === "") {
                draftStartIdx = li + 1;
                break;
              } else {
                // Non-meta line: treat as draft start (metadata section ended)
                draftStartIdx = li;
                break;
              }
            }
            const fallbackDraft = lines.slice(draftStartIdx).join("\n").trim();

            // Resolve docId: prefer embedded, fall back to scanning previous user message
            const previousUserEntry = ([...data.slice(0, i)]
              .reverse()
              .find((entry) => entry.role === "user"));
            const previousUserText = previousUserEntry?.content ?? "";
            const previousUserAttachments = normalizeStoredAttachments(previousUserEntry?.attachments);
            const fallbackDocIdFromAttachment = previousUserAttachments[0]?.docId ?? null;
            const canvasIntent = embeddedIntent ?? inferCanvasIntent(previousUserText);
            const normalizedIntent = normalizeCanvasIntent(canvasIntent);
            const docId = embeddedDocId ?? fallbackDocIdFromAttachment ?? extractStorageDocId(previousUserText);
            let canvasContent: CanvasContent;
            if (embeddedVfsEncoded) {
              canvasContent = createLazyCanvasContent({
                intent: normalizedIntent,
                encodedVfs: embeddedVfsEncoded,
                fallbackDraft,
                docId,
              });
            } else if (embeddedVfsRef) {
              canvasContent = createRemoteCanvasContent({
                intent: normalizedIntent,
                vfsRef: embeddedVfsRef,
                fallbackDraft,
                docId,
              });
            } else {
              const embeddedVfsFiles: Record<string, string> = {};
              const draft = selectCanvasDraftFromVfs(embeddedVfsFiles, normalizedIntent, fallbackDraft);
              const sourceDocText = docId ? `__LAZY_DOC__:${docId}` : "";
              canvasContent = {
                intent: normalizedIntent,
                title: canvasTitleForIntent(normalizedIntent),
                draft,
                sourceDocText,
                vfsFiles: embeddedVfsFiles,
                segments: parseSegments(embeddedVfsFiles["segments.json"]),
                draftSegments: parseDraftSegments(embeddedVfsFiles["draft_segments.json"]),
              };
            }

            if (plainReply) {
              hydratedMessages.push({
                id: `hist_${i}_reply`,
                role: "assistant",
                text: plainReply,
                persistedMessageId: m.id,
                metadata: m.metadata,
              });
            }

            hydratedMessages.push({
              id: `hist_${i}_draft`,
              role: "assistant",
              text: "__DRAFT_READY__",
              persistedMessageId: m.id,
              canvasContent,
              metadata: plainReply ? undefined : m.metadata,
            });
            continue;
          }

          hydratedMessages.push({
            id: `hist_${i}`,
            role: m.role as "user" | "assistant",
            text,
            persistedMessageId: m.id,
            files: messageAttachments.length > 0 ? messageAttachments.map(toAttachmentFilename) : undefined,
            storageUris: messageAttachments.length > 0 ? messageAttachments.map((attachment) => attachment.uri) : undefined,
            metadata: m.metadata,
          });
        }

        if (focusArtifact) {
          const targetIndex = hydratedMessages.findIndex((message) =>
            Boolean(message.canvasContent) && message.persistedMessageId === focusArtifact.messageId
          );
          const target = targetIndex >= 0 ? hydratedMessages[targetIndex] : null;
          let focusedCanvasContent = target?.canvasContent ?? null;
          let focusedCanvases: CanvasContent[] = [];
          if (focusedCanvasContent?.lazyVfsRef && target?.persistedMessageId) {
            const payloadResponse = await fetch(
              `/api/v1/sessions/${encodeURIComponent(sessionId)}/canvas/${encodeURIComponent(target.persistedMessageId)}`,
              { credentials: "include" },
            );
            if (payloadResponse.ok) {
              const payload = await payloadResponse.json() as { files?: Record<string, string> };
              focusedCanvases = hydrateCanvasContentsFromFiles(focusedCanvasContent, payload.files ?? {});
            }
          }
          if (focusedCanvases.length === 0 && focusedCanvasContent) {
            focusedCanvases = hydrateLazyCanvasContents(focusedCanvasContent);
          }
          let focusedMessages = hydratedMessages;
          let focusedMessageId: string | null = null;
          if (target && focusedCanvases.length === 1) {
            focusedMessages = hydratedMessages.map((message, index) => index === targetIndex
              ? { ...message, canvasContent: focusedCanvases[0] }
              : message);
            focusedMessageId = target.id;
          } else if (target && focusedCanvases.length > 1) {
            const expanded = focusedCanvases.map((canvas, index) => ({
              ...target,
              id: `${target.id}_${canvas.translationDocId ?? index}`,
              canvasContent: canvas,
            }));
            focusedMessages = [
              ...hydratedMessages.slice(0, targetIndex),
              ...expanded,
              ...hydratedMessages.slice(targetIndex + 1),
            ];
            focusedMessageId = expanded.find((message) =>
              message.canvasContent?.translationDocId === focusArtifact.artifactId
            )?.id ?? expanded[0]?.id ?? null;
          }
          setChatMessages(focusedMessages);
          setRequestedArtifactId(focusArtifact.artifactId ?? null);
          setActiveCanvasMsgId(focusedMessageId);
          setCanvasDismissed(!focusedMessageId);
        } else {
          setChatMessages(hydratedMessages);
          setActiveCanvasMsgId(null);
          setCanvasDismissed(true);
        }
      }
    } catch {
      // non-blocking
    } finally {
      setIsSessionLoading(false);

      if (selectedSession?.isActive) {
        const activeResponse = await fetch("/api/v1/legal/sessions/active", {
          credentials: "include",
          cache: "no-store",
        }).catch(() => null);
        const activePayload = activeResponse?.ok
          ? await activeResponse.json().catch(() => null) as { activeSessionIds?: unknown } | null
          : null;
        const isActuallyActive = Array.isArray(activePayload?.activeSessionIds) && activePayload.activeSessionIds.includes(sessionId);
        if (isActuallyActive) {
          void run("", sessionId, selectedSession.caseId);
        } else {
          setSessions(current => current.map(item => item.id === sessionId ? { ...item, isActive: false } : item));
          setSessionTaskStatus(current => {
            if (current[sessionId] !== "processing") return current;
            const next = { ...current };
            delete next[sessionId];
            return next;
          });
        }
      }
    }
  }, [collapseCanvas, abort, reset, sessions, attachmentOnlyPlaceholder, run, clearCanvasParagraphRevision]);

  const handleNewCase = useCallback(async (): Promise<Case | null> => {
    try {
      const res = await fetch("/api/v1/cases", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: "未命名工作区", titleSource: "placeholder" }),
      });
      if (res.ok) {
        const newCase: Case = await res.json();
        setCases((prev) => [newCase, ...prev]);
        setActiveCaseId(newCase.id);
        setActiveCaseDetail(newCase);
        setActiveCaseDocuments([]);
        setCaseLeftTab("info");
        setShellView("case");
        setFlowLauncherMode(null);
        pendingSessionIdRef.current = null;
        setActiveSessionId(null);
        setChatMessages([]);
        setCanvasContentOverrides({});
        abort();
        reset();
        return newCase;
      }
    } catch {
      // non-blocking
    }
    return null;
  }, [abort, reset]);

  const refreshActiveCaseDocuments = useCallback(async (caseId: string) => {
    try {
      const response = await fetch(`/api/v1/cases/${encodeURIComponent(caseId)}/documents`, { credentials: "include" });
      if (!response.ok) return [];
      const documents = await response.json() as CaseDocument[];
      if (caseId === activeCaseId) setActiveCaseDocuments(documents);
      return documents;
    } catch {
      return [];
    }
  }, [activeCaseId]);

  const handleUpdateCaseTimeline = useCallback(async (patch: Record<string, string | null>) => {
    if (!activeCaseId) return false;
    try {
      const response = await fetch(`/api/v1/cases/${encodeURIComponent(activeCaseId)}/timeline`, {
        method: "PATCH",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      });
      if (!response.ok) return false;
      const updated = await response.json() as Case;
      setActiveCaseDetail(updated);
      setCases((current) => current.map((item) => item.id === updated.id ? { ...item, ...updated } : item));
      return true;
    } catch {
      return false;
    }
  }, [activeCaseId]);

  const handleWorkspaceDocumentLink = useCallback(async (documentId: string, caseId: string) => {
    try {
      const response = await fetch(`/api/v1/documents/${encodeURIComponent(documentId)}/case`, {
        method: "PATCH",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ caseId }),
      });
      if (!response.ok) return false;
      await refreshWorkspaceDocuments();
      if (caseId === activeCaseId) await refreshActiveCaseDocuments(caseId);
      return true;
    } catch {
      return false;
    }
  }, [activeCaseId, refreshActiveCaseDocuments, refreshWorkspaceDocuments]);

  const handleBatchDocumentImport = useCallback(async (
    caseId: string,
    files: File[],
    onProgress: (progress: BatchImportProgress) => void,
    autoArchive = false,
  ) => {
    let succeeded = 0;
    let failed = 0;
    for (const [index, file] of files.entries()) {
      if (file.size > 35 * 1024 * 1024) {
        failed += 1;
        onProgress({ index, filename: file.name, status: "failed", message: "文件超过 35MB 上传上限" });
        continue;
      }
      try {
        onProgress({ index, filename: file.name, status: "uploading" });
        const base64Content = await readFileAsBase64(file);
        const response = await fetch(`/api/v1/cases/${encodeURIComponent(caseId)}/documents`, {
          method: "POST",
          credentials: "include",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ filename: file.name, base64Content, intent: "agent_read", autoArchive }),
        });
        if (response.ok) {
          const document = await response.json() as CaseDocument;
          succeeded += 1;
          onProgress({ index, filename: file.name, status: "cataloging", documentId: document.id, message: document.deduplicated ? "检测到相同文件，已复用底层文件并同步归档关系" : undefined });
        } else {
          failed += 1;
          const payload = await response.json().catch(() => null) as { message?: string } | null;
          onProgress({ index, filename: file.name, status: "failed", message: payload?.message || "上传失败" });
        }
      } catch (error: any) {
        failed += 1;
        onProgress({ index, filename: file.name, status: "failed", message: error?.message || "上传失败" });
      }
    }
    await refreshWorkspaceDocuments();
    if (caseId === activeCaseId) await refreshActiveCaseDocuments(caseId);
    return { succeeded, failed };
  }, [activeCaseId, refreshActiveCaseDocuments, refreshWorkspaceDocuments]);

  const refreshDocumentsAfterArchive = useCallback(async (caseId?: string) => {
    await refreshWorkspaceDocuments();
    if (caseId && caseId === activeCaseId) await refreshActiveCaseDocuments(caseId);
  }, [activeCaseId, refreshActiveCaseDocuments, refreshWorkspaceDocuments]);

  const handleArchiveImport = useCallback(async (caseId: string, file: File, autoArchive = false): Promise<ArchiveImportResponse> => {
    const response = await fetch(`/api/v1/cases/${encodeURIComponent(caseId)}/archive-imports`, {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ filename: file.name, base64Content: await readFileAsBase64(file), autoArchive }),
    });
    const payload = await response.json().catch(() => null) as (ArchiveImportResponse & { message?: string }) | null;
    if (!response.ok || !payload) throw new Error(payload?.message || "压缩包上传或校验失败");
    if (payload.status === "completed") await refreshDocumentsAfterArchive(caseId);
    return payload;
  }, [refreshDocumentsAfterArchive]);

  const handleArchiveUnlock = useCallback(async (importId: string, password: string): Promise<ArchiveImportResponse> => {
    const response = await fetch(`/api/v1/archive-imports/${encodeURIComponent(importId)}/unlock`, {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password }),
    });
    const payload = await response.json().catch(() => null) as (ArchiveImportResponse & { message?: string }) | null;
    if (!response.ok || !payload) throw new Error(payload?.message || "密码校验失败");
    if (payload.status === "completed") await refreshDocumentsAfterArchive(activeCaseId || undefined);
    return payload;
  }, [activeCaseId, refreshDocumentsAfterArchive]);

  const handleArchiveCancel = useCallback(async (importId: string) => {
    const response = await fetch(`/api/v1/archive-imports/${encodeURIComponent(importId)}`, {
      method: "DELETE",
      credentials: "include",
    });
    if (!response.ok) throw new Error("未能清除临时压缩包，请稍后重试");
  }, []);

  const refreshCasesAfterCatalogChange = useCallback(async () => {
    try {
      const response = await fetch("/api/v1/cases", { credentials: "include" });
      if (response.ok) setCases(await response.json() as Case[]);
      if (activeCaseId) {
        const detailResponse = await fetch(`/api/v1/cases/${encodeURIComponent(activeCaseId)}`, { credentials: "include" });
        if (detailResponse.ok) setActiveCaseDetail(await detailResponse.json() as Case);
      }
    } catch {
      // The document action already succeeded; the normal catalog refresh will retry this view update.
    }
  }, [activeCaseId]);

  const handleDeepParse = useCallback(async (documentId: string) => {
    try {
      const response = await fetch(`/api/v1/documents/${encodeURIComponent(documentId)}/deep-parse`, {
        method: "POST",
        credentials: "include",
      });
      if (!response.ok) return false;
      const requestedAt = new Date().toISOString();
      const markProcessing = (items: CaseDocument[]): CaseDocument[] => items.map(item => item.id === documentId
        ? { ...item, parseStatus: "processing", ragStatus: "pending" as const, deepRequestedAt: requestedAt }
        : item);
      setWorkspaceDocuments(markProcessing);
      setActiveCaseDocuments(markProcessing);
      return true;
    } catch {
      return false;
    }
  }, []);

  const refreshCaseArtifacts = useCallback(async (caseId: string) => {
    try {
      const response = await fetch(`/api/v1/cases/${encodeURIComponent(caseId)}/artifacts`, { credentials: "include" });
      if (!response.ok) return [];
      const artifacts = await response.json() as CaseArtifact[];
      if (caseId === activeCaseId) setCaseArtifacts(artifacts);
      return artifacts;
    } catch {
      return [];
    }
  }, [activeCaseId]);

  useEffect(() => {
    if (!activeCaseId || state.isStreaming || state.agentStatus !== "done") return;
    const timer = window.setTimeout(() => {
      void Promise.allSettled([
        refreshCaseArtifacts(activeCaseId),
        refreshCasesAfterCatalogChange(),
        refreshWorkspaceDocuments(),
        refreshActiveCaseDocuments(activeCaseId),
      ]);
    }, 800);
    return () => window.clearTimeout(timer);
  }, [
    activeCaseId,
    refreshActiveCaseDocuments,
    refreshCaseArtifacts,
    refreshCasesAfterCatalogChange,
    refreshWorkspaceDocuments,
    state.agentStatus,
    state.isStreaming,
  ]);

  const handleRetryCatalog = useCallback(async (documentId: string) => {
    try {
      const response = await fetch(`/api/v1/documents/${encodeURIComponent(documentId)}/catalog`, {
        method: "POST",
        credentials: "include",
      });
      if (!response.ok) return false;
      const markPending = (items: CaseDocument[]) => items.map(item => item.id === documentId
        ? { ...item, catalogStatus: "pending" as const, catalogError: undefined }
        : item);
      setWorkspaceDocuments(markPending);
      setActiveCaseDocuments(markPending);
      return true;
    } catch {
      return false;
    }
  }, []);

  const handleReviewCatalog = useCallback(async (documentId: string, payload: CatalogReviewPayload) => {
    try {
      const response = await fetch(`/api/v1/documents/${encodeURIComponent(documentId)}/catalog-review`, {
        method: "PATCH",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!response.ok) return false;
      await Promise.all([refreshWorkspaceDocuments(), refreshCasesAfterCatalogChange()]);
      if (activeCaseId) await refreshActiveCaseDocuments(activeCaseId);
      return true;
    } catch {
      return false;
    }
  }, [activeCaseId, refreshActiveCaseDocuments, refreshCasesAfterCatalogChange, refreshWorkspaceDocuments]);

  const handleDocumentsChanged = useCallback(() => {
    void refreshWorkspaceDocuments();
    if (activeCaseId) void refreshActiveCaseDocuments(activeCaseId);
  }, [activeCaseId, refreshActiveCaseDocuments, refreshWorkspaceDocuments]);

  const documentHasBackgroundWork = (document: CaseDocument) =>
    !document.catalogStatus || document.catalogStatus === "pending" || document.catalogStatus === "processing" ||
    (Boolean(document.deepRequestedAt) && (document.parseStatus === "pending" || document.parseStatus === "processing"));
  const hasCatalogWork = activeCaseDocuments.some(documentHasBackgroundWork) || workspaceDocuments.some(documentHasBackgroundWork);

  useEffect(() => {
    if (!authReady || !hasCatalogWork) return;
    let refreshing = false;
    const refreshCatalogState = async () => {
      if (refreshing) return;
      refreshing = true;
      try {
        const requests: Promise<unknown>[] = [
          refreshWorkspaceDocuments(),
          fetch("/api/v1/cases", { credentials: "include" }).then(async response => {
            if (response.ok) setCases(await response.json() as Case[]);
          }),
        ];
        if (activeCaseId) {
          requests.push(refreshActiveCaseDocuments(activeCaseId));
          requests.push(fetch(`/api/v1/cases/${encodeURIComponent(activeCaseId)}`, { credentials: "include" })
            .then(async response => {
              if (!response.ok) return;
              const updated = await response.json() as Case;
              setActiveCaseDetail(updated);
              setCases(current => current.map(item => item.id === updated.id ? { ...item, ...updated } : item));
            }));
        }
        await Promise.allSettled(requests);
      } finally {
        refreshing = false;
      }
    };
    const timer = window.setInterval(() => void refreshCatalogState(), 3000);
    return () => window.clearInterval(timer);
  }, [activeCaseId, authReady, hasCatalogWork, refreshActiveCaseDocuments, refreshWorkspaceDocuments]);

  const handleSelectCase = useCallback(async (caseId: string, resumeActiveSession = true) => {
    const isChangingCase = caseId !== activeCaseId;
    if (isChangingCase) {
      collapseCanvas();
      abort();
      reset();
      pendingSessionIdRef.current = null;
      setActiveSessionId(null);
      setChatMessages([]);
      setCanvasContentOverrides({});
      setCanvasSaveStatus("idle");
      // Immediately clear stale case data so the canvas home does not flicker old content
      setActiveCaseDocuments([]);
      setCaseArtifacts([]);
      setIsCaseDataLoading(true);
    }
    setActiveCaseId(caseId);
    setActiveCaseDetail(cases.find((item) => item.id === caseId) ?? null);
    setCaseLeftTab("info");
    setShellView("case");
    setFlowLauncherMode(null);
    try {
      const res = await fetch(`/api/v1/cases/${encodeURIComponent(caseId)}`, { credentials: "include" });
      if (res.ok) {
        const detail: Case = await res.json();
        setActiveCaseDetail(detail);
      }
      if (resumeActiveSession) {
        const activeSession = sessions.find((session) => session.caseId === caseId && session.isActive);
        if (activeSession && activeSession.id !== activeSessionId) {
          await handleSelectSession(activeSession.id);
        }
      }
    } catch {
      // non-blocking
    }
  }, [abort, activeCaseId, activeSessionId, cases, collapseCanvas, handleSelectSession, reset, sessions]);

  const handleLaunchFlow = useCallback((caseId: string, _flow: QuickFlow) => {
    // Choosing a case is navigation, not consent to send an AI request. The
    // user can review files and state the actual delivery instruction inside
    // the workspace before anything is submitted.
    void handleSelectCase(caseId, false);
  }, [handleSelectCase]);

  const handleOpenDashboardSession = useCallback((session: Session) => {
    void (async () => {
      if (session.id === activeSessionId && session.caseId === activeCaseId) {
        setShellView("case");
        return;
      }
      if (session.caseId) {
        await handleSelectCase(session.caseId, false);
      }
      await handleSelectSession(session.id);
    })();
  }, [activeCaseId, activeSessionId, handleSelectCase, handleSelectSession]);

  const handlePromotedGlobalSession = useCallback((caseId: string, sessionId: string) => {
    void (async () => {
      await Promise.all([
        refreshCasesAfterCatalogChange(),
        refreshSessions(false),
      ]);
      await handleSelectCase(caseId, false);
      await handleSelectSession(sessionId);
      void run("", sessionId, caseId);
    })();
  }, [handleSelectCase, handleSelectSession, refreshCasesAfterCatalogChange, refreshSessions, run]);

  // Workbench chat can also begin as a case-less conversation. When the backend
  // promotes a model-confirmed canvas flow, adopt that case without aborting the
  // active task; this preserves its streaming canvas and gives it a stable home.
  useEffect(() => {
    const promoted = state.promotedCase;
    if (!promoted || adoptedPromotedCaseRef.current === promoted.id) return;
    adoptedPromotedCaseRef.current = promoted.id;

    const sessionId = state.sessionId ?? activeSessionId;
    setActiveCaseId(promoted.id);
    setActiveCaseDetail(cases.find((item) => item.id === promoted.id) ?? null);
    setShellView("case");
    setCanvasDismissed(false);
    if (sessionId) {
      setActiveSessionId(sessionId);
      setSessions((current) => current.map((session) =>
        session.id === sessionId ? { ...session, caseId: promoted.id } : session
      ));
    }
    void Promise.all([refreshCasesAfterCatalogChange(), refreshSessions(false)]);
  }, [activeSessionId, cases, refreshCasesAfterCatalogChange, refreshSessions, state.promotedCase, state.sessionId]);

  const handleCancelTask = useCallback(async () => {
    if (state.taskId) {
      await fetch(`/api/v1/legal/tasks/${encodeURIComponent(state.taskId)}/cancel`, {
        method: "POST",
        credentials: "include",
      }).catch(() => null);
      abort();
      void refreshSessions(true);
      return;
    }
    const sessionId = state.sessionId || (activeSessionId && !activeSessionId.startsWith("pending_") ? activeSessionId : null);
    if (sessionId) {
      await fetch(`/api/v1/legal/sessions/${encodeURIComponent(sessionId)}/cancel`, {
        method: "POST",
        credentials: "include",
      }).catch(() => null);
    }
    abort();
    void refreshSessions(true);
  }, [abort, activeSessionId, refreshSessions, state.sessionId, state.taskId]);


  const activeCanvasContent = useMemo(() => {
    if (!activeCanvasMsgId) return null;
    return chatMessages.find(m => m.id === activeCanvasMsgId)?.canvasContent ?? null;
  }, [activeCanvasMsgId, chatMessages]);
  const latestHistoryCanvasMessage = useMemo(() => {
    for (let i = chatMessages.length - 1; i >= 0; i -= 1) {
      const message = chatMessages[i];
      if (message?.canvasContent) return message;
    }
    return null;
  }, [chatMessages]);
  const latestHistoryCanvasContent = latestHistoryCanvasMessage?.canvasContent ?? null;

  const normalizedStateIntent = normalizeCanvasIntent(state.canvasIntent);
  const effectiveDraft = selectCanvasDraftFromVfs(state.vfsFiles, normalizedStateIntent, state.draft);
  const pendingDraftMarkerId = useMemo(() => findLastUnboundDraftReadyMessageId(chatMessages), [chatMessages]);
  const hasHistoryCanvas = latestHistoryCanvasContent !== null;
  const hasStreamingCanvasSignal = state.isStreaming && (
    !!state.canvasIntent || !!effectiveDraft || state.agentStatus === "drafter"
  );
  const hasDoneCanvasSignal = !state.isStreaming && state.agentStatus === "done" && (
    !!state.canvasIntent || !!effectiveDraft
  );
  const hasLiveCanvasSignal = hasStreamingCanvasSignal || hasDoneCanvasSignal;
  useEffect(() => {
    if (hasLiveCanvasSignal) {
      setCanvasDismissed(false);
      setActiveSourceDocument(null);
    }
  }, [hasLiveCanvasSignal]);
  const hasCanvasAvailable = hasStreamingCanvasSignal || hasDoneCanvasSignal || activeCanvasMsgId !== null || hasHistoryCanvas;
  const showCanvas = !canvasDismissed && hasCanvasAvailable;
  const sourcesContent = state.vfsFiles["facts.txt"] ?? "";
  // Source document text for translation left pane (emitted by backend when doing translation)
  const sourceDocText = normalizeCanvasText(state.vfsFiles["source.txt"] ?? "");
  const liveSegments = hasSegments(state.segments)
    ? state.segments
    : parseSegments(state.vfsFiles["segments.json"]);
  const liveDraftSegments = hasDraftSegments(state.draftSegments)
    ? state.draftSegments
    : parseDraftSegments(state.vfsFiles["draft_segments.json"]);
  const liveCanvasContent: CanvasContent = {
    intent: normalizeCanvasIntent(state.canvasIntent ?? ""),
    draft: effectiveDraft,
    sourceDocText,
    vfsFiles: state.vfsFiles,
    segments: liveSegments,
    draftSegments: liveDraftSegments,
  };
  const canvasPresentation = resolveCanvasPresentation({
    activeCanvasId: activeCanvasMsgId,
    pendingDraftMarkerId,
    latestHistoryCanvasId: latestHistoryCanvasMessage?.id ?? null,
    hasStreamingCanvasSignal,
    hasDoneCanvasSignal,
    isParagraphRevision: submittedCanvasParagraphContext !== null,
  });
  const shouldUseLiveCanvas = canvasPresentation.shouldUseLiveCanvas;
  const baseCanvasContent = activeCanvasContent ?? (shouldUseLiveCanvas ? liveCanvasContent : latestHistoryCanvasContent);
  const currentCanvasKey = canvasPresentation.currentCanvasKey;
  const currentCanvasMessage = currentCanvasKey
    ? chatMessages.find(m => m.id === currentCanvasKey) ?? null
    : null;
  const canvasStorageKey = currentCanvasKey
    ? `${activeSessionId ?? state.sessionId ?? activeCaseId ?? "local"}:${currentCanvasKey}`
    : null;
  const canvasOverride = canvasStorageKey ? canvasContentOverrides[canvasStorageKey] : null;
  const canvasPanelContent: CanvasContent = useMemo(() => {
    const base = canvasOverride ?? baseCanvasContent ?? liveCanvasContent;
    // A selected-paragraph request has its own stream lifecycle. Never merge
    // partial/replayed task VFS into the mounted translation artifact while it runs.
    if (submittedCanvasParagraphContext) return base;
    // A persisted artifact owns its own VFS snapshot. Merging the latest task's
    // VFS into it can replace a completed product with another task's empty or
    // partial translation checkpoint.
    if (!base || !shouldUseLiveCanvas || Object.keys(state.vfsFiles).length === 0) return base;

    // If the user has made local edits (canvasOverride), those files must take precedence
    // over the agent's live state to prevent edits (e.g. translation_edits.json) from being clobbered.
    const mergedVfs = canvasOverride
      ? { ...state.vfsFiles, ...(base.vfsFiles || {}) }
      : { ...(base.vfsFiles || {}), ...state.vfsFiles };

    return {
      ...base,
      vfsFiles: mergedVfs
    };
  }, [canvasOverride, baseCanvasContent, liveCanvasContent, shouldUseLiveCanvas, state.vfsFiles, submittedCanvasParagraphContext]);
  // Lazy loading of source document texts for opened canvas artifacts
  const [fetchingLazyDocs, setFetchingLazyDocs] = useState<Set<string>>(new Set());
  useEffect(() => {
    if (showCanvas && baseCanvasContent?.sourceDocText?.startsWith("__LAZY_DOC__:")) {
      const docId = baseCanvasContent.sourceDocText.slice(13);
      if (fetchingLazyDocs.has(docId)) return;
      
      setFetchingLazyDocs(prev => new Set(prev).add(docId));
      fetch(`/api/v1/documents/${encodeURIComponent(docId)}/text?parseMode=default`, { credentials: "include" })
        .then(async (response) => {
          if (!response.ok) return "";
          const payload = await response.json() as { text?: string };
          return normalizeCanvasText(payload.text ?? "");
        })
        .then(text => {
          setChatMessages(prev => prev.map(m => {
            if (m.canvasContent?.sourceDocText === baseCanvasContent.sourceDocText) {
              return { ...m, canvasContent: { ...m.canvasContent, sourceDocText: text } };
            }
            return m;
          }));
        })
        .finally(() => {
          setFetchingLazyDocs(prev => {
            const next = new Set(prev);
            next.delete(docId);
            return next;
          });
        });
    }
  }, [showCanvas, baseCanvasContent, fetchingLazyDocs]);

  // Poll active session messages/VFS when QA is in progress in the background
  useEffect(() => {
    if (!activeSessionId || state.isStreaming) return;

    const isQaInProgress = canvasPanelContent?.draftSegments?.__qaStatus?.status === "in_progress";
    if (!isQaInProgress) return;

    const intervalId = setInterval(async () => {
      try {
        const res = await fetch(`/api/v1/sessions/${encodeURIComponent(activeSessionId)}/messages`, { credentials: "include" });
        if (!res.ok) return;
        const data: SessionMessagePayload[] = await res.json();
        
        let latestVfsFiles: Record<string, string> | null = null;
        for (let i = data.length - 1; i >= 0; i--) {
          const m = data[i]!;
          if (m.role === "assistant" && m.content?.includes("__DRAFT_READY__")) {
            const vfsLine = m.content.split("\n").find(l => l.startsWith("__VFS_FILES__:"));
            const vfsRefLine = m.content.split("\n").find(l => l.startsWith("__VFS_REF__:"));
            let files: Record<string, string> = {};
            if (vfsLine) files = decodeCanvasFiles(vfsLine.slice("__VFS_FILES__:".length).trim());
            else if (vfsRefLine) {
              const payloadResponse = await fetch(
                `/api/v1/sessions/${encodeURIComponent(activeSessionId)}/canvas/${encodeURIComponent(m.id)}`,
                { credentials: "include" },
              );
              if (payloadResponse.ok) {
                const payload = await payloadResponse.json() as { files?: Record<string, string> };
                files = payload.files ?? {};
              }
            }
            if (Object.keys(files).length > 0) {
              const draftSegs = parseDraftSegments(files["draft_segments.json"]);
              if (draftSegs?.__qaStatus?.status !== "in_progress") {
                latestVfsFiles = files;
                break;
              }
            }
          }
        }

        if (latestVfsFiles) {
          clearInterval(intervalId);
          await handleSelectSession(activeSessionId);
        }
      } catch (err) {
        // non-blocking
      }
    }, 4000);

    return () => {
      clearInterval(intervalId);
    };
  }, [activeSessionId, state.isStreaming, canvasPanelContent?.draftSegments?.__qaStatus?.status]); // eslint-disable-line react-hooks/exhaustive-deps

  const handleCanvasDraftChange = useCallback(async (patch: TranslationCanvasPatch) => {
    if (!currentCanvasKey || !canvasStorageKey) return false;

    setCanvasContentOverrides(prev => {
      const previous = prev[canvasStorageKey] ?? canvasPanelContent;
      return {
        ...prev,
        [canvasStorageKey]: {
          ...previous,
          draft: patch.draft,
          draftSegments: patch.draftSegments ?? previous.draftSegments,
          vfsFiles: patch.vfsFiles ?? previous.vfsFiles,
        },
      };
    });

    setChatMessages(prev => prev.map((message) => {
      if (message.id !== currentCanvasKey || !message.canvasContent) return message;
      return {
        ...message,
        canvasContent: {
          ...message.canvasContent,
          draft: patch.draft,
          draftSegments: patch.draftSegments ?? message.canvasContent.draftSegments,
          vfsFiles: patch.vfsFiles ?? message.canvasContent.vfsFiles,
        },
      };
    }));

    const sessionIdForPatch = activeSessionId ?? state.sessionId;
    if (!sessionIdForPatch) {
      setCanvasSaveStatus("error");
      return false;
    }

    const requestId = ++canvasSaveRequestRef.current;
    setCanvasSaveStatus("saving");
    const requestBody = JSON.stringify({
      messageId: currentCanvasMessage?.persistedMessageId,
      intent: canvasPanelContent.intent,
      draft: patch.draft,
      vfsFiles: patch.vfsFiles,
    });
    const persistPatch = async (): Promise<boolean> => {
      const retryDelays = [350, 1000, 2200];
      try {
        for (let attempt = 0; attempt <= retryDelays.length; attempt += 1) {
          const res = await fetch(`/api/v1/sessions/${encodeURIComponent(sessionIdForPatch)}/canvas`, {
            method: "PATCH",
            credentials: "include",
            headers: { "Content-Type": "application/json" },
            body: requestBody,
          });
          if (res.ok) {
            const payload = await res.json() as { messageId?: string };
            const persistedMessageId = payload?.messageId;
            if (persistedMessageId && currentCanvasKey) {
              setChatMessages(prev => prev.map((message) =>
                message.id === currentCanvasKey ? { ...message, persistedMessageId } : message
              ));
            }
            if (requestId === canvasSaveRequestRef.current) setCanvasSaveStatus("saved");
            return true;
          }

          const retryable = res.status === 404
            || res.status === 409
            || res.status === 425
            || res.status === 429
            || res.status >= 500;
          if (!retryable || attempt === retryDelays.length) {
            throw new Error(`canvas_save_${res.status}`);
          }
          await new Promise<void>(resolve => window.setTimeout(resolve, retryDelays[attempt]));
        }
        return false;
      } catch {
        if (requestId === canvasSaveRequestRef.current) setCanvasSaveStatus("error");
        return false;
      }
    };

    const queuedSave = canvasSaveQueueRef.current.then(persistPatch, persistPatch);
    canvasSaveQueueRef.current = queuedSave.then(() => undefined, () => undefined);
    return queuedSave;
  }, [activeSessionId, state.sessionId, currentCanvasKey, canvasStorageKey, canvasPanelContent, currentCanvasMessage?.persistedMessageId]);

  const handleCloseCanvas = collapseCanvas;

  const handleViewCanvas = useCallback(async (msgId: string, preferredArtifactId?: string | null) => {
    setShellView("case");
    setCanvasSaveStatus("idle");
    setActiveSourceDocument(null);
    const target = chatMessages.find((message) => message.id === msgId);
    if (!target?.canvasContent) {
      setActiveCanvasMsgId(msgId);
      setCanvasDismissed(false);
      return;
    }

    let hydratedCanvases: CanvasContent[];
    if (target.canvasContent.lazyVfsRef && target.persistedMessageId && activeSessionId) {
      try {
        const response = await fetch(
          `/api/v1/sessions/${encodeURIComponent(activeSessionId)}/canvas/${encodeURIComponent(target.persistedMessageId)}`,
          { credentials: "include" },
        );
        if (!response.ok) throw new Error(`canvas_payload_${response.status}`);
        const payload = await response.json() as { files?: Record<string, string> };
        hydratedCanvases = hydrateCanvasContentsFromFiles(target.canvasContent, payload.files ?? {});
      } catch {
        hydratedCanvases = [target.canvasContent];
      }
    } else {
      hydratedCanvases = hydrateLazyCanvasContents(target.canvasContent);
    }
    const preferredCanvasIndex = preferredTranslationCanvasIndex(hydratedCanvases, preferredArtifactId);
    const firstCanvas = hydratedCanvases[preferredCanvasIndex] ?? hydratedCanvases[0] ?? target.canvasContent;
    const nextActiveId = hydratedCanvases.length > 1
      ? `${msgId}_${firstCanvas.translationDocId ?? preferredCanvasIndex}`
      : msgId;

    setChatMessages(prev => prev.flatMap((message) => {
      if (message.id !== msgId) return [message];
      if (hydratedCanvases.length <= 1) {
        const canvasContent = message.canvasContent ?? target.canvasContent;
        return canvasContent
          ? [{ ...message, canvasContent: hydrateLazyCanvasContent(canvasContent) }]
          : [message];
      }
      return hydratedCanvases.map((canvas, index) => ({
        ...message,
        id: `${msgId}_${canvas.translationDocId ?? index}`,
        canvasContent: canvas,
      }));
    }));
    setActiveCanvasMsgId(nextActiveId);
    setCanvasDismissed(false);
  }, [activeSessionId, chatMessages]);

  const handleViewDocument = useCallback((document: WorkspaceDocument) => {
    if (document.sessionId && document.persistedMessageId) {
      if (document.sessionId === activeSessionId) {
        const localMsg = chatMessages.find(m => m.persistedMessageId === document.persistedMessageId);
        if (localMsg) {
          setRequestedArtifactId(document.artifactId ?? null);
          handleViewCanvas(localMsg.id, document.artifactId);
          return;
        }
      }
      void handleSelectSession(document.sessionId, {
        messageId: document.persistedMessageId,
        artifactId: document.artifactId,
      });
      return;
    }
    setRequestedArtifactId(document.artifactId ?? null);
    handleViewCanvas(document.messageId);
  }, [activeSessionId, chatMessages, handleSelectSession, handleViewCanvas]);

  const handlePreviewSource = useCallback((document: CaseDocument) => {
    setShellView("case");
    setActiveSourceDocument(document);
    setRequestedArtifactId(null);
  }, []);

  const handleToggleCanvas = useCallback(() => {
    if (canvasDismissed && !activeCanvasMsgId && latestHistoryCanvasMessage?.id) {
      handleViewCanvas(latestHistoryCanvasMessage.id);
      return;
    }
    setCanvasDismissed(v => !v);
  }, [activeCanvasMsgId, canvasDismissed, handleViewCanvas, latestHistoryCanvasMessage?.id]);

  /** When streaming completes, bind the canvas to the latest assistant message.
   *
   * Key design decisions:
   *  1. Uses the pending marker id (derived from chat messages) as a trigger so
   *     late-arriving __DRAFT_READY__ markers still get bound after state settles.
   *  2. Binds only the LAST unbound __DRAFT_READY__ message so
   *     multiple canvases in the same session each get their own content.
   *  3. Prefers vfsFiles["draft.txt"] (one-shot full content from vfs_update
   *     event) over state.draft (chunk-assembled) to avoid truncation bugs.
  */
  useEffect(() => {
    const fullDraft = selectCanvasDraftFromVfs(state.vfsFiles, normalizedStateIntent, state.draft);
    if (!submittedCanvasParagraphContext && state.agentStatus === "done" && !state.isStreaming && pendingDraftMarkerId && fullDraft) {
      const intent = normalizeCanvasIntent(state.canvasIntent ?? "");
      const srcDocText = state.vfsFiles["source.txt"] ?? "";
      const segments = hasSegments(state.segments)
        ? state.segments
        : parseSegments(state.vfsFiles["segments.json"]) ?? [];
      const draftSegments = hasDraftSegments(state.draftSegments)
        ? state.draftSegments
        : parseDraftSegments(state.vfsFiles["draft_segments.json"]) ?? {};
      const vfsFiles = state.vfsFiles ?? {};
      const translationCanvases = intent === "translation"
        ? buildTranslationCanvasContents(vfsFiles, intent)
        : [];
      const translationMetadata = intent === "translation"
        ? getTranslationArtifactMetadata(vfsFiles)
        : {};

      setChatMessages(prev => {
        const hasTarget = prev.some((m) => m.id === pendingDraftMarkerId);
        if (!hasTarget) return prev;
        if (translationCanvases.length > 0) {
          return prev.flatMap((m) => {
            if (m.id !== pendingDraftMarkerId) return [m];
            return translationCanvases.map((canvas, index) => ({
              ...m,
              id: `${pendingDraftMarkerId}_${canvas.translationDocId ?? index}`,
              canvasContent: canvas,
            }));
          });
        }
        return prev.map((m) =>
          m.id === pendingDraftMarkerId
            ? {
                ...m,
                canvasContent: {
                  intent,
                  title: translationMetadata.title,
                  draft: fullDraft,
                  sourceDocText: srcDocText,
                  vfsFiles,
                  segments,
                  draftSegments,
                },
              }
            : m,
        );
      });
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.agentStatus, state.isStreaming, state.draft, state.canvasIntent, state.vfsFiles, state.segments, state.draftSegments, normalizedStateIntent, pendingDraftMarkerId, submittedCanvasParagraphContext]);

  const activeCase = activeCaseDetail ?? cases.find((item) => item.id === activeCaseId) ?? null;
  const resolvedCanvasParagraphRevisionContext = state.canvasParagraphRevision?.context ?? submittedCanvasParagraphContext;
  const activeCanvasParagraphRevision: PendingCanvasParagraphRevision | null = state.canvasParagraphRevision && resolvedCanvasParagraphRevisionContext
    ? {
        revisedText: state.canvasParagraphRevision.revisedText,
        rationale: state.canvasParagraphRevision.rationale,
        context: resolvedCanvasParagraphRevisionContext,
      }
    : null;
  const dismissCanvasParagraphRevision = useCallback(() => {
    clearCanvasParagraphRevision();
    setSubmittedCanvasParagraphContext(null);
    setCanvasParagraphContext(null);
  }, [clearCanvasParagraphRevision]);
  const activeCaseSessionList = activeCaseId ? caseSessions(activeCaseId, sessions) : [];
  const activeWorkspaceDocuments = useMemo(() => {
    const indexed = caseArtifacts.map((artifact): WorkspaceDocument => ({
      key: artifact.id,
      messageId: artifact.messageId,
      persistedMessageId: artifact.messageId,
      sessionId: artifact.sessionId,
      artifactId: artifact.artifactId,
      title: artifact.title,
      summary: artifact.summary,
      kind: artifact.kind,
      createdAt: artifact.createdAt,
      sessionTitle: artifact.sessionTitle,
    }));
    const currentSessionIndexed = indexed.filter(item => item.sessionId === activeSessionId);
    const indexedMessageIds = new Set(currentSessionIndexed.map((item) => item.persistedMessageId));
    const indexedArtifactIds = new Set(currentSessionIndexed.map((item) => item.artifactId).filter(Boolean));
    const indexedArtifactIdentities = new Set(currentSessionIndexed.map(workspaceArtifactIdentity));
    const live = buildWorkspaceDocuments(chatMessages).filter((item) => {
      const message = chatMessages.find((candidate) => candidate.id === item.messageId);
      if (message?.persistedMessageId && indexedMessageIds.has(message.persistedMessageId)) return false;
      if (item.artifactId && indexedArtifactIds.has(item.artifactId)) return false;
      return !indexedArtifactIdentities.has(workspaceArtifactIdentity(item));
    });
    return [...live, ...indexed];
  }, [activeSessionId, caseArtifacts, chatMessages]);
  const navItems: Array<{ id: Exclude<ShellView, "case">; label: string; icon: ReactNode }> = [
    { id: "dashboard", label: "仪表台", icon: <Activity size={15} /> },
    { id: "cases", label: "案件库", icon: <FolderOpen size={15} /> },
    { id: "filecenter", label: "文件中心", icon: <FileText size={15} /> },
    { id: "knowledge", label: "知识库", icon: <BookOpen size={15} /> },
  ];
  const renderMainSurface = () => {
    if (shellView === "dashboard") {
      return (
        <DashboardSurface
          userName={userName}
          cases={cases}
          sessions={sessions}
          documents={workspaceDocuments}
          documentsLoading={workspaceDocumentsLoading}
          loading={isSidebarLoading || isSessionLoading}
          terminologyCount={terminology.terms.length}
          terminologyLoading={terminology.status === "idle" || terminology.status === "loading"}
          sessionTaskStatus={sessionTaskStatus}
          onNavigate={navigateToShell}
          onOpenCase={handleSelectCase}
          onOpenSession={handleOpenDashboardSession}
          onStartFlow={setFlowLauncherMode}
        />
      );
    }
    if (shellView === "cases") {
      return <CaseLibrarySurface cases={cases} onOpenCase={handleSelectCase} onCreateCase={handleNewCase} />;
    }
    if (shellView === "filecenter") {
      return (
        <FileCenterSurface
          cases={cases}
          documents={workspaceDocuments}
          loading={workspaceDocumentsLoading}
          onOpenCase={handleSelectCase}
          onLinkDocument={handleWorkspaceDocumentLink}
          onBatchImport={handleBatchDocumentImport}
          onArchiveImport={handleArchiveImport}
          onArchiveUnlock={handleArchiveUnlock}
          onArchiveCancel={handleArchiveCancel}
          onPreviewDocument={handlePreviewSource}
          onDeepParse={handleDeepParse}
          onRetryCatalog={handleRetryCatalog}
          onReviewCatalog={handleReviewCatalog}
        />
      );
    }
    if (shellView === "knowledge") {
      return <KnowledgeFullView />;
    }
    return null;
  };

  if (!authReady) {
    return (
      <main className="fm-auth-gate" aria-live="polite" aria-busy="true">
        <Loader2 size={24} aria-hidden="true" />
        <span>正在验证登录状态…</span>
      </main>
    );
  }

  return (
    <div className="fm-app">
      <header className="fm-topbar">
        <button className="fm-brand" onClick={() => navigateToShell("dashboard")} aria-label="回到仪表台">
          <span className="fm-brand-mark">FM</span>
          <span className="fm-brand-name">FlowMind</span>
          <span className="fm-brand-badge">{text.logoBadge}</span>
        </button>
        <nav className="fm-topnav" aria-label="主导航">
          {navItems.map((item) => {
            const active = shellView === item.id || (shellView === "case" && item.id === "cases");
            return (
              <button key={item.id} className={active ? "active" : ""} onClick={() => navigateToShell(item.id)}>
                {item.icon}
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>
        <div className="fm-top-actions">
          {state.isStreaming && <button className="fm-danger-btn" onClick={() => void handleCancelTask()}>停止</button>}
          <button className="fm-version-btn" onClick={() => setIsReleaseNotesOpen(true)} title="版本更新">
            <Bell size={14} />
            <span>{CURRENT_VERSION}</span>
          </button>
          <div className="fm-user-menu-wrap">
            <button className="fm-user-pill" onClick={() => setShowUserMenu((value) => !value)}>
              <span className="fm-user-avatar">{userName.slice(0, 2).toUpperCase()}</span>
              <span className="fm-user-meta">
                <strong>{userName}</strong>
                <em>{userRole === "user" ? text.patentLawyer : userRole}</em>
              </span>
            </button>
            {showUserMenu && (
              <div className="fm-user-popover">
                <button onClick={handleLogout}><LogOut size={14} /> 退出登录</button>
              </div>
            )}
          </div>
        </div>
      </header>

      {shellView === "case" ? (
        <main className="fm-case-view">
          <div className="fm-case-topbar">
            <button className="fm-back-btn" onClick={() => navigateToShell("dashboard")}>
              <ArrowLeft size={15} />
              仪表台
            </button>
            <div className="fm-crumb">案件库 / <b>{activeCase?.title || "未选择案件"}</b></div>
            <div className="fm-case-top-spacer" />
            {activeCase?.deadlineAt && (
              <span className={`fm-badge ${caseTone(activeCase)}`}>
                答复期限剩余 {daysUntil(activeCase.deadlineAt) ?? "-"} 天 · {formatDate(activeCase.deadlineAt)}
              </span>
            )}
            <span className={`fm-status-pill ${caseTone(activeCase)}`}>{caseWorkflowLabel(activeCase)}</span>
            <button className="fm-case-command" onClick={handleNewChat}><Plus size={14} /> 新会话</button>
            {hasCanvasAvailable && (
              <span className={`fm-save-state ${canvasSaveStatus}`} title={canvasSaveStatus === "error" ? "草稿仍保留在当前页面；再次编辑会自动重试同步" : undefined}>
                <Save size={13} />
                {canvasSaveStatus === "saving" ? "草稿同步中" : canvasSaveStatus === "error" ? "草稿未同步" : canvasSaveStatus === "saved" ? "草稿已同步" : "草稿自动同步"}
              </span>
            )}
          </div>

          <div className="fm-case-columns" style={{ "--fm-ai-panel-width": `${aiPanelWidth}px` } as CSSProperties}>
            <CaseLeftPanel
              activeTab={caseLeftTab}
              setActiveTab={setCaseLeftTab}
              activeCase={activeCase}
              docs={activeCaseDocuments}
              sessions={activeCaseSessionList}
              workspaceDocuments={activeWorkspaceDocuments}
              activeSessionId={activeSessionId}
              sessionTaskStatus={sessionTaskStatus}
              onSelectSession={handleSelectSession}
              onViewDocument={handleViewDocument}
              onPreviewSource={handlePreviewSource}
              onUpdateTimeline={handleUpdateCaseTimeline}
            />

            <section className="fm-case-middle">
              {activeSourceDocument ? (
                <SourceDocumentPreview document={activeSourceDocument} onClose={() => setActiveSourceDocument(null)} />
              ) : showCanvas ? (
                <div className="fm-canvas-stage">
                  <ArtifactsPanel
                    caseId={activeCaseId}
                    documentKey={currentCanvasKey}
                    requestedArtifactId={requestedArtifactId}
                    draft={canvasPanelContent.draft ?? ""}
                    sources={sourcesContent}
                    sourceDocText={canvasPanelContent.sourceDocText ?? sourceDocText}
                    segments={canvasPanelContent.segments ?? state.segments}
                    draftSegments={canvasPanelContent.draftSegments ?? state.draftSegments}
                    translationProgress={state.translationProgress}
                    isGenerating={canvasPresentation.isCanvasGenerating}
                    canvasIntent={normalizeCanvasIntent(canvasPanelContent.intent ?? state.canvasIntent)}
                    onClose={handleCloseCanvas}
                    vfsFiles={canvasPanelContent.vfsFiles ?? state.vfsFiles}
                    onDiscuss={handleCanvasDiscuss}
                    paragraphRevisionPending={state.isStreaming ? submittedCanvasParagraphContext : null}
                    paragraphRevision={activeCanvasParagraphRevision}
                    onDismissParagraphRevision={dismissCanvasParagraphRevision}
                    saveStatus={canvasSaveStatus}
                    onCanvasDraftChange={handleCanvasDraftChange}
                    onTranslationDraftChange={handleCanvasDraftChange}
                  />
                </div>
              ) : (
                <CaseCanvasHome
                  activeCase={activeCase}
                  docs={activeCaseDocuments}
                  sessions={activeCaseSessionList}
                  workspaceDocuments={activeWorkspaceDocuments}
                  isLoading={isCaseDataLoading}
                  onViewDocument={handleViewDocument}
                  onPreviewSource={handlePreviewSource}
                />
              )}
            </section>

            <div
              className="fm-ai-panel-resizer"
              role="separator"
              aria-label="调整 AI 助手宽度"
              aria-orientation="vertical"
              tabIndex={0}
              onPointerDown={handleAiPanelResizeStart}
              onKeyDown={handleAiPanelResizeKeyDown}
            />

            <aside className="fm-ai-panel">
              <ChatColumn
                statusEvents={state.statusEvents}
                toolEvents={state.toolEvents}
                processingEvents={state.processingEvents}
                isStreaming={state.isStreaming}
                agentStatus={state.agentStatus}
                draft={effectiveDraft}
                directReply={state.directReply}
                visibleReply={state.visibleReply}
                error={state.error}
                suggestions={intentCards}
                hasDraft={hasCanvasAvailable}
                activeConvId={activeSessionId}
                activeCaseId={activeCaseId}
                contextDocument={activeSourceDocument ? {
                  caseId: activeSourceDocument.caseId,
                  docId: activeSourceDocument.id,
                  filename: activeSourceDocument.filename,
                } : null}
                messages={chatMessages}
                setMessages={setChatMessages}
                onSubmit={(query, caseId, revisionContext) => handleSubmit(query, caseId, false, revisionContext)}
                onDocumentsChanged={handleDocumentsChanged}
                onAbort={() => void handleCancelTask()}
                onToggleCanvas={handleToggleCanvas}
                onViewCanvas={handleViewCanvas}
                canvasDismissed={canvasDismissed}
                oaOptions={state.oaOptions}
                oaOptionsLoading={state.oaOptionsLoading}
                currentStage={state.currentStage}
                sessionLoading={isSessionLoading}
                canvasParagraphContext={canvasParagraphContext}
                paragraphRevisionRequestActive={submittedCanvasParagraphContext !== null}
                onClearCanvasParagraphContext={() => setCanvasParagraphContext(null)}
                terminologyPreflight={state.terminologyPreflight}
                onConfirmTerminology={confirmTerminology}
                taskStatus={state.taskStatus ?? toAgentTaskStatus(activeSessionId ? sessionTaskStatus[activeSessionId] : undefined)}
                text={messages.chatColumn}
              />
            </aside>
          </div>
        </main>
      ) : (
        renderMainSurface()
      )}

      {shellView !== "case" && (
        <GlobalAiEntry
          mode={flowLauncherMode}
          cases={cases}
          documents={workspaceDocuments}
          chatText={messages.chatColumn}
          onModeChange={setFlowLauncherMode}
          onClose={() => setFlowLauncherMode(null)}
          onLaunch={handleLaunchFlow}
          onPrepareCase={(caseId) => { void handleSelectCase(caseId); }}
          onCreateCase={handleNewCase}
          onPromotedCase={handlePromotedGlobalSession}
        />
      )}

      <ReleaseNotesModal
        isOpen={isReleaseNotesOpen}
        onClose={() => setIsReleaseNotesOpen(false)}
        currentVersion={CURRENT_VERSION}
        notes={RELEASE_NOTES}
      />
    </div>
  );
}
