import { useRef, useCallback } from "react";
import { computeAlignedScrollTop } from "@/lib/canvas-layout/translation-alignment";

type PaneSide = "left" | "right";

export function usePaneScrollSync(
    sourceRef: React.RefObject<HTMLElement | null>,
    targetRef: React.RefObject<HTMLElement | null>,
    srcToTransMap: number[] | null,
    transToSrcMap: number[] | null
) {
    const isSyncingRef = useRef(false);

    const alignElements = useCallback((from: HTMLElement, to: HTMLElement, fromElement: HTMLElement, toElement: HTMLElement) => {
        const fromRect = from.getBoundingClientRect();
        const toRect = to.getBoundingClientRect();
        const fromElementRect = fromElement.getBoundingClientRect();
        const toElementRect = toElement.getBoundingClientRect();

        to.scrollTop = computeAlignedScrollTop({
            fromPaneTop: fromRect.top,
            fromElementTop: fromElementRect.top,
            toPaneTop: toRect.top,
            toElementTop: toElementRect.top,
            toScrollTop: to.scrollTop,
            toScrollHeight: to.scrollHeight,
            toClientHeight: to.clientHeight,
        });
    }, []);

    const releaseSyncLock = useCallback(() => {
        requestAnimationFrame(() => {
            isSyncingRef.current = false;
        });
    }, []);

    const handleScroll = useCallback((source: PaneSide) => {
        if (isSyncingRef.current) return;
        isSyncingRef.current = true;

        const from = source === "left" ? sourceRef.current : targetRef.current;
        const to = source === "left" ? targetRef.current : sourceRef.current;

        if (from && to) {
            const fromSelector = source === "left" ? "[data-para-idx]" : "[data-trans-idx]";
            const toSelector = source === "left" ? "[data-trans-idx]" : "[data-para-idx]";
            
            const elements = Array.from(from.querySelectorAll<HTMLElement>(fromSelector));
            const fromRect = from.getBoundingClientRect();
            
            let activeEl: HTMLElement | null = null;
            let minDistance = Infinity;
            
            for (const el of elements) {
                const elRect = el.getBoundingClientRect();
                const distance = Math.abs(elRect.top - fromRect.top);
                if (distance < minDistance) {
                    minDistance = distance;
                    activeEl = el;
                }
            }
            
            if (activeEl) {
                const indexStr = activeEl.getAttribute(source === "left" ? "data-para-idx" : "data-trans-idx");
                if (indexStr !== null) {
                    const idx = parseInt(indexStr, 10);
                    let mappedIdx = idx;
                    if (source === "left" && srcToTransMap) {
                        mappedIdx = srcToTransMap[idx] ?? -1;
                    } else if (source === "right" && transToSrcMap) {
                        mappedIdx = transToSrcMap[idx] ?? -1;
                    }

                    if (mappedIdx >= 0) {
                        const targetAttr = source === "left" ? "data-trans-idx" : "data-para-idx";
                        const matchingEl = to.querySelector<HTMLElement>(`[${targetAttr}="${mappedIdx}"]`);
                        if (matchingEl) {
                            alignElements(from, to, activeEl, matchingEl);
                        }
                    }
                }
            }
        }

        releaseSyncLock();
    }, [alignElements, releaseSyncLock, sourceRef, targetRef, srcToTransMap, transToSrcMap]);

    const alignPeerToIndex = useCallback((source: PaneSide, index: number) => {
        const from = source === "left" ? sourceRef.current : targetRef.current;
        const to = source === "left" ? targetRef.current : sourceRef.current;
        if (!from || !to) return;

        const mappedIndex = source === "left"
            ? (srcToTransMap?.[index] ?? index)
            : (transToSrcMap?.[index] ?? index);
        if (mappedIndex < 0) return;

        const fromAttr = source === "left" ? "data-para-idx" : "data-trans-idx";
        const toAttr = source === "left" ? "data-trans-idx" : "data-para-idx";
        const fromElement = from.querySelector<HTMLElement>(`[${fromAttr}="${index}"]`);
        const toElement = to.querySelector<HTMLElement>(`[${toAttr}="${mappedIndex}"]`);
        if (!fromElement || !toElement) return;

        isSyncingRef.current = true;
        alignElements(from, to, fromElement, toElement);
        releaseSyncLock();
    }, [alignElements, releaseSyncLock, sourceRef, srcToTransMap, targetRef, transToSrcMap]);

    return { handleScroll, alignPeerToIndex };
}
