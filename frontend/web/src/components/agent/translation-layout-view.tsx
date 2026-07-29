"use client";

import { useEffect, useMemo, useRef, type ReactNode } from "react";
import type { TranslationLayoutDocument } from "@flowmind/contracts";
import { buildInteractiveTranslationLayout } from "@/lib/translation-layout-model";
import styles from "./translation-layout-view.module.css";

interface TranslationLayoutViewProps {
    layout: TranslationLayoutDocument;
    segmentIndexById: Readonly<Record<string, number>>;
    activeSourceIndex: number | null;
    activeTargetIndex: number | null;
    onSelectSourceBlock: (segmentIndex: number) => void;
    renderTargetBlock: (segmentIndex: number) => ReactNode;
}

export function TranslationLayoutView({
    layout,
    segmentIndexById,
    activeSourceIndex,
    activeTargetIndex,
    onSelectSourceBlock,
    renderTargetBlock,
}: TranslationLayoutViewProps) {
    const viewportRef = useRef<HTMLDivElement>(null);
    const targetRefs = useRef(new Map<number, HTMLDivElement>());
    const pages = useMemo(
        () => buildInteractiveTranslationLayout(layout, segmentIndexById),
        [layout, segmentIndexById],
    );

    useEffect(() => {
        if (activeTargetIndex === null) return;
        const target = targetRefs.current.get(activeTargetIndex);
        const viewport = viewportRef.current;
        if (!target || !viewport) return;

        const targetRect = target.getBoundingClientRect();
        const viewportRect = viewport.getBoundingClientRect();
        const isVisible = targetRect.top >= viewportRect.top + 52
            && targetRect.bottom <= viewportRect.bottom - 24;
        if (!isVisible) {
            target.scrollIntoView({ block: "start", behavior: "smooth" });
        }
    }, [activeTargetIndex]);

    const bindTargetRef = (segmentIndex: number, node: HTMLDivElement | null) => {
        if (node) targetRefs.current.set(segmentIndex, node);
        else targetRefs.current.delete(segmentIndex);
    };

    return (
        <div ref={viewportRef} className={styles.viewport}>
            <div className={styles.notice}>
                左侧保留原始页面，右侧按原文块结构完整显示译文。图形、公式和条码保持原图不变，图中文字的译文仍可逐块编辑并使用术语库保存。
            </div>
            <div className={styles.pageList}>
                {pages.map(page => {
                    const pageImageUrl = `/api/v1/documents/${encodeURIComponent(layout.docId || "")}/pages/${page.pageNumber}/image`;
                    return (
                        <section key={page.pageNumber} className={styles.pagePair}>
                            <header className={styles.pageHeader}>
                                <span>第 {page.pageNumber} 页</span>
                                <span>原页</span>
                                <span>可编辑译页</span>
                            </header>
                            <div className={styles.pageColumns}>
                                <div className={`${styles.paper} ${styles.sourcePaper}`}>
                                    {/* eslint-disable-next-line @next/next/no-img-element */}
                                    <img src={pageImageUrl} alt={`原文第 ${page.pageNumber} 页`} />
                                    <div className={styles.sourceOverlay}>
                                        {page.sourceBlocks.map(({ block, segmentIndex }) => {
                                            const [yMin, xMin, yMax, xMax] = block.box2d;
                                            const isActive = activeSourceIndex === segmentIndex;
                                            return (
                                                <button
                                                    key={block.id}
                                                    type="button"
                                                    className={`${styles.sourceHotspot}${isActive ? ` ${styles.active}` : ""}`}
                                                    style={{
                                                        top: `${yMin / 10}%`,
                                                        left: `${xMin / 10}%`,
                                                        width: `${(xMax - xMin) / 10}%`,
                                                        height: `${(yMax - yMin) / 10}%`,
                                                    }}
                                                    aria-label={`定位原文块：${block.text.slice(0, 48)}`}
                                                    aria-pressed={isActive}
                                                    onClick={() => onSelectSourceBlock(segmentIndex)}
                                                />
                                            );
                                        })}
                                    </div>
                                </div>

                                <div className={`${styles.paper} ${styles.targetPaper}`}>
                                    <div className={styles.targetPageNumber}>第 {page.pageNumber} 页</div>
                                    <div className={styles.targetFlow}>
                                        {page.targetItems.map(item => {
                                            const itemStyle = {
                                                marginTop: `${item.gapPercent}%`,
                                                marginLeft: `${item.leftPercent}%`,
                                                width: `${item.widthPercent}%`,
                                            };
                                            if (item.type === "text") {
                                                return (
                                                    <div
                                                        key={item.block.id}
                                                        ref={(node) => bindTargetRef(item.segmentIndex, node)}
                                                        className={`${styles.targetFlowBlock}${activeTargetIndex === item.segmentIndex ? ` ${styles.activeTarget}` : ""}`}
                                                        style={itemStyle}
                                                        data-layout-block-id={item.block.id}
                                                    >
                                                        {renderTargetBlock(item.segmentIndex)}
                                                    </div>
                                                );
                                            }

                                            const mediaUrl = item.imageMode === "page"
                                                ? pageImageUrl
                                                : `/api/v1/documents/${encodeURIComponent(layout.docId || "")}/pages/${page.pageNumber}/blocks/${encodeURIComponent(item.block.id)}/image`;
                                            return (
                                                <figure
                                                    key={item.block.id}
                                                    className={styles.mediaBlock}
                                                    style={itemStyle}
                                                    data-layout-block-id={item.block.id}
                                                >
                                                    <button
                                                        type="button"
                                                        className={styles.mediaImageButton}
                                                        aria-label={`定位第 ${page.pageNumber} 页图像对应译文`}
                                                        onClick={() => {
                                                            const related = item.relatedBlocks[0];
                                                            if (related) onSelectSourceBlock(related.segmentIndex);
                                                        }}
                                                        disabled={item.relatedBlocks.length === 0}
                                                    >
                                                        {/* eslint-disable-next-line @next/next/no-img-element */}
                                                        <img
                                                            src={mediaUrl}
                                                            alt={`第 ${page.pageNumber} 页原图`}
                                                            loading="lazy"
                                                            onError={(event) => {
                                                                if (event.currentTarget.dataset.fallbackApplied === "true") return;
                                                                event.currentTarget.dataset.fallbackApplied = "true";
                                                                event.currentTarget.src = pageImageUrl;
                                                            }}
                                                        />
                                                    </button>
                                                    {item.relatedBlocks.length > 0 && (
                                                        <figcaption className={styles.mediaTranslations}>
                                                            <div className={styles.mediaLabel}>图中文字译文</div>
                                                            {item.relatedBlocks.map(({ block, segmentIndex }) => (
                                                                <div
                                                                    key={block.id}
                                                                    ref={(node) => bindTargetRef(segmentIndex, node)}
                                                                    className={`${styles.targetFlowBlock}${activeTargetIndex === segmentIndex ? ` ${styles.activeTarget}` : ""}`}
                                                                    data-layout-block-id={block.id}
                                                                >
                                                                    {renderTargetBlock(segmentIndex)}
                                                                </div>
                                                            ))}
                                                        </figcaption>
                                                    )}
                                                </figure>
                                            );
                                        })}
                                    </div>
                                </div>
                            </div>
                        </section>
                    );
                })}
            </div>
        </div>
    );
}
