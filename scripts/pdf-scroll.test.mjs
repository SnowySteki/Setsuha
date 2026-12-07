import test from "node:test";
import assert from "node:assert/strict";
import { buildSpreadLayout, isLandscapePage } from "../src/spread.ts";
import {
  PDF_CONTINUOUS_FIT_SCROLL_RENDER_DELAY_MS,
  PDF_CONTINUOUS_MAX_ACTIVE_PATCHES,
  PDF_CONTINUOUS_MAX_IDLE_POOL_SLOTS,
  PDF_CONTINUOUS_OVERSCAN_ROWS,
  PDF_CONTINUOUS_ROW_GAP_PX,
  PDF_CONTINUOUS_ZOOM_SCROLL_RENDER_DELAY_MS,
  PDF_OVERLAY_SCROLLBAR_MIN_THUMB_PX,
  buildPdfContinuousLayout,
  computeContinuousMatchScrollTarget,
  computeContinuousScrollRenderDelayMs,
  computeContinuousScrollTopForPage,
  computeContinuousZoomAnchor,
  computeContinuousZoomMaxPagePixels,
  computeContinuousZoomStartProjection,
  computeContinuousZoomTarget,
  computeOverlayScrollbarMetrics,
  computeScrollOffsetFromOverlayThumb,
  findActiveContinuousRow,
  findVisibleContinuousRows,
  prioritizeContinuousRenderPages,
  projectContinuousGlZoomRows,
  selectContinuousZoomEvictionKey,
  shouldCancelSmoothScrollForExternalChange,
  shouldDrawContinuousWebGlOnScroll,
  shouldUseNativeMiddleClickAutoscroll,
} from "../src/pdf-scroll.ts";

const makeFitScaleKey = (mode, bounds, dpr) =>
  `fit:${mode}:${Math.round(bounds.width)}x${Math.round(bounds.height)}@${dpr.toFixed(2)}`;

const makeManualScaleKey = (cssScale, dpr) => `${cssScale.toFixed(4)}@${dpr.toFixed(2)}`;

test("buildPdfContinuousLayout honors cover-page, landscape pages, shared fit keys, and row centering", () => {
  const dims = [
    { width: 600, height: 800 }, // 0: cover portrait -> single
    { width: 600, height: 800 }, // 1: portrait paired with 2
    { width: 600, height: 800 }, // 2: portrait
    { width: 1200, height: 800 }, // 3: landscape -> solo row
    { width: 600, height: 800 }, // 4: portrait
  ];
  const spreadLayout = buildSpreadLayout(
    dims.length,
    true,
    (idx) => isLandscapePage(dims[idx].width, dims[idx].height),
    true
  );

  const singleFitBounds = { width: 1600, height: 1000 };
  const spreadFitBounds = { width: 792, height: 1000 };

  const layout = buildPdfContinuousLayout({
    spreadLayout,
    pageCount: dims.length,
    getPageDims: (idx) => dims[idx],
    singleFitBounds,
    spreadFitBounds,
    fitPage: true,
    manualZoom: 1.0,
    dpr: 2.0,
    rowGap: PDF_CONTINUOUS_ROW_GAP_PX,
    spreadGap: 16,
    makeFitScaleKey,
    makeManualScaleKey,
  });

  assert.equal(PDF_CONTINUOUS_ROW_GAP_PX, 16);
  assert.equal(PDF_CONTINUOUS_OVERSCAN_ROWS, 1);
  assert.equal(PDF_CONTINUOUS_MAX_IDLE_POOL_SLOTS, 8);
  assert.equal(PDF_CONTINUOUS_MAX_ACTIVE_PATCHES, 4);

  // Expect 4 rows: [0], [1, 2], [3], [4]
  assert.equal(layout.rows.length, 4);
  assert.deepEqual(
    layout.rows.map((r) => r.pages),
    [[0], [1, 2], [3], [4]]
  );
  assert.deepEqual(layout.pageToRowIndex, [0, 1, 1, 2, 3]);

  // Fit keys match Paged mode keys so cached textures reuse across modes.
  assert.equal(layout.rows[0].slots[0].fitKey, "fit:single:1600x1000@2.00");
  assert.equal(layout.rows[1].slots[0].fitKey, "fit:spread:792x1000@2.00");
  assert.equal(layout.rows[1].slots[1].fitKey, "fit:spread:792x1000@2.00");
  assert.equal(layout.rows[2].slots[0].fitKey, "fit:single:1600x1000@2.00");

  // Stage width equals widest row; narrower rows are centered inside stageWidth.
  const widest = Math.max(...layout.rows.map((r) => r.width));
  assert.equal(layout.stageWidth, widest);
  assert.equal(layout.rows[1].width, layout.rows[1].slots[0].cssWidth + 16 + layout.rows[1].slots[1].cssWidth);
  for (const row of layout.rows) {
    assert.equal(row.x, Math.round((layout.stageWidth - row.width) / 2));
  }
  assert.equal(layout.stageHeight, layout.rows[layout.rows.length - 1].bottom);
});

test("findVisibleContinuousRows binary search handles scrolled, centered short, and empty layouts", () => {
  const spreadLayout = buildSpreadLayout(10, false);
  const layout = buildPdfContinuousLayout({
    spreadLayout,
    pageCount: 10,
    getPageDims: () => ({ width: 500, height: 1000 }),
    singleFitBounds: { width: 500, height: 1000 },
    spreadFitBounds: { width: 500, height: 1000 },
    fitPage: false,
    manualZoom: 1.0,
    dpr: 1.0,
    rowGap: 16,
    spreadGap: 0,
    makeFitScaleKey,
    makeManualScaleKey,
  });

  // Row i sits at y = i * 1016, bottom = y + 1000. At stageY = -2050, clientH = 1200:
  // visTop = 2050, visBottom = 3250 -> rows 2 ([2032..3032]) and 3 ([3048..4048]) visible.
  const win = findVisibleContinuousRows(layout, -2050, 1200, 1);
  assert.equal(win.visibleStartRow, 2);
  assert.equal(win.visibleEndRow, 3);
  assert.equal(win.overscanStartRow, 1);
  assert.equal(win.overscanEndRow, 4);

  // At top with overscan clamped to 0.
  const topWin = findVisibleContinuousRows(layout, 24, 900, 1);
  assert.equal(topWin.visibleStartRow, 0);
  assert.equal(topWin.visibleEndRow, 0);
  assert.equal(topWin.overscanStartRow, 0);
  assert.equal(topWin.overscanEndRow, 1);

  // Empty document returns inverted empty window.
  const empty = buildPdfContinuousLayout({
    spreadLayout: { spreads: [] },
    pageCount: 0,
    getPageDims: () => ({ width: 500, height: 500 }),
    singleFitBounds: { width: 500, height: 500 },
    spreadFitBounds: { width: 500, height: 500 },
    fitPage: true,
    manualZoom: 1,
    dpr: 1,
    makeFitScaleKey,
    makeManualScaleKey,
  });
  assert.deepEqual(findVisibleContinuousRows(empty, 0, 1000, 1), {
    visibleStartRow: 0,
    visibleEndRow: -1,
    overscanStartRow: 0,
    overscanEndRow: -1,
  });
});

test("findActiveContinuousRow snaps extremes and chooses maximum overlap mid-scroll", () => {
  const spreadLayout = buildSpreadLayout(6, false);
  const layout = buildPdfContinuousLayout({
    spreadLayout,
    pageCount: 6,
    getPageDims: () => ({ width: 500, height: 1000 }),
    singleFitBounds: { width: 500, height: 1000 },
    spreadFitBounds: { width: 500, height: 1000 },
    fitPage: false,
    manualZoom: 1.0,
    dpr: 1.0,
    rowGap: 16,
    makeFitScaleKey,
    makeManualScaleKey,
  });

  // Scroll extremes snap to first / last row cleanly.
  assert.equal(findActiveContinuousRow(layout, 12, 1000, 1, 5000), 0);
  assert.equal(findActiveContinuousRow(layout, -4000, 1000, 4999, 5000), 5);

  // Mid-scroll where row 2 covers [2032..3032] and viewport is [2350..3350] (row 2: 682px, row 3: 302px).
  assert.equal(findActiveContinuousRow(layout, -2350, 1000, 2362, 5000), 2);
});

test("computeContinuousScrollTopForPage and computeContinuousMatchScrollTarget clamp cleanly", () => {
  const dims = [
    { width: 600, height: 800 },
    { width: 600, height: 800 },
    { width: 600, height: 800 },
    { width: 600, height: 800 },
  ];
  const spreadLayout = buildSpreadLayout(4, true, () => false, false);
  const layout = buildPdfContinuousLayout({
    spreadLayout,
    pageCount: 4,
    getPageDims: (i) => dims[i],
    singleFitBounds: { width: 600, height: 800 },
    spreadFitBounds: { width: 600, height: 800 },
    fitPage: false,
    manualZoom: 1.0,
    dpr: 1.0,
    rowGap: 16,
    spreadGap: 16,
    makeFitScaleKey,
    makeManualScaleKey,
  });

  // Page 2 and 3 share row 1 at y = 816.
  const scrollTopP3 = computeContinuousScrollTopForPage(layout, 3, 700, 24);
  assert.equal(scrollTopP3, 816);

  const matchTarget = computeContinuousMatchScrollTarget({
    layout,
    pageIndex: 3,
    rects: [{ x: 0.7, y: 0.5, width: 0.1, height: 0.05 }],
    clientWidth: 800,
    clientHeight: 700,
    viewportPadding: 24,
    currentScrollLeft: 0,
    currentScrollTop: 0,
  });
  assert.ok(matchTarget);
  assert.ok(matchTarget.scrollLeft > 0);
  assert.ok(matchTarget.scrollTop > 700);
});

test("computeContinuousZoomAnchor, computeContinuousZoomTarget, and projectContinuousGlZoomRows preserve anchor position", () => {
  const spreadLayout = buildSpreadLayout(6, true, () => false, false);
  const getPageDims = () => ({ width: 500, height: 700 });
  const startLayout = buildPdfContinuousLayout({
    spreadLayout,
    pageCount: 6,
    getPageDims,
    singleFitBounds: { width: 1000, height: 700 },
    spreadFitBounds: { width: 500, height: 700 },
    fitPage: false,
    manualZoom: 1.0,
    dpr: 1.0,
    rowGap: 16,
    spreadGap: 16,
    makeFitScaleKey,
    makeManualScaleKey,
  });
  const targetLayout = buildPdfContinuousLayout({
    spreadLayout,
    pageCount: 6,
    getPageDims,
    singleFitBounds: { width: 1000, height: 700 },
    spreadFitBounds: { width: 500, height: 700 },
    fitPage: false,
    manualZoom: 2.0,
    dpr: 1.0,
    rowGap: 16,
    spreadGap: 16,
    makeFitScaleKey,
    makeManualScaleKey,
  });

  // Cursor over page 3 (right slot of row 1: y = 716..1416, x = 516..1016) at norm (0.5, 0.5).
  const stageX = 100;
  const stageY = -500;
  const anchorVpX = stageX + 516 + 250;
  const anchorVpY = stageY + 716 + 350;
  const anchor = computeContinuousZoomAnchor(startLayout, stageX, stageY, anchorVpX, anchorVpY);
  assert.ok(anchor);
  assert.equal(anchor.rowIndex, 1);
  assert.equal(anchor.pageIndex, 3);
  assert.ok(Math.abs(anchor.normX - 0.5) < 1e-6);
  assert.ok(Math.abs(anchor.normY - 0.5) < 1e-6);

  const zoomTarget = computeContinuousZoomTarget({
    vpOuterW: 1200,
    vpOuterH: 900,
    viewportPadding: 24,
    scrollbarThickness: 8,
    targetLayout,
    anchor,
    anchorVpX,
    anchorVpY,
  });
  assert.equal(zoomTarget.targetHasHScroll, true);
  assert.equal(zoomTarget.targetHasVScroll, true);

  // Verify the anchored page point lands right back under (anchorVpX, anchorVpY).
  const targetSlot = targetLayout.rows[1].slots[1];
  const landedScreenX = zoomTarget.targetStageX + targetSlot.x + 0.5 * targetSlot.cssWidth;
  const landedScreenY = zoomTarget.targetStageY + targetSlot.y + 0.5 * targetSlot.cssHeight;
  assert.ok(Math.abs(landedScreenX - anchorVpX) < 1e-6);
  assert.ok(Math.abs(landedScreenY - anchorVpY) < 1e-6);

  const projected = projectContinuousGlZoomRows({
    layout: targetLayout,
    stageX: zoomTarget.targetStageX,
    stageY: zoomTarget.targetStageY,
    stageWidth: targetLayout.stageWidth,
    stageHeight: targetLayout.stageHeight,
    clientHeight: zoomTarget.targetClientH,
  });
  assert.ok(projected.length >= 1);
  assert.ok(projected.some((r) => r.row.rowIndex === 1));
});

test("prioritizeContinuousRenderPages orders center-out and prioritizes ahead overscan rows", () => {
  const spreadLayout = buildSpreadLayout(8, false);
  const layout = buildPdfContinuousLayout({
    spreadLayout,
    pageCount: 8,
    getPageDims: () => ({ width: 500, height: 500 }),
    singleFitBounds: { width: 500, height: 500 },
    spreadFitBounds: { width: 500, height: 500 },
    fitPage: true,
    manualZoom: 1.0,
    dpr: 1.0,
    makeFitScaleKey,
    makeManualScaleKey,
  });

  const downOrder = prioritizeContinuousRenderPages({
    layout,
    window: { visibleStartRow: 2, visibleEndRow: 4, overscanStartRow: 1, overscanEndRow: 5 },
    activeRowIndex: 3,
    scrollDirection: 1,
  });
  // Active row (3), next visible (4), prev visible (2), ahead overscan (5), trailing overscan (1).
  assert.deepEqual(downOrder, [3, 4, 2, 5, 1]);

  const upOrder = prioritizeContinuousRenderPages({
    layout,
    window: { visibleStartRow: 2, visibleEndRow: 4, overscanStartRow: 1, overscanEndRow: 5 },
    activeRowIndex: 3,
    scrollDirection: -1,
  });
  assert.deepEqual(upOrder, [3, 2, 4, 1, 5]);
});

test("shouldUseNativeMiddleClickAutoscroll and shouldCancelSmoothScrollForExternalChange match Continuous behavior", () => {
  assert.equal(
    shouldUseNativeMiddleClickAutoscroll({
      isContinuousMode: true,
      button: 1,
      isScrollbarHit: false,
    }),
    true
  );
  assert.equal(
    shouldUseNativeMiddleClickAutoscroll({
      isContinuousMode: false,
      button: 1,
      isScrollbarHit: false,
    }),
    false
  );
  assert.equal(
    shouldUseNativeMiddleClickAutoscroll({
      isContinuousMode: true,
      button: 0,
      isScrollbarHit: false,
    }),
    false
  );
  assert.equal(
    shouldUseNativeMiddleClickAutoscroll({
      isContinuousMode: true,
      button: 2,
      isScrollbarHit: false,
    }),
    false
  );
  assert.equal(
    shouldUseNativeMiddleClickAutoscroll({
      isContinuousMode: true,
      button: 1,
      isScrollbarHit: true,
    }),
    false
  );

  assert.equal(
    shouldCancelSmoothScrollForExternalChange({
      lastAppliedLeft: null,
      lastAppliedTop: 100,
      currentLeft: 0,
      currentTop: 500,
    }),
    false
  );
  assert.equal(
    shouldCancelSmoothScrollForExternalChange({
      lastAppliedLeft: 10,
      lastAppliedTop: 200,
      currentLeft: 11,
      currentTop: 202,
    }),
    false
  );
  assert.equal(
    shouldCancelSmoothScrollForExternalChange({
      lastAppliedLeft: 10,
      lastAppliedTop: 200,
      currentLeft: 10,
      currentTop: 245,
    }),
    true
  );
  assert.equal(
    shouldCancelSmoothScrollForExternalChange({
      lastAppliedLeft: 10,
      lastAppliedTop: 200,
      currentLeft: 25,
      currentTop: 200,
    }),
    true
  );
});

test("computeContinuousZoomStartProjection keeps anchored page stationary across mixed Fit-to-Manual transitions", () => {
  const dims = [
    { width: 600, height: 800 }, // cover portrait -> single Fit bounds
    { width: 600, height: 800 }, // paired portrait -> spread Fit bounds
    { width: 600, height: 800 },
    { width: 600, height: 800 },
    { width: 600, height: 800 },
    { width: 600, height: 800 },
    { width: 600, height: 800 },
  ];
  const spreadLayout = buildSpreadLayout(dims.length, true, () => false, true);
  const singleFitBounds = { width: 1800, height: 900 };
  const spreadFitBounds = { width: 892, height: 900 };

  const fitLayout = buildPdfContinuousLayout({
    spreadLayout,
    pageCount: dims.length,
    getPageDims: (i) => dims[i],
    singleFitBounds,
    spreadFitBounds,
    fitPage: true,
    manualZoom: 1.0,
    dpr: 1.0,
    rowGap: 16,
    spreadGap: 16,
    makeFitScaleKey,
    makeManualScaleKey,
  });
  const manualLayout = buildPdfContinuousLayout({
    spreadLayout,
    pageCount: dims.length,
    getPageDims: (i) => dims[i],
    singleFitBounds,
    spreadFitBounds,
    fitPage: false,
    manualZoom: 2.0,
    dpr: 1.0,
    rowGap: 16,
    spreadGap: 16,
    makeFitScaleKey,
    makeManualScaleKey,
  });

  // Anchor inside page 5 (row 3: bottom spread row) where stage aspect ratio differs between Fit and Manual.
  const targetRow = fitLayout.rows[3];
  const targetSlot = targetRow.slots[0];
  const stageX = 120;
  const stageY = -targetRow.y + 80;
  const anchorVpX = stageX + targetSlot.x + targetSlot.cssWidth * 0.4;
  const anchorVpY = stageY + targetSlot.y + targetSlot.cssHeight * 0.65;

  const anchor = computeContinuousZoomAnchor(fitLayout, stageX, stageY, anchorVpX, anchorVpY);
  assert.ok(anchor);
  assert.equal(anchor.rowIndex, 3);
  assert.equal(anchor.pageIndex, targetSlot.pageIndex);

  const proj = computeContinuousZoomStartProjection({
    prevLayout: fitLayout,
    targetLayout: manualLayout,
    anchor,
    anchorVpX,
    anchorVpY,
    currentStageW: fitLayout.stageWidth,
    currentStageH: fitLayout.stageHeight,
    currentStageX: stageX,
    currentStageY: stageY,
  });

  const projectedRows = projectContinuousGlZoomRows({
    layout: manualLayout,
    stageX: proj.startScreenX,
    stageY: proj.startScreenY,
    stageWidth: proj.startW,
    stageHeight: proj.startH,
    clientHeight: 1000,
  });
  const projectedRow = projectedRows.find((r) => r.row.rowIndex === 3);
  assert.ok(projectedRow, "anchored row must remain visible at Frame 0 of zoom glide");
  const projectedSlot = projectedRow.slots[0];

  assert.ok(Math.abs(projectedSlot.width - targetSlot.cssWidth) < 1e-6);
  assert.ok(Math.abs(projectedSlot.height - targetSlot.cssHeight) < 1e-6);
  assert.ok(Math.abs(projectedSlot.x - (stageX + targetSlot.x)) < 1e-6);
  assert.ok(Math.abs(projectedSlot.y - (stageY + targetSlot.y)) < 1e-6);
});

test("computeOverlayScrollbarMetrics and computeScrollOffsetFromOverlayThumb compute visible thumb geometry", () => {
  // Hidden when content fits inside viewport.
  const hidden = computeOverlayScrollbarMetrics({
    clientSize: 900,
    scrollSize: 900,
    scrollOffset: 0,
    trackLength: 896,
  });
  assert.equal(hidden.visible, false);
  assert.equal(hidden.thumbSize, 0);

  // Proportional thumb clamps to 32px minimum on an 84-page document.
  const tallDoc = computeOverlayScrollbarMetrics({
    clientSize: 1000,
    scrollSize: 90000,
    scrollOffset: 44500,
    trackLength: 996,
  });
  assert.equal(tallDoc.visible, true);
  assert.equal(tallDoc.thumbSize, PDF_OVERLAY_SCROLLBAR_MIN_THUMB_PX);
  assert.equal(tallDoc.maxScroll, 89000);
  assert.equal(tallDoc.trackTravel, 996 - 32);
  assert.ok(Math.abs(tallDoc.thumbOffset - tallDoc.trackTravel * 0.5) < 1e-6);

  // Round-trip thumb drag offsets back to top, midpoint, and bottom scroll positions.
  assert.equal(
    computeScrollOffsetFromOverlayThumb({
      thumbOffset: 0,
      trackTravel: tallDoc.trackTravel,
      maxScroll: tallDoc.maxScroll,
    }),
    0
  );
  assert.ok(
    Math.abs(
      computeScrollOffsetFromOverlayThumb({
        thumbOffset: tallDoc.thumbOffset,
        trackTravel: tallDoc.trackTravel,
        maxScroll: tallDoc.maxScroll,
      }) - 44500
    ) < 1e-6
  );
  assert.equal(
    computeScrollOffsetFromOverlayThumb({
      thumbOffset: tallDoc.trackTravel + 50,
      trackTravel: tallDoc.trackTravel,
      maxScroll: tallDoc.maxScroll,
    }),
    tallDoc.maxScroll
  );
});

test("computeContinuousZoomMaxPagePixels keeps all visible spread/single pages inside RAM-tier ceiling", () => {
  const tiers = [
    { name: "low", maxZoomCacheBytes: 128 * 1024 * 1024, baseSingle: 24_000_000, baseSpread: 16_000_000 },
    { name: "medium", maxZoomCacheBytes: 160 * 1024 * 1024, baseSingle: 36_000_000, baseSpread: 16_000_000 },
    { name: "high", maxZoomCacheBytes: 220 * 1024 * 1024, baseSingle: 36_000_000, baseSpread: 16_000_000 },
  ];

  for (const tier of tiers) {
    const spreadCap2 = computeContinuousZoomMaxPagePixels({
      baseMaxFullPixels: tier.baseSpread,
      maxZoomCacheBytes: tier.maxZoomCacheBytes,
      isSpread: true,
      visiblePageCount: 2,
    });
    const spreadCap4 = computeContinuousZoomMaxPagePixels({
      baseMaxFullPixels: tier.baseSpread,
      maxZoomCacheBytes: tier.maxZoomCacheBytes,
      isSpread: true,
      visiblePageCount: 4,
    });
    assert.equal(spreadCap2, spreadCap4, `${tier.name} spread cap must not flap between 2 and 4 visible pages`);
    assert.ok(4 * spreadCap4 * 4 <= tier.maxZoomCacheBytes, `${tier.name} 4 spread pages must fit maxZoomCacheBytes`);
    assert.ok(spreadCap4 <= tier.baseSpread && spreadCap4 >= 2_000_000);

    const spreadCap6 = computeContinuousZoomMaxPagePixels({
      baseMaxFullPixels: tier.baseSpread,
      maxZoomCacheBytes: tier.maxZoomCacheBytes,
      isSpread: true,
      visiblePageCount: 6,
    });
    assert.ok(spreadCap6 < spreadCap4, `${tier.name} 6 visible spread pages must tighten per-page cap`);
    assert.ok(6 * spreadCap6 * 4 <= tier.maxZoomCacheBytes);

    const singleCap = computeContinuousZoomMaxPagePixels({
      baseMaxFullPixels: tier.baseSingle,
      maxZoomCacheBytes: tier.maxZoomCacheBytes,
      isSpread: false,
      visiblePageCount: 2,
    });
    assert.ok(2 * singleCap * 4 <= tier.maxZoomCacheBytes);
    assert.ok(singleCap <= tier.baseSingle && singleCap >= 2_000_000);
  }
});

test("shouldDrawContinuousWebGlOnScroll skips redundant redraws when scroll position already painted", () => {
  assert.equal(
    shouldDrawContinuousWebGlOnScroll({
      immediateRender: false,
      glRenderDirty: false,
      scrollLeft: 120,
      scrollTop: 540,
      lastRenderedLeft: 120,
      lastRenderedTop: 540,
    }),
    false
  );
  assert.equal(
    shouldDrawContinuousWebGlOnScroll({
      immediateRender: true,
      glRenderDirty: false,
      scrollLeft: 120,
      scrollTop: 540,
      lastRenderedLeft: 120,
      lastRenderedTop: 540,
    }),
    true
  );
  assert.equal(
    shouldDrawContinuousWebGlOnScroll({
      immediateRender: false,
      glRenderDirty: true,
      scrollLeft: 120,
      scrollTop: 540,
      lastRenderedLeft: 120,
      lastRenderedTop: 540,
    }),
    true
  );
  assert.equal(
    shouldDrawContinuousWebGlOnScroll({
      immediateRender: false,
      glRenderDirty: false,
      scrollLeft: 120,
      scrollTop: 542,
      lastRenderedLeft: 120,
      lastRenderedTop: 540,
    }),
    true
  );
});

test("selectContinuousZoomEvictionKey evicts trailing behind pages first, honors direction, and protects visible pages", () => {
  const entries = [
    { key: "p9", pageIndex: 9 },
    { key: "p10", pageIndex: 10 },
    { key: "p12", pageIndex: 12 },
    { key: "p14", pageIndex: 14 },
    { key: "p6", pageIndex: 6 },
    { key: "p20", pageIndex: 20 },
  ];
  const protectedPages = new Set([10, 11]);

  // Scrolling down at page 10: behind-tail (dist > 2 behind: p6 and p9) ranks worst; p6 is farthest behind.
  assert.equal(
    selectContinuousZoomEvictionKey({
      entries,
      protectedPages,
      currentPageIndex: 10,
      scrollDirection: 1,
    }),
    "p6"
  );

  // Scrolling up at page 10: pages > 12 are behind-tail (p14, p20); p20 is farthest behind.
  assert.equal(
    selectContinuousZoomEvictionKey({
      entries,
      protectedPages,
      currentPageIndex: 10,
      scrollDirection: -1,
    }),
    "p20"
  );

  // When only protected entries exist, return undefined.
  assert.equal(
    selectContinuousZoomEvictionKey({
      entries: [{ key: "p10", pageIndex: 10 }],
      protectedPages,
      currentPageIndex: 10,
      scrollDirection: 1,
    }),
    undefined
  );

  assert.equal(computeContinuousScrollRenderDelayMs(true), PDF_CONTINUOUS_FIT_SCROLL_RENDER_DELAY_MS);
  assert.equal(computeContinuousScrollRenderDelayMs(false), PDF_CONTINUOUS_ZOOM_SCROLL_RENDER_DELAY_MS);
});
