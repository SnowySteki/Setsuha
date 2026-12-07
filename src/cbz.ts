import { invoke } from "@tauri-apps/api/core";
import { computeFileFnv1aFingerprint } from "./book-inspect";
import {
  clearReaderContextMenuProvider,
  isContextMenuOpen,
  registerReaderContextMenuProvider,
  type ContextMenuImageSource,
} from "./context-menu";
import { attachPageJumpInput, type PageJumpController } from "./page-jump";
import {
  DOUBLE_TAP_ZOOM_SCALE,
  computePinchTargetScale,
  createReaderGestureController,
  type InteractiveDragStartInfo,
  type InteractiveDragTurnSession,
} from "./gestures";
import { clearActiveToc } from "./toc";
import {
  DEFAULT_THUMB_CONCURRENCY,
  DEFAULT_THUMB_MAX_ENTRIES,
  DEFAULT_THUMB_WEBVIEW_CACHE_BYTES,
  THUMBNAIL_MAX_DIM_PX,
  buildSpreadThumbnailItems,
  clearActiveThumbnails,
  createThumbnailImageFromBytes,
  invalidateThumbnailPages,
  isThumbnailOverviewOpen,
  setActiveThumbnailSource,
  toggleThumbnailOverview,
  toggleThumbnailPanel,
  updateActiveThumbnailLocation,
  updateThumbnailStripLayout,
} from "./thumbnails";
import { createSequentialTurnQueue, type TurnDirection, type TurnInputKind, type TurnStepContext } from "./turn-queue";
import {
  applyDomBookCoverCurlFrame,
  applyDomSingleCurlFrame,
  applyDomSlideFrame,
  applyDomTwoPageCurlFrame,
  clearDomTurnElementStyles,
  computeInteractiveSettleParams,
  computeInteractiveTurnProgress,
  createDomCurlOverlays,
  createPageTurnAnimator,
  decideInteractiveTurnOutcome,
  easePageTurn,
  prefersReducedMotion,
  resolvePageTurnPlan,
  resolveVisualTurnDirection,
  sampleInteractiveSettle,
  type PageTurnAnimation,
} from "./page-turn";
import {
  clamp,
  createStatusMemoryController,
  getReaderMemoryBudget,
  isEditableTarget,
  setToolbarButtonDisabled,
  streamFileInChunks,
  subscribeDevicePixelRatioChange,
  syncPageViewGroupControls,
  wireToolbarAction,
} from "./reader-utils";
import {
  IMAGE_GL_CORNER_RADIUS_PX,
  IMAGE_GL_GUTTER_HALF_WIDTH_PX,
  ImageGlTextureCache,
  computeFitTextureTargetSize,
  computeGlCornerRadii,
  computeGlSlotRects,
  computeGlStageOrigin,
  computeImageGlVramBudget,
  createImageWebGlRenderer,
  createScaledImageBitmap,
  selectImageTextureTier,
  shouldRefreshFitTexture,
  type ImageGlEvictionPolicy,
  type ImageGlRowDraw,
  type ImageGlSlotDraw,
  type ImageGlTurnTransition,
  type ImageTextureTier,
  type ImageWebGlRenderer,
} from "./image-webgl";
import {
  alignOutgoingDomStageToIncoming,
  buildBookCoverCurlSpec,
  buildMaskedSingleCurlSpec,
  computeBookCoverCurlFrame,
  computeMaskedSingleCurlFrame,
  isBookCoverSoloEligible,
  isWideSingleSpreadComparedTo,
  resolveOverlayViewportSize,
  solvePaperCurlDragTarget,
  type BookCoverCurlSpec,
  type MaskedSingleCurlSpec,
  type TwoPageSpreadCurlSpec,
} from "./paper-curl-gl";
import {
  getPageTurnAnimation,
  getResolvedTheme,
  getShowPdfPerfReadout,
  isSettingsOpen,
  subscribePageTurnAnimation,
  subscribeShowPdfPerfReadout,
} from "./settings";
import {
  DEFAULT_READING_DIRECTION,
  DEFAULT_SEPARATE_COVER_PAGE,
  buildSpreadLayout,
  canStepSpreadInLayout,
  cycleSpreadMode,
  formatPageRangeLabel,
  getBookGutterEnabled,
  getSeparateCoverPage,
  getSpreadMode,
  getSpreadPagesInLayout,
  getTwoPageMode,
  getWindowViewportSize,
  hasPairableSpreads,
  isLandscapePage,
  isReadingDirection,
  normalizeSpreadAnchorInLayout,
  orderSpreadPagesForDisplay,
  resolveHorizontalTurnDirection,
  setSeparateCoverPage,
  setSpreadMode,
  setSpreadViewportSize,
  stepSpreadAnchorInLayout,
  subscribeBookGutterEnabled,
  subscribeSeparateCoverPage,
  subscribeTwoPageMode,
  toggleBookGutterEnabled,
  toggleSeparateCoverPage,
  type ReadingDirection,
  type SpreadLayout,
} from "./spread";
import {
  CTRL_WHEEL_MICRO_STEP_PX,
  computeViewportFitAxes,
  createViewportScrollTracker,
  createZoomCamera,
  getScrollbarThickness,
  isViewportScrollbarClick,
  resolveZoomReferenceBounds,
  type ZoomAnchorClient,
  type ZoomBounds,
  type ZoomCameraVisualMetrics,
} from "./zoom-camera";

export interface CbzPageInfo {
  filename: string;
  size: number;
  width?: number;
  height?: number;
}

export interface CbzOpenInfo {
  pageCount: number;
  pages: CbzPageInfo[];
}

export interface OpenCbzOptions {
  initialPageIndex?: number;
  initialSeparateCover?: boolean;
  initialReadingDirection?: ReadingDirection;
  onPositionChange?: (
    pageIndex: number,
    separateCover?: boolean,
    readingDirection?: ReadingDirection
  ) => void;
  onBeforeRender?: () => void;
}

interface CachedCbzPage {
  pageIndex: number;
  objectUrl: string;
  decodedImg: HTMLImageElement;
  bytesLength: number;
  width: number;
  height: number;
  lastUsedSeq: number;
}

const STREAM_CHUNK_BYTES = 2 * 1024 * 1024;
const DEFAULT_DECODED_CACHE_BYTES = 256 * 1024 * 1024;
const MIN_DECODED_CACHE_BYTES = 64 * 1024 * 1024;
const CBZ_PRELOAD_AHEAD_SPREADS = 3;
const CBZ_PRELOAD_BEHIND_SPREADS = 1;
const CBZ_PRELOAD_CONCURRENCY = 3;
const MAX_CBZ_CACHED_PAGES = 24;

const MIN_ZOOM = 0.5;
const MAX_ZOOM = 4.0;
const ZOOM_STEP = 0.25;
const VIEWPORT_PADDING_PX = 16;

const WHEEL_PIXELS_PER_PAGE = 90;
const KEY_PAN_STEP_PX = 48;
const PAN_DRAG_THRESHOLD_PX = 3;

const IMAGE_MIME_BY_EXT: Record<string, string> = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".bmp": "image/bmp",
  ".avif": "image/avif",
};

const viewerEl = document.getElementById("cbz-viewer");
const mainFrameEl = viewerEl?.querySelector<HTMLElement>(".reader-main-frame") ?? null;
const viewportShellEl = viewerEl?.querySelector<HTMLElement>(".cbz-viewport-shell") ?? null;
const glCanvasEl = document.getElementById("cbz-gl-canvas") as HTMLCanvasElement | null;
const viewportEl = document.getElementById("cbz-viewport");
const stageEl = document.getElementById("cbz-page-stage");
const imageEl = document.getElementById("cbz-image") as HTMLImageElement | null;
const imageRightEl = document.getElementById("cbz-image-right") as HTMLImageElement | null;
const pageErrorEl = document.getElementById("cbz-page-error");
const homeBtn = document.getElementById("cbz-home-btn") as HTMLButtonElement | null;
const tocBtn = document.getElementById("cbz-toc-btn") as HTMLButtonElement | null;
const thumbsBtn = document.getElementById("cbz-thumbs-btn") as HTMLButtonElement | null;
const overviewBtn = document.getElementById("cbz-overview-btn") as HTMLButtonElement | null;
const reloadBtn = document.getElementById("cbz-reload-btn") as HTMLButtonElement | null;
const loadingIndicatorEl = document.getElementById("cbz-loading-indicator");
const loadingTextEl = document.getElementById("cbz-loading-text");
const prevBtn = document.getElementById("cbz-prev-btn") as HTMLButtonElement | null;
const pageInfoEl = document.getElementById("cbz-page-info") as HTMLButtonElement | null;
const pageInputEl = document.getElementById("cbz-page-input") as HTMLInputElement | null;
const nextBtn = document.getElementById("cbz-next-btn") as HTMLButtonElement | null;
const zoomOutBtn = document.getElementById("cbz-zoom-out-btn") as HTMLButtonElement | null;
const zoomResetBtn = document.getElementById("cbz-zoom-reset-btn") as HTMLButtonElement | null;
const zoomInBtn = document.getElementById("cbz-zoom-in-btn") as HTMLButtonElement | null;
const fitBtn = document.getElementById("cbz-fit-btn") as HTMLButtonElement | null;
const spreadGroupEl = document.getElementById("cbz-spread-group");
const coverBtn = document.getElementById("cbz-cover-btn") as HTMLButtonElement | null;
const dirBtn = document.getElementById("cbz-dir-btn") as HTMLButtonElement | null;
const gutterBtn = document.getElementById("cbz-gutter-btn") as HTMLButtonElement | null;

let initialized = false;
let activeDocId = 0;
let lastStartedDocId = 0;
let openedDocId = 0;
let cbzPageJump: PageJumpController | null = null;

let pages: CbzPageInfo[] = [];
let cbzSpreadLayout: SpreadLayout = buildSpreadLayout(0, false);
let cbzHasPairableSpreads = false;
let currentPageIndex = 0;
let readingDirection: ReadingDirection = DEFAULT_READING_DIRECTION;
let lastTurnDirection: 1 | -1 = 1;
let fitPage = true;
let zoomMultiplier = 1.0;
// Keep the 100% reference window size fixed while Fit is off so resizing never scales the page.
let lockedZoomBounds: ZoomBounds | null = null;
let positionChangeCallback:
  | ((
      pageIndex: number,
      separateCover?: boolean,
      readingDirection?: ReadingDirection
    ) => void)
  | undefined;

const cbzScrollTracker = createViewportScrollTracker(() => viewportEl);

const displayedObjectUrls = new Set<string>();
let displayedEntries: CachedCbzPage[] = [];
let pageRenderSeq = 0;
let cacheUseSeq = 0;
let activeForegroundLoads = 0;
let maxDecodedCacheBytes = DEFAULT_DECODED_CACHE_BYTES;
let cbzThumbCacheBytes = DEFAULT_THUMB_WEBVIEW_CACHE_BYTES;
let cbzThumbMaxEntries = DEFAULT_THUMB_MAX_ENTRIES;
let cbzThumbConcurrency = DEFAULT_THUMB_CONCURRENCY;

const pageCache = new Map<number, CachedCbzPage>();
const inFlightLoads = new Map<number, Promise<CachedCbzPage | null>>();
const pendingRevokeUrls = new Set<string>();
const animatingObjectUrls = new Set<string>();
const pendingReleaseDecodedImgs = new Map<string, HTMLImageElement>();

const cbzTurnAnimator = createPageTurnAnimator();
let cbzTurnCleanup: (() => void) | null = null;
let pendingCbzTurnCut = false;
let cbzInteractiveAbort: (() => void) | null = null;
let cbzInteractiveCommitPending = false;

let cbzGlRenderer: ImageWebGlRenderer | null = null;
let cbzGlActive = false;
let cbzGlDisableForSession = false;
let maxGlVramBytes = computeImageGlVramBudget(DEFAULT_DECODED_CACHE_BYTES, "cbz");
const cbzGlTextureCache = new ImageGlTextureCache<WebGLTexture>({
  maxBytes: maxGlVramBytes,
  onDeleteTexture: (texture) => {
    cbzGlRenderer?.deleteTexture(texture);
  },
});
const inFlightGlTextureBuilds = new Map<string, Promise<WebGLTexture | null>>();
const pinnedGlImageKeys = new Set<string>();
let cbzGlBuildSeq = 0;
let cbzGlZoomPromoteTimer: number | null = null;
let cbzGlResizeRefreshTimer: number | null = null;
let lastCbzLayout: {
  stageWidth: number;
  stageHeight: number;
  leftWidth: number;
  rightWidth: number;
  height: number;
} | null = null;

let cbzPreloadSeq = 0;
let resizeApplyTimer: number | null = null;
let lastViewportWidth = 0;
let lastViewportHeight = 0;
let lastViewportDpr = 1;
let wheelIdleTimer: number | null = null;
let ctrlWheelIdleTimer: number | null = null;
let wheelTurnDelta = 0;
let ctrlWheelDelta = 0;

interface CbzPanDragState {
  pointerId: number;
  button: number;
  startClientX: number;
  startClientY: number;
  startScrollLeft: number;
  startScrollTop: number;
  moved: boolean;
}

let panDrag: CbzPanDragState | null = null;

const statusIndicator = createStatusMemoryController({
  indicatorEl: loadingIndicatorEl,
  textEl: loadingTextEl,
  defaultLoadingText: "Loading comic…",
  defaultErrorText: "Load failed",
  defaultSettleDelayMs: 160,
  canShowMemory: () => isCbzActive() && activeForegroundLoads === 0,
  isMemoryReadoutEnabled: () => getShowPdfPerfReadout(),
});

function isCbzActive(): boolean {
  return Boolean(viewerEl && !viewerEl.hidden && openedDocId > 0 && pages.length > 0);
}

function getCbzPageAspect(pageIndex: number): number {
  const cached = pageCache.get(pageIndex);
  if (cached && cached.width > 0 && cached.height > 0) {
    return cached.width / cached.height;
  }
  const meta = pages[pageIndex];
  if (meta?.width && meta?.height && meta.width > 0 && meta.height > 0) {
    return meta.width / meta.height;
  }
  return 0.72;
}

function buildCbzThumbnailItems() {
  return buildSpreadThumbnailItems({
    layout: cbzSpreadLayout,
    readingDirection,
    getPageAspect: getCbzPageAspect,
  });
}

function syncCbzThumbnailLayout(): void {
  if (!isCbzActive()) return;
  updateThumbnailStripLayout({
    items: buildCbzThumbnailItems(),
    activePages: getSpreadPagesInLayout(currentPageIndex, cbzSpreadLayout),
    readingDirection,
    gutterEnabled: getBookGutterEnabled(),
  });
}

function isCbzPageLandscape(pageIndex: number): boolean {
  const cached = pageCache.get(pageIndex);
  if (cached) {
    return isLandscapePage(cached.width, cached.height);
  }
  const meta = pages[pageIndex];
  return isLandscapePage(meta?.width, meta?.height);
}

function rebuildCbzSpreadLayout(): void {
  const twoPage = getTwoPageMode();
  const separateCover = getSeparateCoverPage();
  cbzSpreadLayout = buildSpreadLayout(pages.length, twoPage, isCbzPageLandscape, separateCover);
  cbzHasPairableSpreads =
    hasPairableSpreads(pages.length, isCbzPageLandscape, true) ||
    hasPairableSpreads(pages.length, isCbzPageLandscape, false);
}

function canToggleCbzSeparateCover(): boolean {
  return (
    isCbzActive() &&
    getTwoPageMode() &&
    pages.length >= 2 &&
    cbzHasPairableSpreads &&
    !isCbzPageLandscape(0)
  );
}

function isCurrentCbzViewLandscape(): boolean {
  return (
    isCbzActive() &&
    getSpreadPagesInLayout(currentPageIndex, cbzSpreadLayout).some(isCbzPageLandscape)
  );
}

function canToggleCbzSpread(): boolean {
  return isCbzActive() && cbzHasPairableSpreads && !isCurrentCbzViewLandscape();
}

function guessImageMimeType(filename: string): string {
  const dotIdx = filename.lastIndexOf(".");
  if (dotIdx !== -1) {
    const ext = filename.slice(dotIdx).toLowerCase();
    if (ext in IMAGE_MIME_BY_EXT) {
      return IMAGE_MIME_BY_EXT[ext];
    }
  }
  return "application/octet-stream";
}

function clearResizeApplyTimer(): void {
  if (resizeApplyTimer !== null) {
    window.clearTimeout(resizeApplyTimer);
    resizeApplyTimer = null;
  }
}

function clearGlTimers(): void {
  if (cbzGlZoomPromoteTimer !== null) {
    window.clearTimeout(cbzGlZoomPromoteTimer);
    cbzGlZoomPromoteTimer = null;
  }
  if (cbzGlResizeRefreshTimer !== null) {
    window.clearTimeout(cbzGlResizeRefreshTimer);
    cbzGlResizeRefreshTimer = null;
  }
}

function clearPendingTimers(): void {
  cbzPreloadSeq += 1;
  statusIndicator.clearTimer();
  clearResizeApplyTimer();
  clearGlTimers();
  if (wheelIdleTimer !== null) {
    window.clearTimeout(wheelIdleTimer);
    wheelIdleTimer = null;
  }
  if (ctrlWheelIdleTimer !== null) {
    window.clearTimeout(ctrlWheelIdleTimer);
    ctrlWheelIdleTimer = null;
  }
}

function cbzPageImageKey(pageIndex: number): string {
  return `page:${pageIndex}`;
}

function syncCbzGlModeClass(): void {
  const active = Boolean(
    cbzGlActive &&
      cbzGlRenderer &&
      !cbzGlRenderer.isContextLost() &&
      (!pageErrorEl || Boolean(pageErrorEl.hidden))
  );
  viewerEl?.classList.toggle("is-webgl-active", active);
  if (glCanvasEl) {
    glCanvasEl.hidden = !active;
  }
}

function syncCbzDomFallbackImages(): void {
  if (!imageEl) return;
  if (cbzGlActive || displayedEntries.length === 0 || (pageErrorEl && !pageErrorEl.hidden)) {
    return;
  }
  const left = displayedEntries[0];
  if (imageEl.getAttribute("src") !== left.objectUrl) {
    imageEl.src = left.objectUrl;
  }
  imageEl.alt = `Comic page ${left.pageIndex + 1} of ${pages.length}`;
  imageEl.hidden = false;

  if (imageRightEl) {
    const right = displayedEntries[1];
    if (right) {
      if (imageRightEl.getAttribute("src") !== right.objectUrl) {
        imageRightEl.src = right.objectUrl;
      }
      imageRightEl.alt = `Comic page ${right.pageIndex + 1} of ${pages.length}`;
      imageRightEl.hidden = false;
    } else {
      imageRightEl.removeAttribute("src");
      imageRightEl.alt = "";
      imageRightEl.hidden = true;
    }
  }
}

function getCbzGlEvictionPolicy(): ImageGlEvictionPolicy {
  const activeImageKeys = new Set<string>();
  for (const idx of getSpreadPagesInLayout(currentPageIndex, cbzSpreadLayout)) {
    activeImageKeys.add(cbzPageImageKey(idx));
  }
  for (const entry of displayedEntries) {
    activeImageKeys.add(cbzPageImageKey(entry.pageIndex));
  }

  const neighborImageKeys = new Set<string>();
  const behindImageKeys = new Set<string>();
  if (canStepSpreadInLayout(currentPageIndex, cbzSpreadLayout, lastTurnDirection)) {
    const aheadAnchor = stepSpreadAnchorInLayout(currentPageIndex, cbzSpreadLayout, lastTurnDirection);
    for (const idx of getSpreadPagesInLayout(aheadAnchor, cbzSpreadLayout)) {
      neighborImageKeys.add(cbzPageImageKey(idx));
    }
  }
  const backDir = (-lastTurnDirection) as TurnDirection;
  if (canStepSpreadInLayout(currentPageIndex, cbzSpreadLayout, backDir)) {
    const behindAnchor = stepSpreadAnchorInLayout(currentPageIndex, cbzSpreadLayout, backDir);
    for (const idx of getSpreadPagesInLayout(behindAnchor, cbzSpreadLayout)) {
      const key = cbzPageImageKey(idx);
      neighborImageKeys.add(key);
      behindImageKeys.add(key);
    }
  }

  return {
    pinnedImageKeys: pinnedGlImageKeys,
    activeImageKeys,
    neighborImageKeys,
    behindImageKeys,
  };
}

function disposeCbzGl(): void {
  cbzGlBuildSeq += 1;
  clearGlTimers();
  inFlightGlTextureBuilds.clear();
  pinnedGlImageKeys.clear();
  cbzGlTextureCache.clear();
  if (cbzGlRenderer) {
    cbzGlRenderer.dispose();
    cbzGlRenderer = null;
  }
  cbzGlActive = false;
  syncCbzGlModeClass();
}

function ensureCbzGlRenderer(): ImageWebGlRenderer | null {
  if (cbzGlDisableForSession || !glCanvasEl) return null;
  if (cbzGlRenderer && !cbzGlRenderer.isContextLost()) {
    cbzGlActive = true;
    syncCbzGlModeClass();
    return cbzGlRenderer;
  }
  if (cbzGlRenderer && cbzGlRenderer.isContextLost()) {
    return null;
  }

  const renderer = createImageWebGlRenderer(glCanvasEl, {
    onContextLost: () => {
      cbzGlBuildSeq += 1;
      clearGlTimers();
      inFlightGlTextureBuilds.clear();
      pinnedGlImageKeys.clear();
      cbzGlTextureCache.clear();
      cbzGlActive = false;
      cancelCbzTurnAnimation("cancel");
      syncCbzGlModeClass();
      syncCbzDomFallbackImages();
    },
    onContextRestored: (restored) => {
      if (!restored) {
        cbzGlDisableForSession = true;
        cbzGlActive = false;
        cbzGlRenderer?.dispose();
        cbzGlRenderer = null;
        syncCbzGlModeClass();
        syncCbzDomFallbackImages();
        return;
      }
      cbzGlActive = true;
      syncCbzGlModeClass();
      if (isCbzActive() && displayedEntries.length > 0) {
        if (imageEl) {
          imageEl.removeAttribute("src");
          imageEl.alt = "";
        }
        if (imageRightEl) {
          imageRightEl.removeAttribute("src");
          imageRightEl.alt = "";
        }
        renderCbzGlFrame();
        void ensureActiveCbzGlTextures(openedDocId);
        scheduleCbzNeighborGlPrewarm(openedDocId, currentPageIndex);
      }
    },
  });

  if (!renderer) {
    cbzGlDisableForSession = true;
    cbzGlActive = false;
    syncCbzGlModeClass();
    return null;
  }

  cbzGlRenderer = renderer;
  cbzGlActive = true;
  syncCbzGlModeClass();
  return renderer;
}

function releaseCbzDecodedImage(entry: CachedCbzPage): void {
  if (animatingObjectUrls.has(entry.objectUrl)) {
    // Wait until the active Curl animation finishes before clearing the backing image source.
    pendingReleaseDecodedImgs.set(entry.objectUrl, entry.decodedImg);
    return;
  }
  entry.decodedImg.onload = null;
  entry.decodedImg.onerror = null;
  entry.decodedImg.src = "";
}

function isUrlInCache(url: string): boolean {
  for (const entry of pageCache.values()) {
    if (entry.objectUrl === url) {
      return true;
    }
  }
  return false;
}

function getCbzRunwayPages(
  anchorIndex: number,
  direction: TurnDirection
): Array<{ pageIndex: number; isAhead: boolean }> {
  const activeSet = new Set(getSpreadPagesInLayout(anchorIndex, cbzSpreadLayout));
  const out: Array<{ pageIndex: number; isAhead: boolean }> = [];
  const seen = new Set<number>(activeSet);

  let cursorAnchor = anchorIndex;
  for (let step = 0; step < CBZ_PRELOAD_AHEAD_SPREADS; step += 1) {
    if (!canStepSpreadInLayout(cursorAnchor, cbzSpreadLayout, direction)) break;
    cursorAnchor = stepSpreadAnchorInLayout(cursorAnchor, cbzSpreadLayout, direction);
    for (const idx of getSpreadPagesInLayout(cursorAnchor, cbzSpreadLayout)) {
      if (!seen.has(idx)) {
        seen.add(idx);
        out.push({ pageIndex: idx, isAhead: true });
      }
    }
  }

  let backAnchor = anchorIndex;
  const backDir = (-direction) as TurnDirection;
  for (let step = 0; step < CBZ_PRELOAD_BEHIND_SPREADS; step += 1) {
    if (!canStepSpreadInLayout(backAnchor, cbzSpreadLayout, backDir)) break;
    backAnchor = stepSpreadAnchorInLayout(backAnchor, cbzSpreadLayout, backDir);
    for (const idx of getSpreadPagesInLayout(backAnchor, cbzSpreadLayout)) {
      if (!seen.has(idx)) {
        seen.add(idx);
        out.push({ pageIndex: idx, isAhead: false });
      }
    }
  }

  return out;
}

function getCbzWindowSets(anchorIndex: number): {
  activeSet: Set<number>;
  keepSet: Set<number>;
} {
  const activePages = getSpreadPagesInLayout(anchorIndex, cbzSpreadLayout);
  const runwayPages = getCbzRunwayPages(anchorIndex, lastTurnDirection).map((item) => item.pageIndex);
  return {
    activeSet: new Set(activePages),
    keepSet: new Set([...activePages, ...runwayPages]),
  };
}

function safeRevokeObjectUrl(url: string): void {
  if (animatingObjectUrls.has(url) || displayedObjectUrls.has(url) || isUrlInCache(url)) {
    pendingRevokeUrls.add(url);
    return;
  }
  pendingRevokeUrls.delete(url);
  URL.revokeObjectURL(url);
}

function flushPendingRevokes(): void {
  for (const [url, img] of Array.from(pendingReleaseDecodedImgs.entries())) {
    if (!animatingObjectUrls.has(url) && !isUrlInCache(url)) {
      img.onload = null;
      img.onerror = null;
      img.src = "";
      pendingReleaseDecodedImgs.delete(url);
    }
  }
  for (const url of Array.from(pendingRevokeUrls)) {
    if (!animatingObjectUrls.has(url) && !displayedObjectUrls.has(url) && !isUrlInCache(url)) {
      pendingRevokeUrls.delete(url);
      URL.revokeObjectURL(url);
    }
  }
}

function clearAllCachedPages(): void {
  const urlsToRevoke = new Set<string>(pendingRevokeUrls);
  for (const img of pendingReleaseDecodedImgs.values()) {
    img.onload = null;
    img.onerror = null;
    img.src = "";
  }
  pendingReleaseDecodedImgs.clear();
  for (const url of animatingObjectUrls) {
    urlsToRevoke.add(url);
  }
  animatingObjectUrls.clear();
  for (const url of displayedObjectUrls) {
    urlsToRevoke.add(url);
  }
  displayedObjectUrls.clear();
  displayedEntries = [];
  for (const entry of pageCache.values()) {
    releaseCbzDecodedImage(entry);
    urlsToRevoke.add(entry.objectUrl);
  }
  pageCache.clear();
  inFlightLoads.clear();
  pendingRevokeUrls.clear();

  if (imageEl) {
    imageEl.removeAttribute("src");
    imageEl.alt = "";
  }
  if (imageRightEl) {
    imageRightEl.removeAttribute("src");
    imageRightEl.alt = "";
    imageRightEl.hidden = true;
  }
  lastCbzLayout = null;
  inFlightGlTextureBuilds.clear();
  pinnedGlImageKeys.clear();
  cbzGlTextureCache.clear();
  cbzGlRenderer?.clear();
  for (const url of urlsToRevoke) {
    URL.revokeObjectURL(url);
  }
}

function estimateCachedPageBytes(entry: CachedCbzPage): number {
  return entry.bytesLength + Math.max(0, entry.width) * Math.max(0, entry.height) * 4;
}

function pruneCacheAround(centerIndex: number): void {
  const { activeSet, keepSet } = getCbzWindowSets(centerIndex);

  for (const [idx, entry] of Array.from(pageCache.entries())) {
    if (!keepSet.has(idx)) {
      pageCache.delete(idx);
      releaseCbzDecodedImage(entry);
      safeRevokeObjectUrl(entry.objectUrl);
      const imageKey = cbzPageImageKey(idx);
      if (!pinnedGlImageKeys.has(imageKey)) {
        cbzGlTextureCache.deleteImageKey(imageKey);
      }
    }
  }

  let totalBytes = 0;
  for (const entry of pageCache.values()) {
    totalBytes += estimateCachedPageBytes(entry);
  }

  // Enforce the RAM-tier encoded+decoded RGBA ceiling and entry cap while keeping the
  // active spread exempt; evict farthest neighbors first, preferring pages behind the turn direction.
  while (
    (totalBytes > maxDecodedCacheBytes || pageCache.size > MAX_CBZ_CACHED_PAGES) &&
    pageCache.size > activeSet.size
  ) {
    let victimKey: number | null = null;
    let victimDistance = -1;
    let victimBehind = -1;
    let victimLastUsed = Number.POSITIVE_INFINITY;
    for (const [idx, entry] of pageCache.entries()) {
      if (activeSet.has(idx)) continue;
      const distance = Math.abs(idx - centerIndex);
      const isBehind = (idx - centerIndex) * lastTurnDirection < 0 ? 1 : 0;
      if (
        distance > victimDistance ||
        (distance === victimDistance &&
          (isBehind > victimBehind ||
            (isBehind === victimBehind && entry.lastUsedSeq < victimLastUsed)))
      ) {
        victimKey = idx;
        victimDistance = distance;
        victimBehind = isBehind;
        victimLastUsed = entry.lastUsedSeq;
      }
    }
    if (victimKey === null) break;
    const evicted = pageCache.get(victimKey);
    pageCache.delete(victimKey);
    if (evicted) {
      totalBytes -= estimateCachedPageBytes(evicted);
      releaseCbzDecodedImage(evicted);
      safeRevokeObjectUrl(evicted.objectUrl);
    }
  }

  cbzGlTextureCache.evictToBudget(0, getCbzGlEvictionPolicy());
  flushPendingRevokes();
}

function getAvailableBounds(): { width: number; height: number } {
  const vw = viewportEl?.offsetWidth || viewportEl?.clientWidth || 800;
  const vh = viewportEl?.offsetHeight || viewportEl?.clientHeight || 600;
  return {
    width: Math.max(120, vw - VIEWPORT_PADDING_PX),
    height: Math.max(120, vh - VIEWPORT_PADDING_PX),
  };
}

function computeSpreadLayoutForEntries(
  entries: readonly CachedCbzPage[],
  forceFit = false
): {
  stageWidth: number;
  stageHeight: number;
  leftWidth: number;
  rightWidth: number;
  height: number;
} {
  const effectiveFit = forceFit || fitPage;
  const bounds = forceFit
    ? getAvailableBounds()
    : resolveZoomReferenceBounds(fitPage, getAvailableBounds(), lockedZoomBounds);
  if (entries.length === 2) {
    const [left, right] = entries;
    const leftH = Math.max(1, left.height);
    const rightH = Math.max(1, right.height);
    const normH = Math.max(leftH, rightH);
    const effW0 = Math.max(1, left.width) * (normH / leftH);
    const effW1 = Math.max(1, right.width) * (normH / rightH);
    const totalW = effW0 + effW1;
    const baseFitScale = Math.max(0.05, Math.min(bounds.width / totalW, bounds.height / normH));
    const scale = effectiveFit ? baseFitScale : clamp(baseFitScale * zoomMultiplier, 0.05, 8.0);
    const leftWidth = Math.max(1, Math.round(effW0 * scale));
    const rightWidth = Math.max(1, Math.round(effW1 * scale));
    const height = Math.max(1, Math.round(normH * scale));
    return {
      stageWidth: leftWidth + rightWidth,
      stageHeight: height,
      leftWidth,
      rightWidth,
      height,
    };
  }

  const natW = Math.max(1, entries[0]?.width ?? 1000);
  const natH = Math.max(1, entries[0]?.height ?? 1400);
  const baseFitScale = Math.max(0.05, Math.min(bounds.width / natW, bounds.height / natH));
  const scale = effectiveFit ? baseFitScale : clamp(baseFitScale * zoomMultiplier, 0.05, 8.0);
  const width = Math.max(1, Math.round(natW * scale));
  const height = Math.max(1, Math.round(natH * scale));
  return {
    stageWidth: width,
    stageHeight: height,
    leftWidth: width,
    rightWidth: 0,
    height,
  };
}

function computeSpreadLayout(): {
  stageWidth: number;
  stageHeight: number;
  leftWidth: number;
  rightWidth: number;
  height: number;
} {
  return computeSpreadLayoutForEntries(displayedEntries);
}

function isViewportScrollable(): boolean {
  if (!viewportEl || fitPage || viewportEl.classList.contains("is-fit-lock")) return false;
  return (
    viewportEl.scrollWidth > viewportEl.clientWidth + 2 ||
    viewportEl.scrollHeight > viewportEl.clientHeight + 2
  );
}

function updateViewportScrollState(
  fitsEntirely = fitPage,
  hasHScroll = !fitsEntirely,
  hasVScroll = !fitsEntirely
): void {
  if (!viewportEl) return;
  viewportEl.classList.toggle("is-fit-lock", fitsEntirely);
  viewportEl.classList.toggle("is-fit-x", !hasHScroll);
  viewportEl.classList.toggle("is-fit-y", !hasVScroll);
  const canPan =
    !fitsEntirely && (!pageErrorEl || Boolean(pageErrorEl.hidden)) && isViewportScrollable();
  viewportEl.classList.toggle("is-pannable", canPan);
  if (!canPan && panDrag) {
    cancelPanDrag();
  }
}

function isCurrentCbzSpreadPaired(): boolean {
  return isCbzActive() && displayedEntries.length === 2;
}

function getCbzViewportMetrics(): {
  shellW: number;
  shellH: number;
  clientW: number;
  clientH: number;
  dpr: number;
} | null {
  if (!viewportEl) return null;
  const vpRect = viewportEl.getBoundingClientRect();
  if (vpRect.width <= 0 || vpRect.height <= 0) return null;
  const { width: clientW, height: clientH } = resolveOverlayViewportSize({
    rectWidth: vpRect.width,
    rectHeight: vpRect.height,
    clientLeft: viewportEl.clientLeft,
    clientTop: viewportEl.clientTop,
    clientWidth: viewportEl.clientWidth,
    clientHeight: viewportEl.clientHeight,
  });
  const shellW = Math.max(1, viewportShellEl?.clientWidth || vpRect.width);
  const shellH = Math.max(1, viewportShellEl?.clientHeight || vpRect.height);
  const dpr = Number.isFinite(window.devicePixelRatio) && window.devicePixelRatio > 0
    ? window.devicePixelRatio
    : 1;
  return { shellW, shellH, clientW, clientH, dpr };
}

function getCbzPreferredTier(
  entries: readonly CachedCbzPage[],
  layout: { leftWidth: number; rightWidth: number; height: number }
): ImageTextureTier {
  const dpr = Number.isFinite(window.devicePixelRatio) && window.devicePixelRatio > 0
    ? window.devicePixelRatio
    : 1;
  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i];
    const slotW = i === 0 ? layout.leftWidth : layout.rightWidth;
    const fitEntry = cbzGlTextureCache.get(cbzPageImageKey(entry.pageIndex), "fit");
    const tier = selectImageTextureTier({
      isFitMode: fitPage,
      zoomMultiplier,
      slotPhysWidth: Math.max(1, slotW) * dpr,
      slotPhysHeight: Math.max(1, layout.height) * dpr,
      fitTexWidth: fitEntry?.width,
      fitTexHeight: fitEntry?.height,
      naturalWidth: entry.width,
      naturalHeight: entry.height,
    });
    if (tier === "full") return "full";
  }
  return "fit";
}

function uploadCbzSyncFallbackTexture(
  entry: CachedCbzPage,
  slotCssW: number,
  slotCssH: number
) {
  if (!cbzGlActive || !cbzGlRenderer || cbzGlRenderer.isContextLost()) return undefined;
  const imageKey = cbzPageImageKey(entry.pageIndex);
  const existing = cbzGlTextureCache.getBestAvailable(imageKey, "fit");
  if (existing) return existing;

  const maxTex = cbzGlRenderer.getMaxTextureSize();
  if (entry.width > maxTex || entry.height > maxTex || entry.decodedImg.naturalWidth <= 0) {
    return undefined;
  }
  const dpr = Number.isFinite(window.devicePixelRatio) && window.devicePixelRatio > 0
    ? window.devicePixelRatio
    : 1;
  const target = computeFitTextureTargetSize({
    naturalWidth: entry.width,
    naturalHeight: entry.height,
    slotCssWidth: slotCssW,
    slotCssHeight: slotCssH,
    dpr,
    maxTextureSize: maxTex,
  });
  const tex = cbzGlRenderer.uploadTextureFromSource(entry.decodedImg, {
    width: entry.width,
    height: entry.height,
    generateMipmaps: !target.isFullRes,
  });
  if (!tex) return undefined;
  return cbzGlTextureCache.put(
    {
      imageKey,
      tier: target.isFullRes ? "fit" : "full",
      texture: tex,
      width: entry.width,
      height: entry.height,
      hasMipmaps: !target.isFullRes,
      isFullRes: true,
    },
    getCbzGlEvictionPolicy()
  );
}

async function ensureCbzPageGlTexture(
  docId: number,
  entry: CachedCbzPage,
  slotCssW: number,
  slotCssH: number,
  tier: ImageTextureTier
): Promise<WebGLTexture | null> {
  if (!cbzGlActive || !cbzGlRenderer || cbzGlRenderer.isContextLost()) return null;
  if (docId !== activeDocId || docId !== openedDocId) return null;

  const imageKey = cbzPageImageKey(entry.pageIndex);
  const maxTex = cbzGlRenderer.getMaxTextureSize();
  const dpr = Number.isFinite(window.devicePixelRatio) && window.devicePixelRatio > 0
    ? window.devicePixelRatio
    : 1;

  const fitTarget = computeFitTextureTargetSize({
    naturalWidth: entry.width,
    naturalHeight: entry.height,
    slotCssWidth: slotCssW,
    slotCssHeight: slotCssH,
    dpr,
    maxTextureSize: maxTex,
  });

  if (tier === "fit") {
    const existing = cbzGlTextureCache.get(imageKey, "fit");
    if (
      existing &&
      !shouldRefreshFitTexture(existing.width, existing.height, fitTarget.width, fitTarget.height)
    ) {
      return existing.texture;
    }
  } else {
    const existingFit = cbzGlTextureCache.get(imageKey, "fit");
    if (existingFit?.isFullRes) {
      return existingFit.texture;
    }
    const existingFull = cbzGlTextureCache.get(imageKey, "full");
    if (existingFull) {
      return existingFull.texture;
    }
  }

  const fullTarget = computeFitTextureTargetSize({
    naturalWidth: entry.width,
    naturalHeight: entry.height,
    slotCssWidth: entry.width,
    slotCssHeight: entry.height,
    dpr: 1,
    maxTextureSize: maxTex,
  });
  const target = tier === "fit" ? fitTarget : fullTarget;
  const myBuildSeq = cbzGlBuildSeq;
  const buildKey = `${docId}:${myBuildSeq}:${imageKey}:${tier}:${target.width}x${target.height}`;
  const inFlight = inFlightGlTextureBuilds.get(buildKey);
  if (inFlight) return inFlight;

  let buildPromise: Promise<WebGLTexture | null> | null = null;
  buildPromise = (async (): Promise<WebGLTexture | null> => {
    let scaledBitmap: ImageBitmap | null = null;
    try {
      if (
        !cbzGlActive ||
        !cbzGlRenderer ||
        cbzGlRenderer.isContextLost() ||
        docId !== activeDocId ||
        docId !== openedDocId ||
        myBuildSeq !== cbzGlBuildSeq
      ) {
        return null;
      }

      const needsResize = target.width < entry.width || target.height < entry.height;
      let uploadSource: ImageBitmap | HTMLImageElement = entry.decodedImg;
      let uploadW = entry.width;
      let uploadH = entry.height;

      if (needsResize) {
        scaledBitmap = await createScaledImageBitmap(entry.decodedImg, target.width, target.height);
        if (
          !cbzGlActive ||
          !cbzGlRenderer ||
          cbzGlRenderer.isContextLost() ||
          docId !== activeDocId ||
          docId !== openedDocId ||
          myBuildSeq !== cbzGlBuildSeq
        ) {
          return null;
        }
        if (scaledBitmap) {
          uploadSource = scaledBitmap;
          uploadW = scaledBitmap.width;
          uploadH = scaledBitmap.height;
        } else if (entry.width > maxTex || entry.height > maxTex) {
          return null;
        }
      }

      const generateMipmaps = tier === "full";
      const texture = cbzGlRenderer.uploadTextureFromSource(uploadSource, {
        width: uploadW,
        height: uploadH,
        generateMipmaps,
      });
      if (!texture) return null;

      cbzGlTextureCache.put(
        {
          imageKey,
          tier,
          texture,
          width: uploadW,
          height: uploadH,
          hasMipmaps: generateMipmaps,
          isFullRes: target.isFullRes,
        },
        getCbzGlEvictionPolicy()
      );
      return texture;
    } finally {
      if (scaledBitmap) {
        scaledBitmap.close();
      }
      if (inFlightGlTextureBuilds.get(buildKey) === buildPromise) {
        inFlightGlTextureBuilds.delete(buildKey);
      }
    }
  })();

  inFlightGlTextureBuilds.set(buildKey, buildPromise);
  return buildPromise;
}

async function ensureCbzSpreadGlTextures(
  docId: number,
  orderedEntries: readonly CachedCbzPage[],
  layout: { leftWidth: number; rightWidth: number; height: number },
  tier: ImageTextureTier
): Promise<boolean> {
  if (!cbzGlActive || orderedEntries.length === 0) return false;
  const tasks = orderedEntries.map((entry, idx) => {
    const slotW = idx === 0 ? layout.leftWidth : layout.rightWidth;
    return ensureCbzPageGlTexture(docId, entry, Math.max(1, slotW), Math.max(1, layout.height), tier);
  });
  const results = await Promise.all(tasks);
  return results.every((t) => t !== null);
}

function buildCbzGlRow(
  entries: readonly CachedCbzPage[],
  layout: {
    stageWidth: number;
    stageHeight: number;
    leftWidth: number;
    rightWidth: number;
    height: number;
  },
  stageX: number,
  stageY: number,
  stageW: number,
  stageH: number,
  preferredTier: ImageTextureTier,
  allowSyncFallback: boolean
): ImageGlRowDraw {
  const isSpread = entries.length === 2 && layout.rightWidth > 0;
  const slotsDef = isSpread
    ? [
        {
          slotIndex: 0 as const,
          offsetX: 0,
          offsetY: 0,
          cssWidth: layout.leftWidth,
          cssHeight: layout.height,
        },
        {
          slotIndex: 1 as const,
          offsetX: layout.leftWidth,
          offsetY: 0,
          cssWidth: layout.rightWidth,
          cssHeight: layout.height,
        },
      ]
    : [
        {
          slotIndex: 0 as const,
          offsetX: 0,
          offsetY: 0,
          cssWidth: layout.stageWidth,
          cssHeight: layout.stageHeight,
        },
      ];
  const slotRects = computeGlSlotRects({
    stageX,
    stageY,
    stageWidth: stageW,
    stageHeight: stageH,
    baseStageWidth: layout.stageWidth,
    baseStageHeight: layout.stageHeight,
    slots: slotsDef,
  });
  const slots: ImageGlSlotDraw[] = slotRects.map((rect, idx) => {
    const entry = entries[idx]!;
    const imageKey = cbzPageImageKey(entry.pageIndex);
    let texEntry = cbzGlTextureCache.getBestAvailable(imageKey, preferredTier);
    if (!texEntry && allowSyncFallback) {
      texEntry = uploadCbzSyncFallbackTexture(entry, rect.width, rect.height);
    }
    return {
      slotIndex: rect.slotIndex,
      x: rect.x,
      y: rect.y,
      width: rect.width,
      height: rect.height,
      radii: computeGlCornerRadii(isSpread, rect.slotIndex, IMAGE_GL_CORNER_RADIUS_PX),
      texture: texEntry?.texture ?? null,
      bgColor: [1, 1, 1],
    };
  });
  return {
    isSpread,
    isUniformSpread: isSpread,
    hasGutter: isSpread && getBookGutterEnabled(),
    gutterHalfWidthCss: IMAGE_GL_GUTTER_HALF_WIDTH_PX,
    slots,
  };
}

function buildCurrentCbzGlRow(overrideMetrics?: ZoomCameraVisualMetrics): {
  metrics: { shellW: number; shellH: number; clientW: number; clientH: number; dpr: number };
  row: ImageGlRowDraw;
} | null {
  if (!viewportEl || displayedEntries.length === 0 || (pageErrorEl && !pageErrorEl.hidden)) {
    return null;
  }
  const metrics = getCbzViewportMetrics();
  if (!metrics) return null;
  const layout = lastCbzLayout ?? computeSpreadLayout();
  const hasHScroll =
    !viewportEl.classList.contains("is-fit-lock") && !viewportEl.classList.contains("is-fit-x");
  const hasVScroll =
    !viewportEl.classList.contains("is-fit-lock") && !viewportEl.classList.contains("is-fit-y");
  const origin = overrideMetrics
    ? { x: overrideMetrics.stageX, y: overrideMetrics.stageY }
    : computeGlStageOrigin({
        clientWidth: metrics.clientW,
        clientHeight: metrics.clientH,
        scrollLeft: viewportEl.scrollLeft,
        scrollTop: viewportEl.scrollTop,
        stageWidth: layout.stageWidth,
        stageHeight: layout.stageHeight,
        viewportPadding: VIEWPORT_PADDING_PX,
        fitsEntirely: fitPage,
        hasHScroll,
        hasVScroll,
      });
  const stageW = overrideMetrics ? overrideMetrics.stageW : layout.stageWidth;
  const stageH = overrideMetrics ? overrideMetrics.stageH : layout.stageHeight;
  const preferredTier = getCbzPreferredTier(displayedEntries, layout);
  const row = buildCbzGlRow(
    displayedEntries,
    layout,
    origin.x,
    origin.y,
    stageW,
    stageH,
    preferredTier,
    true
  );
  return { metrics, row };
}

function renderCbzGlFrame(overrideMetrics?: ZoomCameraVisualMetrics): void {
  if (!cbzGlActive || !cbzGlRenderer || cbzGlRenderer.isContextLost()) return;
  syncCbzGlModeClass();
  if (!isCbzActive() || displayedEntries.length === 0 || (pageErrorEl && !pageErrorEl.hidden)) {
    cbzGlRenderer.clear();
    return;
  }
  const built = buildCurrentCbzGlRow(overrideMetrics);
  if (!built) {
    cbzGlRenderer.clear();
    return;
  }
  cbzGlRenderer.render({
    cssWidth: built.metrics.shellW,
    cssHeight: built.metrics.shellH,
    clientWidth: built.metrics.clientW,
    clientHeight: built.metrics.clientH,
    dpr: built.metrics.dpr,
    row: built.row,
    transition: null,
  });
}

function renderCbzGlTransitionFrame(transition: ImageGlTurnTransition): boolean {
  if (!cbzGlActive || !cbzGlRenderer || cbzGlRenderer.isContextLost()) return false;
  const metrics = getCbzViewportMetrics();
  if (!metrics) return false;
  cbzGlRenderer.render({
    cssWidth: metrics.shellW,
    cssHeight: metrics.shellH,
    clientWidth: metrics.clientW,
    clientHeight: metrics.clientH,
    dpr: metrics.dpr,
    row: transition.toRow ?? transition.fromRow,
    transition,
  });
  return true;
}

async function ensureActiveCbzGlTextures(docId: number): Promise<void> {
  if (!cbzGlActive || docId !== activeDocId || docId !== openedDocId || displayedEntries.length === 0) {
    return;
  }
  const layout = computeSpreadLayout();
  const tier = getCbzPreferredTier(displayedEntries, layout);
  const entries = [...displayedEntries];
  const ok = await ensureCbzSpreadGlTextures(docId, entries, layout, tier);
  if (
    ok &&
    cbzGlActive &&
    docId === activeDocId &&
    docId === openedDocId &&
    !cbzTurnAnimator.isActive() &&
    !cbzInteractiveAbort &&
    !cbzZoomCamera.isActive()
  ) {
    renderCbzGlFrame();
  }
}

function scheduleCbzGlZoomPromote(): void {
  if (cbzGlZoomPromoteTimer !== null) {
    window.clearTimeout(cbzGlZoomPromoteTimer);
    cbzGlZoomPromoteTimer = null;
  }
  if (!cbzGlActive || fitPage || zoomMultiplier <= 1.02 || displayedEntries.length === 0) {
    return;
  }
  const docId = openedDocId;
  cbzGlZoomPromoteTimer = window.setTimeout(() => {
    cbzGlZoomPromoteTimer = null;
    if (!isCbzActive() || docId !== openedDocId || !cbzGlActive || fitPage || zoomMultiplier <= 1.02) {
      return;
    }
    void ensureActiveCbzGlTextures(docId);
  }, 40);
}

function scheduleCbzGlResizeRefresh(): void {
  if (cbzGlResizeRefreshTimer !== null) {
    window.clearTimeout(cbzGlResizeRefreshTimer);
    cbzGlResizeRefreshTimer = null;
  }
  if (!cbzGlActive || displayedEntries.length === 0) return;
  const docId = openedDocId;
  cbzGlResizeRefreshTimer = window.setTimeout(() => {
    cbzGlResizeRefreshTimer = null;
    if (!isCbzActive() || docId !== openedDocId || !cbzGlActive) return;
    void ensureActiveCbzGlTextures(docId);
    scheduleCbzNeighborGlPrewarm(docId, currentPageIndex);
  }, 60);
}

function scheduleCbzNeighborGlPrewarm(docId: number, anchorIndex: number): void {
  if (!cbzGlActive || docId !== activeDocId || docId !== openedDocId || pages.length <= 1) return;

  const neighborAnchors: number[] = [];
  if (canStepSpreadInLayout(anchorIndex, cbzSpreadLayout, lastTurnDirection)) {
    neighborAnchors.push(stepSpreadAnchorInLayout(anchorIndex, cbzSpreadLayout, lastTurnDirection));
  }
  const backDir = (-lastTurnDirection) as TurnDirection;
  if (canStepSpreadInLayout(anchorIndex, cbzSpreadLayout, backDir)) {
    neighborAnchors.push(stepSpreadAnchorInLayout(anchorIndex, cbzSpreadLayout, backDir));
  }

  for (const nAnchor of neighborAnchors) {
    const pageIndices = getSpreadPagesInLayout(nAnchor, cbzSpreadLayout);
    const entries = pageIndices
      .map((idx) => pageCache.get(idx))
      .filter((entry): entry is CachedCbzPage => Boolean(entry && entry.decodedImg.naturalWidth > 0));
    if (entries.length !== pageIndices.length) continue;
    const ordered = orderSpreadPagesForDisplay(entries, readingDirection);
    const fitLayout = computeSpreadLayoutForEntries(ordered, true);
    void ensureCbzSpreadGlTextures(docId, ordered, fitLayout, "fit");
  }
  cbzGlTextureCache.evictToBudget(0, getCbzGlEvictionPolicy());
}

function applyPageLayout(options?: { preserveCenterOnResize?: boolean; skipGlRender?: boolean }): void {
  if (!stageEl || !imageEl) return;
  if (pageErrorEl && !pageErrorEl.hidden) {
    lastCbzLayout = null;
    stageEl.classList.remove("is-spread", "has-gutter");
    stageEl.style.removeProperty("--gutter-x");
    stageEl.style.width = "";
    stageEl.style.height = "";
    updateViewportScrollState();
    cbzScrollTracker.syncFromViewport();
    syncCbzGlModeClass();
    cbzGlRenderer?.clear();
    return;
  }

  const layout = computeSpreadLayout();
  lastCbzLayout = layout;
  const isSpread = displayedEntries.length === 2 && layout.rightWidth > 0;
  stageEl.classList.toggle("is-spread", isSpread);
  stageEl.classList.toggle("has-gutter", isSpread && getBookGutterEnabled());
  if (isSpread) {
    stageEl.style.setProperty("--gutter-x", `${layout.leftWidth}px`);
  } else {
    stageEl.style.removeProperty("--gutter-x");
  }
  stageEl.style.width = `${layout.stageWidth}px`;
  stageEl.style.height = `${layout.stageHeight}px`;
  imageEl.style.width = `${layout.leftWidth}px`;
  imageEl.style.height = `${layout.height}px`;
  if (imageRightEl) {
    if (displayedEntries.length === 2 && layout.rightWidth > 0) {
      imageRightEl.style.width = `${layout.rightWidth}px`;
      imageRightEl.style.height = `${layout.height}px`;
    } else {
      imageRightEl.style.width = "";
      imageRightEl.style.height = "";
    }
  }
  if (viewportEl) {
    const vpOuterW = viewportEl.offsetWidth || viewportEl.clientWidth;
    const vpOuterH = viewportEl.offsetHeight || viewportEl.clientHeight;
    const axes = computeViewportFitAxes(
      vpOuterW,
      vpOuterH,
      layout.stageWidth,
      layout.stageHeight,
      getScrollbarThickness(),
      fitPage
    );
    if (options?.preserveCenterOnResize && !fitPage) {
      cbzScrollTracker.applyAxesForResize(
        axes,
        layout.stageWidth,
        layout.stageHeight,
        VIEWPORT_PADDING_PX
      );
    } else {
      cbzScrollTracker.applyAxesImmediate(axes);
    }
    updateViewportScrollState(axes.fitsEntirely, axes.hasHScroll, axes.hasVScroll);
  }
  if (cbzGlActive && !options?.skipGlRender && !cbzZoomCamera.isActive()) {
    renderCbzGlFrame();
  }
}

function updateControls(): void {
  const open = isCbzActive();
  const total = pages.length;
  const twoPage = getTwoPageMode();

  if (coverBtn) {
    if (!open) {
      syncPageViewGroupControls(spreadGroupEl, false, "Page view");
      setToolbarButtonDisabled(coverBtn, true);
      coverBtn.classList.remove("active");
      coverBtn.setAttribute("aria-pressed", "false");
      coverBtn.title = "Separate cover page";
    } else if (!twoPage) {
      setToolbarButtonDisabled(coverBtn, true);
      coverBtn.classList.remove("active");
      coverBtn.setAttribute("aria-pressed", "false");
      coverBtn.title = "Separate cover page is only available in double-page view";
    } else if (isCbzPageLandscape(0)) {
      setToolbarButtonDisabled(coverBtn, true);
      coverBtn.classList.add("active");
      coverBtn.setAttribute("aria-pressed", "true");
      coverBtn.title = "Cover page is landscape and always shown alone";
    } else if (!cbzHasPairableSpreads || total < 2) {
      setToolbarButtonDisabled(coverBtn, true);
      coverBtn.classList.remove("active");
      coverBtn.setAttribute("aria-pressed", "false");
      coverBtn.title = "This book has no portrait pages to pair";
    } else {
      const separateCover = getSeparateCoverPage();
      setToolbarButtonDisabled(coverBtn, false);
      coverBtn.classList.toggle("active", separateCover);
      coverBtn.setAttribute("aria-pressed", String(separateCover));
      coverBtn.title = separateCover
        ? "Separate cover page: On (click to pair from page 1)"
        : "Separate cover page: Off (click to show page 1 alone)";
    }
  }

  if (dirBtn) {
    if (!open) {
      setToolbarButtonDisabled(dirBtn, true);
      dirBtn.classList.remove("active");
      dirBtn.setAttribute("aria-pressed", "false");
      dirBtn.setAttribute("aria-label", "Reading direction: Left-to-right");
      dirBtn.title = "Reading direction: Left-to-right";
    } else {
      const isRtl = readingDirection === "rtl";
      setToolbarButtonDisabled(dirBtn, false);
      dirBtn.classList.toggle("active", isRtl);
      dirBtn.setAttribute("aria-pressed", String(isRtl));
      dirBtn.setAttribute(
        "aria-label",
        isRtl ? "Reading direction: Right-to-left" : "Reading direction: Left-to-right"
      );
      dirBtn.title = isRtl
        ? "Reading direction: Right-to-left (click for Left-to-right)"
        : "Reading direction: Left-to-right (click for Right-to-left)";
    }
  }

  if (gutterBtn) {
    if (!open || !isCurrentCbzSpreadPaired()) {
      setToolbarButtonDisabled(gutterBtn, true);
      gutterBtn.classList.remove("active");
      gutterBtn.setAttribute("aria-pressed", "false");
      gutterBtn.title = open
        ? "Center gutter is only available in double-page view"
        : "Center gutter (G)";
    } else {
      const gutterOn = getBookGutterEnabled();
      setToolbarButtonDisabled(gutterBtn, false);
      gutterBtn.classList.toggle("active", gutterOn);
      gutterBtn.setAttribute("aria-pressed", String(gutterOn));
      gutterBtn.title = gutterOn ? "Hide center gutter (G)" : "Show center gutter (G)";
    }
  }

  if (tocBtn) {
    setToolbarButtonDisabled(tocBtn, true);
    tocBtn.classList.remove("active");
    tocBtn.setAttribute("aria-expanded", "false");
    tocBtn.title = "No table of contents in this file";
  }

  if (open) {
    if (!cbzHasPairableSpreads) {
      syncPageViewGroupControls(spreadGroupEl, false, "This book has no portrait pages to pair");
    } else if (isCurrentCbzViewLandscape()) {
      syncPageViewGroupControls(
        spreadGroupEl,
        false,
        "Landscape pages are already displayed as a double page"
      );
    } else {
      syncPageViewGroupControls(spreadGroupEl, true);
    }
  }

  if (!open) {
    cbzPageJump?.cancel(false);
    if (pageInfoEl) {
      pageInfoEl.textContent = "0 / 0";
      pageInfoEl.removeAttribute("title");
    }
    if (homeBtn) {
      setToolbarButtonDisabled(homeBtn, true);
      homeBtn.title = "Go to first page (Home)";
    }
    if (reloadBtn) reloadBtn.disabled = true;
    if (prevBtn) {
      prevBtn.disabled = true;
      prevBtn.setAttribute("aria-label", "Previous page");
      prevBtn.title = "Previous page (Left arrow / Page Up)";
    }
    if (nextBtn) {
      nextBtn.disabled = true;
      nextBtn.setAttribute("aria-label", "Next page");
      nextBtn.title = "Next page (Right arrow / Page Down)";
    }
    if (zoomOutBtn) zoomOutBtn.disabled = true;
    if (zoomInBtn) zoomInBtn.disabled = true;
    if (zoomResetBtn) zoomResetBtn.disabled = true;
    if (fitBtn) {
      fitBtn.disabled = true;
      fitBtn.classList.remove("active");
      fitBtn.setAttribute("aria-pressed", "false");
    }
    return;
  }

  const activePages = getSpreadPagesInLayout(currentPageIndex, cbzSpreadLayout);
  updateActiveThumbnailLocation(activePages);
  if (pageInfoEl) {
    pageInfoEl.textContent = formatPageRangeLabel(activePages, total);
    let baseTitle: string;
    if (activePages.length === 2) {
      const n0 = pages[activePages[0]]?.filename ?? "";
      const n1 = pages[activePages[1]]?.filename ?? "";
      baseTitle =
        n0 && n1
          ? `Pages ${activePages[0] + 1}–${activePages[1] + 1} of ${total} (${n0}, ${n1})`
          : `Pages ${activePages[0] + 1}–${activePages[1] + 1} of ${total}`;
    } else {
      const current = clamp(currentPageIndex + 1, 1, total);
      const currentName = pages[currentPageIndex]?.filename ?? "";
      baseTitle = currentName
        ? `Page ${current} of ${total} (${currentName})`
        : `Page ${current} of ${total}`;
    }
    pageInfoEl.title = `${baseTitle} • Click or press Ctrl+G to jump`;
  }

  if (reloadBtn) reloadBtn.disabled = false;
  const atFirstPage = !canStepSpreadInLayout(currentPageIndex, cbzSpreadLayout, -1);
  const atLastPage = !canStepSpreadInLayout(currentPageIndex, cbzSpreadLayout, 1);
  const isRtl = readingDirection === "rtl";
  if (homeBtn) {
    setToolbarButtonDisabled(homeBtn, atFirstPage);
    homeBtn.title = atFirstPage ? "Already on first page" : "Go to first page (Home)";
  }
  if (prevBtn) {
    prevBtn.disabled = isRtl ? atLastPage : atFirstPage;
    prevBtn.setAttribute("aria-label", isRtl ? "Next page" : "Previous page");
    prevBtn.title = isRtl
      ? "Next page (Left arrow / Page Down)"
      : "Previous page (Left arrow / Page Up)";
  }
  if (nextBtn) {
    nextBtn.disabled = isRtl ? atFirstPage : atLastPage;
    nextBtn.setAttribute("aria-label", isRtl ? "Previous page" : "Next page");
    nextBtn.title = isRtl
      ? "Previous page (Right arrow / Page Up)"
      : "Next page (Right arrow / Page Down)";
  }

  const zoomPercent = Math.round(zoomMultiplier * 100);
  if (zoomResetBtn) {
    const labelEl = zoomResetBtn.querySelector(".btn-label");
    if (labelEl) labelEl.textContent = `${zoomPercent}%`;
    zoomResetBtn.disabled = !fitPage && Math.abs(zoomMultiplier - 1.0) < 0.001;
  }
  if (zoomOutBtn) zoomOutBtn.disabled = !fitPage && zoomMultiplier <= MIN_ZOOM + 0.001;
  if (zoomInBtn) zoomInBtn.disabled = !fitPage && zoomMultiplier >= MAX_ZOOM - 0.001;
  if (fitBtn) {
    fitBtn.disabled = false;
    fitBtn.classList.toggle("active", fitPage);
    fitBtn.setAttribute("aria-pressed", String(fitPage));
  }
}

function clearPageError(): void {
  if (stageEl) {
    stageEl.classList.remove("is-error");
  }
  if (pageErrorEl) {
    pageErrorEl.hidden = true;
    pageErrorEl.textContent = "";
  }
  if (imageEl) {
    imageEl.hidden = false;
  }
  if (imageRightEl) {
    imageRightEl.hidden = displayedEntries.length < 2;
  }
  syncCbzGlModeClass();
}

function showPageError(message: string): void {
  const previousUrls = Array.from(displayedObjectUrls);
  displayedObjectUrls.clear();
  displayedEntries = [];
  if (imageEl) {
    imageEl.removeAttribute("src");
    imageEl.alt = "";
    imageEl.hidden = true;
  }
  if (imageRightEl) {
    imageRightEl.removeAttribute("src");
    imageRightEl.alt = "";
    imageRightEl.hidden = true;
  }
  if (previousUrls.length > 0) {
    for (const url of previousUrls) {
      safeRevokeObjectUrl(url);
    }
    flushPendingRevokes();
  }
  if (stageEl) {
    stageEl.classList.add("is-error");
    stageEl.classList.remove("is-spread", "has-gutter");
    stageEl.style.removeProperty("--gutter-x");
    stageEl.style.width = "";
    stageEl.style.height = "";
  }
  if (pageErrorEl) {
    pageErrorEl.textContent = message;
    pageErrorEl.hidden = false;
  }
  lastCbzLayout = null;
  syncCbzGlModeClass();
  cbzGlRenderer?.clear();
  statusIndicator.set("error", message);
  updateViewportScrollState();
}

function decodeImageEntry(
  url: string,
  filename: string
): Promise<{ width: number; height: number; decodedImg: HTMLImageElement }> {
  return new Promise((resolve, reject) => {
    const probe = new Image();
    probe.decoding = "async";

    const detachHandlers = (): void => {
      probe.onload = null;
      probe.onerror = null;
    };

    const fail = (): void => {
      detachHandlers();
      probe.src = "";
      reject(new Error(`Could not decode comic image (${filename}). The file may be corrupted.`));
    };

    probe.onload = () => {
      const w = probe.naturalWidth;
      const h = probe.naturalHeight;
      if (w <= 0 || h <= 0) {
        fail();
        return;
      }
      if (typeof probe.decode === "function") {
        void probe
          .decode()
          .catch(() => {
            // `onload` already confirmed valid dimensions; still show the image if decode() rejects.
          })
          .finally(() => {
            detachHandlers();
            resolve({ width: w, height: h, decodedImg: probe });
          });
      } else {
        detachHandlers();
        resolve({ width: w, height: h, decodedImg: probe });
      }
    };

    probe.onerror = fail;
    probe.src = url;
  });
}

async function loadPageEntry(
  docId: number,
  pageIndex: number,
  isBackground: boolean
): Promise<CachedCbzPage | null> {
  if (docId !== activeDocId || pageIndex < 0 || pageIndex >= pages.length) {
    return null;
  }

  const cached = pageCache.get(pageIndex);
  if (cached) {
    cached.lastUsedSeq = ++cacheUseSeq;
    return cached;
  }

  const existingLoad = inFlightLoads.get(pageIndex);
  if (existingLoad) {
    if (!isBackground) {
      activeForegroundLoads += 1;
      try {
        return await existingLoad;
      } finally {
        if (docId === activeDocId) {
          activeForegroundLoads = Math.max(0, activeForegroundLoads - 1);
        }
      }
    }
    return existingLoad;
  }

  const pageMeta = pages[pageIndex];
  let loadPromise: Promise<CachedCbzPage | null> | null = null;
  loadPromise = (async (): Promise<CachedCbzPage | null> => {
    if (!isBackground) {
      activeForegroundLoads += 1;
    }
    try {
      if (docId !== activeDocId) return null;
      if (isBackground && !getCbzWindowSets(currentPageIndex).keepSet.has(pageIndex)) {
        return null;
      }

      const buffer = await invoke<ArrayBuffer>("cbz_read_page", {
        docId,
        pageIndex,
      });

      if (docId !== activeDocId) return null;
      if (buffer.byteLength === 0) {
        if (!isBackground) {
          throw new Error(`Comic page ${pageIndex + 1} (${pageMeta.filename}) is empty or unreadable.`);
        }
        return null;
      }
      if (!getCbzWindowSets(currentPageIndex).keepSet.has(pageIndex)) {
        return null;
      }

      const blob = new Blob([buffer], { type: guessImageMimeType(pageMeta.filename) });
      const objectUrl = URL.createObjectURL(blob);

      let decoded: { width: number; height: number; decodedImg: HTMLImageElement };
      try {
        decoded = await decodeImageEntry(objectUrl, pageMeta.filename);
      } catch (err) {
        URL.revokeObjectURL(objectUrl);
        throw err;
      }

      if (docId !== activeDocId) {
        decoded.decodedImg.src = "";
        URL.revokeObjectURL(objectUrl);
        return null;
      }

      const prevLandscape = isLandscapePage(pageMeta.width, pageMeta.height);
      pageMeta.width = decoded.width;
      pageMeta.height = decoded.height;
      if (isLandscapePage(decoded.width, decoded.height) !== prevLandscape) {
        rebuildCbzSpreadLayout();
        updateControls();
      }

      if (!getCbzWindowSets(currentPageIndex).keepSet.has(pageIndex)) {
        decoded.decodedImg.src = "";
        URL.revokeObjectURL(objectUrl);
        return null;
      }

      const entry: CachedCbzPage = {
        pageIndex,
        objectUrl,
        decodedImg: decoded.decodedImg,
        bytesLength: buffer.byteLength,
        width: decoded.width,
        height: decoded.height,
        lastUsedSeq: ++cacheUseSeq,
      };

      const old = pageCache.get(pageIndex);
      if (old && old.objectUrl !== objectUrl) {
        releaseCbzDecodedImage(old);
        safeRevokeObjectUrl(old.objectUrl);
      }
      pageCache.set(pageIndex, entry);
      pruneCacheAround(currentPageIndex);
      if (isBackground && cbzGlActive) {
        scheduleCbzNeighborGlPrewarm(docId, currentPageIndex);
      }
      return entry;
    } finally {
      if (!isBackground && docId === activeDocId) {
        activeForegroundLoads = Math.max(0, activeForegroundLoads - 1);
      }
      if (loadPromise && inFlightLoads.get(pageIndex) === loadPromise) {
        inFlightLoads.delete(pageIndex);
      }
    }
  })();

  inFlightLoads.set(pageIndex, loadPromise);
  return loadPromise;
}

function displaySpreadEntries(
  entries: CachedCbzPage[],
  options?: { skipGlRender?: boolean }
): void {
  if (!imageEl || entries.length === 0) return;

  const ordered = orderSpreadPagesForDisplay(entries, readingDirection);
  const previousUrls = Array.from(displayedObjectUrls);
  displayedObjectUrls.clear();
  displayedEntries = ordered;

  const left = ordered[0];
  left.lastUsedSeq = ++cacheUseSeq;
  displayedObjectUrls.add(left.objectUrl);
  pendingRevokeUrls.delete(left.objectUrl);

  const right = ordered[1];
  if (right) {
    right.lastUsedSeq = ++cacheUseSeq;
    displayedObjectUrls.add(right.objectUrl);
    pendingRevokeUrls.delete(right.objectUrl);
  }

  clearPageError();

  if (cbzGlActive) {
    imageEl.removeAttribute("src");
    imageEl.alt = "";
    if (imageRightEl) {
      imageRightEl.removeAttribute("src");
      imageRightEl.alt = "";
      imageRightEl.hidden = !right;
    }
  } else {
    if (imageEl.getAttribute("src") !== left.objectUrl) {
      imageEl.src = left.objectUrl;
    }
    imageEl.alt = `Comic page ${left.pageIndex + 1} of ${pages.length}`;

    if (imageRightEl) {
      if (right) {
        if (imageRightEl.getAttribute("src") !== right.objectUrl) {
          imageRightEl.src = right.objectUrl;
        }
        imageRightEl.alt = `Comic page ${right.pageIndex + 1} of ${pages.length}`;
        imageRightEl.hidden = false;
      } else {
        imageRightEl.removeAttribute("src");
        imageRightEl.alt = "";
        imageRightEl.hidden = true;
      }
    }
  }

  for (const prevUrl of previousUrls) {
    if (!displayedObjectUrls.has(prevUrl)) {
      safeRevokeObjectUrl(prevUrl);
    }
  }

  cbzZoomCamera.cancel(true);
  if (viewportEl && (lastViewportWidth === 0 || lastViewportHeight === 0)) {
    lastViewportWidth = viewportEl.offsetWidth || viewportEl.clientWidth;
    lastViewportHeight = viewportEl.offsetHeight || viewportEl.clientHeight;
  }
  applyPageLayout({ skipGlRender: options?.skipGlRender });
  if (viewportEl) {
    viewportEl.scrollTop = 0;
    viewportEl.scrollLeft = 0;
    cbzScrollTracker.syncFromViewport();
    if (cbzGlActive && !options?.skipGlRender) {
      renderCbzGlFrame();
    }
  }
  if (cbzGlActive) {
    void ensureActiveCbzGlTextures(openedDocId);
  }

  // Defer revoking replaced URLs by one frame so WebView2 never flashes while swapping paints.
  window.requestAnimationFrame(() => {
    flushPendingRevokes();
  });
}

function scheduleNeighborPreload(docId: number, anchorIndex: number): void {
  const myPreloadSeq = ++cbzPreloadSeq;
  if (docId !== activeDocId || pages.length <= 1) return;

  scheduleCbzNeighborGlPrewarm(docId, anchorIndex);

  const targets = getCbzRunwayPages(anchorIndex, lastTurnDirection).filter(
    (item) => !pageCache.has(item.pageIndex) && !inFlightLoads.has(item.pageIndex)
  );
  if (targets.length === 0) return;

  let cursor = 0;
  const runWorker = async (): Promise<void> => {
    while (cursor < targets.length) {
      if (docId !== activeDocId || myPreloadSeq !== cbzPreloadSeq) return;
      const item = targets[cursor];
      cursor += 1;
      if (!item) return;
      if (!getCbzWindowSets(currentPageIndex).keepSet.has(item.pageIndex)) continue;
      if (pageCache.has(item.pageIndex) || inFlightLoads.has(item.pageIndex)) continue;
      try {
        await loadPageEntry(docId, item.pageIndex, true);
      } catch {
        // Ignore speculative preload errors; navigating to that page surfaces real errors.
      }
    }
  };

  const workerCount = Math.min(CBZ_PRELOAD_CONCURRENCY, targets.length);
  void Promise.all(Array.from({ length: workerCount }, () => runWorker())).then(() => {
    if (docId === activeDocId && myPreloadSeq === cbzPreloadSeq) {
      scheduleCbzNeighborGlPrewarm(docId, currentPageIndex);
      statusIndicator.scheduleMemoryRefresh(180);
    }
  });
}

async function fetchAndShowSpread(
  docId: number,
  anchorIndex: number,
  renderSeq: number,
  options?: { skipGlRender?: boolean }
): Promise<void> {
  try {
    const targetPages = getSpreadPagesInLayout(anchorIndex, cbzSpreadLayout);
    const loaded = await Promise.all(
      targetPages.map((pageIdx) => loadPageEntry(docId, pageIdx, false))
    );
    if (docId !== activeDocId || renderSeq !== pageRenderSeq) return;

    const resolvedAnchor = normalizeSpreadAnchorInLayout(anchorIndex, cbzSpreadLayout);
    const resolvedPages = getSpreadPagesInLayout(resolvedAnchor, cbzSpreadLayout);
    if (
      resolvedAnchor !== anchorIndex ||
      resolvedPages.length !== targetPages.length ||
      resolvedPages.some((p, idx) => p !== targetPages[idx])
    ) {
      currentPageIndex = resolvedAnchor;
      positionChangeCallback?.(currentPageIndex, getSeparateCoverPage(), readingDirection);
      await fetchAndShowSpread(docId, resolvedAnchor, renderSeq, options);
      return;
    }

    const entries: CachedCbzPage[] = [];
    for (let i = 0; i < targetPages.length; i += 1) {
      const entry = loaded[i];
      if (!entry) {
        throw new Error(`Could not load comic page ${targetPages[i] + 1}.`);
      }
      entries.push(entry);
    }

    if (cbzGlActive) {
      const ordered = orderSpreadPagesForDisplay(entries, readingDirection);
      const layout = computeSpreadLayoutForEntries(ordered);
      const tier = getCbzPreferredTier(ordered, layout);
      await ensureCbzSpreadGlTextures(docId, ordered, layout, tier);
      if (docId !== activeDocId || renderSeq !== pageRenderSeq) return;
    }

    displaySpreadEntries(entries, options);
    pruneCacheAround(resolvedAnchor);
    updateControls();
    statusIndicator.scheduleMemoryRefresh(180);
    scheduleNeighborPreload(docId, resolvedAnchor);
  } catch (err) {
    if (docId !== activeDocId || renderSeq !== pageRenderSeq) return;
    const message = err instanceof Error ? err.message : String(err);
    showPageError(message);
    updateControls();
  }
}

function presentAnchorSpread(
  docId: number,
  anchor: number,
  renderSeq: number,
  options?: { skipGlRender?: boolean }
): Promise<void> | null {
  pruneCacheAround(anchor);
  updateControls();

  const targetPages = getSpreadPagesInLayout(anchor, cbzSpreadLayout);
  const cachedEntries = targetPages.map((idx) => pageCache.get(idx));
  if (cachedEntries.every((entry): entry is CachedCbzPage => Boolean(entry))) {
    displaySpreadEntries(cachedEntries, options);
    statusIndicator.scheduleMemoryRefresh(180);
    scheduleNeighborPreload(docId, anchor);
    return null;
  }

  const label =
    targetPages.length > 1
      ? `Loading pages ${targetPages[0] + 1}–${targetPages[1] + 1}…`
      : `Loading page ${targetPages[0] + 1}…`;
  statusIndicator.set("loading", label);
  return fetchAndShowSpread(docId, anchor, renderSeq, options);
}

function releaseCbzTurnResources(): void {
  cbzInteractiveCommitPending = false;
  if (cbzTurnCleanup) {
    const cleanup = cbzTurnCleanup;
    cbzTurnCleanup = null;
    cleanup();
  }
  if (pinnedGlImageKeys.size > 0) {
    pinnedGlImageKeys.clear();
    cbzGlTextureCache.evictToBudget(0, getCbzGlEvictionPolicy());
  }
  if (animatingObjectUrls.size > 0) {
    animatingObjectUrls.clear();
    flushPendingRevokes();
  }
}

function cancelCbzTurnAnimation(mode: "cancel" | "cut" = "cancel"): void {
  pendingCbzTurnCut = true;
  const interactiveAbort = cbzInteractiveAbort;
  cbzInteractiveAbort = null;
  if (cbzTurnAnimator.isActive()) {
    if (mode === "cut") {
      cbzTurnAnimator.cut();
    } else {
      cbzTurnAnimator.cancel();
    }
  } else if (interactiveAbort) {
    interactiveAbort();
  }
  releaseCbzTurnResources();
}

function settleActiveCbzDragIfCommitting(): void {
  if (cbzInteractiveCommitPending) {
    cancelCbzTurnAnimation("cut");
  } else if (cbzInteractiveAbort || cbzTurnAnimator.isActive()) {
    cancelCbzTurnAnimation("cancel");
  }
}

function isCbzInteractiveDragEnabled(): boolean {
  const plan = resolvePageTurnPlan({
    mode: getPageTurnAnimation(),
    reducedMotion: prefersReducedMotion(),
    inputKind: "discrete",
  });
  return (
    plan.animate &&
    isCbzActive() &&
    (!pageErrorEl || Boolean(pageErrorEl.hidden)) &&
    displayedEntries.length > 0 &&
    !isViewportScrollable()
  );
}

interface CbzOutgoingStageMeta {
  entries: CachedCbzPage[];
  className: string;
  gutterX: string;
  stageWidth: number;
  stageHeight: number;
  leftWidth: number;
  leftImgWidth: string;
  leftImgHeight: string;
  rightImgWidth: string;
  rightImgHeight: string;
  isSpread: boolean;
  pinnedUrls: string[];
  pinnedImageKeys: string[];
  glRow: ImageGlRowDraw | null;
}

function resolveCbzBookCoverCurl(
  fromRow: ImageGlRowDraw,
  toRow: ImageGlRowDraw,
  visualDirection: 1 | -1
): BookCoverCurlSpec | null {
  const spreadRow =
    fromRow.slots.length === 2
      ? fromRow
      : toRow.slots.length === 2
        ? toRow
        : null;
  return buildBookCoverCurlSpec(
    fromRow.slots,
    toRow.slots,
    visualDirection,
    spreadRow ? spreadRow.hasGutter : false,
    spreadRow ? spreadRow.gutterHalfWidthCss : 0
  );
}

function isCbzVirtualTwoPageWideCurl(
  fromRow: ImageGlRowDraw,
  toRow: ImageGlRowDraw
): boolean {
  if (fromRow.slots.length === 2 && toRow.slots.length === 1) {
    return isWideSingleSpreadComparedTo(
      toRow.slots[0],
      Math.max(fromRow.slots[0].width, fromRow.slots[1].width)
    );
  }
  if (fromRow.slots.length === 1 && toRow.slots.length === 2) {
    return isWideSingleSpreadComparedTo(
      fromRow.slots[0],
      Math.max(toRow.slots[0].width, toRow.slots[1].width)
    );
  }
  return false;
}

function splitCbzRowHalfSlots(slot: ImageGlSlotDraw): [ImageGlSlotDraw, ImageGlSlotDraw] {
  const halfW = Math.max(1, slot.width * 0.5);
  return [
    { ...slot, width: halfW },
    { ...slot, x: slot.x + halfW, width: Math.max(1, slot.width - halfW) },
  ];
}

function canUseGlCurlForRows(
  fromRow: ImageGlRowDraw,
  toRow: ImageGlRowDraw,
  turnDirection: TurnDirection,
  visualDirection: 1 | -1
): boolean {
  if (fromRow.slots.length === 2 && toRow.slots.length === 2) {
    return fromRow.slots.every((s) => s.texture !== null) && toRow.slots.every((s) => s.texture !== null);
  }
  if (
    resolveCbzBookCoverCurl(fromRow, toRow, visualDirection) ||
    isCbzVirtualTwoPageWideCurl(fromRow, toRow)
  ) {
    return fromRow.slots.every((s) => s.texture !== null) && toRow.slots.every((s) => s.texture !== null);
  }
  const peelRow = turnDirection < 0 ? toRow : fromRow;
  return peelRow.slots.length === 1 && peelRow.slots[0].texture !== null;
}

function captureCbzOutgoingMeta(_captureGl: boolean): CbzOutgoingStageMeta | null {
  if (!stageEl || !stageEl.parentElement || !imageEl || displayedEntries.length === 0) {
    return null;
  }
  if (pageErrorEl && !pageErrorEl.hidden) {
    return null;
  }
  const stageW = stageEl.offsetWidth;
  const stageH = stageEl.offsetHeight;
  if (stageW <= 0 || stageH <= 0) return null;

  const entries = [...displayedEntries];
  const pinnedUrls = entries.map((e) => e.objectUrl);
  for (const url of pinnedUrls) {
    animatingObjectUrls.add(url);
  }
  const pinnedImageKeys = entries.map((e) => cbzPageImageKey(e.pageIndex));
  if (cbzGlActive) {
    for (const key of pinnedImageKeys) {
      pinnedGlImageKeys.add(key);
    }
  }

  return {
    entries,
    className: stageEl.className,
    gutterX: stageEl.style.getPropertyValue("--gutter-x"),
    stageWidth: stageW,
    stageHeight: stageH,
    leftWidth: imageEl.offsetWidth || Math.round(stageW * 0.5),
    leftImgWidth: imageEl.style.width || `${stageW}px`,
    leftImgHeight: imageEl.style.height || `${stageH}px`,
    rightImgWidth:
      imageRightEl?.style.width || `${Math.max(1, stageW - (imageEl.offsetWidth || 0))}px`,
    rightImgHeight: imageRightEl?.style.height || `${stageH}px`,
    isSpread: entries.length === 2 && Boolean(imageRightEl && !imageRightEl.hidden),
    pinnedUrls,
    pinnedImageKeys,
    glRow: cbzGlActive ? (buildCurrentCbzGlRow()?.row ?? null) : null,
  };
}

function mountCbzStageClone(
  entries: readonly CachedCbzPage[],
  options: {
    className: string;
    gutterX: string;
    stageWidth: number;
    stageHeight: number;
    leftImgWidth: string;
    leftImgHeight: string;
    rightImgWidth: string;
    rightImgHeight: string;
    isSpread: boolean;
  }
): {
  stageEl: HTMLDivElement;
  outLeftEl: HTMLImageElement;
  outRightEl: HTMLImageElement | null;
  cleanup: () => void;
} | null {
  if (!stageEl || !stageEl.parentElement || entries.length === 0) return null;
  const wrapEl = stageEl.parentElement;

  const cloneStage = document.createElement("div");
  cloneStage.className = `${options.className} page-turn-outgoing`;
  cloneStage.style.width = `${options.stageWidth}px`;
  cloneStage.style.height = `${options.stageHeight}px`;
  if (options.gutterX) {
    cloneStage.style.setProperty("--gutter-x", options.gutterX);
  }

  const cloneLeft = document.createElement("img");
  cloneLeft.className = "cbz-image";
  cloneLeft.alt = "";
  cloneLeft.draggable = false;
  cloneLeft.src = entries[0].objectUrl;
  cloneLeft.style.width = options.leftImgWidth;
  cloneLeft.style.height = options.leftImgHeight;
  cloneStage.appendChild(cloneLeft);

  let cloneRight: HTMLImageElement | null = null;
  if (options.isSpread && entries[1]) {
    cloneRight = document.createElement("img");
    cloneRight.className = "cbz-image cbz-image-right";
    cloneRight.alt = "";
    cloneRight.draggable = false;
    cloneRight.src = entries[1].objectUrl;
    cloneRight.style.width = options.rightImgWidth;
    cloneRight.style.height = options.rightImgHeight;
    cloneStage.appendChild(cloneRight);
  }

  wrapEl.classList.add("is-page-turning");
  wrapEl.appendChild(cloneStage);
  alignOutgoingDomStageToIncoming(wrapEl, cloneStage, stageEl, options.stageWidth, options.stageHeight);

  return {
    stageEl: cloneStage,
    outLeftEl: cloneLeft,
    outRightEl: cloneRight,
    cleanup: () => {
      cloneLeft.removeAttribute("src");
      cloneRight?.removeAttribute("src");
      cloneStage.remove();
      wrapEl.classList.remove("is-page-turning");
    },
  };
}

function mountCbzOutgoingClone(meta: CbzOutgoingStageMeta) {
  return mountCbzStageClone(meta.entries, {
    className: meta.className,
    gutterX: meta.gutterX,
    stageWidth: meta.stageWidth,
    stageHeight: meta.stageHeight,
    leftImgWidth: meta.leftImgWidth,
    leftImgHeight: meta.leftImgHeight,
    rightImgWidth: meta.rightImgWidth,
    rightImgHeight: meta.rightImgHeight,
    isSpread: meta.isSpread,
  });
}

function mountCbzPreviewClone(orderedEntries: readonly CachedCbzPage[]) {
  const layout = computeSpreadLayoutForEntries(orderedEntries);
  const isSpread = orderedEntries.length === 2 && layout.rightWidth > 0;
  const hasGutter = isSpread && getBookGutterEnabled();
  const className = [
    "cbz-page-stage",
    isSpread ? "is-spread" : "",
    hasGutter ? "has-gutter" : "",
  ]
    .filter(Boolean)
    .join(" ");
  return mountCbzStageClone(orderedEntries, {
    className,
    gutterX: isSpread ? `${layout.leftWidth}px` : "",
    stageWidth: layout.stageWidth,
    stageHeight: layout.stageHeight,
    leftImgWidth: `${layout.leftWidth}px`,
    leftImgHeight: `${layout.height}px`,
    rightImgWidth: `${layout.rightWidth}px`,
    rightImgHeight: `${layout.height}px`,
    isSpread,
  });
}

function commitCbzInteractiveTarget(
  docId: number,
  anchor: number,
  logicalTargetEntries: CachedCbzPage[],
  direction: TurnDirection
): void {
  if (!isCbzActive() || docId !== openedDocId || docId !== activeDocId) return;
  lastTurnDirection = direction;
  currentPageIndex = anchor;
  positionChangeCallback?.(currentPageIndex, getSeparateCoverPage(), readingDirection);
  // `displaySpreadEntries()` applies `orderSpreadPagesForDisplay(..., readingDirection)` once.
  displaySpreadEntries(logicalTargetEntries);
  pruneCacheAround(anchor);
  updateControls();
  statusIndicator.scheduleMemoryRefresh(180);
  scheduleNeighborPreload(docId, anchor);
}

function startCbzInteractiveDrag(info: InteractiveDragStartInfo): InteractiveDragTurnSession | null {
  settleActiveCbzDragIfCommitting();
  if (!isCbzInteractiveDragEnabled() || !stageEl || !viewportEl) return null;

  const docId = openedDocId;
  const plan = resolvePageTurnPlan({
    mode: getPageTurnAnimation(),
    reducedMotion: prefersReducedMotion(),
    inputKind: "discrete",
  });
  if (!plan.animate) return null;

  const nextAnchor = stepSpreadAnchorInLayout(currentPageIndex, cbzSpreadLayout, info.turnDirection);
  if (nextAnchor === currentPageIndex) return null;

  const targetPageIndices = getSpreadPagesInLayout(nextAnchor, cbzSpreadLayout);
  const logicalTargets = targetPageIndices
    .map((idx) => pageCache.get(idx))
    .filter((entry): entry is CachedCbzPage => Boolean(entry && entry.decodedImg.naturalWidth > 0));
  if (logicalTargets.length !== targetPageIndices.length) {
    // Neighbor spread isn't warm yet: trigger preload immediately so release fallback is fast.
    for (const idx of targetPageIndices) {
      if (!pageCache.has(idx) && !inFlightLoads.has(idx)) {
        void loadPageEntry(docId, idx, true);
      }
    }
    return null;
  }

  cbzTurnQueue.reset();
  cbzZoomCamera.settle();
  pendingCbzTurnCut = false;

  const orderedTargets = orderSpreadPagesForDisplay(logicalTargets, readingDirection);
  const pinnedUrls = [
    ...displayedEntries.map((e) => e.objectUrl),
    ...orderedTargets.map((e) => e.objectUrl),
  ];
  for (const url of pinnedUrls) {
    animatingObjectUrls.add(url);
  }
  const pinnedKeys = [
    ...displayedEntries.map((e) => cbzPageImageKey(e.pageIndex)),
    ...orderedTargets.map((e) => cbzPageImageKey(e.pageIndex)),
  ];
  if (cbzGlActive) {
    for (const key of pinnedKeys) {
      pinnedGlImageKeys.add(key);
    }
  }
  const releasePinned = (): void => {
    for (const url of pinnedUrls) {
      animatingObjectUrls.delete(url);
    }
    if (pinnedKeys.length > 0) {
      for (const key of pinnedKeys) {
        pinnedGlImageKeys.delete(key);
      }
      cbzGlTextureCache.evictToBudget(0, getCbzGlEvictionPolicy());
    }
    flushPendingRevokes();
  };

  let effectiveMode: "slide" | "curl" = plan.effectiveMode === "curl" ? "curl" : "slide";
  const vpRect = viewportEl.getBoundingClientRect();
  const vpTop = vpRect.top + viewportEl.clientTop;
  let glOutRow: ImageGlRowDraw | null = null;
  let glInRow: ImageGlRowDraw | null = null;
  let glActive = false;

  if (cbzGlActive) {
    const outBuilt = buildCurrentCbzGlRow();
    const metrics = outBuilt?.metrics ?? getCbzViewportMetrics();
    if (outBuilt && metrics) {
      const inLayout = computeSpreadLayoutForEntries(orderedTargets);
      const vpOuterW = viewportEl.offsetWidth || viewportEl.clientWidth;
      const vpOuterH = viewportEl.offsetHeight || viewportEl.clientHeight;
      const inAxes = computeViewportFitAxes(
        vpOuterW,
        vpOuterH,
        inLayout.stageWidth,
        inLayout.stageHeight,
        getScrollbarThickness(),
        fitPage
      );
      const inOrigin = computeGlStageOrigin({
        clientWidth: metrics.clientW,
        clientHeight: metrics.clientH,
        scrollLeft: 0,
        scrollTop: 0,
        stageWidth: inLayout.stageWidth,
        stageHeight: inLayout.stageHeight,
        viewportPadding: VIEWPORT_PADDING_PX,
        fitsEntirely: inAxes.fitsEntirely,
        hasHScroll: inAxes.hasHScroll,
        hasVScroll: inAxes.hasVScroll,
      });
      const inPreferredTier = getCbzPreferredTier(orderedTargets, inLayout);
      const candidateInRow = buildCbzGlRow(
        orderedTargets,
        inLayout,
        inOrigin.x,
        inOrigin.y,
        inLayout.stageWidth,
        inLayout.stageHeight,
        inPreferredTier,
        true
      );
      if (
        outBuilt.row.slots.every((s) => s.texture !== null) &&
        candidateInRow.slots.every((s) => s.texture !== null)
      ) {
        glOutRow = outBuilt.row;
        glInRow = candidateInRow;
        glActive = true;
        if (
          effectiveMode === "curl" &&
          !canUseGlCurlForRows(glOutRow, glInRow, info.turnDirection, info.visualDirection)
        ) {
          effectiveMode = "slide";
        }
      }
    }
  }

  let dragPreviewClone: ReturnType<typeof mountCbzPreviewClone> | null = null;
  let slideTravelPx = Math.max(viewportEl.clientWidth || 800, stageEl.offsetWidth || 400) + 24;

  let curlFrontCss = {
    x: 0,
    y: 0,
    w: Math.max(160, stageEl.offsetWidth || 400),
    h: Math.max(160, stageEl.offsetHeight || 400),
  };
  let curlMeshGeom: {
    frontX: number;
    frontY: number;
    frontW: number;
    frontH: number;
    backX: number;
    backY: number;
    backW: number;
    backH: number;
    spineX: number;
  } | null = null;
  let glTwoPageCurl = false;
  let bookCoverCurl: BookCoverCurlSpec | null = null;
  let maskedSingleCurl: MaskedSingleCurlSpec | null = null;
  let twoPageSpreadCurl: TwoPageSpreadCurlSpec | null = null;

  if (glActive && glOutRow && glInRow) {
    if (effectiveMode === "curl") {
      bookCoverCurl = resolveCbzBookCoverCurl(glOutRow, glInRow, info.visualDirection);
      const virtualWideTwoPage =
        !bookCoverCurl && isCbzVirtualTwoPageWideCurl(glOutRow, glInRow);
      glTwoPageCurl =
        (glOutRow.slots.length === 2 && glInRow.slots.length === 2) ||
        Boolean(bookCoverCurl) ||
        virtualWideTwoPage;
      maskedSingleCurl =
        !glTwoPageCurl && glOutRow.slots.length === 1 && glInRow.slots.length === 1
          ? buildMaskedSingleCurlSpec(
              glOutRow.slots[0],
              glInRow.slots[0],
              info.visualDirection,
              info.turnDirection
            )
          : null;
      if (bookCoverCurl) {
        const geom0 = computeBookCoverCurlFrame(bookCoverCurl, 0);
        curlFrontCss = {
          x: geom0.frontRect[0],
          y: geom0.frontRect[1],
          w: Math.max(160, geom0.frontRect[2]),
          h: Math.max(160, geom0.frontRect[3]),
        };
        curlMeshGeom = {
          frontX: geom0.frontRect[0],
          frontY: geom0.frontRect[1],
          frontW: geom0.frontRect[2],
          frontH: geom0.frontRect[3],
          backX: geom0.backRect[0],
          backY: geom0.backRect[1],
          backW: geom0.backRect[2],
          backH: geom0.backRect[3],
          spineX: geom0.spineX,
        };
      } else if (maskedSingleCurl) {
        const mg0 = computeMaskedSingleCurlFrame(maskedSingleCurl, 0);
        curlFrontCss = {
          x: mg0.peelRect[0],
          y: mg0.peelRect[1],
          w: Math.max(160, mg0.peelRect[2]),
          h: Math.max(160, mg0.peelRect[3]),
        };
        curlMeshGeom = {
          frontX: mg0.peelRect[0],
          frontY: mg0.peelRect[1],
          frontW: mg0.peelRect[2],
          frontH: mg0.peelRect[3],
          backX: mg0.peelRect[0],
          backY: mg0.peelRect[1],
          backW: mg0.peelRect[2],
          backH: mg0.peelRect[3],
          spineX: info.visualDirection === 1 ? mg0.peelRect[0] : mg0.peelRect[0] + mg0.peelRect[2],
        };
      } else {
        const turningRightToLeft = info.visualDirection === 1;
        const effOutSlots =
          virtualWideTwoPage && glOutRow.slots.length === 1
            ? splitCbzRowHalfSlots(glOutRow.slots[0])
            : glOutRow.slots;
        const effInSlots =
          virtualWideTwoPage && glInRow.slots.length === 1
            ? splitCbzRowHalfSlots(glInRow.slots[0])
            : glInRow.slots;
        if (glTwoPageCurl && effOutSlots.length === 2 && effInSlots.length === 2) {
          twoPageSpreadCurl = {
            fromLeft: {
              x: effOutSlots[0].x,
              y: effOutSlots[0].y,
              width: effOutSlots[0].width,
              height: effOutSlots[0].height,
              radii: [...effOutSlots[0].radii],
            },
            fromRight: {
              x: effOutSlots[1].x,
              y: effOutSlots[1].y,
              width: effOutSlots[1].width,
              height: effOutSlots[1].height,
              radii: [...effOutSlots[1].radii],
            },
            toLeft: {
              x: effInSlots[0].x,
              y: effInSlots[0].y,
              width: effInSlots[0].width,
              height: effInSlots[0].height,
              radii: [...effInSlots[0].radii],
            },
            toRight: {
              x: effInSlots[1].x,
              y: effInSlots[1].y,
              width: effInSlots[1].width,
              height: effInSlots[1].height,
              radii: [...effInSlots[1].radii],
            },
            visualDirection: info.visualDirection,
          };
        }
        const frontSlot = glTwoPageCurl
          ? turningRightToLeft
            ? effOutSlots[1]
            : effOutSlots[0]
          : info.turnDirection < 0
            ? effInSlots[0]
            : effOutSlots[0];
        const backSlot = glTwoPageCurl
          ? turningRightToLeft
            ? effInSlots[0]
            : effInSlots[1]
          : frontSlot;
        curlFrontCss = {
          x: frontSlot.x,
          y: frontSlot.y,
          w: Math.max(160, frontSlot.width),
          h: Math.max(160, frontSlot.height),
        };
        curlMeshGeom = {
          frontX: frontSlot.x,
          frontY: frontSlot.y,
          frontW: frontSlot.width,
          frontH: frontSlot.height,
          backX: backSlot.x,
          backY: backSlot.y,
          backW: backSlot.width,
          backH: backSlot.height,
          spineX: info.visualDirection === 1 ? frontSlot.x : frontSlot.x + frontSlot.width,
        };
      }
    } else {
      let minX = Number.POSITIVE_INFINITY;
      let maxX = Number.NEGATIVE_INFINITY;
      for (const row of [glOutRow, glInRow]) {
        for (const s of row.slots) {
          minX = Math.min(minX, s.x);
          maxX = Math.max(maxX, s.x + s.width);
        }
      }
      const spanW = Number.isFinite(minX) && Number.isFinite(maxX) ? maxX - minX : 400;
      slideTravelPx = Math.max(viewportEl.clientWidth || 800, spanW) + 24;
    }
  } else {
    dragPreviewClone = mountCbzPreviewClone(orderedTargets);
    if (!dragPreviewClone) {
      releasePinned();
      return null;
    }
    const maxW = Math.max(stageEl.offsetWidth || 0, dragPreviewClone.stageEl.offsetWidth || 0);
    slideTravelPx = Math.max(viewportEl.clientWidth || 800, maxW) + 24;
    stageEl.classList.add("page-turn-incoming");
  }

  const getPointerYFraction = (clientY: number): number | undefined => {
    if (!glActive || effectiveMode !== "curl") return undefined;
    return clamp((clientY - (vpTop + curlFrontCss.y)) / Math.max(1, curlFrontCss.h), 0, 1);
  };

  let currentProgress = 0;
  let currentYFrac = getPointerYFraction(info.startClientY);
  const grabYFrac = clamp(currentYFrac ?? 0.5, 0.04, 0.96);
  let currentTiltTan: number | undefined = glActive && effectiveMode === "curl" ? 0 : undefined;
  let currentConeStrength: number | undefined = glActive && effectiveMode === "curl" ? 0 : undefined;
  let tornDown = false;
  const paperBackColor: [number, number, number] =
    getResolvedTheme() === "dark" ? [0.85, 0.84, 0.82] : [0.95, 0.94, 0.92];

  const drawFrameAt = (
    progress: number,
    yFrac: number | undefined,
    tiltTan?: number,
    coneStrength?: number
  ): void => {
    if (tornDown) return;
    if (glActive && glOutRow && glInRow) {
      renderCbzGlTransitionFrame({
        mode: effectiveMode,
        visualDirection: info.visualDirection,
        turnDirection: info.turnDirection,
        easedProgress: progress,
        pointerYFraction: yFrac,
        tiltTan,
        coneStrength,
        fromRow: glOutRow,
        toRow: glInRow,
        isTwoPageCurl: glTwoPageCurl,
        bookCoverCurl: effectiveMode === "curl" ? (bookCoverCurl ?? undefined) : undefined,
        paperBackColor,
      });
    } else if (dragPreviewClone && stageEl) {
      applyDomSlideFrame({
        outgoingEl: stageEl,
        incomingEl: dragPreviewClone.stageEl,
        travelPx: slideTravelPx,
        visualDirection: info.visualDirection,
        easedT: progress,
      });
    }
  };

  const cleanupVisuals = (rerenderRest = true): void => {
    if (tornDown) return;
    tornDown = true;
    if (cbzInteractiveAbort === abortDrag) {
      cbzInteractiveAbort = null;
    }
    cbzInteractiveCommitPending = false;
    if (stageEl) {
      stageEl.style.visibility = "";
      stageEl.classList.remove("page-turn-incoming");
      clearDomTurnElementStyles(stageEl);
    }
    dragPreviewClone?.cleanup();
    dragPreviewClone = null;
    releasePinned();
    if (glActive && rerenderRest && cbzGlActive && isCbzActive()) {
      renderCbzGlFrame();
    }
  };

  const abortDrag = (): void => {
    cleanupVisuals(true);
  };

  cbzInteractiveAbort = abortDrag;
  drawFrameAt(0, currentYFrac, currentTiltTan, currentConeStrength);

  return {
    update: (ev) => {
      if (tornDown || docId !== openedDocId || docId !== activeDocId) return;
      currentYFrac = getPointerYFraction(ev.clientY);
      if (glActive && effectiveMode === "curl" && curlMeshGeom) {
        const solved = solvePaperCurlDragTarget({
          dx: ev.dx,
          dy: ev.dy,
          pointerYFraction: grabYFrac,
          grabYFraction: grabYFrac,
          visualDirection: info.visualDirection,
          turnDirection: info.turnDirection,
          isTwoPage: glTwoPageCurl,
          bookCoverCurl: bookCoverCurl ?? undefined,
          maskedSingleCurl: maskedSingleCurl ?? undefined,
          twoPageSpreadCurl: twoPageSpreadCurl ?? undefined,
          ...curlMeshGeom,
        });
        currentProgress = solved.meshProgress;
        currentTiltTan = solved.tiltTan;
        currentConeStrength = solved.coneStrength;
      } else {
        const mapped = computeInteractiveTurnProgress({
          dx: ev.dx,
          visualDirection: info.visualDirection,
          mode: "slide",
          spanPx: slideTravelPx,
        });
        currentProgress = mapped.progress;
      }
      drawFrameAt(currentProgress, currentYFrac, currentTiltTan, currentConeStrength);
    },

    end: (ev) => {
      if (tornDown || docId !== openedDocId || docId !== activeDocId) return;
      if (cbzInteractiveAbort === abortDrag) {
        cbzInteractiveAbort = null;
      }

      currentYFrac = getPointerYFraction(ev.clientY);
      let outcomeProgress = 0;
      let velocityProgressPerMs = 0;
      if (glActive && effectiveMode === "curl" && curlMeshGeom) {
        const solved = solvePaperCurlDragTarget({
          dx: ev.dx,
          dy: ev.dy,
          pointerYFraction: grabYFrac,
          grabYFraction: grabYFrac,
          visualDirection: info.visualDirection,
          turnDirection: info.turnDirection,
          isTwoPage: glTwoPageCurl,
          bookCoverCurl: bookCoverCurl ?? undefined,
          maskedSingleCurl: maskedSingleCurl ?? undefined,
          twoPageSpreadCurl: twoPageSpreadCurl ?? undefined,
          ...curlMeshGeom,
        });
        currentProgress = solved.meshProgress;
        currentTiltTan = solved.tiltTan;
        currentConeStrength = solved.coneStrength;
        outcomeProgress = solved.visualProgress;
        velocityProgressPerMs =
          (-info.visualDirection * ev.velocityPxMs) * solved.meshProgressPerForwardPx;
      } else {
        const mapped = computeInteractiveTurnProgress({
          dx: ev.dx,
          visualDirection: info.visualDirection,
          mode: "slide",
          spanPx: slideTravelPx,
        });
        currentProgress = mapped.progress;
        outcomeProgress = mapped.progress;
        velocityProgressPerMs =
          (-info.visualDirection * ev.velocityPxMs) / Math.max(1, mapped.effectiveSpanPx);
      }

      const willCommit = decideInteractiveTurnOutcome({
        progress: outcomeProgress,
        velocityPxMs: ev.velocityPxMs,
        visualDirection: info.visualDirection,
        cancelled: ev.cancelled,
      });
      const targetProgress: 0 | 1 = willCommit ? 1 : 0;
      const settle = computeInteractiveSettleParams({
        startProgress: currentProgress,
        targetProgress,
        velocityProgressPerMs,
        mode: effectiveMode,
      });

      const startYFrac = currentYFrac;
      const startTiltTan = currentTiltTan;
      const startConeStrength = currentConeStrength;
      cbzInteractiveCommitPending = willCommit;

      const finishSettle = (): void => {
        if (tornDown) return;
        cbzTurnCleanup = null;
        if (willCommit) {
          commitCbzInteractiveTarget(docId, nextAnchor, logicalTargets, info.turnDirection);
        }
        cleanupVisuals(!willCommit);
      };

      const cancelSettle = (): void => {
        if (tornDown) return;
        cbzTurnCleanup = null;
        cleanupVisuals(true);
      };

      cbzTurnCleanup = cancelSettle;

      if (settle.durationMs <= 0) {
        drawFrameAt(
          targetProgress,
          targetProgress === 1 || targetProgress === 0 ? 0.5 : startYFrac,
          glActive && effectiveMode === "curl" ? 0 : undefined,
          glActive && effectiveMode === "curl" ? 0 : undefined
        );
        finishSettle();
        return;
      }

      void cbzTurnAnimator.start({
        durationMs: settle.durationMs,
        onFrame: (rawU) => {
          if (tornDown) return;
          const p = sampleInteractiveSettle(settle, rawU);
          const uClamped = Math.min(1, rawU);
          const yFrac =
            typeof startYFrac === "number"
              ? startYFrac + (0.5 - startYFrac) * uClamped
              : undefined;
          const tiltTan =
            typeof startTiltTan === "number" ? startTiltTan * (1 - uClamped) : undefined;
          const coneStrength =
            typeof startConeStrength === "number"
              ? startConeStrength * (1 - uClamped)
              : undefined;
          drawFrameAt(p, yFrac, tiltTan, coneStrength);
        },
        onFinish: () => {
          finishSettle();
        },
        onCancel: () => {
          cancelSettle();
        },
      });
    },

    abort: () => {
      abortDrag();
    },
  };
}

async function performCbzSequentialTurn(
  direction: TurnDirection,
  context?: TurnStepContext
): Promise<boolean> {
  if (!isCbzActive()) return false;
  const next = stepSpreadAnchorInLayout(currentPageIndex, cbzSpreadLayout, direction);
  if (next === currentPageIndex) return false;

  const plan = resolvePageTurnPlan({
    mode: getPageTurnAnimation(),
    reducedMotion: prefersReducedMotion(),
    inputKind: context?.kind ?? "discrete",
  });
  cbzZoomCamera.settle();
  const outMeta = plan.animate ? captureCbzOutgoingMeta(plan.effectiveMode === "curl") : null;

  cbzGestures.reset();
  lastTurnDirection = direction;
  currentPageIndex = next;
  positionChangeCallback?.(currentPageIndex, getSeparateCoverPage(), readingDirection);
  const docId = openedDocId;
  const myRenderSeq = ++pageRenderSeq;
  pendingCbzTurnCut = false;

  const fetchPromise = presentAnchorSpread(docId, next, myRenderSeq, {
    skipGlRender: Boolean(outMeta && cbzGlActive),
  });
  if (fetchPromise) {
    // Keep next-spread extraction moving right away while the current step waits to finish.
    scheduleNeighborPreload(docId, next);
    await fetchPromise;
  }

  if (!outMeta) {
    return true;
  }

  if (
    pendingCbzTurnCut ||
    !isCbzActive() ||
    docId !== openedDocId ||
    docId !== activeDocId ||
    !stageEl ||
    (pageErrorEl && !pageErrorEl.hidden) ||
    displayedEntries.length === 0
  ) {
    for (const url of outMeta.pinnedUrls) {
      animatingObjectUrls.delete(url);
    }
    for (const key of outMeta.pinnedImageKeys) {
      pinnedGlImageKeys.delete(key);
    }
    cbzGlTextureCache.evictToBudget(0, getCbzGlEvictionPolicy());
    flushPendingRevokes();
    if (cbzGlActive && isCbzActive()) {
      renderCbzGlFrame();
    }
    return true;
  }

  let effectiveMode: "slide" | "curl" = plan.effectiveMode === "curl" ? "curl" : "slide";
  const visualDirection = resolveVisualTurnDirection(direction, readingDirection);
  const durationMs = context?.isBurst ? Math.min(plan.durationMs, 140) : plan.durationMs;

  if (cbzGlActive && outMeta.glRow) {
    const inBuilt = buildCurrentCbzGlRow();
    const inRow = inBuilt?.row ?? null;
    if (
      inRow &&
      outMeta.glRow.slots.every((s) => s.texture !== null) &&
      inRow.slots.every((s) => s.texture !== null)
    ) {
      for (const entry of displayedEntries) {
        pinnedGlImageKeys.add(cbzPageImageKey(entry.pageIndex));
      }
      if (effectiveMode === "curl" && !canUseGlCurlForRows(outMeta.glRow, inRow, direction, visualDirection)) {
        effectiveMode = "slide";
      }
      const bookCoverCurl =
        effectiveMode === "curl"
          ? resolveCbzBookCoverCurl(outMeta.glRow, inRow, visualDirection)
          : null;
      const isTwoPageCurl =
        effectiveMode === "curl" &&
        ((outMeta.glRow.slots.length === 2 && inRow.slots.length === 2) ||
          Boolean(bookCoverCurl) ||
          isCbzVirtualTwoPageWideCurl(outMeta.glRow, inRow));
      const paperBackColor: [number, number, number] =
        getResolvedTheme() === "dark" ? [0.85, 0.84, 0.82] : [0.95, 0.94, 0.92];

      cbzTurnCleanup = () => {
        if (cbzGlActive && isCbzActive()) {
          renderCbzGlFrame();
        }
      };

      await cbzTurnAnimator.start({
        durationMs,
        onFrame: (rawT) => {
          const easedT = easePageTurn(effectiveMode, rawT);
          renderCbzGlTransitionFrame({
            mode: effectiveMode,
            visualDirection,
            turnDirection: direction,
            easedProgress: easedT,
            fromRow: outMeta.glRow!,
            toRow: inRow,
            isTwoPageCurl,
            bookCoverCurl: bookCoverCurl ?? undefined,
            paperBackColor,
          });
        },
        onFinish: () => {
          releaseCbzTurnResources();
        },
        onCancel: () => {
          releaseCbzTurnResources();
        },
      });
      return true;
    }
  }

  const clone = mountCbzOutgoingClone(outMeta);
  if (!clone) {
    for (const url of outMeta.pinnedUrls) {
      animatingObjectUrls.delete(url);
    }
    flushPendingRevokes();
    return true;
  }

  const incomingIsSpread = displayedEntries.length === 2 && Boolean(imageRightEl && !imageRightEl.hidden);
  const twoPageCurl = effectiveMode === "curl" && outMeta.isSpread && incomingIsSpread;
  const incomingW = stageEl.offsetWidth || outMeta.stageWidth;
  const incomingH = stageEl.offsetHeight || outMeta.stageHeight;
  let bookCoverMode: "open" | "close" | null = null;
  if (effectiveMode === "curl" && !twoPageCurl) {
    if (!outMeta.isSpread && incomingIsSpread) {
      const inLeftW = imageEl?.offsetWidth || Math.round(incomingW * 0.5);
      const inRightW = imageRightEl?.offsetWidth || Math.max(1, incomingW - inLeftW);
      if (
        isBookCoverSoloEligible(
          { width: outMeta.stageWidth, height: outMeta.stageHeight },
          { width: inLeftW, height: incomingH },
          { width: inRightW, height: incomingH }
        )
      ) {
        bookCoverMode = "open";
      }
    } else if (outMeta.isSpread && !incomingIsSpread) {
      const outRightW = Math.max(1, outMeta.stageWidth - outMeta.leftWidth);
      if (
        isBookCoverSoloEligible(
          { width: incomingW, height: incomingH },
          { width: outMeta.leftWidth, height: outMeta.stageHeight },
          { width: outRightW, height: outMeta.stageHeight }
        )
      ) {
        bookCoverMode = "close";
      }
    }
  }
  const uncurlIncoming = effectiveMode === "curl" && !twoPageCurl && !bookCoverMode && direction < 0;
  const maxW = Math.max(outMeta.stageWidth, incomingW);
  const travelPx = Math.max(viewportEl?.clientWidth || 800, maxW) + 24;
  const overlays = effectiveMode === "curl" ? createDomCurlOverlays(stageEl) : null;
  const bookCoverSpreadSpineX =
    bookCoverMode === "open"
      ? (imageEl?.offsetWidth || Math.round(incomingW * 0.5))
      : outMeta.leftWidth;

  if (twoPageCurl || bookCoverMode) {
    clone.stageEl.style.overflow = "visible";
    clone.stageEl.style.boxShadow = "none";
    stageEl.style.overflow = "visible";
    stageEl.style.boxShadow = "none";
  }
  stageEl.classList.add("page-turn-incoming");

  cbzTurnCleanup = () => {
    overlays?.cleanup();
    clone.cleanup();
    if (stageEl) {
      stageEl.classList.remove("page-turn-incoming");
      stageEl.style.overflow = "";
      stageEl.style.boxShadow = "";
      clearDomTurnElementStyles(stageEl);
    }
    clearDomTurnElementStyles(imageEl);
    clearDomTurnElementStyles(imageRightEl);
  };

  await cbzTurnAnimator.start({
    durationMs,
    onFrame: (rawT) => {
      const easedT = easePageTurn(effectiveMode, rawT);
      if (effectiveMode === "curl" && overlays && stageEl) {
        if (twoPageCurl) {
          applyDomTwoPageCurlFrame({
            outgoingEl: clone.stageEl,
            incomingEl: stageEl,
            outLeft: clone.outLeftEl,
            outRight: clone.outRightEl,
            inLeft: imageEl,
            inRight: imageRightEl,
            shadowEl: overlays.shadowEl,
            sheenEl: overlays.sheenEl,
            visualDirection,
            easedT,
            spineX: outMeta.leftWidth,
            width: maxW,
          });
        } else if (bookCoverMode) {
          applyDomBookCoverCurlFrame({
            mode: bookCoverMode,
            outgoingEl: clone.stageEl,
            incomingEl: stageEl,
            outLeft: clone.outLeftEl,
            outRight: clone.outRightEl,
            inLeft: imageEl,
            inRight: imageRightEl,
            shadowEl: overlays.shadowEl,
            sheenEl: overlays.sheenEl,
            visualDirection,
            easedT,
            outWidth: outMeta.stageWidth,
            inWidth: incomingW,
            spreadSpineX: bookCoverSpreadSpineX,
          });
        } else {
          const topEl = uncurlIncoming ? stageEl : clone.stageEl;
          topEl.style.zIndex = "3";
          applyDomSingleCurlFrame({
            topEl,
            curlEdgeEl: overlays.curlEdgeEl,
            shadowEl: overlays.shadowEl,
            width: maxW,
            visualDirection,
            uncurlIncoming,
            easedT,
          });
        }
      } else {
        applyDomSlideFrame({
          outgoingEl: clone.stageEl,
          incomingEl: stageEl,
          travelPx,
          visualDirection,
          easedT,
        });
      }
    },
    onFinish: () => {
      releaseCbzTurnResources();
    },
    onCancel: () => {
      releaseCbzTurnResources();
    },
  });
  return true;
}

const cbzTurnQueue = createSequentialTurnQueue({
  performStep: performCbzSequentialTurn,
  maxDiscreteQueue: 2,
  onInputQueued: (ev) => {
    if (ev.reversed || ev.kind === "repeat" || ev.pendingCount >= 2) {
      pendingCbzTurnCut = true;
    }
    cbzTurnAnimator.handleQueuePressure(ev);
  },
});

function goToPage(targetIndex: number): Promise<void> {
  if (!isCbzActive()) return Promise.resolve();
  cancelCbzTurnAnimation("cancel");
  cbzTurnQueue.reset();
  cbzZoomCamera.settle();
  cbzGestures.reset();
  const anchor = normalizeSpreadAnchorInLayout(targetIndex, cbzSpreadLayout);
  if (anchor !== currentPageIndex) {
    lastTurnDirection = anchor > currentPageIndex ? 1 : -1;
  }

  currentPageIndex = anchor;
  positionChangeCallback?.(currentPageIndex, getSeparateCoverPage(), readingDirection);
  const docId = openedDocId;
  const myRenderSeq = ++pageRenderSeq;

  const fetchPromise = presentAnchorSpread(docId, anchor, myRenderSeq);
  return fetchPromise ?? Promise.resolve();
}

function toggleCbzReadingDirection(): void {
  if (!isCbzActive()) return;
  cancelCbzTurnAnimation("cancel");
  readingDirection = readingDirection === "rtl" ? "ltr" : "rtl";
  cbzTurnQueue.reset();
  cbzZoomCamera.settle();
  cbzGestures.reset();
  positionChangeCallback?.(currentPageIndex, getSeparateCoverPage(), readingDirection);
  const activePages = getSpreadPagesInLayout(currentPageIndex, cbzSpreadLayout);
  const cachedEntries = activePages.map((idx) => pageCache.get(idx));
  if (cachedEntries.every((entry): entry is CachedCbzPage => Boolean(entry))) {
    displaySpreadEntries(cachedEntries);
    syncCbzThumbnailLayout();
    updateControls();
    return;
  }
  syncCbzThumbnailLayout();
  goToPage(currentPageIndex);
}

function turnPage(delta: TurnDirection, kind: TurnInputKind = "discrete"): void {
  if (!isCbzActive()) return;
  settleActiveCbzDragIfCommitting();
  cbzTurnQueue.enqueue(delta, kind);
}

function reloadCurrentPage(): void {
  if (!isCbzActive()) return;
  cancelCbzTurnAnimation("cancel");
  cbzTurnQueue.reset();
  cbzPreloadSeq += 1;
  cbzZoomCamera.settle();
  const anchor = normalizeSpreadAnchorInLayout(currentPageIndex, cbzSpreadLayout);
  currentPageIndex = anchor;
  const targetPages = getSpreadPagesInLayout(anchor, cbzSpreadLayout);
  for (const target of targetPages) {
    const cached = pageCache.get(target);
    if (cached) {
      pageCache.delete(target);
      releaseCbzDecodedImage(cached);
      safeRevokeObjectUrl(cached.objectUrl);
    }
    cbzGlTextureCache.deleteImageKey(cbzPageImageKey(target));
    inFlightLoads.delete(target);
  }
  invalidateThumbnailPages(targetPages);
  const myRenderSeq = ++pageRenderSeq;
  const label =
    targetPages.length > 1
      ? `Reloading pages ${targetPages[0] + 1}–${targetPages[1] + 1}…`
      : `Reloading page ${targetPages[0] + 1}…`;
  statusIndicator.set("loading", label);
  void fetchAndShowSpread(openedDocId, anchor, myRenderSeq).then(() => {
    if (isCbzActive()) {
      statusIndicator.refreshMemory();
    }
  });
}

const cbzZoomCamera = createZoomCamera({
  getViewportEl: () => viewportEl,
  getStageEl: () => stageEl,
  isActive: () => isCbzActive() && (!pageErrorEl || Boolean(pageErrorEl.hidden)),
  viewportPadding: VIEWPORT_PADDING_PX,
  isExternalRender: () => cbzGlActive,
  onFrame: (metrics) => {
    renderCbzGlFrame(metrics);
  },
  onSettle: (settled) => {
    applyPageLayout();
    if (viewportEl && !settled.targetFitsEntirely) {
      const maxLeft = Math.max(0, viewportEl.scrollWidth - viewportEl.clientWidth);
      const maxTop = Math.max(0, viewportEl.scrollHeight - viewportEl.clientHeight);
      viewportEl.scrollLeft = clamp(settled.targetScrollLeft, 0, maxLeft);
      viewportEl.scrollTop = clamp(settled.targetScrollTop, 0, maxTop);
    }
    cbzScrollTracker.syncFromViewport();
    updateControls();
    if (cbzGlActive) {
      renderCbzGlFrame();
      scheduleCbzGlZoomPromote();
    }
  },
  onFallbackImmediate: () => {
    applyPageLayout();
    updateControls();
    if (cbzGlActive) {
      renderCbzGlFrame();
      scheduleCbzGlZoomPromote();
    }
  },
});

function setZoom(multiplier: number, anchorClient?: ZoomAnchorClient | null): void {
  if (!isCbzActive()) return;
  cancelCbzTurnAnimation("cancel");
  const clamped = clamp(multiplier, MIN_ZOOM, MAX_ZOOM);
  if (!fitPage && Math.abs(clamped - zoomMultiplier) < 0.001) return;

  if (fitPage || !lockedZoomBounds) {
    lockedZoomBounds = getAvailableBounds();
  }
  fitPage = false;
  zoomMultiplier = clamped;
  clearResizeApplyTimer();
  updateControls();
  const layout = computeSpreadLayout();
  cbzZoomCamera.startOrRetarget(layout.stageWidth, layout.stageHeight, fitPage, anchorClient);
}

function stepZoom(direction: 1 | -1, anchorClient?: ZoomAnchorClient | null): void {
  if (!isCbzActive()) return;
  const base = fitPage ? 1.0 : zoomMultiplier;
  const rawSteps = base / ZOOM_STEP;
  const nextStep =
    direction > 0 ? Math.floor(rawSteps + 0.001) + 1 : Math.ceil(rawSteps - 0.001) - 1;
  setZoom(nextStep * ZOOM_STEP, anchorClient);
}

function toggleFitPage(): void {
  if (!isCbzActive()) return;
  cancelCbzTurnAnimation("cancel");
  if (fitPage) {
    lockedZoomBounds = getAvailableBounds();
    fitPage = false;
  } else {
    fitPage = true;
    lockedZoomBounds = null;
  }
  clearResizeApplyTimer();
  updateControls();
  const layout = computeSpreadLayout();
  cbzZoomCamera.startOrRetarget(layout.stageWidth, layout.stageHeight, fitPage, null);
}

function handleKeyDown(event: KeyboardEvent): void {
  if (
    !isCbzActive() ||
    isSettingsOpen() ||
    isThumbnailOverviewOpen() ||
    isContextMenuOpen() ||
    isEditableTarget(event.target)
  ) {
    return;
  }

  if (event.ctrlKey || event.metaKey) {
    if (event.key.toLowerCase() === "g") {
      event.preventDefault();
      cbzPageJump?.open();
    } else if (event.key === "=" || event.key === "+") {
      event.preventDefault();
      stepZoom(1);
    } else if (event.key === "-") {
      event.preventDefault();
      stepZoom(-1);
    } else if (event.key === "0") {
      event.preventDefault();
      setZoom(1.0);
    }
    return;
  }

  if (
    cbzZoomCamera.isActive() &&
    (event.key === "ArrowLeft" ||
      event.key === "ArrowRight" ||
      event.key === "ArrowUp" ||
      event.key === "ArrowDown")
  ) {
    cbzZoomCamera.settle();
  }

  const inputKind: TurnInputKind = event.repeat ? "repeat" : "discrete";
  const canScrollX = Boolean(viewportEl && !fitPage && viewportEl.scrollWidth > viewportEl.clientWidth + 2);
  const canScrollY = Boolean(viewportEl && !fitPage && viewportEl.scrollHeight > viewportEl.clientHeight + 2);

  switch (event.key) {
    case "ArrowLeft":
      event.preventDefault();
      if (canScrollX && viewportEl) {
        viewportEl.scrollBy({ left: -KEY_PAN_STEP_PX, behavior: "auto" });
      } else {
        turnPage(resolveHorizontalTurnDirection("left", readingDirection), inputKind);
      }
      break;
    case "ArrowRight":
      event.preventDefault();
      if (canScrollX && viewportEl) {
        viewportEl.scrollBy({ left: KEY_PAN_STEP_PX, behavior: "auto" });
      } else {
        turnPage(resolveHorizontalTurnDirection("right", readingDirection), inputKind);
      }
      break;
    case "ArrowUp":
      event.preventDefault();
      if (canScrollY && viewportEl) {
        viewportEl.scrollBy({ top: -KEY_PAN_STEP_PX, behavior: "auto" });
      } else {
        turnPage(-1, inputKind);
      }
      break;
    case "ArrowDown":
      event.preventDefault();
      if (canScrollY && viewportEl) {
        viewportEl.scrollBy({ top: KEY_PAN_STEP_PX, behavior: "auto" });
      } else {
        turnPage(1, inputKind);
      }
      break;
    case "PageUp":
      event.preventDefault();
      turnPage(-1, inputKind);
      break;
    case "PageDown":
      event.preventDefault();
      turnPage(1, inputKind);
      break;
    case " ":
      if (event.target instanceof HTMLButtonElement) return;
      event.preventDefault();
      turnPage(event.shiftKey ? -1 : 1, inputKind);
      break;
    case "Home":
      event.preventDefault();
      goToPage(0);
      break;
    case "End":
      event.preventDefault();
      goToPage(pages.length - 1);
      break;
    case "r":
    case "R":
      event.preventDefault();
      reloadCurrentPage();
      break;
    case "d":
    case "D":
      if (!event.shiftKey && !event.altKey) {
        event.preventDefault();
        if (canToggleCbzSpread()) {
          cycleSpreadMode();
        }
      }
      break;
    case "g":
    case "G":
      event.preventDefault();
      if (isCurrentCbzSpreadPaired()) {
        toggleBookGutterEnabled();
      }
      break;
    case "f":
    case "F":
      event.preventDefault();
      toggleFitPage();
      break;
  }
}

function getCbzNavDirectionForKey(key: string, shiftKey: boolean): TurnDirection | null {
  switch (key) {
    case "ArrowLeft":
      return resolveHorizontalTurnDirection("left", readingDirection);
    case "ArrowRight":
      return resolveHorizontalTurnDirection("right", readingDirection);
    case "ArrowUp":
    case "PageUp":
      return -1;
    case "ArrowDown":
    case "PageDown":
      return 1;
    case " ":
      return shiftKey ? -1 : 1;
    default:
      return null;
  }
}

function handleKeyUp(event: KeyboardEvent): void {
  const navDir = getCbzNavDirectionForKey(event.key, event.shiftKey);
  if (navDir !== null) {
    cbzTurnQueue.cancelRepeat(navDir);
  }
}

function handleWheel(event: WheelEvent): void {
  if (!isCbzActive()) return;

  if (event.ctrlKey || event.metaKey) {
    event.preventDefault();
    const dy =
      event.deltaMode === 1
        ? event.deltaY * 40
        : event.deltaMode === 2
          ? event.deltaY * (viewportEl?.clientHeight || window.innerHeight)
          : event.deltaY;
    if (dy === 0) return;

    const anchor = { x: event.clientX, y: event.clientY };
    const isDiscrete = event.deltaMode !== 0 || Math.abs(dy) >= CTRL_WHEEL_MICRO_STEP_PX;
    if (isDiscrete) {
      ctrlWheelDelta = 0;
      if (ctrlWheelIdleTimer !== null) {
        window.clearTimeout(ctrlWheelIdleTimer);
        ctrlWheelIdleTimer = null;
      }
      stepZoom(dy < 0 ? 1 : -1, anchor);
      return;
    }

    if ((ctrlWheelDelta > 0 && dy < 0) || (ctrlWheelDelta < 0 && dy > 0)) {
      ctrlWheelDelta = 0;
    }
    ctrlWheelDelta += dy;
    if (ctrlWheelIdleTimer !== null) {
      window.clearTimeout(ctrlWheelIdleTimer);
    }
    ctrlWheelIdleTimer = window.setTimeout(() => {
      ctrlWheelIdleTimer = null;
      ctrlWheelDelta = 0;
    }, 160);

    while (Math.abs(ctrlWheelDelta) >= CTRL_WHEEL_MICRO_STEP_PX) {
      const stepDir: 1 | -1 = ctrlWheelDelta < 0 ? 1 : -1;
      ctrlWheelDelta -= (ctrlWheelDelta < 0 ? -1 : 1) * CTRL_WHEEL_MICRO_STEP_PX;
      stepZoom(stepDir, anchor);
    }
    return;
  }

  if (cbzZoomCamera.isActive()) {
    cbzZoomCamera.settle();
  }

  // Let zoomed-in comic pages scroll normally instead of turning pages on wheel.
  if (isViewportScrollable()) {
    wheelTurnDelta = 0;
    return;
  }

  const rawDelta = Math.abs(event.deltaY) >= Math.abs(event.deltaX) ? event.deltaY : event.deltaX;
  if (rawDelta === 0) return;

  const scale =
    event.deltaMode === 1
      ? 40
      : event.deltaMode === 2
        ? viewportEl?.clientHeight || window.innerHeight
        : 1;
  const pixelDelta = rawDelta * scale;

  event.preventDefault();
  if (wheelIdleTimer !== null) {
    window.clearTimeout(wheelIdleTimer);
  }
  wheelIdleTimer = window.setTimeout(() => {
    wheelIdleTimer = null;
    wheelTurnDelta = 0;
  }, 180);

  if ((wheelTurnDelta > 0 && pixelDelta < 0) || (wheelTurnDelta < 0 && pixelDelta > 0)) {
    wheelTurnDelta = 0;
  }

  wheelTurnDelta += pixelDelta;
  if (Math.abs(wheelTurnDelta) >= WHEEL_PIXELS_PER_PAGE) {
    const dir: TurnDirection = wheelTurnDelta > 0 ? 1 : -1;
    wheelTurnDelta = 0;
    turnPage(dir, "discrete");
  }
}

function isScrollbarClick(clientX: number, clientY: number): boolean {
  return isViewportScrollbarClick(viewportEl, clientX, clientY);
}

function cancelPanDrag(): void {
  if (!panDrag) {
    viewportEl?.classList.remove("is-panning");
    return;
  }
  const pointerId = panDrag.pointerId;
  panDrag = null;
  viewportEl?.classList.remove("is-panning");
  try {
    if (viewportEl?.hasPointerCapture(pointerId)) {
      viewportEl.releasePointerCapture(pointerId);
    }
  } catch {
    // Ignore release errors when pointer capture already ended.
  }
}

let cbzTouchPinchState: {
  startDistance: number;
  startScale: number;
  anchorRelX: number;
  anchorRelY: number;
} | null = null;

const cbzGestures = createReaderGestureController({
  getViewportEl: () => viewportEl,
  isActive: () => isCbzActive(),
  isZoomed: () => isViewportScrollable(),
  supportsZoom: () => true,
  supportsTextSelection: () => false,
  getReadingDirection: () => readingDirection,
  isScrollbarHit: (clientX, clientY) => isScrollbarClick(clientX, clientY),
  canStartInteractiveDrag: () => isCbzInteractiveDragEnabled(),
  onStartInteractiveDrag: (info) => startCbzInteractiveDrag(info),
  onTurnPage: (dir) => turnPage(dir, "discrete"),
  onDoubleTapZoom: (anchor) => {
    if (fitPage) {
      setZoom(DOUBLE_TAP_ZOOM_SCALE, anchor);
    } else {
      toggleFitPage();
    }
  },
  onPanStart: () => {
    cancelCbzTurnAnimation("cancel");
    cbzZoomCamera.settle();
    viewportEl?.classList.add("is-panning");
  },
  onPanEnd: () => {
    viewportEl?.classList.remove("is-panning");
  },
  onPinchStart: (center, distance) => {
    cancelCbzTurnAnimation("cancel");
    const metrics = cbzZoomCamera.getVisualMetrics();
    if (!metrics) return;
    if (fitPage || !lockedZoomBounds) {
      lockedZoomBounds = getAvailableBounds();
    }
    const anchorVpX = center.x - metrics.vpLeft;
    const anchorVpY = center.y - metrics.vpTop;
    const anchorRelX =
      metrics.stageW > 0 ? clamp((anchorVpX - metrics.stageX) / metrics.stageW, 0, 1) : 0.5;
    const anchorRelY =
      metrics.stageH > 0 ? clamp((anchorVpY - metrics.stageY) / metrics.stageH, 0, 1) : 0.5;
    const startScale = fitPage ? 1.0 : zoomMultiplier;
    cbzTouchPinchState = {
      startDistance: distance,
      startScale,
      anchorRelX,
      anchorRelY,
    };
    fitPage = false;
    zoomMultiplier = clamp(startScale, MIN_ZOOM, MAX_ZOOM);
    clearResizeApplyTimer();
    updateControls();
    const layout = computeSpreadLayout();
    cbzZoomCamera.applyDirectPinch(layout.stageWidth, layout.stageHeight, center, {
      relX: anchorRelX,
      relY: anchorRelY,
    });
  },
  onPinchMove: (center, distance) => {
    if (!cbzTouchPinchState) return;
    const nextScale = computePinchTargetScale(
      cbzTouchPinchState.startScale,
      cbzTouchPinchState.startDistance,
      distance,
      MIN_ZOOM,
      MAX_ZOOM
    );
    fitPage = false;
    zoomMultiplier = nextScale;
    updateControls();
    const layout = computeSpreadLayout();
    cbzZoomCamera.applyDirectPinch(layout.stageWidth, layout.stageHeight, center, {
      relX: cbzTouchPinchState.anchorRelX,
      relY: cbzTouchPinchState.anchorRelY,
    });
  },
  onPinchEnd: () => {
    cbzTouchPinchState = null;
    cbzZoomCamera.settle();
  },
});

function handleViewportMouseDown(event: MouseEvent): void {
  if (!viewportEl || !isCbzActive()) return;
  if (isScrollbarClick(event.clientX, event.clientY)) return;
  if (event.button === 0 || event.button === 1) {
    event.preventDefault();
  }
}

function handlePointerDown(event: PointerEvent): void {
  if (!viewportEl || !isCbzActive()) return;
  if (event.pointerType !== "mouse") return;
  if (event.button !== 0 && event.button !== 1) return;
  if (isScrollbarClick(event.clientX, event.clientY)) return;

  cbzZoomCamera.settle();
  viewportEl.focus({ preventScroll: true });
  if (!isViewportScrollable()) return;

  panDrag = {
    pointerId: event.pointerId,
    button: event.button,
    startClientX: event.clientX,
    startClientY: event.clientY,
    startScrollLeft: viewportEl.scrollLeft,
    startScrollTop: viewportEl.scrollTop,
    moved: false,
  };

  if (event.button === 1) {
    try {
      viewportEl.setPointerCapture(event.pointerId);
    } catch {
      // Ignore pointer capture errors on cancelled/synthetic pointers.
    }
  }
}

function handlePointerMove(event: PointerEvent): void {
  if (event.pointerType !== "mouse") return;
  if (!viewportEl || !panDrag || event.pointerId !== panDrag.pointerId) return;
  const dx = event.clientX - panDrag.startClientX;
  const dy = event.clientY - panDrag.startClientY;

  if (
    !panDrag.moved &&
    dx * dx + dy * dy >= PAN_DRAG_THRESHOLD_PX * PAN_DRAG_THRESHOLD_PX
  ) {
    panDrag.moved = true;
    viewportEl.classList.add("is-panning");
    try {
      viewportEl.setPointerCapture(event.pointerId);
    } catch {
      // Ignore if pointer already lifted.
    }
  }

  if (panDrag.moved) {
    viewportEl.scrollLeft = panDrag.startScrollLeft - dx;
    viewportEl.scrollTop = panDrag.startScrollTop - dy;
  }
}

function finishPointerPan(event: PointerEvent): void {
  if (event.pointerType !== "mouse") return;
  if (!panDrag || event.pointerId !== panDrag.pointerId) return;
  cancelPanDrag();
}

function handleWindowBlur(): void {
  cbzTurnQueue.cancelRepeat();
  cancelPanDrag();
  cbzTouchPinchState = null;
  cbzGestures.reset();
  cbzZoomCamera.settle();
}

function resetCbzStateForOpen(options?: OpenCbzOptions): number {
  cbzPageJump?.cancel(false);
  clearActiveToc();
  clearActiveThumbnails();
  cancelCbzTurnAnimation("cancel");
  disposeCbzGl();
  cbzTurnQueue.reset();
  clearPendingTimers();
  cbzZoomCamera.cancel(true);
  clearAllCachedPages();
  clearPageError();

  pages = [];
  cbzSpreadLayout = buildSpreadLayout(0, false);
  cbzHasPairableSpreads = false;
  openedDocId = 0;
  setSeparateCoverPage(DEFAULT_SEPARATE_COVER_PAGE);
  currentPageIndex = 0;
  readingDirection = DEFAULT_READING_DIRECTION;
  lastTurnDirection = 1;
  fitPage = true;
  zoomMultiplier = 1.0;
  lockedZoomBounds = null;
  cbzScrollTracker.reset();
  lastViewportWidth = 0;
  lastViewportHeight = 0;
  wheelTurnDelta = 0;
  ctrlWheelDelta = 0;
  activeForegroundLoads = 0;
  positionChangeCallback = options?.onPositionChange;
  cancelPanDrag();
  cbzTouchPinchState = null;
  cbzGestures.reset();
  viewportEl?.classList.remove("is-pannable");
  stageEl?.classList.remove("is-spread", "has-gutter");
  stageEl?.style.removeProperty("--gutter-x");

  statusIndicator.reset();
  statusIndicator.set("loading", "Opening CBZ…");

  const docId = ++activeDocId;
  pageRenderSeq += 1;
  lastStartedDocId = docId;
  return docId;
}

async function mountAndOpenCbz(
  docId: number,
  openInfo: CbzOpenInfo,
  options?: OpenCbzOptions
): Promise<CbzOpenInfo> {
  if (docId !== activeDocId) {
    throw new Error("CBZ opening was cancelled.");
  }

  if (!openInfo.pages || openInfo.pages.length === 0) {
    throw new Error("This CBZ archive does not contain any readable comic page images.");
  }

  pages = openInfo.pages;
  setSeparateCoverPage(options?.initialSeparateCover ?? DEFAULT_SEPARATE_COVER_PAGE);
  readingDirection = isReadingDirection(options?.initialReadingDirection)
    ? options.initialReadingDirection
    : DEFAULT_READING_DIRECTION;

  options?.onBeforeRender?.();
  if (viewerEl) {
    viewerEl.hidden = false;
  }
  if (viewportEl) {
    const vpW = viewportEl.offsetWidth || viewportEl.clientWidth;
    const vpH = viewportEl.offsetHeight || viewportEl.clientHeight;
    // Sync Auto-spread orientation from window size before marking `openedDocId` live so a
    // portrait/square-or-landscape flip never triggers `handleCbzSpreadLayoutChange` at page 0.
    const winSize = getWindowViewportSize();
    setSpreadViewportSize(winSize.width, winSize.height);
    lastViewportWidth = vpW;
    lastViewportHeight = vpH;
    lastViewportDpr = window.devicePixelRatio || 1;
  }

  openedDocId = docId;
  ensureCbzGlRenderer();
  rebuildCbzSpreadLayout();
  const rawInitialPage =
    typeof options?.initialPageIndex === "number" && Number.isFinite(options.initialPageIndex)
      ? Math.floor(options.initialPageIndex)
      : 0;
  const clampedInitialPage = clamp(rawInitialPage, 0, Math.max(0, pages.length - 1));
  currentPageIndex = normalizeSpreadAnchorInLayout(clampedInitialPage, cbzSpreadLayout);
  lastTurnDirection = 1;
  fitPage = true;
  zoomMultiplier = 1.0;
  lockedZoomBounds = null;
  cbzScrollTracker.reset();

  updateControls();
  setActiveThumbnailSource({
    format: "cbz",
    docId,
    frameEl: mainFrameEl,
    transitionContainerEl: viewportShellEl ?? viewportEl,
    getPageStageEl: () => stageEl,
    toolbarBtnEl: thumbsBtn,
    overviewBtnEl: overviewBtn,
    restoreFocusTarget: viewportEl,
    items: buildCbzThumbnailItems(),
    activePages: getSpreadPagesInLayout(currentPageIndex, cbzSpreadLayout),
    readingDirection,
    gutterEnabled: getBookGutterEnabled(),
    maxCacheBytes: cbzThumbCacheBytes,
    maxCacheEntries: cbzThumbMaxEntries,
    maxConcurrency: cbzThumbConcurrency,
    fetchPage: async (pageIndex) => {
      if (docId !== activeDocId || docId !== openedDocId) return null;
      const buf = await invoke<ArrayBuffer>("cbz_render_thumbnail", {
        docId,
        pageIndex,
        maxDim: THUMBNAIL_MAX_DIM_PX,
      });
      if (docId !== activeDocId || docId !== openedDocId || buf.byteLength === 0) {
        return null;
      }
      return createThumbnailImageFromBytes(buf, "image/jpeg");
    },
    onSelectPage: (pageIndex) => goToPage(pageIndex),
  });
  const renderSeq = ++pageRenderSeq;
  statusIndicator.set("loading", `Loading page ${currentPageIndex + 1}…`);
  await fetchAndShowSpread(docId, currentPageIndex, renderSeq);

  if (docId !== activeDocId) {
    throw new Error("CBZ opening was cancelled.");
  }

  statusIndicator.refreshMemory();
  registerCbzContextMenuProvider();
  viewportEl?.focus({ preventScroll: true });
  return openInfo;
}

function registerCbzContextMenuProvider(): void {
  registerReaderContextMenuProvider({
    id: "cbz",
    getViewportEl: () => viewportEl,
    resolveContext: ({ target }) => {
      if (!isCbzActive()) return null;
      let image: ContextMenuImageSource | null = null;
      if (target === imageEl && imageEl && displayedEntries[0]) {
        image = {
          kind: "element",
          imgEl: displayedEntries[0].decodedImg,
          suggestedName: pages[displayedEntries[0].pageIndex]?.filename,
        };
      } else if (target === imageRightEl && imageRightEl && displayedEntries[1]) {
        image = {
          kind: "element",
          imgEl: displayedEntries[1].decodedImg,
          suggestedName: pages[displayedEntries[1].pageIndex]?.filename,
        };
      }

      return {
        kind: "reader",
        format: "cbz",
        selectedText: "",
        link: null,
        image,
        canJumpPage: pages.length > 0,
        hasToc: false,
        canSearch: false,
        supportsZoom: true,
        isFitActive: fitPage,
        canResetZoom: fitPage || Math.abs(zoomMultiplier - 1.0) >= 0.001,
        supportsFontScale: false,
        canResetFontScale: false,
        spreadMode: getSpreadMode(),
        canChangeSpreadMode: cbzHasPairableSpreads,
        canToggleSeparateCover: canToggleCbzSeparateCover(),
        separateCover: getSeparateCoverPage(),
        canToggleReadingDirection: true,
        readingDirection,
        canToggleGutter: isCurrentCbzSpreadPaired(),
        gutterEnabled: getBookGutterEnabled(),
      };
    },
    jumpToPage: () => cbzPageJump?.open(),
    toggleThumbnails: () => toggleThumbnailPanel(),
    toggleOverview: () => toggleThumbnailOverview(),
    toggleFit: () => toggleFitPage(),
    resetZoom: () => setZoom(1.0),
    setSpreadMode: (mode) => {
      if (cbzHasPairableSpreads) {
        setSpreadMode(mode);
      }
    },
    toggleSeparateCover: () => {
      if (canToggleCbzSeparateCover()) {
        toggleSeparateCoverPage();
      }
    },
    toggleReadingDirection: () => toggleCbzReadingDirection(),
    toggleGutter: () => {
      if (isCurrentCbzSpreadPaired()) {
        toggleBookGutterEnabled();
      }
    },
    reloadPage: () => reloadCurrentPage(),
  });
}

/** Closes the active CBZ comic, revokes all image object URLs, and releases Rust archive handles. */
export function closeCbz(): void {
  clearReaderContextMenuProvider("cbz");
  cbzPageJump?.cancel(false);
  clearActiveToc();
  clearActiveThumbnails();
  cancelCbzTurnAnimation("cancel");
  disposeCbzGl();
  cbzTurnQueue.reset();
  activeDocId += 1;
  pageRenderSeq += 1;
  const closedId = lastStartedDocId;
  lastStartedDocId = 0;

  clearPendingTimers();
  cbzZoomCamera.cancel(true);
  clearAllCachedPages();
  clearPageError();

  pages = [];
  cbzSpreadLayout = buildSpreadLayout(0, false);
  cbzHasPairableSpreads = false;
  openedDocId = 0;
  setSeparateCoverPage(DEFAULT_SEPARATE_COVER_PAGE);
  currentPageIndex = 0;
  readingDirection = DEFAULT_READING_DIRECTION;
  fitPage = true;
  zoomMultiplier = 1.0;
  lockedZoomBounds = null;
  cbzScrollTracker.reset();
  lastViewportWidth = 0;
  lastViewportHeight = 0;
  wheelTurnDelta = 0;
  ctrlWheelDelta = 0;
  activeForegroundLoads = 0;
  positionChangeCallback = undefined;
  cancelPanDrag();
  cbzTouchPinchState = null;
  cbzGestures.reset();
  viewportEl?.classList.remove("is-pannable", "is-fit-lock", "is-fit-x", "is-fit-y");
  stageEl?.classList.remove("is-spread", "has-gutter");
  stageEl?.style.removeProperty("--gutter-x");

  statusIndicator.reset();

  if (closedId > 0) {
    void invoke("cbz_close", { docId: closedId }).catch(() => {
      // Ignore cleanup errors if Rust archive was already closed.
    });
  }

  if (viewerEl) {
    viewerEl.hidden = true;
  }

  updateControls();
}

/** Opens a CBZ passed at app startup directly from disk via Rust. */
export async function openStartupCbz(options?: OpenCbzOptions): Promise<CbzOpenInfo> {
  const docId = resetCbzStateForOpen(options);
  const openInfo = await invoke<CbzOpenInfo>("cbz_open_startup_file", { docId });

  if (docId !== activeDocId) {
    throw new Error("CBZ opening was cancelled.");
  }

  return mountAndOpenCbz(docId, openInfo, options);
}

/** Opens a user-selected or dropped CBZ File via on-demand Rust ZIP extraction. */
export async function openCbzFile(file: File, options?: OpenCbzOptions): Promise<CbzOpenInfo> {
  const docId = resetCbzStateForOpen(options);
  const fingerprint = await computeFileFnv1aFingerprint(file);

  if (docId !== activeDocId) {
    throw new Error("CBZ opening was cancelled.");
  }

  let openInfo = await invoke<CbzOpenInfo | null>("cbz_open_file", {
    docId,
    name: file.name,
    size: file.size,
    fingerprint,
  });

  if (docId !== activeDocId) {
    throw new Error("CBZ opening was cancelled.");
  }

  if (!openInfo) {
    openInfo = await streamFileInChunks<CbzOpenInfo>({
      file,
      docId,
      chunkBytes: STREAM_CHUNK_BYTES,
      appendCommand: "cbz_append_stream_chunk",
      finishCommand: "cbz_finish_stream_open",
      isCancelled: () => docId !== activeDocId,
      cancelMessage: "CBZ opening was cancelled.",
    });
  }

  return mountAndOpenCbz(docId, openInfo, options);
}

/** Wires CBZ toolbar controls, keyboard/wheel navigation, pan drag, and resize fitting. */
export function initCbzViewer(): void {
  if (initialized) return;
  initialized = true;

  void getReaderMemoryBudget().then((budget) => {
    if (!budget) return;
    if (
      Number.isFinite(budget.cbzDecodedCacheBytes) &&
      budget.cbzDecodedCacheBytes > 0
    ) {
      maxDecodedCacheBytes = Math.max(MIN_DECODED_CACHE_BYTES, budget.cbzDecodedCacheBytes);
      maxGlVramBytes = computeImageGlVramBudget(maxDecodedCacheBytes, "cbz");
      cbzGlTextureCache.setMaxBytes(maxGlVramBytes, getCbzGlEvictionPolicy());
    }
    if (
      typeof budget.thumbnailWebviewCacheBytes === "number" &&
      budget.thumbnailWebviewCacheBytes > 0
    ) {
      cbzThumbCacheBytes = budget.thumbnailWebviewCacheBytes;
    }
    if (typeof budget.thumbnailMaxEntries === "number" && budget.thumbnailMaxEntries > 0) {
      cbzThumbMaxEntries = budget.thumbnailMaxEntries;
    }
    if (typeof budget.thumbnailConcurrency === "number" && budget.thumbnailConcurrency > 0) {
      cbzThumbConcurrency = budget.thumbnailConcurrency;
    }
  });

  cbzPageJump = attachPageJumpInput({
    triggerBtn: pageInfoEl,
    inputEl: pageInputEl,
    viewportEl,
    getContext: () => {
      if (!isCbzActive() || pages.length < 1) return null;
      const activePages = getSpreadPagesInLayout(currentPageIndex, cbzSpreadLayout);
      return {
        currentPage: (activePages[0] ?? currentPageIndex) + 1,
        totalPages: pages.length,
      };
    },
    onJump: (pageIndex) => {
      goToPage(pageIndex);
    },
  });
  wireToolbarAction(homeBtn, viewportEl, () => {
    goToPage(0);
  });
  wireToolbarAction(thumbsBtn, viewportEl, () => {
    toggleThumbnailPanel();
  });
  overviewBtn?.addEventListener("click", () => {
    if (overviewBtn.disabled || overviewBtn.getAttribute("aria-disabled") === "true") return;
    toggleThumbnailOverview();
  });
  wireToolbarAction(reloadBtn, viewportEl, () => reloadCurrentPage());
  wireToolbarAction(prevBtn, viewportEl, () =>
    turnPage(resolveHorizontalTurnDirection("left", readingDirection), "discrete")
  );
  wireToolbarAction(nextBtn, viewportEl, () =>
    turnPage(resolveHorizontalTurnDirection("right", readingDirection), "discrete")
  );
  wireToolbarAction(zoomOutBtn, viewportEl, () => stepZoom(-1));
  wireToolbarAction(zoomResetBtn, viewportEl, () => setZoom(1.0));
  wireToolbarAction(zoomInBtn, viewportEl, () => stepZoom(1));
  wireToolbarAction(fitBtn, viewportEl, () => toggleFitPage());
  wireToolbarAction(coverBtn, viewportEl, () => {
    if (canToggleCbzSeparateCover()) {
      toggleSeparateCoverPage();
    }
  });
  wireToolbarAction(dirBtn, viewportEl, () => {
    toggleCbzReadingDirection();
  });
  wireToolbarAction(gutterBtn, viewportEl, () => {
    if (isCurrentCbzSpreadPaired()) {
      toggleBookGutterEnabled();
    }
  });

  subscribeBookGutterEnabled(() => {
    if (!isCbzActive()) {
      updateControls();
      return;
    }
    stageEl?.classList.toggle("has-gutter", isCurrentCbzSpreadPaired() && getBookGutterEnabled());
    if (cbzGlActive && !cbzTurnAnimator.isActive() && !cbzInteractiveAbort) {
      renderCbzGlFrame();
    }
    syncCbzThumbnailLayout();
    updateControls();
  });

  let lastSpreadChangeRendered = false;

  const handleCbzSpreadLayoutChange = (): void => {
    cancelCbzTurnAnimation("cancel");
    if (!isCbzActive()) {
      lastSpreadChangeRendered = false;
      updateControls();
      return;
    }
    cbzTurnQueue.reset();
    cbzZoomCamera.settle();
    const prevVisible = getSpreadPagesInLayout(currentPageIndex, cbzSpreadLayout);
    rebuildCbzSpreadLayout();
    currentPageIndex = normalizeSpreadAnchorInLayout(currentPageIndex, cbzSpreadLayout);
    syncCbzThumbnailLayout();
    const nextVisible = getSpreadPagesInLayout(currentPageIndex, cbzSpreadLayout);
    if (
      prevVisible.length === nextVisible.length &&
      prevVisible.every((page, idx) => page === nextVisible[idx])
    ) {
      lastSpreadChangeRendered = false;
      positionChangeCallback?.(currentPageIndex, getSeparateCoverPage(), readingDirection);
      pruneCacheAround(currentPageIndex);
      updateControls();
      scheduleNeighborPreload(openedDocId, currentPageIndex);
      return;
    }
    lastSpreadChangeRendered = true;
    goToPage(currentPageIndex);
  };

  subscribeTwoPageMode(handleCbzSpreadLayoutChange);
  subscribeSeparateCoverPage(handleCbzSpreadLayoutChange);
  subscribePageTurnAnimation((mode: PageTurnAnimation) => {
    if (mode === "none") {
      cancelCbzTurnAnimation("cancel");
    }
  });
  subscribeShowPdfPerfReadout(() => {
    if (!statusIndicator.isError()) {
      statusIndicator.refreshMemory();
    }
  });

  window.addEventListener("keydown", handleKeyDown);
  window.addEventListener("keyup", handleKeyUp);
  window.addEventListener("blur", handleWindowBlur);
  window.addEventListener("pointermove", handlePointerMove);
  window.addEventListener("pointerup", finishPointerPan);
  window.addEventListener("pointercancel", finishPointerPan);
  viewportEl?.addEventListener("wheel", handleWheel, { passive: false });
  viewportEl?.addEventListener(
    "scroll",
    () => {
      cbzScrollTracker.handleScrollEvent();
      if (cbzGlActive && !cbzZoomCamera.isActive() && !cbzTurnAnimator.isActive() && !cbzInteractiveAbort) {
        renderCbzGlFrame();
      }
    },
    { passive: true }
  );
  viewportEl?.addEventListener("mousedown", handleViewportMouseDown);
  viewportEl?.addEventListener("auxclick", (event) => {
    if (event.button === 1 && isCbzActive()) {
      event.preventDefault();
    }
  });
  viewportEl?.addEventListener("dragstart", (event) => {
    if (isCbzActive()) {
      event.preventDefault();
    }
  });
  viewportEl?.addEventListener("pointerdown", handlePointerDown);
  cbzGestures.attachTarget(viewportEl);

  if (viewportEl) {
    const handleCbzViewportOrDprChange = (forceDprRefresh = false) => {
      if (!isCbzActive()) return;
      const nextW = viewportEl.offsetWidth || viewportEl.clientWidth;
      const nextH = viewportEl.offsetHeight || viewportEl.clientHeight;
      const nextDpr = window.devicePixelRatio || 1;
      const dprChanged = forceDprRefresh || nextDpr !== lastViewportDpr;
      if (!dprChanged && nextW === lastViewportWidth && nextH === lastViewportHeight) {
        return;
      }
      lastViewportWidth = nextW;
      lastViewportHeight = nextH;
      lastViewportDpr = nextDpr;
      cancelCbzTurnAnimation("cancel");
      const winSize = getWindowViewportSize();
      const modeFlipped = setSpreadViewportSize(winSize.width, winSize.height);
      if (modeFlipped && lastSpreadChangeRendered) {
        clearResizeApplyTimer();
        return;
      }
      cbzZoomCamera.settle();
      clearResizeApplyTimer();
      if (!fitPage) {
        applyPageLayout({ preserveCenterOnResize: true });
        scheduleCbzGlResizeRefresh();
        return;
      }
      resizeApplyTimer = window.setTimeout(() => {
        resizeApplyTimer = null;
        if (isCbzActive() && !cbzZoomCamera.isActive()) {
          applyPageLayout();
          scheduleCbzGlResizeRefresh();
        }
      }, 40);
    };
    if (typeof ResizeObserver !== "undefined") {
      const observer = new ResizeObserver(() => handleCbzViewportOrDprChange(false));
      observer.observe(viewportEl);
    }
    subscribeDevicePixelRatioChange(() => handleCbzViewportOrDprChange(true));
  }

  updateControls();
}
