"use client";

import React, { useEffect, useState } from "react";
import { CheckCircle2, Sparkles, Wrench, X } from "lucide-react";

export const CURRENT_VERSION = "v1.3.0";

export const RELEASE_NOTES = [
    {
        type: "fix",
        title: "大模型核心意图与上下文识别修复",
        description: "修复了 RegExp 正则状态残留导致的文件读取错位与跨会话上下文串流问题（彻底杜绝了翻译无关小文件时出现幻觉的错误）；解决了中文文件名导致附件提取失败的问题。"
    },
    {
        type: "enhance",
        title: "专利 OA 答复策略优化",
        description: "升级了 OA 答复智能体策略引擎。大模型现将优先推荐“依据说明书增加执行主体”或“限定被曲解技术名词”等精细化修改方案，不再机械建议合并不相关的从属权利要求，极大程度上还原申请的真实保护意图。"
    },
    {
        type: "enhance",
        title: "UI/UX 细节体验与性能改善",
        description: "用更为丝滑的 Loader2 动画替换了原本的“翻译中”文字；优化了 Canvas 字数统计逻辑（智能剔除 Base64 图片和链接字符）；同时修复了术语确认弹窗在长内容下的滚动漂移问题；将术语提炼数量上限扩容至 50 个。"
    },
    {
        type: "feature",
        title: "智能历史文件兜底 (Historical Fallback)",
        description: "引入多轮对话历史溯源机制。在后续对话中，即便未重复挂载文件，系统也将精准追溯近期沟通材料并继承上下文语境，进一步实现沉浸式的高效对话。"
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
