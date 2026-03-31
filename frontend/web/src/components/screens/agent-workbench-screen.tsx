"use client";

import { useState, useEffect, startTransition, useRef } from "react";
import { useRouter } from "next/navigation";
import { getSession, logout, getLegalSessions, getLegalMessages } from "@/lib/browser-api";
import { useAgentStream } from "@/hooks/useAgentStream";
import { ChatColumn } from "@/components/agent/chat-column";
import { ArtifactsPanel } from "@/components/agent/artifacts-panel";
import { DocumentsSidebar } from "@/components/cases/documents-sidebar";
import type { SessionPayload } from "@/lib/contracts";

type ConversationEntry = {
    id: string;
    label: string;
    date: string;
};

const SUGGESTIONS = [
    { label: "审查意见(OA)答复梳理", body: "分析附带OA中的新颖性、创造性驳回意见，并提取核心问题、给出答复策略建议。" },
    { label: "起草合同关键条款", body: "起草一份适用于中国法律体系下的技术许可协议违约责任与不可抗力条款。" },
    { label: "相似判例与类案检索", body: "帮我寻找近期境内关于核心员工竞业限制违约、赔偿金争议的民事审判类案。" },
    { label: "出具正式法律意见书", body: "针对某科技公司的数据出境合规性审查，起草一份结构化的基础法律意见书及排查要点。" },
];

export function AgentWorkbenchScreen() {
    const router = useRouter();
    const [session, setSession] = useState<SessionPayload | null>(null);
    const [loading, setLoading] = useState(true);
    const [conversations, setConversations] = useState<ConversationEntry[]>([]);
    const [activeConvId, setActiveConvId] = useState<string>(() => `conv_${Date.now()}`);
    const [messages, setMessages] = useState<any[]>([]);
    const [showUserMenu, setShowUserMenu] = useState(false);
    const [showDocs, setShowDocs] = useState(false);
    const { state, run, abort, reset } = useAgentStream();
    const convIdRef = useRef<string | null>(null);

    // Initial load: fetch session user and past conversations
    useEffect(() => {
        let active = true;
        void (async () => {
            try {
                const s = await getSession();
                if (!active) return;
                if (!s.user) {
                    startTransition(() => router.replace("/login"));
                    return;
                }
                setSession(s);

                // Fetch history
                try {
                    const sessions = await getLegalSessions();
                    if (active && sessions.length > 0) {
                            const history = sessions.map((s: any) => ({
                                id: s.id,
                                label: s.title || "未命名案卷",
                                date: new Date(s.createdAt).toLocaleDateString("zh-CN", { month: "short", day: "numeric" })
                            }));
                        setConversations(history);
                    }
                } catch (e) {
                    // Ignore fail for empty history
                }
            } finally {
                if (active) setLoading(false);
            }
        })();
        return () => { active = false; };
    }, [router]);

    // When active Conv ID changes (e.g. clicking history item), fetch its messages
    useEffect(() => {
        if (!activeConvId || activeConvId.startsWith("conv_")) {
            setMessages([]);
            return;
        }
        
        // If the ID was just updated from a temp conv_ ID by the stream, don't clear!
        if (state.isStreaming) {
            return;
        }

        // clear screen immediately to avoid stale state
        setMessages([]);

        // it's a real sessionId from backend
        let active = true;
        void (async () => {
            try {
                const msgs = await getLegalMessages(activeConvId);
                if (active) {
                    const formatted = msgs.map((m: any) => ({
                        id: m.id,
                        role: m.role,
                        text: m.content
                    }));
                    setMessages(formatted);
                }
            } catch (e) {
                if (active) setMessages([]);
            }
        })();
        return () => { active = false; };
    }, [activeConvId]);

    // Listen for atomic server session initialization
    useEffect(() => {
        if (state.sessionId && activeConvId.startsWith("conv_")) {
            const realId = state.sessionId;
            // Update the sidebar item's ID smoothly without flashing
            setConversations(prev => prev.map(c => c.id === activeConvId ? { ...c, id: realId } : c));
            setActiveConvId(realId);
            convIdRef.current = realId;
        }
    }, [state.sessionId, activeConvId]);

    async function handleLogout() {
        await logout();
        startTransition(() => router.replace("/login"));
    }

    function handleSubmit(query: string) {
        let isNewConversation = !conversations.some(c => c.id === activeConvId);

        if (isNewConversation) {
            // Empty state: It's the first message of this generated ID. Add to sidebar.
            const shortLabel = query.length > 42 ? query.slice(0, 42) + "..." : query;
            const now = new Date();
            const dateStr = now.toLocaleDateString("zh-CN", { month: "short", day: "numeric" });

            setConversations(prev => [{ id: activeConvId, label: shortLabel, date: dateStr }, ...prev]);
            convIdRef.current = activeConvId;
            run(query, undefined);
        } else {
            // Already inside a conversation: re-use the target sessionId if it's historic
            let targetSessionId = !activeConvId.startsWith("conv_") ? activeConvId : undefined;
            run(query, targetSessionId);
        }
    }

    function handleNewChat() {
        abort();
        reset();
        setActiveConvId(`conv_${Date.now()}`); // Pre-generate the next chat window ID
        setMessages([]);
    }

    const userInitials = session?.user?.displayName
        ? session.user.displayName.slice(0, 2).toUpperCase()
        : "LA";

    const currentStatus = state.isStreaming ? "streaming" : state.agentStatus === "done" ? "done" : state.agentStatus === "error" ? "error" : "idle";
    // Only show artifact panel when there is actual VFS file content (e.g. facts.txt or draft.txt generated)
    const hasArtifact = !!state.draft || !!state.vfsFiles["facts.txt"];

    if (loading) {
        return (
            <div className="full-page-loader">
                <div className="loader-ring" />
                <p className="loader-text">正在接入 FlowMind 法律大模型...</p>
            </div>
        );
    }

    return (
        <div className="app-shell">
            {/* Sidebar */}
            <aside className="sidebar">
                <div className="sidebar-logo">
                    <div className="logo-mark">FM</div>
                    <span className="logo-text">FlowMind</span>
                    <span className="logo-badge">Legal AI</span>
                </div>

                <button className="sidebar-new-chat" onClick={handleNewChat}>
                    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                        <path d="M12 5v14M5 12h14" />
                    </svg>
                    新建案卷
                </button>

                <a href="/knowledge" className="sidebar-new-chat" style={{ marginTop: '8px', background: 'transparent', border: '1px solid var(--border)', color: 'var(--ink)' }}>
                    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                        <path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20" />
                        <path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z" />
                    </svg>
                    律所知识库
                </a>

                {conversations.length > 0 && (
                    <>
                        <p className="sidebar-section-label">历史案卷</p>
                        <div className="sidebar-history">
                            {conversations.map(c => (
                                <button
                                    key={c.id}
                                    className={`history-item${activeConvId === c.id ? " active" : ""}`}
                                    onClick={() => {
                                        if (activeConvId !== c.id) {
                                            abort();
                                            reset();
                                            setActiveConvId(c.id);
                                        }
                                    }}
                                >
                                    <svg className="hist-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
                                        <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
                                    </svg>
                                    <span className="hist-label">{c.label}</span>
                                    <span className="hist-date">{c.date}</span>
                                </button>
                            ))}
                        </div>
                    </>
                )}

                <div className="sidebar-footer">
                    <div style={{ position: "relative" }}>
                        {showUserMenu && (
                            <div className="user-popover" style={{ position: "absolute", bottom: "100%", left: "0", right: "0", marginBottom: "8px", background: "var(--bg-elevated)", border: "1px solid var(--border)", borderRadius: "var(--r-md)", padding: "4px", boxShadow: "0 4px 12px rgba(0,0,0,0.2)" }}>
                                <a
                                    href="/admin"
                                    style={{ display: "flex", alignItems: "center", gap: "8px", width: "100%", padding: "10px", background: "transparent", border: "none", color: "var(--ink)", fontSize: "0.85rem", cursor: "pointer", borderRadius: "var(--r-sm)", textDecoration: "none" }}
                                    onMouseOver={(e) => e.currentTarget.style.background = "var(--bg-hover)"}
                                    onMouseOut={(e) => e.currentTarget.style.background = "transparent"}
                                >
                                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                                        <circle cx="12" cy="12" r="3" />
                                        <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z" />
                                    </svg>
                                    系统管理设置
                                </a>
                                <button
                                    onClick={handleLogout}
                                    style={{ display: "flex", alignItems: "center", gap: "8px", width: "100%", padding: "10px", background: "transparent", border: "none", color: "var(--red)", fontSize: "0.85rem", cursor: "pointer", borderRadius: "var(--r-sm)" }}
                                    onMouseOver={(e) => e.currentTarget.style.background = "var(--red-soft)"}
                                    onMouseOut={(e) => e.currentTarget.style.background = "transparent"}
                                >
                                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                                        <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
                                        <polyline points="16 17 21 12 16 7" />
                                        <line x1="21" y1="12" x2="9" y2="12" />
                                    </svg>
                                    退出登录
                                </button>
                            </div>
                        )}
                        <button className="sidebar-user-card" onClick={() => setShowUserMenu(!showUserMenu)} title="账户设置">
                            <div className="user-avatar">{userInitials}</div>
                            <div className="user-meta">
                                <div className="user-name">{session?.user?.displayName || session?.user?.email || "律师"}</div>
                                <div className="user-role">{session?.user?.role === "admin" ? "系统管理员" : "执业律师"}</div>
                            </div>
                            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" style={{ color: "var(--ink-faint)", flexShrink: 0 }}>
                                <polyline points="6 9 12 15 18 9" />
                            </svg>
                        </button>
                    </div>
                </div>
            </aside>

            {/* Main workspace */}
            <main className="main-area">
                {/* Top bar */}
                <div className="topbar">
                    <span className="topbar-title">
                        {activeConvId && conversations.some(c => c.id === activeConvId)
                            ? conversations.find(c => c.id === activeConvId)?.label || "新建案卷"
                            : "新建案卷 — FlowMind 法律智能体工作台"}
                    </span>

                    <span className={`topbar-badge ${currentStatus}`}>
                        {currentStatus === "streaming" ? "深度分析中..." :
                            currentStatus === "done" ? "已完成" :
                                currentStatus === "error" ? "服务异常" : "Agent就绪"}
                    </span>

                    {state.isStreaming && (
                        <button className="topbar-btn danger" onClick={abort}>停止生成</button>
                    )}

                    <button 
                        className={`topbar-btn ${showDocs ? 'active' : ''}`} 
                        onClick={() => setShowDocs(!showDocs)}
                        style={{ marginLeft: 'auto', background: showDocs ? 'var(--bg-elevated)' : 'transparent', border: '1px solid var(--border)', color: 'var(--ink)' }}
                        title="查看已上传案卷关联文档"
                    >
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" style={{ marginRight: '6px' }}>
                            <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"></path>
                        </svg>
                        案卷文档池
                    </button>
                </div>

                {/* Content: chat + optional artifacts panel */}
                <div className="content-pane">
                    {showDocs && (
                        <DocumentsSidebar 
                            caseId={!activeConvId?.startsWith("conv_") ? activeConvId : null} 
                            open={showDocs} 
                            onClose={() => setShowDocs(false)} 
                        />
                    )}
                    <ChatColumn
                        statusEvents={state.statusEvents}
                        toolEvents={state.toolEvents}
                        isStreaming={state.isStreaming}
                        agentStatus={state.agentStatus}
                        draft={state.draft}
                        directReply={state.directReply}
                        error={state.error}
                        suggestions={SUGGESTIONS}
                        hasDraft={hasArtifact}
                        messages={messages}
                        setMessages={setMessages}
                        onSubmit={handleSubmit}
                        activeConvId={activeConvId}
                    />

                    {hasArtifact && (
                        <ArtifactsPanel
                            caseId={!activeConvId?.startsWith("conv_") ? activeConvId : null}
                            draft={state.draft}
                            sources={state.vfsFiles["facts.txt"] ?? ""}
                            isGenerating={state.agentStatus === "drafter"}
                        />
                    )}
                </div>
            </main>
        </div>
    );
}
