import test from "node:test";
import assert from "node:assert/strict";
import {
  OVERLAY_SCROLLBAR_HIT_PX,
  computeFrozenViewportOverflow,
  computeResizeScrollTarget,
  computeTargetZoomLayout,
  computeViewportFitAxes,
  createViewportScrollTracker,
  isPointInScrollbarTrack,
  resolveZoomReferenceBounds,
} from "../src/zoom-camera.ts";

test("fit-page and smaller-than-viewport targets center cleanly with zero scrollbars", () => {
  // CBZ-style viewport with 40px total padding (20px each side)
  const cbzFit = computeTargetZoomLayout(
    1000,
    800,
    40,
    12,
    600,
    700,
    0.5,
    0.5,
    500,
    400,
    true
  );
  assert.equal(cbzFit.targetFitsEntirely, true);
  assert.equal(cbzFit.targetClientW, 1000);
  assert.equal(cbzFit.targetClientH, 800);
  assert.equal(cbzFit.targetScrollLeft, 0);
  assert.equal(cbzFit.targetScrollTop, 0);
  assert.equal(cbzFit.targetScreenX, (1000 - 600) / 2);
  assert.equal(cbzFit.targetScreenY, (800 - 700) / 2);

  // Fixed-layout EPUB viewport with 0px padding
  const fxlFit = computeTargetZoomLayout(
    1200,
    900,
    0,
    12,
    800,
    600,
    0.25,
    0.75,
    300,
    500,
    false
  );
  assert.equal(fxlFit.targetFitsEntirely, true);
  assert.equal(fxlFit.targetClientW, 1200);
  assert.equal(fxlFit.targetClientH, 900);
  assert.equal(fxlFit.targetScrollLeft, 0);
  assert.equal(fxlFit.targetScrollTop, 0);
  assert.equal(fxlFit.targetScreenX, 200);
  assert.equal(fxlFit.targetScreenY, 150);
});

test("cursor-anchored zoom preserves relative point under cursor for CBZ and FXL EPUB", () => {
  // CBZ zoomed beyond viewport (padding = 40 -> 20px left/top pad)
  const relX = 0.62;
  const relY = 0.35;
  const anchorX = 430;
  const anchorY = 290;
  const targetW = 1800;
  const targetH = 2400;

  const cbzZoom = computeTargetZoomLayout(
    1000,
    800,
    40,
    12,
    targetW,
    targetH,
    relX,
    relY,
    anchorX,
    anchorY,
    false
  );
  assert.equal(cbzZoom.targetFitsEntirely, false);
  assert.equal(cbzZoom.targetClientW, 988);
  assert.equal(cbzZoom.targetClientH, 788);
  assert.ok(
    Math.abs(cbzZoom.targetScreenX + relX * targetW - anchorX) < 1e-6,
    "CBZ anchored X must stay under pointer"
  );
  assert.ok(
    Math.abs(cbzZoom.targetScreenY + relY * targetH - anchorY) < 1e-6,
    "CBZ anchored Y must stay under pointer"
  );

  // FXL EPUB zoomed beyond viewport (padding = 0)
  const fxlZoom = computeTargetZoomLayout(
    1000,
    800,
    0,
    12,
    1900,
    1500,
    0.48,
    0.55,
    510,
    410,
    false
  );
  assert.equal(fxlZoom.targetFitsEntirely, false);
  assert.equal(fxlZoom.targetClientW, 988);
  assert.equal(fxlZoom.targetClientH, 788);
  assert.ok(
    Math.abs(fxlZoom.targetScreenX + 0.48 * 1900 - 510) < 1e-6,
    "FXL EPUB anchored X must stay under pointer"
  );
  assert.ok(
    Math.abs(fxlZoom.targetScreenY + 0.55 * 1500 - 410) < 1e-6,
    "FXL EPUB anchored Y must stay under pointer"
  );
});

test("coupled scrollbars shrink opposite client dimension when first scrollbar causes overflow", () => {
  // targetW + 0 <= 1000 (995 <= 1000), so no H scrollbar initially.
  // targetH + 0 > 800 (1200 > 800), so V scrollbar appears (12px),
  // shrinking available width to 988 -> now 995 > 988 triggers coupled H scrollbar!
  const coupled = computeTargetZoomLayout(
    1000,
    800,
    0,
    12,
    995,
    1200,
    0.5,
    0.5,
    500,
    400,
    false
  );
  assert.equal(coupled.targetClientW, 988);
  assert.equal(coupled.targetClientH, 788);
  assert.equal(coupled.targetFitsEntirely, false);
  assert.equal(coupled.targetScrollLeft, Math.min(995 - 988, Math.max(0, 0.5 * 995 - 500)));
});

test("scroll targets clamp cleanly within [0, maxScroll] at top-left and bottom-right corners", () => {
  // Zoomed near top-left edge: desired scroll would be negative -> clamp to 0
  const topLeft = computeTargetZoomLayout(
    1000,
    800,
    40,
    12,
    2000,
    2000,
    0.05,
    0.05,
    700,
    600,
    false
  );
  assert.equal(topLeft.targetScrollLeft, 0);
  assert.equal(topLeft.targetScrollTop, 0);
  assert.equal(topLeft.targetScreenX, 20);
  assert.equal(topLeft.targetScreenY, 20);

  // Zoomed near bottom-right edge: desired scroll exceeds maxScroll -> clamp to maxScroll
  const bottomRight = computeTargetZoomLayout(
    1000,
    800,
    40,
    12,
    2000,
    2000,
    0.95,
    0.95,
    50,
    50,
    false
  );
  const maxScrollX = 2000 + 40 - 988;
  const maxScrollY = 2000 + 40 - 788;
  assert.equal(bottomRight.targetScrollLeft, maxScrollX);
  assert.equal(bottomRight.targetScrollTop, maxScrollY);
  assert.equal(bottomRight.targetScreenX, 20 - maxScrollX);
  assert.equal(bottomRight.targetScreenY, 20 - maxScrollY);
});

test("computeFrozenViewportOverflow locks existing scrollbars across classic and overlay scrollbars", () => {
  // Classic 17px Windows scrollbars: offset - client == 17 reveals active scrollbar axes
  assert.deepEqual(
    computeFrozenViewportOverflow(1000, 1000, 0, 1000, 800, 800, 0, 800, 17),
    { overflowX: "hidden", overflowY: "hidden" }
  );
  assert.deepEqual(
    computeFrozenViewportOverflow(1000, 983, 0, 983, 800, 800, 0, 1400, 17),
    { overflowX: "hidden", overflowY: "scroll" }
  );
  assert.deepEqual(
    computeFrozenViewportOverflow(1000, 1000, 0, 1500, 800, 783, 0, 783, 17),
    { overflowX: "scroll", overflowY: "hidden" }
  );
  assert.deepEqual(
    computeFrozenViewportOverflow(1000, 983, 0, 1500, 800, 783, 0, 1400, 17),
    { overflowX: "scroll", overflowY: "scroll" }
  );

  // Overlay scrollbars (thickness == 0): fall back to scrollSize > clientSize + 1
  assert.deepEqual(
    computeFrozenViewportOverflow(1000, 1000, 0, 1000, 800, 800, 0, 800, 0),
    { overflowX: "hidden", overflowY: "hidden" }
  );
  assert.deepEqual(
    computeFrozenViewportOverflow(1000, 1000, 0, 1000, 800, 800, 0, 1200, 0),
    { overflowX: "hidden", overflowY: "scroll" }
  );
  assert.deepEqual(
    computeFrozenViewportOverflow(1000, 1000, 0, 1400, 800, 800, 0, 1200, 0),
    { overflowX: "scroll", overflowY: "scroll" }
  );
});

test("nearly-fitting pages omit outer padding scrollbars and keep single-axis fit clean", () => {
  // Page 900x788 inside 1000x800 with 40px wrap padding: fits inside window cleanly without scrollbars.
  const nearFit = computeTargetZoomLayout(1000, 800, 40, 12, 900, 788, 0.5, 0.5, 500, 400, false);
  assert.equal(nearFit.targetFitsEntirely, true);
  assert.equal(nearFit.targetHasHScroll, false);
  assert.equal(nearFit.targetHasVScroll, false);
  assert.equal(nearFit.targetClientW, 1000);
  assert.equal(nearFit.targetClientH, 800);
  assert.equal(nearFit.targetScrollLeft, 0);
  assert.equal(nearFit.targetScrollTop, 0);
  assert.equal(nearFit.targetScreenX, 50);
  assert.equal(nearFit.targetScreenY, 6);

  // Page 970x1200 inside 1000x800 (40px padding, 12px scrollbar): overflows Y only, fits X even after 12px V scrollbar.
  const singleAxis = computeTargetZoomLayout(
    1000,
    800,
    40,
    12,
    970,
    1200,
    0.5,
    0.5,
    500,
    400,
    false
  );
  assert.equal(singleAxis.targetFitsEntirely, false);
  assert.equal(singleAxis.targetHasVScroll, true);
  assert.equal(singleAxis.targetHasHScroll, false);
  assert.equal(singleAxis.targetClientW, 988);
  assert.equal(singleAxis.targetClientH, 800);
  assert.equal(singleAxis.targetScrollLeft, 0);
  assert.equal(singleAxis.targetScreenX, (988 - 970) / 2);

  // Small sub-pixel/rounding excess (<= 2px) does not trigger scrollbars.
  assert.deepEqual(computeViewportFitAxes(1000, 800, 1001, 801, 12, false), {
    fitsEntirely: true,
    hasHScroll: false,
    hasVScroll: false,
    clientW: 1000,
    clientH: 800,
  });
});

test("resolveZoomReferenceBounds uses live bounds in Fit mode and locked bounds when Fit is off", () => {
  const live = { width: 920, height: 640 };
  const locked = { width: 1200, height: 800 };

  assert.deepEqual(resolveZoomReferenceBounds(true, live, locked), live);
  assert.deepEqual(resolveZoomReferenceBounds(false, live, locked), locked);
  assert.deepEqual(resolveZoomReferenceBounds(false, live, null), live);
});

test("computeResizeScrollTarget centers newly overflowing pages without a 20px padding jump", () => {
  const stageW = 700;
  const stageH = 900;
  const padding = 40;
  const pad = padding / 2;

  // Window shrinks vertically so vertical scrollbar appears (12px), while horizontal still fits.
  const prev = {
    clientW: 900,
    clientH: 920,
    scrollLeft: 0,
    scrollTop: 0,
    hasHScroll: false,
    hasVScroll: false,
  };
  const nextAxes = computeViewportFitAxes(900, 800, stageW, stageH, 12, false);
  assert.equal(nextAxes.hasVScroll, true);
  assert.equal(nextAxes.hasHScroll, false);

  const scrolled = computeResizeScrollTarget(prev, nextAxes, stageW, stageH, padding);
  assert.equal(scrolled.scrollLeft, 0);
  // Stage top on screen (`pad - scrollTop`) must equal `(clientH - stageH) / 2` = `(800 - 900) / 2 = -50`.
  assert.equal(pad - scrolled.scrollTop, (nextAxes.clientH - stageH) / 2);

  // Coupled scrollbar case: shrinking height triggers a V scrollbar (12px), pushing width 995 > 988.
  const coupledPrev = {
    clientW: 1000,
    clientH: 1250,
    scrollLeft: 0,
    scrollTop: 0,
    hasHScroll: false,
    hasVScroll: false,
  };
  const coupledAxes = computeViewportFitAxes(1000, 1000, 995, 1200, 12, false);
  assert.equal(coupledAxes.hasHScroll, true);
  assert.equal(coupledAxes.hasVScroll, true);
  const coupledScroll = computeResizeScrollTarget(coupledPrev, coupledAxes, 995, 1200, padding);
  assert.equal(pad - coupledScroll.scrollLeft, (coupledAxes.clientW - 995) / 2);
  assert.equal(pad - coupledScroll.scrollTop, (coupledAxes.clientH - 1200) / 2);
});

test("computeResizeScrollTarget keeps panned center steady, clamps edges, and resets on fit", () => {
  const stageW = 1600;
  const stageH = 2000;
  const padding = 40;
  const pad = padding / 2;

  // Start panned at an off-center point `(centerX, centerY) = (1100, 750)`.
  const prev = {
    clientW: 988,
    clientH: 788,
    scrollLeft: pad + 1100 - 988 / 2,
    scrollTop: pad + 750 - 788 / 2,
    hasHScroll: true,
    hasVScroll: true,
  };

  // Shrinking window keeps `(1100, 750)` at the center of the new viewport.
  const shrunkAxes = computeViewportFitAxes(800, 600, stageW, stageH, 12, false);
  const shrunkScroll = computeResizeScrollTarget(prev, shrunkAxes, stageW, stageH, padding);
  assert.equal(shrunkScroll.scrollLeft - pad + shrunkAxes.clientW / 2, 1100);
  assert.equal(shrunkScroll.scrollTop - pad + shrunkAxes.clientH / 2, 750);

  // Expanding to near-edge clamps cleanly within `[0, maxScroll]`.
  const nearTopLeftPrev = {
    clientW: 800,
    clientH: 600,
    scrollLeft: 10,
    scrollTop: 15,
    hasHScroll: true,
    hasVScroll: true,
  };
  const expandedAxes = computeViewportFitAxes(1200, 1000, stageW, stageH, 12, false);
  const expandedScroll = computeResizeScrollTarget(
    nearTopLeftPrev,
    expandedAxes,
    stageW,
    stageH,
    padding
  );
  assert.equal(expandedScroll.scrollLeft, 0);
  assert.equal(expandedScroll.scrollTop, 0);

  // Expanding past stage size removes scrollbars and resets scroll offsets to `0`.
  const fitsAxes = computeViewportFitAxes(1800, 2200, stageW, stageH, 12, false);
  assert.equal(fitsAxes.fitsEntirely, true);
  const fitsScroll = computeResizeScrollTarget(prev, fitsAxes, stageW, stageH, padding);
  assert.deepEqual(fitsScroll, { scrollLeft: 0, scrollTop: 0 });
});

test("computeResizeScrollTarget and ViewportScrollTracker avoid drift across repeated resizes", () => {
  const stageW = 900;
  const stageH = 1100;
  const padding = 40;
  const sb = 17;

  const classes = new Set(["is-fit-lock", "is-fit-x", "is-fit-y"]);
  let domScrollLeft = 0;
  let domScrollTop = 0;
  let outerW = 1000;
  let outerH = 1200;
  let currentAxes = computeViewportFitAxes(outerW, outerH, stageW, stageH, sb, false);

  const mockViewport = {
    classList: {
      contains: (name) => classes.has(name),
      toggle: (name, force) => {
        if (force) classes.add(name);
        else classes.delete(name);
        return force;
      },
    },
    get offsetWidth() {
      return outerW;
    },
    get offsetHeight() {
      return outerH;
    },
    get clientWidth() {
      return outerW - (currentAxes.hasVScroll ? sb : 0);
    },
    get clientHeight() {
      return outerH - (currentAxes.hasHScroll ? sb : 0);
    },
    get scrollWidth() {
      return currentAxes.hasHScroll ? stageW + padding : mockViewport.clientWidth;
    },
    get scrollHeight() {
      return currentAxes.hasVScroll ? stageH + padding : mockViewport.clientHeight;
    },
    get scrollLeft() {
      return domScrollLeft;
    },
    set scrollLeft(v) {
      // Emulate browser integer scroll truncation on fractional values.
      domScrollLeft = Math.trunc(Math.max(0, Math.min(v, mockViewport.scrollWidth - mockViewport.clientWidth)));
    },
    get scrollTop() {
      return domScrollTop;
    },
    set scrollTop(v) {
      domScrollTop = Math.trunc(Math.max(0, Math.min(v, mockViewport.scrollHeight - mockViewport.clientHeight)));
    },
  };

  const tracker = createViewportScrollTracker(() => mockViewport);
  tracker.applyAxesImmediate(currentAxes);

  // Repeatedly resize across the scrollbar threshold with odd pixel widths/heights.
  const sizes = [
    [951, 1051],
    [877, 999],
    [833, 921],
    [877, 999],
    [951, 1051],
    [1000, 1200],
    [811, 887],
  ];
  for (const [w, h] of sizes) {
    outerW = w;
    outerH = h;
    currentAxes = computeViewportFitAxes(outerW, outerH, stageW, stageH, sb, false);
    tracker.applyAxesForResize(currentAxes, stageW, stageH, padding);
    // Simulate async browser scroll event firing right after resize assignment.
    tracker.handleScrollEvent();
  }

  // After returning to overflowing `(811, 887)` from `(1000, 1200)`, center must stay exact within 1px DOM truncation.
  const finalLeftFromDom = domScrollLeft - padding / 2 + mockViewport.clientWidth / 2;
  const finalTopFromDom = domScrollTop - padding / 2 + mockViewport.clientHeight / 2;
  assert.ok(Math.abs(finalLeftFromDom - stageW / 2) <= 1, `unexpected X center drift: ${finalLeftFromDom}`);
  assert.ok(Math.abs(finalTopFromDom - stageH / 2) <= 1, `unexpected Y center drift: ${finalTopFromDom}`);

  // User scroll event updates the tracked center immediately.
  domScrollLeft += 60;
  domScrollTop += 40;
  tracker.handleScrollEvent();
  outerW = 791;
  outerH = 853;
  currentAxes = computeViewportFitAxes(outerW, outerH, stageW, stageH, sb, false);
  tracker.applyAxesForResize(currentAxes, stageW, stageH, padding);
  const shiftedCenterX = domScrollLeft - padding / 2 + mockViewport.clientWidth / 2;
  const shiftedCenterY = domScrollTop - padding / 2 + mockViewport.clientHeight / 2;
  assert.ok(Math.abs(shiftedCenterX - (stageW / 2 + 60)) <= 2);
  assert.ok(Math.abs(shiftedCenterY - (stageH / 2 + 40)) <= 2);
});

test("isPointInScrollbarTrack detects both classic gutters and overlay scrollbar hit strips", () => {
  // Classic 17px scrollbars: client box is shrunk by 17px inside rect.
  const classicBase = {
    rectLeft: 0,
    rectTop: 50,
    rectRight: 1000,
    rectBottom: 850,
    clientW: 983,
    clientH: 783,
    scrollW: 1400,
    scrollH: 1400,
    scrollbarThickness: 17,
    allowHScroll: true,
    allowVScroll: true,
  };
  assert.equal(isPointInScrollbarTrack({ ...classicBase, clientX: 982, clientY: 400 }), false);
  assert.equal(isPointInScrollbarTrack({ ...classicBase, clientX: 983, clientY: 400 }), true);
  assert.equal(isPointInScrollbarTrack({ ...classicBase, clientX: 500, clientY: 832 }), false);
  assert.equal(isPointInScrollbarTrack({ ...classicBase, clientX: 500, clientY: 833 }), true);

  // Overlay scrollbars (thickness == 0, clientW == rect.width): 16px edge strip active only on scrolling axes.
  const overlayBoth = {
    rectLeft: 0,
    rectTop: 50,
    rectRight: 1000,
    rectBottom: 850,
    clientW: 1000,
    clientH: 800,
    scrollW: 1400,
    scrollH: 1400,
    scrollbarThickness: 0,
    allowHScroll: true,
    allowVScroll: true,
  };
  assert.equal(
    isPointInScrollbarTrack({
      ...overlayBoth,
      clientX: 1000 - OVERLAY_SCROLLBAR_HIT_PX - 1,
      clientY: 400,
    }),
    false
  );
  assert.equal(
    isPointInScrollbarTrack({
      ...overlayBoth,
      clientX: 1000 - OVERLAY_SCROLLBAR_HIT_PX,
      clientY: 400,
    }),
    true
  );
  assert.equal(
    isPointInScrollbarTrack({
      ...overlayBoth,
      clientX: 500,
      clientY: 850 - OVERLAY_SCROLLBAR_HIT_PX - 1,
    }),
    false
  );
  assert.equal(
    isPointInScrollbarTrack({
      ...overlayBoth,
      clientX: 500,
      clientY: 850 - OVERLAY_SCROLLBAR_HIT_PX,
    }),
    true
  );

  // When an axis does not scroll or is fit-locked, edge clicks must not block pan/click.
  assert.equal(
    isPointInScrollbarTrack({
      ...overlayBoth,
      clientX: 995,
      clientY: 400,
      scrollH: 800,
      allowVScroll: false,
    }),
    false
  );
  assert.equal(
    isPointInScrollbarTrack({
      ...overlayBoth,
      clientX: 500,
      clientY: 845,
      allowHScroll: false,
    }),
    false
  );

  // Fractional HiDPI rounding (< 2px difference between clientW/H and rect width/height)
  // must not be mistaken for classic scrollbars when overlay scrollbars are active.
  const hidpiOverlay = {
    rectLeft: 0,
    rectTop: 32,
    rectRight: 1706.67,
    rectBottom: 1081.6,
    clientW: 1706,
    clientH: 1049,
    scrollW: 1706,
    scrollH: 12000,
    scrollbarThickness: 0,
    allowHScroll: false,
    allowVScroll: true,
  };
  assert.equal(
    isPointInScrollbarTrack({
      ...hidpiOverlay,
      clientX: 1706.67 - OVERLAY_SCROLLBAR_HIT_PX,
      clientY: 400,
    }),
    true
  );
  assert.equal(
    isPointInScrollbarTrack({
      ...hidpiOverlay,
      clientX: 1706.67 - OVERLAY_SCROLLBAR_HIT_PX - 1,
      clientY: 400,
    }),
    false
  );

  // Single-axis classic vertical scrollbar: right gutter hits, bottom edge does not.
  const classicVOnly = {
    rectLeft: 0,
    rectTop: 32,
    rectRight: 1000,
    rectBottom: 832,
    clientW: 983,
    clientH: 800,
    scrollW: 983,
    scrollH: 2000,
    scrollbarThickness: 17,
    allowHScroll: false,
    allowVScroll: true,
  };
  assert.equal(isPointInScrollbarTrack({ ...classicVOnly, clientX: 985, clientY: 400 }), true);
  assert.equal(isPointInScrollbarTrack({ ...classicVOnly, clientX: 500, clientY: 830 }), false);
});

