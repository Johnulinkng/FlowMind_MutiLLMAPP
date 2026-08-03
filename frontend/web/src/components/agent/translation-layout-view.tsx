"use client";

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { TranslationLayoutDocument } from "@flowmind/contracts";
import {
    buildInteractiveTranslationLayout,
    type InteractiveTranslationBandItem,
    type InteractiveTranslationMediaItem,
    type InteractiveTranslationTableItem,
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

interface TranslationPageBandProps {
    docId: string;
    pageNumber: number;
    band: "header" | "footer";
    bandBox2d: readonly [number, number, number, number];
    items: readonly InteractiveTranslationBandItem[];
    activeTargetIndex: number | null;
    bindTargetRef: (segmentIndex: number, node: HTMLDivElement | null) => void;
    renderTargetBlock: (segmentIndex: number) => ReactNode;
}

function TranslationPageBand({
    docId,
    pageNumber,
    band,
    bandBox2d,
    items,
    activeTargetIndex,
    bindTargetRef,
    renderTargetBlock,
}: TranslationPageBandProps) {
    const bandHeight = Math.max(1, bandBox2d[2] - bandBox2d[0]);
    return (
        <div
            className={`${styles.livePageBand} ${band === "header" ? styles.liveHeaderBand : styles.liveFooterBand}`}
            style={{ aspectRatio: `${1000} / ${bandHeight}` }}
            data-page-band={band}
        >
            {items.map(item => {
                const itemStyle = {
                    top: `${item.topPercent}%`,
                    left: `${item.leftPercent}%`,
                    width: `${item.widthPercent}%`,
                    minHeight: `${item.heightPercent}%`,
                };
                if (item.type === "media") {
                    return (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                            key={item.block.id}
                            className={styles.bandMedia}
                            style={itemStyle}
                            src={`/api/v1/documents/${encodeURIComponent(docId)}/pages/${pageNumber}/blocks/${encodeURIComponent(item.block.id)}/image`}
                            alt=""
                        />
                    );
                }
                const isActive = item.segmentIndex === activeTargetIndex;
                return (
                    <div
                        key={item.block.id}
                        ref={item.segmentIndex === undefined
                            ? undefined
                            : node => bindTargetRef(item.segmentIndex!, node)}
                        className={`${styles.bandText}${isActive ? ` ${styles.activeBandText}` : ""}`}
                        style={{
                            ...itemStyle,
                            textAlign: item.block.style?.align || "left",
                            fontWeight: item.block.style?.bold ? 700 : 400,
                            fontStyle: item.block.style?.italic ? "italic" : "normal",
                        }}
                        data-layout-block-id={item.block.id}
                    >
                        {item.segmentIndex === undefined
                            ? item.block.text
                            : renderTargetBlock(item.segmentIndex)}
                    </div>
                );
            })}
        </div>
    );
}

interface TranslationTableProps {
    item: InteractiveTranslationTableItem;
    activeTargetIndex: number | null;
    bindTargetRef: (segmentIndex: number, node: HTMLDivElement | null) => void;
    renderTargetBlock: (segmentIndex: number) => ReactNode;
    style: {
        marginTop: string;
        marginLeft: string;
        width: string;
    };
}

function TranslationTable({
    item,
    activeTargetIndex,
    bindTargetRef,
    renderTargetBlock,
    style,
}: TranslationTableProps) {
    return (
        <div
            className={styles.translationTable}
            style={{
                ...style,
                gridTemplateColumns: `repeat(${item.columnCount}, minmax(0, 1fr))`,
                gridTemplateRows: `repeat(${item.rowCount}, minmax(34px, auto))`,
            }}
            data-layout-table-id={item.tableId}
        >
            {item.cells.map(cell => (
                <div
                    key={cell.block.id}
                    ref={cell.segmentIndex === undefined
                        ? undefined
                        : node => bindTargetRef(cell.segmentIndex!, node)}
                    className={`${styles.translationTableCell}${cell.segmentIndex === activeTargetIndex ? ` ${styles.activeTableCell}` : ""}`}
                    style={{
                        gridColumn: `${cell.columnIndex + 1} / span ${cell.columnSpan}`,
                        gridRow: `${cell.rowIndex + 1} / span ${cell.rowSpan}`,
                        textAlign: cell.block.style?.align || "left",
                        fontWeight: cell.block.style?.bold ? 700 : 400,
                        fontStyle: cell.block.style?.italic ? "italic" : "normal",
                    }}
                    data-layout-block-id={cell.block.id}
                >
                    {cell.segmentIndex === undefined
                        ? cell.block.text
                        : renderTargetBlock(cell.segmentIndex)}
                </div>
            ))}
        </div>
    );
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
    const translationRequest = useMemo(() => {
        const translationTargets = Object.fromEntries(
            item.relatedBlocks
                .filter(({ block }) => block.segmentId)
                .map(({ block, segmentIndex }) => [
                    block.segmentId!,
                    targetTexts[segmentIndex] || "",
                ]),
        );
        const translationBlockTargets = Object.fromEntries(
            item.relatedBlocks.map(({ block, segmentIndex }) => [
                block.id,
                targetTexts[segmentIndex] || "",
            ]),
        );
        return {
            payload: JSON.stringify({ translationTargets, translationBlockTargets }),
            hasTargets: Object.values(translationTargets).some(value => value.trim()),
        };
    }, [item.relatedBlocks, targetTexts]);
    const [translatedMediaUrl, setTranslatedMediaUrl] = useState<string | null>(null);
    const [isRenderingTranslation, setIsRenderingTranslation] = useState(false);

    useEffect(() => {
        if (!translationRequest.hasTargets) {
            setTranslatedMediaUrl(null);
            setIsRenderingTranslation(false);
            return;
        }

        const controller = new AbortController();
        let pendingObjectUrl: string | null = null;
        setIsRenderingTranslation(true);
        void fetch(translatedMediaEndpoint, {
            method: "POST",
            credentials: "include",
            headers: { "Content-Type": "application/json" },
            body: translationRequest.payload,
            signal: controller.signal,
        })
            .then(response => {
                if (!response.ok) throw new Error(`Translated image request failed (${response.status})`);
                return response.blob();
            })
            .then(blob => {
                if (controller.signal.aborted) return;
                pendingObjectUrl = URL.createObjectURL(blob);
                setTranslatedMediaUrl(pendingObjectUrl);
                pendingObjectUrl = null;
            })
            .catch(error => {
                if (controller.signal.aborted) return;
                console.warn("[TranslationLayoutView] Failed to render translated image:", error);
            })
            .finally(() => {
                if (!controller.signal.aborted) setIsRenderingTranslation(false);
            });

        return () => {
            controller.abort();
            if (pendingObjectUrl) URL.revokeObjectURL(pendingObjectUrl);
        };
    }, [translatedMediaEndpoint, translationRequest.hasTargets, translationRequest.payload]);

    useEffect(() => () => {
        if (translatedMediaUrl) URL.revokeObjectURL(translatedMediaUrl);
    }, [translatedMediaUrl]);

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
                {isRenderingTranslation && !translatedMediaUrl && (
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
                左侧保留原始页面；右侧用可编辑文字重建页眉、页脚和表格。正文图形继续保留，图中文字会在原位置替换为译文。
            </div>
            <div className={styles.pageList}>
                {pages.map(page => {
                    const pageImageUrl = `/api/v1/documents/${encodeURIComponent(docId)}/pages/${page.pageNumber}/image`;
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
                                        <TranslationPageBand
                                            docId={docId}
                                            pageNumber={page.pageNumber}
                                            band="header"
                                            bandBox2d={page.headerBandBox2d}
                                            items={page.headerItems}
                                            activeTargetIndex={activeTargetIndex}
                                            bindTargetRef={bindTargetRef}
                                            renderTargetBlock={renderTargetBlock}
                                        />
                                        <div className={`${styles.targetFlow}${page.bodyColumnCount === 2 ? ` ${styles.twoColumnFlow}` : ""}`}>
                                            {page.targetColumns.map((columnItems, columnIndex) => (
                                                <div
                                                    key={`${page.pageNumber}-column-${columnIndex}`}
                                                    className={styles.targetColumn}
                                                    data-layout-column={columnIndex + 1}
                                                >
                                                    {columnItems.map(item => {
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
                                                                    data-layout-kind={item.block.kind}
                                                                >
                                                                    {renderTargetBlock(item.segmentIndex)}
                                                                </div>
                                                            );
                                                        }
                                                        if (item.type === "table") {
                                                            return (
                                                                <TranslationTable
                                                                    key={item.tableId}
                                                                    item={item}
                                                                    activeTargetIndex={activeTargetIndex}
                                                                    bindTargetRef={bindTargetRef}
                                                                    renderTargetBlock={renderTargetBlock}
                                                                    style={itemStyle}
                                                                />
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
                                            ))}
                                        </div>
                                        <TranslationPageBand
                                            docId={docId}
                                            pageNumber={page.pageNumber}
                                            band="footer"
                                            bandBox2d={page.footerBandBox2d}
                                            items={page.footerItems}
                                            activeTargetIndex={activeTargetIndex}
                                            bindTargetRef={bindTargetRef}
                                            renderTargetBlock={renderTargetBlock}
                                        />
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
