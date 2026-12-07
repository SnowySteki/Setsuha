// Shared helpers for two-page spread layout (auto/single/two-page mode, optional
// separate cover page 1, landscape standalone pages) and the center spine crease.

export type SpreadMode = "auto" | "single" | "double";
export type ReadingDirection = "ltr" | "rtl";
export type SpreadModeListener = (mode: SpreadMode) => void;
export type TwoPageModeListener = (enabled: boolean) => void;
export type SpreadWindowSizeListener = (width: number, height: number) => void;
export type SeparateCoverPageListener = (enabled: boolean) => void;
export type BookGutterListener = (enabled: boolean) => void;

export const DEFAULT_SPREAD_MODE: SpreadMode = "auto";
export const SPREAD_MODE_ORDER: readonly SpreadMode[] = ["auto", "single", "double"];
export const DEFAULT_SEPARATE_COVER_PAGE = true;
export const DEFAULT_READING_DIRECTION: ReadingDirection = "ltr";

let spreadMode: SpreadMode = DEFAULT_SPREAD_MODE;
let viewportWidth = 0;
let viewportHeight = 0;
let separateCoverPage = DEFAULT_SEPARATE_COVER_PAGE;

const spreadModeListeners = new Set<SpreadModeListener>();
const listeners = new Set<TwoPageModeListener>();
const windowSizeListeners = new Set<SpreadWindowSizeListener>();
const separateCoverListeners = new Set<SeparateCoverPageListener>();

/** Returns true when `value` is a supported spread view mode (`auto`, `single`, or `double`). */
export function isSpreadMode(value: unknown): value is SpreadMode {
  return value === "auto" || value === "single" || value === "double";
}

/** Returns true when `value` is a supported reading direction (`ltr` or `rtl`). */
export function isReadingDirection(value: unknown): value is ReadingDirection {
  return value === "ltr" || value === "rtl";
}

/** Orders a 1- or 2-page spread for visual left-to-right slot display (`[a, b]` -> `[b, a]` in RTL). */
export function orderSpreadPagesForDisplay<T>(
  pages: readonly T[],
  direction: ReadingDirection
): T[] {
  if (pages.length === 2 && direction === "rtl") {
    return [pages[1], pages[0]];
  }
  return [...pages];
}

/** Maps a horizontal UI side (`left` or `right`) to logical page-step direction (`-1` back, `1` forward). */
export function resolveHorizontalTurnDirection(
  side: "left" | "right",
  direction: ReadingDirection
): 1 | -1 {
  if (direction === "rtl") {
    return side === "left" ? 1 : -1;
  }
  return side === "left" ? -1 : 1;
}

/** Returns true when a window is square or landscape (`width >= height`); portrait returns false. */
export function isSquareOrLandscapeWindow(width: number, height: number): boolean {
  return (
    typeof width === "number" &&
    typeof height === "number" &&
    Number.isFinite(width) &&
    Number.isFinite(height) &&
    width > 0 &&
    height > 0 &&
    width >= height
  );
}

/** Returns the current browser window size (`1100x750` fallback in headless tests). */
export function getWindowViewportSize(): { width: number; height: number } {
  if (typeof window !== "undefined" && window.innerWidth > 0 && window.innerHeight > 0) {
    return { width: window.innerWidth, height: window.innerHeight };
  }
  // Matches the default 1100x750 desktop window when running in headless tests before layout.
  return { width: 1100, height: 750 };
}

/** Resolves whether two-page mode is active for a given spread preference and window size. */
export function resolveEffectiveTwoPage(
  mode: SpreadMode,
  vpWidth: number,
  vpHeight: number
): boolean {
  if (mode === "single") return false;
  if (mode === "double") return true;
  return isSquareOrLandscapeWindow(vpWidth, vpHeight);
}

function getEffectiveViewportSize(): { width: number; height: number } {
  if (viewportWidth > 0 && viewportHeight > 0) {
    return { width: viewportWidth, height: viewportHeight };
  }
  return getWindowViewportSize();
}

function computeEffectiveTwoPage(): boolean {
  const { width, height } = getEffectiveViewportSize();
  return resolveEffectiveTwoPage(spreadMode, width, height);
}

let effectiveTwoPage = computeEffectiveTwoPage();

function notifyEffectiveTwoPageIfChanged(): boolean {
  const next = computeEffectiveTwoPage();
  if (next === effectiveTwoPage) {
    return false;
  }
  effectiveTwoPage = next;
  for (const listener of Array.from(listeners)) {
    listener(effectiveTwoPage);
  }
  return true;
}

/** Returns the user's configured spread preference (`auto`, `single`, or `double`). */
export function getSpreadMode(): SpreadMode {
  return spreadMode;
}

/** Updates the configured spread preference and notifies mode/effective-view subscribers. */
export function setSpreadMode(mode: SpreadMode): SpreadMode {
  const next: SpreadMode = isSpreadMode(mode) ? mode : DEFAULT_SPREAD_MODE;
  const modeChanged = next !== spreadMode;
  spreadMode = next;
  if (modeChanged) {
    for (const listener of Array.from(spreadModeListeners)) {
      listener(spreadMode);
    }
  }
  notifyEffectiveTwoPageIfChanged();
  return spreadMode;
}

/** Subscribes to spread preference (`auto`/`single`/`double`) changes. */
export function subscribeSpreadMode(listener: SpreadModeListener): () => void {
  spreadModeListeners.add(listener);
  return () => {
    spreadModeListeners.delete(listener);
  };
}

/** Subscribes to window size changes used for Auto spread/navigator orientation. */
export function subscribeSpreadWindowSize(listener: SpreadWindowSizeListener): () => void {
  windowSizeListeners.add(listener);
  return () => {
    windowSizeListeners.delete(listener);
  };
}

/** Updates the active window dimensions for Auto spread & navigator resolution. */
export function setSpreadViewportSize(width: number, height: number): boolean {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return false;
  }
  const sizeChanged = width !== viewportWidth || height !== viewportHeight;
  viewportWidth = width;
  viewportHeight = height;
  if (sizeChanged) {
    // Notify navigator dock listeners before Auto page-view listeners so layout classes
    // update synchronously before readers measure their viewports.
    for (const listener of Array.from(windowSizeListeners)) {
      listener(width, height);
    }
  }
  return notifyEffectiveTwoPageIfChanged();
}

/** Syncs Auto spread & navigator orientation from the current `window` dimensions. */
export function syncSpreadWindowSize(): boolean {
  const { width, height } = getWindowViewportSize();
  return setSpreadViewportSize(width, height);
}

/** Returns true when two-page spread mode is currently active (either manually or via Auto). */
export function getTwoPageMode(): boolean {
  return effectiveTwoPage;
}

/** Sets manual single/two-page mode (`true` -> `"double"`, `false` -> `"single"`). */
export function setTwoPageMode(enabled: boolean): boolean {
  setSpreadMode(enabled ? "double" : "single");
  return effectiveTwoPage;
}

/** Flips between single and two-page mode from the current effective view and returns the new boolean. */
export function toggleTwoPageMode(): boolean {
  setSpreadMode(effectiveTwoPage ? "single" : "double");
  return effectiveTwoPage;
}

/** Cycles page view mode cleanly through `auto -> single -> double -> auto`. */
export function cycleSpreadMode(): SpreadMode {
  const idx = SPREAD_MODE_ORDER.indexOf(spreadMode);
  const next = SPREAD_MODE_ORDER[(idx + 1) % SPREAD_MODE_ORDER.length];
  return setSpreadMode(next);
}

/** Subscribes to effective single/two-page view changes and returns an unsubscribe cleanup function. */
export function subscribeTwoPageMode(listener: TwoPageModeListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Returns true when page 1 stands alone as a cover in two-page mode for PDF and CBZ. */
export function getSeparateCoverPage(): boolean {
  return separateCoverPage;
}

/** Updates whether page 1 stands alone as a cover in two-page mode for PDF and CBZ. */
export function setSeparateCoverPage(enabled: boolean): boolean {
  const next = Boolean(enabled);
  if (next === separateCoverPage) {
    return separateCoverPage;
  }
  separateCoverPage = next;
  for (const listener of Array.from(separateCoverListeners)) {
    listener(separateCoverPage);
  }
  return separateCoverPage;
}

/** Toggles the separate cover page option on or off and returns the new state. */
export function toggleSeparateCoverPage(): boolean {
  return setSeparateCoverPage(!separateCoverPage);
}

/** Subscribes to separate cover page changes and returns an unsubscribe cleanup function. */
export function subscribeSeparateCoverPage(listener: SeparateCoverPageListener): () => void {
  separateCoverListeners.add(listener);
  return () => {
    separateCoverListeners.delete(listener);
  };
}

let bookGutterEnabled = true;
const gutterListeners = new Set<BookGutterListener>();

/** Returns true when the Apple Books-style center spine crease is enabled for this session. */
export function getBookGutterEnabled(): boolean {
  return bookGutterEnabled;
}

/** Updates the session-wide center spine crease setting and notifies active readers if it changed. */
export function setBookGutterEnabled(enabled: boolean): boolean {
  const next = Boolean(enabled);
  if (next === bookGutterEnabled) {
    return bookGutterEnabled;
  }
  bookGutterEnabled = next;
  for (const listener of Array.from(gutterListeners)) {
    listener(bookGutterEnabled);
  }
  return bookGutterEnabled;
}

/** Toggles the center spine crease on or off and returns the new state. */
export function toggleBookGutterEnabled(): boolean {
  return setBookGutterEnabled(!bookGutterEnabled);
}

/** Subscribes to center spine crease changes and returns an unsubscribe cleanup function. */
export function subscribeBookGutterEnabled(listener: BookGutterListener): () => void {
  gutterListeners.add(listener);
  return () => {
    gutterListeners.delete(listener);
  };
}

/**
 * Returns true when a page's natural dimensions are genuinely wider than tall,
 * allowing a small tolerance for floating-point rounding on square pages.
 */
export function isLandscapePage(
  width: number | null | undefined,
  height: number | null | undefined
): boolean {
  return Boolean(
    typeof width === "number" &&
      typeof height === "number" &&
      Number.isFinite(width) &&
      Number.isFinite(height) &&
      width > 0 &&
      height > 0 &&
      width > height * 1.001
  );
}

export interface SpreadLayout {
  spreads: number[][];
  pageToSpreadIndex: number[];
  hasPairs: boolean;
}

/**
 * Builds the spread table for a book.
 * Any landscape page always stands alone; page 0 (cover) also stands alone when
 * `separateCover` is true, while consecutive portrait pages pair cleanly in two-page mode.
 */
export function buildSpreadLayout(
  pageCount: number,
  twoPage: boolean,
  isLandscapeAt?: (pageIndex: number) => boolean,
  separateCover = true
): SpreadLayout {
  const count = Number.isFinite(pageCount) ? Math.max(0, Math.trunc(pageCount)) : 0;
  if (count <= 0) {
    return { spreads: [], pageToSpreadIndex: [], hasPairs: false };
  }

  const spreads: number[][] = [];
  const pageToSpreadIndex = new Array<number>(count).fill(0);

  if (!twoPage) {
    for (let i = 0; i < count; i += 1) {
      pageToSpreadIndex[i] = spreads.length;
      spreads.push([i]);
    }
    return { spreads, pageToSpreadIndex, hasPairs: false };
  }

  let i = 0;
  if (separateCover) {
    // Keep cover page 0 alone when Separate Cover is enabled.
    pageToSpreadIndex[0] = 0;
    spreads.push([0]);
    i = 1;
  }

  while (i < count) {
    const spreadIdx = spreads.length;
    if (isLandscapeAt?.(i)) {
      pageToSpreadIndex[i] = spreadIdx;
      spreads.push([i]);
      i += 1;
    } else if (i + 1 < count && !isLandscapeAt?.(i + 1)) {
      pageToSpreadIndex[i] = spreadIdx;
      pageToSpreadIndex[i + 1] = spreadIdx;
      spreads.push([i, i + 1]);
      i += 2;
    } else {
      pageToSpreadIndex[i] = spreadIdx;
      spreads.push([i]);
      i += 1;
    }
  }

  const hasPairs = spreads.some((group) => group.length === 2);
  return { spreads, pageToSpreadIndex, hasPairs };
}

/** Returns true if at least one pair of portrait pages can be shown side-by-side in two-page mode. */
export function hasPairableSpreads(
  pageCount: number,
  isLandscapeAt?: (pageIndex: number) => boolean,
  separateCover = true
): boolean {
  return buildSpreadLayout(pageCount, true, isLandscapeAt, separateCover).hasPairs;
}

function clampPageInLayout(pageIndex: number, layout: SpreadLayout): number {
  const count = layout.pageToSpreadIndex.length;
  if (count <= 0 || !Number.isFinite(pageIndex)) {
    return 0;
  }
  return Math.max(0, Math.min(count - 1, Math.trunc(pageIndex)));
}

/** O(1) lookup normalizing any 0-based page index to the leading page of its spread in `layout`. */
export function normalizeSpreadAnchorInLayout(pageIndex: number, layout: SpreadLayout): number {
  if (layout.spreads.length === 0 || layout.pageToSpreadIndex.length === 0) {
    return 0;
  }
  const clamped = clampPageInLayout(pageIndex, layout);
  const spreadIdx = layout.pageToSpreadIndex[clamped] ?? 0;
  return layout.spreads[spreadIdx]?.[0] ?? clamped;
}

/** O(1) lookup returning the 0-based page indices visible together on screen in `layout`. */
export function getSpreadPagesInLayout(pageIndex: number, layout: SpreadLayout): number[] {
  if (layout.spreads.length === 0 || layout.pageToSpreadIndex.length === 0) {
    return [];
  }
  const clamped = clampPageInLayout(pageIndex, layout);
  const spreadIdx = layout.pageToSpreadIndex[clamped] ?? 0;
  return [...(layout.spreads[spreadIdx] ?? [clamped])];
}

/** O(1) check returning true only when `pageIndex` is paired side-by-side in `layout`. */
export function isPairedPageInLayout(pageIndex: number, layout: SpreadLayout): boolean {
  if (layout.spreads.length === 0 || layout.pageToSpreadIndex.length === 0) {
    return false;
  }
  const clamped = clampPageInLayout(pageIndex, layout);
  const spreadIdx = layout.pageToSpreadIndex[clamped] ?? 0;
  return (layout.spreads[spreadIdx]?.length ?? 0) === 2;
}

/** O(1) step backward (-1) or forward (+1) to the leading page of the neighboring spread in `layout`. */
export function stepSpreadAnchorInLayout(
  currentAnchor: number,
  layout: SpreadLayout,
  delta: 1 | -1
): number {
  if (layout.spreads.length === 0 || layout.pageToSpreadIndex.length === 0) {
    return 0;
  }
  const clamped = clampPageInLayout(currentAnchor, layout);
  const spreadIdx = layout.pageToSpreadIndex[clamped] ?? 0;
  const targetSpreadIdx = Math.max(0, Math.min(layout.spreads.length - 1, spreadIdx + delta));
  return layout.spreads[targetSpreadIdx]?.[0] ?? clamped;
}

/** O(1) check returning true when stepping backward (-1) or forward (+1) moves to a new spread in `layout`. */
export function canStepSpreadInLayout(
  currentAnchor: number,
  layout: SpreadLayout,
  delta: 1 | -1
): boolean {
  if (layout.spreads.length <= 1 || layout.pageToSpreadIndex.length <= 1) {
    return false;
  }
  const clamped = clampPageInLayout(currentAnchor, layout);
  const spreadIdx = layout.pageToSpreadIndex[clamped] ?? 0;
  return delta > 0 ? spreadIdx < layout.spreads.length - 1 : spreadIdx > 0;
}

/**
 * Normalizes any 0-based page index to the leading page of its visible spread.
 * In two-page mode, landscape pages and (when `separateCover` is true) page 0 stay alone.
 */
export function normalizeSpreadAnchor(
  pageIndex: number,
  pageCount: number,
  twoPage: boolean,
  isLandscapeAt?: (pageIndex: number) => boolean,
  separateCover = true
): number {
  if (pageCount <= 0 || !Number.isFinite(pageIndex)) {
    return 0;
  }
  if (isLandscapeAt || !separateCover) {
    return normalizeSpreadAnchorInLayout(
      pageIndex,
      buildSpreadLayout(pageCount, twoPage, isLandscapeAt, separateCover)
    );
  }
  const clamped = Math.max(0, Math.min(pageCount - 1, Math.trunc(pageIndex)));
  if (!twoPage || clamped === 0) {
    return clamped;
  }
  return clamped % 2 === 1 ? clamped : clamped - 1;
}

/** Returns the 0-based page indices visible together on the screen for a given page. */
export function getSpreadPages(
  pageIndex: number,
  pageCount: number,
  twoPage: boolean,
  isLandscapeAt?: (pageIndex: number) => boolean,
  separateCover = true
): number[] {
  if (pageCount <= 0 || !Number.isFinite(pageIndex)) {
    return [];
  }
  if (isLandscapeAt || !separateCover) {
    return getSpreadPagesInLayout(
      pageIndex,
      buildSpreadLayout(pageCount, twoPage, isLandscapeAt, separateCover)
    );
  }
  const anchor = normalizeSpreadAnchor(pageIndex, pageCount, twoPage);
  if (!twoPage || anchor === 0) {
    return [anchor];
  }
  return anchor + 1 < pageCount ? [anchor, anchor + 1] : [anchor];
}

/** Returns true only when this page currently appears paired side-by-side with a partner page. */
export function isPairedSpreadPage(
  pageIndex: number,
  pageCount: number,
  twoPage: boolean,
  isLandscapeAt?: (pageIndex: number) => boolean,
  separateCover = true
): boolean {
  if (isLandscapeAt || !separateCover) {
    return isPairedPageInLayout(
      pageIndex,
      buildSpreadLayout(pageCount, twoPage, isLandscapeAt, separateCover)
    );
  }
  return twoPage && getSpreadPages(pageIndex, pageCount, true).length === 2;
}

/** Steps backward (-1) or forward (+1) by one single page or one spread. */
export function stepSpreadAnchor(
  currentAnchor: number,
  pageCount: number,
  twoPage: boolean,
  delta: 1 | -1,
  isLandscapeAt?: (pageIndex: number) => boolean,
  separateCover = true
): number {
  if (pageCount <= 1) {
    return 0;
  }
  if (isLandscapeAt || !separateCover) {
    return stepSpreadAnchorInLayout(
      currentAnchor,
      buildSpreadLayout(pageCount, twoPage, isLandscapeAt, separateCover),
      delta
    );
  }
  const anchor = normalizeSpreadAnchor(currentAnchor, pageCount, twoPage);
  if (!twoPage) {
    return Math.max(0, Math.min(pageCount - 1, anchor + delta));
  }
  if (delta > 0) {
    if (anchor === 0) {
      return Math.min(pageCount - 1, 1);
    }
    return anchor + 2 < pageCount ? anchor + 2 : anchor;
  }
  if (anchor <= 1) {
    return 0;
  }
  return anchor - 2;
}

/** Returns true when moving backward (-1) or forward (+1) lands on a different spread. */
export function canStepSpread(
  currentAnchor: number,
  pageCount: number,
  twoPage: boolean,
  delta: 1 | -1,
  isLandscapeAt?: (pageIndex: number) => boolean,
  separateCover = true
): boolean {
  if (pageCount <= 1) {
    return false;
  }
  if (isLandscapeAt || !separateCover) {
    return canStepSpreadInLayout(
      currentAnchor,
      buildSpreadLayout(pageCount, twoPage, isLandscapeAt, separateCover),
      delta
    );
  }
  const current = normalizeSpreadAnchor(currentAnchor, pageCount, twoPage);
  const next = stepSpreadAnchor(current, pageCount, twoPage, delta);
  return next !== current;
}

/** Outer padding around the reflowable EPUB book sheet, matching CBZ and PDF canvas wrappers. */
export const REFLOW_OUTER_PADDING_PX = 8;

/** Picks the first non-empty opaque CSS background color from candidates, else returns `fallback`. */
export function pickOpaqueBackgroundColor(
  candidates: Array<string | null | undefined>,
  fallback = "#ffffff"
): string {
  for (const candidate of candidates) {
    const trimmed = candidate?.trim();
    if (!trimmed) continue;
    const normalized = trimmed.toLowerCase();
    if (
      normalized === "transparent" ||
      normalized === "rgba(0, 0, 0, 0)" ||
      normalized === "rgba(0,0,0,0)"
    ) {
      continue;
    }
    return trimmed;
  }
  return fallback;
}

/**
 * Returns true when an `<svg preserveAspectRatio="none">` element is only wrapping bitmap
 * `<image>` artwork with a valid positive viewBox, so changing it to `xMidYMid meet`
 * prevents stretched book covers without altering vector diagrams or UI graphics.
 */
export function shouldPreserveSvgImageAspectRatio(options: {
  preserveAspectRatio: string | null | undefined;
  viewBox: string | null | undefined;
  hasImage: boolean;
  hasVectorShapes: boolean;
}): boolean {
  if (options.preserveAspectRatio?.trim().toLowerCase() !== "none") {
    return false;
  }
  if (!options.hasImage || options.hasVectorShapes) {
    return false;
  }
  const parts = options.viewBox?.trim().split(/[\s,]+/) ?? [];
  if (parts.length !== 4) {
    return false;
  }
  const nums = parts.map((part) => Number(part));
  return nums.every((n) => Number.isFinite(n)) && nums[2] > 0 && nums[3] > 0;
}

/** Formats visible 0-based page indices into a 1-based toolbar label (e.g. "2–3 / 10"). */
export function formatPageRangeLabel(visiblePages: number[], totalPages: number): string {
  if (totalPages <= 0 || visiblePages.length === 0) {
    return "0 / 0";
  }
  const valid = visiblePages
    .filter((idx) => Number.isFinite(idx))
    .map((idx) => Math.trunc(idx))
    .filter((idx) => idx >= 0 && idx < totalPages)
    .sort((a, b) => a - b);

  if (valid.length === 0) {
    return "0 / 0";
  }

  const first = valid[0] + 1;
  const last = valid[valid.length - 1] + 1;
  return first === last ? `${first} / ${totalPages}` : `${first}–${last} / ${totalPages}`;
}
