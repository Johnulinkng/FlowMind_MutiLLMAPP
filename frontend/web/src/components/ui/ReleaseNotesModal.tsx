"use client";

import React, { useEffect, useState } from "react";
import { CheckCircle2, Sparkles, Wrench, X } from "lucide-react";

export const CURRENT_VERSION = "v2.2.0";

export const RELEASE_NOTES = [
    {
        type: "feature",
        title: "图表文字翻译排版升级",
        description: "导出的附图中，翻译后的文字会自动适配原有图表的框线大小，不会再发生文字溢出或遮挡的情况，看图更直观轻松啦！"
    },
    {
        type: "feature",
        title: "支持带旋转角度的图片文字",
        description: "现在系统可以精准识别并翻译带有旋转角度的图片文字了，不仅翻译准确，而且导出后还能按原样为你旋转回去，保持原汁原味。"
    },
    {
        type: "enhance",
        title: "PDF与Word导出双重对齐",
        description: "大幅提升了导出文档时的格式兼容性，现在导出的PDF格式排版会跟可编辑的Word文档高度一致，让你无论打印还是二次编辑都没烦恼。"
    },
    {
        type: "fix",
        title: "翻译附图缓存刷新",
        description: "修复了有时候重新修改附图翻译，图片结果却没有及时刷新的小问题，现在只要修改就能立刻在界面上看到最新的图表啦！"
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
                    <h2 id="release-notes-title">文档格式与附图导出体验全新升级</h2>
                    <p>
                        当前版本 <span>{currentVersion}</span>，本次更新带来了图表文字精准排版、图片文字旋转还原及更稳定的PDF/Word双重导出兼容。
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
