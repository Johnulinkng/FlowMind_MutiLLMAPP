"use client";

import { useState, useEffect, useCallback, useRef, useMemo } from "react";
import { useRouter } from "next/navigation";
import dynamic from "next/dynamic";
import { useAgentStream } from "@/hooks/useAgentStream";
import { ChatColumn } from "@/components/agent/chat-column";
import { RunLog } from "@/components/agent/run-log";
import { Panel, Group as PanelGroup, Separator as PanelResizeHandle } from "react-resizable-panels";
import type { CanvasContent, ChatMsg } from "@/components/agent/chat-types";
import { buildTranslationDocumentVfs, extractOaComplianceArtifactFromVfs, findLastUnboundDraftReadyMessageId, parseTranslationManifest, selectCanvasDraftFromVfs } from "@/lib/canvas-artifacts";
import { stripPageBreakMarkers } from "@/lib/page-breaks";
import { useI18n } from "@/components/providers/i18n-provider";
import {
  MessageSquare, BookOpen, FolderOpen, Plus, ChevronDown, ChevronRight, Activity, LogOut, Bell, Scale, FileText, Loader2, CheckCircle2
} from "lucide-react";
import { ReleaseNotesModal, CURRENT_VERSION, RELEASE_NOTES } from "@/components/ui/ReleaseNotesModal";

const KnowledgePanelLoading = () => (
  <div style={{ padding: 24, color: "var(--ink-muted)", fontSize: "0.85rem" }}>Loading...</div>
);
const TerminologyPanel = dynamic(() => import("@/components/knowledge/TerminologyPanel"), { loading: KnowledgePanelLoading });
const CasePrecedentsPanel = dynamic(() => import("@/components/knowledge/CasePrecedentsPanel"), { loading: KnowledgePanelLoading });
const PatentIPPanel = dynamic(() => import("@/components/knowledge/PatentIPPanel"), { loading: KnowledgePanelLoading });
const RAGHealthPanel = dynamic(() => import("@/components/knowledge/RAGHealthPanel"), { loading: KnowledgePanelLoading });
const ArtifactsPanel = dynamic(
  () => import("@/components/agent/artifacts-panel").then((mod) => mod.ArtifactsPanel),
  { loading: () => <div style={{ padding: 24, color: "var(--ink-muted)", fontSize: "0.85rem" }}>Loading canvas...</div> },
);

interface DashboardSummary {
  requestCount: number;
  successCount: number;
  failureCount: number;
  successRate: number;
  totalTokens: number;
  promptTokens: number;
  completionTokens: number;
  searchCount: number;
  imageCount: number;
  responseCost: number;
  averageDurationMs: number;
  lastSeen: string | null;
}

type TranslationCanvasPatch = {
  draft: string;
  draftSegments?: CanvasContent["draftSegments"];
  vfsFiles?: Record<string, string>;
};
interface UserDashboard {
  summary: DashboardSummary;
}

interface Session {
  id: string;
  caseId?: string;
  title: string;
  updatedAt: string;
  isActive?: boolean;
}

type SessionTaskStatus = "processing" | "completed";

interface Case {
  id: string;
  title: string;
  status?: string;
  updatedAt?: string;
  deadlineAt?: string;  // OA reply deadline (ISO 8601)
}

type SidebarView = "sessions" | "runlog" | "knowledge" | "cases" | "dashboard";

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
  if (intent === "translation") return "Translation";
  if (intent === "oa_drafting") return "OA reply";
  return "Document draft";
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

function hydrateLazyCanvasContents(content: CanvasContent): CanvasContent[] {
  if (!content.lazyVfsEncoded) return [content];

  const intent = normalizeCanvasIntent(content.intent);
  const vfsFiles = decodeCanvasFiles(content.lazyVfsEncoded);
  const translationCanvases = intent === "translation"
    ? buildTranslationCanvasContents(vfsFiles, intent)
    : [];
  if (translationCanvases.length > 0) return translationCanvases;

  const draft = selectCanvasDraftFromVfs(vfsFiles, intent, content.lazyFallbackDraft ?? content.draft ?? "");
  const sourceDocText = vfsFiles["source.txt"] || (content.lazyDocId ? `__LAZY_DOC__:${content.lazyDocId}` : content.sourceDocText ?? "");

  return [{
    ...content,
    draft,
    sourceDocText,
    vfsFiles,
    segments: parseSegments(vfsFiles["segments.json"]),
    draftSegments: parseDraftSegments(vfsFiles["draft_segments.json"]),
    lazyVfsEncoded: undefined,
    lazyFallbackDraft: undefined,
    lazyDocId: undefined,
  }];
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
    return {
      intent: normalizeCanvasIntent(manifest.intent ?? fallbackIntent ?? "translation"),
      title: doc.title,
      translationDocId: doc.id,
      draft: docVfs["draft.txt"] ?? "",
      sourceDocText: docVfs["source.txt"] ?? "",
      vfsFiles: docVfs,
      segments: parseSegments(docVfs["segments.json"]),
      draftSegments: parseDraftSegments(docVfs["draft_segments.json"]),
    };
  });
}

function CaseDetailPanel({
  caseId, caseTitle, sessions, activeSessionId, sessionTaskStatus, onSelectSession, onRenameCase,
}: {
  caseId: string;
  caseTitle: string;
  sessions: Session[];
  activeSessionId: string | null;
  sessionTaskStatus: Record<string, SessionTaskStatus>;
  onSelectSession: (id: string) => void;
  onRenameCase: (title: string) => Promise<void>;
}) {
  const [docs, setDocs] = useState<{ id: string; filename: string; type: string; parseStatus: string; sizeBytes: number; uploadedAt: string }[]>([]);
  const [docsExpanded, setDocsExpanded] = useState(false);
  const [sessExpanded, setSessExpanded] = useState(true);
  const [renaming, setRenaming] = useState(false);
  const [renameVal, setRenameVal] = useState(caseTitle);

  useEffect(() => {
    if (docsExpanded) {
      fetch(`/api/v1/cases/${caseId}/documents`, { credentials: "include" })
        .then(r => r.ok ? r.json() : [])
        .then(setDocs)
        .catch(() => {});
    }
  }, [caseId, docsExpanded]);

  const parseStatusColor = (s: string) =>
    s === "completed" ? "var(--teal)" : s === "failed" ? "var(--red)" : "var(--amber, #e8a838)";

  return (
    <div style={{ paddingLeft: 16, paddingBottom: 6, borderLeft: "2px solid var(--border)", marginLeft: 6 }}>
      {/* Rename */}
      {renaming ? (
        <div style={{ display: "flex", gap: 4, alignItems: "center", padding: "4px 0" }}>
          <input
            value={renameVal}
            onChange={e => setRenameVal(e.target.value)}
            onKeyDown={async e => { if (e.key === "Enter") { await onRenameCase(renameVal); setRenaming(false); } if (e.key === "Escape") setRenaming(false); }}
            autoFocus
            style={{ flex: 1, fontSize: "0.78rem", padding: "3px 6px", borderRadius: 4, border: "1px solid var(--border-strong)", background: "var(--bg)", color: "var(--ink)", outline: "none" }}
          />
          <button onClick={async () => { await onRenameCase(renameVal); setRenaming(false); }} style={{ fontSize: "0.72rem", padding: "2px 6px", borderRadius: 4, background: "var(--brand)", color: "#fff", border: "none", cursor: "pointer" }}>✓</button>
          <button onClick={() => setRenaming(false)} style={{ fontSize: "0.72rem", padding: "2px 6px", borderRadius: 4, background: "var(--bg-elevated)", color: "var(--ink-muted)", border: "1px solid var(--border)", cursor: "pointer" }}>✕</button>
        </div>
      ) : (
        <button onClick={() => { setRenameVal(caseTitle); setRenaming(true); }} style={{ fontSize: "0.72rem", color: "var(--ink-muted)", background: "none", border: "none", cursor: "pointer", padding: "2px 0", display: "flex", alignItems: "center", gap: 4 }}>
          <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7" /><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z" /></svg>
          重命名
        </button>
      )}

      {/* Sessions */}
      <button onClick={() => setSessExpanded(e => !e)} style={{ display: "flex", alignItems: "center", gap: 4, fontSize: "0.73rem", color: "var(--ink-muted)", background: "none", border: "none", cursor: "pointer", padding: "4px 0", width: "100%" }}>
        {sessExpanded ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
        <span>对话记录 ({sessions.length})</span>
      </button>
      {sessExpanded && sessions.length > 0 && (
        <div style={{ display: "flex", flexDirection: "column", gap: 1, marginBottom: 4 }}>
          {sessions.map(s => (
            (() => {
              const status = sessionTaskStatus[s.id] ?? (s.isActive ? "processing" : undefined);
              const isCompleted = status === "completed";
              return (
            <button key={s.id} onClick={() => onSelectSession(s.id)}
              style={{ display: "flex", alignItems: "center", gap: 6, padding: "3px 6px", borderRadius: 4, background: s.id === activeSessionId ? "var(--brand-soft)" : isCompleted ? "rgba(246, 181, 105, 0.16)" : "transparent", border: "none", cursor: "pointer", textAlign: "left", fontSize: "0.75rem", color: s.id === activeSessionId ? "var(--brand)" : isCompleted ? "#c46f1c" : "var(--ink-muted)", transition: "background 0.1s" }}>
              {status === "processing" ? <Loader2 size={11} className="history-status-spinner" /> : isCompleted ? <CheckCircle2 size={11} /> : <MessageSquare size={11} />}
              <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{s.title}</span>
            </button>
              );
            })()
          ))}
        </div>
      )}

      {/* Documents */}
      <button onClick={() => setDocsExpanded(e => !e)} style={{ display: "flex", alignItems: "center", gap: 4, fontSize: "0.73rem", color: "var(--ink-muted)", background: "none", border: "none", cursor: "pointer", padding: "4px 0", width: "100%" }}>
        {docsExpanded ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
        <span>案件文件</span>
      </button>
      {docsExpanded && (
        <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
          {docs.length === 0 ? (
            <span style={{ fontSize: "0.72rem", color: "var(--ink-faint)", fontStyle: "italic", paddingLeft: 4 }}>暂无文件</span>
          ) : docs.map(d => (
            <div key={d.id} style={{ fontSize: "0.72rem", padding: "3px 6px", borderRadius: 4, background: "var(--bg-elevated)", border: "1px solid var(--border)" }}>
              <div style={{ fontWeight: 500, color: "var(--ink)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{d.filename}</div>
              <div style={{ display: "flex", gap: 6, marginTop: 1, color: "var(--ink-muted)" }}>
                <span style={{ color: parseStatusColor(d.parseStatus) }}>●</span>
                <span>{d.parseStatus}</span>
                <span>·</span>
                <span>{new Date(d.uploadedAt).toLocaleDateString("zh-CN")}</span>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function DashboardInline({ onClose, text }: {
  onClose: () => void;
  text: {
    dashboardTitle: string;
    loading: string;
    sessions: string;
    messages: string;
    tokens: string;
    cost: string;
    noData: string;
  };
}) {
  const [data, setData] = useState<UserDashboard | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    void (async () => {
      try {
        const res = await fetch("/api/me/dashboard?days=14", { credentials: "include" });
        if (res.ok) setData(await res.json());
      } catch {
        // non-blocking
      } finally {
        setLoading(false);
      }
    })();
  }, []);

  const statCard = (label: string, value: string | number, accent?: string) => (
    <div style={{
      background: "var(--bg-surface)",
      borderRadius: 8,
      padding: "10px 12px",
      border: "1px solid var(--border)",
      transition: "border-color 0.15s",
    }}>
      <div style={{ fontSize: "0.7rem", color: "var(--ink-muted)", marginBottom: 2, letterSpacing: "0.02em" }}>{label}</div>
      <div style={{ fontSize: "1rem", fontWeight: 700, color: accent || "var(--ink)", letterSpacing: "-0.01em" }}>{value}</div>
    </div>
  );

  return (
    <div style={{ padding: "12px 14px", fontSize: "0.78rem", color: "var(--ink)", background: "var(--bg-elevated)", borderRadius: 8, marginTop: 6, border: "1px solid var(--border)" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 10 }}>
        <span style={{ fontWeight: 700, fontSize: "0.82rem" }}>{text.dashboardTitle}</span>
        <button onClick={onClose} style={{ background: "none", border: "none", cursor: "pointer", color: "var(--ink-muted)", fontSize: "0.85rem", lineHeight: 1, padding: "2px 4px", borderRadius: 4 }}
          onMouseEnter={(e) => { e.currentTarget.style.color = "var(--ink)"; }}
          onMouseLeave={(e) => { e.currentTarget.style.color = "var(--ink-muted)"; }}
        >✕</button>
      </div>
      {loading ? (
        <div style={{ color: "var(--ink-muted)", textAlign: "center", padding: "12px 0" }}>{text.loading}</div>
      ) : data?.summary ? (
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6 }}>
          {statCard(text.sessions, data.summary.requestCount ?? 0, "var(--brand)")}
          {statCard("成功率", `${data.summary.successRate ?? 0}%`, "var(--teal)")}
          {statCard(text.tokens, (data.summary.totalTokens ?? 0).toLocaleString())}
          {statCard(text.cost, `$${(data.summary.responseCost ?? 0).toFixed(4)}`)}
        </div>
      ) : (
        <div style={{ color: "var(--ink-muted)", textAlign: "center", padding: "12px 0" }}>{text.noData}</div>
      )}
    </div>
  );
}

function groupSessionsByDate(sessions: Session[], labels: { today: string; yesterday: string; earlier: string }): { label: string; items: Session[] }[] {
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const yesterday = today - 86400000;
  const groups: Record<string, Session[]> = {
    [labels.today]: [],
    [labels.yesterday]: [],
    [labels.earlier]: [],
  };

  for (const s of sessions) {
    const t = new Date(s.updatedAt).getTime();
    if (t >= today) groups[labels.today]!.push(s);
    else if (t >= yesterday) groups[labels.yesterday]!.push(s);
    else groups[labels.earlier]!.push(s);
  }

  return Object.entries(groups)
    .filter(([, items]) => items.length > 0)
    .map(([label, items]) => ({ label, items }));
}

/* ── Knowledge full-width view (renders in main-area) ── */
function upsertActiveSession(prev: Session[], session: Session, removeSessionId?: string | null): Session[] {
  const rest = prev
    .filter((item) => item.id !== session.id && item.id !== removeSessionId)
    .map((item) => item.isActive ? { ...item, isActive: false } : item);
  return [session, ...rest].slice(0, 100);
}

type KbSection = "terminology" | "cases" | "patents" | "health";

const KnowledgeFullView = () => {
  const [kbActive, setKbActive] = useState<KbSection>("cases");
  const KB_NAV: { id: KbSection; icon: React.ReactNode; label: string; sub: string }[] = [
    { id: "terminology", icon: <BookOpen size={16} />, label: "专利翻译词典", sub: "双语术语库" },
    { id: "cases",       icon: <Scale size={16} />,        label: "类案判例库",    sub: "民事与刑事卷宗" },
    { id: "patents",     icon: <FileText size={16} />,   label: "专利参考库",    sub: "现有技术文献" },
    { id: "health",      icon: <Activity size={16} />,   label: "RAG 健康监控",  sub: "向量集连通状态" },
  ];
  const cur = KB_NAV.find(n => n.id === kbActive)!;
  return (
    <div style={{ display: "flex", height: "100%", overflow: "hidden" }}>
      {/* Left sub-nav */}
      <aside style={{
        width: 220, minWidth: 220, display: "flex", flexDirection: "column", gap: 4,
        padding: "20px 12px", borderRight: "1px solid var(--paper-line)",
        background: "var(--paper-surface-muted)", overflowY: "auto",
      }}>
        <div style={{ display: "flex", alignItems: "center", gap: 8, padding: "0 8px 12px", borderBottom: "1px solid var(--paper-line)", marginBottom: 8 }}>
          <BookOpen size={18} style={{ color: "var(--brand)" }} />
          <span style={{ fontSize: "0.92rem", fontWeight: 700, color: "var(--paper-ink-strong)" }}>律所知识引擎</span>
        </div>
        <div style={{ fontSize: "0.7rem", fontWeight: 600, color: "var(--paper-ink-faint)", textTransform: "uppercase", letterSpacing: "0.05em", padding: "8px 8px 4px" }}>律所知识资产库</div>
        {KB_NAV.slice(0, 3).map(item => (
          <button key={item.id} onClick={() => setKbActive(item.id)} style={{
            display: "flex", alignItems: "center", gap: 10, padding: "10px 12px", borderRadius: 10,
            border: "none", cursor: "pointer", textAlign: "left", transition: "all 0.15s",
            background: kbActive === item.id ? "linear-gradient(135deg, rgba(252,192,122,0.18) 0%, rgba(249,181,103,0.1) 100%)" : "transparent",
            color: kbActive === item.id ? "var(--paper-accent)" : "var(--paper-ink-soft)",
            fontWeight: kbActive === item.id ? 600 : 400,
          }}>
            {item.icon}
            <span style={{ display: "flex", flexDirection: "column" }}>
              <span style={{ fontSize: "0.84rem" }}>{item.label}</span>
              <span style={{ fontSize: "0.7rem", color: "var(--paper-ink-faint)" }}>{item.sub}</span>
            </span>
          </button>
        ))}
        <div style={{ fontSize: "0.7rem", fontWeight: 600, color: "var(--paper-ink-faint)", textTransform: "uppercase", letterSpacing: "0.05em", padding: "16px 8px 4px" }}>系统监控</div>
        {KB_NAV.slice(3).map(item => (
          <button key={item.id} onClick={() => setKbActive(item.id)} style={{
            display: "flex", alignItems: "center", gap: 10, padding: "10px 12px", borderRadius: 10,
            border: "none", cursor: "pointer", textAlign: "left", transition: "all 0.15s",
            background: kbActive === item.id ? "linear-gradient(135deg, rgba(252,192,122,0.18) 0%, rgba(249,181,103,0.1) 100%)" : "transparent",
            color: kbActive === item.id ? "var(--paper-accent)" : "var(--paper-ink-soft)",
            fontWeight: kbActive === item.id ? 600 : 400,
          }}>
            {item.icon}
            <span style={{ display: "flex", flexDirection: "column" }}>
              <span style={{ fontSize: "0.84rem" }}>{item.label}</span>
              <span style={{ fontSize: "0.7rem", color: "var(--paper-ink-faint)" }}>{item.sub}</span>
            </span>
          </button>
        ))}
      </aside>
      {/* Right content */}
      <div style={{ flex: 1, display: "flex", flexDirection: "column", overflow: "hidden" }}>
        <header style={{
          display: "flex", alignItems: "center", gap: 12, padding: "16px 28px",
          borderBottom: "1px solid var(--paper-line)", background: "var(--paper-surface)",
        }}>
          <h1 style={{ fontSize: "1.1rem", fontWeight: 700, color: "var(--paper-ink-strong)", margin: 0 }}>{cur.label}</h1>
          <span style={{ fontSize: "0.8rem", color: "var(--paper-ink-faint)" }}>{cur.sub}</span>
        </header>
        <section style={{ flex: 1, overflowY: "auto", padding: "24px 28px" }}>
          {kbActive === "terminology" && <TerminologyPanel />}
          {kbActive === "cases" && <CasePrecedentsPanel />}
          {kbActive === "patents" && <PatentIPPanel />}
          {kbActive === "health" && <RAGHealthPanel />}
        </section>
      </div>
    </div>
  );
};

export default function WorkbenchPage() {
  const { state, run, abort, reset } = useAgentStream();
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
  const [sidebarView, setSidebarView] = useState<SidebarView>("sessions");
  const [casesExpanded, setCasesExpanded] = useState(true);
  const [userName, setUserName] = useState("User");
  const [userRole, setUserRole] = useState<string>("user");
  const [showUserMenu, setShowUserMenu] = useState(false);
  const [authReady, setAuthReady] = useState(false);
  const [canvasDismissed, setCanvasDismissed] = useState(false);
  /** Currently selected canvas message ID — when set, ArtifactsPanel shows that message's canvasContent */
  const [activeCanvasMsgId, setActiveCanvasMsgId] = useState<string | null>(null);
  const [canvasContentOverrides, setCanvasContentOverrides] = useState<Record<string, CanvasContent>>({});
  const router = useRouter();
  const didInitialActiveSessionSelectRef = useRef(false);
  const pendingSessionIdRef = useRef<string | null>(null);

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

  const chatColumnRef = useRef<HTMLDivElement>(null);
  const [chatHeight, setChatHeight] = useState<number | undefined>(undefined);

  const intentCards = [
    { label: text.intent1Label, body: text.intent1Body },
    { label: text.intent2Label, body: text.intent2Body },
    { label: text.intent3Label, body: text.intent3Body },
  ];

  const collapseCanvas = useCallback(() => {
    setCanvasDismissed(true);
    setActiveCanvasMsgId(null);
  }, []);

  const switchSidebarView = useCallback((nextView: SidebarView) => {
    collapseCanvas();
    setSidebarView(nextView);
  }, [collapseCanvas]);

  const redirectToLogin = useCallback(() => {
    const next = typeof window !== "undefined"
      ? `${window.location.pathname}${window.location.search}`
      : "/workbench";
    router.push(`/login?next=${encodeURIComponent(next)}`);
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
    const sessRes = await fetch("/api/v1/sessions", { credentials: "include" });
    if (!sessRes.ok) return [];
    const remoteSessions = (await sessRes.json() as Session[]).slice(0, 100);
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
        if (status === "completed") {
          next[sessionId] = status;
        }
      }

      for (const sessionId of activeIds) {
        if (next[sessionId] !== "processing") {
          next[sessionId] = "processing";
          changed = true;
        }
      }

      if (Object.keys(next).length !== Object.keys(prev).length) changed = true;
      return changed ? next : prev;
    });
    return visibleSessions;
  }, []);

  // Step 1: verify session first — prevents 401 race on fresh login
  useEffect(() => {
    void (async () => {
      try {
        const res = await fetch("/api/session", { credentials: "include" });
        if (!res.ok) { redirectToLogin(); return; }
        const data = await res.json();
        if (!data?.user) { redirectToLogin(); return; }
        if (data.user.displayName) setUserName(data.user.displayName);
        if (data.user.role) setUserRole(data.user.role);
        setAuthReady(true);
      } catch {
        // network error — don't redirect to avoid loop if gateway is momentarily down
      }
    })();
  }, [redirectToLogin]);

  // Step 2: load sessions + cases only after auth is confirmed
  useEffect(() => {
    if (!authReady) return;
    void (async () => {
      try {
        const [, caseRes] = await Promise.all([
          refreshSessions(false),
          fetch("/api/v1/cases", { credentials: "include" }),
        ]);
        if (caseRes.ok) setCases(await caseRes.json() as Case[]);
      } catch {
        // non-blocking
      } finally {
        setIsSidebarLoading(false);
      }
    })();
  }, [authReady, refreshSessions]);

  useEffect(() => {
    if (!authReady) return;
    const timer = window.setInterval(() => {
      void refreshSessions(true).catch(() => {});
    }, 5000);
    return () => window.clearInterval(timer);
  }, [authReady, refreshSessions]);

  // Auto-select active session on initial load
  useEffect(() => {
    if (isSidebarLoading || activeSessionId || didInitialActiveSessionSelectRef.current) return;
    didInitialActiveSessionSelectRef.current = true;
    if (sessions.length > 0) {
      const activeSess = sessions.find(s => s.isActive);
      if (activeSess) handleSelectSession(activeSess.id);
    }
  }, [isSidebarLoading, sessions, activeSessionId]); // eslint-disable-line react-hooks/exhaustive-deps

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

  const handleSubmit = useCallback((query: string, caseId?: string) => {
    setCanvasDismissed(false);
    setActiveCanvasMsgId(null);
    setSidebarView("sessions");
    if (caseId) setActiveCaseId(caseId);
    const runSessionId = activeSessionId?.startsWith("pending_") ? undefined : activeSessionId ?? undefined;
    const submittedAt = new Date().toISOString();
    const cleanTitle = query.replace(/[\n#*`\-]/g, " ").replace(/\s+/g, " ").trim();
    const title = cleanTitle ? (cleanTitle.length > 20 ? `${cleanTitle.slice(0, 20)}...` : cleanTitle) : text.newSession;
    if (!runSessionId) {
      const pendingSessionId = `pending_${Date.now()}`;
      pendingSessionIdRef.current = pendingSessionId;
      setActiveSessionId(pendingSessionId);
      setSessions((prev) => upsertActiveSession(prev.filter((session) => !session.id.startsWith("pending_")), {
        id: pendingSessionId,
        caseId: caseId ?? activeCaseId ?? undefined,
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
          caseId: caseId ?? existing?.caseId ?? activeCaseId ?? undefined,
          title: existing?.title || title,
          updatedAt: submittedAt,
          isActive: true,
        });
      });
      setSessionTaskStatus((prev) => ({ ...prev, [runSessionId]: "processing" }));
    }
    void run(query, runSessionId, caseId ?? activeCaseId ?? undefined);
  }, [run, activeSessionId, activeCaseId, text.newSession]);

  const handleCanvasDiscuss = useCallback((paragraphText: string) => {
    const paragraph = paragraphText.trim();
    if (!paragraph) return;

    const query = `我们只讨论画布里的这一段：\n\n${paragraph}\n\n请先说说这段在 OA 答复里的作用、风险和可优化方向。`;
    setCanvasDismissed(false);
    setActiveCanvasMsgId(null);
    setChatMessages(prev => [
      ...prev,
      {
        id: `user_canvas_${Date.now()}`,
        role: "user",
        text: query,
      },
    ]);
    void run(query, activeSessionId ?? undefined, activeCaseId ?? undefined);
  }, [run, activeSessionId, activeCaseId]);

  const handleNewChat = useCallback(() => {
    collapseCanvas();
    abort();
    reset();
    pendingSessionIdRef.current = null;
    setActiveSessionId(null);
    setChatMessages([]);
    setCanvasContentOverrides({});
  }, [collapseCanvas, abort, reset]);

  const handleSelectSession = useCallback(async (sessionId: string) => {
    collapseCanvas();
    abort();
    reset();
    setActiveSessionId(sessionId);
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
              });
            }

            hydratedMessages.push({
              id: `hist_${i}_draft`,
              role: "assistant",
              text: "__DRAFT_READY__",
              persistedMessageId: m.id,
              canvasContent,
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

        setChatMessages(hydratedMessages);
        setActiveCanvasMsgId(null);
      }
    } catch {
      // non-blocking
    } finally {
      setIsSessionLoading(false);
      
      if (selectedSession?.isActive) {
        void run("", sessionId, selectedSession.caseId);
      }
    }
  }, [collapseCanvas, abort, reset, sessions, attachmentOnlyPlaceholder, run]);

  const handleNewCase = useCallback(async () => {
    try {
      const res = await fetch("/api/v1/cases", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: text.newCase }),
      });
      if (res.ok) {
        const newCase: Case = await res.json();
        setCases((prev) => [newCase, ...prev]);
        setActiveCaseId(newCase.id);
        setActiveCaseDetail(newCase);
      }
    } catch {
      // non-blocking
    }
  }, [text.newCase]);

  const handleSelectCase = useCallback(async (caseId: string) => {
    collapseCanvas();
    setActiveCaseId(caseId);
    try {
      const res = await fetch(`/api/v1/cases/${encodeURIComponent(caseId)}`, { credentials: "include" });
      if (res.ok) {
        const detail: Case = await res.json();
        setActiveCaseDetail(detail);
      }
    } catch {
      // non-blocking
    }
  }, [collapseCanvas]);

  useEffect(() => {
    const el = chatColumnRef.current;
    if (!el) return;
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (entry) setChatHeight(entry.contentRect.height);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);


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
  const shouldUseLiveCanvas = state.isStreaming || pendingDraftMarkerId !== null || (!latestHistoryCanvasContent && hasLiveCanvasSignal);
  const baseCanvasContent = activeCanvasContent ?? (shouldUseLiveCanvas ? liveCanvasContent : latestHistoryCanvasContent);
  const currentCanvasKey =
    activeCanvasMsgId ??
    pendingDraftMarkerId ??
    (!state.isStreaming ? latestHistoryCanvasMessage?.id ?? null : null) ??
    (hasLiveCanvasSignal ? "__live__" : null);
  const currentCanvasMessage = currentCanvasKey
    ? chatMessages.find(m => m.id === currentCanvasKey) ?? null
    : null;
  const canvasStorageKey = currentCanvasKey
    ? `${activeSessionId ?? state.sessionId ?? activeCaseId ?? "local"}:${currentCanvasKey}`
    : null;
  const canvasOverride = canvasStorageKey ? canvasContentOverrides[canvasStorageKey] : null;
  const canvasPanelContent: CanvasContent = useMemo(() => {
    const base = canvasOverride ?? baseCanvasContent ?? liveCanvasContent;
    if (!base || Object.keys(state.vfsFiles).length === 0) return base;

    // If the user has made local edits (canvasOverride), those files must take precedence
    // over the agent's live state to prevent edits (e.g. translation_edits.json) from being clobbered.
    const mergedVfs = canvasOverride
      ? { ...state.vfsFiles, ...(base.vfsFiles || {}) }
      : { ...(base.vfsFiles || {}), ...state.vfsFiles };

    return {
      ...base,
      vfsFiles: mergedVfs
    };
  }, [canvasOverride, baseCanvasContent, liveCanvasContent, state.vfsFiles]);
  const oaComplianceArtifact = extractOaComplianceArtifactFromVfs(
    canvasPanelContent.vfsFiles ?? state.vfsFiles,
    canvasPanelContent.intent ?? state.canvasIntent,
  );

  // Lazy loading of source document texts for opened canvas artifacts
  const [fetchingLazyDocs, setFetchingLazyDocs] = useState<Set<string>>(new Set());
  useEffect(() => {
    if (showCanvas && baseCanvasContent?.sourceDocText?.startsWith("__LAZY_DOC__:")) {
      const docId = baseCanvasContent.sourceDocText.slice(13);
      if (fetchingLazyDocs.has(docId)) return;
      
      setFetchingLazyDocs(prev => new Set(prev).add(docId));
      fetch(`/api/v1/internal/documents/${encodeURIComponent(docId)}/text?parseMode=default`, { credentials: "include" })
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
          if (m.role === "assistant" && m.content?.includes("__DRAFT_READY__") && m.content.includes("__VFS_FILES__:")) {
            const vfsLine = m.content.split("\n").find(l => l.startsWith("__VFS_FILES__:"));
            if (vfsLine) {
              const files = decodeCanvasFiles(vfsLine.slice("__VFS_FILES__:".length).trim());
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

  const handleTranslationDraftChange = useCallback((patch: TranslationCanvasPatch) => {
    if (!currentCanvasKey || !canvasStorageKey) return;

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
    if (sessionIdForPatch) {
      void fetch(`/api/v1/sessions/${encodeURIComponent(sessionIdForPatch)}/canvas`, {
        method: "PATCH",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          messageId: currentCanvasMessage?.persistedMessageId,
          intent: canvasPanelContent.intent,
          draft: patch.draft,
          vfsFiles: patch.vfsFiles,
        }),
      })
        .then(async (res) => {
          if (!res.ok) return null;
          return res.json() as Promise<{ messageId?: string }>;
        })
        .then((payload) => {
          const persistedMessageId = payload?.messageId;
          if (!persistedMessageId || !currentCanvasKey) return;
          setChatMessages(prev => prev.map((message) =>
            message.id === currentCanvasKey ? { ...message, persistedMessageId } : message
          ));
        })
        .catch(() => {});
    }
  }, [activeSessionId, state.sessionId, currentCanvasKey, canvasStorageKey, canvasPanelContent, currentCanvasMessage?.persistedMessageId]);

  const handleCloseCanvas = collapseCanvas;

  const handleViewCanvas = useCallback((msgId: string) => {
    const target = chatMessages.find((message) => message.id === msgId);
    if (!target?.canvasContent) {
      setActiveCanvasMsgId(msgId);
      setCanvasDismissed(false);
      return;
    }

    const hydratedCanvases = hydrateLazyCanvasContents(target.canvasContent);
    const firstCanvas = hydratedCanvases[0] ?? target.canvasContent;
    const nextActiveId = hydratedCanvases.length > 1
      ? `${msgId}_${firstCanvas.translationDocId ?? 0}`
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
  }, [chatMessages]);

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
    if (state.agentStatus === "done" && !state.isStreaming && pendingDraftMarkerId && fullDraft) {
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
            ? { ...m, canvasContent: { intent, draft: fullDraft, sourceDocText: srcDocText, vfsFiles, segments, draftSegments } }
            : m,
        );
      });
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.agentStatus, state.isStreaming, state.draft, state.canvasIntent, state.vfsFiles, state.segments, state.draftSegments, normalizedStateIntent, pendingDraftMarkerId]);

  const sessionGroups = groupSessionsByDate(sessions, {
    today: text.today,
    yesterday: text.yesterday,
    earlier: text.earlier,
  });



  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="sidebar-logo">
          <div className="logo-mark">FM</div>
          <span className="logo-text">FlowMind</span>
          <span className="logo-badge">{text.logoBadge}</span>
        </div>

        <button className="sidebar-new-chat" onClick={handleNewChat}>
          <Plus size={14} />
          {text.newChat}
        </button>

        <nav className="sidebar-nav">
          <button className={`sidebar-nav-btn${sidebarView === "runlog" ? " active" : ""}`} onClick={() => switchSidebarView(sidebarView === "runlog" ? "sessions" : "runlog")} title={text.runLog}>
            <Activity size={16} />
            <span>{text.runLog}</span>
          </button>
          <button className={`sidebar-nav-btn${sidebarView === "knowledge" ? " active" : ""}`} onClick={() => switchSidebarView(sidebarView === "knowledge" ? "sessions" : "knowledge")} title={text.knowledgeBase}>
            <BookOpen size={16} />
            <span style={{ flex: 1 }}>{text.knowledge}</span>
            {sidebarView === "knowledge"
              ? <ChevronDown size={13} style={{ opacity: 0.5, flexShrink: 0 }} />
              : <ChevronRight size={13} style={{ opacity: 0.35, flexShrink: 0 }} />}
          </button>
          <button className={`sidebar-nav-btn${sidebarView === "cases" ? " active" : ""}`} onClick={() => switchSidebarView(sidebarView === "cases" ? "sessions" : "cases")} title={text.cases}>
            <FolderOpen size={16} />
            <span>{text.cases}</span>
          </button>
          <button className={`sidebar-nav-btn${sidebarView === "sessions" ? " active" : ""}`} onClick={() => switchSidebarView("sessions")} title={text.sessionHistory}>
            <MessageSquare size={16} />
            <span>{text.history}</span>
          </button>
        </nav>

        <div className="sidebar-divider" />

        <div className="sidebar-panel">
          {sidebarView === "runlog" && (
            <RunLog statusEvents={state.statusEvents} toolEvents={state.toolEvents} processingEvents={state.processingEvents} agentStatus={state.agentStatus} isStreaming={state.isStreaming} oaComplianceArtifact={oaComplianceArtifact} text={messages.runLog} />
          )}

          {/* Knowledge intro card — shows when knowledge engine is expanded */}
          {sidebarView === "knowledge" && (
            <div style={{ padding: "16px 12px", display: "flex", flexDirection: "column", gap: 14 }}>
              <div style={{
                padding: "18px 16px", borderRadius: 16,
                background: "linear-gradient(135deg, rgba(252,192,122,0.12) 0%, rgba(249,181,103,0.06) 100%)",
                border: "1px solid rgba(240,146,45,0.15)",
              }}>
                <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 10 }}>
                  <BookOpen size={15} style={{ color: "var(--brand)" }} />
                  <span style={{ fontSize: "0.82rem", fontWeight: 700, color: "var(--paper-ink-strong)" }}>知识引擎</span>
                </div>
                <p style={{ fontSize: "0.78rem", color: "var(--paper-ink-soft)", lineHeight: 1.65, margin: 0 }}>
                  您的专属法律知识中枢。管理类案卷宗、专利文献与翻译术语，所有数据将自动向量化索引，为 AI Agent 提供精准的检索上下文。
                </p>
              </div>
              <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                {[
                  { icon: "⚖️", title: "类案判例库", desc: "民事/刑事卷宗上传与语义检索" },
                  { icon: "📄", title: "专利参考库", desc: "现有技术文献管理与对比分析" },
                  { icon: "📖", title: "翻译词典", desc: "双语术语维护，确保译文统一" },
                  { icon: "📊", title: "RAG 健康监控", desc: "向量集合连通状态实时监测" },
                ].map((item, i) => (
                  <div key={i} style={{
                    display: "flex", alignItems: "center", gap: 10, padding: "8px 10px",
                    borderRadius: 10, background: "var(--paper-surface)", border: "1px solid var(--paper-line)",
                    fontSize: "0.78rem", transition: "all 0.15s",
                  }}>
                    <span style={{ fontSize: "0.9rem", flexShrink: 0 }}>{item.icon}</span>
                    <span style={{ display: "flex", flexDirection: "column" }}>
                      <span style={{ fontWeight: 600, color: "var(--paper-ink-strong)" }}>{item.title}</span>
                      <span style={{ fontSize: "0.72rem", color: "var(--paper-ink-faint)" }}>{item.desc}</span>
                    </span>
                  </div>
                ))}
              </div>
              <p style={{ fontSize: "0.72rem", color: "var(--paper-ink-faint)", lineHeight: 1.5, margin: 0, fontStyle: "italic" }}>
                点击左侧子导航切换不同知识库模块。上传的文件将自动进入异步解析→向量化→入库全链路。
              </p>
            </div>
          )}

          {sidebarView === "cases" && (
            <div className="cases-panel">
              <div className="cases-panel-header">
                <button className="cases-expand-btn" onClick={() => setCasesExpanded((e) => !e)}>
                  {casesExpanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                  <span>{text.cases} ({cases.length})</span>
                </button>
                <button className="cases-new-btn" onClick={handleNewCase} title={text.newCase}>
                  <Plus size={14} />
                </button>
              </div>
              {casesExpanded && (
                <div className="cases-list">
                  {cases.length === 0 ? (
                    <div className="cases-empty">{text.noCases}</div>
                  ) : (
                    cases.map((c) => (
                      <div key={c.id}>
                        <button
                          className={`case-item${c.id === activeCaseId ? " active" : ""}`}
                          onClick={() => handleSelectCase(c.id)}
                        >
                          <FolderOpen size={13} />
                          <span className="case-title">{c.title}</span>
                          {c.deadlineAt && (() => {
                            const daysLeft = Math.ceil((new Date(c.deadlineAt).getTime() - Date.now()) / 86400000);
                            const isUrgent = daysLeft <= 30;
                            return daysLeft > 0 ? (
                              <span className={`deadline-badge${isUrgent ? " urgent" : ""}`}>
                                {isUrgent ? "🚨" : "⏰"} {daysLeft}天
                              </span>
                            ) : daysLeft === 0 ? (
                              <span className="deadline-badge urgent">🚨 今天截止</span>
                            ) : (
                              <span className="deadline-badge overdue">⚠️ 已逾期</span>
                            );
                          })()}
                        </button>
                        {c.id === activeCaseId && (
                          <CaseDetailPanel
                            caseId={c.id}
                            caseTitle={c.title}
                            sessions={sessions.filter(s => s.caseId === c.id)}
                            activeSessionId={activeSessionId}
                            sessionTaskStatus={sessionTaskStatus}
                            onSelectSession={handleSelectSession}
                            onRenameCase={async (newTitle) => {
                              await fetch(`/api/v1/cases/${c.id}/title`, {
                                method: "PATCH",
                                headers: { "Content-Type": "application/json" },
                                credentials: "include",
                                body: JSON.stringify({ title: newTitle }),
                              });
                              setCases(prev => prev.map(x => x.id === c.id ? { ...x, title: newTitle } : x));
                            }}
                          />
                        )}
                      </div>
                    ))
                  )}
                </div>
              )}
            </div>
          )}

          {sidebarView === "sessions" && (
            <div className="sidebar-history">
              {isSidebarLoading ? (
                <div style={{ padding: "12px", display: "flex", flexDirection: "column", gap: "12px" }}>
                  {[...Array(4)].map((_, i) => (
                    <div key={i} style={{ height: "36px", background: "var(--paper-line)", borderRadius: "6px", animation: "pulse 1.5s infinite ease-in-out", opacity: 0.5 }} />
                  ))}
                </div>
              ) : sessionGroups.length === 0 ? (
                <div className="history-empty">{text.noSessions}</div>
              ) : (
                sessionGroups.map((group) => (
                  <div key={group.label} className="history-group">
                    <div className="history-group-label">{group.label}</div>
                    {group.items.map((s) => {
                      const status = sessionTaskStatus[s.id] ?? (s.isActive ? "processing" : undefined);
                      return (
                        <button key={s.id} className={`history-item${s.id === activeSessionId ? " active" : ""}${status ? ` ${status}` : ""}`} onClick={() => handleSelectSession(s.id)}>
                          {status === "processing" ? (
                            <Loader2 size={13} className="hist-icon history-status-spinner" />
                          ) : status === "completed" ? (
                            <CheckCircle2 size={13} className="hist-icon history-completed-icon" />
                          ) : (
                            <MessageSquare size={13} className="hist-icon" />
                          )}
                          <span className="hist-label">{s.title}</span>
                        </button>
                      );
                    })}
                  </div>
                ))
              )}
            </div>
          )}
        </div>

        <div className="sidebar-footer" style={{ position: "relative" }}>
          {showUserMenu && (
            <div style={{ position: "absolute", bottom: "calc(100% + 4px)", left: 12, width: "calc(100% - 24px)", background: "var(--bg-elevated)", border: "1px solid var(--border)", borderRadius: 6, padding: 4, boxShadow: "var(--shadow-md)" }}>
              <button
                onClick={handleLogout}
                style={{ display: "flex", alignItems: "center", gap: 8, width: "100%", padding: "8px 12px", background: "none", border: "none", borderRadius: 4, cursor: "pointer", color: "var(--red)", fontSize: "0.85rem", textAlign: "left", transition: "background 0.1s" }}
                onMouseEnter={(e) => { e.currentTarget.style.backgroundColor = "var(--red-soft)"; }}
                onMouseLeave={(e) => { e.currentTarget.style.backgroundColor = "transparent"; }}
              >
                <LogOut size={14} />
                {text.logout}
              </button>
            </div>
          )}
          <div className="sidebar-user-card" onClick={() => setShowUserMenu((prev) => !prev)} style={{ cursor: "pointer" }}>
            <div className="user-avatar">{userName.slice(0, 2).toUpperCase()}</div>
            <div className="user-meta">
              <div className="user-name">{userName}</div>
              <div className="user-role">{userRole === "user" ? text.patentLawyer : userRole}</div>
            </div>
            <button
              className="sidebar-dashboard-btn"
              title={text.dashboardBtn}
              onClick={(e) => { e.stopPropagation(); switchSidebarView("dashboard"); }}
              style={{
                marginLeft: "auto",
                background: sidebarView === "dashboard" ? "var(--brand-soft)" : "rgba(255,255,255,0.04)",
                border: sidebarView === "dashboard" ? "1px solid var(--brand)" : "1px solid var(--border)",
                cursor: "pointer",
                color: sidebarView === "dashboard" ? "var(--brand)" : "var(--ink-muted)",
                padding: "5px 7px",
                borderRadius: 6,
                transition: "all 0.15s ease",
                display: "flex",
                alignItems: "center",
                gap: 4,
              }}
              onMouseEnter={(e) => {
                if (sidebarView !== "dashboard") {
                  e.currentTarget.style.background = "var(--brand-soft)";
                  e.currentTarget.style.borderColor = "var(--brand)";
                  e.currentTarget.style.color = "var(--brand)";
                  e.currentTarget.style.transform = "scale(1.05)";
                }
              }}
              onMouseLeave={(e) => {
                if (sidebarView !== "dashboard") {
                  e.currentTarget.style.background = "rgba(255,255,255,0.04)";
                  e.currentTarget.style.borderColor = "var(--border)";
                  e.currentTarget.style.color = "var(--ink-muted)";
                  e.currentTarget.style.transform = "none";
                }
              }}
            >
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <rect x="3" y="3" width="7" height="7" /><rect x="14" y="3" width="7" height="7" />
                <rect x="3" y="14" width="7" height="7" /><rect x="14" y="14" width="7" height="7" />
              </svg>
            </button>
          </div>
          {sidebarView === "dashboard" && (
            <DashboardInline
              onClose={() => switchSidebarView("sessions")}
              text={{
                dashboardTitle: text.dashboardTitle,
                loading: text.loading,
                sessions: text.sessions,
                messages: text.messages,
                tokens: text.tokens,
                cost: text.cost,
                noData: text.noData,
              }}
            />
          )}
        </div>
      </aside>

      <main className="main-area">
        {sidebarView === "knowledge" ? (
          <KnowledgeFullView />
        ) : (
          <>
            <div className="topbar">
              <span className="topbar-title">{activeCaseDetail ? activeCaseDetail.title : text.defaultTitle}</span>
              <span className={`topbar-badge ${state.isStreaming ? "streaming" : state.agentStatus === "done" ? "done" : state.agentStatus === "error" ? "error" : "idle"}`}>
                {state.isStreaming ? text.processing : state.agentStatus === "done" ? text.done : state.agentStatus === "error" ? text.error : text.ready}
              </span>
              {state.isStreaming && <button className="topbar-btn danger" onClick={() => { abort(); }}>{text.stop}</button>}
              {hasCanvasAvailable && (
                <button
                  className="topbar-btn"
                  onClick={handleToggleCanvas}
                  style={!canvasDismissed ? { background: "var(--brand-soft)", color: "var(--brand)", borderColor: "rgba(200,147,108,0.4)" } : undefined}
                >
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" style={{ marginRight: 4, verticalAlign: "middle" }}>
                    <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" /><polyline points="14 2 14 8 20 8" />
                  </svg>
                  {canvasDismissed ? "打开画板" : "关闭画板"}
                </button>
              )}
              <button className="topbar-btn" onClick={handleNewChat}>{text.newChat}</button>
              <button
                className="topbar-version-btn"
                onClick={() => setIsReleaseNotesOpen(true)}
                title="版本更新"
                aria-label="版本更新"
              >
                <Bell size={14} />
                <span>{CURRENT_VERSION}</span>
              </button>
            </div>

            <div className="content-pane">
              <PanelGroup orientation="horizontal">
                <Panel defaultSize={showCanvas ? 50 : 100} minSize={20}>
                  <div ref={chatColumnRef} style={{ height: "100%", display: "flex", flexDirection: "column", overflow: "hidden" }}>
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
                      messages={chatMessages}
                      setMessages={setChatMessages}
                      onSubmit={handleSubmit}
                      onAbort={abort}
                      onToggleCanvas={handleToggleCanvas}
                      onViewCanvas={handleViewCanvas}
                      canvasDismissed={canvasDismissed}
                      oaOptions={state.oaOptions}
                      oaOptionsLoading={state.oaOptionsLoading}
                      currentStage={state.currentStage}
                      sessionLoading={isSessionLoading}
                      text={messages.chatColumn}
                    />
                  </div>
                </Panel>

                {showCanvas && (
                  <>
                    <PanelResizeHandle className="custom-resize-handle" />
                    <Panel defaultSize={50} minSize={20}>
                      <ArtifactsPanel
                        caseId={activeCaseId}
                        draft={canvasPanelContent.draft ?? ""}
                        sources={sourcesContent}
                        sourceDocText={canvasPanelContent.sourceDocText ?? sourceDocText}
                        segments={canvasPanelContent.segments ?? state.segments}
                        draftSegments={canvasPanelContent.draftSegments ?? state.draftSegments}
                        translationProgress={state.translationProgress}
                        isGenerating={state.isStreaming}
                        syncHeight={chatHeight}
                        canvasIntent={normalizeCanvasIntent(canvasPanelContent.intent ?? state.canvasIntent)}
                        onClose={handleCloseCanvas}
                        vfsFiles={canvasPanelContent.vfsFiles ?? state.vfsFiles}
                        onDiscuss={handleCanvasDiscuss}
                        onTranslationDraftChange={handleTranslationDraftChange}
                      />
                    </Panel>
                  </>
                )}
              </PanelGroup>
            </div>
          </>
        )}
      </main>

      <ReleaseNotesModal 
        isOpen={isReleaseNotesOpen} 
        onClose={() => setIsReleaseNotesOpen(false)} 
        currentVersion={CURRENT_VERSION} 
        notes={RELEASE_NOTES} 
      />
    </div>
  );
}
