"use client";

import { useState, useEffect, useCallback } from "react";
import { useAgentStream } from "@/hooks/useAgentStream";
import { ChatColumn } from "@/components/agent/chat-column";
import { ArtifactsPanel } from "@/components/agent/artifacts-panel";
import { DocumentsSidebar } from "@/components/cases/documents-sidebar";

/* ------------------------------------------------------------------ */
/*  Types                                                               */
/* ------------------------------------------------------------------ */
interface ConvEntry {
    id: string;
    title: string;
    updatedAt: string;
}

type ChatMsg = { id: string; role: "user" | "assistant"; text: string; files?: string[] };

const SUGGESTIONS = [
    { label: "OA答复策略", body: "分析一下OA审查意见，提取核心问题，并给出答复策略建议。" },
    { label: "类案检索", body: "根据以下案情描述，帮我查找相似的司法判例，并简要分析胜诉概率。" },
    { label: "合同风险审查", body: "请逐条审查这份合同，标注潜在的法律风险点和建议修改意见。" },
    { label: "法律问答", body: "劳动合同违约金的法律上限是多少？能否约定超过这一上限？" },
];

/* ------------------------------------------------------------------ */
/*  WorkbenchPage                                                       */
/* ------------------------------------------------------------------ */
export default function WorkbenchPage() {
    const { state, run, abort, reset } = useAgentStream();

    const [conversations, setConversations] = useState<ConvEntry[]>([]);
    const [activeConvId, setActiveConvId] = useState<string | null>(null);
    const [messages, setMessages] = useState<ChatMsg[]>([]);
    const [docsOpen, setDocsOpen] = useState(false);

    // Sync sessionId from stream → activeConvId
    useEffect(() => {
        if (state.sessionId && state.sessionId !== activeConvId) {
            setActiveConvId(state.sessionId);
            // Upsert conversation in history
            setConversations(prev => {
                const exists = prev.find(c => c.id === state.sessionId);
                if (exists) return prev;
                const first = messages.find(m => m.role === "user");
                return [
                    { id: state.sessionId!, title: first?.text?.slice(0, 40) || "新会话", updatedAt: new Date().toISOString() },
                    ...prev,
                ];
            });
        }
    }, [state.sessionId]);

    // Load history from API
    useEffect(() => {
        void (async () => {
            try {
                const res = await fetch("/api/v1/sessions", { credentials: "include" });
                if (res.ok) {
                    const data: { id: string; title: string; updatedAt: string }[] = await res.json();
                    setConversations(data.slice(0, 50));
                }
            } catch { /* history is non-blocking */ }
        })();
    }, []);

    const handleSubmit = useCallback((query: string) => {
        void run(query, activeConvId ?? undefined);
    }, [run, activeConvId]);

    const handleNewChat = useCallback(() => {
        abort();
        reset();
        setActiveConvId(null);
        setMessages([]);
        setDocsOpen(false);
    }, [abort, reset]);

    const handleSelectConv = useCallback(async (convId: string) => {
        abort();
        reset();
        setActiveConvId(convId);
        setMessages([]);
        setDocsOpen(false);
        // Load historical messages
        try {
            const res = await fetch(`/api/v1/sessions/${convId}/messages`, { credentials: "include" });
            if (res.ok) {
                const data: { role: string; content: string }[] = await res.json();
                setMessages(data.map((m, i) => ({
                    id: `hist_${i}`,
                    role: m.role as "user" | "assistant",
                    text: m.content,
                })));
            }
        } catch { /* history load non-blocking */ }
    }, [abort, reset]);

    const hasDraft = !!state.draft;
    const badgeClass = state.isStreaming ? "streaming" : state.agentStatus === "done" ? "done" : state.agentStatus === "error" ? "error" : "idle";
    const badgeLabel = state.isStreaming ? "分析中..." : state.agentStatus === "done" ? "完成" : state.agentStatus === "error" ? "错误" : "就绪";

    return (
        <div className="app-shell">
            {/* -------- SIDEBAR -------- */}
            <aside className="sidebar">
                <div className="sidebar-logo">
                    <div className="logo-mark">FM</div>
                    <span className="logo-text">FlowMind</span>
                    <span className="logo-badge">Legal AI</span>
                </div>

                <button className="sidebar-new-chat" onClick={handleNewChat}>
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                        <line x1="12" y1="5" x2="12" y2="19" /><line x1="5" y1="12" x2="19" y2="12" />
                    </svg>
                    新建对话
                </button>

                <div className="sidebar-section-label">历史记录</div>

                <div className="sidebar-history">
                    {conversations.length === 0 ? (
                        <div style={{ padding: "12px 10px", fontSize: "0.78rem", color: "var(--ink-faint)" }}>
                            暂无历史会话
                        </div>
                    ) : (
                        conversations.map(c => (
                            <button
                                key={c.id}
                                className={`history-item ${c.id === activeConvId ? "active" : ""}`}
                                onClick={() => handleSelectConv(c.id)}
                            >
                                <svg className="hist-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                                    <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
                                </svg>
                                <span className="hist-label">{c.title}</span>
                                <span className="hist-date">
                                    {new Date(c.updatedAt).toLocaleDateString("zh-CN", { month: "numeric", day: "numeric" })}
                                </span>
                            </button>
                        ))
                    )}
                </div>

                <div className="sidebar-footer">
                    <button className="sidebar-user-card" onClick={() => {}}>
                        <div className="user-avatar">AI</div>
                        <div className="user-meta">
                            <div className="user-name">FlowMind</div>
                            <div className="user-role">法律智能助手</div>
                        </div>
                    </button>
                </div>
            </aside>

            {/* -------- MAIN AREA -------- */}
            <main className="main-area">
                {/* Top Bar */}
                <div className="topbar">
                    <div className="topbar-title">
                        {activeConvId
                            ? (conversations.find(c => c.id === activeConvId)?.title ?? "当前会话")
                            : "新建对话"}
                    </div>

                    <span className={`topbar-badge ${badgeClass}`}>{badgeLabel}</span>

                    {activeConvId && (
                        <button className="topbar-btn" onClick={() => setDocsOpen(o => !o)}>
                            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" style={{ marginRight: 5 }}>
                                <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                                <polyline points="14 2 14 8 20 8" />
                            </svg>
                            文件管理
                        </button>
                    )}

                    {state.isStreaming && (
                        <button className="topbar-btn danger" onClick={abort}>停止</button>
                    )}
                </div>

                {/* Content Pane */}
                <div className="content-pane">
                    <ChatColumn
                        statusEvents={state.statusEvents}
                        toolEvents={state.toolEvents}
                        isStreaming={state.isStreaming}
                        agentStatus={state.agentStatus}
                        draft={state.draft}
                        directReply={state.directReply}
                        error={state.error}
                        suggestions={SUGGESTIONS}
                        hasDraft={hasDraft}
                        activeConvId={activeConvId}
                        messages={messages}
                        setMessages={setMessages}
                        onSubmit={handleSubmit}
                    />

                    {hasDraft && (
                        <ArtifactsPanel
                            caseId={activeConvId}
                            draft={state.draft}
                            sources={""}
                            isGenerating={state.isStreaming}
                        />
                    )}
                </div>
            </main>

            {/* -------- DOCS DRAWER -------- */}
            <DocumentsSidebar
                caseId={activeConvId}
                open={docsOpen}
                onClose={() => setDocsOpen(false)}
            />
        </div>
    );
}
