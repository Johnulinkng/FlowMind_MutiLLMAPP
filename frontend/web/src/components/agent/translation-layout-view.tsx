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
            target.scrollIntoView({ block: "center", behavior: "smooth" });
        }
    }, [activeTargetIndex]);

    return (
        <div ref={viewportRef} className={styles.viewport}>
            <div className={styles.notice}>
                左侧保留原页，右侧按原文块结构完整显示译文。点击任一原文块会定位并标注对应译文；再次点击已选译文块即可编辑，术语修改仍沿用原有保存流程。
            </div>
            <div className={styles.pageList}>
                {pages.map(page => {
                    const imageUrl = `/api/v1/documents/${encodeURIComponent(layout.docId || "")}/pages/${page.pageNumber}/image`;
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
                                    <img src={imageUrl} alt={`原文第 ${page.pageNumber} 页`} />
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
                                        {page.targetBlocks.map(({ block, segmentIndex, leftPercent, widthPercent, gapPercent }) => (
                                            <div
                                                key={block.id}
                                                ref={(node) => {
                                                    if (node) targetRefs.current.set(segmentIndex, node);
                                                    else targetRefs.current.delete(segmentIndex);
                                                }}
                                                className={`${styles.targetFlowBlock}${activeTargetIndex === segmentIndex ? ` ${styles.activeTarget}` : ""}`}
                                                style={{
                                                    marginTop: `${gapPercent}%`,
                                                    marginLeft: `${leftPercent}%`,
                                                    width: `${widthPercent}%`,
                                                }}
                                                data-layout-block-id={block.id}
                                            >
                                                {renderTargetBlock(segmentIndex)}
                                            </div>
                                        ))}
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
