import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  DEFAULT_READING_DIRECTION,
  DEFAULT_SEPARATE_COVER_PAGE,
  DEFAULT_SPREAD_MODE,
  buildSpreadLayout,
  canStepSpread,
  canStepSpreadInLayout,
  cycleSpreadMode,
  formatPageRangeLabel,
  getBookGutterEnabled,
  getSeparateCoverPage,
  getSpreadMode,
  getSpreadPages,
  getSpreadPagesInLayout,
  getTwoPageMode,
  hasPairableSpreads,
  isLandscapePage,
  isPairedPageInLayout,
  isPairedSpreadPage,
  isReadingDirection,
  isSpreadMode,
  isSquareOrLandscapeWindow,
  normalizeSpreadAnchor,
  normalizeSpreadAnchorInLayout,
  orderSpreadPagesForDisplay,
  pickOpaqueBackgroundColor,
  resolveEffectiveTwoPage,
  resolveHorizontalTurnDirection,
  setBookGutterEnabled,
  setSeparateCoverPage,
  setSpreadMode,
  setSpreadViewportSize,
  setTwoPageMode,
  shouldPreserveSvgImageAspectRatio,
  stepSpreadAnchor,
  stepSpreadAnchorInLayout,
  subscribeBookGutterEnabled,
  subscribeSeparateCoverPage,
  subscribeSpreadMode,
  subscribeSpreadWindowSize,
  subscribeTwoPageMode,
  toggleBookGutterEnabled,
  toggleSeparateCoverPage,
  toggleTwoPageMode,
} from "../src/spread.ts";

test("single-page mode keeps each page alone and steps by 1", () => {
  assert.equal(normalizeSpreadAnchor(0, 5, false), 0);
  assert.equal(normalizeSpreadAnchor(2, 5, false), 2);
  assert.deepEqual(getSpreadPages(2, 5, false), [2]);
  assert.equal(isPairedSpreadPage(2, 5, false), false);

  assert.equal(stepSpreadAnchor(0, 5, false, 1), 1);
  assert.equal(stepSpreadAnchor(2, 5, false, -1), 1);
  assert.equal(canStepSpread(0, 5, false, -1), false);
  assert.equal(canStepSpread(0, 5, false, 1), true);
  assert.equal(canStepSpread(4, 5, false, 1), false);
});

test("two-page mode keeps cover page 1 alone, then pairs pages cleanly", () => {
  // 5-page book (odd count): [0], [1, 2], [3, 4]
  assert.deepEqual(getSpreadPages(0, 5, true), [0]);
  assert.deepEqual(getSpreadPages(1, 5, true), [1, 2]);
  assert.deepEqual(getSpreadPages(2, 5, true), [1, 2]);
  assert.deepEqual(getSpreadPages(3, 5, true), [3, 4]);
  assert.deepEqual(getSpreadPages(4, 5, true), [3, 4]);

  assert.equal(isPairedSpreadPage(0, 5, true), false);
  assert.equal(isPairedSpreadPage(1, 5, true), true);
  assert.equal(isPairedSpreadPage(2, 5, true), true);

  // 4-page book (even count): [0], [1, 2], [3]
  assert.deepEqual(getSpreadPages(0, 4, true), [0]);
  assert.deepEqual(getSpreadPages(1, 4, true), [1, 2]);
  assert.deepEqual(getSpreadPages(3, 4, true), [3]);
  assert.equal(isPairedSpreadPage(3, 4, true), false);

  // 1-page and 2-page books
  assert.deepEqual(getSpreadPages(0, 1, true), [0]);
  assert.deepEqual(getSpreadPages(0, 2, true), [0]);
  assert.deepEqual(getSpreadPages(1, 2, true), [1]);
  assert.equal(isPairedSpreadPage(1, 2, true), false);
  assert.deepEqual(getSpreadPages(0, 0, true), []);
});

test("normalizeSpreadAnchor and stepping handle cover, pairs, and edges", () => {
  assert.equal(normalizeSpreadAnchor(-3, 6, true), 0);
  assert.equal(normalizeSpreadAnchor(2, 6, true), 1);
  assert.equal(normalizeSpreadAnchor(4, 6, true), 3);
  assert.equal(normalizeSpreadAnchor(99, 6, true), 5);

  // Forward steps through 6-page book: [0] -> [1, 2] -> [3, 4] -> [5]
  assert.equal(stepSpreadAnchor(0, 6, true, 1), 1);
  assert.equal(stepSpreadAnchor(1, 6, true, 1), 3);
  assert.equal(stepSpreadAnchor(2, 6, true, 1), 3);
  assert.equal(stepSpreadAnchor(3, 6, true, 1), 5);
  assert.equal(stepSpreadAnchor(5, 6, true, 1), 5);

  // Backward steps
  assert.equal(stepSpreadAnchor(5, 6, true, -1), 3);
  assert.equal(stepSpreadAnchor(3, 6, true, -1), 1);
  assert.equal(stepSpreadAnchor(2, 6, true, -1), 0);
  assert.equal(stepSpreadAnchor(1, 6, true, -1), 0);
  assert.equal(stepSpreadAnchor(0, 6, true, -1), 0);

  assert.equal(canStepSpread(0, 6, true, -1), false);
  assert.equal(canStepSpread(0, 6, true, 1), true);
  assert.equal(canStepSpread(5, 6, true, 1), false);
  assert.equal(canStepSpread(3, 5, true, 1), false);
});

test("formatPageRangeLabel formats single, paired, RTL-ordered, and empty ranges", () => {
  assert.equal(formatPageRangeLabel([0], 10), "1 / 10");
  assert.equal(formatPageRangeLabel([1, 2], 10), "2–3 / 10");
  assert.equal(formatPageRangeLabel([2, 1], 10), "2–3 / 10");
  assert.equal(formatPageRangeLabel([9], 10), "10 / 10");
  assert.equal(formatPageRangeLabel([], 10), "0 / 0");
  assert.equal(formatPageRangeLabel([0], 0), "0 / 0");
});

test("session two-page toggle notifies subscribers and cleans up on unsubscribe", () => {
  setTwoPageMode(false);
  assert.equal(getTwoPageMode(), false);

  const seen = [];
  const unsubscribe = subscribeTwoPageMode((enabled) => {
    seen.push(enabled);
  });

  // Setting same state should not fire duplicate notifications.
  assert.equal(setTwoPageMode(false), false);
  assert.deepEqual(seen, []);

  assert.equal(toggleTwoPageMode(), true);
  assert.equal(getTwoPageMode(), true);
  assert.equal(toggleTwoPageMode(), false);
  assert.deepEqual(seen, [true, false]);

  unsubscribe();
  assert.equal(toggleTwoPageMode(), true);
  assert.deepEqual(seen, [true, false]);

  // `cycleSpreadMode` (`D` shortcut) cycles `auto -> single -> double -> auto`.
  setSpreadMode("auto");
  assert.equal(cycleSpreadMode(), "single");
  assert.equal(cycleSpreadMode(), "double");
  assert.equal(cycleSpreadMode(), "auto");

  // Reset to default for safety.
  setTwoPageMode(false);
});

test("isLandscapePage distinguishes wide landscape pages from portrait, square, and invalid sizes", () => {
  assert.equal(isLandscapePage(3450, 2475), true);
  assert.equal(isLandscapePage(1134, 709), true);
  assert.equal(isLandscapePage(595, 842), false);
  assert.equal(isLandscapePage(1000, 1000), false);
  // Floating-point rounding tolerance on square pages must not trigger landscape.
  assert.equal(isLandscapePage(595.28, 595.276), false);
  assert.equal(isLandscapePage(0, 100), false);
  assert.equal(isLandscapePage(100, 0), false);
  assert.equal(isLandscapePage(Number.NaN, 100), false);
  assert.equal(isLandscapePage(undefined, 100), false);
});

test("buildSpreadLayout treats mixed landscape pages as standalone double-pages without breaking portrait pairs", () => {
  // Mixed portrait/landscape layout: [0(P cover), 1(P), 2(L), 3(P), 4(P), 5(L), 6(P), 7(P)]
  const landscape = new Set([2, 5]);
  const isLandscape = (idx) => landscape.has(idx);

  assert.equal(hasPairableSpreads(8, isLandscape), true);

  const twoPage = buildSpreadLayout(8, true, isLandscape);
  assert.deepEqual(twoPage.spreads, [[0], [1], [2], [3, 4], [5], [6, 7]]);
  assert.equal(twoPage.hasPairs, true);
  assert.equal(isPairedPageInLayout(1, twoPage), false);
  assert.equal(isPairedPageInLayout(2, twoPage), false);
  assert.equal(isPairedPageInLayout(3, twoPage), true);
  assert.equal(isPairedPageInLayout(4, twoPage), true);
  assert.equal(isPairedPageInLayout(5, twoPage), false);
  assert.equal(normalizeSpreadAnchorInLayout(4, twoPage), 3);
  assert.deepEqual(getSpreadPagesInLayout(4, twoPage), [3, 4]);

  // Step forward and backward across mixed portrait & landscape spreads.
  assert.equal(stepSpreadAnchorInLayout(0, twoPage, 1), 1);
  assert.equal(stepSpreadAnchorInLayout(1, twoPage, 1), 2);
  assert.equal(stepSpreadAnchorInLayout(2, twoPage, 1), 3);
  assert.equal(stepSpreadAnchorInLayout(3, twoPage, 1), 5);
  assert.equal(stepSpreadAnchorInLayout(5, twoPage, 1), 6);
  assert.equal(canStepSpreadInLayout(6, twoPage, 1), false);

  assert.equal(stepSpreadAnchorInLayout(6, twoPage, -1), 5);
  assert.equal(stepSpreadAnchorInLayout(5, twoPage, -1), 3);
  assert.equal(stepSpreadAnchorInLayout(4, twoPage, -1), 2);
  assert.equal(stepSpreadAnchorInLayout(2, twoPage, -1), 1);
  assert.equal(stepSpreadAnchorInLayout(1, twoPage, -1), 0);
  assert.equal(canStepSpreadInLayout(0, twoPage, -1), false);

  // Single-page mode keeps every page alone too.
  const single = buildSpreadLayout(8, false, isLandscape);
  assert.deepEqual(single.spreads, [[0], [1], [2], [3], [4], [5], [6], [7]]);
  assert.equal(single.hasPairs, false);
});

test("all-landscape interior and landscape covers produce solo spreads and accurate pairable checks", () => {
  // Landscape-heavy layout: [0(P), 1(L), 2(L), 3(P)] -> no portrait pairs anywhere
  const pdfLandscape = new Set([1, 2]);
  const isPdfL = (idx) => pdfLandscape.has(idx);
  assert.equal(hasPairableSpreads(4, isPdfL), false);
  const pdfTwoPage = buildSpreadLayout(4, true, isPdfL);
  assert.deepEqual(pdfTwoPage.spreads, [[0], [1], [2], [3]]);
  assert.equal(pdfTwoPage.hasPairs, false);

  // Consecutive landscape pages followed by portrait pair: [0(L), 1(P), 2(P), 3(L), 4(L), 5(P)]
  const multiLandscape = new Set([0, 3, 4]);
  const isMultiL = (idx) => multiLandscape.has(idx);
  assert.equal(hasPairableSpreads(6, isMultiL), true);
  assert.deepEqual(buildSpreadLayout(6, true, isMultiL).spreads, [[0], [1, 2], [3], [4], [5]]);
});

test("session center gutter toggle defaults on, notifies subscribers, and cleans up on unsubscribe", () => {
  assert.equal(getBookGutterEnabled(), true);

  const seen = [];
  const unsubscribe = subscribeBookGutterEnabled((enabled) => {
    seen.push(enabled);
  });

  // Setting same state should not fire duplicate notifications.
  assert.equal(setBookGutterEnabled(true), true);
  assert.deepEqual(seen, []);

  assert.equal(toggleBookGutterEnabled(), false);
  assert.equal(getBookGutterEnabled(), false);
  assert.equal(toggleBookGutterEnabled(), true);
  assert.deepEqual(seen, [false, true]);

  unsubscribe();
  assert.equal(toggleBookGutterEnabled(), false);
  assert.deepEqual(seen, [false, true]);

  // Reset to default for safety.
  setBookGutterEnabled(true);
});

test("pickOpaqueBackgroundColor selects chapter paper color or falls back to white", () => {
  assert.equal(pickOpaqueBackgroundColor(["rgb(255, 255, 255)", "rgb(255, 255, 255)"]), "rgb(255, 255, 255)");
  assert.equal(pickOpaqueBackgroundColor(["rgba(0, 0, 0, 0)", "rgb(245, 240, 230)"]), "rgb(245, 240, 230)");
  assert.equal(pickOpaqueBackgroundColor(["transparent", " #1c1c1e "]), "#1c1c1e");
  assert.equal(pickOpaqueBackgroundColor(["rgba(0,0,0,0)", "transparent", "", null, undefined]), "#ffffff");
});

test("shouldPreserveSvgImageAspectRatio detects Calibre stretched covers without touching vector SVGs", () => {
  assert.equal(
    shouldPreserveSvgImageAspectRatio({
      preserveAspectRatio: "none",
      viewBox: "0 0 723 882",
      hasImage: true,
      hasVectorShapes: false,
    }),
    true
  );
  assert.equal(
    shouldPreserveSvgImageAspectRatio({
      preserveAspectRatio: "xMidYMid meet",
      viewBox: "0 0 723 882",
      hasImage: true,
      hasVectorShapes: false,
    }),
    false
  );
  assert.equal(
    shouldPreserveSvgImageAspectRatio({
      preserveAspectRatio: "none",
      viewBox: "0 0 723 882",
      hasImage: true,
      hasVectorShapes: true,
    }),
    false
  );
  assert.equal(
    shouldPreserveSvgImageAspectRatio({
      preserveAspectRatio: "none",
      viewBox: "0 0 723 882",
      hasImage: false,
      hasVectorShapes: false,
    }),
    false
  );
  for (const badViewBox of [null, "0 0 0 882", "bad"]) {
    assert.equal(
      shouldPreserveSvgImageAspectRatio({
        preserveAspectRatio: "none",
        viewBox: badViewBox,
        hasImage: true,
        hasVectorShapes: false,
      }),
      false
    );
  }
});

test("Auto spread mode resolves square/landscape vs portrait windows and preserves auto across resizes", () => {
  assert.equal(isSpreadMode("auto"), true);
  assert.equal(isSpreadMode("single"), true);
  assert.equal(isSpreadMode("double"), true);
  assert.equal(isSpreadMode("grid"), false);

  assert.equal(isSquareOrLandscapeWindow(1200, 800), true);
  assert.equal(isSquareOrLandscapeWindow(800, 800), true);
  assert.equal(isSquareOrLandscapeWindow(700, 900), false);
  assert.equal(isSquareOrLandscapeWindow(0, 900), false);

  assert.equal(resolveEffectiveTwoPage("auto", 1200, 800), true);
  assert.equal(resolveEffectiveTwoPage("auto", 800, 800), true);
  assert.equal(resolveEffectiveTwoPage("auto", 700, 900), false);
  assert.equal(resolveEffectiveTwoPage("single", 1200, 800), false);
  assert.equal(resolveEffectiveTwoPage("double", 700, 900), true);

  setSpreadViewportSize(1200, 800);
  setSpreadMode("auto");
  assert.equal(getSpreadMode(), "auto");
  assert.equal(getTwoPageMode(), true);

  const modeEvents = [];
  const viewEvents = [];
  const orderedEvents = [];
  const unsubMode = subscribeSpreadMode((m) => modeEvents.push(m));
  const unsubWin = subscribeSpreadWindowSize((w, h) => orderedEvents.push(`win:${w}x${h}`));
  const unsubView = subscribeTwoPageMode((v) => {
    viewEvents.push(v);
    orderedEvents.push(`view:${v}`);
  });

  // Resizing to portrait flips effective view to Single without overwriting `spreadMode = "auto"`.
  assert.equal(setSpreadViewportSize(700, 900), true);
  assert.equal(getSpreadMode(), "auto");
  assert.equal(getTwoPageMode(), false);
  assert.deepEqual(modeEvents, []);
  assert.deepEqual(viewEvents, [false]);
  assert.deepEqual(orderedEvents, ["win:700x900", "view:false"]);

  // Resizing to square flips effective view back to Double, firing window listener before view listener.
  assert.equal(setSpreadViewportSize(800, 800), true);
  assert.equal(getSpreadMode(), "auto");
  assert.equal(getTwoPageMode(), true);
  assert.deepEqual(modeEvents, []);
  assert.deepEqual(viewEvents, [false, true]);
  assert.deepEqual(orderedEvents, ["win:700x900", "view:false", "win:800x800", "view:true"]);

  // Resizing from square to landscape keeps Double active without extra view flips.
  assert.equal(setSpreadViewportSize(1400, 900), false);
  assert.equal(getSpreadMode(), "auto");
  assert.equal(getTwoPageMode(), true);
  assert.deepEqual(modeEvents, []);
  assert.deepEqual(viewEvents, [false, true]);

  // Manual toggle (`D` / toolbar button) switches explicitly from Auto (Two-page) -> Single.
  assert.equal(toggleTwoPageMode(), false);
  assert.equal(getSpreadMode(), "single");
  assert.equal(getTwoPageMode(), false);
  assert.deepEqual(modeEvents, ["single"]);
  assert.deepEqual(viewEvents, [false, true, false]);

  unsubMode();
  unsubWin();
  unsubView();
  setSpreadMode(DEFAULT_SPREAD_MODE);
  setSpreadViewportSize(1100, 750);
});

test("separateCoverPage toggles pairing from page 1 while keeping landscape pages solo full-width", () => {
  assert.equal(getSeparateCoverPage(), true);
  const coverEvents = [];
  const unsub = subscribeSeparateCoverPage((v) => coverEvents.push(v));

  assert.equal(toggleSeparateCoverPage(), false);
  assert.equal(getSeparateCoverPage(), false);
  assert.equal(setSeparateCoverPage(true), true);
  assert.deepEqual(coverEvents, [false, true]);
  unsub();

  // Separate cover OFF pairs [0, 1], [2, 3], [4] while keeping landscape pages solo.
  const noCoverLayout = buildSpreadLayout(5, true, undefined, false);
  assert.deepEqual(noCoverLayout.spreads, [[0, 1], [2, 3], [4]]);
  assert.equal(normalizeSpreadAnchor(1, 5, true, undefined, false), 0);
  assert.deepEqual(getSpreadPages(0, 5, true, undefined, false), [0, 1]);
  assert.equal(isPairedSpreadPage(0, 5, true, undefined, false), true);
  assert.equal(stepSpreadAnchor(0, 5, true, 1, undefined, false), 2);
  assert.equal(stepSpreadAnchor(2, 5, true, -1, undefined, false), 0);
  assert.equal(canStepSpread(0, 5, true, -1, undefined, false), false);
  assert.equal(canStepSpread(0, 5, true, 1, undefined, false), true);

  // Landscape page 0 stays solo even with separateCover=false, then [1, 2] pair;
  // Portrait page 0 + landscape page 1 keeps both solo, then [2, 3] pair.
  const coverL = buildSpreadLayout(4, true, (idx) => idx === 0, false);
  assert.deepEqual(coverL.spreads, [[0], [1, 2], [3]]);

  const secondL = buildSpreadLayout(4, true, (idx) => idx === 1, false);
  assert.deepEqual(secondL.spreads, [[0], [1], [2, 3]]);

  // 2-page portrait book is pairable only when separateCover is false.
  assert.equal(hasPairableSpreads(2, undefined, true), false);
  assert.equal(hasPairableSpreads(2, undefined, false), true);

  setSeparateCoverPage(DEFAULT_SEPARATE_COVER_PAGE);
});

test("bottom-right toolbar hosts compact 3-icon Page view control and cover/gutter buttons keep hoverable tooltips", () => {
  const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const html = readFileSync(resolve(rootDir, "index.html"), "utf8");
  const css = readFileSync(resolve(rootDir, "src", "styles.css"), "utf8");

  for (const removedId of ["pdf-spread-btn", "epub-spread-btn", "cbz-spread-btn"]) {
    assert.equal(html.includes(`id="${removedId}"`), false, `expected #${removedId} to be removed`);
  }

  for (const groupId of ["pdf-spread-group", "epub-spread-group", "cbz-spread-group"]) {
    assert.ok(html.includes(`id="${groupId}"`), `expected #${groupId} in index.html`);
  }
  assert.equal(html.includes('id="settings-spread-heading"'), false);

  for (const tooltipBtnId of [
    "pdf-cover-btn",
    "cbz-cover-btn",
    "cbz-dir-btn",
    "pdf-gutter-btn",
    "epub-gutter-btn",
    "cbz-gutter-btn",
  ]) {
    const match = html.match(new RegExp(`<button[^>]*id="${tooltipBtnId}"[^>]*>`));
    assert.ok(match, `expected #${tooltipBtnId} in index.html`);
    const tag = match[0];
    assert.match(tag, /\btitle="[^"]+"/);
    assert.match(tag, /\baria-disabled="true"/);
    assert.equal(/\sdisabled(?:=|\s|>)/.test(tag), false, `expected #${tooltipBtnId} not to use native disabled`);
  }

  assert.match(css, /\.reader-btn\[aria-disabled="true"\]/);
  assert.match(css, /\.btn-icon\s*\{[^}]*pointer-events:\s*none;/s);
  assert.match(css, /\.reader-btn svg\s*\{[^}]*pointer-events:\s*none;/s);
});

test("CBZ RTL reading direction flips paired spreads, solo cover pairing, and Left/Right arrow navigation", () => {
  assert.equal(DEFAULT_READING_DIRECTION, "ltr");
  assert.equal(isReadingDirection("ltr"), true);
  assert.equal(isReadingDirection("rtl"), true);
  assert.equal(isReadingDirection("vertical"), false);

  // Solo page stays solo; 2-page spread flips [first, second] -> [second, first] in RTL.
  assert.deepEqual(orderSpreadPagesForDisplay([0], "ltr"), [0]);
  assert.deepEqual(orderSpreadPagesForDisplay([0], "rtl"), [0]);
  assert.deepEqual(orderSpreadPagesForDisplay([1, 2], "ltr"), [1, 2]);
  assert.deepEqual(orderSpreadPagesForDisplay([1, 2], "rtl"), [2, 1]);

  // Separate cover OFF pairs page 0 and page 1 -> [1, 0] in RTL.
  const noCover = buildSpreadLayout(5, true, undefined, false);
  assert.deepEqual(orderSpreadPagesForDisplay(getSpreadPagesInLayout(0, noCover), "rtl"), [1, 0]);
  assert.deepEqual(orderSpreadPagesForDisplay(getSpreadPagesInLayout(2, noCover), "rtl"), [3, 2]);
  assert.deepEqual(orderSpreadPagesForDisplay(getSpreadPagesInLayout(4, noCover), "rtl"), [4]);

  // Left/Right arrow turns flip in RTL while staying normal in LTR.
  assert.equal(resolveHorizontalTurnDirection("left", "ltr"), -1);
  assert.equal(resolveHorizontalTurnDirection("right", "ltr"), 1);
  assert.equal(resolveHorizontalTurnDirection("left", "rtl"), 1);
  assert.equal(resolveHorizontalTurnDirection("right", "rtl"), -1);
});

test("Auto-spread open sequence preserves saved page N > 0 across orientation flips in PDF and CBZ", () => {
  setSpreadViewportSize(1200, 800);
  setSpreadMode("auto");
  setSeparateCoverPage(true);

  let openedDocId = 0;
  let currentPageIndex = 0;
  let savedPageOnDisk = 12;

  const unsubscribe = subscribeTwoPageMode(() => {
    if (openedDocId <= 0) return;
    savedPageOnDisk = currentPageIndex;
  });

  try {
    // Opening in portrait while Auto was previously landscape flips effective spread mode
    // before `openedDocId` becomes live, so `savedPageOnDisk` must stay at 12.
    const flipped = setSpreadViewportSize(600, 900);
    assert.equal(flipped, true);
    assert.equal(savedPageOnDisk, 12);

    openedDocId = 1;
    const layout = buildSpreadLayout(30, getTwoPageMode(), undefined, getSeparateCoverPage());
    currentPageIndex = normalizeSpreadAnchorInLayout(savedPageOnDisk, layout);
    assert.equal(currentPageIndex, 12);
    assert.equal(savedPageOnDisk, 12);
  } finally {
    unsubscribe();
    setSpreadMode(DEFAULT_SPREAD_MODE);
    setSpreadViewportSize(1100, 750);
  }

  // Verify both PDF and CBZ call setSpreadViewportSize before setting openedDocId = docId.
  const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const pdfTs = readFileSync(resolve(rootDir, "src", "pdf.ts"), "utf8");
  const cbzTs = readFileSync(resolve(rootDir, "src", "cbz.ts"), "utf8");
  const pdfOpenStart = pdfTs.indexOf("function finishOpeningPdf(");
  const pdfOpenEnd = pdfTs.indexOf("rebuildPdfSpreadLayout();", pdfOpenStart);
  assert.ok(pdfOpenStart !== -1 && pdfOpenEnd > pdfOpenStart);
  const pdfOpenSlice = pdfTs.slice(pdfOpenStart, pdfOpenEnd);
  assert.ok(pdfOpenSlice.includes("setSpreadViewportSize("));
  assert.ok(pdfOpenSlice.indexOf("setSpreadViewportSize(") < pdfOpenSlice.indexOf("openedDocId = docId;"));

  const cbzOpenStart = cbzTs.indexOf("async function mountAndOpenCbz(");
  const cbzOpenEnd = cbzTs.indexOf("rebuildCbzSpreadLayout();", cbzOpenStart);
  assert.ok(cbzOpenStart !== -1 && cbzOpenEnd > cbzOpenStart);
  const cbzOpenSlice = cbzTs.slice(cbzOpenStart, cbzOpenEnd);
  assert.ok(cbzOpenSlice.includes("setSpreadViewportSize("));
  assert.ok(cbzOpenSlice.indexOf("setSpreadViewportSize(") < cbzOpenSlice.indexOf("openedDocId = docId;"));
});

test("narrow toolbar media queries appear after base page-pill rules so center indicator shrinks without button overlap", () => {
  const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const css = readFileSync(resolve(rootDir, "src", "styles.css"), "utf8");

  const media840Index = css.indexOf("@media (max-width: 840px)");
  const media720Index = css.indexOf("@media (max-width: 720px)");
  assert.ok(media840Index > 0, "expected @media (max-width: 840px) in src/styles.css");
  assert.ok(media720Index > media840Index, "expected @media (max-width: 720px) after @media (max-width: 840px)");
  assert.equal(css.includes("@media (max-width: 760px)"), false, "expected old 760px rule to be replaced");

  for (const baseSelector of [
    ".epub-page-info {",
    ".pdf-page-info {",
    ".page-jump-slot {",
    ".page-jump-trigger {",
    ".page-jump-input {",
    ".pdf-status-group {",
  ]) {
    const baseIndex = css.indexOf(baseSelector);
    assert.ok(baseIndex >= 0 && baseIndex < media840Index, `expected ${baseSelector} before @media (max-width: 840px)`);
  }

  const media840Block = css.slice(media840Index, media720Index);
  assert.match(media840Block, /\.pdf-page-info,\s*\.epub-page-info\s*\{[^}]*min-width:\s*0;/s);
  assert.match(media840Block, /\.page-jump-slot,\s*\.page-jump-trigger\s*\{[^}]*flex:\s*0 1 auto;/s);

  const media720Block = css.slice(media720Index, media720Index + 400);
  assert.match(media720Block, /\.pdf-toolbar-left\s*\{[^}]*flex:\s*0 0 auto;/s);
  assert.match(media720Block, /\.pdf-toolbar \.pdf-loading-indicator\s*\{[^}]*display:\s*none;/s);
});
