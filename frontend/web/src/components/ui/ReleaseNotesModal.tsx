"use client";

import React, { useEffect, useState } from "react";
import { CheckCircle2, Sparkles, Wrench, X } from "lucide-react";

export const CURRENT_VERSION = "v2.0.0";

export const RELEASE_NOTES = [
    {
        type: "feature",
        title: "全新智能工作台",
        description: "重新设计案件、文件、任务与成果的协作方式。对话可以自然进入工作台，处理中的内容、进度和历史成果都能在同一处继续查看。"
    },
    {
        type: "feature",
        title: "翻译阅读与编辑体验重构",
        description: "原文与译文按结构对齐展示，支持逐段定位、直接编辑和连续核对；标题、表格、附图与长文档结构呈现更加清晰。"
    },
    {
        type: "enhance",
        title: "长文档任务更稳定",
        description: "翻译、解析和文稿生成支持持续保存进度。页面切换或任务耗时较长时，可重新回到原任务继续查看，减少重复处理。"
    },
    {
        type: "enhance",
        title: "专业翻译质量增强",
        description: "个人术语库会自动参与翻译，并加强了长文档完整性、专业术语一致性以及译文结构的检查与恢复能力。"
    },
    {
        type: "fix",
        title: "登录与资源加载优化",
        description: "优化了官网进入平台的同域跳转和静态资源缓存，减少重复加载，在跨地域网络下进入工作台更加顺畅。"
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
                    <h2 id="release-notes-title">全新企业级官网与体验优化</h2>
                    <p>
                        当前版本 <span>{currentVersion}</span>，本次更新带来了全新设计的企业级官网落地页，以及底层交互体验的修复升级。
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
