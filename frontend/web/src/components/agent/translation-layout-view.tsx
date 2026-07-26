"use client";

import { useLayoutEffect, useRef, useState } from "react";
import type { TranslationLayoutBlock, TranslationLayoutDocument } from "@flowmind/contracts";
import styles from "./translation-layout-view.module.css";

type DraftValue = {
    target?: string;
    status?: string;
};

interface TranslationLayoutViewProps {
    layout: TranslationLayoutDocument;
    draftSegments: Record<string, DraftValue>;
}

const FONT_SIZE_BY_SCALE = {
    xs: 8,
    sm: 10,
    md: 12,
    lg: 16,
    xl: 22,
} as const;

function FittedBlock({ block, text }: { block: TranslationLayoutBlock; text: string }) {
    const ref = useRef<HTMLDivElement>(null);
    const [fontSize, setFontSize] = useState(FONT_SIZE_BY_SCALE[block.style?.fontScale || "md"]);

    useLayoutEffect(() => {
        const node = ref.current;
        if (!node) return;
        let size = FONT_SIZE_BY_SCALE[block.style?.fontScale || "md"];
        node.style.fontSize = `${size}px`;
        while (size > 6 && (node.scrollHeight > node.clientHeight + 1 || node.scrollWidth > node.clientWidth + 1)) {
            size -= 0.5;
            node.style.fontSize = `${size}px`;
        }
        setFontSize(size);
    }, [block.style?.fontScale, text]);

    const [yMin, xMin, yMax, xMax] = block.box2d;
    return (
        <div
            ref={ref}
            className={styles.translatedBlock}
            style={{
                top: `${yMin / 10}%`,
                left: `${xMin / 10}%`,
                width: `${(xMax - xMin) / 10}%`,
                height: `${(yMax - yMin) / 10}%`,
                fontSize,
                fontWeight: block.style?.bold ? 700 : 400,
                fontStyle: block.style?.italic ? "italic" : "normal",
                textAlign: block.style?.align || "left",
                writingMode: block.rotation === 90 ? "vertical-rl" : block.rotation === 270 ? "vertical-lr" : "horizontal-tb",
                transform: block.rotation === 180 ? "rotate(180deg)" : undefined,
            }}
            title={block.text}
        >
            {text}
        </div>
    );
}

export function TranslationLayoutView({ layout, draftSegments }: TranslationLayoutViewProps) {
    const pages = layout.pages.slice().sort((left, right) => left.pageNumber - right.pageNumber);
    return (
        <div className={styles.viewport}>
            <div className={styles.notice}>
                版式还原保留原页图片、图形与公式，只替换已识别的可翻译文字区域。编辑译文请切换到“分段对照”。
            </div>
            <div className={styles.pageList}>
                {pages.map(page => {
                    const imageUrl = `/api/v1/documents/${encodeURIComponent(layout.docId || "")}/pages/${page.pageNumber}/image`;
                    const translatedBlocks = page.blocks.flatMap(block => {
                        const target = block.segmentId ? String(draftSegments[block.segmentId]?.target || "").trim() : "";
                        return target ? [{ block, target }] : [];
                    });
                    return (
                        <section key={page.pageNumber} className={styles.pagePair}>
                            <header className={styles.pageHeader}>
                                <span>第 {page.pageNumber} 页</span>
                                <span>原页</span>
                                <span>版式译页</span>
                            </header>
                            <div className={styles.pageColumns}>
                                <div className={styles.paper}>
                                    {/* eslint-disable-next-line @next/next/no-img-element */}
                                    <img src={imageUrl} alt={`原文第 ${page.pageNumber} 页`} />
                                </div>
                                <div className={`${styles.paper} ${styles.targetPaper}`}>
                                    {/* eslint-disable-next-line @next/next/no-img-element */}
                                    <img src={imageUrl} alt={`译文第 ${page.pageNumber} 页底图`} />
                                    <div className={styles.overlay}>
                                        {translatedBlocks.map(({ block, target }) => (
                                            <FittedBlock key={block.id} block={block} text={target} />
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
