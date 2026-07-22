export interface CanvasPresentationSignals {
  activeCanvasId: string | null;
  pendingDraftMarkerId: string | null;
  latestHistoryCanvasId: string | null;
  hasStreamingCanvasSignal: boolean;
  hasDoneCanvasSignal: boolean;
}

export interface CanvasPresentationDecision {
  shouldUseLiveCanvas: boolean;
  currentCanvasKey: string | null;
  isCanvasGenerating: boolean;
}

export function activeCanvasAfterSubmission(
  activeCanvasId: string | null,
  isParagraphRevision: boolean,
): string | null {
  return isParagraphRevision ? activeCanvasId : null;
}

/**
 * Selects which canvas snapshot the workbench should present.
 *
 * A conversation can be streaming without producing a canvas (for example a
 * paragraph-only revision). In that case the persisted canvas must remain the
 * source of truth until the stream emits an actual canvas signal.
 */
export function resolveCanvasPresentation({
  activeCanvasId,
  pendingDraftMarkerId,
  latestHistoryCanvasId,
  hasStreamingCanvasSignal,
  hasDoneCanvasSignal,
}: CanvasPresentationSignals): CanvasPresentationDecision {
  const hasLiveCanvasSignal = hasStreamingCanvasSignal || hasDoneCanvasSignal;
  const shouldUseLiveCanvas = hasStreamingCanvasSignal
    || pendingDraftMarkerId !== null
    || (!latestHistoryCanvasId && hasLiveCanvasSignal);
  const currentCanvasKey = activeCanvasId
    ?? pendingDraftMarkerId
    ?? (!hasStreamingCanvasSignal ? latestHistoryCanvasId : null)
    ?? (hasLiveCanvasSignal ? "__live__" : null);

  return {
    shouldUseLiveCanvas,
    currentCanvasKey,
    isCanvasGenerating: hasStreamingCanvasSignal,
  };
}
