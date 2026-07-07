"use client";

import React, { useEffect, useState } from "react";
import { CheckCircle2, Sparkles, Wrench, X } from "lucide-react";

export const CURRENT_VERSION = "v1.5.0";

export const RELEASE_NOTES = [
    {
        type: "feature",
        title: "同域路由分流架构升级",
        description: "移除了独立的 app. 子域名，改为基于 Caddy 网关的同域路径分发方案，统一前后端流量，彻底解决跨域(CORS)与 Cookie 共享问题。"
    },
    {
        type: "feature",
        title: "全新企业级官网落地页",
        description: "官网页面全面升级。采用更具设计感、更有温度的暖色调配色体系；重新梳理了企业级 AI 工作流的核心文案与业务架构。"
    },
    {
        type: "enhance",
        title: "官网交互与动画升级",
        description: "重新设计了联系我们的模块交互，加入了更加美观的动态微信二维码弹窗，提升商务与技术对接体验。"
    },
    {
        type: "fix",
        title: "前端路由跳转及构建问题修复",
        description: "修复了在 basePath 模式下 Next.js 的路由嵌套跳转问题，优化了 Docker 构建过程中的依赖拉取机制。"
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
