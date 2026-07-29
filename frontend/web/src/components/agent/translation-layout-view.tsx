"use client";

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { TranslationLayoutDocument } from "@flowmind/contracts";
import {
    buildInteractiveTranslationLayout,
    type InteractiveTranslationMediaItem,
} from "@/lib/translation-layout-model";
import styles from "./translation-layout-view.module.css";

interface TranslationLayoutViewProps {
    layout: TranslationLayoutDocument;
    segmentIndexById: Readonly<Record<string, number>>;
    targetTexts: readonly string[];
    activeSourceIndex: number | null;
    activeTargetIndex: number | null;
    onSelectSourceBlock: (segmentIndex: number) => void;
    renderTargetBlock: (segmentIndex: number) => ReactNode;
}

interface TranslatedMediaFigureProps {
    docId: string;
    pageNumber: number;
    pageImageUrl: string;
    item: InteractiveTranslationMediaItem;
    targetTexts: readonly string[];
    activeTargetIndex: number | null;
    onSelectSourceBlock: (segmentIndex: number) => void;
    bindTargetRef: (segmentIndex: number, node: HTMLDivElement | null) => void;
    renderTargetBlock: (segmentIndex: number) => ReactNode;
    style: {
        marginTop: string;
        marginLeft: string;
        width: string;
    };
}

function TranslatedMediaFigure({
    docId,
    pageNumber,
    pageImageUrl,
    item,
    targetTexts,
    activeTargetIndex,
    onSelectSourceBlock,
    bindTargetRef,
    renderTargetBlock,
    style,
}: TranslatedMediaFigureProps) {
    const originalMediaUrl = item.imageMode === "page"
        ? pageImageUrl
        : `/api/v1/documents/${encodeURIComponent(docId)}/pages/${pageNumber}/blocks/${encodeURIComponent(item.block.id)}/image`;
    const translatedMediaEndpoint = item.imageMode === "page"
        ? `/api/v1/documents/${encodeURIComponent(docId)}/pages/${pageNumber}/translated-image`
        : `/api/v1/documents/${encodeURIComponent(docId)}/pages/${pageNumber}/blocks/${encodeURIComponent(item.block.id)}/translated-image`;
    const translationTargets = useMemo(
        () => Object.fromEntries(
            item.relatedBlocks
                .filter(({ block }) => block.segmentId)
                .map(({ block, segmentIndex }) => [
                    block.segmentId!,
                    targetTexts[segmentIndex] || "",
                ]),
        ),
        [item.relatedBlocks, targetTexts],
    );
    const translationBlockTargets = useMemo(
        () => Object.fromEntries(
            item.relatedBlocks.map(({ block, segmentIndex }) => [
                block.id,
                targetTexts[segmentIndex] || "",
            ]),
        ),
        [item.relatedBlocks, targetTexts],
    );
    const translationPayload = useMemo(
        () => JSON.stringify({ translationTargets, translationBlockTargets }),
        [translationBlockTargets, translationTargets],
    );
    const [translatedMediaUrl, setTranslatedMediaUrl] = useState<string | null>(null);
    const [isRenderingTranslation, setIsRenderingTranslation] = useState(false);

    useEffect(() => {
        if (Object.values(translationTargets).every(value => !value.trim())) {
            setTranslatedMediaUrl(previous => {
                if (previous) URL.revokeObjectURL(previous);
                return null;
            });
            return;
        }

        const controller = new AbortController();
        let objectUrl: string | null = null;
        setIsRenderingTranslation(true);
        void fetch(translatedMediaEndpoint, {
            method: "POST",
            credentials: "include",
            headers: { "Content-Type": "application/json" },
            body: translationPayload,
            signal: controller.signal,
        })
            .then(response => {
                if (!response.ok) throw new Error(`Translated image request failed (${response.status})`);
                return response.blob();
            })
            .then(blob => {
                if (controller.signal.aborted) return;
                objectUrl = URL.createObjectURL(blob);
                setTranslatedMediaUrl(previous => {
                    if (previous) URL.revokeObjectURL(previous);
                    return objectUrl;
                });
            })
            .catch(error => {
                if (controller.signal.aborted) return;
                console.warn("[TranslationLayoutView] Failed to render translated image:", error);
                setTranslatedMediaUrl(previous => {
                    if (previous) URL.revokeObjectURL(previous);
                    return null;
                });
            })
            .finally(() => {
                if (!controller.signal.aborted) setIsRenderingTranslation(false);
            });

        return () => {
            controller.abort();
            if (objectUrl) URL.revokeObjectURL(objectUrl);
        };
    }, [translatedMediaEndpoint, translationPayload, translationTargets]);

    const activeRelated = item.relatedBlocks.find(({ segmentIndex }) =>
        segmentIndex === activeTargetIndex
    );
    const activeEditorStyle = activeRelated
        ? {
            top: `${activeRelated.topPercent}%`,
            left: `${Math.min(activeRelated.leftPercent, 70)}%`,
            width: `${Math.max(26, Math.min(60, activeRelated.widthPercent * 1.8))}%`,
            minHeight: `${Math.max(8, activeRelated.heightPercent)}%`,
        }
        : undefined;

    return (
        <figure
            className={styles.mediaBlock}
            style={style}
            data-layout-block-id={item.block.id}
        >
            <div className={styles.mediaCanvas}>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                    src={translatedMediaUrl || originalMediaUrl}
                    alt={`第 ${pageNumber} 页译图`}
                    loading="lazy"
                    onError={(event) => {
                        if (event.currentTarget.dataset.fallbackApplied === "true") return;
                        event.currentTarget.dataset.fallbackApplied = "true";
                        event.currentTarget.src = originalMediaUrl || pageImageUrl;
                    }}
                />
                {isRenderingTranslation && (
                    <div className={styles.mediaRenderingStatus}>正在把译文写回图片…</div>
                )}
                {item.relatedBlocks.map(related => (
                    <button
                        key={related.block.id}
                        type="button"
                        className={`${styles.mediaTextHotspot}${activeTargetIndex === related.segmentIndex ? ` ${styles.activeMediaTextHotspot}` : ""}`}
                        style={{
                            top: `${related.topPercent}%`,
                            left: `${related.leftPercent}%`,
                            width: `${related.widthPercent}%`,
                            height: `${related.heightPercent}%`,
                        }}
                        aria-label={`编辑图中文字：${related.block.text.slice(0, 48)}`}
                        aria-pressed={activeTargetIndex === related.segmentIndex}
                        onClick={() => onSelectSourceBlock(related.segmentIndex)}
                    />
                ))}
                {activeRelated && activeEditorStyle && (
                    <div
                        ref={(node) => bindTargetRef(activeRelated.segmentIndex, node)}
                        className={styles.mediaInlineEditor}
                        style={activeEditorStyle}
                        data-layout-block-id={activeRelated.block.id}
                    >
                        {renderTargetBlock(activeRelated.segmentIndex)}
                    </div>
                )}
            </div>
        </figure>
    );
}

export function TranslationLayoutView({
    layout,
    segmentIndexById,
    targetTexts,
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
    const docId = layout.docId || "";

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
                左侧保留原始页面；右侧保留页眉、页脚、缩进和图形位置。图中文字会在原位置替换为译文，点击对应文字区域仍可编辑并保存术语。
            </div>
            <div className={styles.pageList}>
                {pages.map(page => {
                    const pageImageUrl = `/api/v1/documents/${encodeURIComponent(docId)}/pages/${page.pageNumber}/image`;
                    const headerBandUrl = `/api/v1/documents/${encodeURIComponent(docId)}/pages/${page.pageNumber}/bands/header/image`;
                    const footerBandUrl = `/api/v1/documents/${encodeURIComponent(docId)}/pages/${page.pageNumber}/bands/footer/image`;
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
                                                    key={`${block.id}-${segmentIndex}`}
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
                                    <div className={styles.targetPageFrame}>
                                        {/* eslint-disable-next-line @next/next/no-img-element */}
                                        <img className={styles.pageBand} src={headerBandUrl} alt={`第 ${page.pageNumber} 页页眉`} />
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

                                                return (
                                                    <TranslatedMediaFigure
                                                        key={item.block.id}
                                                        docId={docId}
                                                        pageNumber={page.pageNumber}
                                                        pageImageUrl={pageImageUrl}
                                                        item={item}
                                                        targetTexts={targetTexts}
                                                        activeTargetIndex={activeTargetIndex}
                                                        onSelectSourceBlock={onSelectSourceBlock}
                                                        bindTargetRef={bindTargetRef}
                                                        renderTargetBlock={renderTargetBlock}
                                                        style={itemStyle}
                                                    />
                                                );
                                            })}
                                        </div>
                                        {/* eslint-disable-next-line @next/next/no-img-element */}
                                        <img className={styles.pageBand} src={footerBandUrl} alt={`第 ${page.pageNumber} 页页脚`} />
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
