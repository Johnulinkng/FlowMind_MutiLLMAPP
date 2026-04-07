"use client";

import { useState, useEffect, useCallback, useRef } from "react";
import { useRouter } from "next/navigation";
import { useAgentStream } from "@/hooks/useAgentStream";
import { ChatColumn } from "@/components/agent/chat-column";
import { ArtifactsPanel } from "@/components/agent/artifacts-panel";
import { RunLog } from "@/components/agent/run-log";
import { KnowledgePanel } from "@/components/knowledge/KnowledgePanel";
import { useI18n } from "@/components/providers/i18n-provider";
import {
  MessageSquare, BookOpen, FolderOpen, Plus, ChevronDown, ChevronRight, Activity, LogOut,
} from "lucide-react";

interface DashboardSummary {
  totalSessions: number;
  totalMessages: number;
  totalTokens: number;
  totalCost: number;
}
interface UserDashboard {
  summary: DashboardSummary;
}

interface Session {
  id: string;
  title: string;
  updatedAt: string;
}

interface Case {
  id: string;
  title: string;
  status?: string;
  updatedAt?: string;
}

type ChatMsg = { id: string; role: "user" | "assistant"; text: string; files?: string[] };
type SidebarView = "sessions" | "runlog" | "knowledge" | "cases" | "dashboard";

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

  return (
    <div style={{ padding: "10px 12px", fontSize: "0.78rem", color: "var(--ink)", background: "var(--bg-elevated)", borderRadius: 6, marginTop: 6 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
        <span style={{ fontWeight: 600 }}>{text.dashboardTitle}</span>
        <button onClick={onClose} style={{ background: "none", border: "none", cursor: "pointer", color: "var(--ink-muted)", fontSize: "0.9rem" }}>x</button>
      </div>
      {loading ? (
        <div style={{ color: "var(--ink-muted)" }}>{text.loading}</div>
      ) : data ? (
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6 }}>
          <div><div style={{ color: "var(--ink-muted)" }}>{text.sessions}</div><div style={{ fontWeight: 600 }}>{data.summary.totalSessions}</div></div>
          <div><div style={{ color: "var(--ink-muted)" }}>{text.messages}</div><div style={{ fontWeight: 600 }}>{data.summary.totalMessages}</div></div>
          <div><div style={{ color: "var(--ink-muted)" }}>{text.tokens}</div><div style={{ fontWeight: 600 }}>{data.summary.totalTokens?.toLocaleString()}</div></div>
          <div><div style={{ color: "var(--ink-muted)" }}>{text.cost}</div><div style={{ fontWeight: 600 }}>${data.summary.totalCost?.toFixed(4)}</div></div>
        </div>
      ) : (
        <div style={{ color: "var(--ink-muted)" }}>{text.noData}</div>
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

export default function WorkbenchPage() {
  const { state, run, abort, reset } = useAgentStream();
  const { messages } = useI18n();
  const text = messages.workbench;

  const [sessions, setSessions] = useState<Session[]>([]);
  const [cases, setCases] = useState<Case[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [activeCaseId, setActiveCaseId] = useState<string | null>(null);
  const [activeCaseDetail, setActiveCaseDetail] = useState<Case | null>(null);
  const [chatMessages, setChatMessages] = useState<ChatMsg[]>([]);
  const [sidebarView, setSidebarView] = useState<SidebarView>("sessions");
  const [casesExpanded, setCasesExpanded] = useState(true);
  const [userName, setUserName] = useState("User");
  const [userRole, setUserRole] = useState<string>("user");
  const [showUserMenu, setShowUserMenu] = useState(false);
  const [authReady, setAuthReady] = useState(false);
  const router = useRouter();

  const chatColumnRef = useRef<HTMLDivElement>(null);
  const [chatHeight, setChatHeight] = useState<number | undefined>(undefined);

  const intentCards = [
    { label: text.intent1Label, body: text.intent1Body },
    { label: text.intent2Label, body: text.intent2Body },
    { label: text.intent3Label, body: text.intent3Body },
  ];

  const handleLogout = async () => {
    try {
      await fetch("/api/auth/logout", { method: "POST" });
    } catch {
      // ignore
    } finally {
      router.push("/login");
    }
  };

  // Step 1: verify session first — prevents 401 race on fresh login
  useEffect(() => {
    void (async () => {
      try {
        const res = await fetch("/api/session", { credentials: "include" });
        if (!res.ok) { router.push("/login"); return; }
        const data = await res.json();
        if (!data?.user) { router.push("/login"); return; }
        if (data.user.displayName) setUserName(data.user.displayName);
        if (data.user.role) setUserRole(data.user.role);
        setAuthReady(true);
      } catch {
        // network error — don't redirect to avoid loop if gateway is momentarily down
      }
    })();
  }, [router]);

  // Step 2: load sessions + cases only after auth is confirmed
  useEffect(() => {
    if (!authReady) return;
    void (async () => {
      try {
        const [sessRes, caseRes] = await Promise.all([
          fetch("/api/v1/sessions", { credentials: "include" }),
          fetch("/api/v1/cases", { credentials: "include" }),
        ]);
        if (sessRes.ok) setSessions((await sessRes.json() as Session[]).slice(0, 100));
        if (caseRes.ok) setCases(await caseRes.json() as Case[]);
      } catch {
        // non-blocking
      }
    })();
  }, [authReady]);

  useEffect(() => {
    if (state.sessionId && state.sessionId !== activeSessionId) {
      setActiveSessionId(state.sessionId);
      setSessions((prev) => {
        if (prev.find((s) => s.id === state.sessionId)) return prev;
        const first = chatMessages.find((m) => m.role === "user");
        return [{ id: state.sessionId!, title: first?.text?.slice(0, 40) || text.newSession, updatedAt: new Date().toISOString() }, ...prev];
      });
    }
  }, [state.sessionId, activeSessionId, chatMessages, text.newSession]);

  const handleSubmit = useCallback((query: string, caseId?: string) => {
    void run(query, activeSessionId ?? undefined, caseId ?? activeCaseId ?? undefined);
  }, [run, activeSessionId, activeCaseId]);

  const handleNewChat = useCallback(() => {
    abort();
    reset();
    setActiveSessionId(null);
    setChatMessages([]);
  }, [abort, reset]);

  const handleSelectSession = useCallback(async (sessionId: string) => {
    abort();
    reset();
    setActiveSessionId(sessionId);
    setChatMessages([]);
    try {
      const res = await fetch(`/api/v1/sessions/${sessionId}/messages`, { credentials: "include" });
      if (res.ok) {
        const data: { role: string; content: string }[] = await res.json();
        setChatMessages(data.map((m, i) => ({ id: `hist_${i}`, role: m.role as "user" | "assistant", text: m.content })));
      }
    } catch {
      // non-blocking
    }
  }, [abort, reset]);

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
  }, []);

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

  const hasDraft = !!state.draft;
  const showCanvas = !!state.canvasIntent || hasDraft || state.agentStatus === "drafter";
  const sourcesContent = state.vfsFiles["facts.txt"] ?? "";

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
          <button className={`sidebar-nav-btn${sidebarView === "runlog" ? " active" : ""}`} onClick={() => setSidebarView((v) => (v === "runlog" ? "sessions" : "runlog"))} title={text.runLog}>
            <Activity size={16} />
            <span>{text.runLog}</span>
          </button>
          <button className="sidebar-nav-btn" onClick={() => router.push("/knowledge")} title={text.knowledgeBase}>
            <BookOpen size={16} />
            <span>{text.knowledge}</span>
          </button>
          <button className={`sidebar-nav-btn${sidebarView === "cases" ? " active" : ""}`} onClick={() => setSidebarView((v) => (v === "cases" ? "sessions" : "cases"))} title={text.cases}>
            <FolderOpen size={16} />
            <span>{text.cases}</span>
          </button>
          <button className={`sidebar-nav-btn${sidebarView === "sessions" ? " active" : ""}`} onClick={() => setSidebarView("sessions")} title={text.sessionHistory}>
            <MessageSquare size={16} />
            <span>{text.history}</span>
          </button>
        </nav>

        <div className="sidebar-divider" />

        <div className="sidebar-panel">
          {sidebarView === "runlog" && (
            <RunLog statusEvents={state.statusEvents} toolEvents={state.toolEvents} agentStatus={state.agentStatus} isStreaming={state.isStreaming} text={messages.runLog} />
          )}

          {sidebarView === "knowledge" && (
            <KnowledgePanel caseId={activeCaseId} onClose={() => setSidebarView("sessions")} />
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
                      <button key={c.id} className={`case-item${c.id === activeCaseId ? " active" : ""}`} onClick={() => handleSelectCase(c.id)}>
                        <FolderOpen size={13} />
                        <span className="case-title">{c.title}</span>
                      </button>
                    ))
                  )}
                </div>
              )}
            </div>
          )}

          {sidebarView === "sessions" && (
            <div className="sidebar-history">
              {sessionGroups.length === 0 ? (
                <div className="history-empty">{text.noSessions}</div>
              ) : (
                sessionGroups.map((group) => (
                  <div key={group.label} className="history-group">
                    <div className="history-group-label">{group.label}</div>
                    {group.items.map((s) => (
                      <button key={s.id} className={`history-item${s.id === activeSessionId ? " active" : ""}`} onClick={() => handleSelectSession(s.id)}>
                        <MessageSquare size={13} className="hist-icon" />
                        <span className="hist-label">{s.title}</span>
                      </button>
                    ))}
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
            <button className="sidebar-dashboard-btn" title={text.dashboardBtn} onClick={(e) => { e.stopPropagation(); setSidebarView("dashboard"); }} style={{ marginLeft: "auto", background: "none", border: "none", cursor: "pointer", color: "var(--ink-muted)", padding: "2px 4px", borderRadius: 4 }}>
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <rect x="3" y="3" width="7" height="7" /><rect x="14" y="3" width="7" height="7" />
                <rect x="3" y="14" width="7" height="7" /><rect x="14" y="14" width="7" height="7" />
              </svg>
            </button>
          </div>
          {sidebarView === "dashboard" && (
            <DashboardInline
              onClose={() => setSidebarView("sessions")}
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
        <div className="topbar">
          <span className="topbar-title">{activeCaseDetail ? activeCaseDetail.title : text.defaultTitle}</span>
          <span className={`topbar-badge ${state.isStreaming ? "streaming" : state.agentStatus === "done" ? "done" : state.agentStatus === "error" ? "error" : "idle"}`}>
            {state.isStreaming ? text.processing : state.agentStatus === "done" ? text.done : state.agentStatus === "error" ? text.error : text.ready}
          </span>
          {state.isStreaming && <button className="topbar-btn danger" onClick={() => { abort(); }}>{text.stop}</button>}
          <button className="topbar-btn" onClick={handleNewChat}>{text.newChat}</button>
        </div>

        <div className="content-pane">
          <div ref={chatColumnRef} style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", overflow: "hidden" }}>
            <ChatColumn
              statusEvents={state.statusEvents}
              toolEvents={state.toolEvents}
              isStreaming={state.isStreaming}
              agentStatus={state.agentStatus}
              draft={state.draft}
              directReply={state.directReply}
              error={state.error}
              suggestions={intentCards}
              hasDraft={hasDraft}
              activeConvId={activeSessionId}
              activeCaseId={activeCaseId}
              messages={chatMessages}
              setMessages={setChatMessages}
              onSubmit={handleSubmit}
              onAbort={abort}
              text={messages.chatColumn}
            />
          </div>

          {showCanvas && (
            <ArtifactsPanel
              caseId={activeCaseId}
              draft={state.draft}
              sources={sourcesContent}
              isGenerating={state.isStreaming}
              syncHeight={chatHeight}
              canvasIntent={state.canvasIntent}
            />
          )}
        </div>
      </main>
    </div>
  );
}
