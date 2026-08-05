"use client";

import React, { useEffect, useState } from "react";
import { CheckCircle2, Sparkles, Wrench, X } from "lucide-react";

export const CURRENT_VERSION = "v2.1.0";

export const RELEASE_NOTES = [
    {
        type: "feature",
        title: "版式还原模式",
        description: "翻译后可按原文件的页面布局查看内容，标题、段落、表格和附图位置更加直观，方便一边对照原文，一边针对性修改。"
    },
    {
        type: "feature",
        title: "附图文字也能翻译",
        description: "翻译文档时可同步识别并翻译图片、示意图和附图中的文字，尽量保留原有位置与阅读顺序，导出后的内容更完整。"
    },
    {
        type: "feature",
        title: "用自然语言精准修改",
        description: "直接告诉 AI 想改哪一段、怎么改，即可在对应位置继续调整；普通问答不会误改文稿，修改后仍保持原有段落和版式。"
    },
    {
        type: "enhance",
        title: "长文档处理更加稳定",
        description: "加强了扫描件、复杂分页和大文件的翻译与导出稳定性，任务进度和版式结果会持续保存，返回任务后可继续查看和修改。"
    },
    {
        type: "enhance",
        title: "专利业务理解更准确",
        description: "优化了审查意见答复与专利文档信息识别，减少不必要的整篇重写，并补充更完整的专利字段，处理结果更贴合当前任务。"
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
                    <h2 id="release-notes-title">版式翻译与精准修改全面升级</h2>
                    <p>
                        当前版本 <span>{currentVersion}</span>，本次更新带来了版式还原、附图文字翻译和自然语言精准修改等全新能力。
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
