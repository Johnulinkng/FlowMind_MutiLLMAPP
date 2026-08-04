export interface CanvasPresentationSignals {
  activeCanvasId: string | null;
  pendingDraftMarkerId: string | null;
  latestHistoryCanvasId: string | null;
  hasStreamingCanvasSignal: boolean;
  hasDoneCanvasSignal: boolean;
  /** A paragraph revision must never promote its request stream into a new canvas. */
  isParagraphRevision?: boolean;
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
  isParagraphRevision = false,
}: CanvasPresentationSignals): CanvasPresentationDecision {
  const effectiveStreamingSignal = hasStreamingCanvasSignal && !isParagraphRevision;
  const effectiveDoneSignal = hasDoneCanvasSignal && !isParagraphRevision;
  const effectivePendingDraftMarkerId = isParagraphRevision ? null : pendingDraftMarkerId;
  const hasLiveCanvasSignal = effectiveStreamingSignal || effectiveDoneSignal;
  const shouldUseLiveCanvas = effectiveStreamingSignal
    || effectivePendingDraftMarkerId !== null
    || (!latestHistoryCanvasId && hasLiveCanvasSignal);
  const currentCanvasKey = activeCanvasId
    ?? effectivePendingDraftMarkerId
    ?? (!effectiveStreamingSignal ? latestHistoryCanvasId : null)
    ?? (hasLiveCanvasSignal ? "__live__" : null);

  return {
    shouldUseLiveCanvas,
    currentCanvasKey,
    isCanvasGenerating: effectiveStreamingSignal,
  };
}

export function shouldAppendDraftReadyMessage(
  isParagraphRevision: boolean,
  hasDraft: boolean,
): boolean {
  return hasDraft && !isParagraphRevision;
}
