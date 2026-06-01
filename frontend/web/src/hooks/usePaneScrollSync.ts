import { useRef, useCallback } from "react";

export function usePaneScrollSync(
    sourceRef: React.RefObject<HTMLElement | null>,
    targetRef: React.RefObject<HTMLElement | null>,
    srcToTransMap: number[] | null,
    transToSrcMap: number[] | null
) {
    const isSyncingRef = useRef(false);

    const handleScroll = useCallback((source: "left" | "right") => {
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
                            const activeElRect = activeEl.getBoundingClientRect();
                            const matchingElRect = matchingEl.getBoundingClientRect();
                            
                            const relativeOffset = activeElRect.top - fromRect.top;
                            const matchingElTopInContainer = matchingElRect.top - to.getBoundingClientRect().top + to.scrollTop;
                            to.scrollTop = matchingElTopInContainer - relativeOffset;
                        }
                    }
                }
            }
        }

        requestAnimationFrame(() => {
            isSyncingRef.current = false;
        });
    }, [sourceRef, targetRef, srcToTransMap, transToSrcMap]);

    return handleScroll;
}
