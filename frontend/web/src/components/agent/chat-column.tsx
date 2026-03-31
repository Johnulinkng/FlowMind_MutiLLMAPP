"use client";

import { useState, useRef, useCallback, useEffect } from "react";
import type { AgentStatusEvent, AgentStatus, ToolEvent } from "@/hooks/useAgentStream";

interface Suggestion { label: string; body: string; }

interface ChatColumnProps {
    statusEvents: AgentStatusEvent[];
    toolEvents: ToolEvent[];
    isStreaming: boolean;
    agentStatus: AgentStatus;
    draft: string;
    directReply: string;
    error: string | null;
    suggestions: Suggestion[];
    hasDraft: boolean;
    activeConvId: string | null;
    messages: ChatMsg[];
    setMessages: React.Dispatch<React.SetStateAction<ChatMsg[]>>;
    onSubmit: (query: string) => void;
}

type ChatMsg = { id: string; role: "user" | "assistant"; text: string; files?: string[] };

type AgentThought = {
    id: string;
    steps: { label: string; state: "pending" | "active" | "done" | "error" }[];
    tools: ToolEvent[];
    collapsed: boolean;
};

/* -------- helpers -------- */
const STEP_LABELS: Record<string, string> = {
    supervisor: "分析意图与拆解任务",
    researcher: "检索法律数据库与类案",
    drafter: "起草法律文书",
    assistant: "生成结构化回复",
    done: "执行完毕",
    error: "执行失败",
};

function buildSteps(statusEvents: AgentStatusEvent[]) {
    const stepsMap = new Map<string, { label: string; state: "pending" | "active" | "done" | "error" }>();
    for (const s of statusEvents) {
        if (!stepsMap.has(s.agent)) {
            stepsMap.set(s.agent, { 
                label: s.message || STEP_LABELS[s.agent] || s.agent, 
                state: s.status === "error" ? "error" : s.status === "done" ? "done" : "active" 
            });
        } else {
            const step = stepsMap.get(s.agent)!;
            step.state = s.status === "error" ? "error" : s.status === "done" ? "done" : "active";
            if (s.message) step.label = s.message;
        }
    }
    return Array.from(stepsMap.values());
}

export function ChatColumn({ statusEvents, toolEvents, isStreaming, agentStatus, draft, directReply, error, suggestions, hasDraft, messages, setMessages, onSubmit, activeConvId }: ChatColumnProps) {
    const [input, setInput] = useState("");
    const [files, setFiles] = useState<File[]>([]);
    const [isDragging, setIsDragging] = useState(false);
    const [thought, setThought] = useState<AgentThought | null>(null);
    const [thoughtOpen, setThoughtOpen] = useState(true);
    
    // M2: Strategy Modal
    const [showStrategyModal, setShowStrategyModal] = useState(false);
    const [selectedStrategy, setSelectedStrategy] = useState("compromise");
    
    const fileInputRef = useRef<HTMLInputElement>(null);
    const bottomRef = useRef<HTMLDivElement>(null);
    const textareaRef = useRef<HTMLTextAreaElement>(null);
    const pendingQueryRef = useRef<string>("");
    const currentReplyRef = useRef<string>("");

    // Sync agent state into "thought" model
    useEffect(() => {
        if (agentStatus === "idle") return;
        setThought({
            id: `thought_${Date.now()}`,
            steps: buildSteps(statusEvents) as any,
            tools: toolEvents,
            collapsed: false,
        });
    }, [agentStatus, toolEvents, statusEvents]);

    // When drafter finishes, append an assistant message that references the artifact panel
    useEffect(() => {
        if (agentStatus === "done" && draft) {
            setMessages(prev => {
                const draftId = currentReplyRef.current ? currentReplyRef.current + "_draft" : `draft_${Date.now()}`;
                const already = prev.some(m => m.id === draftId);
                if (already) return prev;
                return [...prev, { id: draftId, role: "assistant", text: "__DRAFT_READY__" }];
            });
        }
    }, [agentStatus, draft]);

    // When casual chat finishes, append an assistant message that shows the real inline chat string
    useEffect(() => {
        if (agentStatus === "done" && directReply) {
            setMessages(prev => {
                const replyId = currentReplyRef.current || `reply_${Date.now()}`;
                const already = prev.some(m => m.id === replyId);
                if (already) return prev.map(m => m.id === replyId ? { ...m, text: directReply } : m);
                return [...prev, { id: replyId, role: "assistant", text: directReply }];
            });
        }
    }, [agentStatus, directReply]);

    useEffect(() => {
        bottomRef.current?.scrollIntoView({ behavior: "smooth" });
    }, [messages, thought, isStreaming]);

    async function handleSend(forcedStrategy?: string) {
        if (!input.trim() && files.length === 0) return;
        
        // M2 Intercept: if it looks like an OA Request and not forced yet
        const textLower = input.toLowerCase();
        if (!forcedStrategy && (textLower.includes("oa") || textLower.includes("审查意见"))) {
            setShowStrategyModal(true);
            return; // Block execution and wait for modal to confirm
        }

        const fileNames = files.map(f => f.name);
        const userMsg: ChatMsg = {
            id: `user_${Date.now()}`,
            role: "user",
            text: input.trim() || "(附带上传文件)",
            files: fileNames.length > 0 ? fileNames : undefined,
        };
        setMessages(prev => [...prev, userMsg]);
        setThought(null);
        currentReplyRef.current = `reply_${Date.now()}`;
        
        const query = input.trim();
        pendingQueryRef.current = query;
        setInput("");

        // Upload files first, then append URLs as context to query
        let queryWithContext = query;
        if (files.length > 0) {
            const uploadedUrls: string[] = [];
            const caseId = activeConvId && !activeConvId.startsWith("conv_") ? activeConvId : `temp_${Date.now()}`;
            
            for (const file of files) {
                try {
                    const reader = new FileReader();
                    const b64Promise = new Promise<string>((resolve, reject) => {
                        reader.onload = () => resolve((reader.result as string).split(',')[1] || "");
                        reader.onerror = reject;
                        reader.readAsDataURL(file);
                    });
                    const base64Content = await b64Promise;
                    
                    const res = await fetch(`/api/v1/cases/${caseId}/documents`, {
                        method: "POST",
                        headers: { "Content-Type": "application/json" },
                        credentials: "include",
                        body: JSON.stringify({ filename: file.name, base64Content }),
                    });
                    if (res.ok) {
                        const document = await res.json();
                        uploadedUrls.push(`storage://${caseId}/${document.id}`);
                    }
                } catch {
                    // File upload failed silently — proceed with text query only
                }
            }
            if (uploadedUrls.length > 0) {
                queryWithContext = `${query}\n\n[Attached documents]:\n${uploadedUrls.join("\n")}`;
            }
        }
        setFiles([]);
        
        if (forcedStrategy) {
            queryWithContext = `[SYSTEM DIRECTIVE: EXECUTING STRATEGY '${forcedStrategy}']\n${queryWithContext}`;
        }
        
        onSubmit(queryWithContext);
    }

    function handleKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
        if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            void handleSend();
        }
    }

    function handleTextareaChange(e: React.ChangeEvent<HTMLTextAreaElement>) {
        setInput(e.target.value);
        // auto height
        const t = e.target;
        t.style.height = "auto";
        t.style.height = Math.min(t.scrollHeight, 220) + "px";
    }

    // Drag & Drop
    const handleDragEnter = useCallback((e: React.DragEvent) => { e.preventDefault(); setIsDragging(true); }, []);
    const handleDragLeave = useCallback((e: React.DragEvent) => { e.preventDefault(); setIsDragging(false); }, []);
    const handleDragOver = useCallback((e: React.DragEvent) => { e.preventDefault(); }, []);
    const handleDrop = useCallback((e: React.DragEvent) => {
        e.preventDefault();
        setIsDragging(false);
        const dropped = Array.from(e.dataTransfer.files).filter(f =>
            f.name.endsWith(".pdf") || f.name.endsWith(".docx") || f.name.endsWith(".doc") || f.type.startsWith("image/")
        );
        if (dropped.length > 0) setFiles(prev => [...prev, ...dropped]);
    }, []);

    function handleFileInput(e: React.ChangeEvent<HTMLInputElement>) {
        if (e.target.files) setFiles(prev => [...prev, ...Array.from(e.target.files!)]);
    }

    function removeFile(idx: number) {
        setFiles(prev => prev.filter((_, i) => i !== idx));
    }

    const isEmpty = messages.length === 0 && !isStreaming && !hasDraft;

    return (
        <div className="chat-col">
            <div className="chat-messages">
                {isEmpty ? (
                    <EmptyState suggestions={suggestions} onSuggest={q => { setInput(q); textareaRef.current?.focus(); }} />
                ) : (
                    <>
                        {messages.map(msg => (
                            <div key={msg.id} className={`msg-row ${msg.role}`}>
                                <div className="msg-inner">
                                    {msg.files && (
                                        <div style={{ display: "flex", flexWrap: "wrap", gap: "6px", marginBottom: "6px", justifyContent: msg.role === "user" ? "flex-end" : "flex-start" }}>
                                            {msg.files.map(f => (
                                                <span key={f} className="msg-file-badge">
                                                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" /><polyline points="14 2 14 8 20 8" /></svg>
                                                    {f}
                                                </span>
                                            ))}
                                        </div>
                                    )}
                                    {msg.text === "__DRAFT_READY__" ? (
                                        <div className="msg-bubble" style={{ background: "var(--bg-elevated)", border: "1px solid var(--border)", display: "flex", alignItems: "center", gap: "8px", fontSize: "0.85rem", color: "var(--ink-muted)" }}>
                                            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="var(--brand)" strokeWidth="2"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" /><polyline points="14 2 14 8 20 8" /></svg>
                                            法律文书草稿已生成 — 请查看右侧的 <strong style={{ color: "var(--brand)" }}>专业文档视窗</strong>
                                        </div>
                                    ) : (
                                        <div className="msg-bubble">{msg.text}</div>
                                    )}
                                </div>
                            </div>
                        ))}

                        {/* Live thinking trace while streaming */}
                        {(isStreaming || agentStatus === "error") && thought && (
                            <ThinkingTrace
                                thought={{ ...thought, tools: toolEvents }}
                                agentStatus={agentStatus}
                                open={thoughtOpen}
                                onToggle={() => setThoughtOpen(o => !o)}
                            />
                        )}

                        {error && (
                            <div className="thinking-trace">
                                <div style={{ padding: "12px 16px", borderRadius: "var(--r-sm)", background: "var(--red-soft)", border: "1px solid rgba(184,92,82,0.3)", color: "var(--red)", fontSize: "0.85rem" }}>
                                    <strong>异常提示:</strong> {error}
                                </div>
                            </div>
                        )}

                        {/* Live typewriter for draft while drafter is active */}
                        {agentStatus === "drafter" && draft && (
                            <div className="msg-row assistant">
                                <div className="msg-inner">
                                    <div className="msg-bubble" style={{ color: "var(--ink-muted)", fontSize: "0.88rem", fontStyle: "italic" }}>
                                        Agent 起草中...
                                        <span className="typewriter-caret" />
                                    </div>
                                </div>
                            </div>
                        )}

                        {/* Live typewriter for casual chat */}
                        {agentStatus === "assistant" && directReply && (
                            <div className="msg-row assistant">
                                <div className="msg-inner">
                                    <div className="msg-bubble">
                                        {directReply}
                                        <span className="typewriter-caret" />
                                    </div>
                                </div>
                            </div>
                        )}
                    </>
                )}
                <div ref={bottomRef} />
            </div>

            {/* Input Bar */}
            <div className="input-bar"
                onDragEnter={handleDragEnter}
                onDragLeave={handleDragLeave}
                onDragOver={handleDragOver}
                onDrop={handleDrop}
            >
                <div className="input-bar-inner">
                    {files.length > 0 && (
                        <div className="input-attachments">
                            {files.map((f, i) => (
                                <span key={i} className="attachment-chip">
                                    <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M14 2H6a2 2 0 0 0-2 2v16" /><polyline points="14 2 14 8 20 8" /></svg>
                                    {f.name}
                                    <button onClick={() => removeFile(i)} aria-label="Remove file">&times;</button>
                                </span>
                            ))}
                        </div>
                    )}

                    <div className={`input-box${isDragging ? " drag-over" : ""}`}>
                        {isDragging && (
                            <div className="drag-overlay">
                                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" /><polyline points="17 8 12 3 7 8" /><line x1="12" y1="3" x2="12" y2="15" /></svg>
                                释放以上传 PDF、Word 或图片
                            </div>
                        )}

                        <textarea
                            ref={textareaRef}
                            className="input-textarea"
                            value={input}
                            onChange={handleTextareaChange}
                            onKeyDown={handleKeyDown}
                            disabled={isStreaming}
                            placeholder={isStreaming ? "AI 解析中..." : "咨询法律问题、描述您的案件、或直接拖拽文件..."}
                            rows={1}
                            style={{ height: "24px" }}
                        />

                        <div className="input-actions">
                            <input ref={fileInputRef} type="file" multiple accept=".pdf,.docx,.doc,image/*" onChange={handleFileInput} style={{ display: "none" }} />
                            <button
                                className="input-icon-btn"
                                type="button"
                                onClick={() => fileInputRef.current?.click()}
                                disabled={isStreaming}
                                title="上传附件"
                            >
                                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                                    <path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48" />
                                </svg>
                            </button>

                            {isStreaming ? (
                                <button className="input-icon-btn" type="button" onClick={() => { }} style={{ color: "var(--brand)" }}>
                                    <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><circle cx="12" cy="12" r="10" /></svg>
                                </button>
                            ) : (
                                <button
                                    className="input-send-btn"
                                    type="button"
                                    onClick={() => void handleSend()}
                                    disabled={!input.trim() && files.length === 0}
                                    title="发送 (Enter)"
                                >
                                    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
                                        <line x1="22" y1="2" x2="11" y2="13" />
                                        <polygon points="22 2 15 22 11 13 2 9 22 2" />
                                    </svg>
                                </button>
                            )}
                        </div>
                    </div>
                    <p className="input-hint">Enter 发送 &middot; Shift+Enter 换行 &middot; 拖拽直传 PDF/Word 解析卷宗</p>
                </div>
            </div>

            {/* M2: Strategy Modal */}
            {showStrategyModal && (
                <div className="strategy-modal-overlay">
                    <div className="strategy-modal">
                        <h3>⚡ 审查意见 (OA) 答复策略选择</h3>
                        <p className="strategy-desc">系统检测到您正在发起 OA 答复解析。请先选择答复策略基调，以便 Agent 指定对应的起草模板与语气：</p>
                        
                        <div className="strategy-options">
                            <label className={`strategy-radio ${selectedStrategy === "compromise" ? "active" : ""}`}>
                                <input type="radio" name="strategy" checked={selectedStrategy === "compromise"} onChange={() => setSelectedStrategy("compromise")} />
                                <div>
                                    <strong>🟢 让步修改</strong>
                                    <span>接受审查员意见，对权利要求进行合并或限缩。</span>
                                </div>
                            </label>
                            <label className={`strategy-radio ${selectedStrategy === "rebuttal" ? "active" : ""}`}>
                                <input type="radio" name="strategy" checked={selectedStrategy === "rebuttal"} onChange={() => setSelectedStrategy("rebuttal")} />
                                <div>
                                    <strong>🔴 强硬反驳</strong>
                                    <span>坚持新颖性与创造性，详细论述对比文件差异。</span>
                                </div>
                            </label>
                            <label className={`strategy-radio ${selectedStrategy === "interview" ? "active" : ""}`}>
                                <input type="radio" name="strategy" checked={selectedStrategy === "interview"} onChange={() => setSelectedStrategy("interview")} />
                                <div>
                                    <strong>🟠 要求会晤</strong>
                                    <span>暂作保留，要求通过电话或线下会晤审查员讨论。</span>
                                </div>
                            </label>
                        </div>

                        <div className="strategy-actions">
                            <button className="btn-cancel" onClick={() => setShowStrategyModal(false)}>取消发送</button>
                            <button className="btn-confirm" onClick={() => {
                                setShowStrategyModal(false);
                                void handleSend(selectedStrategy);
                            }}>确认并执行</button>
                        </div>
                    </div>

                    <style jsx>{`
                        .strategy-modal-overlay {
                            position: absolute; top: 0; left: 0; right: 0; bottom: 0;
                            background: rgba(0,0,0,0.4); backdrop-filter: blur(2px);
                            display: flex; align-items: center; justify-content: center;
                            z-index: 999;
                        }
                        .strategy-modal {
                            background: var(--bg); padding: 24px; border-radius: var(--r-md);
                            width: 500px; max-width: 90%; box-shadow: 0 10px 30px rgba(0,0,0,0.3); border: 1px solid var(--border);
                        }
                        .strategy-modal h3 { margin-top: 0; color: var(--ink); margin-bottom: 8px; }
                        .strategy-desc { font-size: 0.85rem; color: var(--ink-faint); margin-bottom: 20px; line-height: 1.5; }
                        .strategy-options { display: flex; flex-direction: column; gap: 10px; margin-bottom: 20px; }
                        .strategy-radio {
                            display: flex; gap: 12px; padding: 12px; border: 1px solid var(--border);
                            border-radius: var(--r-sm); cursor: pointer; transition: all 0.2s;
                        }
                        .strategy-radio:hover { border-color: var(--brand); background: var(--bg-hover); }
                        .strategy-radio.active { border-color: var(--brand); background: rgba(30,136,229,0.05); }
                        .strategy-radio input { margin-top: 4px; }
                        .strategy-radio strong { display: block; font-size: 0.9rem; color: var(--ink); margin-bottom: 4px; }
                        .strategy-radio span { display: block; font-size: 0.8rem; color: var(--ink-muted); }
                        .strategy-actions { display: flex; justify-content: flex-end; gap: 12px; }
                        .btn-cancel { padding: 8px 16px; border: 1px solid var(--border); background: transparent; border-radius: var(--r-sm); cursor: pointer; color: var(--ink); }
                        .btn-confirm { padding: 8px 16px; border: none; background: var(--brand); color: white; border-radius: var(--r-sm); cursor: pointer; font-weight: 500; }
                    `}</style>
                </div>
            )}
        </div>
    );
}

function EmptyState({ suggestions, onSuggest }: { suggestions: Suggestion[]; onSuggest: (q: string) => void }) {
    return (
        <div className="chat-empty">
            <div className="chat-empty-logo">FM</div>
            <h2>您的专属法律智能体工作台</h2>
            <p>基于多架构 AI 进行法律大模型流编排。集成多维诉库检索、文档结构化解析与合规文书起草自动化于一体。</p>
            <div className="suggestion-grid">
                {suggestions.map(s => (
                    <button key={s.label} className="suggestion-card" onClick={() => onSuggest(s.body)}>
                        <strong>{s.label}</strong>
                        {s.body.length > 68 ? s.body.slice(0, 68) + "..." : s.body}
                    </button>
                ))}
            </div>
        </div>
    );
}

function ThinkingTrace({ thought, agentStatus, open, onToggle }: {
    thought: AgentThought;
    agentStatus: AgentStatus;
    open: boolean;
    onToggle: () => void;
}) {
    const isDone = agentStatus === "done";
    const isError = agentStatus === "error";

    return (
        <div className="thinking-trace">
            <button
                className={`thinking-disclosure${open ? " open" : ""}${isDone ? " done" : ""}${isError ? " error" : ""}`}
                onClick={onToggle}
            >
                <span className="thinking-dot" />
                <span>
                    {isDone ? "执行完毕" : isError ? "执行失败" : STEP_LABELS[agentStatus] ?? "思考推理中..."}
                </span>
                {thought.tools.length > 0 && (
                    <span className="pill-mini subtle" style={{ marginLeft: "4px" }}>
                        {thought.tools.filter(t => t.status === "success").length}/{thought.tools.length} 工具调用
                    </span>
                )}
                <span className="thinking-chevron">&#9660;</span>
            </button>

            {open && (
                <div className="thinking-body">
                    <div className="step-track">
                        {thought.steps.map((s, i) => (
                            <div key={i} className={`step-item ${s.state}`}>
                                <span className="step-icon">
                                    {s.state === "done" ? "✓" : s.state === "active" ? <span className="spin">↻</span> : s.state === "error" ? "✕" : "○"}
                                </span>
                                {s.label}
                            </div>
                        ))}
                    </div>

                    {thought.tools.length > 0 && (
                        <>
                            <div style={{ height: 1, background: "var(--border)", margin: "4px 0" }} />
                            <div className="tool-calls">
                                {thought.tools.map((t, i) => (
                                    <div key={i} className="tool-call-row">
                                        <span className="tool-call-name">{t.tool_name}</span>
                                        {t.query && <span className="tool-call-args">("{t.query}")</span>}
                                        <span className={`tool-call-status ${t.status}`}>
                                            {t.status === "running" ? <span className="spin">↻</span> : t.status === "success" ? "✓" : "✕"}
                                        </span>
                                        {t.latency_ms && <span className="tool-call-latency">{t.latency_ms}ms</span>}
                                    </div>
                                ))}
                            </div>
                        </>
                    )}
                </div>
            )}
        </div>
    );
}
