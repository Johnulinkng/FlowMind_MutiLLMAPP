"use client";

/**
 * useStreamingLayout — React hook for real-time dual-pane height measurement
 * during AI streaming output, powered by pretext (no DOM reflow).
 *
 * Usage:
 *   const { measureBlock, getHeight, totalHeight } = useStreamingLayout({ font, lineHeight, maxWidth });
 *   // Call measureBlock(id, text) on every new token chunk.
 *   // Read getHeight(id) to get the current estimated height for a block.
 */

import { useCallback, useRef, useState } from "react";
import { prepareWithSegments, layoutNextLine } from "./index";
import type { PreparedTextWithSegments, LayoutCursor } from "./index";

export interface StreamingLayoutOptions {
  /** CSS font string, e.g. "14px Inter". Must match the rendered font. */
  font: string;
  /** Line height in pixels. */
  lineHeight: number;
  /** Container width in pixels. */
  maxWidth: number;
}

export interface BlockLayout {
  id: string;
  lineCount: number;
  height: number;
}

export interface StreamingLayoutHandle {
  /** Measure or re-measure a text block. Call on every streaming token. */
  measureBlock: (id: string, text: string) => void;
  /** Get the current estimated height for a block id. */
  getHeight: (id: string) => number;
  /** Sum of all block heights. */
  totalHeight: number;
  /** All block layouts, keyed by id. */
  blocks: Record<string, BlockLayout>;
}

/**
 * Incrementally measures text blocks using pretext layoutNextLine.
 * Each call to measureBlock() re-prepares the text and walks lines
 * using layoutNextLine() — pure arithmetic, no DOM reads.
 */
export function useStreamingLayout(options: StreamingLayoutOptions): StreamingLayoutHandle {
  const { font, lineHeight, maxWidth } = options;

  // Store block layouts in a ref to avoid re-render on every token,
  // but expose a state snapshot for consumers that need reactivity.
  const blocksRef = useRef<Record<string, BlockLayout>>({});
  const [blocks, setBlocks] = useState<Record<string, BlockLayout>>({});

  const measureBlock = useCallback(
    (id: string, text: string) => {
      if (!text || maxWidth <= 0) return;

      // prepare() does canvas measurement — call once per text change.
      // prepareWithSegments() is needed for layoutNextLine().
      let prepared: PreparedTextWithSegments;
      try {
        prepared = prepareWithSegments(text, font);
      } catch {
        // Canvas not available (SSR) — skip silently.
        return;
      }

      // Walk lines using layoutNextLine() — the streaming escape hatch.
      // This is the correct API for incremental/streaming layout.
      let lineCount = 0;
      let cursor: LayoutCursor = { segmentIndex: 0, graphemeIndex: 0 };

      while (true) {
        const line = layoutNextLine(prepared, cursor, maxWidth);
        if (line === null) break;
        lineCount++;
        cursor = line.end;
        // Guard against infinite loops on degenerate input
        if (lineCount > 10000) break;
      }

      const height = Math.max(lineCount, 1) * lineHeight;
      const layout: BlockLayout = { id, lineCount, height };

      blocksRef.current = { ...blocksRef.current, [id]: layout };
      setBlocks({ ...blocksRef.current });
    },
    [font, lineHeight, maxWidth],
  );

  const getHeight = useCallback(
    (id: string): number => {
      return blocksRef.current[id]?.height ?? lineHeight;
    },
    [lineHeight],
  );

  const totalHeight = Object.values(blocks).reduce((sum, b) => sum + b.height, 0);

  return { measureBlock, getHeight, totalHeight, blocks };
}
