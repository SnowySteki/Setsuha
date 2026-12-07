// Shared memory-bounded thumbnail engine (LRU cache, visible-first request queue,
// strict doc_id cancellation, URL.revokeObjectURL cleanup) and virtualized
// left/bottom Thumbnail Navigator Panel across PDF, EPUB, and CBZ.

import {
  getWindowViewportSize,
  isSquareOrLandscapeWindow,
  orderSpreadPagesForDisplay,
  subscribeSpreadWindowSize,
  syncSpreadWindowSize,
  type ReadingDirection,
  type SpreadLayout,
} from "./spread.ts";
import { clamp, isEditableTarget, isElementNode, setToolbarButtonDisabled } from "./reader-utils.ts";
import {
  PDF_OVERLAY_SCROLLBAR_MIN_THUMB_PX,
  computeOverlayScrollbarMetrics,
  computeScrollOffsetFromOverlayThumb,
} from "./pdf-scroll.ts";
import {
  DEFAULT_THUMBNAIL_NAVIGATOR_OPEN,
  closeSettingsSidebar,
  getThumbnailNavigatorOpen,
  setThumbnailNavigatorOpenSetting,
  subscribeResolvedEpubTheme,
  subscribeThumbnailNavigatorOpenSetting,
} from "./settings.ts";
import {
  OVERVIEW_FALLBACK_ZOOM_SCALE,
  OVERVIEW_FLIGHT_DISSOLVE_MS,
  OVERVIEW_HIGHRES_READY_WAIT_MS,
  OVERVIEW_OVERSCAN_ROWS,
  OVERVIEW_SELECT_SETTLE_WAIT_MS,
  OVERVIEW_ZOOM_IN_DURATION_MS,
  OVERVIEW_ZOOM_OUT_DURATION_MS,
  computeOverviewCardPosition,
  computeOverviewFlightTransform,
  computeOverviewGridMetrics,
  computeOverviewScrollTopForItem,
  computeOverviewStageSize,
  computeOverviewTargetReaderRect,
  computeOverviewVirtualWindow,
  computeOverviewZoomOutTransform,
  formatOverviewCountLabel,
  intersectOverviewRects,
  resolveOverviewKeyboardMove,
  shouldUseWideOverviewCards,
  toLocalOverviewRect,
  type OverviewGridMetrics,
  type OverviewRect,
  type OverviewVirtualWindow,
} from "./thumbnail-overview.ts";

export {
  OVERVIEW_CARD_CHROME_Y_PX,
  OVERVIEW_CARD_PADDING_X_PX,
  OVERVIEW_FALLBACK_ZOOM_SCALE,
  OVERVIEW_FLIGHT_DISSOLVE_MS,
  OVERVIEW_GAP_PX,
  OVERVIEW_GRID_MAX_ZOOM_SCALE,
  OVERVIEW_HIGHRES_READY_WAIT_MS,
  OVERVIEW_LANDSCAPE_ASPECT_THRESHOLD,
  OVERVIEW_MAX_CARD_HEIGHT_SCALE,
  OVERVIEW_OVERSCAN_ROWS,
  OVERVIEW_PADDING_X_PX,
  OVERVIEW_PADDING_Y_PX,
  OVERVIEW_PAGE_CORNER_RADIUS_PX,
  OVERVIEW_PAIRED_MAX_COLS,
  OVERVIEW_PAIRED_MIN_COL_PX,
  OVERVIEW_PAIRED_ROW_HEIGHT_PX,
  OVERVIEW_READER_OUTER_PADDING_PX,
  OVERVIEW_SELECT_SETTLE_WAIT_MS,
  OVERVIEW_SINGLE_MAX_COLS,
  OVERVIEW_SINGLE_MIN_COL_PX,
  OVERVIEW_SINGLE_ROW_HEIGHT_PX,
  OVERVIEW_ZOOM_IN_DURATION_MS,
  OVERVIEW_ZOOM_OUT_DURATION_MS,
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
  formatOverviewClipPath,
  formatOverviewCountLabel,
  intersectOverviewRects,
  resolveOverviewKeyboardMove,
  shouldUseWideOverviewCards,
  toLocalOverviewRect,
  type OverviewGridMetrics,
  type OverviewRect,
  type OverviewVirtualWindow,
} from "./thumbnail-overview.ts";

export const THUMBNAIL_MAX_DIM_PX = 240;
export const DEFAULT_THUMB_WEBVIEW_CACHE_BYTES = 24 * 1024 * 1024;
export const DEFAULT_THUMB_MAX_ENTRIES = 128;
export const DEFAULT_THUMB_CONCURRENCY = 2;
export const THUMB_LEFT_STRIDE_PX = 164;
export const THUMB_BOTTOM_STRIDE_PX = 116;
export const THUMB_VIRTUAL_OVERSCAN = 4;

export type ThumbnailDockPreference = "auto" | "left" | "bottom";
export type ResolvedThumbnailDock = "left" | "bottom";
export type ThumbnailFormat = "pdf" | "cbz" | "epub-fixed" | "epub-reflow";

export interface ThumbnailVirtualWindow {
  startIndex: number;
  endIndex: number;
  visibleStartIndex: number;
  visibleEndIndex: number;
  totalSize: number;
}

export interface ThumbnailStripItem {
  itemIndex: number;
  /** Logical page/section indices belonging to this item (`1` or `2` for paired spreads). */
  pageIndices: number[];
  /** Visual left-to-right page/section indices (`[right, left]` order when RTL). */
  visualPageIndices: number[];
  primaryPageIndex: number;
  label: string;
  isPaired: boolean;
  /** Combined visual aspect ratio (`width / height`) for preview sizing. */
  aspectRatio: number;
  /** Optional static title/excerpt for chapter cards (e.g., reflowable EPUB). */
  cardTitle?: string;
}

export type ThumbnailPageContent =
  | {
      kind: "image";
      objectUrl: string;
      byteSize: number;
      width: number;
      height: number;
    }
  | {
      kind: "card";
      title: string;
      excerpt: string;
      byteSize: number;
    }
  | {
      kind: "blank";
      background?: string;
      byteSize: number;
    };

export interface ThumbnailSourceConfig {
  format: ThumbnailFormat;
  docId: number;
  frameEl: HTMLElement | null;
  transitionContainerEl?: HTMLElement | null;
  getPageStageEl?: () => HTMLElement | null;
  toolbarBtnEl: HTMLButtonElement | null;
  overviewBtnEl?: HTMLButtonElement | null;
  restoreFocusTarget?: HTMLElement | null;
  items: ThumbnailStripItem[];
  activePages: readonly number[];
  readingDirection: ReadingDirection;
  gutterEnabled?: boolean;
  maxCacheBytes?: number;
  maxCacheEntries?: number;
  maxConcurrency?: number;
  isBusy?: () => boolean;
  fetchPage: (pageIndex: number) => Promise<ThumbnailPageContent | null>;
  onSelectPage: (pageIndex: number) => void | Promise<unknown>;
}

/** Resolves whether the thumbnail panel docks on the left or bottom for a window size. */
export function resolveThumbnailDock(
  preference: ThumbnailDockPreference,
  windowWidth: number,
  windowHeight: number
): ResolvedThumbnailDock {
  if (preference === "left" || preference === "bottom") {
    return preference;
  }
  if (
    Number.isFinite(windowWidth) &&
    Number.isFinite(windowHeight) &&
    windowWidth > 0 &&
    windowHeight > 0
  ) {
    return isSquareOrLandscapeWindow(windowWidth, windowHeight) ? "left" : "bottom";
  }
  return "left";
}

/** Toggles between left and bottom dock positions. */
export function toggleThumbnailDock(current: ResolvedThumbnailDock): ResolvedThumbnailDock {
  return current === "left" ? "bottom" : "left";
}

/** Computes an aspect-fitted pixel box inside the thumbnail preview slot so pages never over-crop or collapse. */
export function computeThumbnailStageSize(
  aspectRatio: number,
  dock: ResolvedThumbnailDock
): { width: number; height: number } {
  const maxW = dock === "left" ? 138 : 96;
  const maxH = dock === "left" ? 124 : 74;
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

/** Computes the inclusive `[startIndex, endIndex]` virtualized window for a uniform strip. */
export function computeThumbnailVirtualWindow(params: {
  itemCount: number;
  itemStride: number;
  scrollOffset: number;
  viewportSize: number;
  overscan?: number;
}): ThumbnailVirtualWindow {
  const count = Math.max(0, Math.floor(params.itemCount));
  if (count === 0) {
    return {
      startIndex: 0,
      endIndex: -1,
      visibleStartIndex: 0,
      visibleEndIndex: -1,
      totalSize: 0,
    };
  }
  const stride = Math.max(1, params.itemStride);
  const totalSize = count * stride;
  const maxScroll = Math.max(0, totalSize - Math.max(0, params.viewportSize));
  const scroll = Math.max(0, Math.min(maxScroll, Number.isFinite(params.scrollOffset) ? params.scrollOffset : 0));
  const vpSize = Math.max(stride, Number.isFinite(params.viewportSize) ? params.viewportSize : stride);
  const overscan = Math.max(0, Math.floor(params.overscan ?? THUMB_VIRTUAL_OVERSCAN));

  const visibleStartIndex = Math.max(0, Math.min(count - 1, Math.floor(scroll / stride)));
  const visibleEndIndex = Math.max(
    visibleStartIndex,
    Math.min(count - 1, Math.floor((scroll + vpSize - 1) / stride))
  );
  const startIndex = Math.max(0, visibleStartIndex - overscan);
  const endIndex = Math.min(count - 1, visibleEndIndex + overscan);

  return {
    startIndex,
    endIndex,
    visibleStartIndex,
    visibleEndIndex,
    totalSize,
  };
}

/** Orders requested keys so center-visible items run before outer overscan items. */
export function prioritizeThumbnailKeys(
  visibleKeys: readonly string[],
  overscanKeys: readonly string[]
): string[] {
  const seen = new Set<string>();
  const out: string[] = [];

  if (visibleKeys.length > 0) {
    const mid = Math.floor((visibleKeys.length - 1) / 2);
    for (let offset = 0; offset <= visibleKeys.length; offset += 1) {
      const right = mid + offset;
      if (right >= 0 && right < visibleKeys.length) {
        const k = visibleKeys[right];
        if (!seen.has(k)) {
          seen.add(k);
          out.push(k);
        }
      }
      if (offset > 0) {
        const left = mid - offset;
        if (left >= 0 && left < visibleKeys.length) {
          const k = visibleKeys[left];
          if (!seen.has(k)) {
            seen.add(k);
            out.push(k);
          }
        }
      }
    }
  }

  for (const key of overscanKeys) {
    if (!seen.has(key)) {
      seen.add(key);
      out.push(key);
    }
  }
  return out;
}

function formatThumbnailPageLabel(pages: readonly number[]): string {
  if (pages.length === 0) return "";
  if (pages.length === 1) return `${pages[0] + 1}`;
  const minPage = Math.min(...pages);
  const maxPage = Math.max(...pages);
  return `${minPage + 1}–${maxPage + 1}`;
}

/** Builds virtual strip items from a `SpreadLayout` (PDF or CBZ), honoring cover/landscape & RTL. */
export function buildSpreadThumbnailItems(params: {
  layout: SpreadLayout;
  readingDirection: ReadingDirection;
  getPageAspect: (pageIndex: number) => number;
}): ThumbnailStripItem[] {
  const { layout, readingDirection, getPageAspect } = params;
  return layout.spreads.map((spread, itemIndex) => {
    const visualPageIndices = orderSpreadPagesForDisplay(spread, readingDirection);
    const aspectSum = visualPageIndices.reduce((acc, idx) => {
      const aspect = getPageAspect(idx);
      return acc + (Number.isFinite(aspect) && aspect > 0 ? Math.min(4, Math.max(0.25, aspect)) : 0.72);
    }, 0);
    return {
      itemIndex,
      pageIndices: [...spread],
      visualPageIndices,
      primaryPageIndex: spread[0] ?? 0,
      label: formatThumbnailPageLabel(spread),
      isPaired: spread.length === 2,
      aspectRatio: aspectSum > 0 ? aspectSum : 0.72,
    };
  });
}

/** Builds virtual strip items from fixed-layout EPUB spread groups. */
export function buildFixedEpubThumbnailItems(params: {
  spreads: ReadonlyArray<{ left?: number; right?: number; center?: number; indices: number[] }>;
  getSectionAspect: (sectionIndex: number) => number;
}): ThumbnailStripItem[] {
  return params.spreads.map((spread, itemIndex) => {
    const visualPageIndices: number[] = [];
    if (spread.center !== undefined) {
      visualPageIndices.push(spread.center);
    } else {
      if (spread.left !== undefined) visualPageIndices.push(spread.left);
      if (spread.right !== undefined) visualPageIndices.push(spread.right);
    }
    const pageIndices = spread.indices.length > 0 ? [...spread.indices] : [...visualPageIndices];
    const aspectSum = visualPageIndices.reduce((acc, idx) => {
      const aspect = params.getSectionAspect(idx);
      return acc + (Number.isFinite(aspect) && aspect > 0 ? Math.min(4, Math.max(0.25, aspect)) : 0.72);
    }, 0);
    return {
      itemIndex,
      pageIndices,
      visualPageIndices,
      primaryPageIndex: pageIndices[0] ?? 0,
      label: formatThumbnailPageLabel(pageIndices),
      isPaired: spread.left !== undefined && spread.right !== undefined,
      aspectRatio: aspectSum > 0 ? aspectSum : 0.72,
    };
  });
}

/** Builds lightweight chapter/section strip items for reflowable EPUBs. */
export function buildReflowEpubThumbnailItems(params: {
  sectionIndices: readonly number[];
  getSectionTitle?: (sectionIndex: number) => string | undefined;
}): ThumbnailStripItem[] {
  return params.sectionIndices.map((secIdx, itemIndex) => {
    const title = params.getSectionTitle?.(secIdx)?.trim();
    return {
      itemIndex,
      pageIndices: [secIdx],
      visualPageIndices: [secIdx],
      primaryPageIndex: secIdx,
      label: `${itemIndex + 1}`,
      isPaired: false,
      aspectRatio: 0.72,
      cardTitle: title || `Section ${itemIndex + 1}`,
    };
  });
}

/** Finds the strip item index matching the active page/section list. */
export function findActiveThumbnailItemIndex(
  items: readonly ThumbnailStripItem[],
  activePages: readonly number[]
): number {
  if (items.length === 0 || activePages.length === 0) return -1;
  const activeSet = new Set(activePages);
  const exact = items.findIndex((item) => item.pageIndices.some((p) => activeSet.has(p)));
  return exact;
}

/**
 * Memory-bounded LRU cache enforcing both byte and entry-count ceilings while protecting
 * currently visible/pinned thumbnails first and invoking `onEvict` for `URL.revokeObjectURL`.
 */
export class ThumbnailLruCache<T> {
  private maxBytes: number;
  private maxEntries: number;
  private totalBytes = 0;
  private readonly entries = new Map<string, { value: T; byteSize: number }>();
  private readonly onEvict?: (key: string, value: T) => void;

  constructor(options: {
    maxBytes?: number;
    maxEntries?: number;
    onEvict?: (key: string, value: T) => void;
  }) {
    this.maxBytes = Math.max(0, options.maxBytes ?? DEFAULT_THUMB_WEBVIEW_CACHE_BYTES);
    this.maxEntries = Math.max(0, options.maxEntries ?? DEFAULT_THUMB_MAX_ENTRIES);
    this.onEvict = options.onEvict;
  }

  configureLimits(maxBytes: number, maxEntries: number): void {
    this.maxBytes = Math.max(0, maxBytes);
    this.maxEntries = Math.max(0, maxEntries);
    this.evictToFit(0, new Set());
  }

  get bytes(): number {
    return this.totalBytes;
  }

  get size(): number {
    return this.entries.size;
  }

  has(key: string): boolean {
    return this.entries.has(key);
  }

  get(key: string): T | undefined {
    const existing = this.entries.get(key);
    if (!existing) return undefined;
    // Refresh LRU recency by moving to Map tail.
    this.entries.delete(key);
    this.entries.set(key, existing);
    return existing.value;
  }

  set(key: string, value: T, byteSize: number, pinnedKeys?: ReadonlySet<string>): boolean {
    const safeBytes = Math.max(0, Math.floor(byteSize));
    if (this.maxEntries <= 0 || safeBytes > this.maxBytes) {
      this.onEvict?.(key, value);
      return false;
    }

    const prev = this.entries.get(key);
    if (prev) {
      this.entries.delete(key);
      this.totalBytes = Math.max(0, this.totalBytes - prev.byteSize);
      if (prev.value !== value) {
        this.onEvict?.(key, prev.value);
      }
    }

    this.evictToFit(safeBytes, pinnedKeys ?? new Set());
    this.entries.set(key, { value, byteSize: safeBytes });
    this.totalBytes += safeBytes;
    return true;
  }

  delete(key: string): boolean {
    const prev = this.entries.get(key);
    if (!prev) return false;
    this.entries.delete(key);
    this.totalBytes = Math.max(0, this.totalBytes - prev.byteSize);
    this.onEvict?.(key, prev.value);
    return true;
  }

  clear(): void {
    for (const [key, entry] of this.entries) {
      this.onEvict?.(key, entry.value);
    }
    this.entries.clear();
    this.totalBytes = 0;
  }

  private evictToFit(incomingBytes: number, pinnedKeys: ReadonlySet<string>): void {
    const needsEviction = (): boolean =>
      this.totalBytes + incomingBytes > this.maxBytes ||
      (this.entries.size >= this.maxEntries && this.entries.size > 0);

    if (!needsEviction()) return;

    // Pass 1: evict oldest unpinned entries first.
    for (const [candidateKey, entry] of Array.from(this.entries.entries())) {
      if (!needsEviction()) break;
      if (pinnedKeys.has(candidateKey)) continue;
      this.entries.delete(candidateKey);
      this.totalBytes = Math.max(0, this.totalBytes - entry.byteSize);
      this.onEvict?.(candidateKey, entry.value);
    }

    // Pass 2: if still over cap, evict oldest entry regardless of pin so RAM stays strictly bounded.
    while (needsEviction()) {
      const oldest = this.entries.entries().next().value as
        | [string, { value: T; byteSize: number }]
        | undefined;
      if (!oldest) break;
      const [oldestKey, entry] = oldest;
      this.entries.delete(oldestKey);
      this.totalBytes = Math.max(0, this.totalBytes - entry.byteSize);
      this.onEvict?.(oldestKey, entry.value);
    }
  }
}

/**
 * Bounded, priority-ordered async request queue with strict `(sessionId, docId)` cancellation
 * and automatic disposal of stale/superseded results.
 */
export class ThumbnailRequestQueue<T> {
  private sessionId = 0;
  private docId = 0;
  private maxConcurrency = DEFAULT_THUMB_CONCURRENCY;
  private pendingKeys: string[] = [];
  private readonly inFlightKeys = new Set<string>();
  private fetcher: ((key: string) => Promise<T | null>) | null = null;
  private onComplete: ((key: string, value: T | null) => void) | null = null;
  private onDiscard: ((value: T) => void) | null = null;
  private isPausedFn: (() => boolean) | null = null;
  private isCachedFn: ((key: string) => boolean) | null = null;

  configure(options: {
    sessionId: number;
    docId: number;
    maxConcurrency: number;
    fetcher: (key: string) => Promise<T | null>;
    onComplete: (key: string, value: T | null) => void;
    onDiscard: (value: T) => void;
    isPaused?: () => boolean;
    isCached?: (key: string) => boolean;
  }): void {
    this.sessionId = options.sessionId;
    this.docId = options.docId;
    this.maxConcurrency = Math.max(1, Math.floor(options.maxConcurrency));
    this.pendingKeys = [];
    this.inFlightKeys.clear();
    this.fetcher = options.fetcher;
    this.onComplete = options.onComplete;
    this.onDiscard = options.onDiscard;
    this.isPausedFn = options.isPaused ?? null;
    this.isCachedFn = options.isCached ?? null;
  }

  reset(nextSessionId?: number): void {
    if (typeof nextSessionId === "number") {
      this.sessionId = nextSessionId;
    } else {
      this.sessionId += 1;
    }
    this.docId = 0;
    this.pendingKeys = [];
    this.inFlightKeys.clear();
    this.fetcher = null;
    this.onComplete = null;
  }

  setMaxConcurrency(maxConcurrency: number): void {
    this.maxConcurrency = Math.max(1, Math.floor(maxConcurrency));
  }

  setQueue(orderedKeys: readonly string[]): void {
    const next: string[] = [];
    const seen = new Set<string>();
    for (const key of orderedKeys) {
      if (seen.has(key) || this.inFlightKeys.has(key) || this.isCachedFn?.(key)) {
        continue;
      }
      seen.add(key);
      next.push(key);
    }
    this.pendingKeys = next;
    this.pump();
  }

  get pendingCount(): number {
    return this.pendingKeys.length;
  }

  get activeCount(): number {
    return this.inFlightKeys.size;
  }

  pump(): void {
    if (!this.fetcher || !this.onComplete) return;
    if (this.isPausedFn?.()) return;

    while (this.inFlightKeys.size < this.maxConcurrency && this.pendingKeys.length > 0) {
      const key = this.pendingKeys.shift();
      if (!key) break;
      if (this.inFlightKeys.has(key) || this.isCachedFn?.(key)) {
        continue;
      }
      this.startKey(key);
    }
  }

  private startKey(key: string): void {
    const fetcher = this.fetcher;
    const onComplete = this.onComplete;
    const onDiscard = this.onDiscard;
    if (!fetcher || !onComplete) return;

    const mySession = this.sessionId;
    const myDoc = this.docId;
    this.inFlightKeys.add(key);

    void fetcher(key)
      .then((result) => {
        if (mySession !== this.sessionId || myDoc !== this.docId) {
          if (result !== null) {
            onDiscard?.(result);
          }
          return;
        }
        this.inFlightKeys.delete(key);
        onComplete(key, result);
      })
      .catch(() => {
        if (mySession !== this.sessionId || myDoc !== this.docId) {
          return;
        }
        this.inFlightKeys.delete(key);
        onComplete(key, null);
      })
      .finally(() => {
        if (mySession === this.sessionId && myDoc === this.docId) {
          this.pump();
        }
      });
  }
}

/** Releases a `ThumbnailPageContent` resource (notably revoking `blob:` object URLs). */
export function releaseThumbnailContent(content: ThumbnailPageContent | null | undefined): void {
  if (!content || content.kind !== "image") return;
  if (content.objectUrl && typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function") {
    try {
      URL.revokeObjectURL(content.objectUrl);
    } catch {
      // Ignore already-revoked object URLs.
    }
  }
}

/** Decodes raw JPEG/image bytes into a `ThumbnailPageContent` object URL + dimensions. */
export async function createThumbnailImageFromBytes(
  bytes: Uint8Array | ArrayBuffer,
  mimeType = "image/jpeg"
): Promise<ThumbnailPageContent | null> {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (view.byteLength === 0) return null;

  const bufferCopy = new ArrayBuffer(view.byteLength);
  new Uint8Array(bufferCopy).set(view);
  const blob = new Blob([bufferCopy], { type: mimeType });
  const objectUrl = URL.createObjectURL(blob);
  const img = new Image();
  img.decoding = "async";
  img.src = objectUrl;

  try {
    if (typeof img.decode === "function") {
      await img.decode();
    } else {
      await new Promise<void>((resolve, reject) => {
        img.onload = () => resolve();
        img.onerror = () => reject(new Error("Thumbnail image decode failed."));
      });
    }
  } catch {
    URL.revokeObjectURL(objectUrl);
    return null;
  }

  return {
    kind: "image",
    objectUrl,
    byteSize: Math.max(view.byteLength, 1) + img.naturalWidth * img.naturalHeight * 4,
    width: img.naturalWidth,
    height: img.naturalHeight,
  };
}

// ---------------------------------------------------------------------------
// DOM Navigator Panel Controller
// ---------------------------------------------------------------------------

interface MountedThumbSlotDOM {
  itemIndex: number;
  pageIndices: number[];
  buttonEl: HTMLButtonElement;
  previewFrameEl: HTMLDivElement;
  stageEl: HTMLDivElement;
  labelEl: HTMLDivElement;
  imgEls: HTMLImageElement[];
  renderedStateKey: string;
}

const THUMB_CLOSE_TRANSITION_MS = 220;

let navigatorInitialized = false;
let panelOpen = DEFAULT_THUMBNAIL_NAVIGATOR_OPEN;
let overviewOpen = false;
let dockPreference: ThumbnailDockPreference = "auto";
let resolvedDock: ResolvedThumbnailDock = "left";
let activeSessionId = 0;
let activeSource: ThumbnailSourceConfig | null = null;
let lastLoadedWindow: ThumbnailVirtualWindow | null = null;
let lastOverviewWindow: OverviewVirtualWindow | null = null;
let lastOverviewMetrics: OverviewGridMetrics | null = null;
let overviewFocusedIndex = -1;
let scrollPumpRafId: number | null = null;
let overviewScrollRafId: number | null = null;
let overviewOpenRafId: number | null = null;
let overviewSettleRafId: number | null = null;
let busyResumeTimer: number | null = null;
let closeUnmountTimer: number | null = null;
let lastAutoScrolledItemIndex = -1;
let overviewTransitionSeq = 0;
let overviewTransitionMode: "idle" | "opening" | "closing" = "idle";
let activeOverviewAnimations: Animation[] = [];
let activeFlightSourceCard: MountedThumbSlotDOM | null = null;
let activeZoomingReaderEl: HTMLElement | null = null;
let activeZoomingFrameEl: HTMLElement | null = null;
let activeZoomingToolbarEl: HTMLElement | null = null;
let activeToolbarFadeAnim: Animation | null = null;
let activeZoomingPanelEl: HTMLElement | null = null;
let activePanelFadeAnim: Animation | null = null;

const pageKey = (pageIndex: number): string => `p:${pageIndex}`;
const parsePageKey = (key: string): number => Number(key.slice(2));

const thumbCache = new ThumbnailLruCache<ThumbnailPageContent>({
  maxBytes: DEFAULT_THUMB_WEBVIEW_CACHE_BYTES,
  maxEntries: DEFAULT_THUMB_MAX_ENTRIES,
  onEvict: (_key, entry) => releaseThumbnailContent(entry),
});

const failedPages = new Set<number>();
const requestQueue = new ThumbnailRequestQueue<ThumbnailPageContent>();
const mountedCards = new Map<number, MountedThumbSlotDOM>();
const overviewMountedCards = new Map<number, MountedThumbSlotDOM>();
const overviewOpenListeners = new Set<(open: boolean) => void>();

let panelEl: HTMLElement | null = null;
let dockBtnEl: HTMLButtonElement | null = null;
let closeBtnEl: HTMLButtonElement | null = null;
let stripViewportEl: HTMLDivElement | null = null;
let stripSpacerEl: HTMLDivElement | null = null;
let overviewEl: HTMLElement | null = null;
let overviewHeaderEl: HTMLElement | null = null;
let overviewCountEl: HTMLElement | null = null;
let overviewDirEl: HTMLElement | null = null;
let overviewCloseBtnEl: HTMLButtonElement | null = null;
let overviewViewportEl: HTMLDivElement | null = null;
let overviewSpacerEl: HTMLDivElement | null = null;
let overviewScrollbarEl: HTMLDivElement | null = null;
let overviewScrollbarThumbEl: HTMLDivElement | null = null;
let overviewScrollbarDrag: {
  pointerId: number;
  startClientY: number;
  startThumbOffset: number;
  trackTravel: number;
  maxScroll: number;
  trackEl: HTMLElement;
} | null = null;
let overviewFlightEl: HTMLDivElement | null = null;
let readingAreaEl: HTMLElement | null = null;
let appShellEl: HTMLElement | null = null;

function getDockReferenceSize(windowWidth?: number, windowHeight?: number): { width: number; height: number } {
  if (
    typeof windowWidth === "number" &&
    typeof windowHeight === "number" &&
    Number.isFinite(windowWidth) &&
    Number.isFinite(windowHeight) &&
    windowWidth > 0 &&
    windowHeight > 0
  ) {
    return { width: windowWidth, height: windowHeight };
  }
  return getWindowViewportSize();
}

function updateDockButtonUi(): void {
  if (!dockBtnEl) return;
  const moveToBottom = resolvedDock === "left";
  const label = moveToBottom ? "Move navigator to the bottom" : "Move navigator to the left";
  dockBtnEl.setAttribute("aria-label", label);
  dockBtnEl.title = label;
  const iconSlot = dockBtnEl.querySelector<HTMLElement>(".btn-icon");
  const bottomIcon = dockBtnEl.querySelector<HTMLElement>(".thumb-dock-icon-bottom");
  const leftIcon = dockBtnEl.querySelector<HTMLElement>(".thumb-dock-icon-left");
  if (bottomIcon && leftIcon) {
    bottomIcon.hidden = !moveToBottom;
    leftIcon.hidden = moveToBottom;
  } else if (iconSlot) {
    iconSlot.dataset.icon = moveToBottom ? "dock-bottom" : "dock-left";
  }
}

function syncAppShellOffsets(): void {
  if (!appShellEl) return;
  if (!panelOpen || !activeSource) {
    appShellEl.style.setProperty("--thumb-left-offset", "0px");
    appShellEl.style.setProperty("--thumb-bottom-offset", "0px");
    return;
  }
  if (resolvedDock === "left") {
    appShellEl.style.setProperty("--thumb-left-offset", "176px");
    appShellEl.style.setProperty("--thumb-bottom-offset", "0px");
  } else {
    appShellEl.style.setProperty("--thumb-left-offset", "0px");
    appShellEl.style.setProperty("--thumb-bottom-offset", "132px");
  }
}

function syncToolbarTriggerUi(): void {
  const buttons = [
    document.getElementById("pdf-thumbs-btn") as HTMLButtonElement | null,
    document.getElementById("epub-thumbs-btn") as HTMLButtonElement | null,
    document.getElementById("cbz-thumbs-btn") as HTMLButtonElement | null,
  ];
  for (const btn of buttons) {
    if (!btn) continue;
    const isCurrent = Boolean(activeSource && btn === activeSource.toolbarBtnEl);
    btn.classList.toggle("active", isCurrent && panelOpen);
    btn.setAttribute("aria-expanded", String(isCurrent && panelOpen));
    setToolbarButtonDisabled(btn, !isCurrent);
  }

  const overviewButtons = [
    document.getElementById("pdf-overview-btn") as HTMLButtonElement | null,
    document.getElementById("epub-overview-btn") as HTMLButtonElement | null,
    document.getElementById("cbz-overview-btn") as HTMLButtonElement | null,
  ];
  for (const btn of overviewButtons) {
    if (!btn) continue;
    const isCurrent = Boolean(activeSource && btn === activeSource.overviewBtnEl);
    btn.classList.toggle("active", isCurrent && overviewOpen);
    btn.setAttribute("aria-expanded", String(isCurrent && overviewOpen));
    setToolbarButtonDisabled(btn, !isCurrent);
  }
  panelEl?.setAttribute("aria-hidden", String(!panelOpen || !activeSource || overviewOpen));
}

function clearCloseUnmountTimer(): void {
  if (closeUnmountTimer !== null) {
    window.clearTimeout(closeUnmountTimer);
    closeUnmountTimer = null;
  }
}

function runWithoutPanelTransition(fn: () => void): void {
  if (!panelEl) {
    fn();
    return;
  }
  panelEl.classList.add("is-no-transition");
  fn();
  void panelEl.offsetWidth;
  panelEl.classList.remove("is-no-transition");
}

function syncDockClasses(
  windowWidth?: number,
  windowHeight?: number,
  options?: { suppressTransition?: boolean }
): void {
  const { width, height } = getDockReferenceSize(windowWidth, windowHeight);
  const nextDock = resolveThumbnailDock(dockPreference, width, height);
  const dockChanged = nextDock !== resolvedDock;
  resolvedDock = nextDock;

  const applyDockDom = (): void => {
    if (panelEl) {
      panelEl.classList.toggle("is-left", resolvedDock === "left");
      panelEl.classList.toggle("is-bottom", resolvedDock === "bottom");
      panelEl.hidden = !activeSource;
      panelEl.classList.toggle("is-open", Boolean(panelOpen && activeSource));
      panelEl.setAttribute("aria-hidden", String(!panelOpen || !activeSource || overviewOpen));
    }

    for (const frame of document.querySelectorAll<HTMLElement>(".reader-main-frame")) {
      const isBottomFrame = Boolean(
        activeSource && frame === activeSource.frameEl && resolvedDock === "bottom"
      );
      frame.classList.toggle("is-thumb-bottom", isBottomFrame);
    }
  };

  if (options?.suppressTransition || dockChanged) {
    runWithoutPanelTransition(applyDockDom);
  } else {
    applyDockDom();
  }

  updateDockButtonUi();
  syncAppShellOffsets();
  syncToolbarTriggerUi();
}

function unmountCardMap(cards: Map<number, MountedThumbSlotDOM>, spacerEl: HTMLElement | null): void {
  for (const card of cards.values()) {
    for (const img of card.imgEls) {
      img.src = "";
    }
    card.buttonEl.remove();
  }
  cards.clear();
  if (spacerEl) {
    spacerEl.style.width = "";
    spacerEl.style.height = "";
  }
}

function unmountAllCards(): void {
  unmountCardMap(mountedCards, stripSpacerEl);
}

function unmountAllOverviewCards(): void {
  unmountCardMap(overviewMountedCards, overviewSpacerEl);
}

function getPinnedKeysForCurrentWindow(): Set<string> {
  const pinned = new Set<string>();
  if (!activeSource) return pinned;
  for (const p of activeSource.activePages) {
    pinned.add(pageKey(p));
  }
  const win = overviewOpen ? lastOverviewWindow : lastLoadedWindow;
  if (win) {
    for (let i = win.startIndex; i <= win.endIndex; i += 1) {
      const item = activeSource.items[i];
      if (!item) continue;
      for (const p of item.pageIndices) {
        pinned.add(pageKey(p));
      }
    }
  }
  return pinned;
}

function buildPreviewStageContent(
  card: MountedThumbSlotDOM,
  item: ThumbnailStripItem,
  source: ThumbnailSourceConfig,
  stageSize: { width: number; height: number },
  modeKey: string,
  fadeInPageIndex?: number
): void {
  const activeSet = new Set(source.activePages);
  const isActive = item.pageIndices.some((p) => activeSet.has(p));
  card.buttonEl.classList.toggle("is-active", isActive);
  card.buttonEl.setAttribute("aria-current", isActive ? "page" : "false");
  card.labelEl.textContent = item.label;

  const pageStates = item.visualPageIndices.map((p) => {
    const cached = thumbCache.get(pageKey(p));
    if (cached?.kind === "image") return `img:${cached.objectUrl}`;
    if (cached?.kind === "card") return `card:${cached.title}:${cached.excerpt.length}`;
    if (cached?.kind === "blank") return `blank:${cached.background ?? ""}`;
    if (failedPages.has(p)) return `fail:${p}`;
    return `wait:${p}`;
  });
  const stateKey = `${modeKey}|${item.isPaired ? 2 : 1}|${source.gutterEnabled ? 1 : 0}|${item.aspectRatio.toFixed(2)}|${pageStates.join(",")}`;
  if (card.renderedStateKey === stateKey) {
    return;
  }
  card.renderedStateKey = stateKey;
  card.imgEls = [];

  const stageEl = card.stageEl;
  stageEl.className = "thumbnail-preview-stage";
  if (item.isPaired) {
    stageEl.classList.add("is-paired");
    if (source.gutterEnabled) {
      stageEl.classList.add("has-gutter");
    }
  }
  stageEl.style.width = `${stageSize.width}px`;
  stageEl.style.height = `${stageSize.height}px`;
  stageEl.style.aspectRatio = `${item.aspectRatio.toFixed(3)}`;

  const frag = document.createDocumentFragment();

  for (const p of item.visualPageIndices) {
    const cached = thumbCache.get(pageKey(p));
    const shouldFadeIn = p === fadeInPageIndex;
    if (cached?.kind === "image") {
      const img = document.createElement("img");
      img.className = shouldFadeIn ? "thumbnail-img is-thumb-fade-in" : "thumbnail-img";
      img.alt = "";
      img.draggable = false;
      img.decoding = "async";
      img.src = cached.objectUrl;
      card.imgEls.push(img);
      frag.appendChild(img);
    } else if (cached?.kind === "card") {
      const textCard = document.createElement("div");
      textCard.className = shouldFadeIn ? "thumbnail-text-card is-thumb-fade-in" : "thumbnail-text-card";
      const titleEl = document.createElement("div");
      titleEl.className = "thumbnail-text-title";
      titleEl.textContent = cached.title || item.cardTitle || `Section ${p + 1}`;
      textCard.appendChild(titleEl);
      if (cached.excerpt) {
        const excerptEl = document.createElement("div");
        excerptEl.className = "thumbnail-text-excerpt";
        excerptEl.textContent = cached.excerpt;
        textCard.appendChild(excerptEl);
      }
      frag.appendChild(textCard);
    } else if (cached?.kind === "blank") {
      const blankEl = document.createElement("div");
      blankEl.className = shouldFadeIn ? "thumbnail-blank-page is-thumb-fade-in" : "thumbnail-blank-page";
      if (cached.background) {
        blankEl.style.background = cached.background;
      }
      frag.appendChild(blankEl);
    } else {
      const placeholder = document.createElement("div");
      placeholder.className = "thumbnail-placeholder";
      if (item.cardTitle) {
        placeholder.classList.add("is-chapter");
        const titleEl = document.createElement("span");
        titleEl.className = "thumbnail-placeholder-title";
        titleEl.textContent = item.cardTitle;
        placeholder.appendChild(titleEl);
      } else {
        const numEl = document.createElement("span");
        numEl.className = "thumbnail-placeholder-num";
        numEl.textContent = `${p + 1}`;
        placeholder.appendChild(numEl);
      }
      frag.appendChild(placeholder);
    }
  }

  stageEl.replaceChildren(frag);
}

function createCardElement(
  item: ThumbnailStripItem,
  source: ThumbnailSourceConfig,
  mode: "strip" | "overview",
  stageSize: { width: number; height: number },
  modeKey: string
): MountedThumbSlotDOM {
  const buttonEl = document.createElement("button");
  buttonEl.type = "button";
  buttonEl.className =
    mode === "overview" ? "thumbnail-card thumbnail-overview-card" : "thumbnail-card";
  buttonEl.dataset.itemIndex = String(item.itemIndex);
  if (mode === "overview") {
    buttonEl.setAttribute("role", "gridcell");
    buttonEl.tabIndex = item.itemIndex === overviewFocusedIndex ? 0 : -1;
  }
  buttonEl.setAttribute(
    "aria-label",
    item.cardTitle ? `${item.cardTitle} (Section ${item.label})` : `Page ${item.label}`
  );
  buttonEl.addEventListener("click", () => {
    if (!activeSource) return;
    if (mode === "overview") {
      selectOverviewItem(item.itemIndex);
      return;
    }
    activeSource.onSelectPage(item.primaryPageIndex);
  });
  if (mode === "overview") {
    buttonEl.addEventListener("focus", () => {
      if (!overviewOpen || overviewFocusedIndex === item.itemIndex) return;
      overviewFocusedIndex = item.itemIndex;
      syncOverviewFocusedCard();
    });
  }

  const previewFrameEl = document.createElement("div");
  previewFrameEl.className = "thumbnail-preview-frame";
  const stageEl = document.createElement("div");
  previewFrameEl.appendChild(stageEl);

  const labelEl = document.createElement("div");
  labelEl.className = "thumbnail-card-label";

  buttonEl.appendChild(previewFrameEl);
  buttonEl.appendChild(labelEl);

  const card: MountedThumbSlotDOM = {
    itemIndex: item.itemIndex,
    pageIndices: [...item.pageIndices],
    buttonEl,
    previewFrameEl,
    stageEl,
    labelEl,
    imgEls: [],
    renderedStateKey: "",
  };
  buildPreviewStageContent(card, item, source, stageSize, modeKey);
  return card;
}

function positionCard(card: MountedThumbSlotDOM, itemIndex: number): void {
  const stride = resolvedDock === "left" ? THUMB_LEFT_STRIDE_PX : THUMB_BOTTOM_STRIDE_PX;
  const offset = itemIndex * stride;
  card.buttonEl.style.transform =
    resolvedDock === "left" ? `translate3d(0, ${offset}px, 0)` : `translate3d(${offset}px, 0, 0)`;
}

function renderVirtualizedStrip(): void {
  if (!panelOpen || overviewOpen || !activeSource || !stripViewportEl || !stripSpacerEl) {
    return;
  }

  const items = activeSource.items;
  const stride = resolvedDock === "left" ? THUMB_LEFT_STRIDE_PX : THUMB_BOTTOM_STRIDE_PX;
  const scrollOffset = resolvedDock === "left" ? stripViewportEl.scrollTop : stripViewportEl.scrollLeft;
  const viewportSize =
    resolvedDock === "left" ? stripViewportEl.clientHeight : stripViewportEl.clientWidth;

  const win = computeThumbnailVirtualWindow({
    itemCount: items.length,
    itemStride: stride,
    scrollOffset,
    viewportSize,
    overscan: THUMB_VIRTUAL_OVERSCAN,
  });
  lastLoadedWindow = win;

  if (resolvedDock === "left") {
    stripSpacerEl.style.height = `${win.totalSize}px`;
    stripSpacerEl.style.width = "100%";
  } else {
    stripSpacerEl.style.width = `${win.totalSize}px`;
    stripSpacerEl.style.height = "100%";
  }

  for (const [idx, card] of Array.from(mountedCards.entries())) {
    if (idx < win.startIndex || idx > win.endIndex) {
      for (const img of card.imgEls) {
        img.src = "";
      }
      card.buttonEl.remove();
      mountedCards.delete(idx);
    }
  }

  const frag = document.createDocumentFragment();
  for (let i = win.startIndex; i <= win.endIndex; i += 1) {
    const item = items[i];
    if (!item) continue;
    const stageSize = computeThumbnailStageSize(item.aspectRatio, resolvedDock);
    let card = mountedCards.get(i);
    if (!card) {
      card = createCardElement(item, activeSource, "strip", stageSize, resolvedDock);
      mountedCards.set(i, card);
      frag.appendChild(card.buttonEl);
    } else {
      buildPreviewStageContent(card, item, activeSource, stageSize, resolvedDock);
    }
    positionCard(card, i);
  }
  if (frag.childNodes.length > 0) {
    stripSpacerEl.appendChild(frag);
  }

  const visibleKeys: string[] = [];
  const overscanKeys: string[] = [];
  for (let i = win.startIndex; i <= win.endIndex; i += 1) {
    const item = items[i];
    if (!item) continue;
    const isVisible = i >= win.visibleStartIndex && i <= win.visibleEndIndex;
    for (const p of item.visualPageIndices) {
      if (failedPages.has(p)) continue;
      const key = pageKey(p);
      if (thumbCache.has(key)) continue;
      if (isVisible) {
        visibleKeys.push(key);
      } else {
        overscanKeys.push(key);
      }
    }
  }

  const ordered = prioritizeThumbnailKeys(visibleKeys, overscanKeys);
  requestQueue.setQueue(ordered);
}

function scheduleStripUpdate(): void {
  if (!panelOpen || !activeSource) return;
  if (scrollPumpRafId !== null) return;
  scrollPumpRafId = requestAnimationFrame(() => {
    scrollPumpRafId = null;
    renderVirtualizedStrip();
  });
}

function syncStripSpacerSize(): void {
  if (!panelOpen || !activeSource || !stripSpacerEl) return;
  const stride = resolvedDock === "left" ? THUMB_LEFT_STRIDE_PX : THUMB_BOTTOM_STRIDE_PX;
  const { totalSize } = computeThumbnailVirtualWindow({
    itemCount: activeSource.items.length,
    itemStride: stride,
    scrollOffset: 0,
    viewportSize: 1,
    overscan: THUMB_VIRTUAL_OVERSCAN,
  });
  if (resolvedDock === "left") {
    stripSpacerEl.style.height = `${totalSize}px`;
    stripSpacerEl.style.width = "100%";
  } else {
    stripSpacerEl.style.width = `${totalSize}px`;
    stripSpacerEl.style.height = "100%";
  }
}

function ensureActiveThumbnailVisible(forceCenter: boolean): void {
  if (!panelOpen || !activeSource || !stripViewportEl) return;
  const activeIdx = findActiveThumbnailItemIndex(activeSource.items, activeSource.activePages);
  if (activeIdx < 0) return;
  if (!forceCenter && activeIdx === lastAutoScrolledItemIndex) return;

  // Size the virtual spacer before scrolling so newly opened strips never clamp scrollTop/scrollLeft to 0.
  syncStripSpacerSize();

  const stride = resolvedDock === "left" ? THUMB_LEFT_STRIDE_PX : THUMB_BOTTOM_STRIDE_PX;
  const cardSize = stride - 8;
  const pad = 8;
  const itemStart = pad + activeIdx * stride;
  const itemEnd = itemStart + cardSize;

  if (resolvedDock === "left") {
    const vpSize = stripViewportEl.clientHeight;
    if (vpSize <= 0) return;
    lastAutoScrolledItemIndex = activeIdx;
    const curStart = stripViewportEl.scrollTop;
    const curEnd = curStart + vpSize;
    if (forceCenter) {
      stripViewportEl.scrollTop = Math.max(0, itemStart + cardSize / 2 - vpSize / 2);
    } else if (itemStart < curStart + pad) {
      stripViewportEl.scrollTop = Math.max(0, itemStart - pad);
    } else if (itemEnd > curEnd - pad) {
      stripViewportEl.scrollTop = Math.max(0, itemEnd - vpSize + pad);
    }
  } else {
    const vpSize = stripViewportEl.clientWidth;
    if (vpSize <= 0) return;
    lastAutoScrolledItemIndex = activeIdx;
    const curStart = stripViewportEl.scrollLeft;
    const curEnd = curStart + vpSize;
    if (forceCenter) {
      stripViewportEl.scrollLeft = Math.max(0, itemStart + cardSize / 2 - vpSize / 2);
    } else if (itemStart < curStart + pad) {
      stripViewportEl.scrollLeft = Math.max(0, itemStart - pad);
    } else if (itemEnd > curEnd - pad) {
      stripViewportEl.scrollLeft = Math.max(0, itemEnd - vpSize + pad);
    }
  }
}

function scheduleBusyResumeIfNeeded(): void {
  if ((!panelOpen && !overviewOpen) || !activeSource) return;
  if (busyResumeTimer !== null) return;
  busyResumeTimer = window.setTimeout(() => {
    busyResumeTimer = null;
    if ((!panelOpen && !overviewOpen) || !activeSource) return;
    if (!overviewOpen && activeSource.isBusy?.()) {
      scheduleBusyResumeIfNeeded();
      return;
    }
    requestQueue.pump();
  }, 150);
}

function attachPanelToActiveFrame(): void {
  if (!panelEl || !activeSource?.frameEl) return;
  if (panelEl.parentElement !== activeSource.frameEl) {
    activeSource.frameEl.appendChild(panelEl);
  }
}

function configureQueueForActiveSource(): void {
  if (!activeSource) return;
  const source = activeSource;
  const session = activeSessionId;
  requestQueue.configure({
    sessionId: session,
    docId: source.docId,
    maxConcurrency: source.maxConcurrency ?? DEFAULT_THUMB_CONCURRENCY,
    isCached: (key) => thumbCache.has(key),
    isPaused: () => {
      if ((!panelOpen && !overviewOpen) || !activeSource || activeSessionId !== session) {
        return true;
      }
      // Pause thumbnail fetches and DOM swaps during the 300 ms Overview zoom transitions.
      if (overviewTransitionMode !== "idle") {
        return true;
      }
      if (!overviewOpen && activeSource.isBusy?.()) {
        scheduleBusyResumeIfNeeded();
        return true;
      }
      return false;
    },
    fetcher: (key) => source.fetchPage(parsePageKey(key)),
    onComplete: (key, content) => {
      if (session !== activeSessionId || !activeSource) {
        releaseThumbnailContent(content);
        return;
      }
      const pIdx = parsePageKey(key);
      if (!content) {
        failedPages.add(pIdx);
        return;
      }
      failedPages.delete(pIdx);
      const pinned = getPinnedKeysForCurrentWindow();
      thumbCache.set(key, content, content.byteSize, pinned);
      if (panelOpen) {
        for (const card of mountedCards.values()) {
          if (card.pageIndices.includes(pIdx)) {
            const item = activeSource.items[card.itemIndex];
            if (item) {
              buildPreviewStageContent(
                card,
                item,
                activeSource,
                computeThumbnailStageSize(item.aspectRatio, resolvedDock),
                resolvedDock
              );
            }
          }
        }
      }
      if (overviewOpen && lastOverviewMetrics) {
        const metrics = lastOverviewMetrics;
        const modeKey = `grid:${metrics.cardWidth}x${metrics.cardHeight}`;
        for (const card of overviewMountedCards.values()) {
          if (card.pageIndices.includes(pIdx)) {
            const item = activeSource.items[card.itemIndex];
            if (item) {
              // Fade in only the page half that just finished loading; already-cached halves stay steady.
              buildPreviewStageContent(
                card,
                item,
                activeSource,
                computeOverviewStageSize(item.aspectRatio, metrics.cardWidth, metrics.cardHeight),
                modeKey,
                pIdx
              );
            }
          }
        }
      }
    },
    onDiscard: (content) => releaseThumbnailContent(content),
  });
}

// ---------------------------------------------------------------------------
// Full-Window Thumbnail Overview Controller (shares cache & requestQueue)
// ---------------------------------------------------------------------------

function isHigherModalOpen(): boolean {
  if (typeof document === "undefined" || !document.body) return false;
  return (
    document.body.classList.contains("is-context-menu-open") ||
    document.body.classList.contains("is-settings-open") ||
    document.body.classList.contains("is-toc-open")
  );
}

function isTextControlTarget(target: EventTarget | null): boolean {
  if (!isElementNode(target)) return false;
  const tag = target.tagName.toUpperCase();
  return (
    tag === "INPUT" ||
    tag === "TEXTAREA" ||
    tag === "SELECT" ||
    (target as HTMLElement).isContentEditable === true
  );
}

function notifyOverviewOpen(): void {
  const openState = isThumbnailOverviewOpen();
  for (const listener of overviewOpenListeners) {
    listener(openState);
  }
}

function syncOverviewFocusedCard(): void {
  for (const [idx, card] of overviewMountedCards.entries()) {
    const focused = idx === overviewFocusedIndex;
    card.buttonEl.classList.toggle("is-focused", focused);
    card.buttonEl.tabIndex = focused ? 0 : -1;
  }
}

function getOverviewMetricsForActiveSource(): OverviewGridMetrics {
  const width = overviewViewportEl?.clientWidth || window.innerWidth || 800;
  const items = activeSource?.items ?? [];
  const hasPairedSpreads = shouldUseWideOverviewCards(items);
  return computeOverviewGridMetrics({
    viewportWidth: width,
    hasPairedSpreads,
    itemCount: items.length,
  });
}

function syncOverviewHeader(): void {
  if (!activeSource) {
    if (overviewCountEl) overviewCountEl.textContent = "";
    if (overviewDirEl) overviewDirEl.hidden = true;
    return;
  }
  const items = activeSource.items;
  const hasPairedSpreads = items.some((item) => item.isPaired);
  const totalPages = items.reduce((sum, item) => sum + Math.max(1, item.pageIndices.length), 0);
  if (overviewCountEl) {
    overviewCountEl.textContent = formatOverviewCountLabel({
      format: activeSource.format,
      itemCount: items.length,
      totalPages,
      hasPairedSpreads,
    });
  }
  if (overviewDirEl) {
    overviewDirEl.hidden = activeSource.readingDirection !== "rtl";
  }
}

function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

function canRunOverviewWebAnimations(): boolean {
  return (
    !prefersReducedMotion() &&
    typeof HTMLElement !== "undefined" &&
    typeof HTMLElement.prototype.animate === "function"
  );
}

function clearOverviewAnimationInlineStyles(el: HTMLElement | null): void {
  if (!el) return;
  el.style.transform = "";
  el.style.transformOrigin = "";
  el.style.opacity = "";
  el.style.clipPath = "";
  el.style.borderRadius = "";
  el.style.willChange = "";
}

function waitOneFrame(): Promise<void> {
  return new Promise((resolve) => {
    requestAnimationFrame(() => resolve());
  });
}

function getActiveReaderToolbarEl(source: ThumbnailSourceConfig | null): HTMLElement | null {
  return source?.frameEl?.parentElement?.querySelector<HTMLElement>(".pdf-toolbar") ?? null;
}

function clearToolbarFadeAnimation(): void {
  if (activeToolbarFadeAnim) {
    try {
      activeToolbarFadeAnim.cancel();
    } catch {
      // Ignore cancellation errors on finished toolbar animations.
    }
    activeToolbarFadeAnim = null;
  }
  clearOverviewAnimationInlineStyles(activeZoomingToolbarEl);
  activeZoomingToolbarEl = null;
}

function clearPanelFadeAnimation(): void {
  if (activePanelFadeAnim) {
    try {
      activePanelFadeAnim.cancel();
    } catch {
      // Ignore cancellation errors on finished navigator panel animations.
    }
    activePanelFadeAnim = null;
  }
  clearOverviewAnimationInlineStyles(activeZoomingPanelEl);
  activeZoomingPanelEl = null;
}

function cancelOverviewScrollbarDrag(): void {
  const drag = overviewScrollbarDrag;
  if (!drag) return;
  overviewScrollbarDrag = null;
  drag.trackEl.classList.remove("is-dragging");
  try {
    if (drag.trackEl.hasPointerCapture(drag.pointerId)) {
      drag.trackEl.releasePointerCapture(drag.pointerId);
    }
  } catch {
    // Ignore pointer capture release errors if the pointer already ended.
  }
}

function syncOverviewOverlayScrollbar(): void {
  if (!overviewScrollbarEl || !overviewScrollbarThumbEl) return;
  if (!overviewOpen || !activeSource || !overviewViewportEl) {
    cancelOverviewScrollbarDrag();
    overviewScrollbarEl.hidden = true;
    return;
  }

  const clientH = overviewViewportEl.clientHeight;
  const scrollH = overviewViewportEl.scrollHeight;
  // Match CSS 2px top + 2px bottom margins on `.pdf-overlay-scrollbar.is-vertical`.
  const trackLen = Math.max(0, clientH - 4);
  const metrics = computeOverlayScrollbarMetrics({
    clientSize: clientH,
    scrollSize: scrollH,
    scrollOffset: overviewViewportEl.scrollTop,
    trackLength: trackLen,
    minThumbSize: PDF_OVERLAY_SCROLLBAR_MIN_THUMB_PX,
  });

  overviewScrollbarEl.hidden = !metrics.visible;
  if (!metrics.visible) {
    cancelOverviewScrollbarDrag();
    return;
  }
  overviewScrollbarThumbEl.style.height = `${metrics.thumbSize}px`;
  overviewScrollbarThumbEl.style.transform = `translate3d(0, ${metrics.thumbOffset.toFixed(2)}px, 0)`;
}

function wireOverviewOverlayScrollbar(): void {
  const trackEl = overviewScrollbarEl;
  if (!trackEl) return;

  trackEl.addEventListener("pointerdown", (event) => {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    if (!overviewOpen || overviewTransitionMode !== "idle" || !overviewViewportEl) return;

    const clientH = overviewViewportEl.clientHeight;
    const scrollH = overviewViewportEl.scrollHeight;
    const trackLen = Math.max(0, clientH - 4);
    const metrics = computeOverlayScrollbarMetrics({
      clientSize: clientH,
      scrollSize: scrollH,
      scrollOffset: overviewViewportEl.scrollTop,
      trackLength: trackLen,
      minThumbSize: PDF_OVERLAY_SCROLLBAR_MIN_THUMB_PX,
    });
    if (!metrics.visible) return;

    const trackRect = trackEl.getBoundingClientRect();
    const pointerOffset = event.clientY - trackRect.top;
    let startThumbOffset = metrics.thumbOffset;
    if (pointerOffset < metrics.thumbOffset || pointerOffset > metrics.thumbOffset + metrics.thumbSize) {
      startThumbOffset = clamp(pointerOffset - metrics.thumbSize * 0.5, 0, metrics.trackTravel);
      overviewViewportEl.scrollTop = computeScrollOffsetFromOverlayThumb({
        thumbOffset: startThumbOffset,
        trackTravel: metrics.trackTravel,
        maxScroll: metrics.maxScroll,
      });
      syncOverviewOverlayScrollbar();
      scheduleOverviewUpdate();
    }

    cancelOverviewScrollbarDrag();
    overviewScrollbarDrag = {
      pointerId: event.pointerId,
      startClientY: event.clientY,
      startThumbOffset,
      trackTravel: metrics.trackTravel,
      maxScroll: metrics.maxScroll,
      trackEl,
    };
    trackEl.classList.add("is-dragging");
    try {
      trackEl.setPointerCapture(event.pointerId);
    } catch {
      // Ignore capture failures on synthetic/cancelled pointers.
    }
  });

  trackEl.addEventListener("pointermove", (event) => {
    const drag = overviewScrollbarDrag;
    if (!drag || event.pointerId !== drag.pointerId || !overviewViewportEl) return;
    event.preventDefault();
    const nextThumbOffset = clamp(
      drag.startThumbOffset + (event.clientY - drag.startClientY),
      0,
      drag.trackTravel
    );
    overviewViewportEl.scrollTop = computeScrollOffsetFromOverlayThumb({
      thumbOffset: nextThumbOffset,
      trackTravel: drag.trackTravel,
      maxScroll: drag.maxScroll,
    });
    syncOverviewOverlayScrollbar();
    scheduleOverviewUpdate();
  });

  const endDrag = (event: PointerEvent): void => {
    const drag = overviewScrollbarDrag;
    if (!drag || event.pointerId !== drag.pointerId) return;
    cancelOverviewScrollbarDrag();
  };

  trackEl.addEventListener("pointerup", endDrag);
  trackEl.addEventListener("pointercancel", endDrag);
  trackEl.addEventListener("contextmenu", (event) => {
    event.preventDefault();
    event.stopPropagation();
  });
}

function cancelOverviewTransition(): void {
  overviewTransitionSeq += 1;
  overviewTransitionMode = "idle";
  cancelOverviewScrollbarDrag();
  if (overviewOpenRafId !== null) {
    cancelAnimationFrame(overviewOpenRafId);
    overviewOpenRafId = null;
  }
  if (overviewSettleRafId !== null) {
    cancelAnimationFrame(overviewSettleRafId);
    overviewSettleRafId = null;
  }
  for (const anim of activeOverviewAnimations) {
    try {
      anim.cancel();
    } catch {
      // Ignore already-finished animation cancellation errors.
    }
  }
  activeOverviewAnimations = [];
  clearToolbarFadeAnimation();
  clearPanelFadeAnimation();
  clearOverviewAnimationInlineStyles(activeZoomingReaderEl);
  activeZoomingReaderEl = null;
  if (activeZoomingFrameEl) {
    activeZoomingFrameEl.classList.remove("is-overview-zooming");
    activeZoomingFrameEl = null;
  }
  document.body?.classList.remove("is-thumb-overview-animating", "is-thumb-overview-closing");
  if (overviewEl) {
    overviewEl.classList.remove("is-animating");
    clearOverviewAnimationInlineStyles(overviewEl);
  }
  clearOverviewAnimationInlineStyles(overviewViewportEl);
  clearOverviewAnimationInlineStyles(overviewHeaderEl);
  if (activeFlightSourceCard) {
    activeFlightSourceCard.buttonEl.classList.remove("is-flight-source");
    activeFlightSourceCard = null;
  }
  if (overviewFlightEl) {
    // Hide before resetting inline transforms so the clone never flashes back at its origin.
    overviewFlightEl.hidden = true;
    clearOverviewAnimationInlineStyles(overviewFlightEl);
    overviewFlightEl.style.left = "";
    overviewFlightEl.style.top = "";
    overviewFlightEl.style.width = "";
    overviewFlightEl.style.height = "";
    overviewFlightEl.replaceChildren();
  }
}

function syncOverviewSpacerAndScroll(targetIndex: number): OverviewGridMetrics | null {
  if (!overviewViewportEl || !overviewSpacerEl) return null;
  const initialMetrics = getOverviewMetricsForActiveSource();
  // Size the spacer first so vertical overflow settles and scrollTop never clamps to 0.
  overviewSpacerEl.style.height = `${initialMetrics.totalHeight}px`;
  const settledMetrics = getOverviewMetricsForActiveSource();
  if (settledMetrics.totalHeight !== initialMetrics.totalHeight) {
    overviewSpacerEl.style.height = `${settledMetrics.totalHeight}px`;
  }
  if (targetIndex >= 0) {
    overviewViewportEl.scrollTop = computeOverviewScrollTopForItem({
      itemIndex: targetIndex,
      metrics: settledMetrics,
      viewportHeight: overviewViewportEl.clientHeight,
      currentScrollTop: 0,
      align: "center",
    });
  } else {
    overviewViewportEl.scrollTop = 0;
  }
  syncOverviewOverlayScrollbar();
  return settledMetrics;
}

function getVisibleReaderRects(
  source: ThumbnailSourceConfig,
  readingRect: OverviewRect
): { containerRect: OverviewRect; readerRect: OverviewRect } | null {
  const containerEl = source.transitionContainerEl ?? source.frameEl;
  if (!containerEl) return null;
  const rawContainer = containerEl.getBoundingClientRect();
  if (rawContainer.width <= 0 || rawContainer.height <= 0) return null;
  const containerRect = toLocalOverviewRect(rawContainer, readingRect);
  const stageEl = source.getPageStageEl?.() ?? null;
  if (stageEl) {
    const rawStage = stageEl.getBoundingClientRect();
    if (rawStage.width > 0 && rawStage.height > 0) {
      const localStage = toLocalOverviewRect(rawStage, readingRect);
      const visible = intersectOverviewRects(localStage, containerRect);
      return {
        containerRect,
        readerRect: visible ?? containerRect,
      };
    }
  }
  return {
    containerRect,
    readerRect: containerRect,
  };
}

function finalizeOverviewClose(
  restoreFocus: boolean,
  expectedSource: ThumbnailSourceConfig | null
): void {
  if (overviewEl) {
    overviewEl.classList.remove("is-open", "is-animating");
    overviewEl.setAttribute("aria-hidden", "true");
    overviewEl.hidden = true;
  }
  if (overviewScrollbarEl) {
    overviewScrollbarEl.hidden = true;
  }
  cancelOverviewTransition();
  unmountAllOverviewCards();
  lastOverviewWindow = null;
  lastOverviewMetrics = null;
  overviewFocusedIndex = -1;
  if (panelOpen && activeSource && activeSource === expectedSource) {
    requestAnimationFrame(() => {
      renderVirtualizedStrip();
    });
  } else if (!panelOpen) {
    requestQueue.setQueue([]);
  }
  if (restoreFocus && activeSource && activeSource === expectedSource) {
    (activeSource.restoreFocusTarget ?? activeSource.overviewBtnEl)?.focus({
      preventScroll: true,
    });
  }
}

function selectOverviewItem(itemIndex: number): void {
  if (!activeSource || overviewTransitionMode === "closing") return;
  const item = activeSource.items[itemIndex];
  if (!item) return;
  closeOverviewAnimated({
    restoreFocus: true,
    targetItemIndex: itemIndex,
    selectTargetPage: item.primaryPageIndex,
  });
}

function renderVirtualizedOverview(options?: { overscanRows?: number; skipQueue?: boolean }): void {
  if (!overviewOpen || !activeSource || !overviewViewportEl || !overviewSpacerEl) {
    return;
  }

  const items = activeSource.items;
  const metrics = getOverviewMetricsForActiveSource();
  lastOverviewMetrics = metrics;

  const win = computeOverviewVirtualWindow({
    itemCount: items.length,
    metrics,
    scrollTop: overviewViewportEl.scrollTop,
    viewportHeight: overviewViewportEl.clientHeight,
    overscanRows: options?.overscanRows ?? OVERVIEW_OVERSCAN_ROWS,
  });
  lastOverviewWindow = win;
  overviewSpacerEl.style.height = `${win.totalHeight}px`;
  syncOverviewOverlayScrollbar();

  for (const [idx, card] of Array.from(overviewMountedCards.entries())) {
    if (idx < win.startIndex || idx > win.endIndex) {
      for (const img of card.imgEls) {
        img.src = "";
      }
      card.buttonEl.remove();
      overviewMountedCards.delete(idx);
    }
  }

  const modeKey = `grid:${metrics.cardWidth}x${metrics.cardHeight}`;
  const frag = document.createDocumentFragment();
  for (let i = win.startIndex; i <= win.endIndex; i += 1) {
    const item = items[i];
    if (!item) continue;
    const stageSize = computeOverviewStageSize(
      item.aspectRatio,
      metrics.cardWidth,
      metrics.cardHeight
    );
    let card = overviewMountedCards.get(i);
    if (!card) {
      card = createCardElement(item, activeSource, "overview", stageSize, modeKey);
      overviewMountedCards.set(i, card);
      frag.appendChild(card.buttonEl);
    } else {
      buildPreviewStageContent(card, item, activeSource, stageSize, modeKey);
    }
    const pos = computeOverviewCardPosition(i, metrics, activeSource.readingDirection);
    card.buttonEl.style.width = `${metrics.cardWidth}px`;
    card.buttonEl.style.height = `${metrics.cardHeight}px`;
    // Keep virtual cards on 2D translate so the scrolling viewport stays one composited layer.
    card.buttonEl.style.transform = `translate(${pos.x}px, ${pos.y}px)`;
    const focused = i === overviewFocusedIndex;
    card.buttonEl.classList.toggle("is-focused", focused);
    card.buttonEl.tabIndex = focused ? 0 : -1;
  }
  if (frag.childNodes.length > 0) {
    overviewSpacerEl.appendChild(frag);
  }

  if (!options?.skipQueue) {
    const visibleKeys: string[] = [];
    const overscanKeys: string[] = [];
    for (let i = win.startIndex; i <= win.endIndex; i += 1) {
      const item = items[i];
      if (!item) continue;
      const isVisible = i >= win.visibleStartIndex && i <= win.visibleEndIndex;
      for (const p of item.visualPageIndices) {
        if (failedPages.has(p)) continue;
        const key = pageKey(p);
        if (thumbCache.has(key)) continue;
        if (isVisible) {
          visibleKeys.push(key);
        } else {
          overscanKeys.push(key);
        }
      }
    }

    requestQueue.setQueue(prioritizeThumbnailKeys(visibleKeys, overscanKeys));
  }
}

function scheduleOverviewUpdate(): void {
  if (!overviewOpen || !activeSource) return;
  if (overviewScrollRafId !== null) return;
  overviewScrollRafId = requestAnimationFrame(() => {
    overviewScrollRafId = null;
    renderVirtualizedOverview();
  });
}

function closeOverviewImmediate(restoreFocus: boolean): void {
  cancelOverviewTransition();
  if (overviewScrollRafId !== null) {
    cancelAnimationFrame(overviewScrollRafId);
    overviewScrollRafId = null;
  }
  const wasOpen = overviewOpen;
  overviewOpen = false;
  document.body?.classList.remove(
    "is-thumb-overview-open",
    "is-thumb-overview-animating",
    "is-thumb-overview-closing"
  );
  if (overviewEl) {
    overviewEl.classList.remove("is-open", "is-animating");
    overviewEl.setAttribute("aria-hidden", "true");
    overviewEl.hidden = true;
  }
  if (overviewScrollbarEl) {
    overviewScrollbarEl.hidden = true;
  }
  unmountAllOverviewCards();
  lastOverviewWindow = null;
  lastOverviewMetrics = null;
  overviewFocusedIndex = -1;
  syncToolbarTriggerUi();

  if (wasOpen) {
    notifyOverviewOpen();
    if (panelOpen && activeSource) {
      requestAnimationFrame(() => {
        renderVirtualizedStrip();
      });
    } else {
      requestQueue.setQueue([]);
    }
    if (restoreFocus) {
      (activeSource?.restoreFocusTarget ?? activeSource?.overviewBtnEl)?.focus({
        preventScroll: true,
      });
    }
  }
}

function closeOverviewAnimated(options: {
  restoreFocus: boolean;
  targetItemIndex: number;
  selectTargetPage?: number;
}): void {
  void runCloseOverviewAnimated(options);
}

async function runCloseOverviewAnimated(options: {
  restoreFocus: boolean;
  targetItemIndex: number;
  selectTargetPage?: number;
}): Promise<void> {
  if (overviewTransitionMode === "closing") return;
  if (!overviewOpen && overviewTransitionMode === "idle") {
    if (typeof options.selectTargetPage === "number" && activeSource) {
      void activeSource.onSelectPage(options.selectTargetPage);
    }
    return;
  }

  if (
    overviewTransitionMode === "opening" ||
    overviewSettleRafId !== null ||
    activeZoomingReaderEl !== null ||
    activeOverviewAnimations.length > 0
  ) {
    cancelOverviewTransition();
  }

  if (
    !canRunOverviewWebAnimations() ||
    !overviewEl ||
    !overviewViewportEl ||
    !readingAreaEl ||
    !activeSource
  ) {
    const source = activeSource;
    closeOverviewImmediate(options.restoreFocus);
    if (typeof options.selectTargetPage === "number" && source) {
      void source.onSelectPage(options.selectTargetPage);
    }
    return;
  }

  const source = activeSource;
  const mySeq = ++overviewTransitionSeq;
  overviewTransitionMode = "closing";
  cancelOverviewScrollbarDrag();
  if (!panelOpen) {
    requestQueue.setQueue([]);
  }

  if (overviewScrollRafId !== null) {
    cancelAnimationFrame(overviewScrollRafId);
    overviewScrollRafId = null;
  }

  const isSameActiveItem =
    typeof options.selectTargetPage !== "number" ||
    findActiveThumbnailItemIndex(source.items, source.activePages) === options.targetItemIndex;
  const readingRect = readingAreaEl.getBoundingClientRect();
  const initialViewportRect = toLocalOverviewRect(
    overviewViewportEl.getBoundingClientRect(),
    readingRect
  );

  const card =
    options.targetItemIndex >= 0 ? overviewMountedCards.get(options.targetItemIndex) : undefined;
  const initialCardRect = card
    ? toLocalOverviewRect(card.stageEl.getBoundingClientRect(), readingRect)
    : null;
  const cardVisible = Boolean(
    initialCardRect &&
      initialCardRect.width > 0 &&
      initialCardRect.height > 0 &&
      intersectOverviewRects(initialCardRect, initialViewportRect)
  );

  // Block clicks while waiting briefly for high-res page preparation and keep the old reader veiled.
  overviewEl.classList.remove("is-open");
  overviewEl.classList.add("is-animating");
  document.body?.classList.remove("is-thumb-overview-animating");
  document.body?.classList.add("is-thumb-overview-closing");

  let selectPromise: Promise<unknown> | null = null;
  if (typeof options.selectTargetPage === "number") {
    const result = source.onSelectPage(options.selectTargetPage);
    if (result && typeof (result as Promise<unknown>).then === "function") {
      selectPromise = result as Promise<unknown>;
    }
  }

  let targetReady = true;
  if (!isSameActiveItem && cardVisible && selectPromise) {
    const READY_MARKER = Symbol("ready");
    const settled = await Promise.race([
      selectPromise.then(
        () => READY_MARKER,
        () => READY_MARKER
      ),
      new Promise<null>((resolve) =>
        window.setTimeout(() => resolve(null), OVERVIEW_HIGHRES_READY_WAIT_MS)
      ),
    ]);
    if (mySeq !== overviewTransitionSeq || activeSource !== source) return;
    targetReady = settled === READY_MARKER;
    if (targetReady) {
      await waitOneFrame();
      if (mySeq !== overviewTransitionSeq || activeSource !== source) return;
    }
  }

  overviewOpen = false;
  document.body?.classList.remove("is-thumb-overview-open");
  syncToolbarTriggerUi();
  notifyOverviewOpen();
  if (!panelOpen) {
    requestQueue.setQueue([]);
  }

  const animReadingRect = readingAreaEl.getBoundingClientRect();
  const animViewportRect = toLocalOverviewRect(
    overviewViewportEl.getBoundingClientRect(),
    animReadingRect
  );
  const animCardRect = card
    ? toLocalOverviewRect(card.stageEl.getBoundingClientRect(), animReadingRect)
    : null;
  const animCardVisible = Boolean(
    animCardRect &&
      animCardRect.width > 0 &&
      animCardRect.height > 0 &&
      intersectOverviewRects(animCardRect, animViewportRect)
  );

  const easing = "cubic-bezier(0.22, 1, 0.36, 1)";
  const animations: Animation[] = [];

  if (targetReady && card && animCardRect && animCardVisible) {
    const readerRects = getVisibleReaderRects(source, animReadingRect);
    const readerAnimEl = source.transitionContainerEl ?? source.frameEl;
    if (readerRects && readerAnimEl) {
      const plan = computeOverviewZoomOutTransform({
        readerRect: readerRects.readerRect,
        cardRect: animCardRect,
        containerRect: readerRects.containerRect,
        viewportRect: animViewportRect,
      });

      const cardAspect = animCardRect.width / Math.max(1, animCardRect.height);
      const readerAspect = readerRects.readerRect.width / Math.max(1, readerRects.readerRect.height);
      const sameAspect = Math.abs(cardAspect / readerAspect - 1) <= 0.15;

      if (sameAspect) {
        card.buttonEl.classList.add("is-flight-source");
        activeFlightSourceCard = card;
      }

      const startTransform = `translate3d(${plan.readerTranslateX.toFixed(2)}px, ${plan.readerTranslateY.toFixed(2)}px, 0) scale(${plan.readerScale.toFixed(4)})`;
      activeZoomingReaderEl = readerAnimEl;
      readerAnimEl.style.transformOrigin = `${plan.readerOriginX.toFixed(2)}px ${plan.readerOriginY.toFixed(2)}px`;
      readerAnimEl.style.transform = startTransform;
      readerAnimEl.style.opacity = sameAspect ? "1" : "0";
      readerAnimEl.style.willChange = "transform, opacity";

      if (source.frameEl) {
        source.frameEl.classList.add("is-overview-zooming");
        activeZoomingFrameEl = source.frameEl;
      }

      const toolbarEl = getActiveReaderToolbarEl(source);
      if (toolbarEl) {
        clearToolbarFadeAnimation();
        activeZoomingToolbarEl = toolbarEl;
        toolbarEl.style.opacity = "0";
        toolbarEl.style.willChange = "transform, opacity";
      }

      const animatePanelIn = Boolean(panelOpen && panelEl && !panelEl.hidden);
      if (panelEl && animatePanelIn) {
        clearPanelFadeAnimation();
        activeZoomingPanelEl = panelEl;
        panelEl.style.opacity = "0";
        panelEl.style.willChange = "transform, opacity";
      }

      // Reveal the already-positioned high-res live reader cleanly under the opening grid slot.
      document.body?.classList.remove("is-thumb-overview-closing");

      const readerTransformKeyframes: Keyframe[] = sameAspect
        ? [
            { transform: startTransform, opacity: 1 },
            { transform: "translate3d(0, 0, 0) scale(1)", opacity: 1 },
          ]
        : [
            { transform: startTransform, opacity: 0, offset: 0 },
            { opacity: 1, offset: 0.3 },
            { transform: "translate3d(0, 0, 0) scale(1)", opacity: 1, offset: 1 },
          ];
      const readerTransformAnim = readerAnimEl.animate(readerTransformKeyframes, {
        duration: OVERVIEW_ZOOM_IN_DURATION_MS,
        easing,
        fill: "backwards",
      });
      animations.push(readerTransformAnim);
      readerAnimEl.style.transform = "";
      readerAnimEl.style.opacity = "";

      overviewViewportEl.style.transformOrigin = `${plan.gridOriginX.toFixed(2)}px ${plan.gridOriginY.toFixed(2)}px`;
      animations.push(
        overviewViewportEl.animate(
          [
            { transform: "translate3d(0, 0, 0) scale(1)", opacity: 1, offset: 0 },
            { opacity: 0.85, offset: 0.25 },
            { opacity: 0, offset: 0.8 },
            {
              transform: `translate3d(${plan.gridStartTranslateX.toFixed(2)}px, ${plan.gridStartTranslateY.toFixed(2)}px, 0) scale(${plan.gridStartScale.toFixed(4)})`,
              opacity: 0,
              offset: 1,
            },
          ],
          { duration: OVERVIEW_ZOOM_IN_DURATION_MS, easing, fill: "both" }
        )
      );

      if (overviewHeaderEl) {
        animations.push(
          overviewHeaderEl.animate(
            [
              { transform: "translate3d(0, 0, 0)", opacity: 1 },
              { transform: "translate3d(0, -8px, 0)", opacity: 0 },
            ],
            { duration: 160, easing, fill: "both" }
          )
        );
      }

      if (toolbarEl) {
        animations.push(
          toolbarEl.animate(
            [
              { transform: "translate3d(0, 6px, 0)", opacity: 0 },
              { transform: "translate3d(0, 0, 0)", opacity: 1 },
            ],
            { duration: 180, delay: 100, easing, fill: "backwards" }
          )
        );
        toolbarEl.style.opacity = "";
      }

      if (panelEl && animatePanelIn) {
        const panelEnterTransform =
          resolvedDock === "left" ? "translate3d(-6px, 0, 0)" : "translate3d(0, 6px, 0)";
        animations.push(
          panelEl.animate(
            [
              { transform: panelEnterTransform, opacity: 0 },
              { transform: "translate3d(0, 0, 0)", opacity: 1 },
            ],
            { duration: 180, delay: 100, easing, fill: "backwards" }
          )
        );
        panelEl.style.opacity = "";
      }

      activeOverviewAnimations = animations;
      await Promise.allSettled(animations.map((anim) => anim.finished));
      if (mySeq !== overviewTransitionSeq || activeSource !== source) return;
      finalizeOverviewClose(options.restoreFocus, source);
      return;
    }
  }

  if (card && animCardRect && animCardVisible && overviewFlightEl) {
    const readerRects = getVisibleReaderRects(source, animReadingRect);
    const targetItem = source.items[options.targetItemIndex];
    const containerRect = readerRects?.containerRect ?? animViewportRect;
    const targetReaderRect =
      isSameActiveItem && readerRects
        ? readerRects.readerRect
        : computeOverviewTargetReaderRect({
            viewportRect: containerRect,
            format: source.format,
            aspectRatio: targetItem?.aspectRatio ?? 0.72,
          });
    const flight = computeOverviewFlightTransform({
      cardRect: animCardRect,
      targetRect: targetReaderRect,
      viewportRect: animViewportRect,
    });

    const clonedStage = card.stageEl.cloneNode(true);
    overviewFlightEl.replaceChildren(clonedStage);
    overviewFlightEl.style.left = `${animCardRect.left}px`;
    overviewFlightEl.style.top = `${animCardRect.top}px`;
    overviewFlightEl.style.width = `${animCardRect.width}px`;
    overviewFlightEl.style.height = `${animCardRect.height}px`;
    overviewFlightEl.hidden = false;

    card.buttonEl.classList.add("is-flight-source");
    activeFlightSourceCard = card;

    const targetTransform = `translate3d(${flight.translateX.toFixed(2)}px, ${flight.translateY.toFixed(2)}px, 0) scale(${flight.scaleX.toFixed(4)}, ${flight.scaleY.toFixed(4)})`;
    animations.push(
      overviewFlightEl.animate(
        [
          { transform: "translate3d(0, 0, 0) scale(1, 1)", opacity: 1 },
          { transform: targetTransform, opacity: 1 },
        ],
        { duration: OVERVIEW_ZOOM_IN_DURATION_MS, easing, fill: "both" }
      )
    );

    overviewViewportEl.style.transformOrigin = `${flight.gridOriginX.toFixed(2)}px ${flight.gridOriginY.toFixed(2)}px`;
    animations.push(
      overviewViewportEl.animate(
        [
          { transform: "translate3d(0, 0, 0) scale(1)", opacity: 1, offset: 0 },
          { opacity: 0.85, offset: 0.25 },
          { opacity: 0, offset: 0.8 },
          {
            transform: `translate3d(${flight.gridEndTranslateX.toFixed(2)}px, ${flight.gridEndTranslateY.toFixed(2)}px, 0) scale(${flight.gridEndScale.toFixed(4)})`,
            opacity: 0,
            offset: 1,
          },
        ],
        { duration: OVERVIEW_ZOOM_IN_DURATION_MS, easing, fill: "both" }
      )
    );

    if (overviewHeaderEl) {
      animations.push(
        overviewHeaderEl.animate(
          [
            { transform: "translate3d(0, 0, 0)", opacity: 1 },
            { transform: "translate3d(0, -8px, 0)", opacity: 0 },
          ],
          { duration: 160, easing, fill: "both" }
        )
      );
    }

    activeOverviewAnimations = animations;
    await Promise.allSettled(animations.map((anim) => anim.finished));
    if (mySeq !== overviewTransitionSeq || activeSource !== source) return;
    if (overviewEl) {
      overviewEl.hidden = true;
      overviewEl.setAttribute("aria-hidden", "true");
      overviewEl.classList.remove("is-animating");
    }
    unmountAllOverviewCards();

    if (selectPromise) {
      await Promise.race([
        selectPromise.catch(() => undefined),
        new Promise<void>((resolve) => window.setTimeout(resolve, OVERVIEW_SELECT_SETTLE_WAIT_MS)),
      ]);
      if (mySeq !== overviewTransitionSeq || activeSource !== source) return;
    }

    if (overviewFlightEl) {
      // Lock settled hero transform inline before cancelling phase-1 animations.
      overviewFlightEl.style.transform = targetTransform;
      overviewFlightEl.style.opacity = "1";
    }

    for (const anim of activeOverviewAnimations) {
      try {
        anim.cancel();
      } catch {
        // Ignore animation cancel errors.
      }
    }
    activeOverviewAnimations = [];
    clearOverviewAnimationInlineStyles(overviewEl);
    clearOverviewAnimationInlineStyles(overviewViewportEl);
    clearOverviewAnimationInlineStyles(overviewHeaderEl);

    const toolbarEl = getActiveReaderToolbarEl(source);
    const animateToolbarIn = Boolean(toolbarEl && canRunOverviewWebAnimations());
    if (toolbarEl && animateToolbarIn) {
      clearToolbarFadeAnimation();
      activeZoomingToolbarEl = toolbarEl;
      toolbarEl.style.opacity = "0";
      toolbarEl.style.willChange = "transform, opacity";
    }

    const animatePanelIn = Boolean(
      panelOpen && panelEl && !panelEl.hidden && canRunOverviewWebAnimations()
    );
    if (panelEl && animatePanelIn) {
      clearPanelFadeAnimation();
      activeZoomingPanelEl = panelEl;
      panelEl.style.opacity = "0";
      panelEl.style.willChange = "transform, opacity";
    }

    document.body?.classList.remove("is-thumb-overview-closing");

    if (toolbarEl && animateToolbarIn) {
      const toolbarFade = toolbarEl.animate(
        [
          { transform: "translate3d(0, 6px, 0)", opacity: 0 },
          { transform: "translate3d(0, 0, 0)", opacity: 1 },
        ],
        { duration: 160, easing, fill: "both" }
      );
      activeToolbarFadeAnim = toolbarFade;
      void toolbarFade.finished
        .catch(() => undefined)
        .then(() => {
          if (activeToolbarFadeAnim === toolbarFade) {
            clearToolbarFadeAnimation();
          }
        });
    }

    if (panelEl && animatePanelIn) {
      const panelEnterTransform =
        resolvedDock === "left" ? "translate3d(-6px, 0, 0)" : "translate3d(0, 6px, 0)";
      const panelFade = panelEl.animate(
        [
          { transform: panelEnterTransform, opacity: 0 },
          { transform: "translate3d(0, 0, 0)", opacity: 1 },
        ],
        { duration: 160, easing, fill: "both" }
      );
      activePanelFadeAnim = panelFade;
      void panelFade.finished
        .catch(() => undefined)
        .then(() => {
          if (activePanelFadeAnim === panelFade) {
            clearPanelFadeAnimation();
          }
        });
    }

    if (!overviewFlightEl) {
      finalizeOverviewClose(options.restoreFocus, source);
      return;
    }
    const dissolveAnim = overviewFlightEl.animate(
      [
        { transform: targetTransform, opacity: 1 },
        { transform: targetTransform, opacity: 0 },
      ],
      { duration: OVERVIEW_FLIGHT_DISSOLVE_MS, easing: "ease-out", fill: "both" }
    );
    activeOverviewAnimations = [dissolveAnim];
    await dissolveAnim.finished.catch(() => undefined);
    if (mySeq !== overviewTransitionSeq || activeSource !== source) return;
    const savedToolbarAnim = activeToolbarFadeAnim;
    const savedToolbarEl = activeZoomingToolbarEl;
    const savedPanelAnim = activePanelFadeAnim;
    const savedPanelEl = activeZoomingPanelEl;
    activeToolbarFadeAnim = null;
    activeZoomingToolbarEl = null;
    activePanelFadeAnim = null;
    activeZoomingPanelEl = null;
    finalizeOverviewClose(options.restoreFocus, source);
    activeToolbarFadeAnim = savedToolbarAnim;
    activeZoomingToolbarEl = savedToolbarEl;
    activePanelFadeAnim = savedPanelAnim;
    activeZoomingPanelEl = savedPanelEl;
    return;
  }

  overviewViewportEl.style.transformOrigin = "50% 50%";
  animations.push(
    overviewViewportEl.animate(
      [
        { transform: "scale(1)", opacity: 1 },
        { transform: `scale(${OVERVIEW_FALLBACK_ZOOM_SCALE})`, opacity: 0 },
      ],
      { duration: 200, easing, fill: "both" }
    )
  );
  if (overviewHeaderEl) {
    animations.push(
      overviewHeaderEl.animate(
        [
          { transform: "translate3d(0, 0, 0)", opacity: 1 },
          { transform: "translate3d(0, -8px, 0)", opacity: 0 },
        ],
        { duration: 160, easing, fill: "both" }
      )
    );
  }

  activeOverviewAnimations = animations;
  await Promise.allSettled(animations.map((anim) => anim.finished));
  if (mySeq !== overviewTransitionSeq || activeSource !== source) return;
  finalizeOverviewClose(options.restoreFocus, source);
}

// ---------------------------------------------------------------------------
// Public Navigator API
// ---------------------------------------------------------------------------

/** Initializes the shared Thumbnail Navigator Panel DOM and listeners once on app startup. */
export function initThumbnailNavigator(): void {
  if (navigatorInitialized) return;
  navigatorInitialized = true;

  panelOpen = getThumbnailNavigatorOpen();
  subscribeThumbnailNavigatorOpenSetting((open) => {
    setThumbnailPanelOpen(open, { persist: false });
  });

  panelEl = document.getElementById("thumbnail-panel");
  dockBtnEl = document.getElementById("thumbnail-dock-btn") as HTMLButtonElement | null;
  closeBtnEl = document.getElementById("thumbnail-close-btn") as HTMLButtonElement | null;
  stripViewportEl = document.getElementById("thumbnail-strip-viewport") as HTMLDivElement | null;
  stripSpacerEl = document.getElementById("thumbnail-strip-spacer") as HTMLDivElement | null;
  overviewEl = document.getElementById("thumbnail-overview");
  overviewHeaderEl = overviewEl?.querySelector<HTMLElement>(".thumbnail-overview-header") ?? null;
  overviewCountEl = document.getElementById("thumbnail-overview-count");
  overviewDirEl = document.getElementById("thumbnail-overview-dir");
  overviewCloseBtnEl = document.getElementById(
    "thumbnail-overview-close-btn"
  ) as HTMLButtonElement | null;
  overviewViewportEl = document.getElementById(
    "thumbnail-overview-viewport"
  ) as HTMLDivElement | null;
  overviewSpacerEl = document.getElementById(
    "thumbnail-overview-spacer"
  ) as HTMLDivElement | null;
  overviewScrollbarEl = document.getElementById(
    "thumbnail-overview-scrollbar"
  ) as HTMLDivElement | null;
  overviewScrollbarThumbEl =
    overviewScrollbarEl?.querySelector<HTMLDivElement>(".pdf-overlay-scrollbar-thumb") ?? null;
  overviewFlightEl = document.getElementById(
    "thumbnail-overview-flight"
  ) as HTMLDivElement | null;
  readingAreaEl = document.getElementById("reading-area");
  appShellEl = document.querySelector(".app-shell");
  wireOverviewOverlayScrollbar();
  window.addEventListener("blur", () => {
    cancelOverviewScrollbarDrag();
  });

  dockBtnEl?.addEventListener("click", () => {
    clearPanelFadeAnimation();
    resolvedDock = toggleThumbnailDock(resolvedDock);
    dockPreference = resolvedDock;
    unmountAllCards();
    syncDockClasses(undefined, undefined, { suppressTransition: true });
    if (panelOpen && activeSource) {
      requestAnimationFrame(() => {
        ensureActiveThumbnailVisible(true);
        renderVirtualizedStrip();
      });
    }
  });

  closeBtnEl?.addEventListener("click", () => {
    setThumbnailPanelOpen(false);
  });

  overviewCloseBtnEl?.addEventListener("click", () => {
    setThumbnailOverviewOpen(false, true);
  });

  overviewViewportEl?.addEventListener(
    "scroll",
    () => {
      syncOverviewOverlayScrollbar();
      scheduleOverviewUpdate();
    },
    { passive: true }
  );

  stripViewportEl?.addEventListener(
    "scroll",
    () => {
      scheduleStripUpdate();
    },
    { passive: true }
  );

  stripViewportEl?.addEventListener(
    "wheel",
    (event) => {
      if (!panelOpen || resolvedDock !== "bottom" || !stripViewportEl) return;
      if (Math.abs(event.deltaY) > Math.abs(event.deltaX) && event.deltaY !== 0) {
        event.preventDefault();
        stripViewportEl.scrollLeft += event.deltaY;
      }
    },
    { passive: false }
  );

  const syncDockForWindowSize = (width: number, height: number): void => {
    const prevDock = resolvedDock;
    syncDockClasses(width, height);
    if (!panelOpen || !activeSource) return;
    if (prevDock !== resolvedDock) {
      unmountAllCards();
      ensureActiveThumbnailVisible(true);
    }
    scheduleStripUpdate();
  };

  subscribeSpreadWindowSize((width, height) => {
    syncDockForWindowSize(width, height);
  });

  window.addEventListener("resize", () => {
    syncSpreadWindowSize();
  });

  if (readingAreaEl && typeof ResizeObserver !== "undefined") {
    const ro = new ResizeObserver(() => {
      syncSpreadWindowSize();
      if (panelOpen && activeSource && !overviewOpen) {
        scheduleStripUpdate();
      }
    });
    ro.observe(readingAreaEl);
  }

  if (overviewViewportEl && typeof ResizeObserver !== "undefined") {
    const overviewRo = new ResizeObserver(() => {
      if (!overviewOpen || overviewTransitionMode !== "idle" || !activeSource || !overviewViewportEl) {
        return;
      }
      const prevMetrics = lastOverviewMetrics;
      const prevWin = lastOverviewWindow;
      const nextMetrics = getOverviewMetricsForActiveSource();
      if (
        prevMetrics &&
        prevWin &&
        (prevMetrics.columnCount !== nextMetrics.columnCount ||
          prevMetrics.viewportWidth !== nextMetrics.viewportWidth)
      ) {
        const focusVisible =
          overviewFocusedIndex >= prevWin.visibleStartIndex &&
          overviewFocusedIndex <= prevWin.visibleEndIndex;
        const anchorIdx = focusVisible
          ? overviewFocusedIndex
          : Math.max(0, prevWin.visibleStartIndex);
        overviewViewportEl.scrollTop = computeOverviewScrollTopForItem({
          itemIndex: anchorIdx,
          metrics: nextMetrics,
          viewportHeight: overviewViewportEl.clientHeight,
          currentScrollTop: overviewViewportEl.scrollTop,
          align: focusVisible ? "center" : "nearest",
        });
      }
      syncOverviewOverlayScrollbar();
      scheduleOverviewUpdate();
    });
    overviewRo.observe(overviewViewportEl);
  }

  subscribeResolvedEpubTheme(() => {
    if (activeSource?.format !== "epub-reflow") return;
    if (panelOpen) {
      for (const card of mountedCards.values()) {
        card.renderedStateKey = "";
      }
      scheduleStripUpdate();
    }
    if (overviewOpen) {
      for (const card of overviewMountedCards.values()) {
        card.renderedStateKey = "";
      }
      scheduleOverviewUpdate();
    }
  });

  window.addEventListener("keydown", (event) => {
    if (event.defaultPrevented) return;
    if (event.key === "Escape" && overviewOpen && !isHigherModalOpen()) {
      event.preventDefault();
      event.stopPropagation();
      setThumbnailOverviewOpen(false, true);
      return;
    }

    if (
      !event.ctrlKey &&
      !event.metaKey &&
      !event.altKey &&
      !event.shiftKey &&
      event.key.toLowerCase() === "o" &&
      activeSource
    ) {
      if (overviewOpen) {
        if (!isHigherModalOpen() && !isTextControlTarget(event.target)) {
          event.preventDefault();
          setThumbnailOverviewOpen(false, true);
        }
        return;
      }
      if (!isEditableTarget(event.target)) {
        event.preventDefault();
        toggleThumbnailOverview();
        return;
      }
    }

    if (
      !event.ctrlKey &&
      !event.metaKey &&
      !event.altKey &&
      !event.shiftKey &&
      event.key.toLowerCase() === "n" &&
      activeSource
    ) {
      if (overviewOpen) {
        if (!isHigherModalOpen() && !isTextControlTarget(event.target)) {
          event.preventDefault();
          setThumbnailOverviewOpen(false, false);
          setThumbnailPanelOpen(true);
        }
        return;
      }
      if (!isEditableTarget(event.target)) {
        event.preventDefault();
        toggleThumbnailPanel();
        return;
      }
    }

    if (overviewOpen && activeSource && !isHigherModalOpen() && !isTextControlTarget(event.target)) {
      if (event.ctrlKey || event.metaKey || event.altKey) return;

      if (event.key === "Enter" || event.key === " ") {
        if (
          event.target instanceof HTMLButtonElement &&
          !event.target.classList.contains("thumbnail-overview-card")
        ) {
          return;
        }
        if (overviewFocusedIndex >= 0 && overviewFocusedIndex < activeSource.items.length) {
          event.preventDefault();
          selectOverviewItem(overviewFocusedIndex);
        }
        return;
      }

      if (overviewViewportEl && activeSource.items.length > 0) {
        const metrics = lastOverviewMetrics ?? getOverviewMetricsForActiveSource();
        const visibleRows = Math.max(
          1,
          Math.floor(Math.max(metrics.cardHeight, overviewViewportEl.clientHeight) / metrics.rowStride)
        );
        const nextIndex = resolveOverviewKeyboardMove({
          key: event.key,
          currentIndex: overviewFocusedIndex,
          itemCount: activeSource.items.length,
          columnCount: metrics.columnCount,
          visibleRows,
          readingDirection: activeSource.readingDirection,
        });
        if (nextIndex !== null) {
          event.preventDefault();
          overviewFocusedIndex = nextIndex;
          overviewViewportEl.scrollTop = computeOverviewScrollTopForItem({
            itemIndex: nextIndex,
            metrics,
            viewportHeight: overviewViewportEl.clientHeight,
            currentScrollTop: overviewViewportEl.scrollTop,
            align: "nearest",
          });
          renderVirtualizedOverview();
          overviewMountedCards.get(nextIndex)?.buttonEl?.focus({ preventScroll: true });
        }
      }
    }
  });
}

/** Registers the active book's thumbnail provider (call once per opened book). */
export function setActiveThumbnailSource(config: ThumbnailSourceConfig): void {
  activeSessionId += 1;
  if (scrollPumpRafId !== null) {
    cancelAnimationFrame(scrollPumpRafId);
    scrollPumpRafId = null;
  }
  if (busyResumeTimer !== null) {
    window.clearTimeout(busyResumeTimer);
    busyResumeTimer = null;
  }
  clearCloseUnmountTimer();
  closeOverviewImmediate(false);

  requestQueue.reset(activeSessionId);
  thumbCache.clear();
  failedPages.clear();
  unmountAllCards();
  lastLoadedWindow = null;
  lastAutoScrolledItemIndex = -1;

  thumbCache.configureLimits(
    config.maxCacheBytes ?? DEFAULT_THUMB_WEBVIEW_CACHE_BYTES,
    config.maxCacheEntries ?? DEFAULT_THUMB_MAX_ENTRIES
  );
  activeSource = config;
  attachPanelToActiveFrame();
  configureQueueForActiveSource();
  syncDockClasses(undefined, undefined, { suppressTransition: true });

  if (panelOpen) {
    requestAnimationFrame(() => {
      ensureActiveThumbnailVisible(true);
      renderVirtualizedStrip();
    });
  }
}

/** Rebuilds strip items (e.g. Single ↔ Double, Separate Cover, or RTL toggle) without flushing cached thumbnails. */
export function updateThumbnailStripLayout(params: {
  items: ThumbnailStripItem[];
  activePages: readonly number[];
  readingDirection: ReadingDirection;
  gutterEnabled?: boolean;
}): void {
  if (!activeSource) return;
  activeSource.items = params.items;
  activeSource.activePages = [...params.activePages];
  activeSource.readingDirection = params.readingDirection;
  activeSource.gutterEnabled = params.gutterEnabled;
  unmountAllCards();
  lastAutoScrolledItemIndex = -1;

  if (overviewOpen || overviewTransitionMode !== "idle") {
    cancelOverviewTransition();
  }
  if (overviewOpen) {
    unmountAllOverviewCards();
    syncOverviewHeader();
    const activeIdx = findActiveThumbnailItemIndex(activeSource.items, activeSource.activePages);
    overviewFocusedIndex =
      activeIdx >= 0 ? activeIdx : activeSource.items.length > 0 ? 0 : -1;
    requestAnimationFrame(() => {
      if (!overviewOpen || !activeSource || !overviewViewportEl) return;
      syncOverviewSpacerAndScroll(overviewFocusedIndex);
      renderVirtualizedOverview();
    });
    return;
  }

  if (panelOpen) {
    requestAnimationFrame(() => {
      ensureActiveThumbnailVisible(true);
      renderVirtualizedStrip();
    });
  }
}

/** Updates the active page/spread highlight and scrolls the strip if the active card moved off-screen. */
export function updateActiveThumbnailLocation(activePages: readonly number[]): void {
  if (!activeSource) return;
  activeSource.activePages = [...activePages];

  if (overviewOpen && lastOverviewMetrics) {
    const metrics = lastOverviewMetrics;
    const modeKey = `grid:${metrics.cardWidth}x${metrics.cardHeight}`;
    for (const card of overviewMountedCards.values()) {
      const item = activeSource.items[card.itemIndex];
      if (item) {
        buildPreviewStageContent(
          card,
          item,
          activeSource,
          computeOverviewStageSize(item.aspectRatio, metrics.cardWidth, metrics.cardHeight),
          modeKey
        );
      }
    }
  }

  if (!panelOpen) return;

  ensureActiveThumbnailVisible(false);
  for (const card of mountedCards.values()) {
    const item = activeSource.items[card.itemIndex];
    if (item) {
      buildPreviewStageContent(
        card,
        item,
        activeSource,
        computeThumbnailStageSize(item.aspectRatio, resolvedDock),
        resolvedDock
      );
    }
  }
  scheduleStripUpdate();
}

/** Drops specific page thumbnails from WebView2 cache (for example on PDF page Reload `R`). */
export function invalidateThumbnailPages(pageIndices: readonly number[]): void {
  if (!activeSource) return;
  for (const idx of pageIndices) {
    failedPages.delete(idx);
    thumbCache.delete(pageKey(idx));
  }
  if (panelOpen) {
    for (const card of mountedCards.values()) {
      const item = activeSource.items[card.itemIndex];
      if (item) {
        buildPreviewStageContent(
          card,
          item,
          activeSource,
          computeThumbnailStageSize(item.aspectRatio, resolvedDock),
          resolvedDock
        );
      }
    }
    scheduleStripUpdate();
  }
  if (overviewOpen && lastOverviewMetrics) {
    const metrics = lastOverviewMetrics;
    const modeKey = `grid:${metrics.cardWidth}x${metrics.cardHeight}`;
    for (const card of overviewMountedCards.values()) {
      const item = activeSource.items[card.itemIndex];
      if (item) {
        buildPreviewStageContent(
          card,
          item,
          activeSource,
          computeOverviewStageSize(item.aspectRatio, metrics.cardWidth, metrics.cardHeight),
          modeKey
        );
      }
    }
    scheduleOverviewUpdate();
  }
}

/** Clears all thumbnail caches, cancels in-flight tasks, and hides the panel on book close. */
export function clearActiveThumbnails(): void {
  activeSessionId += 1;
  if (scrollPumpRafId !== null) {
    cancelAnimationFrame(scrollPumpRafId);
    scrollPumpRafId = null;
  }
  if (busyResumeTimer !== null) {
    window.clearTimeout(busyResumeTimer);
    busyResumeTimer = null;
  }
  clearCloseUnmountTimer();
  closeOverviewImmediate(false);
  requestQueue.reset(activeSessionId);
  thumbCache.clear();
  failedPages.clear();
  unmountAllCards();
  lastLoadedWindow = null;
  lastAutoScrolledItemIndex = -1;
  activeSource = null;

  if (panelEl && panelEl.parentElement && panelEl.parentElement.id !== "reading-area") {
    readingAreaEl?.appendChild(panelEl);
  }
  syncDockClasses(undefined, undefined, { suppressTransition: true });
}

/** Returns true when the Thumbnail Navigator Panel is currently open for an active book. */
export function isThumbnailPanelOpen(): boolean {
  return Boolean(panelOpen && activeSource);
}

/** Shows or hides the Thumbnail Navigator Panel. */
export function setThumbnailPanelOpen(
  open: boolean,
  options: { persist?: boolean } = {}
): void {
  const next = Boolean(open);
  if (next === panelOpen) {
    syncDockClasses();
    return;
  }
  clearCloseUnmountTimer();
  clearPanelFadeAnimation();
  panelOpen = next;
  if (options.persist !== false) {
    setThumbnailNavigatorOpenSetting(panelOpen, { persist: true });
  }
  if (!panelOpen) {
    if (!overviewOpen) {
      requestQueue.setQueue([]);
    }
    syncDockClasses();
    closeUnmountTimer = window.setTimeout(() => {
      closeUnmountTimer = null;
      if (!panelOpen) {
        unmountAllCards();
      }
    }, THUMB_CLOSE_TRANSITION_MS);
    return;
  }
  if (overviewOpen || overviewTransitionMode !== "idle") {
    closeOverviewImmediate(false);
  }
  syncDockClasses();
  if (activeSource) {
    requestAnimationFrame(() => {
      ensureActiveThumbnailVisible(true);
      renderVirtualizedStrip();
    });
  }
}

/** Toggles the Thumbnail Navigator Panel open/closed. */
export function toggleThumbnailPanel(): boolean {
  if (!activeSource) return false;
  setThumbnailPanelOpen(!panelOpen);
  return panelOpen;
}

/** Returns true when the full-window Thumbnail Overview grid is currently open. */
export function isThumbnailOverviewOpen(): boolean {
  return Boolean(overviewOpen && activeSource);
}

/** Subscribes to Thumbnail Overview open/close state changes. */
export function subscribeThumbnailOverviewOpen(listener: (open: boolean) => void): () => void {
  overviewOpenListeners.add(listener);
  return () => {
    overviewOpenListeners.delete(listener);
  };
}

/** Shows or hides the full-window Thumbnail Overview grid while sharing the active thumbnail cache. */
export function setThumbnailOverviewOpen(open: boolean, restoreFocus = true): void {
  const next = Boolean(open);
  if (!next) {
    const activeIdx = activeSource
      ? findActiveThumbnailItemIndex(activeSource.items, activeSource.activePages)
      : -1;
    closeOverviewAnimated({
      restoreFocus,
      targetItemIndex: activeIdx,
    });
    return;
  }
  if (!activeSource || !overviewEl || !overviewViewportEl) return;
  if (overviewOpen && overviewTransitionMode !== "closing") {
    syncOverviewHeader();
    syncToolbarTriggerUi();
    return;
  }

  if (overviewTransitionMode !== "idle") {
    cancelOverviewTransition();
  }

  const source = activeSource;

  // Close open panels/overlays cleanly before presenting full-window Overview.
  closeSettingsSidebar(false);

  overviewOpen = true;
  document.body?.classList.remove("is-thumb-overview-closing");
  document.body?.classList.add("is-thumb-overview-open", "is-thumb-overview-animating");
  overviewEl.classList.remove("is-open", "is-animating");
  overviewEl.style.opacity = "0";
  overviewEl.hidden = false;
  overviewEl.setAttribute("aria-hidden", "false");

  const activeIdx = findActiveThumbnailItemIndex(source.items, source.activePages);
  overviewFocusedIndex = activeIdx >= 0 ? activeIdx : source.items.length > 0 ? 0 : -1;

  syncOverviewHeader();
  syncToolbarTriggerUi();
  notifyOverviewOpen();

  const mySeq = ++overviewTransitionSeq;
  overviewTransitionMode = "opening";

  overviewOpenRafId = requestAnimationFrame(() => {
    overviewOpenRafId = null;
    if (
      mySeq !== overviewTransitionSeq ||
      !overviewOpen ||
      activeSource !== source ||
      !overviewEl ||
      !overviewViewportEl
    ) {
      return;
    }

    // Mount only visible cards first so initial DOM paint finishes before the 300 ms animation clock starts.
    syncOverviewSpacerAndScroll(overviewFocusedIndex);
    renderVirtualizedOverview({ overscanRows: 0, skipQueue: true });

    const targetCard =
      overviewFocusedIndex >= 0 ? overviewMountedCards.get(overviewFocusedIndex) : undefined;
    (targetCard?.buttonEl ?? overviewViewportEl).focus({ preventScroll: true });

    if (!canRunOverviewWebAnimations()) {
      overviewEl.style.opacity = "";
      document.body?.classList.remove("is-thumb-overview-animating");
      overviewTransitionMode = "idle";
      overviewEl.classList.add("is-open");
      renderVirtualizedOverview();
      return;
    }

    overviewOpenRafId = requestAnimationFrame(() => {
      overviewOpenRafId = null;
      if (
        mySeq !== overviewTransitionSeq ||
        !overviewOpen ||
        activeSource !== source ||
        !overviewEl ||
        !overviewViewportEl
      ) {
        return;
      }

      const readingRect = readingAreaEl?.getBoundingClientRect() ?? null;
      const readerRects = readingRect ? getVisibleReaderRects(source, readingRect) : null;
      overviewEl.style.opacity = "";

      if (!readingRect) {
        document.body?.classList.remove("is-thumb-overview-animating");
        overviewTransitionMode = "idle";
        overviewEl.classList.add("is-open");
        renderVirtualizedOverview();
        return;
      }

      const overviewViewportRect = toLocalOverviewRect(
        overviewViewportEl.getBoundingClientRect(),
        readingRect
      );
      const cardStageRect = targetCard
        ? toLocalOverviewRect(targetCard.stageEl.getBoundingClientRect(), readingRect)
        : null;
      const hasVisibleCardRect = Boolean(
        cardStageRect && cardStageRect.width > 0 && cardStageRect.height > 0
      );

      overviewEl.classList.add("is-animating");

      const easing = "cubic-bezier(0.22, 1, 0.36, 1)";
      const animations: Animation[] = [];
      const readerFadeAnims: Animation[] = [];

      if (hasVisibleCardRect && cardStageRect && readerRects) {
        const plan = computeOverviewZoomOutTransform({
          readerRect: readerRects.readerRect,
          cardRect: cardStageRect,
          containerRect: readerRects.containerRect,
          viewportRect: overviewViewportRect,
        });

        if (source.frameEl) {
          source.frameEl.classList.add("is-overview-zooming");
          activeZoomingFrameEl = source.frameEl;
        }

        const readerAnimEl = source.transitionContainerEl ?? source.frameEl;
        if (readerAnimEl) {
          activeZoomingReaderEl = readerAnimEl;
          readerAnimEl.style.transformOrigin = `${plan.readerOriginX.toFixed(2)}px ${plan.readerOriginY.toFixed(2)}px`;
          readerAnimEl.style.willChange = "transform, opacity";
          const readerTransformAnim = readerAnimEl.animate(
            [
              { transform: "translate3d(0, 0, 0) scale(1)", opacity: 1, offset: 0 },
              { opacity: 1, offset: 0.35 },
              { opacity: 0, offset: 0.85 },
              {
                transform: `translate3d(${plan.readerTranslateX.toFixed(2)}px, ${plan.readerTranslateY.toFixed(2)}px, 0) scale(${plan.readerScale.toFixed(4)})`,
                opacity: 0,
                offset: 1,
              },
            ],
            { duration: OVERVIEW_ZOOM_OUT_DURATION_MS, easing, fill: "both" }
          );
          animations.push(readerTransformAnim);
          readerFadeAnims.push(readerTransformAnim);
        }

        overviewViewportEl.style.transformOrigin = `${plan.gridOriginX.toFixed(2)}px ${plan.gridOriginY.toFixed(2)}px`;
        // Run opacity separately so its compositing effect finishes before the 300 ms transform settles.
        animations.push(
          overviewViewportEl.animate(
            [
              {
                transform: `translate3d(${plan.gridStartTranslateX.toFixed(2)}px, ${plan.gridStartTranslateY.toFixed(2)}px, 0) scale(${plan.gridStartScale.toFixed(4)})`,
              },
              { transform: "translate3d(0, 0, 0) scale(1)" },
            ],
            { duration: OVERVIEW_ZOOM_OUT_DURATION_MS, easing, fill: "backwards" }
          ),
          overviewViewportEl.animate([{ opacity: 0 }, { opacity: 1 }], {
            duration: 140,
            easing: "ease-out",
            fill: "backwards",
          })
        );
      } else {
        overviewViewportEl.style.transformOrigin = "50% 50%";
        animations.push(
          overviewViewportEl.animate(
            [{ transform: `scale(${OVERVIEW_FALLBACK_ZOOM_SCALE})` }, { transform: "scale(1)" }],
            { duration: 220, easing, fill: "backwards" }
          ),
          overviewViewportEl.animate([{ opacity: 0 }, { opacity: 1 }], {
            duration: 120,
            easing: "ease-out",
            fill: "backwards",
          })
        );
      }

      const toolbarEl = getActiveReaderToolbarEl(source);
      if (toolbarEl) {
        activeZoomingToolbarEl = toolbarEl;
        toolbarEl.style.willChange = "transform, opacity";
        const toolbarAnim = toolbarEl.animate(
          [
            { transform: "translate3d(0, 0, 0)", opacity: 1 },
            { transform: "translate3d(0, 8px, 0)", opacity: 0 },
          ],
          { duration: 160, easing, fill: "both" }
        );
        animations.push(toolbarAnim);
        readerFadeAnims.push(toolbarAnim);
      }

      if (panelOpen && panelEl && !panelEl.hidden) {
        clearPanelFadeAnimation();
        activeZoomingPanelEl = panelEl;
        panelEl.style.willChange = "transform, opacity";
        const panelExitTransform =
          resolvedDock === "left" ? "translate3d(-8px, 0, 0)" : "translate3d(0, 8px, 0)";
        const panelAnim = panelEl.animate(
          [
            { transform: "translate3d(0, 0, 0)", opacity: 1 },
            { transform: panelExitTransform, opacity: 0 },
          ],
          { duration: 160, easing, fill: "both" }
        );
        animations.push(panelAnim);
        readerFadeAnims.push(panelAnim);
      }

      if (overviewHeaderEl) {
        animations.push(
          overviewHeaderEl.animate(
            [
              { opacity: 0, transform: "translate3d(0, -8px, 0)" },
              { opacity: 1, transform: "translate3d(0, 0, 0)" },
            ],
            { duration: 200, easing, fill: "backwards" }
          )
        );
      }

      activeOverviewAnimations = animations;
      void Promise.allSettled(animations.map((anim) => anim.finished)).then(() => {
        if (mySeq !== overviewTransitionSeq || !overviewOpen || activeSource !== source) return;
        overviewTransitionMode = "idle";
        overviewEl?.classList.remove("is-animating");
        overviewEl?.classList.add("is-open");
        document.body?.classList.remove("is-thumb-overview-animating");
        // Expand overscan rows and start queued thumbnail fetches now that the transition settled.
        renderVirtualizedOverview();
        // Defer cancelling reader fade-out animations by 2 frames so visibility: hidden paints first with zero flash.
        activeOverviewAnimations = readerFadeAnims;
        overviewSettleRafId = requestAnimationFrame(() => {
          overviewSettleRafId = requestAnimationFrame(() => {
            overviewSettleRafId = null;
            if (mySeq !== overviewTransitionSeq || !overviewOpen || activeSource !== source) return;
            for (const anim of readerFadeAnims) {
              try {
                anim.cancel();
              } catch {
                // Ignore already-cancelled animation errors.
              }
            }
            activeOverviewAnimations = [];
            clearToolbarFadeAnimation();
            clearPanelFadeAnimation();
            clearOverviewAnimationInlineStyles(activeZoomingReaderEl);
            activeZoomingReaderEl = null;
            if (activeZoomingFrameEl) {
              activeZoomingFrameEl.classList.remove("is-overview-zooming");
              activeZoomingFrameEl = null;
            }
          });
        });
      });
    });
  });
}

/** Toggles the full-window Thumbnail Overview grid open/closed. */
export function toggleThumbnailOverview(): boolean {
  if (!activeSource) return false;
  setThumbnailOverviewOpen(!overviewOpen, overviewOpen);
  return overviewOpen;
}
