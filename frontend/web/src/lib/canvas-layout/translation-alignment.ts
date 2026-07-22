export interface AlignedScrollInput {
  fromPaneTop: number;
  fromElementTop: number;
  toPaneTop: number;
  toElementTop: number;
  toScrollTop: number;
  toScrollHeight: number;
  toClientHeight: number;
}

/**
 * Keep the matching block at the same viewport-relative offset in the peer
 * pane. The returned value is local to that pane, so callers never need to use
 * scrollIntoView (which can also move outer canvas containers).
 */
export function computeAlignedScrollTop(input: AlignedScrollInput): number {
  const relativeOffset = input.fromElementTop - input.fromPaneTop;
  const targetElementTop = input.toScrollTop + input.toElementTop - input.toPaneTop;
  const desired = targetElementTop - relativeOffset;
  const maxScrollTop = Math.max(0, input.toScrollHeight - input.toClientHeight);
  return Math.min(maxScrollTop, Math.max(0, desired));
}

/** Pair height is derived from natural (unconstrained) block heights. */
export function computePairedSegmentHeight(sourceHeight: number, targetHeight: number): number {
  const source = Number.isFinite(sourceHeight) ? Math.max(0, sourceHeight) : 0;
  const target = Number.isFinite(targetHeight) ? Math.max(0, targetHeight) : 0;
  return Math.ceil(Math.max(source, target));
}
