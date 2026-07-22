import assert from "node:assert/strict";
import test from "node:test";
import { computeAlignedScrollTop, computePairedSegmentHeight } from "./translation-alignment";

test("computeAlignedScrollTop preserves the clicked block's pane-relative offset", () => {
  assert.equal(computeAlignedScrollTop({
    fromPaneTop: 100,
    fromElementTop: 260,
    toPaneTop: 80,
    toElementTop: 510,
    toScrollTop: 900,
    toScrollHeight: 4000,
    toClientHeight: 700,
  }), 1170);
});

test("computeAlignedScrollTop clamps within the peer pane", () => {
  assert.equal(computeAlignedScrollTop({
    fromPaneTop: 100,
    fromElementTop: 500,
    toPaneTop: 100,
    toElementTop: 120,
    toScrollTop: 0,
    toScrollHeight: 1000,
    toClientHeight: 400,
  }), 0);

  assert.equal(computeAlignedScrollTop({
    fromPaneTop: 100,
    fromElementTop: 120,
    toPaneTop: 100,
    toElementTop: 900,
    toScrollTop: 500,
    toScrollHeight: 1000,
    toClientHeight: 400,
  }), 600);
});

test("computePairedSegmentHeight uses natural content and can shrink", () => {
  assert.equal(computePairedSegmentHeight(61.1, 120.2), 121);
  assert.equal(computePairedSegmentHeight(61.1, 42.2), 62);
  assert.equal(computePairedSegmentHeight(Number.NaN, -10), 0);
});
