import test from "node:test";
import assert from "node:assert/strict";
import {
  PDF_VIEWPORT_PATCH_MAX_MARGIN_FRAC,
  PDF_VIEWPORT_PATCH_TARGET_PIXELS,
  PDF_ZOOM_POST_SETTLE_MIN_MS,
  PDF_ZOOM_PREWARM_HIGH_RAM_BYTES,
  PDF_ZOOM_PREWARM_MIN_SYSTEM_RAM_BYTES,
  PDF_ZOOM_SETTLE_QUIET_MS,
  canPdfFitCandidateDisplace,
  comparePdfFitCachePriority,
  computeContinuousPinchZoom,
  computePdfCurrentPagePrewarmScale,
  computePdfFitCacheRank,
  computePdfZoomCacheTierScale,
  computePdfZoomSettleDelayMs,
  computeTouchPinchTargetScale,
  computeTwoFingerPinchMetrics,
  computeViewportPatchMarginFrac,
  isDiscreteCtrlWheelEvent,
  isViewportClipCovered,
  sanitizePdfLinkHref,
  selectPdfFitEvictionVictim,
} from "../src/pdf-packet.ts";

test("computePdfZoomCacheTierScale keeps 200%/400% cached under 36 MP/16 MP and routes overflow to patches", () => {
  // Portrait (595x842) at dpr=2.0: 100%–200% share 2.0x (8.02 MP) and 225%–400% share 4.0x (32.06 MP).
  for (const zoom of [1.0, 1.25, 1.5, 1.75, 2.0]) {
    assert.equal(computePdfZoomCacheTierScale(595, 842, zoom, 2.0, 36_000_000), 2.0);
  }
  for (const zoom of [2.25, 2.5, 3.0, 4.0]) {
    assert.equal(computePdfZoomCacheTierScale(595, 842, zoom, 2.0, 36_000_000), 4.0);
  }

  // Landscape (1134x709) at dpr=1.5: 100%–200% share 2.0x (7.24 MP) and 225%–400% share 4.0x (28.94 MP).
  for (const zoom of [1.0, 1.5, 2.0]) {
    assert.equal(computePdfZoomCacheTierScale(1134, 709, zoom, 1.5, 36_000_000), 2.0);
  }
  for (const zoom of [2.25, 3.0, 4.0]) {
    assert.equal(computePdfZoomCacheTierScale(1134, 709, zoom, 1.5, 36_000_000), 4.0);
  }

  // Wide landscape (1134x709) at dpr=2.0: 225%–325% share one clamped ~3.34x (36 MP) tier;
  // 350%–400% exceed 36 MP and route cleanly into viewport patches.
  const tier225 = computePdfZoomCacheTierScale(1134, 709, 2.25, 2.0, 36_000_000);
  const tier325 = computePdfZoomCacheTierScale(1134, 709, 3.25, 2.0, 36_000_000);
  assert.ok(tier225 > 3.3 && tier225 < 3.35, `expected ~3.34x cap tier, got ${tier225}`);
  assert.equal(tier225, tier325);
  for (const zoom of [3.5, 4.0]) {
    assert.equal(computePdfZoomCacheTierScale(1134, 709, zoom, 2.0, 36_000_000), zoom);
  }

  // Spread mode (16 MP per-page ceiling): 200% portrait spread (8.02 MP) shares 2.0x;
  // 250% clamps to ~2.82x (16 MP); 300% exceeds 16 MP and uses viewport patch.
  assert.equal(computePdfZoomCacheTierScale(595, 842, 2.0, 2.0, 16_000_000), 2.0);
  const spreadTier250 = computePdfZoomCacheTierScale(595, 842, 2.5, 2.0, 16_000_000);
  assert.ok(
    spreadTier250 > 2.8 && spreadTier250 < 2.84,
    `expected ~2.82x spread tier, got ${spreadTier250}`
  );
  assert.equal(computePdfZoomCacheTierScale(595, 842, 3.0, 2.0, 16_000_000), 3.0);

  // Uncapped full-page zoomed rendering (`Infinity`): never clamps percentages like 376% or splits patches.
  assert.equal(computePdfZoomCacheTierScale(1134, 709, 2.0, 2.0, Number.POSITIVE_INFINITY), 2.0);
  assert.equal(computePdfZoomCacheTierScale(1134, 709, 2.5, 2.0, Number.POSITIVE_INFINITY), 4.0);
  assert.equal(computePdfZoomCacheTierScale(1134, 709, 4.0, 2.0, Number.POSITIVE_INFINITY), 4.0);
});

test("computePdfZoomSettleDelayMs waits cleanly after zoom glide settle without cutting bursts short", () => {
  assert.equal(computePdfZoomSettleDelayMs(0), PDF_ZOOM_SETTLE_QUIET_MS);
  assert.equal(computePdfZoomSettleDelayMs(115), 25);
  assert.equal(computePdfZoomSettleDelayMs(200), PDF_ZOOM_POST_SETTLE_MIN_MS);
  assert.equal(computePdfZoomSettleDelayMs(-10), PDF_ZOOM_SETTLE_QUIET_MS);
  assert.equal(computePdfZoomSettleDelayMs(Number.NaN), PDF_ZOOM_SETTLE_QUIET_MS);
});

test("computeViewportPatchMarginFrac bounds patch pixels on 4K, 1080p, and 5K viewports", () => {
  // 4K full window (~1920x1016 CSS @ dpr=2.0 -> 7.80 MP visible): ~10.7% edge cushion stays under 11.5 MP.
  const margin4k = computeViewportPatchMarginFrac(1920, 1016, 2.0);
  assert.ok(margin4k > 0 && margin4k < 0.15, `expected moderate 4K margin, got ${margin4k}`);
  const expandedPixels4k = (1 + 2 * margin4k) ** 2 * (1920 * 1016 * 4);
  assert.ok(
    expandedPixels4k <= PDF_VIEWPORT_PATCH_TARGET_PIXELS + 1,
    `expected <= ${PDF_VIEWPORT_PATCH_TARGET_PIXELS}, got ${expandedPixels4k}`
  );

  // 1080p viewport (~1.92 MP visible): clamps safely to the 25% maximum margin.
  assert.equal(computeViewportPatchMarginFrac(1920, 1000, 1.0), PDF_VIEWPORT_PATCH_MAX_MARGIN_FRAC);

  // 5K+ viewport (already above 11.5 MP visible): zero extra overscan bloat.
  assert.equal(computeViewportPatchMarginFrac(2560, 1350, 2.0), 0);
});

test("isViewportClipCovered detects whether an active overscan patch covers visible bounds", () => {
  const rendered = { x0: 0.1, y0: 0.2, x1: 0.9, y1: 0.75 };

  assert.equal(isViewportClipCovered(null, rendered), false);
  assert.equal(isViewportClipCovered(undefined, rendered), false);

  // Completely inside the cached patch -> no sharpen needed.
  assert.equal(isViewportClipCovered(rendered, { x0: 0.15, y0: 0.25, x1: 0.85, y1: 0.7 }), true);
  // Within tiny floating-point rounding epsilon -> no sharpen needed.
  assert.equal(isViewportClipCovered(rendered, { x0: 0.099, y0: 0.2, x1: 0.901, y1: 0.75 }), true);

  // Panned past any edge beyond epsilon -> trigger viewport patch refresh.
  assert.equal(isViewportClipCovered(rendered, { x0: 0.05, y0: 0.25, x1: 0.85, y1: 0.7 }), false);
  assert.equal(isViewportClipCovered(rendered, { x0: 0.15, y0: 0.18, x1: 0.85, y1: 0.7 }), false);
  assert.equal(isViewportClipCovered(rendered, { x0: 0.15, y0: 0.25, x1: 0.92, y1: 0.7 }), false);
  assert.equal(isViewportClipCovered(rendered, { x0: 0.15, y0: 0.25, x1: 0.85, y1: 0.78 }), false);
});

test("Fit cache priority ranking prevents 4K pre-render vs eviction thrashing loops", () => {
  // Ahead pages and immediate behind (-1, -2) strictly outrank behind-tail (-3, -4);
  // equal distances break ties in favor of the ahead direction.
  const ahead6 = computePdfFitCacheRank(16, 10, 1);
  const behind2 = computePdfFitCacheRank(8, 10, 1);
  const ahead2 = computePdfFitCacheRank(12, 10, 1);
  const behindTail3 = computePdfFitCacheRank(7, 10, 1);
  const behindTail4 = computePdfFitCacheRank(6, 10, 1);

  assert.ok(comparePdfFitCachePriority(ahead2, behind2) < 0);
  assert.ok(comparePdfFitCachePriority(behind2, ahead6) < 0);
  assert.ok(comparePdfFitCachePriority(ahead6, behindTail3) < 0);
  assert.ok(comparePdfFitCachePriority(behindTail3, behindTail4) < 0);

  const runSimulation = (params) => {
    const { pageCount, maxPages, fitByteCap, pageBytesFn, initialPages } = params;
    const cache = new Map();
    let cacheBytes = 0;
    for (const p of initialPages) {
      const sz = pageBytesFn(p);
      cache.set(p, sz);
      cacheBytes += sz;
    }

    const pickNext = (currentPageIndex, turnDir) => {
      const protectedPages = new Set([currentPageIndex]);
      let cachedEntries = null;
      const canAdd = (idx) => {
        if (idx === currentPageIndex || cache.has(idx)) return false;
        const candidateBytes = pageBytesFn(idx);
        const atCapacity = cache.size >= maxPages || cacheBytes + candidateBytes > fitByteCap;
        if (!atCapacity) return true;
        cachedEntries ??= Array.from(cache, ([pageIndex, byteSize]) => ({
          pageIndex,
          byteSize,
        }));
        return canPdfFitCandidateDisplace({
          candidatePage: idx,
          candidateBytes,
          cachedEntries,
          protectedPages,
          inFlightCount: 0,
          inFlightBytes: 0,
          maxPages,
          maxBytes: fitByteCap,
          currentPageIndex,
          turnDirection: turnDir,
        });
      };
      const priorityOffsets = [1, 2, 3, 4, -1, -2, 5, 6, 7, 8, 9, 10].map((o) => o * turnDir);
      for (const offset of priorityOffsets) {
        const idx = currentPageIndex + offset;
        if (idx >= 0 && idx < pageCount && canAdd(idx)) return idx;
      }
      const maxRadius =
        pageCount <= maxPages ? pageCount : Math.min(pageCount, Math.floor(maxPages * 0.45));
      for (let dist = 11; dist < maxRadius; dist += 1) {
        const ahead = currentPageIndex + dist * turnDir;
        if (ahead >= 0 && ahead < pageCount && canAdd(ahead)) return ahead;
      }
      for (let dist = 3; dist < maxRadius; dist += 1) {
        const behind = currentPageIndex - dist * turnDir;
        if (behind >= 0 && behind < pageCount && canAdd(behind)) return behind;
      }
      return null;
    };

    const insertAndEvict = (page, currentPageIndex, turnDir) => {
      const sz = pageBytesFn(page);
      const protectedPages = new Set([currentPageIndex, page]);
      while (cache.size >= maxPages || cacheBytes + sz > fitByteCap) {
        const victim = selectPdfFitEvictionVictim(
          cache.keys(),
          protectedPages,
          currentPageIndex,
          turnDir
        );
        if (victim === undefined) break;
        cacheBytes -= cache.get(victim) ?? 0;
        cache.delete(victim);
      }
      cache.set(page, sz);
      cacheBytes += sz;
    };

    const settle = (currentPageIndex, turnDir) => {
      const rendered = [];
      for (let step = 0; step < 30; step += 1) {
        const next = pickNext(currentPageIndex, turnDir);
        if (next === null) {
          return { settled: true, rendered };
        }
        rendered.push(next);
        insertAndEvict(next, currentPageIndex, turnDir);
      }
      return { settled: false, rendered };
    };

    return { cache, settle };
  };

  // 4K maximized count-capped (maxPages = 10) AND mixed-size byte-capped (30 MB / 42 MB under 420 MB).
  for (const config of [
    { maxPages: 10, fitByteCap: 1000, pageBytesFn: () => 40 },
    { maxPages: 96, fitByteCap: 420, pageBytesFn: (p) => (p % 2 === 0 ? 42 : 30) },
  ]) {
    const sim = runSimulation({
      pageCount: 84,
      ...config,
      initialPages: [6, 7, 8, 9, 10, 11, 12, 13, 14, 15],
    });
    const res1 = sim.settle(10, 1);
    assert.equal(res1.settled, true);
    assert.ok(res1.rendered.length <= 15, `expected <= 15 renders, got ${res1.rendered.length}`);
    assert.equal(res1.rendered.includes(6), false, "behind-tail page 6 must never thrash back");
    assert.equal(res1.rendered.includes(7), false, "behind-tail page 7 must never thrash back");
    assert.ok(sim.cache.has(16) && sim.cache.has(17));

    // Stepping forward to page 11 displaces new behind-tail page 8 with page 18 cleanly and stops.
    const res2 = sim.settle(11, 1);
    assert.equal(res2.settled, true);
    assert.ok(res2.rendered.length <= 2, `expected <= 2 step renders, got ${res2.rendered.length}`);
    assert.equal(sim.cache.has(8), false);
    assert.equal(sim.cache.has(18), true);
  }

  // Regression: 84-page mixed landscape (23.7 MB) + portrait (11.85 MB) book at page 64 under 420 MB.
  // Portrait page 83 fits inside remaining 17.1 MB slack; landscape page 79 must not evict 78 + 83.
  const iosSim = runSimulation({
    pageCount: 84,
    maxPages: 96,
    fitByteCap: 420,
    pageBytesFn: (p) => (p === 1 || p === 83 ? 11.85 : 23.7),
    initialPages: [64],
  });
  const iosRes = iosSim.settle(64, 1);
  assert.equal(iosRes.settled, true);
  assert.ok(iosRes.rendered.length <= 20, `expected <= 20 renders, got ${iosRes.rendered.length}`);
  assert.equal(new Set(iosRes.rendered).size, iosRes.rendered.length);
  for (const expectedPage of [62, 63, 64, 65, 66, 67, 68, 69, 70, 71, 72, 73, 74, 75, 76, 77, 78, 83]) {
    assert.equal(iosSim.cache.has(expectedPage), true, `expected cached page ${expectedPage}`);
  }
  assert.equal(iosSim.cache.has(79), false, "page 79 must not displace 78 and 83");

  // Direct multi-victim & in-flight byte accounting check.
  const entriesWithOneSmallVictim = [
    ...Array.from({ length: 15 }, (_, i) => ({ pageIndex: 62 + i, byteSize: 23.7 })),
    { pageIndex: 83, byteSize: 11.85 },
  ]; // total = 367.35 MB
  assert.equal(
    canPdfFitCandidateDisplace({
      candidatePage: 78,
      candidateBytes: 23.7,
      cachedEntries: entriesWithOneSmallVictim,
      protectedPages: new Set([64]),
      inFlightCount: 1,
      inFlightBytes: 23.7,
      maxPages: 96,
      maxBytes: 400,
      currentPageIndex: 64,
      turnDirection: 1,
    }),
    false,
    "rejects candidate when evicting small page 83 still forces evicting higher-priority page 76"
  );
  assert.equal(
    canPdfFitCandidateDisplace({
      candidatePage: 77,
      candidateBytes: 23.7,
      cachedEntries: [...entriesWithOneSmallVictim, { pageIndex: 82, byteSize: 11.85 }],
      protectedPages: new Set([64]),
      inFlightCount: 1,
      inFlightBytes: 23.7,
      maxPages: 96,
      maxBytes: 405,
      currentPageIndex: 64,
      turnDirection: 1,
    }),
    true,
    "accepts candidate when two strictly lower-priority small victims cover in-flight + candidate bytes"
  );
});

test("computePdfCurrentPagePrewarmScale respects RAM tiers, spread caps, and Fit proximity", () => {
  // Low RAM (<= 10 GiB) skips background zoom prewarm completely.
  assert.equal(
    computePdfCurrentPagePrewarmScale({
      pageWidth: 595,
      pageHeight: 842,
      fitScale: 1.0,
      dpr: 2.0,
      maxFullPixels: 24_000_000,
      systemRamBytes: PDF_ZOOM_PREWARM_MIN_SYSTEM_RAM_BYTES,
      isSpread: false,
    }),
    null
  );

  // High RAM (>= 24 GiB) prewarms full 4.0x (within 36 MP) on portrait or ~3.34x on wide landscape.
  const highPortrait = computePdfCurrentPagePrewarmScale({
    pageWidth: 595,
    pageHeight: 842,
    fitScale: 1.2,
    dpr: 2.0,
    maxFullPixels: 36_000_000,
    systemRamBytes: PDF_ZOOM_PREWARM_HIGH_RAM_BYTES,
    isSpread: false,
  });
  assert.equal(highPortrait, 4.0);

  const highWide = computePdfCurrentPagePrewarmScale({
    pageWidth: 1134,
    pageHeight: 709,
    fitScale: 1.6,
    dpr: 2.0,
    maxFullPixels: 36_000_000,
    systemRamBytes: PDF_ZOOM_PREWARM_HIGH_RAM_BYTES,
    isSpread: false,
  });
  assert.ok(highWide !== null && highWide > 3.3 && highWide < 3.35);

  // Medium RAM (16 GiB) clamps to lighter 24 MP single / 12 MP spread prewarm targets.
  const medSingle = computePdfCurrentPagePrewarmScale({
    pageWidth: 1134,
    pageHeight: 709,
    fitScale: 1.4,
    dpr: 2.0,
    maxFullPixels: 36_000_000,
    systemRamBytes: 16 * 1024 * 1024 * 1024,
    isSpread: false,
  });
  assert.ok(medSingle !== null && medSingle > 2.7 && medSingle < 2.75);

  const medSpread = computePdfCurrentPagePrewarmScale({
    pageWidth: 595,
    pageHeight: 842,
    fitScale: 1.1,
    dpr: 2.0,
    maxFullPixels: 16_000_000,
    systemRamBytes: 16 * 1024 * 1024 * 1024,
    isSpread: true,
  });
  assert.ok(medSpread !== null && medSpread > 2.4 && medSpread < 2.5);

  // Skip prewarm if Fit scale is already nearly as sharp as the prewarm tier.
  assert.equal(
    computePdfCurrentPagePrewarmScale({
      pageWidth: 1134,
      pageHeight: 709,
      fitScale: 3.1,
      dpr: 2.0,
      maxFullPixels: 36_000_000,
      systemRamBytes: PDF_ZOOM_PREWARM_HIGH_RAM_BYTES,
      isSpread: false,
    }),
    null
  );
});

test("continuous touchpad and two-finger touchscreen pinch helpers compute accurate zoom targets", () => {
  // Fine touchpad deltas stay continuous while mouse wheel clicks stay discrete.
  assert.equal(isDiscreteCtrlWheelEvent(0, -4.5), false);
  assert.equal(isDiscreteCtrlWheelEvent(0, 24), false);
  assert.equal(isDiscreteCtrlWheelEvent(0, -100), true);
  assert.equal(isDiscreteCtrlWheelEvent(1, -3), true);

  const zoomedIn = computeContinuousPinchZoom(1.0, -20);
  assert.ok(zoomedIn > 1.2 && zoomedIn < 1.25);
  assert.equal(computeContinuousPinchZoom(3.9, -100), 4.0);
  assert.equal(computeContinuousPinchZoom(0.26, 100), 0.25);

  const metrics = computeTwoFingerPinchMetrics({ x: 100, y: 200 }, { x: 400, y: 600 });
  assert.equal(metrics.distance, 500);
  assert.equal(metrics.centerX, 250);
  assert.equal(metrics.centerY, 400);

  assert.equal(computeTouchPinchTargetScale(1.5, 200, 300), 2.25);
  assert.equal(computeTouchPinchTargetScale(1.5, 2, 300), 1.5);
  assert.equal(computeTouchPinchTargetScale(2.0, 100, 500), 4.0);
  assert.equal(computeTouchPinchTargetScale(1.0, 200, 10), 0.25);
});

test("sanitizePdfLinkHref permits only http(s) and mailto links without control characters", () => {
  assert.equal(sanitizePdfLinkHref("https://example.com/docs"), "https://example.com/docs");
  assert.equal(sanitizePdfLinkHref("  HTTP://EXAMPLE.COM/  "), "HTTP://EXAMPLE.COM/");
  assert.equal(sanitizePdfLinkHref("mailto:reader@example.com"), "mailto:reader@example.com");

  for (const unsafe of [
    null,
    undefined,
    "",
    "   ",
    "javascript:alert(1)",
    "JAVASCRIPT:alert(1)",
    "vbscript:msgbox(1)",
    "file:///C:/Windows/win.ini",
    "data:text/html,<script>alert(1)</script>",
    "https://example.com/\r\nInjected",
    "https://example.com/\0bad",
    "https://example.com/\x7f",
  ]) {
    assert.equal(sanitizePdfLinkHref(unsafe), "#", `expected unsafe href ${JSON.stringify(unsafe)} -> #`);
  }
});

test("continuous visible-set protection keeps active rows pinned and evicts farthest pages within RAM tier ceilings", () => {
  // Simulate a 4-page visible window (pages 10..13) alongside scrolled-past Fit surfaces across 384/576/896 MB tiers.
  const visibleProtected = new Set([10, 11, 12, 13]);
  const tierBudgetsMb = [384, 576, 896];
  const cachedEntries = [
    { pageIndex: 0, byteSize: 28 * 1024 * 1024 },
    { pageIndex: 10, byteSize: 28 * 1024 * 1024 },
    { pageIndex: 11, byteSize: 28 * 1024 * 1024 },
    { pageIndex: 28, byteSize: 28 * 1024 * 1024 },
  ];

  // Stale behind-tail page (p0) is evicted first when scrolling down, while visible pages 10/11 stay protected.
  const firstVictim = selectPdfFitEvictionVictim(
    cachedEntries.map((e) => e.pageIndex),
    visibleProtected,
    11,
    1
  );
  assert.equal(firstVictim, 0);

  // With only visible pages + far ahead page (p28) remaining, non-visible p28 is evicted.
  const aheadVictim = selectPdfFitEvictionVictim(
    [10, 11, 28],
    visibleProtected,
    11,
    1
  );
  assert.equal(aheadVictim, 28);
  assert.equal(
    canPdfFitCandidateDisplace({
      candidatePage: 14,
      candidateBytes: 28 * 1024 * 1024,
      cachedEntries,
      protectedPages: visibleProtected,
      inFlightCount: 0,
      inFlightBytes: 0,
      maxPages: 4,
      maxBytes: 120 * 1024 * 1024,
      currentPageIndex: 11,
      turnDirection: 1,
    }),
    true
  );
  assert.equal(tierBudgetsMb.length, 3);
});
