import assert from "node:assert/strict";
import test from "node:test";
import { activeCanvasAfterSubmission, resolveCanvasPresentation, shouldAppendDraftReadyMessage } from "./canvas-presentation";

test("paragraph revision submission retains the selected canvas", () => {
  assert.equal(activeCanvasAfterSubmission("canvas_selected", true), "canvas_selected");
  assert.equal(activeCanvasAfterSubmission("canvas_selected", false), null);
});

test("a non-canvas stream keeps the selected persisted canvas visible", () => {
  assert.deepEqual(resolveCanvasPresentation({
    activeCanvasId: "canvas_selected",
    pendingDraftMarkerId: null,
    latestHistoryCanvasId: "canvas_latest",
    hasStreamingCanvasSignal: false,
    hasDoneCanvasSignal: false,
  }), {
    shouldUseLiveCanvas: false,
    currentCanvasKey: "canvas_selected",
    isCanvasGenerating: false,
  });
});

test("a reattached task without canvas events keeps the latest history canvas", () => {
  assert.deepEqual(resolveCanvasPresentation({
    activeCanvasId: null,
    pendingDraftMarkerId: null,
    latestHistoryCanvasId: "canvas_latest",
    hasStreamingCanvasSignal: false,
    hasDoneCanvasSignal: false,
  }), {
    shouldUseLiveCanvas: false,
    currentCanvasKey: "canvas_latest",
    isCanvasGenerating: false,
  });
});

test("an actual streaming canvas signal switches presentation to live state", () => {
  assert.deepEqual(resolveCanvasPresentation({
    activeCanvasId: null,
    pendingDraftMarkerId: null,
    latestHistoryCanvasId: "canvas_previous",
    hasStreamingCanvasSignal: true,
    hasDoneCanvasSignal: false,
  }), {
    shouldUseLiveCanvas: true,
    currentCanvasKey: "__live__",
    isCanvasGenerating: true,
  });
});

test("an unbound draft marker takes precedence while the completed canvas is bound", () => {
  assert.deepEqual(resolveCanvasPresentation({
    activeCanvasId: null,
    pendingDraftMarkerId: "draft_ready_message",
    latestHistoryCanvasId: "canvas_previous",
    hasStreamingCanvasSignal: false,
    hasDoneCanvasSignal: true,
  }), {
    shouldUseLiveCanvas: true,
    currentCanvasKey: "draft_ready_message",
    isCanvasGenerating: false,
  });
});

test("done live state is used when no persisted canvas exists yet", () => {
  assert.deepEqual(resolveCanvasPresentation({
    activeCanvasId: null,
    pendingDraftMarkerId: null,
    latestHistoryCanvasId: null,
    hasStreamingCanvasSignal: false,
    hasDoneCanvasSignal: true,
  }), {
    shouldUseLiveCanvas: true,
    currentCanvasKey: "__live__",
    isCanvasGenerating: false,
  });
});

test("paragraph revision ignores accidental live canvas signals and keeps one persisted artifact", () => {
  assert.deepEqual(resolveCanvasPresentation({
    activeCanvasId: "translation_canvas",
    pendingDraftMarkerId: "accidental_draft_marker",
    latestHistoryCanvasId: "translation_canvas",
    hasStreamingCanvasSignal: true,
    hasDoneCanvasSignal: true,
    isParagraphRevision: true,
  }), {
    shouldUseLiveCanvas: false,
    currentCanvasKey: "translation_canvas",
    isCanvasGenerating: false,
  });
  assert.equal(shouldAppendDraftReadyMessage(true, true), false);
  assert.equal(shouldAppendDraftReadyMessage(false, true), true);
});
