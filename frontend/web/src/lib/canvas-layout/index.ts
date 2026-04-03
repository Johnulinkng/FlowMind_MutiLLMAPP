/**
 * canvas-layout — thin re-export wrapper around the local pretext library.
 *
 * pretext is cloned at FlowMind_MutiLLMAPP/frontend/pretext.
 * We import directly from its TypeScript source via the @pretext alias
 * configured in tsconfig.json and next.config.ts.
 *
 * Public surface used by FlowMind:
 *   prepare()             — segment + measure text (call once per text block)
 *   prepareWithSegments() — same but exposes segment arrays for rich layout
 *   layout()              — pure-arithmetic line count + height (resize hot path)
 *   layoutNextLine()      — streaming escape hatch: one line at a time
 *   walkLineRanges()      — batch geometry without string materialisation
 *   layoutWithLines()     — full line array with text + width + cursors
 *   clearCache()          — reset segment metrics cache
 *   setLocale()           — retarget Intl.Segmenter locale
 */

export {
  prepare,
  prepareWithSegments,
  layout,
  layoutNextLine,
  walkLineRanges,
  layoutWithLines,
  measureNaturalWidth,
  clearCache,
  setLocale,
} from "@chenglou/pretext";

export type {
  PreparedText,
  PreparedTextWithSegments,
  LayoutResult,
  LayoutLine,
  LayoutLineRange,
  LayoutLinesResult,
  LayoutCursor,
  PrepareOptions,
} from "@chenglou/pretext";
