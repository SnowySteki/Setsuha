// Pure virtualized vertical document layout, scroll-window binary search,
// active-row sync, anchored zoom math, and render priority helpers for PDF Continuous scroll.
// Kept free of DOM and Tauri imports so Node unit tests can import it directly.

export const PDF_CONTINUOUS_ROW_GAP_PX = 16;
export const PDF_CONTINUOUS_OVERSCAN_ROWS = 1;
export const PDF_CONTINUOUS_MAX_IDLE_POOL_SLOTS = 8;
export const PDF_CONTINUOUS_MAX_ACTIVE_PATCHES = 4;
export const PDF_CONTINUOUS_FIT_SCROLL_RENDER_DELAY_MS = 48;
export const PDF_CONTINUOUS_ZOOM_SCROLL_RENDER_DELAY_MS = 160;
export const PDF_CONTINUOUS_SCROLL_SETTLE_IDLE_MS = 140;

const MIN_CONTINUOUS_FIT_ZOOM = 0.05;
const MAX_CONTINUOUS_FIT_ZOOM = 8.0;
const MIN_CONTINUOUS_MANUAL_ZOOM = 0.25;
const MAX_CONTINUOUS_MANUAL_ZOOM = 4.0;
const OVERFLOW_TOLERANCE_PX = 2;

export interface ContinuousPageDims {
  width: number;
  height: number;
}

export interface ContinuousSpreadLayoutLike {
  spreads: readonly (readonly number[])[];
}

export interface ContinuousPageSlotLayout {
  slotIndex: 0 | 1;
  rowIndex: number;
  pageIndex: number;
  dims: ContinuousPageDims;
  layoutMode: "single" | "spread";
  fitBounds: { width: number; height: number };
  fitKey: string;
  fitScale: number;
  cssScale: number;
  cssWidth: number;
  cssHeight: number;
  scaleKey: string;
  x: number;
  y: number;
  offsetX: number;
  offsetY: number;
}

export interface ContinuousRowLayout {
  rowIndex: number;
  pages: number[];
  isSpread: boolean;
  isUniformSpread: boolean;
  x: number;
  y: number;
  width: number;
  height: number;
  bottom: number;
  slots: ContinuousPageSlotLayout[];
}

export interface ContinuousDocumentLayout {
  rows: ContinuousRowLayout[];
  pageToRowIndex: number[];
  stageWidth: number;
  stageHeight: number;
  rowGap: number;
  effectiveFitScale: number;
}

export interface ContinuousVisibleWindow {
  visibleStartRow: number;
  visibleEndRow: number;
  overscanStartRow: number;
  overscanEndRow: number;
}

export interface ContinuousZoomAnchor {
  rowIndex: number;
  pageIndex: number;
  normX: number;
  normY: number;
  docRelX: number;
  docRelY: number;
}

export interface ContinuousZoomTarget {
  targetStageX: number;
  targetStageY: number;
  targetClientW: number;
  targetClientH: number;
  targetScrollLeft: number;
  targetScrollTop: number;
  targetFitsEntirely: boolean;
  targetHasHScroll: boolean;
  targetHasVScroll: boolean;
}

export interface BuildContinuousLayoutParams {
  spreadLayout: ContinuousSpreadLayoutLike;
  pageCount: number;
  getPageDims: (pageIndex: number) => ContinuousPageDims;
  singleFitBounds: { width: number; height: number };
  spreadFitBounds: { width: number; height: number };
  fitPage: boolean;
  manualZoom: number;
  dpr: number;
  rowGap?: number;
  spreadGap?: number;
  makeFitScaleKey: (
    mode: "single" | "spread",
    bounds: { width: number; height: number },
    dpr: number
  ) => string;
  makeManualScaleKey: (cssScale: number, dpr: number) => string;
}

function clampValue(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function sanitizeBounds(bounds: { width: number; height: number }): { width: number; height: number } {
  return {
    width: Math.max(120, Number.isFinite(bounds.width) ? bounds.width : 120),
    height: Math.max(120, Number.isFinite(bounds.height) ? bounds.height : 120),
  };
}

function sanitizeDims(dims: ContinuousPageDims | null | undefined): ContinuousPageDims {
  const w = dims && Number.isFinite(dims.width) && dims.width > 0 ? dims.width : 612;
  const h = dims && Number.isFinite(dims.height) && dims.height > 0 ? dims.height : 792;
  return { width: w, height: h };
}

/**
 * Builds the stacked vertical row layout for PDF Continuous scroll, reusing Paged mode's
 * spread groupings (`buildSpreadLayout`) and Fit bounds so Fit caches share across modes.
 */
export function buildPdfContinuousLayout(
  params: BuildContinuousLayoutParams
): ContinuousDocumentLayout {
  const count = Number.isFinite(params.pageCount) ? Math.max(0, Math.trunc(params.pageCount)) : 0;
  const rowGap =
    typeof params.rowGap === "number" && Number.isFinite(params.rowGap) && params.rowGap >= 0
      ? params.rowGap
      : PDF_CONTINUOUS_ROW_GAP_PX;
  const spreadGap =
    typeof params.spreadGap === "number" && Number.isFinite(params.spreadGap) && params.spreadGap >= 0
      ? params.spreadGap
      : 0;
  const singleBounds = sanitizeBounds(params.singleFitBounds);
  const spreadBounds = sanitizeBounds(params.spreadFitBounds);
  const singleFitKey = params.makeFitScaleKey("single", singleBounds, params.dpr);
  const spreadFitKey = params.makeFitScaleKey("spread", spreadBounds, params.dpr);
  const clampedManual = clampValue(
    Number.isFinite(params.manualZoom) ? params.manualZoom : 1.0,
    MIN_CONTINUOUS_MANUAL_ZOOM,
    MAX_CONTINUOUS_MANUAL_ZOOM
  );
  const manualScaleKey = params.fitPage ? "" : params.makeManualScaleKey(clampedManual, params.dpr);

  const rows: ContinuousRowLayout[] = [];
  const pageToRowIndex = new Array<number>(count).fill(0);
  if (count === 0 || params.spreadLayout.spreads.length === 0) {
    return {
      rows,
      pageToRowIndex,
      stageWidth: 0,
      stageHeight: 0,
      rowGap,
      effectiveFitScale: 1.0,
    };
  }

  let cursorY = 0;
  let maxRowWidth = 0;
  let minFitScale = Number.POSITIVE_INFINITY;

  for (const spread of params.spreadLayout.spreads) {
    if (!spread || spread.length === 0) continue;
    const rowIndex = rows.length;
    const pages = spread.slice(0, 2);
    const isSpread = pages.length === 2;
    const layoutMode: "single" | "spread" = isSpread ? "spread" : "single";
    const fitBounds = isSpread ? spreadBounds : singleBounds;
    const fitKey = isSpread ? spreadFitKey : singleFitKey;

    const slotLayouts: ContinuousPageSlotLayout[] = [];
    for (let sIdx = 0; sIdx < pages.length; sIdx += 1) {
      const pageIndex = pages[sIdx];
      if (pageIndex >= 0 && pageIndex < count) {
        pageToRowIndex[pageIndex] = rowIndex;
      }
      const dims = sanitizeDims(params.getPageDims(pageIndex));
      const fitScale = clampValue(
        Math.min(fitBounds.width / dims.width, fitBounds.height / dims.height),
        MIN_CONTINUOUS_FIT_ZOOM,
        MAX_CONTINUOUS_FIT_ZOOM
      );
      minFitScale = Math.min(minFitScale, fitScale);

      const cssScale = params.fitPage ? fitScale : clampedManual;
      const cssWidth = params.fitPage
        ? Math.max(1, Math.min(fitBounds.width, Math.floor(dims.width * cssScale)))
        : Math.max(1, Math.round(dims.width * cssScale));
      const cssHeight = params.fitPage
        ? Math.max(1, Math.min(fitBounds.height, Math.floor(dims.height * cssScale)))
        : Math.max(1, Math.round(dims.height * cssScale));

      slotLayouts.push({
        slotIndex: sIdx as 0 | 1,
        rowIndex,
        pageIndex,
        dims,
        layoutMode,
        fitBounds,
        fitKey,
        fitScale,
        cssScale,
        cssWidth,
        cssHeight,
        scaleKey: params.fitPage ? fitKey : manualScaleKey,
        x: 0,
        y: cursorY,
        offsetX: 0,
        offsetY: 0,
      });
    }

    const rowWidth =
      slotLayouts.length === 2
        ? slotLayouts[0].cssWidth + spreadGap + slotLayouts[1].cssWidth
        : slotLayouts[0].cssWidth;
    const rowHeight =
      slotLayouts.length === 2
        ? Math.max(slotLayouts[0].cssHeight, slotLayouts[1].cssHeight)
        : slotLayouts[0].cssHeight;
    const isUniformSpread =
      slotLayouts.length === 2 &&
      Math.abs(slotLayouts[0].cssHeight - slotLayouts[1].cssHeight) <= 1;

    slotLayouts[0].offsetX = 0;
    slotLayouts[0].offsetY = Math.round((rowHeight - slotLayouts[0].cssHeight) / 2);
    if (slotLayouts.length === 2) {
      slotLayouts[1].offsetX = slotLayouts[0].cssWidth + spreadGap;
      slotLayouts[1].offsetY = Math.round((rowHeight - slotLayouts[1].cssHeight) / 2);
    }

    maxRowWidth = Math.max(maxRowWidth, rowWidth);
    const bottom = cursorY + rowHeight;
    rows.push({
      rowIndex,
      pages: [...pages],
      isSpread,
      isUniformSpread,
      x: 0,
      y: cursorY,
      width: rowWidth,
      height: rowHeight,
      bottom,
      slots: slotLayouts,
    });
    cursorY = bottom + rowGap;
  }

  for (const row of rows) {
    row.x = Math.round((maxRowWidth - row.width) / 2);
    for (const slot of row.slots) {
      slot.x = row.x + slot.offsetX;
      slot.y = row.y + slot.offsetY;
    }
  }

  const stageHeight = rows.length > 0 ? rows[rows.length - 1].bottom : 0;
  return {
    rows,
    pageToRowIndex,
    stageWidth: maxRowWidth,
    stageHeight,
    rowGap,
    effectiveFitScale: Number.isFinite(minFitScale) ? minFitScale : 1.0,
  };
}

/**
 * Binary-searches sorted continuous rows for the visible range plus `overscanRows`
 * using `stageY` (viewport-relative stage top) so centered short docs and tall docs match.
 */
export function findVisibleContinuousRows(
  layout: ContinuousDocumentLayout,
  stageY: number,
  clientHeight: number,
  overscanRows = PDF_CONTINUOUS_OVERSCAN_ROWS
): ContinuousVisibleWindow {
  const rows = layout.rows;
  if (rows.length === 0 || clientHeight <= 0) {
    return {
      visibleStartRow: 0,
      visibleEndRow: -1,
      overscanStartRow: 0,
      overscanEndRow: -1,
    };
  }

  const visTop = -stageY;
  const visBottom = clientHeight - stageY;

  let lo = 0;
  let hi = rows.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (rows[mid].bottom > visTop) {
      hi = mid;
    } else {
      lo = mid + 1;
    }
  }
  const start = lo;
  if (start >= rows.length || rows[start].y >= visBottom) {
    return {
      visibleStartRow: 0,
      visibleEndRow: -1,
      overscanStartRow: 0,
      overscanEndRow: -1,
    };
  }

  let endLo = start;
  let endHi = rows.length - 1;
  let end = start;
  while (endLo <= endHi) {
    const mid = (endLo + endHi) >>> 1;
    if (rows[mid].y < visBottom) {
      end = mid;
      endLo = mid + 1;
    } else {
      endHi = mid - 1;
    }
  }

  const safeOverscan = Math.max(0, Math.floor(overscanRows));
  return {
    visibleStartRow: start,
    visibleEndRow: end,
    overscanStartRow: Math.max(0, start - safeOverscan),
    overscanEndRow: Math.min(rows.length - 1, end + safeOverscan),
  };
}

/**
 * Picks the active row for page-indicator/TOC/thumbnail/progress sync: snaps cleanly to
 * the first/last row at scroll extremes and otherwise selects maximum viewport overlap.
 */
export function findActiveContinuousRow(
  layout: ContinuousDocumentLayout,
  stageY: number,
  clientHeight: number,
  scrollTop: number,
  maxScrollTop: number
): number {
  const rows = layout.rows;
  if (rows.length === 0) return -1;
  if (rows.length === 1 || scrollTop <= 2) return 0;
  if (maxScrollTop > 2 && scrollTop >= maxScrollTop - 2) {
    return rows.length - 1;
  }

  const win = findVisibleContinuousRows(layout, stageY, clientHeight, 0);
  const visTop = -stageY;
  const visBottom = clientHeight - stageY;
  const readingAnchorY = visTop + clientHeight * 0.35;

  if (win.visibleEndRow < win.visibleStartRow) {
    const centerY = visTop + clientHeight * 0.5;
    let nearestIdx = 0;
    let nearestDist = Number.POSITIVE_INFINITY;
    for (let i = 0; i < rows.length; i += 1) {
      const row = rows[i];
      const dist =
        centerY < row.y ? row.y - centerY : centerY > row.bottom ? centerY - row.bottom : 0;
      if (dist < nearestDist) {
        nearestDist = dist;
        nearestIdx = i;
      }
    }
    return nearestIdx;
  }

  let bestRow = win.visibleStartRow;
  let bestOverlap = -1;
  let bestAnchorDist = Number.POSITIVE_INFINITY;

  for (let i = win.visibleStartRow; i <= win.visibleEndRow; i += 1) {
    const row = rows[i];
    const overlap = Math.min(visBottom, row.bottom) - Math.max(visTop, row.y);
    const rowCenterY = row.y + row.height * 0.5;
    const anchorDist = Math.abs(rowCenterY - readingAnchorY);
    if (
      overlap > bestOverlap + 2 ||
      (Math.abs(overlap - bestOverlap) <= 2 && anchorDist < bestAnchorDist)
    ) {
      bestOverlap = overlap;
      bestAnchorDist = anchorDist;
      bestRow = i;
    }
  }

  return bestRow;
}

/** Computes the clamped `scrollTop` that aligns `pageIndex`'s row at the top of the viewport. */
export function computeContinuousScrollTopForPage(
  layout: ContinuousDocumentLayout,
  pageIndex: number,
  clientHeight: number,
  viewportPadding: number
): number {
  if (layout.rows.length === 0 || layout.pageToRowIndex.length === 0) {
    return 0;
  }
  const maxScrollTop = Math.max(0, layout.stageHeight + viewportPadding - clientHeight);
  if (maxScrollTop <= 0) return 0;

  const clampedPage = clampValue(Math.trunc(pageIndex), 0, layout.pageToRowIndex.length - 1);
  const rowIndex = layout.pageToRowIndex[clampedPage] ?? 0;
  const row = layout.rows[rowIndex];
  if (!row) return 0;

  return clampValue(row.y, 0, maxScrollTop);
}

/** Computes clamped `{ scrollLeft, scrollTop }` centering a normalized search match rect. */
export function computeContinuousMatchScrollTarget(params: {
  layout: ContinuousDocumentLayout;
  pageIndex: number;
  rects: ReadonlyArray<{ x: number; y: number; width: number; height: number }>;
  clientWidth: number;
  clientHeight: number;
  viewportPadding: number;
  currentScrollLeft: number;
  currentScrollTop: number;
}): { scrollLeft: number; scrollTop: number } | null {
  const { layout, pageIndex, rects, clientWidth, clientHeight, viewportPadding } = params;
  if (rects.length === 0 || layout.rows.length === 0 || layout.pageToRowIndex.length === 0) {
    return null;
  }
  const clampedPage = clampValue(Math.trunc(pageIndex), 0, layout.pageToRowIndex.length - 1);
  const row = layout.rows[layout.pageToRowIndex[clampedPage] ?? 0];
  const slot = row?.slots.find((s) => s.pageIndex === clampedPage);
  if (!slot) return null;

  let minX = 1;
  let minY = 1;
  let maxX = 0;
  let maxY = 0;
  for (const r of rects) {
    minX = Math.min(minX, r.x);
    minY = Math.min(minY, r.y);
    maxX = Math.max(maxX, r.x + r.width);
    maxY = Math.max(maxY, r.y + r.height);
  }

  const pad = viewportPadding / 2;
  const maxLeft = Math.max(0, layout.stageWidth + viewportPadding - clientWidth);
  const maxTop = Math.max(0, layout.stageHeight + viewportPadding - clientHeight);

  const matchCenterX = pad + slot.x + (minX + maxX) * 0.5 * slot.cssWidth;
  const matchCenterY = pad + slot.y + (minY + maxY) * 0.5 * slot.cssHeight;

  return {
    scrollLeft: maxLeft > 0 ? clampValue(matchCenterX - clientWidth * 0.5, 0, maxLeft) : params.currentScrollLeft,
    scrollTop: maxTop > 0 ? clampValue(matchCenterY - clientHeight * 0.5, 0, maxTop) : params.currentScrollTop,
  };
}

/**
 * Resolves the exact page and normalized point under `(anchorVpX, anchorVpY)` in Continuous
 * mode so anchored zooming keeps text under the cursor or pinch midpoint stationary.
 */
export function computeContinuousZoomAnchor(
  layout: ContinuousDocumentLayout,
  stageX: number,
  stageY: number,
  anchorVpX: number,
  anchorVpY: number
): ContinuousZoomAnchor | null {
  if (layout.rows.length === 0) return null;
  const docX = anchorVpX - stageX;
  const docY = anchorVpY - stageY;

  let rowIdx = 0;
  if (docY <= layout.rows[0].y) {
    rowIdx = 0;
  } else if (docY >= layout.rows[layout.rows.length - 1].bottom) {
    rowIdx = layout.rows.length - 1;
  } else {
    let lo = 0;
    let hi = layout.rows.length - 1;
    let found = false;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      const row = layout.rows[mid];
      if (docY < row.y) {
        hi = mid - 1;
      } else if (docY > row.bottom) {
        lo = mid + 1;
      } else {
        rowIdx = mid;
        found = true;
        break;
      }
    }
    if (!found && lo > hi && lo < layout.rows.length && hi >= 0 && docY > layout.rows[hi].bottom) {
      const prevGap = docY - layout.rows[hi].bottom;
      const nextGap = layout.rows[lo].y - docY;
      rowIdx = prevGap <= nextGap ? hi : lo;
    }
  }

  const row = layout.rows[rowIdx];
  if (!row || row.slots.length === 0) return null;

  let chosenSlot = row.slots[0];
  if (row.slots.length === 2) {
    const firstRight = row.slots[0].x + row.slots[0].cssWidth;
    if (docX > firstRight) {
      chosenSlot = row.slots[1];
    }
  }

  const normX = chosenSlot.cssWidth > 0 ? clampValue((docX - chosenSlot.x) / chosenSlot.cssWidth, 0, 1) : 0.5;
  const normY = chosenSlot.cssHeight > 0 ? clampValue((docY - chosenSlot.y) / chosenSlot.cssHeight, 0, 1) : 0.5;

  return {
    rowIndex: rowIdx,
    pageIndex: chosenSlot.pageIndex,
    normX,
    normY,
    docRelX: layout.stageWidth > 0 ? clampValue(docX / layout.stageWidth, 0, 1) : 0.5,
    docRelY: layout.stageHeight > 0 ? clampValue(docY / layout.stageHeight, 0, 1) : 0.5,
  };
}

/**
 * Computes destination scrollbars, scroll offsets, and stage origin for Continuous mode
 * without locking vertical scroll when the stacked document exceeds viewport height.
 */
export function computeContinuousZoomTarget(params: {
  vpOuterW: number;
  vpOuterH: number;
  viewportPadding: number;
  scrollbarThickness: number;
  targetLayout: ContinuousDocumentLayout;
  anchor: ContinuousZoomAnchor | null;
  anchorVpX: number;
  anchorVpY: number;
}): ContinuousZoomTarget {
  const safeOuterW = Math.max(1, params.vpOuterW);
  const safeOuterH = Math.max(1, params.vpOuterH);
  const sb = Math.max(0, params.scrollbarThickness);
  const targetW = params.targetLayout.stageWidth;
  const targetH = params.targetLayout.stageHeight;

  const fitsEntirely =
    targetW <= safeOuterW + OVERFLOW_TOLERANCE_PX &&
    targetH <= safeOuterH + OVERFLOW_TOLERANCE_PX;

  let hasVScroll = false;
  let hasHScroll = false;
  if (!fitsEntirely) {
    hasVScroll = targetH > safeOuterH + OVERFLOW_TOLERANCE_PX;
    hasHScroll = targetW > safeOuterW + OVERFLOW_TOLERANCE_PX;
    if (sb > 0) {
      if (hasVScroll && targetW > safeOuterW - sb + OVERFLOW_TOLERANCE_PX) {
        hasHScroll = true;
      }
      if (hasHScroll && targetH > safeOuterH - sb + OVERFLOW_TOLERANCE_PX) {
        hasVScroll = true;
      }
    }
  }

  const clientW = Math.max(1, safeOuterW - (hasVScroll ? sb : 0));
  const clientH = Math.max(1, safeOuterH - (hasHScroll ? sb : 0));
  const pad = params.viewportPadding / 2;

  let targetPointX = (params.anchor?.docRelX ?? 0.5) * targetW;
  let targetPointY = (params.anchor?.docRelY ?? 0.5) * targetH;
  if (params.anchor && params.targetLayout.pageToRowIndex.length > 0) {
    const pIdx = clampValue(
      params.anchor.pageIndex,
      0,
      params.targetLayout.pageToRowIndex.length - 1
    );
    const targetRow = params.targetLayout.rows[params.targetLayout.pageToRowIndex[pIdx] ?? 0];
    const targetSlot = targetRow?.slots.find((s) => s.pageIndex === pIdx);
    if (targetSlot) {
      targetPointX = targetSlot.x + params.anchor.normX * targetSlot.cssWidth;
      targetPointY = targetSlot.y + params.anchor.normY * targetSlot.cssHeight;
    }
  }

  let targetScrollLeft = 0;
  let targetStageX: number;
  if (fitsEntirely || !hasHScroll) {
    targetStageX = (clientW - targetW) / 2;
  } else {
    const maxScrollLeft = Math.max(0, targetW + params.viewportPadding - clientW);
    targetScrollLeft = clampValue(pad + targetPointX - params.anchorVpX, 0, maxScrollLeft);
    targetStageX = pad - targetScrollLeft;
  }

  let targetScrollTop = 0;
  let targetStageY: number;
  if (fitsEntirely || !hasVScroll) {
    targetStageY = (clientH - targetH) / 2;
  } else {
    const maxScrollTop = Math.max(0, targetH + params.viewportPadding - clientH);
    targetScrollTop = clampValue(pad + targetPointY - params.anchorVpY, 0, maxScrollTop);
    targetStageY = pad - targetScrollTop;
  }

  return {
    targetStageX,
    targetStageY,
    targetClientW: clientW,
    targetClientH: clientH,
    targetScrollLeft,
    targetScrollTop,
    targetFitsEntirely: fitsEntirely,
    targetHasHScroll: hasHScroll,
    targetHasVScroll: hasVScroll,
  };
}

export interface ProjectedContinuousGlRow {
  row: ContinuousRowLayout;
  slots: Array<{
    slot: ContinuousPageSlotLayout;
    x: number;
    y: number;
    width: number;
    height: number;
  }>;
}

/**
 * Projects visible rows from `targetLayout` at the mid-glide GPU zoom size and stage origin
 * with zero DOM layout reads so WebGL2 zoom glides stay smooth at 4K.
 */
export function projectContinuousGlZoomRows(params: {
  layout: ContinuousDocumentLayout;
  stageX: number;
  stageY: number;
  stageWidth: number;
  stageHeight: number;
  clientHeight: number;
}): ProjectedContinuousGlRow[] {
  const { layout, stageX, stageY, stageWidth, stageHeight, clientHeight } = params;
  if (layout.rows.length === 0 || layout.stageWidth <= 0 || layout.stageHeight <= 0) {
    return [];
  }
  const sx = stageWidth / layout.stageWidth;
  const sy = stageHeight / layout.stageHeight;

  // Map viewport [0, clientHeight] back into targetLayout coordinates to pick visible rows in O(log N).
  const unscaledStageY = sy > 0 ? stageY / sy : stageY;
  const unscaledClientH = sy > 0 ? clientHeight / sy : clientHeight;
  const win = findVisibleContinuousRows(layout, unscaledStageY, unscaledClientH, 0);
  if (win.visibleEndRow < win.visibleStartRow) {
    return [];
  }

  const out: ProjectedContinuousGlRow[] = [];
  for (let rIdx = win.visibleStartRow; rIdx <= win.visibleEndRow; rIdx += 1) {
    const row = layout.rows[rIdx];
    out.push({
      row,
      slots: row.slots.map((slot) => ({
        slot,
        x: stageX + slot.x * sx,
        y: stageY + slot.y * sy,
        width: slot.cssWidth * sx,
        height: slot.cssHeight * sy,
      })),
    });
  }
  return out;
}

/**
 * Orders visible and overscan pages center-out from `activeRowIndex` so the page nearest
 * the reader's gaze renders first, followed by scroll-ahead overscan rows.
 */
export function prioritizeContinuousRenderPages(params: {
  layout: ContinuousDocumentLayout;
  window: ContinuousVisibleWindow;
  activeRowIndex: number;
  scrollDirection: 1 | -1;
}): number[] {
  const { layout, window: win, activeRowIndex, scrollDirection } = params;
  if (layout.rows.length === 0 || win.overscanEndRow < win.overscanStartRow) {
    return [];
  }

  const orderedRows: number[] = [];
  const seenRows = new Set<number>();

  if (win.visibleEndRow >= win.visibleStartRow) {
    const clampedCenter = clampValue(activeRowIndex, win.visibleStartRow, win.visibleEndRow);
    const maxOffset = Math.max(
      clampedCenter - win.visibleStartRow,
      win.visibleEndRow - clampedCenter
    );
    for (let offset = 0; offset <= maxOffset; offset += 1) {
      const forward = clampedCenter + offset * scrollDirection;
      if (forward >= win.visibleStartRow && forward <= win.visibleEndRow && !seenRows.has(forward)) {
        seenRows.add(forward);
        orderedRows.push(forward);
      }
      if (offset > 0) {
        const backward = clampedCenter - offset * scrollDirection;
        if (backward >= win.visibleStartRow && backward <= win.visibleEndRow && !seenRows.has(backward)) {
          seenRows.add(backward);
          orderedRows.push(backward);
        }
      }
    }
  }

  // Ahead overscan rows before trailing overscan rows.
  const aheadStart = scrollDirection > 0 ? win.visibleEndRow + 1 : win.visibleStartRow - 1;
  const aheadEnd = scrollDirection > 0 ? win.overscanEndRow : win.overscanStartRow;
  for (let r = aheadStart; scrollDirection > 0 ? r <= aheadEnd : r >= aheadEnd; r += scrollDirection) {
    if (r >= 0 && r < layout.rows.length && !seenRows.has(r)) {
      seenRows.add(r);
      orderedRows.push(r);
    }
  }

  for (let r = win.overscanStartRow; r <= win.overscanEndRow; r += 1) {
    if (!seenRows.has(r)) {
      seenRows.add(r);
      orderedRows.push(r);
    }
  }

  const out: number[] = [];
  const seenPages = new Set<number>();
  for (const rIdx of orderedRows) {
    const row = layout.rows[rIdx];
    if (!row) continue;
    for (const p of row.pages) {
      if (!seenPages.has(p)) {
        seenPages.add(p);
        out.push(p);
      }
    }
  }
  return out;
}

/**
 * Returns true when a middle-click in Continuous mode should pass through to WebView2's
 * built-in Windows autoscrolling instead of starting Paged drag-pan.
 */
export function shouldUseNativeMiddleClickAutoscroll(params: {
  isContinuousMode: boolean;
  button: number;
  isScrollbarHit: boolean;
}): boolean {
  return params.isContinuousMode && params.button === 1 && !params.isScrollbarHit;
}

export const PDF_OVERLAY_SCROLLBAR_MIN_THUMB_PX = 32;

export interface ContinuousZoomStartProjection {
  startW: number;
  startH: number;
  startScreenX: number;
  startScreenY: number;
}

/**
 * Re-projects a Continuous zoom camera's starting frame onto `targetLayout` so the anchored
 * page starts at its exact pre-zoom visual size and screen pixel position even when row gaps
 * or Fit-scale ratios differ from `prevLayout`.
 */
export function computeContinuousZoomStartProjection(params: {
  prevLayout: ContinuousDocumentLayout;
  targetLayout: ContinuousDocumentLayout;
  anchor: ContinuousZoomAnchor | null;
  anchorVpX: number;
  anchorVpY: number;
  currentStageW: number;
  currentStageH: number;
  currentStageX: number;
  currentStageY: number;
}): ContinuousZoomStartProjection {
  const {
    prevLayout,
    targetLayout,
    anchor,
    currentStageW,
    currentStageH,
    currentStageX,
    currentStageY,
  } = params;

  const fallback: ContinuousZoomStartProjection = {
    startW: Math.max(1, currentStageW),
    startH: Math.max(1, currentStageH),
    startScreenX: currentStageX,
    startScreenY: currentStageY,
  };

  if (
    !anchor ||
    prevLayout.rows.length === 0 ||
    targetLayout.rows.length === 0 ||
    prevLayout.pageToRowIndex.length === 0 ||
    targetLayout.pageToRowIndex.length === 0
  ) {
    return fallback;
  }

  const prevPage = clampValue(anchor.pageIndex, 0, prevLayout.pageToRowIndex.length - 1);
  const targetPage = clampValue(anchor.pageIndex, 0, targetLayout.pageToRowIndex.length - 1);
  const prevRow = prevLayout.rows[prevLayout.pageToRowIndex[prevPage] ?? 0];
  const targetRow = targetLayout.rows[targetLayout.pageToRowIndex[targetPage] ?? 0];
  const prevSlot = prevRow?.slots.find((s) => s.pageIndex === prevPage);
  const targetSlot = targetRow?.slots.find((s) => s.pageIndex === targetPage);
  if (
    !prevSlot ||
    !targetSlot ||
    prevSlot.cssWidth <= 0 ||
    prevSlot.cssHeight <= 0 ||
    targetSlot.cssWidth <= 0 ||
    targetSlot.cssHeight <= 0 ||
    targetLayout.stageWidth <= 0 ||
    targetLayout.stageHeight <= 0
  ) {
    return fallback;
  }

  const prevScaleX = prevLayout.stageWidth > 0 ? currentStageW / prevLayout.stageWidth : 1;
  const prevScaleY = prevLayout.stageHeight > 0 ? currentStageH / prevLayout.stageHeight : 1;
  const visSlotW = prevSlot.cssWidth * prevScaleX;
  const visSlotH = prevSlot.cssHeight * prevScaleY;

  const sx = visSlotW / targetSlot.cssWidth;
  const sy = visSlotH / targetSlot.cssHeight;
  const curAnchorX = currentStageX + (prevSlot.x + anchor.normX * prevSlot.cssWidth) * prevScaleX;
  const curAnchorY = currentStageY + (prevSlot.y + anchor.normY * prevSlot.cssHeight) * prevScaleY;
  const targetAnchorX = targetSlot.x + anchor.normX * targetSlot.cssWidth;
  const targetAnchorY = targetSlot.y + anchor.normY * targetSlot.cssHeight;

  return {
    startW: Math.max(1, targetLayout.stageWidth * sx),
    startH: Math.max(1, targetLayout.stageHeight * sy),
    startScreenX: curAnchorX - targetAnchorX * sx,
    startScreenY: curAnchorY - targetAnchorY * sy,
  };
}

export interface OverlayScrollbarMetrics {
  visible: boolean;
  thumbSize: number;
  thumbOffset: number;
  trackTravel: number;
  maxScroll: number;
}

/** Computes floating overlay scrollbar thumb size and travel offset with 0px layout shift. */
export function computeOverlayScrollbarMetrics(params: {
  clientSize: number;
  scrollSize: number;
  scrollOffset: number;
  trackLength: number;
  minThumbSize?: number;
}): OverlayScrollbarMetrics {
  if (
    params.clientSize <= 0 ||
    params.trackLength <= 0 ||
    params.scrollSize <= params.clientSize + 1
  ) {
    return {
      visible: false,
      thumbSize: 0,
      thumbOffset: 0,
      trackTravel: 0,
      maxScroll: 0,
    };
  }

  const maxScroll = Math.max(0, params.scrollSize - params.clientSize);
  const minThumb = Math.min(
    params.trackLength,
    params.minThumbSize ?? PDF_OVERLAY_SCROLLBAR_MIN_THUMB_PX
  );
  const thumbSize = clampValue(
    Math.round((params.clientSize / params.scrollSize) * params.trackLength),
    minThumb,
    params.trackLength
  );
  const trackTravel = Math.max(0, params.trackLength - thumbSize);
  const ratio = maxScroll > 0 ? clampValue(params.scrollOffset / maxScroll, 0, 1) : 0;

  return {
    visible: true,
    thumbSize,
    thumbOffset: trackTravel * ratio,
    trackTravel,
    maxScroll,
  };
}

/** Maps a floating overlay scrollbar thumb offset back to a clamped viewport scroll position. */
export function computeScrollOffsetFromOverlayThumb(params: {
  thumbOffset: number;
  trackTravel: number;
  maxScroll: number;
}): number {
  if (params.trackTravel <= 0 || params.maxScroll <= 0) {
    return 0;
  }
  return clampValue((params.thumbOffset / params.trackTravel) * params.maxScroll, 0, params.maxScroll);
}

/**
 * Bounds each full-page zoomed Continuous render so all simultaneously visible pages stay
 * comfortably inside WebView2's zoom cache ceiling without evicting one another while scrolling.
 */
export function computeContinuousZoomMaxPagePixels(params: {
  baseMaxFullPixels: number;
  maxZoomCacheBytes: number;
  isSpread: boolean;
  visiblePageCount: number;
}): number {
  const minFloor = 2_000_000;
  const ceiling = Math.max(minFloor, Math.floor(params.baseMaxFullPixels));
  const rawVisible = Number.isFinite(params.visiblePageCount) ? Math.trunc(params.visiblePageCount) : 1;
  // Keep at least 4 spread (or 2 single) slots reserved so row-boundary transitions never flap tiers.
  const effectiveSlots = Math.max(params.isSpread ? 4 : 2, rawVisible);
  const maxBytesPerPage = Math.floor((Math.max(0, params.maxZoomCacheBytes) * 0.85) / effectiveSlots);
  const budgetPixels = Math.floor(maxBytesPerPage / 4);
  return clampValue(budgetPixels, minFloor, ceiling);
}

/**
 * Stops an active smooth-scroll chase loop if the viewport scroll position was moved
 * externally (for example by dragging a scrollbar thumb or Chromium autoscroll).
 */
export function shouldCancelSmoothScrollForExternalChange(params: {
  lastAppliedLeft: number | null;
  lastAppliedTop: number | null;
  currentLeft: number;
  currentTop: number;
  tolerancePx?: number;
}): boolean {
  if (params.lastAppliedLeft === null || params.lastAppliedTop === null) {
    return false;
  }
  const tol = params.tolerancePx ?? 2;
  return (
    Math.abs(params.currentLeft - params.lastAppliedLeft) > tol ||
    Math.abs(params.currentTop - params.lastAppliedTop) > tol
  );
}

/**
 * Avoids drawing the same 4K WebGL2 Continuous frame twice when smooth-scroll or overlay
 * scrollbar code already rendered the new scroll position right before the native `scroll` event.
 */
export function shouldDrawContinuousWebGlOnScroll(params: {
  immediateRender: boolean;
  glRenderDirty: boolean;
  scrollLeft: number;
  scrollTop: number;
  lastRenderedLeft: number;
  lastRenderedTop: number;
}): boolean {
  return (
    params.immediateRender ||
    params.glRenderDirty ||
    Math.abs(params.scrollLeft - params.lastRenderedLeft) > 0.01 ||
    Math.abs(params.scrollTop - params.lastRenderedTop) > 0.01
  );
}

/**
 * Picks the lowest-priority non-protected zoomed Continuous page key to evict first
 * (trailing behind-direction pages > 2 away, then farthest distance, breaking ties by oldest).
 */
export function selectContinuousZoomEvictionKey(params: {
  entries: ReadonlyArray<{ key: string; pageIndex: number }>;
  protectedPages: ReadonlySet<number>;
  currentPageIndex: number;
  scrollDirection: 1 | -1;
}): string | undefined {
  let victimKey: string | undefined;
  let worstBehindTail = -1;
  let worstDist = -1;
  let worstBehind = -1;

  for (const entry of params.entries) {
    if (params.protectedPages.has(entry.pageIndex)) continue;
    const delta = entry.pageIndex - params.currentPageIndex;
    const dist = Math.abs(delta);
    const isBehind = delta * params.scrollDirection < 0 ? 1 : 0;
    const isBehindTail = isBehind === 1 && dist > 2 ? 1 : 0;

    if (
      victimKey === undefined ||
      isBehindTail > worstBehindTail ||
      (isBehindTail === worstBehindTail &&
        (dist > worstDist || (dist === worstDist && isBehind > worstBehind)))
    ) {
      victimKey = entry.key;
      worstBehindTail = isBehindTail;
      worstDist = dist;
      worstBehind = isBehind;
    }
  }

  return victimKey;
}

/** Uses a brisk delay for cached Fit pages and a slightly longer settle wait for heavy zoom renders. */
export function computeContinuousScrollRenderDelayMs(fitPage: boolean): number {
  return fitPage
    ? PDF_CONTINUOUS_FIT_SCROLL_RENDER_DELAY_MS
    : PDF_CONTINUOUS_ZOOM_SCROLL_RENDER_DELAY_MS;
}
