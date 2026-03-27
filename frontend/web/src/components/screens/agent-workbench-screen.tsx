"use client";

import { useState, useEffect, startTransition, useRef } from "react";
import { useRouter } from "next/navigation";
import { getSession, logout } from "@/lib/browser-api";
import { useAgentStream } from "@/hooks/useAgentStream";
import { ChatColumn } from "@/components/agent/chat-column";
import { ArtifactsPanel } from "@/components/agent/artifacts-panel";
import type { SessionPayload } from "@/lib/contracts";

type ConversationEntry = {
    id: string;
    label: string;
    date: string;
};

const SUGGESTIONS = [
    { label: "Review OA rejection", body: "Analyze the novelty and inventive step rejections in the attached OA and propose response strategies." },
    { label: "Draft contract clause", body: "Draft a force majeure clause suitable for a technology licensing agreement under Chinese law." },
    { label: "Case precedent search", body: "Find recent civil court precedents on breach of contract involving SaaS agreements." },
    { label: "Legal opinion memo", body: "Prepare a legal opinion on the enforceability of a non-compete agreement for a Beijing tech company." },
];

export function AgentWorkbenchScreen() {
    const router = useRouter();
    const [session, setSession] = useState<SessionPayload | null>(null);
    const [loading, setLoading] = useState(true);
    const [conversations, setConversations] = useState<ConversationEntry[]>([]);
    const [activeConvId, setActiveConvId] = useState<string | null>(null);
    const { state, run, abort, reset } = useAgentStream();
    const convIdRef = useRef<string | null>(null);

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
            } finally {
                if (active) setLoading(false);
            }
        })();
        return () => { active = false; };
    }, [router]);

    async function handleLogout() {
        await logout();
        startTransition(() => router.replace("/login"));
    }

    function handleSubmit(query: string) {
        // Create a new conversation entry  
        const newId = `conv_${Date.now()}`;
        const shortLabel = query.length > 42 ? query.slice(0, 42) + "..." : query;
        const now = new Date();
        const dateStr = now.toLocaleDateString("zh-CN", { month: "short", day: "numeric" });

        setConversations(prev => [{ id: newId, label: shortLabel, date: dateStr }, ...prev]);
        setActiveConvId(newId);
        convIdRef.current = newId;
        run(query);
    }

    function handleNewChat() {
        abort();
        reset();
        setActiveConvId(null);
    }

    const userInitials = session?.user?.displayName
        ? session.user.displayName.slice(0, 2).toUpperCase()
        : "LA";

    const currentStatus = state.isStreaming ? "streaming" : state.agentStatus === "done" ? "done" : state.agentStatus === "error" ? "error" : "idle";
    // Only show artifact panel when there is actual draft content
    const hasDraft = !!state.draft;

    if (loading) {
        return (
            <div className="full-page-loader">
                <div className="loader-ring" />
                <p className="loader-text">Connecting to FlowMind...</p>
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
                    New matter
                </button>

                {conversations.length > 0 && (
                    <>
                        <p className="sidebar-section-label">Recent</p>
                        <div className="sidebar-history">
                            {conversations.map(c => (
                                <button
                                    key={c.id}
                                    className={`history-item${activeConvId === c.id ? " active" : ""}`}
                                    onClick={() => setActiveConvId(c.id)}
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
                    <button className="sidebar-user-card" onClick={handleLogout} title="Sign out">
                        <div className="user-avatar">{userInitials}</div>
                        <div className="user-meta">
                            <div className="user-name">{session?.user?.displayName || session?.user?.email || "Lawyer"}</div>
                            <div className="user-role">{session?.user?.role === "admin" ? "Admin" : "Attorney"}</div>
                        </div>
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" style={{ color: "var(--ink-faint)", flexShrink: 0 }}>
                            <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
                            <polyline points="16 17 21 12 16 7" />
                            <line x1="21" y1="12" x2="9" y2="12" />
                        </svg>
                    </button>
                </div>
            </aside>

            {/* Main workspace */}
            <main className="main-area">
                {/* Top bar */}
                <div className="topbar">
                    <span className="topbar-title">
                        {activeConvId
                            ? conversations.find(c => c.id === activeConvId)?.label || "Matter"
                            : "New matter — Legal Agent Workspace"}
                    </span>

                    <span className={`topbar-badge ${currentStatus}`}>
                        {currentStatus === "streaming" ? "Analyzing" :
                            currentStatus === "done" ? "Complete" :
                                currentStatus === "error" ? "Error" : "Ready"}
                    </span>

                    {state.isStreaming && (
                        <button className="topbar-btn danger" onClick={abort}>Stop</button>
                    )}
                </div>

                {/* Content: chat + optional artifacts panel */}
                <div className="content-pane">
                    <ChatColumn
                        key={activeConvId || "empty_state"}
                        statusEvents={state.statusEvents}
                        toolEvents={state.toolEvents}
                        isStreaming={state.isStreaming}
                        agentStatus={state.agentStatus}
                        draft={state.draft}
                        directReply={state.directReply}
                        error={state.error}
                        suggestions={SUGGESTIONS}
                        hasDraft={hasDraft}
                        onSubmit={handleSubmit}
                    />

                    {hasDraft && (
                        <ArtifactsPanel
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
