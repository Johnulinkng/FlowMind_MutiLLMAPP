"use client";

import React, { useEffect, useState } from "react";
import { CheckCircle2, Sparkles, Wrench, X } from "lucide-react";

export const CURRENT_VERSION = "v1.1.3";

export const RELEASE_NOTES = [
    {
        type: "feature",
        title: "OA 答复流与画布联动",
        description: "支持交互式 OA 答复策略卡片选择，并在开始起草时自动唤起双栏专利对照画布。"
    },
    {
        type: "enhance",
        title: "富文本与 HTML 样式支持",
        description: "增强安全渲染，支持翻译文档中如居中对齐、文本高亮等 HTML 格式的正确解析。"
    },
    {
        type: "fix",
        title: "段落编辑与格式保存",
        description: "双击翻译段落改用高度自适应的源码输入框，彻底修复保存后 Markdown 格式失效及高度截断问题。"
    }
] as const;

interface ReleaseNotesModalProps {
    isOpen: boolean;
    onClose: () => void;
    currentVersion: string;
    notes: typeof RELEASE_NOTES;
}

const noteMeta = {
    feature: {
        label: "新能力",
        icon: Sparkles
    },
    enhance: {
        label: "优化",
        icon: Wrench
    },
    fix: {
        label: "修复",
        icon: CheckCircle2
    }
} as const;

export function ReleaseNotesModal({ isOpen, onClose, currentVersion, notes }: ReleaseNotesModalProps) {
    const [dontShowAgain, setDontShowAgain] = useState(false);
    const [isVisible, setIsVisible] = useState(false);

    useEffect(() => {
        if (!isOpen) {
            setIsVisible(false);
            return;
        }

        const timer = window.setTimeout(() => setIsVisible(true), 80);
        return () => window.clearTimeout(timer);
    }, [isOpen]);

    const handleConfirm = () => {
        if (dontShowAgain) {
            localStorage.setItem("flowmind_dismissed_version", currentVersion);
        }
        setIsVisible(false);
        window.setTimeout(onClose, 220);
    };

    if (!isOpen) return null;

    return (
        <div
            className={`release-notes-overlay${isVisible ? " visible" : ""}`}
            onClick={handleConfirm}
            role="presentation"
        >
            <section
                className="release-notes-panel"
                role="dialog"
                aria-modal="true"
                aria-labelledby="release-notes-title"
                onClick={(event) => event.stopPropagation()}
            >
                <header className="release-notes-header">
                    <div className="release-notes-kicker">
                        <Sparkles size={13} />
                        FlowMind 更新
                    </div>
                    <button className="release-notes-close" onClick={handleConfirm} title="关闭" aria-label="关闭">
                        <X size={16} />
                    </button>
                    <h2 id="release-notes-title">更精致的工作台体验</h2>
                    <p>
                        当前版本 <span>{currentVersion}</span>，这次主要打磨画布视觉与交互细节。
                    </p>
                </header>

                <div className="release-notes-list">
                    {notes.map((note) => {
                        const meta = noteMeta[note.type];
                        const Icon = meta.icon;
                        return (
                            <article className={`release-note-item ${note.type}`} key={`${note.type}-${note.title}`}>
                                <div className="release-note-icon" aria-hidden="true">
                                    <Icon size={15} />
                                </div>
                                <div className="release-note-copy">
                                    <div className="release-note-row">
                                        <span>{meta.label}</span>
                                        <h3>{note.title}</h3>
                                    </div>
                                    <p>{note.description}</p>
                                </div>
                            </article>
                        );
                    })}
                </div>

                <footer className="release-notes-footer">
                    <label>
                        <input
                            type="checkbox"
                            checked={dontShowAgain}
                            onChange={(event) => setDontShowAgain(event.target.checked)}
                        />
                        本版本不再提示
                    </label>
                    <button className="release-notes-primary" onClick={handleConfirm}>
                        知道了
                    </button>
                </footer>
            </section>
        </div>
    );
}
