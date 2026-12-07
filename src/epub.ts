import { invoke } from "@tauri-apps/api/core";
import { EPUB, type EpubBook, type EpubLoader, type EpubTocItem } from "foliate-js/epub.js";
import { computeFileFnv1aFingerprint } from "./book-inspect";
import {
  attachContextMenuDocument,
  clearReaderContextMenuProvider,
  detachContextMenuDocument,
  isContextMenuOpen,
  registerReaderContextMenuProvider,
  type ContextMenuImageSource,
  type ContextMenuLinkInfo,
} from "./context-menu";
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
  isFixedLayoutHtmlVisuallyBlank,
  isFixedIframeDocumentVisuallyBlank,
  isOpaqueImageHeader,
  normalizeFixedPosition,
  parseSimpleImageFixedPage,
  resolveEpubReadingDirection,
  shouldPreloadExtendedFixedSpread,
  stepFixedSpreadPosition,
  type FixedFrameLayout,
  type FixedSpreadGroup,
  type FixedSpreadPosition,
  type FixedSpreadSectionHint,
  type FixedSpreadSide,
  type RectLike,
  type SerializedFixedLoader,
  type SimpleImageFixedPage,
} from "./epub-fxl";
import { createReflowController, type ReflowController } from "./epub-reflow";
import { getLinearSectionIndices } from "./epub-reflow-layout";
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
  DOUBLE_TAP_ZOOM_SCALE,
  computePinchTargetScale,
  createReaderGestureController,
  type InteractiveDragStartInfo,
  type InteractiveDragTurnSession,
} from "./gestures";
import {
  clamp,
  createStatusMemoryController,
  getReaderMemoryBudget,
  isEditableTarget,
  isElementNode,
  isSafeLocalImageUrl,
  resolveTargetElement,
  setToolbarButtonDisabled,
  streamFileInChunks,
  subscribeDevicePixelRatioChange,
  syncPageViewGroupControls,
  wireToolbarAction,
} from "./reader-utils";
import {
  REFLOW_OUTER_PADDING_PX,
  cycleSpreadMode,
  formatPageRangeLabel,
  getBookGutterEnabled,
  getSpreadMode,
  getTwoPageMode,
  getWindowViewportSize,
  isLandscapePage,
  isSquareOrLandscapeWindow,
  setSpreadMode,
  setSpreadViewportSize,
  subscribeBookGutterEnabled,
  subscribeTwoPageMode,
  toggleBookGutterEnabled,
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
  computeBookCoverCurlFrame,
  computeDirectImageUvRect,
  isAxisAlignedPositiveTransform,
  isBookCoverSoloEligible,
  resolveElementChainRgbColor,
  resolveElementRgbColor,
  resolveOverlayViewportSize,
  solvePaperCurlDragTarget,
  type BookCoverCurlSpec,
  type GlUvRect,
  type TwoPageSpreadCurlSpec,
} from "./paper-curl-gl";
import {
  DEFAULT_EPUB_FONT_SCALE,
  EPUB_FONT_STEP,
  MAX_EPUB_FONT_SCALE,
  MIN_EPUB_FONT_SCALE,
  closeSettingsSidebar,
  getEpubFontScale,
  getEpubTypography,
  getPageTurnAnimation,
  getResolvedEpubTheme,
  getResolvedTheme,
  getShowPdfPerfReadout,
  isSettingsOpen,
  setEpubFontScale,
  subscribeEpubFontScale,
  subscribeEpubTypography,
  subscribePageTurnAnimation,
  subscribeResolvedEpubTheme,
  subscribeShowPdfPerfReadout,
  toggleSettingsSidebar,
} from "./settings";
import { attachPageJumpInput, type PageJumpController } from "./page-jump";
import {
  MAX_SEARCH_MATCHES,
  applyDocumentSearchHighlights,
  clearActiveSearch,
  clearDocumentSearchHighlights,
  closeSearchBar,
  collectSearchableTextEntries,
  findTextMatchesInRuns,
  isSearchOpen,
  openSearchBar,
  setActiveSearchProvider,
  subscribeSearchState,
} from "./search";
import {
  clearActiveToc,
  closeTocSidebar,
  hasActiveToc,
  isTocOpen,
  mapBoundedEpubTocItems,
  normalizeTocTree,
  setActiveToc,
  subscribeTocState,
  toggleTocSidebar,
  updateActiveTocLocation,
  type RawTocItem,
} from "./toc";
import {
  DEFAULT_THUMB_CONCURRENCY,
  DEFAULT_THUMB_MAX_ENTRIES,
  DEFAULT_THUMB_WEBVIEW_CACHE_BYTES,
  THUMBNAIL_MAX_DIM_PX,
  buildFixedEpubThumbnailItems,
  buildReflowEpubThumbnailItems,
  clearActiveThumbnails,
  createThumbnailImageFromBytes,
  invalidateThumbnailPages,
  isThumbnailOverviewOpen,
  setActiveThumbnailSource,
  setThumbnailOverviewOpen,
  toggleThumbnailOverview,
  toggleThumbnailPanel,
  updateActiveThumbnailLocation,
  updateThumbnailStripLayout,
  type ThumbnailPageContent,
} from "./thumbnails";

export type EpubSavedPosition =
  | {
      format: "epub-fixed";
      pageIndex: number;
    }
  | {
      format: "epub-reflow";
      cfi: string;
      sectionIndex: number;
      sectionProgress: number;
    };

export interface EpubOpenInfo {
  title?: string;
  isFixedLayout: boolean;
  sectionCount: number;
}

export interface OpenEpubOptions {
  initialPosition?: EpubSavedPosition | null;
  onPositionChange?: (position: EpubSavedPosition) => void;
  onBeforeRender?: () => void;
  onDragFileEnter?: () => void;
  onDropFile?: (file: File) => void;
}

interface RustEpubZipEntry {
  filename: string;
  size: number;
}

interface RustEpubOpenInfo {
  title?: string | null;
  isFixedLayout: boolean;
  ibooksBinding?: boolean | null;
  readingDirection?: "ltr" | "rtl" | null;
  packageDir?: "ltr" | "rtl" | null;
  fixedViewport?: FixedPageDims | null;
  entries: RustEpubZipEntry[];
}

interface FixedPageDims {
  width: number;
  height: number;
}

interface CachedFxlDirectImage {
  imageHref: string;
  objectUrl: string;
  decodedImg: HTMLImageElement;
  bytesLength: number;
  naturalWidth: number;
  naturalHeight: number;
  isOpaque: boolean | null;
  estimatedBytes: number;
  lastUsedSeq: number;
}

interface CachedIframeGlMeta {
  eligible: boolean;
  isBlankSolid?: boolean;
  imageKey: string;
  image: HTMLImageElement | HTMLCanvasElement;
  imgLocalLeft: number;
  imgLocalTop: number;
  imgLocalWidth: number;
  imgLocalHeight: number;
  objectFit: string;
  objectPosition: string;
  bgColor: [number, number, number];
}

type MountedFixedFrame =
  | {
      kind: "blank";
      sectionIndex: -1;
      wrapperEl: HTMLDivElement;
      width: number;
      height: number;
      blank: true;
      hasExplicitViewport: false;
    }
  | {
      kind: "iframe";
      sectionIndex: number;
      wrapperEl: HTMLDivElement;
      iframeEl: HTMLIFrameElement;
      width: number;
      height: number;
      blank: false;
      hasExplicitViewport: boolean;
      cachedIframeGlMeta?: CachedIframeGlMeta | null;
    }
  | {
      kind: "image";
      sectionIndex: number;
      wrapperEl: HTMLDivElement;
      imgEl: HTMLImageElement;
      width: number;
      height: number;
      blank: false;
      hasExplicitViewport: true;
      directPlan: SimpleImageFixedPage;
      imageEntry: CachedFxlDirectImage;
      cachedBgColor?: [number, number, number];
    };

interface MountedFixedSpread {
  spreadIndex: number;
  side: FixedSpreadSide;
  rootEl: HTMLDivElement;
  left?: MountedFixedFrame;
  right?: MountedFixedFrame;
  center?: MountedFixedFrame;
}

const STREAM_CHUNK_BYTES = 2 * 1024 * 1024;
const FIXED_WINDOW_RADIUS = 1;
const FXL_PRELOAD_AHEAD_SPREADS = 3;
const FXL_PRELOAD_BEHIND_SPREADS = 1;
const FXL_READY_HTML_SPREAD_LIMIT = 2;
const HTML_PREMOUNT_DELAY_MS = 40;
const REFLOW_PROGRESS_DEBOUNCE_MS = 220;
const DEFAULT_FIXED_LOADED_BYTES = 128 * 1024 * 1024;
const MIN_FIXED_LOADED_BYTES = 32 * 1024 * 1024;

const MIN_FXL_ZOOM = 0.5;
const MAX_FXL_ZOOM = 4.0;
const FXL_ZOOM_STEP = 0.25;
const FXL_SEAM_OVERLAP_PX = 1;
// Matches the 8px per-side padding on `.epub-fxl-canvas-wrap` inside the edge-to-edge scroll viewport.
const FXL_VIEWPORT_PADDING_PX = 16;

const WHEEL_PIXELS_PER_PAGE = 90;
const CTRL_WHEEL_STEP_PX = 40;
const KEY_PAN_STEP_PX = 48;
const TEXT_HOVER_IDLE_MS = 250;
const TEXT_HOVER_MOVE_TOLERANCE_PX = 8;
const PAN_DRAG_THRESHOLD_PX = 3;

interface FxlPanDragState {
  pointerId: number;
  button: number;
  startScreenX: number;
  startScreenY: number;
  startScrollLeft: number;
  startScrollTop: number;
  moved: boolean;
  startedOnLink: boolean;
  captureEl: Element | null;
}

const MIME_BY_EXT: Record<string, string> = {
  ".xhtml": "application/xhtml+xml",
  ".html": "text/html",
  ".htm": "text/html",
  ".css": "text/css",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".bmp": "image/bmp",
  ".avif": "image/avif",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".xml": "application/xml",
  ".opf": "application/oebps-package+xml",
  ".ncx": "application/x-dtbncx+xml",
  ".js": "text/javascript",
  ".json": "application/json",
  ".mp3": "audio/mpeg",
  ".mp4": "video/mp4",
  ".smil": "application/smil+xml",
};

const viewerEl = document.getElementById("epub-viewer");
const mainFrameEl = viewerEl?.querySelector<HTMLElement>(".reader-main-frame") ?? null;
const viewportEl = document.getElementById("epub-viewport");
const stageEl = document.getElementById("epub-stage");
const homeBtn = document.getElementById("epub-home-btn") as HTMLButtonElement | null;
const tocBtn = document.getElementById("epub-toc-btn") as HTMLButtonElement | null;
const thumbsBtn = document.getElementById("epub-thumbs-btn") as HTMLButtonElement | null;
const overviewBtn = document.getElementById("epub-overview-btn") as HTMLButtonElement | null;
const searchBtn = document.getElementById("epub-search-btn") as HTMLButtonElement | null;
const reloadBtn = document.getElementById("epub-reload-btn") as HTMLButtonElement | null;
const loadingIndicatorEl = document.getElementById("epub-loading-indicator");
const loadingTextEl = document.getElementById("epub-loading-text");
const prevBtn = document.getElementById("epub-prev-btn") as HTMLButtonElement | null;
const pageInfoEl = document.getElementById("epub-page-info") as HTMLButtonElement | null;
const pageInputEl = document.getElementById("epub-page-input") as HTMLInputElement | null;
const nextBtn = document.getElementById("epub-next-btn") as HTMLButtonElement | null;
const fontControlsEl = document.getElementById("epub-font-controls");
const fontOutBtn = document.getElementById("epub-font-out-btn") as HTMLButtonElement | null;
const fontResetBtn = document.getElementById("epub-font-reset-btn") as HTMLButtonElement | null;
const fontInBtn = document.getElementById("epub-font-in-btn") as HTMLButtonElement | null;
const zoomControlsEl = document.getElementById("epub-zoom-controls");
const zoomOutBtn = document.getElementById("epub-zoom-out-btn") as HTMLButtonElement | null;
const zoomResetBtn = document.getElementById("epub-zoom-reset-btn") as HTMLButtonElement | null;
const zoomInBtn = document.getElementById("epub-zoom-in-btn") as HTMLButtonElement | null;
const fitBtn = document.getElementById("epub-fit-btn") as HTMLButtonElement | null;
const spreadGroupEl = document.getElementById("epub-spread-group");
const gutterBtn = document.getElementById("epub-gutter-btn") as HTMLButtonElement | null;

let initialized = false;
let activeDocId = 0;
let lastStartedDocId = 0;
let openedDocId = 0;
let epubPageJump: PageJumpController | null = null;

let currentBook: EpubBook | null = null;
let reflowController: ReflowController | null = null;
let reflowLoader: SerializedFixedLoader | null = null;
let reflowSheetEl: HTMLDivElement | null = null;
let currentIsFixedLayout = false;
let originalRenditionSpread: string | undefined = undefined;
let fixedGutterEnabled = true;
let currentSectionIndex = 0;
let currentFixedSpreadIndex = 0;
let lastTurnDirection: 1 | -1 = 1;
let fixedLoader: SerializedFixedLoader | null = null;
let fxlViewportShellEl: HTMLDivElement | null = null;
let fxlGlCanvasEl: HTMLCanvasElement | null = null;
let fxlViewportEl: HTMLDivElement | null = null;
let fxlCanvasWrapEl: HTMLDivElement | null = null;
let activeFixedSpread: MountedFixedSpread | null = null;
let animatingFixedSpread: MountedFixedSpread | null = null;
let stagingFixedSpreadEl: HTMLDivElement | null = null;
const epubTurnAnimator = createPageTurnAnimator();
let epubFxlTurnCleanup: (() => void) | null = null;
let pendingEpubTurnCut = false;
let epubInteractiveAbort: (() => void) | null = null;
let epubInteractiveCommitPending = false;

let fxlGlRenderer: ImageWebGlRenderer | null = null;
let fxlGlActive = false;
let fxlGlDisableForSession = false;
let maxFxlGlVramBytes = computeImageGlVramBudget(DEFAULT_FIXED_LOADED_BYTES, "epub-fxl");
const fxlGlTextureCache = new ImageGlTextureCache<WebGLTexture>({
  maxBytes: maxFxlGlVramBytes,
  onDeleteTexture: (texture) => {
    fxlGlRenderer?.deleteTexture(texture);
  },
});
const fxlInFlightGlBuilds = new Map<string, Promise<WebGLTexture | null>>();
const fxlPinnedGlKeys = new Set<string>();
let fxlGlBuildSeq = 0;
let fxlGlZoomPromoteTimer: number | null = null;
let fxlGlResizeRefreshTimer: number | null = null;
let activeSpreadGlManaged = false;
let fixedSpreads: FixedSpreadGroup[] = [];
let fixedSectionToSpread = new Map<number, number>();
let fixedSectionSide = new Map<number, FixedSpreadSide>();
const fixedSectionDims = new Map<number, FixedPageDims>();
const fixedLoadedSectionBytes = new Map<number, number>();
let currentFixedSectionLoadBytes = 0;
let maxFixedLoadedBytes = DEFAULT_FIXED_LOADED_BYTES;
let epubThumbCacheBytes = DEFAULT_THUMB_WEBVIEW_CACHE_BYTES;
let epubThumbMaxEntries = DEFAULT_THUMB_MAX_ENTRIES;
let epubThumbConcurrency = DEFAULT_THUMB_CONCURRENCY;
let fixedHasPairableSpreads = false;
let targetFixedPosition: FixedSpreadPosition = { spreadIndex: 0, side: "center" };
let fixedRenderSeq = 0;
let fixedRenderInFlight = false;
let activeFixedAbort: AbortController | null = null;
let dragFileEnterCallback: (() => void) | undefined;
let dropFileCallback: ((file: File) => void) | undefined;
let positionChangeCallback: ((position: EpubSavedPosition) => void) | undefined;

let fxlResolveEntryName: ((rawName: string) => string | null) | null = null;
const fxlCssCache = new Map<string, Promise<string | null>>();
const fxlSectionPlanCache = new Map<number, Promise<SimpleImageFixedPage | null>>();
const fxlDirectImageCache = new Map<string, CachedFxlDirectImage>();
const fxlDirectImageInFlight = new Map<string, Promise<CachedFxlDirectImage | null>>();
const fxlDisplayedImageUrls = new Set<string>();
const fxlPendingRevokeImageUrls = new Set<string>();
const fxlEntryOpaqueCache = new Map<string, boolean>();
const fxlTextImgHrefMap = new Map<string, string>();
const fxlReadyHtmlSpreads = new Map<string, MountedFixedSpread>();
const fxlReadyHtmlInFlight = new Map<string, Promise<MountedFixedSpread | null>>();
let fxlPreloadSeq = 0;
let fxlImageCacheUseSeq = 0;
let htmlPremountTimer: number | null = null;
let reflowProgressTimer: number | null = null;
let reflowProgressDirty = false;
const fxlUtf8Decoder = new TextDecoder("utf-8");

const MAX_EPUB_SEARCH_TEXT_CACHE_BYTES = 16 * 1024 * 1024;
interface EpubSearchMatch {
  sectionIndex: number;
  matchIndexInSection: number;
}
const epubSearchRunsCache = new Map<
  number,
  { runs: string[]; blockBreaks: boolean[]; byteLength: number }
>();
let epubSearchRunsCacheBytes = 0;
let epubSearchQuery = "";
let epubSearchMatches: EpubSearchMatch[] = [];
let activeEpubSearchMatchIndex = -1;
let epubSearchRunSeq = 0;

interface LockedFixedZoomBounds extends ZoomBounds {
  portrait: boolean;
}

let fxlFitPage = true;
let fxlZoomMultiplier = 1.0;
// Keep the 100% reference window size and portrait/spread mode fixed while Fit is off.
let lockedFixedBounds: LockedFixedZoomBounds | null = null;
let lastFxlViewportWidth = 0;
let lastFxlViewportHeight = 0;
let lastEpubViewportDpr = 1;
let currentFixedPageDims: FixedPageDims = { width: 1000, height: 1400 };
let defaultFixedViewport: FixedPageDims | null = null;

const fxlScrollTracker = createViewportScrollTracker(() => fxlViewportEl);

let wheelTurnDelta = 0;
let wheelIdleTimer: number | null = null;
let ctrlWheelDelta = 0;
let ctrlWheelIdleTimer: number | null = null;
let neighborPreloadTimer: number | null = null;
let resizeApplyTimer: number | null = null;
let reloadSeq = 0;
let reflowReloadInFlight = false;

const wiredDocuments = new WeakSet<Document>();
const wiredFixedDocs = new WeakSet<Document>();

let fxlPanDrag: FxlPanDragState | null = null;
let fxlSpaceKeyDown = false;
let fxlSpaceUsedForPan = false;
let fxlTextHoverReady = false;
let fxlTextHoverTimer: number | null = null;
let fxlTextHoverDoc: Document | null = null;
let fxlTextHoverClientX = 0;
let fxlTextHoverClientY = 0;
let fxlTextHoverAnchorScreenX = 0;
let fxlTextHoverAnchorScreenY = 0;
let fxlLastScreenX = 0;
let fxlLastScreenY = 0;
let suppressNextFixedLinkClick = false;
let suppressFixedLinkClickTimer: number | null = null;

class CancelledEpubLoadError extends Error {
  constructor(message = "EPUB opening was cancelled.") {
    super(message);
    this.name = "CancelledEpubLoadError";
  }
}

const statusIndicator = createStatusMemoryController({
  indicatorEl: loadingIndicatorEl,
  textEl: loadingTextEl,
  defaultLoadingText: "Loading book…",
  defaultErrorText: "Load failed",
  defaultSettleDelayMs: 180,
  canShowMemory: () => isEpubActive() && !reflowReloadInFlight,
  isMemoryReadoutEnabled: () => getShowPdfPerfReadout(),
});

function isEpubActive(): boolean {
  return Boolean(
    viewerEl &&
      !viewerEl.hidden &&
      currentBook &&
      openedDocId > 0 &&
      (currentIsFixedLayout ? Boolean(fxlViewportEl) : Boolean(reflowController))
  );
}

function flushPendingReflowPosition(): void {
  if (reflowProgressTimer !== null) {
    window.clearTimeout(reflowProgressTimer);
    reflowProgressTimer = null;
  }
  if (!reflowProgressDirty) return;
  reflowProgressDirty = false;
  if (!positionChangeCallback || !isEpubActive() || !currentBook || currentIsFixedLayout) {
    return;
  }

  const snapshot = reflowController?.getProgressSnapshot();
  if (snapshot) {
    positionChangeCallback({
      format: "epub-reflow",
      cfi: snapshot.cfi,
      sectionIndex: snapshot.sectionIndex,
      sectionProgress: snapshot.sectionProgress,
    });
  }
}

function notifyCurrentEpubPosition(): void {
  if (!positionChangeCallback || !isEpubActive() || !currentBook) return;
  if (currentIsFixedLayout) {
    positionChangeCallback({
      format: "epub-fixed",
      pageIndex: clamp(currentSectionIndex, 0, Math.max(0, currentBook.sections.length - 1)),
    });
    return;
  }

  // Defer CFI TreeWalker capture during fast reflowable page turns; flush on settle/close.
  reflowProgressDirty = true;
  if (reflowProgressTimer !== null) {
    window.clearTimeout(reflowProgressTimer);
  }
  reflowProgressTimer = window.setTimeout(() => {
    reflowProgressTimer = null;
    flushPendingReflowPosition();
  }, REFLOW_PROGRESS_DEBOUNCE_MS);
}

function normalizeEntryPath(raw: string): string {
  let out = raw.replace(/\\/g, "/");
  while (out.startsWith("/")) {
    out = out.slice(1);
  }
  while (out.startsWith("./")) {
    out = out.slice(2);
  }
  return out;
}

function guessMimeType(name: string, explicitType?: string): string {
  if (explicitType) return explicitType;
  const dotIdx = name.lastIndexOf(".");
  if (dotIdx !== -1) {
    const ext = name.slice(dotIdx).toLowerCase();
    if (ext in MIME_BY_EXT) {
      return MIME_BY_EXT[ext];
    }
  }
  return "application/octet-stream";
}

function formatLanguageTitle(rawTitle: string | Record<string, string> | undefined): string | undefined {
  if (!rawTitle) return undefined;
  if (typeof rawTitle === "string") {
    const trimmed = rawTitle.trim();
    return trimmed || undefined;
  }
  const firstKey = Object.keys(rawTitle)[0];
  const value = firstKey ? rawTitle[firstKey]?.trim() : "";
  return value || undefined;
}

function parseViewportDimString(raw: string | undefined): FixedPageDims | null {
  if (!raw) return null;
  const values: Record<string, string> = {};
  for (const match of raw.matchAll(/([a-z-]+)\s*=\s*([^\s,;]+)/gi)) {
    const key = match[1]?.toLowerCase();
    const value = match[2];
    if (key && value) {
      values[key] = value;
    }
  }
  const w = Number.parseFloat(values.width ?? "");
  const h = Number.parseFloat(values.height ?? "");
  if (Number.isFinite(w) && w > 0 && Number.isFinite(h) && h > 0) {
    return { width: w, height: h };
  }
  return null;
}

function readFixedPageViewport(doc: Document): { dims: FixedPageDims; explicit: boolean } {
  if (doc.documentElement.localName === "svg") {
    const viewBox = doc.documentElement.getAttribute("viewBox")?.trim().split(/\s+/) ?? [];
    const w = Number.parseFloat(viewBox[2] ?? "");
    const h = Number.parseFloat(viewBox[3] ?? "");
    if (Number.isFinite(w) && w > 0 && Number.isFinite(h) && h > 0) {
      return { dims: { width: w, height: h }, explicit: true };
    }
  }

  const metaContent = doc.querySelector('meta[name="viewport"]')?.getAttribute("content") ?? undefined;
  const fromMeta = parseViewportDimString(metaContent);
  if (fromMeta) return { dims: fromMeta, explicit: true };

  if (defaultFixedViewport) return { dims: defaultFixedViewport, explicit: false };

  const img = doc.querySelector("img");
  if (img && img.naturalWidth > 0 && img.naturalHeight > 0) {
    return { dims: { width: img.naturalWidth, height: img.naturalHeight }, explicit: true };
  }

  return { dims: currentFixedPageDims, explicit: false };
}

function hasExplicitDocumentBackground(doc: Document): boolean {
  const view = doc.defaultView;
  if (!view) return false;
  const targets: Array<Element | null> = [doc.documentElement, doc.body];
  for (const el of targets) {
    if (!el) continue;
    const style = view.getComputedStyle(el);
    const bgColor = style.backgroundColor;
    if (bgColor && bgColor !== "rgba(0, 0, 0, 0)" && bgColor !== "transparent") {
      return true;
    }
    if (style.backgroundImage && style.backgroundImage !== "none") {
      return true;
    }
  }
  return false;
}

function hasOpaqueFullBleedImage(
  imgs: HTMLImageElement[],
  viewportWidth: number,
  viewportHeight: number,
  explicitRect?: RectLike
): boolean {
  if (imgs.length === 0) return false;
  try {
    const canvas = document.createElement("canvas");
    canvas.width = 2;
    canvas.height = 2;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return false;

    for (const img of imgs) {
      const samples = getFullBleedImageCornerSamples(
        explicitRect ?? img.getBoundingClientRect(),
        viewportWidth,
        viewportHeight,
        img.naturalWidth,
        img.naturalHeight
      );
      if (!samples) continue;

      ctx.clearRect(0, 0, 2, 2);
      for (let i = 0; i < samples.length; i += 1) {
        const pt = samples[i];
        ctx.drawImage(img, pt.x, pt.y, 1, 1, i % 2, Math.floor(i / 2), 1, 1);
      }
      const { data } = ctx.getImageData(0, 0, 2, 2);
      if (data[3] >= 250 && data[7] >= 250 && data[11] >= 250 && data[15] >= 250) {
        return true;
      }
    }
  } catch {
    return false;
  }
  return false;
}

function clearFxlGlTimers(): void {
  if (fxlGlZoomPromoteTimer !== null) {
    window.clearTimeout(fxlGlZoomPromoteTimer);
    fxlGlZoomPromoteTimer = null;
  }
  if (fxlGlResizeRefreshTimer !== null) {
    window.clearTimeout(fxlGlResizeRefreshTimer);
    fxlGlResizeRefreshTimer = null;
  }
}

function clearPendingTimers(): void {
  clearFxlGlTimers();
  if (wheelIdleTimer !== null) {
    window.clearTimeout(wheelIdleTimer);
    wheelIdleTimer = null;
  }
  if (ctrlWheelIdleTimer !== null) {
    window.clearTimeout(ctrlWheelIdleTimer);
    ctrlWheelIdleTimer = null;
  }
  if (neighborPreloadTimer !== null) {
    window.clearTimeout(neighborPreloadTimer);
    neighborPreloadTimer = null;
  }
  if (htmlPremountTimer !== null) {
    window.clearTimeout(htmlPremountTimer);
    htmlPremountTimer = null;
  }
  if (reflowProgressTimer !== null) {
    window.clearTimeout(reflowProgressTimer);
    reflowProgressTimer = null;
  }
  statusIndicator.clearTimer();
  if (resizeApplyTimer !== null) {
    window.clearTimeout(resizeApplyTimer);
    resizeApplyTimer = null;
  }
}

function normalizeReflowCssText(css: string): string {
  return css
    .replace(/(?<=[{\s;])-epub-/gi, "")
    .replace(/(\d*\.?\d+)vw/gi, "calc($1 * var(--pl-vw, 1px))")
    .replace(/page-break-(after|before|inside)\s*:/gi, "-webkit-column-break-$1:")
    .replace(/break-(after|before|inside)\s*:\s*(avoid-)?page/gi, "break-$1: $2column");
}

function applyReflowableStyles(): void {
  if (!reflowController || currentIsFixedLayout) return;
  void reflowController.relayout("font");
}

function isFixedSpreadForbiddenByBook(): boolean {
  return currentIsFixedLayout && originalRenditionSpread === "none";
}

function getEffectiveFixedSpreadMode(): string | undefined {
  return getTwoPageMode() ? originalRenditionSpread : "none";
}

function applyFixedBookSpreadHint(book: EpubBook): void {
  book.rendition ??= {};
  const mode = getEffectiveFixedSpreadMode();
  if (mode !== undefined) {
    book.rendition.spread = mode;
  } else {
    delete book.rendition.spread;
  }
}

function getFixedSectionDims(sectionIndex: number): FixedPageDims | null {
  return fixedSectionDims.get(sectionIndex) ?? defaultFixedViewport;
}

function isFixedSectionLandscape(sectionIndex: number): boolean {
  const dims = getFixedSectionDims(sectionIndex);
  return Boolean(dims && isLandscapePage(dims.width, dims.height));
}

function rebuildFixedSpreadLayout(book: EpubBook): void {
  applyFixedBookSpreadHint(book);
  const hints: FixedSpreadSectionHint[] = book.sections.map((section, idx) => ({
    pageSpread: section.pageSpread,
    isLandscape: isFixedSectionLandscape(idx),
  }));
  fixedHasPairableSpreads = hasPairableFixedSpreads(hints, {
    spreadMode: originalRenditionSpread,
    dir: book.dir,
  });
  const built = buildFixedSpreads(hints, {
    spreadMode: getEffectiveFixedSpreadMode(),
    dir: book.dir,
  });
  fixedSpreads = built.spreads;
  fixedSectionToSpread = built.sectionToSpread;
  fixedSectionSide = built.sectionSide;
}

function isFixedPortraitMode(): boolean {
  if (!currentIsFixedLayout || !fxlViewportEl) return false;
  const spread = getEffectiveFixedSpreadMode();
  if (spread === "both" || spread === "portrait" || getTwoPageMode()) {
    return false;
  }
  if (!fxlFitPage && lockedFixedBounds) {
    return lockedFixedBounds.portrait;
  }
  const win = getWindowViewportSize();
  return !isSquareOrLandscapeWindow(win.width, win.height);
}

function syncEpubViewportOrientation(): boolean {
  const { width, height } = getWindowViewportSize();
  return setSpreadViewportSize(width, height);
}

function getFixedStepOptions(): { rtl: boolean; portrait: boolean } {
  return {
    rtl: currentBook?.dir === "rtl",
    portrait: isFixedPortraitMode(),
  };
}

function getVisibleFixedSections(): number[] {
  const total = currentBook?.sections.length ?? 0;
  if (total <= 0) return [];
  const visible = getVisibleFixedSectionsForPosition(
    fixedSpreads,
    targetFixedPosition,
    getFixedStepOptions()
  );
  return visible.length > 0 ? visible : [clamp(currentSectionIndex, 0, total - 1)];
}

function isCurrentFixedEpubViewLandscape(): boolean {
  return (
    currentIsFixedLayout &&
    isEpubActive() &&
    getVisibleFixedSections().some(isFixedSectionLandscape)
  );
}

function canToggleEpubSpread(): boolean {
  if (!isEpubActive()) return false;
  if (!currentIsFixedLayout) return true;
  return (
    !isFixedSpreadForbiddenByBook() &&
    fixedHasPairableSpreads &&
    !isCurrentFixedEpubViewLandscape()
  );
}

function isCurrentFixedSpreadPaired(): boolean {
  if (!currentIsFixedLayout || isFixedPortraitMode()) {
    return false;
  }
  const spread = fixedSpreads[currentFixedSpreadIndex];
  return Boolean(spread && spread.left !== undefined && spread.right !== undefined);
}

function isCurrentReflowablePaired(): boolean {
  if (!isEpubActive() || currentIsFixedLayout || !getTwoPageMode()) {
    return false;
  }
  return Boolean(reflowController?.getState().isPaired);
}

function canToggleEpubGutter(): boolean {
  if (!isEpubActive()) return false;
  return currentIsFixedLayout ? isCurrentFixedSpreadPaired() : isCurrentReflowablePaired();
}

function fxlDirectImageKey(imageHref: string): string {
  return `href:${imageHref}`;
}

function fxlIframeImageKey(sectionIndex: number, img: HTMLImageElement): string {
  return `src:${img.currentSrc || img.src || `sec:${sectionIndex}`}`;
}

interface FixedFrameGlSlotDesc {
  sectionIndex: number;
  imageKey: string;
  source: HTMLImageElement | HTMLCanvasElement;
  naturalWidth: number;
  naturalHeight: number;
  uvRect: GlUvRect;
  bgColor: [number, number, number];
  offsetX: number;
  offsetY: number;
  cssWidth: number;
  cssHeight: number;
  radii: [number, number, number, number];
  slotIndex: 0 | 1;
}

interface FixedSpreadGlDescriptor {
  stageWidth: number;
  stageHeight: number;
  isSpread: boolean;
  isUniformSpread: boolean;
  hasGutter: boolean;
  gutterHalfWidthCss: number;
  slots: FixedFrameGlSlotDesc[];
}

function syncFxlGlModeClass(managed = activeSpreadGlManaged): void {
  const glReady = Boolean(fxlGlActive && fxlGlRenderer && !fxlGlRenderer.isContextLost());
  fxlViewportShellEl?.classList.toggle("is-webgl-active", glReady);
  if (fxlGlCanvasEl) {
    fxlGlCanvasEl.hidden = !(glReady && managed);
  }
  activeFixedSpread?.rootEl.classList.toggle("is-webgl-managed", glReady && managed);
}

function collectMountedSpreadGlKeys(spread: MountedFixedSpread | null): Set<string> {
  const keys = new Set<string>();
  if (!spread) return keys;
  for (const frame of [spread.center, spread.left, spread.right]) {
    if (!frame || frame.blank) continue;
    if (frame.kind === "image") {
      keys.add(fxlDirectImageKey(frame.directPlan.imageHref));
    } else if (frame.kind === "iframe" && frame.cachedIframeGlMeta?.eligible) {
      keys.add(frame.cachedIframeGlMeta.imageKey);
    }
  }
  return keys;
}

function getFxlGlEvictionPolicy(extraPinnedKeys?: readonly string[]): ImageGlEvictionPolicy {
  const activeImageKeys = collectMountedSpreadGlKeys(activeFixedSpread);
  const visibleSections = getVisibleFixedSections();
  for (const secIdx of visibleSections) {
    const plan = fxlResolvedPlanMap.get(secIdx);
    if (plan) {
      activeImageKeys.add(fxlDirectImageKey(plan.imageHref));
    }
  }

  const neighborImageKeys = new Set<string>();
  const behindImageKeys = new Set<string>();
  const stepOptions = getFixedStepOptions();
  for (const dir of [lastTurnDirection, (-lastTurnDirection) as TurnDirection] as const) {
    const neighborPos = stepFixedSpreadPosition(fixedSpreads, targetFixedPosition, dir, stepOptions);
    const neighborSpread = fixedSpreads[neighborPos.spreadIndex];
    if (!neighborSpread) continue;
    const isBehind = dir !== lastTurnDirection;
    for (const secIdx of neighborSpread.indices) {
      const plan = fxlResolvedPlanMap.get(secIdx);
      if (plan) {
        const key = fxlDirectImageKey(plan.imageHref);
        if (!activeImageKeys.has(key)) {
          neighborImageKeys.add(key);
          if (isBehind) behindImageKeys.add(key);
        }
      }
    }
    for (const ready of fxlReadyHtmlSpreads.values()) {
      if (ready.spreadIndex !== neighborPos.spreadIndex) continue;
      for (const key of collectMountedSpreadGlKeys(ready)) {
        if (!activeImageKeys.has(key)) {
          neighborImageKeys.add(key);
          if (isBehind) behindImageKeys.add(key);
        }
      }
    }
  }

  const pinnedImageKeys = new Set<string>(fxlPinnedGlKeys);
  if (extraPinnedKeys) {
    for (const key of extraPinnedKeys) {
      pinnedImageKeys.add(key);
    }
  }

  return {
    pinnedImageKeys,
    activeImageKeys,
    neighborImageKeys,
    behindImageKeys,
  };
}

function disposeFxlGl(): void {
  fxlGlBuildSeq += 1;
  clearFxlGlTimers();
  fxlInFlightGlBuilds.clear();
  fxlPinnedGlKeys.clear();
  fxlGlTextureCache.clear();
  if (fxlGlRenderer) {
    fxlGlRenderer.dispose();
    fxlGlRenderer = null;
  }
  fxlGlActive = false;
  activeSpreadGlManaged = false;
  syncFxlGlModeClass(false);
}

function getFxlViewportMetrics(): {
  shellW: number;
  shellH: number;
  clientW: number;
  clientH: number;
  dpr: number;
} | null {
  if (!fxlViewportEl) return null;
  const vpRect = fxlViewportEl.getBoundingClientRect();
  if (vpRect.width <= 0 || vpRect.height <= 0) return null;
  const { width: clientW, height: clientH } = resolveOverlayViewportSize({
    rectWidth: vpRect.width,
    rectHeight: vpRect.height,
    clientLeft: fxlViewportEl.clientLeft,
    clientTop: fxlViewportEl.clientTop,
    clientWidth: fxlViewportEl.clientWidth,
    clientHeight: fxlViewportEl.clientHeight,
  });
  const shellW = Math.max(1, fxlViewportShellEl?.clientWidth || vpRect.width);
  const shellH = Math.max(1, fxlViewportShellEl?.clientHeight || vpRect.height);
  const dpr =
    Number.isFinite(window.devicePixelRatio) && window.devicePixelRatio > 0
      ? window.devicePixelRatio
      : 1;
  return { shellW, shellH, clientW, clientH, dpr };
}

const FXL_BLANK_GL_IMAGE_KEY = "fxl:blank:solid";
let cachedFxlBlankSolidCanvas: HTMLCanvasElement | null = null;

function getFxlBlankSolidCanvas(): HTMLCanvasElement {
  if (!cachedFxlBlankSolidCanvas) {
    const canvas = document.createElement("canvas");
    canvas.width = 1;
    canvas.height = 1;
    cachedFxlBlankSolidCanvas = canvas;
  }
  return cachedFxlBlankSolidCanvas;
}

function resolveIframeGlMeta(
  frame: Extract<MountedFixedFrame, { kind: "iframe" }>
): CachedIframeGlMeta | null {
  if (frame.cachedIframeGlMeta !== undefined) {
    if (!frame.cachedIframeGlMeta) return null;
    if (frame.cachedIframeGlMeta.isBlankSolid) {
      return frame.cachedIframeGlMeta;
    }
    const img = frame.cachedIframeGlMeta.image;
    if ("complete" in img && img.complete && img.naturalWidth > 0) {
      return frame.cachedIframeGlMeta;
    }
    return null;
  }
  if (frame.width <= 0 || frame.height <= 0) {
    frame.cachedIframeGlMeta = null;
    return null;
  }
  const doc = frame.iframeEl.contentDocument;
  if (!doc) return null;
  const imgs = doc.querySelectorAll("img");
  if (imgs.length === 0) {
    if (isFixedIframeDocumentVisuallyBlank(doc)) {
      const bgColor = resolveElementChainRgbColor([
        doc.body,
        doc.documentElement,
        frame.wrapperEl,
      ]);
      const meta: CachedIframeGlMeta = {
        eligible: true,
        isBlankSolid: true,
        imageKey: FXL_BLANK_GL_IMAGE_KEY,
        image: getFxlBlankSolidCanvas(),
        imgLocalLeft: 0,
        imgLocalTop: 0,
        imgLocalWidth: frame.width,
        imgLocalHeight: frame.height,
        objectFit: "fill",
        objectPosition: "50% 50%",
        bgColor,
      };
      frame.cachedIframeGlMeta = meta;
      return meta;
    }
    frame.cachedIframeGlMeta = null;
    return null;
  }
  if (imgs.length !== 1 || doc.querySelector("svg, canvas, video, table")) {
    frame.cachedIframeGlMeta = null;
    return null;
  }
  if ((doc.body?.textContent ?? "").trim().length > 0) {
    frame.cachedIframeGlMeta = null;
    return null;
  }
  const img = imgs[0];
  if (!img) {
    frame.cachedIframeGlMeta = null;
    return null;
  }
  if (!img.complete || img.naturalWidth <= 0 || img.naturalHeight <= 0) {
    return null;
  }
  const imgStyle = doc.defaultView?.getComputedStyle(img);
  if (!isAxisAlignedPositiveTransform(imgStyle?.transform)) {
    frame.cachedIframeGlMeta = null;
    return null;
  }
  const imgLocal = img.getBoundingClientRect();
  if (imgLocal.width <= 0 || imgLocal.height <= 0) {
    return null;
  }
  const bgColor = resolveElementChainRgbColor([
    img.parentElement,
    doc.body,
    doc.documentElement,
    frame.wrapperEl,
  ]);
  const meta: CachedIframeGlMeta = {
    eligible: true,
    imageKey: fxlIframeImageKey(frame.sectionIndex, img),
    image: img,
    imgLocalLeft: imgLocal.left,
    imgLocalTop: imgLocal.top,
    imgLocalWidth: imgLocal.width,
    imgLocalHeight: imgLocal.height,
    objectFit: imgStyle?.objectFit || "fill",
    objectPosition: imgStyle?.objectPosition || "50% 50%",
    bgColor,
  };
  frame.cachedIframeGlMeta = meta;
  return meta;
}

function resolveFixedFrameGlSlot(
  frame: MountedFixedFrame,
  layout: FixedFrameLayout,
  coverScale: number,
  slotIndex: 0 | 1,
  offsetX: number,
  offsetY: number,
  radii: [number, number, number, number]
): FixedFrameGlSlotDesc | null {
  if (frame.blank) return null;
  const cssWidth = layout.boxWidth;
  const cssHeight = layout.boxHeight;
  if (cssWidth <= 0 || cssHeight <= 0) return null;

  if (frame.kind === "image") {
    const source = frame.imageEntry.decodedImg;
    if (
      !source ||
      frame.imageEntry.naturalWidth <= 0 ||
      frame.imageEntry.naturalHeight <= 0 ||
      source.naturalWidth <= 0
    ) {
      return null;
    }
    const placement = computeDirectImageBoxPlacement(
      frame.width,
      frame.height,
      frame.imageEntry.naturalWidth,
      frame.imageEntry.naturalHeight,
      coverScale,
      frame.directPlan.align,
      frame.directPlan.sizing
    );
    const uvRect = computeDirectImageUvRect({
      wrapperLeft: 0,
      wrapperTop: 0,
      wrapperWidth: cssWidth,
      wrapperHeight: cssHeight,
      imgLeft: placement.leftPx,
      imgTop: 0,
      imgWidth: placement.widthPx,
      imgHeight: placement.heightPx,
      naturalWidth: frame.imageEntry.naturalWidth,
      naturalHeight: frame.imageEntry.naturalHeight,
      objectFit: placement.objectFit || "fill",
      objectPosition: "50% 50%",
    });
    const bgColor = (frame.cachedBgColor ??= resolveElementRgbColor(frame.wrapperEl));
    return {
      sectionIndex: frame.sectionIndex,
      imageKey: fxlDirectImageKey(frame.directPlan.imageHref),
      source,
      naturalWidth: frame.imageEntry.naturalWidth,
      naturalHeight: frame.imageEntry.naturalHeight,
      uvRect,
      bgColor,
      offsetX,
      offsetY,
      cssWidth,
      cssHeight,
      radii,
      slotIndex,
    };
  }

  if (frame.kind === "iframe") {
    // Keep iframe DOM visible whenever search highlights are active so `<mark>` tags stay crisp.
    if (epubSearchQuery.trim().length > 0) return null;
    const meta = resolveIframeGlMeta(frame);
    if (!meta) return null;
    if (meta.isBlankSolid) {
      return {
        sectionIndex: frame.sectionIndex,
        imageKey: meta.imageKey,
        source: meta.image,
        naturalWidth: 1,
        naturalHeight: 1,
        uvRect: { x: 0, y: 0, w: 1, h: 1 },
        bgColor: meta.bgColor,
        offsetX,
        offsetY,
        cssWidth,
        cssHeight,
        radii,
        slotIndex,
      };
    }
    const imgEl = meta.image as HTMLImageElement;
    const uvRect = computeDirectImageUvRect({
      wrapperLeft: 0,
      wrapperTop: 0,
      wrapperWidth: cssWidth,
      wrapperHeight: cssHeight,
      imgLeft: meta.imgLocalLeft * coverScale,
      imgTop: meta.imgLocalTop * coverScale,
      imgWidth: meta.imgLocalWidth * coverScale,
      imgHeight: meta.imgLocalHeight * coverScale,
      naturalWidth: imgEl.naturalWidth,
      naturalHeight: imgEl.naturalHeight,
      objectFit: meta.objectFit,
      objectPosition: meta.objectPosition,
    });
    return {
      sectionIndex: frame.sectionIndex,
      imageKey: meta.imageKey,
      source: imgEl,
      naturalWidth: imgEl.naturalWidth,
      naturalHeight: imgEl.naturalHeight,
      uvRect,
      bgColor: meta.bgColor,
      offsetX,
      offsetY,
      cssWidth,
      cssHeight,
      radii,
      slotIndex,
    };
  }

  return null;
}

function buildFixedSpreadGlDescriptor(mounted: MountedFixedSpread): FixedSpreadGlDescriptor | null {
  const metrics = computeFixedSpreadBoxMetrics(mounted);
  if (!metrics) return null;

  if (metrics.kind === "center") {
    const slot = resolveFixedFrameGlSlot(
      metrics.frame,
      metrics.layout,
      metrics.layout.coverScale,
      0,
      0,
      0,
      computeGlCornerRadii(false, 0, IMAGE_GL_CORNER_RADIUS_PX)
    );
    if (!slot) return null;
    return {
      stageWidth: metrics.spreadWidth,
      stageHeight: metrics.spreadHeight,
      isSpread: false,
      isUniformSpread: false,
      hasGutter: false,
      gutterHalfWidthCss: 0,
      slots: [slot],
    };
  }

  const { left, right, targetFrame, portrait, isPaired, leftLayout, rightLayout, sharedCoverScale } =
    metrics;
  if (portrait) {
    if (targetFrame.blank) return null;
    const layout = targetFrame === left ? leftLayout : rightLayout;
    const slot = resolveFixedFrameGlSlot(
      targetFrame,
      layout,
      layout.coverScale,
      0,
      0,
      0,
      computeGlCornerRadii(false, 0, IMAGE_GL_CORNER_RADIUS_PX)
    );
    if (!slot) return null;
    return {
      stageWidth: metrics.spreadWidth,
      stageHeight: metrics.spreadHeight,
      isSpread: false,
      isUniformSpread: false,
      hasGutter: false,
      gutterHalfWidthCss: 0,
      slots: [slot],
    };
  }

  if (!isPaired) {
    const soloIsLeft = !left.blank && right.blank;
    const soloFrame = soloIsLeft ? left : !right.blank && left.blank ? right : null;
    if (!soloFrame) return null;
    const soloLayout = soloIsLeft ? leftLayout : rightLayout;
    const offsetX = soloIsLeft ? 0 : leftLayout.boxWidth;
    const offsetY = (metrics.spreadHeight - soloLayout.boxHeight) * 0.5;
    const slot = resolveFixedFrameGlSlot(
      soloFrame,
      soloLayout,
      soloLayout.coverScale,
      0,
      offsetX,
      offsetY,
      computeGlCornerRadii(false, 0, IMAGE_GL_CORNER_RADIUS_PX)
    );
    if (!slot) return null;
    return {
      stageWidth: metrics.spreadWidth,
      stageHeight: metrics.spreadHeight,
      isSpread: false,
      isUniformSpread: false,
      hasGutter: false,
      gutterHalfWidthCss: 0,
      slots: [slot],
    };
  }

  const leftCoverScale = sharedCoverScale ?? leftLayout.coverScale;
  const rightCoverScale = sharedCoverScale ?? rightLayout.coverScale;
  const leftSlot = resolveFixedFrameGlSlot(
    left,
    leftLayout,
    leftCoverScale,
    0,
    0,
    (metrics.spreadHeight - leftLayout.boxHeight) * 0.5,
    computeGlCornerRadii(true, 0, IMAGE_GL_CORNER_RADIUS_PX)
  );
  const rightSlot = resolveFixedFrameGlSlot(
    right,
    rightLayout,
    rightCoverScale,
    1,
    leftLayout.boxWidth,
    (metrics.spreadHeight - rightLayout.boxHeight) * 0.5,
    computeGlCornerRadii(true, 1, IMAGE_GL_CORNER_RADIUS_PX)
  );
  if (!leftSlot || !rightSlot) return null;
  const isUniformSpread = Math.abs(leftLayout.boxHeight - rightLayout.boxHeight) <= 1;
  return {
    stageWidth: metrics.spreadWidth,
    stageHeight: metrics.spreadHeight,
    isSpread: true,
    isUniformSpread,
    hasGutter: fixedGutterEnabled && isPaired,
    gutterHalfWidthCss: IMAGE_GL_GUTTER_HALF_WIDTH_PX,
    slots: [leftSlot, rightSlot],
  };
}

function getFxlPreferredTier(desc: FixedSpreadGlDescriptor): ImageTextureTier {
  const dpr =
    Number.isFinite(window.devicePixelRatio) && window.devicePixelRatio > 0
      ? window.devicePixelRatio
      : 1;
  for (const slot of desc.slots) {
    const fitEntry = fxlGlTextureCache.get(slot.imageKey, "fit");
    const tier = selectImageTextureTier({
      isFitMode: fxlFitPage,
      zoomMultiplier: fxlZoomMultiplier,
      slotPhysWidth: Math.max(1, slot.cssWidth) * dpr,
      slotPhysHeight: Math.max(1, slot.cssHeight) * dpr,
      fitTexWidth: fitEntry?.width,
      fitTexHeight: fitEntry?.height,
      naturalWidth: slot.naturalWidth,
      naturalHeight: slot.naturalHeight,
      uvRect: slot.uvRect,
    });
    if (tier === "full") return "full";
  }
  return "fit";
}

function uploadFxlSyncFallbackTexture(slot: FixedFrameGlSlotDesc) {
  if (!fxlGlActive || !fxlGlRenderer || fxlGlRenderer.isContextLost()) return undefined;
  const existing = fxlGlTextureCache.getBestAvailable(slot.imageKey, "fit");
  if (existing) return existing;

  const maxTex = fxlGlRenderer.getMaxTextureSize();
  const sourceReady =
    "naturalWidth" in slot.source ? slot.source.naturalWidth > 0 : slot.source.width > 0;
  if (slot.naturalWidth > maxTex || slot.naturalHeight > maxTex || !sourceReady) {
    return undefined;
  }
  const dpr =
    Number.isFinite(window.devicePixelRatio) && window.devicePixelRatio > 0
      ? window.devicePixelRatio
      : 1;
  const target = computeFitTextureTargetSize({
    naturalWidth: slot.naturalWidth,
    naturalHeight: slot.naturalHeight,
    slotCssWidth: slot.cssWidth,
    slotCssHeight: slot.cssHeight,
    dpr,
    uvRect: slot.uvRect,
    maxTextureSize: maxTex,
  });
  const tex = fxlGlRenderer.uploadTextureFromSource(slot.source, {
    width: slot.naturalWidth,
    height: slot.naturalHeight,
    generateMipmaps: !target.isFullRes,
  });
  if (!tex) return undefined;
  return fxlGlTextureCache.put(
    {
      imageKey: slot.imageKey,
      tier: target.isFullRes ? "fit" : "full",
      texture: tex,
      width: slot.naturalWidth,
      height: slot.naturalHeight,
      hasMipmaps: !target.isFullRes,
      isFullRes: true,
    },
    getFxlGlEvictionPolicy()
  );
}

async function ensureFxlSlotGlTexture(
  docId: number,
  slot: FixedFrameGlSlotDesc,
  tier: ImageTextureTier
): Promise<WebGLTexture | null> {
  if (!fxlGlActive || !fxlGlRenderer || fxlGlRenderer.isContextLost()) return null;
  if (docId !== activeDocId || docId !== openedDocId) return null;

  const maxTex = fxlGlRenderer.getMaxTextureSize();
  const dpr =
    Number.isFinite(window.devicePixelRatio) && window.devicePixelRatio > 0
      ? window.devicePixelRatio
      : 1;

  const fitTarget = computeFitTextureTargetSize({
    naturalWidth: slot.naturalWidth,
    naturalHeight: slot.naturalHeight,
    slotCssWidth: slot.cssWidth,
    slotCssHeight: slot.cssHeight,
    dpr,
    uvRect: slot.uvRect,
    maxTextureSize: maxTex,
  });

  if (tier === "fit") {
    const existing = fxlGlTextureCache.get(slot.imageKey, "fit");
    if (
      existing &&
      !shouldRefreshFitTexture(existing.width, existing.height, fitTarget.width, fitTarget.height)
    ) {
      return existing.texture;
    }
  } else {
    const existingFit = fxlGlTextureCache.get(slot.imageKey, "fit");
    if (existingFit?.isFullRes) {
      return existingFit.texture;
    }
    const existingFull = fxlGlTextureCache.get(slot.imageKey, "full");
    if (existingFull) {
      return existingFull.texture;
    }
  }

  const fullTarget = computeFitTextureTargetSize({
    naturalWidth: slot.naturalWidth,
    naturalHeight: slot.naturalHeight,
    slotCssWidth: slot.naturalWidth,
    slotCssHeight: slot.naturalHeight,
    dpr: 1,
    maxTextureSize: maxTex,
  });
  const target = tier === "fit" ? fitTarget : fullTarget;
  const myBuildSeq = fxlGlBuildSeq;
  const buildKey = `${docId}:${myBuildSeq}:${slot.imageKey}:${tier}:${target.width}x${target.height}`;
  const inFlight = fxlInFlightGlBuilds.get(buildKey);
  if (inFlight) return inFlight;

  let buildPromise: Promise<WebGLTexture | null> | null = null;
  buildPromise = (async (): Promise<WebGLTexture | null> => {
    let scaledBitmap: ImageBitmap | null = null;
    try {
      if (
        !fxlGlActive ||
        !fxlGlRenderer ||
        fxlGlRenderer.isContextLost() ||
        docId !== activeDocId ||
        docId !== openedDocId ||
        myBuildSeq !== fxlGlBuildSeq
      ) {
        return null;
      }

      const needsResize = target.width < slot.naturalWidth || target.height < slot.naturalHeight;
      let uploadSource: ImageBitmap | HTMLImageElement | HTMLCanvasElement = slot.source;
      let uploadW = slot.naturalWidth;
      let uploadH = slot.naturalHeight;

      if (needsResize) {
        scaledBitmap = await createScaledImageBitmap(slot.source, target.width, target.height);
        if (
          !fxlGlActive ||
          !fxlGlRenderer ||
          fxlGlRenderer.isContextLost() ||
          docId !== activeDocId ||
          docId !== openedDocId ||
          myBuildSeq !== fxlGlBuildSeq
        ) {
          return null;
        }
        if (scaledBitmap) {
          uploadSource = scaledBitmap;
          uploadW = scaledBitmap.width;
          uploadH = scaledBitmap.height;
        } else if (slot.naturalWidth > maxTex || slot.naturalHeight > maxTex) {
          return null;
        }
      }

      const generateMipmaps = tier === "full";
      const texture = fxlGlRenderer.uploadTextureFromSource(uploadSource, {
        width: uploadW,
        height: uploadH,
        generateMipmaps,
      });
      if (!texture) return null;

      fxlGlTextureCache.put(
        {
          imageKey: slot.imageKey,
          tier,
          texture,
          width: uploadW,
          height: uploadH,
          hasMipmaps: generateMipmaps,
          isFullRes: target.isFullRes,
        },
        getFxlGlEvictionPolicy()
      );
      return texture;
    } finally {
      if (scaledBitmap) {
        scaledBitmap.close();
      }
      if (fxlInFlightGlBuilds.get(buildKey) === buildPromise) {
        fxlInFlightGlBuilds.delete(buildKey);
      }
    }
  })();

  fxlInFlightGlBuilds.set(buildKey, buildPromise);
  return buildPromise;
}

async function ensureFixedSpreadGlTextures(
  docId: number,
  desc: FixedSpreadGlDescriptor,
  tier: ImageTextureTier
): Promise<boolean> {
  if (!fxlGlActive || desc.slots.length === 0) return false;
  const results = await Promise.all(
    desc.slots.map((slot) => ensureFxlSlotGlTexture(docId, slot, tier))
  );
  return results.every((t) => t !== null);
}

function buildFxlGlRowFromDescriptor(
  desc: FixedSpreadGlDescriptor,
  stageX: number,
  stageY: number,
  stageW: number,
  stageH: number,
  preferredTier: ImageTextureTier,
  allowSyncFallback: boolean
): ImageGlRowDraw {
  const slotRects = computeGlSlotRects({
    stageX,
    stageY,
    stageWidth: stageW,
    stageHeight: stageH,
    baseStageWidth: desc.stageWidth,
    baseStageHeight: desc.stageHeight,
    slots: desc.slots.map((slot) => ({
      slotIndex: slot.slotIndex,
      offsetX: slot.offsetX,
      offsetY: slot.offsetY,
      cssWidth: slot.cssWidth,
      cssHeight: slot.cssHeight,
    })),
  });
  const slots: ImageGlSlotDraw[] = desc.slots.map((slot, idx) => {
    const rect = slotRects[idx]!;
    let texEntry = fxlGlTextureCache.getBestAvailable(slot.imageKey, preferredTier);
    if (!texEntry && allowSyncFallback) {
      texEntry = uploadFxlSyncFallbackTexture(slot);
    }
    return {
      slotIndex: slot.slotIndex,
      x: rect.x,
      y: rect.y,
      width: rect.width,
      height: rect.height,
      radii: slot.radii,
      texture: texEntry?.texture ?? null,
      uvRect: slot.uvRect,
      bgColor: slot.bgColor,
    };
  });
  return {
    isSpread: desc.isSpread,
    isUniformSpread: desc.isUniformSpread,
    hasGutter: desc.hasGutter,
    gutterHalfWidthCss: desc.gutterHalfWidthCss,
    slots,
  };
}

function renderFixedSpreadGlFrame(overrideMetrics?: ZoomCameraVisualMetrics): void {
  if (!fxlGlActive || !fxlGlRenderer || fxlGlRenderer.isContextLost()) {
    activeSpreadGlManaged = false;
    syncFxlGlModeClass(false);
    return;
  }
  if (!isEpubActive() || !currentIsFixedLayout || !activeFixedSpread || !fxlViewportEl) {
    activeSpreadGlManaged = false;
    syncFxlGlModeClass(false);
    fxlGlRenderer.clear();
    return;
  }

  const desc = buildFixedSpreadGlDescriptor(activeFixedSpread);
  if (!desc) {
    activeSpreadGlManaged = false;
    syncFxlGlModeClass(false);
    fxlGlRenderer.clear();
    return;
  }

  const metrics = getFxlViewportMetrics();
  if (!metrics) {
    activeSpreadGlManaged = false;
    syncFxlGlModeClass(false);
    fxlGlRenderer.clear();
    return;
  }

  activeSpreadGlManaged = true;
  syncFxlGlModeClass(true);

  const hasHScroll =
    !fxlViewportEl.classList.contains("is-fit-lock") && !fxlViewportEl.classList.contains("is-fit-x");
  const hasVScroll =
    !fxlViewportEl.classList.contains("is-fit-lock") && !fxlViewportEl.classList.contains("is-fit-y");
  const origin = overrideMetrics
    ? { x: overrideMetrics.stageX, y: overrideMetrics.stageY }
    : computeGlStageOrigin({
        clientWidth: metrics.clientW,
        clientHeight: metrics.clientH,
        scrollLeft: fxlViewportEl.scrollLeft,
        scrollTop: fxlViewportEl.scrollTop,
        stageWidth: desc.stageWidth,
        stageHeight: desc.stageHeight,
        viewportPadding: FXL_VIEWPORT_PADDING_PX,
        fitsEntirely: fxlFitPage,
        hasHScroll,
        hasVScroll,
      });
  const stageW = overrideMetrics ? overrideMetrics.stageW : desc.stageWidth;
  const stageH = overrideMetrics ? overrideMetrics.stageH : desc.stageHeight;
  const preferredTier = getFxlPreferredTier(desc);
  const row = buildFxlGlRowFromDescriptor(
    desc,
    origin.x,
    origin.y,
    stageW,
    stageH,
    preferredTier,
    true
  );
  fxlGlRenderer.render({
    cssWidth: metrics.shellW,
    cssHeight: metrics.shellH,
    clientWidth: metrics.clientW,
    clientHeight: metrics.clientH,
    dpr: metrics.dpr,
    row,
    transition: null,
  });
}

function renderFxlGlTransitionFrame(transition: ImageGlTurnTransition): boolean {
  if (!fxlGlActive || !fxlGlRenderer || fxlGlRenderer.isContextLost()) return false;
  const metrics = getFxlViewportMetrics();
  if (!metrics) return false;
  fxlGlRenderer.render({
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

function syncActiveFixedSpreadGl(): void {
  if (!fxlGlActive || !fxlGlRenderer || fxlGlRenderer.isContextLost()) {
    activeSpreadGlManaged = false;
    syncFxlGlModeClass(false);
    return;
  }
  renderFixedSpreadGlFrame();
  if (!activeSpreadGlManaged || !activeFixedSpread || openedDocId <= 0) return;
  const docId = openedDocId;
  const desc = buildFixedSpreadGlDescriptor(activeFixedSpread);
  if (!desc) return;
  const preferredTier = getFxlPreferredTier(desc);
  void ensureFixedSpreadGlTextures(docId, desc, preferredTier).then((ok) => {
    if (ok && docId === activeDocId && docId === openedDocId && fxlGlActive && !epubTurnAnimator.isActive() && !epubInteractiveAbort) {
      renderFixedSpreadGlFrame();
    }
  });
}

function scheduleFxlGlZoomPromote(docId: number): void {
  if (!fxlGlActive || !fxlGlRenderer || !activeFixedSpread || docId <= 0) return;
  if (fxlGlZoomPromoteTimer !== null) {
    window.clearTimeout(fxlGlZoomPromoteTimer);
  }
  fxlGlZoomPromoteTimer = window.setTimeout(() => {
    fxlGlZoomPromoteTimer = null;
    if (
      !fxlGlActive ||
      !fxlGlRenderer ||
      fxlGlRenderer.isContextLost() ||
      !isEpubActive() ||
      !currentIsFixedLayout ||
      !activeFixedSpread ||
      docId !== activeDocId ||
      docId !== openedDocId ||
      fxlZoomCamera.isActive()
    ) {
      return;
    }
    const desc = buildFixedSpreadGlDescriptor(activeFixedSpread);
    if (!desc) return;
    const tier = getFxlPreferredTier(desc);
    void ensureFixedSpreadGlTextures(docId, desc, tier).then((ok) => {
      if (ok && docId === activeDocId && docId === openedDocId && fxlGlActive && !epubTurnAnimator.isActive() && !epubInteractiveAbort) {
        renderFixedSpreadGlFrame();
      }
    });
  }, 90);
}

function scheduleFxlGlResizeRefresh(docId: number): void {
  if (!fxlGlActive || !fxlGlRenderer || !activeFixedSpread || docId <= 0) return;
  if (fxlGlResizeRefreshTimer !== null) {
    window.clearTimeout(fxlGlResizeRefreshTimer);
  }
  fxlGlResizeRefreshTimer = window.setTimeout(() => {
    fxlGlResizeRefreshTimer = null;
    if (
      !fxlGlActive ||
      !fxlGlRenderer ||
      fxlGlRenderer.isContextLost() ||
      !isEpubActive() ||
      !currentIsFixedLayout ||
      !activeFixedSpread ||
      docId !== activeDocId ||
      docId !== openedDocId ||
      fxlZoomCamera.isActive()
    ) {
      return;
    }
    const desc = buildFixedSpreadGlDescriptor(activeFixedSpread);
    if (!desc) return;
    const tier = getFxlPreferredTier(desc);
    void ensureFixedSpreadGlTextures(docId, desc, tier).then((ok) => {
      if (ok && docId === activeDocId && docId === openedDocId && fxlGlActive && !epubTurnAnimator.isActive() && !epubInteractiveAbort) {
        renderFixedSpreadGlFrame();
      }
    });
  }, 150);
}

async function prewarmFxlDirectNeighborGlTextures(
  docId: number,
  spreadIndex: number,
  side: FixedSpreadSide
): Promise<void> {
  if (!fxlGlActive || !fxlGlRenderer || fxlGlRenderer.isContextLost() || !currentBook) return;
  if (docId !== activeDocId || docId !== openedDocId) return;
  const spread = fixedSpreads[spreadIndex];
  if (!spread) return;

  const { width: availW, height: availH } = resolveZoomReferenceBounds(
    fxlFitPage,
    getFixedAvailableSize(),
    lockedFixedBounds
  );
  const portrait = isFixedPortraitMode();
  const dpr = window.devicePixelRatio || 1;
  const plans = await Promise.all(spread.indices.map((idx) => getFxlSectionPlan(docId, idx)));
  if (docId !== activeDocId || docId !== openedDocId || !fxlGlActive) return;

  for (let i = 0; i < spread.indices.length; i += 1) {
    const idx = spread.indices[i];
    const plan = plans[i];
    if (!plan) continue;
    const entry = fxlDirectImageCache.get(plan.imageHref);
    if (!entry || entry.naturalWidth <= 0 || entry.naturalHeight <= 0) continue;

    const totalW = spread.center !== undefined || portrait ? plan.width : Math.max(1, plan.width * 2);
    const baseScale = Math.max(0.05, Math.min(availW / totalW, availH / Math.max(1, plan.height)));
    const scale = fxlFitPage ? baseScale : clamp(baseScale * fxlZoomMultiplier, 0.05, 8.0);
    const frameLayout = computeFixedFrameLayout(plan.width, plan.height, scale, dpr);
    const slotW = frameLayout.boxWidth;
    const slotH = frameLayout.boxHeight;
    const placement = computeDirectImageBoxPlacement(
      plan.width,
      plan.height,
      entry.naturalWidth,
      entry.naturalHeight,
      frameLayout.coverScale,
      plan.align,
      plan.sizing
    );
    const uvRect = computeDirectImageUvRect({
      wrapperLeft: 0,
      wrapperTop: 0,
      wrapperWidth: slotW,
      wrapperHeight: slotH,
      imgLeft: placement.leftPx,
      imgTop: 0,
      imgWidth: placement.widthPx,
      imgHeight: placement.heightPx,
      naturalWidth: entry.naturalWidth,
      naturalHeight: entry.naturalHeight,
      objectFit: placement.objectFit || "fill",
      objectPosition: "50% 50%",
    });
    const imageKey = fxlDirectImageKey(plan.imageHref);
    const slot: FixedFrameGlSlotDesc = {
      sectionIndex: idx,
      imageKey,
      source: entry.decodedImg,
      naturalWidth: entry.naturalWidth,
      naturalHeight: entry.naturalHeight,
      uvRect,
      bgColor: [1, 1, 1],
      offsetX: 0,
      offsetY: 0,
      cssWidth: slotW,
      cssHeight: slotH,
      radii: computeGlCornerRadii(false, side === "right" ? 1 : 0, IMAGE_GL_CORNER_RADIUS_PX),
      slotIndex: 0,
    };
    await ensureFxlSlotGlTexture(docId, slot, "fit");
    if (docId !== activeDocId || docId !== openedDocId || !fxlGlActive) return;
  }
}

function scheduleFxlNeighborGlPrewarm(docId: number, basePos: FixedSpreadPosition): void {
  if (!fxlGlActive || !fxlGlRenderer || fxlGlRenderer.isContextLost() || !currentBook) return;
  const stepOptions = getFixedStepOptions();
  const aheadPos = stepFixedSpreadPosition(fixedSpreads, basePos, lastTurnDirection, stepOptions);
  const behindPos = stepFixedSpreadPosition(
    fixedSpreads,
    basePos,
    (-lastTurnDirection) as TurnDirection,
    stepOptions
  );
  const targets: FixedSpreadPosition[] = [];
  if (aheadPos.spreadIndex !== basePos.spreadIndex || aheadPos.side !== basePos.side) {
    targets.push(aheadPos);
  }
  if (
    (behindPos.spreadIndex !== basePos.spreadIndex || behindPos.side !== basePos.side) &&
    behindPos.spreadIndex !== aheadPos.spreadIndex
  ) {
    targets.push(behindPos);
  }

  void (async () => {
    for (const pos of targets) {
      if (docId !== activeDocId || docId !== openedDocId || !fxlGlActive) return;
      let readyMatch: MountedFixedSpread | undefined;
      for (const ready of fxlReadyHtmlSpreads.values()) {
        if (ready.spreadIndex === pos.spreadIndex) {
          readyMatch = ready;
          break;
        }
      }
      if (readyMatch) {
        const readyDesc = buildFixedSpreadGlDescriptor(readyMatch);
        if (readyDesc) {
          await ensureFixedSpreadGlTextures(docId, readyDesc, "fit");
          continue;
        }
      }
      await prewarmFxlDirectNeighborGlTextures(docId, pos.spreadIndex, pos.side);
    }
  })();
}

function ensureFxlGlRenderer(): ImageWebGlRenderer | null {
  if (fxlGlDisableForSession || !fxlGlCanvasEl) return null;
  if (fxlGlRenderer && !fxlGlRenderer.isContextLost()) {
    fxlGlActive = true;
    return fxlGlRenderer;
  }
  if (fxlGlRenderer && fxlGlRenderer.isContextLost()) {
    return null;
  }

  const renderer = createImageWebGlRenderer(fxlGlCanvasEl, {
    onContextLost: () => {
      fxlGlBuildSeq += 1;
      clearFxlGlTimers();
      fxlInFlightGlBuilds.clear();
      fxlPinnedGlKeys.clear();
      fxlGlTextureCache.clear();
      fxlGlActive = false;
      activeSpreadGlManaged = false;
      cancelEpubFxlTurnAnimation("cancel");
      syncFxlGlModeClass(false);
    },
    onContextRestored: (restored) => {
      if (!restored) {
        fxlGlDisableForSession = true;
        fxlGlActive = false;
        activeSpreadGlManaged = false;
        fxlGlRenderer?.dispose();
        fxlGlRenderer = null;
        syncFxlGlModeClass(false);
        return;
      }
      fxlGlActive = true;
      if (isEpubActive() && currentIsFixedLayout && activeFixedSpread) {
        syncActiveFixedSpreadGl();
        scheduleFxlNeighborGlPrewarm(openedDocId, targetFixedPosition);
      } else {
        syncFxlGlModeClass(false);
      }
    },
  });

  if (!renderer) {
    fxlGlDisableForSession = true;
    fxlGlActive = false;
    activeSpreadGlManaged = false;
    syncFxlGlModeClass(false);
    return null;
  }

  fxlGlRenderer = renderer;
  fxlGlActive = true;
  return renderer;
}

function toggleActiveEpubGutter(): void {
  if (!canToggleEpubGutter()) return;
  if (currentIsFixedLayout) {
    fixedGutterEnabled = !fixedGutterEnabled;
    activeFixedSpread?.rootEl.classList.toggle(
      "has-gutter",
      fixedGutterEnabled && isCurrentFixedSpreadPaired()
    );
    syncActiveFixedSpreadGl();
    if (currentBook) {
      updateThumbnailStripLayout({
        items: buildEpubFixedThumbItems(),
        activePages: getVisibleFixedSections(),
        readingDirection: currentBook.dir === "rtl" ? "rtl" : "ltr",
        gutterEnabled: fixedGutterEnabled,
      });
    }
    updateControls();
  } else {
    toggleBookGutterEnabled();
  }
}

function getFixedAvailableSize(): { width: number; height: number } {
  const vw =
    fxlViewportEl?.offsetWidth || fxlViewportEl?.clientWidth || stageEl?.clientWidth || 800;
  const vh =
    fxlViewportEl?.offsetHeight || fxlViewportEl?.clientHeight || stageEl?.clientHeight || 600;
  return {
    width: Math.max(120, Math.floor(vw - FXL_VIEWPORT_PADDING_PX)),
    height: Math.max(120, Math.floor(vh - FXL_VIEWPORT_PADDING_PX)),
  };
}

function captureCurrentFixedZoomBounds(): LockedFixedZoomBounds {
  const available = getFixedAvailableSize();
  const win = getWindowViewportSize();
  return {
    width: available.width,
    height: available.height,
    portrait: !getTwoPageMode() && !isSquareOrLandscapeWindow(win.width, win.height),
  };
}

type FixedSpreadBoxMetrics =
  | {
      kind: "center";
      frame: MountedFixedFrame;
      layout: FixedFrameLayout;
      spreadWidth: number;
      spreadHeight: number;
    }
  | {
      kind: "pair";
      left: MountedFixedFrame;
      right: MountedFixedFrame;
      targetFrame: MountedFixedFrame;
      portrait: boolean;
      isPaired: boolean;
      leftLayout: FixedFrameLayout;
      rightLayout: FixedFrameLayout;
      sharedCoverScale: number | undefined;
      spreadWidth: number;
      spreadHeight: number;
    };

function computeFixedSpreadBoxMetrics(mounted: MountedFixedSpread): FixedSpreadBoxMetrics | null {
  if (!fxlViewportEl || !currentIsFixedLayout) return null;

  const { width: availW, height: availH } = resolveZoomReferenceBounds(
    fxlFitPage,
    getFixedAvailableSize(),
    lockedFixedBounds
  );
  const portrait = isFixedPortraitMode();
  const dpr = window.devicePixelRatio || 1;

  const scaleToFit = (w: number, h: number): number =>
    Math.max(0.05, Math.min(availW / Math.max(1, w), availH / Math.max(1, h)));

  const computeEffectiveScale = (fitScale: number): number =>
    fxlFitPage ? fitScale : clamp(fitScale * fxlZoomMultiplier, 0.05, 8.0);

  if (mounted.center) {
    const frame = mounted.center;
    const scale = computeEffectiveScale(scaleToFit(frame.width, frame.height));
    const layout = computeFixedFrameLayout(frame.width, frame.height, scale, dpr);
    return {
      kind: "center",
      frame,
      layout,
      spreadWidth: layout.renderWidth,
      spreadHeight: layout.boxHeight,
    };
  }

  const left = mounted.left;
  const right = mounted.right;
  if (!left || !right) return null;

  const targetFrame = mounted.side === "left" ? left : right;
  const fitScale = portrait
    ? scaleToFit(targetFrame.width, targetFrame.height)
    : scaleToFit(left.width + right.width, Math.max(left.height, right.height));
  const scale = computeEffectiveScale(fitScale);
  const isPaired = !portrait && !left.blank && !right.blank;

  // Give the left frame a 1px right backing strip under `.is-right` (paired with `margin-left: -1px`)
  // so fractional-DPI compositing at the shared seam never lets the dark backdrop bleed through.
  const leftLayout = computeFixedFrameLayout(
    left.width,
    left.height,
    scale,
    dpr,
    isPaired ? FXL_SEAM_OVERLAP_PX : 0
  );
  const rightLayout = computeFixedFrameLayout(right.width, right.height, scale, dpr, 0);
  // Keep equal-height paired pages on one shared zoom factor so spread art stays aligned vertically.
  const sharedCoverScale =
    isPaired && Math.abs(left.height - right.height) <= 1
      ? Math.max(leftLayout.coverScale, rightLayout.coverScale)
      : undefined;

  const spreadWidth = portrait
    ? targetFrame === left
      ? leftLayout.renderWidth
      : rightLayout.renderWidth
    : leftLayout.boxWidth + rightLayout.boxWidth;
  const spreadHeight = portrait
    ? targetFrame === left
      ? leftLayout.boxHeight
      : rightLayout.boxHeight
    : Math.max(leftLayout.boxHeight, rightLayout.boxHeight);

  return {
    kind: "pair",
    left,
    right,
    targetFrame,
    portrait,
    isPaired,
    leftLayout,
    rightLayout,
    sharedCoverScale,
    spreadWidth,
    spreadHeight,
  };
}

function computeFixedSpreadTargetSize(
  mounted: MountedFixedSpread
): { width: number; height: number } | null {
  const metrics = computeFixedSpreadBoxMetrics(mounted);
  if (!metrics) return null;
  return { width: metrics.spreadWidth, height: metrics.spreadHeight };
}

function layoutFixedSpread(
  mounted: MountedFixedSpread,
  options?: { preserveCenterOnResize?: boolean; applyViewportAxes?: boolean; skipGlRender?: boolean }
): void {
  if (!fxlViewportEl || !currentIsFixedLayout) return;
  const metrics = computeFixedSpreadBoxMetrics(mounted);
  if (!metrics) return;

  if (options?.applyViewportAxes ?? true) {
    const vpOuterW = fxlViewportEl.offsetWidth || fxlViewportEl.clientWidth;
    const vpOuterH = fxlViewportEl.offsetHeight || fxlViewportEl.clientHeight;
    const axes = computeViewportFitAxes(
      vpOuterW,
      vpOuterH,
      metrics.spreadWidth,
      metrics.spreadHeight,
      getScrollbarThickness(),
      fxlFitPage
    );
    if (options?.preserveCenterOnResize && !fxlFitPage) {
      fxlScrollTracker.applyAxesForResize(
        axes,
        metrics.spreadWidth,
        metrics.spreadHeight,
        FXL_VIEWPORT_PADDING_PX
      );
    } else {
      fxlScrollTracker.applyAxesImmediate(axes);
    }
  }

  const applyFrameLayout = (
    frame: MountedFixedFrame,
    layout: FixedFrameLayout,
    coverScale = layout.coverScale
  ): void => {
    frame.wrapperEl.style.width = `${layout.renderWidth}px`;
    frame.wrapperEl.style.height = `${layout.boxHeight}px`;
    if (frame.kind === "iframe") {
      frame.iframeEl.style.width = `${frame.width}px`;
      frame.iframeEl.style.height = `${frame.height}px`;
      frame.iframeEl.style.transform = `scale(${coverScale})`;
    } else if (frame.kind === "image") {
      const placement = computeDirectImageBoxPlacement(
        frame.width,
        frame.height,
        frame.imageEntry.naturalWidth,
        frame.imageEntry.naturalHeight,
        coverScale,
        frame.directPlan.align,
        frame.directPlan.sizing
      );
      frame.imgEl.style.left = `${placement.leftPx}px`;
      frame.imgEl.style.width = `${placement.widthPx}px`;
      frame.imgEl.style.height = `${placement.heightPx}px`;
      frame.imgEl.style.objectFit = placement.objectFit;
    }
  };

  if (metrics.kind === "center") {
    mounted.rootEl.classList.remove("is-uniform-spread", "has-gutter");
    metrics.frame.wrapperEl.className = "epub-fxl-frame-wrap is-solo";
    metrics.frame.wrapperEl.style.display = "block";
    applyFrameLayout(metrics.frame, metrics.layout);
    if (metrics.frame.kind === "iframe") {
      metrics.frame.iframeEl.style.display = "block";
    } else if (metrics.frame.kind === "image") {
      metrics.frame.imgEl.style.display = "block";
    }
    updateFixedViewportCursorClasses();
    if (!options?.skipGlRender && mounted === activeFixedSpread) {
      syncActiveFixedSpreadGl();
    }
    return;
  }

  const { left, right, targetFrame, portrait, isPaired, leftLayout, rightLayout, sharedCoverScale } =
    metrics;

  const applySideFrame = (
    frame: MountedFixedFrame,
    sideName: "left" | "right",
    partnerBlank: boolean,
    layout: FixedFrameLayout,
    coverScale: number
  ): void => {
    const hideForPortrait = portrait && frame !== targetFrame;
    const shapeClass = frame.blank
      ? "is-blank"
      : portrait || partnerBlank
        ? "is-solo"
        : sideName === "left"
          ? "is-left"
          : "is-right";
    frame.wrapperEl.className = `epub-fxl-frame-wrap ${shapeClass}`;
    frame.wrapperEl.style.display = hideForPortrait ? "none" : "block";
    applyFrameLayout(frame, layout, coverScale);
    if (frame.kind === "iframe") {
      frame.iframeEl.style.display = "block";
    } else if (frame.kind === "image") {
      frame.imgEl.style.display = "block";
    }
  };

  applySideFrame(left, "left", right.blank, leftLayout, sharedCoverScale ?? leftLayout.coverScale);
  applySideFrame(
    right,
    "right",
    left.blank,
    rightLayout,
    sharedCoverScale ?? rightLayout.coverScale
  );
  // Use one shared outer shadow on equal-height spreads so the right page never casts a shadow onto the left page.
  const uniformSpread = isPaired && Math.abs(leftLayout.boxHeight - rightLayout.boxHeight) <= 1;
  mounted.rootEl.classList.toggle("is-uniform-spread", uniformSpread);
  mounted.rootEl.classList.toggle("has-gutter", fixedGutterEnabled && isPaired);
  updateFixedViewportCursorClasses();
  if (!options?.skipGlRender && mounted === activeFixedSpread) {
    syncActiveFixedSpreadGl();
  }
}

function getActiveFixedIframeDocs(): Document[] {
  const docs: Document[] = [];
  if (!activeFixedSpread) return docs;
  for (const frame of [activeFixedSpread.center, activeFixedSpread.left, activeFixedSpread.right]) {
    if (!frame || frame.kind !== "iframe") continue;
    const doc = frame.iframeEl.contentDocument;
    if (doc) docs.push(doc);
  }
  return docs;
}

function clearFixedTextHoverTimer(): void {
  if (fxlTextHoverTimer !== null) {
    window.clearTimeout(fxlTextHoverTimer);
    fxlTextHoverTimer = null;
  }
}

function clearSuppressFixedLinkClick(): void {
  if (suppressFixedLinkClickTimer !== null) {
    window.clearTimeout(suppressFixedLinkClickTimer);
    suppressFixedLinkClickTimer = null;
  }
  suppressNextFixedLinkClick = false;
}

function getActiveEpubSelectionDocs(): Document[] {
  if (currentIsFixedLayout) {
    return getActiveFixedIframeDocs();
  }
  const docs: Document[] = [];
  if (!reflowSheetEl) return docs;
  for (const iframe of reflowSheetEl.querySelectorAll("iframe")) {
    if (iframe.closest(".is-staging")) continue;
    const doc = iframe.contentDocument;
    if (doc) docs.push(doc);
  }
  return docs;
}

function updateFixedViewportCursorClasses(): void {
  const active = isEpubActive() && currentIsFixedLayout;
  const canPan = active && isFixedRendererScrollable();
  const panningNow = Boolean(fxlPanDrag?.moved) || fxlGesturePanning;
  if (fxlViewportEl) {
    fxlViewportEl.classList.toggle("is-pannable", canPan);
    fxlViewportEl.classList.toggle("is-space-pan", active && fxlSpaceKeyDown);
    fxlViewportEl.classList.toggle("is-panning", active && panningNow);
  }

  for (const doc of getActiveFixedIframeDocs()) {
    const root = doc.documentElement;
    if (!root) continue;
    root.classList.toggle("pl-fxl-space-pan", active && fxlSpaceKeyDown);
    root.classList.toggle("pl-fxl-panning", active && panningNow);
    root.classList.toggle(
      "pl-fxl-text-select-ready",
      active &&
        (epubGestures.isPenTextSelecting() ||
          (fxlTextHoverReady &&
            doc === fxlTextHoverDoc &&
            !fxlSpaceKeyDown &&
            !fxlPanDrag &&
            !fxlGesturePanning))
    );
  }
}

function setFixedTextHoverReady(ready: boolean): void {
  if (fxlTextHoverReady === ready) return;
  fxlTextHoverReady = ready;
  updateFixedViewportCursorClasses();
}

function updateFixedTextSelectionClass(doc: Document): void {
  const root = doc.documentElement;
  if (!root) return;
  const sel = doc.getSelection();
  const hasSelection = Boolean(sel && !sel.isCollapsed && sel.rangeCount > 0);
  root.classList.toggle("pl-fxl-has-selection", hasSelection);
}

function clearActiveFixedSelections(): void {
  for (const doc of getActiveFixedIframeDocs()) {
    doc.getSelection()?.removeAllRanges();
    updateFixedTextSelectionClass(doc);
  }
}

function releaseFixedPanCapture(drag: FxlPanDragState): void {
  try {
    if (drag.captureEl && drag.captureEl.hasPointerCapture(drag.pointerId)) {
      drag.captureEl.releasePointerCapture(drag.pointerId);
    }
  } catch {
    // Ignore release errors when pointer capture already ended.
  }
}

function resetFixedSpreadPanAndHover(): void {
  if (fxlPanDrag) {
    const prev = fxlPanDrag;
    fxlPanDrag = null;
    releaseFixedPanCapture(prev);
  }
  clearFixedTextHoverTimer();
  clearSuppressFixedLinkClick();
  fxlTextHoverDoc = null;
  setFixedTextHoverReady(false);
  updateFixedViewportCursorClasses();
}

function cancelFixedPanInteraction(): void {
  fxlSpaceKeyDown = false;
  fxlSpaceUsedForPan = false;
  resetFixedSpreadPanAndHover();
}

function isPointOverFixedText(doc: Document, clientX: number, clientY: number): boolean {
  if (typeof doc.caretRangeFromPoint !== "function") {
    return false;
  }
  const range = doc.caretRangeFromPoint(clientX, clientY);
  if (!range || range.startContainer.nodeType !== Node.TEXT_NODE) {
    return false;
  }
  const text = range.startContainer.textContent ?? "";
  if (text.trim().length === 0) {
    return false;
  }
  const offset = range.startOffset;
  const charRange = doc.createRange();
  if (offset < text.length) {
    charRange.setStart(range.startContainer, offset);
    charRange.setEnd(range.startContainer, offset + 1);
  } else if (offset > 0) {
    charRange.setStart(range.startContainer, offset - 1);
    charRange.setEnd(range.startContainer, offset);
  } else {
    return false;
  }
  const rect = charRange.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) {
    return false;
  }
  const tolerance = 4;
  return (
    clientX >= rect.left - tolerance &&
    clientX <= rect.right + tolerance &&
    clientY >= rect.top - tolerance &&
    clientY <= rect.bottom + tolerance
  );
}

function shouldAllowFixedTextSelectOnPress(
  doc: Document | null,
  button: number,
  clientX: number,
  clientY: number
): boolean {
  if (!doc) return false;
  return (
    button === 0 &&
    !fxlSpaceKeyDown &&
    fxlTextHoverReady &&
    fxlTextHoverDoc === doc &&
    isPointOverFixedText(doc, clientX, clientY)
  );
}

function scheduleFixedTextHoverIdleCheck(): void {
  clearFixedTextHoverTimer();
  const hoverDoc = fxlTextHoverDoc;
  if (!isEpubActive() || !currentIsFixedLayout || fxlPanDrag || fxlSpaceKeyDown || !hoverDoc) {
    return;
  }

  const checkX = fxlTextHoverClientX;
  const checkY = fxlTextHoverClientY;
  const anchorScreenX = fxlLastScreenX;
  const anchorScreenY = fxlLastScreenY;

  fxlTextHoverTimer = window.setTimeout(() => {
    fxlTextHoverTimer = null;
    if (
      !isEpubActive() ||
      !currentIsFixedLayout ||
      fxlPanDrag ||
      fxlSpaceKeyDown ||
      fxlTextHoverDoc !== hoverDoc
    ) {
      return;
    }

    if (isPointOverFixedText(hoverDoc, checkX, checkY)) {
      fxlTextHoverAnchorScreenX = anchorScreenX;
      fxlTextHoverAnchorScreenY = anchorScreenY;
      setFixedTextHoverReady(true);
    } else {
      setFixedTextHoverReady(false);
    }
  }, TEXT_HOVER_IDLE_MS);
}

function wheelEventToParentAnchor(event: WheelEvent): ZoomAnchorClient {
  const view = event.view;
  if (!view || view === window) {
    return { x: event.clientX, y: event.clientY };
  }
  const frameEl = view.frameElement;
  if (frameEl instanceof HTMLElement) {
    const frameRect = frameEl.getBoundingClientRect();
    const scaleX = frameRect.width / Math.max(1, frameEl.offsetWidth);
    const scaleY = frameRect.height / Math.max(1, frameEl.offsetHeight);
    return {
      x: frameRect.left + event.clientX * scaleX,
      y: frameRect.top + event.clientY * scaleY,
    };
  }
  return { x: event.clientX, y: event.clientY };
}

const fxlZoomCamera = createZoomCamera({
  getViewportEl: () => fxlViewportEl,
  getStageEl: () => activeFixedSpread?.rootEl ?? null,
  isActive: () => isEpubActive() && currentIsFixedLayout && Boolean(activeFixedSpread),
  viewportPadding: FXL_VIEWPORT_PADDING_PX,
  isExternalRender: () => fxlGlActive && activeSpreadGlManaged,
  onFrame: (visualMetrics) => {
    renderFixedSpreadGlFrame(visualMetrics);
    scheduleFxlGlZoomPromote(openedDocId);
  },
  onSettle: (settled) => {
    if (activeFixedSpread) {
      layoutFixedSpread(activeFixedSpread, { skipGlRender: true });
    }
    if (fxlViewportEl && !settled.targetFitsEntirely) {
      const maxLeft = Math.max(0, fxlViewportEl.scrollWidth - fxlViewportEl.clientWidth);
      const maxTop = Math.max(0, fxlViewportEl.scrollHeight - fxlViewportEl.clientHeight);
      fxlViewportEl.scrollLeft = clamp(settled.targetScrollLeft, 0, maxLeft);
      fxlViewportEl.scrollTop = clamp(settled.targetScrollTop, 0, maxTop);
    }
    fxlScrollTracker.syncFromViewport();
    updateFixedViewportCursorClasses();
    renderFixedSpreadGlFrame();
    scheduleFxlGlZoomPromote(openedDocId);
    updateControls();
  },
  onFallbackImmediate: () => {
    applyFixedLayoutZoom();
    updateControls();
  },
});

function applyFixedLayoutZoom(): void {
  if (!currentIsFixedLayout || !activeFixedSpread) return;
  layoutFixedSpread(activeFixedSpread);
}

function syncEpubTocButton(open = isEpubActive()): void {
  if (!tocBtn) return;
  if (!open || !hasActiveToc()) {
    setToolbarButtonDisabled(tocBtn, true);
    tocBtn.classList.remove("active");
    tocBtn.setAttribute("aria-expanded", "false");
    tocBtn.title = "No table of contents in this file";
    return;
  }
  const drawerOpen = isTocOpen();
  setToolbarButtonDisabled(tocBtn, false);
  tocBtn.classList.toggle("active", drawerOpen);
  tocBtn.setAttribute("aria-expanded", String(drawerOpen));
  tocBtn.title = drawerOpen ? "Close table of contents (T)" : "Table of contents (T)";
}

function syncEpubSearchButton(open = isEpubActive()): void {
  if (!searchBtn) return;
  if (!open) {
    setToolbarButtonDisabled(searchBtn, true);
    searchBtn.classList.remove("active");
    searchBtn.setAttribute("aria-expanded", "false");
    searchBtn.title = "Find in book (Ctrl+F)";
    return;
  }
  const barOpen = isSearchOpen();
  setToolbarButtonDisabled(searchBtn, false);
  searchBtn.classList.toggle("active", barOpen);
  searchBtn.setAttribute("aria-expanded", String(barOpen));
  searchBtn.title = barOpen ? "Close search (Esc)" : "Find in book (Ctrl+F)";
}

function updateControls(): void {
  const open = isEpubActive();
  syncReflowableGutter();
  syncEpubTocButton(open);
  syncEpubSearchButton(open);

  if (fontControlsEl) {
    fontControlsEl.hidden = !open || currentIsFixedLayout;
  }
  if (zoomControlsEl) {
    zoomControlsEl.hidden = !open || !currentIsFixedLayout;
  }

  if (gutterBtn) {
    if (!open || !canToggleEpubGutter()) {
      setToolbarButtonDisabled(gutterBtn, true);
      gutterBtn.classList.remove("active");
      gutterBtn.setAttribute("aria-pressed", "false");
      gutterBtn.title = open
        ? "Center gutter is only available in double-page view"
        : "Center gutter (G)";
    } else {
      const gutterOn = currentIsFixedLayout ? fixedGutterEnabled : getBookGutterEnabled();
      setToolbarButtonDisabled(gutterBtn, false);
      gutterBtn.classList.toggle("active", gutterOn);
      gutterBtn.setAttribute("aria-pressed", String(gutterOn));
      gutterBtn.title = gutterOn ? "Hide center gutter (G)" : "Show center gutter (G)";
    }
  }

  if (!open) {
    syncPageViewGroupControls(spreadGroupEl, false, "Page view");
    epubPageJump?.cancel(false);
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
    return;
  }

  if (reloadBtn) reloadBtn.disabled = false;
  if (isFixedSpreadForbiddenByBook()) {
    syncPageViewGroupControls(
      spreadGroupEl,
      false,
      "Fixed-layout spreads are disabled by this book"
    );
  } else if (currentIsFixedLayout && !fixedHasPairableSpreads) {
    syncPageViewGroupControls(spreadGroupEl, false, "This book has no portrait pages to pair");
  } else if (isCurrentFixedEpubViewLandscape()) {
    syncPageViewGroupControls(
      spreadGroupEl,
      false,
      "Landscape pages are already displayed as a double page"
    );
  } else {
    syncPageViewGroupControls(spreadGroupEl, true);
  }
  const isRtl = currentBook?.dir === "rtl";

  if (currentIsFixedLayout) {
    const total = Math.max(1, currentBook?.sections.length ?? 1);
    const visible = getVisibleFixedSections();
    const label = formatPageRangeLabel(visible, total);
    if (pageInfoEl) {
      pageInfoEl.textContent = label;
      const baseTitle =
        visible.length > 1
          ? `Pages ${visible[0] + 1}–${visible[visible.length - 1] + 1} of ${total}`
          : `Page ${(visible[0] ?? 0) + 1} of ${total}`;
      pageInfoEl.title = `${baseTitle} • Click or press Ctrl+G to jump`;
    }
    updateActiveTocLocation({ visiblePageIndices: visible });
    updateActiveThumbnailLocation(visible);

    const stepOptions = getFixedStepOptions();
    const atFirstPage = !canStepFixedSpread(fixedSpreads, targetFixedPosition, -1, stepOptions);
    const atLastPage = !canStepFixedSpread(fixedSpreads, targetFixedPosition, 1, stepOptions);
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

    const zoomPercent = Math.round(fxlZoomMultiplier * 100);
    if (zoomResetBtn) {
      const labelEl = zoomResetBtn.querySelector(".btn-label");
      if (labelEl) labelEl.textContent = `${zoomPercent}%`;
      zoomResetBtn.disabled = !fxlFitPage && Math.abs(fxlZoomMultiplier - 1.0) < 0.001;
    }
    if (zoomOutBtn) zoomOutBtn.disabled = !fxlFitPage && fxlZoomMultiplier <= MIN_FXL_ZOOM + 0.001;
    if (zoomInBtn) zoomInBtn.disabled = !fxlFitPage && fxlZoomMultiplier >= MAX_FXL_ZOOM - 0.001;
    if (fitBtn) {
      fitBtn.classList.toggle("active", fxlFitPage);
      fitBtn.setAttribute("aria-pressed", String(fxlFitPage));
    }
    return;
  }

  // Reflowable EPUB progress and font-size controls.
  const state = reflowController?.getState();
  const chapPages = state?.chapPages ?? 1;
  const chapPage = state?.chapPage ?? 1;
  const percent = Math.round(clamp(state?.fraction ?? 0, 0, 1) * 100);
  const secCurrent = state?.secCurrent ?? 1;
  const secTotal = state?.secTotal ?? Math.max(1, currentBook?.sections.length ?? 1);

  if (pageInfoEl) {
    pageInfoEl.textContent = `${chapPage}/${chapPages} · ${percent}%`;
    pageInfoEl.title = `Section ${secCurrent} of ${secTotal} • Page ${chapPage} of ${chapPages} (${percent}%) • Click or press Ctrl+G to jump`;
  }
  if (state) {
    updateActiveTocLocation({ sectionIndex: state.sectionIndex });
    updateActiveThumbnailLocation(state.visibleSectionIndices);
  }

  const atFirstPage = state ? state.atStart : true;
  const atLastPage = state ? state.atEnd : true;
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

  const fontScale = getEpubFontScale();
  const fontPercent = Math.round(fontScale * 100);
  if (fontResetBtn) {
    const labelEl = fontResetBtn.querySelector(".btn-label");
    if (labelEl) labelEl.textContent = `${fontPercent}%`;
    fontResetBtn.disabled = Math.abs(fontScale - DEFAULT_EPUB_FONT_SCALE) < 0.001;
  }
  if (fontOutBtn) fontOutBtn.disabled = fontScale <= MIN_EPUB_FONT_SCALE + 0.001;
  if (fontInBtn) fontInBtn.disabled = fontScale >= MAX_EPUB_FONT_SCALE - 0.001;
}

function stepFontSize(direction: 1 | -1): void {
  if (!isEpubActive() || currentIsFixedLayout) return;
  const current = getEpubFontScale();
  const next = clamp(
    Math.round((current + direction * EPUB_FONT_STEP) * 10) / 10,
    MIN_EPUB_FONT_SCALE,
    MAX_EPUB_FONT_SCALE
  );
  if (Math.abs(next - current) < 0.001) return;
  setEpubFontScale(next);
}

function resetFontSize(): void {
  if (!isEpubActive() || currentIsFixedLayout) return;
  if (Math.abs(getEpubFontScale() - DEFAULT_EPUB_FONT_SCALE) < 0.001) return;
  setEpubFontScale(DEFAULT_EPUB_FONT_SCALE);
}

function releaseEpubFxlTurnResources(): void {
  epubInteractiveCommitPending = false;
  if (epubFxlTurnCleanup) {
    const cleanup = epubFxlTurnCleanup;
    epubFxlTurnCleanup = null;
    cleanup();
  }
  if (fxlPinnedGlKeys.size > 0) {
    fxlPinnedGlKeys.clear();
    fxlGlTextureCache.evictToBudget(0, getFxlGlEvictionPolicy());
  }
}

function cancelEpubFxlTurnAnimation(mode: "cancel" | "cut" = "cancel"): void {
  pendingEpubTurnCut = true;
  const interactiveAbort = epubInteractiveAbort;
  epubInteractiveAbort = null;
  if (epubTurnAnimator.isActive()) {
    if (mode === "cut") {
      epubTurnAnimator.cut();
    } else {
      epubTurnAnimator.cancel();
    }
  } else if (interactiveAbort) {
    interactiveAbort();
  }
  releaseEpubFxlTurnResources();
}

function settleActiveEpubDragIfCommitting(): void {
  if (!currentIsFixedLayout) return;
  if (epubInteractiveCommitPending) {
    cancelEpubFxlTurnAnimation("cut");
  } else if (epubInteractiveAbort || epubTurnAnimator.isActive()) {
    cancelEpubFxlTurnAnimation("cancel");
  }
}

function isEpubInteractiveDragEnabled(): boolean {
  if (!isEpubActive()) return false;
  const plan = resolvePageTurnPlan({
    mode: getPageTurnAnimation(),
    reducedMotion: prefersReducedMotion(),
    inputKind: "discrete",
  });
  if (!plan.animate) return false;
  if (currentIsFixedLayout) {
    return !isFixedRendererScrollable() && !fxlSpaceKeyDown && Boolean(fxlViewportEl);
  }
  return Boolean(reflowController);
}

function hasActiveEpubTextSelection(): boolean {
  for (const doc of getActiveEpubSelectionDocs()) {
    const sel = doc.getSelection();
    if (sel && !sel.isCollapsed && sel.rangeCount > 0) {
      return true;
    }
  }
  return false;
}

function canStartReflowMouseDrag(
  doc: Document | null,
  _target: EventTarget | null,
  localClientX: number,
  localClientY: number
): boolean {
  if (currentIsFixedLayout || !isEpubInteractiveDragEnabled()) return false;
  if (hasActiveEpubTextSelection()) return false;
  if (doc && isPointOverFixedText(doc, localClientX, localClientY)) {
    return false;
  }
  return true;
}

function applyFixedZoomChange(anchorClient?: ZoomAnchorClient | null): void {
  cancelEpubFxlTurnAnimation("cancel");
  if (resizeApplyTimer !== null) {
    window.clearTimeout(resizeApplyTimer);
    resizeApplyTimer = null;
  }
  updateControls();
  const target = activeFixedSpread
    ? computeFixedSpreadTargetSize(activeFixedSpread)
    : null;
  if (!target) {
    fxlZoomCamera.cancel(true);
    applyFixedLayoutZoom();
    return;
  }
  fxlZoomCamera.startOrRetarget(
    target.width,
    target.height,
    fxlFitPage,
    anchorClient ?? null
  );
}

function setFixedZoom(
  multiplier: number,
  anchorClient?: ZoomAnchorClient | null
): void {
  if (!isEpubActive() || !currentIsFixedLayout) return;
  const clamped = clamp(multiplier, MIN_FXL_ZOOM, MAX_FXL_ZOOM);
  if (!fxlFitPage && Math.abs(clamped - fxlZoomMultiplier) < 0.001) return;
  if (fxlFitPage || !lockedFixedBounds) {
    lockedFixedBounds = captureCurrentFixedZoomBounds();
  }
  fxlFitPage = false;
  fxlZoomMultiplier = clamped;
  applyFixedZoomChange(anchorClient);
}

function stepFixedZoom(
  direction: 1 | -1,
  anchorClient?: ZoomAnchorClient | null
): void {
  if (!isEpubActive() || !currentIsFixedLayout) return;
  const base = fxlFitPage ? 1.0 : fxlZoomMultiplier;
  const rawSteps = base / FXL_ZOOM_STEP;
  const nextStep =
    direction > 0 ? Math.floor(rawSteps + 0.001) + 1 : Math.ceil(rawSteps - 0.001) - 1;
  setFixedZoom(nextStep * FXL_ZOOM_STEP, anchorClient);
}

function toggleFixedFitPage(): void {
  if (!isEpubActive() || !currentIsFixedLayout) return;
  if (fxlFitPage) {
    lockedFixedBounds = captureCurrentFixedZoomBounds();
    fxlFitPage = false;
  } else {
    fxlFitPage = true;
    lockedFixedBounds = null;
  }
  applyFixedZoomChange(null);
}

async function performEpubSequentialTurn(
  direction: TurnDirection,
  context?: TurnStepContext
): Promise<boolean> {
  if (!isEpubActive() || !currentBook) return false;
  epubGestures.reset();
  lastTurnDirection = direction;

  if (currentIsFixedLayout) {
    const next = stepFixedSpreadPosition(
      fixedSpreads,
      targetFixedPosition,
      direction,
      getFixedStepOptions()
    );
    if (
      next.spreadIndex === targetFixedPosition.spreadIndex &&
      next.side === targetFixedPosition.side &&
      activeFixedSpread?.spreadIndex === next.spreadIndex &&
      activeFixedSpread?.side === next.side
    ) {
      return false;
    }

    const docId = openedDocId;
    if (docId <= 0) return false;

    const inputKind: TurnInputKind = context?.kind ?? "discrete";
    const plan = resolvePageTurnPlan({
      mode: getPageTurnAnimation(),
      reducedMotion: prefersReducedMotion(),
      inputKind,
    });
    pendingEpubTurnCut = false;

    targetFixedPosition = next;
    currentFixedSpreadIndex = next.spreadIndex;
    currentSectionIndex = getVisibleFixedSections()[0] ?? currentSectionIndex;
    updateControls();

    if (
      activeFixedSpread &&
      activeFixedSpread.spreadIndex === next.spreadIndex &&
      !fixedRenderInFlight
    ) {
      if (fxlZoomCamera.isActive()) {
        fxlZoomCamera.settle();
      }
      const prevFrame =
        activeFixedSpread.side === "left"
          ? activeFixedSpread.left
          : activeFixedSpread.side === "right"
            ? activeFixedSpread.right
            : null;
      const prevOutW = activeFixedSpread.rootEl.offsetWidth;
      const prevOutH = activeFixedSpread.rootEl.offsetHeight;
      const prevGlDesc =
        plan.animate && fxlGlActive && fxlGlRenderer && !fxlGlRenderer.isContextLost()
          ? buildFixedSpreadGlDescriptor(activeFixedSpread)
          : null;
      if (prevGlDesc) {
        for (const slot of prevGlDesc.slots) {
          fxlPinnedGlKeys.add(slot.imageKey);
        }
      }
      const prevCloneFrame =
        plan.animate && prevFrame?.kind === "image"
          ? {
              src: prevFrame.imgEl.src,
              left: prevFrame.imgEl.style.left,
              width: prevFrame.imgEl.style.width,
              height: prevFrame.imgEl.style.height,
              objectFit: prevFrame.imgEl.style.objectFit,
            }
          : null;

      activeFixedSpread.side = next.side;
      layoutFixedSpread(activeFixedSpread, { skipGlRender: plan.animate });
      if (fxlViewportEl) {
        fxlViewportEl.scrollTop = 0;
        fxlViewportEl.scrollLeft = 0;
        fxlScrollTracker.syncFromViewport();
      }
      enforceFixedWindowAndPreload(docId, next.spreadIndex);
      syncFixedSpreadSearchHighlights();
      updateControls();
      notifyCurrentEpubPosition();

      if (plan.animate && !pendingEpubTurnCut && activeFixedSpread && fxlCanvasWrapEl) {
        const mounted = activeFixedSpread;
        const wrapEl = fxlCanvasWrapEl;
        const visualDirection = resolveVisualTurnDirection(
          direction,
          currentBook.dir === "rtl" ? "rtl" : "ltr"
        );
        const durationMs = context?.isBurst ? Math.min(plan.durationMs, 140) : plan.durationMs;

        const nextGlDesc =
          prevGlDesc && fxlGlActive && fxlGlRenderer && !fxlGlRenderer.isContextLost()
            ? buildFixedSpreadGlDescriptor(mounted)
            : null;
        if (prevGlDesc && nextGlDesc) {
          const requestedMode: "slide" | "curl" = plan.effectiveMode === "curl" ? "curl" : "slide";
          const preparedGl = prepareFxlGlTurnTransition({
            fromDesc: prevGlDesc,
            toDesc: nextGlDesc,
            requestedMode,
            visualDirection,
            turnDirection: direction,
          });
          if (preparedGl) {
            activeSpreadGlManaged = true;
            mounted.rootEl.classList.add("is-webgl-managed");
            syncFxlGlModeClass(true);
            renderFxlGlTransitionFrame(preparedGl.buildFrame(0));
            epubFxlTurnCleanup = () => {
              fxlPinnedGlKeys.clear();
              syncActiveFixedSpreadGl();
              fxlGlTextureCache.evictToBudget(0, getFxlGlEvictionPolicy());
            };
            await epubTurnAnimator.start({
              durationMs,
              onFrame: (rawT) => {
                const easedT = easePageTurn(preparedGl.effectiveMode, rawT);
                renderFxlGlTransitionFrame(preparedGl.buildFrame(easedT));
              },
              onFinish: () => {
                releaseEpubFxlTurnResources();
              },
              onCancel: () => {
                releaseEpubFxlTurnResources();
              },
            });
            return true;
          }
        }

        // Mixed HTML <-> Image or WebGL unavailable: hand back cleanly to DOM for this turn.
        activeSpreadGlManaged = false;
        mounted.rootEl.classList.remove("is-webgl-managed");
        syncFxlGlModeClass(false);
        fxlGlRenderer?.clear();

        if (prevCloneFrame && prevOutW > 0 && prevOutH > 0) {
          const outCloneStage = document.createElement("div");
          outCloneStage.className = "epub-fxl-spread page-turn-outgoing";
          outCloneStage.style.width = `${prevOutW}px`;
          outCloneStage.style.height = `${prevOutH}px`;

          const wrapClone = document.createElement("div");
          wrapClone.className = "epub-fxl-frame-wrap is-solo";
          wrapClone.style.width = `${prevOutW}px`;
          wrapClone.style.height = `${prevOutH}px`;
          const imgClone = document.createElement("img");
          imgClone.className = "epub-fxl-direct-img";
          imgClone.alt = "";
          imgClone.draggable = false;
          imgClone.src = prevCloneFrame.src;
          imgClone.style.left = prevCloneFrame.left;
          imgClone.style.width = prevCloneFrame.width;
          imgClone.style.height = prevCloneFrame.height;
          imgClone.style.objectFit = prevCloneFrame.objectFit;
          wrapClone.appendChild(imgClone);
          outCloneStage.appendChild(wrapClone);
          wrapEl.classList.add("is-page-turning");
          wrapEl.appendChild(outCloneStage);
          alignOutgoingDomStageToIncoming(
            wrapEl,
            outCloneStage,
            mounted.rootEl,
            prevOutW,
            prevOutH
          );

          const effectiveMode: "slide" | "curl" =
            plan.effectiveMode === "curl" ? "curl" : "slide";
          const maxW = Math.max(prevOutW, mounted.rootEl.offsetWidth || prevOutW);
          const travelPx = Math.max(fxlViewportEl?.clientWidth || 800, maxW) + 24;
          const uncurlIncoming = effectiveMode === "curl" && direction < 0;
          const overlays = effectiveMode === "curl" ? createDomCurlOverlays(mounted.rootEl) : null;
          mounted.rootEl.classList.add("page-turn-incoming");

          epubFxlTurnCleanup = () => {
            overlays?.cleanup();
            outCloneStage.querySelectorAll("img").forEach((img) => img.removeAttribute("src"));
            outCloneStage.remove();
            wrapEl.classList.remove("is-page-turning");
            mounted.rootEl.classList.remove("page-turn-incoming");
            clearDomTurnElementStyles(mounted.rootEl);
            syncActiveFixedSpreadGl();
          };

          await epubTurnAnimator.start({
            durationMs,
            onFrame: (rawT) => {
              const easedT = easePageTurn(effectiveMode, rawT);
              if (effectiveMode === "curl" && overlays) {
                const topEl = uncurlIncoming ? mounted.rootEl : outCloneStage;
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
              } else {
                applyDomSlideFrame({
                  outgoingEl: outCloneStage,
                  incomingEl: mounted.rootEl,
                  travelPx,
                  visualDirection,
                  easedT,
                });
              }
            },
            onFinish: () => {
              releaseEpubFxlTurnResources();
            },
            onCancel: () => {
              releaseEpubFxlTurnResources();
            },
          });
        } else {
          fxlPinnedGlKeys.clear();
          syncActiveFixedSpreadGl();
        }
      } else {
        fxlPinnedGlKeys.clear();
        syncActiveFixedSpreadGl();
      }
      return true;
    }

    await renderFixedSpread(docId, next.spreadIndex, next.side, {
      turnAnimation: plan.animate
        ? { direction, inputKind, isBurst: context?.isBurst }
        : undefined,
    });
    return true;
  }

  return (
    (await reflowController?.step(direction, context?.kind ?? "discrete", context?.isBurst)) ??
    false
  );
}

const epubTurnQueue = createSequentialTurnQueue({
  performStep: performEpubSequentialTurn,
  maxDiscreteQueue: 2,
  onInputQueued: (ev) => {
    if (!currentIsFixedLayout && reflowController) {
      reflowController.handleTurnQueuePressure(ev);
      return;
    }
    if (ev.reversed || ev.kind === "repeat" || ev.pendingCount >= 2) {
      pendingEpubTurnCut = true;
    }
    epubTurnAnimator.handleQueuePressure(ev);
  },
});

function getNavDirectionForKey(key: string, shiftKey: boolean): TurnDirection | null {
  const rtl = currentBook?.dir === "rtl";
  switch (key) {
    case "ArrowLeft":
      return rtl ? 1 : -1;
    case "ArrowRight":
      return rtl ? -1 : 1;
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

function goToFixedSection(sectionIndex: number): Promise<void> {
  if (!isEpubActive() || !currentIsFixedLayout || !currentBook) return Promise.resolve();
  cancelEpubFxlTurnAnimation("cancel");
  epubTurnQueue.reset();
  const clamped = clamp(Math.trunc(sectionIndex), 0, Math.max(0, currentBook.sections.length - 1));
  const spreadIndex = fixedSectionToSpread.get(clamped) ?? 0;
  const side = fixedSectionSide.get(clamped) ?? (currentBook.dir === "rtl" ? "right" : "left");
  return scheduleFixedSpreadRender({ spreadIndex, side });
}

function turnPage(direction: TurnDirection, kind: "discrete" | "repeat" = "discrete"): void {
  if (!isEpubActive()) return;
  settleActiveEpubDragIfCommitting();
  epubTurnQueue.enqueue(direction, kind);
}

function turnLeft(kind: "discrete" | "repeat" = "discrete"): void {
  const rtl = currentBook?.dir === "rtl";
  turnPage(rtl ? 1 : -1, kind);
}

function turnRight(kind: "discrete" | "repeat" = "discrete"): void {
  const rtl = currentBook?.dir === "rtl";
  turnPage(rtl ? -1 : 1, kind);
}

async function goToStart(): Promise<void> {
  if (!isEpubActive()) return;
  epubTurnQueue.reset();
  lastTurnDirection = -1;
  if (currentIsFixedLayout) {
    const rtl = currentBook?.dir === "rtl";
    scheduleFixedSpreadRender({ spreadIndex: 0, side: rtl ? "right" : "left" });
    return;
  }
  await reflowController?.goToStart();
}

async function goToEnd(): Promise<void> {
  if (!isEpubActive() || !currentBook) return;
  epubTurnQueue.reset();
  lastTurnDirection = 1;
  if (currentIsFixedLayout) {
    const rtl = currentBook.dir === "rtl";
    scheduleFixedSpreadRender({
      spreadIndex: Math.max(0, fixedSpreads.length - 1),
      side: rtl ? "left" : "right",
    });
    return;
  }
  await reflowController?.goToEnd();
}

function getFixedScrollElement(): HTMLElement | null {
  return currentIsFixedLayout ? fxlViewportEl : null;
}

function isFixedRendererScrollable(): boolean {
  const scroller = getFixedScrollElement();
  if (!scroller || !currentIsFixedLayout || fxlFitPage || scroller.classList.contains("is-fit-lock")) {
    return false;
  }
  return (
    scroller.scrollWidth > scroller.clientWidth + 2 ||
    scroller.scrollHeight > scroller.clientHeight + 2
  );
}

function handleKeyDown(event: KeyboardEvent): void {
  // Only handle parent-global shortcuts when forwarded from a sandboxed chapter iframe;
  // parent-window events are already handled by search.ts, settings.ts, thumbnails.ts, and toc.ts.
  const isIframeEvent = event.currentTarget !== window;
  if (isIframeEvent && event.key === "Escape") {
    if (isTocOpen()) {
      event.preventDefault();
      event.stopPropagation();
      closeTocSidebar(true);
      return;
    }
    if (isSettingsOpen()) {
      event.preventDefault();
      event.stopPropagation();
      closeSettingsSidebar(true);
      return;
    }
    if (isSearchOpen()) {
      event.preventDefault();
      event.stopPropagation();
      closeSearchBar(true);
      return;
    }
    if (isThumbnailOverviewOpen()) {
      event.preventDefault();
      event.stopPropagation();
      setThumbnailOverviewOpen(false, true);
      return;
    }
  }
  if (
    !isEpubActive() ||
    isSettingsOpen() ||
    isThumbnailOverviewOpen() ||
    isContextMenuOpen() ||
    isEditableTarget(event.target)
  ) {
    return;
  }

  if (event.ctrlKey || event.metaKey) {
    if (isIframeEvent && event.key.toLowerCase() === "f" && !event.altKey) {
      event.preventDefault();
      event.stopPropagation();
      openSearchBar();
      return;
    }
    if (isIframeEvent && event.key === ",") {
      event.preventDefault();
      event.stopPropagation();
      toggleSettingsSidebar();
    } else if (event.key.toLowerCase() === "g") {
      event.preventDefault();
      event.stopPropagation();
      epubPageJump?.open();
    } else if (event.key === "=" || event.key === "+") {
      event.preventDefault();
      if (currentIsFixedLayout) stepFixedZoom(1);
      else stepFontSize(1);
    } else if (event.key === "-") {
      event.preventDefault();
      if (currentIsFixedLayout) stepFixedZoom(-1);
      else stepFontSize(-1);
    } else if (event.key === "0") {
      event.preventDefault();
      if (currentIsFixedLayout) setFixedZoom(1.0);
      else resetFontSize();
    }
    return;
  }

  if (
    currentIsFixedLayout &&
    fxlZoomCamera.isActive() &&
    (event.key === "ArrowLeft" ||
      event.key === "ArrowRight" ||
      event.key === "ArrowUp" ||
      event.key === "ArrowDown")
  ) {
    // Snap an in-flight GPU zoom to real layout/scroll bounds before arrow-key scroll or page turn.
    fxlZoomCamera.settle();
  }

  const scroller = getFixedScrollElement();
  const scrollableZoom = isFixedRendererScrollable();
  const keyKind = event.repeat ? "repeat" : "discrete";

  switch (event.key) {
    case "ArrowLeft":
      event.preventDefault();
      if (scrollableZoom && scroller) {
        scroller.scrollBy({ left: -KEY_PAN_STEP_PX, behavior: "auto" });
      } else {
        turnLeft(keyKind);
      }
      break;
    case "ArrowRight":
      event.preventDefault();
      if (scrollableZoom && scroller) {
        scroller.scrollBy({ left: KEY_PAN_STEP_PX, behavior: "auto" });
      } else {
        turnRight(keyKind);
      }
      break;
    case "ArrowUp":
      event.preventDefault();
      if (scrollableZoom && scroller) {
        scroller.scrollBy({ top: -KEY_PAN_STEP_PX, behavior: "auto" });
      } else {
        turnPage(-1, keyKind);
      }
      break;
    case "ArrowDown":
      event.preventDefault();
      if (scrollableZoom && scroller) {
        scroller.scrollBy({ top: KEY_PAN_STEP_PX, behavior: "auto" });
      } else {
        turnPage(1, keyKind);
      }
      break;
    case "PageUp":
      event.preventDefault();
      turnPage(-1, keyKind);
      break;
    case "PageDown":
      event.preventDefault();
      turnPage(1, keyKind);
      break;
    case " ":
      if (event.target instanceof HTMLButtonElement) return;
      event.preventDefault();
      if (currentIsFixedLayout) {
        if (!event.repeat) {
          fxlSpaceKeyDown = true;
          fxlSpaceUsedForPan = false;
          clearFixedTextHoverTimer();
          setFixedTextHoverReady(false);
          updateFixedViewportCursorClasses();
        }
      } else {
        turnPage(event.shiftKey ? -1 : 1, keyKind);
      }
      break;
    case "Home":
      event.preventDefault();
      void goToStart();
      break;
    case "End":
      event.preventDefault();
      void goToEnd();
      break;
    case "r":
    case "R":
      event.preventDefault();
      void reloadCurrentPage();
      break;
    case "d":
    case "D":
      if (!event.shiftKey && !event.altKey) {
        event.preventDefault();
        if (canToggleEpubSpread()) {
          cycleSpreadMode();
        }
      }
      break;
    case "n":
    case "N":
      if (isIframeEvent && !event.shiftKey && !event.altKey) {
        event.preventDefault();
        event.stopPropagation();
        toggleThumbnailPanel();
      }
      break;
    case "g":
    case "G":
      event.preventDefault();
      toggleActiveEpubGutter();
      break;
    case "f":
    case "F":
      if (currentIsFixedLayout) {
        event.preventDefault();
        toggleFixedFitPage();
      }
      break;
    case "o":
    case "O":
      if (isIframeEvent && !event.shiftKey && !event.altKey) {
        event.preventDefault();
        event.stopPropagation();
        toggleThumbnailOverview();
      }
      break;
    case "t":
    case "T":
      if (isIframeEvent && hasActiveToc()) {
        event.preventDefault();
        event.stopPropagation();
        toggleTocSidebar();
      }
      break;
  }
}

function handleKeyUp(event: KeyboardEvent): void {
  if (event.key === " ") {
    epubTurnQueue.cancelRepeat();
    if (fxlSpaceKeyDown) {
      const shouldTurn =
        !fxlSpaceUsedForPan &&
        isEpubActive() &&
        currentIsFixedLayout &&
        !isSettingsOpen() &&
        !isThumbnailOverviewOpen() &&
        !isContextMenuOpen() &&
        !isEditableTarget(event.target) &&
        !(event.target instanceof HTMLButtonElement);
      fxlSpaceKeyDown = false;
      fxlSpaceUsedForPan = false;
      updateFixedViewportCursorClasses();
      scheduleFixedTextHoverIdleCheck();
      if (shouldTurn) {
        turnPage(event.shiftKey ? -1 : 1, "discrete");
      }
    }
    return;
  }

  const navDir = getNavDirectionForKey(event.key, event.shiftKey);
  if (navDir !== null) {
    epubTurnQueue.cancelRepeat(navDir);
  }
}

function isFixedScrollbarClick(clientX: number, clientY: number): boolean {
  return isViewportScrollbarClick(fxlViewportEl, clientX, clientY);
}

let fxlGesturePanning = false;
let fxlTouchPinchState: {
  startDistance: number;
  startScale: number;
  anchorRelX: number;
  anchorRelY: number;
} | null = null;

const epubGestures = createReaderGestureController({
  getViewportEl: () => (currentIsFixedLayout ? fxlViewportEl : (viewportEl ?? reflowSheetEl)),
  getScrollEl: () => (currentIsFixedLayout ? fxlViewportEl : null),
  isActive: () => isEpubActive(),
  isZoomed: () => currentIsFixedLayout && isFixedRendererScrollable(),
  supportsZoom: () => currentIsFixedLayout,
  supportsTextSelection: () => true,
  getReadingDirection: () => (currentBook?.dir === "rtl" ? "rtl" : "ltr"),
  isSpaceKeyDown: () => currentIsFixedLayout && fxlSpaceKeyDown,
  isScrollbarHit: (clientX, clientY) =>
    currentIsFixedLayout && isFixedScrollbarClick(clientX, clientY),
  isLinkTarget: (target) => Boolean(resolveTargetElement(target)?.closest?.("a[href], a")),
  isTextTarget: (_target, localClientX, localClientY, doc) =>
    Boolean(doc && isPointOverFixedText(doc, localClientX, localClientY)),
  hasTextSelection: () => hasActiveEpubTextSelection(),
  clearTextSelection: () => {
    for (const doc of getActiveEpubSelectionDocs()) {
      doc.getSelection()?.removeAllRanges();
      if (currentIsFixedLayout) {
        updateFixedTextSelectionClass(doc);
      }
    }
  },
  onPreparePenTextSelect: (doc) => {
    if (!currentIsFixedLayout || !doc) return;
    if (fxlZoomCamera.isActive()) {
      fxlZoomCamera.settle();
    }
    clearFixedTextHoverTimer();
    fxlTextHoverDoc = doc;
    setFixedTextHoverReady(true);
  },
  canStartInteractiveDrag: (pointerType, target, localClientX, localClientY, doc) => {
    if (!isEpubInteractiveDragEnabled()) return false;
    if (!currentIsFixedLayout) {
      if (pointerType === "mouse") {
        return canStartReflowMouseDrag(doc, target, localClientX, localClientY);
      }
      return true;
    }
    if (
      pointerType === "mouse" &&
      shouldAllowFixedTextSelectOnPress(doc, 0, localClientX, localClientY)
    ) {
      return false;
    }
    return true;
  },
  onStartInteractiveDrag: (info) => {
    if (!isEpubInteractiveDragEnabled()) return null;
    if (currentIsFixedLayout) {
      return startEpubFixedInteractiveDrag(info);
    }
    return reflowController?.startInteractiveDrag(info) ?? null;
  },
  onTurnPage: (dir) => {
    turnPage(dir, "discrete");
  },
  onDoubleTapZoom: (anchor) => {
    if (!currentIsFixedLayout) return;
    if (fxlFitPage) {
      setFixedZoom(DOUBLE_TAP_ZOOM_SCALE, anchor);
    } else {
      toggleFixedFitPage();
    }
  },
  onPanStart: () => {
    if (!currentIsFixedLayout) return;
    cancelEpubFxlTurnAnimation("cancel");
    if (fxlZoomCamera.isActive()) {
      fxlZoomCamera.settle();
    }
    clearFixedTextHoverTimer();
    setFixedTextHoverReady(false);
    fxlGesturePanning = true;
    updateFixedViewportCursorClasses();
  },
  onPanEnd: (moved, startedOnLink) => {
    if (!currentIsFixedLayout) return;
    fxlGesturePanning = false;
    updateFixedViewportCursorClasses();
    if (moved && startedOnLink) {
      clearSuppressFixedLinkClick();
      suppressNextFixedLinkClick = true;
      suppressFixedLinkClickTimer = window.setTimeout(() => {
        suppressFixedLinkClickTimer = null;
        suppressNextFixedLinkClick = false;
      }, 60);
    }
  },
  onPinchStart: (center, distance) => {
    if (!currentIsFixedLayout) return;
    cancelEpubFxlTurnAnimation("cancel");
    const metrics = fxlZoomCamera.getVisualMetrics();
    if (!metrics) return;
    if (fxlFitPage || !lockedFixedBounds) {
      lockedFixedBounds = captureCurrentFixedZoomBounds();
    }
    const anchorVpX = center.x - metrics.vpLeft;
    const anchorVpY = center.y - metrics.vpTop;
    const anchorRelX =
      metrics.stageW > 0 ? clamp((anchorVpX - metrics.stageX) / metrics.stageW, 0, 1) : 0.5;
    const anchorRelY =
      metrics.stageH > 0 ? clamp((anchorVpY - metrics.stageY) / metrics.stageH, 0, 1) : 0.5;
    const startScale = fxlFitPage ? 1.0 : fxlZoomMultiplier;
    fxlTouchPinchState = {
      startDistance: distance,
      startScale,
      anchorRelX,
      anchorRelY,
    };
    fxlFitPage = false;
    fxlZoomMultiplier = clamp(startScale, MIN_FXL_ZOOM, MAX_FXL_ZOOM);
    if (resizeApplyTimer !== null) {
      window.clearTimeout(resizeApplyTimer);
      resizeApplyTimer = null;
    }
    updateControls();
    const target = activeFixedSpread ? computeFixedSpreadTargetSize(activeFixedSpread) : null;
    if (!target) return;
    fxlZoomCamera.applyDirectPinch(target.width, target.height, center, {
      relX: anchorRelX,
      relY: anchorRelY,
    });
  },
  onPinchMove: (center, distance) => {
    if (!currentIsFixedLayout || !fxlTouchPinchState) return;
    const nextScale = computePinchTargetScale(
      fxlTouchPinchState.startScale,
      fxlTouchPinchState.startDistance,
      distance,
      MIN_FXL_ZOOM,
      MAX_FXL_ZOOM
    );
    fxlFitPage = false;
    fxlZoomMultiplier = nextScale;
    updateControls();
    const target = activeFixedSpread ? computeFixedSpreadTargetSize(activeFixedSpread) : null;
    if (!target) return;
    fxlZoomCamera.applyDirectPinch(target.width, target.height, center, {
      relX: fxlTouchPinchState.anchorRelX,
      relY: fxlTouchPinchState.anchorRelY,
    });
  },
  onPinchEnd: () => {
    fxlTouchPinchState = null;
    fxlZoomCamera.settle();
  },
});

function handleFixedMouseDown(event: MouseEvent, doc: Document | null): void {
  if (!isEpubActive() || !currentIsFixedLayout || !fxlViewportEl) return;
  if (!doc && isFixedScrollbarClick(event.clientX, event.clientY)) return;

  if (
    event.button === 1 ||
    (event.button === 0 &&
      !epubGestures.isPenTextSelecting() &&
      !shouldAllowFixedTextSelectOnPress(doc, event.button, event.clientX, event.clientY))
  ) {
    event.preventDefault();
  }
}

function handleFixedPointerDown(event: PointerEvent, doc: Document | null): void {
  if (!isEpubActive() || !currentIsFixedLayout || !fxlViewportEl) return;
  if (event.pointerType !== "mouse") return;
  if (event.button !== 0 && event.button !== 1) return;
  if (!doc && isFixedScrollbarClick(event.clientX, event.clientY)) return;

  if (fxlZoomCamera.isActive()) {
    fxlZoomCamera.settle();
  }

  fxlLastScreenX = event.screenX;
  fxlLastScreenY = event.screenY;
  viewportEl?.focus({ preventScroll: true });

  if (shouldAllowFixedTextSelectOnPress(doc, event.button, event.clientX, event.clientY)) {
    return;
  }

  if (event.button === 0 && !isFixedRendererScrollable() && isEpubInteractiveDragEnabled()) {
    return;
  }

  clearFixedTextHoverTimer();
  setFixedTextHoverReady(false);

  if (fxlSpaceKeyDown && event.button === 0) {
    fxlSpaceUsedForPan = true;
  }

  const startedOnLink = Boolean(resolveTargetElement(event.target)?.closest?.("a[href]"));
  const captureEl: Element | null = doc ? doc.documentElement : fxlViewportEl;

  fxlPanDrag = {
    pointerId: event.pointerId,
    button: event.button,
    startScreenX: event.screenX,
    startScreenY: event.screenY,
    startScrollLeft: fxlViewportEl.scrollLeft,
    startScrollTop: fxlViewportEl.scrollTop,
    moved: false,
    startedOnLink,
    captureEl,
  };

  if (event.button === 1 && captureEl) {
    try {
      captureEl.setPointerCapture(event.pointerId);
    } catch {
      // Ignore capture failures on synthetic/cancelled pointers.
    }
  }
}

function advanceFixedPanDrag(event: PointerEvent): boolean {
  if (!fxlPanDrag || event.pointerId !== fxlPanDrag.pointerId || !fxlViewportEl) {
    return false;
  }

  fxlLastScreenX = event.screenX;
  fxlLastScreenY = event.screenY;

  const dx = event.screenX - fxlPanDrag.startScreenX;
  const dy = event.screenY - fxlPanDrag.startScreenY;

  if (
    !fxlPanDrag.moved &&
    dx * dx + dy * dy >= PAN_DRAG_THRESHOLD_PX * PAN_DRAG_THRESHOLD_PX
  ) {
    fxlPanDrag.moved = true;
    updateFixedViewportCursorClasses();
    if (fxlPanDrag.captureEl) {
      try {
        fxlPanDrag.captureEl.setPointerCapture(event.pointerId);
      } catch {
        // Ignore if pointer already lifted.
      }
    }
  }

  if (fxlPanDrag.moved) {
    fxlViewportEl.scrollLeft = fxlPanDrag.startScrollLeft - dx;
    fxlViewportEl.scrollTop = fxlPanDrag.startScrollTop - dy;
  }
  return true;
}

function handleFixedWindowPointerMove(event: PointerEvent): void {
  if (event.pointerType !== "mouse") return;
  if (advanceFixedPanDrag(event)) {
    return;
  }
}

function handleFixedDocPointerMove(event: PointerEvent, doc: Document): void {
  if (!isEpubActive() || !currentIsFixedLayout || event.pointerType !== "mouse") return;
  if (advanceFixedPanDrag(event)) {
    return;
  }

  fxlLastScreenX = event.screenX;
  fxlLastScreenY = event.screenY;
  fxlTextHoverDoc = doc;
  fxlTextHoverClientX = event.clientX;
  fxlTextHoverClientY = event.clientY;

  if ((event.buttons & 1) !== 0) return;

  if (fxlSpaceKeyDown) {
    clearFixedTextHoverTimer();
    setFixedTextHoverReady(false);
    return;
  }

  if (fxlTextHoverReady) {
    const stillOverText = isPointOverFixedText(doc, event.clientX, event.clientY);
    const distSq =
      (event.screenX - fxlTextHoverAnchorScreenX) ** 2 +
      (event.screenY - fxlTextHoverAnchorScreenY) ** 2;
    if (!stillOverText || distSq > TEXT_HOVER_MOVE_TOLERANCE_PX * TEXT_HOVER_MOVE_TOLERANCE_PX) {
      setFixedTextHoverReady(false);
      scheduleFixedTextHoverIdleCheck();
    }
    return;
  }

  scheduleFixedTextHoverIdleCheck();
}

function finishFixedPanDrag(event: PointerEvent): void {
  if (event.pointerType !== "mouse") return;
  if (!fxlPanDrag) {
    if (isEpubActive() && currentIsFixedLayout) {
      for (const doc of getActiveFixedIframeDocs()) {
        updateFixedTextSelectionClass(doc);
      }
      scheduleFixedTextHoverIdleCheck();
    }
    return;
  }
  if (event.pointerId !== fxlPanDrag.pointerId) return;

  const finished = fxlPanDrag;
  fxlPanDrag = null;
  releaseFixedPanCapture(finished);
  updateFixedViewportCursorClasses();

  if (finished.moved) {
    if (finished.startedOnLink) {
      clearSuppressFixedLinkClick();
      suppressNextFixedLinkClick = true;
      suppressFixedLinkClickTimer = window.setTimeout(() => {
        suppressFixedLinkClickTimer = null;
        suppressNextFixedLinkClick = false;
      }, 60);
    }
  } else if (finished.button === 0 && !finished.startedOnLink) {
    clearActiveFixedSelections();
  }

  scheduleFixedTextHoverIdleCheck();
}

function handleWindowBlur(): void {
  epubTurnQueue.cancelRepeat();
  epubGestures.reset();
  fxlTouchPinchState = null;
  fxlGesturePanning = false;
  if (!isEpubActive()) return;
  if (currentIsFixedLayout) {
    if (fxlZoomCamera.isActive()) {
      fxlZoomCamera.settle();
    }
    cancelFixedPanInteraction();
  }
}

function injectFixedIframeInteractionStyles(doc: Document): void {
  if (doc.querySelector('style[data-setsuha-fxl-ui="1"]')) return;
  const styleEl = doc.createElement("style");
  styleEl.setAttribute("data-setsuha-fxl-ui", "1");
  styleEl.textContent = `
    html, body {
      cursor: default;
      user-select: none !important;
      -webkit-user-select: none !important;
      touch-action: none !important;
    }
    img, svg, a {
      -webkit-user-drag: none !important;
      user-drag: none !important;
    }
    a, a * {
      cursor: pointer;
    }
    html.pl-fxl-text-select-ready,
    html.pl-fxl-text-select-ready *,
    html.pl-fxl-has-selection,
    html.pl-fxl-has-selection * {
      user-select: text !important;
      -webkit-user-select: text !important;
    }
    html.pl-fxl-text-select-ready {
      cursor: text;
    }
    html.pl-fxl-panning,
    html.pl-fxl-panning *,
    html.pl-fxl-space-pan,
    html.pl-fxl-space-pan * {
      cursor: default !important;
      user-select: none !important;
      -webkit-user-select: none !important;
    }
  `;
  (doc.head ?? doc.documentElement)?.append(styleEl);
}

function wireFixedIframeInteraction(doc: Document): void {
  if (wiredFixedDocs.has(doc)) return;
  wiredFixedDocs.add(doc);

  injectFixedIframeInteractionStyles(doc);
  doc.addEventListener("dragstart", (event) => {
    event.preventDefault();
  });
  doc.addEventListener("mousedown", (event) => handleFixedMouseDown(event, doc));
  doc.addEventListener("auxclick", (event) => {
    if (event.button === 1) {
      event.preventDefault();
    }
  });
  doc.addEventListener("pointerdown", (event) => handleFixedPointerDown(event, doc));
  doc.addEventListener("pointermove", (event) => handleFixedDocPointerMove(event, doc));
  doc.addEventListener("pointerup", finishFixedPanDrag);
  doc.addEventListener("pointercancel", finishFixedPanDrag);
  doc.addEventListener("pointerleave", () => {
    if (fxlPanDrag) return;
    if (fxlTextHoverDoc === doc) {
      fxlTextHoverDoc = null;
      clearFixedTextHoverTimer();
      setFixedTextHoverReady(false);
    }
  });
  doc.addEventListener("selectionchange", () => updateFixedTextSelectionClass(doc));
  epubGestures.attachTarget(doc);
  attachContextMenuDocument(doc);
}

function wireFixedViewportEvents(viewport: HTMLDivElement): void {
  viewport.addEventListener("dragstart", (event) => {
    event.preventDefault();
  });
  viewport.addEventListener("mousedown", (event) => handleFixedMouseDown(event, null));
  viewport.addEventListener("auxclick", (event) => {
    if (event.button === 1 && isEpubActive() && currentIsFixedLayout) {
      event.preventDefault();
    }
  });
  viewport.addEventListener("pointerdown", (event) => handleFixedPointerDown(event, null));
  viewport.addEventListener(
    "scroll",
    () => {
      fxlScrollTracker.handleScrollEvent();
      if (
        fxlGlActive &&
        activeSpreadGlManaged &&
        !fxlZoomCamera.isActive() &&
        !epubTurnAnimator.isActive() &&
        !epubInteractiveAbort
      ) {
        renderFixedSpreadGlFrame();
      }
    },
    { passive: true }
  );
  epubGestures.attachTarget(viewport);
}

function handleWheel(event: WheelEvent): void {
  if (!isEpubActive()) return;

  if (event.ctrlKey || event.metaKey) {
    event.preventDefault();
    const dy =
      event.deltaMode === 1
        ? event.deltaY * 40
        : event.deltaMode === 2
          ? event.deltaY * (viewportEl?.clientHeight || window.innerHeight)
          : event.deltaY;
    if (dy === 0) return;

    const anchor = currentIsFixedLayout ? wheelEventToParentAnchor(event) : null;
    const isDiscrete = event.deltaMode !== 0 || Math.abs(dy) >= CTRL_WHEEL_STEP_PX;
    if (isDiscrete) {
      ctrlWheelDelta = 0;
      const dir: 1 | -1 = dy < 0 ? 1 : -1;
      if (currentIsFixedLayout) stepFixedZoom(dir, anchor);
      else stepFontSize(dir);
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

    if (currentIsFixedLayout) {
      while (Math.abs(ctrlWheelDelta) >= CTRL_WHEEL_MICRO_STEP_PX) {
        const stepDir: 1 | -1 = ctrlWheelDelta < 0 ? 1 : -1;
        ctrlWheelDelta += stepDir * CTRL_WHEEL_MICRO_STEP_PX;
        stepFixedZoom(stepDir, anchor);
      }
    } else if (Math.abs(ctrlWheelDelta) >= CTRL_WHEEL_STEP_PX) {
      const dir: 1 | -1 = ctrlWheelDelta < 0 ? 1 : -1;
      ctrlWheelDelta = 0;
      stepFontSize(dir);
    }
    return;
  }

  if (currentIsFixedLayout && fxlZoomCamera.isActive()) {
    fxlZoomCamera.settle();
  }

  // Let zoomed-in fixed-layout pages pan smoothly with the mouse wheel.
  if (isFixedRendererScrollable()) {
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
    const dir: 1 | -1 = wheelTurnDelta > 0 ? 1 : -1;
    wheelTurnDelta = 0;
    turnPage(dir, "discrete");
  }
}

function hasIframeDraggedFiles(event: DragEvent): boolean {
  const types = event.dataTransfer?.types;
  return Boolean(types && Array.from(types).includes("Files"));
}

function wireIframeDocument(doc: Document): void {
  if (wiredDocuments.has(doc)) return;
  wiredDocuments.add(doc);

  doc.addEventListener("keydown", handleKeyDown);
  doc.addEventListener("keyup", handleKeyUp);
  doc.addEventListener("wheel", handleWheel, { passive: false });
  doc.addEventListener("mousedown", (event) => {
    if (currentIsFixedLayout || event.button !== 0) return;
    if (canStartReflowMouseDrag(doc, event.target, event.clientX, event.clientY)) {
      event.preventDefault();
    }
  });
  doc.addEventListener("dragenter", (event) => {
    if (!hasIframeDraggedFiles(event)) return;
    event.preventDefault();
    if (event.dataTransfer) {
      event.dataTransfer.dropEffect = "copy";
    }
    dragFileEnterCallback?.();
  });
  doc.addEventListener("dragover", (event) => {
    if (!hasIframeDraggedFiles(event)) return;
    event.preventDefault();
    if (event.dataTransfer) {
      event.dataTransfer.dropEffect = "copy";
    }
    dragFileEnterCallback?.();
  });
  doc.addEventListener("drop", (event) => {
    const file = event.dataTransfer?.files?.[0];
    if (hasIframeDraggedFiles(event) || (event.dataTransfer?.files?.length ?? 0) > 0) {
      event.preventDefault();
    }
    if (file) {
      dropFileCallback?.(file);
    }
  });
  epubGestures.attachTarget(doc);
  attachContextMenuDocument(doc);
}

const DANGEROUS_URI_ATTRS = new Set(["href", "src", "action", "formaction"]);
const STRIPPED_EPUB_ELEMENTS = new Set([
  "script",
  "object",
  "embed",
  "iframe",
  "applet",
  "base",
]);
const EPUB_IFRAME_CSP =
  "default-src 'none'; img-src blob: data:; style-src blob: 'unsafe-inline'; font-src blob: data:; media-src blob: data:; object-src 'none'; frame-src 'none'; connect-src 'none'; base-uri 'none'; form-action 'none'";

function clearIframesInContainer(container: ParentNode | null | undefined): void {
  if (!container) return;
  for (const iframe of container.querySelectorAll("iframe")) {
    try {
      iframe.src = "about:blank";
    } catch {
      // Ignore detach/navigation errors while clearing iframes.
    }
  }
}

function isMarkupMime(rawType?: string): boolean {
  const base = (rawType ?? "").split(";")[0].trim().toLowerCase();
  return base === "application/xhtml+xml" || base === "text/html" || base === "image/svg+xml";
}

function isUnsafeScriptUri(rawValue: string): boolean {
  const cleaned = rawValue.replace(/[\u0000-\u0020]+/g, "").toLowerCase();
  return (
    cleaned.startsWith("javascript:") ||
    cleaned.startsWith("vbscript:") ||
    cleaned.startsWith("data:text/html")
  );
}

/**
 * Strips active/nested/redirect elements (`script`, `object`, `embed`, `iframe`, `applet`, `base`,
 * `<meta http-equiv="refresh">`), inline `on*` handlers, and unsafe URIs, and injects a strict CSP.
 */
function sanitizeEpubMarkup(
  markup: string,
  rawMimeType: string
): { content: string; mimeType: string } {
  const baseMime = rawMimeType.split(";")[0].trim().toLowerCase();
  const parser = new DOMParser();
  let resolvedMime: DOMParserSupportedType =
    baseMime === "text/html"
      ? "text/html"
      : baseMime === "image/svg+xml"
        ? "image/svg+xml"
        : "application/xhtml+xml";

  let doc = parser.parseFromString(markup, resolvedMime);
  if (
    resolvedMime === "application/xhtml+xml" &&
    (doc.querySelector("parsererror") || !doc.documentElement?.namespaceURI)
  ) {
    resolvedMime = "text/html";
    doc = parser.parseFromString(markup, resolvedMime);
  }

  for (const el of Array.from(doc.querySelectorAll("*"))) {
    const tag = el.localName.toLowerCase();
    if (STRIPPED_EPUB_ELEMENTS.has(tag)) {
      el.remove();
      continue;
    }
    if (tag === "meta") {
      const httpEquivAttr = Array.from(el.attributes).find(
        (attr) => attr.localName.toLowerCase() === "http-equiv"
      );
      if (httpEquivAttr && httpEquivAttr.value.trim().toLowerCase() === "refresh") {
        el.remove();
      }
    }
  }

  for (const el of Array.from(doc.querySelectorAll("*"))) {
    for (const attr of Array.from(el.attributes)) {
      const localName = attr.localName.toLowerCase();
      const name = attr.name.toLowerCase();
      if (name.startsWith("on") || localName.startsWith("on")) {
        el.removeAttributeNode(attr);
        continue;
      }
      if (
        (DANGEROUS_URI_ATTRS.has(localName) ||
          (localName === "href" && attr.namespaceURI === "http://www.w3.org/1999/xlink")) &&
        isUnsafeScriptUri(attr.value)
      ) {
        el.removeAttributeNode(attr);
      }
    }
  }

  if (resolvedMime === "application/xhtml+xml" || resolvedMime === "text/html") {
    const root = doc.documentElement;
    if (root) {
      let head: Element | null = doc.querySelector("head");
      if (!head) {
        head = root.namespaceURI
          ? doc.createElementNS(root.namespaceURI, "head")
          : doc.createElement("head");
        root.prepend(head);
      }
      const cspMeta = root.namespaceURI
        ? doc.createElementNS(root.namespaceURI, "meta")
        : doc.createElement("meta");
      cspMeta.setAttribute("http-equiv", "Content-Security-Policy");
      cspMeta.setAttribute("content", EPUB_IFRAME_CSP);
      head.prepend(cspMeta);
    }
  }

  return {
    content: new XMLSerializer().serializeToString(doc),
    mimeType: resolvedMime,
  };
}

interface EpubEntryNameResolver {
  exactSizeMap: Map<string, number>;
  resolveName: (rawName: string) => string | null;
}

function createEntryNameResolver(entries: RustEpubZipEntry[]): EpubEntryNameResolver {
  const exactSizeMap = new Map<string, number>();
  const lowerLookup = new Map<string, string>();

  for (const entry of entries) {
    const norm = normalizeEntryPath(entry.filename);
    exactSizeMap.set(norm, entry.size);
    lowerLookup.set(norm.toLowerCase(), norm);
  }

  const resolveName = (rawName: string): string | null => {
    const norm = normalizeEntryPath(rawName);
    if (exactSizeMap.has(norm)) return norm;
    try {
      const decoded = normalizeEntryPath(decodeURIComponent(norm));
      if (exactSizeMap.has(decoded)) return decoded;
      const lowerDecoded = lowerLookup.get(decoded.toLowerCase());
      if (lowerDecoded) return lowerDecoded;
    } catch {
      // Ignore malformed percent escapes and fall back to lowercase lookup.
    }
    return lowerLookup.get(norm.toLowerCase()) ?? null;
  };

  return { exactSizeMap, resolveName };
}

function resolveEpubRelativeHref(baseEntry: string, rawHref: string): string | null {
  const trimmed = rawHref.trim();
  if (!trimmed || trimmed.startsWith("#")) return null;
  if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed)) return null;
  const withoutHash = trimmed.split("#")[0]?.split("?")[0]?.trim() ?? "";
  if (!withoutHash) return null;
  try {
    const baseNorm = normalizeEntryPath(baseEntry);
    const url = new URL(withoutHash, `https://epub.invalid/${baseNorm}`);
    if (url.origin !== "https://epub.invalid") return null;
    const relPath = normalizeEntryPath(url.pathname.slice(1));
    return fxlResolveEntryName ? fxlResolveEntryName(relPath) : relPath;
  } catch {
    return null;
  }
}

function createEpubLoader(
  docId: number,
  openInfo: RustEpubOpenInfo,
  resolver: EpubEntryNameResolver,
  onBytesRead?: (bytes: number) => void
): EpubLoader {
  const { exactSizeMap, resolveName } = resolver;

  return {
    entries: openInfo.entries,
    getSize: (name: string) => {
      const resolved = resolveName(name);
      return resolved ? (exactSizeMap.get(resolved) ?? 0) : 0;
    },
    loadText: async (name: string) => {
      if (docId !== activeDocId) {
        throw new CancelledEpubLoadError();
      }
      const resolved = resolveName(name);
      if (!resolved) return null;
      const buffer = await invoke<ArrayBuffer>("epub_read_entry", {
        docId,
        name: resolved,
      });
      if (docId !== activeDocId) {
        throw new CancelledEpubLoadError();
      }
      onBytesRead?.(buffer.byteLength);
      const text = fxlUtf8Decoder.decode(buffer);
      if (currentIsFixedLayout && /\.(?:xhtml|html|htm)$/i.test(resolved)) {
        const imgMatches = text.match(/<img\b[^>]*\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)')/gi);
        if (imgMatches && imgMatches.length === 1) {
          const singleSrcMatch = imgMatches[0].match(/\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
          const rawImgSrc = singleSrcMatch?.[1] ?? singleSrcMatch?.[2];
          if (rawImgSrc) {
            const resolvedImg = resolveEpubRelativeHref(resolved, rawImgSrc);
            if (resolvedImg) {
              fxlTextImgHrefMap.set(resolved, resolvedImg);
            }
          }
        }
      }
      return text;
    },
    loadBlob: async (name: string, type?: string) => {
      if (docId !== activeDocId) {
        throw new CancelledEpubLoadError();
      }
      const resolved = resolveName(name);
      if (!resolved) return null;
      const buffer = await invoke<ArrayBuffer>("epub_read_entry", {
        docId,
        name: resolved,
      });
      if (docId !== activeDocId) {
        throw new CancelledEpubLoadError();
      }
      onBytesRead?.(buffer.byteLength);
      const opaque = isOpaqueImageHeader(new Uint8Array(buffer));
      if (opaque !== null) {
        fxlEntryOpaqueCache.set(resolved, opaque);
      }
      return new Blob([buffer], { type: guessMimeType(resolved, type) });
    },
  };
}

const MAX_FXL_DIRECT_IMAGES = 24;
const fxlResolvedPlanMap = new Map<number, SimpleImageFixedPage | null>();
let fxlHtmlPremountAbort: AbortController | null = null;

function cleanupFixedSpreadElement(container: ParentNode | null | undefined): void {
  if (!container) return;
  for (const iframe of container.querySelectorAll("iframe")) {
    try {
      if (iframe.contentDocument) {
        epubGestures.detachTarget(iframe.contentDocument);
        detachContextMenuDocument(iframe.contentDocument);
      }
    } catch {
      // Ignore cross-frame access errors while tearing down iframes.
    }
  }
  clearIframesInContainer(container);
  for (const img of container.querySelectorAll("img")) {
    img.removeAttribute("src");
  }
}

function isFxlImageUrlInCache(url: string): boolean {
  for (const entry of fxlDirectImageCache.values()) {
    if (entry.objectUrl === url) return true;
  }
  return false;
}

function syncDisplayedFixedImageUrls(): void {
  fxlDisplayedImageUrls.clear();
  const collectSpread = (spread: MountedFixedSpread | null | undefined): void => {
    if (!spread) return;
    for (const frame of [spread.center, spread.left, spread.right]) {
      if (!frame || frame.kind !== "image") continue;
      if (frame.imageEntry.objectUrl) {
        fxlDisplayedImageUrls.add(frame.imageEntry.objectUrl);
      }
      if (frame.imgEl.src) {
        fxlDisplayedImageUrls.add(frame.imgEl.src);
      }
    }
  };
  collectSpread(activeFixedSpread);
  collectSpread(animatingFixedSpread);
  for (const ready of fxlReadyHtmlSpreads.values()) {
    collectSpread(ready);
  }
}

function safeRevokeFxlImageUrl(url: string): void {
  if (!url) return;
  if (fxlDisplayedImageUrls.has(url) || isFxlImageUrlInCache(url)) {
    fxlPendingRevokeImageUrls.add(url);
    return;
  }
  fxlPendingRevokeImageUrls.delete(url);
  URL.revokeObjectURL(url);
}

function flushPendingFxlImageRevokes(): void {
  for (const url of Array.from(fxlPendingRevokeImageUrls)) {
    if (!fxlDisplayedImageUrls.has(url) && !isFxlImageUrlInCache(url)) {
      fxlPendingRevokeImageUrls.delete(url);
      URL.revokeObjectURL(url);
    }
  }
}

function evictFxlDirectImage(imageHref: string): number {
  const entry = fxlDirectImageCache.get(imageHref);
  if (!entry) return 0;
  fxlDirectImageCache.delete(imageHref);
  const glKey = fxlDirectImageKey(imageHref);
  if (!fxlPinnedGlKeys.has(glKey)) {
    fxlGlTextureCache.deleteImageKey(glKey);
  }
  entry.decodedImg.onload = null;
  entry.decodedImg.onerror = null;
  entry.decodedImg.src = "";
  safeRevokeFxlImageUrl(entry.objectUrl);
  return entry.estimatedBytes;
}

function clearAllFixedDirectImages(): void {
  const urls = new Set<string>(fxlPendingRevokeImageUrls);
  for (const url of fxlDisplayedImageUrls) {
    urls.add(url);
  }
  for (const entry of fxlDirectImageCache.values()) {
    entry.decodedImg.onload = null;
    entry.decodedImg.onerror = null;
    entry.decodedImg.src = "";
    urls.add(entry.objectUrl);
  }
  fxlDirectImageCache.clear();
  fxlDirectImageInFlight.clear();
  fxlDisplayedImageUrls.clear();
  fxlPendingRevokeImageUrls.clear();
  fxlResolvedPlanMap.clear();
  fxlInFlightGlBuilds.clear();
  fxlPinnedGlKeys.clear();
  fxlGlTextureCache.clear();
  fxlGlRenderer?.clear();
  for (const url of urls) {
    URL.revokeObjectURL(url);
  }
}

function clearReadyHtmlSpreads(): void {
  fxlHtmlPremountAbort?.abort();
  fxlHtmlPremountAbort = null;
  for (const ready of fxlReadyHtmlSpreads.values()) {
    cleanupFixedSpreadElement(ready.rootEl);
    ready.rootEl.remove();
  }
  fxlReadyHtmlSpreads.clear();
  fxlReadyHtmlInFlight.clear();
  syncDisplayedFixedImageUrls();
}

function getReadyHtmlSpreadKey(
  docId: number,
  spreadIdx: number,
  side: FixedSpreadSide
): string {
  return `${docId}:${spreadIdx}:${side}:${getTwoPageMode() ? "2" : "1"}:${
    isFixedPortraitMode() ? "p" : "l"
  }`;
}

function pruneReadyHtmlSpreads(spreadIdx: number): void {
  for (const [key, ready] of Array.from(fxlReadyHtmlSpreads.entries())) {
    if (Math.abs(ready.spreadIndex - spreadIdx) > FIXED_WINDOW_RADIUS) {
      fxlReadyHtmlSpreads.delete(key);
      cleanupFixedSpreadElement(ready.rootEl);
      ready.rootEl.remove();
    }
  }
  while (fxlReadyHtmlSpreads.size > FXL_READY_HTML_SPREAD_LIMIT) {
    let victimKey: string | null = null;
    let maxDist = -1;
    for (const [key, ready] of fxlReadyHtmlSpreads.entries()) {
      const dist = Math.abs(ready.spreadIndex - spreadIdx);
      if (dist > maxDist) {
        maxDist = dist;
        victimKey = key;
      }
    }
    if (!victimKey) break;
    const evicted = fxlReadyHtmlSpreads.get(victimKey);
    fxlReadyHtmlSpreads.delete(victimKey);
    if (evicted) {
      cleanupFixedSpreadElement(evicted.rootEl);
      evicted.rootEl.remove();
    }
  }
  syncDisplayedFixedImageUrls();
}

async function readEpubEntryBuffer(docId: number, entryName: string): Promise<ArrayBuffer | null> {
  if (docId !== activeDocId || !fxlResolveEntryName) return null;
  const resolved = fxlResolveEntryName(entryName);
  if (!resolved) return null;
  const buffer = await invoke<ArrayBuffer>("epub_read_entry", {
    docId,
    name: resolved,
  });
  if (docId !== activeDocId) {
    throw new CancelledEpubLoadError();
  }
  return buffer;
}

async function loadFxlCssText(docId: number, cssHref: string): Promise<string | null> {
  const resolved = fxlResolveEntryName ? fxlResolveEntryName(cssHref) : cssHref;
  if (!resolved) return null;
  const existing = fxlCssCache.get(resolved);
  if (existing) return existing;

  let loadPromise: Promise<string | null>;
  loadPromise = readEpubEntryBuffer(docId, resolved)
    .then((buf) => (buf ? fxlUtf8Decoder.decode(buf) : null))
    .catch((err) => {
      if (docId !== activeDocId && fxlCssCache.get(resolved) === loadPromise) {
        fxlCssCache.delete(resolved);
      }
      if (err instanceof CancelledEpubLoadError) throw err;
      return null;
    });
  fxlCssCache.set(resolved, loadPromise);
  return loadPromise;
}

async function getFxlSectionPlan(
  docId: number,
  sectionIndex: number
): Promise<SimpleImageFixedPage | null> {
  if (docId !== activeDocId || !currentBook || !currentIsFixedLayout) return null;
  const existing = fxlSectionPlanCache.get(sectionIndex);
  if (existing) return existing;

  const section = currentBook.sections[sectionIndex];
  const rawEntry = section?.id;
  const resolvedEntry = rawEntry && fxlResolveEntryName ? fxlResolveEntryName(rawEntry) : rawEntry;
  if (!resolvedEntry) {
    fxlResolvedPlanMap.set(sectionIndex, null);
    return null;
  }

  let planPromise: Promise<SimpleImageFixedPage | null> | null = null;
  planPromise = (async (): Promise<SimpleImageFixedPage | null> => {
    try {
      const xhtmlBuf = await readEpubEntryBuffer(docId, resolvedEntry);
      if (!xhtmlBuf || docId !== activeDocId) return null;
      const xhtml = fxlUtf8Decoder.decode(xhtmlBuf);
      const cssHrefs = extractStylesheetHrefsFromMarkup(xhtml);
      const resolvedCssPaths: string[] = [];
      for (const rawCssHref of cssHrefs) {
        const resolvedCss = resolveEpubRelativeHref(resolvedEntry, rawCssHref);
        if (!resolvedCss) {
          // Unresolvable stylesheet — delegate safely to iframe path.
          fxlResolvedPlanMap.set(sectionIndex, null);
          return null;
        }
        resolvedCssPaths.push(resolvedCss);
      }
      const cssTexts = await Promise.all(
        resolvedCssPaths.map((cssPath) => loadFxlCssText(docId, cssPath))
      );
      if (docId !== activeDocId) return null;
      if (cssTexts.some((text) => text === null)) {
        fxlResolvedPlanMap.set(sectionIndex, null);
        return null;
      }
      const plan = parseSimpleImageFixedPage(
        xhtml,
        cssTexts as string[],
        (href) => resolveEpubRelativeHref(resolvedEntry, href) ?? ""
      );
      fxlResolvedPlanMap.set(sectionIndex, plan);
      if (plan) {
        fixedSectionDims.set(sectionIndex, { width: plan.width, height: plan.height });
      }
      return plan;
    } catch {
      if (docId !== activeDocId && fxlSectionPlanCache.get(sectionIndex) === planPromise) {
        fxlSectionPlanCache.delete(sectionIndex);
      } else if (docId === activeDocId) {
        fxlResolvedPlanMap.set(sectionIndex, null);
      }
      return null;
    }
  })();

  fxlSectionPlanCache.set(sectionIndex, planPromise);
  return planPromise;
}

function decodeDirectImageUrl(url: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.decoding = "async";
    const fail = (): void => {
      img.onload = null;
      img.onerror = null;
      img.src = "";
      resolve(null);
    };
    img.onload = () => {
      if (img.naturalWidth <= 0 || img.naturalHeight <= 0) {
        fail();
        return;
      }
      const finish = (): void => {
        img.onload = null;
        img.onerror = null;
        resolve(img);
      };
      if (typeof img.decode === "function") {
        void img.decode().catch(() => undefined).finally(finish);
      } else {
        finish();
      }
    };
    img.onerror = fail;
    img.src = url;
  });
}

async function loadFxlDirectImage(
  docId: number,
  imageHref: string
): Promise<CachedFxlDirectImage | null> {
  if (docId !== activeDocId) return null;
  const cached = fxlDirectImageCache.get(imageHref);
  if (cached) {
    cached.lastUsedSeq = ++fxlImageCacheUseSeq;
    return cached;
  }
  const existing = fxlDirectImageInFlight.get(imageHref);
  if (existing) {
    const entry = await existing;
    if (entry && docId === activeDocId) {
      entry.lastUsedSeq = ++fxlImageCacheUseSeq;
    }
    return entry;
  }

  let loadPromise: Promise<CachedFxlDirectImage | null> | null = null;
  loadPromise = (async (): Promise<CachedFxlDirectImage | null> => {
    let objectUrl = "";
    try {
      const buffer = await readEpubEntryBuffer(docId, imageHref);
      if (!buffer || docId !== activeDocId) return null;
      const bytes = new Uint8Array(buffer);
      const isOpaque = isOpaqueImageHeader(bytes);
      if (isOpaque !== null) {
        fxlEntryOpaqueCache.set(imageHref, isOpaque);
      }
      const blob = new Blob([buffer], { type: guessMimeType(imageHref) });
      objectUrl = URL.createObjectURL(blob);
      const decodedImg = await decodeDirectImageUrl(objectUrl);
      if (!decodedImg || docId !== activeDocId) {
        URL.revokeObjectURL(objectUrl);
        return null;
      }

      const estimatedBytes =
        buffer.byteLength + Math.max(0, decodedImg.naturalWidth * decodedImg.naturalHeight * 4);
      const entry: CachedFxlDirectImage = {
        imageHref,
        objectUrl,
        decodedImg,
        bytesLength: buffer.byteLength,
        naturalWidth: decodedImg.naturalWidth,
        naturalHeight: decodedImg.naturalHeight,
        isOpaque,
        estimatedBytes,
        lastUsedSeq: ++fxlImageCacheUseSeq,
      };
      const prev = fxlDirectImageCache.get(imageHref);
      if (prev && prev.objectUrl !== objectUrl) {
        evictFxlDirectImage(imageHref);
      }
      fxlDirectImageCache.set(imageHref, entry);
      return entry;
    } catch {
      if (objectUrl) {
        URL.revokeObjectURL(objectUrl);
      }
      return null;
    } finally {
      if (fxlDirectImageInFlight.get(imageHref) === loadPromise) {
        fxlDirectImageInFlight.delete(imageHref);
      }
    }
  })();

  fxlDirectImageInFlight.set(imageHref, loadPromise);
  return loadPromise;
}

function getFixedKeepSet(spreadIdx: number): Set<number> {
  const keep = new Set<number>();
  if (fixedSpreads.length === 0) {
    const start = Math.max(0, currentSectionIndex - FIXED_WINDOW_RADIUS);
    const end = Math.min((currentBook?.sections.length ?? 1) - 1, currentSectionIndex + FIXED_WINDOW_RADIUS);
    for (let i = start; i <= end; i += 1) {
      keep.add(i);
    }
    return keep;
  }
  const minSpread = Math.max(0, spreadIdx - FIXED_WINDOW_RADIUS);
  const maxSpread = Math.min(fixedSpreads.length - 1, spreadIdx + FIXED_WINDOW_RADIUS);
  for (let s = minSpread; s <= maxSpread; s += 1) {
    for (const idx of fixedSpreads[s]?.indices ?? []) {
      keep.add(idx);
    }
  }
  return keep;
}

function getFixedRunwaySpreadIndices(spreadIdx: number, direction: TurnDirection): number[] {
  const out: number[] = [];
  if (fixedSpreads.length === 0) return out;
  const maxIdx = fixedSpreads.length - 1;
  for (let step = 1; step <= FXL_PRELOAD_AHEAD_SPREADS; step += 1) {
    const candidate = spreadIdx + step * direction;
    if (candidate >= 0 && candidate <= maxIdx) {
      out.push(candidate);
    }
  }
  for (let step = 1; step <= FXL_PRELOAD_BEHIND_SPREADS; step += 1) {
    const candidate = spreadIdx - step * direction;
    if (candidate >= 0 && candidate <= maxIdx) {
      out.push(candidate);
    }
  }
  return out;
}

function getFixedSectionSpreadDist(sectionIndex: number, spreadIdx: number): number {
  const secSpread = fixedSectionToSpread.get(sectionIndex);
  return secSpread !== undefined
    ? Math.abs(secSpread - spreadIdx)
    : Math.abs(sectionIndex - currentSectionIndex);
}

function getFixedLoadedBytesTotal(): number {
  let total = 0;
  for (const entry of fxlDirectImageCache.values()) {
    total += entry.estimatedBytes;
  }
  if (fixedLoader && currentBook) {
    for (const idx of fixedLoader.getLoadedIndices()) {
      total += fixedLoadedSectionBytes.get(idx) ?? (currentBook.sections[idx]?.size || 0);
    }
  }
  return total;
}

function pruneFixedLoadedByBudget(docId: number, spreadIdx: number): void {
  if (!currentIsFixedLayout || docId !== activeDocId || !currentBook) return;

  const activeIndices = fixedSpreads[spreadIdx]?.indices ?? [currentSectionIndex];
  const activeSet = new Set(activeIndices);
  const activeImageHrefs = new Set<string>();
  for (const idx of activeIndices) {
    const plan = fxlResolvedPlanMap.get(idx);
    if (plan?.imageHref) activeImageHrefs.add(plan.imageHref);
  }
  for (const frame of [activeFixedSpread?.center, activeFixedSpread?.left, activeFixedSpread?.right]) {
    if (frame?.kind === "image") {
      activeImageHrefs.add(frame.imageEntry.imageHref);
    }
  }

  // Always protect the immediate ahead spread (+1) from byte-budget eviction so the next
  // page turn stays instant even on large artbook spreads (~68 MB decoded PNG).
  const protectedAheadImageHrefs = new Set<string>();
  const aheadSpreadIdx = spreadIdx + lastTurnDirection;
  if (aheadSpreadIdx >= 0 && aheadSpreadIdx < fixedSpreads.length) {
    for (const secIdx of fixedSpreads[aheadSpreadIdx]?.indices ?? []) {
      const plan = fxlResolvedPlanMap.get(secIdx);
      if (plan?.imageHref && !activeImageHrefs.has(plan.imageHref)) {
        protectedAheadImageHrefs.add(plan.imageHref);
      }
    }
  }

  const runwaySpreads = getFixedRunwaySpreadIndices(spreadIdx, lastTurnDirection);
  const runwayPriority = new Map<string, { dist: number; isBehind: number }>();
  for (const rSpreadIdx of runwaySpreads) {
    const dist = Math.abs(rSpreadIdx - spreadIdx);
    const isBehind = (rSpreadIdx - spreadIdx) * lastTurnDirection < 0 ? 1 : 0;
    for (const secIdx of fixedSpreads[rSpreadIdx]?.indices ?? []) {
      const plan = fxlResolvedPlanMap.get(secIdx);
      if (!plan?.imageHref || activeImageHrefs.has(plan.imageHref)) continue;
      const prev = runwayPriority.get(plan.imageHref);
      if (!prev || isBehind < prev.isBehind || (isBehind === prev.isBehind && dist < prev.dist)) {
        runwayPriority.set(plan.imageHref, { dist, isBehind });
      }
    }
  }

  let totalBytes = getFixedLoadedBytesTotal();

  // First trim cached direct images outside the active + runway spreads if over budget or entry cap.
  if (totalBytes > maxFixedLoadedBytes || fxlDirectImageCache.size > MAX_FXL_DIRECT_IMAGES) {
    const outsideImages = Array.from(fxlDirectImageCache.values())
      .filter(
        (entry) =>
          !activeImageHrefs.has(entry.imageHref) &&
          !protectedAheadImageHrefs.has(entry.imageHref) &&
          !runwayPriority.has(entry.imageHref)
      )
      .sort((a, b) => a.lastUsedSeq - b.lastUsedSeq);
    for (const entry of outsideImages) {
      if (totalBytes <= maxFixedLoadedBytes && fxlDirectImageCache.size <= MAX_FXL_DIRECT_IMAGES) {
        break;
      }
      totalBytes = Math.max(0, totalBytes - evictFxlDirectImage(entry.imageHref));
    }
  }

  if (totalBytes <= maxFixedLoadedBytes && fxlDirectImageCache.size <= MAX_FXL_DIRECT_IMAGES) {
    flushPendingFxlImageRevokes();
    return;
  }

  const keepSet = getFixedKeepSet(spreadIdx);
  type EvictionCandidate =
    | {
        kind: "image";
        imageHref: string;
        bytes: number;
        outside: number;
        behind: number;
        dist: number;
        seq: number;
      }
    | {
        kind: "iframe";
        sectionIndex: number;
        bytes: number;
        outside: number;
        behind: number;
        dist: number;
      };

  const candidates: EvictionCandidate[] = [];
  for (const entry of fxlDirectImageCache.values()) {
    if (activeImageHrefs.has(entry.imageHref) || protectedAheadImageHrefs.has(entry.imageHref)) {
      continue;
    }
    const info = runwayPriority.get(entry.imageHref);
    candidates.push({
      kind: "image",
      imageHref: entry.imageHref,
      bytes: entry.estimatedBytes,
      outside: info ? 0 : 1,
      behind: info ? info.isBehind : 1,
      dist: info ? info.dist : 999,
      seq: entry.lastUsedSeq,
    });
  }

  if (fixedLoader) {
    for (const idx of fixedLoader.getLoadedIndices()) {
      if (activeSet.has(idx)) continue;
      const spreadA = fixedSectionToSpread.get(idx) ?? spreadIdx;
      candidates.push({
        kind: "iframe",
        sectionIndex: idx,
        bytes: fixedLoadedSectionBytes.get(idx) ?? (currentBook.sections[idx]?.size || 0),
        outside: keepSet.has(idx) ? 0 : 1,
        behind: (spreadA - spreadIdx) * lastTurnDirection < 0 ? 1 : 0,
        dist: getFixedSectionSpreadDist(idx, spreadIdx),
      });
    }
  }

  candidates.sort((a, b) =>
    compareFixedEvictionCandidates(
      {
        outside: a.outside,
        dist: a.dist,
        behind: a.behind,
        seq: a.kind === "image" ? a.seq : 0,
      },
      {
        outside: b.outside,
        dist: b.dist,
        behind: b.behind,
        seq: b.kind === "image" ? b.seq : 0,
      }
    )
  );

  const iframeVictims: number[] = [];
  for (const candidate of candidates) {
    const overBytes = totalBytes > maxFixedLoadedBytes;
    const overCount = fxlDirectImageCache.size > MAX_FXL_DIRECT_IMAGES;
    if (!overBytes && !overCount) break;
    if (candidate.kind === "image") {
      totalBytes = Math.max(0, totalBytes - evictFxlDirectImage(candidate.imageHref));
    } else if (overBytes) {
      iframeVictims.push(candidate.sectionIndex);
      totalBytes = Math.max(0, totalBytes - candidate.bytes);
    }
  }

  if (iframeVictims.length > 0 && fixedLoader) {
    void fixedLoader.unloadSections(iframeVictims);
  }
  fxlGlTextureCache.evictToBudget(0, getFxlGlEvictionPolicy());
  flushPendingFxlImageRevokes();
}

async function preloadFixedSpreadDirect(docId: number, spreadIdx: number): Promise<void> {
  if (!currentIsFixedLayout || docId !== activeDocId || !currentBook) return;
  const spread = fixedSpreads[spreadIdx];
  if (!spread) return;
  const plans = await Promise.all(spread.indices.map((idx) => getFxlSectionPlan(docId, idx)));
  if (docId !== activeDocId || !currentIsFixedLayout) return;
  const uniqueHrefs = new Set<string>();
  for (const plan of plans) {
    if (plan?.imageHref && !fxlDirectImageCache.has(plan.imageHref)) {
      uniqueHrefs.add(plan.imageHref);
    }
  }
  if (uniqueHrefs.size === 0) return;
  await Promise.all(Array.from(uniqueHrefs).map((href) => loadFxlDirectImage(docId, href)));
}

function kickoffFixedDirectPreload(docId: number, spreadIdx: number, direction: TurnDirection): void {
  if (!currentIsFixedLayout || docId !== activeDocId || !currentBook) return;
  const myPreloadSeq = ++fxlPreloadSeq;

  const estimateSpreadBytes = (): number => {
    const seen = new Set<string>();
    let activeBytes = 0;
    for (const secIdx of fixedSpreads[spreadIdx]?.indices ?? []) {
      const plan = fxlResolvedPlanMap.get(secIdx);
      if (!plan?.imageHref || seen.has(plan.imageHref)) continue;
      seen.add(plan.imageHref);
      const entry = fxlDirectImageCache.get(plan.imageHref);
      if (entry) activeBytes += entry.estimatedBytes;
    }
    if (activeBytes > 0) return activeBytes;
    let maxEntry = 0;
    for (const entry of fxlDirectImageCache.values()) {
      if (entry.estimatedBytes > maxEntry) maxEntry = entry.estimatedBytes;
    }
    return maxEntry;
  };

  const isSpreadFullyCached = (idx: number): boolean => {
    const spread = fixedSpreads[idx];
    if (!spread) return true;
    for (const secIdx of spread.indices) {
      const plan = fxlResolvedPlanMap.get(secIdx);
      if (plan === undefined) return false;
      if (plan && !fxlDirectImageCache.has(plan.imageHref)) return false;
    }
    return true;
  };

  void (async () => {
    // Stage 1: Give immediate ahead spread (+1) 100% priority without parallel background contention.
    const aheadIdx = spreadIdx + direction;
    if (aheadIdx >= 0 && aheadIdx < fixedSpreads.length) {
      await preloadFixedSpreadDirect(docId, aheadIdx);
      if (docId !== activeDocId || myPreloadSeq !== fxlPreloadSeq) return;
    }

    // Reclaim older out-of-window spreads before deciding whether -1 and +2/+3 fit within budget.
    pruneFixedLoadedByBudget(docId, currentFixedSpreadIndex);

    const behindIdx = spreadIdx - direction;
    if (
      behindIdx >= 0 &&
      behindIdx < fixedSpreads.length &&
      !isSpreadFullyCached(behindIdx) &&
      shouldPreloadExtendedFixedSpread({
        totalLoadedBytes: getFixedLoadedBytesTotal(),
        estimatedSpreadBytes: estimateSpreadBytes(),
        maxBudgetBytes: maxFixedLoadedBytes,
      })
    ) {
      await preloadFixedSpreadDirect(docId, behindIdx);
      if (docId !== activeDocId || myPreloadSeq !== fxlPreloadSeq) return;
    }

    // Stage 2: Load extended ahead runway (+2, +3) only while total bytes remain safely under budget.
    if (!fixedRenderInFlight) {
      for (let step = 2; step <= FXL_PRELOAD_AHEAD_SPREADS; step += 1) {
        if (docId !== activeDocId || myPreloadSeq !== fxlPreloadSeq || fixedRenderInFlight) {
          return;
        }
        const targetIdx = spreadIdx + step * direction;
        if (targetIdx < 0 || targetIdx >= fixedSpreads.length) break;
        if (!isSpreadFullyCached(targetIdx)) {
          if (
            !shouldPreloadExtendedFixedSpread({
              totalLoadedBytes: getFixedLoadedBytesTotal(),
              estimatedSpreadBytes: estimateSpreadBytes(),
              maxBudgetBytes: maxFixedLoadedBytes,
            })
          ) {
            break;
          }
          await preloadFixedSpreadDirect(docId, targetIdx);
        }
      }
    }

    if (docId === activeDocId && myPreloadSeq === fxlPreloadSeq) {
      pruneFixedLoadedByBudget(docId, currentFixedSpreadIndex);
      scheduleFxlNeighborGlPrewarm(docId, targetFixedPosition);
      statusIndicator.scheduleMemoryRefresh(180);
    }
  })();
}

async function premountHtmlNeighborSpread(docId: number, neighborSpreadIdx: number): Promise<void> {
  if (
    docId !== activeDocId ||
    !currentIsFixedLayout ||
    !currentBook ||
    !fixedLoader ||
    !fxlCanvasWrapEl ||
    fixedRenderInFlight
  ) {
    return;
  }
  const spread = fixedSpreads[neighborSpreadIdx];
  if (!spread) return;

  const plans = await Promise.all(spread.indices.map((idx) => getFxlSectionPlan(docId, idx)));
  if (docId !== activeDocId || !currentIsFixedLayout || fixedRenderInFlight) return;
  // Direct-image spreads mount in ~2ms cleanly from `fxlDirectImageCache`; only pre-mount HTML spreads.
  if (plans.every((plan) => plan !== null)) return;

  const defaultSide: FixedSpreadSide =
    spread.center !== undefined ? "center" : currentBook.dir === "rtl" ? "right" : "left";
  const readyKey = getReadyHtmlSpreadKey(docId, neighborSpreadIdx, defaultSide);
  if (fxlReadyHtmlSpreads.has(readyKey) || fxlReadyHtmlInFlight.has(readyKey)) return;

  if (!fxlHtmlPremountAbort || fxlHtmlPremountAbort.signal.aborted) {
    fxlHtmlPremountAbort = new AbortController();
  }
  const bgController = fxlHtmlPremountAbort;

  const premountPromise = (async (): Promise<MountedFixedSpread | null> => {
    const spreadEl = document.createElement("div");
    spreadEl.className = "epub-fxl-spread is-staging";
    const isStillValid = (): boolean =>
      docId === activeDocId &&
      currentIsFixedLayout &&
      !bgController.signal.aborted &&
      Math.abs(neighborSpreadIdx - currentFixedSpreadIndex) <= FIXED_WINDOW_RADIUS;

    try {
      const loadSectionResources = async (
        idx: number | undefined
      ): Promise<{
        plan: SimpleImageFixedPage | null;
        directImg: CachedFxlDirectImage | null;
        iframeUrl: string | null;
      }> => {
        if (idx === undefined) return { plan: null, directImg: null, iframeUrl: null };
        const plan = await getFxlSectionPlan(docId, idx);
        if (!isStillValid()) return { plan: null, directImg: null, iframeUrl: null };
        if (plan) {
          const directImg = await loadFxlDirectImage(docId, plan.imageHref);
          if (directImg) return { plan, directImg, iframeUrl: null };
        }
        const iframeUrl = fixedLoader ? await fixedLoader.loadSection(idx) : null;
        return { plan: null, directImg: null, iframeUrl };
      };

      const shapeKey = `${spread.center ?? ""}:${spread.left ?? ""}:${spread.right ?? ""}`;
      fxlCanvasWrapEl.append(spreadEl);

      let mounted: MountedFixedSpread | null = null;
      if (spread.center !== undefined) {
        const res = await loadSectionResources(spread.center);
        if (!isStillValid()) return null;
        const centerFrame = await mountFixedFrameIntoStaging(
          spreadEl,
          docId,
          bgController.signal,
          isStillValid,
          spread.center,
          res.plan,
          res.directImg,
          res.iframeUrl
        );
        if (!centerFrame || !isStillValid()) return null;
        mounted = {
          spreadIndex: neighborSpreadIdx,
          side: "center",
          rootEl: spreadEl,
          center: centerFrame,
        };
      } else {
        const leftRes = await loadSectionResources(spread.left);
        if (!isStillValid()) return null;
        const rightRes = await loadSectionResources(spread.right);
        if (!isStillValid()) return null;
        const [leftFrame, rightFrame] = await Promise.all([
          mountFixedFrameIntoStaging(
            spreadEl,
            docId,
            bgController.signal,
            isStillValid,
            spread.left,
            leftRes.plan,
            leftRes.directImg,
            leftRes.iframeUrl
          ),
          mountFixedFrameIntoStaging(
            spreadEl,
            docId,
            bgController.signal,
            isStillValid,
            spread.right,
            rightRes.plan,
            rightRes.directImg,
            rightRes.iframeUrl
          ),
        ]);
        if (!leftFrame || !rightFrame || !isStillValid()) return null;
        matchSpreadPartnerViewports(leftFrame, rightFrame);
        const effectiveSide: FixedSpreadSide = leftFrame.blank
          ? "right"
          : rightFrame.blank
            ? "left"
            : defaultSide;
        mounted = {
          spreadIndex: neighborSpreadIdx,
          side: effectiveSide,
          rootEl: spreadEl,
          left: leftFrame,
          right: rightFrame,
        };
      }

      if (!currentBook || !isStillValid()) return null;
      rebuildFixedSpreadLayout(currentBook);
      const updated = fixedSpreads[neighborSpreadIdx];
      const nextShapeKey = updated
        ? `${updated.center ?? ""}:${updated.left ?? ""}:${updated.right ?? ""}`
        : "";
      if (nextShapeKey !== shapeKey) {
        return null;
      }

      // Background pre-mount sizes the off-screen spread without touching the live zoomed viewport scroll/axes.
      layoutFixedSpread(mounted, { applyViewportAxes: false });
      fxlReadyHtmlSpreads.set(getReadyHtmlSpreadKey(docId, neighborSpreadIdx, mounted.side), mounted);
      pruneReadyHtmlSpreads(currentFixedSpreadIndex);
      if (fxlGlActive && Math.abs(neighborSpreadIdx - currentFixedSpreadIndex) <= 1) {
        const prewarmDesc = buildFixedSpreadGlDescriptor(mounted);
        if (prewarmDesc) {
          void ensureFixedSpreadGlTextures(docId, prewarmDesc, "fit");
        }
      }
      return mounted;
    } catch {
      return null;
    } finally {
      fxlReadyHtmlInFlight.delete(readyKey);
      const kept = Array.from(fxlReadyHtmlSpreads.values()).some((s) => s.rootEl === spreadEl);
      if (!kept && activeFixedSpread?.rootEl !== spreadEl) {
        cleanupFixedSpreadElement(spreadEl);
        spreadEl.remove();
      }
    }
  })();

  fxlReadyHtmlInFlight.set(readyKey, premountPromise);
  await premountPromise;
}

function enforceFixedWindowAndPreload(docId: number, spreadIdx: number): void {
  if (!currentIsFixedLayout || docId !== activeDocId || !fixedLoader) return;

  // Run outside-window unloads through the serialized loader queue, resolving the keep set
  // when executed so rapid subsequent turns never have distant assets prematurely freed.
  void fixedLoader.unloadOutside(() => getFixedKeepSet(currentFixedSpreadIndex));
  pruneReadyHtmlSpreads(spreadIdx);
  pruneFixedLoadedByBudget(docId, spreadIdx);
  kickoffFixedDirectPreload(docId, spreadIdx, lastTurnDirection);

  if (htmlPremountTimer !== null) {
    window.clearTimeout(htmlPremountTimer);
    htmlPremountTimer = null;
  }

  const neighborOffsets = [lastTurnDirection, -lastTurnDirection];
  const neighborSpreadIndices = neighborOffsets
    .map((delta) => spreadIdx + delta)
    .filter((idx) => idx >= 0 && idx < fixedSpreads.length);
  if (neighborSpreadIndices.length === 0) return;

  htmlPremountTimer = window.setTimeout(() => {
    htmlPremountTimer = null;
    if (docId !== activeDocId || !currentIsFixedLayout || fixedRenderInFlight) return;
    void (async () => {
      for (const nSpreadIdx of neighborSpreadIndices) {
        if (docId !== activeDocId || !currentIsFixedLayout || fixedRenderInFlight) return;
        if (Math.abs(nSpreadIdx - currentFixedSpreadIndex) > FIXED_WINDOW_RADIUS) continue;
        await premountHtmlNeighborSpread(docId, nSpreadIdx);
      }
      if (docId === activeDocId) {
        pruneFixedLoadedByBudget(docId, currentFixedSpreadIndex);
        statusIndicator.scheduleMemoryRefresh(180);
      }
    })();
  }, HTML_PREMOUNT_DELAY_MS);
}

function wireFixedIframeLinks(doc: Document, docId: number, sectionIndex: number): void {
  doc.addEventListener("click", (event) => {
    if (suppressNextFixedLinkClick || epubGestures.wasRecentSwipe()) {
      event.preventDefault();
      return;
    }
    const target = resolveTargetElement(event.target);
    const anchor = target?.closest?.("a") ?? null;
    if (!anchor) return;
    const rawHref =
      anchor.getAttribute("href") ?? anchor.getAttributeNS("http://www.w3.org/1999/xlink", "href");
    if (!rawHref) return;
    event.preventDefault();
    if (!currentBook || docId !== activeDocId) return;

    const section = currentBook.sections[sectionIndex];
    const resolvedHref = section?.resolveHref?.(rawHref) ?? rawHref;
    if (currentBook.isExternal?.(resolvedHref)) {
      void invoke("open_external_url", { url: resolvedHref }).catch(() => {
        // Ignore disallowed or unlaunchable external links cleanly.
      });
      return;
    }

    const dest = currentBook.resolveHref?.(resolvedHref);
    if (dest && typeof dest.index === "number" && dest.index >= 0) {
      lastTurnDirection = dest.index >= currentSectionIndex ? 1 : -1;
      goToFixedSection(dest.index);
    }
  });
}

function cancelPendingFixedRender(): void {
  cancelEpubFxlTurnAnimation("cancel");
  fixedRenderSeq += 1;
  activeFixedAbort?.abort();
  activeFixedAbort = null;
  cleanupFixedSpreadElement(stagingFixedSpreadEl);
  stagingFixedSpreadEl?.remove();
  stagingFixedSpreadEl = null;
  fixedRenderInFlight = false;
}

function matchSpreadPartnerViewports(
  leftFrame: MountedFixedFrame,
  rightFrame: MountedFixedFrame
): void {
  if (leftFrame.blank && !rightFrame.blank) {
    leftFrame.width = rightFrame.width;
    leftFrame.height = rightFrame.height;
  } else if (rightFrame.blank && !leftFrame.blank) {
    rightFrame.width = leftFrame.width;
    rightFrame.height = leftFrame.height;
  } else if (!leftFrame.blank && !rightFrame.blank) {
    // Belt-and-suspenders: if one paired page omits its viewport (e.g. nav.xhtml), match its partner.
    if (!leftFrame.hasExplicitViewport && rightFrame.hasExplicitViewport) {
      leftFrame.width = rightFrame.width;
      leftFrame.height = rightFrame.height;
    } else if (!rightFrame.hasExplicitViewport && leftFrame.hasExplicitViewport) {
      rightFrame.width = leftFrame.width;
      rightFrame.height = leftFrame.height;
    }
  }
}

function resolveDirectImageFullBleedOpacity(
  directPlan: SimpleImageFixedPage,
  directImage: CachedFxlDirectImage
): boolean {
  const natW = directImage.naturalWidth;
  const natH = directImage.naturalHeight;
  let explicitRect: RectLike;
  if (directPlan.sizing === "natural") {
    const left = directPlan.align === "right" ? directPlan.width - natW : 0;
    explicitRect = { left, top: 0, width: natW, height: natH, right: left + natW, bottom: natH };
  } else if (directPlan.sizing === "fill") {
    explicitRect = {
      left: 0,
      top: 0,
      width: directPlan.width,
      height: directPlan.height,
      right: directPlan.width,
      bottom: directPlan.height,
    };
  } else {
    const scale = Math.min(
      directPlan.width / Math.max(1, natW),
      directPlan.height / Math.max(1, natH)
    );
    const w = natW * scale;
    const h = natH * scale;
    const left = (directPlan.width - w) / 2;
    const top = (directPlan.height - h) / 2;
    explicitRect = { left, top, width: w, height: h, right: left + w, bottom: top + h };
  }

  const samples = getFullBleedImageCornerSamples(
    explicitRect,
    directPlan.width,
    directPlan.height,
    natW,
    natH
  );
  if (!samples) return false;
  if (directImage.isOpaque !== null) {
    return directImage.isOpaque;
  }

  const opaque = hasOpaqueFullBleedImage(
    [directImage.decodedImg],
    directPlan.width,
    directPlan.height,
    explicitRect
  );
  directImage.isOpaque = opaque;
  fxlEntryOpaqueCache.set(directPlan.imageHref, opaque);
  return opaque;
}

function resolveIframeOpaqueFullBleed(
  sectionIndex: number,
  imgs: HTMLImageElement[],
  dims: FixedPageDims
): boolean {
  if (imgs.length === 1) {
    const rawEntry = currentBook?.sections[sectionIndex]?.id;
    const resolvedSection =
      rawEntry && fxlResolveEntryName ? fxlResolveEntryName(rawEntry) : rawEntry;
    const mappedImg = resolvedSection ? fxlTextImgHrefMap.get(resolvedSection) : undefined;
    if (mappedImg && fxlEntryOpaqueCache.get(mappedImg) === true) {
      const rect = imgs[0].getBoundingClientRect();
      return (
        getFullBleedImageCornerSamples(
          rect,
          dims.width,
          dims.height,
          imgs[0].naturalWidth,
          imgs[0].naturalHeight
        ) !== null
      );
    }
  }
  return hasOpaqueFullBleedImage(imgs, dims.width, dims.height);
}

function createDirectImageFixedFrameSync(
  wrapperEl: HTMLDivElement,
  sectionIndex: number,
  directPlan: SimpleImageFixedPage,
  directImage: CachedFxlDirectImage
): Extract<MountedFixedFrame, { kind: "image" }> {
  const imgEl = document.createElement("img");
  imgEl.className = "epub-fxl-direct-img";
  imgEl.decoding = "async";
  imgEl.draggable = false;
  imgEl.alt = "";
  imgEl.dataset.epubImageName = directImage.imageHref;
  imgEl.src = directImage.objectUrl;
  wrapperEl.append(imgEl);

  const dims = { width: directPlan.width, height: directPlan.height };
  fixedSectionDims.set(sectionIndex, dims);
  currentFixedPageDims = dims;

  if (directPlan.backgroundColor) {
    wrapperEl.style.backgroundColor = directPlan.backgroundColor;
  } else {
    const isOpaqueFullBleed = resolveDirectImageFullBleedOpacity(directPlan, directImage);
    wrapperEl.style.backgroundColor = isOpaqueFullBleed ? "transparent" : "#ffffff";
  }

  return {
    kind: "image",
    sectionIndex,
    wrapperEl,
    imgEl,
    width: directPlan.width,
    height: directPlan.height,
    blank: false,
    hasExplicitViewport: true,
    directPlan,
    imageEntry: directImage,
  };
}

async function mountFixedFrameIntoStaging(
  spreadEl: HTMLDivElement,
  docId: number,
  signal: AbortSignal,
  isStillValid: () => boolean,
  sectionIndex: number | undefined,
  directPlan: SimpleImageFixedPage | null,
  directImage: CachedFxlDirectImage | null,
  iframeUrl: string | null
): Promise<MountedFixedFrame | null> {
  const wrapperEl = document.createElement("div");
  wrapperEl.className = "epub-fxl-frame-wrap";
  spreadEl.append(wrapperEl);

  if (sectionIndex === undefined) {
    return {
      kind: "blank",
      sectionIndex: -1,
      wrapperEl,
      width: currentFixedPageDims.width,
      height: currentFixedPageDims.height,
      blank: true,
      hasExplicitViewport: false,
    };
  }

  const abortPromise = new Promise<void>((resolve) => {
    if (signal.aborted) {
      resolve();
    } else {
      signal.addEventListener("abort", () => resolve(), { once: true });
    }
  });

  if (directPlan && directImage) {
    const frame = createDirectImageFixedFrameSync(wrapperEl, sectionIndex, directPlan, directImage);
    if (typeof frame.imgEl.decode === "function") {
      await Promise.race([frame.imgEl.decode().catch(() => undefined), abortPromise]);
    }
    if (signal.aborted || docId !== activeDocId || !isStillValid()) {
      return null;
    }
    return frame;
  }

  if (!iframeUrl) {
    throw new Error(`Could not load EPUB page ${sectionIndex + 1}.`);
  }

  const iframeEl = document.createElement("iframe");
  iframeEl.className = "epub-fxl-iframe";
  iframeEl.setAttribute("sandbox", "allow-same-origin");
  iframeEl.setAttribute("scrolling", "no");
  wrapperEl.append(iframeEl);

  const loaded = await new Promise<boolean>((resolve) => {
    if (signal.aborted) {
      resolve(false);
      return;
    }
    const onDone = (ok: boolean) => {
      resolve(ok);
    };
    iframeEl.addEventListener("load", () => onDone(true), { once: true, signal });
    iframeEl.addEventListener("error", () => onDone(false), { once: true, signal });
    signal.addEventListener("abort", () => onDone(false), { once: true });
    iframeEl.src = iframeUrl;
  });

  if (!loaded || signal.aborted || docId !== activeDocId || !isStillValid()) {
    return null;
  }

  const doc = iframeEl.contentDocument;
  let imgs: HTMLImageElement[] = [];
  if (doc) {
    wireIframeDocument(doc);
    wireFixedIframeInteraction(doc);
    wireFixedIframeLinks(doc, docId, sectionIndex);

    imgs = Array.from(doc.querySelectorAll("img"));
    for (const img of imgs) {
      img.draggable = false;
    }
    for (const anchor of doc.querySelectorAll("a")) {
      if (isElementNode(anchor) && "draggable" in anchor) {
        (anchor as HTMLAnchorElement).draggable = false;
      }
    }
    if (imgs.length > 0) {
      const decodeAll = Promise.all(
        imgs.map((img) =>
          typeof img.decode === "function" ? img.decode().catch(() => undefined) : Promise.resolve()
        )
      );
      await Promise.race([decodeAll, abortPromise]);
    }
  }

  if (signal.aborted || docId !== activeDocId || !isStillValid()) {
    return null;
  }

  const viewport = doc
    ? readFixedPageViewport(doc)
    : {
        dims: fixedSectionDims.get(sectionIndex) ?? currentFixedPageDims,
        explicit: fixedSectionDims.has(sectionIndex),
      };
  if (viewport.explicit) {
    fixedSectionDims.set(sectionIndex, viewport.dims);
    currentFixedPageDims = viewport.dims;
  }

  if (doc) {
    // Size the hidden staging iframe to its fixed viewport first so positioned images (e.g. right: 0)
    // measure accurately before checking whether the artwork covers all 4 page corners.
    iframeEl.style.width = `${viewport.dims.width}px`;
    iframeEl.style.height = `${viewport.dims.height}px`;
    const docColorScheme = doc.defaultView?.getComputedStyle(doc.documentElement).colorScheme;
    iframeEl.style.colorScheme = docColorScheme === "dark" ? "dark" : "light";
    doc.documentElement.style.overflow = "hidden";

    if (!hasExplicitDocumentBackground(doc)) {
      const isOpaqueFullBleed = resolveIframeOpaqueFullBleed(sectionIndex, imgs, viewport.dims);
      // Avoid a white paper layer behind full-bleed dark images (prevents white corner fringe).
      doc.documentElement.style.backgroundColor = isOpaqueFullBleed ? "transparent" : "#ffffff";
    }
  }

  return {
    kind: "iframe",
    sectionIndex,
    wrapperEl,
    iframeEl,
    width: viewport.dims.width,
    height: viewport.dims.height,
    blank: false,
    hasExplicitViewport: viewport.explicit,
  };
}

function syncFixedSpreadSearchHighlights(scrollToActive = false): void {
  if (!currentIsFixedLayout || !activeFixedSpread) return;
  const activeMatch =
    activeEpubSearchMatchIndex >= 0 ? epubSearchMatches[activeEpubSearchMatchIndex] : null;
  const frames = [activeFixedSpread.center, activeFixedSpread.left, activeFixedSpread.right];
  for (const frame of frames) {
    if (!frame || frame.kind !== "iframe") continue;
    const doc = frame.iframeEl.contentDocument;
    if (!doc) continue;
    if (!epubSearchQuery) {
      clearDocumentSearchHighlights(doc);
      continue;
    }
    const activeIdx =
      activeMatch && activeMatch.sectionIndex === frame.sectionIndex
        ? activeMatch.matchIndexInSection
        : null;
    const activeRange = applyDocumentSearchHighlights(doc, epubSearchQuery, activeIdx);
    if (scrollToActive && activeRange && activeIdx !== null) {
      scrollFixedMatchIntoView(frame, activeRange);
    }
  }
  if (!epubTurnAnimator.isActive() && !epubInteractiveAbort) {
    syncActiveFixedSpreadGl();
  }
}

function scrollFixedMatchIntoView(
  frame: Extract<MountedFixedFrame, { kind: "iframe" }>,
  range: Range
): void {
  if (!fxlViewportEl || fxlFitPage) return;
  if (fxlZoomCamera.isActive()) {
    fxlZoomCamera.settle();
  }
  const maxLeft = Math.max(0, fxlViewportEl.scrollWidth - fxlViewportEl.clientWidth);
  const maxTop = Math.max(0, fxlViewportEl.scrollHeight - fxlViewportEl.clientHeight);
  if (maxLeft <= 0 && maxTop <= 0) return;

  const rect = range.getBoundingClientRect();
  if (!rect || (rect.width === 0 && rect.height === 0)) return;

  const wrapRect = frame.wrapperEl.getBoundingClientRect();
  const vpRect = fxlViewportEl.getBoundingClientRect();
  if (wrapRect.width <= 0 || wrapRect.height <= 0) return;

  const scaleX = frame.width > 0 ? wrapRect.width / frame.width : 1;
  const scaleY = frame.height > 0 ? wrapRect.height / frame.height : 1;
  const matchCenterVpX = wrapRect.left - vpRect.left + (rect.left + rect.width * 0.5) * scaleX;
  const matchCenterVpY = wrapRect.top - vpRect.top + (rect.top + rect.height * 0.5) * scaleY;

  const targetLeft = clamp(
    fxlViewportEl.scrollLeft + matchCenterVpX - fxlViewportEl.clientWidth * 0.5,
    0,
    maxLeft
  );
  const targetTop = clamp(
    fxlViewportEl.scrollTop + matchCenterVpY - fxlViewportEl.clientHeight * 0.5,
    0,
    maxTop
  );
  if (
    Math.abs(targetLeft - fxlViewportEl.scrollLeft) > 1 ||
    Math.abs(targetTop - fxlViewportEl.scrollTop) > 1
  ) {
    fxlViewportEl.scrollLeft = targetLeft;
    fxlViewportEl.scrollTop = targetTop;
    fxlScrollTracker.syncFromViewport();
  }
}

function isPairedFixedMount(spread: MountedFixedSpread | null | undefined): boolean {
  if (!spread || spread.center || !spread.left || !spread.right) return false;
  if (spread.left.blank || spread.right.blank) return false;
  return (
    spread.left.wrapperEl.style.display !== "none" &&
    spread.right.wrapperEl.style.display !== "none"
  );
}

interface FixedTurnAnimationRequest {
  direction: TurnDirection;
  inputKind: TurnInputKind;
  isBurst?: boolean;
}

interface PreparedPrevFixedSpreadTurn {
  plan: ReturnType<typeof resolvePageTurnPlan>;
  outW: number;
  outH: number;
  spineX: number;
  glDesc: FixedSpreadGlDescriptor | null;
}

function resolveFxlBookCoverCurl(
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

function resolveFxlDomBookCover(
  prevSpread: MountedFixedSpread,
  nextMounted: MountedFixedSpread,
  outW: number,
  outH: number,
  inW: number,
  inH: number
): { mode: "open" | "close"; spreadSpineX: number } | null {
  const outPaired = isPairedFixedMount(prevSpread);
  const inPaired = isPairedFixedMount(nextMounted);
  if (!outPaired && inPaired && nextMounted.left && nextMounted.right) {
    if (
      isBookCoverSoloEligible(
        { width: outW, height: outH },
        { width: nextMounted.left.wrapperEl.offsetWidth, height: nextMounted.left.wrapperEl.offsetHeight },
        { width: nextMounted.right.wrapperEl.offsetWidth, height: nextMounted.right.wrapperEl.offsetHeight }
      )
    ) {
      return {
        mode: "open",
        spreadSpineX: nextMounted.left.wrapperEl.offsetWidth || Math.round(inW * 0.5),
      };
    }
  } else if (outPaired && !inPaired && prevSpread.left && prevSpread.right) {
    if (
      isBookCoverSoloEligible(
        { width: inW, height: inH },
        { width: prevSpread.left.wrapperEl.offsetWidth, height: prevSpread.left.wrapperEl.offsetHeight },
        { width: prevSpread.right.wrapperEl.offsetWidth, height: prevSpread.right.wrapperEl.offsetHeight }
      )
    ) {
      return {
        mode: "close",
        spreadSpineX: prevSpread.left.wrapperEl.offsetWidth || Math.round(outW * 0.5),
      };
    }
  }
  return null;
}

interface PreparedFxlGlTurnTransition {
  effectiveMode: "slide" | "curl";
  isTwoPageCurl: boolean;
  bookCoverCurl?: BookCoverCurlSpec;
  twoPageSpreadCurl?: TwoPageSpreadCurlSpec;
  curlFrontCss: { x: number; y: number; w: number; h: number };
  curlMeshGeom: {
    frontX: number;
    frontY: number;
    frontW: number;
    frontH: number;
    backX: number;
    backY: number;
    backW: number;
    backH: number;
    spineX: number;
  } | null;
  slideTravelPx: number;
  buildFrame: (
    easedProgress: number,
    pointerYFraction?: number,
    tiltTan?: number,
    coneStrength?: number
  ) => ImageGlTurnTransition;
}

function prepareFxlGlTurnTransition(options: {
  fromDesc: FixedSpreadGlDescriptor;
  toDesc: FixedSpreadGlDescriptor;
  requestedMode: "slide" | "curl";
  visualDirection: 1 | -1;
  turnDirection: TurnDirection;
}): PreparedFxlGlTurnTransition | null {
  if (!fxlGlActive || !fxlGlRenderer || fxlGlRenderer.isContextLost()) return null;
  const metrics = getFxlViewportMetrics();
  if (!metrics) return null;

  const { fromDesc, toDesc, requestedMode, visualDirection, turnDirection } = options;
  for (const slot of fromDesc.slots) {
    fxlPinnedGlKeys.add(slot.imageKey);
  }
  for (const slot of toDesc.slots) {
    fxlPinnedGlKeys.add(slot.imageKey);
  }

  const fromOrigin = computeGlStageOrigin({
    clientWidth: metrics.clientW,
    clientHeight: metrics.clientH,
    scrollLeft: 0,
    scrollTop: 0,
    stageWidth: fromDesc.stageWidth,
    stageHeight: fromDesc.stageHeight,
    viewportPadding: FXL_VIEWPORT_PADDING_PX,
    fitsEntirely: true,
    hasHScroll: false,
    hasVScroll: false,
  });
  const toOrigin = computeGlStageOrigin({
    clientWidth: metrics.clientW,
    clientHeight: metrics.clientH,
    scrollLeft: 0,
    scrollTop: 0,
    stageWidth: toDesc.stageWidth,
    stageHeight: toDesc.stageHeight,
    viewportPadding: FXL_VIEWPORT_PADDING_PX,
    fitsEntirely: true,
    hasHScroll: false,
    hasVScroll: false,
  });

  const fromRow = buildFxlGlRowFromDescriptor(
    fromDesc,
    fromOrigin.x,
    fromOrigin.y,
    fromDesc.stageWidth,
    fromDesc.stageHeight,
    getFxlPreferredTier(fromDesc),
    true
  );
  const toRow = buildFxlGlRowFromDescriptor(
    toDesc,
    toOrigin.x,
    toOrigin.y,
    toDesc.stageWidth,
    toDesc.stageHeight,
    getFxlPreferredTier(toDesc),
    true
  );

  if (
    fromRow.slots.length === 0 ||
    toRow.slots.length === 0 ||
    fromRow.slots.some((s) => s.texture === null) ||
    toRow.slots.some((s) => s.texture === null)
  ) {
    return null;
  }

  const isTwoPageCurl =
    fromRow.isSpread &&
    toRow.isSpread &&
    fromRow.slots.length === 2 &&
    toRow.slots.length === 2;
  const bookCoverCurl =
    requestedMode === "curl" && !isTwoPageCurl
      ? resolveFxlBookCoverCurl(fromRow, toRow, visualDirection)
      : null;
  const effectiveTwoPageCurl = isTwoPageCurl || Boolean(bookCoverCurl);
  const isSingleCurl =
    turnDirection < 0 ? toRow.slots.length === 1 : fromRow.slots.length === 1;
  const effectiveMode: "slide" | "curl" =
    requestedMode === "curl" && (effectiveTwoPageCurl || isSingleCurl) ? "curl" : "slide";

  let curlFrontCss = {
    x: fromOrigin.x,
    y: fromOrigin.y,
    w: Math.max(160, fromDesc.stageWidth),
    h: Math.max(160, fromDesc.stageHeight),
  };
  let curlMeshGeom: PreparedFxlGlTurnTransition["curlMeshGeom"] = null;
  let twoPageSpreadCurl: TwoPageSpreadCurlSpec | undefined;
  let slideTravelPx = Math.max(metrics.clientW, fromDesc.stageWidth, toDesc.stageWidth) + 24;

  if (effectiveMode === "curl") {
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
    } else {
      if (isTwoPageCurl && fromRow.slots.length === 2 && toRow.slots.length === 2) {
        twoPageSpreadCurl = {
          fromLeft: {
            x: fromRow.slots[0].x,
            y: fromRow.slots[0].y,
            width: fromRow.slots[0].width,
            height: fromRow.slots[0].height,
            radii: [...fromRow.slots[0].radii],
          },
          fromRight: {
            x: fromRow.slots[1].x,
            y: fromRow.slots[1].y,
            width: fromRow.slots[1].width,
            height: fromRow.slots[1].height,
            radii: [...fromRow.slots[1].radii],
          },
          toLeft: {
            x: toRow.slots[0].x,
            y: toRow.slots[0].y,
            width: toRow.slots[0].width,
            height: toRow.slots[0].height,
            radii: [...toRow.slots[0].radii],
          },
          toRight: {
            x: toRow.slots[1].x,
            y: toRow.slots[1].y,
            width: toRow.slots[1].width,
            height: toRow.slots[1].height,
            radii: [...toRow.slots[1].radii],
          },
          visualDirection,
        };
      }
      const turningRightToLeft = visualDirection === 1;
      const frontSlot = isTwoPageCurl
        ? turningRightToLeft
          ? fromRow.slots[1]!
          : fromRow.slots[0]!
        : turnDirection < 0
          ? toRow.slots[0]!
          : fromRow.slots[0]!;
      const backSlot = isTwoPageCurl
        ? turningRightToLeft
          ? toRow.slots[0]!
          : toRow.slots[1]!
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
        spineX: visualDirection === 1 ? frontSlot.x : frontSlot.x + frontSlot.width,
      };
    }
  } else {
    let minX = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    for (const row of [fromRow, toRow]) {
      for (const s of row.slots) {
        minX = Math.min(minX, s.x);
        maxX = Math.max(maxX, s.x + s.width);
      }
    }
    const spanW = Number.isFinite(minX) && Number.isFinite(maxX) ? maxX - minX : 400;
    slideTravelPx = Math.max(metrics.clientW, spanW) + 24;
  }

  const paperBackColor: [number, number, number] =
    getResolvedTheme() === "dark" ? [0.85, 0.84, 0.82] : [0.95, 0.94, 0.92];

  return {
    effectiveMode,
    isTwoPageCurl: effectiveTwoPageCurl,
    bookCoverCurl: effectiveMode === "curl" ? (bookCoverCurl ?? undefined) : undefined,
    twoPageSpreadCurl,
    curlFrontCss,
    curlMeshGeom,
    slideTravelPx,
    buildFrame: (easedProgress, pointerYFraction, tiltTan, coneStrength) => ({
      mode: effectiveMode,
      visualDirection,
      turnDirection,
      easedProgress,
      pointerYFraction,
      tiltTan,
      coneStrength,
      fromRow,
      toRow,
      isTwoPageCurl: effectiveTwoPageCurl,
      bookCoverCurl: effectiveMode === "curl" ? (bookCoverCurl ?? undefined) : undefined,
      paperBackColor,
    }),
  };
}

/**
 * Captures `prevSpread` metrics and removes it from flex flow BEFORE `nextMounted` enters flow,
 * preventing any two-spread jump or margin shift.
 */
function preparePrevFixedSpreadForTurn(
  prevSpread: MountedFixedSpread | null,
  turnAnimation: FixedTurnAnimationRequest | undefined
): PreparedPrevFixedSpreadTurn | null {
  const plan = turnAnimation
    ? resolvePageTurnPlan({
        mode: getPageTurnAnimation(),
        reducedMotion: prefersReducedMotion(),
        inputKind: turnAnimation.inputKind,
      })
    : { animate: false, effectiveMode: "none" as PageTurnAnimation, durationMs: 0 };

  if (
    !plan.animate ||
    !turnAnimation ||
    pendingEpubTurnCut ||
    !prevSpread ||
    prevSpread.rootEl.parentElement !== fxlCanvasWrapEl ||
    !fxlCanvasWrapEl ||
    !currentBook
  ) {
    return null;
  }

  const outW = prevSpread.rootEl.offsetWidth;
  const outH = prevSpread.rootEl.offsetHeight;
  if (outW <= 0 || outH <= 0) {
    return null;
  }

  const spineX = prevSpread.left?.wrapperEl.offsetWidth || Math.round(outW * 0.5);
  const glDesc =
    fxlGlActive && fxlGlRenderer && !fxlGlRenderer.isContextLost()
      ? buildFixedSpreadGlDescriptor(prevSpread)
      : null;
  if (glDesc) {
    for (const slot of glDesc.slots) {
      fxlPinnedGlKeys.add(slot.imageKey);
    }
  }

  fxlCanvasWrapEl.classList.add("is-page-turning");
  prevSpread.rootEl.classList.add("page-turn-outgoing");
  prevSpread.rootEl.style.width = `${outW}px`;
  prevSpread.rootEl.style.height = `${outH}px`;

  return { plan, outW, outH, spineX, glDesc };
}

interface FixedNeighborPreview {
  nextPos: FixedSpreadPosition;
  mounted: MountedFixedSpread;
  readyCacheKey: string | null;
}

function buildDirectImageFixedSpreadSync(
  docId: number,
  spreadIndex: number,
  side: FixedSpreadSide
): MountedFixedSpread | null {
  if (!currentBook || !fxlCanvasWrapEl || docId !== activeDocId) return null;
  const spread = fixedSpreads[spreadIndex];
  if (!spread) return null;

  const isSectionCachedDirect = (secIdx: number | undefined): boolean => {
    if (secIdx === undefined) return true;
    const plan = fxlResolvedPlanMap.get(secIdx);
    if (!plan) return false;
    const entry = fxlDirectImageCache.get(plan.imageHref);
    return Boolean(entry && entry.decodedImg.naturalWidth > 0);
  };

  if (spread.center !== undefined) {
    if (!isSectionCachedDirect(spread.center)) return null;
  } else {
    if (!isSectionCachedDirect(spread.left) || !isSectionCachedDirect(spread.right)) return null;
  }

  const createSyncFrame = (
    spreadEl: HTMLDivElement,
    secIdx: number | undefined
  ): MountedFixedFrame => {
    const wrapperEl = document.createElement("div");
    wrapperEl.className = "epub-fxl-frame-wrap";
    spreadEl.append(wrapperEl);
    if (secIdx === undefined) {
      return {
        kind: "blank",
        sectionIndex: -1,
        wrapperEl,
        width: currentFixedPageDims.width,
        height: currentFixedPageDims.height,
        blank: true,
        hasExplicitViewport: false,
      };
    }
    const plan = fxlResolvedPlanMap.get(secIdx)!;
    const entry = fxlDirectImageCache.get(plan.imageHref)!;
    entry.lastUsedSeq = ++fxlImageCacheUseSeq;
    return createDirectImageFixedFrameSync(wrapperEl, secIdx, plan, entry);
  };

  const spreadEl = document.createElement("div");
  spreadEl.className = "epub-fxl-spread is-staging";
  fxlCanvasWrapEl.append(spreadEl);

  let mounted: MountedFixedSpread;
  if (spread.center !== undefined) {
    const centerFrame = createSyncFrame(spreadEl, spread.center);
    mounted = {
      spreadIndex,
      side: "center",
      rootEl: spreadEl,
      center: centerFrame,
    };
  } else {
    const leftFrame = createSyncFrame(spreadEl, spread.left);
    const rightFrame = createSyncFrame(spreadEl, spread.right);
    matchSpreadPartnerViewports(leftFrame, rightFrame);
    const effectiveSide: FixedSpreadSide = leftFrame.blank
      ? "right"
      : rightFrame.blank
        ? "left"
        : side;
    mounted = {
      spreadIndex,
      side: effectiveSide,
      rootEl: spreadEl,
      left: leftFrame,
      right: rightFrame,
    };
  }

  layoutFixedSpread(mounted, { applyViewportAxes: false });
  return mounted;
}

function tryPrepareFixedNeighborPreview(
  docId: number,
  nextPos: FixedSpreadPosition,
  currentSpreadIndex: number
): FixedNeighborPreview | null {
  if (!currentBook || !fxlCanvasWrapEl || docId !== activeDocId) return null;

  const syncMounted = buildDirectImageFixedSpreadSync(docId, nextPos.spreadIndex, nextPos.side);
  if (syncMounted) {
    return {
      nextPos,
      mounted: syncMounted,
      readyCacheKey: null,
    };
  }

  // Portrait half-flips within the same HTML spread mutate shared iframes; let discrete turn handle them.
  if (nextPos.spreadIndex === currentSpreadIndex) {
    return null;
  }

  let matchedKey: string | null = null;
  for (const [key, candidate] of fxlReadyHtmlSpreads.entries()) {
    if (
      candidate.spreadIndex === nextPos.spreadIndex &&
      key.startsWith(`${docId}:${nextPos.spreadIndex}:`)
    ) {
      matchedKey = key;
      break;
    }
  }
  if (!matchedKey) return null;

  const ready = fxlReadyHtmlSpreads.get(matchedKey);
  if (!ready) return null;
  fxlReadyHtmlSpreads.delete(matchedKey);
  ready.side =
    ready.center !== undefined
      ? "center"
      : ready.left?.blank
        ? "right"
        : ready.right?.blank
          ? "left"
          : nextPos.side;
  if (ready.rootEl.parentElement !== fxlCanvasWrapEl) {
    fxlCanvasWrapEl.append(ready.rootEl);
  }
  layoutFixedSpread(ready, { applyViewportAxes: false });
  return {
    nextPos,
    mounted: ready,
    readyCacheKey: matchedKey,
  };
}

function startEpubFixedInteractiveDrag(
  info: InteractiveDragStartInfo
): InteractiveDragTurnSession | null {
  if (
    !isEpubInteractiveDragEnabled() ||
    !currentIsFixedLayout ||
    !fxlViewportEl ||
    !fxlCanvasWrapEl ||
    !currentBook ||
    fixedRenderInFlight ||
    openedDocId <= 0
  ) {
    return null;
  }

  settleActiveEpubDragIfCommitting();

  const prevSpread = activeFixedSpread;
  if (!prevSpread || prevSpread.rootEl.parentElement !== fxlCanvasWrapEl) {
    return null;
  }
  if (isFixedRendererScrollable()) {
    return null;
  }

  const plan = resolvePageTurnPlan({
    mode: getPageTurnAnimation(),
    reducedMotion: prefersReducedMotion(),
    inputKind: "discrete",
  });
  if (!plan.animate) return null;

  const turnDirection = info.turnDirection;
  const stepOptions = getFixedStepOptions();
  const nextPos = stepFixedSpreadPosition(
    fixedSpreads,
    targetFixedPosition,
    turnDirection,
    stepOptions
  );
  if (
    nextPos.spreadIndex === targetFixedPosition.spreadIndex &&
    nextPos.side === targetFixedPosition.side
  ) {
    return null;
  }

  const docId = openedDocId;
  const wrapEl = fxlCanvasWrapEl;
  const vpEl = fxlViewportEl;
  if (fxlZoomCamera.isActive()) {
    fxlZoomCamera.settle();
  }
  vpEl.scrollTop = 0;
  vpEl.scrollLeft = 0;
  fxlScrollTracker.syncFromViewport();

  const outW = prevSpread.rootEl.offsetWidth;
  const outH = prevSpread.rootEl.offsetHeight;
  if (outW <= 0 || outH <= 0) return null;

  const preview = tryPrepareFixedNeighborPreview(docId, nextPos, prevSpread.spreadIndex);
  if (!preview) {
    // Prioritize decoding the requested neighbor immediately so late mid-drag pickup or release succeeds fast.
    void preloadFixedSpreadDirect(docId, nextPos.spreadIndex);
    return null;
  }

  const nextMounted = preview.mounted;
  const spineX = prevSpread.left?.wrapperEl.offsetWidth || Math.round(outW * 0.5);
  let effectiveMode: "slide" | "curl" = plan.effectiveMode === "curl" ? "curl" : "slide";
  const visualDirection = resolveVisualTurnDirection(
    turnDirection,
    currentBook.dir === "rtl" ? "rtl" : "ltr"
  );

  const prevGlDesc =
    fxlGlActive && fxlGlRenderer && !fxlGlRenderer.isContextLost()
      ? buildFixedSpreadGlDescriptor(prevSpread)
      : null;

  const prevRect = prevSpread.rootEl.getBoundingClientRect();
  const vpRect = vpEl.getBoundingClientRect();
  const vpOriginTop = vpRect.top + vpEl.clientTop;

  wrapEl.classList.add("is-page-turning");
  prevSpread.rootEl.classList.add("page-turn-outgoing");
  prevSpread.rootEl.style.width = `${outW}px`;
  prevSpread.rootEl.style.height = `${outH}px`;
  nextMounted.rootEl.classList.remove("is-staging");

  const nextGlDesc =
    prevGlDesc && fxlGlActive && fxlGlRenderer && !fxlGlRenderer.isContextLost()
      ? buildFixedSpreadGlDescriptor(nextMounted)
      : null;

  const preparedGl =
    prevGlDesc && nextGlDesc
      ? prepareFxlGlTurnTransition({
          fromDesc: prevGlDesc,
          toDesc: nextGlDesc,
          requestedMode: effectiveMode,
          visualDirection,
          turnDirection,
        })
      : null;

  if (preparedGl) {
    effectiveMode = preparedGl.effectiveMode;
    activeSpreadGlManaged = true;
    prevSpread.rootEl.classList.add("is-webgl-managed");
    nextMounted.rootEl.classList.add("is-webgl-managed");
    syncFxlGlModeClass(true);
  } else {
    activeSpreadGlManaged = false;
    prevSpread.rootEl.classList.remove("is-webgl-managed");
    nextMounted.rootEl.classList.remove("is-webgl-managed");
    syncFxlGlModeClass(false);
    fxlGlRenderer?.clear();
    alignOutgoingDomStageToIncoming(wrapEl, prevSpread.rootEl, nextMounted.rootEl, outW, outH);
  }

  const twoPageCurl =
    effectiveMode === "curl" &&
    !preparedGl &&
    isPairedFixedMount(prevSpread) &&
    isPairedFixedMount(nextMounted);
  const inW = nextMounted.rootEl.offsetWidth || outW;
  const inH = nextMounted.rootEl.offsetHeight || outH;
  const domBookCover =
    effectiveMode === "curl" && !preparedGl && !twoPageCurl
      ? resolveFxlDomBookCover(prevSpread, nextMounted, outW, outH, inW, inH)
      : null;
  const uncurlIncoming =
    effectiveMode === "curl" && !preparedGl && !twoPageCurl && !domBookCover && turnDirection < 0;
  const maxW = Math.max(outW, inW);
  const travelPx = preparedGl
    ? preparedGl.slideTravelPx
    : Math.max(vpEl.clientWidth || 800, maxW) + 24;
  const overlays =
    effectiveMode === "curl" && !preparedGl ? createDomCurlOverlays(nextMounted.rootEl) : null;

  if (!preparedGl) {
    if (twoPageCurl || domBookCover) {
      prevSpread.rootEl.style.overflow = "visible";
      prevSpread.rootEl.style.boxShadow = "none";
      nextMounted.rootEl.style.overflow = "visible";
      nextMounted.rootEl.style.boxShadow = "none";
    }
    nextMounted.rootEl.classList.add("page-turn-incoming");
  }

  const outLeftEl = prevSpread.left?.wrapperEl ?? null;
  const outRightEl = prevSpread.right?.wrapperEl ?? null;
  const inLeftEl = nextMounted.left?.wrapperEl ?? null;
  const inRightEl = nextMounted.right?.wrapperEl ?? null;

  let spanPx = travelPx;
  let curlMeshGeom: PreparedFxlGlTurnTransition["curlMeshGeom"] = null;
  if (effectiveMode === "curl") {
    if (preparedGl && preparedGl.curlMeshGeom) {
      curlMeshGeom = preparedGl.curlMeshGeom;
      spanPx = Math.max(
        160,
        preparedGl.isTwoPageCurl
          ? curlMeshGeom.frontW + curlMeshGeom.backW
          : curlMeshGeom.frontW
      );
    } else if (twoPageCurl) {
      spanPx = Math.max(160, outW);
    } else {
      spanPx = Math.max(160, maxW);
    }
  }

  const resolvePointerYFraction = (clientY: number): number => {
    if (preparedGl) {
      return clamp(
        (clientY - (vpOriginTop + preparedGl.curlFrontCss.y)) /
          Math.max(1, preparedGl.curlFrontCss.h),
        0,
        1
      );
    }
    const top = prevRect.height > 0 ? prevRect.top : vpRect.top;
    const height = prevRect.height > 0 ? prevRect.height : Math.max(1, vpRect.height);
    return clamp((clientY - top) / height, 0.06, 0.94);
  };

  let currentProgress = 0;
  let currentYFraction = resolvePointerYFraction(info.startClientY);
  const grabYFraction = Math.max(0.04, Math.min(0.96, currentYFraction));
  let currentTiltTan: number | undefined = preparedGl ? 0 : undefined;
  let currentConeStrength: number | undefined = preparedGl ? 0 : undefined;
  let finished = false;

  const drawAt = (
    progress: number,
    pointerYFraction: number,
    tiltTan?: number,
    coneStrength?: number
  ): void => {
    if (preparedGl) {
      renderFxlGlTransitionFrame(
        preparedGl.buildFrame(progress, pointerYFraction, tiltTan, coneStrength)
      );
      return;
    }
    if (effectiveMode === "curl" && overlays) {
      if (twoPageCurl) {
        applyDomTwoPageCurlFrame({
          outgoingEl: prevSpread.rootEl,
          incomingEl: nextMounted.rootEl,
          outLeft: outLeftEl,
          outRight: outRightEl,
          inLeft: inLeftEl,
          inRight: inRightEl,
          shadowEl: overlays.shadowEl,
          sheenEl: overlays.sheenEl,
          visualDirection,
          easedT: progress,
          spineX,
          width: maxW,
        });
      } else if (domBookCover) {
        applyDomBookCoverCurlFrame({
          mode: domBookCover.mode,
          outgoingEl: prevSpread.rootEl,
          incomingEl: nextMounted.rootEl,
          outLeft: outLeftEl,
          outRight: outRightEl,
          inLeft: inLeftEl,
          inRight: inRightEl,
          shadowEl: overlays.shadowEl,
          sheenEl: overlays.sheenEl,
          visualDirection,
          easedT: progress,
          outWidth: outW,
          inWidth: inW,
          spreadSpineX: domBookCover.spreadSpineX,
        });
      } else {
        const topEl = uncurlIncoming ? nextMounted.rootEl : prevSpread.rootEl;
        const underEl = uncurlIncoming ? prevSpread.rootEl : nextMounted.rootEl;
        underEl.style.zIndex = "1";
        topEl.style.zIndex = "3";
        applyDomSingleCurlFrame({
          topEl,
          curlEdgeEl: overlays.curlEdgeEl,
          shadowEl: overlays.shadowEl,
          width: maxW,
          visualDirection,
          uncurlIncoming,
          easedT: progress,
        });
      }
      return;
    }
    applyDomSlideFrame({
      outgoingEl: prevSpread.rootEl,
      incomingEl: nextMounted.rootEl,
      travelPx,
      visualDirection,
      easedT: progress,
    });
  };

  const cleanupOutgoingStyles = (): void => {
    prevSpread.rootEl.classList.remove("page-turn-outgoing");
    prevSpread.rootEl.style.width = "";
    prevSpread.rootEl.style.height = "";
    prevSpread.rootEl.style.visibility = "";
    prevSpread.rootEl.style.overflow = "";
    prevSpread.rootEl.style.boxShadow = "";
    prevSpread.rootEl.style.removeProperty("--turn-top");
    prevSpread.rootEl.style.removeProperty("--turn-left");
    clearDomTurnElementStyles(prevSpread.rootEl);
    clearDomTurnElementStyles(outLeftEl);
    clearDomTurnElementStyles(outRightEl);
  };

  const cleanupIncomingTurnStyles = (): void => {
    nextMounted.rootEl.classList.remove("page-turn-incoming");
    nextMounted.rootEl.style.visibility = "";
    nextMounted.rootEl.style.overflow = "";
    nextMounted.rootEl.style.boxShadow = "";
    clearDomTurnElementStyles(nextMounted.rootEl);
    clearDomTurnElementStyles(inLeftEl);
    clearDomTurnElementStyles(inRightEl);
  };

  let settled = false;

  const commitTransition = (): void => {
    if (settled) return;
    settled = true;
    epubInteractiveCommitPending = false;
    overlays?.cleanup();
    fxlPinnedGlKeys.clear();
    prevSpread.rootEl.classList.remove("page-turn-outgoing", "is-webgl-managed");
    prevSpread.rootEl.style.visibility = "";
    prevSpread.rootEl.style.overflow = "";
    prevSpread.rootEl.style.boxShadow = "";
    cleanupFixedSpreadElement(prevSpread.rootEl);
    prevSpread.rootEl.remove();
    wrapEl.classList.remove("is-page-turning");
    cleanupIncomingTurnStyles();

    if (docId !== activeDocId || !currentIsFixedLayout) {
      cleanupFixedSpreadElement(nextMounted.rootEl);
      nextMounted.rootEl.remove();
      return;
    }

    lastTurnDirection = turnDirection;
    const normalizedPos = normalizeFixedPosition(
      fixedSpreads,
      preview.nextPos,
      currentBook?.dir === "rtl"
    );
    targetFixedPosition = normalizedPos;
    currentFixedSpreadIndex = normalizedPos.spreadIndex;
    if (nextMounted.center === undefined && !nextMounted.left?.blank && !nextMounted.right?.blank) {
      nextMounted.side = normalizedPos.side;
    }
    activeFixedSpread = nextMounted;
    layoutFixedSpread(nextMounted);
    currentSectionIndex = getVisibleFixedSections()[0] ?? currentSectionIndex;
    vpEl.scrollTop = 0;
    vpEl.scrollLeft = 0;
    fxlScrollTracker.syncFromViewport();
    syncDisplayedFixedImageUrls();
    window.requestAnimationFrame(() => flushPendingFxlImageRevokes());
    resetFixedSpreadPanAndHover();
    syncFixedSpreadSearchHighlights();
    updateControls();
    notifyCurrentEpubPosition();
    enforceFixedWindowAndPreload(docId, normalizedPos.spreadIndex);
    fxlGlTextureCache.evictToBudget(0, getFxlGlEvictionPolicy());
    statusIndicator.scheduleMemoryRefresh(180);
  };

  const rollbackTransition = (): void => {
    if (settled) return;
    settled = true;
    epubInteractiveCommitPending = false;
    overlays?.cleanup();
    fxlPinnedGlKeys.clear();
    cleanupOutgoingStyles();
    wrapEl.classList.remove("is-page-turning");
    nextMounted.rootEl.classList.remove("is-webgl-managed");
    cleanupIncomingTurnStyles();

    if (
      preview.readyCacheKey &&
      docId === activeDocId &&
      currentIsFixedLayout &&
      fixedSpreads[preview.nextPos.spreadIndex]
    ) {
      nextMounted.rootEl.classList.add("is-staging");
      layoutFixedSpread(nextMounted, { applyViewportAxes: false });
      fxlReadyHtmlSpreads.set(preview.readyCacheKey, nextMounted);
    } else {
      cleanupFixedSpreadElement(nextMounted.rootEl);
      nextMounted.rootEl.remove();
    }

    if (activeFixedSpread === prevSpread && docId === activeDocId && currentIsFixedLayout) {
      layoutFixedSpread(prevSpread);
    } else {
      syncActiveFixedSpreadGl();
    }
    fxlGlTextureCache.evictToBudget(0, getFxlGlEvictionPolicy());
  };

  const dragAbort = (): void => {
    if (finished) return;
    finished = true;
    if (epubInteractiveAbort === dragAbort) {
      epubInteractiveAbort = null;
    }
    rollbackTransition();
  };
  epubInteractiveAbort = dragAbort;

  currentProgress = 0;
  drawAt(0, currentYFraction, currentTiltTan, currentConeStrength);

  return {
    update: (updateInfo) => {
      if (finished) return;
      if (docId !== activeDocId || !currentIsFixedLayout) {
        dragAbort();
        return;
      }
      currentYFraction = resolvePointerYFraction(updateInfo.clientY);
      if (preparedGl && curlMeshGeom) {
        const solved = solvePaperCurlDragTarget({
          dx: updateInfo.dx,
          dy: updateInfo.dy,
          pointerYFraction: grabYFraction,
          grabYFraction,
          visualDirection,
          turnDirection,
          isTwoPage: preparedGl.isTwoPageCurl,
          bookCoverCurl: preparedGl.bookCoverCurl,
          twoPageSpreadCurl: preparedGl.twoPageSpreadCurl,
          ...curlMeshGeom,
        });
        currentProgress = solved.meshProgress;
        currentTiltTan = solved.tiltTan;
        currentConeStrength = solved.coneStrength;
      } else {
        const nextMetrics = computeInteractiveTurnProgress({
          dx: updateInfo.dx,
          visualDirection,
          mode: effectiveMode,
          spanPx,
        });
        currentProgress = nextMetrics.progress;
      }
      drawAt(currentProgress, currentYFraction, currentTiltTan, currentConeStrength);
    },
    end: (endInfo) => {
      if (finished) return;
      finished = true;
      if (epubInteractiveAbort === dragAbort) {
        epubInteractiveAbort = null;
      }
      if (docId !== activeDocId || !currentIsFixedLayout) {
        rollbackTransition();
        return;
      }

      currentYFraction = resolvePointerYFraction(endInfo.clientY);
      let releaseProgress = 0;
      let outcomeProgress = 0;
      let velocityProgressPerMs = 0;
      if (preparedGl && curlMeshGeom) {
        const solved = solvePaperCurlDragTarget({
          dx: endInfo.dx,
          dy: endInfo.dy,
          pointerYFraction: grabYFraction,
          grabYFraction,
          visualDirection,
          turnDirection,
          isTwoPage: preparedGl.isTwoPageCurl,
          bookCoverCurl: preparedGl.bookCoverCurl,
          twoPageSpreadCurl: preparedGl.twoPageSpreadCurl,
          ...curlMeshGeom,
        });
        releaseProgress = solved.meshProgress;
        currentTiltTan = solved.tiltTan;
        currentConeStrength = solved.coneStrength;
        outcomeProgress = solved.visualProgress;
        velocityProgressPerMs =
          (-visualDirection * endInfo.velocityPxMs) * solved.meshProgressPerForwardPx;
      } else {
        const endMetrics = computeInteractiveTurnProgress({
          dx: endInfo.dx,
          visualDirection,
          mode: effectiveMode,
          spanPx,
        });
        releaseProgress = endMetrics.progress;
        outcomeProgress = endMetrics.progress;
        velocityProgressPerMs =
          (-visualDirection * endInfo.velocityPxMs) / Math.max(1, endMetrics.effectiveSpanPx);
      }

      const shouldCommit = decideInteractiveTurnOutcome({
        progress: outcomeProgress,
        velocityPxMs: endInfo.velocityPxMs,
        visualDirection,
        cancelled: endInfo.cancelled,
      });
      const targetProgress: 0 | 1 = shouldCommit ? 1 : 0;
      const settle = computeInteractiveSettleParams({
        startProgress: releaseProgress,
        targetProgress,
        velocityProgressPerMs,
        mode: effectiveMode,
      });

      if (settle.durationMs <= 0) {
        drawAt(targetProgress, 0.5, preparedGl ? 0 : undefined, preparedGl ? 0 : undefined);
        if (shouldCommit) {
          commitTransition();
        } else {
          rollbackTransition();
        }
        return;
      }

      pendingEpubTurnCut = false;
      epubInteractiveCommitPending = shouldCommit;
      const settleYFraction = currentYFraction;
      const settleTiltTan = currentTiltTan;
      const settleConeStrength = currentConeStrength;

      void epubTurnAnimator.start({
        durationMs: settle.durationMs,
        onFrame: (rawU) => {
          const eased = sampleInteractiveSettle(settle, rawU);
          const uClamped = Math.min(1, rawU);
          const yFrac = settleYFraction + (0.5 - settleYFraction) * uClamped;
          const tiltTan =
            typeof settleTiltTan === "number" ? settleTiltTan * (1 - uClamped) : undefined;
          const coneStrength =
            typeof settleConeStrength === "number"
              ? settleConeStrength * (1 - uClamped)
              : undefined;
          drawAt(eased, yFrac, tiltTan, coneStrength);
        },
        onFinish: () => {
          if (shouldCommit) {
            commitTransition();
          } else {
            rollbackTransition();
          }
        },
        onCancel: () => {
          // Only rollback if interrupted unexpectedly; `.cut()` settles via onFinish or explicit abort.
          rollbackTransition();
        },
      });
    },
    abort: dragAbort,
  };
}

function runFixedSpreadTurnAnimation(
  prevSpread: MountedFixedSpread | null,
  nextMounted: MountedFixedSpread,
  preparedPrev: PreparedPrevFixedSpreadTurn | null,
  turnAnimation: FixedTurnAnimationRequest | undefined
): Promise<void> | null {
  if (!preparedPrev || !turnAnimation || !prevSpread || !fxlCanvasWrapEl || !currentBook) {
    cleanupFixedSpreadElement(prevSpread?.rootEl);
    prevSpread?.rootEl.remove();
    fxlCanvasWrapEl?.classList.remove("is-page-turning");
    if (fxlPinnedGlKeys.size > 0) {
      fxlPinnedGlKeys.clear();
      fxlGlTextureCache.evictToBudget(0, getFxlGlEvictionPolicy());
    }
    return null;
  }

  const wrapEl = fxlCanvasWrapEl;
  const { plan, outW, outH, spineX, glDesc } = preparedPrev;
  animatingFixedSpread = prevSpread;

  let effectiveMode: "slide" | "curl" = plan.effectiveMode === "curl" ? "curl" : "slide";
  const visualDirection = resolveVisualTurnDirection(
    turnAnimation.direction,
    currentBook.dir === "rtl" ? "rtl" : "ltr"
  );
  const durationMs = turnAnimation.isBurst ? Math.min(plan.durationMs, 140) : plan.durationMs;

  const nextGlDesc =
    glDesc && fxlGlActive && fxlGlRenderer && !fxlGlRenderer.isContextLost()
      ? buildFixedSpreadGlDescriptor(nextMounted)
      : null;
  const preparedGl =
    glDesc && nextGlDesc
      ? prepareFxlGlTurnTransition({
          fromDesc: glDesc,
          toDesc: nextGlDesc,
          requestedMode: effectiveMode,
          visualDirection,
          turnDirection: turnAnimation.direction,
        })
      : null;

  if (preparedGl) {
    effectiveMode = preparedGl.effectiveMode;
    activeSpreadGlManaged = true;
    prevSpread.rootEl.classList.add("is-webgl-managed");
    nextMounted.rootEl.classList.add("is-webgl-managed");
    syncFxlGlModeClass(true);
    renderFxlGlTransitionFrame(preparedGl.buildFrame(0));
    epubFxlTurnCleanup = () => {
      prevSpread.rootEl.classList.remove("page-turn-outgoing", "is-webgl-managed");
      prevSpread.rootEl.style.visibility = "";
      cleanupFixedSpreadElement(prevSpread.rootEl);
      prevSpread.rootEl.remove();
      if (animatingFixedSpread === prevSpread) {
        animatingFixedSpread = null;
      }
      wrapEl.classList.remove("is-page-turning");
      fxlPinnedGlKeys.clear();
      syncActiveFixedSpreadGl();
      syncDisplayedFixedImageUrls();
      fxlGlTextureCache.evictToBudget(0, getFxlGlEvictionPolicy());
      window.requestAnimationFrame(() => flushPendingFxlImageRevokes());
    };
    return epubTurnAnimator.start({
      durationMs,
      onFrame: (rawT) => {
        const easedT = easePageTurn(effectiveMode, rawT);
        renderFxlGlTransitionFrame(preparedGl.buildFrame(easedT));
      },
      onFinish: () => {
        releaseEpubFxlTurnResources();
      },
      onCancel: () => {
        releaseEpubFxlTurnResources();
      },
    });
  }

  // Mixed HTML <-> Image or WebGL unavailable: hand back cleanly to DOM for this turn.
  activeSpreadGlManaged = false;
  prevSpread.rootEl.classList.remove("is-webgl-managed");
  nextMounted.rootEl.classList.remove("is-webgl-managed");
  syncFxlGlModeClass(false);
  fxlGlRenderer?.clear();

  alignOutgoingDomStageToIncoming(wrapEl, prevSpread.rootEl, nextMounted.rootEl, outW, outH);

  const twoPageCurl =
    effectiveMode === "curl" && isPairedFixedMount(prevSpread) && isPairedFixedMount(nextMounted);
  const inW = nextMounted.rootEl.offsetWidth || outW;
  const inH = nextMounted.rootEl.offsetHeight || outH;
  const domBookCover =
    effectiveMode === "curl" && !twoPageCurl
      ? resolveFxlDomBookCover(prevSpread, nextMounted, outW, outH, inW, inH)
      : null;
  const uncurlIncoming =
    effectiveMode === "curl" && !twoPageCurl && !domBookCover && turnAnimation.direction < 0;
  const maxW = Math.max(outW, inW);
  const travelPx = Math.max(fxlViewportEl?.clientWidth || 800, maxW) + 24;
  const overlays = effectiveMode === "curl" ? createDomCurlOverlays(nextMounted.rootEl) : null;

  if (twoPageCurl || domBookCover) {
    prevSpread.rootEl.style.overflow = "visible";
    prevSpread.rootEl.style.boxShadow = "none";
    nextMounted.rootEl.style.overflow = "visible";
    nextMounted.rootEl.style.boxShadow = "none";
  }
  nextMounted.rootEl.classList.add("page-turn-incoming");

  const outLeftEl = prevSpread.left?.wrapperEl ?? null;
  const outRightEl = prevSpread.right?.wrapperEl ?? null;
  const inLeftEl = nextMounted.left?.wrapperEl ?? null;
  const inRightEl = nextMounted.right?.wrapperEl ?? null;

  epubFxlTurnCleanup = () => {
    overlays?.cleanup();
    prevSpread.rootEl.classList.remove("page-turn-outgoing");
    prevSpread.rootEl.style.overflow = "";
    prevSpread.rootEl.style.boxShadow = "";
    cleanupFixedSpreadElement(prevSpread.rootEl);
    prevSpread.rootEl.remove();
    if (animatingFixedSpread === prevSpread) {
      animatingFixedSpread = null;
    }
    wrapEl.classList.remove("is-page-turning");
    nextMounted.rootEl.classList.remove("page-turn-incoming");
    nextMounted.rootEl.style.overflow = "";
    nextMounted.rootEl.style.boxShadow = "";
    clearDomTurnElementStyles(nextMounted.rootEl);
    clearDomTurnElementStyles(inLeftEl);
    clearDomTurnElementStyles(inRightEl);
    fxlPinnedGlKeys.clear();
    syncActiveFixedSpreadGl();
    syncDisplayedFixedImageUrls();
    fxlGlTextureCache.evictToBudget(0, getFxlGlEvictionPolicy());
    window.requestAnimationFrame(() => flushPendingFxlImageRevokes());
  };

  return epubTurnAnimator.start({
    durationMs,
    onFrame: (rawT) => {
      const easedT = easePageTurn(effectiveMode, rawT);
      if (effectiveMode === "curl" && overlays) {
        if (twoPageCurl) {
          applyDomTwoPageCurlFrame({
            outgoingEl: prevSpread.rootEl,
            incomingEl: nextMounted.rootEl,
            outLeft: outLeftEl,
            outRight: outRightEl,
            inLeft: inLeftEl,
            inRight: inRightEl,
            shadowEl: overlays.shadowEl,
            sheenEl: overlays.sheenEl,
            visualDirection,
            easedT,
            spineX,
            width: maxW,
          });
        } else if (domBookCover) {
          applyDomBookCoverCurlFrame({
            mode: domBookCover.mode,
            outgoingEl: prevSpread.rootEl,
            incomingEl: nextMounted.rootEl,
            outLeft: outLeftEl,
            outRight: outRightEl,
            inLeft: inLeftEl,
            inRight: inRightEl,
            shadowEl: overlays.shadowEl,
            sheenEl: overlays.sheenEl,
            visualDirection,
            easedT,
            outWidth: outW,
            inWidth: inW,
            spreadSpineX: domBookCover.spreadSpineX,
          });
        } else {
          const topEl = uncurlIncoming ? nextMounted.rootEl : prevSpread.rootEl;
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
          outgoingEl: prevSpread.rootEl,
          incomingEl: nextMounted.rootEl,
          travelPx,
          visualDirection,
          easedT,
        });
      }
    },
    onFinish: () => {
      releaseEpubFxlTurnResources();
    },
    onCancel: () => {
      releaseEpubFxlTurnResources();
    },
  });
}

async function renderFixedSpread(
  docId: number,
  spreadIndex: number,
  side: FixedSpreadSide,
  options: {
    forceReload?: boolean;
    forceRemount?: boolean;
    rethrowOnError?: boolean;
    turnAnimation?: FixedTurnAnimationRequest;
  } = {}
): Promise<void> {
  if (!currentIsFixedLayout || !fxlViewportEl || !fxlCanvasWrapEl || !currentBook || !fixedLoader) {
    return;
  }
  const spread = fixedSpreads[spreadIndex];
  if (!spread) return;

  const mySeq = ++fixedRenderSeq;
  activeFixedAbort?.abort();
  const controller = new AbortController();
  activeFixedAbort = controller;
  cleanupFixedSpreadElement(stagingFixedSpreadEl);
  stagingFixedSpreadEl?.remove();
  stagingFixedSpreadEl = null;
  fixedRenderInFlight = true;

  if (options.forceReload) {
    clearReadyHtmlSpreads();
    for (const idx of spread.indices) {
      fxlSectionPlanCache.delete(idx);
      const oldPlan = fxlResolvedPlanMap.get(idx);
      fxlResolvedPlanMap.delete(idx);
      if (oldPlan?.imageHref) {
        evictFxlDirectImage(oldPlan.imageHref);
      }
    }
    await fixedLoader.unloadSections(spread.indices);
    if (controller.signal.aborted || docId !== activeDocId || mySeq !== fixedRenderSeq) {
      if (activeFixedAbort === controller) {
        activeFixedAbort = null;
        fixedRenderInFlight = false;
      }
      return;
    }
  } else if (!options.forceRemount) {
    // Reuse a pre-mounted HTML spread if available and its section grouping still matches.
    let matchedKey: string | null = null;
    for (const [key, candidate] of fxlReadyHtmlSpreads.entries()) {
      if (candidate.spreadIndex === spreadIndex && key.startsWith(`${docId}:${spreadIndex}:`)) {
        matchedKey = key;
        break;
      }
    }
    if (matchedKey) {
      const ready = fxlReadyHtmlSpreads.get(matchedKey)!;
      fxlReadyHtmlSpreads.delete(matchedKey);
      const effectiveSide: FixedSpreadSide =
        ready.center !== undefined
          ? "center"
          : ready.left?.blank
            ? "right"
            : ready.right?.blank
              ? "left"
              : side === "left" || side === "right"
                ? side
                : currentBook.dir === "rtl"
                  ? "right"
                  : "left";
      ready.side = effectiveSide;
      if (ready.rootEl.parentElement !== fxlCanvasWrapEl) {
        fxlCanvasWrapEl.append(ready.rootEl);
      }
      const prevSpread = activeFixedSpread;
      const preparedPrev = preparePrevFixedSpreadForTurn(prevSpread, options.turnAnimation);
      layoutFixedSpread(ready, { skipGlRender: true });
      fxlZoomCamera.cancel(true);
      ready.rootEl.classList.remove("is-staging");
      activeFixedSpread = ready;
      if (activeFixedAbort === controller) {
        activeFixedAbort = null;
        fixedRenderInFlight = false;
      }
      currentFixedSpreadIndex = spreadIndex;
      currentSectionIndex = getVisibleFixedSections()[0] ?? currentSectionIndex;
      fxlViewportEl.scrollTop = 0;
      fxlViewportEl.scrollLeft = 0;
      fxlScrollTracker.syncFromViewport();
      const turnAnimPromise = runFixedSpreadTurnAnimation(
        prevSpread,
        ready,
        preparedPrev,
        options.turnAnimation
      );
      if (!turnAnimPromise) {
        syncActiveFixedSpreadGl();
      }
      syncDisplayedFixedImageUrls();
      window.requestAnimationFrame(() => flushPendingFxlImageRevokes());
      resetFixedSpreadPanAndHover();
      syncFixedSpreadSearchHighlights();
      updateControls();
      notifyCurrentEpubPosition();
      enforceFixedWindowAndPreload(docId, spreadIndex);
      statusIndicator.scheduleMemoryRefresh(180);
      if (turnAnimPromise) {
        await turnAnimPromise;
      }
      return;
    }
  }

  const spreadEl = document.createElement("div");
  spreadEl.className = "epub-fxl-spread is-staging";
  stagingFixedSpreadEl = spreadEl;
  let remountPos: FixedSpreadPosition | null = null;
  const isStillValid = (): boolean => docId === activeDocId && mySeq === fixedRenderSeq;

  try {
    const sectionIndices =
      spread.center !== undefined
        ? [spread.center]
        : [spread.left, spread.right].filter((idx): idx is number => idx !== undefined);
    const planPairs = await Promise.all(
      sectionIndices.map(async (idx) => ({
        idx,
        plan: await getFxlSectionPlan(docId, idx),
      }))
    );
    if (controller.signal.aborted || docId !== activeDocId || mySeq !== fixedRenderSeq) {
      return;
    }

    const plansBySection = new Map<number, SimpleImageFixedPage | null>();
    for (const pair of planPairs) {
      plansBySection.set(pair.idx, pair.plan);
    }

    // Load direct images in parallel via pooled ZIP readers while queuing any HTML/CSS
    // fallback pages sequentially through foliate-js's shared-resource loader.
    const directImagePromises = new Map<number, Promise<CachedFxlDirectImage | null>>();
    for (const { idx, plan } of planPairs) {
      if (plan) {
        directImagePromises.set(idx, loadFxlDirectImage(docId, plan.imageHref));
      }
    }

    const iframeUrls = new Map<number, string | null>();
    for (const { idx, plan } of planPairs) {
      if (!plan) {
        iframeUrls.set(idx, await fixedLoader.loadSection(idx));
        if (controller.signal.aborted || docId !== activeDocId || mySeq !== fixedRenderSeq) {
          return;
        }
      }
    }

    const directImages = new Map<number, CachedFxlDirectImage | null>();
    if (directImagePromises.size > 0) {
      const resolvedEntries = await Promise.all(
        Array.from(directImagePromises.entries()).map(async ([idx, p]) => [idx, await p] as const)
      );
      if (controller.signal.aborted || docId !== activeDocId || mySeq !== fixedRenderSeq) {
        return;
      }
      for (const [idx, imgEntry] of resolvedEntries) {
        if (imgEntry) {
          directImages.set(idx, imgEntry);
        } else {
          // If direct decode failed, fall back cleanly to the sanitized iframe loader.
          plansBySection.set(idx, null);
          iframeUrls.set(idx, await fixedLoader.loadSection(idx));
          if (controller.signal.aborted || docId !== activeDocId || mySeq !== fixedRenderSeq) {
            return;
          }
        }
      }
    }

    fxlCanvasWrapEl.append(spreadEl);

    let nextMounted: MountedFixedSpread | null = null;
    if (spread.center !== undefined) {
      const idx = spread.center;
      const centerFrame = await mountFixedFrameIntoStaging(
        spreadEl,
        docId,
        controller.signal,
        isStillValid,
        idx,
        plansBySection.get(idx) ?? null,
        directImages.get(idx) ?? null,
        iframeUrls.get(idx) ?? null
      );
      if (!centerFrame) return;
      nextMounted = {
        spreadIndex,
        side: "center",
        rootEl: spreadEl,
        center: centerFrame,
      };
    } else {
      const leftIdx = spread.left;
      const rightIdx = spread.right;
      const [leftFrame, rightFrame] = await Promise.all([
        mountFixedFrameIntoStaging(
          spreadEl,
          docId,
          controller.signal,
          isStillValid,
          leftIdx,
          leftIdx !== undefined ? (plansBySection.get(leftIdx) ?? null) : null,
          leftIdx !== undefined ? (directImages.get(leftIdx) ?? null) : null,
          leftIdx !== undefined ? (iframeUrls.get(leftIdx) ?? null) : null
        ),
        mountFixedFrameIntoStaging(
          spreadEl,
          docId,
          controller.signal,
          isStillValid,
          rightIdx,
          rightIdx !== undefined ? (plansBySection.get(rightIdx) ?? null) : null,
          rightIdx !== undefined ? (directImages.get(rightIdx) ?? null) : null,
          rightIdx !== undefined ? (iframeUrls.get(rightIdx) ?? null) : null
        ),
      ]);
      if (!leftFrame || !rightFrame) return;
      matchSpreadPartnerViewports(leftFrame, rightFrame);
      const effectiveSide: FixedSpreadSide = leftFrame.blank
        ? "right"
        : rightFrame.blank
          ? "left"
          : side === "left" || side === "right"
            ? side
            : currentBook.dir === "rtl"
              ? "right"
              : "left";
      nextMounted = {
        spreadIndex,
        side: effectiveSide,
        rootEl: spreadEl,
        left: leftFrame,
        right: rightFrame,
      };
    }

    if (controller.signal.aborted || docId !== activeDocId || mySeq !== fixedRenderSeq) {
      return;
    }

    // Re-check spread grouping if an explicit viewport just revealed a landscape page.
    const prevShapeKey = `${spread.center ?? ""}:${spread.left ?? ""}:${spread.right ?? ""}`;
    rebuildFixedSpreadLayout(currentBook);
    const focusIdx =
      nextMounted.center?.sectionIndex ??
      (nextMounted.side === "left"
        ? nextMounted.left?.sectionIndex
        : nextMounted.right?.sectionIndex) ??
      spread.indices[0] ??
      0;
    const rebuiltSpreadIdx = fixedSectionToSpread.get(focusIdx) ?? spreadIndex;
    const rebuiltSpread = fixedSpreads[rebuiltSpreadIdx];
    const nextShapeKey = rebuiltSpread
      ? `${rebuiltSpread.center ?? ""}:${rebuiltSpread.left ?? ""}:${rebuiltSpread.right ?? ""}`
      : prevShapeKey;
    if (rebuiltSpread && nextShapeKey !== prevShapeKey) {
      const rebuiltSide = fixedSectionSide.get(focusIdx) ?? "center";
      remountPos = normalizeFixedPosition(
        fixedSpreads,
        { spreadIndex: rebuiltSpreadIdx, side: rebuiltSide },
        currentBook.dir === "rtl"
      );
      targetFixedPosition = remountPos;
      currentFixedSpreadIndex = remountPos.spreadIndex;
      currentSectionIndex = getVisibleFixedSections()[0] ?? focusIdx;
      return;
    }

    if (fxlGlActive && fxlGlRenderer && !fxlGlRenderer.isContextLost()) {
      layoutFixedSpread(nextMounted, { applyViewportAxes: false, skipGlRender: true });
      const preDesc = buildFixedSpreadGlDescriptor(nextMounted);
      if (preDesc) {
        await ensureFixedSpreadGlTextures(docId, preDesc, getFxlPreferredTier(preDesc));
        if (controller.signal.aborted || docId !== activeDocId || mySeq !== fixedRenderSeq) {
          return;
        }
      }
    }

    // Measure outgoing spread BEFORE layoutFixedSpread changes viewport fit axes,
    // then reset scroll to (0, 0) BEFORE starting the WebGL overlay animation.
    const prevSpread = activeFixedSpread;
    const preparedPrev = preparePrevFixedSpreadForTurn(prevSpread, options.turnAnimation);
    layoutFixedSpread(nextMounted, { skipGlRender: true });
    fxlZoomCamera.cancel(true);
    spreadEl.classList.remove("is-staging");
    activeFixedSpread = nextMounted;
    if (stagingFixedSpreadEl === spreadEl) {
      stagingFixedSpreadEl = null;
    }
    if (activeFixedAbort === controller) {
      activeFixedAbort = null;
      fixedRenderInFlight = false;
    }
    currentFixedSpreadIndex = spreadIndex;
    currentSectionIndex = getVisibleFixedSections()[0] ?? currentSectionIndex;
    fxlViewportEl.scrollTop = 0;
    fxlViewportEl.scrollLeft = 0;
    fxlScrollTracker.syncFromViewport();
    const turnAnimPromise = runFixedSpreadTurnAnimation(
      prevSpread,
      nextMounted,
      preparedPrev,
      options.turnAnimation
    );
    if (!turnAnimPromise) {
      syncActiveFixedSpreadGl();
    }
    syncDisplayedFixedImageUrls();
    window.requestAnimationFrame(() => flushPendingFxlImageRevokes());
    resetFixedSpreadPanAndHover();
    syncFixedSpreadSearchHighlights();

    updateControls();
    notifyCurrentEpubPosition();
    enforceFixedWindowAndPreload(docId, spreadIndex);
    statusIndicator.scheduleMemoryRefresh(180);
    if (turnAnimPromise) {
      await turnAnimPromise;
    }
  } catch (err) {
    if (controller.signal.aborted || docId !== activeDocId || mySeq !== fixedRenderSeq) {
      return;
    }
    statusIndicator.set(
      "error",
      err instanceof Error ? err.message : "Load failed — click Reload"
    );
    if (options.rethrowOnError) {
      throw err;
    }
  } finally {
    if (activeFixedAbort === controller) {
      activeFixedAbort = null;
      fixedRenderInFlight = false;
    }
    if (activeFixedSpread?.rootEl !== spreadEl) {
      cleanupFixedSpreadElement(spreadEl);
      spreadEl.remove();
      if (stagingFixedSpreadEl === spreadEl) {
        stagingFixedSpreadEl = null;
      }
    }
  }

  if (remountPos && docId === activeDocId && currentIsFixedLayout) {
    await renderFixedSpread(docId, remountPos.spreadIndex, remountPos.side, {
      ...options,
      forceReload: false,
    });
  }
}

function scheduleFixedSpreadRender(
  pos: FixedSpreadPosition,
  options: { forceReload?: boolean; forceRemount?: boolean } = {}
): Promise<void> {
  if (!currentIsFixedLayout || !currentBook || openedDocId <= 0) return Promise.resolve();

  const docId = openedDocId;
  const norm = normalizeFixedPosition(fixedSpreads, pos, currentBook.dir === "rtl");
  targetFixedPosition = norm;
  currentFixedSpreadIndex = norm.spreadIndex;
  currentSectionIndex = getVisibleFixedSections()[0] ?? currentSectionIndex;
  updateControls();

  // Same spread already mounted (e.g. portrait left<->right): update styling with zero reload.
  if (
    !options.forceReload &&
    !options.forceRemount &&
    activeFixedSpread &&
    activeFixedSpread.spreadIndex === norm.spreadIndex &&
    !fixedRenderInFlight
  ) {
    if (fxlZoomCamera.isActive()) {
      fxlZoomCamera.settle();
    }
    activeFixedSpread.side = norm.side;
    layoutFixedSpread(activeFixedSpread);
    if (fxlViewportEl) {
      fxlViewportEl.scrollTop = 0;
      fxlViewportEl.scrollLeft = 0;
      fxlScrollTracker.syncFromViewport();
    }
    enforceFixedWindowAndPreload(docId, norm.spreadIndex);
    syncFixedSpreadSearchHighlights();
    updateControls();
    notifyCurrentEpubPosition();
    return Promise.resolve();
  }

  cancelPendingFixedRender();
  return renderFixedSpread(docId, norm.spreadIndex, norm.side, options);
}

function disposeLocalEpub(resources: {
  book?: EpubBook | null;
  reflow?: ReflowController | null;
  loader?: SerializedFixedLoader | null;
  elements?: Array<Element | null | undefined>;
}): void {
  const { book, reflow, loader, elements } = resources;
  if (reflow) {
    try {
      reflow.destroy();
    } catch {
      // Ignore cleanup errors when tearing down partially initialized books.
    }
  }
  if (elements) {
    for (const el of elements) {
      if (!el) continue;
      // Detach gesture and context-menu listeners on any descendant FXL iframes before removing DOM.
      cleanupFixedSpreadElement(el);
      try {
        el.remove();
      } catch {
        // Ignore DOM detach errors.
      }
    }
  }
  if (loader) {
    void loader.close(() => {
      if (book) {
        try {
          book.destroy();
        } catch {
          // Ignore cleanup errors when tearing down partially initialized books.
        }
      }
    });
  } else if (book) {
    try {
      book.destroy();
    } catch {
      // Ignore cleanup errors when tearing down partially initialized books.
    }
  }
}

function clearEpubSearchState(clearRunCache = false): void {
  epubSearchRunSeq += 1;
  epubSearchQuery = "";
  epubSearchMatches = [];
  activeEpubSearchMatchIndex = -1;
  reflowController?.clearSearchHighlights();
  if (activeFixedSpread) {
    for (const frame of [activeFixedSpread.center, activeFixedSpread.left, activeFixedSpread.right]) {
      if (frame?.kind === "iframe") {
        clearDocumentSearchHighlights(frame.iframeEl.contentDocument);
      }
    }
  }
  if (clearRunCache) {
    epubSearchRunsCache.clear();
    epubSearchRunsCacheBytes = 0;
  }
}

function teardownEpubInstances(): void {
  flushPendingReflowPosition();
  clearEpubSearchState(true);
  epubTurnQueue.reset();
  fxlPreloadSeq += 1;

  const reflow = reflowController;
  const book = currentBook;
  const loader = fixedLoader ?? reflowLoader;
  const elements: Array<Element | null | undefined> = [
    activeFixedSpread?.rootEl,
    animatingFixedSpread?.rootEl,
    stagingFixedSpreadEl,
    fxlViewportEl,
    fxlViewportShellEl,
    reflowSheetEl,
  ];

  cancelPendingFixedRender();
  disposeFxlGl();
  animatingFixedSpread = null;
  fxlZoomCamera.cancel(true);
  cancelFixedPanInteraction();
  fxlTouchPinchState = null;
  fxlGesturePanning = false;
  epubGestures.reset();
  epubGestures.detachAllTargets();
  clearReadyHtmlSpreads();
  clearAllFixedDirectImages();
  fxlCssCache.clear();
  fxlSectionPlanCache.clear();
  fxlEntryOpaqueCache.clear();
  fxlTextImgHrefMap.clear();
  fxlResolveEntryName = null;
  reflowProgressDirty = false;
  fixedLoader = null;
  reflowLoader = null;
  reflowController = null;

  currentBook = null;
  openedDocId = 0;
  currentIsFixedLayout = false;
  originalRenditionSpread = undefined;
  fixedGutterEnabled = true;
  currentSectionIndex = 0;
  currentFixedSpreadIndex = 0;
  targetFixedPosition = { spreadIndex: 0, side: "center" };
  dragFileEnterCallback = undefined;
  dropFileCallback = undefined;
  positionChangeCallback = undefined;
  reflowReloadInFlight = false;

  activeFixedSpread = null;
  stagingFixedSpreadEl = null;
  fxlViewportShellEl = null;
  fxlGlCanvasEl = null;
  fxlViewportEl = null;
  fxlCanvasWrapEl = null;
  reflowSheetEl = null;
  fxlFitPage = true;
  fxlZoomMultiplier = 1.0;
  lockedFixedBounds = null;
  lastFxlViewportWidth = 0;
  lastFxlViewportHeight = 0;
  fxlScrollTracker.reset();

  fixedSpreads = [];
  fixedSectionToSpread = new Map<number, number>();
  fixedSectionSide = new Map<number, FixedSpreadSide>();
  fixedSectionDims.clear();
  fixedLoadedSectionBytes.clear();
  currentFixedSectionLoadBytes = 0;
  fixedHasPairableSpreads = false;

  disposeLocalEpub({ book, reflow, loader, elements });

  if (stageEl) {
    cleanupFixedSpreadElement(stageEl);
    stageEl.replaceChildren();
    stageEl.classList.remove("is-fixed-layout", "is-reflowable");
  }
}

function getReflowAvailableSize(): { width: number; height: number } {
  const rect = stageEl?.getBoundingClientRect() ?? viewportEl?.getBoundingClientRect();
  if (rect && rect.width > 0 && rect.height > 0) {
    const pad = REFLOW_OUTER_PADDING_PX * 2;
    return {
      width: Math.max(120, Math.floor(rect.width - pad)),
      height: Math.max(120, Math.floor(rect.height - pad)),
    };
  }
  const sheetRect =
    reflowSheetEl && !reflowSheetEl.classList.contains("is-solo-book-page")
      ? reflowSheetEl.getBoundingClientRect()
      : null;
  if (sheetRect && sheetRect.width > 0 && sheetRect.height > 0) {
    return {
      width: Math.max(120, Math.floor(sheetRect.width)),
      height: Math.max(120, Math.floor(sheetRect.height)),
    };
  }
  const outerW = stageEl?.clientWidth || viewportEl?.clientWidth || 800;
  const outerH = stageEl?.clientHeight || viewportEl?.clientHeight || 600;
  const pad = REFLOW_OUTER_PADDING_PX * 2;
  return {
    width: Math.max(120, Math.floor(outerW - pad)),
    height: Math.max(120, Math.floor(outerH - pad)),
  };
}

function syncReflowableGutter(): void {
  if (!reflowSheetEl) return;
  reflowSheetEl.classList.toggle(
    "has-gutter",
    isCurrentReflowablePaired() && getBookGutterEnabled()
  );
}

async function reloadCurrentPage(): Promise<void> {
  const docId = openedDocId;
  const book = currentBook;
  if (!isEpubActive() || !book) return;

  if (currentIsFixedLayout) {
    if (neighborPreloadTimer !== null) {
      window.clearTimeout(neighborPreloadTimer);
      neighborPreloadTimer = null;
    }
    if (htmlPremountTimer !== null) {
      window.clearTimeout(htmlPremountTimer);
      htmlPremountTimer = null;
    }
    epubTurnQueue.reset();
    clearReadyHtmlSpreads();
    statusIndicator.set("loading", "Reloading page…");
    cancelPendingFixedRender();
    if (activeFixedSpread) {
      for (const glKey of collectMountedSpreadGlKeys(activeFixedSpread)) {
        fxlGlTextureCache.deleteImageKey(glKey);
      }
    }
    fxlZoomCamera.settle();
    const norm = normalizeFixedPosition(fixedSpreads, targetFixedPosition, book.dir === "rtl");
    const visibleForReload = getVisibleFixedSectionsForPosition(
      fixedSpreads,
      norm,
      getFixedStepOptions()
    );
    invalidateThumbnailPages(visibleForReload);
    await renderFixedSpread(docId, norm.spreadIndex, norm.side, {
      forceReload: true,
      forceRemount: true,
    });
    if (docId === activeDocId) {
      statusIndicator.refreshMemory();
    }
    return;
  }

  const reflow = reflowController;
  if (!reflow || reflowReloadInFlight) return;

  reflowReloadInFlight = true;
  const myReloadSeq = ++reloadSeq;
  epubTurnQueue.reset();

  if (neighborPreloadTimer !== null) {
    window.clearTimeout(neighborPreloadTimer);
    neighborPreloadTimer = null;
  }

  statusIndicator.set("loading", "Reloading page…");

  try {
    await reflow.reload();
    if (docId !== activeDocId || myReloadSeq !== reloadSeq) return;

    updateControls();
    if (myReloadSeq === reloadSeq) {
      reflowReloadInFlight = false;
    }
    statusIndicator.refreshMemory();
  } catch (err) {
    if (docId !== activeDocId || myReloadSeq !== reloadSeq) return;
    statusIndicator.set(
      "error",
      err instanceof Error ? err.message : "Load failed — click Reload"
    );
  } finally {
    if (myReloadSeq === reloadSeq) {
      reflowReloadInFlight = false;
    }
  }
}

/** Releases the currently open EPUB book, active reflowable/FXL controllers, blob URLs, and Rust handles. */
export function closeEpub(): void {
  clearReaderContextMenuProvider("epub");
  flushPendingReflowPosition();
  clearActiveSearch();
  epubPageJump?.cancel(false);
  clearActiveToc();
  clearActiveThumbnails();
  epubTurnQueue.reset();
  fxlPreloadSeq += 1;

  activeDocId += 1;
  reloadSeq += 1;
  const closedId = lastStartedDocId;
  lastStartedDocId = 0;

  wheelTurnDelta = 0;
  ctrlWheelDelta = 0;
  clearPendingTimers();
  teardownEpubInstances();
  statusIndicator.reset();

  if (closedId > 0) {
    void invoke("epub_close", { docId: closedId }).catch(() => {
      // Ignore cleanup errors if Rust archive was already closed.
    });
  }

  if (viewerEl) {
    viewerEl.hidden = true;
  }

  updateControls();
}

function resetEpubStateForOpen(options?: OpenEpubOptions): number {
  clearReaderContextMenuProvider("epub");
  flushPendingReflowPosition();
  clearActiveSearch();
  epubPageJump?.cancel(false);
  clearActiveToc();
  clearActiveThumbnails();
  epubTurnQueue.reset();
  fxlPreloadSeq += 1;
  clearPendingTimers();
  teardownEpubInstances();
  wheelTurnDelta = 0;
  ctrlWheelDelta = 0;
  statusIndicator.reset();
  statusIndicator.set("loading", "Opening EPUB…");

  const docId = ++activeDocId;
  reloadSeq += 1;
  lastStartedDocId = docId;
  dragFileEnterCallback = options?.onDragFileEnter;
  dropFileCallback = options?.onDropFile;
  positionChangeCallback = options?.onPositionChange;
  return docId;
}

async function extractSectionSearchRuns(
  docId: number,
  book: EpubBook,
  sectionIndex: number
): Promise<{ runs: string[]; blockBreaks: boolean[] } | null> {
  if (docId !== activeDocId || docId !== openedDocId) return null;
  const cached = epubSearchRunsCache.get(sectionIndex);
  if (cached) {
    return { runs: cached.runs, blockBreaks: cached.blockBreaks };
  }

  const rawEntry = book.sections[sectionIndex]?.id;
  if (!rawEntry) return null;
  const resolved = fxlResolveEntryName ? fxlResolveEntryName(rawEntry) : rawEntry;
  if (!resolved) return null;

  try {
    const buffer = await readEpubEntryBuffer(docId, resolved);
    if (!buffer || docId !== activeDocId || docId !== openedDocId) {
      return null;
    }
    const rawMarkup = fxlUtf8Decoder.decode(buffer);
    const mime = guessMimeType(resolved);
    if (!isMarkupMime(mime)) {
      return { runs: [], blockBreaks: [] };
    }
    const sanitized = sanitizeEpubMarkup(rawMarkup, mime);
    const parsed = new DOMParser().parseFromString(
      sanitized.content,
      sanitized.mimeType as DOMParserSupportedType
    );
    const { nodes, blockBreaks } = collectSearchableTextEntries(parsed);
    const runs = nodes.map((n) => n.data);
    let byteLength = 0;
    for (const s of runs) {
      byteLength += s.length * 2;
    }
    if (epubSearchRunsCacheBytes + byteLength <= MAX_EPUB_SEARCH_TEXT_CACHE_BYTES) {
      epubSearchRunsCache.set(sectionIndex, { runs, blockBreaks, byteLength });
      epubSearchRunsCacheBytes += byteLength;
    }
    return { runs, blockBreaks };
  } catch (err) {
    if (err instanceof CancelledEpubLoadError) {
      throw err;
    }
    return null;
  }
}

function registerEpubSearchProvider(docId: number, book: EpubBook, isFixedLayout: boolean): void {
  setActiveSearchProvider({
    restoreFocusTarget: viewportEl,
    runSearch: async (query, signal) => {
      if (docId !== activeDocId || docId !== openedDocId || signal.isCancelled()) {
        return null;
      }
      const mySeq = ++epubSearchRunSeq;
      const sectionOrder = isFixedLayout
        ? book.sections.map((_, idx) => idx)
        : getLinearSectionIndices(book.sections);

      const nextMatches: EpubSearchMatch[] = [];
      let truncated = false;

      for (let i = 0; i < sectionOrder.length; i += 1) {
        if (
          signal.isCancelled() ||
          docId !== activeDocId ||
          docId !== openedDocId ||
          mySeq !== epubSearchRunSeq
        ) {
          return null;
        }
        const sectionIndex = sectionOrder[i];
        const extracted = await extractSectionSearchRuns(docId, book, sectionIndex);
        if (
          signal.isCancelled() ||
          docId !== activeDocId ||
          docId !== openedDocId ||
          mySeq !== epubSearchRunSeq
        ) {
          return null;
        }
        if (extracted && extracted.runs.length > 0) {
          const remaining = MAX_SEARCH_MATCHES - nextMatches.length;
          if (remaining <= 0) {
            truncated = true;
            break;
          }
          const found = findTextMatchesInRuns(
            extracted.runs,
            query,
            remaining,
            extracted.blockBreaks
          );
          for (let mIdx = 0; mIdx < found.matches.length; mIdx += 1) {
            nextMatches.push({ sectionIndex, matchIndexInSection: mIdx });
          }
          if (found.truncated || nextMatches.length >= MAX_SEARCH_MATCHES) {
            truncated = true;
            break;
          }
        }
        if ((i + 1) % 8 === 0) {
          await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
        }
      }

      if (
        signal.isCancelled() ||
        docId !== activeDocId ||
        docId !== openedDocId ||
        mySeq !== epubSearchRunSeq
      ) {
        return null;
      }

      epubSearchQuery = query;
      epubSearchMatches = nextMatches;
      activeEpubSearchMatchIndex = -1;

      if (isFixedLayout) {
        syncFixedSpreadSearchHighlights(false);
      } else {
        reflowController?.setSearchHighlights(query, null);
      }

      if (nextMatches.length === 0) {
        return { totalMatches: 0, truncated, initialIndex: -1 };
      }

      const currentVisibleSec = isFixedLayout
        ? (getVisibleFixedSections()[0] ?? currentSectionIndex)
        : (reflowController?.getState().sectionIndex ?? 0);
      let initialIndex = nextMatches.findIndex((m) => m.sectionIndex >= currentVisibleSec);
      if (initialIndex < 0) initialIndex = 0;
      return {
        totalMatches: nextMatches.length,
        truncated,
        initialIndex,
      };
    },
    goToMatch: async (index) => {
      const match = epubSearchMatches[index];
      if (!match || !isEpubActive() || docId !== activeDocId || docId !== openedDocId) {
        return;
      }
      activeEpubSearchMatchIndex = index;
      if (!isFixedLayout) {
        await reflowController?.goToSearchMatch(
          match.sectionIndex,
          epubSearchQuery,
          match.matchIndexInSection
        );
        return;
      }
      const visible = getVisibleFixedSections();
      if (!visible.includes(match.sectionIndex)) {
        await goToFixedSection(match.sectionIndex);
        if (docId !== activeDocId || docId !== openedDocId) return;
      }
      syncFixedSpreadSearchHighlights(true);
    },
    clearHighlights: () => {
      clearEpubSearchState(false);
    },
    cancelSearch: () => {
      epubSearchRunSeq += 1;
    },
  });
}

function mapEpubTocItems(
  items: readonly EpubTocItem[] | null | undefined,
  book: EpubBook,
  isFixedLayout: boolean
): RawTocItem[] {
  return mapBoundedEpubTocItems(items, {
    isFixedLayout,
    sectionCount: book.sections.length,
    resolveHref: (href) => book.resolveHref?.(href),
  });
}

function buildEpubSectionTitleMap(book: EpubBook): Map<number, string> {
  const titles = new Map<number, string>();
  const visit = (items: readonly EpubTocItem[] | null | undefined, depth: number): void => {
    if (!Array.isArray(items) || depth >= 10 || titles.size >= 4000) return;
    for (const item of items) {
      if (!item || titles.size >= 4000) break;
      const label = typeof item.label === "string" ? item.label.replace(/\s+/g, " ").trim() : "";
      if (label && item.href) {
        const dest = book.resolveHref?.(item.href);
        if (
          dest &&
          typeof dest.index === "number" &&
          dest.index >= 0 &&
          dest.index < book.sections.length &&
          !titles.has(dest.index)
        ) {
          titles.set(dest.index, label);
        }
      }
      if (Array.isArray(item.subitems)) {
        visit(item.subitems, depth + 1);
      }
    }
  };
  visit(book.toc, 0);
  return titles;
}

function buildEpubFixedThumbItems() {
  return buildFixedEpubThumbnailItems({
    spreads: fixedSpreads,
    getSectionAspect: (idx) => {
      const dims = fixedSectionDims.get(idx) ?? defaultFixedViewport ?? currentFixedPageDims;
      return dims.height > 0 ? dims.width / dims.height : 0.72;
    },
  });
}

function findPrimaryRasterImagePath(doc: Document, baseEntry: string): string | null {
  const candidates: string[] = [];
  for (const img of doc.querySelectorAll("img")) {
    const src = img.getAttribute("src")?.trim();
    if (src) candidates.push(src);
  }
  for (const svgImg of doc.querySelectorAll("svg image")) {
    const href =
      svgImg.getAttribute("href")?.trim() ??
      svgImg.getAttributeNS("http://www.w3.org/1999/xlink", "href")?.trim();
    if (href) candidates.push(href);
  }
  for (const raw of candidates) {
    const lower = raw.toLowerCase();
    if (
      lower.startsWith("data:") ||
      lower.startsWith("http:") ||
      lower.startsWith("https:") ||
      lower.startsWith("#")
    ) {
      continue;
    }
    const resolved = resolveEpubRelativeHref(baseEntry, raw);
    if (!resolved) continue;
    if (/\.(jpe?g|png|webp|gif|bmp)$/i.test(resolved)) {
      return resolved;
    }
  }
  return null;
}

async function fetchEpubThumbnailContent(
  docId: number,
  book: EpubBook,
  isFixedLayout: boolean,
  sectionIndex: number,
  sectionTitles: Map<number, string>
): Promise<ThumbnailPageContent | null> {
  if (docId !== activeDocId || docId !== openedDocId || currentBook !== book) {
    return null;
  }

  if (isFixedLayout) {
    const plan = await getFxlSectionPlan(docId, sectionIndex);
    if (docId !== activeDocId || docId !== openedDocId) return null;
    if (plan) {
      const crop = plan.sizing === "natural" ? plan.align : undefined;
      const viewportWidth = plan.sizing === "natural" ? Math.round(plan.width) : undefined;
      const viewportHeight = plan.sizing === "natural" ? Math.round(plan.height) : undefined;
      const buf = await invoke<ArrayBuffer>("epub_render_thumbnail", {
        docId,
        entryPath: plan.imageHref,
        maxDim: THUMBNAIL_MAX_DIM_PX,
        crop,
        viewportWidth,
        viewportHeight,
      }).catch(() => new ArrayBuffer(0));
      if (docId !== activeDocId || docId !== openedDocId || buf.byteLength === 0) {
        return null;
      }
      return createThumbnailImageFromBytes(buf, "image/jpeg");
    }
  }

  const rawEntry = book.sections[sectionIndex]?.id;
  const resolvedEntry = rawEntry && fxlResolveEntryName ? fxlResolveEntryName(rawEntry) : rawEntry;
  if (!resolvedEntry) {
    return {
      kind: "card",
      title: sectionTitles.get(sectionIndex) ?? `Section ${sectionIndex + 1}`,
      excerpt: "",
      byteSize: 128,
    };
  }

  const buf = await readEpubEntryBuffer(docId, resolvedEntry).catch(() => null);
  if (!buf || docId !== activeDocId || docId !== openedDocId) return null;
  if (buf.byteLength > 2 * 1024 * 1024) {
    const title = sectionTitles.get(sectionIndex) ?? `Section ${sectionIndex + 1}`;
    return { kind: "card", title, excerpt: "", byteSize: 128 };
  }

  const mime = guessMimeType(resolvedEntry);
  if (!isMarkupMime(mime)) {
    const title = sectionTitles.get(sectionIndex) ?? `Section ${sectionIndex + 1}`;
    return { kind: "card", title, excerpt: "", byteSize: 128 };
  }

  const rawMarkup = fxlUtf8Decoder.decode(buf);
  const sanitized = sanitizeEpubMarkup(rawMarkup, mime);
  const parsed = new DOMParser().parseFromString(
    sanitized.content,
    sanitized.mimeType as DOMParserSupportedType
  );
  for (const hiddenEl of parsed.querySelectorAll("[hidden], style, script, noscript, template")) {
    hiddenEl.remove();
  }
  const bodyText = (parsed.body?.textContent ?? parsed.documentElement?.textContent ?? "")
    .replace(/\s+/g, " ")
    .trim();
  const headingText = (
    parsed.querySelector("h1, h2, h3")?.textContent ??
    parsed.querySelector("title")?.textContent ??
    ""
  )
    .replace(/\s+/g, " ")
    .trim();
  const title =
    sectionTitles.get(sectionIndex) || headingText || `Section ${sectionIndex + 1}`;

  let cssTexts: string[] = [];
  if (isFixedLayout) {
    const cssHrefs = extractStylesheetHrefsFromMarkup(rawMarkup);
    cssTexts = (
      await Promise.all(
        cssHrefs.map((rawHref) => {
          const cssPath = resolveEpubRelativeHref(resolvedEntry, rawHref);
          return cssPath ? loadFxlCssText(docId, cssPath) : Promise.resolve(null);
        })
      )
    ).filter((text): text is string => typeof text === "string");
    if (docId !== activeDocId || docId !== openedDocId) return null;
  }

  if (bodyText.length < 40) {
    const imgPath = findPrimaryRasterImagePath(parsed, resolvedEntry);
    if (imgPath) {
      const cropHint = isFixedLayout
        ? detectFixedLayoutThumbnailCrop(rawMarkup, cssTexts)
        : {};
      const imgBuf = await invoke<ArrayBuffer>("epub_render_thumbnail", {
        docId,
        entryPath: imgPath,
        maxDim: THUMBNAIL_MAX_DIM_PX,
        crop: cropHint.crop,
        viewportWidth: cropHint.viewportWidth,
        viewportHeight: cropHint.viewportHeight,
      }).catch(() => new ArrayBuffer(0));
      if (docId !== activeDocId || docId !== openedDocId) return null;
      if (imgBuf.byteLength > 0) {
        const imgContent = await createThumbnailImageFromBytes(imgBuf, "image/jpeg");
        if (imgContent) return imgContent;
      }
    }
  }

  if (isFixedLayout) {
    const blankCheck = isFixedLayoutHtmlVisuallyBlank(rawMarkup, cssTexts);
    if (blankCheck.isBlank) {
      return {
        kind: "blank",
        background: blankCheck.background,
        byteSize: 64,
      };
    }
  }

  const excerpt = bodyText.slice(0, 180);
  return {
    kind: "card",
    title,
    excerpt,
    byteSize: 64 + (title.length + excerpt.length) * 2,
  };
}

function setupEpubThumbnails(
  docId: number,
  book: EpubBook,
  isFixedLayout: boolean
): void {
  const sectionTitles = buildEpubSectionTitleMap(book);
  const rtl = book.dir === "rtl";

  if (isFixedLayout) {
    setActiveThumbnailSource({
      format: "epub-fixed",
      docId,
      frameEl: mainFrameEl,
      transitionContainerEl: fxlViewportShellEl ?? viewportEl,
      getPageStageEl: () => activeFixedSpread?.rootEl ?? null,
      toolbarBtnEl: thumbsBtn,
      overviewBtnEl: overviewBtn,
      restoreFocusTarget: viewportEl,
      items: buildEpubFixedThumbItems(),
      activePages: getVisibleFixedSections(),
      readingDirection: rtl ? "rtl" : "ltr",
      gutterEnabled: fixedGutterEnabled,
      maxCacheBytes: epubThumbCacheBytes,
      maxCacheEntries: epubThumbMaxEntries,
      maxConcurrency: epubThumbConcurrency,
      fetchPage: (sectionIndex) =>
        fetchEpubThumbnailContent(docId, book, true, sectionIndex, sectionTitles),
      onSelectPage: (sectionIndex) => goToFixedSection(sectionIndex),
    });
    return;
  }

  const linear = getLinearSectionIndices(book.sections);
  setActiveThumbnailSource({
    format: "epub-reflow",
    docId,
    frameEl: mainFrameEl,
    transitionContainerEl: viewportEl,
    getPageStageEl: () => reflowSheetEl,
    toolbarBtnEl: thumbsBtn,
    overviewBtnEl: overviewBtn,
    restoreFocusTarget: viewportEl,
    items: buildReflowEpubThumbnailItems({
      sectionIndices: linear,
      getSectionTitle: (secIdx) => sectionTitles.get(secIdx),
    }),
    activePages: reflowController?.getState().visibleSectionIndices ?? [],
    readingDirection: rtl ? "rtl" : "ltr",
    gutterEnabled: false,
    maxCacheBytes: epubThumbCacheBytes,
    maxCacheEntries: epubThumbMaxEntries,
    maxConcurrency: epubThumbConcurrency,
    fetchPage: (sectionIndex) =>
      fetchEpubThumbnailContent(docId, book, false, sectionIndex, sectionTitles),
    onSelectPage: (sectionIndex) => reflowController?.goToSectionIndex(sectionIndex),
  });
}

function setupEpubToc(book: EpubBook, isFixedLayout: boolean): void {
  const rawItems = mapEpubTocItems(book.toc, book, isFixedLayout);
  const items = normalizeTocTree(rawItems, {
    maxPageCount: isFixedLayout ? book.sections.length : undefined,
  });
  if (items.length === 0) {
    clearActiveToc();
    return;
  }
  setActiveToc({
    items,
    restoreFocusTarget: viewportEl,
    onSelect: (item) => {
      if (currentIsFixedLayout) {
        if (typeof item.pageIndex === "number") {
          goToFixedSection(item.pageIndex);
        }
        return;
      }
      if (item.href) {
        void reflowController?.goToHref(item.href);
      } else if (item.cfi) {
        void reflowController?.goToCfi(item.cfi);
      } else if (typeof item.sectionIndex === "number") {
        const targetHref = currentBook?.sections[item.sectionIndex]?.id;
        if (targetHref) {
          void reflowController?.goToHref(targetHref);
        }
      }
    },
  });
}

async function mountAndOpenEpubBook(
  docId: number,
  openInfo: RustEpubOpenInfo,
  options?: OpenEpubOptions
): Promise<EpubOpenInfo> {
  if (docId !== activeDocId) {
    throw new CancelledEpubLoadError();
  }

  const entryResolver = createEntryNameResolver(openInfo.entries);
  fxlResolveEntryName = entryResolver.resolveName;
  const loader = createEpubLoader(docId, openInfo, entryResolver, (bytes) => {
    currentFixedSectionLoadBytes += bytes;
  });
  const book = await new EPUB(loader).init();

  if (docId !== activeDocId) {
    disposeLocalEpub({ book });
    throw new CancelledEpubLoadError();
  }

  if (!book.sections || book.sections.length === 0) {
    disposeLocalEpub({ book });
    throw new Error("This EPUB book does not contain any readable pages.");
  }

  const opfPackageDirRaw =
    book.resources?.opf?.documentElement?.getAttribute("dir") ?? openInfo.packageDir ?? null;
  const opfPackageDirNorm = opfPackageDirRaw?.trim().toLowerCase();
  const normalizedPackageDir: "ltr" | "rtl" | null =
    opfPackageDirNorm === "rtl" || opfPackageDirNorm === "ltr" ? opfPackageDirNorm : null;
  book.dir = resolveEpubReadingDirection({
    pageProgressionDirection: book.dir,
    packageDir: normalizedPackageDir,
    fallbackDirection: openInfo.readingDirection,
  });

  const isFixedLayout = openInfo.isFixedLayout || book.rendition?.layout === "pre-paginated";
  currentIsFixedLayout = isFixedLayout;
  originalRenditionSpread = book.rendition?.spread;
  fixedGutterEnabled = openInfo.ibooksBinding ?? true;
  currentSectionIndex = 0;
  currentFixedSpreadIndex = 0;
  lastTurnDirection = 1;
  fxlFitPage = true;
  fxlZoomMultiplier = 1.0;
  lockedFixedBounds = null;
  lastFxlViewportWidth = 0;
  lastFxlViewportHeight = 0;
  fxlScrollTracker.reset();
  const rustViewport =
    openInfo.fixedViewport &&
    Number.isFinite(openInfo.fixedViewport.width) &&
    openInfo.fixedViewport.width > 0 &&
    Number.isFinite(openInfo.fixedViewport.height) &&
    openInfo.fixedViewport.height > 0
      ? openInfo.fixedViewport
      : null;
  const bookViewport =
    typeof book.rendition?.viewport === "string"
      ? parseViewportDimString(book.rendition.viewport)
      : book.rendition?.viewport
        ? {
            width: Number.parseFloat(book.rendition.viewport.width) || 0,
            height: Number.parseFloat(book.rendition.viewport.height) || 0,
          }
        : null;
  defaultFixedViewport =
    rustViewport ??
    (bookViewport && bookViewport.width > 0 && bookViewport.height > 0 ? bookViewport : null);
  currentFixedPageDims = defaultFixedViewport ?? { width: 1000, height: 1400 };

  // Sanitize EPUB HTML/XHTML/SVG documents to strip scripts/handlers, rethrow cancellations
  // so no stray blob URLs are created, and fall back to "" only for missing decorative assets.
  book.transformTarget?.addEventListener("data", (event) => {
    const detail = (
      event as CustomEvent<{ name?: string; type?: string; data: Promise<unknown> }>
    ).detail;
    if (!detail) return;
    detail.data = Promise.resolve(detail.data)
      .then((value) => {
        if (docId !== activeDocId) {
          throw new CancelledEpubLoadError();
        }
        if (typeof value === "string" && !isFixedLayout && detail.type === "text/css") {
          return normalizeReflowCssText(value);
        }
        if (typeof value === "string" && isMarkupMime(detail.type)) {
          const sanitized = sanitizeEpubMarkup(value, detail.type ?? "application/xhtml+xml");
          detail.type = sanitized.mimeType;
          return sanitized.content;
        }
        return value;
      })
      .catch((err) => {
        if (err instanceof CancelledEpubLoadError || docId !== activeDocId) {
          throw err instanceof CancelledEpubLoadError ? err : new CancelledEpubLoadError();
        }
        console.warn(`EPUB asset load warning (${detail.name ?? "unknown"}):`, err);
        return "";
      });
  });

  options?.onBeforeRender?.();
  if (viewerEl) {
    viewerEl.hidden = false;
  }
  syncEpubViewportOrientation();
  if (stageEl) {
    stageEl.classList.toggle("is-fixed-layout", isFixedLayout);
    stageEl.classList.toggle("is-reflowable", !isFixedLayout);
    cleanupFixedSpreadElement(stageEl);
    stageEl.replaceChildren();
  }

  currentBook = book;
  openedDocId = docId;
  setupEpubToc(book, isFixedLayout);

  if (isFixedLayout) {
    const wrappedSections = book.sections.map((section, index) => ({
      load: async () => {
        currentFixedSectionLoadBytes = 0;
        const url = await section.load();
        if (url) {
          const prevBytes = fixedLoadedSectionBytes.get(index) ?? 0;
          fixedLoadedSectionBytes.set(
            index,
            Math.max(section.size || 0, currentFixedSectionLoadBytes, prevBytes)
          );
        }
        return url;
      },
      unload: () => {
        try {
          section.unload?.();
        } finally {
          fixedLoadedSectionBytes.delete(index);
        }
      },
    }));

    const localLoader = createSerializedFixedLoader(wrappedSections);
    fixedLoader = localLoader;
    rebuildFixedSpreadLayout(book);
    const fxlViewportShell = document.createElement("div");
    fxlViewportShell.className = "epub-fxl-viewport-shell";
    const fxlGlCanvas = document.createElement("canvas");
    fxlGlCanvas.id = "epub-fxl-gl-canvas";
    fxlGlCanvas.className = "image-gl-canvas";
    fxlGlCanvas.hidden = true;
    fxlGlCanvas.setAttribute("aria-hidden", "true");
    const fxlViewport = document.createElement("div");
    fxlViewport.className = "epub-fxl-viewport";
    const fxlCanvasWrap = document.createElement("div");
    fxlCanvasWrap.className = "epub-fxl-canvas-wrap";
    fxlViewport.append(fxlCanvasWrap);
    fxlViewportShell.append(fxlGlCanvas, fxlViewport);
    wireFixedViewportEvents(fxlViewport);
    fxlViewportShellEl = fxlViewportShell;
    fxlGlCanvasEl = fxlGlCanvas;
    fxlViewportEl = fxlViewport;
    fxlCanvasWrapEl = fxlCanvasWrap;
    reflowController = null;
    reflowLoader = null;
    stageEl?.append(fxlViewportShell);
    ensureFxlGlRenderer();
    lastFxlViewportWidth = viewportEl?.offsetWidth || viewportEl?.clientWidth || 0;
    lastFxlViewportHeight = viewportEl?.offsetHeight || viewportEl?.clientHeight || 0;
    lastEpubViewportDpr = window.devicePixelRatio || 1;

    const rtl = book.dir === "rtl";
    let requestedPos: FixedSpreadPosition = { spreadIndex: 0, side: rtl ? "right" : "left" };
    if (options?.initialPosition?.format === "epub-fixed") {
      const targetSection = clamp(
        Math.floor(options.initialPosition.pageIndex),
        0,
        Math.max(0, book.sections.length - 1)
      );
      const spreadIndex = fixedSectionToSpread.get(targetSection) ?? 0;
      const side = fixedSectionSide.get(targetSection) ?? (rtl ? "right" : "left");
      requestedPos = { spreadIndex, side };
    }
    const initialPos = normalizeFixedPosition(fixedSpreads, requestedPos, rtl);
    targetFixedPosition = initialPos;
    currentFixedSpreadIndex = initialPos.spreadIndex;
    currentSectionIndex = getVisibleFixedSections()[0] ?? 0;
    updateControls();

    try {
      await renderFixedSpread(docId, initialPos.spreadIndex, initialPos.side, {
        rethrowOnError: true,
      });
    } catch (err) {
      if (docId !== activeDocId) {
        disposeLocalEpub({ book, loader: localLoader, elements: [fxlViewport] });
        throw err instanceof CancelledEpubLoadError ? err : new CancelledEpubLoadError();
      }
      teardownEpubInstances();
      throw err;
    }

    if (docId !== activeDocId) {
      disposeLocalEpub({ book, loader: localLoader, elements: [fxlViewport] });
      throw new CancelledEpubLoadError();
    }

    registerEpubSearchProvider(docId, book, true);
    registerEpubContextMenuProvider(docId, book, true);
    setupEpubThumbnails(docId, book, true);
    updateControls();
    statusIndicator.refreshMemory();
    viewportEl?.focus({ preventScroll: true });

    const resolvedTitle = openInfo.title?.trim() || formatLanguageTitle(book.metadata?.title);
    return {
      title: resolvedTitle,
      isFixedLayout: true,
      sectionCount: book.sections.length,
    };
  }

  const sheet = document.createElement("div");
  sheet.className = "epub-reflow-sheet";
  reflowSheetEl = sheet;
  stageEl?.append(sheet);
  epubGestures.attachTarget(viewportEl ?? sheet);

  const localReflowLoader = createSerializedFixedLoader(book.sections);
  reflowLoader = localReflowLoader;

  const controller = createReflowController({
    book,
    loader: localReflowLoader,
    sheetEl: sheet,
    overlayHostEl: viewportEl,
    getAvailableSize: getReflowAvailableSize,
    getTwoPageMode,
    getFontScale: getEpubFontScale,
    getTypography: getEpubTypography,
    getResolvedTheme: getResolvedEpubTheme,
    getPageTurnAnimation,
    packageDir: normalizedPackageDir,
    onWireDocument: wireIframeDocument,
    onUnwireDocument: (doc) => {
      epubGestures.detachTarget(doc);
      detachContextMenuDocument(doc);
    },
    shouldSuppressLinkClick: () => epubGestures.wasRecentSwipe(),
    onExternalLink: (href) => {
      void invoke("open_external_url", { url: href }).catch(() => {
        // Ignore disallowed or unlaunchable external links cleanly.
      });
    },
    onStateChange: () => {
      if (docId !== activeDocId) return;
      updateControls();
      statusIndicator.scheduleMemoryRefresh(160);
      notifyCurrentEpubPosition();
    },
    onGutterSync: () => {
      if (docId !== activeDocId) return;
      syncReflowableGutter();
    },
  });
  reflowController = controller;

  const savedReflow =
    options?.initialPosition?.format === "epub-reflow" ? options.initialPosition : null;

  try {
    await controller.openInitial(savedReflow);

    if (docId !== activeDocId) {
      disposeLocalEpub({
        book,
        reflow: controller,
        loader: localReflowLoader,
        elements: [sheet],
      });
      throw new CancelledEpubLoadError();
    }
  } catch (err) {
    if (docId !== activeDocId) {
      disposeLocalEpub({
        book,
        reflow: controller,
        loader: localReflowLoader,
        elements: [sheet],
      });
      throw err instanceof CancelledEpubLoadError ? err : new CancelledEpubLoadError();
    }
    teardownEpubInstances();
    throw err;
  }

  registerEpubSearchProvider(docId, book, false);
  registerEpubContextMenuProvider(docId, book, false);
  setupEpubThumbnails(docId, book, false);
  updateControls();
  statusIndicator.refreshMemory();
  viewportEl?.focus({ preventScroll: true });

  const resolvedTitle = openInfo.title?.trim() || formatLanguageTitle(book.metadata?.title);
  return {
    title: resolvedTitle,
    isFixedLayout: false,
    sectionCount: book.sections.length,
  };
}

function findFixedIframeSectionIndex(doc: Document): number | null {
  if (!activeFixedSpread) return null;
  for (const frame of [activeFixedSpread.left, activeFixedSpread.right, activeFixedSpread.center]) {
    if (frame && frame.kind === "iframe" && frame.iframeEl.contentDocument === doc) {
      return frame.sectionIndex;
    }
  }
  return null;
}

function resolveEpubContextLink(
  docId: number,
  book: EpubBook,
  isFixedLayout: boolean,
  doc: Document,
  target: EventTarget | null
): ContextMenuLinkInfo | null {
  const el = resolveTargetElement(target);
  if (!el) return null;
  const anchor = el.closest("a");
  if (!anchor) return null;
  const rawHref =
    anchor.getAttribute("href") ?? anchor.getAttributeNS("http://www.w3.org/1999/xlink", "href");
  if (!rawHref) return null;

  const trimmed = rawHref.trim();
  const secIdx = isFixedLayout
    ? (findFixedIframeSectionIndex(doc) ?? currentSectionIndex)
    : (reflowController?.getSectionIndexForDocument(doc) ??
        reflowController?.getState().sectionIndex ??
        0);
  const section = book.sections[secIdx];
  const resolvedHref = section?.resolveHref?.(trimmed) ?? trimmed;
  const isExternal = Boolean(
    book.isExternal?.(resolvedHref) ||
      book.isExternal?.(trimmed) ||
      /^(https?:|mailto:)/i.test(resolvedHref) ||
      /^(https?:|mailto:)/i.test(trimmed)
  );
  const externalUrl = /^(https?:|mailto:)/i.test(trimmed) ? trimmed : resolvedHref;

  return {
    href: isExternal ? externalUrl : resolvedHref,
    isExternal,
    onOpen: () => {
      if (docId !== activeDocId || currentBook !== book) return;
      if (isExternal) {
        void invoke("open_external_url", { url: externalUrl }).catch(() => {
          // Ignore disallowed or unlaunchable external links cleanly.
        });
        return;
      }
      if (isFixedLayout) {
        const dest = book.resolveHref?.(resolvedHref);
        if (dest && typeof dest.index === "number" && dest.index >= 0) {
          lastTurnDirection = dest.index >= currentSectionIndex ? 1 : -1;
          void goToFixedSection(dest.index);
        }
      } else {
        void reflowController?.goToHref(resolvedHref);
      }
    },
  };
}

function resolveEpubContextImage(target: EventTarget | null): ContextMenuImageSource | null {
  const el = resolveTargetElement(target);
  if (!el) return null;
  if (el.tagName.toUpperCase() === "IMG") {
    const imgEl = el as HTMLImageElement;
    if ((imgEl.naturalWidth > 0 && imgEl.naturalHeight > 0) || imgEl.currentSrc || imgEl.src) {
      return {
        kind: "element",
        imgEl,
        suggestedName: imgEl.dataset.epubImageName || imgEl.getAttribute("alt")?.trim() || undefined,
      };
    }
  }
  const frameWrap = el.closest(".epub-fxl-frame-wrap");
  if (frameWrap && activeFixedSpread) {
    const matchedFrame = [
      activeFixedSpread.center,
      activeFixedSpread.left,
      activeFixedSpread.right,
    ].find((frame) => frame && frame.wrapperEl === frameWrap);
    if (matchedFrame && !matchedFrame.blank) {
      if (matchedFrame.kind === "image") {
        const imgEl =
          matchedFrame.imageEntry.decodedImg.naturalWidth > 0
            ? matchedFrame.imageEntry.decodedImg
            : matchedFrame.imgEl;
        return {
          kind: "element",
          imgEl,
          suggestedName: imgEl.dataset.epubImageName || undefined,
        };
      }
      const iframeMeta = matchedFrame.cachedIframeGlMeta ?? resolveIframeGlMeta(matchedFrame);
      if (
        iframeMeta?.eligible &&
        !iframeMeta.isBlankSolid &&
        "naturalWidth" in iframeMeta.image &&
        iframeMeta.image.naturalWidth > 0
      ) {
        return {
          kind: "element",
          imgEl: iframeMeta.image,
          suggestedName:
            iframeMeta.image.dataset.epubImageName ||
            iframeMeta.image.getAttribute("alt")?.trim() ||
            undefined,
        };
      }
    }
  }
  const directImg = frameWrap?.querySelector("img.epub-fxl-direct-img");
  if (directImg && "src" in directImg) {
    const imgEl = directImg as HTMLImageElement;
    return {
      kind: "element",
      imgEl,
      suggestedName: imgEl.dataset.epubImageName || undefined,
    };
  }
  const svgEl = el.closest("svg");
  const svgImage = svgEl?.querySelector("image");
  if (svgImage) {
    const rawUrl =
      (svgImage as SVGImageElement).href?.baseVal ||
      svgImage.getAttribute("href") ||
      svgImage.getAttributeNS("http://www.w3.org/1999/xlink", "href");
    const url = rawUrl?.trim();
    if (url && isSafeLocalImageUrl(url)) {
      return {
        kind: "url",
        url,
        suggestedName: "epub-image.png",
      };
    }
  }
  return null;
}

function registerEpubContextMenuProvider(
  docId: number,
  book: EpubBook,
  isFixedLayout: boolean
): void {
  registerReaderContextMenuProvider({
    id: "epub",
    getViewportEl: () => viewportEl,
    resolveContext: ({ target, doc, selectedText }) => {
      if (!isEpubActive() || docId !== activeDocId || currentBook !== book) {
        return null;
      }
      const canJump = isFixedLayout
        ? book.sections.length > 0
        : (reflowController?.getState().chapPages ?? 0) > 0;
      return {
        kind: "reader",
        format: isFixedLayout ? "epub-fxl" : "epub-reflow",
        selectedText: selectedText.trim(),
        link: resolveEpubContextLink(docId, book, isFixedLayout, doc, target),
        image: resolveEpubContextImage(target),
        canJumpPage: canJump,
        hasToc: hasActiveToc(),
        canSearch: true,
        supportsZoom: isFixedLayout,
        isFitActive: fxlFitPage,
        canResetZoom: fxlFitPage || Math.abs(fxlZoomMultiplier - 1.0) >= 0.001,
        supportsFontScale: !isFixedLayout,
        canResetFontScale:
          !isFixedLayout && Math.abs(getEpubFontScale() - DEFAULT_EPUB_FONT_SCALE) >= 0.001,
        spreadMode: getSpreadMode(),
        canChangeSpreadMode:
          !isFixedSpreadForbiddenByBook() && (!isFixedLayout || fixedHasPairableSpreads),
        canToggleSeparateCover: false,
        separateCover: false,
        canToggleReadingDirection: false,
        readingDirection: book.dir === "rtl" ? "rtl" : "ltr",
        canToggleGutter: canToggleEpubGutter(),
        gutterEnabled: isFixedLayout ? fixedGutterEnabled : getBookGutterEnabled(),
      };
    },
    jumpToPage: () => epubPageJump?.open(),
    toggleToc: () => toggleTocSidebar(),
    toggleThumbnails: () => toggleThumbnailPanel(),
    toggleOverview: () => toggleThumbnailOverview(),
    openSearch: () => openSearchBar(),
    toggleFit: () => {
      if (currentIsFixedLayout) {
        toggleFixedFitPage();
      }
    },
    resetZoom: () => {
      if (currentIsFixedLayout) {
        setFixedZoom(1.0);
      }
    },
    resetFontScale: () => {
      if (!currentIsFixedLayout) {
        resetFontSize();
      }
    },
    setSpreadMode: (mode) => {
      if (!isFixedSpreadForbiddenByBook() && (!currentIsFixedLayout || fixedHasPairableSpreads)) {
        setSpreadMode(mode);
      }
    },
    toggleGutter: () => toggleActiveEpubGutter(),
    reloadPage: () => {
      void reloadCurrentPage();
    },
  });
}

/** Opens an EPUB passed at app startup directly from disk via Rust. */
export async function openStartupEpub(options?: OpenEpubOptions): Promise<EpubOpenInfo> {
  const docId = resetEpubStateForOpen(options);
  const openInfo = await invoke<RustEpubOpenInfo>("epub_open_startup_file", { docId });

  if (docId !== activeDocId) {
    throw new CancelledEpubLoadError();
  }

  return mountAndOpenEpubBook(docId, openInfo, options);
}

/** Opens a user-selected or dropped EPUB File via on-demand Rust ZIP extraction. */
export async function openEpubFile(file: File, options?: OpenEpubOptions): Promise<EpubOpenInfo> {
  const docId = resetEpubStateForOpen(options);
  const fingerprint = await computeFileFnv1aFingerprint(file);

  if (docId !== activeDocId) {
    throw new CancelledEpubLoadError();
  }

  let openInfo = await invoke<RustEpubOpenInfo | null>("epub_open_file", {
    docId,
    name: file.name,
    size: file.size,
    fingerprint,
  });

  if (docId !== activeDocId) {
    throw new CancelledEpubLoadError();
  }

  if (!openInfo) {
    openInfo = await streamFileInChunks<RustEpubOpenInfo>({
      file,
      docId,
      chunkBytes: STREAM_CHUNK_BYTES,
      appendCommand: "epub_append_stream_chunk",
      finishCommand: "epub_finish_stream_open",
      isCancelled: () => docId !== activeDocId,
      cancelMessage: "EPUB opening was cancelled.",
    });
  }

  return mountAndOpenEpubBook(docId, openInfo, options);
}

/** Wires EPUB toolbar controls, keyboard/wheel navigation, and resize fitting. */
export function initEpubViewer(): void {
  if (initialized) return;
  initialized = true;

  void getReaderMemoryBudget().then((budget) => {
    if (!budget) return;
    if (Number.isFinite(budget.epubFxlLoadedBytes) && budget.epubFxlLoadedBytes > 0) {
      maxFixedLoadedBytes = Math.max(MIN_FIXED_LOADED_BYTES, budget.epubFxlLoadedBytes);
      maxFxlGlVramBytes = computeImageGlVramBudget(maxFixedLoadedBytes, "epub-fxl");
      fxlGlTextureCache.setMaxBytes(
        maxFxlGlVramBytes,
        currentIsFixedLayout ? getFxlGlEvictionPolicy() : undefined
      );
    }
    if (
      typeof budget.thumbnailWebviewCacheBytes === "number" &&
      budget.thumbnailWebviewCacheBytes > 0
    ) {
      epubThumbCacheBytes = budget.thumbnailWebviewCacheBytes;
    }
    if (typeof budget.thumbnailMaxEntries === "number" && budget.thumbnailMaxEntries > 0) {
      epubThumbMaxEntries = budget.thumbnailMaxEntries;
    }
    if (typeof budget.thumbnailConcurrency === "number" && budget.thumbnailConcurrency > 0) {
      epubThumbConcurrency = budget.thumbnailConcurrency;
    }
  });

  wireToolbarAction(homeBtn, viewportEl, () => {
    void goToStart();
  });
  wireToolbarAction(tocBtn, viewportEl, () => {
    toggleTocSidebar();
  });
  wireToolbarAction(thumbsBtn, viewportEl, () => {
    toggleThumbnailPanel();
  });
  overviewBtn?.addEventListener("click", () => {
    if (overviewBtn.disabled || overviewBtn.getAttribute("aria-disabled") === "true") return;
    toggleThumbnailOverview();
  });
  subscribeTocState(() => {
    if (isEpubActive()) {
      syncEpubTocButton(true);
    } else {
      syncEpubTocButton(false);
    }
  });
  searchBtn?.addEventListener("click", () => {
    if (searchBtn.disabled || searchBtn.getAttribute("aria-disabled") === "true") return;
    if (isSearchOpen()) {
      closeSearchBar(true);
    } else {
      openSearchBar();
    }
  });
  subscribeSearchState(() => {
    syncEpubSearchButton(isEpubActive());
  });
  epubPageJump = attachPageJumpInput({
    triggerBtn: pageInfoEl,
    inputEl: pageInputEl,
    viewportEl,
    getContext: () => {
      if (!isEpubActive() || !currentBook) return null;
      if (currentIsFixedLayout) {
        const visible = getVisibleFixedSections();
        return {
          currentPage: (visible[0] ?? currentSectionIndex) + 1,
          totalPages: Math.max(1, currentBook.sections.length),
        };
      }
      const state = reflowController?.getState();
      if (!state) return null;
      return {
        currentPage: state.chapPage,
        totalPages: state.chapPages,
      };
    },
    onJump: (pageIndex) => {
      if (!isEpubActive()) return;
      if (currentIsFixedLayout) {
        goToFixedSection(pageIndex);
      } else {
        void reflowController?.goToPageInChapter(pageIndex);
      }
    },
  });
  wireToolbarAction(reloadBtn, viewportEl, () => void reloadCurrentPage());
  wireToolbarAction(prevBtn, viewportEl, () => turnLeft("discrete"));
  wireToolbarAction(nextBtn, viewportEl, () => turnRight("discrete"));
  wireToolbarAction(fontOutBtn, viewportEl, () => stepFontSize(-1));
  wireToolbarAction(fontResetBtn, viewportEl, () => resetFontSize());
  wireToolbarAction(fontInBtn, viewportEl, () => stepFontSize(1));
  wireToolbarAction(zoomOutBtn, viewportEl, () => stepFixedZoom(-1));
  wireToolbarAction(zoomResetBtn, viewportEl, () => setFixedZoom(1.0));
  wireToolbarAction(zoomInBtn, viewportEl, () => stepFixedZoom(1));
  wireToolbarAction(fitBtn, viewportEl, () => toggleFixedFitPage());
  wireToolbarAction(gutterBtn, viewportEl, () => {
    toggleActiveEpubGutter();
  });

  subscribeBookGutterEnabled(() => {
    if (!isEpubActive() || currentIsFixedLayout) {
      updateControls();
      return;
    }
    syncReflowableGutter();
    updateControls();
  });

  subscribeEpubFontScale(() => {
    if (!isEpubActive() || currentIsFixedLayout) {
      updateControls();
      return;
    }
    applyReflowableStyles();
    updateControls();
  });

  subscribeEpubTypography(() => {
    if (!isEpubActive() || currentIsFixedLayout) {
      updateControls();
      return;
    }
    applyReflowableStyles();
    updateControls();
  });

  subscribeResolvedEpubTheme((theme) => {
    if (!isEpubActive() || currentIsFixedLayout) return;
    reflowController?.setTheme(theme);
  });

  subscribePageTurnAnimation((mode: PageTurnAnimation) => {
    if (mode === "none") {
      cancelEpubFxlTurnAnimation("cancel");
    }
    reflowController?.syncPageTurnAnimationMode(mode);
  });

  let lastFixedSpreadChangeRendered = false;

  subscribeTwoPageMode(() => {
    if (!isEpubActive() || !currentBook) {
      lastFixedSpreadChangeRendered = false;
      updateControls();
      return;
    }
    epubTurnQueue.reset();
    if (currentIsFixedLayout) {
      cancelEpubFxlTurnAnimation("cancel");
      clearReadyHtmlSpreads();
      if (fxlZoomCamera.isActive()) {
        fxlZoomCamera.settle();
      }
      if (!fixedHasPairableSpreads || isFixedSpreadForbiddenByBook()) {
        lastFixedSpreadChangeRendered = false;
        updateControls();
        return;
      }
      const prevVisible = getVisibleFixedSections();
      const prevWasCenter = Boolean(activeFixedSpread?.center);
      const anchorSection = prevVisible[0] ?? currentSectionIndex;
      rebuildFixedSpreadLayout(currentBook);
      updateThumbnailStripLayout({
        items: buildEpubFixedThumbItems(),
        activePages: getVisibleFixedSections(),
        readingDirection: currentBook.dir === "rtl" ? "rtl" : "ltr",
        gutterEnabled: fixedGutterEnabled,
      });
      const spreadIndex = fixedSectionToSpread.get(anchorSection) ?? 0;
      const side =
        fixedSectionSide.get(anchorSection) ?? (currentBook.dir === "rtl" ? "right" : "left");
      const nextPos = normalizeFixedPosition(
        fixedSpreads,
        { spreadIndex, side },
        currentBook.dir === "rtl"
      );
      const nextVisible = getVisibleFixedSectionsForPosition(
        fixedSpreads,
        nextPos,
        getFixedStepOptions()
      );
      const nextIsCenter = fixedSpreads[nextPos.spreadIndex]?.center !== undefined;
      if (
        activeFixedSpread &&
        !fixedRenderInFlight &&
        nextVisible.length === prevVisible.length &&
        nextVisible.every((sec, idx) => sec === prevVisible[idx]) &&
        nextIsCenter === prevWasCenter
      ) {
        lastFixedSpreadChangeRendered = false;
        targetFixedPosition = nextPos;
        currentFixedSpreadIndex = nextPos.spreadIndex;
        currentSectionIndex = nextVisible[0] ?? currentSectionIndex;
        activeFixedSpread.spreadIndex = nextPos.spreadIndex;
        activeFixedSpread.side = nextPos.side;
        updateControls();
        notifyCurrentEpubPosition();
        enforceFixedWindowAndPreload(openedDocId, nextPos.spreadIndex);
        return;
      }
      lastFixedSpreadChangeRendered = true;
      scheduleFixedSpreadRender(nextPos, { forceRemount: true });
    } else if (reflowController) {
      lastFixedSpreadChangeRendered = false;
      void reflowController.relayout("spread");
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
  // Capture phase runs before progress persistence bubble listeners flush to disk.
  document.addEventListener(
    "visibilitychange",
    () => {
      if (document.hidden) {
        flushPendingReflowPosition();
      }
    },
    { capture: true }
  );
  window.addEventListener("pagehide", () => flushPendingReflowPosition(), { capture: true });
  window.addEventListener("beforeunload", () => flushPendingReflowPosition(), { capture: true });
  window.addEventListener("pointermove", handleFixedWindowPointerMove);
  window.addEventListener("pointerup", finishFixedPanDrag);
  window.addEventListener("pointercancel", finishFixedPanDrag);
  viewportEl?.addEventListener("mousedown", (event) => {
    if (!isEpubActive() || currentIsFixedLayout || event.button !== 0) return;
    if (!canStartReflowMouseDrag(null, event.target, event.clientX, event.clientY)) return;
    event.preventDefault();
  });
  viewportEl?.addEventListener("wheel", handleWheel, { passive: false });

  if (viewportEl) {
    const handleEpubViewportOrDprChange = (forceDprRefresh = false) => {
      if (!isEpubActive()) return;
      cancelEpubFxlTurnAnimation("cancel");
      reflowController?.cancelTurnAnimation();
      const nextW = viewportEl.offsetWidth || viewportEl.clientWidth;
      const nextH = viewportEl.offsetHeight || viewportEl.clientHeight;
      const nextDpr = window.devicePixelRatio || 1;
      const dprChanged = forceDprRefresh || nextDpr !== lastEpubViewportDpr;
      lastEpubViewportDpr = nextDpr;
      const modeFlipped = syncEpubViewportOrientation();
      if (currentIsFixedLayout) {
        if (
          !modeFlipped &&
          !dprChanged &&
          nextW === lastFxlViewportWidth &&
          nextH === lastFxlViewportHeight
        ) {
          return;
        }
        lastFxlViewportWidth = nextW;
        lastFxlViewportHeight = nextH;
        if (modeFlipped && lastFixedSpreadChangeRendered) {
          if (resizeApplyTimer !== null) {
            window.clearTimeout(resizeApplyTimer);
            resizeApplyTimer = null;
          }
          return;
        }
        if (fxlZoomCamera.isActive()) {
          fxlZoomCamera.settle();
        }
        if (!fxlFitPage) {
          if (resizeApplyTimer !== null) {
            window.clearTimeout(resizeApplyTimer);
            resizeApplyTimer = null;
          }
          if (activeFixedSpread) {
            layoutFixedSpread(activeFixedSpread, { preserveCenterOnResize: true });
            scheduleFxlGlResizeRefresh(openedDocId);
            updateControls();
          }
          return;
        }
      } else if (modeFlipped) {
        if (resizeApplyTimer !== null) {
          window.clearTimeout(resizeApplyTimer);
          resizeApplyTimer = null;
        }
        return;
      }
      if (resizeApplyTimer !== null) {
        window.clearTimeout(resizeApplyTimer);
      }
      resizeApplyTimer = window.setTimeout(() => {
        resizeApplyTimer = null;
        if (!isEpubActive()) return;
        if (currentIsFixedLayout) {
          if (!fxlZoomCamera.isActive()) {
            applyFixedLayoutZoom();
            scheduleFxlGlResizeRefresh(openedDocId);
            updateControls();
          }
        } else if (reflowController) {
          void reflowController.relayout("resize");
        }
      }, 30);
    };
    if (typeof ResizeObserver !== "undefined") {
      const observer = new ResizeObserver(() => handleEpubViewportOrDprChange(false));
      observer.observe(viewportEl);
    }
    subscribeDevicePixelRatioChange(() => handleEpubViewportOrDprChange(true));
  }

  updateControls();
}
