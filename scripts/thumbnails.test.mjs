import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  OVERVIEW_FALLBACK_ZOOM_SCALE,
  OVERVIEW_FLIGHT_DISSOLVE_MS,
  OVERVIEW_GAP_PX,
  OVERVIEW_GRID_MAX_ZOOM_SCALE,
  OVERVIEW_HIGHRES_READY_WAIT_MS,
  OVERVIEW_PADDING_X_PX,
  OVERVIEW_PADDING_Y_PX,
  OVERVIEW_PAGE_CORNER_RADIUS_PX,
  OVERVIEW_PAIRED_MAX_COLS,
  OVERVIEW_PAIRED_ROW_HEIGHT_PX,
  OVERVIEW_READER_OUTER_PADDING_PX,
  OVERVIEW_SELECT_SETTLE_WAIT_MS,
  OVERVIEW_SINGLE_MAX_COLS,
  OVERVIEW_SINGLE_ROW_HEIGHT_PX,
  OVERVIEW_ZOOM_IN_DURATION_MS,
  OVERVIEW_ZOOM_OUT_DURATION_MS,
  THUMB_BOTTOM_STRIDE_PX,
  THUMB_LEFT_STRIDE_PX,
  ThumbnailLruCache,
  ThumbnailRequestQueue,
  buildFixedEpubThumbnailItems,
  buildReflowEpubThumbnailItems,
  buildSpreadThumbnailItems,
  computeOverviewCardPosition,
  computeOverviewClipInsets,
  computeOverviewCornerRadii,
  computeOverviewFlightTransform,
  computeOverviewGridMetrics,
  computeOverviewScrollTopForItem,
  computeOverviewStageSize,
  computeOverviewTargetReaderRect,
  computeOverviewVirtualWindow,
  computeOverviewZoomOutTransform,
  computeThumbnailStageSize,
  computeThumbnailVirtualWindow,
  findActiveThumbnailItemIndex,
  formatOverviewClipPath,
  formatOverviewCountLabel,
  intersectOverviewRects,
  prioritizeThumbnailKeys,
  resolveOverviewKeyboardMove,
  resolveThumbnailDock,
  shouldUseWideOverviewCards,
  toLocalOverviewRect,
  toggleThumbnailDock,
} from "../src/thumbnails.ts";
import { buildSpreadLayout, resolveEffectiveTwoPage } from "../src/spread.ts";
import {
  PDF_OVERLAY_SCROLLBAR_MIN_THUMB_PX,
  computeOverlayScrollbarMetrics,
  computeScrollOffsetFromOverlayThumb,
} from "../src/pdf-scroll.ts";

test("resolveThumbnailDock switches between left (square/landscape) and bottom (portrait) and toggles manually", () => {
  assert.equal(resolveThumbnailDock("auto", 1280, 720), "left");
  assert.equal(resolveThumbnailDock("auto", 800, 1100), "bottom");
  assert.equal(resolveThumbnailDock("auto", 750, 750), "left");
  assert.equal(resolveThumbnailDock("bottom", 1920, 1080), "bottom");
  assert.equal(resolveThumbnailDock("left", 600, 1000), "left");

  assert.equal(toggleThumbnailDock("left"), "bottom");
  assert.equal(toggleThumbnailDock("bottom"), "left");
});

test("Auto navigator dock and Auto page view stay strictly coupled to window dimensions", () => {
  for (const [w, h, expectedTwoPage, expectedDock] of [
    [1280, 720, true, "left"],
    [800, 800, true, "left"],
    [801, 800, true, "left"],
    [799, 800, false, "bottom"],
    [600, 1000, false, "bottom"],
  ]) {
    const twoPage = resolveEffectiveTwoPage("auto", w, h);
    const dock = resolveThumbnailDock("auto", w, h);
    assert.equal(twoPage, expectedTwoPage, `twoPage for ${w}x${h}`);
    assert.equal(dock, expectedDock, `dock for ${w}x${h}`);
    assert.equal(twoPage, dock === "left", `strict coupling for ${w}x${h}`);
  }

  const here = dirname(fileURLToPath(import.meta.url));
  const thumbnailsTs = readFileSync(resolve(here, "../src/thumbnails.ts"), "utf8");
  assert.match(thumbnailsTs, /getWindowViewportSize/);
  assert.match(thumbnailsTs, /subscribeSpreadWindowSize/);
  assert.doesNotMatch(thumbnailsTs, /readingAreaEl\?\.clientWidth/);
  assert.match(thumbnailsTs, /let panelOpen = DEFAULT_THUMBNAIL_NAVIGATOR_OPEN/);
  assert.match(thumbnailsTs, /setThumbnailNavigatorOpenSetting\(panelOpen,\s*\{\s*persist:\s*true\s*\}\)/);
  assert.doesNotMatch(thumbnailsTs, /dockPreference.*persist|update\(\s*\{\s*dock/);
});

test("computeThumbnailVirtualWindow bounds rendered slice and overscan across left and bottom strips", () => {
  assert.deepEqual(
    computeThumbnailVirtualWindow({
      itemCount: 0,
      itemStride: THUMB_LEFT_STRIDE_PX,
      scrollOffset: 0,
      viewportSize: 600,
    }),
    {
      startIndex: 0,
      endIndex: -1,
      visibleStartIndex: 0,
      visibleEndIndex: -1,
      totalSize: 0,
    }
  );

  // 200 items in left dock (164px stride, 600px tall viewport -> ~4 visible + overscan).
  const leftWin = computeThumbnailVirtualWindow({
    itemCount: 200,
    itemStride: THUMB_LEFT_STRIDE_PX,
    scrollOffset: 1640, // starts at item 10
    viewportSize: 600,
    overscan: 3,
  });
  assert.equal(leftWin.visibleStartIndex, 10);
  assert.equal(leftWin.visibleEndIndex, 13);
  assert.equal(leftWin.startIndex, 7);
  assert.equal(leftWin.endIndex, 16);
  assert.equal(leftWin.totalSize, 200 * THUMB_LEFT_STRIDE_PX);

  // Bottom dock clamped past scroll end.
  const bottomEnd = computeThumbnailVirtualWindow({
    itemCount: 50,
    itemStride: THUMB_BOTTOM_STRIDE_PX,
    scrollOffset: 999_999,
    viewportSize: 500,
    overscan: 2,
  });
  assert.equal(bottomEnd.endIndex, 49);
  assert.ok(bottomEnd.startIndex >= 43 && bottomEnd.startIndex <= 46);
});

test("buildSpreadThumbnailItems respects two-page mode, separate cover, landscape pages, and RTL pairing", () => {
  // Page 0 cover, page 3 landscape standalone.
  const layout = buildSpreadLayout(6, true, (idx) => idx === 3, true);
  const ltrItems = buildSpreadThumbnailItems({
    layout,
    readingDirection: "ltr",
    getPageAspect: (idx) => (idx === 3 ? 1.45 : 0.7),
  });
  assert.deepEqual(
    ltrItems.map((item) => ({
      pages: item.pageIndices,
      visual: item.visualPageIndices,
      label: item.label,
      paired: item.isPaired,
    })),
    [
      { pages: [0], visual: [0], label: "1", paired: false },
      { pages: [1, 2], visual: [1, 2], label: "2–3", paired: true },
      { pages: [3], visual: [3], label: "4", paired: false },
      { pages: [4, 5], visual: [4, 5], label: "5–6", paired: true },
    ]
  );

  const rtlItems = buildSpreadThumbnailItems({
    layout,
    readingDirection: "rtl",
    getPageAspect: (idx) => (idx === 3 ? 1.45 : 0.7),
  });
  assert.deepEqual(rtlItems[1].visualPageIndices, [2, 1]);
  assert.deepEqual(rtlItems[3].visualPageIndices, [5, 4]);
  assert.equal(findActiveThumbnailItemIndex(rtlItems, [2]), 1);
  assert.equal(findActiveThumbnailItemIndex(rtlItems, [3]), 2);
});

test("buildFixedEpubThumbnailItems and buildReflowEpubThumbnailItems build strip metadata", () => {
  const fixed = buildFixedEpubThumbnailItems({
    spreads: [
      { right: 0, indices: [0] },
      { left: 2, right: 1, indices: [1, 2] },
    ],
    getSectionAspect: () => 0.75,
  });
  assert.equal(fixed.length, 2);
  assert.deepEqual(fixed[1].visualPageIndices, [2, 1]);
  assert.equal(fixed[1].isPaired, true);
  assert.equal(fixed[1].label, "2–3");

  const reflow = buildReflowEpubThumbnailItems({
    sectionIndices: [0, 2, 3],
    getSectionTitle: (idx) => (idx === 2 ? "Chapter 1" : undefined),
  });
  assert.deepEqual(
    reflow.map((r) => ({ sec: r.primaryPageIndex, label: r.label, title: r.cardTitle })),
    [
      { sec: 0, label: "1", title: "Section 1" },
      { sec: 2, label: "2", title: "Chapter 1" },
      { sec: 3, label: "3", title: "Section 3" },
    ]
  );
});

test("ThumbnailLruCache enforces byte and entry limits, protects pinned visible keys, and revokes on eviction", () => {
  const evicted = [];
  const cache = new ThumbnailLruCache({
    maxBytes: 100,
    maxEntries: 3,
    onEvict: (key, value) => evicted.push(`${key}:${value}`),
  });

  const pinned = new Set(["p:0"]);
  assert.equal(cache.set("p:0", "url0", 40, pinned), true);
  assert.equal(cache.set("p:1", "url1", 40, pinned), true);
  assert.equal(cache.bytes, 80);

  // Adding p:2 (40 bytes) exceeds 100-byte cap: p:0 is pinned so p:1 must be evicted first!
  assert.equal(cache.set("p:2", "url2", 40, pinned), true);
  assert.equal(cache.has("p:0"), true);
  assert.equal(cache.has("p:1"), false);
  assert.equal(cache.has("p:2"), true);
  assert.deepEqual(evicted, ["p:1:url1"]);

  // Entry-count cap (maxEntries = 3) evicts oldest unpinned when adding a 4th item.
  assert.equal(cache.set("p:3", "url3", 10, pinned), true);
  assert.equal(cache.set("p:4", "url4", 10, pinned), true);
  assert.equal(cache.size, 3);
  assert.equal(cache.has("p:0"), true);
  assert.equal(cache.has("p:2"), false);

  cache.clear();
  assert.equal(cache.size, 0);
  assert.equal(cache.bytes, 0);
  assert.ok(evicted.includes("p:0:url0"));
});

test("prioritizeThumbnailKeys orders center-visible before overscan and ThumbnailRequestQueue cancels stale docs", async () => {
  assert.deepEqual(
    prioritizeThumbnailKeys(["p:10", "p:11", "p:12", "p:13"], ["p:8", "p:9", "p:14"]),
    ["p:11", "p:12", "p:10", "p:13", "p:8", "p:9", "p:14"]
  );

  const resolvers = new Map();
  const completed = [];
  const discarded = [];
  let maxSeenActive = 0;

  const queue = new ThumbnailRequestQueue();
  queue.configure({
    sessionId: 1,
    docId: 10,
    maxConcurrency: 2,
    fetcher: (key) =>
      new Promise((resolve) => {
        maxSeenActive = Math.max(maxSeenActive, queue.activeCount);
        resolvers.set(key, resolve);
      }),
    onComplete: (key, val) => completed.push({ key, val }),
    onDiscard: (val) => discarded.push(val),
  });

  // Queue 4 items under concurrency 2 -> 2 start immediately, 2 wait in queue.
  queue.setQueue(["p:0", "p:1", "p:2", "p:3"]);
  assert.equal(queue.activeCount, 2);
  assert.equal(queue.pendingCount, 2);

  // Scrolling drops queued p:2 & p:3 in favor of p:20.
  queue.setQueue(["p:20"]);
  assert.equal(queue.pendingCount, 1);

  // Close/switch book before p:0 / p:1 resolve: stale completions must be discarded cleanly!
  queue.reset(2);
  resolvers.get("p:0")("stale-blob-0");
  resolvers.get("p:1")("stale-blob-1");
  await new Promise((r) => setTimeout(r, 0));

  assert.equal(maxSeenActive, 2);
  assert.equal(completed.length, 0);
  assert.deepEqual(discarded, ["stale-blob-0", "stale-blob-1"]);
});

test("Navigator uses updated Phosphor icons, labels, toolbar order, header layout, and [hidden] icon rule", () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const iconsTs = readFileSync(resolve(here, "../src/icons.ts"), "utf8");
  const html = readFileSync(resolve(here, "../index.html"), "utf8");
  const css = readFileSync(resolve(here, "../src/styles.css"), "utf8");
  const thumbnailsTs = readFileSync(resolve(here, "../src/thumbnails.ts"), "utf8");
  const contextMenuTs = readFileSync(resolve(here, "../src/context-menu.ts"), "utf8");

  assert.match(iconsTs, /cards-three-duotone\.svg\?raw/);
  assert.match(iconsTs, /sidebar-simple-duotone\.svg\?raw/);
  assert.match(iconsTs, /square-half-bottom-duotone\.svg\?raw/);

  for (const prefix of ["pdf", "epub", "cbz"]) {
    const homePos = html.indexOf(`id="${prefix}-home-btn"`);
    const navPos = html.indexOf(`id="${prefix}-thumbs-btn"`);
    const tocPos = html.indexOf(`id="${prefix}-toc-btn"`);
    assert.ok(homePos !== -1 && navPos !== -1 && tocPos !== -1, `expected ${prefix} buttons`);
    assert.ok(homePos < navPos && navPos < tocPos, `${prefix} Navigator button must be between Home and TOC`);
  }

  assert.doesNotMatch(html, /thumbnail-panel-title/);
  assert.doesNotMatch(html, /Thumbnails/);
  assert.match(html, /title="Navigator \(N\)"/);
  assert.match(html, /title="Move navigator to the bottom"/);
  assert.match(html, /title="Hide navigator \(N\)"/);
  assert.match(thumbnailsTs, /"Move navigator to the bottom"/);
  assert.match(thumbnailsTs, /"Move navigator to the left"/);
  assert.match(contextMenuTs, /id:\s*"reader-thumbnails"[\s\S]*?label:\s*"Navigator"/);

  assert.match(thumbnailsTs, /ensureActiveThumbnailVisible[\s\S]*?syncStripSpacerSize\(\);[\s\S]*?stripViewportEl\.scrollTop/);
  assert.match(css, /\.btn-icon\[hidden\]\s*\{\s*display:\s*none;\s*\}/);
  assert.match(
    css,
    /\.thumbnail-panel\.is-bottom\s+\.thumbnail-panel-header\s*\{[\s\S]*?flex-direction:\s*column-reverse;[\s\S]*?justify-content:\s*space-between;/
  );

  const thumbCss = css.slice(css.indexOf(".thumbnail-panel {"));
  for (const match of thumbCss.matchAll(/(\d+)px/g)) {
    const val = Number.parseInt(match[1], 10);
    if (val === 1) continue;
    assert.equal(val % 2, 0, `expected even px value in .thumbnail-panel CSS, got ${match[0]}`);
  }

  assert.match(css, /\.thumbnail-preview-stage\.is-paired\s+\.thumbnail-img\s*\{\s*object-fit:\s*contain;\s*\}/);
  assert.doesNotMatch(css, /\.thumbnail-preview-stage\.is-paired[\s\S]*object-fit:\s*cover/);
  assert.match(css, /\.thumbnail-panel\.is-left\s+\.thumbnail-strip-viewport\s*\{[\s\S]*?overflow-y:\s*scroll;/);
  assert.match(css, /\.thumbnail-panel\.is-bottom\s+\.thumbnail-strip-viewport\s*\{[\s\S]*?overflow-x:\s*scroll;/);
  assert.match(css, /\.thumbnail-strip-viewport::-webkit-scrollbar\s*\{/);
  assert.match(css, /\.thumbnail-panel\.is-left\s*\{[\s\S]*?margin-left:\s*-176px;[\s\S]*?200ms cubic-bezier\(0\.22,\s*1,\s*0\.36,\s*1\)/);
  assert.match(css, /\.thumbnail-panel\.is-left\.is-open\s*\{[\s\S]*?margin-left:\s*0;/);
  assert.match(css, /\.thumbnail-panel\.is-bottom\s*\{[\s\S]*?margin-bottom:\s*-132px;[\s\S]*?200ms cubic-bezier\(0\.22,\s*1,\s*0\.36,\s*1\)/);
  assert.match(css, /\.thumbnail-panel\.is-bottom\.is-open\s*\{[\s\S]*?margin-bottom:\s*0;/);
  assert.match(css, /\.thumbnail-panel\.is-left\s+\.thumbnail-strip-viewport::-webkit-scrollbar-track\s*\{[\s\S]*?border-left:\s*1px solid var\(--color-border\);[\s\S]*?border-right:\s*1px solid var\(--color-border\);/);
  assert.match(css, /\.thumbnail-panel\.is-bottom\s+\.thumbnail-strip-viewport::-webkit-scrollbar-track\s*\{[\s\S]*?border-top:\s*1px solid var\(--color-border\);/);
  assert.match(css, /\.thumbnail-strip-viewport::-webkit-scrollbar-thumb\s*\{[\s\S]*?border:\s*4px solid transparent;/);
});

test("computeThumbnailStageSize preserves aspect ratios across portrait, paired, and landscape pages without cropping", () => {
  // Portrait (1725x2475 ~= 0.697) fits inside left 138x124 -> height 124, width 86.
  assert.deepEqual(computeThumbnailStageSize(1725 / 2475, "left"), { width: 86, height: 124 });
  // Paired portrait spread (3450x2475 ~= 1.394) fits inside left 138x124 -> width 138, height 99.
  assert.deepEqual(computeThumbnailStageSize(3450 / 2475, "left"), { width: 138, height: 99 });
  // Landscape cover in bottom dock (96x74)
  assert.deepEqual(computeThumbnailStageSize(1.5, "bottom"), { width: 96, height: 64 });
});

test("computeOverviewGridMetrics computes responsive column counts, even card widths, and total height", () => {
  // Narrow 480px viewport -> fewer columns in both single and paired modes.
  const narrowSingle = computeOverviewGridMetrics({
    viewportWidth: 480,
    hasPairedSpreads: false,
    itemCount: 20,
  });
  const narrowPaired = computeOverviewGridMetrics({
    viewportWidth: 480,
    hasPairedSpreads: true,
    itemCount: 20,
  });
  assert.equal(narrowSingle.columnCount, 2);
  assert.equal(narrowPaired.columnCount, 1);
  assert.equal(narrowSingle.cardWidth % 2, 0);
  assert.equal(narrowPaired.cardWidth % 2, 0);
  assert.equal(narrowSingle.cardHeight, OVERVIEW_SINGLE_ROW_HEIGHT_PX);
  assert.equal(narrowPaired.cardHeight, OVERVIEW_PAIRED_ROW_HEIGHT_PX);

  // Default 1100px vs 1920px vs 4K 2560px viewports cap columns cleanly and scale wide cards.
  const defaultSingle = computeOverviewGridMetrics({
    viewportWidth: 1100,
    hasPairedSpreads: false,
    itemCount: 250,
  });
  const wideSingle = computeOverviewGridMetrics({
    viewportWidth: 2560,
    hasPairedSpreads: false,
    itemCount: 250,
  });
  const defaultPaired = computeOverviewGridMetrics({
    viewportWidth: 1100,
    hasPairedSpreads: true,
    itemCount: 126,
  });
  const fullHdPaired = computeOverviewGridMetrics({
    viewportWidth: 1920,
    hasPairedSpreads: true,
    itemCount: 126,
  });
  const widePaired = computeOverviewGridMetrics({
    viewportWidth: 2560,
    hasPairedSpreads: true,
    itemCount: 126,
  });
  assert.equal(defaultSingle.columnCount, 5);
  assert.equal(wideSingle.columnCount, OVERVIEW_SINGLE_MAX_COLS);
  assert.equal(wideSingle.columnCount, 10);
  assert.equal(wideSingle.cardWidth, 236);
  assert.equal(wideSingle.cardHeight, 300);
  assert.ok(wideSingle.cardHeight > OVERVIEW_SINGLE_ROW_HEIGHT_PX);
  assert.equal(defaultPaired.columnCount, 4);
  assert.equal(fullHdPaired.columnCount, 7);
  assert.equal(fullHdPaired.cardWidth % 2, 0);
  assert.equal(fullHdPaired.cardHeight % 2, 0);
  assert.equal(widePaired.columnCount, OVERVIEW_PAIRED_MAX_COLS);
  assert.equal(widePaired.columnCount, 7);
  assert.equal(widePaired.cardWidth, 344);
  assert.equal(widePaired.cardHeight, 268);
  assert.equal(defaultSingle.cardWidth % 2, 0);
  assert.equal(wideSingle.cardWidth % 2, 0);
  assert.equal(wideSingle.cardHeight % 2, 0);
  assert.equal(widePaired.cardWidth % 2, 0);
  assert.equal(widePaired.cardHeight % 2, 0);
  assert.equal(defaultSingle.rowCount, 50);
  assert.equal(
    defaultSingle.totalHeight,
    OVERVIEW_PADDING_Y_PX * 2 +
      50 * OVERVIEW_SINGLE_ROW_HEIGHT_PX +
      49 * OVERVIEW_GAP_PX
  );
  assert.ok(defaultSingle.gridStartX >= OVERVIEW_PADDING_X_PX);

  // Wide-card detection covers empty books, paired spreads, standalone landscape spreads, and portrait comics.
  assert.equal(shouldUseWideOverviewCards([]), false);
  assert.equal(
    shouldUseWideOverviewCards([
      { isPaired: false, aspectRatio: 0.7 },
      { isPaired: true, aspectRatio: 1.4 },
    ]),
    true
  );
  const landscapePdfItems = [
    { isPaired: false, aspectRatio: 0.7 },
    { isPaired: false, aspectRatio: 0.7 },
    ...Array.from({ length: 82 }, () => ({ isPaired: false, aspectRatio: 1.6 })),
  ];
  assert.equal(shouldUseWideOverviewCards(landscapePdfItems), true);
  const landscapePdfMetrics = computeOverviewGridMetrics({
    viewportWidth: 2560,
    hasPairedSpreads: shouldUseWideOverviewCards(landscapePdfItems),
    itemCount: landscapePdfItems.length,
  });
  assert.equal(landscapePdfMetrics.columnCount, 7);
  assert.equal(landscapePdfMetrics.cardWidth, 344);
  assert.equal(landscapePdfMetrics.cardHeight, 268);

  const singlePortraitComicItems = [
    ...Array.from({ length: 187 }, () => ({ isPaired: false, aspectRatio: 0.7 })),
    ...Array.from({ length: 10 }, () => ({ isPaired: false, aspectRatio: 1.4 })),
  ];
  assert.equal(shouldUseWideOverviewCards(singlePortraitComicItems), false);
  const singleComicMetrics = computeOverviewGridMetrics({
    viewportWidth: 2560,
    hasPairedSpreads: shouldUseWideOverviewCards(singlePortraitComicItems),
    itemCount: singlePortraitComicItems.length,
  });
  assert.equal(singleComicMetrics.columnCount, 10);
});

test("computeOverviewVirtualWindow bounds visible rows and overscan on 250+ page books", () => {
  const emptyMetrics = computeOverviewGridMetrics({
    viewportWidth: 1100,
    hasPairedSpreads: false,
    itemCount: 0,
  });
  assert.deepEqual(
    computeOverviewVirtualWindow({
      itemCount: 0,
      metrics: emptyMetrics,
      scrollTop: 0,
      viewportHeight: 680,
    }),
    {
      startRow: 0,
      endRow: -1,
      visibleStartRow: 0,
      visibleEndRow: -1,
      startIndex: 0,
      endIndex: -1,
      visibleStartIndex: 0,
      visibleEndIndex: -1,
      rowCount: 0,
      totalHeight: 0,
    }
  );

  // 253 pages in 5 columns -> 51 rows (rowStride = 232 + 16 = 248px).
  const metrics = computeOverviewGridMetrics({
    viewportWidth: 1100,
    hasPairedSpreads: false,
    itemCount: 253,
  });
  assert.equal(metrics.columnCount, 5);
  assert.equal(metrics.rowCount, 51);

  const midWin = computeOverviewVirtualWindow({
    itemCount: 253,
    metrics,
    scrollTop: OVERVIEW_PADDING_Y_PX + 10 * metrics.rowStride, // starts at row 10
    viewportHeight: 700, // spans rows 10, 11, 12
    overscanRows: 2,
  });
  assert.equal(midWin.visibleStartRow, 10);
  assert.equal(midWin.visibleEndRow, 12);
  assert.equal(midWin.startRow, 8);
  assert.equal(midWin.endRow, 14);
  assert.equal(midWin.visibleStartIndex, 50);
  assert.equal(midWin.visibleEndIndex, 64);
  assert.equal(midWin.startIndex, 40);
  assert.equal(midWin.endIndex, 74);

  // Clamped near bottom on partial final row (items 250..252).
  const endWin = computeOverviewVirtualWindow({
    itemCount: 253,
    metrics,
    scrollTop: 999_999,
    viewportHeight: 700,
    overscanRows: 1,
  });
  assert.equal(endWin.endRow, 50);
  assert.equal(endWin.endIndex, 252);
  assert.equal(endWin.visibleEndIndex, 252);

  // Card position (LTR and RTL), stage sizing, and center/nearest scroll alignment.
  const pos = computeOverviewCardPosition(7, metrics, "ltr");
  assert.equal(pos.row, 1);
  assert.equal(pos.col, 2);
  assert.equal(pos.x, metrics.gridStartX + 2 * metrics.colStride);
  assert.equal(pos.y, metrics.paddingY + metrics.rowStride);

  const rtlPos0 = computeOverviewCardPosition(0, metrics, "rtl");
  const rtlPos1 = computeOverviewCardPosition(1, metrics, "rtl");
  assert.equal(rtlPos0.row, 0);
  assert.equal(rtlPos0.col, metrics.columnCount - 1);
  assert.equal(rtlPos1.col, metrics.columnCount - 2);
  assert.ok(rtlPos0.x > rtlPos1.x);

  const stage = computeOverviewStageSize(0.7, metrics.cardWidth, metrics.cardHeight);
  assert.ok(stage.width > 0 && stage.height > 0);
  assert.ok(stage.width <= metrics.cardWidth - 20);
  assert.ok(stage.height <= metrics.cardHeight - 40);

  const centeredScroll = computeOverviewScrollTopForItem({
    itemIndex: 60, // row 12
    metrics,
    viewportHeight: 700,
    currentScrollTop: 0,
    align: "center",
  });
  assert.ok(centeredScroll > 2000 && centeredScroll < metrics.totalHeight - 700);
  assert.equal(
    computeOverviewScrollTopForItem({
      itemIndex: 60,
      metrics,
      viewportHeight: 700,
      currentScrollTop: centeredScroll,
      align: "nearest",
    }),
    centeredScroll
  );
});

test("resolveOverviewKeyboardMove handles Arrow, Home, End, and PageUp/PageDown grid navigation", () => {
  // 12 items in 5 columns -> rows: [0..4], [5..9], [10..11]
  assert.equal(
    resolveOverviewKeyboardMove({ key: "ArrowRight", currentIndex: 0, itemCount: 12, columnCount: 5 }),
    1
  );
  assert.equal(
    resolveOverviewKeyboardMove({ key: "ArrowLeft", currentIndex: 0, itemCount: 12, columnCount: 5 }),
    0
  );
  assert.equal(
    resolveOverviewKeyboardMove({ key: "ArrowUp", currentIndex: 2, itemCount: 12, columnCount: 5 }),
    2
  );
  assert.equal(
    resolveOverviewKeyboardMove({ key: "ArrowDown", currentIndex: 2, itemCount: 12, columnCount: 5 }),
    7
  );
  // Stepping down from column 4 on row 1 clamps to the last item (11) on partial last row.
  assert.equal(
    resolveOverviewKeyboardMove({ key: "ArrowDown", currentIndex: 9, itemCount: 12, columnCount: 5 }),
    11
  );
  // Stepping down on already-last row keeps position.
  assert.equal(
    resolveOverviewKeyboardMove({ key: "ArrowDown", currentIndex: 10, itemCount: 12, columnCount: 5 }),
    10
  );
  assert.equal(
    resolveOverviewKeyboardMove({ key: "Home", currentIndex: 8, itemCount: 12, columnCount: 5 }),
    0
  );
  assert.equal(
    resolveOverviewKeyboardMove({ key: "End", currentIndex: 3, itemCount: 12, columnCount: 5 }),
    11
  );
  assert.equal(
    resolveOverviewKeyboardMove({
      key: "PageDown",
      currentIndex: 1,
      itemCount: 30,
      columnCount: 5,
      visibleRows: 3,
    }),
    16
  );
  assert.equal(
    resolveOverviewKeyboardMove({
      key: "PageUp",
      currentIndex: 16,
      itemCount: 30,
      columnCount: 5,
      visibleRows: 3,
    }),
    1
  );
  assert.equal(
    resolveOverviewKeyboardMove({ key: "ArrowRight", currentIndex: 0, itemCount: 0, columnCount: 5 }),
    null
  );
  assert.equal(
    resolveOverviewKeyboardMove({ key: "x", currentIndex: 0, itemCount: 12, columnCount: 5 }),
    null
  );

  // RTL horizontal movement reverses Left/Right while keeping Up/Down vertical.
  assert.equal(
    resolveOverviewKeyboardMove({
      key: "ArrowLeft",
      currentIndex: 0,
      itemCount: 12,
      columnCount: 5,
      readingDirection: "rtl",
    }),
    1
  );
  assert.equal(
    resolveOverviewKeyboardMove({
      key: "ArrowRight",
      currentIndex: 1,
      itemCount: 12,
      columnCount: 5,
      readingDirection: "rtl",
    }),
    0
  );
  assert.equal(
    resolveOverviewKeyboardMove({
      key: "ArrowDown",
      currentIndex: 1,
      itemCount: 12,
      columnCount: 5,
      readingDirection: "rtl",
    }),
    6
  );
});

test("formatOverviewCountLabel and Overview UI wiring respect icons, shortcuts, and even-px CSS", () => {
  assert.equal(
    formatOverviewCountLabel({
      format: "pdf",
      itemCount: 84,
      totalPages: 84,
      hasPairedSpreads: false,
    }),
    "84 pages"
  );
  assert.equal(
    formatOverviewCountLabel({
      format: "cbz",
      itemCount: 100,
      totalPages: 197,
      hasPairedSpreads: true,
    }),
    "197 pages · 100 spreads"
  );
  assert.equal(
    formatOverviewCountLabel({
      format: "epub-reflow",
      itemCount: 24,
      totalPages: 24,
      hasPairedSpreads: false,
    }),
    "24 sections"
  );

  const here = dirname(fileURLToPath(import.meta.url));
  const iconsTs = readFileSync(resolve(here, "../src/icons.ts"), "utf8");
  const html = readFileSync(resolve(here, "../index.html"), "utf8");
  const readerUtilsTs = readFileSync(resolve(here, "../src/reader-utils.ts"), "utf8");
  const contextMenuTs = readFileSync(resolve(here, "../src/context-menu.ts"), "utf8");

  assert.match(iconsTs, /squares-four-duotone\.svg\?raw/);
  assert.match(readerUtilsTs, /is-thumb-overview-open/);
  assert.match(contextMenuTs, /id:\s*"reader-overview"[\s\S]*?label:\s*"Overview"[\s\S]*?shortcut:\s*"O"/);
  assert.match(contextMenuTs, /closest\("#thumbnail-overview"\)/);
  for (const prefix of ["pdf", "epub", "cbz"]) {
    const navPos = html.indexOf(`id="${prefix}-thumbs-btn"`);
    const overviewPos = html.indexOf(`id="${prefix}-overview-btn"`);
    const tocPos = html.indexOf(`id="${prefix}-toc-btn"`);
    assert.ok(navPos < overviewPos && overviewPos < tocPos, `${prefix} overview button order`);
  }
  assert.match(html, /<section[^>]*id="thumbnail-overview"[^>]*role="region"/);
  assert.doesNotMatch(html, /<section[^>]*id="thumbnail-overview"[^>]*aria-modal="true"/);
  assert.doesNotMatch(html, /thumbnail-overview-title/);
  assert.match(html, /title="Overview \(O\)"/);
  assert.match(html, /class="thumbnail-overview-body"/);
  assert.match(html, /id="thumbnail-overview-scrollbar"[^>]*class="[^"]*thumbnail-overview-scrollbar"/);
  assert.match(html, /id="thumbnail-overview-flight"/);

  const css = readFileSync(resolve(here, "../src/styles.css"), "utf8");
  assert.match(css, /\.thumbnail-overview\s*\{[\s\S]*?background:\s*transparent;/);
  assert.doesNotMatch(css, /\.thumbnail-overview\.is-open\s*\{[\s\S]*?backdrop-filter/);
  assert.match(css, /body\.is-thumb-overview-closing\s+\.pdf-viewer/);
  assert.match(css, /body\.is-thumb-overview-open:not\(\.is-thumb-overview-animating\)\s+\.pdf-viewer/);
  assert.match(css, /\.thumbnail-overview\.is-animating\s*\{/);
  assert.match(
    css,
    /\.thumbnail-overview-body\s*\{[\s\S]*?position:\s*relative;[\s\S]*?overflow:\s*hidden;/
  );
  assert.match(
    css,
    /\.thumbnail-overview-viewport\s*\{[\s\S]*?transform:\s*translate3d\(0,\s*0,\s*0\);[\s\S]*?contain:\s*layout style;[\s\S]*?scrollbar-width:\s*none;/
  );
  assert.match(
    css,
    /\.thumbnail-overview-viewport::-webkit-scrollbar\s*\{[\s\S]*?display:\s*none;[\s\S]*?width:\s*0;[\s\S]*?height:\s*0;/
  );
  assert.match(
    css,
    /\.thumbnail-overview\.is-animating\s+\.thumbnail-overview-scrollbar\s*\{[\s\S]*?opacity:\s*0;[\s\S]*?pointer-events:\s*none;/
  );
  assert.match(css, /\.thumbnail-strip-viewport::-webkit-scrollbar/);
  assert.match(css, /\.reader-main-frame\.is-overview-zooming\s*\{/);
  assert.match(css, /\.thumbnail-overview-card\.is-flight-source\s*\{[\s\S]*?background:\s*transparent !important;/);
  assert.match(css, /\.thumbnail-overview-card\.is-flight-source\s+\.thumbnail-preview-stage,\s*\.thumbnail-overview-card\.is-flight-source\s+\.thumbnail-card-label\s*\{/);
  assert.match(css, /@keyframes\s+thumbnail-fade-in\s*\{[\s\S]*?opacity:\s*0;[\s\S]*?opacity:\s*1;/);
  assert.match(css, /\.thumbnail-overview-card\s+\.is-thumb-fade-in\s*\{\s*animation:\s*thumbnail-fade-in\s+100ms\s+ease-out;/);
  assert.match(css, /\.thumbnail-overview-flight\s+\.is-thumb-fade-in\s*\{\s*animation:\s*none;/);
  assert.match(css, /@media\s*\(prefers-reduced-motion:\s*reduce\)[\s\S]*?\.thumbnail-overview-card\s+\.is-thumb-fade-in\s*\{\s*animation:\s*none;/);

  const thumbnailsTs = readFileSync(resolve(here, "../src/thumbnails.ts"), "utf8");
  assert.match(thumbnailsTs, /overviewSpacerEl\.style\.height\s*=[\s\S]*?overviewViewportEl\.scrollTop\s*=/);
  assert.match(thumbnailsTs, /overviewFlightEl\.hidden\s*=\s*true;[\s\S]*?clearOverviewAnimationInlineStyles\(overviewFlightEl\)/);
  assert.doesNotMatch(thumbnailsTs, /overviewViewportEl\.style\.willChange\s*=/);
  assert.doesNotMatch(thumbnailsTs, /willChange\s*=\s*"transform, opacity, clip-path"/);
  assert.doesNotMatch(thumbnailsTs, /readerClipAnim/);
  assert.match(thumbnailsTs, /card\.buttonEl\.style\.transform\s*=\s*`translate\(\$\{pos\.x\}px, \$\{pos\.y\}px\)`/);
  assert.match(thumbnailsTs, /overviewViewportEl\.animate\(\[\{ opacity: 0 \}, \{ opacity: 1 \}\],\s*\{\s*duration:\s*140/);
  assert.match(thumbnailsTs, /const shouldFadeIn\s*=\s*p\s*===\s*fadeInPageIndex;[\s\S]*?is-thumb-fade-in/);
  assert.match(thumbnailsTs, /if\s*\(overviewOpen && lastOverviewMetrics\)[\s\S]*?buildPreviewStageContent\([\s\S]*?modeKey,\s*pIdx\s*\)/);
  assert.match(thumbnailsTs, /if\s*\(overviewTransitionMode !== "idle"\)\s*\{\s*return true;\s*\}/);
  assert.match(thumbnailsTs, /renderVirtualizedOverview\(\{\s*overscanRows:\s*0,\s*skipQueue:\s*true\s*\}\)/);
  assert.doesNotMatch(thumbnailsTs, /flightCornerSteps/);
  assert.match(thumbnailsTs, /document\.body\?\.classList\.remove\("is-thumb-overview-animating"\);[\s\S]*?renderVirtualizedOverview\(\);[\s\S]*?overviewSettleRafId\s*=\s*requestAnimationFrame/);
  assert.match(thumbnailsTs, /function finalizeOverviewClose[\s\S]*?overviewEl\.hidden\s*=\s*true;[\s\S]*?cancelOverviewTransition\(\)/);
});

test("Overview decoupled overlay scrollbar computes visibility, clamped thumb size, and scroll round-trip", () => {
  // Short grid fitting inside 1376px 4K height hides the scrollbar completely.
  const hiddenMetrics = computeOverlayScrollbarMetrics({
    clientSize: 1376,
    scrollSize: 900,
    scrollOffset: 0,
    trackLength: 1372,
    minThumbSize: PDF_OVERLAY_SCROLLBAR_MIN_THUMB_PX,
  });
  assert.equal(hiddenMetrics.visible, false);
  assert.equal(hiddenMetrics.maxScroll, 0);

  // Tall 4K overview grid clamps thumb >= 32px and maps thumb drag offsets accurately.
  const tallMetrics = computeOverlayScrollbarMetrics({
    clientSize: 1376,
    scrollSize: 20_000,
    scrollOffset: 9_312,
    trackLength: 1372,
    minThumbSize: PDF_OVERLAY_SCROLLBAR_MIN_THUMB_PX,
  });
  assert.equal(tallMetrics.visible, true);
  assert.ok(tallMetrics.thumbSize >= PDF_OVERLAY_SCROLLBAR_MIN_THUMB_PX);
  assert.equal(tallMetrics.maxScroll, 20_000 - 1376);
  assert.ok(tallMetrics.thumbOffset > 0 && tallMetrics.thumbOffset < tallMetrics.trackTravel);

  const restoredScroll = computeScrollOffsetFromOverlayThumb({
    thumbOffset: tallMetrics.thumbOffset,
    trackTravel: tallMetrics.trackTravel,
    maxScroll: tallMetrics.maxScroll,
  });
  assert.ok(Math.abs(restoredScroll - 9_312) < 1);
  assert.equal(
    computeScrollOffsetFromOverlayThumb({
      thumbOffset: tallMetrics.trackTravel,
      trackTravel: tallMetrics.trackTravel,
      maxScroll: tallMetrics.maxScroll,
    }),
    tallMetrics.maxScroll
  );
});

test("Overview zoom-out and zoom-in geometry helpers compute exact lockstep camera transforms", () => {
  assert.equal(OVERVIEW_ZOOM_OUT_DURATION_MS, 300);
  assert.equal(OVERVIEW_ZOOM_IN_DURATION_MS, 300);
  assert.equal(OVERVIEW_FLIGHT_DISSOLVE_MS, 60);
  assert.equal(OVERVIEW_SELECT_SETTLE_WAIT_MS, 120);
  assert.equal(OVERVIEW_GRID_MAX_ZOOM_SCALE, 5);
  assert.equal(OVERVIEW_PAGE_CORNER_RADIUS_PX, 4);
  assert.equal(OVERVIEW_HIGHRES_READY_WAIT_MS, 240);
  assert.equal(OVERVIEW_FALLBACK_ZOOM_SCALE, 1.12);
  assert.equal(OVERVIEW_READER_OUTER_PADDING_PX, 8);

  // Partial intersection for zoomed-in pages and null when disjoint.
  assert.deepEqual(
    intersectOverviewRects(
      { left: -120, top: 20, width: 800, height: 1000 },
      { left: 0, top: 32, width: 1000, height: 600 }
    ),
    { left: 0, top: 32, width: 680, height: 600 }
  );
  assert.equal(
    intersectOverviewRects(
      { left: 0, top: 0, width: 100, height: 100 },
      { left: 100, top: 0, width: 100, height: 100 }
    ),
    null
  );
  assert.deepEqual(
    toLocalOverviewRect(
      { left: 120, top: 80, width: 300, height: 400 },
      { left: 20, top: 32, width: 1000, height: 700 }
    ),
    { left: 100, top: 48, width: 300, height: 400 }
  );

  // Target reader rect prediction for reflowable EPUB vs PDF/CBZ/FXL.
  const vpRect = { left: 0, top: 0, width: 1016, height: 716 };
  assert.deepEqual(
    computeOverviewTargetReaderRect({
      viewportRect: vpRect,
      format: "epub-reflow",
      aspectRatio: 0.72,
    }),
    { left: 8, top: 8, width: 1000, height: 700 }
  );

  const portraitPdfRect = computeOverviewTargetReaderRect({
    viewportRect: vpRect,
    format: "pdf",
    aspectRatio: 0.7,
  });
  assert.equal(portraitPdfRect.height, 700);
  assert.equal(portraitPdfRect.width, 490);
  assert.equal(portraitPdfRect.top, 8);
  assert.equal(portraitPdfRect.left, (1016 - 490) / 2);

  const wideSpreadRect = computeOverviewTargetReaderRect({
    viewportRect: { left: 0, top: 0, width: 616, height: 716 },
    format: "cbz",
    aspectRatio: 1.5,
  });
  assert.equal(wideSpreadRect.width, 600);
  assert.equal(wideSpreadRect.height, 400);
  assert.equal(wideSpreadRect.left, 8);
  assert.equal(wideSpreadRect.top, (716 - 400) / 2);

  // Lockstep zoom-out transform: gridStartScale === 1 / readerScale and opposite centers.
  const zoomOut = computeOverviewZoomOutTransform({
    readerRect: { left: 250, top: 50, width: 500, height: 700 },
    cardRect: { left: 60, top: 100, width: 140, height: 196 },
    containerRect: { left: 0, top: 0, width: 1000, height: 800 },
    viewportRect: { left: 0, top: 32, width: 1000, height: 768 },
  });
  assert.equal(zoomOut.readerOriginX, 500);
  assert.equal(zoomOut.readerOriginY, 400);
  assert.equal(zoomOut.readerTranslateX, 130 - 500);
  assert.equal(zoomOut.readerTranslateY, 198 - 400);
  assert.equal(zoomOut.gridStartTranslateX, 500 - 130);
  assert.equal(zoomOut.gridStartTranslateY, 400 - 198);
  const expectedGridScale = 500 / 140;
  assert.ok(Math.abs(zoomOut.gridStartScale - expectedGridScale) < 1e-6);
  assert.ok(Math.abs(zoomOut.readerScale - 1 / expectedGridScale) < 1e-6);
  assert.equal(zoomOut.gridOriginX, 130);
  assert.equal(zoomOut.gridOriginY, 198 - 32);

  // Clamping at OVERVIEW_GRID_MAX_ZOOM_SCALE preserves exact reciprocal readerScale.
  const clampedZoomOut = computeOverviewZoomOutTransform({
    readerRect: { left: 0, top: 0, width: 2000, height: 2000 },
    cardRect: { left: 100, top: 100, width: 100, height: 100 },
    containerRect: { left: 0, top: 0, width: 2000, height: 2000 },
    viewportRect: { left: 0, top: 32, width: 2000, height: 1968 },
  });
  assert.equal(clampedZoomOut.gridStartScale, OVERVIEW_GRID_MAX_ZOOM_SCALE);
  assert.equal(clampedZoomOut.readerScale, 1 / OVERVIEW_GRID_MAX_ZOOM_SCALE);

  // Flight transform uses center-to-center delta and exact edge-to-edge scale when aspects match.
  const exactFlight = computeOverviewFlightTransform({
    cardRect: { left: 60, top: 100, width: 140, height: 196 },
    targetRect: { left: 250, top: 50, width: 490, height: 686 },
    viewportRect: { left: 0, top: 32, width: 1000, height: 768 },
  });
  // card center (130, 198) -> target center (495, 393)
  assert.equal(exactFlight.translateX, 495 - 130);
  assert.equal(exactFlight.translateY, 393 - 198);
  assert.equal(exactFlight.gridEndTranslateX, 495 - 130);
  assert.equal(exactFlight.gridEndTranslateY, 393 - 198);
  assert.ok(Math.abs(exactFlight.scaleX - 3.5) < 1e-6);
  assert.ok(Math.abs(exactFlight.scaleY - 3.5) < 1e-6);
  assert.ok(Math.abs(exactFlight.gridEndScale - 3.5) < 1e-6);

  // Flight transform preserves card aspect centered inside mismatched sheet (e.g. reflowable EPUB).
  const mismatchedFlight = computeOverviewFlightTransform({
    cardRect: { left: 100, top: 120, width: 140, height: 196 },
    targetRect: { left: 8, top: 8, width: 1000, height: 700 },
    viewportRect: { left: 0, top: 32, width: 1016, height: 684 },
  });
  assert.equal(mismatchedFlight.scaleX, mismatchedFlight.scaleY);
  const expectedScale = 700 / 196;
  assert.ok(Math.abs(mismatchedFlight.scaleX - expectedScale) < 1e-6);
  // card center (170, 218) -> target center (508, 358)
  assert.equal(mismatchedFlight.translateX, 508 - 170);
  assert.equal(mismatchedFlight.translateY, 358 - 218);
  assert.equal(mismatchedFlight.gridEndScale, expectedScale);

  // Corner radius counter-scaling keeps 4px on-screen corners steady across Zoom Out, Zoom In, and flight.
  const zoomOutCorners = computeOverviewCornerRadii({
    startScale: 1,
    endScale: 0.25,
    startScreenRadiusPx: 4,
    endScreenRadiusPx: 4,
  });
  assert.equal(zoomOutCorners.length, 5);
  assert.equal(zoomOutCorners[0].radiusPx, 4);
  assert.equal(zoomOutCorners[4].radiusPx, 16);
  for (const step of zoomOutCorners) {
    const scaleAtOffset = 1 + (0.25 - 1) * step.offset;
    assert.ok(Math.abs(step.radiusPx * scaleAtOffset - 4) < 0.05);
  }

  const zoomedEdgeCorners = computeOverviewCornerRadii({
    startScale: 0.25,
    endScale: 1,
    startScreenRadiusPx: 4,
    endScreenRadiusPx: 0,
  });
  assert.equal(zoomedEdgeCorners[0].radiusPx, 16);
  assert.equal(zoomedEdgeCorners[4].radiusPx, 0);

  const flightCorners = computeOverviewCornerRadii({
    startScale: 1,
    endScale: 3.5,
    startScreenRadiusPx: 4,
    endScreenRadiusPx: 4,
  });
  assert.equal(flightCorners[0].radiusPx, 4);
  assert.ok(Math.abs(flightCorners[4].radiusPx * 3.5 - 4) < 0.05);

  // Clip-path insets detect centered fit pages vs full-bleed zoomed pages.
  const fitInsets = computeOverviewClipInsets(
    { left: 260, top: 8, width: 480, height: 684 },
    { left: 0, top: 0, width: 1000, height: 700 }
  );
  assert.deepEqual(fitInsets, {
    top: 8,
    right: 260,
    bottom: 8,
    left: 260,
    isEdgeToEdge: false,
  });
  assert.equal(
    formatOverviewClipPath(fitInsets, 16),
    "inset(8.00px 260.00px 8.00px 260.00px round 16.00px)"
  );

  const fullBleedInsets = computeOverviewClipInsets(
    { left: 0, top: 0, width: 1000, height: 700 },
    { left: 0, top: 0, width: 1000, height: 700 }
  );
  assert.equal(fullBleedInsets.isEdgeToEdge, true);
});

test("Overview mode hides open Thumbnail Navigator without reflowing and animates it cleanly", () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const stylesCss = readFileSync(resolve(here, "../src/styles.css"), "utf8");
  const thumbnailsTs = readFileSync(resolve(here, "../src/thumbnails.ts"), "utf8");

  assert.match(
    stylesCss,
    /body\.is-thumb-overview-open:not\(\.is-thumb-overview-animating\)\s+\.thumbnail-panel,\s*body\.is-thumb-overview-open:not\(\.is-thumb-overview-animating\)\s+\.thumbnail-panel\.is-open,\s*body\.is-thumb-overview-closing\s+\.thumbnail-panel,\s*body\.is-thumb-overview-closing\s+\.thumbnail-panel\.is-open\s*\{\s*visibility:\s*hidden;\s*pointer-events:\s*none;\s*transition:\s*none;\s*\}/
  );
  assert.match(thumbnailsTs, /function clearPanelFadeAnimation\(\): void/);
  assert.match(thumbnailsTs, /activePanelFadeAnim/);
  assert.match(
    thumbnailsTs,
    /panelEl\?\.setAttribute\("aria-hidden", String\(!panelOpen \|\| !activeSource \|\| overviewOpen\)\)/
  );
  assert.match(
    thumbnailsTs,
    /panelEl\.setAttribute\("aria-hidden", String\(!panelOpen \|\| !activeSource \|\| overviewOpen\)\)/
  );
});
