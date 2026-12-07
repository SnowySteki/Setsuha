import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildEndSpread,
  buildReflowTypographyCss,
  buildSpreadFromAnchor,
  computeCenteredReflowSlotLeft,
  computeReflowBookProgress,
  computeReflowSlotMetrics,
  createDefaultEpubTypography,
  getLinearSectionIndices,
  isSoloCenteredReflowSpread,
  resolveEpubReadingDirection,
  resolveReflowTargetPage,
  stepReflowSpread,
  stepReflowSpreadSync,
} from "../src/epub-reflow-layout.ts";
import {
  applyCssTextTransform,
  buildCanvasFontString,
  computeObjectFitDrawRect,
  computeReflowPageCanvasLayout,
  isSnapshotUnsupportedStyle,
  normalizeElementTagName,
  resolveInlineBaselineY,
  splitTextIntoPaintTokens,
} from "../src/epub-reflow-snapshot.ts";

function summarizeSpread(spread) {
  if (!spread) return null;
  const fmt = (p) => (p ? `s${p.sectionIndex}p${p.pageIndex}` : null);
  if (spread.center) {
    return `[${fmt(spread.center)}]`;
  }
  return `${fmt(spread.left) ?? "_"} | ${fmt(spread.right) ?? "_"}`;
}

test("Apple Books front-matter spread sequence centers cover and walks forward and backward symmetrically", async () => {
  // Synthetic front-matter sequence:
  // s0=cover(1), s1=signup(1), s2=title(1), s3=map(1), s4=intro(6), s5=part01(1)
  const counts = [1, 1, 1, 1, 6, 1];
  const linear = getLinearSectionIndices(counts.map(() => ({})));
  const getCount = async (sec) => counts[sec];

  const cover = await buildSpreadFromAnchor(
    { sectionIndex: 0, pageIndex: 0, pageCount: 1 },
    linear,
    { twoPage: true, rtl: false },
    getCount
  );
  assert.equal(summarizeSpread(cover), "[s0p0]");

  const forward = [cover];
  let cur = cover;
  while (true) {
    const next = await stepReflowSpread(cur, 1, linear, getCount);
    if (!next) break;
    forward.push(next);
    cur = next;
  }

  assert.deepEqual(
    forward.map(summarizeSpread),
    [
      "[s0p0]",
      "s1p0 | s2p0",
      "s3p0 | s4p0",
      "s4p1 | s4p2",
      "s4p3 | s4p4",
      "s4p5 | s5p0",
    ]
  );

  // Walking backward returns the exact same Apple Books spreads back to centered solo cover.
  const backward = [];
  while (true) {
    const prev = await stepReflowSpread(cur, -1, linear, getCount);
    if (!prev) break;
    backward.push(prev);
    cur = prev;
  }

  assert.deepEqual(
    backward.map(summarizeSpread),
    [
      "s4p3 | s4p4",
      "s4p1 | s4p2",
      "s3p0 | s4p0",
      "s1p0 | s2p0",
      "[s0p0]",
    ]
  );
});

test("single-page mode steps cleanly one page at a time across section boundaries", async () => {
  const counts = [1, 1, 2];
  const linear = getLinearSectionIndices(counts.map(() => ({})));
  const getCount = async (sec) => counts[sec];

  let cur = await buildSpreadFromAnchor(
    { sectionIndex: 0, pageIndex: 0, pageCount: 1 },
    linear,
    { twoPage: false, rtl: false },
    getCount
  );
  const visited = [summarizeSpread(cur)];
  while (true) {
    const next = await stepReflowSpread(cur, 1, linear, getCount);
    if (!next) break;
    visited.push(summarizeSpread(next));
    cur = next;
  }
  assert.deepEqual(visited, ["s0p0 | _", "s1p0 | _", "s2p0 | _", "s2p1 | _"]);

  const backVisited = [];
  while (true) {
    const prev = await stepReflowSpread(cur, -1, linear, getCount);
    if (!prev) break;
    backVisited.push(summarizeSpread(prev));
    cur = prev;
  }
  assert.deepEqual(backVisited, ["s2p0 | _", "s1p0 | _", "s0p0 | _"]);
});

test("non-linear spine items are skipped and all-nonlinear falls back to all sections", async () => {
  const linear = getLinearSectionIndices([
    { linear: "yes" },
    { linear: "no" },
    {},
    { linear: "no" },
    {},
  ]);
  assert.deepEqual(linear, [0, 2, 4]);

  const fallback = getLinearSectionIndices([{ linear: "no" }, { linear: "no" }]);
  assert.deepEqual(fallback, [0, 1]);

  const counts = [1, 3, 1, 2, 2];
  const getCount = async (sec) => counts[sec];
  const cover = await buildSpreadFromAnchor(
    { sectionIndex: 0, pageIndex: 0, pageCount: 1 },
    linear,
    { twoPage: true, rtl: false },
    getCount
  );
  const second = await stepReflowSpread(cover, 1, linear, getCount);
  assert.equal(summarizeSpread(second), "s2p0 | s4p0");
});

test("RTL spreads center solo cover and pair first-before-second right-to-left", async () => {
  const counts = [1, 1, 1, 2];
  const linear = getLinearSectionIndices(counts.map(() => ({})));
  const getCount = async (sec) => counts[sec];

  const cover = await buildSpreadFromAnchor(
    { sectionIndex: 0, pageIndex: 0, pageCount: 1 },
    linear,
    { twoPage: true, rtl: true },
    getCount
  );
  assert.equal(summarizeSpread(cover), "[s0p0]");

  const next = await stepReflowSpread(cover, 1, linear, getCount);
  assert.equal(summarizeSpread(next), "s2p0 | s1p0");

  const third = await stepReflowSpread(next, 1, linear, getCount);
  assert.equal(summarizeSpread(third), "s3p1 | s3p0");

  const end = await buildEndSpread(linear, { twoPage: true, rtl: true }, getCount);
  assert.equal(summarizeSpread(end), "s3p1 | s3p0");

  // Single-page 1-section book also centers cover when `buildEndSpread` runs in two-page mode.
  const singleEnd = await buildEndSpread([0], { twoPage: true, rtl: false }, async () => 1);
  assert.equal(summarizeSpread(singleEnd), "[s0p0]");

  // Centered cover slot horizontal offset places slot in the middle of the sheet.
  assert.equal(computeCenteredReflowSlotLeft({ sheetWidth: 1200, slotWidth: 600 }), 300);
  assert.equal(computeCenteredReflowSlotLeft({ sheetWidth: 1001, slotWidth: 500 }), 250);
  assert.equal(computeCenteredReflowSlotLeft({ sheetWidth: 400, slotWidth: 500 }), 0);
});

test("solo trailing final page in two-page reflowable mode centers in both LTR and RTL", async () => {
  // 4 single-page linear sections -> [s0p0], s1p0 | s2p0, [s3p0]
  const counts = [1, 1, 1, 1];
  const linear = getLinearSectionIndices(counts.map(() => ({})));
  const getCount = async (sec) => counts[sec];
  const getCachedCount = (sec) => counts[sec];

  for (const rtl of [false, true]) {
    const cover = await buildSpreadFromAnchor(
      { sectionIndex: 0, pageIndex: 0, pageCount: 1 },
      linear,
      { twoPage: true, rtl },
      getCount
    );
    assert.equal(summarizeSpread(cover), "[s0p0]");
    assert.equal(isSoloCenteredReflowSpread(cover), true);

    const mid = await stepReflowSpread(cover, 1, linear, getCount);
    assert.equal(summarizeSpread(mid), rtl ? "s2p0 | s1p0" : "s1p0 | s2p0");
    assert.equal(isSoloCenteredReflowSpread(mid), false);

    const last = await stepReflowSpread(mid, 1, linear, getCount);
    assert.equal(summarizeSpread(last), "[s3p0]");
    assert.equal(isSoloCenteredReflowSpread(last), true);

    const lastSync = stepReflowSpreadSync(mid, 1, linear, getCachedCount);
    assert.equal(summarizeSpread(lastSync), "[s3p0]");
    assert.equal(isSoloCenteredReflowSpread(lastSync), true);

    const backFromLast = await stepReflowSpread(last, -1, linear, getCount);
    assert.equal(summarizeSpread(backFromLast), rtl ? "s2p0 | s1p0" : "s1p0 | s2p0");

    const backSyncFromMid = stepReflowSpreadSync(mid, -1, linear, getCachedCount);
    assert.equal(summarizeSpread(backSyncFromMid), "[s0p0]");
    assert.equal(isSoloCenteredReflowSpread(backSyncFromMid), true);

    const endTwoSec = await buildEndSpread([0, 1], { twoPage: true, rtl }, async () => 1);
    assert.equal(summarizeSpread(endTwoSec), "[s1p0]");
    assert.equal(isSoloCenteredReflowSpread(endTwoSec), true);
  }
});

test("computeReflowSlotMetrics keeps colWidth + colGap === slotWidth across viewport sizes", () => {
  for (const [w, h, twoPageReq, expectedTwoPage] of [
    [220, 780, true, false],
    [608, 720, true, true],
    [660, 500, true, true],
    [900, 600, true, true],
    [900, 600, false, false],
    [3800, 2100, true, true],
    [3800, 2100, false, false],
  ]) {
    const m = computeReflowSlotMetrics(w, h, twoPageReq);
    assert.equal(m.twoPage, expectedTwoPage, `${w}x${h} req=${twoPageReq}`);
    assert.equal(m.colWidth + m.colGap, m.slotWidth, "exact CSS multicolumn stride");
    assert.ok(m.colGap === m.padX * 2, "symmetric slot margins");
    assert.ok(m.slotWidth * (m.twoPage ? 2 : 1) + m.offsetLeft * 2 <= m.sheetWidth);
  }
});

test("computeReflowBookProgress reports bounds and monotonic fraction", async () => {
  const counts = [1, 1, 4];
  const sizes = [1000, 2000, 8000];
  const linear = [0, 1, 2];
  const getCount = async (sec) => counts[sec];

  let cur = await buildSpreadFromAnchor(
    { sectionIndex: 0, pageIndex: 0, pageCount: 1 },
    linear,
    { twoPage: true, rtl: false },
    getCount
  );
  const steps = [];
  while (cur) {
    steps.push(computeReflowBookProgress(cur, linear, sizes));
    cur = await stepReflowSpread(cur, 1, linear, getCount);
  }

  assert.equal(steps[0].atStart, true);
  assert.equal(steps[0].atEnd, false);
  assert.equal(steps[0].fraction, 0);

  const last = steps[steps.length - 1];
  assert.equal(last.atStart, false);
  assert.equal(last.atEnd, true);
  assert.equal(last.fraction, 1);

  for (let i = 1; i < steps.length; i += 1) {
    assert.ok(steps[i].fraction > steps[i - 1].fraction, "progress increases each spread");
  }
});

test("computeReflowSlotMetrics scales inner margins cleanly across all margin presets", () => {
  const presets = ["compact", "normal", "wide", "extra-wide"];
  const twoPagePadXs = [];
  const twoPageMarginYs = [];
  const singleWidths = [];

  for (const preset of presets) {
    const two = computeReflowSlotMetrics(1400, 900, true, preset);
    assert.equal(two.colWidth + two.colGap, two.slotWidth);
    assert.equal(two.colGap, two.padX * 2);
    assert.equal(two.marginY % 2, 0);
    twoPagePadXs.push(two.padX);
    twoPageMarginYs.push(two.marginY);

    const single = computeReflowSlotMetrics(1400, 900, false, preset);
    assert.equal(single.colWidth + single.colGap, single.slotWidth);
    assert.equal(single.colGap, single.padX * 2);
    singleWidths.push(single.colWidth);
  }

  // Margins widen strictly from compact -> normal -> wide -> extra-wide.
  for (let i = 1; i < presets.length; i += 1) {
    assert.ok(twoPagePadXs[i] > twoPagePadXs[i - 1]);
    assert.ok(twoPageMarginYs[i] > twoPageMarginYs[i - 1]);
    assert.ok(singleWidths[i] < singleWidths[i - 1]);
  }
});

test("buildReflowTypographyCss applies local fonts, spacing, light/dark themes, and obeys CSP", () => {
  const defaults = createDefaultEpubTypography();
  const baseLight = buildReflowTypographyCss({
    fontScale: 1.0,
    theme: "light",
    typography: defaults,
  });
  assert.match(baseLight.afterCss, /font-size:\s*18\.00px !important/);
  assert.match(baseLight.afterCss, /line-height:\s*1\.6 !important/);
  assert.equal(/font-family:/i.test(baseLight.afterCss), false);
  assert.equal(/letter-spacing:/i.test(baseLight.afterCss), false);
  assert.equal(/word-spacing:/i.test(baseLight.afterCss), false);

  const customizedDark = buildReflowTypographyCss({
    fontScale: 1.2,
    theme: "dark",
    typography: {
      fontFamily: "custom:Literata",
      lineHeight: 1.9,
      letterSpacing: 0.06,
      wordSpacing: 0.16,
      marginPreset: "wide",
    },
  });
  assert.match(customizedDark.beforeCss, /color-scheme:\s*dark/);
  assert.match(customizedDark.afterCss, /font-size:\s*21\.60px !important/);
  assert.match(customizedDark.afterCss, /font-family:\s*"Literata", serif !important/);
  assert.match(customizedDark.afterCss, /:not\(:is\(pre, code, kbd, samp, tt\) \*\)/);
  assert.match(customizedDark.afterCss, /line-height:\s*1\.9 !important/);
  assert.match(customizedDark.afterCss, /letter-spacing:\s*0\.06em !important/);
  assert.match(customizedDark.afterCss, /word-spacing:\s*0\.16em !important/);
  assert.equal(/url\(|https?:/i.test(customizedDark.beforeCss + customizedDark.afterCss), false);

  const mono = buildReflowTypographyCss({
    fontScale: 1.0,
    theme: "light",
    typography: { ...defaults, fontFamily: "mono" },
  });
  assert.match(mono.afterCss, /monospace !important/);
  assert.equal(mono.afterCss.includes(":not(:is(pre, code, kbd, samp, tt) *)"), false);
});

test("resolveEpubReadingDirection honors spine progression and package dir metadata", () => {
  assert.equal(
    resolveEpubReadingDirection({ pageProgressionDirection: "rtl", packageDir: "ltr" }),
    "rtl"
  );
  assert.equal(
    resolveEpubReadingDirection({ pageProgressionDirection: "ltr", packageDir: "rtl" }),
    "ltr"
  );
  assert.equal(
    resolveEpubReadingDirection({ pageProgressionDirection: "default", packageDir: "rtl" }),
    "rtl"
  );
  assert.equal(resolveEpubReadingDirection({ packageDir: "RTL" }), "rtl");
  assert.equal(resolveEpubReadingDirection({ fallbackDirection: "rtl" }), "rtl");
  assert.equal(resolveEpubReadingDirection({}), "ltr");
});

test("resolveReflowTargetPage resolves cross-realm #fragment anchors and collapsed element ranges in LTR and RTL", () => {
  // Cross-realm iframe Element (`nodeType === 1`) returned by `document.getElementById(fragment)`.
  const crossFragmentEl = {
    nodeType: 1,
    getBoundingClientRect: () => ({ left: 1050, right: 1250, width: 200, height: 24 }),
  };
  assert.equal(
    resolveReflowTargetPage({
      target: crossFragmentEl,
      slotWidth: 500,
      pageCount: 4,
      columnsRtl: false,
    }),
    2
  );
  // In RTL 4-page slot (total width 2000), right=1250 -> distFromRight=750 -> floor(750/500)=1.
  assert.equal(
    resolveReflowTargetPage({
      target: crossFragmentEl,
      slotWidth: 500,
      pageCount: 4,
      columnsRtl: true,
    }),
    1
  );

  // Collapsed Range whose startContainer is a cross-realm Element (e.g. empty heading or anchor).
  const collapsedElementRange = {
    collapsed: true,
    startOffset: 0,
    startContainer: {
      nodeType: 1,
      getBoundingClientRect: () => ({ left: 520, right: 720, width: 200, height: 20 }),
    },
    getClientRects: () => [],
    getBoundingClientRect: () => ({ left: 0, right: 0, width: 0, height: 0 }),
  };
  assert.equal(
    resolveReflowTargetPage({
      target: collapsedElementRange,
      slotWidth: 500,
      pageCount: 4,
      columnsRtl: false,
    }),
    1
  );

  // Verify reload() epoch invalidation and mirror slot deduplication live in src/epub-reflow.ts.
  const testDir = path.dirname(fileURLToPath(import.meta.url));
  const reflowTs = fs.readFileSync(path.resolve(testDir, "../src/epub-reflow.ts"), "utf8");
  assert.match(reflowTs, /slotEpoch \+= 1;\s*pendingSlotPromises\.clear\(\);/);
  assert.match(reflowTs, /pendingMirrorLoad\s*&&\s*pendingMirrorLoad\.epoch === myEpoch/);
  assert.match(reflowTs, /resolveReflowTargetPage\(/);
});

test("reflow snapshot pure helpers handle writing-mode, fonts, text-transform, tokens, and baselines", () => {
  assert.equal(isSnapshotUnsupportedStyle("horizontal-tb"), false);
  assert.equal(isSnapshotUnsupportedStyle("vertical-rl"), true);
  assert.equal(isSnapshotUnsupportedStyle("vertical-lr"), true);
  assert.equal(isSnapshotUnsupportedStyle("sideways-rl"), true);

  assert.equal(
    buildCanvasFontString({
      fontStyle: "italic",
      fontWeight: "700",
      fontSize: "20px",
      fontFamily: '"EB Garamond", serif',
    }),
    'italic 700 20px "EB Garamond", serif'
  );
  assert.equal(
    buildCanvasFontString({
      fontStyle: "normal",
      fontVariant: "small-caps",
      fontWeight: "",
      fontSize: "",
      fontFamily: "",
    }),
    "small-caps 400 18px serif"
  );

  assert.equal(applyCssTextTransform("hello world", "uppercase"), "HELLO WORLD");
  assert.equal(applyCssTextTransform("Hello WORLD", "lowercase"), "hello world");
  assert.equal(applyCssTextTransform("apple's first fifty-years", "capitalize"), "Apple's First Fifty-Years");
  assert.equal(applyCssTextTransform("Keep Case", "none"), "Keep Case");

  const tokens = splitTextIntoPaintTokens("  Alpha \n Beta\t日本語  ");
  assert.deepEqual(tokens, [
    { start: 2, end: 7, text: "Alpha" },
    { start: 10, end: 14, text: "Beta" },
    { start: 15, end: 18, text: "日本語" },
  ]);

  // Exact ascent/descent centering and missing-metric fallback:
  const baseWithMetrics = resolveInlineBaselineY(100, 24, 14, 4);
  assert.ok(Math.abs(baseWithMetrics - 117) < 0.01);
  assert.equal(resolveInlineBaselineY(100, 20, 0, 0), 116);

  // XHTML lowercase tags normalize cleanly and snapshotter uses XHTML canvas + fontBoundingBoxAscent:
  assert.equal(normalizeElementTagName({ tagName: "img", localName: "img" }), "IMG");
  assert.equal(normalizeElementTagName({ tagName: "svg" }), "SVG");
  assert.equal(normalizeElementTagName({ tagName: "LI" }), "LI");
  const testDir = path.dirname(fileURLToPath(import.meta.url));
  const snapshotTs = fs.readFileSync(path.resolve(testDir, "../src/epub-reflow-snapshot.ts"), "utf8");
  assert.match(snapshotTs, /createElementNS\("http:\/\/www\.w3\.org\/1999\/xhtml",\s*"canvas"\)/);
  assert.match(snapshotTs, /fontBoundingBoxAscent/);
});

test("computeObjectFitDrawRect and computeReflowPageCanvasLayout compute crisp cover/contain and 2P/1P geometry", () => {
  const contain = computeObjectFitDrawRect({
    boxX: 10,
    boxY: 20,
    boxW: 200,
    boxH: 100,
    natW: 100,
    natH: 100,
    objectFit: "contain",
    objectPosition: "right bottom",
  });
  assert.deepEqual(contain, {
    sx: 0,
    sy: 0,
    sw: 100,
    sh: 100,
    dx: 110,
    dy: 20,
    dw: 100,
    dh: 100,
  });

  const cover = computeObjectFitDrawRect({
    boxX: 0,
    boxY: 0,
    boxW: 200,
    boxH: 100,
    natW: 200,
    natH: 200,
    objectFit: "cover",
    objectPosition: "center bottom",
  });
  assert.deepEqual(cover, {
    sx: 0,
    sy: 100,
    sw: 200,
    sh: 100,
    dx: 0,
    dy: 0,
    dw: 200,
    dh: 100,
  });

  const fill = computeObjectFitDrawRect({
    boxX: 5,
    boxY: 5,
    boxW: 120,
    boxH: 80,
    natW: 60,
    natH: 80,
    objectFit: "fill",
  });
  assert.deepEqual(fill, {
    sx: 0,
    sy: 0,
    sw: 60,
    sh: 80,
    dx: 5,
    dy: 5,
    dw: 120,
    dh: 80,
  });

  assert.equal(
    computeObjectFitDrawRect({
      boxX: 0,
      boxY: 0,
      boxW: 0,
      boxH: 100,
      natW: 100,
      natH: 100,
      objectFit: "contain",
    }),
    null
  );

  const twoMetrics = computeReflowSlotMetrics(1200, 800, true, "normal");
  const left = computeReflowPageCanvasLayout({
    side: "left",
    sheetX: 8,
    sheetY: 8,
    sheetW: 1200,
    sheetH: 800,
    metrics: twoMetrics,
  });
  const right = computeReflowPageCanvasLayout({
    side: "right",
    sheetX: 8,
    sheetY: 8,
    sheetW: 1200,
    sheetH: 800,
    metrics: twoMetrics,
  });
  assert.equal(left.widthCss + right.widthCss, 1200);
  assert.deepEqual(left.radiiCss, [4, 0, 0, 4]);
  assert.deepEqual(right.radiiCss, [0, 4, 4, 0]);
  assert.equal(left.contentOriginX, twoMetrics.offsetLeft);
  assert.equal(right.contentOriginX, 0);
  assert.equal(left.contentOriginY, twoMetrics.marginY);

  const singleMetrics = computeReflowSlotMetrics(1200, 800, false, "normal");
  const center = computeReflowPageCanvasLayout({
    side: "center",
    sheetX: 8,
    sheetY: 8,
    sheetW: 1200,
    sheetH: 800,
    metrics: singleMetrics,
    slotLeftPx: computeCenteredReflowSlotLeft(singleMetrics),
  });
  assert.equal(center.widthCss, 1200);
  assert.deepEqual(center.radiiCss, [4, 4, 4, 4]);
  assert.equal(center.contentOriginX, computeCenteredReflowSlotLeft(singleMetrics));
});
