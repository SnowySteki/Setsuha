// Pure responsive grid layout, row virtualization, scroll targeting, and keyboard
// navigation helpers for the full-window Thumbnail Overview mode.

export const OVERVIEW_PADDING_X_PX = 24;
export const OVERVIEW_PADDING_Y_PX = 20;
export const OVERVIEW_GAP_PX = 16;
export const OVERVIEW_SINGLE_MIN_COL_PX = 168;
export const OVERVIEW_PAIRED_MIN_COL_PX = 236;
export const OVERVIEW_SINGLE_ROW_HEIGHT_PX = 232;
export const OVERVIEW_PAIRED_ROW_HEIGHT_PX = 208;
export const OVERVIEW_SINGLE_MAX_COLS = 10;
export const OVERVIEW_PAIRED_MAX_COLS = 7;
export const OVERVIEW_MAX_CARD_HEIGHT_SCALE = 1.35;
export const OVERVIEW_LANDSCAPE_ASPECT_THRESHOLD = 1.001;
export const OVERVIEW_OVERSCAN_ROWS = 2;
export const OVERVIEW_CARD_PADDING_X_PX = 16;
export const OVERVIEW_CARD_CHROME_Y_PX = 36;
export const OVERVIEW_ZOOM_OUT_DURATION_MS = 300;
export const OVERVIEW_ZOOM_IN_DURATION_MS = 300;
export const OVERVIEW_FLIGHT_DISSOLVE_MS = 60;
export const OVERVIEW_SELECT_SETTLE_WAIT_MS = 120;
export const OVERVIEW_GRID_MAX_ZOOM_SCALE = 5;
export const OVERVIEW_FALLBACK_ZOOM_SCALE = 1.12;
export const OVERVIEW_READER_OUTER_PADDING_PX = 8;
export const OVERVIEW_PAGE_CORNER_RADIUS_PX = 4;
export const OVERVIEW_HIGHRES_READY_WAIT_MS = 240;

export interface OverviewRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface OverviewGridMetrics {
  viewportWidth: number;
  columnCount: number;
  cardWidth: number;
  cardHeight: number;
  gapPx: number;
  paddingX: number;
  paddingY: number;
  colStride: number;
  rowStride: number;
  rowCount: number;
  totalHeight: number;
  gridStartX: number;
}

export interface OverviewVirtualWindow {
  startRow: number;
  endRow: number;
  visibleStartRow: number;
  visibleEndRow: number;
  startIndex: number;
  endIndex: number;
  visibleStartIndex: number;
  visibleEndIndex: number;
  rowCount: number;
  totalHeight: number;
}

function clampInt(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, Math.floor(value)));
}

/** Computes responsive column counts, even tile widths, and total virtualized height. */
export function computeOverviewGridMetrics(params: {
  viewportWidth: number;
  hasPairedSpreads: boolean;
  itemCount: number;
}): OverviewGridMetrics {
  const safeWidth = Math.max(
    200,
    Math.floor(Number.isFinite(params.viewportWidth) ? params.viewportWidth : 200)
  );
  const count = Math.max(0, Math.floor(params.itemCount));
  const innerWidth = Math.max(120, safeWidth - OVERVIEW_PADDING_X_PX * 2);
  const minCol = params.hasPairedSpreads ? OVERVIEW_PAIRED_MIN_COL_PX : OVERVIEW_SINGLE_MIN_COL_PX;
  const maxCols = params.hasPairedSpreads ? OVERVIEW_PAIRED_MAX_COLS : OVERVIEW_SINGLE_MAX_COLS;
  const columnCount = Math.min(
    maxCols,
    Math.max(1, Math.floor((innerWidth + OVERVIEW_GAP_PX) / (minCol + OVERVIEW_GAP_PX)))
  );
  const rawCardWidth = Math.max(
    120,
    Math.floor((innerWidth - OVERVIEW_GAP_PX * (columnCount - 1)) / columnCount)
  );
  // Keep cardWidth even for crisp borders and centered thumbnail stages.
  const cardWidth = rawCardWidth - (rawCardWidth % 2);
  const baseCardHeight = params.hasPairedSpreads
    ? OVERVIEW_PAIRED_ROW_HEIGHT_PX
    : OVERVIEW_SINGLE_ROW_HEIGHT_PX;
  let cardHeight = baseCardHeight;
  if (columnCount === maxCols && cardWidth > minCol) {
    const stageChromeX = OVERVIEW_CARD_PADDING_X_PX + 4;
    const stageChromeY = OVERVIEW_CARD_CHROME_Y_PX + 4;
    const baseStageW = Math.max(32, minCol - stageChromeX);
    const baseStageH = Math.max(32, baseCardHeight - stageChromeY);
    const actualStageW = Math.max(32, cardWidth - stageChromeX);
    const heightScale = Math.min(OVERVIEW_MAX_CARD_HEIGHT_SCALE, actualStageW / baseStageW);
    const rawCardHeight = Math.round(baseStageH * heightScale) + stageChromeY;
    const evenCardHeight = Math.round(rawCardHeight / 2) * 2;
    cardHeight = Math.max(baseCardHeight, evenCardHeight);
  }
  const colStride = cardWidth + OVERVIEW_GAP_PX;
  const rowStride = cardHeight + OVERVIEW_GAP_PX;
  const rowCount = count > 0 ? Math.ceil(count / columnCount) : 0;
  const totalHeight =
    rowCount > 0
      ? OVERVIEW_PADDING_Y_PX * 2 + rowCount * cardHeight + (rowCount - 1) * OVERVIEW_GAP_PX
      : 0;
  const gridWidth = columnCount * cardWidth + (columnCount - 1) * OVERVIEW_GAP_PX;
  const gridStartX = Math.max(OVERVIEW_PADDING_X_PX, Math.floor((safeWidth - gridWidth) / 2));

  return {
    viewportWidth: safeWidth,
    columnCount,
    cardWidth,
    cardHeight,
    gapPx: OVERVIEW_GAP_PX,
    paddingX: OVERVIEW_PADDING_X_PX,
    paddingY: OVERVIEW_PADDING_Y_PX,
    colStride,
    rowStride,
    rowCount,
    totalHeight,
    gridStartX,
  };
}

/** Computes the inclusive visible + overscan row and item range for the overview grid. */
export function computeOverviewVirtualWindow(params: {
  itemCount: number;
  metrics: OverviewGridMetrics;
  scrollTop: number;
  viewportHeight: number;
  overscanRows?: number;
}): OverviewVirtualWindow {
  const count = Math.max(0, Math.floor(params.itemCount));
  const { metrics } = params;
  if (count === 0 || metrics.rowCount <= 0) {
    return {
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
    };
  }

  const vpHeight = Math.max(
    0,
    Number.isFinite(params.viewportHeight) ? params.viewportHeight : metrics.cardHeight
  );
  const maxScroll = Math.max(0, metrics.totalHeight - vpHeight);
  const scroll = Math.max(
    0,
    Math.min(maxScroll, Number.isFinite(params.scrollTop) ? params.scrollTop : 0)
  );
  const effectiveVp = Math.max(metrics.cardHeight, vpHeight);
  const overscan = Math.max(0, Math.floor(params.overscanRows ?? OVERVIEW_OVERSCAN_ROWS));

  const visibleStartRow = clampInt(
    Math.max(0, scroll - metrics.paddingY) / metrics.rowStride,
    0,
    metrics.rowCount - 1
  );
  const visibleEndRow = clampInt(
    Math.max(0, scroll + effectiveVp - 1 - metrics.paddingY) / metrics.rowStride,
    visibleStartRow,
    metrics.rowCount - 1
  );
  const startRow = Math.max(0, visibleStartRow - overscan);
  const endRow = Math.min(metrics.rowCount - 1, visibleEndRow + overscan);

  const cols = metrics.columnCount;
  const visibleStartIndex = Math.min(count - 1, visibleStartRow * cols);
  const visibleEndIndex = Math.min(count - 1, (visibleEndRow + 1) * cols - 1);
  const startIndex = Math.min(count - 1, startRow * cols);
  const endIndex = Math.min(count - 1, (endRow + 1) * cols - 1);

  return {
    startRow,
    endRow,
    visibleStartRow,
    visibleEndRow,
    startIndex,
    endIndex,
    visibleStartIndex,
    visibleEndIndex,
    rowCount: metrics.rowCount,
    totalHeight: metrics.totalHeight,
  };
}

/** Computes `(x, y)` translation coordinates and `(row, visualCol)` indices for an overview tile, honoring LTR/RTL flow. */
export function computeOverviewCardPosition(
  itemIndex: number,
  metrics: OverviewGridMetrics,
  readingDirection: "ltr" | "rtl" = "ltr"
): { x: number; y: number; row: number; col: number } {
  const safeIndex = Math.max(0, Math.floor(itemIndex));
  const cols = Math.max(1, metrics.columnCount);
  const row = Math.floor(safeIndex / cols);
  const logicalCol = safeIndex % cols;
  const col = readingDirection === "rtl" ? cols - 1 - logicalCol : logicalCol;
  return {
    x: metrics.gridStartX + col * metrics.colStride,
    y: metrics.paddingY + row * metrics.rowStride,
    row,
    col,
  };
}

/** Computes an aspect-fitted pixel box inside an overview card without cropping. */
export function computeOverviewStageSize(
  aspectRatio: number,
  cardWidth: number,
  cardHeight: number
): { width: number; height: number } {
  const maxW = Math.max(32, Math.floor(cardWidth - OVERVIEW_CARD_PADDING_X_PX - 4));
  const maxH = Math.max(32, Math.floor(cardHeight - OVERVIEW_CARD_CHROME_Y_PX - 4));
  const safeAspect =
    Number.isFinite(aspectRatio) && aspectRatio > 0
      ? Math.min(4, Math.max(0.25, aspectRatio))
      : 0.72;
  if (safeAspect >= maxW / maxH) {
    return {
      width: maxW,
      height: Math.max(16, Math.round(maxW / safeAspect)),
    };
  }
  return {
    width: Math.max(16, Math.round(maxH * safeAspect)),
    height: maxH,
  };
}

/** Computes the clamped `scrollTop` that centers or minimally reveals an overview tile. */
export function computeOverviewScrollTopForItem(params: {
  itemIndex: number;
  metrics: OverviewGridMetrics;
  viewportHeight: number;
  currentScrollTop: number;
  align: "center" | "nearest";
}): number {
  const { metrics } = params;
  const vpHeight = Math.max(0, Number.isFinite(params.viewportHeight) ? params.viewportHeight : 0);
  const maxScroll = Math.max(0, metrics.totalHeight - vpHeight);
  if (maxScroll <= 0 || metrics.rowCount <= 0) {
    return 0;
  }

  const row = Math.max(
    0,
    Math.min(metrics.rowCount - 1, Math.floor(Math.max(0, params.itemIndex) / metrics.columnCount))
  );
  const itemTop = metrics.paddingY + row * metrics.rowStride;
  const itemBottom = itemTop + metrics.cardHeight;

  let target = Number.isFinite(params.currentScrollTop) ? params.currentScrollTop : 0;
  if (params.align === "center") {
    target = itemTop + metrics.cardHeight / 2 - vpHeight / 2;
  } else {
    const viewTop = target;
    const viewBottom = target + vpHeight;
    if (itemTop - metrics.paddingY < viewTop) {
      target = itemTop - metrics.paddingY;
    } else if (itemBottom + metrics.paddingY > viewBottom) {
      target = itemBottom + metrics.paddingY - vpHeight;
    }
  }

  return Math.max(0, Math.min(maxScroll, Math.round(target)));
}

/** Resolves Arrow/Home/End/PageUp/PageDown focus movement inside the overview grid, honoring LTR/RTL flow. */
export function resolveOverviewKeyboardMove(params: {
  key: string;
  currentIndex: number;
  itemCount: number;
  columnCount: number;
  visibleRows?: number;
  readingDirection?: "ltr" | "rtl";
}): number | null {
  const count = Math.floor(params.itemCount);
  if (count <= 0) return null;

  const cols = Math.max(1, Math.floor(params.columnCount));
  const idx = clampInt(params.currentIndex >= 0 ? params.currentIndex : 0, 0, count - 1);
  const row = Math.floor(idx / cols);
  const lastRow = Math.floor((count - 1) / cols);
  const pageJump = Math.max(1, Math.floor(params.visibleRows ?? 3)) * cols;
  const stepForward = params.readingDirection === "rtl" ? -1 : 1;

  switch (params.key) {
    case "ArrowLeft":
      return clampInt(idx - stepForward, 0, count - 1);
    case "ArrowRight":
      return clampInt(idx + stepForward, 0, count - 1);
    case "ArrowUp":
      return row <= 0 ? idx : Math.max(0, idx - cols);
    case "ArrowDown":
      return row >= lastRow ? idx : Math.min(count - 1, idx + cols);
    case "Home":
      return 0;
    case "End":
      return count - 1;
    case "PageUp":
      return Math.max(0, idx - pageJump);
    case "PageDown":
      return Math.min(count - 1, idx + pageJump);
    default:
      return null;
  }
}

/** Formats the header count badge for single pages, paired spreads, or reflowable EPUB sections. */
export function formatOverviewCountLabel(params: {
  format: "pdf" | "cbz" | "epub-fixed" | "epub-reflow";
  itemCount: number;
  totalPages: number;
  hasPairedSpreads: boolean;
}): string {
  const items = Math.max(0, Math.floor(params.itemCount));
  const pages = Math.max(0, Math.floor(params.totalPages));
  if (params.format === "epub-reflow") {
    return `${items} ${items === 1 ? "section" : "sections"}`;
  }
  if (params.hasPairedSpreads && items !== pages) {
    return `${pages} ${pages === 1 ? "page" : "pages"} · ${items} ${items === 1 ? "spread" : "spreads"}`;
  }
  return `${pages} ${pages === 1 ? "page" : "pages"}`;
}

/** Computes the visible intersection between two rectangles, or null when empty. */
export function intersectOverviewRects(a: OverviewRect, b: OverviewRect): OverviewRect | null {
  const left = Math.max(a.left, b.left);
  const top = Math.max(a.top, b.top);
  const right = Math.min(a.left + a.width, b.left + b.width);
  const bottom = Math.min(a.top + a.height, b.top + b.height);
  const width = right - left;
  const height = bottom - top;
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return null;
  }
  return { left, top, width, height };
}

/** Translates a viewport rectangle into coordinates relative to an ancestor origin rect. */
export function toLocalOverviewRect(rect: OverviewRect, origin: OverviewRect): OverviewRect {
  return {
    left: rect.left - origin.left,
    top: rect.top - origin.top,
    width: Math.max(0, rect.width),
    height: Math.max(0, rect.height),
  };
}

/** Predicts the target reader page/sheet bounds inside the active reader viewport for a selected overview tile. */
export function computeOverviewTargetReaderRect(params: {
  viewportRect: OverviewRect;
  format: "pdf" | "cbz" | "epub-fixed" | "epub-reflow";
  aspectRatio: number;
  outerPaddingPx?: number;
}): OverviewRect {
  const pad = Math.max(0, params.outerPaddingPx ?? OVERVIEW_READER_OUTER_PADDING_PX);
  const innerW = Math.max(32, params.viewportRect.width - pad * 2);
  const innerH = Math.max(32, params.viewportRect.height - pad * 2);
  const innerLeft = params.viewportRect.left + (params.viewportRect.width - innerW) / 2;
  const innerTop = params.viewportRect.top + (params.viewportRect.height - innerH) / 2;

  if (params.format === "epub-reflow") {
    return {
      left: innerLeft,
      top: innerTop,
      width: innerW,
      height: innerH,
    };
  }

  const safeAspect =
    Number.isFinite(params.aspectRatio) && params.aspectRatio > 0
      ? Math.min(4, Math.max(0.25, params.aspectRatio))
      : 0.72;
  let width = innerW;
  let height = innerH;
  if (safeAspect >= innerW / innerH) {
    height = Math.max(32, Math.round(innerW / safeAspect));
  } else {
    width = Math.max(32, Math.round(innerH * safeAspect));
  }
  return {
    left: params.viewportRect.left + (params.viewportRect.width - width) / 2,
    top: params.viewportRect.top + (params.viewportRect.height - height) / 2,
    width,
    height,
  };
}

/** Computes rigid lockstep camera transform parameters to shrink the visible reader page into its overview tile. */
export function computeOverviewZoomOutTransform(params: {
  readerRect: OverviewRect;
  cardRect: OverviewRect;
  containerRect: OverviewRect;
  viewportRect: OverviewRect;
}): {
  readerOriginX: number;
  readerOriginY: number;
  readerTranslateX: number;
  readerTranslateY: number;
  readerScale: number;
  gridOriginX: number;
  gridOriginY: number;
  gridStartTranslateX: number;
  gridStartTranslateY: number;
  gridStartScale: number;
} {
  const safeReaderW = Math.max(1, params.readerRect.width);
  const safeReaderH = Math.max(1, params.readerRect.height);
  const safeCardW = Math.max(1, params.cardRect.width);
  const safeCardH = Math.max(1, params.cardRect.height);
  const readerCenterX = params.readerRect.left + safeReaderW / 2;
  const readerCenterY = params.readerRect.top + safeReaderH / 2;
  const cardCenterX = params.cardRect.left + safeCardW / 2;
  const cardCenterY = params.cardRect.top + safeCardH / 2;

  const rawGridScale = Math.min(safeReaderW / safeCardW, safeReaderH / safeCardH);
  const gridStartScale = Math.max(
    1.15,
    Math.min(OVERVIEW_GRID_MAX_ZOOM_SCALE, Number.isFinite(rawGridScale) ? rawGridScale : 2)
  );
  const readerScale = 1 / gridStartScale;

  return {
    readerOriginX: readerCenterX - params.containerRect.left,
    readerOriginY: readerCenterY - params.containerRect.top,
    readerTranslateX: cardCenterX - readerCenterX,
    readerTranslateY: cardCenterY - readerCenterY,
    readerScale,
    gridOriginX: cardCenterX - params.viewportRect.left,
    gridOriginY: cardCenterY - params.viewportRect.top,
    gridStartTranslateX: readerCenterX - cardCenterX,
    gridStartTranslateY: readerCenterY - cardCenterY,
    gridStartScale,
  };
}

/** Computes center-based hero flight transform parameters and matching grid zoom-in pivot for closing Overview. */
export function computeOverviewFlightTransform(params: {
  cardRect: OverviewRect;
  targetRect: OverviewRect;
  viewportRect: OverviewRect;
}): {
  translateX: number;
  translateY: number;
  scaleX: number;
  scaleY: number;
  gridOriginX: number;
  gridOriginY: number;
  gridEndTranslateX: number;
  gridEndTranslateY: number;
  gridEndScale: number;
} {
  const cardW = Math.max(1, params.cardRect.width);
  const cardH = Math.max(1, params.cardRect.height);
  const targetW = Math.max(1, params.targetRect.width);
  const targetH = Math.max(1, params.targetRect.height);

  const cardAspect = cardW / cardH;
  const targetAspect = targetW / targetH;
  let scaleX: number;
  let scaleY: number;

  if (Math.abs(cardAspect / targetAspect - 1) <= 0.15) {
    scaleX = targetW / cardW;
    scaleY = targetH / cardH;
  } else {
    const uniform = Math.max(0.5, Math.min(16, Math.min(targetW / cardW, targetH / cardH)));
    scaleX = uniform;
    scaleY = uniform;
  }

  const cardCenterX = params.cardRect.left + cardW / 2;
  const cardCenterY = params.cardRect.top + cardH / 2;
  const targetCenterX = params.targetRect.left + targetW / 2;
  const targetCenterY = params.targetRect.top + targetH / 2;
  const translateX = targetCenterX - cardCenterX;
  const translateY = targetCenterY - cardCenterY;
  const gridEndScale = Math.max(1.15, Math.min(OVERVIEW_GRID_MAX_ZOOM_SCALE, Math.min(scaleX, scaleY)));

  return {
    translateX,
    translateY,
    scaleX,
    scaleY,
    gridOriginX: cardCenterX - params.viewportRect.left,
    gridOriginY: cardCenterY - params.viewportRect.top,
    gridEndTranslateX: translateX,
    gridEndTranslateY: translateY,
    gridEndScale,
  };
}

/** Computes counter-scaled border-radius keyframes so rounded corners appear steady on screen during CSS scale transforms. */
export function computeOverviewCornerRadii(params: {
  startScale: number;
  endScale: number;
  startScreenRadiusPx?: number;
  endScreenRadiusPx?: number;
  steps?: number;
}): Array<{ offset: number; radiusPx: number }> {
  const stepCount = Math.max(2, Math.floor(params.steps ?? 4));
  const startScreenRadius = Math.max(0, params.startScreenRadiusPx ?? OVERVIEW_PAGE_CORNER_RADIUS_PX);
  const endScreenRadius = Math.max(0, params.endScreenRadiusPx ?? OVERVIEW_PAGE_CORNER_RADIUS_PX);
  const keyframes: Array<{ offset: number; radiusPx: number }> = [];
  for (let i = 0; i <= stepCount; i += 1) {
    const offset = i / stepCount;
    const scale = Math.max(
      0.05,
      params.startScale + (params.endScale - params.startScale) * offset
    );
    const screenRadius = Math.max(
      0,
      startScreenRadius + (endScreenRadius - startScreenRadius) * offset
    );
    const radiusPx = Math.round((screenRadius / scale) * 100) / 100;
    keyframes.push({ offset, radiusPx });
  }
  return keyframes;
}

/** Computes `clip-path: inset(...)` margins between a page stage and its reader container. */
export function computeOverviewClipInsets(
  readerRect: OverviewRect,
  containerRect: OverviewRect
): {
  top: number;
  right: number;
  bottom: number;
  left: number;
  isEdgeToEdge: boolean;
} {
  const top = Math.max(0, readerRect.top - containerRect.top);
  const left = Math.max(0, readerRect.left - containerRect.left);
  const right = Math.max(0, containerRect.width - (left + readerRect.width));
  const bottom = Math.max(0, containerRect.height - (top + readerRect.height));
  const isEdgeToEdge = top < 2 && right < 2 && bottom < 2 && left < 2;
  return { top, right, bottom, left, isEdgeToEdge };
}

/** Formats an `inset(... round ...)` CSS `clip-path` value for smooth rounded-corner transitions. */
export function formatOverviewClipPath(
  insets: { top: number; right: number; bottom: number; left: number },
  radiusPx: number
): string {
  return `inset(${insets.top.toFixed(2)}px ${insets.right.toFixed(2)}px ${insets.bottom.toFixed(2)}px ${insets.left.toFixed(2)}px round ${Math.max(0, radiusPx).toFixed(2)}px)`;
}

/**
 * Returns true when Overview tiles should use the wider 7-column spread layout:
 * either the book has paired two-page spreads, or at least half of its items are standalone landscape spreads.
 */
export function shouldUseWideOverviewCards(
  items: ReadonlyArray<{ isPaired: boolean; aspectRatio: number }>
): boolean {
  if (items.length === 0) return false;
  let landscapeCount = 0;
  for (const item of items) {
    if (item.isPaired) return true;
    if (Number.isFinite(item.aspectRatio) && item.aspectRatio > OVERVIEW_LANDSCAPE_ASPECT_THRESHOLD) {
      landscapeCount += 1;
    }
  }
  return landscapeCount * 2 >= items.length;
}
