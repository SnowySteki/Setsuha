import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildFixedSpreads,
  canStepFixedSpread,
  compareFixedEvictionCandidates,
  computeDirectImageBoxPlacement,
  computeFixedFrameLayout,
  createSerializedFixedLoader,
  detectFixedLayoutThumbnailCrop,
  extractStylesheetHrefsFromMarkup,
  getFullBleedImageCornerSamples,
  getVisibleFixedSectionsForPosition,
  hasPairableFixedSpreads,
  isFixedIframeDocumentVisuallyBlank,
  isFixedLayoutHtmlVisuallyBlank,
  isOpaqueImageHeader,
  normalizeFixedPosition,
  parseSimpleImageFixedPage,
  resolveEpubReadingDirection,
  shouldPreloadExtendedFixedSpread,
  stepFixedSpreadPosition,
} from "../src/epub-fxl.ts";
import {
  isElementNode,
  isSafeLocalImageUrl,
  resolveTargetElement,
} from "../src/reader-utils.ts";

test("buildFixedSpreads handles single-page override, LTR, RTL, and explicit pageSpread hints", () => {
  const hints = [
    {}, // cover
    {},
    {},
    { pageSpread: "center" },
    { pageSpread: "center" },
    { pageSpread: "right" },
    { pageSpread: "left" },
  ];

  // Single-page override keeps every section centered on its own spread.
  const single = buildFixedSpreads(hints, { spreadMode: "none", dir: "ltr" });
  assert.equal(single.spreads.length, hints.length);
  assert.deepEqual(
    single.spreads.map((s) => s.center),
    [0, 1, 2, 3, 4, 5, 6]
  );

  // LTR spread layout centers solo cover, pairs [1, 2], honors consecutive centers,
  // and starts new spreads cleanly for explicit right/left pages.
  const ltr = buildFixedSpreads(hints, { spreadMode: "auto", dir: "ltr" });
  assert.deepEqual(ltr.spreads, [
    { center: 0, indices: [0] },
    { left: 1, right: 2, indices: [1, 2] },
    { center: 3, indices: [3] },
    { center: 4, indices: [4] },
    { right: 5, indices: [5] },
    { center: 6, indices: [6] },
  ]);
  assert.equal(ltr.sectionToSpread.get(0), 0);
  assert.equal(ltr.sectionSide.get(0), "center");
  assert.equal(ltr.sectionToSpread.get(2), 1);
  assert.equal(ltr.sectionSide.get(2), "right");

  // RTL layout centers solo cover and trailing solo final page cleanly.
  const rtl = buildFixedSpreads([{}, {}, {}, {}], { spreadMode: "auto", dir: "rtl" });
  assert.deepEqual(rtl.spreads, [
    { center: 0, indices: [0] },
    { left: 2, right: 1, indices: [1, 2] },
    { center: 3, indices: [3] },
  ]);

  // Intentional two-page cover spreads ([0, 1]) stay paired rather than forced solo center; trailing solo page still centers.
  const pairedCover = buildFixedSpreads(
    [{ pageSpread: "left" }, { pageSpread: "right" }, {}],
    { spreadMode: "auto", dir: "ltr" }
  );
  assert.deepEqual(pairedCover.spreads, [
    { left: 0, right: 1, indices: [0, 1] },
    { center: 2, indices: [2] },
  ]);
});

test("fixed spread stepping respects LTR, RTL, portrait half-spreads, and bounds", () => {
  const { spreads } = buildFixedSpreads([{}, {}, {}, {}], { spreadMode: "auto", dir: "ltr" });
  // Spreads: 0:{center:0}, 1:{left:1,right:2}, 2:{left:3}
  let pos = normalizeFixedPosition(spreads, { spreadIndex: 0, side: "right" }, false);
  assert.deepEqual(pos, { spreadIndex: 0, side: "center" });
  assert.equal(canStepFixedSpread(spreads, pos, -1, { rtl: false, portrait: false }), false);
  assert.equal(canStepFixedSpread(spreads, pos, 1, { rtl: false, portrait: false }), true);

  pos = stepFixedSpreadPosition(spreads, pos, 1, { rtl: false, portrait: false });
  assert.deepEqual(pos, { spreadIndex: 1, side: "left" });
  assert.deepEqual(
    getVisibleFixedSectionsForPosition(spreads, pos, { rtl: false, portrait: false }),
    [1, 2]
  );

  // In portrait mode, stepping within spread 1 moves left -> right -> next spread.
  assert.deepEqual(
    getVisibleFixedSectionsForPosition(spreads, pos, { rtl: false, portrait: true }),
    [1]
  );
  pos = stepFixedSpreadPosition(spreads, pos, 1, { rtl: false, portrait: true });
  assert.deepEqual(pos, { spreadIndex: 1, side: "right" });
  assert.deepEqual(
    getVisibleFixedSectionsForPosition(spreads, pos, { rtl: false, portrait: true }),
    [2]
  );
  pos = stepFixedSpreadPosition(spreads, pos, 1, { rtl: false, portrait: true });
  assert.deepEqual(pos, { spreadIndex: 2, side: "center" });
  assert.equal(canStepFixedSpread(spreads, pos, 1, { rtl: false, portrait: true }), false);

  // RTL portrait steps spread 1 from right -> left, and prev from left -> right.
  const rtlMap = buildFixedSpreads([{}, {}, {}, {}], { spreadMode: "auto", dir: "rtl" });
  let rtlPos = stepFixedSpreadPosition(
    rtlMap.spreads,
    { spreadIndex: 0, side: "left" },
    1,
    { rtl: true, portrait: true }
  );
  assert.deepEqual(rtlPos, { spreadIndex: 1, side: "right" });
  rtlPos = stepFixedSpreadPosition(rtlMap.spreads, rtlPos, 1, { rtl: true, portrait: true });
  assert.deepEqual(rtlPos, { spreadIndex: 1, side: "left" });
  assert.deepEqual(
    getVisibleFixedSectionsForPosition(rtlMap.spreads, rtlPos, { rtl: true, portrait: true }),
    [2]
  );
});

test("serialized fixed loader prevents concurrent foliate-js asset refcount races and shared CSS revocation", async () => {
  const tick = (ms = 2) => new Promise((resolve) => setTimeout(resolve, ms));

  // Faithful async model of foliate-js Loader (`epub.js` #cache / #refCount / #children):
  // unguarded concurrent loads overwrite `refCount` to 1, causing subsequent unloads to revoke live URLs.
  const cache = new Map();
  const refCount = new Map();
  const children = new Map();
  const revokedUrls = new Set();
  const activeExtractCounts = new Map();
  let concurrentOps = 0;
  let maxConcurrentOps = 0;
  let nextUrlId = 1;

  function createURL(href, parent) {
    const url = `blob:test/${href}#${nextUrlId++}`;
    cache.set(href, url);
    refCount.set(href, 1); // intentional foliate-js overwrite behavior
    if (parent) {
      const list = children.get(parent) ?? [];
      list.push(href);
      children.set(parent, list);
    }
    return url;
  }

  function ref(href, parent) {
    const list = children.get(parent) ?? [];
    if (!list.includes(href)) {
      refCount.set(href, (refCount.get(href) ?? 0) + 1);
      list.push(href);
      children.set(parent, list);
    }
    return cache.get(href);
  }

  function unref(href) {
    if (!refCount.has(href)) return;
    const count = refCount.get(href) - 1;
    if (count < 1) {
      const url = cache.get(href);
      if (url) revokedUrls.add(url);
      cache.delete(href);
      refCount.delete(href);
      const list = children.get(href);
      if (list) {
        while (list.length > 0) {
          unref(list.pop());
        }
      }
      children.delete(href);
    } else {
      refCount.set(href, count);
    }
  }

  async function loadAsset(href, parent) {
    if (cache.has(href)) {
      return ref(href, parent);
    }
    activeExtractCounts.set(href, (activeExtractCounts.get(href) ?? 0) + 1);
    await tick(3);
    return createURL(href, parent);
  }

  // 8 sections mimicking a fixed-layout EPUB with shared CSS and double-wide spreads:
  // Even pairs share left.css / right.css AND double-wide spread image `spread_K.png`.
  const sections = Array.from({ length: 8 }, (_, i) => {
    const href = `Section${i}.xhtml`;
    const css = i % 2 === 1 ? "left.css" : "right.css";
    const spreadImg = i === 0 ? "cover.png" : `spread_${Math.floor((i - 1) / 2)}.png`;
    return {
      href,
      css,
      spreadImg,
      async load() {
        concurrentOps += 1;
        maxConcurrentOps = Math.max(maxConcurrentOps, concurrentOps);
        try {
          if (cache.has(href)) {
            return ref(href, undefined);
          }
          await tick(2);
          await loadAsset(css, href);
          await loadAsset(spreadImg, href);
          return createURL(href, undefined);
        } finally {
          concurrentOps -= 1;
        }
      },
      unload() {
        concurrentOps += 1;
        maxConcurrentOps = Math.max(maxConcurrentOps, concurrentOps);
        try {
          unref(href);
        } finally {
          concurrentOps -= 1;
        }
      },
    };
  });

  const serialized = createSerializedFixedLoader(sections);
  let liveKeepSet = new Set([0, 1, 2]);

  // Burst overlapping loads across multiple spreads + unloadOutside calls (simulating rapid flipping).
  const burst = Promise.all([
    serialized.loadSection(1),
    serialized.loadSection(2),
    serialized.loadSection(3),
    serialized.loadSection(4),
    serialized.unloadOutside(() => liveKeepSet),
    serialized.loadSection(5),
    serialized.loadSection(6),
  ]);

  // Move target spread mid-burst to [5, 6] so liveKeepSet changes before unloadOutside executes.
  liveKeepSet = new Set([3, 4, 5, 6, 7]);
  await burst;
  await serialized.unloadOutside(() => liveKeepSet);

  assert.equal(maxConcurrentOps, 1, "original load/unload calls must never overlap");

  // Pages 5 and 6 share left.css, right.css, and spread_2.png — all must remain alive and unrevoked.
  for (const activePage of [5, 6]) {
    assert.equal(serialized.isLoaded(activePage), true);
    const s = sections[activePage];
    assert.ok(cache.get(s.href) && !revokedUrls.has(cache.get(s.href)));
    assert.ok(cache.get(s.css) && !revokedUrls.has(cache.get(s.css)), `${s.css} must stay live`);
    assert.ok(
      cache.get(s.spreadImg) && !revokedUrls.has(cache.get(s.spreadImg)),
      `${s.spreadImg} must stay live`
    );
  }

  // Pages [0, 1, 2] outside keepSet were cleanly unloaded and cover.png/spread_0.png freed.
  assert.equal(serialized.isLoaded(0), false);
  assert.equal(serialized.isLoaded(1), false);
  assert.equal(serialized.isLoaded(2), false);
  assert.equal(cache.has("cover.png"), false);
  assert.equal(cache.has("spread_0.png"), false);

  // Within [5, 6], `spread_2.png` was extracted ONCE and refcounted cleanly to 2.
  assert.equal(activeExtractCounts.get("spread_2.png"), 1);
  assert.equal(refCount.get("spread_2.png"), 2);

  // Reloading [5, 6] unloads those two pages without touching shared `left.css`/`right.css` used by 3/4/7.
  await serialized.unloadSections([5, 6]);
  assert.equal(serialized.isLoaded(5), false);
  assert.equal(serialized.isLoaded(6), false);
  assert.equal(cache.has("spread_2.png"), false);
  assert.ok(cache.has("left.css"));
  assert.ok(cache.has("right.css"));

  serialized.close();
});

test("landscape fixed-layout sections stay centered solo in LTR and RTL and update pairability", () => {
  // Mixed LTR book: [0(P cover), 1(P), 2(P), 3(L), 4(P), 5(P)]
  const mixedLtr = [
    {},
    {},
    {},
    { isLandscape: true, pageSpread: "left" }, // even explicit side hint yields to landscape center
    {},
    {},
  ];
  assert.equal(hasPairableFixedSpreads(mixedLtr, { spreadMode: "auto", dir: "ltr" }), true);
  assert.equal(hasPairableFixedSpreads(mixedLtr, { spreadMode: "none", dir: "ltr" }), false);

  const ltrBuilt = buildFixedSpreads(mixedLtr, { spreadMode: "auto", dir: "ltr" });
  assert.deepEqual(ltrBuilt.spreads, [
    { center: 0, indices: [0] },
    { left: 1, right: 2, indices: [1, 2] },
    { center: 3, indices: [3] },
    { left: 4, right: 5, indices: [4, 5] },
  ]);
  assert.equal(ltrBuilt.sectionSide.get(3), "center");

  // Mixed RTL book: [0(P cover), 1(L), 2(P), 3(P)] -> [0], [1], [2, 3]
  const mixedRtl = [{}, { isLandscape: true }, {}, {}];
  const rtlBuilt = buildFixedSpreads(mixedRtl, { spreadMode: "auto", dir: "rtl" });
  assert.deepEqual(rtlBuilt.spreads, [
    { center: 0, indices: [0] },
    { center: 1, indices: [1] },
    { left: 3, right: 2, indices: [2, 3] },
  ]);
  assert.equal(hasPairableFixedSpreads(mixedRtl, { spreadMode: "auto", dir: "rtl" }), true);

  // All-landscape fixed-layout book never pairs any pages.
  const allLandscape = [{ isLandscape: true }, { isLandscape: true }, { isLandscape: true }];
  assert.equal(hasPairableFixedSpreads(allLandscape, { spreadMode: "auto", dir: "ltr" }), false);
  const allLBuilt = buildFixedSpreads(allLandscape, { spreadMode: "auto", dir: "ltr" });
  assert.deepEqual(
    allLBuilt.spreads.map((s) => s.indices),
    [[0], [1], [2]]
  );
});

test("computeFixedFrameLayout snaps wrapper boxes to physical pixels and overscans iframe past 1px float rounding", () => {
  const frameWidth = 2362;
  const frameHeight = 2952;
  const dprs = [1, 1.25, 1.5, 1.75, 2];
  const awkwardHeights = [700, 997, 1033, 1350];

  for (const dpr of dprs) {
    for (const availH of awkwardHeights) {
      const scale = availH / frameHeight;
      const layout = computeFixedFrameLayout(frameWidth, frameHeight, scale, dpr);

      // Wrapper dimensions must fall on whole physical pixels for the current DPI.
      assert.ok(
        Math.abs(layout.boxWidth * dpr - Math.round(layout.boxWidth * dpr)) < 1e-9,
        `boxWidth not snapped at dpr=${dpr}, availH=${availH}: ${layout.boxWidth}`
      );
      assert.ok(
        Math.abs(layout.boxHeight * dpr - Math.round(layout.boxHeight * dpr)) < 1e-9,
        `boxHeight not snapped at dpr=${dpr}, availH=${availH}: ${layout.boxHeight}`
      );

      // Snapping down must never cause the wrapper to overflow its available container height/width.
      assert.ok(layout.boxWidth <= frameWidth * scale + 1e-9);
      assert.ok(layout.boxHeight <= frameHeight * scale + 1e-9);

      // Even after Chromium 32-bit float transform rounding, scaled content must still extend past the clipped box.
      const f32Scale = Math.fround(layout.coverScale);
      assert.ok(
        f32Scale * frameWidth > layout.boxWidth + 0.5 / dpr,
        `f32 scaled width too tight at dpr=${dpr}, availH=${availH}`
      );
      assert.ok(
        f32Scale * frameHeight > layout.boxHeight + 0.5 / dpr,
        `f32 scaled height too tight at dpr=${dpr}, availH=${availH}`
      );
    }
  }

  // Identical left/right page dimensions produce identical layout geometry for seamless spreads.
  const left = computeFixedFrameLayout(frameWidth, frameHeight, 997 / frameHeight, 1.25);
  const right = computeFixedFrameLayout(frameWidth, frameHeight, 997 / frameHeight, 1.25);
  assert.deepEqual(left, right);

  // Overlapping left frame by 1px for paired manga pages keeps both scaled width and height past physical bounds.
  const mangaW = 1725;
  const mangaH = 2475;
  for (const dpr of dprs) {
    for (const availH of awkwardHeights) {
      const scale = availH / mangaH;
      const layout = computeFixedFrameLayout(mangaW, mangaH, scale, dpr, 1);
      assert.equal(layout.renderWidth, layout.boxWidth + 1);
      const f32Scale = Math.fround(layout.coverScale);
      assert.ok(
        f32Scale * mangaW > layout.renderWidth + 0.5 / dpr,
        `overlapped f32 scaled width too tight at dpr=${dpr}, availH=${availH}`
      );
      assert.ok(
        f32Scale * mangaH > layout.boxHeight + 0.5 / dpr,
        `overlapped f32 scaled height too tight at dpr=${dpr}, availH=${availH}`
      );
    }
  }
});

test("getFullBleedImageCornerSamples maps left/right EPUB spread artwork and rejects inset or invalid images", () => {
  // Left-half spread (left.css): 4724x2952 image pinned at left: 0 in a 2362x2952 viewport.
  const leftSamples = getFullBleedImageCornerSamples(
    { left: 0, top: 0, right: 4724, bottom: 2952, width: 4724, height: 2952 },
    2362,
    2952,
    4724,
    2952
  );
  assert.deepEqual(leftSamples, [
    { x: 0, y: 0 },
    { x: 2361, y: 0 },
    { x: 0, y: 2951 },
    { x: 2361, y: 2951 },
  ]);

  // Right-half spread (right.css): 4724x2952 image pinned at right: 0 -> left: -2362 in a 2362x2952 viewport.
  const rightSamples = getFullBleedImageCornerSamples(
    { left: -2362, top: 0, right: 2362, bottom: 2952, width: 4724, height: 2952 },
    2362,
    2952,
    4724,
    2952
  );
  assert.deepEqual(rightSamples, [
    { x: 2362, y: 0 },
    { x: 4723, y: 0 },
    { x: 2362, y: 2951 },
    { x: 4723, y: 2951 },
  ]);

  // Centered non-full-bleed cover (e.g. 2731x2047 centered in 2362x2952) must return null so white paper shows behind it.
  const coverSamples = getFullBleedImageCornerSamples(
    { left: -184.5, top: 452.5, right: 2546.5, bottom: 2499.5, width: 2731, height: 2047 },
    2362,
    2952,
    2731,
    2047
  );
  assert.equal(coverSamples, null);

  // Zero/invalid dimensions safely return null.
  assert.equal(
    getFullBleedImageCornerSamples(
      { left: 0, top: 0, right: 2362, bottom: 2952, width: 0, height: 2952 },
      2362,
      2952,
      2362,
      2952
    ),
    null
  );
  assert.equal(
    getFullBleedImageCornerSamples(
      { left: 0, top: 0, right: 2362, bottom: 2952, width: 2362, height: 2952 },
      0,
      2952,
      2362,
      2952
    ),
    null
  );
});

test("serialized fixed loader close() drains in-flight loads before invoking cleanup so zero blob URLs leak", async () => {
  const runCase = async (mode) => {
    const createdUrls = new Map();
    const revokedUrls = new Set();
    let nextId = 1;

    const createBlobUrl = (key) => {
      const url = `blob:test/${key}#${nextId++}`;
      createdUrls.set(key, url);
      return url;
    };
    const destroyBook = () => {
      for (const [key, url] of Array.from(createdUrls.entries())) {
        revokedUrls.add(url);
        createdUrls.delete(key);
      }
    };

    let releaseLoad;
    let loadSettled = false;

    const sections = [
      {
        async load() {
          const assetUrl = createBlobUrl("asset.png");
          await new Promise((resolve) => {
            releaseLoad = resolve;
          });
          loadSettled = true;
          if (mode === "reject") {
            throw new Error("EPUB opening was cancelled.");
          }
          return createBlobUrl(`section0.xhtml?asset=${assetUrl}`);
        },
        unload() {
          for (const [k, url] of Array.from(createdUrls.entries())) {
            revokedUrls.add(url);
            createdUrls.delete(k);
          }
        },
      },
    ];

    const serialized = createSerializedFixedLoader(sections);
    const pendingLoad = serialized.loadSection(0);
    await new Promise((resolve) => setTimeout(resolve, 5));

    let drained = false;
    let drainedAfterSettle = false;
    const closePromise = serialized.close(() => {
      drained = true;
      drainedAfterSettle = loadSettled;
      destroyBook();
    });

    // close() must wait for the in-flight load to settle before invoking onDrained.
    assert.equal(drained, false);

    releaseLoad();
    const result = await pendingLoad;
    await closePromise;

    assert.equal(result, null);
    assert.equal(drained, true);
    assert.equal(drainedAfterSettle, true);
    assert.equal(createdUrls.size, 0, "every created blob URL must be revoked after drain + book.destroy()");
    assert.equal(revokedUrls.size, mode === "resolve" ? 2 : 1);
  };

  await runCase("resolve");
  await runCase("reject");
});

function makeTestPngHeader(colorType, extraChunks = []) {
  const bytes = [
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, // PNG signature
    0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52, // IHDR length + type
    0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, // 1x1
    0x08, colorType, 0x00, 0x00, 0x00, // bitDepth=8, colorType, compression/filter/interlace
    0x00, 0x00, 0x00, 0x00, // placeholder CRC
  ];
  for (const tag of extraChunks) {
    bytes.push(0x00, 0x00, 0x00, 0x00);
    for (let i = 0; i < 4; i += 1) bytes.push(tag.charCodeAt(i));
    bytes.push(0x00, 0x00, 0x00, 0x00); // CRC
  }
  return new Uint8Array(bytes);
}

test("isOpaqueImageHeader detects opaque JPEG/RGB PNGs and defers alpha-capable images", () => {
  assert.equal(isOpaqueImageHeader(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10])), true);
  assert.equal(isOpaqueImageHeader(makeTestPngHeader(2, ["IDAT", "IEND"])), true);
  assert.equal(isOpaqueImageHeader(makeTestPngHeader(0, ["IDAT", "IEND"])), true);
  assert.equal(isOpaqueImageHeader(makeTestPngHeader(6, ["IDAT", "IEND"])), null);
  assert.equal(isOpaqueImageHeader(makeTestPngHeader(2, ["tRNS", "IDAT", "IEND"])), null);
  assert.equal(isOpaqueImageHeader(new Uint8Array([0x01, 0x02, 0x03])), null);
});

test("extractStylesheetHrefsFromMarkup filters comments and non-stylesheet links", () => {
  const xhtml = `
    <html><head>
      <!-- <link rel="stylesheet" href="../Styles/ignored.css"/> -->
      <link rel="icon" href="../Images/icon.png"/>
      <link href="../Styles/left.css" type="text/css" rel="stylesheet"/>
      <link rel="alternate stylesheet" href="../Styles/alt.css"/>
    </head></html>
  `;
  assert.deepEqual(extractStylesheetHrefsFromMarkup(xhtml), [
    "../Styles/left.css",
    "../Styles/alt.css",
  ]);
});

test("parseSimpleImageFixedPage accepts image-only fixed spreads and rejects complex HTML", () => {
  const resolveMock = (rawHref) => {
    if (rawHref.startsWith("../")) {
      return `OEBPS/${rawHref.slice(3)}`;
    }
    return rawHref;
  };

  const leftCss = `
    @charset "UTF-8";
    html, body { margin: 0; padding: 0; font-size: 0; -webkit-user-select: none; }
    img { position: absolute; left: 0px; }
  `;
  const rightCss = `
    @charset "UTF-8";
    html, body { margin: 0; padding: 0; font-size: 0; -webkit-user-select: none; }
    img { position: absolute; right: 0px; }
  `;

  const iosLeftXhtml = `<?xml version="1.0" encoding="utf-8"?>
    <html xmlns="http://www.w3.org/1999/xhtml"><head>
      <meta name="viewport" content="width=2362, height=2952"/>
      <link href="../Styles/left.css" type="text/css" rel="stylesheet"/>
    </head><body><img src="../Images/image0003.png"/></body></html>`;

  assert.deepEqual(parseSimpleImageFixedPage(iosLeftXhtml, [leftCss], resolveMock), {
    width: 2362,
    height: 2952,
    imageHref: "OEBPS/Images/image0003.png",
    align: "left",
    sizing: "natural",
  });
  assert.deepEqual(parseSimpleImageFixedPage(iosLeftXhtml, [rightCss], resolveMock), {
    width: 2362,
    height: 2952,
    imageHref: "OEBPS/Images/image0003.png",
    align: "right",
    sizing: "natural",
  });

  // Sized fit/contain mode with explicit background color.
  const containCss = `
    html, body { margin: 0; padding: 0; background-color: #101010; }
    img { width: 100%; height: 100%; object-fit: contain; }
  `;
  assert.deepEqual(parseSimpleImageFixedPage(iosLeftXhtml, [containCss], resolveMock), {
    width: 2362,
    height: 2952,
    imageHref: "OEBPS/Images/image0003.png",
    align: "left",
    sizing: "contain",
    backgroundColor: "#101010",
  });

  // Reject styled covers, nav documents, SVGs, data URIs, and complex CSS selectors.
  const styledCover = `<html><head>
    <meta name="viewport" content="width=2362, height=2952"/>
    <style>img { transform: translate(-50%, -50%); }</style>
  </head><body><img src="../Images/image0001.png"/></body></html>`;
  assert.equal(parseSimpleImageFixedPage(styledCover, [], resolveMock), null);

  const navXhtml = `<html><head><link href="../Styles/left.css" rel="stylesheet"/></head>
    <body><nav><ol><li><a href="Section0001.xhtml">Start</a></li></ol></nav></body></html>`;
  assert.equal(parseSimpleImageFixedPage(navXhtml, [leftCss], resolveMock), null);

  const dataImgXhtml = `<html><head><meta name="viewport" content="width=1000, height=1400"/></head>
    <body><img src="data:image/png;base64,AAAA"/></body></html>`;
  assert.equal(parseSimpleImageFixedPage(dataImgXhtml, [], resolveMock), null);

  const unsupportedCss = `.frame > img { position: absolute; left: 0px; }`;
  assert.equal(parseSimpleImageFixedPage(iosLeftXhtml, [unsupportedCss], resolveMock), null);
});

test("computeDirectImageBoxPlacement aligns single and double-wide spread halves accurately", () => {
  // Single-page art matches frame bounds at leftPx=0.
  assert.deepEqual(
    computeDirectImageBoxPlacement(2362, 2952, 2362, 2952, 0.5, "right", "natural"),
    { leftPx: 0, widthPx: 1181, heightPx: 1476, objectFit: "" }
  );

  // Double-wide spread image pinned left (left.css / expanded.css).
  assert.deepEqual(
    computeDirectImageBoxPlacement(2362, 2952, 4724, 2952, 0.5, "left", "natural"),
    { leftPx: 0, widthPx: 2362, heightPx: 1476, objectFit: "" }
  );

  // Double-wide spread image pinned right (right.css / normal.css).
  assert.deepEqual(
    computeDirectImageBoxPlacement(2362, 2952, 4724, 2952, 0.5, "right", "natural"),
    { leftPx: -1181, widthPx: 2362, heightPx: 1476, objectFit: "" }
  );

  // Explicit fill/contain rules scale directly to the frame box.
  assert.deepEqual(
    computeDirectImageBoxPlacement(1725, 2475, 1725, 2475, 0.4, "left", "contain"),
    { leftPx: 0, widthPx: 690, heightPx: 990, objectFit: "contain" }
  );
});

test("tauri.conf.json CSP permits blob URLs for EPUB iframe stylesheets, fonts, images, and media", () => {
  const testDir = path.dirname(fileURLToPath(import.meta.url));
  const confPath = path.resolve(testDir, "../src-tauri/tauri.conf.json");
  const conf = JSON.parse(fs.readFileSync(confPath, "utf8"));
  const csp = String(conf?.app?.security?.csp ?? "");
  const directives = new Map(
    csp
      .split(";")
      .map((part) => part.trim())
      .filter(Boolean)
      .map((part) => {
        const [name, ...values] = part.split(/\s+/);
        return [name, new Set(values)];
      })
  );

  for (const directive of ["style-src", "font-src", "img-src", "media-src", "frame-src"]) {
    assert.ok(
      directives.get(directive)?.has("blob:"),
      `Expected ${directive} in tauri.conf.json CSP to allow blob: for foliate-js EPUB iframes`
    );
  }
});

test("fixed-layout EPUB honors OPF dir=rtl / page-progression-direction=rtl and has no manual EPUB toggle", () => {
  const dir = resolveEpubReadingDirection({ pageProgressionDirection: null, packageDir: "rtl" });
  assert.equal(dir, "rtl");

  const built = buildFixedSpreads([{}, {}, {}, {}, {}], { spreadMode: "auto", dir });
  assert.deepEqual(built.spreads, [
    { center: 0, indices: [0] },
    { left: 2, right: 1, indices: [1, 2] },
    { left: 4, right: 3, indices: [3, 4] },
  ]);

  const testDir = path.dirname(fileURLToPath(import.meta.url));
  const html = fs.readFileSync(path.resolve(testDir, "../index.html"), "utf8");
  assert.equal(html.includes('id="epub-dir-btn"'), false, "EPUB must not expose manual RTL override");
  assert.equal(html.includes("data-setting-epub-dir"), false, "Settings must not expose EPUB RTL override");
});

test("cross-realm EPUB links, SVG image URL checks, and FXL listener cleanup prevent iframe leaks", () => {
  // Cross-realm DOM nodes from sandboxed EPUB iframes fail `instanceof Element` in parent window,
  // so shared helpers must match `nodeType === 1` / `nodeType === 3` cleanly.
  const crossAnchor = {
    nodeType: 1,
    tagName: "A",
    draggable: true,
    closest(selector) {
      return selector.includes("a") ? this : null;
    },
  };
  const crossText = { nodeType: 3, parentElement: crossAnchor };
  assert.equal(isElementNode(crossAnchor), true);
  assert.equal(isElementNode(crossText), false);
  assert.equal(resolveTargetElement(crossAnchor)?.closest("a[href], a"), crossAnchor);
  assert.equal(resolveTargetElement(crossText)?.closest("a[href], a"), crossAnchor);

  // Restrict SVG <image> exports strictly to local blob: and data:image/ URLs.
  assert.equal(isSafeLocalImageUrl("blob:https://app/abc-123"), true);
  assert.equal(isSafeLocalImageUrl("  DATA:image/png;base64,iVBOR "), true);
  assert.equal(isSafeLocalImageUrl("https://evil.example/a.png"), false);
  assert.equal(isSafeLocalImageUrl("http://127.0.0.1/a.png"), false);
  assert.equal(isSafeLocalImageUrl("file:///C:/secret.png"), false);
  assert.equal(isSafeLocalImageUrl("javascript:alert(1)"), false);
  assert.equal(isSafeLocalImageUrl("data:text/html,<svg/>"), false);

  const testDir = path.dirname(fileURLToPath(import.meta.url));
  const epubTs = fs.readFileSync(path.resolve(testDir, "../src/epub.ts"), "utf8");
  assert.match(epubTs, /function disposeLocalEpub[\s\S]*?cleanupFixedSpreadElement\(el\)/);
  assert.doesNotMatch(epubTs, /anchor instanceof HTMLAnchorElement/);
  assert.doesNotMatch(epubTs, /target instanceof Element/);
  assert.match(epubTs, /reflowController\?\.getSectionIndexForDocument\(doc\)/);
});

test("isFixedLayoutHtmlVisuallyBlank detects font-size:0 nav.xhtml and hidden-only pages while preserving content pages", () => {
  const normalCss = `
    html, body { margin: 0; padding: 0; font-size: 0; -webkit-user-select: none; }
    img { position: absolute; right: 0px; }
  `;
  const navXhtml = `<?xml version="1.0" encoding="utf-8"?>
    <html xmlns="http://www.w3.org/1999/xhtml"><head>
      <title>ePub NAV</title>
      <link href="../Styles/normal.css" rel="stylesheet" type="text/css"/>
    </head><body>
      <nav id="toc"><h1>Table of Contents</h1><ol><li><a href="Section0001.xhtml">Start</a></li></ol></nav>
      <nav id="landmarks" hidden=""><h1>Landmarks</h1><ol><li><a href="#toc">TOC</a></li></ol></nav>
    </body></html>`;
  assert.deepEqual(isFixedLayoutHtmlVisuallyBlank(navXhtml, [normalCss]), {
    isBlank: true,
    background: undefined,
  });

  const hiddenOnlyHtml = `<html><body style="background: #f5f5f5;"><nav hidden=""><h1>Hidden Landmarks</h1></nav></body></html>`;
  assert.deepEqual(isFixedLayoutHtmlVisuallyBlank(hiddenOnlyHtml, []), {
    isBlank: true,
    background: "#f5f5f5",
  });

  const imgHtml = `<html><head><link href="../Styles/normal.css" rel="stylesheet"/></head><body><img src="../Images/p001.png"/></body></html>`;
  assert.deepEqual(isFixedLayoutHtmlVisuallyBlank(imgHtml, [normalCss]), {
    isBlank: false,
    background: undefined,
  });

  const visibleTextHtml = `<html><body><h1>Chapter 1</h1><p>Visible text</p></body></html>`;
  assert.deepEqual(isFixedLayoutHtmlVisuallyBlank(visibleTextHtml, []), {
    isBlank: false,
    background: undefined,
  });
});

test("detectFixedLayoutThumbnailCrop detects CSS 200%-width, negative-shift, SVG viewBox, and viewport crops", () => {
  const cropLeftCss = `
    #page { position: relative; width: 100%; height: 100%; overflow: hidden; }
    img { position: absolute; top: 0; width: 200%; height: 100%; object-fit: fill; }
    img { left: 0; }
  `;
  const cropRightCss = `
    #page { position: relative; width: 100%; height: 100%; overflow: hidden; }
    img { position: absolute; top: 0; width: 200%; height: 100%; object-fit: fill; }
    img { right: 0; }
  `;
  const coverContainCss = `
    #page { width: 100%; height: 100%; background: #000000; }
    img { display: block; width: 100%; height: 100%; object-fit: contain; }
  `;

  const makePage = (cssHref, imgAlt = "art") => `<?xml version="1.0" encoding="UTF-8"?>
    <html><head>
      <meta name="viewport" content="width=960, height=1357"/>
      <link rel="stylesheet" type="text/css" href="${cssHref}"/>
    </head><body>
      <div id="page"><img src="images/page_0001.jpg" alt="${imgAlt}"/></div>
    </body></html>`;

  assert.deepEqual(detectFixedLayoutThumbnailCrop(makePage("crop-left.css"), [cropLeftCss]), {
    crop: "left",
  });
  assert.deepEqual(detectFixedLayoutThumbnailCrop(makePage("crop-right.css"), [cropRightCss]), {
    crop: "right",
  });
  assert.deepEqual(detectFixedLayoutThumbnailCrop(makePage("cover-contain.css"), [coverContainCss]), {});

  // Negative margin / transform shift on 200% width image
  const negShiftCss = `#page img { width: 200%; height: 100%; transform: translateX(-50%); }`;
  assert.deepEqual(detectFixedLayoutThumbnailCrop(makePage("s.css"), [negShiftCss]), {
    crop: "right",
  });

  // SVG viewBox split
  const svgLeft = `<html><body><svg viewBox="0 0 960 1357"><image width="1920" height="1357" x="0" href="spread.jpg"/></svg></body></html>`;
  const svgRight = `<html><body><svg viewBox="0 0 960 1357"><image width="1920" height="1357" x="-960" href="spread.jpg"/></svg></body></html>`;
  assert.deepEqual(detectFixedLayoutThumbnailCrop(svgLeft, []), { crop: "left" });
  assert.deepEqual(detectFixedLayoutThumbnailCrop(svgRight, []), { crop: "right" });

  // Natural pixel-aligned <img> wrapped in <div> with viewport dims
  const natHtml = `<html><head><meta name="viewport" content="width=1725, height=2475"/></head><body><div><img src="p.png"/></div></body></html>`;
  const natCss = `img { position: absolute; right: 0px; }`;
  assert.deepEqual(detectFixedLayoutThumbnailCrop(natHtml, [natCss]), {
    crop: "right",
    viewportWidth: 1725,
    viewportHeight: 2475,
  });
});

test("compareFixedEvictionCandidates and shouldPreloadExtendedFixedSpread protect neighbors and bound giant decodes", () => {
  const candidates = [
    { id: "+1", outside: 0, dist: 1, behind: 0, seq: 10 },
    { id: "-1", outside: 0, dist: 1, behind: 1, seq: 9 },
    { id: "+2", outside: 0, dist: 2, behind: 0, seq: 11 },
    { id: "+3", outside: 0, dist: 3, behind: 0, seq: 12 },
    { id: "far-behind", outside: 1, dist: 2, behind: 1, seq: 20 },
  ];
  candidates.sort(compareFixedEvictionCandidates);
  assert.deepEqual(
    candidates.map((c) => c.id),
    ["far-behind", "+3", "+2", "-1", "+1"]
  );

  // At 256 MB FXL cap with active (68 MB) + (+1) (68 MB) + (-1) (68 MB) = 204 MB loaded,
  // skipping +2 (68 MB -> 272 MB > 256 MB) avoids evicting -1 or churning the cache.
  assert.equal(
    shouldPreloadExtendedFixedSpread({
      totalLoadedBytes: 204 * 1024 * 1024,
      estimatedSpreadBytes: 68 * 1024 * 1024,
      maxBudgetBytes: 256 * 1024 * 1024,
    }),
    false
  );

  // Smaller artbook spreads (e.g. 12 MB each) still allow +2/+3 extended runway preloading.
  assert.equal(
    shouldPreloadExtendedFixedSpread({
      totalLoadedBytes: 36 * 1024 * 1024,
      estimatedSpreadBytes: 12 * 1024 * 1024,
      maxBudgetBytes: 256 * 1024 * 1024,
    }),
    true
  );

  assert.equal(
    shouldPreloadExtendedFixedSpread({
      totalLoadedBytes: 0,
      estimatedSpreadBytes: 12 * 1024 * 1024,
      maxBudgetBytes: 0,
    }),
    false
  );
});

test("isFixedIframeDocumentVisuallyBlank detects font-size:0 nav.xhtml while rejecting visible text, images, and boxes", () => {
  const defaultStyle = {
    display: "block",
    opacity: "1",
    visibility: "visible",
    backgroundImage: "none",
    boxShadow: "none",
    backgroundColor: "rgba(0, 0, 0, 0)",
    borderTopWidth: "0px",
    borderTopStyle: "none",
    borderRightWidth: "0px",
    borderRightStyle: "none",
    borderBottomWidth: "0px",
    borderBottomStyle: "none",
    borderLeftWidth: "0px",
    borderLeftStyle: "none",
    fontSize: "16px",
    color: "rgb(0, 0, 0)",
  };
  const mkNodeListDoc = (bodyTree) => {
    const map = new WeakMap();
    const attach = (node) => {
      if (!node || typeof node !== "object") return;
      if (node.styleSpec) {
        map.set(node, { ...defaultStyle, ...node.styleSpec });
      }
      if (Array.isArray(node.childNodes)) {
        for (const c of node.childNodes) attach(c);
      }
    };
    attach(bodyTree);
    return {
      body: bodyTree,
      defaultView: {
        getComputedStyle: (el) => map.get(el) ?? { ...defaultStyle },
      },
    };
  };
  const mkEl = (tagName, styleSpec = {}, childNodes = [], hiddenAttr = false) => ({
    nodeType: 1,
    tagName,
    styleSpec,
    childNodes,
    hasAttribute: (name) => hiddenAttr && name === "hidden",
  });
  const mkText = (textContent) => ({ nodeType: 3, textContent });

  // Typical FXL nav.xhtml with `html, body { font-size: 0 }` and empty/hidden landmarks -> blank!
  const navDoc = mkNodeListDoc(
    mkEl("BODY", { fontSize: "0px", backgroundColor: "rgb(255, 255, 255)" }, [
      mkEl("NAV", { fontSize: "0px" }, [
        mkEl("H1", { fontSize: "0px" }, [mkText("Table of Contents")]),
      ]),
      mkEl("NAV", { fontSize: "16px" }, [mkEl("OL", {}, [mkText("Cover")])], true),
    ])
  );
  assert.equal(isFixedIframeDocumentVisuallyBlank(navDoc), true);

  // Page with display:none hidden text -> still blank.
  const hiddenTextDoc = mkNodeListDoc(
    mkEl("BODY", {}, [mkEl("DIV", { display: "none", fontSize: "16px" }, [mkText("Hidden")])])
  );
  assert.equal(isFixedIframeDocumentVisuallyBlank(hiddenTextDoc), true);

  // Page with visible text -> NOT blank.
  const visibleTextDoc = mkNodeListDoc(
    mkEl("BODY", { fontSize: "18px" }, [mkEl("P", { fontSize: "18px" }, [mkText("Chapter 1")])])
  );
  assert.equal(isFixedIframeDocumentVisuallyBlank(visibleTextDoc), false);

  // Page with <img> or <svg> -> NOT blank.
  const imgDoc = mkNodeListDoc(mkEl("BODY", { fontSize: "0px" }, [mkEl("IMG", {})]));
  assert.equal(isFixedIframeDocumentVisuallyBlank(imgDoc), false);
  const svgDoc = mkNodeListDoc(mkEl("BODY", { fontSize: "0px" }, [mkEl("SVG", {})]));
  assert.equal(isFixedIframeDocumentVisuallyBlank(svgDoc), false);

  // Page with a visible non-body border or colored card -> NOT blank.
  const borderedDoc = mkNodeListDoc(
    mkEl("BODY", { fontSize: "0px", backgroundColor: "rgb(255, 255, 255)" }, [
      mkEl("DIV", { borderTopWidth: "2px", borderTopStyle: "solid" }, []),
    ])
  );
  assert.equal(isFixedIframeDocumentVisuallyBlank(borderedDoc), false);
});
