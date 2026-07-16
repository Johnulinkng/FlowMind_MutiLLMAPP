"use client";

import { useState, useRef, useCallback, useEffect, useMemo } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type { AgentStatusEvent, AgentStatus, ToolEvent, OaOptionsEvent, OaOptionItem, ProcessingStageEvent } from "@/hooks/useAgentStream";
import { stripPageBreakMarkers } from "@/lib/page-breaks";
import { extractOaOptionsFromText, extractOaSelectedOptionFromText } from "@/lib/oa-options";
import { preprocessMarkdownMath } from "@/lib/format";
import { buildCanvasParagraphRevisionQuery, type CanvasParagraphContext } from "@/lib/canvas-revision";
import { boundDocumentPreview, DOCUMENT_PREVIEW_CHAR_LIMIT } from "@/lib/document-preview";
import type { ChatMsg } from "./chat-types";
import { MarkdownCodeBlock } from "./markdown-code";
import { BookOpen, Check, Sparkles, X } from "lucide-react";

interface Suggestion { label: string; body: string; }

type FilePreviewStatus = "idle" | "processing" | "success" | "failed" | "load_error";

type DocumentTextErrorPayload = {
  code?: string;
  message?: string;
};

type LanguageCode = "zh" | "en" | "ja" | "ko";
type LanguageTermMap = Partial<Record<LanguageCode, string>>;

type SourceTermCandidate = {
  id: string;
  selected: boolean;
  sourceLanguage: LanguageCode;
  targetLanguage: LanguageCode;
  sourceTerm: string;
  targetTerm: string;
  terms: LanguageTermMap;
  zh?: string;
  en?: string;
  ja?: string;
  ko?: string;
  confidence?: number;
  frequency?: number;
  context?: string;
  reason?: string;
};

type PendingPreflightSubmit = {
  queryWithContext: string;
  usedCaseId?: string;
};

type UploadedFileState = { file: File; uri?: string; error?: boolean };

type TerminologyPreflightState =
  | { status: "idle" }
  | { status: "checking"; message: string }
  | { status: "notice"; title: string; message: string }
  | { status: "review"; candidates: SourceTermCandidate[] }
  | { status: "saving"; candidates: SourceTermCandidate[] };

const FILE_PREVIEW_RETRY_INTERVAL_MS = 1500;
const FILE_PREVIEW_MAX_RETRIES = 40;
// Terminology preflight is a convenience layer. It should never hold a large
// translation hostage while OCR is still warming up.
const TERMINOLOGY_PREFLIGHT_MAX_DOC_ATTEMPTS = 12;
const TERMINOLOGY_PREFLIGHT_RETRY_MS = 2000;
const TERMINOLOGY_PREFLIGHT_SKIP_FILE_BYTES = 2 * 1024 * 1024;
const UPLOAD_REQUEST_TIMEOUT_MS = 120000;
// Backstop only: the extraction LLM call runs after the source is parsed and can
// legitimately take 20-40s. This timeout guards against a hung/failed call and
// is intentionally generous.
const TERMINOLOGY_EXTRACTION_TIMEOUT_MS = 180000;

function shouldSkipTerminologyPreflight(uploadedFiles: UploadedFileState[], uploadedUrls: string[]): boolean {
  if (uploadedUrls.length !== 1) return uploadedUrls.length > 1;
  return uploadedFiles.some((item) => item.file.size > TERMINOLOGY_PREFLIGHT_SKIP_FILE_BYTES);
}

async function fetchWithTimeout(input: RequestInfo | URL, init: RequestInit, timeoutMs: number): Promise<Response> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(input, { ...init, signal: controller.signal });
  } finally {
    window.clearTimeout(timer);
  }
}

type ChatColumnText = {
  stepSupervisor: string;
  stepResearcher: string;
  stepDrafter: string;
  stepAssistant: string;
  stepDone: string;
  stepError: string;
  filesAttached: string;
  attachedDocuments: string;
  draftReady: string;
  errorLabel: string;
  drafting: string;
  uploading: string;
  dropUpload: string;
  processingPlaceholder: string;
  inputPlaceholder: string;
  removeFile: string;
  attachFile: string;
  send: string;
  copy: string;
  copied: string;
  inputHint: string;
  emptyTitle: string;
  emptyDesc: string;
  compactAssistantDesc?: string;
  compactAssistantQa?: string;
  compactAssistantFiles?: string;
  compactAssistantFootnote?: string;
  thinkingProcessing: string;
  progressWorking: string;
  progressOrganizing: string;
  progressIntentClassifying: string;
  progressFileParsing: string;
  progressTranslation: string;
  progressOaPlanning: string;
  progressBusinessProcessing: string;
  progressReplyGeneration: string;
  progressTranslationDone: string;
  progressGenerationDone: string;
  progressFailed: string;
  dropZoneLabel: string;
  dropZoneHint: string;
  dropZoneActive: string;
};

interface ChatColumnProps {
  variant?: "workbench" | "compact";
  statusEvents: AgentStatusEvent[];
  toolEvents: ToolEvent[];
  /** All processing stage events for Execution Trace rendering */
  processingEvents?: ProcessingStageEvent[];
  isStreaming: boolean;
  agentStatus: AgentStatus;
  draft: string;
  directReply: string;
  visibleReply: string;
  error: string | null;
  suggestions: Suggestion[];
  hasDraft: boolean;
  activeConvId: string | null;
  activeCaseId: string | null;
  messages: ChatMsg[];
  setMessages: React.Dispatch<React.SetStateAction<ChatMsg[]>>;
  onSubmit: (query: string, caseId?: string, canvasContext?: CanvasParagraphContext) => void;
  onDocumentsChanged?: () => void;
  onAbort?: () => void;
  onToggleCanvas?: () => void;
  /** View canvas for a specific historical message */
  onViewCanvas?: (msgId: string) => void;
  canvasDismissed?: boolean;
  /** OA interactive strategy options from stream */
  oaOptions?: OaOptionsEvent | null;
  /** True while the oa_options JSON block is still being streamed */
  oaOptionsLoading?: boolean;
  currentStage?: ProcessingStageEvent | null;
  /** True while a history session's messages are being fetched/hydrated */
  sessionLoading?: boolean;
  canvasParagraphContext?: CanvasParagraphContext | null;
  onClearCanvasParagraphContext?: () => void;
  text: ChatColumnText;
}

type AgentThought = {
  id: string;
  steps: { label: string; state: "pending" | "active" | "done" | "error" }[];
  tools: ToolEvent[];
  collapsed: boolean;
};

function buildSteps(statusEvents: AgentStatusEvent[], stepLabels: Record<string, string>, fallbackLabel: string) {
  const stepsMap = new Map<string, { label: string; state: "pending" | "active" | "done" | "error" }>();
  for (const s of statusEvents) {
    if (!stepsMap.has(s.agent)) {
      stepsMap.set(s.agent, {
        label: stepLabels[s.agent] ?? fallbackLabel,
        state: s.status === "error" ? "error" : s.status === "done" ? "done" : "active",
      });
    } else {
      const step = stepsMap.get(s.agent)!;
      step.state = s.status === "error" ? "error" : s.status === "done" ? "done" : "active";
    }
  }
  return Array.from(stepsMap.values());
}

/** Try to extract oa_options JSON block from assistant markdown text */
function extractOaOptions(text: string): { cleanText: string; options: OaOptionsEvent | null } {
  return extractOaOptionsFromText(text) as { cleanText: string; options: OaOptionsEvent | null };
}

function stripInternalDraftBlock(text: string): string {
  const markerIdx = text.indexOf("__DRAFT_READY__");
  if (markerIdx < 0) return text;
  return text.slice(0, markerIdx).trim();
}

function normalizeAssistantVisibleText(text: string): string {
  const safeText = stripInternalDraftBlock(text);
  const { cleanText } = extractOaOptions(safeText);
  return cleanText.replace(/\s+/g, " ").trim();
}

function buildOaOptionSubmitPrompt(question: string, option: OaOptionItem): string {
  return [
    "我确认采用下面这条 OA 策略，请开始正式起草。",
    "",
    "```json:oa_selected_option",
    JSON.stringify({ question, selectedOption: option }, null, 2),
    "```",
    "",
    option.prompt,
  ].join("\n");
}

function caseIdFromStorageUri(uri: string | undefined): string | undefined {
  const prefix = "storage://";
  if (!uri?.startsWith(prefix)) return undefined;
  const rest = uri.slice(prefix.length);
  const slash = rest.indexOf("/");
  return slash > 0 ? rest.slice(0, slash) : undefined;
}

function docIdFromStorageUri(uri: string | undefined): string | null {
  const match = String(uri || "").match(/^storage:\/\/[^/]+\/([^\s\n]+)/);
  return match?.[1] ?? null;
}

function detectTargetLanguageFromQuery(query: string): LanguageCode | undefined {
  const raw = query.toLowerCase();
  if (/译成日文|翻译成日文|翻译为日文|翻译到日文|译为日文|译成日语|翻译成日语|翻译为日语|translate into japanese|to japanese/.test(raw)) return "ja";
  if (/译成韩文|翻译成韩文|翻译为韩文|翻译到韩文|译为韩文|译成韩语|翻译成韩语|翻译为韩语|translate into korean|to korean/.test(raw)) return "ko";
  if (/译成英文|翻译成英文|翻译为英文|翻译到英文|译为英文|译成英语|翻译成英语|翻译为英语|translate into english|to english/.test(raw)) return "en";
  if (/译成中文|翻译成中文|翻译为中文|翻译到中文|译为中文|translate into chinese|to chinese/.test(raw)) return "zh";
  return undefined;
}

function looksLikeTranslationRequest(query: string, hasAttachments: boolean): boolean {
  const clean = query.trim();
  if (hasAttachments && /翻译|译文|translate|translation|日文|日语|韩文|韩语|英文|中文/i.test(clean)) return true;
  return clean.length > 120 && /翻译|translate|translation/i.test(clean);
}

function normalizeLanguage(value: unknown, fallback: LanguageCode): LanguageCode {
  return value === "zh" || value === "en" || value === "ja" || value === "ko" ? value : fallback;
}

function normalizeSourceTermCandidate(raw: any, index: number): SourceTermCandidate | null {
  const sourceLanguage = normalizeLanguage(raw?.sourceLanguage, "zh");
  const targetLanguage = normalizeLanguage(raw?.targetLanguage, sourceLanguage === "zh" ? "en" : "zh");
  const terms: LanguageTermMap = {
    zh: String(raw?.terms?.zh ?? raw?.zh ?? "").trim(),
    en: String(raw?.terms?.en ?? raw?.en ?? "").trim(),
    ja: String(raw?.terms?.ja ?? raw?.ja ?? "").trim(),
    ko: String(raw?.terms?.ko ?? raw?.ko ?? "").trim(),
  };
  const sourceTerm = String(raw?.sourceTerm ?? terms[sourceLanguage] ?? "").trim();
  const targetTerm = String(raw?.targetTerm ?? terms[targetLanguage] ?? "").trim();
  if (!sourceTerm || !targetTerm) return null;
  terms[sourceLanguage] = sourceTerm;
  terms[targetLanguage] = targetTerm;
  return {
    id: `source_term_${Date.now()}_${index}`,
    selected: true,
    sourceLanguage,
    targetLanguage,
    sourceTerm,
    targetTerm,
    terms,
    ...(terms.zh ? { zh: terms.zh } : {}),
    ...(terms.en ? { en: terms.en } : {}),
    ...(terms.ja ? { ja: terms.ja } : {}),
    ...(terms.ko ? { ko: terms.ko } : {}),
    confidence: typeof raw?.confidence === "number" ? raw.confidence : undefined,
    frequency: typeof raw?.frequency === "number" ? raw.frequency : undefined,
    context: typeof raw?.context === "string" ? raw.context : undefined,
    reason: typeof raw?.reason === "string" ? raw.reason : undefined,
  };
}

function preflightTermsPayload(candidates: SourceTermCandidate[]) {
  return candidates
    .filter((candidate) => candidate.selected && candidate.sourceTerm.trim() && candidate.targetTerm.trim())
    .map((candidate) => {
      const terms = {
        ...candidate.terms,
        [candidate.sourceLanguage]: candidate.sourceTerm.trim(),
        [candidate.targetLanguage]: candidate.targetTerm.trim(),
      };
      return {
        terms,
        zh: terms.zh || undefined,
        en: terms.en || undefined,
        ja: terms.ja || undefined,
        ko: terms.ko || undefined,
        domain: "patent",
        source: "source_preflight",
      };
    });
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("terminology_extraction_timeout")), ms);
    promise.then(
      (value) => { clearTimeout(timer); resolve(value); },
      (err) => { clearTimeout(timer); reject(err); }
    );
  });
}

function latestUserMessageIndex(messages: ChatMsg[]): number {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i]?.role === "user") return i;
  }
  return -1;
}

function hasDraftAfterLatestUser(messages: ChatMsg[], draft: string): boolean {
  const after = messages.slice(latestUserMessageIndex(messages) + 1);
  return after.some((m) =>
    m.role === "assistant" &&
    (
      m.text === "__DRAFT_READY__" ||
      m.text.includes("__DRAFT_READY__") ||
      (typeof m.canvasContent?.draft === "string" && m.canvasContent.draft.trim() === draft.trim())
    )
  );
}

function hasReplyAfterLatestUser(messages: ChatMsg[], normalizedReply: string): boolean {
  if (!normalizedReply) return false;
  const after = messages.slice(latestUserMessageIndex(messages) + 1);
  return after.some((m) =>
    m.role === "assistant" &&
    normalizeAssistantVisibleText(m.text) === normalizedReply
  );
}

function hasOaOptionsAfterLatestUser(messages: ChatMsg[]): boolean {
  const after = messages.slice(latestUserMessageIndex(messages) + 1);
  return after.some((m) => {
    if (m.role !== "assistant") return false;
    const safeText = stripInternalDraftBlock(m.text);
    return Boolean(extractOaOptions(safeText).options);
  });
}

function normalizeOaQuestion(value: string): string {
  return value.replace(/\s+/g, "").trim();
}

function findSelectedOaOptionIdAfterMessage(messages: ChatMsg[], messageId: string, question: string, optionIds: string[]): string | null {
  const startIndex = messages.findIndex((m) => m.id === messageId);
  if (startIndex < 0) return null;
  const normalizedQuestion = normalizeOaQuestion(question);
  const optionIdSet = new Set(optionIds);

  for (const msg of messages.slice(startIndex + 1)) {
    if (msg.role === "assistant") {
      const nextOptions = extractOaOptions(stripInternalDraftBlock(msg.text)).options;
      if (nextOptions) break;
      continue;
    }

    if (msg.role !== "user") continue;
    const selected = extractOaSelectedOptionFromText(msg.text);
    if (!selected) continue;

    const selectedId = selected.selectedOption.id;
    const sameQuestion = normalizeOaQuestion(selected.question) === normalizedQuestion;
    if ((sameQuestion || optionIdSet.has(selectedId)) && optionIdSet.has(selectedId)) {
      return selectedId;
    }
  }

  return null;
}

function findSelectedOaOptionIdInMessages(messages: ChatMsg[], question: string, optionIds: string[]): string | null {
  const normalizedQuestion = normalizeOaQuestion(question);
  const optionIdSet = new Set(optionIds);

  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const msg = messages[i];
    if (msg?.role !== "user") continue;
    const selected = extractOaSelectedOptionFromText(msg.text);
    if (!selected) continue;

    const selectedId = selected.selectedOption.id;
    const sameQuestion = normalizeOaQuestion(selected.question) === normalizedQuestion;
    if ((sameQuestion || optionIdSet.has(selectedId)) && optionIdSet.has(selectedId)) {
      return selectedId;
    }
  }

  return null;
}

export function ChatColumn({ variant = "workbench", statusEvents, toolEvents, processingEvents = [], isStreaming, agentStatus, draft, directReply, visibleReply, error, suggestions, hasDraft, messages, setMessages, onSubmit, onDocumentsChanged, onAbort, activeConvId, activeCaseId, onToggleCanvas, onViewCanvas, canvasDismissed, oaOptions, oaOptionsLoading, currentStage, sessionLoading, canvasParagraphContext, onClearCanvasParagraphContext, text }: ChatColumnProps) {
  const [input, setInput] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [isDragging, setIsDragging] = useState(false);
  const [isUploading, setIsUploading] = useState(false);
  const [thought, setThought] = useState<AgentThought | null>(null);
  const [selectedOptions, setSelectedOptions] = useState<Record<string, string>>({});
  // Display uses visibleReply, while committed chat messages keep directReply so
  // inline OA strategy cards remain parseable before a history reload.
  const displayReply = stripInternalDraftBlock(visibleReply);
  const hasCommittedOaOptions = useMemo(() => hasOaOptionsAfterLatestUser(messages), [messages]);
  const streamSelectedOptionId = useMemo(() => {
    if (!oaOptions) return null;
    return selectedOptions["stream"] ?? findSelectedOaOptionIdInMessages(messages, oaOptions.question, oaOptions.options.map((opt) => opt.id));
  }, [messages, oaOptions, selectedOptions]);
  const isSubmittingOaSelection = useMemo(() => {
    if (!isStreaming) return false;
    const latest = messages[messages.length - 1];
    return latest?.role === "user" && !!extractOaSelectedOptionFromText(latest.text);
  }, [isStreaming, messages]);

  // File preview floating window state
  const [filePreview, setFilePreview] = useState<{ filename: string; text: string; docId?: string; type?: 'text' | 'pdf' | 'image' | 'office'; partial?: boolean } | null>(null);
  const [filePreviewLoading, setFilePreviewLoading] = useState(false);
  const [previewCache, setPreviewCache] = useState<Record<string, { text: string; partial: boolean }>>({});
  const [filePreviewStatus, setFilePreviewStatus] = useState<FilePreviewStatus>("idle");
  const filePreviewTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const filePreviewRequestRef = useRef(0);
  const [copiedMessageId, setCopiedMessageId] = useState<string | null>(null);
  const copyFeedbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  function clearFilePreviewTimer() {
    if (filePreviewTimerRef.current) {
      clearTimeout(filePreviewTimerRef.current);
      filePreviewTimerRef.current = null;
    }
  }

  function closeFilePreview() {
    clearFilePreviewTimer();
    // Invalidate in-flight fetches so stale results cannot overwrite latest preview.
    filePreviewRequestRef.current += 1;
    setFilePreview(null);
    setFilePreviewLoading(false);
    setFilePreviewStatus("idle");
  }

  function clearCopyFeedbackTimer() {
    if (copyFeedbackTimerRef.current) {
      clearTimeout(copyFeedbackTimerRef.current);
      copyFeedbackTimerRef.current = null;
    }
  }

  async function handleCopyAssistantMessage(messageId: string, rawText: string) {
    const safeText = stripInternalDraftBlock(rawText);
    const { cleanText } = extractOaOptions(safeText);
    const copyText = cleanText.trim();
    if (!copyText) return;
    try {
      await navigator.clipboard.writeText(copyText);
      setCopiedMessageId(messageId);
      clearCopyFeedbackTimer();
      copyFeedbackTimerRef.current = setTimeout(() => {
        setCopiedMessageId((current) => (current === messageId ? null : current));
      }, 1400);
    } catch (copyError) {
      console.error("Failed to copy assistant message:", copyError);
    }
  }

  async function openFilePreview(filename: string, msgText: string, storageUris?: string[], fileIndex?: number) {
    let docId: string | null = null;
    if (storageUris && storageUris.length > 0) {
      const uri = storageUris[fileIndex ?? 0] ?? storageUris[0];
      const m = uri?.match(/storage:\/\/[^/]+\/([^\s\n]+)/);
      docId = m?.[1] ?? null;
    }
    if (!docId) {
      const m = msgText.match(/storage:\/\/[^/\s]+\/([^\s\n]+)/);
      docId = m?.[1] ?? null;
    }
    if (!docId) return;

    const ext = filename.split('.').pop()?.toLowerCase();
    const isPdf = ext === 'pdf';
    const isImage = ['png', 'jpg', 'jpeg', 'webp'].includes(ext ?? '');
    const isOffice = ['doc', 'docx', 'ppt', 'pptx', 'xls', 'xlsx'].includes(ext ?? '');
    const textPreviewType: 'text' | 'office' | 'pdf' = isPdf ? 'pdf' : isOffice ? 'office' : 'text';

    if (isImage) {
      clearFilePreviewTimer();
      setFilePreview({ filename, text: "", docId, type: 'image' });
      setFilePreviewLoading(false);
      setFilePreviewStatus("success");
      return;
    }

    if (previewCache[docId]) {
      const cachedPreview = previewCache[docId]!;
      setFilePreview({ filename, text: cachedPreview.text, docId, type: textPreviewType, partial: cachedPreview.partial });
      setFilePreviewStatus("success");
      return;
    }
    clearFilePreviewTimer();
    const requestId = filePreviewRequestRef.current + 1;
    filePreviewRequestRef.current = requestId;
    setFilePreviewLoading(true);
    setFilePreviewStatus("idle");
    setFilePreview({ filename, text: "", docId, type: textPreviewType });

    const fetchPreview = async (attempt: number) => {
      try {
        const res = await fetch(
          `/api/v1/documents/${encodeURIComponent(docId!)}/text?parseMode=default`,
          { credentials: "include" }
        );
        if (filePreviewRequestRef.current !== requestId) return;

        let successPayload: { text?: string; ready?: boolean; partial?: boolean; parseStatus?: string } | null = null;
        let errorPayload: DocumentTextErrorPayload | null = null;
        try {
          const body = await res.json() as any;
          successPayload = body;
          errorPayload = body;
        } catch {
          successPayload = null;
          errorPayload = null;
        }
        if (filePreviewRequestRef.current !== requestId) return;

        if (res.status === 202 || errorPayload?.code === "TEXT_NOT_READY" || successPayload?.ready === false) {
          setFilePreviewStatus("processing");
          setFilePreview({ filename, text: "（文档处理中…）", docId: docId!, type: textPreviewType });
          setFilePreviewLoading(false);
          if (attempt < FILE_PREVIEW_MAX_RETRIES) {
            clearFilePreviewTimer();
            filePreviewTimerRef.current = setTimeout(() => {
              void fetchPreview(attempt + 1);
            }, FILE_PREVIEW_RETRY_INTERVAL_MS);
          }
          return;
        }

        if (res.ok) {
          setFilePreviewStatus("success");
          const normalizedText = stripPageBreakMarkers(successPayload?.text ?? "（无法读取文档内容）");
          const boundedPreview = boundDocumentPreview(normalizedText);
          const previewPartial = successPayload?.partial === true || boundedPreview.truncated;
          setPreviewCache(prev => ({ ...prev, [docId!]: { text: boundedPreview.text, partial: previewPartial } }));
          setFilePreview({ filename, text: boundedPreview.text, docId: docId!, type: textPreviewType, partial: previewPartial });
          setFilePreviewLoading(false);
          clearFilePreviewTimer();
          return;
        }

        if (errorPayload?.code === "TEXT_EXTRACTION_FAILED" || !!errorPayload?.code) {
          setFilePreviewStatus("failed");
          setFilePreview({ filename, text: "（文档处理失败）", docId: docId!, type: textPreviewType });
        } else {
          setFilePreviewStatus("load_error");
          setFilePreview({ filename, text: "（加载失败）", docId: docId!, type: textPreviewType });
        }
        setFilePreviewLoading(false);
        clearFilePreviewTimer();
      } catch {
        if (filePreviewRequestRef.current !== requestId) return;
        setFilePreviewStatus("load_error");
        setFilePreview({ filename, text: "（加载失败）", docId: docId!, type: textPreviewType });
        setFilePreviewLoading(false);
        clearFilePreviewTimer();
      }
    };

    await fetchPreview(0);
  }

  const fileInputRef = useRef<HTMLInputElement>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const currentReplyRef = useRef<string>("");
  const wasStreamingRef = useRef(false);
  const terminologyPreflightRequestRef = useRef(0);
  const uploadGenerationRef = useRef(0);
  // Small-file translation can pause briefly for terminology confirmation.
  // Large or multi-file translation skips this preflight so OCR can happen in
  // the normal streaming flow instead of freezing the input area.
  const pendingPreflightSubmitRef = useRef<PendingPreflightSubmit | null>(null);

  // Store uploaded URIs right away
  const [uploadedFiles, setUploadedFiles] = useState<UploadedFileState[]>([]);
  const [terminologyPreflight, setTerminologyPreflight] = useState<TerminologyPreflightState>({ status: "idle" });

  useEffect(() => {
    uploadGenerationRef.current += 1;
    terminologyPreflightRequestRef.current += 1;
    pendingPreflightSubmitRef.current = null;
    setUploadedFiles([]);
    setFiles([]);
    setIsUploading(false);
    setTerminologyPreflight({ status: "idle" });
  }, [activeConvId, activeCaseId]);


  const stepLabels: Record<string, string> = {
    supervisor: text.stepSupervisor,
    researcher: text.stepResearcher,
    drafter: text.stepDrafter,
    assistant: text.stepAssistant,
    done: text.stepDone,
    error: text.stepError,
  };

  useEffect(() => {
    if (isStreaming && !wasStreamingRef.current) {
      currentReplyRef.current = `reply_${Date.now()}`;
    }
    wasStreamingRef.current = isStreaming;
  }, [isStreaming]);

  useEffect(() => {
    if (agentStatus === "idle") return;
    setThought({
      id: `thought_${Date.now()}`,
      steps: buildSteps(statusEvents, stepLabels, text.thinkingProcessing),
      tools: toolEvents,
      collapsed: false,
    });
  }, [agentStatus, toolEvents, statusEvents, text]);

  useEffect(() => () => {
    clearFilePreviewTimer();
    clearCopyFeedbackTimer();
    filePreviewRequestRef.current += 1;
  }, []);

  useEffect(() => {
    if (textareaRef.current) {
      const textarea = textareaRef.current;
      const maxHeight = variant === "compact" ? 160 : 220;
      textarea.style.height = "auto";
      if (!input) {
        textarea.style.height = "24px";
        textarea.style.overflowY = "hidden";
        return;
      }
      const contentHeight = textarea.scrollHeight;
      textarea.style.height = `${Math.min(contentHeight, maxHeight)}px`;
      textarea.style.overflowY = contentHeight > maxHeight ? "auto" : "hidden";
    }
  }, [input, variant]);

  useEffect(() => {
    if (!canvasParagraphContext || isStreaming) return;
    textareaRef.current?.focus();
  }, [canvasParagraphContext, isStreaming]);


  useEffect(() => {
    if (agentStatus === "done" && !isStreaming && draft) {
      setMessages((prev) => {
        const draftId = currentReplyRef.current ? `${currentReplyRef.current}_draft` : `draft_${Date.now()}`;
        const already = prev.some((m) => m.id === draftId);
        if (already) return prev;
        if (!currentReplyRef.current && hasDraftAfterLatestUser(prev, draft)) return prev;
        return [...prev, { id: draftId, role: "assistant", text: "__DRAFT_READY__" }];
      });
    }
  }, [agentStatus, isStreaming, draft, setMessages]);


  useEffect(() => {
    // Only commit directReply to persistent messages AFTER streaming is fully done.
    // While isStreaming=true the reply_chunk bubble (below) handles the live display,
    // preventing a duplicate from appearing in the messages list simultaneously.
    const replyToCommit = stripInternalDraftBlock((directReply || displayReply).trim());
    if (agentStatus === "done" && !isStreaming && replyToCommit) {
      setMessages((prev) => {
        const replyId = currentReplyRef.current ? `${currentReplyRef.current}_reply` : `reply_${Date.now()}`;
        const already = prev.some((m) => m.id === replyId);
        const metadata = {
          processingEvents: processingEvents.map((event) => ({ ...event })),
          toolEvents: toolEvents.map((event) => ({ ...event })),
        };
        if (already) return prev.map((m) => (m.id === replyId ? { ...m, text: replyToCommit, metadata } : m));
        if (!currentReplyRef.current) {
          const normalizedReply = normalizeAssistantVisibleText(replyToCommit);
          if (hasReplyAfterLatestUser(prev, normalizedReply)) return prev;
        }
        return [...prev, { id: replyId, role: "assistant", text: replyToCommit, metadata }];
      });
    }
  }, [agentStatus, isStreaming, directReply, displayReply, processingEvents, setMessages, toolEvents]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, thought, isStreaming]);

  async function fetchDocumentTextForPreflight(
    docId: string,
    onWaiting?: () => void
  ): Promise<string> {
    for (let attempt = 0; attempt < TERMINOLOGY_PREFLIGHT_MAX_DOC_ATTEMPTS; attempt += 1) {
      try {
        // Terminology preflight uses default parsing mode to extract terms instantly
        // for text and docx files, and run standard faster OCR for PDFs.
        const res = await fetch(
          `/api/v1/documents/${encodeURIComponent(docId)}/text?parseMode=default`,
          { credentials: "include" }
        );
        const body = await res.json().catch(() => null) as { text?: string; ready?: boolean } | null;
        if (res.ok && body?.text?.trim()) return stripPageBreakMarkers(body.text).trim();
        if (res.status !== 202 && body?.ready !== false) return "";
      } catch {
        return "";
      }
      onWaiting?.();
      await new Promise((resolve) => setTimeout(resolve, TERMINOLOGY_PREFLIGHT_RETRY_MS));
    }
    return "";
  }

  async function collectSourceTextForTerminologyPreflight(
    query: string,
    uploadedUrls: string[],
    onWaitingForDocument?: (totalDocuments: number) => void
  ): Promise<string> {
    const parts: string[] = [];
    const inlineText = query.trim();
    if (inlineText.length > 160 && !uploadedUrls.length) parts.push(inlineText);

    const documentUris = uploadedUrls.slice(0, 3);
    const promises = documentUris.map(async (uri) => {
      const docId = docIdFromStorageUri(uri);
      if (!docId) return null;
      return await fetchDocumentTextForPreflight(docId, () => {
        onWaitingForDocument?.(documentUris.length);
      });
    });
    
    const results = await Promise.all(promises);
    for (const text of results) {
      if (text) parts.push(text);
    }

    return parts.join("\n\n").slice(0, 80000);
  }

  async function extractTerminologyCandidates(
    sourceText: string,
    targetLanguage: LanguageCode | undefined
  ): Promise<SourceTermCandidate[]> {
    const res = await fetch("/api/v1/terminology/extract-source", {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        sourceText,
        targetLanguage,
        maxTerms: 50,
      }),
    });
    if (!res.ok) return [];
    const data = await res.json();
    return (Array.isArray(data?.terms) ? data.terms : [])
      .map((term: any, index: number) => normalizeSourceTermCandidate(term, index))
      .filter((term: SourceTermCandidate | null): term is SourceTermCandidate => Boolean(term))
      .slice(0, 50);
  }

  // Block translation until the source document is parsed and terminology
  // preflight is resolved. This makes the flow: parse file -> confirm terms ->
  // save glossary -> start translation.
  async function startTerminologyPreflightIfNeeded(
    query: string,
    uploadedUrls: string[],
    requestId: number
  ): Promise<void> {
    const isLargeFile = uploadedFiles.some(f => f.file.size > 2 * 1024 * 1024);
    const largeFileHint = isLargeFile ? "上传的文件较大，所需时间较多，请耐心等待。" : "";

    setTerminologyPreflight({
      status: "checking",
      message: uploadedUrls.length > 0
        ? `正在解析附件原文，解析完成并识别到候选术语后会自动弹出确认窗口。${largeFileHint}`
        : "正在从原文中预抽候选术语...",
    });
    const sourceText = await collectSourceTextForTerminologyPreflight(query, uploadedUrls, (totalDocuments) => {
      if (requestId !== terminologyPreflightRequestRef.current) return;
      setTerminologyPreflight({
        status: "checking",
        message: totalDocuments > 1
          ? `正在解析 ${totalDocuments} 个附件原文，解析完成并识别到候选术语后会自动弹出确认窗口。${largeFileHint}`
          : `正在解析附件原文，解析完成并识别到候选术语后会自动弹出确认窗口。${largeFileHint}`,
      });
    });
    if (requestId !== terminologyPreflightRequestRef.current) return;
    if (!sourceText.trim()) {
      continuePendingPreflightSubmit();
      return;
    }

    try {
      const candidates = await withTimeout(
        extractTerminologyCandidates(sourceText, detectTargetLanguageFromQuery(query)),
        TERMINOLOGY_EXTRACTION_TIMEOUT_MS
      );
      if (requestId !== terminologyPreflightRequestRef.current) return;

      if (candidates.length === 0) {
        continuePendingPreflightSubmit();
        return;
      }

      setTerminologyPreflight({ status: "review", candidates });
    } catch {
      // Timeout or extraction failure: never trap the user, just start translating.
      if (requestId !== terminologyPreflightRequestRef.current) return;
      continuePendingPreflightSubmit();
    }
  }

  // Release the held-back translation submission. Bumps the request id so any
  // in-flight preflight stops, and nulls the pending payload so it fires once.
  function continuePendingPreflightSubmit() {
    const pending = pendingPreflightSubmitRef.current;
    pendingPreflightSubmitRef.current = null;
    terminologyPreflightRequestRef.current += 1;
    setTerminologyPreflight({ status: "idle" });
    if (pending) onSubmit(pending.queryWithContext, pending.usedCaseId);
  }

  function updatePreflightCandidate(id: string, field: "selected" | "sourceTerm" | "targetTerm", value: string | boolean) {
    setTerminologyPreflight((current) => {
      if (current.status !== "review" && current.status !== "saving") return current;
      const candidates = current.candidates.map((candidate) => {
        if (candidate.id !== id) return candidate;
        if (field === "selected") return { ...candidate, selected: Boolean(value) };
        const next = { ...candidate, [field]: String(value) } as SourceTermCandidate;
        next.terms = {
          ...next.terms,
          [field === "sourceTerm" ? next.sourceLanguage : next.targetLanguage]: String(value),
        };
        return next;
      });
      return { ...current, candidates };
    });
  }

  async function savePreflightTermsAndContinue() {
    if (terminologyPreflight.status !== "review") return;
    const candidates = terminologyPreflight.candidates;
    const terms = preflightTermsPayload(candidates);
    if (terms.length === 0) {
      continuePendingPreflightSubmit();
      return;
    }

    setTerminologyPreflight({ status: "saving", candidates });
    try {
      const res = await fetch("/api/v1/terminology/bulk", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ terms }),
      });
      if (!res.ok) throw new Error("Failed to save terminology");
    } catch {
      // Saving failure should not trap the user here; they can retry by importing or saving later.
    }
    continuePendingPreflightSubmit();
  }

  async function handleSend() {
    if (!input.trim() && files.length === 0 && uploadedFiles.length === 0) return;
    if (uploadedFiles.some((f) => !f.uri && !f.error)) return;

    const userMsg: ChatMsg = {
      id: `user_${Date.now()}`,
      role: "user",
      text: input.trim() || text.filesAttached,
      files: uploadedFiles.length > 0 ? uploadedFiles.map((f) => f.file.name) : undefined,
      metadata: canvasParagraphContext ? { canvasContext: canvasParagraphContext } : undefined,
    };
    setMessages((prev) => [...prev, userMsg]);
    setThought(null);
    currentReplyRef.current = `reply_${Date.now()}`;

    const query = input.trim();
    setInput("");

    let queryWithContext = query || text.filesAttached;
    let usedCaseId: string | undefined;
    const uploadedUrls = uploadedFiles.map(f => f.uri).filter(Boolean) as string[];
    const skipTerminologyPreflight = shouldSkipTerminologyPreflight(uploadedFiles, uploadedUrls);
    if (uploadedFiles.length > 0) {
      if (uploadedUrls.length > 0) {
          queryWithContext = `${query || text.filesAttached}\n\n${text.attachedDocuments}\n${uploadedUrls.join("\n")}`;
          usedCaseId = caseIdFromStorageUri(uploadedUrls[0]);
          setMessages(prev => prev.map(m => m.id === userMsg.id ? { ...m, storageUris: uploadedUrls } : m));
      }
    }

    const submittedCanvasContext = query ? canvasParagraphContext || undefined : undefined;
    if (submittedCanvasContext) {
      const attachmentContext = uploadedUrls.length > 0
        ? `${text.attachedDocuments}\n${uploadedUrls.join("\n")}`
        : "";
      queryWithContext = buildCanvasParagraphRevisionQuery(submittedCanvasContext, query, attachmentContext);
    }

    setUploadedFiles([]);

    if (submittedCanvasContext) {
      onClearCanvasParagraphContext?.();
      onSubmit(queryWithContext, usedCaseId, submittedCanvasContext);
      return;
    }

    // Non-translation requests submit immediately. Translation requests wait for
    // document parsing and terminology confirmation so confirmed terms apply to
    // this run.
    if (!looksLikeTranslationRequest(query, uploadedUrls.length > 0)) {
      onSubmit(queryWithContext, usedCaseId);
      return;
    }

    if (skipTerminologyPreflight) {
      onSubmit(queryWithContext, usedCaseId);
      return;
    }

    pendingPreflightSubmitRef.current = { queryWithContext, usedCaseId };
    terminologyPreflightRequestRef.current += 1;
    const terminologyRequestId = terminologyPreflightRequestRef.current;
    void startTerminologyPreflightIfNeeded(query, uploadedUrls, terminologyRequestId);
  }

  function handleKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      if (uploadedFiles.some((f) => !f.uri && !f.error)) return;
      void handleSend();
    }
  }

  function handleTextareaChange(e: React.ChangeEvent<HTMLTextAreaElement>) {
    setInput(e.target.value);
  }

  const handleDragEnter = useCallback((e: React.DragEvent) => { e.preventDefault(); setIsDragging(true); }, []);
  const handleDragLeave = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    if (!e.currentTarget.contains(e.relatedTarget as Node)) {
        setIsDragging(false);
    }
  }, []);
  const handleDragOver = useCallback((e: React.DragEvent) => { e.preventDefault(); }, []);
  const handleDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    const dropped = Array.from(e.dataTransfer.files).filter((f) =>
      f.name.toLowerCase().endsWith(".pdf") || f.name.toLowerCase().endsWith(".docx") || f.name.toLowerCase().endsWith(".doc") || f.name.toLowerCase().endsWith(".txt") || f.type.startsWith("image/"),
    );
    if (dropped.length > 0) handleFilesAdded(dropped);
  }, []);

  const FRONTEND_MAX_FILE_SIZE_BYTES = 35 * 1024 * 1024;

  async function handleFilesAdded(newFiles: File[]) {
    const validFiles = [];
    for (const file of newFiles) {
      if (file.size > FRONTEND_MAX_FILE_SIZE_BYTES) {
        alert(`文件 ${file.name} 超过了 35MB 限制，请重新上传。`);
      } else {
        validFiles.push(file);
      }
    }
    if (validFiles.length === 0) return;

    const uploadGeneration = ++uploadGenerationRef.current;
    const newUploads = validFiles.map(file => ({ file }));
    setUploadedFiles(prev => [...prev, ...newUploads]);

    setIsUploading(true);
    const caseId = activeCaseId ?? (activeConvId && !activeConvId.startsWith("conv_") ? activeConvId : `temp_${Date.now()}`);
    
    // Upload files sequentially to not overload
    for (const item of newUploads) {
      try {
        const reader = new FileReader();
        const b64Promise = new Promise<string>((resolve, reject) => {
          reader.onload = () => resolve((reader.result as string).split(",")[1] || "");
          reader.onerror = reject;
          reader.readAsDataURL(item.file);
        });
        const base64Content = await b64Promise;

        const res = await fetchWithTimeout(`/api/v1/cases/${caseId}/documents`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          credentials: "include",
          body: JSON.stringify({ filename: item.file.name, base64Content }),
        }, UPLOAD_REQUEST_TIMEOUT_MS);
        if (uploadGeneration !== uploadGenerationRef.current) return;
        if (res.ok) {
          const document = await res.json();
          const uri = `storage://${caseId}/${document.id}`;
          setUploadedFiles(prev => prev.map(uf => uf.file === item.file ? { ...uf, uri } : uf));
          onDocumentsChanged?.();
        } else {
          setUploadedFiles(prev => prev.map(uf => uf.file === item.file ? { ...uf, error: true } : uf));
        }
      } catch (err) {
         if (uploadGeneration !== uploadGenerationRef.current) return;
         setUploadedFiles(prev => prev.map(uf => uf.file === item.file ? { ...uf, error: true } : uf));
      }
    }
    
    if (uploadGeneration === uploadGenerationRef.current) {
      setIsUploading(false);
    }
  }

  function handleFileInput(e: React.ChangeEvent<HTMLInputElement>) {
    const selectedFiles = e.currentTarget.files;
    if (selectedFiles && selectedFiles.length > 0) handleFilesAdded(Array.from(selectedFiles));
    e.target.value = ""; 
  }

  function removeFile(idx: number) {
    setUploadedFiles((prev) => prev.filter((_, i) => i !== idx));
  }

  /** Auto-upload files and fire a translation request — no manual send needed */
  async function handleTranslationDrop(droppedFiles: File[]) {
    if (droppedFiles.length === 0 || isStreaming) return;

    const validFiles = [];
    for (const file of droppedFiles) {
      if (file.size > FRONTEND_MAX_FILE_SIZE_BYTES) {
        alert(`文件 ${file.name} 超过了 35MB 限制，请重新上传。`);
      } else {
        validFiles.push(file);
      }
    }
    if (validFiles.length === 0) return;

    // Use validFiles instead of droppedFiles from here on
    droppedFiles = validFiles;

    const translationPrompt = "请翻译这份文档。如果用户没有明确语言要求，按照文档是英文就翻译成中文，是中文就翻译成英文，确保跟文档内格式一致";

    // Show user message immediately
    const userMsg: ChatMsg = {
      id: `user_${Date.now()}`,
      role: "user",
      text: translationPrompt,
      files: droppedFiles.map((f) => f.name),
    };
    setMessages((prev) => [...prev, userMsg]);
    setThought(null);
    currentReplyRef.current = `reply_${Date.now()}`;

    // Upload files
    const uploadGeneration = ++uploadGenerationRef.current;
    setIsUploading(true);
    let queryWithContext = translationPrompt;
    let usedCaseId: string | undefined;
    let uploadedUrls: string[] = [];
    try {
      const caseId = activeCaseId ?? (activeConvId && !activeConvId.startsWith("conv_") ? activeConvId : `temp_${Date.now()}`);
      usedCaseId = caseId;

      for (const file of droppedFiles) {
        try {
          const reader = new FileReader();
          const b64 = await new Promise<string>((resolve, reject) => {
            reader.onload = () => resolve((reader.result as string).split(",")[1] || "");
            reader.onerror = reject;
            reader.readAsDataURL(file);
          });
          const res = await fetchWithTimeout(`/api/v1/cases/${caseId}/documents`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            credentials: "include",
            body: JSON.stringify({ filename: file.name, base64Content: b64 }),
          }, UPLOAD_REQUEST_TIMEOUT_MS);
          if (uploadGeneration !== uploadGenerationRef.current) return;
          if (res.ok) {
            const doc = await res.json();
            uploadedUrls.push(`storage://${caseId}/${doc.id}`);
            onDocumentsChanged?.();
          }
        } catch { /* continue */ }
      }

      if (uploadedUrls.length > 0) {
        queryWithContext = `${translationPrompt}\n\n${text.attachedDocuments}\n${uploadedUrls.join("\n")}`;
        setMessages(prev => prev.map(m => m.id === userMsg.id ? { ...m, storageUris: uploadedUrls } : m));
      }
    } finally {
      if (uploadGeneration === uploadGenerationRef.current) {
        setIsUploading(false);
      }
    }

    if (shouldSkipTerminologyPreflight(droppedFiles.map(file => ({ file })), uploadedUrls)) {
      onSubmit(queryWithContext, usedCaseId);
      return;
    }

    pendingPreflightSubmitRef.current = { queryWithContext, usedCaseId };
    terminologyPreflightRequestRef.current += 1;
    const terminologyRequestId = terminologyPreflightRequestRef.current;
    void startTerminologyPreflightIfNeeded(translationPrompt, uploadedUrls, terminologyRequestId);
  }

  const isEmpty = messages.length === 0 && !isStreaming && !hasDraft && !sessionLoading;

  return (
    <div className={`chat-col chat-col--${variant}`} style={{ position: "relative" }} onDragEnter={handleDragEnter} onDragLeave={handleDragLeave} onDragOver={handleDragOver} onDrop={handleDrop}>
      <div className="chat-messages">
        {sessionLoading && messages.length === 0 ? (
          <div className="chat-history-skeleton" aria-label="正在加载历史会话">
            {[
              { side: "user" as const, lines: [{ w: "60%" }, { w: "42%" }] },
              { side: "assistant" as const, lines: [{ w: "80%" }, { w: "68%" }, { w: "45%" }] },
              { side: "user" as const, lines: [{ w: "34%" }] },
              { side: "assistant" as const, lines: [{ w: "72%" }, { w: "55%" }] },
            ].map((row, i) => (
              <div key={i} className={`chat-skeleton-row ${row.side}`} style={{ animationDelay: `${i * 0.08}s` }}>
                <div className="chat-skeleton-avatar" />
                <div className="chat-skeleton-content">
                  {row.lines.map((line, li) => (
                    <div
                      key={li}
                      className="chat-skeleton-line"
                      style={{ width: line.w, animationDelay: `${(i * 0.08) + (li * 0.06)}s` }}
                    />
                  ))}
                </div>
              </div>
            ))}
            <div className="chat-skeleton-loading-hint">
              <span className="chat-skeleton-spinner" />
              <span>加载历史记录中...</span>
            </div>
          </div>
        ) : isEmpty ? (
          <EmptyState variant={variant} suggestions={suggestions} onSuggest={(q) => { setInput(q); textareaRef.current?.focus(); }} text={text} onFileDrop={(droppedFiles) => { handleFilesAdded(droppedFiles); }} onTranslationDrop={handleTranslationDrop} />
        ) : (
          <>
            {messages.map((msg) => (
              <div key={msg.id} className={`msg-row ${msg.role}`}>
                <div className="msg-inner">
                  {msg.files && (
                    <div style={{ display: "flex", flexWrap: "wrap", gap: "6px", marginBottom: "6px", justifyContent: msg.role === "user" ? "flex-end" : "flex-start" }}>
                      {msg.files.map((f, idx) => (
                        <button
                          key={f}
                          className="msg-file-badge"
                          style={{ cursor: "pointer" }}
                          onClick={() => void openFilePreview(f, msg.text, msg.storageUris, idx)}
                          title="点击预览文档内容"
                        >
                          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" /><polyline points="14 2 14 8 20 8" /></svg>
                          {f}
                        </button>
                      ))}
                    </div>
                  )}
                  {msg.role === "assistant" && msg.metadata && ((msg.metadata.processingEvents?.length ?? 0) > 0 || (msg.metadata.toolEvents?.length ?? 0) > 0) && (
                    <ExecutionTrace
                      processingEvents={(Object.values((msg.metadata.processingEvents || []).reduce((acc, e) => {
                        acc[e.stage] = e;
                        return acc;
                      }, {} as Record<string, ProcessingStageEvent>)) as ProcessingStageEvent[]).map((e) => ({
                        ...e,
                        status: e.status === "running" ? "done" : e.status
                      }))}
                      toolEvents={msg.metadata.toolEvents || []}
                      agentStatus="done"
                      isStreaming={false}
                      thought={thought ?? undefined}
                      text={text}
                    />
                  )}
                  {msg.text === "__DRAFT_READY__" || (msg.role === "assistant" && msg.text.includes("__DRAFT_READY__") && !stripInternalDraftBlock(msg.text)) ? (
                    <div
                      className={`draft-ready-card${onViewCanvas ? " clickable" : ""}`}
                      onClick={() => onViewCanvas && onViewCanvas(msg.id)}
                      role={onViewCanvas ? "button" : undefined}
                      tabIndex={onViewCanvas ? 0 : undefined}
                      onKeyDown={(e) => {
                        if (onViewCanvas && (e.key === "Enter" || e.key === " ")) {
                          e.preventDefault();
                          onViewCanvas(msg.id);
                        }
                      }}
                    >
                      <div className="draft-ready-glow" />
                      <div className="draft-ready-icon">
                        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                          <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                          <polyline points="14 2 14 8 20 8" />
                          <line x1="16" y1="13" x2="8" y2="13" />
                          <line x1="16" y1="17" x2="8" y2="17" />
                        </svg>
                        <span className="draft-ready-check">
                          <svg width="9" height="9" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3.4"><polyline points="20 6 9 17 4 12" /></svg>
                        </span>
                      </div>
                      <div className="draft-ready-copy">
                        <strong>{text.draftReady || "文档已生成"}</strong>
                        <span>{onViewCanvas ? "点击查看并编辑画布内容" : "当前视图不支持画布预览。"}</span>
                      </div>
                      {onViewCanvas && (
                        <div className="draft-ready-cta-btn">
                          <span>打开画布</span>
                          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                            <line x1="5" y1="12" x2="19" y2="12" />
                            <polyline points="12 5 19 12 12 19" />
                          </svg>
                        </div>
                      )}
                    </div>
                  ) : (
                    <div style={{ position: "relative", width: "fit-content", maxWidth: msg.role === "assistant" ? "100%" : "75%", display: "flex", flexDirection: "column", alignItems: msg.role === "assistant" ? "flex-start" : "flex-end" }}>
                      {(() => {
                        const safeMsgText = msg.role === "assistant" ? stripInternalDraftBlock(msg.text) : msg.text;
                        const { cleanText, options: inlineOaOpts } = msg.role === "assistant" ? extractOaOptions(safeMsgText) : { cleanText: safeMsgText, options: null };
                        const historySelectedOptionId = inlineOaOpts
                          ? findSelectedOaOptionIdAfterMessage(messages, msg.id, inlineOaOpts.question, inlineOaOpts.options.map((opt: any) => opt.id))
                          : null;
                        const selectedOptionId = selectedOptions[msg.id] ?? historySelectedOptionId;
                        const isAssistantMessage = msg.role === "assistant";
                        const isCopied = copiedMessageId === msg.id;
                        const canCopy = isAssistantMessage && cleanText.trim().length > 0;

                        // Check if it's a user message containing an OA selection
                        const userOaSelection = msg.role === "user" ? extractOaSelectedOptionFromText(msg.text) : null;

                        if (userOaSelection) {
                          return (
                            <div
                              className="oa-selection-card"
                              style={{
                                width: "100%",
                                minWidth: "320px",
                                maxWidth: "480px",
                                padding: "16px",
                                borderRadius: "16px",
                                background: "linear-gradient(135deg, rgba(255,255,255,0.95), rgba(250,248,245,0.98))",
                                border: "1px solid rgba(200,147,108,0.3)",
                                boxShadow: "0 4px 20px rgba(200,147,108,0.06)",
                                backdropFilter: "blur(8px)",
                                display: "flex",
                                flexDirection: "column",
                                gap: "12px",
                                alignSelf: "flex-end",
                              }}
                            >
                              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                                <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
                                  <span style={{ display: "inline-flex", background: "rgba(200,147,108,0.12)", color: "rgb(150,100,60)", padding: "4px 8px", borderRadius: "20px", fontSize: "0.72rem", fontWeight: 600, letterSpacing: "0.5px" }}>
                                    OA 答复策略
                                  </span>
                                  <span style={{ fontSize: "0.72rem", color: "var(--ink-faint)" }}>
                                    已确认并开始起草
                                  </span>
                                </div>
                                <div style={{ display: "flex", background: "#e6f4ea", color: "#137333", padding: "4px", borderRadius: "50%" }}>
                                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3"><polyline points="20 6 9 17 4 12"></polyline></svg>
                                </div>
                              </div>
                              
                              <div style={{ height: "1px", background: "rgba(0,0,0,0.06)" }} />
                              
                              <div style={{ display: "flex", flexDirection: "column", gap: "4px" }}>
                                <div style={{ fontSize: "0.72rem", color: "var(--ink-faint)", fontWeight: 500 }}>
                                  针对问题：{userOaSelection.question}
                                </div>
                                <div style={{ fontSize: "1.05rem", fontWeight: 700, color: "var(--ink)", marginTop: "4px" }}>
                                  {userOaSelection.selectedOption.label}
                                </div>
                                {userOaSelection.selectedOption.description && (
                                  <div style={{ fontSize: "0.82rem", color: "var(--ink-muted)", lineHeight: 1.4, marginTop: "2px" }}>
                                    {userOaSelection.selectedOption.description}
                                  </div>
                                )}
                              </div>
                              
                              {userOaSelection.selectedOption.risk && (
                                <div style={{ 
                                  display: "flex", 
                                  alignItems: "flex-start", 
                                  gap: "8px", 
                                  padding: "10px 12px", 
                                  borderRadius: "8px", 
                                  background: "rgba(200,147,108,0.05)", 
                                  border: "1px solid rgba(200,147,108,0.12)",
                                  fontSize: "0.78rem",
                                  color: "var(--ink-muted)",
                                  lineHeight: 1.3
                                }}>
                                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" style={{ flexShrink: 0, color: "rgb(200,147,108)", marginTop: "1px" }}><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>
                                  <div>
                                    <span style={{ fontWeight: 600, color: "rgb(150,100,60)" }}>方案评估：</span>
                                    {userOaSelection.selectedOption.risk}
                                  </div>
                                </div>
                              )}
                            </div>
                          );
                        }

                        return (
                          <>
                          {msg.role === "user" && msg.metadata?.canvasContext && (
                            <div className="message-canvas-reference">
                              <Sparkles size={13} />
                              <span>
                                <strong>{msg.metadata.canvasContext.documentTitle || "画布段落"}</strong>
                                <em>{msg.metadata.canvasContext.paragraphText}</em>
                              </span>
                            </div>
                          )}
                          <div className="msg-bubble msg-markdown" style={{ maxWidth: "100%" }}>
                            <ReactMarkdown remarkPlugins={[remarkGfm]} components={{ code: MarkdownCodeBlock }}>{preprocessMarkdownMath(cleanText)}</ReactMarkdown>
                          </div>
                          {inlineOaOpts && (
                            <div className="oa-options-container">
                              <div className="oa-options-question">{inlineOaOpts.question}</div>
                              {selectedOptionId ? (<div className="oa-option-selected" style={{ padding: "12px", background: "var(--brand-soft)", borderRadius: "var(--r-md)", border: "1px solid var(--brand)", color: "var(--brand)", fontSize: "0.85rem", display: "flex", alignItems: "center", gap: "8px" }}><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"></path><polyline points="22 4 12 14.01 9 11.01"></polyline></svg>已选择策略: {inlineOaOpts.options.find((o: any) => o.id === selectedOptionId)?.label}</div>) : (<div className="oa-options-grid">
                                {inlineOaOpts.options.map((opt: any) => (
                                  <button
                                    key={opt.id}
                                    className="oa-option-card"
                                    onClick={() => {
                                      setSelectedOptions(prev => ({ ...prev, [msg.id]: opt.id }));
                                      const userPrompt = buildOaOptionSubmitPrompt(inlineOaOpts.question, opt);
                                      setMessages(prev => [
                                        ...prev,
                                        {
                                          id: `user_${Date.now()}`,
                                          role: "user",
                                          text: userPrompt,
                                        }
                                      ]);
                                      onSubmit(userPrompt, activeCaseId ?? undefined);
                                    }}
                                  >
                                    <div className="oa-option-label">{opt.label}</div>
                                    <div className="oa-option-desc">{opt.description}</div>
                                    <div className="oa-option-risk">
                                      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>
                                      {opt.risk}
                                    </div>
                                    <div className="oa-option-cta">✅ 采用此方案</div>
                                  </button>
                                ))}
                              </div>
                              )}
                            </div>
                          )}
                          {canCopy && (
                            <div className="assistant-msg-actions">
                              <button
                                type="button"
                                className={`assistant-copy-btn${isCopied ? " copied" : ""}`}
                                onClick={() => void handleCopyAssistantMessage(msg.id, msg.text)}
                                title={isCopied ? text.copied : text.copy}
                                aria-label={isCopied ? text.copied : text.copy}
                              >
                                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                                  <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
                                  <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
                                </svg>
                                <span>{isCopied ? text.copied : text.copy}</span>
                              </button>
                            </div>
                          )}
                          </>
                        );
                      })()}
                      {msg.canvasContent && onViewCanvas && (
                        <div style={{ display: "flex", justifyContent: "flex-start", marginTop: 8, width: "100%" }}>
                          <button className="canvas-open-btn" onClick={() => onViewCanvas(msg.id)}>
                            <span className="canvas-open-icon-wrap">
                              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                                <polyline points="14 2 14 8 20 8" />
                              </svg>
                            </span>
                            <span className="canvas-open-label">{msg.canvasContent.title ? `查看 ${msg.canvasContent.title}` : "查看完整文档"}</span>
                            <svg className="canvas-open-arrow" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                              <polyline points="9 18 15 12 9 6" />
                            </svg>
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </div>
            ))}

            {isStreaming && !isSubmittingOaSelection && (
              <ExecutionTrace
                processingEvents={processingEvents}
                toolEvents={toolEvents}
                agentStatus={agentStatus}
                currentStage={currentStage}
                isStreaming={isStreaming}
                thought={thought ? { ...thought, tools: toolEvents } : undefined}
                text={text}
              />
            )}

            {terminologyPreflight.status === "checking" && (
              <PreflightCheckingTrace message={terminologyPreflight.message!} />
            )}

            {error && (
              <div className="thinking-trace">
                <div style={{ padding: "12px 16px", borderRadius: "var(--r-sm)", background: "var(--red-soft)", border: "1px solid rgba(184,92,82,0.3)", color: "var(--red)", fontSize: "0.85rem" }}>
                  <strong>{text.errorLabel}</strong> {error}
                </div>
              </div>
            )}

            {agentStatus === "drafter" && draft && !currentStage && (
              <div className="msg-row assistant">
                <div className="msg-inner">
                  <div className="msg-bubble" style={{ color: "var(--ink-muted)", fontSize: "0.88rem", fontStyle: "italic" }}>
                    {text.drafting}
                    <span className="typewriter-caret" />
                  </div>
                </div>
              </div>
            )}

            {isStreaming && displayReply && (
              <div className="msg-row assistant">
                <div className="msg-inner">
                  <div className="msg-bubble msg-markdown">
                    <ReactMarkdown remarkPlugins={[remarkGfm]} components={{ code: MarkdownCodeBlock }}>{preprocessMarkdownMath(displayReply)}</ReactMarkdown>
                    <span className="typewriter-caret" />
                  </div>
                </div>
              </div>
            )}

            {/* OA options skeleton — shown while the JSON block is being streamed */}
            {oaOptionsLoading && (
              <div className="msg-row assistant">
                <div className="msg-inner">
                  <div className="oa-options-container oa-options-skeleton">
                    <div className="oa-skeleton-header">
                      <div className="oa-skeleton-icon">
                        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/></svg>
                      </div>
                      <span>正在分析答复策略…</span>
                    </div>
                    <div className="oa-skeleton-cards">
                      {[1, 2, 3].map(i => (
                        <div key={i} className="oa-skeleton-card">
                          <div className="oa-skeleton-line wide" />
                          <div className="oa-skeleton-line medium" />
                          <div className="oa-skeleton-line narrow" />
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* OA interactive strategy options — from SSE event or parsed from reply */}
            {oaOptions && !hasCommittedOaOptions && (
              <div className="msg-row assistant">
                <div className="msg-inner">
                  <div className="oa-options-container">
                    <div className="oa-options-question">{oaOptions.question}</div>
                    {streamSelectedOptionId ? (
                      <div className="oa-option-selected" style={{ padding: "12px", background: "var(--brand-soft)", borderRadius: "var(--r-md)", border: "1px solid var(--brand)", color: "var(--brand)", fontSize: "0.85rem", display: "flex", alignItems: "center", gap: "8px" }}>
                        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"></path><polyline points="22 4 12 14.01 9 11.01"></polyline></svg>
                        已选择策略: {oaOptions.options.find((o: OaOptionItem) => o.id === streamSelectedOptionId)?.label}
                      </div>
                    ) : (
                      <div className="oa-options-grid">
                        {oaOptions.options.map((opt: OaOptionItem) => (
                          <button
                            key={opt.id}
                            className="oa-option-card"
                            onClick={() => {
                              setSelectedOptions(prev => ({ ...prev, stream: opt.id }));
                              const userPrompt = buildOaOptionSubmitPrompt(oaOptions.question, opt);
                              setMessages(prev => [
                                ...prev,
                                {
                                  id: `user_${Date.now()}`,
                                  role: "user",
                                  text: userPrompt,
                                }
                              ]);
                              onSubmit(userPrompt, activeCaseId ?? undefined);
                            }}
                          >
                            <div className="oa-option-label">{opt.label}</div>
                            <div className="oa-option-desc">{opt.description}</div>
                            <div className="oa-option-risk">
                              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>
                              {opt.risk}
                            </div>
                            <div className="oa-option-cta"><Check size={12} /> 采用此方案</div>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            )}
          </>
        )}
        <div ref={bottomRef} />
      </div>

      <div className="input-bar">
        <div className="input-bar-inner">
          {canvasParagraphContext && (
            <div className="canvas-context-chip">
              <Sparkles size={14} />
              <div>
                <strong>{canvasParagraphContext.mode === "translation" ? "调整这段译文" : "调整选中段落"}</strong>
                <span>{canvasParagraphContext.paragraphText}</span>
              </div>
              <button type="button" onClick={onClearCanvasParagraphContext} aria-label="取消段落上下文" title="取消段落上下文">
                <X size={14} />
              </button>
            </div>
          )}
          {uploadedFiles.length > 0 && (
            <div className="input-attachments">
              {uploadedFiles.map((f, i) => (
                <span key={i} className={`attachment-chip${!f.uri && !f.error ? " uploading" : ""}${f.error ? " error" : ""}`}>
                  {!f.uri && !f.error ? (
                    <svg width="14" height="14" viewBox="0 0 24 24" className="attachment-ring-spinner">
                      <circle cx="12" cy="12" r="9" fill="none" stroke="var(--border)" strokeWidth="2" opacity="0.3" />
                      <circle cx="12" cy="12" r="9" fill="none" stroke="var(--brand)" strokeWidth="2"
                        strokeDasharray="56.5" strokeDashoffset="42" strokeLinecap="round" />
                    </svg>
                  ) : f.error ? (
                    <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="var(--red)" strokeWidth="2"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
                  ) : (
                    <svg width="14" height="14" viewBox="0 0 24 24" className="attachment-done-circle">
                      <circle cx="12" cy="12" r="9" fill="var(--teal)" opacity="0.15" />
                      <circle cx="12" cy="12" r="9" fill="none" stroke="var(--teal)" strokeWidth="1.5" />
                      <polyline points="8 12 11 15 16 9" fill="none" stroke="var(--teal)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                  )}
                  <span style={{ color: f.error ? "var(--red)" : "inherit" }}>{f.file.name}</span>
                  {f.uri && <button onClick={() => removeFile(i)} aria-label={text.removeFile}>&times;</button>}
                  {f.error && <button onClick={() => removeFile(i)} aria-label={text.removeFile}>&times;</button>}
                </span>
              ))}
              {uploadedFiles.some(f => !f.uri && !f.error) && <span style={{ fontSize: "0.75rem", color: "var(--ink-muted)", alignSelf: "center" }}>{text.uploading}</span>}
            </div>
          )}

          {isDragging && (
            <div style={{
              display: "flex", alignItems: "center", gap: "10px",
              padding: "10px 14px", marginBottom: "6px",
              border: "2px dashed var(--brand)",
              borderRadius: "var(--r-md)",
              background: "var(--brand-soft)",
              color: "var(--brand)",
              fontSize: "0.83rem", fontWeight: 500,
              pointerEvents: "none",
            }}>
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" style={{ flexShrink: 0 }}>
                <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                <polyline points="17 8 12 3 7 8" />
                <line x1="12" y1="3" x2="12" y2="15" />
              </svg>
              <span>{text.dropUpload || "松开即可上传文件"}</span>
            </div>
          )}

          <div className="input-box">

            <input ref={fileInputRef} type="file" multiple accept=".pdf,.docx,.doc,.txt,image/*" onChange={handleFileInput} style={{ display: "none" }} />

            <button className="input-icon-btn input-attach-btn" type="button" onClick={() => fileInputRef.current?.click()} disabled={isUploading} title={text.attachFile}>
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48" />
              </svg>
            </button>

            <textarea
              ref={textareaRef}
              className="input-textarea"
              value={input}
              onChange={handleTextareaChange}
              onKeyDown={handleKeyDown}
              disabled={isStreaming}
              placeholder={isStreaming ? text.processingPlaceholder : canvasParagraphContext ? "说明希望怎样修改这一段..." : text.inputPlaceholder}
              rows={1}
              style={{ height: "24px", overflowY: "hidden" }}
            />

            <div className="input-actions">
              {isStreaming ? (
                <button className="input-icon-btn" type="button" onClick={() => onAbort?.()} style={{ color: "var(--brand)" }}>
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><circle cx="12" cy="12" r="10" /></svg>
                </button>
              ) : (
                <button className="input-send-btn" type="button" onClick={() => void handleSend()} disabled={(!input.trim() && uploadedFiles.length === 0) || uploadedFiles.some(f => !f.uri && !f.error)} title={text.send}>
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
                    <line x1="22" y1="2" x2="11" y2="13" />
                    <polygon points="22 2 15 22 11 13 2 9 22 2" />
                  </svg>
                </button>
              )}
            </div>
          </div>
          <p className="input-hint">{text.inputHint}</p>
        </div>
      </div>

      {terminologyPreflight.status !== "idle" && terminologyPreflight.status !== "checking" && (
        <div className="terminology-preflight-overlay" role="dialog" aria-modal="true">
          <div className="terminology-preflight-modal">
            <div className="terminology-preflight-head">
              <div className="terminology-preflight-title">
                <BookOpen size={18} />
                <span>术语确认</span>
              </div>
              {(terminologyPreflight.status === "review" || terminologyPreflight.status === "saving" || terminologyPreflight.status === "notice") && (
                <button
                  className="terminology-preflight-close"
                  type="button"
                  onClick={continuePendingPreflightSubmit}
                  aria-label="暂不入库，继续翻译"
                  disabled={terminologyPreflight.status === "saving"}
                >
                  <X size={16} />
                </button>
              )}
            </div>

            {terminologyPreflight.status === "notice" ? (
              <>
                <div className="terminology-preflight-notice">
                  <strong>{terminologyPreflight.title}</strong>
                  <span>{terminologyPreflight.message}</span>
                </div>
                <div className="terminology-preflight-actions">
                  <button
                    type="button"
                    className="terminology-preflight-primary"
                    onClick={continuePendingPreflightSubmit}
                  >
                    继续翻译
                  </button>
                </div>
              </>
            ) : (
              <>
                <div className="terminology-preflight-summary">
                  已从原文中预抽取 {terminologyPreflight.candidates.length} 个候选术语。确认入库后将开始翻译，并优先使用这些术语。
                </div>
                <div className="terminology-preflight-list">
                  {terminologyPreflight.candidates.map((candidate) => (
                    <div key={candidate.id} className={`terminology-preflight-row${candidate.selected ? " selected" : ""}`}>
                      <label className="terminology-preflight-check">
                        <input
                          type="checkbox"
                          checked={candidate.selected}
                          onChange={(event) => updatePreflightCandidate(candidate.id, "selected", event.target.checked)}
                          disabled={terminologyPreflight.status === "saving"}
                        />
                        <span>{candidate.selected ? <Check size={13} /> : null}</span>
                      </label>
                      <div className="terminology-preflight-fields">
                        <div className="terminology-preflight-field">
                          <span>{candidate.sourceLanguage.toUpperCase()}</span>
                          <input
                            value={candidate.sourceTerm}
                            onChange={(event) => updatePreflightCandidate(candidate.id, "sourceTerm", event.target.value)}
                            disabled={terminologyPreflight.status === "saving"}
                          />
                        </div>
                        <div className="terminology-preflight-field">
                          <span>{candidate.targetLanguage.toUpperCase()}</span>
                          <input
                            value={candidate.targetTerm}
                            onChange={(event) => updatePreflightCandidate(candidate.id, "targetTerm", event.target.value)}
                            disabled={terminologyPreflight.status === "saving"}
                          />
                        </div>
                        {(candidate.context || candidate.reason || candidate.frequency) && (
                          <div className="terminology-preflight-meta">
                            {candidate.frequency ? `出现 ${candidate.frequency} 次` : ""}
                            {candidate.frequency && (candidate.reason || candidate.context) ? " · " : ""}
                            {candidate.reason || candidate.context}
                          </div>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
                <div className="terminology-preflight-actions">
                  <button
                    type="button"
                    className="terminology-preflight-secondary"
                    onClick={continuePendingPreflightSubmit}
                    disabled={terminologyPreflight.status === "saving"}
                  >
                    暂不入库，继续翻译
                  </button>
                  <button
                    type="button"
                    className="terminology-preflight-primary"
                    onClick={() => void savePreflightTermsAndContinue()}
                    disabled={terminologyPreflight.status === "saving"}
                  >
                    {terminologyPreflight.status === "saving" ? "保存中..." : `确认入库并翻译 (${preflightTermsPayload(terminologyPreflight.candidates).length})`}
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {/* File preview — covers only the chat column, not the canvas */}
      {filePreview && (
        <div
          className="file-preview-overlay"
          onClick={closeFilePreview}
        >
          <div
            className="file-preview-modal"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Header */}
            <div className="file-preview-header">
              <div className="file-preview-header-left">
                <span className="file-preview-type-badge">
                  {(() => {
                    const ext = filePreview.filename.split('.').pop()?.toUpperCase() || 'FILE';
                    return ext;
                  })()}
                </span>
                <span className="file-preview-filename">{filePreview.filename}</span>
              </div>
              <div className="file-preview-header-actions">
                {filePreview.docId && (
                  <a
                    className="file-preview-original-link"
                    href={`/api/v1/documents/${filePreview.docId}/raw`}
                    target="_blank"
                    rel="noreferrer"
                  >
                    <BookOpen size={14} />
                    <span>打开原文件</span>
                  </a>
                )}
                <button className="file-preview-close" onClick={closeFilePreview} aria-label="关闭预览">
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <line x1="18" y1="6" x2="6" y2="18" /><line x1="6" y1="6" x2="18" y2="18" />
                  </svg>
                </button>
              </div>
            </div>

            {/* Status bar for processing */}
            {filePreviewStatus === "processing" && (
              <div className="file-preview-status-bar">
                <span className="file-preview-status-spinner" />
                <span>文档正在解析中，请稍候...</span>
              </div>
            )}

            {/* Content */}
            <div className="file-preview-content">
              {filePreviewLoading && filePreviewStatus !== "processing" ? (
                <div className="file-preview-loading">
                  <div className="file-preview-loading-spinner" />
                  <span>加载中...</span>
                </div>
              ) : filePreview.type === 'pdf' ? (
                <div className="file-preview-quick-document">
                  <div className="file-preview-quick-note">
                    {filePreview.partial || filePreview.text.length >= DOCUMENT_PREVIEW_CHAR_LIMIT
                      ? "快速预览仅展示部分已提取内容；需要查看完整内容或核对版式时可打开原文件。"
                      : "快速预览使用已提取文本，避免重复加载整份 PDF；需要核对版式时可打开原文件。"}
                  </div>
                  {filePreviewStatus === "failed" || filePreviewStatus === "load_error" ? (
                    <div className="file-preview-error-state">
                      <span>{filePreview.text || "PDF 预览暂不可用"}</span>
                    </div>
                  ) : (
                    <pre className="file-preview-plain-text">{filePreview.text || "文件中暂无可预览文本。"}</pre>
                  )}
                </div>
              ) : filePreview.type === 'image' ? (
                <div className="file-preview-image-wrap">
                  <img src={`/api/v1/documents/${filePreview.docId}/raw`} alt={filePreview.filename} />
                </div>
              ) : filePreview.type === 'office' ? (
                <div style={{ display: "flex", flexDirection: "column", height: "100%" }}>
                  <div style={{ padding: "16px 20px", background: "var(--bg-faint, #f9fafb)", borderBottom: "1px solid var(--border)", display: "flex", alignItems: "center", justifyContent: "space-between", flexShrink: 0 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
                      <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" style={{ color: "var(--brand)" }}>
                        <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" /><polyline points="14 2 14 8 20 8" /><line x1="16" y1="13" x2="8" y2="13" /><line x1="16" y1="17" x2="8" y2="17" /><polyline points="10 9 9 9 8 9" />
                      </svg>
                      <div>
                        <div style={{ fontSize: "0.95rem", fontWeight: 500, color: "var(--ink)" }}>Office 文档 - 纯文本预览模式</div>
                        <div style={{ fontSize: "0.8rem", color: "var(--ink-muted)" }}>受限于浏览器，无法展现完整排版。请下载原件查看。</div>
                      </div>
                    </div>
                    <a href={`/api/v1/documents/${filePreview.docId}/raw`} target="_blank" download={filePreview.filename} style={{ display: "inline-flex", alignItems: "center", gap: 6, padding: "8px 14px", background: "var(--brand)", color: "#fff", borderRadius: 6, textDecoration: "none", fontWeight: 500, fontSize: "0.85rem", whiteSpace: "nowrap" }}>
                      下载原件
                    </a>
                  </div>
                  <div className="file-preview-text-content" style={{ flex: 1, overflowY: "auto", padding: "24px" }}>
                    {filePreviewStatus === "failed" || filePreviewStatus === "load_error" ? (
                      <div className="file-preview-error-state">
                        <span>{filePreview.text || "文档处理失败"}</span>
                      </div>
                    ) : (
                      <div className="doc-markdown file-preview-doc-body">
                        <ReactMarkdown remarkPlugins={[remarkGfm]} components={{ code: MarkdownCodeBlock }}>{preprocessMarkdownMath(stripPageBreakMarkers(filePreview.text || ""))}</ReactMarkdown>
                      </div>
                    )}
                  </div>
                </div>
              ) : (
                <div className="file-preview-text-content">
                  {filePreviewStatus === "failed" || filePreviewStatus === "load_error" ? (
                    <div className="file-preview-error-state">
                      <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                        <circle cx="12" cy="12" r="10" />
                        <line x1="12" y1="8" x2="12" y2="12" />
                        <line x1="12" y1="16" x2="12.01" y2="16" />
                      </svg>
                      <span>{filePreview.text || "文档处理失败"}</span>
                    </div>
                  ) : (
                    <div className="doc-markdown file-preview-doc-body">
                      <ReactMarkdown remarkPlugins={[remarkGfm]} components={{ code: MarkdownCodeBlock }}>{preprocessMarkdownMath(stripPageBreakMarkers(filePreview.text))}</ReactMarkdown>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// ── Icon helpers for suggestion cards ──────────────────────────────────────────
function IconFileSearch({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
      <polyline points="14 2 14 8 20 8" />
      <line x1="10" y1="13" x2="14" y2="13" />
      <line x1="10" y1="17" x2="16" y2="17" />
      <line x1="10" y1="9" x2="12" y2="9" />
    </svg>
  );
}
function IconTranslate({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d="M5 8l6 6" />
      <path d="M4 14l6-6 2-3" />
      <path d="M2 5h12" />
      <path d="M7 2h1" />
      <path d="M22 22l-5-10-5 10" />
      <path d="M14 18h6" />
    </svg>
  );
}
function IconFolder({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
    </svg>
  );
}
function IconUpload({ size = 16 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
      <polyline points="17 8 12 3 7 8" />
      <line x1="12" y1="3" x2="12" y2="15" />
    </svg>
  );
}

const SUGGESTION_ICONS: { variant: "oa" | "translate" | "case"; icon: React.ReactNode }[] = [
  { variant: "oa",        icon: <IconFileSearch size={13} /> },
  { variant: "translate", icon: <IconTranslate  size={13} /> },
  { variant: "case",      icon: <IconFolder     size={13} /> },
];

function EmptyState({ variant, suggestions, onSuggest, text, onFileDrop, onTranslationDrop }: { variant: "workbench" | "compact"; suggestions: Suggestion[]; onSuggest: (q: string) => void; text: ChatColumnText; onFileDrop?: (files: File[]) => void; onTranslationDrop?: (files: File[]) => void }) {
  const [dropActive, setDropActive] = useState(false);

  function handleDragOver(e: React.DragEvent) { e.preventDefault(); setDropActive(true); }
  function handleDragLeave(e: React.DragEvent) { e.preventDefault(); setDropActive(false); }
  function handleTranslationDropEvent(e: React.DragEvent) {
    e.preventDefault();
    setDropActive(false);
    const dropped = Array.from(e.dataTransfer.files).filter((f) =>
      f.name.toLowerCase().endsWith(".pdf") || f.name.toLowerCase().endsWith(".docx") || f.name.toLowerCase().endsWith(".doc") || f.name.toLowerCase().endsWith(".txt") || f.type.startsWith("image/"),
    );
    if (dropped.length > 0 && onTranslationDrop) onTranslationDrop(dropped);
  }

  if (variant === "compact") {
    return (
      <div className="chat-empty chat-empty--compact">
        <div className="chat-empty-inner">
          <div className="chat-empty-logo"><Sparkles size={19} /></div>
          <h2>{text.emptyTitle}</h2>
          <p>{text.compactAssistantDesc ?? "日常法律问题、案件思路或文件内容，都可以直接问我。"}</p>
          <div className="fm-compact-capabilities" aria-label="助手能力">
            <span><Sparkles size={13} /> {text.compactAssistantQa ?? "日常问答"}</span>
            <span><BookOpen size={13} /> {text.compactAssistantFiles ?? "附件阅读"}</span>
          </div>
          <p className="chat-empty-footnote">{text.compactAssistantFootnote ?? "需要生成正式文书时，请进入交付工作台。"}</p>
        </div>
      </div>
    );
  }

  return (
    <div className="chat-empty">
      <div className="chat-empty-inner">
        {/* Logo mark */}
        <div className="chat-empty-logo">FM</div>

        {/* Headline & description */}
        <h2>{text.emptyTitle}</h2>
        <p>{text.emptyDesc}</p>

        {/* Workflow diagram — 4 nodes with animated connectors */}
        <div className="chat-empty-flow">
          <div className="flow-node">
            <div className="flow-node-icon upload">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/>
                <polyline points="17 8 12 3 7 8"/>
                <line x1="12" y1="3" x2="12" y2="15"/>
              </svg>
            </div>
            <span className="flow-node-label">上传文件</span>
          </div>
          <div className="flow-connector">
            <div className="flow-connector-line"><div className="flow-connector-dot" /></div>
          </div>
          <div className="flow-node">
            <div className="flow-node-icon analyze">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="11" cy="11" r="8"/>
                <line x1="21" y1="21" x2="16.65" y2="16.65"/>
                <line x1="11" y1="8" x2="11" y2="14"/>
                <line x1="8" y1="11" x2="14" y2="11"/>
              </svg>
            </div>
            <span className="flow-node-label">智能分析</span>
          </div>
          <div className="flow-connector">
            <div className="flow-connector-line"><div className="flow-connector-dot" /></div>
          </div>
          <div className="flow-node">
            <div className="flow-node-icon draft">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/>
                <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/>
              </svg>
            </div>
            <span className="flow-node-label">生成草稿</span>
          </div>
          <div className="flow-connector">
            <div className="flow-connector-line"><div className="flow-connector-dot" /></div>
          </div>
          <div className="flow-node">
            <div className="flow-node-icon review">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                <polyline points="20 6 9 17 4 12"/>
              </svg>
            </div>
            <span className="flow-node-label">审核导出</span>
          </div>
        </div>

        {/* Compact assistant stays Q&A-first. Delivery shortcuts live in the workbench. */}
        {(suggestions.length > 0 || variant === "workbench") && (
          <div className="suggestion-grid">
            {suggestions.map((s, i) => {
              const iconInfo = SUGGESTION_ICONS[i];
              return (
                <button key={s.label} className="suggestion-card" onClick={() => onSuggest(s.body)}>
                  <div className="suggestion-card-header">
                    {iconInfo && (
                      <div className={`suggestion-card-icon ${iconInfo.variant}`}>
                        {iconInfo.icon}
                      </div>
                    )}
                    <strong>{s.label}</strong>
                  </div>
                  <div className="suggestion-card-body">
                    {s.body.length > 65 ? `${s.body.slice(0, 65)}…` : s.body}
                  </div>
                </button>
              );
            })}
            {variant === "workbench" && (
              <div
                className={`suggestion-card drop-zone-card${dropActive ? " drop-active" : ""}`}
                onDragOver={handleDragOver}
                onDragLeave={handleDragLeave}
                onDrop={handleTranslationDropEvent}
              >
                <div className="drop-zone-icon">
                  <IconUpload size={20} />
                </div>
                <strong>{text.dropZoneLabel}</strong>
                <span className="drop-zone-hint">{dropActive ? text.dropZoneActive : text.dropZoneHint}</span>
              </div>
            )}
          </div>
        )}

        {/* Footnote disclaimer */}
        <p className="chat-empty-footnote">
          {(text as any).emptyFootnote ?? "FlowMind 是一款专注于法律工作的 AI 助手。回复可能存在错误，请结合专业判断进行审核。"}
        </p>
      </div>
    </div>
  );
}

// ─── Execution Trace (Manus-style collapsible task list) ──────────────────────

const STAGE_LABELS_MAP: Record<string, string> = {
  intent_classifying: "意图识别",
  file_parsing: "文件读取",
  business_processing: "业务处理",
  translation: "文档翻译",
  oa_planning: "OA 答复生成",
  reply_generation: "回复整理",
};

const TOOL_ICONS: Record<string, string> = {
  translate_document: "📄",
  draft_oa_reply: "✍️",
  search_legal_knowledge: "🔍",
  read_file: "📖",
  write_file: "💾",
  explore_files: "🗂️",
};

function getToolIcon(toolName: string): string {
  return TOOL_ICONS[toolName] ?? "⚙️";
}

function getToolLabel(toolName: string, query?: string): string {
  const labels: Record<string, string> = {
    translate_document: "翻译文档",
    draft_oa_reply: "起草 OA 答复",
    search_legal_knowledge: query ? `检索：${query.slice(0, 40)}` : "检索法律知识库",
    read_file: query ? `读取文件 ${query.slice(0, 30)}` : "读取文件",
    write_file: query ? `写入文件 ${query.slice(0, 30)}` : "写入文件",
    explore_files: "浏览文件目录",
  };
  return labels[toolName] ?? toolName;
}

function formatLatencyMs(ms?: number): string {
  if (!ms) return "";
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

type ExecTraceProps = {
  processingEvents: ProcessingStageEvent[];
  toolEvents: ToolEvent[];
  agentStatus: AgentStatus;
  currentStage?: ProcessingStageEvent | null;
  isStreaming: boolean;
  thought?: AgentThought;
  text: ChatColumnText;
};

function ExecutionTrace({ processingEvents, toolEvents, agentStatus, currentStage, isStreaming, thought }: ExecTraceProps) {
  const [collapsed, setCollapsed] = useState(!isStreaming);
  const [expandedStages, setExpandedStages] = useState<Set<string>>(new Set());
  const [tick, setTick] = useState(0);

  useEffect(() => {
    if (!isStreaming) {
      setCollapsed(true);
      return;
    }
    const id = setInterval(() => setTick(t => t + 1), 1000);
    return () => clearInterval(id);
  }, [isStreaming]);

  const toggleStage = (stage: string) => {
    setExpandedStages(prev => {
      const next = new Set(prev);
      if (next.has(stage)) next.delete(stage);
      else next.add(stage);
      return next;
    });
  };

  const hasStages = processingEvents.length > 0;

  // Stage icons
  const STAGE_ICONS: Record<string, string> = {
    intent_classifying: "🧠",
    file_parsing: "📄",
    business_processing: "⚙️",
    translation: "🌐",
    oa_planning: "✍️",
    reply_generation: "💬",
  };

  function toolsForStage(stage: string): ToolEvent[] {
    const stageToolMap: Record<string, string[]> = {
      translation: ["translate_document"],
      oa_planning: ["draft_oa_reply"],
      business_processing: ["search_legal_knowledge"],
    };
    const names = stageToolMap[stage];
    if (!names) return [];
    return toolEvents.filter(t => names.includes(t.tool_name));
  }

  function getStageElapsed(stage: ProcessingStageEvent): string {
    if (stage.status === "running" && stage.ts) {
      // anchor to stage.ts so timer doesn't reset on re-render
      const secs = Math.floor((Date.now() - stage.ts) / 1000);
      return secs > 0 ? `${secs}s` : "";
    }
    const toolName = stage.stage === "translation" ? "translate_document"
      : stage.stage === "oa_planning" ? "draft_oa_reply" : "";
    if (toolName) {
      const ev = [...toolEvents].reverse().find(t => t.tool_name === toolName && t.status === "success" && t.latency_ms);
      if (ev?.latency_ms) return formatLatencyMs(ev.latency_ms);
    }
    return "";
  }

  function getStageDetail(stage: ProcessingStageEvent): string {
    if (stage.stage === "file_parsing") {
      const done = typeof stage.done === "number" ? stage.done : undefined;
      const total = typeof stage.total === "number" ? stage.total : undefined;
      if (typeof done === "number" && typeof total === "number" && total > 0) {
        return stage.status === "done" ? `已读取 ${Math.min(done, total)}/${total} 个附件` : `正在读取 ${Math.min(done, total)}/${total} 个附件`;
      }
      return stage.status === "done" ? "附件文本已准备" : "OCR 识别与文本抽取中";
    }
    if (stage.stage === "intent_classifying") return stage.status === "done" ? "已确认任务类型和处理路径" : "正在判断任务类型";
    if (stage.stage === "translation") return stage.status === "done" ? "译文已生成" : "正在生成译文";
    if (stage.stage === "oa_planning") return stage.status === "done" ? "已完成法律推理与答复方案" : "正在进行法律推理与策略规划";
    if (stage.stage === "business_processing") return stage.status === "done" ? "案件上下文已整理" : "正在整理案件上下文";
    if (stage.stage === "reply_generation") return stage.status === "done" ? "回复已整理" : "正在整理回复";
    return "";
  }

  const allDone = hasStages && processingEvents.every(e => e.status === "done");
  const hasError = processingEvents.some(e => e.status === "error");
  const activeStage = processingEvents.find(e => e.status === "running");
  const activeStageName = activeStage ? (STAGE_LABELS_MAP[activeStage.stage] ?? "处理中") : null;

  const headerLabel = allDone
    ? "全部步骤已完成"
    : hasError ? "处理过程中出现异常"
    : hasStages
      ? (activeStageName ? activeStageName : "处理中")
      : (agentStatus === "researcher" ? "资料检索中" : "初始化中");

  return (
    <div className={`exec-trace-card ${allDone ? "done" : hasError ? "error" : "running"}`}>
      {/* Header */}
      <div className="exec-trace-card-header" onClick={() => setCollapsed(c => !c)}>
        <div className="exec-trace-card-status">
          {allDone ? (
            <span className="exec-badge done">✓</span>
          ) : hasError ? (
            <span className="exec-badge error">✕</span>
          ) : (
            <span className="exec-badge-spinner" />
          )}
          <span className="exec-header-label">{headerLabel}</span>
          {!allDone && isStreaming && activeStage && activeStage.ts && (
            <span className="exec-header-elapsed">
              {Math.max(0, Math.floor((Date.now() - activeStage.ts) / 1000))}s
            </span>
          )}
        </div>
        <span className="exec-collapse-btn">{collapsed ? "▸" : "▾"}</span>
      </div>

      {/* Body */}
      {!collapsed && (
        <div className="exec-trace-card-body">
          {!hasStages ? (
            <div className="exec-stage-row running">
              <span className="exec-stage-icon">⏳</span>
              <span className="exec-stage-label">准备处理请求...</span>
              <span className="exec-dot-anim"><span /><span /><span /></span>
            </div>
          ) : (
            processingEvents.map(stage => {
              const icon = STAGE_ICONS[stage.stage] ?? "⚡";
              const label = STAGE_LABELS_MAP[stage.stage] ?? stage.stage;
              const detail = getStageDetail(stage);
              const elapsed = getStageElapsed(stage);
              const tools = toolsForStage(stage.stage);
              const isExpanded = expandedStages.has(stage.stage);

              // File parsing special: progress bar
              if (stage.stage === "file_parsing" && stage.status === "running") {
                const done = typeof stage.done === "number" ? stage.done : 0;
                const total = typeof stage.total === "number" ? stage.total : 0;
                const pct = total > 0 ? Math.round((Math.min(done, total) / total) * 100) : 0;
                return (
                  <div key={stage.stage} className="exec-stage-row running">
                    <span className="exec-stage-icon">{icon}</span>
                    <div className="exec-stage-content">
                      <div className="exec-stage-top">
                        <span className="exec-stage-label">{label}</span>
                        {elapsed && <span className="exec-stage-elapsed">{elapsed}</span>}
                      </div>
                      <div className="exec-file-progress">
                        <div className="exec-file-bar-track">
                          <div
                            className={`exec-file-bar-fill ${total > 0 ? "det" : ""}`}
                            style={total > 0 ? { width: `${pct}%` } : undefined}
                          />
                        </div>
                        {total > 0 && <span className="exec-file-count">{Math.min(done, total)}/{total}</span>}
                      </div>
                    </div>
                  </div>
                );
              }

              return (
                <div key={stage.stage} className={`exec-stage-row ${stage.status}`}>
                  <span className="exec-stage-icon">{icon}</span>
                  <div className="exec-stage-content">
                    <div
                      className="exec-stage-top"
                      onClick={() => tools.length > 0 && toggleStage(stage.stage)}
                      style={{ cursor: tools.length > 0 ? "pointer" : "default" }}
                    >
                      <span className="exec-stage-label">{label}</span>
                      <div className="exec-stage-meta">
                        {elapsed && (
                          <span className={`exec-stage-time ${stage.status === "running" ? "live" : ""}`}>
                            {elapsed}
                          </span>
                        )}
                        {stage.status === "done" && <span className="exec-stage-check">✓</span>}
                        {stage.status === "error" && <span className="exec-stage-err">✕</span>}
                        {stage.status === "running" && <span className="exec-stage-spinner" />}
                        {tools.length > 0 && (
                          <span className="exec-expand-arrow">{isExpanded ? "▴" : "▾"}</span>
                        )}
                      </div>
                    </div>
                    {detail && <div className="exec-stage-detail">{detail}</div>}
                    {tools.length > 0 && isExpanded && (
                      <div className="exec-tools-list">
                        {tools.map((tool, i) => (
                          <div key={`${tool.tool_name}-${i}`} className={`exec-tool-item ${tool.status}`}>
                            <span className="exec-tool-icon-sm">{getToolIcon(tool.tool_name)}</span>
                            <span className="exec-tool-name">{getToolLabel(tool.tool_name, tool.query)}</span>
                            {tool.latency_ms && <span className="exec-tool-time">{formatLatencyMs(tool.latency_ms)}</span>}
                            {tool.status === "success" && <span className="exec-tool-ok">✓</span>}
                            {tool.status === "running" && <span className="exec-tool-spin" />}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>
      )}
    </div>
  );
}

function PreflightCheckingTrace({ message }: { message: string }) {
  const [startTs] = useState(() => Date.now());
  const [elapsed, setElapsed] = useState(0);

  useEffect(() => {
    const id = setInterval(() => {
      setElapsed(Math.floor((Date.now() - startTs) / 1000));
    }, 1000);
    return () => clearInterval(id);
  }, [startTs]);

  return (
    <div className="exec-trace-card running">
      <div className="exec-trace-card-header">
        <div className="exec-trace-card-status">
          <span className="exec-badge-spinner" />
          <span className="exec-header-label">文档解析与术语抽取</span>
          <span className="exec-header-elapsed">{elapsed}s</span>
        </div>
        <span className="exec-collapse-btn">▾</span>
      </div>
      <div className="exec-trace-card-body">
        <div className="exec-stage-row running">
          <span className="exec-stage-icon">📄</span>
          <div className="exec-stage-content">
            <div className="exec-stage-top">
              <span className="exec-stage-label">正在提取原文候选术语...</span>
              <div className="exec-stage-meta">
                <span className="exec-stage-time live">{elapsed}s</span>
                <span className="exec-stage-spinner" />
              </div>
            </div>
            <div className="exec-stage-detail" style={{ marginTop: 2 }}>{message}</div>
            <div className="exec-file-progress" style={{ marginTop: 6 }}>
              <div className="exec-file-bar-track">
                <div className="exec-file-bar-fill" />
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
