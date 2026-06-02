"use client";

import React, { useState, useEffect } from "react";
import { X, CheckCircle2, Sparkles, AlertCircle } from "lucide-react";

// The current version information
export const CURRENT_VERSION = "v1.1.0";
export const RELEASE_NOTES = [
    {
        type: "feature",
        title: "翻译与起草体验升级",
        description: "优化了双屏翻译界面的动画效果，滚动条位置以及原译文比对按钮，更加符合专业审查习惯。"
    },
    {
        type: "fix",
        title: "空页面滑动修复",
        description: "解决了新建聊天时因为间距计算错误导致的页面可以上下滑动的问题。"
    },
    {
        type: "enhance",
        title: "流式输出平滑处理",
        description: "长文本流式输出增加了段落级的平滑淡入动画，阅读更流畅。"
    }
];

interface ReleaseNotesModalProps {
    isOpen: boolean;
    onClose: () => void;
    currentVersion: string;
    notes: typeof RELEASE_NOTES;
}

export function ReleaseNotesModal({ isOpen, onClose, currentVersion, notes }: ReleaseNotesModalProps) {
    const [dontShowAgain, setDontShowAgain] = useState(false);
    const [isVisible, setIsVisible] = useState(false);

    // Handle entrance animation safely
    useEffect(() => {
        if (isOpen) {
            // Small delay to ensure DOM is ready and to not conflict with page entrance animations
            const timer = setTimeout(() => {
                setIsVisible(true);
            }, 100);
            return () => clearTimeout(timer);
        } else {
            setIsVisible(false);
        }
    }, [isOpen]);

    const handleConfirm = () => {
        if (dontShowAgain) {
            localStorage.setItem("flowmind_dismissed_version", currentVersion);
        }
        setIsVisible(false);
        setTimeout(onClose, 250); // wait for fade out
    };

    if (!isOpen) return null;

    return (
        <div 
            style={{
                position: "fixed",
                inset: 0,
                zIndex: 9999,
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                background: "rgba(10, 10, 15, 0.4)",
                backdropFilter: "blur(4px)",
                opacity: isVisible ? 1 : 0,
                transition: "opacity 0.25s ease-in-out",
                padding: "24px"
            }}
            onClick={handleConfirm}
        >
            <div 
                style={{
                    background: "#fff",
                    borderRadius: "16px",
                    width: "100%",
                    maxWidth: "520px",
                    boxShadow: "0 20px 40px rgba(0,0,0,0.12)",
                    overflow: "hidden",
                    transform: isVisible ? "translateY(0) scale(1)" : "translateY(16px) scale(0.96)",
                    transition: "transform 0.3s cubic-bezier(0.16, 1, 0.3, 1), opacity 0.3s ease",
                    opacity: isVisible ? 1 : 0
                }}
                onClick={(e) => e.stopPropagation()}
            >
                {/* Header */}
                <div style={{
                    padding: "24px 32px",
                    background: "linear-gradient(135deg, rgba(30, 58, 138, 0.05) 0%, rgba(200, 147, 108, 0.08) 100%)",
                    borderBottom: "1px solid rgba(0,0,0,0.04)",
                    display: "flex",
                    alignItems: "flex-start",
                    justifyContent: "space-between"
                }}>
                    <div>
                        <h2 style={{ margin: 0, fontSize: "1.25rem", color: "var(--ink)", display: "flex", alignItems: "center", gap: "8px" }}>
                            <Sparkles size={20} color="var(--brand)" />
                            更新日志
                        </h2>
                        <p style={{ margin: "6px 0 0", fontSize: "0.88rem", color: "var(--ink-muted)" }}>
                            当前版本：<span style={{ fontWeight: 600, color: "var(--brand)", background: "rgba(30, 58, 138, 0.08)", padding: "2px 8px", borderRadius: "12px", marginLeft: "4px" }}>{currentVersion}</span>
                        </p>
                    </div>
                    <button 
                        onClick={handleConfirm}
                        style={{ background: "transparent", border: "none", cursor: "pointer", color: "var(--ink-muted)", padding: "4px", borderRadius: "50%", display: "flex" }}
                        onMouseOver={(e) => e.currentTarget.style.background = "rgba(0,0,0,0.05)"}
                        onMouseOut={(e) => e.currentTarget.style.background = "transparent"}
                    >
                        <X size={20} />
                    </button>
                </div>

                {/* Content */}
                <div style={{ padding: "32px", maxHeight: "60vh", overflowY: "auto" }}>
                    <div style={{ display: "flex", flexDirection: "column", gap: "24px" }}>
                        {notes.map((note, idx) => (
                            <div key={idx} style={{ display: "flex", gap: "12px" }}>
                                <div style={{ 
                                    flexShrink: 0, 
                                    marginTop: "2px",
                                    color: note.type === "feature" ? "#38bdf8" : note.type === "fix" ? "#22c55e" : "#f59e0b"
                                }}>
                                    {note.type === "feature" && <Sparkles size={18} />}
                                    {note.type === "fix" && <CheckCircle2 size={18} />}
                                    {note.type === "enhance" && <AlertCircle size={18} />}
                                </div>
                                <div>
                                    <h3 style={{ margin: "0 0 6px", fontSize: "1rem", color: "var(--ink)" }}>{note.title}</h3>
                                    <p style={{ margin: 0, fontSize: "0.88rem", color: "var(--paper-ink-soft)", lineHeight: 1.6 }}>
                                        {note.description}
                                    </p>
                                </div>
                            </div>
                        ))}
                    </div>
                </div>

                {/* Footer */}
                <div style={{
                    padding: "20px 32px",
                    borderTop: "1px solid var(--border)",
                    background: "var(--bg-base)",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between"
                }}>
                    <label style={{ display: "flex", alignItems: "center", gap: "8px", cursor: "pointer", fontSize: "0.85rem", color: "var(--ink-muted)", userSelect: "none" }}>
                        <input 
                            type="checkbox" 
                            checked={dontShowAgain}
                            onChange={(e) => setDontShowAgain(e.target.checked)}
                            style={{ cursor: "pointer", width: "16px", height: "16px", accentColor: "var(--brand)" }}
                        />
                        不再提示当前版本更新
                    </label>
                    <button 
                        onClick={handleConfirm}
                        style={{
                            background: "var(--brand)",
                            color: "#fff",
                            border: "none",
                            padding: "8px 24px",
                            borderRadius: "6px",
                            fontSize: "0.9rem",
                            fontWeight: 500,
                            cursor: "pointer",
                            transition: "background 0.2s"
                        }}
                        onMouseOver={(e) => e.currentTarget.style.background = "var(--brand-dark)"}
                        onMouseOut={(e) => e.currentTarget.style.background = "var(--brand)"}
                    >
                        知道了
                    </button>
                </div>
            </div>
        </div>
    );
}
