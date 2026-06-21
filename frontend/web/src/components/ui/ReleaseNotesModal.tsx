"use client";

import React, { useEffect, useState } from "react";
import { CheckCircle2, Sparkles, Wrench, X } from "lucide-react";

export const CURRENT_VERSION = "v1.2.0";

export const RELEASE_NOTES = [
    {
        type: "enhance",
        title: "前端 UI 与交互体验优化",
        description: "全面升级前端界面，优化了历史记录 Tab 切换时的加载骨架屏动画，新增拟物化毛玻璃按钮设计，并添加了多格式文档（DOCX/TXT等）的优雅降级预览组件。"
    },
    {
        type: "enhance",
        title: "大文件解析及渲染性能双重优化",
        description: "后端全面接入 Gemini 2.5 Flash 极大提升了 OCR 解析速度并控制了进程并发解决服务器卡死问题。前端引入虚拟化按需加载（Lazy Rendering）机制，彻底杜绝了开启十万字级别超大文档画布时的浏览器冻结和内存爆满问题。"
    },
    {
        type: "feature",
        title: "翻译与质检引擎升级",
        description: "推出独立的翻译质检智能体，支持在翻译任务开始前进行全局术语的前置确认。此外新增了针对多页大文档的分片切片翻译策略以及输出格式的一致性修复机制。"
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
