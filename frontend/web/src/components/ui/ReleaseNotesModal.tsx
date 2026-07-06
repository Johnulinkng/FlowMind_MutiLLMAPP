"use client";

import React, { useEffect, useState } from "react";
import { CheckCircle2, Sparkles, Wrench, X } from "lucide-react";

export const CURRENT_VERSION = "v1.4.1";

export const RELEASE_NOTES = [
    {
        type: "feature",
        title: "OA 答复策略更贴近案情",
        description: "系统会更细致地识别说明书中可用于澄清权利要求的依据，多轮审查中也不会过早隐藏仍然可行的答复路线。"
    },
    {
        type: "enhance",
        title: "画布编辑和阅读体验升级",
        description: "意见陈述、翻译稿和术语内容在画布中更容易阅读和编辑，长文档、表格和 Markdown 内容的展示也更稳定。"
    },
    {
        type: "fix",
        title: "文档处理与后台会话更稳定",
        description: "优化了附件文本读取、Office 文件预览、后台任务恢复和翻译流程，减少长任务中断、重复内容和旧会话状态干扰。"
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
                    <h2 id="release-notes-title">更可靠的 OA 答复工作流</h2>
                    <p>
                        当前版本 <span>{currentVersion}</span>，这次主要优化策略建议、画布编辑和文档处理体验。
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
