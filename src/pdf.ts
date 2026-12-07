import { invoke } from "@tauri-apps/api/core";
import { computeFileFnv1aFingerprint } from "./book-inspect";
import {
  clearReaderContextMenuProvider,
  hitTestPdfImageRect,
  isContextMenuOpen,
  registerReaderContextMenuProvider,
  type ContextMenuImageSource,
  type ContextMenuLinkInfo,
} from "./context-menu";
import { createSequentialTurnQueue, type TurnDirection, type TurnInputKind, type TurnStepContext } from "./turn-queue";
import {
  alignOutgoingDomStageToIncoming,
  buildBookCoverCurlSpec,
  buildMaskedSingleCurlSpec,
  computeBookCoverCurlFrame,
  computeMaskedSingleCurlFrame,
  isBookCoverSoloEligible,
  isWideSingleSpreadComparedTo,
  solvePaperCurlDragTarget,
  type BookCoverCurlSpec,
  type MaskedSingleCurlSpec,
  type TwoPageSpreadCurlSpec,
} from "./paper-curl-gl";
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
  PDF_RENDER_PACKET_HEADER_BYTES,
  canPdfFitCandidateDisplace,
  computeContinuousPinchZoom,
  computePdfCurrentPagePrewarmScale,
  computePdfZoomCacheTierScale,
  computePdfZoomSettleDelayMs,
  computeViewportPatchMarginFrac,
  decodePdfRenderPacket,
  isDiscreteCtrlWheelEvent,
  isViewportClipCovered,
  parsePdfRenderPacketHeader,
  sanitizePdfLinkHref,
  selectPdfFitEvictionVictim,
  type DecodedRenderPacket,
  type PdfFitCachedEntryInfo,
} from "./pdf-packet";
import {
  DOUBLE_TAP_ZOOM_SCALE,
  computePinchTargetScale,
  createReaderGestureController,
  type InteractiveDragStartInfo,
  type InteractiveDragTurnSession,
} from "./gestures";
import {
  PDF_CONTINUOUS_FIT_SCROLL_RENDER_DELAY_MS,
  PDF_CONTINUOUS_MAX_ACTIVE_PATCHES,
  PDF_CONTINUOUS_MAX_IDLE_POOL_SLOTS,
  PDF_CONTINUOUS_OVERSCAN_ROWS,
  PDF_CONTINUOUS_ROW_GAP_PX,
  PDF_CONTINUOUS_SCROLL_SETTLE_IDLE_MS,
  PDF_OVERLAY_SCROLLBAR_MIN_THUMB_PX,
  buildPdfContinuousLayout,
  computeContinuousMatchScrollTarget,
  computeContinuousScrollRenderDelayMs,
  computeContinuousScrollTopForPage,
  computeContinuousZoomAnchor,
  computeContinuousZoomStartProjection,
  computeContinuousZoomTarget,
  computeOverlayScrollbarMetrics,
  computeScrollOffsetFromOverlayThumb,
  findActiveContinuousRow,
  findVisibleContinuousRows,
  prioritizeContinuousRenderPages,
  projectContinuousGlZoomRows,
  selectContinuousZoomEvictionKey,
  shouldCancelSmoothScrollForExternalChange,
  shouldDrawContinuousWebGlOnScroll,
  shouldUseNativeMiddleClickAutoscroll,
  type ContinuousDocumentLayout,
  type ContinuousPageSlotLayout,
  type ContinuousRowLayout,
  type ContinuousVisibleWindow,
  type ContinuousZoomAnchor,
} from "./pdf-scroll";
import {
  PDF_GL_FG_SLICE_THRESHOLD_BYTES,
  PDF_GL_GUTTER_HALF_WIDTH_PX,
  PDF_GL_UPLOAD_SLICE_BYTES,
  computeGlCornerRadii,
  computeGlSlotRects,
  computeGlStageOrigin,
  computeGlTextureByteSize,
  computeGlUploadRowStep,
  createPdfWebGlRenderer,
  shouldGenerateGlMipmaps,
  shouldSliceGlUpload,
  type PdfGlClipRect,
  type PdfGlHighlightRect,
  type PdfGlRowDraw,
  type PdfGlSlotDraw,
  type PdfGlTurnTransition,
  type PdfWebGlRenderer,
} from "./pdf-webgl";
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
  buildSpreadThumbnailItems,
  clearActiveThumbnails,
  createThumbnailImageFromBytes,
  DEFAULT_THUMB_CONCURRENCY,
  DEFAULT_THUMB_MAX_ENTRIES,
  DEFAULT_THUMB_WEBVIEW_CACHE_BYTES,
  invalidateThumbnailPages,
  isThumbnailOverviewOpen,
  setActiveThumbnailSource,
  THUMBNAIL_MAX_DIM_PX,
  toggleThumbnailOverview,
  toggleThumbnailPanel,
  updateActiveThumbnailLocation,
  updateThumbnailStripLayout,
} from "./thumbnails";
import {
  getPageTurnAnimation,
  getPdfScrollMode,
  getResolvedTheme,
  getShowPdfPerfReadout,
  isSettingsOpen,
  subscribePageTurnAnimation,
  subscribePdfScrollMode,
  subscribeShowPdfPerfReadout,
  togglePdfScrollMode,
} from "./settings";
import {
  MAX_SEARCH_MATCHES,
  clearActiveSearch,
  closeSearchBar,
  isSearchOpen,
  openSearchBar,
  setActiveSearchProvider,
  subscribeSearchState,
} from "./search";
import { attachPageJumpInput, type PageJumpController } from "./page-jump";
import {
  clearActiveToc,
  hasActiveToc,
  isTocOpen,
  normalizeTocTree,
  setActiveToc,
  subscribeTocState,
  toggleTocSidebar,
  updateActiveTocLocation,
  type RawTocItem,
} from "./toc";
import {
  DEFAULT_SEPARATE_COVER_PAGE,
  buildSpreadLayout,
  canStepSpreadInLayout,
  formatPageRangeLabel,
  getBookGutterEnabled,
  getSeparateCoverPage,
  getSpreadMode,
  getSpreadPagesInLayout,
  getTwoPageMode,
  getWindowViewportSize,
  hasPairableSpreads,
  isLandscapePage,
  isPairedPageInLayout,
  normalizeSpreadAnchorInLayout,
  setSeparateCoverPage,
  setSpreadMode,
  setSpreadViewportSize,
  stepSpreadAnchorInLayout,
  subscribeBookGutterEnabled,
  subscribeSeparateCoverPage,
  subscribeTwoPageMode,
  toggleBookGutterEnabled,
  toggleSeparateCoverPage,
  cycleSpreadMode,
  type SpreadLayout,
} from "./spread";
import {
  computeFrozenViewportOverflow,
  computeTargetZoomLayout,
  computeViewportFitAxes,
  createViewportScrollTracker,
  getScrollbarThickness,
  isViewportScrollbarClick,
} from "./zoom-camera";

export interface PdfOpenInfo {
  pageCount: number;
  title?: string;
}

export interface OpenPdfOptions {
  initialPageIndex?: number;
  initialSeparateCover?: boolean;
  onPositionChange?: (pageIndex: number, separateCover?: boolean) => void;
  onBeforeRender?: () => void;
}

interface PageDimensions {
  width: number;
  height: number;
}

interface RustPdfOpenInfo {
  pageCount: number;
  firstPageDims: PageDimensions;
  pageDims?: PageDimensions[];
  title?: string | null;
}

interface PdfTextSpan {
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

interface PdfLinkRect {
  x: number;
  y: number;
  width: number;
  height: number;
  targetPage?: number | null;
  uri?: string | null;
}

interface PdfImageRect {
  objectIndex: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

interface PageInteractiveMetadata {
  pageIndex: number;
  spans: PdfTextSpan[];
  links: PdfLinkRect[];
  images: PdfImageRect[];
}

interface PdfSearchRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface PdfSearchMatch {
  pageIndex: number;
  rects: PdfSearchRect[];
}

interface PdfSearchResult {
  matches: PdfSearchMatch[];
  truncated: boolean;
}

interface ViewportClipRect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

type CachedPageSurface =
  | { kind: "bitmap"; bitmap: ImageBitmap; width: number; height: number }
  | {
      kind: "webgl";
      texture: WebGLTexture;
      width: number;
      height: number;
      hasMipmaps: boolean;
    };

interface DecodedSurfacePacket {
  surface: CachedPageSurface;
  width: number;
  height: number;
  fullWidth: number;
  fullHeight: number;
  pageDims: PageDimensions;
  cssScale: number;
  px0: number;
  py0: number;
  byteSize: number;
}

interface GlPatchSurface {
  texture: WebGLTexture;
  width: number;
  height: number;
  normRect: PdfGlClipRect;
  byteSize: number;
}

interface CachedPageRender {
  pageIndex: number;
  scaleKey: string;
  cssScale: number;
  surface: CachedPageSurface;
  cssWidth: number;
  cssHeight: number;
  pageDims: PageDimensions;
  byteSize: number;
  autoPrewarmed?: boolean;
}

interface PdfCacheBudget {
  systemRamBytes: number;
  bgConcurrency: number;
  rustFitCacheBytes: number;
  rustMasterCacheBytes: number;
  rustMaxMasterBitmaps: number;
  webviewFitCacheBytes: number;
  webviewMaxFitPages: number;
  webviewZoomCacheBytes: number;
  webviewMaxZoomRenders: number;
  webviewMaxSinglePagePixels?: number;
  webviewTotalCacheBytes: number;
}

type RenderReason = "page" | "zoom" | "pan" | "fit" | "resize" | "reload";
type PdfFitLayoutMode = "single" | "spread";

interface RenderForegroundOptions {
  viewportOnly?: boolean;
  forceReload?: boolean;
  reason?: RenderReason;
  deferOverlays?: boolean;
}

interface PdfSlotState {
  slotIndex: 0 | 1;
  rootEl: HTMLElement | null;
  canvasEl: HTMLCanvasElement | null;
  viewportCanvasEl: HTMLCanvasElement | null;
  viewportBitmapCtx: ImageBitmapRenderingContext | null;
  viewportContext2dFallback: boolean;
  searchLayerEl: HTMLElement | null;
  textLayerEl: HTMLElement | null;
  linkLayerEl: HTMLElement | null;
  drawnSurface: CachedPageSurface | null;
  drawnPageIndex: number;
  activeGlPatch: GlPatchSurface | null;
  pendingFullPaint: PendingFullCanvasPaint | null;
  pendingPatchPaint: PendingPatchCanvasPaint | null;
  pendingPatchClear: boolean;
  activePatchPageIndex: number;
  activePatchScaleKey: string;
  activePatchClipRect: ViewportClipRect | null;
  renderedOverlayPage: number;
  renderedOverlayBaseW: number;
  renderedOverlayBaseH: number;
  renderedOverlayScaleX: number;
  renderedOverlayScaleY: number;
}

interface SpreadSlotLayout {
  slotIndex: 0 | 1;
  pageIndex: number;
  dims: PageDimensions;
  layoutMode: PdfFitLayoutMode;
  fitBounds: { width: number; height: number };
  fitKey: string;
  fitScale: number;
  cssScale: number;
  cssWidth: number;
  cssHeight: number;
  scaleKey: string;
  offsetX: number;
  offsetY: number;
}

interface ActiveSpreadLayout {
  slots: SpreadSlotLayout[];
  isSpread: boolean;
  stageWidth: number;
  stageHeight: number;
  effectiveFitScale: number;
}

interface PendingFullCanvasPaint {
  surface: CachedPageSurface;
  pageIndex: number;
  cssWidth: number;
  cssHeight: number;
}

interface PendingPatchCanvasPaint {
  packet: DecodedSurfacePacket;
  pageIndex: number;
  cssWidth: number;
  cssHeight: number;
  scaleKey: string;
}

interface ZoomAnchorClient {
  x: number;
  y: number;
}

interface ZoomCameraState {
  vpLeft: number;
  vpTop: number;
  vpOuterW: number;
  vpOuterH: number;
  frozenClientW: number;
  frozenClientH: number;
  dpr: number;
  layout: ActiveSpreadLayout;
  continuousLayout: ContinuousDocumentLayout | null;
  continuousAnchor: ContinuousZoomAnchor | null;
  continuousAnchorVpX: number;
  continuousAnchorVpY: number;
  baseW: number;
  baseH: number;
  baseScreenX: number;
  baseScreenY: number;
  currW: number;
  currH: number;
  currScreenX: number;
  currScreenY: number;
  segStartW: number;
  segStartH: number;
  segStartScreenX: number;
  segStartScreenY: number;
  targetW: number;
  targetH: number;
  targetScreenX: number;
  targetScreenY: number;
  targetClientW: number;
  targetClientH: number;
  targetScrollLeft: number;
  targetScrollTop: number;
  targetFitsEntirely: boolean;
  isPinchControlled: boolean;
  startedAt: number;
  lastFrameTs: number;
}

interface TouchPinchState {
  startDistance: number;
  startScale: number;
  anchorRelX: number;
  anchorRelY: number;
}

interface PanDragState {
  pointerId: number;
  button: number;
  startClientX: number;
  startClientY: number;
  startScrollLeft: number;
  startScrollTop: number;
  moved: boolean;
  startedOnLink: boolean;
}

const MIN_MANUAL_ZOOM = 0.25;
const MAX_MANUAL_ZOOM = 4.0;
const MIN_FIT_ZOOM = 0.05;
const MAX_FIT_ZOOM = 8.0;
const ZOOM_STEP = 0.25;
// Build interactive text/link DOM once per page at 2x PDF point size and scale via CSS transform.
const OVERLAY_BASE_MULTIPLIER = 2;

// Coordinated WebView2 Fit + Zoom cache defaults (overridden at startup by Rust's RAM-scaled budget).
const DEFAULT_FIT_CACHED_PAGES = 60;
const DEFAULT_FIT_CACHE_BYTES = 256 * 1024 * 1024;
const DEFAULT_ZOOM_CACHED_RENDERS = 6;
const DEFAULT_ZOOM_CACHE_BYTES = 160 * 1024 * 1024;
const DEFAULT_TOTAL_WEBVIEW_CACHE_BYTES = 320 * 1024 * 1024;
const MAX_METADATA_CACHED_PAGES = 200;
const DEFAULT_MAX_SINGLE_PAGE_PIXELS = 36_000_000;
const MIN_SINGLE_PAGE_PIXELS = 8_000_000;
const MAX_SPREAD_FULL_PAGE_PIXELS = 16_000_000;
// Keep paired pages flush against each other with a soft center gutter crease like Apple Books.
const PDF_SPREAD_GAP_PX = 0;

const STREAM_CHUNK_BYTES = 4 * 1024 * 1024;
const VIEWPORT_PADDING = 16;
const WHEEL_PIXELS_PER_PAGE = 80;
const MAX_DOWNSCALE_REUSE_RATIO = 2.5;
const SCROLL_SHARPEN_DELAY_MS = 140;
const RESIZE_CRISP_DELAY_MS = 90;
const BG_IDLE_DELAY_MS = 380;
const BG_CONCURRENT_IDLE_DELAY_MS = 80;
const BG_STEP_YIELD_MS = 20;
const BG_CONCURRENT_YIELD_MS = 4;
// Pause background IPC/GPU pre-renders briefly after a page turn when the next 2 pages are already cached.
const BG_TURN_QUIET_MS = 120;
const BG_ZOOM_UPLOAD_QUIET_MS = 220;
const BG_ZOOM_PREWARM_IDLE_MS = 450;
const PINCH_SETTLE_IDLE_MS = 120;
// Cap concurrent WebGL background IPC transfers so 30 MB RGBA responses never flood WebView2/UI thread.
const MAX_WEBGL_BG_IN_FLIGHT = 2;
const RUST_WARM_OFFSETS = [1, 2, 3, 4, -1, -2, 5, 6, 7, 8, 9, 10, 11, 12, -3, -4];
const MAX_TRACKED_WARMED_FIT_KEYS = 512;
const ZOOM_CHASE_RATE = 48;
const ZOOM_WILL_CHANGE_IDLE_MS = 350;
const OVERLAY_BUILD_DELAY_MS = 120;
const TEXT_HOVER_IDLE_MS = 250;
const TEXT_HOVER_MOVE_TOLERANCE_PX = 8;
const PAN_DRAG_THRESHOLD_PX = 3;
const KEY_PAN_TAP_PX = 56;
const KEY_PAN_HOLD_DELAY_MS = 90;
const KEY_PAN_HOLD_PX_PER_SEC = 920;

const viewerEl = document.getElementById("pdf-viewer");
const mainFrameEl = viewerEl?.querySelector<HTMLElement>(".reader-main-frame") ?? null;
const viewportEl = document.getElementById("pdf-viewport");
const pageStageEl = document.getElementById("pdf-page-stage");
const continuousStageEl = document.getElementById("pdf-continuous-stage");
const glCanvasEl = document.getElementById("pdf-gl-canvas") as HTMLCanvasElement | null;
const scrollbarYEl = document.getElementById("pdf-scrollbar-y");
const scrollbarYThumbEl =
  scrollbarYEl?.querySelector<HTMLElement>(".pdf-overlay-scrollbar-thumb") ?? null;
const scrollbarXEl = document.getElementById("pdf-scrollbar-x");
const scrollbarXThumbEl =
  scrollbarXEl?.querySelector<HTMLElement>(".pdf-overlay-scrollbar-thumb") ?? null;
const pdfScrollTracker = createViewportScrollTracker(() => viewportEl);

function createSlotState(
  slotIndex: 0 | 1,
  rootId: string,
  canvasId: string,
  viewportCanvasId: string,
  searchLayerId: string,
  textLayerId: string,
  linkLayerId: string
): PdfSlotState {
  return {
    slotIndex,
    rootEl: document.getElementById(rootId),
    canvasEl: document.getElementById(canvasId) as HTMLCanvasElement | null,
    viewportCanvasEl: document.getElementById(viewportCanvasId) as HTMLCanvasElement | null,
    viewportBitmapCtx: null,
    viewportContext2dFallback: false,
    searchLayerEl: document.getElementById(searchLayerId),
    textLayerEl: document.getElementById(textLayerId),
    linkLayerEl: document.getElementById(linkLayerId),
    drawnSurface: null,
    drawnPageIndex: -1,
    activeGlPatch: null,
    pendingFullPaint: null,
    pendingPatchPaint: null,
    pendingPatchClear: false,
    activePatchPageIndex: -1,
    activePatchScaleKey: "",
    activePatchClipRect: null,
    renderedOverlayPage: -1,
    renderedOverlayBaseW: 0,
    renderedOverlayBaseH: 0,
    renderedOverlayScaleX: 0,
    renderedOverlayScaleY: 0,
  };
}

const slots: [PdfSlotState, PdfSlotState] = [
  createSlotState(
    0,
    "pdf-slot-left",
    "pdf-canvas",
    "pdf-viewport-canvas",
    "pdf-search-layer",
    "pdf-text-layer",
    "pdf-link-layer"
  ),
  createSlotState(
    1,
    "pdf-slot-right",
    "pdf-canvas-right",
    "pdf-viewport-canvas-right",
    "pdf-search-layer-right",
    "pdf-text-layer-right",
    "pdf-link-layer-right"
  ),
];

const homeBtn = document.getElementById("pdf-home-btn") as HTMLButtonElement | null;
const tocBtn = document.getElementById("pdf-toc-btn") as HTMLButtonElement | null;
const thumbsBtn = document.getElementById("pdf-thumbs-btn") as HTMLButtonElement | null;
const overviewBtn = document.getElementById("pdf-overview-btn") as HTMLButtonElement | null;
const searchBtn = document.getElementById("pdf-search-btn") as HTMLButtonElement | null;
const prevBtn = document.getElementById("pdf-prev-btn") as HTMLButtonElement | null;
const nextBtn = document.getElementById("pdf-next-btn") as HTMLButtonElement | null;
const pageInfoEl = document.getElementById("pdf-page-info") as HTMLButtonElement | null;
const pageInputEl = document.getElementById("pdf-page-input") as HTMLInputElement | null;
const reloadBtn = document.getElementById("pdf-reload-btn") as HTMLButtonElement | null;
const loadingIndicatorEl = document.getElementById("pdf-loading-indicator");
const loadingTextEl = document.getElementById("pdf-loading-text");
const zoomOutBtn = document.getElementById("pdf-zoom-out-btn") as HTMLButtonElement | null;
const zoomResetBtn = document.getElementById("pdf-zoom-reset-btn") as HTMLButtonElement | null;
const zoomResetLabelEl = zoomResetBtn?.querySelector<HTMLElement>(".btn-label") ?? zoomResetBtn;
const zoomInBtn = document.getElementById("pdf-zoom-in-btn") as HTMLButtonElement | null;
const fitBtn = document.getElementById("pdf-fit-btn") as HTMLButtonElement | null;
const scrollModeBtn = document.getElementById("pdf-scroll-btn") as HTMLButtonElement | null;
const spreadGroupEl = document.getElementById("pdf-spread-group");
const coverBtn = document.getElementById("pdf-cover-btn") as HTMLButtonElement | null;
const gutterBtn = document.getElementById("pdf-gutter-btn") as HTMLButtonElement | null;

const measureCanvas = document.createElement("canvas");
const measureCtx = measureCanvas.getContext("2d");

interface BgPrerenderJob {
  fitKey: string;
  estimatedBytes: number;
  promise: Promise<void>;
}

interface RustWarmJob {
  fitKey: string;
  promise: Promise<void>;
}

interface BgZoomPrewarmJob {
  cssScale: number;
  dpr: number;
  scaleKey: string;
  uploadToken: string;
  promise: Promise<void>;
}

let activeDocId = 0;
let lastStartedDocId = 0;
let openedDocId = 0;
let pdfPageJump: PageJumpController | null = null;
let nextJobId = 0;
let latestPatchJobId = 0;
let fgInFlightCount = 0;
let inFlightFgSpread: { jobId: number; matchKey: string; promise: Promise<void> } | null = null;
let systemRamBytes = 0;
let bgPrerenderConcurrency = 1;
let maxFitCachedPages = DEFAULT_FIT_CACHED_PAGES;
let maxFitCacheBytes = DEFAULT_FIT_CACHE_BYTES;
let maxZoomCachedRenders = DEFAULT_ZOOM_CACHED_RENDERS;
let maxZoomCacheBytes = DEFAULT_ZOOM_CACHE_BYTES;
let maxSinglePagePixels = DEFAULT_MAX_SINGLE_PAGE_PIXELS;
let maxTotalWebviewCacheBytes = DEFAULT_TOTAL_WEBVIEW_CACHE_BYTES;
let pdfThumbCacheBytes = DEFAULT_THUMB_WEBVIEW_CACHE_BYTES;
let pdfThumbMaxEntries = DEFAULT_THUMB_MAX_ENTRIES;
let pdfThumbConcurrency = DEFAULT_THUMB_CONCURRENCY;
const bgInFlightPages = new Map<number, BgPrerenderJob>();
const rustWarmInFlightPages = new Map<number, RustWarmJob>();
const rustWarmedFitKeys = new Set<string>();
const bgZoomPrewarmInFlight = new Map<number, BgZoomPrewarmJob>();
const attemptedZoomPrewarmTokens = new Set<string>();

interface IndexedPdfPageMatch {
  matchIndex: number;
  rects: PdfSearchRect[];
}

let pdfSearchMatches: PdfSearchMatch[] = [];
const pdfSearchMatchesByPage = new Map<number, IndexedPdfPageMatch[]>();
let activePdfSearchMatchIndex = -1;
let nextPdfSearchId = 0;
let activePdfSearchId = 0;

let currentPageIndex = 0;
let pageCount = 0;
let pdfSpreadLayout: SpreadLayout = buildSpreadLayout(0, false);
let pdfHasPairableSpreads = false;
let pdfSpreadLayoutVersion = 0;
let lastTurnDirection: 1 | -1 = 1;
let positionChangeCallback: ((pageIndex: number, separateCover?: boolean) => void) | undefined;
let defaultPageDims: PageDimensions = { width: 612, height: 792 };
let fitPage = true;
let manualZoom = 1.0;
let currentCssScale = 1.0;

let wheelTurnDelta = 0;
let wheelIdleTimer: number | null = null;
let resizeRafId: number | null = null;
let resizeRenderTimer: number | null = null;
let zoomRenderTimer: number | null = null;
let pendingZoomRenderReason: "zoom" | "fit" | null = null;
let scrollSharpenTimer: number | null = null;
let bgPrerenderTimer: number | null = null;
let rustWarmTimer: number | null = null;
let bgZoomPrewarmTimer: number | null = null;
let pinchSettleTimer: number | null = null;
let overlaySyncTimer: number | null = null;
let lastBgRamRefreshAt = 0;
let lastViewportWidth = 0;
let lastViewportHeight = 0;
let lastViewportDpr = 1;
let initialized = false;

let lastUserInteractionAt = 0;
let lastZoomOrPanAt = 0;
let lastPageTurnAt = 0;
let lastZoomStepAt = 0;
let zoomAnimRafId: number | null = null;
let zoomCamera: ZoomCameraState | null = null;
let willChangeIdleTimer: number | null = null;
let smoothScrollRafId: number | null = null;
let smoothScrollLastTs = 0;
let smoothTargetLeft = 0;
let smoothTargetTop = 0;
let hasSmoothTarget = false;
let lastSmoothAppliedLeft: number | null = null;
let lastSmoothAppliedTop: number | null = null;
let suppressScrollSharpenUntil = 0;
const activePanKeys = new Set<string>();
let keyPanHoldStartAt = 0;

let spaceKeyDown = false;
let spaceUsedForPan = false;
let panDrag: PanDragState | null = null;
let gesturePanning = false;
let touchPinchState: TouchPinchState | null = null;
let suppressNextLinkClick = false;
let suppressLinkClickTimer: number | null = null;
let isTextHoverReady = false;
let textHoverIdleTimer: number | null = null;
let textHoverAnchorX = 0;
let textHoverAnchorY = 0;
let lastPointerClientX: number | null = null;
let lastPointerClientY: number | null = null;

interface DecodeWorkerSlot {
  worker: Worker | null;
  disabled: boolean;
  pendingJobs: Map<
    number,
    {
      resolve: (packet: DecodedRenderPacket | null) => void;
      reject: (err: unknown) => void;
    }
  >;
}

const fgDecodeWorkerSlot: DecodeWorkerSlot = {
  worker: null,
  disabled: false,
  pendingJobs: new Map(),
};
const bgDecodeWorkerSlot: DecodeWorkerSlot = {
  worker: null,
  disabled: false,
  pendingJobs: new Map(),
};
let nextDecodeJobId = 0;

let pendingOverlaySync = false;

const pageDimsCache = new Map<number, PageDimensions>();
const baseFitCache = new Map<number, CachedPageRender>();
const zoomRenderCache = new Map<string, CachedPageRender>();
const latestZoomByPage = new Map<number, CachedPageRender>();
const pageMetadataCache = new Map<number, PageInteractiveMetadata>();
const metadataInFlight = new Map<number, Promise<void>>();

let fitCacheBytes = 0;
let zoomCacheBytes = 0;
let pdfWebGl: PdfWebGlRenderer | null = null;
let webGlEnabled = false;

const pdfTurnAnimator = createPageTurnAnimator();
let activePdfGlTransition: PdfGlTurnTransition | null = null;
const pinnedTurnSurfaces = new Set<CachedPageSurface>();
const deferredReleaseSurfaces = new Set<CachedPageSurface>();
const pinnedTurnPages = new Set<number>();
let domTurnCleanup: (() => void) | null = null;
let pendingPdfTurnCut = false;
let pdfInteractiveAbort: (() => void) | null = null;
let pdfInteractiveCommitPending = false;

interface CachedViewportMetrics {
  cssWidth: number;
  cssHeight: number;
  clientWidth: number;
  clientHeight: number;
  scrollWidth: number;
  scrollHeight: number;
  dpr: number;
  fitsEntirely: boolean;
  hasHScroll: boolean;
  hasVScroll: boolean;
}

const cachedViewportMetrics: CachedViewportMetrics = {
  cssWidth: 0,
  cssHeight: 0,
  clientWidth: 0,
  clientHeight: 0,
  scrollWidth: 0,
  scrollHeight: 0,
  dpr: 1,
  fitsEntirely: true,
  hasHScroll: false,
  hasVScroll: false,
};
let cachedSpreadLayout: ActiveSpreadLayout | null = null;
let lastGlRenderedScrollLeft = -1;
let lastGlRenderedScrollTop = -1;
let glRenderRafId: number | null = null;
let glRenderDirty = false;

interface ContinuousPagePatchState {
  pageIndex: number;
  texture: WebGLTexture | null;
  width: number;
  height: number;
  normRect: PdfGlClipRect;
  scaleKey: string;
  clipRect: ViewportClipRect;
  byteSize: number;
}

interface ContinuousPooledSlot {
  rootEl: HTMLElement;
  canvasEl: HTMLCanvasElement;
  viewportCanvasEl: HTMLCanvasElement;
  viewportBitmapCtx: ImageBitmapRenderingContext | null;
  viewportContext2dFallback: boolean;
  searchLayerEl: HTMLElement;
  textLayerEl: HTMLElement;
  linkLayerEl: HTMLElement;
  pageIndex: number;
  drawnSurface: CachedPageSurface | null;
  drawnCssWidth: number;
  drawnCssHeight: number;
  activePatchScaleKey: string;
  activePatchClipRect: ViewportClipRect | null;
  renderedOverlayPage: number;
  renderedOverlayBaseW: number;
  renderedOverlayBaseH: number;
  renderedOverlayScaleX: number;
  renderedOverlayScaleY: number;
  searchKey: string;
}

const CONTINUOUS_POSITION_SAVE_DELAY_MS = 160;
const CONTINUOUS_FG_BATCH_MAX = 8;

interface OverlayScrollbarDragState {
  axis: "x" | "y";
  pointerId: number;
  startClient: number;
  startThumbOffset: number;
  trackTravel: number;
  maxScroll: number;
  trackEl: HTMLElement;
}

interface OverlayScrollbarVisualState {
  vVisible: boolean;
  hVisible: boolean;
  showBoth: boolean;
  vThumbSize: number;
  vThumbOffset: string;
  hThumbSize: number;
  hThumbOffset: string;
}

let cachedContinuousLayout: ContinuousDocumentLayout | null = null;
let committedContinuousLayout: ContinuousDocumentLayout | null = null;
let overlayScrollbarDrag: OverlayScrollbarDragState | null = null;
let lastOverlayScrollbarState: OverlayScrollbarVisualState = {
  vVisible: false,
  hVisible: false,
  showBoth: false,
  vThumbSize: -1,
  vThumbOffset: "",
  hThumbSize: -1,
  hThumbOffset: "",
};
let continuousVisibleWindow: ContinuousVisibleWindow = {
  visibleStartRow: 0,
  visibleEndRow: -1,
  overscanStartRow: 0,
  overscanEndRow: -1,
};
let continuousVisiblePages: number[] = [];
let continuousActivePages: number[] = [];
let continuousActiveRowIndex = 0;
let continuousScrollDirection: 1 | -1 = 1;
let continuousLastScrollTop = 0;
let continuousScrollActive = false;
let continuousScrollIdleTimer: number | null = null;
let continuousScrollRenderTimer: number | null = null;
let continuousPositionTimer: number | null = null;
let continuousFgBatchJobId = 0;
let continuousFgBatchMatchKey = "";
let continuousFgBatchPromise: Promise<void> | null = null;
let continuousSuppressScrollSyncUntil = 0;
let continuousPoolLayout: ContinuousDocumentLayout | null = null;
let continuousPoolStartRow = 0;
let continuousPoolEndRow = -1;
let continuousPoolGutter = false;

const continuousMountedSlots = new Map<number, ContinuousPooledSlot>();
const continuousIdleSlotPool: ContinuousPooledSlot[] = [];
const continuousPatches = new Map<number, ContinuousPagePatchState>();

function isContinuousMode(): boolean {
  return getPdfScrollMode() === "continuous";
}

interface GlUploadTask {
  gen: number;
  rgba: Uint8Array | null;
  width: number;
  height: number;
  generateMipmaps: boolean;
  isForeground: boolean;
  pageIndex: number;
  fitKey?: string;
  shouldKeep?: () => boolean;
  partialTexture?: WebGLTexture | null;
  nextRow?: number;
  rowsPerSlice?: number;
  accumUploadMs?: number;
  resolve: (result: { texture: WebGLTexture; uploadMs: number } | null) => void;
}

let glUploadGeneration = 0;
let glUploadRafId: number | null = null;
let bgGlTurnQuietTimer: number | null = null;
// Defer background uploads by 1 rAF on page turns so the new page paints cleanly first.
let skipNextBgUploadForPageTurn = false;
const fgGlUploadQueue: GlUploadTask[] = [];
const bgGlUploadQueue: GlUploadTask[] = [];
const promotedBgFitKeys = new Set<string>();

// Toggleable PDF debug performance readout (zoom/pan FPS and page-turn latency).
interface PdfWebGlPerfBurst {
  kind: "zoom" | "pan";
  frameCount: number;
  firstTs: number;
  lastTs: number;
  maxDeltaMs: number;
  totalDrawCpuMs: number;
}
let activeGlPerfBurst: PdfWebGlPerfBurst | null = null;
let lastGlPerfSummary: { text: string; tooltip: string } | null = null;
let lastGlUploadMs = 0;
let turnUploadMsAccum = 0;
let turnPerfSeq = 0;
let turnPaintRaf1Id: number | null = null;
let turnPaintRaf2Id: number | null = null;

function cancelPendingTurnPaintPerf(): void {
  if (turnPaintRaf1Id !== null) {
    cancelAnimationFrame(turnPaintRaf1Id);
    turnPaintRaf1Id = null;
  }
  if (turnPaintRaf2Id !== null) {
    cancelAnimationFrame(turnPaintRaf2Id);
    turnPaintRaf2Id = null;
  }
}

function recordGlPerfFrame(kind: "zoom" | "pan", frameTs: number, drawCpuMs: number): void {
  if (!getShowPdfPerfReadout()) return;
  if (!activeGlPerfBurst || activeGlPerfBurst.kind !== kind) {
    activeGlPerfBurst = {
      kind,
      frameCount: 1,
      firstTs: frameTs,
      lastTs: frameTs,
      maxDeltaMs: 0,
      totalDrawCpuMs: drawCpuMs,
    };
    return;
  }
  const delta = frameTs - activeGlPerfBurst.lastTs;
  activeGlPerfBurst.frameCount += 1;
  activeGlPerfBurst.lastTs = frameTs;
  if (delta > activeGlPerfBurst.maxDeltaMs) {
    activeGlPerfBurst.maxDeltaMs = delta;
  }
  activeGlPerfBurst.totalDrawCpuMs += drawCpuMs;
}

function finalizeGlPerfBurst(expectedKind?: "zoom" | "pan"): void {
  if (!getShowPdfPerfReadout()) return;
  const burst = activeGlPerfBurst;
  if (!burst || (expectedKind && burst.kind !== expectedKind)) {
    return;
  }
  activeGlPerfBurst = null;
  if (burst.frameCount < 2) {
    return;
  }
  const totalMs = Math.max(1, burst.lastTs - burst.firstTs);
  const fps = Math.round(((burst.frameCount - 1) * 1000) / totalMs);
  const avgFrameMs = (totalMs / (burst.frameCount - 1)).toFixed(1);
  const maxFrameMs = Math.round(burst.maxDeltaMs);
  const avgDrawMs = (burst.totalDrawCpuMs / burst.frameCount).toFixed(2);
  lastGlPerfSummary = {
    text: `${fps} fps (${avgFrameMs} ms, max ${maxFrameMs} ms)`,
    tooltip: `Last ${burst.kind}: ${burst.frameCount} frames • GL draw ${avgDrawMs} ms • upload ${lastGlUploadMs.toFixed(1)} ms`,
  };
  console.info(
    `[PdfWebGlPerf] kind=${burst.kind} frames=${burst.frameCount} fps=${fps} avg=${avgFrameMs}ms max=${maxFrameMs}ms draw=${avgDrawMs}ms upload=${lastGlUploadMs.toFixed(1)}ms`
  );
  statusIndicator.scheduleMemoryRefresh(80);
}

function recordGlTurnPerf(params: {
  mode: "hit" | "join" | "miss";
  turnStart: number;
  jsMs: number;
  inputLagMs: number;
  queueWaitMs: number;
  uploadMs: number;
}): void {
  if (!getShowPdfPerfReadout()) return;
  const seq = ++turnPerfSeq;
  cancelPendingTurnPaintPerf();
  const waitMs = params.inputLagMs + params.queueWaitMs;
  const waitPart = waitMs >= 20 ? ` • wait ${Math.round(waitMs)} ms` : "";

  const publish = (paintMs: number | null): void => {
    const paintPart = paintMs !== null ? ` • paint ${Math.round(paintMs)} ms` : "";
    lastGlPerfSummary = {
      text: `turn ${Math.round(params.jsMs)} ms${waitPart}${paintPart} (${params.mode})`,
      tooltip: `Last turn: js ${params.jsMs.toFixed(1)} ms • in ${params.inputLagMs.toFixed(0)} ms • q ${params.queueWaitMs.toFixed(0)} ms • paint ${paintMs !== null ? paintMs.toFixed(0) : "…"} ms (${params.mode}) • upload ${params.uploadMs.toFixed(1)} ms • cache ${baseFitCache.size} pages • bgQ ${bgGlUploadQueue.length}`,
    };
    statusIndicator.scheduleMemoryRefresh(250);
  };

  publish(null);

  turnPaintRaf1Id = requestAnimationFrame(() => {
    turnPaintRaf1Id = null;
    turnPaintRaf2Id = requestAnimationFrame(() => {
      turnPaintRaf2Id = null;
      if (seq !== turnPerfSeq) return;
      const paintMs = Math.max(0, performance.now() - params.turnStart);
      publish(paintMs);
      console.info(
        `[PdfWebGlPerf] kind=turn mode=${params.mode} js=${params.jsMs.toFixed(1)}ms in=${params.inputLagMs.toFixed(0)}ms q=${params.queueWaitMs.toFixed(0)}ms paint=${paintMs.toFixed(0)}ms upload=${params.uploadMs.toFixed(1)}ms cache=${baseFitCache.size} bgQ=${bgGlUploadQueue.length}`
      );
    });
  });
}

function resetGlPerfMetrics(): void {
  activeGlPerfBurst = null;
  lastGlPerfSummary = null;
  lastGlUploadMs = 0;
  turnUploadMsAccum = 0;
  turnPerfSeq += 1;
  cancelPendingTurnPaintPerf();
}

function isWebGlActive(): boolean {
  return webGlEnabled && pdfWebGl !== null && !pdfWebGl.isContextLost();
}

function refreshCachedViewportMetrics(): void {
  if (!viewportEl) {
    cachedViewportMetrics.cssWidth = 0;
    cachedViewportMetrics.cssHeight = 0;
    cachedViewportMetrics.clientWidth = 0;
    cachedViewportMetrics.clientHeight = 0;
    cachedViewportMetrics.scrollWidth = 0;
    cachedViewportMetrics.scrollHeight = 0;
    cachedViewportMetrics.dpr = window.devicePixelRatio || 1;
    cachedViewportMetrics.fitsEntirely = fitPage;
    cachedViewportMetrics.hasHScroll = false;
    cachedViewportMetrics.hasVScroll = false;
    return;
  }
  const cssWidth = viewportEl.offsetWidth || viewportEl.clientWidth || window.innerWidth;
  const cssHeight = viewportEl.offsetHeight || viewportEl.clientHeight || window.innerHeight;
  const clientWidth = viewportEl.clientWidth || cssWidth;
  const clientHeight = viewportEl.clientHeight || cssHeight;
  const scrollWidth = viewportEl.scrollWidth || clientWidth;
  const scrollHeight = viewportEl.scrollHeight || clientHeight;
  const fitsEntirely = isContinuousMode()
    ? viewportEl.classList.contains("is-fit-lock")
    : fitPage || viewportEl.classList.contains("is-fit-lock");
  cachedViewportMetrics.cssWidth = cssWidth;
  cachedViewportMetrics.cssHeight = cssHeight;
  cachedViewportMetrics.clientWidth = clientWidth;
  cachedViewportMetrics.clientHeight = clientHeight;
  cachedViewportMetrics.scrollWidth = scrollWidth;
  cachedViewportMetrics.scrollHeight = scrollHeight;
  cachedViewportMetrics.dpr = window.devicePixelRatio || 1;
  cachedViewportMetrics.fitsEntirely = fitsEntirely;
  cachedViewportMetrics.hasHScroll = !fitsEntirely && !viewportEl.classList.contains("is-fit-x");
  cachedViewportMetrics.hasVScroll = !fitsEntirely && !viewportEl.classList.contains("is-fit-y");
}

function cancelScheduledPdfWebGlRender(): void {
  if (glRenderRafId !== null) {
    cancelAnimationFrame(glRenderRafId);
    glRenderRafId = null;
  }
  glRenderDirty = false;
}

function requestPdfWebGlRender(): void {
  if (!isWebGlActive() || !isPdfActive()) return;
  glRenderDirty = true;
  if (glRenderRafId !== null) return;
  glRenderRafId = requestAnimationFrame(() => {
    glRenderRafId = null;
    if (!glRenderDirty) return;
    glRenderDirty = false;
    if (isWebGlActive() && isPdfActive()) {
      renderPdfWebGlScene();
    }
  });
}

function releasePartialGlUploadTexture(task: GlUploadTask): void {
  if (task.partialTexture) {
    pdfWebGl?.deleteTexture(task.partialTexture);
    task.partialTexture = null;
  }
}

function abortAllGlUploads(): void {
  glUploadGeneration += 1;
  if (glUploadRafId !== null) {
    cancelAnimationFrame(glUploadRafId);
    glUploadRafId = null;
  }
  if (bgGlTurnQuietTimer !== null) {
    window.clearTimeout(bgGlTurnQuietTimer);
    bgGlTurnQuietTimer = null;
  }
  skipNextBgUploadForPageTurn = false;
  promotedBgFitKeys.clear();
  while (fgGlUploadQueue.length > 0) {
    const task = fgGlUploadQueue.shift()!;
    releasePartialGlUploadTexture(task);
    task.rgba = null;
    task.resolve(null);
  }
  while (bgGlUploadQueue.length > 0) {
    const task = bgGlUploadQueue.shift()!;
    releasePartialGlUploadTexture(task);
    task.rgba = null;
    task.resolve(null);
  }
}

function pruneGlUploadQueue(queue: GlUploadTask[]): void {
  for (let i = queue.length - 1; i >= 0; i -= 1) {
    const task = queue[i];
    if (
      task.gen !== glUploadGeneration ||
      !isWebGlActive() ||
      (task.shouldKeep && !task.shouldKeep())
    ) {
      queue.splice(i, 1);
      releasePartialGlUploadTexture(task);
      task.rgba = null;
      task.resolve(null);
    }
  }
}

function pruneInvalidGlUploads(): void {
  pruneGlUploadQueue(fgGlUploadQueue);
  pruneGlUploadQueue(bgGlUploadQueue);
}

function getRemainingBgZoomQuietMs(): number {
  if (lastZoomOrPanAt <= 0 || !isDocOpen()) {
    return 0;
  }
  const remaining = BG_ZOOM_UPLOAD_QUIET_MS - (performance.now() - lastZoomOrPanAt);
  return remaining > 1 ? remaining : 0;
}

function executeGlUploadTask(
  task: GlUploadTask
): { texture: WebGLTexture; uploadMs: number } | null {
  if (!isWebGlActive() || !pdfWebGl || !task.rgba) {
    releasePartialGlUploadTexture(task);
    task.rgba = null;
    task.resolve(null);
    return null;
  }

  const rgba = task.rgba;
  task.rgba = null;
  const start = performance.now();
  let tex: WebGLTexture | null = null;
  let uploadMs = 0;

  if (task.partialTexture) {
    tex = task.partialTexture;
    task.partialTexture = null;
    const startRow = task.nextRow ?? 0;
    const remainingRows = Math.max(0, task.height - startRow);
    const ok =
      remainingRows === 0 ||
      pdfWebGl.uploadRgbaTextureRows(tex, rgba, task.width, startRow, remainingRows);
    uploadMs = (task.accumUploadMs ?? 0) + (performance.now() - start);
    if (!ok) {
      pdfWebGl.deleteTexture(tex);
      tex = null;
    }
  } else {
    tex = pdfWebGl.uploadRgbaTexture(
      rgba,
      task.width,
      task.height,
      task.generateMipmaps
    );
    uploadMs = performance.now() - start;
  }

  if (tex) {
    if (task.isForeground) {
      lastGlUploadMs = uploadMs;
      turnUploadMsAccum += uploadMs;
    }
    const result = { texture: tex, uploadMs };
    task.resolve(result);
    return result;
  }

  if (pdfWebGl && !pdfWebGl.isContextLost()) {
    disableWebGlFallback();
  }
  task.resolve(null);
  return null;
}

function promoteBgGlUpload(pageIndex: number, fitKey: string): void {
  const token = `${pageIndex}:${fitKey}`;
  const idx = bgGlUploadQueue.findIndex(
    (task) => task.pageIndex === pageIndex && task.fitKey === fitKey
  );
  if (idx !== -1) {
    const [task] = bgGlUploadQueue.splice(idx, 1);
    task.isForeground = true;
    const sliceInfo = shouldSliceGlUpload({
      width: task.width,
      height: task.height,
      isForeground: true,
      generateMipmaps: task.generateMipmaps,
    });
    if (!sliceInfo.slice && !isDeferringForegroundGlUpload()) {
      executeGlUploadTask(task);
    } else {
      if (sliceInfo.slice) {
        task.rowsPerSlice = computeGlUploadRowStep(task.width, task.height, sliceInfo.sliceBytes);
      }
      fgGlUploadQueue.push(task);
      scheduleGlUploadStep();
    }
    return;
  }
  promotedBgFitKeys.add(token);
}

function scheduleGlUploadStep(): void {
  if (glUploadRafId !== null) return;
  if (fgGlUploadQueue.length === 0 && bgGlUploadQueue.length === 0) return;
  if (fgGlUploadQueue.length > 0) {
    const nextFg = fgGlUploadQueue[0];
    const sliceInfo = shouldSliceGlUpload({
      width: nextFg.width,
      height: nextFg.height,
      isForeground: true,
      generateMipmaps: nextFg.generateMipmaps,
    });
    const blocked = sliceInfo.slice
      ? isDeferringLargeFgGlUpload()
      : isDeferringForegroundGlUpload();
    if (blocked) return;
    if (bgGlTurnQuietTimer !== null) {
      window.clearTimeout(bgGlTurnQuietTimer);
      bgGlTurnQuietTimer = null;
    }
    glUploadRafId = requestAnimationFrame(stepGlUploadQueue);
    return;
  }
  if (isDeferringHeavyPaint()) return;
  if (smoothScrollRafId !== null || activePanKeys.size > 0 || pinchSettleTimer !== null) {
    return;
  }
  const quietMs = Math.max(getRemainingBgTurnQuietMs(), getRemainingBgZoomQuietMs());
  if (quietMs > 0) {
    if (bgGlTurnQuietTimer === null) {
      bgGlTurnQuietTimer = window.setTimeout(() => {
        bgGlTurnQuietTimer = null;
        scheduleGlUploadStep();
      }, Math.ceil(quietMs));
    }
    return;
  }
  glUploadRafId = requestAnimationFrame(stepGlUploadQueue);
}

function stepGlUploadQueue(): void {
  glUploadRafId = null;
  pruneInvalidGlUploads();

  if (fgGlUploadQueue.length === 0 && bgGlUploadQueue.length === 0) {
    return;
  }

  if (fgGlUploadQueue.length > 0) {
    const first = fgGlUploadQueue[0];
    const firstSlice = shouldSliceGlUpload({
      width: first.width,
      height: first.height,
      isForeground: true,
      generateMipmaps: first.generateMipmaps,
    });
    if (firstSlice.slice) {
      if (isDeferringLargeFgGlUpload() || !isWebGlActive() || !pdfWebGl) {
        return;
      }
      const task = first;
      const glRenderer = pdfWebGl;
      const rgba = task.rgba;
      if (!rgba) {
        fgGlUploadQueue.shift();
        releasePartialGlUploadTexture(task);
        task.resolve(null);
        scheduleGlUploadStep();
        return;
      }
      if (!task.partialTexture) {
        const tex = glRenderer.beginSlicedRgbaTexture(task.width, task.height);
        if (!tex) {
          fgGlUploadQueue.shift();
          task.rgba = null;
          if (!glRenderer.isContextLost()) {
            disableWebGlFallback();
          }
          task.resolve(null);
          scheduleGlUploadStep();
          return;
        }
        task.partialTexture = tex;
        task.nextRow = 0;
        task.rowsPerSlice = computeGlUploadRowStep(
          task.width,
          task.height,
          firstSlice.sliceBytes
        );
        task.accumUploadMs = 0;
      } else {
        task.rowsPerSlice = computeGlUploadRowStep(
          task.width,
          task.height,
          firstSlice.sliceBytes
        );
      }

      const startRow = task.nextRow ?? 0;
      const rowsPerSlice = task.rowsPerSlice ?? task.height;
      const rowCount = Math.max(0, Math.min(rowsPerSlice, task.height - startRow));
      const sliceStart = performance.now();
      const ok =
        rowCount === 0 ||
        glRenderer.uploadRgbaTextureRows(task.partialTexture, rgba, task.width, startRow, rowCount);
      const sliceElapsed = performance.now() - sliceStart;
      task.accumUploadMs = (task.accumUploadMs ?? 0) + sliceElapsed;

      if (!ok) {
        fgGlUploadQueue.shift();
        releasePartialGlUploadTexture(task);
        task.rgba = null;
        if (!glRenderer.isContextLost()) {
          disableWebGlFallback();
        }
        task.resolve(null);
        scheduleGlUploadStep();
        return;
      }

      task.nextRow = startRow + rowCount;
      if (task.nextRow >= task.height) {
        fgGlUploadQueue.shift();
        const finalTex = task.partialTexture;
        const totalUploadMs = task.accumUploadMs;
        task.partialTexture = null;
        task.rgba = null;
        lastGlUploadMs = totalUploadMs;
        turnUploadMsAccum += totalUploadMs;
        task.resolve({ texture: finalTex, uploadMs: totalUploadMs });
      }
      scheduleGlUploadStep();
      return;
    }

    if (isDeferringForegroundGlUpload()) {
      return;
    }
    let batchBytes = 0;
    while (fgGlUploadQueue.length > 0) {
      const next = fgGlUploadQueue[0];
      const nextSlice = shouldSliceGlUpload({
        width: next.width,
        height: next.height,
        isForeground: true,
        generateMipmaps: next.generateMipmaps,
      });
      if (nextSlice.slice) {
        break;
      }
      const nextBytes = next.width * next.height * 4;
      if (batchBytes > 0 && batchBytes + nextBytes > PDF_GL_FG_SLICE_THRESHOLD_BYTES) {
        break;
      }
      fgGlUploadQueue.shift();
      batchBytes += nextBytes;
      executeGlUploadTask(next);
    }
    scheduleGlUploadStep();
    return;
  }
  if (isDeferringHeavyPaint()) {
    return;
  }

  if (smoothScrollRafId === null && activePanKeys.size === 0 && pinchSettleTimer === null) {
    if (Math.max(getRemainingBgTurnQuietMs(), getRemainingBgZoomQuietMs()) > 0) {
      scheduleGlUploadStep();
      return;
    }
    if (skipNextBgUploadForPageTurn) {
      skipNextBgUploadForPageTurn = false;
      scheduleGlUploadStep();
      return;
    }
    const task = bgGlUploadQueue[0];
    if (!task) return;

    const byteSize = task.width * task.height * 4;
    const canSlice =
      isWebGlActive() &&
      pdfWebGl !== null &&
      !task.isForeground &&
      !task.generateMipmaps &&
      task.rgba !== null &&
      byteSize > PDF_GL_UPLOAD_SLICE_BYTES;

    if (!canSlice) {
      bgGlUploadQueue.shift();
      executeGlUploadTask(task);
      scheduleGlUploadStep();
      return;
    }

    const glRenderer = pdfWebGl!;
    const rgba = task.rgba!;
    if (!task.partialTexture) {
      const tex = glRenderer.beginSlicedRgbaTexture(task.width, task.height);
      if (!tex) {
        bgGlUploadQueue.shift();
        task.rgba = null;
        if (!glRenderer.isContextLost()) {
          disableWebGlFallback();
        }
        task.resolve(null);
        scheduleGlUploadStep();
        return;
      }
      task.partialTexture = tex;
      task.nextRow = 0;
      task.rowsPerSlice = computeGlUploadRowStep(task.width, task.height);
      task.accumUploadMs = 0;
    }

    const startRow = task.nextRow ?? 0;
    const rowsPerSlice = task.rowsPerSlice ?? task.height;
    const rowCount = Math.max(0, Math.min(rowsPerSlice, task.height - startRow));
    const sliceStart = performance.now();
    const ok =
      rowCount === 0 ||
      glRenderer.uploadRgbaTextureRows(task.partialTexture, rgba, task.width, startRow, rowCount);
    task.accumUploadMs = (task.accumUploadMs ?? 0) + (performance.now() - sliceStart);

    if (!ok) {
      bgGlUploadQueue.shift();
      releasePartialGlUploadTexture(task);
      task.rgba = null;
      if (!glRenderer.isContextLost()) {
        disableWebGlFallback();
      }
      task.resolve(null);
      scheduleGlUploadStep();
      return;
    }

    task.nextRow = startRow + rowCount;
    if (task.nextRow >= task.height) {
      bgGlUploadQueue.shift();
      const finalTex = task.partialTexture;
      task.partialTexture = null;
      task.rgba = null;
      task.resolve({ texture: finalTex, uploadMs: task.accumUploadMs });
    }
    scheduleGlUploadStep();
  }
}

function uploadWebGlTexturePaced(params: {
  rgba: Uint8Array;
  width: number;
  height: number;
  generateMipmaps: boolean;
  isForeground: boolean;
  pageIndex: number;
  fitKey?: string;
  shouldKeep?: () => boolean;
}): Promise<{ texture: WebGLTexture; uploadMs: number } | null> {
  if (!isWebGlActive() || !pdfWebGl) {
    return Promise.resolve(null);
  }
  if (params.shouldKeep && !params.shouldKeep()) {
    return Promise.resolve(null);
  }
  if (
    params.width <= 0 ||
    params.height <= 0 ||
    params.rgba.byteLength < params.width * params.height * 4
  ) {
    return Promise.resolve(null);
  }

  const keyToken = params.fitKey ? `${params.pageIndex}:${params.fitKey}` : "";
  const isPromoted = keyToken !== "" && promotedBgFitKeys.delete(keyToken);
  const effectiveForeground = params.isForeground || isPromoted;
  const sliceInfo = shouldSliceGlUpload({
    width: params.width,
    height: params.height,
    isForeground: effectiveForeground,
    generateMipmaps: params.generateMipmaps,
  });

  if (
    effectiveForeground &&
    !sliceInfo.slice &&
    !isDeferringForegroundGlUpload() &&
    fgGlUploadQueue.length === 0
  ) {
    const start = performance.now();
    const texture = pdfWebGl.uploadRgbaTexture(
      params.rgba,
      params.width,
      params.height,
      params.generateMipmaps
    );
    const uploadMs = performance.now() - start;
    if (!texture) {
      if (!pdfWebGl.isContextLost()) {
        disableWebGlFallback();
      }
      return Promise.resolve(null);
    }
    turnUploadMsAccum += uploadMs;
    return Promise.resolve({ texture, uploadMs });
  }

  const gen = glUploadGeneration;
  return new Promise<{ texture: WebGLTexture; uploadMs: number } | null>((resolve) => {
    const task: GlUploadTask = {
      gen,
      rgba: params.rgba,
      width: params.width,
      height: params.height,
      generateMipmaps: params.generateMipmaps,
      isForeground: effectiveForeground,
      pageIndex: params.pageIndex,
      fitKey: params.fitKey,
      shouldKeep: params.shouldKeep,
      resolve,
    };
    if (effectiveForeground) {
      fgGlUploadQueue.push(task);
    } else {
      bgGlUploadQueue.push(task);
    }
    scheduleGlUploadStep();
  });
}

function disposeSurface(surface: CachedPageSurface): void {
  if (surface.kind === "bitmap") {
    surface.bitmap.close();
  } else {
    pdfWebGl?.deleteTexture(surface.texture);
  }
}

function closeSurfacePacket(packet: DecodedSurfacePacket): void {
  disposeSurface(packet.surface);
}

function releaseSurface(surface: CachedPageSurface): void {
  if (pinnedTurnSurfaces.has(surface)) {
    deferredReleaseSurfaces.add(surface);
    return;
  }
  for (const slot of slots) {
    if (slot.drawnSurface === surface) {
      slot.drawnSurface = null;
      slot.drawnPageIndex = -1;
    }
    if (slot.pendingFullPaint?.surface === surface) {
      slot.pendingFullPaint = null;
    }
  }
  for (const slot of continuousMountedSlots.values()) {
    if (slot.drawnSurface === surface) {
      slot.drawnSurface = null;
    }
  }
  disposeSurface(surface);
}

function flushPinnedTurnSurfaces(): void {
  pinnedTurnSurfaces.clear();
  pinnedTurnPages.clear();
  if (deferredReleaseSurfaces.size === 0) return;
  const toRelease = Array.from(deferredReleaseSurfaces);
  deferredReleaseSurfaces.clear();
  for (const surface of toRelease) {
    releaseSurface(surface);
  }
}

function releasePdfTurnResources(): void {
  pdfInteractiveCommitPending = false;
  activePdfGlTransition = null;
  if (domTurnCleanup) {
    const cleanup = domTurnCleanup;
    domTurnCleanup = null;
    cleanup();
  }
  if (zoomCamera === null) {
    pageStageEl?.classList.remove("is-gl-animating");
  }
  flushPinnedTurnSurfaces();
}

function cancelPdfTurnAnimation(mode: "cancel" | "cut" = "cancel"): void {
  pendingPdfTurnCut = true;
  const interactiveAbort = pdfInteractiveAbort;
  pdfInteractiveAbort = null;
  if (pdfTurnAnimator.isActive()) {
    if (mode === "cut") {
      pdfTurnAnimator.cut();
    } else {
      pdfTurnAnimator.cancel();
    }
  } else if (interactiveAbort) {
    interactiveAbort();
  }
  releasePdfTurnResources();
}

function settleActivePdfDragIfCommitting(): void {
  if (pdfInteractiveCommitPending) {
    cancelPdfTurnAnimation("cut");
  } else if (pdfInteractiveAbort || pdfTurnAnimator.isActive()) {
    cancelPdfTurnAnimation("cancel");
  }
}

function clearSlotPendingPaints(slot: PdfSlotState): void {
  slot.pendingFullPaint = null;
  slot.pendingPatchClear = false;
  if (slot.pendingPatchPaint) {
    closeSurfacePacket(slot.pendingPatchPaint.packet);
    slot.pendingPatchPaint = null;
  }
}

function clearPendingCanvasPaints(): void {
  pendingOverlaySync = false;
  for (const slot of slots) {
    clearSlotPendingPaints(slot);
  }
}

function releaseAllWebGlResources(deleteTextures: boolean): void {
  cancelPdfTurnAnimation("cancel");
  pendingOverlaySync = false;
  const renderer = deleteTextures && pdfWebGl && !pdfWebGl.isContextLost() ? pdfWebGl : null;
  const texturesToDelete = renderer ? new Set<WebGLTexture>() : null;

  for (const task of fgGlUploadQueue) {
    if (texturesToDelete && task.partialTexture) {
      texturesToDelete.add(task.partialTexture);
    }
    task.partialTexture = null;
  }
  for (const task of bgGlUploadQueue) {
    if (texturesToDelete && task.partialTexture) {
      texturesToDelete.add(task.partialTexture);
    }
    task.partialTexture = null;
  }
  for (const slot of slots) {
    if (texturesToDelete && slot.pendingFullPaint?.surface.kind === "webgl") {
      texturesToDelete.add(slot.pendingFullPaint.surface.texture);
    }
    slot.pendingFullPaint = null;
    slot.pendingPatchClear = false;
    if (slot.pendingPatchPaint) {
      if (slot.pendingPatchPaint.packet.surface.kind === "bitmap") {
        slot.pendingPatchPaint.packet.surface.bitmap.close();
      } else if (texturesToDelete) {
        texturesToDelete.add(slot.pendingPatchPaint.packet.surface.texture);
      }
      slot.pendingPatchPaint = null;
    }
    if (texturesToDelete && slot.activeGlPatch) {
      texturesToDelete.add(slot.activeGlPatch.texture);
    }
    slot.activeGlPatch = null;
    slot.activePatchPageIndex = -1;
    slot.activePatchScaleKey = "";
    slot.activePatchClipRect = null;
    if (slot.drawnSurface?.kind === "webgl") {
      if (texturesToDelete) {
        texturesToDelete.add(slot.drawnSurface.texture);
      }
      slot.drawnSurface = null;
      slot.drawnPageIndex = -1;
    }
  }

  for (const patch of continuousPatches.values()) {
    if (texturesToDelete && patch.texture) {
      texturesToDelete.add(patch.texture);
    }
    patch.texture = null;
  }
  continuousPatches.clear();
  for (const slot of continuousMountedSlots.values()) {
    if (slot.drawnSurface?.kind === "webgl") {
      if (texturesToDelete) {
        texturesToDelete.add(slot.drawnSurface.texture);
      }
      slot.drawnSurface = null;
    }
    slot.activePatchScaleKey = "";
    slot.activePatchClipRect = null;
  }

  for (const [key, entry] of Array.from(baseFitCache.entries())) {
    if (entry.surface.kind === "webgl") {
      if (texturesToDelete) {
        texturesToDelete.add(entry.surface.texture);
      }
      fitCacheBytes = Math.max(0, fitCacheBytes - entry.byteSize);
      baseFitCache.delete(key);
    }
  }
  for (const [key, entry] of Array.from(zoomRenderCache.entries())) {
    if (entry.surface.kind === "webgl") {
      if (texturesToDelete) {
        texturesToDelete.add(entry.surface.texture);
      }
      zoomCacheBytes = Math.max(0, zoomCacheBytes - entry.byteSize);
      if (latestZoomByPage.get(entry.pageIndex) === entry) {
        latestZoomByPage.delete(entry.pageIndex);
      }
      zoomRenderCache.delete(key);
    }
  }

  if (renderer && texturesToDelete) {
    for (const tex of texturesToDelete) {
      renderer.deleteTexture(tex);
    }
  }
}

function disableWebGlFallback(): void {
  webGlEnabled = false;
  cancelScheduledPdfWebGlRender();
  abortAllGlUploads();
  resetGlPerfMetrics();
  continuousPoolLayout = null;
  continuousPoolStartRow = 0;
  continuousPoolEndRow = -1;
  continuousPoolGutter = false;
  viewerEl?.classList.remove("is-webgl-active");
  pageStageEl?.classList.remove("is-gl-animating");
  continuousStageEl?.classList.remove("is-gl-animating");
  if (glCanvasEl) {
    glCanvasEl.hidden = true;
  }
  releaseAllWebGlResources(Boolean(pdfWebGl && !pdfWebGl.isContextLost()));
  pdfWebGl?.dispose();
  pdfWebGl = null;
  syncPdf2dSearchHighlights();
}

function getSlotSearchHighlights(pageIndex: number): PdfGlHighlightRect[] {
  if (pageIndex < 0) return [];
  const entries = pdfSearchMatchesByPage.get(pageIndex);
  if (!entries || entries.length === 0) return [];
  const out: PdfGlHighlightRect[] = [];
  for (const entry of entries) {
    const active = entry.matchIndex === activePdfSearchMatchIndex;
    for (const r of entry.rects) {
      out.push({
        x: r.x,
        y: r.y,
        width: r.width,
        height: r.height,
        active,
      });
    }
  }
  return out;
}

function clearPdf2dSearchLayers(): void {
  for (const slot of slots) {
    slot.searchLayerEl?.replaceChildren();
  }
}

function syncPdf2dSearchHighlights(): void {
  if (isWebGlActive()) {
    clearPdf2dSearchLayers();
    return;
  }
  if (isContinuousMode()) {
    for (const slot of continuousMountedSlots.values()) {
      syncContinuousSlotSearchHighlights(slot);
    }
    return;
  }
  const activePages = isDocOpen() ? getActiveSpreadPages() : [];
  for (const slot of slots) {
    const layer = slot.searchLayerEl;
    if (!layer) continue;
    const pageIndex = activePages[slot.slotIndex];
    if (pageIndex === undefined) {
      layer.replaceChildren();
      continue;
    }
    const entries = pdfSearchMatchesByPage.get(pageIndex);
    if (!entries || entries.length === 0) {
      layer.replaceChildren();
      continue;
    }
    const frag = document.createDocumentFragment();
    for (const entry of entries) {
      const isActive = entry.matchIndex === activePdfSearchMatchIndex;
      for (const r of entry.rects) {
        const box = document.createElement("div");
        box.className = isActive ? "pdf-search-highlight is-active" : "pdf-search-highlight";
        box.style.left = `${(r.x * 100).toFixed(4)}%`;
        box.style.top = `${(r.y * 100).toFixed(4)}%`;
        box.style.width = `${(r.width * 100).toFixed(4)}%`;
        box.style.height = `${(r.height * 100).toFixed(4)}%`;
        frag.appendChild(box);
      }
    }
    layer.replaceChildren(frag);
  }
}

function refreshPdfSearchHighlights(): void {
  if (isWebGlActive()) {
    clearPdf2dSearchLayers();
    requestPdfWebGlRender();
  } else {
    syncPdf2dSearchHighlights();
  }
}

function cancelBackendPdfSearch(docId: number): void {
  const cancelId = ++nextPdfSearchId;
  activePdfSearchId = cancelId;
  if (docId > 0) {
    void invoke("pdf_cancel_search", { docId, searchId: cancelId }).catch(() => undefined);
  }
}

function clearPdfSearchState(cancelBackend = true): void {
  if (cancelBackend && openedDocId > 0) {
    cancelBackendPdfSearch(openedDocId);
  } else {
    activePdfSearchId = ++nextPdfSearchId;
  }
  pdfSearchMatches = [];
  pdfSearchMatchesByPage.clear();
  activePdfSearchMatchIndex = -1;
  clearPdf2dSearchLayers();
  if (isWebGlActive()) {
    requestPdfWebGlRender();
  }
}

function scrollPdfMatchIntoView(pageIndex: number, rects: readonly PdfSearchRect[]): void {
  if (!viewportEl || !isDocOpen() || rects.length === 0) return;
  if (zoomCamera) {
    settleZoomCamera();
  }
  if (isContinuousMode()) {
    const layout = getOrBuildContinuousLayout();
    const target = computeContinuousMatchScrollTarget({
      layout,
      pageIndex,
      rects,
      clientWidth: viewportEl.clientWidth,
      clientHeight: viewportEl.clientHeight,
      viewportPadding: VIEWPORT_PADDING,
      currentScrollLeft: viewportEl.scrollLeft,
      currentScrollTop: viewportEl.scrollTop,
    });
    if (!target) return;
    if (
      Math.abs(target.scrollLeft - viewportEl.scrollLeft) > 1 ||
      Math.abs(target.scrollTop - viewportEl.scrollTop) > 1
    ) {
      continuousSuppressScrollSyncUntil = performance.now() + 48;
      viewportEl.scrollLeft = target.scrollLeft;
      viewportEl.scrollTop = target.scrollTop;
      pdfScrollTracker.syncFromViewport();
      handleContinuousViewportChanged({ immediateRender: true });
    }
    return;
  }
  if (fitPage) return;
  const layout = computeActiveSpreadLayout();
  const slotLayout = layout.slots.find((s) => s.pageIndex === pageIndex);
  if (!slotLayout) return;

  const clientW = viewportEl.clientWidth;
  const clientH = viewportEl.clientHeight;
  const maxLeft = Math.max(0, viewportEl.scrollWidth - clientW);
  const maxTop = Math.max(0, viewportEl.scrollHeight - clientH);
  if (maxLeft <= 0 && maxTop <= 0) return;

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

  const pad = VIEWPORT_PADDING / 2;
  const matchCenterX = pad + slotLayout.offsetX + ((minX + maxX) * 0.5) * slotLayout.cssWidth;
  const matchCenterY = pad + slotLayout.offsetY + ((minY + maxY) * 0.5) * slotLayout.cssHeight;

  const targetLeft = clamp(matchCenterX - clientW * 0.5, 0, maxLeft);
  const targetTop = clamp(matchCenterY - clientH * 0.5, 0, maxTop);
  if (Math.abs(targetLeft - viewportEl.scrollLeft) > 1 || Math.abs(targetTop - viewportEl.scrollTop) > 1) {
    viewportEl.scrollLeft = targetLeft;
    viewportEl.scrollTop = targetTop;
    pdfScrollTracker.syncFromViewport();
    if (isWebGlActive()) {
      requestPdfWebGlRender();
    }
    scheduleScrollSharpen();
  }
}

function recordUserInteraction(): void {
  lastUserInteractionAt = performance.now();
}

function recordZoomOrPanInteraction(): void {
  const now = performance.now();
  lastUserInteractionAt = now;
  lastZoomOrPanAt = now;
}

function isDeferringForegroundGlUpload(): boolean {
  return (
    zoomCamera !== null ||
    Boolean(panDrag?.moved) ||
    gesturePanning ||
    touchPinchState !== null ||
    overlayScrollbarDrag !== null
  );
}

function isDeferringLargeFgGlUpload(): boolean {
  return (
    isDeferringForegroundGlUpload() ||
    smoothScrollRafId !== null ||
    activePanKeys.size > 0 ||
    continuousScrollActive
  );
}

function isDeferringHeavyPaint(): boolean {
  return (
    zoomCamera !== null ||
    zoomAnimRafId !== null ||
    pdfTurnAnimator.isActive() ||
    pdfInteractiveAbort !== null ||
    Boolean(panDrag?.moved) ||
    gesturePanning ||
    touchPinchState !== null
  );
}

function isDocOpen(): boolean {
  return openedDocId > 0 && openedDocId === activeDocId && pageCount > 0;
}

function isPdfActive(): boolean {
  return isDocOpen() && Boolean(viewerEl && !viewerEl.hidden);
}

function getAvailableBounds(): { width: number; height: number } {
  if (zoomCamera !== null) {
    return {
      width: Math.max(120, zoomCamera.vpOuterW - VIEWPORT_PADDING),
      height: Math.max(120, zoomCamera.vpOuterH - VIEWPORT_PADDING),
    };
  }
  const viewportWidth = viewportEl?.offsetWidth || viewportEl?.clientWidth || window.innerWidth;
  const viewportHeight = viewportEl?.offsetHeight || viewportEl?.clientHeight || window.innerHeight;
  return {
    width: Math.max(120, viewportWidth - VIEWPORT_PADDING),
    height: Math.max(120, viewportHeight - VIEWPORT_PADDING),
  };
}

function getSpreadSlotBounds(): { width: number; height: number } {
  const avail = getAvailableBounds();
  return {
    width: Math.max(120, Math.floor((avail.width - PDF_SPREAD_GAP_PX) / 2)),
    height: avail.height,
  };
}

function getFitPageScaleForBounds(
  dims: PageDimensions,
  bounds: { width: number; height: number }
): number {
  const scale = Math.min(bounds.width / dims.width, bounds.height / dims.height);
  return clamp(scale, MIN_FIT_ZOOM, MAX_FIT_ZOOM);
}

function getEstimatedPageDims(pageIndex: number): PageDimensions {
  return pageDimsCache.get(pageIndex) ?? defaultPageDims;
}

function isPdfPageLandscape(pageIndex: number): boolean {
  const dims = pageDimsCache.get(pageIndex) ?? defaultPageDims;
  return isLandscapePage(dims.width, dims.height);
}

function rebuildPdfSpreadLayout(): void {
  const twoPage = getTwoPageMode();
  const separateCover = getSeparateCoverPage();
  pdfSpreadLayout = buildSpreadLayout(pageCount, twoPage, isPdfPageLandscape, separateCover);
  pdfHasPairableSpreads =
    hasPairableSpreads(pageCount, isPdfPageLandscape, true) ||
    hasPairableSpreads(pageCount, isPdfPageLandscape, false);
}

function canTogglePdfSeparateCover(): boolean {
  return (
    isDocOpen() &&
    getTwoPageMode() &&
    pageCount >= 2 &&
    pdfHasPairableSpreads &&
    !isPdfPageLandscape(0)
  );
}

function setPdfPageDims(pageIndex: number, dims: PageDimensions): void {
  const existing = pageDimsCache.get(pageIndex);
  if (
    existing &&
    Math.abs(existing.width - dims.width) < 0.01 &&
    Math.abs(existing.height - dims.height) < 0.01
  ) {
    return;
  }
  const prevLandscape = isPdfPageLandscape(pageIndex);
  pageDimsCache.set(pageIndex, dims);
  cachedSpreadLayout = null;
  cachedContinuousLayout = null;
  if (isPdfPageLandscape(pageIndex) !== prevLandscape && isDocOpen()) {
    rebuildPdfSpreadLayout();
    updateControls();
  }
}

function getActiveSpreadPages(): number[] {
  return getSpreadPagesInLayout(currentPageIndex, pdfSpreadLayout);
}

function getActiveDisplayPages(): number[] {
  if (isContinuousMode()) {
    return continuousActivePages.length > 0 ? continuousActivePages : getActiveSpreadPages();
  }
  return getActiveSpreadPages();
}

function isCurrentPdfViewLandscape(): boolean {
  return isDocOpen() && getActiveDisplayPages().some(isPdfPageLandscape);
}

function canTogglePdfSpread(): boolean {
  if (isContinuousMode()) {
    return isDocOpen() && pdfHasPairableSpreads;
  }
  return isDocOpen() && pdfHasPairableSpreads && !isCurrentPdfViewLandscape();
}

function isCurrentPdfSpreadPaired(): boolean {
  if (isContinuousMode()) {
    return isDocOpen() && getTwoPageMode() && pdfHasPairableSpreads && pdfSpreadLayout.hasPairs;
  }
  return isDocOpen() && getActiveSpreadPages().length === 2;
}

function getPrewarmMaxFullPagePixels(isSpread: boolean): number {
  return isSpread
    ? Math.min(MAX_SPREAD_FULL_PAGE_PIXELS, maxSinglePagePixels)
    : maxSinglePagePixels;
}

const MAX_SAFE_FULL_PAGE_PIXELS = 64_000_000;

// Cap zoomed full-page renders cleanly at the Rust 64 MP (~256 MiB) packet limit,
// the RAM-tier single-page budget, and the active GPU texture budget so oversized
// pages fall back cleanly to viewport patches.
function getMaxFullPagePixels(_isSpread: boolean): number {
  const gpuMaxTex = pdfWebGl ? pdfWebGl.getMaxTextureSize() : 16_384;
  const gpuPixelBudget = gpuMaxTex * gpuMaxTex;
  return Math.min(MAX_SAFE_FULL_PAGE_PIXELS, maxSinglePagePixels, gpuPixelBudget);
}

function getContinuousMaxFullPagePixels(_isSpread: boolean): number {
  const gpuMaxTex = pdfWebGl ? pdfWebGl.getMaxTextureSize() : 16_384;
  const gpuPixelBudget = gpuMaxTex * gpuMaxTex;
  return Math.min(MAX_SAFE_FULL_PAGE_PIXELS, maxSinglePagePixels, gpuPixelBudget);
}

function getMaxFullPagePixelsForCurrentMode(): number {
  return getMaxFullPagePixels(getActiveDisplayPages().length === 2);
}

function getContinuousPatchBytes(): number {
  let total = 0;
  for (const patch of continuousPatches.values()) {
    total += patch.byteSize;
  }
  return total;
}

function releaseContinuousPatch(pageIndex: number): void {
  const patch = continuousPatches.get(pageIndex);
  if (patch) {
    if (patch.texture) {
      pdfWebGl?.deleteTexture(patch.texture);
      patch.texture = null;
    }
    continuousPatches.delete(pageIndex);
  }
  const mounted = continuousMountedSlots.get(pageIndex);
  if (mounted) {
    mounted.activePatchScaleKey = "";
    mounted.activePatchClipRect = null;
    mounted.viewportCanvasEl.hidden = true;
    if (mounted.viewportBitmapCtx) {
      mounted.viewportBitmapCtx.transferFromImageBitmap(null);
    } else {
      mounted.viewportCanvasEl.width = 0;
      mounted.viewportCanvasEl.height = 0;
    }
  }
}

function clearAllContinuousPatches(): void {
  for (const pageIndex of Array.from(continuousPatches.keys())) {
    releaseContinuousPatch(pageIndex);
  }
  for (const slot of continuousMountedSlots.values()) {
    slot.activePatchScaleKey = "";
    slot.activePatchClipRect = null;
    slot.viewportCanvasEl.hidden = true;
    if (slot.viewportBitmapCtx) {
      slot.viewportBitmapCtx.transferFromImageBitmap(null);
    } else {
      slot.viewportCanvasEl.width = 0;
      slot.viewportCanvasEl.height = 0;
    }
  }
}

function pruneContinuousPatches(keepPages: ReadonlySet<number>): void {
  for (const pageIndex of Array.from(continuousPatches.keys())) {
    if (!keepPages.has(pageIndex)) {
      releaseContinuousPatch(pageIndex);
    }
  }
  if (continuousPatches.size <= PDF_CONTINUOUS_MAX_ACTIVE_PATCHES) return;
  const sorted = Array.from(continuousPatches.keys()).sort(
    (a, b) => Math.abs(b - currentPageIndex) - Math.abs(a - currentPageIndex)
  );
  while (continuousPatches.size > PDF_CONTINUOUS_MAX_ACTIVE_PATCHES && sorted.length > 0) {
    const victim = sorted.shift()!;
    releaseContinuousPatch(victim);
  }
}

function makeScaleKey(cssScale: number, dpr: number): string {
  return `${cssScale.toFixed(4)}@${dpr.toFixed(2)}`;
}

// Pick the smallest sharp cache tier within the downscale reuse limit and full pixel cap.
function getZoomCacheTierScale(
  dims: PageDimensions,
  targetCssScale: number,
  dpr: number,
  maxFullPixels = getMaxFullPagePixelsForCurrentMode()
): number {
  return computePdfZoomCacheTierScale(dims.width, dims.height, targetCssScale, dpr, maxFullPixels);
}

function clearContinuousScrollingState(): void {
  if (continuousScrollIdleTimer !== null) {
    window.clearTimeout(continuousScrollIdleTimer);
    continuousScrollIdleTimer = null;
  }
  if (continuousScrollActive) {
    continuousScrollActive = false;
  }
  viewportEl?.classList.remove("is-scrolling");
}

function markContinuousScrollingActive(): void {
  if (!isDocOpen() || !isContinuousMode() || !viewportEl) return;
  if (!continuousScrollActive) {
    continuousScrollActive = true;
    viewportEl.classList.add("is-scrolling");
  }
  if (continuousScrollIdleTimer !== null) {
    window.clearTimeout(continuousScrollIdleTimer);
  }
  continuousScrollIdleTimer = window.setTimeout(() => {
    continuousScrollIdleTimer = null;
    if (
      smoothScrollRafId !== null ||
      overlayScrollbarDrag !== null ||
      activePanKeys.size > 0 ||
      Boolean(panDrag?.moved) ||
      gesturePanning
    ) {
      if (isDocOpen() && isContinuousMode()) {
        markContinuousScrollingActive();
      }
      return;
    }
    clearContinuousScrollingState();
    scheduleGlUploadStep();
    if (
      isDocOpen() &&
      isContinuousMode() &&
      !fitPage &&
      zoomCamera === null &&
      fgInFlightCount === 0 &&
      continuousScrollRenderTimer === null
    ) {
      scheduleContinuousScrollRender(60);
    }
  }, PDF_CONTINUOUS_SCROLL_SETTLE_IDLE_MS);
}

function clearContinuousTimers(): void {
  clearContinuousScrollingState();
  if (continuousScrollRenderTimer !== null) {
    window.clearTimeout(continuousScrollRenderTimer);
    continuousScrollRenderTimer = null;
  }
  if (continuousPositionTimer !== null) {
    window.clearTimeout(continuousPositionTimer);
    continuousPositionTimer = null;
  }
}

function flushContinuousPositionSave(): void {
  if (continuousPositionTimer !== null) {
    window.clearTimeout(continuousPositionTimer);
    continuousPositionTimer = null;
  }
  if (isDocOpen() && isContinuousMode()) {
    positionChangeCallback?.(currentPageIndex, getSeparateCoverPage());
  }
}

function scheduleContinuousPositionSave(): void {
  if (continuousPositionTimer !== null) {
    window.clearTimeout(continuousPositionTimer);
  }
  continuousPositionTimer = window.setTimeout(() => {
    continuousPositionTimer = null;
    if (isDocOpen() && isContinuousMode()) {
      positionChangeCallback?.(currentPageIndex, getSeparateCoverPage());
    }
  }, CONTINUOUS_POSITION_SAVE_DELAY_MS);
}

function computeContinuousLayoutSnapshot(
  dpr = window.devicePixelRatio || 1
): ContinuousDocumentLayout {
  return buildPdfContinuousLayout({
    spreadLayout: pdfSpreadLayout,
    pageCount,
    getPageDims: getEstimatedPageDims,
    singleFitBounds: getAvailableBounds(),
    spreadFitBounds: getSpreadSlotBounds(),
    fitPage,
    manualZoom,
    dpr,
    rowGap: PDF_CONTINUOUS_ROW_GAP_PX,
    spreadGap: PDF_SPREAD_GAP_PX,
    makeFitScaleKey,
    makeManualScaleKey: makeScaleKey,
  });
}

function getOrBuildContinuousLayout(
  dpr = window.devicePixelRatio || 1
): ContinuousDocumentLayout {
  if (!cachedContinuousLayout) {
    cachedContinuousLayout = computeContinuousLayoutSnapshot(dpr);
  }
  return cachedContinuousLayout;
}

function findContinuousSlotLayout(
  layout: ContinuousDocumentLayout,
  pageIndex: number
): { row: ContinuousRowLayout; slotLayout: ContinuousPageSlotLayout } | null {
  if (layout.rows.length === 0 || pageIndex < 0 || pageIndex >= layout.pageToRowIndex.length) {
    return null;
  }
  const row = layout.rows[layout.pageToRowIndex[pageIndex] ?? 0];
  const slotLayout = row?.slots.find((s) => s.pageIndex === pageIndex);
  return row && slotLayout ? { row, slotLayout } : null;
}

function applyContinuousStageGeometry(
  layout: ContinuousDocumentLayout,
  options?: { preserveCenterOnResize?: boolean; skipWebGlRender?: boolean }
): void {
  if (zoomCamera !== null) return;
  if (continuousStageEl) {
    const widthCss = `${layout.stageWidth}px`;
    const heightCss = `${layout.stageHeight}px`;
    if (continuousStageEl.style.width !== widthCss) continuousStageEl.style.width = widthCss;
    if (continuousStageEl.style.height !== heightCss) continuousStageEl.style.height = heightCss;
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
      false
    );
    if (options?.preserveCenterOnResize && !fitPage) {
      pdfScrollTracker.applyAxesForResize(
        axes,
        layout.stageWidth,
        layout.stageHeight,
        VIEWPORT_PADDING
      );
    } else {
      pdfScrollTracker.applyAxesImmediate(axes);
    }
  }
  updateViewportCursorClasses();
  cachedContinuousLayout = layout;
  committedContinuousLayout = layout;
  refreshCachedViewportMetrics();
  syncContinuousOverlayScrollbars();
  if (!options?.skipWebGlRender && isWebGlActive()) {
    cancelScheduledPdfWebGlRender();
    renderPdfWebGlScene();
  }
}

function getContinuousSlotBitmapRenderer(
  slot: ContinuousPooledSlot
): ImageBitmapRenderingContext | null {
  if (slot.viewportContext2dFallback) return null;
  if (slot.viewportBitmapCtx) return slot.viewportBitmapCtx;
  const ctx = slot.viewportCanvasEl.getContext("bitmaprenderer");
  if (ctx) {
    slot.viewportBitmapCtx = ctx;
    return ctx;
  }
  slot.viewportContext2dFallback = true;
  return null;
}

function createContinuousPooledSlot(): ContinuousPooledSlot {
  const rootEl = document.createElement("div");
  rootEl.className = "pdf-page-slot is-continuous-slot";

  const canvasEl = document.createElement("canvas");
  canvasEl.className = "pdf-canvas";

  const viewportCanvasEl = document.createElement("canvas");
  viewportCanvasEl.className = "pdf-viewport-canvas";
  viewportCanvasEl.hidden = true;

  const searchLayerEl = document.createElement("div");
  searchLayerEl.className = "pdf-search-layer";

  const textLayerEl = document.createElement("div");
  textLayerEl.className = "pdf-text-layer";

  const linkLayerEl = document.createElement("div");
  linkLayerEl.className = "pdf-link-layer";

  rootEl.append(canvasEl, viewportCanvasEl, searchLayerEl, textLayerEl, linkLayerEl);

  return {
    rootEl,
    canvasEl,
    viewportCanvasEl,
    viewportBitmapCtx: null,
    viewportContext2dFallback: false,
    searchLayerEl,
    textLayerEl,
    linkLayerEl,
    pageIndex: -1,
    drawnSurface: null,
    drawnCssWidth: 0,
    drawnCssHeight: 0,
    activePatchScaleKey: "",
    activePatchClipRect: null,
    renderedOverlayPage: -1,
    renderedOverlayBaseW: 0,
    renderedOverlayBaseH: 0,
    renderedOverlayScaleX: 0,
    renderedOverlayScaleY: 0,
    searchKey: "",
  };
}

function clearContinuousSlotSurface(slot: ContinuousPooledSlot): void {
  slot.pageIndex = -1;
  slot.drawnSurface = null;
  slot.drawnCssWidth = 0;
  slot.drawnCssHeight = 0;
  slot.activePatchScaleKey = "";
  slot.activePatchClipRect = null;
  slot.renderedOverlayPage = -1;
  slot.renderedOverlayBaseW = 0;
  slot.renderedOverlayBaseH = 0;
  slot.renderedOverlayScaleX = 0;
  slot.renderedOverlayScaleY = 0;
  slot.searchKey = "";
  slot.canvasEl.width = 0;
  slot.canvasEl.height = 0;
  slot.canvasEl.style.width = "";
  slot.canvasEl.style.height = "";
  slot.viewportCanvasEl.hidden = true;
  if (slot.viewportBitmapCtx) {
    slot.viewportBitmapCtx.transferFromImageBitmap(null);
  } else {
    slot.viewportCanvasEl.width = 0;
    slot.viewportCanvasEl.height = 0;
  }
  slot.searchLayerEl.replaceChildren();
  slot.textLayerEl.replaceChildren();
  slot.textLayerEl.style.width = "";
  slot.textLayerEl.style.height = "";
  slot.textLayerEl.style.transform = "";
  slot.linkLayerEl.replaceChildren();
  slot.linkLayerEl.style.width = "";
  slot.linkLayerEl.style.height = "";
  slot.linkLayerEl.style.transform = "";
  slot.rootEl.classList.remove(
    "is-spread-left",
    "is-spread-right",
    "is-uniform-spread-left",
    "is-uniform-spread-right",
    "has-gutter-left",
    "has-gutter-right"
  );
}

function slotHasActiveTextSelection(slot: ContinuousPooledSlot): boolean {
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || sel.rangeCount === 0) return false;
  return Boolean(
    (sel.anchorNode && slot.textLayerEl.contains(sel.anchorNode)) ||
      (sel.focusNode && slot.textLayerEl.contains(sel.focusNode))
  );
}

function disposeContinuousPool(): void {
  clearContinuousScrollingState();
  for (const slot of continuousMountedSlots.values()) {
    clearContinuousSlotSurface(slot);
    slot.rootEl.remove();
  }
  continuousMountedSlots.clear();
  while (continuousIdleSlotPool.length > 0) {
    const idle = continuousIdleSlotPool.pop()!;
    clearContinuousSlotSurface(idle);
    idle.rootEl.remove();
  }
  continuousStageEl?.replaceChildren();
  continuousPoolLayout = null;
  continuousPoolStartRow = 0;
  continuousPoolEndRow = -1;
  continuousPoolGutter = false;
  lastOverlayScrollbarState = {
    vVisible: false,
    hVisible: false,
    showBoth: false,
    vThumbSize: -1,
    vThumbOffset: "",
    hThumbSize: -1,
    hThumbOffset: "",
  };
  continuousVisibleWindow = {
    visibleStartRow: 0,
    visibleEndRow: -1,
    overscanStartRow: 0,
    overscanEndRow: -1,
  };
  continuousVisiblePages = [];
  continuousActivePages = [];
  continuousActiveRowIndex = 0;
  committedContinuousLayout = null;
}

function syncContinuousSlotSearchHighlights(slot: ContinuousPooledSlot): void {
  if (isWebGlActive() || slot.pageIndex < 0) {
    if (slot.searchKey !== "") {
      slot.searchLayerEl.replaceChildren();
      slot.searchKey = "";
    }
    return;
  }
  const entries = pdfSearchMatchesByPage.get(slot.pageIndex);
  if (!entries || entries.length === 0) {
    if (slot.searchKey !== "") {
      slot.searchLayerEl.replaceChildren();
      slot.searchKey = "";
    }
    return;
  }
  const nextKey = `${slot.pageIndex}:${activePdfSearchMatchIndex}:${entries.length}`;
  if (slot.searchKey === nextKey) return;
  slot.searchKey = nextKey;

  const frag = document.createDocumentFragment();
  for (const entry of entries) {
    const isActive = entry.matchIndex === activePdfSearchMatchIndex;
    for (const r of entry.rects) {
      const box = document.createElement("div");
      box.className = isActive ? "pdf-search-highlight is-active" : "pdf-search-highlight";
      box.style.left = `${(r.x * 100).toFixed(4)}%`;
      box.style.top = `${(r.y * 100).toFixed(4)}%`;
      box.style.width = `${(r.width * 100).toFixed(4)}%`;
      box.style.height = `${(r.height * 100).toFixed(4)}%`;
      frag.appendChild(box);
    }
  }
  slot.searchLayerEl.replaceChildren(frag);
}

function paintContinuousSlot2d(
  slot: ContinuousPooledSlot,
  slotLayout: ContinuousPageSlotLayout,
  dpr: number,
  maxFullPixels: number
): void {
  if (isWebGlActive()) return;
  const wCss = `${slotLayout.cssWidth}px`;
  const hCss = `${slotLayout.cssHeight}px`;
  if (slot.canvasEl.style.width !== wCss) slot.canvasEl.style.width = wCss;
  if (slot.canvasEl.style.height !== hCss) slot.canvasEl.style.height = hCss;

  let chosen: CachedPageRender | undefined;
  const fullPx =
    slotLayout.dims.width *
    slotLayout.cssScale *
    dpr *
    (slotLayout.dims.height * slotLayout.cssScale * dpr);
  if (fitPage || fullPx <= maxFullPixels) {
    const neededW = Math.max(1, Math.round(slotLayout.dims.width * slotLayout.cssScale * dpr));
    const neededH = Math.max(1, Math.round(slotLayout.dims.height * slotLayout.cssScale * dpr));
    chosen = findReusableCachedRender(
      slotLayout.pageIndex,
      slotLayout.scaleKey,
      fitPage,
      neededW,
      neededH
    );
  }
  chosen ??= getBestFallbackRender(slotLayout.pageIndex);

  if (chosen && chosen.surface.kind === "bitmap") {
    if (
      slot.drawnSurface !== chosen.surface ||
      slot.canvasEl.width !== chosen.surface.width ||
      slot.canvasEl.height !== chosen.surface.height
    ) {
      if (
        slot.canvasEl.width !== chosen.surface.width ||
        slot.canvasEl.height !== chosen.surface.height
      ) {
        slot.canvasEl.width = chosen.surface.width;
        slot.canvasEl.height = chosen.surface.height;
      }
      const ctx = slot.canvasEl.getContext("2d", { alpha: false });
      if (ctx) {
        ctx.drawImage(chosen.surface.bitmap, 0, 0);
        slot.drawnSurface = chosen.surface;
      }
    }
  } else if (slot.drawnSurface === null) {
    if (slot.canvasEl.width !== 1 || slot.canvasEl.height !== 1) {
      slot.canvasEl.width = 1;
      slot.canvasEl.height = 1;
    }
    const ctx = slot.canvasEl.getContext("2d", { alpha: false });
    if (ctx) {
      ctx.fillStyle = document.documentElement.dataset.theme === "dark" ? "#2e3035" : "#eff1f4";
      ctx.fillRect(0, 0, 1, 1);
    }
  }
}

function renderContinuousSlotOverlays(
  slot: ContinuousPooledSlot,
  pageIndex: number,
  cssWidth: number,
  cssHeight: number
): void {
  if (!isDocOpen() || cssWidth <= 0 || cssHeight <= 0) return;
  if (isDeferringHeavyPaint()) {
    pendingOverlaySync = true;
    return;
  }
  if (slot.renderedOverlayPage === pageIndex) {
    applyOverlayLayerScale(slot, cssWidth, cssHeight);
    return;
  }

  const metadata = pageMetadataCache.get(pageIndex);
  if (!metadata) {
    slot.renderedOverlayPage = -1;
    slot.renderedOverlayBaseW = 0;
    slot.renderedOverlayBaseH = 0;
    slot.renderedOverlayScaleX = 0;
    slot.renderedOverlayScaleY = 0;
    slot.textLayerEl.replaceChildren();
    slot.linkLayerEl.replaceChildren();
    ensurePageMetadataLoaded(openedDocId, pageIndex);
    return;
  }

  const dims = getEstimatedPageDims(pageIndex);
  const baseW = Math.max(1, Math.round(dims.width * OVERLAY_BASE_MULTIPLIER));
  const baseH = Math.max(1, Math.round(dims.height * OVERLAY_BASE_MULTIPLIER));

  slot.renderedOverlayPage = pageIndex;
  slot.renderedOverlayBaseW = baseW;
  slot.renderedOverlayBaseH = baseH;
  slot.renderedOverlayScaleX = 0;
  slot.renderedOverlayScaleY = 0;

  buildInteractiveLayerDom(slot.textLayerEl, slot.linkLayerEl, baseW, baseH, metadata);
  applyOverlayLayerScale(slot, cssWidth, cssHeight);
}

function syncContinuousSlotPool(
  layout: ContinuousDocumentLayout,
  win: ContinuousVisibleWindow,
  dpr: number,
  deferOverlays: boolean
): void {
  if (!continuousStageEl) return;
  const startRow = isWebGlActive() ? win.visibleStartRow : win.overscanStartRow;
  const endRow = isWebGlActive() ? win.visibleEndRow : win.overscanEndRow;
  const gutterOn = getBookGutterEnabled();
  if (
    isWebGlActive() &&
    deferOverlays &&
    continuousPoolLayout === layout &&
    continuousPoolStartRow === startRow &&
    continuousPoolEndRow === endRow &&
    continuousPoolGutter === gutterOn
  ) {
    return;
  }
  const desired = new Map<
    number,
    { row: ContinuousRowLayout; slotLayout: ContinuousPageSlotLayout }
  >();

  if (endRow >= startRow) {
    for (let rIdx = startRow; rIdx <= endRow; rIdx += 1) {
      const row = layout.rows[rIdx];
      if (!row) continue;
      for (const slotLayout of row.slots) {
        desired.set(slotLayout.pageIndex, { row, slotLayout });
      }
    }
  }

  for (const [pageIdx, mounted] of Array.from(continuousMountedSlots.entries())) {
    if (desired.has(pageIdx)) continue;
    if (slotHasActiveTextSelection(mounted)) continue;
    continuousMountedSlots.delete(pageIdx);
    clearContinuousSlotSurface(mounted);
    mounted.rootEl.hidden = true;
    if (continuousIdleSlotPool.length < PDF_CONTINUOUS_MAX_IDLE_POOL_SLOTS) {
      continuousIdleSlotPool.push(mounted);
    } else {
      mounted.rootEl.remove();
    }
  }

  for (const [pageIdx, { row, slotLayout }] of desired.entries()) {
    let slot = continuousMountedSlots.get(pageIdx);
    if (!slot) {
      slot = continuousIdleSlotPool.pop() ?? createContinuousPooledSlot();
      if (slot.rootEl.parentElement !== continuousStageEl) {
        continuousStageEl.appendChild(slot.rootEl);
      }
      slot.pageIndex = pageIdx;
      continuousMountedSlots.set(pageIdx, slot);
    }

    if (slot.rootEl.hidden) slot.rootEl.hidden = false;
    const xCss = `${slotLayout.x}px`;
    const yCss = `${slotLayout.y}px`;
    if (slot.rootEl.style.left !== xCss) slot.rootEl.style.left = xCss;
    if (slot.rootEl.style.top !== yCss) slot.rootEl.style.top = yCss;
    const wCss = `${slotLayout.cssWidth}px`;
    const hCss = `${slotLayout.cssHeight}px`;
    if (slot.rootEl.style.width !== wCss) slot.rootEl.style.width = wCss;
    if (slot.rootEl.style.height !== hCss) slot.rootEl.style.height = hCss;
    slot.drawnCssWidth = slotLayout.cssWidth;
    slot.drawnCssHeight = slotLayout.cssHeight;

    slot.rootEl.classList.toggle("is-spread-left", row.isSpread && slotLayout.slotIndex === 0);
    slot.rootEl.classList.toggle("is-spread-right", row.isSpread && slotLayout.slotIndex === 1);
    slot.rootEl.classList.toggle(
      "is-uniform-spread-left",
      row.isUniformSpread && slotLayout.slotIndex === 0
    );
    slot.rootEl.classList.toggle(
      "is-uniform-spread-right",
      row.isUniformSpread && slotLayout.slotIndex === 1
    );
    slot.rootEl.classList.toggle(
      "has-gutter-left",
      row.isSpread && gutterOn && slotLayout.slotIndex === 0
    );
    slot.rootEl.classList.toggle(
      "has-gutter-right",
      row.isSpread && gutterOn && slotLayout.slotIndex === 1
    );

    if (!isWebGlActive()) {
      paintContinuousSlot2d(slot, slotLayout, dpr, getContinuousMaxFullPagePixels(row.isSpread));
      syncContinuousSlotSearchHighlights(slot);
    }

    if (!deferOverlays) {
      renderContinuousSlotOverlays(
        slot,
        pageIdx,
        slotLayout.cssWidth,
        slotLayout.cssHeight
      );
    } else if (slot.renderedOverlayPage === pageIdx) {
      applyOverlayLayerScale(slot, slotLayout.cssWidth, slotLayout.cssHeight);
    } else {
      if (slot.textLayerEl.childElementCount > 0) {
        slot.textLayerEl.replaceChildren();
      }
      if (slot.linkLayerEl.childElementCount > 0) {
        slot.linkLayerEl.replaceChildren();
      }
      slot.renderedOverlayPage = -1;
    }
  }

  continuousPoolLayout = layout;
  continuousPoolStartRow = startRow;
  continuousPoolEndRow = endRow;
  continuousPoolGutter = gutterOn;
}

function updateContinuousVisibleState(options?: { deferOverlays?: boolean }): ContinuousVisibleWindow {
  const dpr = window.devicePixelRatio || 1;
  const layout = getOrBuildContinuousLayout(dpr);
  if (cachedViewportMetrics.cssWidth <= 0) {
    refreshCachedViewportMetrics();
  }
  const clientHeight =
    cachedViewportMetrics.clientHeight || viewportEl?.clientHeight || window.innerHeight;
  const scrollLeft = viewportEl?.scrollLeft ?? 0;
  const scrollTop = viewportEl?.scrollTop ?? 0;
  const scrollHeight = cachedViewportMetrics.scrollHeight || layout.stageHeight + VIEWPORT_PADDING;
  const maxScrollTop = Math.max(0, scrollHeight - clientHeight);

  const origin = computeGlStageOrigin({
    clientWidth: cachedViewportMetrics.clientWidth || viewportEl?.clientWidth || window.innerWidth,
    clientHeight,
    scrollLeft,
    scrollTop,
    stageWidth: layout.stageWidth,
    stageHeight: layout.stageHeight,
    viewportPadding: VIEWPORT_PADDING,
    fitsEntirely: cachedViewportMetrics.fitsEntirely,
    hasHScroll: cachedViewportMetrics.hasHScroll,
    hasVScroll: cachedViewportMetrics.hasVScroll,
  });

  const win = findVisibleContinuousRows(
    layout,
    origin.y,
    clientHeight,
    PDF_CONTINUOUS_OVERSCAN_ROWS
  );
  continuousVisibleWindow = win;

  const prevVisiblePages = continuousVisiblePages;
  const visiblePages: number[] = [];
  if (win.visibleEndRow >= win.visibleStartRow) {
    for (let rIdx = win.visibleStartRow; rIdx <= win.visibleEndRow; rIdx += 1) {
      const row = layout.rows[rIdx];
      if (row) {
        for (const p of row.pages) visiblePages.push(p);
      }
    }
  }
  const visiblePagesChanged =
    visiblePages.length !== prevVisiblePages.length ||
    visiblePages.some((p, i) => p !== prevVisiblePages[i]);
  continuousVisiblePages = visiblePages;

  const nextActiveRow = findActiveContinuousRow(
    layout,
    origin.y,
    clientHeight,
    scrollTop,
    maxScrollTop
  );
  if (nextActiveRow >= 0 && layout.rows[nextActiveRow]) {
    continuousActiveRowIndex = nextActiveRow;
    const activeRow = layout.rows[nextActiveRow];
    const nextPages = [...activeRow.pages];
    const nextPrimary = nextPages[0] ?? 0;
    const pagesChanged =
      nextPages.length !== continuousActivePages.length ||
      nextPages.some((p, i) => p !== continuousActivePages[i]) ||
      nextPrimary !== currentPageIndex;
    continuousActivePages = nextPages;
    currentPageIndex = nextPrimary;
    if (pagesChanged) {
      attemptedZoomPrewarmTokens.clear();
      scheduleContinuousPositionSave();
    }
  }

  if (!fitPage) {
    pruneContinuousPatches(new Set(visiblePages));
  } else if (continuousPatches.size > 0) {
    clearAllContinuousPatches();
  }

  if (visiblePagesChanged && zoomRenderCache.size > 0) {
    trimZoomCacheToBudget();
  }

  syncContinuousSlotPool(layout, win, dpr, options?.deferOverlays ?? false);
  return win;
}

function scheduleContinuousScrollRender(
  delayMs = computeContinuousScrollRenderDelayMs(fitPage)
): void {
  if (continuousScrollRenderTimer !== null) {
    window.clearTimeout(continuousScrollRenderTimer);
    continuousScrollRenderTimer = null;
  }
  if (!isDocOpen() || !isContinuousMode()) return;
  continuousScrollRenderTimer = window.setTimeout(() => {
    continuousScrollRenderTimer = null;
    if (!isDocOpen() || !isContinuousMode() || zoomCamera !== null) return;
    if (
      overlayScrollbarDrag !== null ||
      (!fitPage &&
        (smoothScrollRafId !== null ||
          activePanKeys.size > 0 ||
          Boolean(panDrag?.moved) ||
          gesturePanning ||
          continuousScrollActive))
    ) {
      scheduleContinuousScrollRender(
        fitPage ? PDF_CONTINUOUS_FIT_SCROLL_RENDER_DELAY_MS : 100
      );
      return;
    }
    void renderContinuousVisibleForeground({ deferOverlays: false, reason: "page" });
  }, delayMs);
}

function handleContinuousViewportChanged(options?: {
  immediateRender?: boolean;
  deferOverlays?: boolean;
}): void {
  if (!isDocOpen() || !isContinuousMode() || !viewportEl) return;
  const nextLeft = viewportEl.scrollLeft;
  const nextTop = viewportEl.scrollTop;
  if (Math.abs(nextTop - continuousLastScrollTop) > 0.5) {
    continuousScrollDirection = nextTop >= continuousLastScrollTop ? 1 : -1;
    continuousLastScrollTop = nextTop;
    clearTextHoverTimer();
    setTextHoverReady(false);
  }
  if (!options?.immediateRender) {
    markContinuousScrollingActive();
  }

  const prevPrimary = currentPageIndex;
  const prevLen = continuousActivePages.length;
  updateContinuousVisibleState({ deferOverlays: options?.deferOverlays ?? !options?.immediateRender });
  syncContinuousOverlayScrollbars();

  if (currentPageIndex !== prevPrimary || continuousActivePages.length !== prevLen) {
    updateControls();
  }
  if (
    isWebGlActive() &&
    shouldDrawContinuousWebGlOnScroll({
      immediateRender: Boolean(options?.immediateRender),
      glRenderDirty,
      scrollLeft: nextLeft,
      scrollTop: nextTop,
      lastRenderedLeft: lastGlRenderedScrollLeft,
      lastRenderedTop: lastGlRenderedScrollTop,
    })
  ) {
    cancelScheduledPdfWebGlRender();
    renderPdfWebGlScene({ scrollLeft: nextLeft, scrollTop: nextTop });
  }
  if (options?.deferOverlays !== false) {
    scheduleInteractiveOverlaySync(openedDocId);
  }
  if (options?.immediateRender) {
    if (continuousScrollRenderTimer !== null) {
      window.clearTimeout(continuousScrollRenderTimer);
      continuousScrollRenderTimer = null;
    }
    void renderContinuousVisibleForeground({ deferOverlays: false, reason: "page" });
  } else {
    scheduleContinuousScrollRender(computeContinuousScrollRenderDelayMs(fitPage));
  }
  scheduleScrollSharpen();
}

async function stepContinuousRow(delta: 1 | -1): Promise<boolean> {
  if (!isDocOpen() || !isContinuousMode() || !viewportEl) return false;
  const layout = getOrBuildContinuousLayout();
  if (layout.rows.length <= 1) return false;
  const nextRow = clamp(continuousActiveRowIndex + delta, 0, layout.rows.length - 1);
  if (nextRow === continuousActiveRowIndex) return false;
  const targetPage = layout.rows[nextRow]?.pages[0];
  if (targetPage === undefined) return false;
  return goToPdfPage(targetPage);
}

function switchPdfScrollMode(): void {
  cancelPdfTurnAnimation("cancel");
  cancelOverlayScrollbarDrag();
  if (!isDocOpen()) {
    syncContinuousOverlayScrollbars();
    updateControls();
    return;
  }
  const continuous = isContinuousMode();
  pdfTurnQueue.reset();
  pendingTurnTimings.length = 0;
  clearPendingTimers();
  clearContinuousTimers();
  clearAllViewportPatches();
  clearAllContinuousPatches();
  inFlightFgSpread = null;
  continuousFgBatchPromise = null;
  continuousFgBatchMatchKey = "";
  cachedSpreadLayout = null;
  cachedContinuousLayout = null;
  committedContinuousLayout = null;

  viewportEl?.classList.toggle("is-continuous-mode", continuous);
  if (pageStageEl) {
    pageStageEl.hidden = continuous;
    pageStageEl.style.transform = "";
  }
  if (continuousStageEl) {
    continuousStageEl.hidden = !continuous;
    continuousStageEl.style.transform = "";
  }

  if (continuous) {
    clearAndHideRightSlot();
    clearSlotPendingPaints(slots[0]);
    clearSlotViewportPatch(slots[0]);
    clearSlotInteractiveOverlays(slots[0]);
    slots[0].drawnSurface = null;
    slots[0].drawnPageIndex = -1;

    const layout = getOrBuildContinuousLayout();
    currentCssScale = fitPage ? layout.effectiveFitScale : manualZoom;
    applyContinuousStageGeometry(layout, { skipWebGlRender: true });
    if (viewportEl) {
      const targetTop = computeContinuousScrollTopForPage(
        layout,
        currentPageIndex,
        viewportEl.clientHeight,
        VIEWPORT_PADDING
      );
      continuousSuppressScrollSyncUntil = performance.now() + 48;
      viewportEl.scrollTop = targetTop;
      viewportEl.scrollLeft = 0;
      continuousLastScrollTop = viewportEl.scrollTop;
      pdfScrollTracker.syncFromViewport();
    }
    handleContinuousViewportChanged({ immediateRender: true, deferOverlays: false });
    updateControls();
    return;
  }

  disposeContinuousPool();
  currentPageIndex = normalizeSpreadAnchorInLayout(currentPageIndex, pdfSpreadLayout);
  if (viewportEl) {
    viewportEl.scrollTop = 0;
    viewportEl.scrollLeft = 0;
    pdfScrollTracker.syncFromViewport();
  }
  syncContinuousOverlayScrollbars();
  void showOrRenderCurrentPage();
}
// so single-page and two-page spreads never collide on disk or in RAM.
function makeFitScaleKey(
  mode: PdfFitLayoutMode,
  bounds: { width: number; height: number },
  dpr: number
): string {
  return `fit:${mode}:${Math.round(bounds.width)}x${Math.round(bounds.height)}@${dpr.toFixed(2)}`;
}

function getFitParamsForPage(
  pageIndex: number,
  dpr = window.devicePixelRatio || 1
): {
  layoutMode: PdfFitLayoutMode;
  bounds: { width: number; height: number };
  fitKey: string;
} {
  const paired = isPairedPageInLayout(pageIndex, pdfSpreadLayout);
  const layoutMode: PdfFitLayoutMode = paired ? "spread" : "single";
  const bounds = paired ? getSpreadSlotBounds() : getAvailableBounds();
  return {
    layoutMode,
    bounds,
    fitKey: makeFitScaleKey(layoutMode, bounds, dpr),
  };
}

function computeDisplayCssSize(
  pageDims: PageDimensions,
  cssScale: number,
  isFit: boolean,
  bounds?: { width: number; height: number }
): { cssWidth: number; cssHeight: number } {
  if (isFit) {
    const b = bounds ?? getAvailableBounds();
    return {
      cssWidth: Math.max(1, Math.min(b.width, Math.floor(pageDims.width * cssScale))),
      cssHeight: Math.max(1, Math.min(b.height, Math.floor(pageDims.height * cssScale))),
    };
  }
  return {
    cssWidth: Math.max(1, Math.round(pageDims.width * cssScale)),
    cssHeight: Math.max(1, Math.round(pageDims.height * cssScale)),
  };
}

function computeSpreadLayoutForAnchor(
  anchorIndex = currentPageIndex,
  dpr = window.devicePixelRatio || 1
): ActiveSpreadLayout {
  const activePages = getSpreadPagesInLayout(anchorIndex, pdfSpreadLayout);
  const isSpread = activePages.length === 2;
  const slotLayouts: SpreadSlotLayout[] = [];

  for (let i = 0; i < activePages.length; i += 1) {
    const slotIndex = i as 0 | 1;
    const pageIndex = activePages[i];
    const dims = getEstimatedPageDims(pageIndex);
    const fitParams = getFitParamsForPage(pageIndex, dpr);
    const fitScale = getFitPageScaleForBounds(dims, fitParams.bounds);
    const cssScale = fitPage ? fitScale : clamp(manualZoom, MIN_MANUAL_ZOOM, MAX_MANUAL_ZOOM);
    const { cssWidth, cssHeight } = computeDisplayCssSize(
      dims,
      cssScale,
      fitPage,
      fitParams.bounds
    );
    const scaleKey = fitPage ? fitParams.fitKey : makeScaleKey(cssScale, dpr);
    slotLayouts.push({
      slotIndex,
      pageIndex,
      dims,
      layoutMode: fitParams.layoutMode,
      fitBounds: fitParams.bounds,
      fitKey: fitParams.fitKey,
      fitScale,
      cssScale,
      cssWidth,
      cssHeight,
      scaleKey,
      offsetX: 0,
      offsetY: 0,
    });
  }

  let stageWidth = 0;
  let stageHeight = 0;
  if (slotLayouts.length === 1) {
    stageWidth = slotLayouts[0].cssWidth;
    stageHeight = slotLayouts[0].cssHeight;
  } else if (slotLayouts.length === 2) {
    stageWidth = slotLayouts[0].cssWidth + PDF_SPREAD_GAP_PX + slotLayouts[1].cssWidth;
    stageHeight = Math.max(slotLayouts[0].cssHeight, slotLayouts[1].cssHeight);
    slotLayouts[0].offsetX = 0;
    slotLayouts[0].offsetY = Math.round((stageHeight - slotLayouts[0].cssHeight) / 2);
    slotLayouts[1].offsetX = slotLayouts[0].cssWidth + PDF_SPREAD_GAP_PX;
    slotLayouts[1].offsetY = Math.round((stageHeight - slotLayouts[1].cssHeight) / 2);
  }

  const effectiveFitScale =
    slotLayouts.length > 0 ? Math.min(...slotLayouts.map((s) => s.fitScale)) : 1.0;

  return {
    slots: slotLayouts,
    isSpread,
    stageWidth,
    stageHeight,
    effectiveFitScale,
  };
}

function computeActiveSpreadLayout(dpr = window.devicePixelRatio || 1): ActiveSpreadLayout {
  return computeSpreadLayoutForAnchor(currentPageIndex, dpr);
}

function isZoomedInBeyondFit(): boolean {
  if (!viewportEl) return false;
  if (isContinuousMode()) {
    if (fitPage) return false;
    const layout = getOrBuildContinuousLayout();
    const vpOuterW = viewportEl.offsetWidth || viewportEl.clientWidth;
    const vpOuterH = viewportEl.offsetHeight || viewportEl.clientHeight;
    const axes = computeViewportFitAxes(
      vpOuterW,
      vpOuterH,
      layout.stageWidth,
      layout.stageHeight,
      getScrollbarThickness(),
      false
    );
    return !axes.fitsEntirely;
  }
  if (fitPage) return false;
  const layout = computeActiveSpreadLayout();
  const vpOuterW = viewportEl.offsetWidth || viewportEl.clientWidth;
  const vpOuterH = viewportEl.offsetHeight || viewportEl.clientHeight;
  const axes = computeViewportFitAxes(
    vpOuterW,
    vpOuterH,
    layout.stageWidth,
    layout.stageHeight,
    getScrollbarThickness(),
    false
  );
  return !axes.fitsEntirely;
}

function canContinuousViewportScroll(): boolean {
  if (!viewportEl || !isContinuousMode()) return false;
  return (
    viewportEl.scrollWidth > viewportEl.clientWidth + 1 ||
    viewportEl.scrollHeight > viewportEl.clientHeight + 1
  );
}

function makeZoomCacheKey(pageIndex: number, scaleKey: string): string {
  return `${pageIndex}:${scaleKey}`;
}

function isForegroundWorkActive(): boolean {
  return (
    fgInFlightCount > 0 ||
    continuousScrollRenderTimer !== null ||
    pendingZoomRenderReason !== null ||
    zoomRenderTimer !== null ||
    resizeRenderTimer !== null ||
    scrollSharpenTimer !== null
  );
}

function isBackgroundWorkActive(): boolean {
  return (
    bgInFlightPages.size > 0 ||
    bgPrerenderTimer !== null ||
    rustWarmInFlightPages.size > 0 ||
    rustWarmTimer !== null ||
    bgZoomPrewarmInFlight.size > 0 ||
    metadataInFlight.size > 0
  );
}

const statusIndicator = createStatusMemoryController({
  indicatorEl: loadingIndicatorEl,
  textEl: loadingTextEl,
  defaultLoadingText: "Loading page…",
  defaultErrorText: "Load failed — click Reload",
  defaultSettleDelayMs: 150,
  canShowMemory: () => isDocOpen() && !isForegroundWorkActive(),
  isMemoryReadoutEnabled: () => getShowPdfPerfReadout(),
  isCachingActive: isBackgroundWorkActive,
  getExtraSuffix: () => (getShowPdfPerfReadout() ? lastGlPerfSummary : null),
});

function formatForegroundStatus(
  reason: RenderReason,
  pages: number[],
  cssScale: number,
  tierScale: number,
  isFit: boolean,
  isViewportPatch: boolean
): string {
  const pageLabel =
    pages.length > 1 ? `pages ${pages[0] + 1}–${pages[pages.length - 1] + 1}` : `page ${(pages[0] ?? 0) + 1}`;
  switch (reason) {
    case "reload":
      return `Reloading ${pageLabel}…`;
    case "fit":
      return "Fitting page…";
    case "resize":
      return "Resizing page…";
    case "pan":
      return `Rendering zoom area (${Math.round(cssScale * 100)}%)…`;
    case "zoom":
      if (isFit) return "Fitting page…";
      if (isViewportPatch) return `Rendering view (${Math.round(cssScale * 100)}%)…`;
      return `Rendering ${Math.round(tierScale * 100)}% zoom…`;
    case "page":
    default:
      return `Loading ${pageLabel}…`;
  }
}

function getSlotViewportBitmapRenderer(slot: PdfSlotState): ImageBitmapRenderingContext | null {
  if (!slot.viewportCanvasEl || slot.viewportContext2dFallback) {
    return null;
  }
  if (slot.viewportBitmapCtx) {
    return slot.viewportBitmapCtx;
  }
  const ctx = slot.viewportCanvasEl.getContext("bitmaprenderer");
  if (ctx) {
    slot.viewportBitmapCtx = ctx;
    return ctx;
  }
  slot.viewportContext2dFallback = true;
  return null;
}

function clearSlotViewportPatch(slot: PdfSlotState): void {
  slot.activePatchPageIndex = -1;
  slot.activePatchScaleKey = "";
  slot.activePatchClipRect = null;
  slot.pendingPatchClear = false;
  if (slot.pendingPatchPaint) {
    closeSurfacePacket(slot.pendingPatchPaint.packet);
    slot.pendingPatchPaint = null;
  }
  if (slot.activeGlPatch) {
    pdfWebGl?.deleteTexture(slot.activeGlPatch.texture);
    slot.activeGlPatch = null;
  }
  if (!slot.viewportCanvasEl) return;
  slot.viewportCanvasEl.hidden = true;
  if (slot.viewportBitmapCtx) {
    slot.viewportBitmapCtx.transferFromImageBitmap(null);
  } else {
    slot.viewportCanvasEl.width = 0;
    slot.viewportCanvasEl.height = 0;
  }
}

function clearAllViewportPatches(): void {
  for (const slot of slots) {
    clearSlotViewportPatch(slot);
  }
}

function requestClearSlotViewportPatch(slot: PdfSlotState): void {
  if (isDeferringHeavyPaint()) {
    slot.pendingPatchClear = true;
    if (slot.pendingPatchPaint) {
      closeSurfacePacket(slot.pendingPatchPaint.packet);
      slot.pendingPatchPaint = null;
    }
    return;
  }
  clearSlotViewportPatch(slot);
}

function clearSlotInteractiveOverlays(slot: PdfSlotState): void {
  slot.renderedOverlayPage = -1;
  slot.renderedOverlayBaseW = 0;
  slot.renderedOverlayBaseH = 0;
  slot.renderedOverlayScaleX = 0;
  slot.renderedOverlayScaleY = 0;
  if (slot.textLayerEl) {
    slot.textLayerEl.replaceChildren();
    slot.textLayerEl.style.width = "";
    slot.textLayerEl.style.height = "";
    slot.textLayerEl.style.transform = "";
  }
  if (slot.linkLayerEl) {
    slot.linkLayerEl.replaceChildren();
    slot.linkLayerEl.style.width = "";
    slot.linkLayerEl.style.height = "";
    slot.linkLayerEl.style.transform = "";
  }
}

function clearInteractiveOverlays(): void {
  for (const slot of slots) {
    clearSlotInteractiveOverlays(slot);
  }
  viewportEl?.classList.remove("has-text-selection");
}

function clearRenderCache(): void {
  clearPendingCanvasPaints();
  clearAllViewportPatches();
  clearInteractiveOverlays();
  clearAllContinuousPatches();
  disposeContinuousPool();

  for (const entry of baseFitCache.values()) {
    releaseSurface(entry.surface);
  }
  baseFitCache.clear();
  fitCacheBytes = 0;

  for (const entry of zoomRenderCache.values()) {
    releaseSurface(entry.surface);
  }
  zoomRenderCache.clear();
  zoomCacheBytes = 0;
  for (const slot of slots) {
    slot.drawnSurface = null;
    slot.drawnPageIndex = -1;
  }

  latestZoomByPage.clear();
  pageDimsCache.clear();
  pageMetadataCache.clear();
  metadataInFlight.clear();
}

function getProtectedPages(extraPageIndex?: number): Set<number> {
  if (isContinuousMode()) {
    const protect = new Set<number>(
      continuousVisiblePages.length > 0 ? continuousVisiblePages : getActiveSpreadPages()
    );
    if (extraPageIndex !== undefined) {
      protect.add(extraPageIndex);
    }
    return protect;
  }
  const protect = new Set<number>(getActiveSpreadPages());
  for (const slot of slots) {
    if (slot.drawnPageIndex >= 0) {
      protect.add(slot.drawnPageIndex);
    }
  }
  for (const pageIdx of pinnedTurnPages) {
    protect.add(pageIdx);
  }
  if (extraPageIndex !== undefined) {
    protect.add(extraPageIndex);
  }
  return protect;
}

function evictFarthestFitRender(protectPages: Set<number>): boolean {
  if (baseFitCache.size === 0) return false;

  const dir = isContinuousMode() ? continuousScrollDirection : lastTurnDirection;
  const farthestKey = selectPdfFitEvictionVictim(
    baseFitCache.keys(),
    protectPages,
    currentPageIndex,
    dir
  );
  if (farthestKey === undefined) return false;

  const evicted = baseFitCache.get(farthestKey);
  baseFitCache.delete(farthestKey);
  if (evicted) {
    fitCacheBytes = Math.max(0, fitCacheBytes - evicted.byteSize);
    releaseSurface(evicted.surface);
  }
  return true;
}

function evictOldestZoomRender(protectPages?: Set<number>, allowProtected = true): boolean {
  if (zoomRenderCache.size === 0) return false;

  let targetKey: string | undefined;
  if (isContinuousMode()) {
    targetKey = selectContinuousZoomEvictionKey({
      entries: Array.from(zoomRenderCache.entries(), ([key, entry]) => ({
        key,
        pageIndex: entry.pageIndex,
      })),
      protectedPages: protectPages ?? new Set<number>(),
      currentPageIndex,
      scrollDirection: continuousScrollDirection,
    });
  } else {
    for (const [key, entry] of zoomRenderCache.entries()) {
      if (!protectPages || !protectPages.has(entry.pageIndex)) {
        targetKey = key;
        break;
      }
    }
  }

  if (targetKey === undefined && allowProtected) {
    targetKey = zoomRenderCache.keys().next().value;
  }
  if (targetKey === undefined) return false;

  const oldest = zoomRenderCache.get(targetKey);
  zoomRenderCache.delete(targetKey);
  if (oldest) {
    zoomCacheBytes = Math.max(0, zoomCacheBytes - oldest.byteSize);
    if (latestZoomByPage.get(oldest.pageIndex) === oldest) {
      latestZoomByPage.delete(oldest.pageIndex);
      for (const candidate of zoomRenderCache.values()) {
        if (candidate.pageIndex === oldest.pageIndex) {
          latestZoomByPage.set(oldest.pageIndex, candidate);
        }
      }
    }
    releaseSurface(oldest.surface);
  }
  return true;
}

function evictSupersededZoomRender(protectPages: Set<number>, keepScaleKey: string): boolean {
  for (const [key, entry] of zoomRenderCache.entries()) {
    if (protectPages.has(entry.pageIndex) && entry.scaleKey !== keepScaleKey) {
      zoomRenderCache.delete(key);
      zoomCacheBytes = Math.max(0, zoomCacheBytes - entry.byteSize);
      if (latestZoomByPage.get(entry.pageIndex) === entry) {
        latestZoomByPage.delete(entry.pageIndex);
        for (const candidate of zoomRenderCache.values()) {
          if (candidate.pageIndex === entry.pageIndex) {
            latestZoomByPage.set(entry.pageIndex, candidate);
          }
        }
      }
      releaseSurface(entry.surface);
      return true;
    }
  }
  return false;
}

function storeBaseFitRender(entry: CachedPageRender): void {
  const existing = baseFitCache.get(entry.pageIndex);
  if (existing) {
    fitCacheBytes = Math.max(0, fitCacheBytes - existing.byteSize);
    if (existing !== entry) {
      releaseSurface(existing.surface);
    }
    baseFitCache.delete(entry.pageIndex);
  }

  const protect = getProtectedPages(entry.pageIndex);
  const isProtectedEntry = protect.has(entry.pageIndex);
  while (
    baseFitCache.size > 0 &&
    (baseFitCache.size >= maxFitCachedPages || fitCacheBytes + entry.byteSize > maxFitCacheBytes)
  ) {
    if (!evictFarthestFitRender(protect)) break;
  }

  const activeProtected = new Set<number>(getActiveDisplayPages());
  const patchBytes = getContinuousPatchBytes();
  while (fitCacheBytes + zoomCacheBytes + patchBytes + entry.byteSize > maxTotalWebviewCacheBytes) {
    const evicted = fitPage
      ? evictOldestZoomRender(activeProtected, false) ||
        evictFarthestFitRender(protect) ||
        evictOldestZoomRender(activeProtected, true)
      : evictOldestZoomRender(protect, false) ||
        evictFarthestFitRender(protect);
    if (!evicted) {
      if (!fitPage && !isProtectedEntry) {
        releaseSurface(entry.surface);
        return;
      }
      break;
    }
  }

  baseFitCache.set(entry.pageIndex, entry);
  fitCacheBytes += entry.byteSize;
}

function storeZoomRender(entry: CachedPageRender): void {
  if (entry.autoPrewarmed) {
    const activeSet = new Set<number>(getActiveSpreadPages());
    for (const [oldKey, existingPrewarm] of Array.from(zoomRenderCache.entries())) {
      if (existingPrewarm.autoPrewarmed && !activeSet.has(existingPrewarm.pageIndex)) {
        zoomCacheBytes = Math.max(0, zoomCacheBytes - existingPrewarm.byteSize);
        zoomRenderCache.delete(oldKey);
        if (latestZoomByPage.get(existingPrewarm.pageIndex) === existingPrewarm) {
          latestZoomByPage.delete(existingPrewarm.pageIndex);
          for (const candidate of zoomRenderCache.values()) {
            if (candidate.pageIndex === existingPrewarm.pageIndex) {
              latestZoomByPage.set(existingPrewarm.pageIndex, candidate);
            }
          }
        }
        releaseSurface(existingPrewarm.surface);
      }
    }
  }

  const key = makeZoomCacheKey(entry.pageIndex, entry.scaleKey);
  const existing = zoomRenderCache.get(key);
  if (existing) {
    zoomCacheBytes = Math.max(0, zoomCacheBytes - existing.byteSize);
    if (existing !== entry) {
      releaseSurface(existing.surface);
    }
    zoomRenderCache.delete(key);
  }

  const protect = getProtectedPages(entry.pageIndex);
  const isProtectedEntry = protect.has(entry.pageIndex);
  const patchBytes = getContinuousPatchBytes();
  const effectiveMaxZoomRenders = isContinuousMode()
    ? Math.max(maxZoomCachedRenders, continuousVisiblePages.length)
    : maxZoomCachedRenders;
  while (
    zoomRenderCache.size > 0 &&
    (zoomRenderCache.size >= effectiveMaxZoomRenders ||
      zoomCacheBytes + patchBytes + entry.byteSize > maxZoomCacheBytes)
  ) {
    // Never evict currently visible protected zoomed pages at the active scaleKey.
    const evicted =
      evictOldestZoomRender(protect, false) ||
      evictSupersededZoomRender(protect, entry.scaleKey);
    if (!evicted) {
      if (!isProtectedEntry) {
        releaseSurface(entry.surface);
        return;
      }
      break;
    }
  }

  let fitProtect: Set<number> | null = null;
  while (fitCacheBytes + zoomCacheBytes + patchBytes + entry.byteSize > maxTotalWebviewCacheBytes) {
    let evicted =
      evictOldestZoomRender(protect, false) || evictSupersededZoomRender(protect, entry.scaleKey);
    if (!evicted) {
      if (!fitProtect) {
        fitProtect = new Set<number>(protect);
        if (zoomCacheBytes + patchBytes + entry.byteSize > maxZoomCacheBytes) {
          for (let off = -2; off <= 4; off += 1) {
            const p = currentPageIndex + off;
            if (p >= 0 && p < pageCount) {
              fitProtect.add(p);
            }
          }
        }
      }
      evicted = evictFarthestFitRender(fitProtect);
    }
    if (!evicted) {
      if (!isProtectedEntry) {
        releaseSurface(entry.surface);
        return;
      }
      break;
    }
  }

  zoomRenderCache.set(key, entry);
  zoomCacheBytes += entry.byteSize;
  latestZoomByPage.set(entry.pageIndex, entry);
}

function trimZoomCacheToBudget(): void {
  if (zoomRenderCache.size === 0) return;
  const protect = getProtectedPages();
  const patchBytes = getContinuousPatchBytes();
  const effectiveMaxZoomRenders = isContinuousMode()
    ? Math.max(maxZoomCachedRenders, continuousVisiblePages.length)
    : maxZoomCachedRenders;
  while (
    zoomRenderCache.size > 0 &&
    (zoomRenderCache.size > effectiveMaxZoomRenders ||
      zoomCacheBytes + patchBytes > maxZoomCacheBytes ||
      fitCacheBytes + zoomCacheBytes + patchBytes > maxTotalWebviewCacheBytes)
  ) {
    if (!evictOldestZoomRender(protect, false)) {
      break;
    }
  }
}

function getExactCachedRender(
  pageIndex: number,
  scaleKey: string,
  isFit: boolean,
  touchLru = true
): CachedPageRender | undefined {
  if (isFit) {
    const entry = baseFitCache.get(pageIndex);
    if (entry && entry.scaleKey === scaleKey) {
      if (touchLru) {
        baseFitCache.delete(pageIndex);
        baseFitCache.set(pageIndex, entry);
      }
      return entry;
    }
    return undefined;
  }

  const key = makeZoomCacheKey(pageIndex, scaleKey);
  const zoomEntry = zoomRenderCache.get(key);
  if (zoomEntry) {
    zoomEntry.autoPrewarmed = false;
    if (touchLru) {
      zoomRenderCache.delete(key);
      zoomRenderCache.set(key, zoomEntry);
    }
    latestZoomByPage.set(pageIndex, zoomEntry);
    return zoomEntry;
  }
  return undefined;
}

function findReusableCachedRender(
  pageIndex: number,
  scaleKey: string,
  isFit: boolean,
  neededDeviceW: number,
  neededDeviceH: number,
  touchLru = true
): CachedPageRender | undefined {
  const exact = getExactCachedRender(pageIndex, scaleKey, isFit, touchLru);
  if (exact) return exact;

  // Reuse an already-cached sharper surface when zooming out or switching Single -> Two-Page
  // so long as it has enough device pixels and stays crisp within the downscale limit.
  let best: CachedPageRender | undefined;
  let bestPixels = Infinity;

  const consider = (entry: CachedPageRender | undefined): void => {
    if (!entry) return;
    const w = entry.surface.width;
    const h = entry.surface.height;
    if (w + 1 < neededDeviceW || h + 1 < neededDeviceH) return;
    if (
      w > neededDeviceW * MAX_DOWNSCALE_REUSE_RATIO ||
      h > neededDeviceH * MAX_DOWNSCALE_REUSE_RATIO
    ) {
      return;
    }
    const pixels = w * h;
    if (pixels < bestPixels) {
      best = entry;
      bestPixels = pixels;
    }
  };

  consider(baseFitCache.get(pageIndex));
  for (const entry of zoomRenderCache.values()) {
    if (entry.pageIndex === pageIndex) {
      consider(entry);
    }
  }

  if (best && !isFit && touchLru) {
    best.autoPrewarmed = false;
    const key = makeZoomCacheKey(best.pageIndex, best.scaleKey);
    if (zoomRenderCache.has(key)) {
      zoomRenderCache.delete(key);
      zoomRenderCache.set(key, best);
    }
  }
  return best;
}

function hasReusableFitCached(pageIndex: number, dpr: number): boolean {
  const entry = baseFitCache.get(pageIndex);
  if (!entry) return false;
  const { bounds, fitKey } = getFitParamsForPage(pageIndex, dpr);
  if (entry.scaleKey === fitKey) return true;
  const targetScale = getFitPageScaleForBounds(entry.pageDims, bounds);
  const neededW = Math.max(1, Math.round(entry.pageDims.width * targetScale * dpr));
  const neededH = Math.max(1, Math.round(entry.pageDims.height * targetScale * dpr));
  const w = entry.surface.width;
  const h = entry.surface.height;
  return (
    w >= neededW &&
    h >= neededH &&
    w <= neededW * MAX_DOWNSCALE_REUSE_RATIO &&
    h <= neededH * MAX_DOWNSCALE_REUSE_RATIO
  );
}

function getBestFallbackRender(pageIndex: number): CachedPageRender | undefined {
  const fitEntry = baseFitCache.get(pageIndex);
  const zoomEntry = latestZoomByPage.get(pageIndex);
  if (fitEntry && zoomEntry) {
    const fitPixels = fitEntry.surface.width * fitEntry.surface.height;
    const zoomPixels = zoomEntry.surface.width * zoomEntry.surface.height;
    return zoomPixels >= fitPixels ? zoomEntry : fitEntry;
  }
  return fitEntry ?? zoomEntry;
}

function updateViewportCursorClasses(): void {
  if (!viewportEl || zoomCamera !== null) return;
  const active = isPdfActive();
  const canPan =
    active &&
    !viewportEl.classList.contains("is-fit-lock") &&
    (viewportEl.scrollWidth > viewportEl.clientWidth + 1 ||
      viewportEl.scrollHeight > viewportEl.clientHeight + 1);
  viewportEl.classList.toggle("is-pannable", canPan);
  viewportEl.classList.toggle("is-space-pan", active && spaceKeyDown);
  viewportEl.classList.toggle("is-panning", active && (Boolean(panDrag?.moved) || gesturePanning));
  viewportEl.classList.toggle(
    "is-text-select-ready",
    active &&
      (pdfGestures.isPenTextSelecting() ||
        (isTextHoverReady && !spaceKeyDown && !panDrag && !gesturePanning))
  );
}

function updateTextSelectionClass(): void {
  if (!isPdfActive() || !viewportEl) return;
  const sel = window.getSelection();
  const hasSelection = Boolean(
    sel &&
      !sel.isCollapsed &&
      sel.rangeCount > 0 &&
      sel.anchorNode &&
      (pageStageEl?.contains(sel.anchorNode) || continuousStageEl?.contains(sel.anchorNode))
  );
  viewportEl.classList.toggle("has-text-selection", hasSelection);
}

function clearTextHoverTimer(): void {
  if (textHoverIdleTimer !== null) {
    window.clearTimeout(textHoverIdleTimer);
    textHoverIdleTimer = null;
  }
}

function setTextHoverReady(ready: boolean): void {
  if (isTextHoverReady === ready) return;
  isTextHoverReady = ready;
  updateViewportCursorClasses();
}

function isPointOverText(clientX: number, clientY: number): boolean {
  if (!pageStageEl && !continuousStageEl) return false;
  const elements = document.elementsFromPoint(clientX, clientY);
  for (const el of elements) {
    if (el.classList.contains("pdf-text-span")) {
      return true;
    }
  }
  return false;
}

function isTargetOrPointOverText(target: EventTarget | null, clientX: number, clientY: number): boolean {
  if (target instanceof Element && target.classList.contains("pdf-text-span")) {
    return true;
  }
  return isPointOverText(clientX, clientY);
}

function scheduleTextHoverIdleCheck(): void {
  clearTextHoverTimer();
  if (!isPdfActive() || panDrag || spaceKeyDown || lastPointerClientX === null || lastPointerClientY === null) {
    return;
  }

  textHoverIdleTimer = window.setTimeout(() => {
    textHoverIdleTimer = null;
    if (
      !isPdfActive() ||
      panDrag ||
      spaceKeyDown ||
      lastPointerClientX === null ||
      lastPointerClientY === null
    ) {
      return;
    }

    if (isPointOverText(lastPointerClientX, lastPointerClientY)) {
      textHoverAnchorX = lastPointerClientX;
      textHoverAnchorY = lastPointerClientY;
      setTextHoverReady(true);
    } else {
      setTextHoverReady(false);
    }
  }, TEXT_HOVER_IDLE_MS);
}

function scheduleWillChangeCooldown(): void {
  if (willChangeIdleTimer !== null) {
    window.clearTimeout(willChangeIdleTimer);
    willChangeIdleTimer = null;
  }
  if ((!pageStageEl && !continuousStageEl) || isWebGlActive()) return;
  willChangeIdleTimer = window.setTimeout(() => {
    willChangeIdleTimer = null;
    if (zoomCamera === null) {
      if (pageStageEl) pageStageEl.style.willChange = "";
      if (continuousStageEl) continuousStageEl.style.willChange = "";
    }
  }, ZOOM_WILL_CHANGE_IDLE_MS);
}

function restoreViewportOverflow(): void {
  if (!viewportEl) return;
  viewportEl.style.overflowX = "";
  viewportEl.style.overflowY = "";
}

function cancelOverlayScrollbarDrag(): void {
  const drag = overlayScrollbarDrag;
  overlayScrollbarDrag = null;
  if (!drag) {
    scrollbarYEl?.classList.remove("is-dragging");
    scrollbarXEl?.classList.remove("is-dragging");
    return;
  }
  drag.trackEl.classList.remove("is-dragging");
  try {
    if (drag.trackEl.hasPointerCapture(drag.pointerId)) {
      drag.trackEl.releasePointerCapture(drag.pointerId);
    }
  } catch {
    // Ignore release errors when pointer capture already ended.
  }
}

function syncContinuousOverlayScrollbars(forceMeasure = false): void {
  if (!scrollbarYEl || !scrollbarXEl) return;
  if (!isContinuousMode() || !isDocOpen() || !viewportEl) {
    cancelOverlayScrollbarDrag();
    if (!scrollbarYEl.hidden) scrollbarYEl.hidden = true;
    if (!scrollbarXEl.hidden) scrollbarXEl.hidden = true;
    scrollbarYEl.classList.remove("has-both-scrollbars", "is-dragging");
    scrollbarXEl.classList.remove("has-both-scrollbars", "is-dragging");
    lastOverlayScrollbarState = {
      vVisible: false,
      hVisible: false,
      showBoth: false,
      vThumbSize: -1,
      vThumbOffset: "",
      hThumbSize: -1,
      hThumbOffset: "",
    };
    return;
  }

  if (forceMeasure || cachedViewportMetrics.cssWidth <= 0) {
    refreshCachedViewportMetrics();
  }
  const clientW = cachedViewportMetrics.clientWidth || viewportEl.clientWidth;
  const clientH = cachedViewportMetrics.clientHeight || viewportEl.clientHeight;
  const scrollW = cachedViewportMetrics.scrollWidth || clientW;
  const scrollH = cachedViewportMetrics.scrollHeight || clientH;
  const canV = scrollH > clientH + 1;
  const canH = scrollW > clientW + 1;
  const hasBoth = canV && canH;

  // Match CSS insets (`2px` margin at both ends, or `14px` corner clearance when both scrollbars show).
  const vTrackLen = Math.max(0, clientH - (hasBoth ? 16 : 4));
  const hTrackLen = Math.max(0, clientW - (hasBoth ? 16 : 4));

  const vMetrics = computeOverlayScrollbarMetrics({
    clientSize: clientH,
    scrollSize: scrollH,
    scrollOffset: viewportEl.scrollTop,
    trackLength: vTrackLen,
    minThumbSize: PDF_OVERLAY_SCROLLBAR_MIN_THUMB_PX,
  });
  const hMetrics = computeOverlayScrollbarMetrics({
    clientSize: clientW,
    scrollSize: scrollW,
    scrollOffset: viewportEl.scrollLeft,
    trackLength: hTrackLen,
    minThumbSize: PDF_OVERLAY_SCROLLBAR_MIN_THUMB_PX,
  });

  const showBoth = vMetrics.visible && hMetrics.visible;
  if (lastOverlayScrollbarState.vVisible !== vMetrics.visible) {
    scrollbarYEl.hidden = !vMetrics.visible;
    lastOverlayScrollbarState.vVisible = vMetrics.visible;
  }
  if (lastOverlayScrollbarState.hVisible !== hMetrics.visible) {
    scrollbarXEl.hidden = !hMetrics.visible;
    lastOverlayScrollbarState.hVisible = hMetrics.visible;
  }
  if (lastOverlayScrollbarState.showBoth !== showBoth) {
    scrollbarYEl.classList.toggle("has-both-scrollbars", showBoth);
    scrollbarXEl.classList.toggle("has-both-scrollbars", showBoth);
    lastOverlayScrollbarState.showBoth = showBoth;
  }
  if (vMetrics.visible && scrollbarYThumbEl) {
    const vOffsetStr = vMetrics.thumbOffset.toFixed(2);
    if (lastOverlayScrollbarState.vThumbSize !== vMetrics.thumbSize) {
      scrollbarYThumbEl.style.height = `${vMetrics.thumbSize}px`;
      lastOverlayScrollbarState.vThumbSize = vMetrics.thumbSize;
    }
    if (lastOverlayScrollbarState.vThumbOffset !== vOffsetStr) {
      scrollbarYThumbEl.style.transform = `translate3d(0, ${vOffsetStr}px, 0)`;
      lastOverlayScrollbarState.vThumbOffset = vOffsetStr;
    }
  }

  if (hMetrics.visible && scrollbarXThumbEl) {
    const hOffsetStr = hMetrics.thumbOffset.toFixed(2);
    if (lastOverlayScrollbarState.hThumbSize !== hMetrics.thumbSize) {
      scrollbarXThumbEl.style.width = `${hMetrics.thumbSize}px`;
      lastOverlayScrollbarState.hThumbSize = hMetrics.thumbSize;
    }
    if (lastOverlayScrollbarState.hThumbOffset !== hOffsetStr) {
      scrollbarXThumbEl.style.transform = `translate3d(${hOffsetStr}px, 0, 0)`;
      lastOverlayScrollbarState.hThumbOffset = hOffsetStr;
    }
  }
}

function wireOverlayScrollbarAxis(trackEl: HTMLElement | null, axis: "x" | "y"): void {
  if (!trackEl) return;
  trackEl.addEventListener("pointerdown", (event) => {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    if (!isDocOpen() || !isContinuousMode() || !viewportEl) return;

    if (zoomCamera) {
      settleZoomCamera();
    }
    cancelSmoothScroll();
    clearTextHoverTimer();
    setTextHoverReady(false);
    recordZoomOrPanInteraction();
    refreshCachedViewportMetrics();

    const clientW = cachedViewportMetrics.clientWidth || viewportEl.clientWidth;
    const clientH = cachedViewportMetrics.clientHeight || viewportEl.clientHeight;
    const scrollW = cachedViewportMetrics.scrollWidth || clientW;
    const scrollH = cachedViewportMetrics.scrollHeight || clientH;
    const canV = scrollH > clientH + 1;
    const canH = scrollW > clientW + 1;
    const hasBoth = canV && canH;
    const trackLen =
      axis === "y"
        ? Math.max(0, clientH - (hasBoth ? 16 : 4))
        : Math.max(0, clientW - (hasBoth ? 16 : 4));

    const metrics = computeOverlayScrollbarMetrics({
      clientSize: axis === "y" ? clientH : clientW,
      scrollSize: axis === "y" ? scrollH : scrollW,
      scrollOffset: axis === "y" ? viewportEl.scrollTop : viewportEl.scrollLeft,
      trackLength: trackLen,
      minThumbSize: PDF_OVERLAY_SCROLLBAR_MIN_THUMB_PX,
    });
    if (!metrics.visible) return;

    const trackRect = trackEl.getBoundingClientRect();
    const pointerOffset = axis === "y" ? event.clientY - trackRect.top : event.clientX - trackRect.left;
    let startThumbOffset = metrics.thumbOffset;
    if (pointerOffset < metrics.thumbOffset || pointerOffset > metrics.thumbOffset + metrics.thumbSize) {
      startThumbOffset = clamp(pointerOffset - metrics.thumbSize * 0.5, 0, metrics.trackTravel);
      const jumpScroll = computeScrollOffsetFromOverlayThumb({
        thumbOffset: startThumbOffset,
        trackTravel: metrics.trackTravel,
        maxScroll: metrics.maxScroll,
      });
      if (axis === "y") {
        viewportEl.scrollTop = jumpScroll;
      } else {
        viewportEl.scrollLeft = jumpScroll;
      }
      syncContinuousOverlayScrollbars();
      if (isWebGlActive()) {
        cancelScheduledPdfWebGlRender();
        renderPdfWebGlScene({ scrollLeft: viewportEl.scrollLeft, scrollTop: viewportEl.scrollTop });
      }
    }

    cancelOverlayScrollbarDrag();
    overlayScrollbarDrag = {
      axis,
      pointerId: event.pointerId,
      startClient: axis === "y" ? event.clientY : event.clientX,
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
    const drag = overlayScrollbarDrag;
    if (!drag || drag.axis !== axis || event.pointerId !== drag.pointerId || !viewportEl) return;
    event.preventDefault();
    const clientPos = axis === "y" ? event.clientY : event.clientX;
    const nextThumbOffset = clamp(
      drag.startThumbOffset + (clientPos - drag.startClient),
      0,
      drag.trackTravel
    );
    const nextScroll = computeScrollOffsetFromOverlayThumb({
      thumbOffset: nextThumbOffset,
      trackTravel: drag.trackTravel,
      maxScroll: drag.maxScroll,
    });
    if (axis === "y") {
      viewportEl.scrollTop = nextScroll;
    } else {
      viewportEl.scrollLeft = nextScroll;
    }
    recordZoomOrPanInteraction();
    markContinuousScrollingActive();
    syncContinuousOverlayScrollbars();
    if (isWebGlActive()) {
      cancelScheduledPdfWebGlRender();
      renderPdfWebGlScene({ scrollLeft: viewportEl.scrollLeft, scrollTop: viewportEl.scrollTop });
    }
  });

  const endDrag = (event: PointerEvent): void => {
    const drag = overlayScrollbarDrag;
    if (!drag || drag.axis !== axis || event.pointerId !== drag.pointerId) return;
    cancelOverlayScrollbarDrag();
    scheduleGlUploadStep();
    if (isContinuousMode()) {
      scheduleContinuousScrollRender(fitPage ? 24 : 80);
    }
    scheduleScrollSharpen();
    scheduleBackgroundPrerender();
  };

  trackEl.addEventListener("pointerup", endDrag);
  trackEl.addEventListener("pointercancel", endDrag);
  trackEl.addEventListener("contextmenu", (event) => {
    event.preventDefault();
    event.stopPropagation();
  });
}

function setupContinuousOverlayScrollbars(): void {
  wireOverlayScrollbarAxis(scrollbarYEl, "y");
  wireOverlayScrollbarAxis(scrollbarXEl, "x");
}

function getContinuousPlaceholderColor(): [number, number, number, number] {
  return document.documentElement.dataset.theme === "dark"
    ? [0.18, 0.19, 0.21, 0.78]
    : [0.94, 0.95, 0.96, 0.9];
}

function getBestContinuousGlSurface(
  slotLayout: ContinuousPageSlotLayout,
  dpr: number,
  maxFullPixels: number
): WebGLTexture | null {
  const fullDevicePixels =
    slotLayout.dims.width *
    slotLayout.cssScale *
    dpr *
    (slotLayout.dims.height * slotLayout.cssScale * dpr);
  if (fitPage || fullDevicePixels <= maxFullPixels) {
    const neededW = Math.max(1, Math.round(slotLayout.dims.width * slotLayout.cssScale * dpr));
    const neededH = Math.max(1, Math.round(slotLayout.dims.height * slotLayout.cssScale * dpr));
    const reusable = findReusableCachedRender(
      slotLayout.pageIndex,
      slotLayout.scaleKey,
      fitPage,
      neededW,
      neededH,
      false
    );
    if (reusable && reusable.surface.kind === "webgl") {
      return reusable.surface.texture;
    }
  }
  const fallback = getBestFallbackRender(slotLayout.pageIndex);
  return fallback && fallback.surface.kind === "webgl" ? fallback.surface.texture : null;
}

function renderContinuousWebGlScene(
  overrideScroll?: { scrollLeft: number; scrollTop: number },
  perfBurstKind?: "zoom" | "pan"
): void {
  if (!isWebGlActive() || !pdfWebGl || !viewportEl) return;

  let dpr: number;
  let cssWidth: number;
  let cssHeight: number;
  let clientWidth: number;
  let clientHeight: number;
  let layout: ContinuousDocumentLayout;
  let stageX: number;
  let stageY: number;
  let stageW: number;
  let stageH: number;

  if (zoomCamera && zoomCamera.continuousLayout) {
    dpr = zoomCamera.dpr;
    cssWidth = zoomCamera.vpOuterW;
    cssHeight = zoomCamera.vpOuterH;
    clientWidth = zoomCamera.frozenClientW;
    clientHeight = zoomCamera.frozenClientH;
    layout = zoomCamera.continuousLayout;
    stageX = zoomCamera.currScreenX;
    stageY = zoomCamera.currScreenY;
    stageW = zoomCamera.currW;
    stageH = zoomCamera.currH;
  } else {
    if (cachedViewportMetrics.cssWidth <= 0) {
      refreshCachedViewportMetrics();
    }
    dpr = cachedViewportMetrics.dpr;
    cssWidth = cachedViewportMetrics.cssWidth;
    cssHeight = cachedViewportMetrics.cssHeight;
    clientWidth = cachedViewportMetrics.clientWidth;
    clientHeight = cachedViewportMetrics.clientHeight;
    layout = getOrBuildContinuousLayout(dpr);

    const scrollLeft = overrideScroll?.scrollLeft ?? viewportEl.scrollLeft;
    const scrollTop = overrideScroll?.scrollTop ?? viewportEl.scrollTop;
    lastGlRenderedScrollLeft = scrollLeft;
    lastGlRenderedScrollTop = scrollTop;

    const origin = computeGlStageOrigin({
      clientWidth,
      clientHeight,
      scrollLeft,
      scrollTop,
      stageWidth: layout.stageWidth,
      stageHeight: layout.stageHeight,
      viewportPadding: VIEWPORT_PADDING,
      fitsEntirely: cachedViewportMetrics.fitsEntirely,
      hasHScroll: cachedViewportMetrics.hasHScroll,
      hasVScroll: cachedViewportMetrics.hasVScroll,
    });
    stageX = origin.x;
    stageY = origin.y;
    stageW = layout.stageWidth;
    stageH = layout.stageHeight;
  }

  if (layout.rows.length === 0) {
    pdfWebGl.clear();
    return;
  }

  const gutterOn = getBookGutterEnabled();
  const zoomScaleRatio = layout.stageWidth > 0 ? stageW / layout.stageWidth : 1;
  const glRows: PdfGlRowDraw[] = [];

  if (zoomCamera && zoomCamera.continuousLayout) {
    const projected = projectContinuousGlZoomRows({
      layout,
      stageX,
      stageY,
      stageWidth: stageW,
      stageHeight: stageH,
      clientHeight,
    });
    for (const item of projected) {
      const maxFullPixels = getContinuousMaxFullPagePixels(item.row.isSpread);
      glRows.push({
        isSpread: item.row.isSpread,
        isUniformSpread: item.row.isUniformSpread,
        hasGutter: item.row.isSpread && gutterOn,
        gutterHalfWidthCss: PDF_GL_GUTTER_HALF_WIDTH_PX * zoomScaleRatio,
        slots: item.slots.map((ps) => {
          const patchState = continuousPatches.get(ps.slot.pageIndex);
          const patch =
            patchState && patchState.texture !== null
              ? { texture: patchState.texture, normRect: patchState.normRect }
              : null;
          return {
            slotIndex: ps.slot.slotIndex,
            x: ps.x,
            y: ps.y,
            width: ps.width,
            height: ps.height,
            radii: computeGlCornerRadii(item.row.isSpread, ps.slot.slotIndex),
            baseTexture: getBestContinuousGlSurface(ps.slot, dpr, maxFullPixels),
            patch,
            highlights: getSlotSearchHighlights(ps.slot.pageIndex),
          };
        }),
      });
    }
  } else {
    const win = findVisibleContinuousRows(layout, stageY, clientHeight, 0);
    if (win.visibleEndRow < win.visibleStartRow) {
      pdfWebGl.clear();
      return;
    }
    for (let rIdx = win.visibleStartRow; rIdx <= win.visibleEndRow; rIdx += 1) {
      const row = layout.rows[rIdx];
      const maxFullPixels = getContinuousMaxFullPagePixels(row.isSpread);
      glRows.push({
        isSpread: row.isSpread,
        isUniformSpread: row.isUniformSpread,
        hasGutter: row.isSpread && gutterOn,
        gutterHalfWidthCss: PDF_GL_GUTTER_HALF_WIDTH_PX,
        slots: row.slots.map((slotLayout) => {
          const patchState = continuousPatches.get(slotLayout.pageIndex);
          const patch =
            patchState &&
            patchState.texture !== null &&
            patchState.scaleKey === slotLayout.scaleKey
              ? { texture: patchState.texture, normRect: patchState.normRect }
              : null;
          return {
            slotIndex: slotLayout.slotIndex,
            x: stageX + slotLayout.x,
            y: stageY + slotLayout.y,
            width: slotLayout.cssWidth,
            height: slotLayout.cssHeight,
            radii: computeGlCornerRadii(row.isSpread, slotLayout.slotIndex),
            baseTexture: getBestContinuousGlSurface(slotLayout, dpr, maxFullPixels),
            patch,
            highlights: getSlotSearchHighlights(slotLayout.pageIndex),
          };
        }),
      });
    }
  }

  if (glRows.length === 0) {
    pdfWebGl.clear();
    return;
  }

  const drawStart = performance.now();
  pdfWebGl.render({
    cssWidth,
    cssHeight,
    clientWidth,
    clientHeight,
    dpr,
    isSpread: false,
    isUniformSpread: false,
    hasGutter: false,
    gutterHalfWidthCss: PDF_GL_GUTTER_HALF_WIDTH_PX * zoomScaleRatio,
    slots: [],
    rows: glRows,
    placeholderColor: getContinuousPlaceholderColor(),
  });
  const drawCpuMs = performance.now() - drawStart;
  const burstKind =
    perfBurstKind ??
    (zoomCamera !== null ? "zoom" : panDrag?.moved || gesturePanning || hasSmoothTarget ? "pan" : null);
  if (burstKind) {
    recordGlPerfFrame(burstKind, drawStart, drawCpuMs);
  }
}

function renderPdfWebGlScene(
  overrideScroll?: { scrollLeft: number; scrollTop: number },
  perfBurstKind?: "zoom" | "pan"
): void {
  if (!isWebGlActive() || !pdfWebGl || !viewportEl) return;
  glRenderDirty = false;
  if (!isPdfActive()) {
    pdfWebGl.clear();
    return;
  }
  if (isContinuousMode()) {
    renderContinuousWebGlScene(overrideScroll, perfBurstKind);
    return;
  }

  let dpr: number;
  let cssWidth: number;
  let cssHeight: number;
  let clientWidth: number;
  let clientHeight: number;
  let layout: ActiveSpreadLayout;
  let stageX: number;
  let stageY: number;
  let stageW: number;
  let stageH: number;

  if (zoomCamera) {
    // Zero DOM layout reads while GPU zoom glides run.
    dpr = zoomCamera.dpr;
    cssWidth = zoomCamera.vpOuterW;
    cssHeight = zoomCamera.vpOuterH;
    clientWidth = zoomCamera.frozenClientW;
    clientHeight = zoomCamera.frozenClientH;
    layout = zoomCamera.layout;
    stageX = zoomCamera.currScreenX;
    stageY = zoomCamera.currScreenY;
    stageW = zoomCamera.currW;
    stageH = zoomCamera.currH;
  } else {
    if (cachedViewportMetrics.cssWidth <= 0) {
      refreshCachedViewportMetrics();
    }
    dpr = cachedViewportMetrics.dpr;
    cssWidth = cachedViewportMetrics.cssWidth;
    cssHeight = cachedViewportMetrics.cssHeight;
    clientWidth = cachedViewportMetrics.clientWidth;
    clientHeight = cachedViewportMetrics.clientHeight;
    layout = cachedSpreadLayout ?? computeActiveSpreadLayout(dpr);
    cachedSpreadLayout = layout;

    const scrollLeft = overrideScroll?.scrollLeft ?? viewportEl.scrollLeft;
    const scrollTop = overrideScroll?.scrollTop ?? viewportEl.scrollTop;
    lastGlRenderedScrollLeft = scrollLeft;
    lastGlRenderedScrollTop = scrollTop;

    const origin = computeGlStageOrigin({
      clientWidth,
      clientHeight,
      scrollLeft,
      scrollTop,
      stageWidth: layout.stageWidth,
      stageHeight: layout.stageHeight,
      viewportPadding: VIEWPORT_PADDING,
      fitsEntirely: cachedViewportMetrics.fitsEntirely,
      hasHScroll: cachedViewportMetrics.hasHScroll,
      hasVScroll: cachedViewportMetrics.hasVScroll,
    });
    stageX = origin.x;
    stageY = origin.y;
    stageW = layout.stageWidth;
    stageH = layout.stageHeight;
  }

  if (layout.slots.length === 0) {
    pdfWebGl.clear();
    return;
  }

  const screenRects = computeGlSlotRects({
    stageX,
    stageY,
    stageWidth: stageW,
    stageHeight: stageH,
    baseStageWidth: layout.stageWidth,
    baseStageHeight: layout.stageHeight,
    slots: layout.slots,
  });

  const drawSlots: PdfGlSlotDraw[] = screenRects.map((rect, idx) => {
    const slotLayout = layout.slots[idx];
    const slot = slots[rect.slotIndex];
    const baseTexture = slot.drawnSurface?.kind === "webgl" ? slot.drawnSurface.texture : null;
    const patch =
      slot.activeGlPatch &&
      slotLayout &&
      slot.activePatchPageIndex === slotLayout.pageIndex &&
      (slot.drawnPageIndex === slotLayout.pageIndex || slot.drawnPageIndex === -1)
        ? {
            texture: slot.activeGlPatch.texture,
            normRect: slot.activeGlPatch.normRect,
          }
        : null;

    return {
      slotIndex: rect.slotIndex,
      x: rect.x,
      y: rect.y,
      width: rect.width,
      height: rect.height,
      radii: computeGlCornerRadii(layout.isSpread, rect.slotIndex),
      baseTexture,
      patch,
      highlights: slotLayout ? getSlotSearchHighlights(slotLayout.pageIndex) : undefined,
    };
  });

  const uniformSpread =
    layout.isSpread &&
    layout.slots.length === 2 &&
    Math.abs(layout.slots[0].cssHeight - layout.slots[1].cssHeight) <= 1;
  const zoomScaleRatio = layout.stageWidth > 0 ? stageW / layout.stageWidth : 1;

  const drawStart = performance.now();
  pdfWebGl.render({
    cssWidth,
    cssHeight,
    clientWidth,
    clientHeight,
    dpr,
    isSpread: layout.isSpread,
    isUniformSpread: uniformSpread,
    hasGutter: layout.isSpread && getBookGutterEnabled(),
    gutterHalfWidthCss: PDF_GL_GUTTER_HALF_WIDTH_PX * zoomScaleRatio,
    slots: drawSlots,
    transition: activePdfGlTransition,
  });
  const drawCpuMs = performance.now() - drawStart;
  const burstKind =
    perfBurstKind ??
    (zoomCamera !== null ? "zoom" : panDrag?.moved || gesturePanning || hasSmoothTarget ? "pan" : null);
  if (burstKind) {
    recordGlPerfFrame(burstKind, drawStart, drawCpuMs);
  }
}

function clearPinchSettleTimer(): void {
  if (pinchSettleTimer !== null) {
    window.clearTimeout(pinchSettleTimer);
    pinchSettleTimer = null;
  }
}

function getActiveZoomStageEl(): HTMLElement | null {
  return isContinuousMode() ? continuousStageEl : pageStageEl;
}

function cancelZoomCamera(clearWillChange = true): void {
  clearPinchSettleTimer();
  const hadZoom = zoomCamera !== null || zoomAnimRafId !== null;
  if (zoomAnimRafId !== null) {
    cancelAnimationFrame(zoomAnimRafId);
    zoomAnimRafId = null;
  }
  zoomCamera = null;
  activeGlPerfBurst = null;
  if (clearWillChange && willChangeIdleTimer !== null) {
    window.clearTimeout(willChangeIdleTimer);
    willChangeIdleTimer = null;
  }
  if (!hadZoom) {
    if (clearWillChange) {
      if (pageStageEl && pageStageEl.style.willChange !== "") pageStageEl.style.willChange = "";
      if (continuousStageEl && continuousStageEl.style.willChange !== "") {
        continuousStageEl.style.willChange = "";
      }
    }
    return;
  }
  restoreViewportOverflow();
  for (const stage of [pageStageEl, continuousStageEl]) {
    if (!stage) continue;
    stage.classList.remove("is-gl-animating");
    stage.style.transform = "";
    if (clearWillChange) {
      stage.style.willChange = "";
    }
  }
  scheduleGlUploadStep();
}

function settleZoomCamera(): void {
  clearPinchSettleTimer();
  const settled = zoomCamera;
  if (!settled) return;

  if (zoomAnimRafId !== null) {
    cancelAnimationFrame(zoomAnimRafId);
    zoomAnimRafId = null;
  }
  zoomCamera = null;

  restoreViewportOverflow();
  for (const stage of [pageStageEl, continuousStageEl]) {
    if (!stage) continue;
    stage.classList.remove("is-gl-animating");
    stage.style.transform = "";
  }

  if (isContinuousMode()) {
    // Suppress scroll-sync until after both stage geometry and targetScrollTop settle.
    continuousSuppressScrollSyncUntil = performance.now() + 48;
    if (isDocOpen()) {
      const layout = settled.continuousLayout ?? getOrBuildContinuousLayout();
      applyContinuousStageGeometry(layout, { skipWebGlRender: true });
    }
    if (viewportEl && !settled.targetFitsEntirely) {
      const maxLeft = Math.max(0, viewportEl.scrollWidth - viewportEl.clientWidth);
      const maxTop = Math.max(0, viewportEl.scrollHeight - viewportEl.clientHeight);
      suppressScrollSharpenUntil = performance.now() + 48;
      continuousSuppressScrollSyncUntil = performance.now() + 48;
      viewportEl.scrollLeft = clamp(settled.targetScrollLeft, 0, maxLeft);
      viewportEl.scrollTop = clamp(settled.targetScrollTop, 0, maxTop);
      continuousLastScrollTop = viewportEl.scrollTop;
    }
    pdfScrollTracker.syncFromViewport();
    syncContinuousOverlayScrollbars(true);
    pendingOverlaySync = true;
    updateContinuousVisibleState({ deferOverlays: false });
    if (fitPage && zoomRenderCache.size > 0) {
      trimZoomCacheToBudget();
    }
    updateControls();
    if (isWebGlActive()) {
      cancelScheduledPdfWebGlRender();
      renderPdfWebGlScene(undefined, "zoom");
      finalizeGlPerfBurst("zoom");
    }
    scheduleWillChangeCooldown();
    scheduleGlUploadStep();
    if (pendingZoomRenderReason !== null) {
      schedulePostSettleZoomRender(pendingZoomRenderReason);
    } else if (zoomRenderTimer === null && fgInFlightCount === 0) {
      scheduleScrollSharpen();
    }
    if (isDocOpen() && fgInFlightCount === 0) {
      scheduleBackgroundPrerender();
    }
    return;
  }

  if (isDocOpen()) {
    applySpreadStageGeometry(computeActiveSpreadLayout(), { skipWebGlRender: true });
  }
  if (viewportEl && !settled.targetFitsEntirely) {
    const maxLeft = Math.max(0, viewportEl.scrollWidth - viewportEl.clientWidth);
    const maxTop = Math.max(0, viewportEl.scrollHeight - viewportEl.clientHeight);
    suppressScrollSharpenUntil = performance.now() + 48;
    viewportEl.scrollLeft = clamp(settled.targetScrollLeft, 0, maxLeft);
    viewportEl.scrollTop = clamp(settled.targetScrollTop, 0, maxTop);
  }
  pdfScrollTracker.syncFromViewport();

  pendingOverlaySync = true;
  updateControls();
  flushPendingCanvasPaints({ skipStageGeometry: true, skipWebGlRender: isWebGlActive() });
  if (isWebGlActive()) {
    cancelScheduledPdfWebGlRender();
    renderPdfWebGlScene(undefined, "zoom");
    finalizeGlPerfBurst("zoom");
  }
  scheduleWillChangeCooldown();
  scheduleGlUploadStep();
  // Defer sharpen requests until after the GPU zoom glide finishes so animation frames stay smooth.
  if (pendingZoomRenderReason !== null) {
    schedulePostSettleZoomRender(pendingZoomRenderReason);
  } else if (zoomRenderTimer === null && fgInFlightCount === 0) {
    scheduleScrollSharpen();
  }
  if (isDocOpen() && fgInFlightCount === 0) {
    scheduleBackgroundPrerender();
    scheduleCurrentPageZoomPrewarm();
  }
}

function stepZoomCameraLoop(now: number): void {
  zoomAnimRafId = null;
  const cam = zoomCamera;
  const activeStageEl = getActiveZoomStageEl();
  if (!cam || !activeStageEl || !viewportEl || !isPdfActive()) {
    cancelZoomCamera(false);
    flushPendingCanvasPaints();
    return;
  }

  let dtSec: number;
  if (cam.lastFrameTs === 0) {
    const firstElapsed = (now - cam.startedAt) / 1000;
    dtSec = firstElapsed >= 0.004 && firstElapsed <= 0.033 ? firstElapsed : 1 / 60;
  } else {
    dtSec = clamp((now - cam.lastFrameTs) / 1000, 1 / 240, 0.033);
  }
  cam.lastFrameTs = now;

  const blend = 1 - Math.exp(-ZOOM_CHASE_RATE * dtSec);
  const logCurrW = Math.log(Math.max(1, cam.currW));
  const logTargetW = Math.log(Math.max(1, cam.targetW));
  const nextW = Math.exp(logCurrW + (logTargetW - logCurrW) * blend);
  let nextH: number;
  if (cam.continuousLayout !== null) {
    const logCurrH = Math.log(Math.max(1, cam.currH));
    const logTargetH = Math.log(Math.max(1, cam.targetH));
    nextH = Math.exp(logCurrH + (logTargetH - logCurrH) * blend);
  } else {
    nextH = nextW * (cam.targetH / cam.targetW);
  }

  const spanW = cam.targetW - cam.segStartW;
  const spanH = cam.targetH - cam.segStartH;
  const nextScreenX =
    Math.abs(spanW) > 0.01
      ? cam.segStartScreenX +
        (cam.targetScreenX - cam.segStartScreenX) * clamp((nextW - cam.segStartW) / spanW, 0, 1)
      : cam.currScreenX + (cam.targetScreenX - cam.currScreenX) * blend;
  const nextScreenY =
    cam.continuousLayout !== null
      ? Math.abs(spanH) > 0.01
        ? cam.segStartScreenY +
          (cam.targetScreenY - cam.segStartScreenY) * clamp((nextH - cam.segStartH) / spanH, 0, 1)
        : cam.currScreenY + (cam.targetScreenY - cam.currScreenY) * blend
      : Math.abs(spanW) > 0.01
        ? cam.segStartScreenY +
          (cam.targetScreenY - cam.segStartScreenY) * clamp((nextW - cam.segStartW) / spanW, 0, 1)
        : cam.currScreenY + (cam.targetScreenY - cam.currScreenY) * blend;

  cam.currW = nextW;
  cam.currH = nextH;
  cam.currScreenX = nextScreenX;
  cam.currScreenY = nextScreenY;

  if (
    Math.abs(cam.targetW - nextW) <= 0.35 &&
    Math.abs(cam.targetH - nextH) <= 0.35 &&
    Math.abs(cam.targetScreenX - nextScreenX) <= 0.35 &&
    Math.abs(cam.targetScreenY - nextScreenY) <= 0.35
  ) {
    settleZoomCamera();
    return;
  }

  if (isWebGlActive()) {
    cancelScheduledPdfWebGlRender();
    renderPdfWebGlScene();
  } else {
    const tx = nextScreenX - cam.baseScreenX;
    const ty = nextScreenY - cam.baseScreenY;
    const sx = nextW / cam.baseW;
    const sy = nextH / cam.baseH;
    activeStageEl.style.transform = `translate3d(${tx.toFixed(2)}px, ${ty.toFixed(2)}px, 0) scale(${sx.toFixed(6)}, ${sy.toFixed(6)})`;
  }

  zoomAnimRafId = requestAnimationFrame(stepZoomCameraLoop);
}

function ensureZoomCameraState(
  targetW: number,
  targetH: number,
  spreadLayout: ActiveSpreadLayout,
  dpr: number,
  isPinchControlled: boolean,
  continuousLayout: ContinuousDocumentLayout | null = null
): ZoomCameraState | null {
  const activeStageEl = getActiveZoomStageEl();
  if (!viewportEl || !activeStageEl || !isPdfActive()) {
    return null;
  }
  if (willChangeIdleTimer !== null) {
    window.clearTimeout(willChangeIdleTimer);
    willChangeIdleTimer = null;
  }

  const now = performance.now();
  let cam = zoomCamera;
  if (!cam) {
    cancelSmoothScroll();
    const baseW = activeStageEl.offsetWidth;
    const baseH = activeStageEl.offsetHeight;
    if (baseW <= 0 || baseH <= 0) {
      return null;
    }

    const vpRect = viewportEl.getBoundingClientRect();
    const stageRect = activeStageEl.getBoundingClientRect();
    const vpLeft = vpRect.left + viewportEl.clientLeft;
    const vpTop = vpRect.top + viewportEl.clientTop;
    const vpOuterW = Math.max(1, viewportEl.offsetWidth || viewportEl.clientWidth);
    const vpOuterH = Math.max(1, viewportEl.offsetHeight || viewportEl.clientHeight);
    const frozenClientW = Math.max(1, viewportEl.clientWidth || vpOuterW);
    const frozenClientH = Math.max(1, viewportEl.clientHeight || vpOuterH);
    const baseScreenX = stageRect.left - vpLeft;
    const baseScreenY = stageRect.top - vpTop;

    // Lock current scrollbars so temporary GPU scale overflow cannot spawn/hide scrollbars mid-animation.
    const frozenOverflow = computeFrozenViewportOverflow(
      viewportEl.offsetWidth,
      viewportEl.clientWidth,
      viewportEl.clientLeft,
      viewportEl.scrollWidth,
      viewportEl.offsetHeight,
      viewportEl.clientHeight,
      viewportEl.clientTop,
      viewportEl.scrollHeight,
      getScrollbarThickness()
    );
    viewportEl.style.overflowX = frozenOverflow.overflowX;
    viewportEl.style.overflowY = frozenOverflow.overflowY;

    cam = {
      vpLeft,
      vpTop,
      vpOuterW,
      vpOuterH,
      frozenClientW,
      frozenClientH,
      dpr,
      layout: spreadLayout,
      continuousLayout,
      continuousAnchor: null,
      continuousAnchorVpX: 0,
      continuousAnchorVpY: 0,
      baseW,
      baseH,
      baseScreenX,
      baseScreenY,
      currW: baseW,
      currH: baseH,
      currScreenX: baseScreenX,
      currScreenY: baseScreenY,
      segStartW: baseW,
      segStartH: baseH,
      segStartScreenX: baseScreenX,
      segStartScreenY: baseScreenY,
      targetW,
      targetH,
      targetScreenX: baseScreenX,
      targetScreenY: baseScreenY,
      targetClientW: frozenClientW,
      targetClientH: frozenClientH,
      targetScrollLeft: viewportEl.scrollLeft,
      targetScrollTop: viewportEl.scrollTop,
      targetFitsEntirely: fitPage && !continuousLayout,
      isPinchControlled,
      startedAt: now,
      lastFrameTs: 0,
    };
    zoomCamera = cam;
    if (isWebGlActive()) {
      activeStageEl.classList.add("is-gl-animating");
    } else if (activeStageEl.style.willChange !== "transform") {
      activeStageEl.style.willChange = "transform";
    }
  } else {
    cam.dpr = dpr;
    cam.layout = spreadLayout;
    cam.continuousLayout = continuousLayout;
    cam.isPinchControlled = isPinchControlled;
    cam.segStartW = cam.currW;
    cam.segStartH = cam.currH;
    cam.segStartScreenX = cam.currScreenX;
    cam.segStartScreenY = cam.currScreenY;
    cam.targetW = targetW;
    cam.targetH = targetH;
  }
  return cam;
}

function startOrRetargetZoomCamera(
  targetW: number,
  targetH: number,
  anchorClient?: ZoomAnchorClient | null,
  precomputedLayout?: ActiveSpreadLayout,
  precomputedDpr?: number,
  precomputedContinuousLayout?: ContinuousDocumentLayout | null,
  precomputedPrevContinuousLayout?: ContinuousDocumentLayout | null
): void {
  cancelPdfTurnAnimation("cancel");
  clearPinchSettleTimer();
  const dpr = precomputedDpr ?? (window.devicePixelRatio || 1);
  if (isContinuousMode()) {
    const hadCam = zoomCamera !== null;
    const prevCamLayout = zoomCamera?.continuousLayout ?? null;
    const prevCurrW = zoomCamera?.currW ?? 0;
    const prevCurrH = zoomCamera?.currH ?? 0;
    const prevCurrScreenX = zoomCamera?.currScreenX ?? 0;
    const prevCurrScreenY = zoomCamera?.currScreenY ?? 0;

    const targetContinuousLayout =
      precomputedContinuousLayout ?? computeContinuousLayoutSnapshot(dpr);
    const prevLayout = hadCam
      ? prevCamLayout ?? committedContinuousLayout ?? targetContinuousLayout
      : precomputedPrevContinuousLayout ??
        committedContinuousLayout ??
        cachedContinuousLayout ??
        targetContinuousLayout;
    cachedContinuousLayout = targetContinuousLayout;

    const emptySpread: ActiveSpreadLayout = {
      slots: [],
      isSpread: false,
      stageWidth: targetContinuousLayout.stageWidth,
      stageHeight: targetContinuousLayout.stageHeight,
      effectiveFitScale: targetContinuousLayout.effectiveFitScale,
    };
    const cam = ensureZoomCameraState(
      targetContinuousLayout.stageWidth,
      targetContinuousLayout.stageHeight,
      emptySpread,
      dpr,
      false,
      targetContinuousLayout
    );
    if (!cam) {
      applyImmediateCanvasSize();
      return;
    }

    const anchorVpX = anchorClient
      ? clamp(anchorClient.x - cam.vpLeft, 0, cam.frozenClientW)
      : cam.frozenClientW / 2;
    const anchorVpY = anchorClient
      ? clamp(anchorClient.y - cam.vpTop, 0, cam.frozenClientH)
      : cam.frozenClientH / 2;

    if (!hadCam) {
      cam.continuousAnchor = computeContinuousZoomAnchor(
        prevLayout,
        cam.baseScreenX,
        cam.baseScreenY,
        anchorVpX,
        anchorVpY
      );
      cam.continuousAnchorVpX = anchorVpX;
      cam.continuousAnchorVpY = anchorVpY;
    } else if (
      !cam.continuousAnchor ||
      Math.hypot(anchorVpX - cam.continuousAnchorVpX, anchorVpY - cam.continuousAnchorVpY) > 2
    ) {
      const scaledDocX =
        prevCurrW > 0 ? (anchorVpX - prevCurrScreenX) * (prevLayout.stageWidth / prevCurrW) : 0;
      const scaledDocY =
        prevCurrH > 0 ? (anchorVpY - prevCurrScreenY) * (prevLayout.stageHeight / prevCurrH) : 0;
      cam.continuousAnchor = computeContinuousZoomAnchor(
        prevLayout,
        0,
        0,
        scaledDocX,
        scaledDocY
      );
      cam.continuousAnchorVpX = anchorVpX;
      cam.continuousAnchorVpY = anchorVpY;
    }

    if (isWebGlActive()) {
      const proj = computeContinuousZoomStartProjection({
        prevLayout,
        targetLayout: targetContinuousLayout,
        anchor: cam.continuousAnchor,
        anchorVpX,
        anchorVpY,
        currentStageW: hadCam ? prevCurrW : cam.baseW,
        currentStageH: hadCam ? prevCurrH : cam.baseH,
        currentStageX: hadCam ? prevCurrScreenX : cam.baseScreenX,
        currentStageY: hadCam ? prevCurrScreenY : cam.baseScreenY,
      });
      cam.currW = proj.startW;
      cam.currH = proj.startH;
      cam.currScreenX = proj.startScreenX;
      cam.currScreenY = proj.startScreenY;
      cam.segStartW = proj.startW;
      cam.segStartH = proj.startH;
      cam.segStartScreenX = proj.startScreenX;
      cam.segStartScreenY = proj.startScreenY;
    }

    const target = computeContinuousZoomTarget({
      vpOuterW: cam.vpOuterW,
      vpOuterH: cam.vpOuterH,
      viewportPadding: VIEWPORT_PADDING,
      scrollbarThickness: getScrollbarThickness(),
      targetLayout: targetContinuousLayout,
      anchor: cam.continuousAnchor,
      anchorVpX,
      anchorVpY,
    });

    cam.targetScreenX = target.targetStageX;
    cam.targetScreenY = target.targetStageY;
    cam.targetClientW = target.targetClientW;
    cam.targetClientH = target.targetClientH;
    cam.targetScrollLeft = target.targetScrollLeft;
    cam.targetScrollTop = target.targetScrollTop;
    cam.targetFitsEntirely = target.targetFitsEntirely;

    if (
      Math.abs(cam.targetW - cam.currW) <= 0.35 &&
      Math.abs(cam.targetH - cam.currH) <= 0.35 &&
      Math.abs(cam.targetScreenX - cam.currScreenX) <= 0.35 &&
      Math.abs(cam.targetScreenY - cam.currScreenY) <= 0.35
    ) {
      settleZoomCamera();
      return;
    }

    if (zoomAnimRafId === null) {
      zoomAnimRafId = requestAnimationFrame(stepZoomCameraLoop);
    }
    return;
  }

  const spreadLayout = precomputedLayout ?? computeActiveSpreadLayout(dpr);
  cachedSpreadLayout = spreadLayout;
  const cam = ensureZoomCameraState(targetW, targetH, spreadLayout, dpr, false);
  if (!cam) {
    applyImmediateCanvasSize();
    return;
  }

  const anchorVpX = anchorClient
    ? clamp(anchorClient.x - cam.vpLeft, 0, cam.frozenClientW)
    : cam.frozenClientW / 2;
  const anchorVpY = anchorClient
    ? clamp(anchorClient.y - cam.vpTop, 0, cam.frozenClientH)
    : cam.frozenClientH / 2;

  const relX = cam.currW > 0 ? clamp((anchorVpX - cam.currScreenX) / cam.currW, 0, 1) : 0.5;
  const relY = cam.currH > 0 ? clamp((anchorVpY - cam.currScreenY) / cam.currH, 0, 1) : 0.5;

  const layout = computeTargetZoomLayout(
    cam.vpOuterW,
    cam.vpOuterH,
    VIEWPORT_PADDING,
    getScrollbarThickness(),
    targetW,
    targetH,
    relX,
    relY,
    anchorVpX,
    anchorVpY,
    fitPage
  );

  cam.targetScreenX = layout.targetScreenX;
  cam.targetScreenY = layout.targetScreenY;
  cam.targetClientW = layout.targetClientW;
  cam.targetClientH = layout.targetClientH;
  cam.targetScrollLeft = layout.targetScrollLeft;
  cam.targetScrollTop = layout.targetScrollTop;
  cam.targetFitsEntirely = layout.targetFitsEntirely;

  if (
    Math.abs(cam.targetW - cam.currW) <= 0.35 &&
    Math.abs(cam.targetH - cam.currH) <= 0.35 &&
    Math.abs(cam.targetScreenX - cam.currScreenX) <= 0.35 &&
    Math.abs(cam.targetScreenY - cam.currScreenY) <= 0.35
  ) {
    settleZoomCamera();
    return;
  }

  if (zoomAnimRafId === null) {
    zoomAnimRafId = requestAnimationFrame(stepZoomCameraLoop);
  }
}

function applyDirectPinchZoom(
  nextScale: number,
  anchorClient: ZoomAnchorClient,
  fixedAnchorRel?: { relX: number; relY: number } | null
): void {
  const activeStageEl = getActiveZoomStageEl();
  if (!isDocOpen() || !viewportEl || !activeStageEl) return;
  recordZoomOrPanInteraction();
  latestPatchJobId += 1;

  if (zoomAnimRafId !== null) {
    cancelAnimationFrame(zoomAnimRafId);
    zoomAnimRafId = null;
  }
  if (zoomRenderTimer !== null) {
    window.clearTimeout(zoomRenderTimer);
    zoomRenderTimer = null;
  }
  if (scrollSharpenTimer !== null) {
    window.clearTimeout(scrollSharpenTimer);
    scrollSharpenTimer = null;
  }
  if (bgPrerenderTimer !== null) {
    window.clearTimeout(bgPrerenderTimer);
    bgPrerenderTimer = null;
  }
  if (rustWarmTimer !== null) {
    window.clearTimeout(rustWarmTimer);
    rustWarmTimer = null;
  }
  if (bgZoomPrewarmTimer !== null) {
    window.clearTimeout(bgZoomPrewarmTimer);
    bgZoomPrewarmTimer = null;
  }

  const dpr = window.devicePixelRatio || 1;
  const prevContinuousLayout = isContinuousMode()
    ? zoomCamera?.continuousLayout ??
      committedContinuousLayout ??
      cachedContinuousLayout ??
      getOrBuildContinuousLayout(dpr)
    : null;

  fitPage = false;
  manualZoom = clamp(nextScale, MIN_MANUAL_ZOOM, MAX_MANUAL_ZOOM);
  lastZoomStepAt = performance.now();

  if (isContinuousMode()) {
    const prevLayout = prevContinuousLayout ?? getOrBuildContinuousLayout(dpr);
    const nextLayout = computeContinuousLayoutSnapshot(dpr);
    cachedContinuousLayout = nextLayout;
    currentCssScale = manualZoom;
    const emptySpread: ActiveSpreadLayout = {
      slots: [],
      isSpread: false,
      stageWidth: nextLayout.stageWidth,
      stageHeight: nextLayout.stageHeight,
      effectiveFitScale: nextLayout.effectiveFitScale,
    };
    const hadCam = zoomCamera !== null;
    const cam = ensureZoomCameraState(
      nextLayout.stageWidth,
      nextLayout.stageHeight,
      emptySpread,
      dpr,
      true,
      nextLayout
    );
    if (!cam) {
      applyImmediateCanvasSize();
      return;
    }

    const anchorVpX = clamp(anchorClient.x - cam.vpLeft, 0, cam.frozenClientW);
    const anchorVpY = clamp(anchorClient.y - cam.vpTop, 0, cam.frozenClientH);
    if (!hadCam || !cam.continuousAnchor) {
      cam.continuousAnchor = computeContinuousZoomAnchor(
        prevLayout,
        cam.currScreenX,
        cam.currScreenY,
        anchorVpX,
        anchorVpY
      );
    }

    const target = computeContinuousZoomTarget({
      vpOuterW: cam.vpOuterW,
      vpOuterH: cam.vpOuterH,
      viewportPadding: VIEWPORT_PADDING,
      scrollbarThickness: getScrollbarThickness(),
      targetLayout: nextLayout,
      anchor: cam.continuousAnchor,
      anchorVpX,
      anchorVpY,
    });

    cam.currW = nextLayout.stageWidth;
    cam.currH = nextLayout.stageHeight;
    cam.currScreenX = target.targetStageX;
    cam.currScreenY = target.targetStageY;
    cam.targetScreenX = target.targetStageX;
    cam.targetScreenY = target.targetStageY;
    cam.targetClientW = target.targetClientW;
    cam.targetClientH = target.targetClientH;
    cam.targetScrollLeft = target.targetScrollLeft;
    cam.targetScrollTop = target.targetScrollTop;
    cam.targetFitsEntirely = target.targetFitsEntirely;

    pruneInvalidGlUploads();
    updateControls();

    const win = findVisibleContinuousRows(
      nextLayout,
      cam.currScreenY,
      cam.frozenClientH,
      0
    );
    let allCached = win.visibleEndRow >= win.visibleStartRow;
    for (let rIdx = win.visibleStartRow; rIdx <= win.visibleEndRow; rIdx += 1) {
      const row = nextLayout.rows[rIdx];
      const maxPixels = getContinuousMaxFullPagePixels(row.isSpread);
      for (const slotLayout of row.slots) {
        const fullPx =
          slotLayout.dims.width *
          slotLayout.cssScale *
          dpr *
          (slotLayout.dims.height * slotLayout.cssScale * dpr);
        if (fullPx > maxPixels) {
          allCached = false;
          continue;
        }
        const neededW = Math.max(1, Math.round(slotLayout.dims.width * slotLayout.cssScale * dpr));
        const neededH = Math.max(1, Math.round(slotLayout.dims.height * slotLayout.cssScale * dpr));
        if (!findReusableCachedRender(slotLayout.pageIndex, slotLayout.scaleKey, false, neededW, neededH)) {
          allCached = false;
        }
      }
    }
    pendingZoomRenderReason = allCached ? null : "zoom";

    if (isWebGlActive()) {
      requestPdfWebGlRender();
    } else {
      const tx = cam.currScreenX - cam.baseScreenX;
      const ty = cam.currScreenY - cam.baseScreenY;
      const sx = cam.currW / cam.baseW;
      const sy = cam.currH / cam.baseH;
      activeStageEl.style.transform = `translate3d(${tx.toFixed(2)}px, ${ty.toFixed(2)}px, 0) scale(${sx.toFixed(6)}, ${sy.toFixed(6)})`;
    }
    return;
  }

  const layout = computeActiveSpreadLayout(dpr);
  cachedSpreadLayout = layout;
  currentCssScale = manualZoom;
  const maxFullPixels = getMaxFullPagePixels(layout.isSpread);

  const cam = ensureZoomCameraState(layout.stageWidth, layout.stageHeight, layout, dpr, true);
  if (!cam) {
    applyImmediateCanvasSize();
    return;
  }

  const anchorVpX = clamp(anchorClient.x - cam.vpLeft, 0, cam.frozenClientW);
  const anchorVpY = clamp(anchorClient.y - cam.vpTop, 0, cam.frozenClientH);
  const relX =
    fixedAnchorRel !== undefined && fixedAnchorRel !== null
      ? fixedAnchorRel.relX
      : cam.currW > 0
        ? clamp((anchorVpX - cam.currScreenX) / cam.currW, 0, 1)
        : 0.5;
  const relY =
    fixedAnchorRel !== undefined && fixedAnchorRel !== null
      ? fixedAnchorRel.relY
      : cam.currH > 0
        ? clamp((anchorVpY - cam.currScreenY) / cam.currH, 0, 1)
        : 0.5;

  const targetLayout = computeTargetZoomLayout(
    cam.vpOuterW,
    cam.vpOuterH,
    VIEWPORT_PADDING,
    getScrollbarThickness(),
    layout.stageWidth,
    layout.stageHeight,
    relX,
    relY,
    anchorVpX,
    anchorVpY,
    false
  );

  cam.currW = layout.stageWidth;
  cam.currH = layout.stageHeight;
  cam.currScreenX = targetLayout.targetScreenX;
  cam.currScreenY = targetLayout.targetScreenY;
  cam.targetScreenX = targetLayout.targetScreenX;
  cam.targetScreenY = targetLayout.targetScreenY;
  cam.targetClientW = targetLayout.targetClientW;
  cam.targetClientH = targetLayout.targetClientH;
  cam.targetScrollLeft = targetLayout.targetScrollLeft;
  cam.targetScrollTop = targetLayout.targetScrollTop;
  cam.targetFitsEntirely = targetLayout.targetFitsEntirely;

  pruneInvalidGlUploads();
  updateControls();

  if (drawCachedSpreadSlots(layout, false, dpr, maxFullPixels)) {
    pendingZoomRenderReason = null;
  } else {
    pendingZoomRenderReason = "zoom";
  }

  if (isWebGlActive()) {
    requestPdfWebGlRender();
  } else {
    const tx = cam.currScreenX - cam.baseScreenX;
    const ty = cam.currScreenY - cam.baseScreenY;
    const sx = cam.currW / cam.baseW;
    const sy = cam.currH / cam.baseH;
    activeStageEl.style.transform = `translate3d(${tx.toFixed(2)}px, ${ty.toFixed(2)}px, 0) scale(${sx.toFixed(6)}, ${sy.toFixed(6)})`;
  }
}

function cancelSmoothScroll(): void {
  const wasScrolling = smoothScrollRafId !== null || hasSmoothTarget;
  if (smoothScrollRafId !== null) {
    cancelAnimationFrame(smoothScrollRafId);
    smoothScrollRafId = null;
  }
  hasSmoothTarget = false;
  smoothScrollLastTs = 0;
  lastSmoothAppliedLeft = null;
  lastSmoothAppliedTop = null;
  if (wasScrolling) {
    scheduleGlUploadStep();
  }
}

function stepSmoothScrollLoop(now: number): void {
  smoothScrollRafId = null;
  if (!viewportEl || !isPdfActive()) {
    cancelSmoothScroll();
    return;
  }

  const dtSec =
    smoothScrollLastTs > 0 ? clamp((now - smoothScrollLastTs) / 1000, 0.001, 0.05) : 1 / 60;
  smoothScrollLastTs = now;

  const maxLeft = Math.max(0, viewportEl.scrollWidth - viewportEl.clientWidth);
  const maxTop = Math.max(0, viewportEl.scrollHeight - viewportEl.clientHeight);

  if (
    shouldCancelSmoothScrollForExternalChange({
      lastAppliedLeft: lastSmoothAppliedLeft,
      lastAppliedTop: lastSmoothAppliedTop,
      currentLeft: viewportEl.scrollLeft,
      currentTop: viewportEl.scrollTop,
    })
  ) {
    cancelSmoothScroll();
    return;
  }

  if (!hasSmoothTarget) {
    smoothTargetLeft = viewportEl.scrollLeft;
    smoothTargetTop = viewportEl.scrollTop;
    hasSmoothTarget = true;
  } else {
    smoothTargetLeft = clamp(smoothTargetLeft, 0, maxLeft);
    smoothTargetTop = clamp(smoothTargetTop, 0, maxTop);
  }

  if (activePanKeys.size > 0 && now - keyPanHoldStartAt >= KEY_PAN_HOLD_DELAY_MS) {
    let vx = 0;
    let vy = 0;
    if (activePanKeys.has("ArrowLeft")) vx -= 1;
    if (activePanKeys.has("ArrowRight")) vx += 1;
    if (activePanKeys.has("ArrowUp")) vy -= 1;
    if (activePanKeys.has("ArrowDown")) vy += 1;
    if (vx !== 0 || vy !== 0) {
      const mag = Math.hypot(vx, vy);
      const dist = KEY_PAN_HOLD_PX_PER_SEC * dtSec;
      smoothTargetLeft = clamp(smoothTargetLeft + (vx / mag) * dist, 0, maxLeft);
      smoothTargetTop = clamp(smoothTargetTop + (vy / mag) * dist, 0, maxTop);
      recordZoomOrPanInteraction();
    }
  }

  const blend = 1 - Math.exp(-22 * dtSec);
  const diffX = smoothTargetLeft - viewportEl.scrollLeft;
  const diffY = smoothTargetTop - viewportEl.scrollTop;
  const settleX = Math.abs(diffX) < 0.5;
  const settleY = Math.abs(diffY) < 0.5;

  const nextLeft = settleX ? smoothTargetLeft : viewportEl.scrollLeft + diffX * blend;
  const nextTop = settleY ? smoothTargetTop : viewportEl.scrollTop + diffY * blend;

  viewportEl.scrollLeft = nextLeft;
  viewportEl.scrollTop = nextTop;
  lastSmoothAppliedLeft = viewportEl.scrollLeft;
  lastSmoothAppliedTop = viewportEl.scrollTop;
  if (isContinuousMode()) {
    markContinuousScrollingActive();
    syncContinuousOverlayScrollbars();
  }
  if (isWebGlActive()) {
    cancelScheduledPdfWebGlRender();
    renderPdfWebGlScene({ scrollLeft: viewportEl.scrollLeft, scrollTop: viewportEl.scrollTop });
  }
  scheduleScrollSharpen();

  if (activePanKeys.size === 0 && settleX && settleY) {
    hasSmoothTarget = false;
    smoothScrollLastTs = 0;
    lastSmoothAppliedLeft = null;
    lastSmoothAppliedTop = null;
    finalizeGlPerfBurst("pan");
    scheduleGlUploadStep();
    if (isContinuousMode() && isDocOpen() && zoomCamera === null && fgInFlightCount === 0) {
      scheduleContinuousScrollRender(fitPage ? 24 : 80);
    }
    return;
  }

  smoothScrollRafId = requestAnimationFrame(stepSmoothScrollLoop);
}

function ensureSmoothScrollLoop(): void {
  if (smoothScrollRafId === null) {
    smoothScrollLastTs = 0;
    smoothScrollRafId = requestAnimationFrame(stepSmoothScrollLoop);
  }
}

function addSmoothScrollDelta(dx: number, dy: number): void {
  if (!viewportEl || !isPdfActive()) return;
  const maxLeft = Math.max(0, viewportEl.scrollWidth - viewportEl.clientWidth);
  const maxTop = Math.max(0, viewportEl.scrollHeight - viewportEl.clientHeight);
  if (maxLeft <= 0 && maxTop <= 0) return;

  if (!hasSmoothTarget || smoothScrollRafId === null) {
    smoothTargetLeft = viewportEl.scrollLeft;
    smoothTargetTop = viewportEl.scrollTop;
    hasSmoothTarget = true;
    lastSmoothAppliedLeft = null;
    lastSmoothAppliedTop = null;
  }
  smoothTargetLeft = clamp(smoothTargetLeft + dx, 0, maxLeft);
  smoothTargetTop = clamp(smoothTargetTop + dy, 0, maxTop);
  ensureSmoothScrollLoop();
}

function clearSuppressLinkClick(): void {
  if (suppressLinkClickTimer !== null) {
    window.clearTimeout(suppressLinkClickTimer);
    suppressLinkClickTimer = null;
  }
  suppressNextLinkClick = false;
}

function clearOverlaySyncTimer(): void {
  if (overlaySyncTimer !== null) {
    window.clearTimeout(overlaySyncTimer);
    overlaySyncTimer = null;
  }
}

function clearPendingTimers(): void {
  clearOverlaySyncTimer();
  clearContinuousTimers();
  if (wheelIdleTimer !== null) {
    window.clearTimeout(wheelIdleTimer);
    wheelIdleTimer = null;
  }
  if (resizeRafId !== null) {
    cancelAnimationFrame(resizeRafId);
    resizeRafId = null;
  }
  if (resizeRenderTimer !== null) {
    window.clearTimeout(resizeRenderTimer);
    resizeRenderTimer = null;
  }
  pendingZoomRenderReason = null;
  if (zoomRenderTimer !== null) {
    window.clearTimeout(zoomRenderTimer);
    zoomRenderTimer = null;
  }
  if (bgZoomPrewarmTimer !== null) {
    window.clearTimeout(bgZoomPrewarmTimer);
    bgZoomPrewarmTimer = null;
  }
  if (scrollSharpenTimer !== null) {
    window.clearTimeout(scrollSharpenTimer);
    scrollSharpenTimer = null;
  }
  if (bgPrerenderTimer !== null) {
    window.clearTimeout(bgPrerenderTimer);
    bgPrerenderTimer = null;
  }
  if (rustWarmTimer !== null) {
    window.clearTimeout(rustWarmTimer);
    rustWarmTimer = null;
  }
  clearPinchSettleTimer();
  statusIndicator.clearTimer();
  clearTextHoverTimer();
  setTextHoverReady(false);
  lastZoomStepAt = 0;
  cancelScheduledPdfWebGlRender();
  cancelZoomCamera(true);
  cancelSmoothScroll();
  activePanKeys.clear();
  touchPinchState = null;
  spaceKeyDown = false;
  spaceUsedForPan = false;
  panDrag = null;
  cancelOverlayScrollbarDrag();
  gesturePanning = false;
  pdfGestures.reset();
  clearSuppressLinkClick();
  updateViewportCursorClasses();
}

function updateControls(): void {
  const hasDoc = isDocOpen();
  const twoPage = getTwoPageMode();

  if (coverBtn) {
    if (!hasDoc) {
      setToolbarButtonDisabled(coverBtn, true);
      coverBtn.classList.remove("active");
      coverBtn.setAttribute("aria-pressed", "false");
      coverBtn.title = "Separate cover page";
    } else if (!twoPage) {
      setToolbarButtonDisabled(coverBtn, true);
      coverBtn.classList.remove("active");
      coverBtn.setAttribute("aria-pressed", "false");
      coverBtn.title = "Separate cover page is only available in double-page view";
    } else if (isPdfPageLandscape(0)) {
      setToolbarButtonDisabled(coverBtn, true);
      coverBtn.classList.add("active");
      coverBtn.setAttribute("aria-pressed", "true");
      coverBtn.title = "Cover page is landscape and always shown alone";
    } else if (!pdfHasPairableSpreads || pageCount < 2) {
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

  if (gutterBtn) {
    if (!hasDoc || !isCurrentPdfSpreadPaired()) {
      setToolbarButtonDisabled(gutterBtn, true);
      gutterBtn.classList.remove("active");
      gutterBtn.setAttribute("aria-pressed", "false");
      gutterBtn.title = hasDoc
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
    if (!hasDoc || !hasActiveToc()) {
      setToolbarButtonDisabled(tocBtn, true);
      tocBtn.classList.remove("active");
      tocBtn.setAttribute("aria-expanded", "false");
      tocBtn.title = "No table of contents in this file";
    } else {
      const drawerOpen = isTocOpen();
      setToolbarButtonDisabled(tocBtn, false);
      tocBtn.classList.toggle("active", drawerOpen);
      tocBtn.setAttribute("aria-expanded", String(drawerOpen));
      tocBtn.title = drawerOpen ? "Close table of contents (T)" : "Table of contents (T)";
    }
  }

  if (searchBtn) {
    if (!hasDoc) {
      setToolbarButtonDisabled(searchBtn, true);
      searchBtn.classList.remove("active");
      searchBtn.setAttribute("aria-expanded", "false");
      searchBtn.title = "Find in book (Ctrl+F)";
    } else {
      const barOpen = isSearchOpen();
      setToolbarButtonDisabled(searchBtn, false);
      searchBtn.classList.toggle("active", barOpen);
      searchBtn.setAttribute("aria-expanded", String(barOpen));
      searchBtn.title = barOpen ? "Close search (Esc)" : "Find in book (Ctrl+F)";
    }
  }

  if (pageInfoEl) {
    if (hasDoc) {
      const visible = getActiveDisplayPages();
      pageInfoEl.textContent = formatPageRangeLabel(visible, pageCount);
      const baseTitle =
        visible.length === 2
          ? `Pages ${visible[0] + 1}–${visible[1] + 1} of ${pageCount}`
          : `Page ${(visible[0] ?? 0) + 1} of ${pageCount}`;
      pageInfoEl.title = `${baseTitle} • Click or press Ctrl+G to jump`;
      updateActiveTocLocation({ visiblePageIndices: visible });
      updateActiveThumbnailLocation(visible);
    } else {
      pdfPageJump?.cancel(false);
      pageInfoEl.textContent = "0 / 0";
      pageInfoEl.removeAttribute("title");
    }
  }
  if (homeBtn) {
    const atFirstPage = isContinuousMode()
      ? !hasDoc || (currentPageIndex === 0 && (viewportEl?.scrollTop ?? 0) <= 2)
      : !hasDoc || !canStepSpreadInLayout(currentPageIndex, pdfSpreadLayout, -1);
    setToolbarButtonDisabled(homeBtn, atFirstPage);
    homeBtn.title = hasDoc && atFirstPage ? "Already on first page" : "Go to first page (Home)";
  }
  if (prevBtn) {
    prevBtn.disabled = isContinuousMode()
      ? !hasDoc || continuousActiveRowIndex <= 0
      : !hasDoc || !canStepSpreadInLayout(currentPageIndex, pdfSpreadLayout, -1);
  }
  if (nextBtn) {
    const rowCount = cachedContinuousLayout?.rows.length ?? pdfSpreadLayout.spreads.length;
    nextBtn.disabled = isContinuousMode()
      ? !hasDoc || continuousActiveRowIndex >= Math.max(0, rowCount - 1)
      : !hasDoc || !canStepSpreadInLayout(currentPageIndex, pdfSpreadLayout, 1);
  }
  if (reloadBtn) {
    reloadBtn.disabled = !hasDoc;
  }

  const displayScale = fitPage ? currentCssScale : manualZoom;
  if (zoomResetBtn) {
    zoomResetBtn.disabled = !hasDoc;
  }
  if (zoomResetLabelEl) {
    zoomResetLabelEl.textContent = `${Math.round(displayScale * 100)}%`;
  }
  if (zoomOutBtn) {
    zoomOutBtn.disabled = !hasDoc || displayScale <= MIN_MANUAL_ZOOM + 0.001;
  }
  if (zoomInBtn) {
    zoomInBtn.disabled = !hasDoc || displayScale >= MAX_MANUAL_ZOOM - 0.001;
  }
  if (fitBtn) {
    fitBtn.disabled = !hasDoc;
    fitBtn.classList.toggle("active", fitPage);
    fitBtn.setAttribute("aria-pressed", String(fitPage));
  }
  if (scrollModeBtn) {
    const continuous = isContinuousMode();
    scrollModeBtn.disabled = !hasDoc;
    scrollModeBtn.classList.toggle("active", continuous);
    scrollModeBtn.setAttribute("aria-pressed", String(continuous));
    scrollModeBtn.title = continuous
      ? "Continuous scroll: On (C)"
      : "Continuous scroll: Off (C)";
  }
  if (!hasDoc) {
    syncPageViewGroupControls(spreadGroupEl, false, "Page view");
  } else if (!pdfHasPairableSpreads) {
    syncPageViewGroupControls(spreadGroupEl, false, "This book has no portrait pages to pair");
  } else if (!isContinuousMode() && isCurrentPdfViewLandscape()) {
    syncPageViewGroupControls(
      spreadGroupEl,
      false,
      "Landscape pages are already displayed as a double page"
    );
  } else {
    syncPageViewGroupControls(spreadGroupEl, true);
  }
  updateViewportCursorClasses();
}

function clearAndHideRightSlot(): void {
  const rightSlot = slots[1];
  clearSlotPendingPaints(rightSlot);
  clearSlotViewportPatch(rightSlot);
  clearSlotInteractiveOverlays(rightSlot);
  rightSlot.searchLayerEl?.replaceChildren();
  rightSlot.drawnSurface = null;
  rightSlot.drawnPageIndex = -1;
  if (rightSlot.canvasEl) {
    rightSlot.canvasEl.width = 0;
    rightSlot.canvasEl.height = 0;
    rightSlot.canvasEl.style.width = "";
    rightSlot.canvasEl.style.height = "";
  }
  if (rightSlot.rootEl) {
    rightSlot.rootEl.hidden = true;
    rightSlot.rootEl.style.width = "";
    rightSlot.rootEl.style.height = "";
  }
}

function applySpreadStageGeometry(
  layout: ActiveSpreadLayout,
  options?: { preserveCenterOnResize?: boolean; skipWebGlRender?: boolean }
): void {
  // Never resize stage/slots under an active GPU zoom transform or while Continuous mode owns the viewport.
  if (zoomCamera !== null || isContinuousMode()) return;
  const widthCss = `${layout.stageWidth}px`;
  const heightCss = `${layout.stageHeight}px`;
  if (pageStageEl) {
    const uniformSpread =
      layout.isSpread &&
      layout.slots.length === 2 &&
      Math.abs(layout.slots[0].cssHeight - layout.slots[1].cssHeight) <= 1;
    pageStageEl.classList.toggle("is-spread", layout.isSpread);
    pageStageEl.classList.toggle("has-gutter", layout.isSpread && getBookGutterEnabled());
    // Use one shared outer shadow on equal-height spreads so the right page never casts a shadow onto the left page.
    pageStageEl.classList.toggle("is-uniform-spread", uniformSpread);
    if (pageStageEl.style.width !== widthCss) pageStageEl.style.width = widthCss;
    if (pageStageEl.style.height !== heightCss) pageStageEl.style.height = heightCss;
  }

  for (const slotLayout of layout.slots) {
    const slot = slots[slotLayout.slotIndex];
    const slotW = `${slotLayout.cssWidth}px`;
    const slotH = `${slotLayout.cssHeight}px`;
    if (slot.rootEl) {
      slot.rootEl.hidden = false;
      if (slot.rootEl.style.width !== slotW) slot.rootEl.style.width = slotW;
      if (slot.rootEl.style.height !== slotH) slot.rootEl.style.height = slotH;
    }
    if (slot.canvasEl && !isWebGlActive()) {
      if (slot.canvasEl.style.width !== slotW) slot.canvasEl.style.width = slotW;
      if (slot.canvasEl.style.height !== slotH) slot.canvasEl.style.height = slotH;
    }
  }

  if (layout.slots.length < 2) {
    clearAndHideRightSlot();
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
      pdfScrollTracker.applyAxesForResize(
        axes,
        layout.stageWidth,
        layout.stageHeight,
        VIEWPORT_PADDING
      );
    } else {
      pdfScrollTracker.applyAxesImmediate(axes);
    }
  }
  updateViewportCursorClasses();
  cachedSpreadLayout = layout;
  refreshCachedViewportMetrics();
  syncPdf2dSearchHighlights();
  if (!options?.skipWebGlRender && isWebGlActive()) {
    cancelScheduledPdfWebGlRender();
    renderPdfWebGlScene();
  }
}

function setSlotCssSize(slot: PdfSlotState, cssWidth: number, cssHeight: number): void {
  const slotW = `${cssWidth}px`;
  const slotH = `${cssHeight}px`;
  if (slot.rootEl) {
    slot.rootEl.hidden = false;
    if (slot.rootEl.style.width !== slotW) slot.rootEl.style.width = slotW;
    if (slot.rootEl.style.height !== slotH) slot.rootEl.style.height = slotH;
  }
  if (slot.canvasEl && !isWebGlActive()) {
    if (slot.canvasEl.style.width !== slotW) slot.canvasEl.style.width = slotW;
    if (slot.canvasEl.style.height !== slotH) slot.canvasEl.style.height = slotH;
  }
}

function commitSlotSurfacePixelsOnly(
  slot: PdfSlotState,
  pageIndex: number,
  surface: CachedPageSurface
): void {
  if (surface.kind === "webgl") {
    slot.drawnSurface = surface;
    slot.drawnPageIndex = pageIndex;
    return;
  }
  if (!slot.canvasEl) return;
  if (
    slot.drawnSurface === surface &&
    slot.canvasEl.width === surface.width &&
    slot.canvasEl.height === surface.height
  ) {
    slot.drawnPageIndex = pageIndex;
    return;
  }
  if (slot.canvasEl.width !== surface.width || slot.canvasEl.height !== surface.height) {
    slot.canvasEl.width = surface.width;
    slot.canvasEl.height = surface.height;
  }

  const ctx = slot.canvasEl.getContext("2d", { alpha: false });
  if (ctx) {
    ctx.drawImage(surface.bitmap, 0, 0);
    slot.drawnSurface = surface;
    slot.drawnPageIndex = pageIndex;
  }
}

function commitSlotSurfaceToCanvasNow(
  slot: PdfSlotState,
  pageIndex: number,
  surface: CachedPageSurface,
  cssWidth: number,
  cssHeight: number,
  skipStageGeometry = false,
  skipWebGlRender = false
): void {
  if (!isWebGlActive() && !slot.canvasEl) return;
  if (!skipStageGeometry && isDocOpen()) {
    applySpreadStageGeometry(computeActiveSpreadLayout(), { skipWebGlRender: true });
  }
  setSlotCssSize(slot, cssWidth, cssHeight);
  commitSlotSurfacePixelsOnly(slot, pageIndex, surface);
  if (!skipWebGlRender && isWebGlActive()) {
    renderPdfWebGlScene();
  }
}

function drawSurfaceToSlot(
  slot: PdfSlotState,
  pageIndex: number,
  surface: CachedPageSurface,
  cssWidth: number,
  cssHeight: number,
  skipStageGeometry = false,
  skipWebGlRender = false
): void {
  if (!isWebGlActive() && !slot.canvasEl) return;
  if (isDeferringHeavyPaint()) {
    if (surface.kind === "webgl" && isWebGlActive() && slot.drawnPageIndex === pageIndex) {
      const currPx = slot.drawnSurface ? slot.drawnSurface.width * slot.drawnSurface.height : 0;
      const nextPx = surface.width * surface.height;
      if (nextPx >= currPx) {
        slot.drawnSurface = surface;
      }
    }
    slot.pendingFullPaint = { surface, pageIndex, cssWidth, cssHeight };
    return;
  }
  slot.pendingFullPaint = null;
  commitSlotSurfaceToCanvasNow(
    slot,
    pageIndex,
    surface,
    cssWidth,
    cssHeight,
    skipStageGeometry,
    skipWebGlRender
  );
}

function commitSlotPatchToViewportCanvasNow(
  slot: PdfSlotState,
  packet: DecodedSurfacePacket,
  pageIndex: number,
  cssWidth: number,
  cssHeight: number,
  scaleKey: string,
  skipStageGeometry = false
): void {
  if (
    (!isWebGlActive() && !slot.viewportCanvasEl) ||
    packet.fullWidth <= 0 ||
    packet.fullHeight <= 0
  ) {
    closeSurfacePacket(packet);
    return;
  }

  const normRect: PdfGlClipRect = {
    x0: clamp(packet.px0 / packet.fullWidth, 0, 1),
    y0: clamp(packet.py0 / packet.fullHeight, 0, 1),
    x1: clamp((packet.px0 + packet.width) / packet.fullWidth, 0, 1),
    y1: clamp((packet.py0 + packet.height) / packet.fullHeight, 0, 1),
  };

  if (packet.surface.kind === "webgl") {
    if (slot.activeGlPatch) {
      pdfWebGl?.deleteTexture(slot.activeGlPatch.texture);
      slot.activeGlPatch = null;
    }
    slot.activeGlPatch = {
      texture: packet.surface.texture,
      width: packet.width,
      height: packet.height,
      normRect,
      byteSize: packet.byteSize,
    };
  } else if (slot.viewportCanvasEl) {
    const bitmap = packet.surface.bitmap;
    const bitmapCtx = getSlotViewportBitmapRenderer(slot);
    if (bitmapCtx) {
      // Zero-copy transfer hands GPU bitmap ownership straight to the compositor layer.
      bitmapCtx.transferFromImageBitmap(bitmap);
    } else {
      slot.viewportCanvasEl.width = packet.width;
      slot.viewportCanvasEl.height = packet.height;

      const ctx = slot.viewportCanvasEl.getContext("2d", { alpha: false });
      if (!ctx) {
        bitmap.close();
        return;
      }

      ctx.drawImage(bitmap, 0, 0);
      bitmap.close();
    }

    slot.viewportCanvasEl.style.left = `${(packet.px0 / packet.fullWidth) * 100}%`;
    slot.viewportCanvasEl.style.top = `${(packet.py0 / packet.fullHeight) * 100}%`;
    slot.viewportCanvasEl.style.width = `${(packet.width / packet.fullWidth) * 100}%`;
    slot.viewportCanvasEl.style.height = `${(packet.height / packet.fullHeight) * 100}%`;
    slot.viewportCanvasEl.hidden = false;
  }

  if (!skipStageGeometry && isDocOpen()) {
    applySpreadStageGeometry(computeActiveSpreadLayout(), { skipWebGlRender: true });
  }
  setSlotCssSize(slot, cssWidth, cssHeight);
  slot.activePatchPageIndex = pageIndex;
  slot.activePatchScaleKey = scaleKey;
  slot.activePatchClipRect = normRect;
  slot.pendingPatchClear = false;
  if (!skipStageGeometry && isWebGlActive()) {
    renderPdfWebGlScene();
  }
}

function drawPatchToSlotViewportCanvas(
  slot: PdfSlotState,
  packet: DecodedSurfacePacket,
  pageIndex: number,
  cssWidth: number,
  cssHeight: number,
  scaleKey: string,
  skipStageGeometry = false
): void {
  if (
    (!isWebGlActive() && !slot.viewportCanvasEl) ||
    packet.fullWidth <= 0 ||
    packet.fullHeight <= 0
  ) {
    closeSurfacePacket(packet);
    return;
  }
  if (isDeferringHeavyPaint()) {
    if (slot.pendingPatchPaint) {
      closeSurfacePacket(slot.pendingPatchPaint.packet);
    }
    slot.pendingPatchPaint = { packet, pageIndex, cssWidth, cssHeight, scaleKey };
    return;
  }
  if (slot.pendingPatchPaint) {
    closeSurfacePacket(slot.pendingPatchPaint.packet);
    slot.pendingPatchPaint = null;
  }
  commitSlotPatchToViewportCanvasNow(
    slot,
    packet,
    pageIndex,
    cssWidth,
    cssHeight,
    scaleKey,
    skipStageGeometry
  );
}

function flushPendingCanvasPaints(options?: {
  skipStageGeometry?: boolean;
  skipWebGlRender?: boolean;
}): void {
  if (isDeferringHeavyPaint()) return;

  if (isContinuousMode()) {
    if (pendingOverlaySync) {
      pendingOverlaySync = false;
      if (isDocOpen()) {
        const layout = getOrBuildContinuousLayout();
        let needsDeferredOverlayBuild = false;
        for (const pageIdx of continuousVisiblePages) {
          const mounted = continuousMountedSlots.get(pageIdx);
          const found = findContinuousSlotLayout(layout, pageIdx);
          if (!mounted || !found || found.slotLayout.cssWidth <= 0 || found.slotLayout.cssHeight <= 0) {
            continue;
          }
          if (mounted.renderedOverlayPage === pageIdx) {
            applyOverlayLayerScale(mounted, found.slotLayout.cssWidth, found.slotLayout.cssHeight);
          } else {
            needsDeferredOverlayBuild = true;
          }
        }
        if (needsDeferredOverlayBuild) {
          scheduleInteractiveOverlaySync(openedDocId);
        }
      }
    }
    if (!options?.skipWebGlRender && isWebGlActive()) {
      renderPdfWebGlScene();
    }
    return;
  }

  const dpr = window.devicePixelRatio || 1;
  const layout = isDocOpen() ? computeActiveSpreadLayout(dpr) : null;
  if (layout && !options?.skipStageGeometry) {
    applySpreadStageGeometry(layout, { skipWebGlRender: true });
  }

  const maxFullPixels = layout ? getMaxFullPagePixels(layout.isSpread) : maxSinglePagePixels;
  const shouldKeepExistingPatchUntilSharpen = (
    slot: PdfSlotState,
    slotLayout?: SpreadSlotLayout
  ): boolean => {
    if (!slotLayout || slot.activePatchPageIndex !== slotLayout.pageIndex || fitPage) {
      return false;
    }
    const fullDevicePixels =
      slotLayout.dims.width *
      slotLayout.cssScale *
      dpr *
      (slotLayout.dims.height * slotLayout.cssScale * dpr);
    if (fullDevicePixels <= maxFullPixels) {
      return false;
    }
    return pendingZoomRenderReason !== null || zoomRenderTimer !== null || fgInFlightCount > 0;
  };

  for (const slot of slots) {
    const slotLayout = layout?.slots.find((s) => s.slotIndex === slot.slotIndex);

    if (slot.pendingPatchClear && !slot.pendingPatchPaint) {
      slot.pendingPatchClear = false;
      clearSlotViewportPatch(slot);
    }

    if (slot.pendingFullPaint) {
      const nextFull = slot.pendingFullPaint;
      slot.pendingFullPaint = null;
      if (slotLayout && nextFull.pageIndex === slotLayout.pageIndex) {
        const sizeMatches =
          nextFull.cssWidth === slotLayout.cssWidth && nextFull.cssHeight === slotLayout.cssHeight;
        const currentPixels = slot.drawnSurface
          ? slot.drawnSurface.width * slot.drawnSurface.height
          : 0;
        const nextPixels = nextFull.surface.width * nextFull.surface.height;
        if (sizeMatches || nextPixels >= currentPixels) {
          commitSlotSurfaceToCanvasNow(
            slot,
            nextFull.pageIndex,
            nextFull.surface,
            slotLayout.cssWidth,
            slotLayout.cssHeight,
            true
          );
        } else {
          setSlotCssSize(slot, slotLayout.cssWidth, slotLayout.cssHeight);
        }
      }
    }

    if (slot.pendingPatchPaint) {
      const nextPatch = slot.pendingPatchPaint;
      slot.pendingPatchPaint = null;
      if (
        slotLayout &&
        nextPatch.pageIndex === slotLayout.pageIndex &&
        nextPatch.scaleKey === slotLayout.scaleKey
      ) {
        commitSlotPatchToViewportCanvasNow(
          slot,
          nextPatch.packet,
          nextPatch.pageIndex,
          slotLayout.cssWidth,
          slotLayout.cssHeight,
          nextPatch.scaleKey,
          true
        );
      } else {
        closeSurfacePacket(nextPatch.packet);
        if (
          slot.activePatchScaleKey &&
          (!slotLayout ||
            slot.activePatchPageIndex !== slotLayout.pageIndex ||
            slot.activePatchScaleKey !== slotLayout.scaleKey) &&
          !shouldKeepExistingPatchUntilSharpen(slot, slotLayout)
        ) {
          clearSlotViewportPatch(slot);
        }
      }
    } else if (
      slot.activePatchScaleKey &&
      (!slotLayout ||
        slot.activePatchPageIndex !== slotLayout.pageIndex ||
        slot.activePatchScaleKey !== slotLayout.scaleKey) &&
      !shouldKeepExistingPatchUntilSharpen(slot, slotLayout)
    ) {
      clearSlotViewportPatch(slot);
    }
  }

  if (pendingOverlaySync) {
    pendingOverlaySync = false;
    if (layout) {
      let needsDeferredOverlayBuild = false;
      for (const slotLayout of layout.slots) {
        if (slotLayout.cssWidth <= 0 || slotLayout.cssHeight <= 0) continue;
        const slot = slots[slotLayout.slotIndex];
        if (slot.renderedOverlayPage === slotLayout.pageIndex) {
          applySlotOverlayLayerScale(slot, slotLayout.cssWidth, slotLayout.cssHeight);
        } else {
          needsDeferredOverlayBuild = true;
        }
      }
      if (needsDeferredOverlayBuild && isDocOpen()) {
        scheduleInteractiveOverlaySync(openedDocId);
      }
    }
  }

  if (!options?.skipWebGlRender && isWebGlActive()) {
    renderPdfWebGlScene();
  }
}

function clearSlotCanvasPixels(
  slot: PdfSlotState,
  cssWidth: number,
  cssHeight: number,
  skipWebGlRender = false
): void {
  slot.pendingFullPaint = null;
  clearSlotViewportPatch(slot);
  setSlotCssSize(slot, cssWidth, cssHeight);
  slot.drawnSurface = null;
  slot.drawnPageIndex = -1;
  if (isWebGlActive()) {
    if (!skipWebGlRender) {
      renderPdfWebGlScene();
    }
    return;
  }
  if (!slot.canvasEl) return;
  const ctx = slot.canvasEl.getContext("2d", { alpha: false });
  if (ctx) {
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, slot.canvasEl.width, slot.canvasEl.height);
  }
}

function applyOverlayLayerScale(
  slot: Pick<
    PdfSlotState,
    | "textLayerEl"
    | "linkLayerEl"
    | "renderedOverlayBaseW"
    | "renderedOverlayBaseH"
    | "renderedOverlayScaleX"
    | "renderedOverlayScaleY"
  >,
  cssWidth: number,
  cssHeight: number
): void {
  if (slot.renderedOverlayBaseW <= 0 || slot.renderedOverlayBaseH <= 0) return;
  const scaleX = cssWidth / slot.renderedOverlayBaseW;
  const scaleY = cssHeight / slot.renderedOverlayBaseH;
  if (
    Math.abs(scaleX - slot.renderedOverlayScaleX) < 1e-6 &&
    Math.abs(scaleY - slot.renderedOverlayScaleY) < 1e-6
  ) {
    return;
  }

  slot.renderedOverlayScaleX = scaleX;
  slot.renderedOverlayScaleY = scaleY;
  const transform =
    Math.abs(scaleX - 1) < 1e-6 && Math.abs(scaleY - 1) < 1e-6
      ? ""
      : `scale(${scaleX.toFixed(6)}, ${scaleY.toFixed(6)})`;

  if (slot.textLayerEl) {
    slot.textLayerEl.style.transform = transform;
  }
  if (slot.linkLayerEl) {
    slot.linkLayerEl.style.transform = transform;
  }
}

function applySlotOverlayLayerScale(slot: PdfSlotState, cssWidth: number, cssHeight: number): void {
  applyOverlayLayerScale(slot, cssWidth, cssHeight);
}

function buildInteractiveLayerDom(
  textLayerEl: HTMLElement | null,
  linkLayerEl: HTMLElement | null,
  baseW: number,
  baseH: number,
  metadata: PageInteractiveMetadata
): void {
  if (textLayerEl) {
    textLayerEl.style.width = `${baseW}px`;
    textLayerEl.style.height = `${baseH}px`;

    const fragment = document.createDocumentFragment();
    for (const span of metadata.spans) {
      const boxHeightPx = span.height * baseH;
      const boxWidthPx = span.width * baseW;
      if (boxHeightPx < 1 || boxWidthPx < 0.5) continue;

      const el = document.createElement("span");
      el.className = "pdf-text-span";
      el.textContent = span.text;

      const fontSizePx = Math.max(1, boxHeightPx * 0.9);
      el.style.left = `${span.x * baseW}px`;
      el.style.top = `${span.y * baseH}px`;
      el.style.height = `${boxHeightPx}px`;
      el.style.fontSize = `${fontSizePx}px`;
      el.style.fontFamily = "sans-serif";

      if (measureCtx) {
        measureCtx.font = `${fontSizePx}px sans-serif`;
        const measured = measureCtx.measureText(span.text).width;
        if (measured > 0.5) {
          const scaleX = clamp(boxWidthPx / measured, 0.35, 3.0);
          el.style.transform = `scaleX(${scaleX.toFixed(4)})`;
        }
      }

      fragment.appendChild(el);
    }
    textLayerEl.replaceChildren(fragment);
  }

  if (linkLayerEl) {
    linkLayerEl.style.width = `${baseW}px`;
    linkLayerEl.style.height = `${baseH}px`;

    const fragment = document.createDocumentFragment();
    for (const link of metadata.links) {
      const el = document.createElement("a");
      el.className = "pdf-link-item";
      el.href = sanitizePdfLinkHref(link.uri);
      el.style.left = `${link.x * 100}%`;
      el.style.top = `${link.y * 100}%`;
      el.style.width = `${link.width * 100}%`;
      el.style.height = `${link.height * 100}%`;

      if (link.uri) {
        el.title = link.uri;
        el.dataset.pdfExternalUri = link.uri;
      } else if (link.targetPage !== null && link.targetPage !== undefined) {
        el.title = `Go to page ${link.targetPage + 1}`;
        el.dataset.pdfTargetPage = String(link.targetPage);
      }

      el.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();

        if (suppressNextLinkClick || pdfGestures.wasRecentSwipe()) {
          clearSuppressLinkClick();
          return;
        }

        // Don't accidentally trigger links when the user dragged to select text.
        const selected = window.getSelection()?.toString() ?? "";
        if (selected.length > 0) return;

        if (link.targetPage !== null && link.targetPage !== undefined) {
          void goToPdfPage(link.targetPage);
        } else if (link.uri) {
          void invoke("open_external_url", { url: link.uri }).catch((err) => {
            console.warn("Could not open PDF link:", err);
          });
        }
      });

      fragment.appendChild(el);
    }
    linkLayerEl.replaceChildren(fragment);
  }
}

function renderInteractiveLayersForSlot(
  slot: PdfSlotState,
  pageIndex: number,
  cssWidth: number,
  cssHeight: number
): void {
  if (!isDocOpen() || cssWidth <= 0 || cssHeight <= 0) {
    return;
  }
  const activePages = getActiveSpreadPages();
  if (activePages[slot.slotIndex] !== pageIndex) {
    return;
  }

  if (isDeferringHeavyPaint()) {
    pendingOverlaySync = true;
    return;
  }

  if (slot.renderedOverlayPage === pageIndex) {
    applySlotOverlayLayerScale(slot, cssWidth, cssHeight);
    return;
  }

  const metadata = pageMetadataCache.get(pageIndex);
  if (!metadata) {
    clearSlotInteractiveOverlays(slot);
    ensurePageMetadataLoaded(openedDocId, pageIndex);
    return;
  }

  const dims = getEstimatedPageDims(pageIndex);
  const baseW = Math.max(1, Math.round(dims.width * OVERLAY_BASE_MULTIPLIER));
  const baseH = Math.max(1, Math.round(dims.height * OVERLAY_BASE_MULTIPLIER));

  slot.renderedOverlayPage = pageIndex;
  slot.renderedOverlayBaseW = baseW;
  slot.renderedOverlayBaseH = baseH;
  slot.renderedOverlayScaleX = 0;
  slot.renderedOverlayScaleY = 0;

  buildInteractiveLayerDom(slot.textLayerEl, slot.linkLayerEl, baseW, baseH, metadata);
  applySlotOverlayLayerScale(slot, cssWidth, cssHeight);
}

function ensurePageMetadataLoaded(docId: number, pageIndex: number): void {
  if (!isDocOpen() || docId !== openedDocId || pageMetadataCache.has(pageIndex)) {
    return;
  }
  if (metadataInFlight.has(pageIndex)) {
    return;
  }

  let pending: Promise<void> | null = null;
  pending = invoke<PageInteractiveMetadata | null>("pdf_get_page_metadata", {
    docId,
    pageIndex,
  })
    .then((meta) => {
      if (!meta || docId !== openedDocId || docId !== activeDocId || meta.pageIndex !== pageIndex) {
        return;
      }

      while (pageMetadataCache.size >= MAX_METADATA_CACHED_PAGES) {
        const oldest = pageMetadataCache.keys().next().value;
        if (oldest === undefined) break;
        pageMetadataCache.delete(oldest);
      }
      pageMetadataCache.set(pageIndex, meta);

      if (isContinuousMode()) {
        const mounted = continuousMountedSlots.get(pageIndex);
        if (mounted) {
          renderContinuousSlotOverlays(
            mounted,
            pageIndex,
            mounted.drawnCssWidth,
            mounted.drawnCssHeight
          );
        }
      } else {
        const layout = computeActiveSpreadLayout();
        const slotLayout = layout.slots.find((s) => s.pageIndex === pageIndex);
        if (slotLayout) {
          renderInteractiveLayersForSlot(
            slots[slotLayout.slotIndex],
            pageIndex,
            slotLayout.cssWidth,
            slotLayout.cssHeight
          );
        }
      }
    })
    .catch((err) => {
      if (docId === openedDocId) {
        console.warn(`PDF text/link extraction failed on page ${pageIndex + 1}:`, err);
      }
    })
    .finally(() => {
      if (pending && metadataInFlight.get(pageIndex) === pending) {
        metadataInFlight.delete(pageIndex);
      }
      if (
        docId === openedDocId &&
        docId === activeDocId &&
        isDocOpen() &&
        metadataInFlight.size === 0 &&
        !isForegroundWorkActive() &&
        bgInFlightPages.size === 0
      ) {
        statusIndicator.scheduleMemoryRefresh(150);
      }
    });

  metadataInFlight.set(pageIndex, pending);
}

function applyImmediateCanvasSize(): number {
  cancelZoomCamera(false);

  if (isContinuousMode()) {
    const layout = computeContinuousLayoutSnapshot();
    currentCssScale = fitPage ? layout.effectiveFitScale : clamp(manualZoom, MIN_MANUAL_ZOOM, MAX_MANUAL_ZOOM);
    applyContinuousStageGeometry(layout);
    updateContinuousVisibleState({ deferOverlays: false });
    updateControls();
    return currentCssScale;
  }

  if (fitPage && viewportEl) {
    viewportEl.classList.add("is-fit-lock");
  }
  const layout = computeActiveSpreadLayout();
  currentCssScale = layout.effectiveFitScale;
  if (!fitPage) {
    currentCssScale = clamp(manualZoom, MIN_MANUAL_ZOOM, MAX_MANUAL_ZOOM);
  }

  applySpreadStageGeometry(layout);

  for (const slotLayout of layout.slots) {
    const slot = slots[slotLayout.slotIndex];
    if (slotLayout.scaleKey !== slot.activePatchScaleKey) {
      clearSlotViewportPatch(slot);
    }
    renderInteractiveLayersForSlot(
      slot,
      slotLayout.pageIndex,
      slotLayout.cssWidth,
      slotLayout.cssHeight
    );
  }

  updateControls();
  return currentCssScale;
}

type SlotClipResult =
  | { kind: "none" }
  | { kind: "offscreen" }
  | { kind: "clip"; rect: ViewportClipRect };

function getSlotViewportClip(
  slotOffsetX: number,
  slotOffsetY: number,
  slotW: number,
  slotH: number,
  stageW: number,
  stageH: number,
  marginFrac?: number
): SlotClipResult {
  if (!viewportEl || slotW <= 0 || slotH <= 0) {
    return { kind: "none" };
  }
  const vpW = zoomCamera ? zoomCamera.targetClientW : viewportEl.clientWidth;
  const vpH = zoomCamera ? zoomCamera.targetClientH : viewportEl.clientHeight;
  if (stageW <= vpW + 4 && stageH <= vpH + 4) {
    return { kind: "none" };
  }

  // Compute clip directly from destination layout offsets (safe during GPU zoom glides).
  const dpr = window.devicePixelRatio || 1;
  const effectiveMarginFrac = marginFrac ?? computeViewportPatchMarginFrac(vpW, vpH, dpr);
  const pad = VIEWPORT_PADDING / 2;
  const marginX = vpW * effectiveMarginFrac;
  const marginY = vpH * effectiveMarginFrac;
  const scrollLeft = zoomCamera ? zoomCamera.targetScrollLeft : viewportEl.scrollLeft;
  const scrollTop = zoomCamera ? zoomCamera.targetScrollTop : viewportEl.scrollTop;

  const visStageX0 =
    stageW + VIEWPORT_PADDING <= vpW ? -marginX : scrollLeft - pad - marginX;
  const visStageX1 =
    stageW + VIEWPORT_PADDING <= vpW ? stageW + marginX : scrollLeft - pad + vpW + marginX;
  const visStageY0 =
    stageH + VIEWPORT_PADDING <= vpH ? -marginY : scrollTop - pad - marginY;
  const visStageY1 =
    stageH + VIEWPORT_PADDING <= vpH ? stageH + marginY : scrollTop - pad + vpH + marginY;

  const x0 = clamp((visStageX0 - slotOffsetX) / slotW, 0, 1);
  const x1 = clamp((visStageX1 - slotOffsetX) / slotW, 0, 1);
  const y0 = clamp((visStageY0 - slotOffsetY) / slotH, 0, 1);
  const y1 = clamp((visStageY1 - slotOffsetY) / slotH, 0, 1);

  if (x1 <= x0 || y1 <= y0) {
    return { kind: "offscreen" };
  }
  return { kind: "clip", rect: { x0, y0, x1, y1 } };
}

function getDecodeWorkerForSlot(slot: DecodeWorkerSlot): Worker | null {
  if (slot.disabled || typeof Worker === "undefined") {
    return null;
  }
  if (slot.worker) {
    return slot.worker;
  }

  try {
    const worker = new Worker(new URL("./pdf-decode-worker.ts", import.meta.url), {
      type: "module",
    });
    worker.onmessage = (
      event: MessageEvent<{ id: number; packet: DecodedRenderPacket | null; error?: string }>
    ) => {
      const pending = slot.pendingJobs.get(event.data.id);
      if (!pending) {
        event.data.packet?.bitmap.close();
        return;
      }
      slot.pendingJobs.delete(event.data.id);
      if (event.data.error) {
        pending.reject(new Error(event.data.error));
      } else {
        pending.resolve(event.data.packet);
      }
    };
    worker.onerror = () => {
      slot.disabled = true;
      slot.worker?.terminate();
      slot.worker = null;
      for (const pending of slot.pendingJobs.values()) {
        pending.reject(new Error("Render decode worker stopped."));
      }
      slot.pendingJobs.clear();
    };
    slot.worker = worker;
    return worker;
  } catch {
    slot.disabled = true;
    return null;
  }
}

function terminateDecodeSlot(slot: DecodeWorkerSlot): void {
  if (slot.worker) {
    slot.worker.terminate();
    slot.worker = null;
  }
  for (const pending of slot.pendingJobs.values()) {
    pending.reject(new Error("Render decode worker closed."));
  }
  slot.pendingJobs.clear();
}

function terminateDecodeWorker(): void {
  terminateDecodeSlot(fgDecodeWorkerSlot);
  terminateDecodeSlot(bgDecodeWorkerSlot);
}

async function decodeRenderPacket(
  raw: ArrayBuffer,
  isForeground: boolean
): Promise<DecodedRenderPacket | null> {
  if (raw.byteLength < PDF_RENDER_PACKET_HEADER_BYTES) {
    return null;
  }

  const slot = isForeground ? fgDecodeWorkerSlot : bgDecodeWorkerSlot;
  const worker = getDecodeWorkerForSlot(slot);
  if (worker) {
    const id = ++nextDecodeJobId;
    return new Promise<DecodedRenderPacket | null>((resolve, reject) => {
      slot.pendingJobs.set(id, { resolve, reject });
      try {
        worker.postMessage({ id, raw }, [raw]);
      } catch (err) {
        slot.pendingJobs.delete(id);
        reject(err);
      }
    });
  }

  return decodePdfRenderPacket(raw);
}

async function invokeRenderSurface(params: {
  docId: number;
  jobId: number;
  pageIndex: number;
  cssScale: number;
  fitWidth: number | null;
  fitHeight: number | null;
  layoutMode?: PdfFitLayoutMode;
  fitKey?: string;
  dpr: number;
  isForeground: boolean;
  forceReload?: boolean;
  clip: ViewportClipRect | null;
  shouldDecode?: () => boolean;
}): Promise<DecodedSurfacePacket | null> {
  const raw = await invoke<ArrayBuffer>("pdf_render_page", {
    docId: params.docId,
    jobId: params.jobId,
    pageIndex: params.pageIndex,
    cssScale: params.cssScale,
    fitWidth: params.fitWidth,
    fitHeight: params.fitHeight,
    layoutMode: params.layoutMode ?? "single",
    dpr: params.dpr,
    isForeground: params.isForeground,
    forceReload: params.forceReload ?? false,
    clipX0: params.clip?.x0 ?? null,
    clipY0: params.clip?.y0 ?? null,
    clipX1: params.clip?.x1 ?? null,
    clipY1: params.clip?.y1 ?? null,
  });

  if (params.shouldDecode && !params.shouldDecode()) {
    return null;
  }

  if (isWebGlActive() && pdfWebGl) {
    const header = parsePdfRenderPacketHeader(raw);
    if (!header) {
      return null;
    }
    const generateMipmaps = shouldGenerateGlMipmaps(
      header.width,
      header.height,
      params.clip !== null
    );
    const rgba = new Uint8Array(raw, header.pixelByteOffset, header.byteSize);
    const uploaded = await uploadWebGlTexturePaced({
      rgba,
      width: header.width,
      height: header.height,
      generateMipmaps,
      isForeground: params.isForeground,
      pageIndex: params.pageIndex,
      fitKey: params.fitKey,
      shouldKeep: () =>
        params.docId === openedDocId &&
        params.docId === activeDocId &&
        (!params.shouldDecode || params.shouldDecode()),
    });
    if (uploaded) {
      if (params.isForeground) {
        lastGlUploadMs = uploaded.uploadMs;
      }
      return {
        surface: {
          kind: "webgl",
          texture: uploaded.texture,
          width: header.width,
          height: header.height,
          hasMipmaps: generateMipmaps,
        },
        width: header.width,
        height: header.height,
        fullWidth: header.fullWidth,
        fullHeight: header.fullHeight,
        pageDims: header.pageDims,
        cssScale: header.cssScale,
        px0: header.px0,
        py0: header.py0,
        byteSize: computeGlTextureByteSize(header.width, header.height, generateMipmaps),
      };
    }
    if (
      isWebGlActive() ||
      pdfWebGl?.isContextLost() ||
      params.docId !== openedDocId ||
      params.docId !== activeDocId ||
      (params.shouldDecode && !params.shouldDecode())
    ) {
      return null;
    }
  }

  const decoded = await decodeRenderPacket(raw, params.isForeground);
  if (!decoded) {
    return null;
  }
  return {
    surface: {
      kind: "bitmap",
      bitmap: decoded.bitmap,
      width: decoded.width,
      height: decoded.height,
    },
    width: decoded.width,
    height: decoded.height,
    fullWidth: decoded.fullWidth,
    fullHeight: decoded.fullHeight,
    pageDims: decoded.pageDims,
    cssScale: decoded.cssScale,
    px0: decoded.px0,
    py0: decoded.py0,
    byteSize: decoded.byteSize,
  };
}

function estimateFitEntryBytes(pageIndex: number, dpr: number): number {
  const dims = getEstimatedPageDims(pageIndex);
  const { bounds } = getFitParamsForPage(pageIndex, dpr);
  const cssScale = getFitPageScaleForBounds(dims, bounds);
  const w = Math.max(1, Math.ceil(dims.width * cssScale * dpr) + 1);
  const h = Math.max(1, Math.ceil(dims.height * cssScale * dpr) + 1);
  return isWebGlActive() ? computeGlTextureByteSize(w, h, shouldGenerateGlMipmaps(w, h, false)) : w * h * 4;
}

function hasWarmAheadRunway(dpr: number): boolean {
  const activeSet = new Set<number>(getActiveSpreadPages());
  const dir = isContinuousMode() ? continuousScrollDirection : lastTurnDirection;
  let checked = 0;
  for (let step = 1; step <= 4 && checked < 2; step += 1) {
    const idx = currentPageIndex + step * dir;
    if (idx < 0 || idx >= pageCount) break;
    if (activeSet.has(idx)) continue;
    checked += 1;
    if (!hasReusableFitCached(idx, dpr)) {
      return false;
    }
  }
  return true;
}

function getRemainingBgTurnQuietMs(dpr = window.devicePixelRatio || 1): number {
  if (lastPageTurnAt <= 0 || !isDocOpen()) {
    return 0;
  }
  const remaining = BG_TURN_QUIET_MS - (performance.now() - lastPageTurnAt);
  if (remaining <= 1) {
    return 0;
  }
  return hasWarmAheadRunway(dpr) ? remaining : 0;
}

function findNextPrerenderPageIndex(): number | null {
  if (!isDocOpen() || pageCount <= 1) return null;
  if (!fitPage && zoomCacheBytes + getContinuousPatchBytes() >= maxTotalWebviewCacheBytes) return null;

  const dpr = window.devicePixelRatio || 1;
  const continuous = isContinuousMode();
  const activeSet = new Set<number>(
    continuous && continuousVisiblePages.length > 0 ? continuousVisiblePages : getActiveSpreadPages()
  );
  const maxRadius =
    pageCount <= maxFitCachedPages
      ? pageCount
      : Math.min(pageCount, Math.floor(maxFitCachedPages * 0.45));

  let inFlightBytes = 0;
  for (const job of bgInFlightPages.values()) {
    inFlightBytes += job.estimatedBytes;
  }
  const effectiveFitByteCap = Math.min(
    maxFitCacheBytes,
    Math.max(0, maxTotalWebviewCacheBytes - zoomCacheBytes - getContinuousPatchBytes())
  );
  let protectedPages: Set<number> | null = null;
  let cachedEntries: PdfFitCachedEntryInfo[] | null = null;

  const dir = continuous ? continuousScrollDirection : lastTurnDirection;
  const canAddCandidate = (idx: number): boolean => {
    if (
      activeSet.has(idx) ||
      hasReusableFitCached(idx, dpr) ||
      bgInFlightPages.has(idx) ||
      rustWarmInFlightPages.has(idx)
    ) {
      return false;
    }
    const candidateBytes = estimateFitEntryBytes(idx, dpr);
    const atCapacity =
      baseFitCache.size + bgInFlightPages.size >= maxFitCachedPages ||
      fitCacheBytes + inFlightBytes + candidateBytes > effectiveFitByteCap;
    if (!atCapacity) {
      return true;
    }
    protectedPages ??= getProtectedPages();
    cachedEntries ??= Array.from(baseFitCache.values(), (entry) => ({
      pageIndex: entry.pageIndex,
      byteSize: entry.byteSize,
    }));
    return canPdfFitCandidateDisplace({
      candidatePage: idx,
      candidateBytes,
      cachedEntries,
      protectedPages,
      inFlightCount: bgInFlightPages.size,
      inFlightBytes,
      maxPages: maxFitCachedPages,
      maxBytes: effectiveFitByteCap,
      currentPageIndex,
      turnDirection: dir,
    });
  };

  if (continuous && cachedContinuousLayout) {
    const win = continuousVisibleWindow;
    const aheadStart = dir > 0 ? win.visibleEndRow + 1 : win.visibleStartRow - 1;
    const aheadEnd = dir > 0 ? win.overscanEndRow : win.overscanStartRow;
    for (let r = aheadStart; dir > 0 ? r <= aheadEnd : r >= aheadEnd; r += dir) {
      const row = cachedContinuousLayout.rows[r];
      if (!row) continue;
      for (const idx of row.pages) {
        if (canAddCandidate(idx)) return idx;
      }
    }
  }

  const priorityOffsets = [1, 2, 3, 4, -1, -2, 5, 6, 7, 8, 9, 10].map((o) => o * dir);

  for (const offset of priorityOffsets) {
    const idx = currentPageIndex + offset;
    if (idx < 0 || idx >= pageCount) continue;
    if (canAddCandidate(idx)) {
      return idx;
    }
  }

  // Keep filling outward in strict rank order: all ahead pages first, then behind-tail pages.
  for (let dist = 11; dist < maxRadius; dist++) {
    const ahead = currentPageIndex + dist * dir;
    if (ahead >= 0 && ahead < pageCount && canAddCandidate(ahead)) {
      return ahead;
    }
  }

  for (let dist = 3; dist < maxRadius; dist++) {
    const behind = currentPageIndex - dist * dir;
    if (behind >= 0 && behind < pageCount && canAddCandidate(behind)) {
      return behind;
    }
  }

  return null;
}

function getBgIdleDelayMs(): number {
  return bgPrerenderConcurrency > 1 ? BG_CONCURRENT_IDLE_DELAY_MS : BG_IDLE_DELAY_MS;
}

function getBgYieldMs(): number {
  return bgPrerenderConcurrency > 1 ? BG_CONCURRENT_YIELD_MS : BG_STEP_YIELD_MS;
}

function maybeScheduleRustWarm(delayMs: number): void {
  if (
    isWebGlActive() &&
    bgPrerenderConcurrency > 1 &&
    rustWarmTimer === null &&
    bgInFlightPages.size + rustWarmInFlightPages.size < bgPrerenderConcurrency
  ) {
    scheduleRustWarmPrerender(delayMs);
  }
}

function scheduleBackgroundPrerender(delayMs = getBgIdleDelayMs()): void {
  if (bgPrerenderTimer !== null) {
    window.clearTimeout(bgPrerenderTimer);
    bgPrerenderTimer = null;
  }
  if (!isDocOpen()) return;
  bgPrerenderTimer = window.setTimeout(() => {
    bgPrerenderTimer = null;
    pumpBackgroundPrerender();
  }, delayMs);
}

function pumpBackgroundPrerender(): void {
  const effectiveBgConcurrency = isWebGlActive()
    ? Math.min(bgPrerenderConcurrency, MAX_WEBGL_BG_IN_FLIGHT)
    : bgPrerenderConcurrency;
  if (
    bgInFlightPages.size >= effectiveBgConcurrency ||
    (bgPrerenderConcurrency <= 1 && fgInFlightCount > 0) ||
    !isDocOpen()
  ) {
    return;
  }

  const idleDelayMs = getBgIdleDelayMs();
  const yieldMs = getBgYieldMs();
  // With a multi-worker pool, only pause background pre-rendering during active zoom/pan,
  // never on normal page flips so the ahead runway keeps filling smoothly.
  const idleSinceTs = bgPrerenderConcurrency > 1 ? lastZoomOrPanAt : lastUserInteractionAt;
  const idleElapsed = performance.now() - idleSinceTs;
  if (
    panDrag !== null ||
    zoomCamera !== null ||
    zoomAnimRafId !== null ||
    smoothScrollRafId !== null ||
    activePanKeys.size > 0 ||
    idleElapsed < idleDelayMs
  ) {
    const waitMs = Math.max(yieldMs, Math.ceil(idleDelayMs - idleElapsed));
    scheduleBackgroundPrerender(waitMs);
    return;
  }

  const turnQuietMs = getRemainingBgTurnQuietMs(window.devicePixelRatio || 1);
  if (turnQuietMs > 0) {
    maybeScheduleRustWarm(yieldMs);
    scheduleBackgroundPrerender(Math.max(yieldMs, Math.ceil(turnQuietMs)));
    return;
  }

  // Cap queued WebGL background transfers at 2 so 30 MB RGBA responses never flood the UI/GPU.
  const maxQueuedBgUploads = 2;
  if (isWebGlActive() && bgGlUploadQueue.length >= maxQueuedBgUploads) {
    maybeScheduleRustWarm(yieldMs);
    scheduleBackgroundPrerender(24);
    return;
  }

  let launchedAny = false;
  while (bgInFlightPages.size < effectiveBgConcurrency) {
    const targetPage = findNextPrerenderPageIndex();
    if (targetPage === null) {
      break;
    }

    launchedAny = true;
    const docId = openedDocId;
    const dims = getEstimatedPageDims(targetPage);
    const dpr = window.devicePixelRatio || 1;
    const { layoutMode, bounds, fitKey } = getFitParamsForPage(targetPage, dpr);
    const cssScale = getFitPageScaleForBounds(dims, bounds);
    const jobId = ++nextJobId;

    const estimatedBytes = estimateFitEntryBytes(targetPage, dpr);
    const job: BgPrerenderJob = {
      fitKey,
      estimatedBytes,
      promise: Promise.resolve(),
    };

    const promise = invokeRenderSurface({
      docId,
      jobId,
      pageIndex: targetPage,
      cssScale,
      fitWidth: bounds.width,
      fitHeight: bounds.height,
      layoutMode,
      fitKey,
      dpr,
      isForeground: false,
      clip: null,
    })
      .then((packet) => {
        if (!packet) return;
        if (
          docId !== openedDocId ||
          docId !== activeDocId ||
          (packet.surface.kind === "webgl" && !isWebGlActive())
        ) {
          closeSurfacePacket(packet);
          return;
        }

        setPdfPageDims(targetPage, packet.pageDims);
        const { cssWidth, cssHeight } = computeDisplayCssSize(
          packet.pageDims,
          packet.cssScale,
          true,
          bounds
        );

        const entry: CachedPageRender = {
          pageIndex: targetPage,
          scaleKey: fitKey,
          cssScale: packet.cssScale,
          surface: packet.surface,
          cssWidth,
          cssHeight,
          pageDims: packet.pageDims,
          byteSize: packet.byteSize,
        };
        storeBaseFitRender(entry);

        if (fitPage && fgInFlightCount === 0) {
          if (isContinuousMode()) {
            if (continuousVisiblePages.includes(targetPage)) {
              const mounted = continuousMountedSlots.get(targetPage);
              const found = cachedContinuousLayout
                ? findContinuousSlotLayout(cachedContinuousLayout, targetPage)
                : null;
              if (isWebGlActive()) {
                requestPdfWebGlRender();
              } else if (mounted && found) {
                paintContinuousSlot2d(
                  mounted,
                  found.slotLayout,
                  dpr,
                  getMaxFullPagePixels(found.row.isSpread)
                );
              }
              if (mounted && found) {
                renderContinuousSlotOverlays(
                  mounted,
                  targetPage,
                  found.slotLayout.cssWidth,
                  found.slotLayout.cssHeight
                );
              }
              ensurePageMetadataLoaded(docId, targetPage);
              updateControls();
            }
          } else {
            const layout = computeActiveSpreadLayout(dpr);
            const slotLayout = layout.slots.find((s) => s.pageIndex === targetPage);
            if (slotLayout && fitKey === slotLayout.fitKey) {
              const slot = slots[slotLayout.slotIndex];
              currentCssScale = layout.effectiveFitScale;
              clearSlotViewportPatch(slot);
              drawSurfaceToSlot(
                slot,
                targetPage,
                entry.surface,
                slotLayout.cssWidth,
                slotLayout.cssHeight
              );
              renderInteractiveLayersForSlot(
                slot,
                targetPage,
                slotLayout.cssWidth,
                slotLayout.cssHeight
              );
              ensurePageMetadataLoaded(docId, targetPage);
              updateControls();
            }
          }
        }
      })
      .catch((err) => {
        if (docId === openedDocId) {
          console.warn(`Background PDF pre-render failed on page ${targetPage + 1}:`, err);
        }
      })
      .finally(() => {
        promotedBgFitKeys.delete(`${targetPage}:${fitKey}`);
        if (bgInFlightPages.get(targetPage) === job) {
          bgInFlightPages.delete(targetPage);
        }
        if (
          docId === openedDocId &&
          docId === activeDocId &&
          isDocOpen() &&
          (bgPrerenderConcurrency > 1 || fgInFlightCount === 0)
        ) {
          const now = performance.now();
          if (fgInFlightCount === 0 && now - lastBgRamRefreshAt >= 1200) {
            lastBgRamRefreshAt = now;
            statusIndicator.refreshMemory();
          }
          scheduleBackgroundPrerender(yieldMs);
        }
      });

    job.promise = promise;
    bgInFlightPages.set(targetPage, job);
  }

  maybeScheduleRustWarm(yieldMs);
  if (hasWarmAheadRunway(window.devicePixelRatio || 1)) {
    scheduleCurrentPageZoomPrewarm();
  }

  if (
    !launchedAny &&
    bgInFlightPages.size === 0 &&
    rustWarmInFlightPages.size === 0 &&
    !isForegroundWorkActive()
  ) {
    scheduleCurrentPageZoomPrewarm();
    if (bgZoomPrewarmInFlight.size === 0) {
      statusIndicator.scheduleMemoryRefresh(150);
    }
  }
}

function findNextRustWarmPageIndex(dpr: number): number | null {
  if (!isDocOpen() || pageCount <= 1 || bgPrerenderConcurrency <= 1 || !isWebGlActive()) {
    return null;
  }
  const continuous = isContinuousMode();
  const activeSet = new Set<number>(
    continuous && continuousVisiblePages.length > 0 ? continuousVisiblePages : getActiveSpreadPages()
  );
  const dir = continuous ? continuousScrollDirection : lastTurnDirection;
  for (const rawOffset of RUST_WARM_OFFSETS) {
    const idx = currentPageIndex + rawOffset * dir;
    if (idx < 0 || idx >= pageCount) continue;
    if (
      activeSet.has(idx) ||
      hasReusableFitCached(idx, dpr) ||
      bgInFlightPages.has(idx) ||
      rustWarmInFlightPages.has(idx)
    ) {
      continue;
    }
    const { fitKey } = getFitParamsForPage(idx, dpr);
    if (rustWarmedFitKeys.has(`${idx}:${fitKey}`)) {
      continue;
    }
    return idx;
  }
  return null;
}

function recordRustWarmedFitKey(token: string): void {
  if (rustWarmedFitKeys.has(token)) {
    rustWarmedFitKeys.delete(token);
  }
  while (rustWarmedFitKeys.size >= MAX_TRACKED_WARMED_FIT_KEYS) {
    const oldest = rustWarmedFitKeys.keys().next().value;
    if (oldest === undefined) break;
    rustWarmedFitKeys.delete(oldest);
  }
  rustWarmedFitKeys.add(token);
}

function scheduleRustWarmPrerender(delayMs = getBgYieldMs()): void {
  if (rustWarmTimer !== null) {
    window.clearTimeout(rustWarmTimer);
    rustWarmTimer = null;
  }
  if (!isDocOpen() || bgPrerenderConcurrency <= 1 || !isWebGlActive()) return;
  rustWarmTimer = window.setTimeout(() => {
    rustWarmTimer = null;
    pumpRustWarmPrerender();
  }, delayMs);
}

function pumpRustWarmPrerender(): void {
  if (!isDocOpen() || bgPrerenderConcurrency <= 1 || !isWebGlActive()) {
    return;
  }
  const yieldMs = getBgYieldMs();
  const zoomPanElapsed = performance.now() - lastZoomOrPanAt;
  if (
    panDrag !== null ||
    zoomCamera !== null ||
    zoomAnimRafId !== null ||
    smoothScrollRafId !== null ||
    activePanKeys.size > 0 ||
    zoomPanElapsed < BG_CONCURRENT_IDLE_DELAY_MS
  ) {
    const waitMs = Math.max(yieldMs, Math.ceil(BG_CONCURRENT_IDLE_DELAY_MS - zoomPanElapsed));
    scheduleRustWarmPrerender(waitMs);
    return;
  }

  const dpr = window.devicePixelRatio || 1;
  while (bgInFlightPages.size + rustWarmInFlightPages.size < bgPrerenderConcurrency) {
    const targetPage = findNextRustWarmPageIndex(dpr);
    if (targetPage === null) {
      break;
    }
    const docId = openedDocId;
    const { layoutMode, bounds, fitKey } = getFitParamsForPage(targetPage, dpr);
    const job: RustWarmJob = {
      fitKey,
      promise: Promise.resolve(),
    };
    const promise = invoke<boolean>("pdf_warm_fit_page", {
      docId,
      pageIndex: targetPage,
      fitWidth: bounds.width,
      fitHeight: bounds.height,
      layoutMode,
      dpr,
    })
      .then(() => {
        if (docId === openedDocId && docId === activeDocId) {
          recordRustWarmedFitKey(`${targetPage}:${fitKey}`);
        }
      })
      .catch(() => {
        if (docId === openedDocId && docId === activeDocId) {
          recordRustWarmedFitKey(`${targetPage}:${fitKey}`);
        }
      })
      .finally(() => {
        if (rustWarmInFlightPages.get(targetPage) === job) {
          rustWarmInFlightPages.delete(targetPage);
        }
        if (docId === openedDocId && docId === activeDocId && isDocOpen()) {
          scheduleRustWarmPrerender(yieldMs);
          if (bgInFlightPages.size < MAX_WEBGL_BG_IN_FLIGHT && bgPrerenderTimer === null) {
            scheduleBackgroundPrerender(yieldMs);
          }
          if (
            bgInFlightPages.size === 0 &&
            rustWarmInFlightPages.size === 0 &&
            bgZoomPrewarmInFlight.size === 0 &&
            !isForegroundWorkActive()
          ) {
            statusIndicator.scheduleMemoryRefresh(150);
          }
        }
      });
    job.promise = promise;
    rustWarmInFlightPages.set(targetPage, job);
  }
}

function hasZoomRenderAtOrAbove(pageIndex: number, targetScale: number, dpr: number): boolean {
  const dims = getEstimatedPageDims(pageIndex);
  const neededW = Math.max(1, Math.round(dims.width * targetScale * dpr));
  const neededH = Math.max(1, Math.round(dims.height * targetScale * dpr));
  for (const entry of zoomRenderCache.values()) {
    if (
      entry.pageIndex === pageIndex &&
      entry.surface.width + 1 >= neededW &&
      entry.surface.height + 1 >= neededH
    ) {
      return true;
    }
  }
  return false;
}

function scheduleCurrentPageZoomPrewarm(delayMs = BG_ZOOM_PREWARM_IDLE_MS): void {
  if (bgZoomPrewarmTimer !== null) {
    window.clearTimeout(bgZoomPrewarmTimer);
    bgZoomPrewarmTimer = null;
  }
  if (!isDocOpen() || !isWebGlActive() || bgPrerenderConcurrency <= 1) {
    return;
  }
  bgZoomPrewarmTimer = window.setTimeout(() => {
    bgZoomPrewarmTimer = null;
    pumpCurrentPageZoomPrewarm();
  }, delayMs);
}

function pumpCurrentPageZoomPrewarm(): void {
  if (
    !isDocOpen() ||
    !isWebGlActive() ||
    !fitPage ||
    bgPrerenderConcurrency <= 1 ||
    fgInFlightCount > 0 ||
    isDeferringHeavyPaint() ||
    smoothScrollRafId !== null ||
    activePanKeys.size > 0 ||
    overlayScrollbarDrag !== null ||
    continuousScrollActive ||
    bgZoomPrewarmInFlight.size > 0
  ) {
    return;
  }

  const dpr = window.devicePixelRatio || 1;
  if (!hasWarmAheadRunway(dpr)) {
    return;
  }

  const idleSinceTs = Math.max(lastPageTurnAt, lastZoomOrPanAt);
  const idleElapsed = performance.now() - idleSinceTs;
  if (idleElapsed < BG_ZOOM_PREWARM_IDLE_MS) {
    const waitMs = Math.max(getBgYieldMs(), Math.ceil(BG_ZOOM_PREWARM_IDLE_MS - idleElapsed));
    scheduleCurrentPageZoomPrewarm(waitMs);
    return;
  }

  const docId = openedDocId;
  const continuous = isContinuousMode();
  let targetSlots: Array<{ pageIndex: number; dims: PageDimensions; fitScale: number }>;
  let isSpread: boolean;
  if (continuous) {
    const layout = getOrBuildContinuousLayout(dpr);
    const activeRow = layout.rows[continuousActiveRowIndex];
    if (!activeRow) return;
    targetSlots = activeRow.slots;
    isSpread = activeRow.isSpread;
  } else {
    const layout = computeActiveSpreadLayout(dpr);
    targetSlots = layout.slots;
    isSpread = layout.isSpread;
  }
  const maxFullPixels = getPrewarmMaxFullPagePixels(isSpread);
  const isPageStillVisible = (pageIdx: number): boolean =>
    continuous
      ? continuousVisiblePages.includes(pageIdx)
      : getActiveSpreadPages().includes(pageIdx);

  for (const slotLayout of targetSlots) {
    const prewarmScale = computePdfCurrentPagePrewarmScale({
      pageWidth: slotLayout.dims.width,
      pageHeight: slotLayout.dims.height,
      fitScale: slotLayout.fitScale,
      dpr,
      maxFullPixels,
      systemRamBytes,
      isSpread,
    });
    if (prewarmScale === null) continue;
    if (hasZoomRenderAtOrAbove(slotLayout.pageIndex, prewarmScale, dpr)) continue;

    const targetPage = slotLayout.pageIndex;
    const scaleKey = makeScaleKey(prewarmScale, dpr);
    const attemptToken = `${targetPage}:${scaleKey}`;
    if (attemptedZoomPrewarmTokens.has(attemptToken)) continue;
    attemptedZoomPrewarmTokens.add(attemptToken);
    const uploadToken = `prewarm:${scaleKey}`;

    const job: BgZoomPrewarmJob = {
      cssScale: prewarmScale,
      dpr,
      scaleKey,
      uploadToken,
      promise: Promise.resolve(),
    };

    const promise = invoke<ArrayBuffer>("pdf_prerender_zoom_page", {
      docId,
      pageIndex: targetPage,
      cssScale: prewarmScale,
      dpr,
    })
      .then(async (raw) => {
        if (
          docId !== openedDocId ||
          docId !== activeDocId ||
          !isWebGlActive() ||
          raw.byteLength < PDF_RENDER_PACKET_HEADER_BYTES
        ) {
          return;
        }
        if (!isPageStillVisible(targetPage)) {
          return;
        }

        const header = parsePdfRenderPacketHeader(raw);
        if (!header) {
          return;
        }

        const rgba = new Uint8Array(raw, header.pixelByteOffset, header.byteSize);
        const uploaded = await uploadWebGlTexturePaced({
          rgba,
          width: header.width,
          height: header.height,
          generateMipmaps: false,
          isForeground: false,
          pageIndex: targetPage,
          fitKey: uploadToken,
          shouldKeep: () =>
            docId === openedDocId &&
            docId === activeDocId &&
            isWebGlActive() &&
            isPageStillVisible(targetPage),
        });
        if (!uploaded) {
          return;
        }

        if (
          docId !== openedDocId ||
          docId !== activeDocId ||
          !isWebGlActive() ||
          !isPageStillVisible(targetPage)
        ) {
          pdfWebGl?.deleteTexture(uploaded.texture);
          return;
        }

        setPdfPageDims(targetPage, header.pageDims);
        const actualSize = computeDisplayCssSize(header.pageDims, header.cssScale, false);
        storeZoomRender({
          pageIndex: targetPage,
          scaleKey: makeScaleKey(header.cssScale, dpr),
          cssScale: header.cssScale,
          surface: {
            kind: "webgl",
            texture: uploaded.texture,
            width: header.width,
            height: header.height,
            hasMipmaps: false,
          },
          cssWidth: actualSize.cssWidth,
          cssHeight: actualSize.cssHeight,
          pageDims: header.pageDims,
          byteSize: computeGlTextureByteSize(header.width, header.height, false),
          autoPrewarmed: true,
        });
      })
      .catch(() => {
        // Current-page zoom prewarm is best-effort and must never surface an error banner.
      })
      .finally(() => {
        promotedBgFitKeys.delete(`${targetPage}:${uploadToken}`);
        if (bgZoomPrewarmInFlight.get(targetPage) === job) {
          bgZoomPrewarmInFlight.delete(targetPage);
        }
        if (docId === openedDocId && docId === activeDocId && isDocOpen()) {
          if (fgInFlightCount === 0 && !isDeferringHeavyPaint()) {
            scheduleCurrentPageZoomPrewarm(getBgYieldMs());
          }
          if (
            bgInFlightPages.size === 0 &&
            rustWarmInFlightPages.size === 0 &&
            bgZoomPrewarmInFlight.size === 0 &&
            !isForegroundWorkActive()
          ) {
            statusIndicator.scheduleMemoryRefresh(150);
          }
        }
      });

    job.promise = promise;
    bgZoomPrewarmInFlight.set(targetPage, job);
    break;
  }
}

interface ForegroundSlotPlan {
  slotLayout: SpreadSlotLayout;
  renderCssScale: number;
  tierKey: string;
  fullDevicePixels: number;
  needsViewportPatch: boolean;
  clipResult: SlotClipResult;
}

function buildForegroundSlotPlans(
  layout: ActiveSpreadLayout,
  isFit: boolean,
  dpr: number,
  maxFullPixels: number
): ForegroundSlotPlan[] {
  return layout.slots.map((slotLayout) => {
    const renderCssScale = isFit
      ? slotLayout.cssScale
      : getZoomCacheTierScale(slotLayout.dims, slotLayout.cssScale, dpr, maxFullPixels);
    const fullDevicePixels =
      slotLayout.dims.width *
      slotLayout.cssScale *
      dpr *
      (slotLayout.dims.height * slotLayout.cssScale * dpr);
    const needsViewportPatch = !isFit && fullDevicePixels > maxFullPixels;
    const clipResult = needsViewportPatch
      ? getSlotViewportClip(
          slotLayout.offsetX,
          slotLayout.offsetY,
          slotLayout.cssWidth,
          slotLayout.cssHeight,
          layout.stageWidth,
          layout.stageHeight
        )
      : ({ kind: "none" } as SlotClipResult);
    const tierKey = isFit ? slotLayout.fitKey : makeScaleKey(renderCssScale, dpr);
    return {
      slotLayout,
      renderCssScale,
      tierKey,
      fullDevicePixels,
      needsViewportPatch,
      clipResult,
    };
  });
}

function drawCachedSpreadSlots(
  layout: ActiveSpreadLayout,
  isFit: boolean,
  dpr: number,
  maxFullPixels: number,
  ensureMetadataDocId = 0
): boolean {
  let allCached = layout.slots.length > 0;
  for (const slotLayout of layout.slots) {
    if (tryDrawCachedSlotRender(slotLayout, isFit, dpr, maxFullPixels)) {
      if (ensureMetadataDocId > 0) {
        ensurePageMetadataLoaded(ensureMetadataDocId, slotLayout.pageIndex);
      }
    } else {
      allCached = false;
    }
  }
  return allCached;
}

type JoinBgFitResult =
  | { handled: true }
  | {
      handled: false;
      slotPlans: ForegroundSlotPlan[];
      uncachedPlans: ForegroundSlotPlan[];
      activePages: number[];
    };

/** Joins matching background Fit renders so foreground turns never duplicate worker decodes. */
async function tryJoinInFlightBgFitRenders(params: {
  docId: number;
  pageIndex: number;
  initialTwoPage: boolean;
  initialLayoutVersion: number;
  dpr: number;
  reason: RenderReason;
  deferOverlays: boolean;
  slotPlans: ForegroundSlotPlan[];
  uncachedPlans: ForegroundSlotPlan[];
  activePages: number[];
}): Promise<JoinBgFitResult> {
  const { docId, pageIndex, initialTwoPage, initialLayoutVersion, dpr, reason, deferOverlays } = params;
  let { slotPlans, uncachedPlans, activePages } = params;

  const matchingBgPromises: Promise<void>[] = [];
  for (const plan of uncachedPlans) {
    const bgJob = bgInFlightPages.get(plan.slotLayout.pageIndex);
    if (bgJob && bgJob.fitKey === plan.slotLayout.fitKey) {
      promoteBgGlUpload(plan.slotLayout.pageIndex, plan.slotLayout.fitKey);
      matchingBgPromises.push(bgJob.promise);
      continue;
    }
    const warmJob = rustWarmInFlightPages.get(plan.slotLayout.pageIndex);
    if (warmJob && warmJob.fitKey === plan.slotLayout.fitKey) {
      matchingBgPromises.push(warmJob.promise);
    }
  }

  if (matchingBgPromises.length === 0) {
    return { handled: false, slotPlans, uncachedPlans, activePages };
  }

  fgInFlightCount += 1;
  const representativePlan = uncachedPlans[0];
  statusIndicator.set(
    "loading",
    formatForegroundStatus(
      reason,
      activePages,
      representativePlan.slotLayout.cssScale,
      representativePlan.renderCssScale,
      true,
      false
    )
  );
  try {
    await Promise.all(matchingBgPromises);
  } finally {
    if (docId === openedDocId && docId === activeDocId) {
      fgInFlightCount = Math.max(0, fgInFlightCount - 1);
    }
  }

  if (
    !isDocOpen() ||
    docId !== openedDocId ||
    docId !== activeDocId ||
    pageIndex !== currentPageIndex ||
    getTwoPageMode() !== initialTwoPage ||
    pdfSpreadLayoutVersion !== initialLayoutVersion
  ) {
    if (
      docId === openedDocId &&
      docId === activeDocId &&
      fgInFlightCount === 0 &&
      !statusIndicator.isError()
    ) {
      statusIndicator.refreshMemory();
    }
    return { handled: true };
  }

  if (fitPage) {
    const latestLayout = computeActiveSpreadLayout(dpr);
    const latestMaxPixels = getMaxFullPagePixels(latestLayout.isSpread);
    const latestPlans = buildForegroundSlotPlans(latestLayout, true, dpr, latestMaxPixels);
    const skipRedraw = isWebGlActive();
    const remainingUncached = latestPlans.filter(
      (plan) =>
        !tryDrawCachedSlotRender(
          plan.slotLayout,
          true,
          dpr,
          latestMaxPixels,
          deferOverlays,
          true,
          skipRedraw
        )
    );
    if (remainingUncached.length === 0) {
      applySpreadStageGeometry(latestLayout);
      if (skipRedraw) {
        skipNextBgUploadForPageTurn = true;
      }
      if (deferOverlays) {
        scheduleInteractiveOverlaySync(docId);
      } else {
        for (const slotLayout of latestLayout.slots) {
          ensurePageMetadataLoaded(docId, slotLayout.pageIndex);
        }
      }
      currentCssScale = latestLayout.effectiveFitScale;
      updateControls();
      if (fgInFlightCount === 0) {
        scheduleBackgroundPrerender(
          bgPrerenderConcurrency > 1 ? getBgYieldMs() : getBgIdleDelayMs()
        );
        scheduleCurrentPageZoomPrewarm();
        if (!statusIndicator.isError()) {
          lastBgRamRefreshAt = performance.now();
          statusIndicator.refreshMemory();
        }
      }
      return { handled: true };
    }
    slotPlans = latestPlans;
    uncachedPlans = remainingUncached;
    activePages = latestLayout.slots.map((s) => s.pageIndex);
  }

  return { handled: false, slotPlans, uncachedPlans, activePages };
}

/** Renders base Fit fallbacks (when needed) and high-zoom viewport patches for visible slots. */
async function renderForegroundViewportPatches(params: {
  docId: number;
  pageIndex: number;
  initialTwoPage: boolean;
  initialLayoutVersion: number;
  dpr: number;
  forceReload: boolean;
  viewportOnly: boolean;
  slotPlans: ForegroundSlotPlan[];
}): Promise<boolean> {
  const {
    docId,
    pageIndex,
    initialTwoPage,
    initialLayoutVersion,
    dpr,
    forceReload,
    viewportOnly,
    slotPlans,
  } = params;
  let consumedForceReload = false;

  if (!viewportOnly) {
    const fallbackPlans = slotPlans.filter(
      (plan) => plan.needsViewportPatch && !getBestFallbackRender(plan.slotLayout.pageIndex)
    );
    if (fallbackPlans.length > 0) {
      const fallbackJobId = ++nextJobId;
      consumedForceReload = forceReload;
      await Promise.all(
        fallbackPlans.map(async (plan) => {
          const slotLayout = plan.slotLayout;
          const basePacket = await invokeRenderSurface({
            docId,
            jobId: fallbackJobId,
            pageIndex: slotLayout.pageIndex,
            cssScale: slotLayout.fitScale,
            fitWidth: slotLayout.fitBounds.width,
            fitHeight: slotLayout.fitBounds.height,
            layoutMode: slotLayout.layoutMode,
            dpr,
            isForeground: true,
            forceReload,
            clip: null,
          });
          if (!basePacket) return;
          if (
            docId !== openedDocId ||
            docId !== activeDocId ||
            (basePacket.surface.kind === "webgl" && !isWebGlActive())
          ) {
            closeSurfacePacket(basePacket);
            return;
          }
          setPdfPageDims(slotLayout.pageIndex, basePacket.pageDims);
          const baseDisplay = computeDisplayCssSize(
            basePacket.pageDims,
            basePacket.cssScale,
            true,
            slotLayout.fitBounds
          );
          const baseEntry: CachedPageRender = {
            pageIndex: slotLayout.pageIndex,
            scaleKey: slotLayout.fitKey,
            cssScale: basePacket.cssScale,
            surface: basePacket.surface,
            cssWidth: baseDisplay.cssWidth,
            cssHeight: baseDisplay.cssHeight,
            pageDims: basePacket.pageDims,
            byteSize: basePacket.byteSize,
          };
          storeBaseFitRender(baseEntry);
          if (
            pageIndex === currentPageIndex &&
            getTwoPageMode() === initialTwoPage &&
            pdfSpreadLayoutVersion === initialLayoutVersion
          ) {
            const liveLayout = computeActiveSpreadLayout(dpr);
            const liveSlot = liveLayout.slots[slotLayout.slotIndex];
            if (liveSlot && liveSlot.pageIndex === slotLayout.pageIndex) {
              applySpreadStageGeometry(liveLayout, { skipWebGlRender: isWebGlActive() });
              drawSurfaceToSlot(
                slots[liveSlot.slotIndex],
                liveSlot.pageIndex,
                baseEntry.surface,
                liveSlot.cssWidth,
                liveSlot.cssHeight,
                true
              );
            }
          }
        })
      );
    }
  }

  if (
    docId !== openedDocId ||
    docId !== activeDocId ||
    pageIndex !== currentPageIndex ||
    getTwoPageMode() !== initialTwoPage ||
    pdfSpreadLayoutVersion !== initialLayoutVersion
  ) {
    return false;
  }

  const patchPlans = slotPlans.filter((plan) => plan.clipResult.kind === "clip");
  if (patchPlans.length > 0) {
    const patchJobId = ++nextJobId;
    latestPatchJobId = patchJobId;
    const expectedManualScaleKey = makeScaleKey(manualZoom, dpr);
    const isPatchBatchStillCurrent = (): boolean =>
      patchJobId === latestPatchJobId &&
      docId === openedDocId &&
      docId === activeDocId &&
      pageIndex === currentPageIndex &&
      getTwoPageMode() === initialTwoPage &&
      pdfSpreadLayoutVersion === initialLayoutVersion &&
      !fitPage &&
      makeScaleKey(clamp(manualZoom, MIN_MANUAL_ZOOM, MAX_MANUAL_ZOOM), dpr) ===
        expectedManualScaleKey;

    const settledPatches = await Promise.allSettled(
      patchPlans.map(async (plan) => {
        if (plan.clipResult.kind !== "clip") return null;
        const patchPacket = await invokeRenderSurface({
          docId,
          jobId: patchJobId,
          pageIndex: plan.slotLayout.pageIndex,
          cssScale: plan.slotLayout.cssScale,
          fitWidth: null,
          fitHeight: null,
          layoutMode: plan.slotLayout.layoutMode,
          dpr,
          isForeground: true,
          forceReload: forceReload && !consumedForceReload,
          clip: plan.clipResult.rect,
          shouldDecode: isPatchBatchStillCurrent,
        });
        return { plan, patchPacket };
      })
    );

    const readyPatches: Array<{
      plan: ForegroundSlotPlan;
      patchPacket: DecodedSurfacePacket | null;
    }> = [];
    let firstError: unknown = null;
    for (const settled of settledPatches) {
      if (settled.status === "fulfilled") {
        if (settled.value) {
          readyPatches.push(settled.value);
        }
      } else if (firstError === null) {
        firstError = settled.reason;
      }
    }

    try {
      if (firstError !== null) {
        throw firstError;
      }

      let drewPatch = false;
      for (const item of readyPatches) {
        const patchPacket = item.patchPacket;
        item.patchPacket = null;
        if (!patchPacket) continue;
        if (
          !isPatchBatchStillCurrent() ||
          (patchPacket.surface.kind === "webgl" && !isWebGlActive())
        ) {
          closeSurfacePacket(patchPacket);
          continue;
        }
        const actualScaleKey = makeScaleKey(patchPacket.cssScale, dpr);
        const expectedScaleKey = makeScaleKey(
          clamp(manualZoom, MIN_MANUAL_ZOOM, MAX_MANUAL_ZOOM),
          dpr
        );
        if (actualScaleKey !== expectedScaleKey) {
          closeSurfacePacket(patchPacket);
          continue;
        }

        setPdfPageDims(item.plan.slotLayout.pageIndex, patchPacket.pageDims);
        currentCssScale = patchPacket.cssScale;
        const actualSize = computeDisplayCssSize(
          patchPacket.pageDims,
          patchPacket.cssScale,
          false
        );
        const slot = slots[item.plan.slotLayout.slotIndex];
        drawPatchToSlotViewportCanvas(
          slot,
          patchPacket,
          item.plan.slotLayout.pageIndex,
          actualSize.cssWidth,
          actualSize.cssHeight,
          actualScaleKey,
          true
        );
        if (zoomCamera !== null) {
          pendingOverlaySync = true;
        } else {
          renderInteractiveLayersForSlot(
            slot,
            item.plan.slotLayout.pageIndex,
            actualSize.cssWidth,
            actualSize.cssHeight
          );
        }
        ensurePageMetadataLoaded(docId, item.plan.slotLayout.pageIndex);
        drewPatch = true;
      }

      if (drewPatch) {
        applySpreadStageGeometry(computeActiveSpreadLayout(dpr));
        updateControls();
      }
    } finally {
      for (const item of readyPatches) {
        if (item.patchPacket) {
          closeSurfacePacket(item.patchPacket);
          item.patchPacket = null;
        }
      }
    }
  }

  return !viewportOnly && !slotPlans.every((plan) => plan.needsViewportPatch);
}

/** Renders full-page Fit or zoom-tier bitmaps for slots within the sharp full-bitmap ceiling. */
async function renderForegroundFullPages(params: {
  docId: number;
  pageIndex: number;
  initialTwoPage: boolean;
  initialLayoutVersion: number;
  isFit: boolean;
  dpr: number;
  maxFullPixels: number;
  forceReload: boolean;
  deferOverlays: boolean;
  fullPlans: ForegroundSlotPlan[];
  fullRenderMatchKey: string;
}): Promise<void> {
  const {
    docId,
    pageIndex,
    initialTwoPage,
    initialLayoutVersion,
    isFit,
    dpr,
    maxFullPixels,
    forceReload,
    deferOverlays,
    fullPlans,
    fullRenderMatchKey,
  } = params;

  const isFullSlotStillCurrent = (plan: ForegroundSlotPlan): boolean => {
    if (docId !== openedDocId || docId !== activeDocId) {
      return false;
    }
    // Fit-page renders are compact and remain valuable in baseFitCache after page turns.
    if (isFit) {
      return true;
    }
    if (
      pageIndex !== currentPageIndex ||
      fitPage ||
      getTwoPageMode() !== initialTwoPage ||
      pdfSpreadLayoutVersion !== initialLayoutVersion
    ) {
      return false;
    }
    const currDims = getEstimatedPageDims(plan.slotLayout.pageIndex);
    const currTarget = clamp(manualZoom, MIN_MANUAL_ZOOM, MAX_MANUAL_ZOOM);
    const currTier = getZoomCacheTierScale(currDims, currTarget, dpr, maxFullPixels);
    return makeScaleKey(currTier, dpr) === plan.tierKey;
  };

  const spreadJobId = ++nextJobId;
  const spreadPromise = Promise.all(
    fullPlans.map(async (plan) => {
      const targetPage = plan.slotLayout.pageIndex;
      const packet = await invokeRenderSurface({
        docId,
        jobId: spreadJobId,
        pageIndex: targetPage,
        cssScale: plan.renderCssScale,
        fitWidth: isFit ? plan.slotLayout.fitBounds.width : null,
        fitHeight: isFit ? plan.slotLayout.fitBounds.height : null,
        layoutMode: plan.slotLayout.layoutMode,
        dpr,
        isForeground: true,
        forceReload,
        clip: null,
        shouldDecode: () => isFullSlotStillCurrent(plan),
      });

      if (!packet) return;
      if (
        !isFullSlotStillCurrent(plan) ||
        (packet.surface.kind === "webgl" && !isWebGlActive())
      ) {
        closeSurfacePacket(packet);
        return;
      }

      setPdfPageDims(targetPage, packet.pageDims);
      const scaleKey = isFit ? plan.slotLayout.fitKey : makeScaleKey(packet.cssScale, dpr);
      const actualSize = computeDisplayCssSize(
        packet.pageDims,
        packet.cssScale,
        isFit,
        isFit ? plan.slotLayout.fitBounds : undefined
      );

      const entry: CachedPageRender = {
        pageIndex: targetPage,
        scaleKey,
        cssScale: packet.cssScale,
        surface: packet.surface,
        cssWidth: actualSize.cssWidth,
        cssHeight: actualSize.cssHeight,
        pageDims: packet.pageDims,
        byteSize: packet.byteSize,
      };

      if (isFit) {
        storeBaseFitRender(entry);
      } else {
        storeZoomRender(entry);
      }

      const activeNow = getActiveSpreadPages();
      const activeSlotIndex = activeNow.indexOf(targetPage);
      if (activeSlotIndex === -1 || docId !== openedDocId || docId !== activeDocId) {
        return;
      }

      const liveLayout = computeActiveSpreadLayout(dpr);
      const liveSlotLayout = liveLayout.slots[activeSlotIndex];
      if (!liveSlotLayout || liveSlotLayout.pageIndex !== targetPage) {
        return;
      }
      const liveMaxPixels = getMaxFullPagePixels(liveLayout.isSpread);
      const expectedTierScale = fitPage
        ? liveSlotLayout.cssScale
        : getZoomCacheTierScale(packet.pageDims, liveSlotLayout.cssScale, dpr, liveMaxPixels);
      const sameTierOrFit =
        fitPage === isFit &&
        (fitPage
          ? liveSlotLayout.fitKey === scaleKey
          : makeScaleKey(expectedTierScale, dpr) === scaleKey);

      applySpreadStageGeometry(liveLayout, { skipWebGlRender: isWebGlActive() });
      if (
        !sameTierOrFit &&
        tryDrawCachedSlotRender(liveSlotLayout, fitPage, dpr, liveMaxPixels, deferOverlays)
      ) {
        currentCssScale = fitPage ? liveLayout.effectiveFitScale : manualZoom;
        if (deferOverlays) {
          scheduleInteractiveOverlaySync(docId);
        }
        updateControls();
        return;
      }

      const targetPixels =
        packet.pageDims.width *
        liveSlotLayout.cssScale *
        dpr *
        (packet.pageDims.height * liveSlotLayout.cssScale * dpr);
      const slot = slots[liveSlotLayout.slotIndex];
      if (
        fitPage ||
        targetPixels <= liveMaxPixels ||
        slot.activePatchScaleKey !== makeScaleKey(liveSlotLayout.cssScale, dpr)
      ) {
        requestClearSlotViewportPatch(slot);
      }

      const scaledSize =
        fitPage && sameTierOrFit
          ? computeDisplayCssSize(
              packet.pageDims,
              packet.cssScale,
              true,
              liveSlotLayout.fitBounds
            )
          : { cssWidth: liveSlotLayout.cssWidth, cssHeight: liveSlotLayout.cssHeight };

      currentCssScale = fitPage ? liveLayout.effectiveFitScale : liveSlotLayout.cssScale;
      drawSurfaceToSlot(
        slot,
        targetPage,
        entry.surface,
        scaledSize.cssWidth,
        scaledSize.cssHeight,
        true
      );
      if (deferOverlays) {
        if (slot.renderedOverlayPage !== targetPage) {
          clearSlotInteractiveOverlays(slot);
        }
        scheduleInteractiveOverlaySync(docId);
      } else {
        renderInteractiveLayersForSlot(
          slot,
          targetPage,
          scaledSize.cssWidth,
          scaledSize.cssHeight
        );
        ensurePageMetadataLoaded(docId, targetPage);
      }
      updateControls();
    })
  ).then(() => undefined);

  inFlightFgSpread = { jobId: spreadJobId, matchKey: fullRenderMatchKey, promise: spreadPromise };

  try {
    await spreadPromise;
  } finally {
    if (
      docId === openedDocId &&
      docId === activeDocId &&
      inFlightFgSpread?.jobId === spreadJobId
    ) {
      inFlightFgSpread = null;
    }
  }
}

async function renderContinuousVisibleForeground(
  options: RenderForegroundOptions = {}
): Promise<void> {
  if (!isDocOpen() || !isContinuousMode() || !viewportEl) return;
  const {
    viewportOnly = false,
    forceReload = false,
    reason = "page",
    deferOverlays = false,
  } = options;

  if (bgPrerenderTimer !== null) {
    window.clearTimeout(bgPrerenderTimer);
    bgPrerenderTimer = null;
  }

  const docId = openedDocId;
  const initialTwoPage = getTwoPageMode();
  const initialLayoutVersion = pdfSpreadLayoutVersion;
  const dpr = window.devicePixelRatio || 1;
  const layout = getOrBuildContinuousLayout(dpr);
  if (layout.rows.length === 0) return;

  if (cachedViewportMetrics.cssWidth <= 0) {
    refreshCachedViewportMetrics();
  }
  const clientHeight = cachedViewportMetrics.clientHeight || viewportEl.clientHeight || window.innerHeight;
  const origin = computeGlStageOrigin({
    clientWidth: cachedViewportMetrics.clientWidth || viewportEl.clientWidth || window.innerWidth,
    clientHeight,
    scrollLeft: viewportEl.scrollLeft,
    scrollTop: viewportEl.scrollTop,
    stageWidth: layout.stageWidth,
    stageHeight: layout.stageHeight,
    viewportPadding: VIEWPORT_PADDING,
    fitsEntirely: cachedViewportMetrics.fitsEntirely,
    hasHScroll: cachedViewportMetrics.hasHScroll,
    hasVScroll: cachedViewportMetrics.hasVScroll,
  });

  const win = findVisibleContinuousRows(
    layout,
    origin.y,
    clientHeight,
    PDF_CONTINUOUS_OVERSCAN_ROWS
  );

  if (viewportOnly) {
    if (fitPage) return;
    const patchTargets: Array<{
      row: ContinuousRowLayout;
      slotLayout: ContinuousPageSlotLayout;
      clipRect: ViewportClipRect;
    }> = [];
    for (let rIdx = win.visibleStartRow; rIdx <= win.visibleEndRow; rIdx += 1) {
      const row = layout.rows[rIdx];
      if (!row) continue;
      const maxPixels = getContinuousMaxFullPagePixels(row.isSpread);
      for (const slotLayout of row.slots) {
        const fullPx =
          slotLayout.dims.width *
          slotLayout.cssScale *
          dpr *
          (slotLayout.dims.height * slotLayout.cssScale * dpr);
        if (fullPx <= maxPixels) continue;
        const clipRes = getSlotViewportClip(
          slotLayout.x,
          slotLayout.y,
          slotLayout.cssWidth,
          slotLayout.cssHeight,
          layout.stageWidth,
          layout.stageHeight
        );
        if (clipRes.kind !== "clip") continue;
        const visRes = getSlotViewportClip(
          slotLayout.x,
          slotLayout.y,
          slotLayout.cssWidth,
          slotLayout.cssHeight,
          layout.stageWidth,
          layout.stageHeight,
          0
        );
        const existingPatch = continuousPatches.get(slotLayout.pageIndex);
        if (
          !forceReload &&
          existingPatch &&
          existingPatch.scaleKey === slotLayout.scaleKey &&
          visRes.kind === "clip" &&
          isViewportClipCovered(existingPatch.clipRect, visRes.rect)
        ) {
          continue;
        }
        patchTargets.push({ row, slotLayout, clipRect: clipRes.rect });
        if (patchTargets.length >= PDF_CONTINUOUS_MAX_ACTIVE_PATCHES) break;
      }
      if (patchTargets.length >= PDF_CONTINUOUS_MAX_ACTIVE_PATCHES) break;
    }

    if (patchTargets.length === 0) return;

    const patchJobId = ++nextJobId;
    latestPatchJobId = patchJobId;
    const expectedScaleKey = makeScaleKey(clamp(manualZoom, MIN_MANUAL_ZOOM, MAX_MANUAL_ZOOM), dpr);
    const isPatchStillValid = (): boolean =>
      patchJobId === latestPatchJobId &&
      docId === openedDocId &&
      docId === activeDocId &&
      isContinuousMode() &&
      getTwoPageMode() === initialTwoPage &&
      pdfSpreadLayoutVersion === initialLayoutVersion &&
      !fitPage &&
      makeScaleKey(clamp(manualZoom, MIN_MANUAL_ZOOM, MAX_MANUAL_ZOOM), dpr) === expectedScaleKey;

    fgInFlightCount += 1;
    statusIndicator.set(
      "loading",
      formatForegroundStatus(
        reason,
        patchTargets.map((t) => t.slotLayout.pageIndex),
        manualZoom,
        manualZoom,
        false,
        true
      )
    );
    try {
      const settled = await Promise.allSettled(
        patchTargets.map(async (target) => {
          const packet = await invokeRenderSurface({
            docId,
            jobId: patchJobId,
            pageIndex: target.slotLayout.pageIndex,
            cssScale: target.slotLayout.cssScale,
            fitWidth: null,
            fitHeight: null,
            layoutMode: target.slotLayout.layoutMode,
            dpr,
            isForeground: true,
            forceReload,
            clip: target.clipRect,
            shouldDecode: isPatchStillValid,
          });
          return { target, packet };
        })
      );

      let drew = false;
      for (const item of settled) {
        if (item.status !== "fulfilled" || !item.value.packet) continue;
        const { target, packet } = item.value;
        if (!isPatchStillValid() || packet.fullWidth <= 0 || packet.fullHeight <= 0) {
          closeSurfacePacket(packet);
          continue;
        }
        if (packet.surface.kind === "webgl" && !isWebGlActive()) {
          closeSurfacePacket(packet);
          continue;
        }
        const normRect: PdfGlClipRect = {
          x0: clamp(packet.px0 / packet.fullWidth, 0, 1),
          y0: clamp(packet.py0 / packet.fullHeight, 0, 1),
          x1: clamp((packet.px0 + packet.width) / packet.fullWidth, 0, 1),
          y1: clamp((packet.py0 + packet.height) / packet.fullHeight, 0, 1),
        };
        const pageIdx = target.slotLayout.pageIndex;
        releaseContinuousPatch(pageIdx);
        if (packet.surface.kind === "webgl") {
          continuousPatches.set(pageIdx, {
            pageIndex: pageIdx,
            texture: packet.surface.texture,
            width: packet.width,
            height: packet.height,
            normRect,
            scaleKey: expectedScaleKey,
            clipRect: target.clipRect,
            byteSize: packet.byteSize,
          });
        } else {
          continuousPatches.set(pageIdx, {
            pageIndex: pageIdx,
            texture: null,
            width: packet.width,
            height: packet.height,
            normRect,
            scaleKey: expectedScaleKey,
            clipRect: target.clipRect,
            byteSize: packet.byteSize,
          });
          const mounted = continuousMountedSlots.get(pageIdx);
          if (mounted) {
            const bitmap = packet.surface.bitmap;
            const bitmapCtx = getContinuousSlotBitmapRenderer(mounted);
            if (bitmapCtx) {
              bitmapCtx.transferFromImageBitmap(bitmap);
            } else {
              mounted.viewportCanvasEl.width = packet.width;
              mounted.viewportCanvasEl.height = packet.height;
              const ctx = mounted.viewportCanvasEl.getContext("2d", { alpha: false });
              if (ctx) ctx.drawImage(bitmap, 0, 0);
              bitmap.close();
            }
            mounted.viewportCanvasEl.style.left = `${(packet.px0 / packet.fullWidth) * 100}%`;
            mounted.viewportCanvasEl.style.top = `${(packet.py0 / packet.fullHeight) * 100}%`;
            mounted.viewportCanvasEl.style.width = `${(packet.width / packet.fullWidth) * 100}%`;
            mounted.viewportCanvasEl.style.height = `${(packet.height / packet.fullHeight) * 100}%`;
            mounted.viewportCanvasEl.hidden = false;
            mounted.activePatchScaleKey = expectedScaleKey;
            mounted.activePatchClipRect = target.clipRect;
          } else {
            packet.surface.bitmap.close();
          }
        }
        drew = true;
      }
      if (drew) {
        pruneContinuousPatches(new Set(continuousVisiblePages));
        if (isWebGlActive()) {
          requestPdfWebGlRender();
        }
      }
    } finally {
      if (docId === openedDocId && docId === activeDocId) {
        fgInFlightCount = Math.max(0, fgInFlightCount - 1);
        if (fgInFlightCount === 0) {
          scheduleBackgroundPrerender(
            bgPrerenderConcurrency > 1 ? getBgYieldMs() : getBgIdleDelayMs()
          );
          if (!statusIndicator.isError()) {
            lastBgRamRefreshAt = performance.now();
            statusIndicator.refreshMemory();
          }
        }
      }
    }
    return;
  }

  const orderedPages = prioritizeContinuousRenderPages({
    layout,
    window: win,
    activeRowIndex: continuousActiveRowIndex,
    scrollDirection: continuousScrollDirection,
  });
  const visiblePageSet = new Set(continuousVisiblePages);
  // Prioritize visible pages ahead of overscan pages when capping to the 8-item Rust batch queue.
  const orderedWithVisibleFirst = [
    ...orderedPages.filter((p) => visiblePageSet.has(p)),
    ...orderedPages.filter((p) => !visiblePageSet.has(p)),
  ];

  interface ContinuousTargetPlan {
    row: ContinuousRowLayout;
    slotLayout: ContinuousPageSlotLayout;
    renderCssScale: number;
    renderIsFit: boolean;
    tierKey: string;
    needsViewportPatch: boolean;
  }

  let anyVisibleNeedsPatch = false;
  const collectPlans = (): ContinuousTargetPlan[] => {
    anyVisibleNeedsPatch = false;
    const out: ContinuousTargetPlan[] = [];
    for (const pIdx of orderedWithVisibleFirst) {
      const found = findContinuousSlotLayout(layout, pIdx);
      if (!found) continue;
      const { row, slotLayout } = found;
      const isVisible = visiblePageSet.has(pIdx);
      if (!fitPage && !isVisible) {
        // Warm overscan pages using compact Fit surfaces only so off-screen pages never evict visible zoom textures.
        if (!forceReload && !getBestFallbackRender(pIdx) && !bgInFlightPages.has(pIdx)) {
          out.push({
            row,
            slotLayout,
            renderCssScale: slotLayout.fitScale,
            renderIsFit: true,
            tierKey: slotLayout.fitKey,
            needsViewportPatch: false,
          });
        }
        continue;
      }
      const maxPixels = getContinuousMaxFullPagePixels(row.isSpread);
      const fullPx =
        slotLayout.dims.width *
        slotLayout.cssScale *
        dpr *
        (slotLayout.dims.height * slotLayout.cssScale * dpr);
      const needsPatch = !fitPage && fullPx > maxPixels;
      if (needsPatch) {
        anyVisibleNeedsPatch = true;
        if (forceReload || !getBestFallbackRender(pIdx)) {
          out.push({
            row,
            slotLayout,
            renderCssScale: slotLayout.fitScale,
            renderIsFit: true,
            tierKey: slotLayout.fitKey,
            needsViewportPatch: true,
          });
        }
        continue;
      }
      const neededW = Math.max(1, Math.round(slotLayout.dims.width * slotLayout.cssScale * dpr));
      const neededH = Math.max(1, Math.round(slotLayout.dims.height * slotLayout.cssScale * dpr));
      if (!forceReload && findReusableCachedRender(pIdx, slotLayout.scaleKey, fitPage, neededW, neededH)) {
        if (!deferOverlays && isVisible) {
          const mounted = continuousMountedSlots.get(pIdx);
          if (mounted) {
            renderContinuousSlotOverlays(
              mounted,
              pIdx,
              slotLayout.cssWidth,
              slotLayout.cssHeight
            );
          }
          ensurePageMetadataLoaded(docId, pIdx);
        }
        continue;
      }
      const renderCssScale = fitPage
        ? slotLayout.cssScale
        : getZoomCacheTierScale(slotLayout.dims, slotLayout.cssScale, dpr, maxPixels);
      out.push({
        row,
        slotLayout,
        renderCssScale,
        renderIsFit: fitPage,
        tierKey: fitPage ? slotLayout.fitKey : makeScaleKey(renderCssScale, dpr),
        needsViewportPatch: false,
      });
    }
    return out.slice(0, CONTINUOUS_FG_BATCH_MAX);
  };

  let plans = collectPlans();
  if (!forceReload && plans.length > 0) {
    const joinPromises: Promise<void>[] = [];
    for (const plan of plans) {
      if (!plan.renderIsFit) continue;
      const bgJob = bgInFlightPages.get(plan.slotLayout.pageIndex);
      if (bgJob && bgJob.fitKey === plan.slotLayout.fitKey) {
        promoteBgGlUpload(plan.slotLayout.pageIndex, plan.slotLayout.fitKey);
        joinPromises.push(bgJob.promise);
        continue;
      }
      const warmJob = rustWarmInFlightPages.get(plan.slotLayout.pageIndex);
      if (warmJob && warmJob.fitKey === plan.slotLayout.fitKey) {
        joinPromises.push(warmJob.promise);
      }
    }
    if (joinPromises.length > 0) {
      fgInFlightCount += 1;
      statusIndicator.set(
        "loading",
        formatForegroundStatus(
          reason,
          plans.map((p) => p.slotLayout.pageIndex),
          plans[0].slotLayout.cssScale,
          plans[0].renderCssScale,
          true,
          false
        )
      );
      try {
        await Promise.all(joinPromises);
      } finally {
        if (docId === openedDocId && docId === activeDocId) {
          fgInFlightCount = Math.max(0, fgInFlightCount - 1);
        }
      }
      if (
        !isDocOpen() ||
        docId !== openedDocId ||
        docId !== activeDocId ||
        !isContinuousMode() ||
        getTwoPageMode() !== initialTwoPage ||
        pdfSpreadLayoutVersion !== initialLayoutVersion
      ) {
        return;
      }
      if (isWebGlActive()) {
        requestPdfWebGlRender();
      } else {
        updateContinuousVisibleState({ deferOverlays });
      }
      plans = collectPlans();
    }
  }

  if (plans.length === 0) {
    if (!fitPage) {
      await renderContinuousVisibleForeground({ viewportOnly: true, forceReload, reason });
    } else if (fgInFlightCount === 0) {
      scheduleBackgroundPrerender(bgPrerenderConcurrency > 1 ? getBgYieldMs() : getBgIdleDelayMs());
    }
    return;
  }

  const batchMatchKey = `${docId}:cont:${initialTwoPage ? "d" : "s"}:v${initialLayoutVersion}:${fitPage ? "fit" : "z"}:${plans
    .map((p) => `${p.slotLayout.pageIndex}:${p.tierKey}`)
    .join("|")}`;
  if (!forceReload && continuousFgBatchPromise && continuousFgBatchMatchKey === batchMatchKey) {
    await continuousFgBatchPromise;
    return;
  }

  const batchJobId = ++nextJobId;
  continuousFgBatchJobId = batchJobId;
  fgInFlightCount += 1;
  statusIndicator.set(
    "loading",
    formatForegroundStatus(
      reason,
      plans.map((p) => p.slotLayout.pageIndex),
      plans[0].slotLayout.cssScale,
      plans[0].renderCssScale,
      plans[0].renderIsFit,
      false
    )
  );

  const isPlanStillCurrent = (plan: ContinuousTargetPlan): boolean => {
    if (docId !== openedDocId || docId !== activeDocId || !isContinuousMode()) {
      return false;
    }
    if (plan.renderIsFit) return true;
    return (
      !fitPage &&
      getTwoPageMode() === initialTwoPage &&
      pdfSpreadLayoutVersion === initialLayoutVersion &&
      batchJobId === continuousFgBatchJobId &&
      continuousVisiblePages.includes(plan.slotLayout.pageIndex)
    );
  };

  const batchPromise = Promise.all(
    plans.map(async (plan) => {
      const targetPage = plan.slotLayout.pageIndex;
      const packet = await invokeRenderSurface({
        docId,
        jobId: batchJobId,
        pageIndex: targetPage,
        cssScale: plan.renderCssScale,
        fitWidth: plan.renderIsFit ? plan.slotLayout.fitBounds.width : null,
        fitHeight: plan.renderIsFit ? plan.slotLayout.fitBounds.height : null,
        layoutMode: plan.slotLayout.layoutMode,
        dpr,
        isForeground: true,
        forceReload,
        clip: null,
        shouldDecode: () => isPlanStillCurrent(plan),
      });
      if (!packet) return;
      if (!isPlanStillCurrent(plan) || (packet.surface.kind === "webgl" && !isWebGlActive())) {
        closeSurfacePacket(packet);
        return;
      }

      setPdfPageDims(targetPage, packet.pageDims);
      const scaleKey = plan.renderIsFit
        ? plan.slotLayout.fitKey
        : makeScaleKey(packet.cssScale, dpr);
      const actualSize = computeDisplayCssSize(
        packet.pageDims,
        packet.cssScale,
        plan.renderIsFit,
        plan.renderIsFit ? plan.slotLayout.fitBounds : undefined
      );
      const entry: CachedPageRender = {
        pageIndex: targetPage,
        scaleKey,
        cssScale: packet.cssScale,
        surface: packet.surface,
        cssWidth: actualSize.cssWidth,
        cssHeight: actualSize.cssHeight,
        pageDims: packet.pageDims,
        byteSize: packet.byteSize,
      };
      if (plan.renderIsFit) {
        storeBaseFitRender(entry);
      } else {
        storeZoomRender(entry);
      }

      if (docId !== openedDocId || docId !== activeDocId || !isContinuousMode()) {
        return;
      }
      if (isWebGlActive()) {
        requestPdfWebGlRender();
      } else {
        const mounted = continuousMountedSlots.get(targetPage);
        if (mounted) {
          paintContinuousSlot2d(
            mounted,
            plan.slotLayout,
            dpr,
            getContinuousMaxFullPagePixels(plan.row.isSpread)
          );
        }
      }
      if (visiblePageSet.has(targetPage)) {
        if (!deferOverlays) {
          const mounted = continuousMountedSlots.get(targetPage);
          if (mounted) {
            renderContinuousSlotOverlays(
              mounted,
              targetPage,
              plan.slotLayout.cssWidth,
              plan.slotLayout.cssHeight
            );
          }
          ensurePageMetadataLoaded(docId, targetPage);
        } else {
          scheduleInteractiveOverlaySync(docId);
        }
      }
    })
  ).then(() => undefined);

  continuousFgBatchMatchKey = batchMatchKey;
  continuousFgBatchPromise = batchPromise;

  try {
    await batchPromise;
    if (
      docId === openedDocId &&
      docId === activeDocId &&
      isContinuousMode() &&
      !fitPage &&
      (anyVisibleNeedsPatch || plans.some((p) => p.needsViewportPatch))
    ) {
      await renderContinuousVisibleForeground({ viewportOnly: true, forceReload, reason });
    }
  } catch (err) {
    if (docId === openedDocId && docId === activeDocId) {
      console.warn("Continuous PDF render failed:", err);
      statusIndicator.set("error", "Load failed — click Reload");
    }
  } finally {
    if (docId === openedDocId && docId === activeDocId && continuousFgBatchPromise === batchPromise) {
      continuousFgBatchPromise = null;
      continuousFgBatchMatchKey = "";
    }
    if (docId === openedDocId && docId === activeDocId) {
      fgInFlightCount = Math.max(0, fgInFlightCount - 1);
      if (fgInFlightCount === 0) {
        scheduleBackgroundPrerender(
          bgPrerenderConcurrency > 1 ? getBgYieldMs() : getBgIdleDelayMs()
        );
        if (!statusIndicator.isError()) {
          lastBgRamRefreshAt = performance.now();
          statusIndicator.refreshMemory();
        }
      }
    }
  }
}

async function renderCurrentPageForeground(
  pageIndex: number,
  options: RenderForegroundOptions = {}
): Promise<"hit" | "join" | "miss"> {
  if (!isDocOpen()) return "miss";
  const {
    viewportOnly = false,
    forceReload = false,
    reason = "page",
    deferOverlays = false,
  } = options;

  if (bgPrerenderTimer !== null) {
    window.clearTimeout(bgPrerenderTimer);
    bgPrerenderTimer = null;
  }

  const docId = openedDocId;
  const initialTwoPage = getTwoPageMode();
  const initialLayoutVersion = pdfSpreadLayoutVersion;
  const dpr = window.devicePixelRatio || 1;
  const initialLayout = computeActiveSpreadLayout(dpr);
  if (initialLayout.slots.length === 0) return "miss";

  const isFit = fitPage;
  const maxFullPixels = getMaxFullPagePixels(initialLayout.isSpread);
  const skipCachedRedraw = isWebGlActive() && !viewportOnly;
  let slotPlans = buildForegroundSlotPlans(initialLayout, isFit, dpr, maxFullPixels);
  let activePages = initialLayout.slots.map((s) => s.pageIndex);
  let uncachedPlans = forceReload
    ? slotPlans
    : slotPlans.filter(
        (plan) =>
          !tryDrawCachedSlotRender(
            plan.slotLayout,
            isFit,
            dpr,
            maxFullPixels,
            deferOverlays,
            true,
            skipCachedRedraw
          )
      );

  const anyNeedsViewportPatch = slotPlans.some((plan) => plan.needsViewportPatch);
  if (!forceReload && !viewportOnly && !anyNeedsViewportPatch && uncachedPlans.length === 0) {
    applySpreadStageGeometry(initialLayout);
    if (deferOverlays) {
      scheduleInteractiveOverlaySync(docId);
    }
    currentCssScale = isFit ? initialLayout.effectiveFitScale : manualZoom;
    updateControls();
    scheduleBackgroundPrerender(bgPrerenderConcurrency > 1 ? getBgYieldMs() : getBgIdleDelayMs());
    return "hit";
  }

  if (isFit && !forceReload && !viewportOnly && uncachedPlans.length > 0) {
    const joinResult = await tryJoinInFlightBgFitRenders({
      docId,
      pageIndex,
      initialTwoPage,
      initialLayoutVersion,
      dpr,
      reason,
      deferOverlays,
      slotPlans,
      uncachedPlans,
      activePages,
    });
    if (joinResult.handled) {
      return "join";
    }
    slotPlans = joinResult.slotPlans;
    uncachedPlans = joinResult.uncachedPlans;
    activePages = joinResult.activePages;
  } else if (!isFit && !forceReload && !viewportOnly && uncachedPlans.length > 0) {
    const matchingPrewarmPromises: Promise<void>[] = [];
    for (const plan of uncachedPlans) {
      if (plan.needsViewportPatch) continue;
      const prewarmJob = bgZoomPrewarmInFlight.get(plan.slotLayout.pageIndex);
      if (
        prewarmJob &&
        Math.abs(prewarmJob.dpr - dpr) < 0.01 &&
        prewarmJob.cssScale >= plan.slotLayout.cssScale - 0.001 &&
        prewarmJob.cssScale <= plan.slotLayout.cssScale * MAX_DOWNSCALE_REUSE_RATIO
      ) {
        promoteBgGlUpload(plan.slotLayout.pageIndex, prewarmJob.uploadToken);
        matchingPrewarmPromises.push(prewarmJob.promise);
      }
    }

    if (matchingPrewarmPromises.length > 0) {
      fgInFlightCount += 1;
      const representativePlan = uncachedPlans[0];
      statusIndicator.set(
        "loading",
        formatForegroundStatus(
          reason,
          activePages,
          representativePlan.slotLayout.cssScale,
          representativePlan.renderCssScale,
          false,
          false
        )
      );
      try {
        await Promise.all(matchingPrewarmPromises);
      } finally {
        if (docId === openedDocId && docId === activeDocId) {
          fgInFlightCount = Math.max(0, fgInFlightCount - 1);
        }
      }

      if (
        !isDocOpen() ||
        docId !== openedDocId ||
        docId !== activeDocId ||
        pageIndex !== currentPageIndex ||
        getTwoPageMode() !== initialTwoPage ||
        pdfSpreadLayoutVersion !== initialLayoutVersion
      ) {
        if (
          docId === openedDocId &&
          docId === activeDocId &&
          fgInFlightCount === 0 &&
          !statusIndicator.isError()
        ) {
          statusIndicator.refreshMemory();
        }
        return "join";
      }

      if (!fitPage) {
        const latestLayout = computeActiveSpreadLayout(dpr);
        const latestMaxPixels = getMaxFullPagePixels(latestLayout.isSpread);
        const latestPlans = buildForegroundSlotPlans(latestLayout, false, dpr, latestMaxPixels);
        const skipRedraw = isWebGlActive();
        const remainingUncached = latestPlans.filter(
          (plan) =>
            !tryDrawCachedSlotRender(
              plan.slotLayout,
              false,
              dpr,
              latestMaxPixels,
              deferOverlays,
              true,
              skipRedraw
            )
        );
        const latestNeedsPatch = latestPlans.some((plan) => plan.needsViewportPatch);
        if (!latestNeedsPatch && remainingUncached.length === 0) {
          applySpreadStageGeometry(latestLayout);
          if (deferOverlays) {
            scheduleInteractiveOverlaySync(docId);
          } else {
            for (const slotLayout of latestLayout.slots) {
              ensurePageMetadataLoaded(docId, slotLayout.pageIndex);
            }
          }
          currentCssScale = manualZoom;
          updateControls();
          if (fgInFlightCount === 0) {
            scheduleBackgroundPrerender(
              bgPrerenderConcurrency > 1 ? getBgYieldMs() : getBgIdleDelayMs()
            );
            scheduleCurrentPageZoomPrewarm();
            if (!statusIndicator.isError()) {
              lastBgRamRefreshAt = performance.now();
              statusIndicator.refreshMemory();
            }
          }
          return "join";
        }
        slotPlans = latestPlans;
        uncachedPlans = remainingUncached;
        activePages = latestLayout.slots.map((s) => s.pageIndex);
      }
    }
  }

  const fullRenderMatchKey = `${docId}:${initialTwoPage ? "d" : "s"}:v${initialLayoutVersion}:${slotPlans
    .map((plan) => `${plan.slotLayout.pageIndex}:${plan.tierKey}`)
    .join("|")}`;

  if (
    !forceReload &&
    !viewportOnly &&
    !anyNeedsViewportPatch &&
    inFlightFgSpread?.matchKey === fullRenderMatchKey
  ) {
    await inFlightFgSpread.promise;
    return "miss";
  }

  const representativePlan = uncachedPlans[0] ?? slotPlans[0];
  fgInFlightCount += 1;
  statusIndicator.set(
    "loading",
    formatForegroundStatus(
      reason,
      activePages,
      representativePlan.slotLayout.cssScale,
      representativePlan.renderCssScale,
      isFit,
      anyNeedsViewportPatch
    )
  );

  try {
    if (anyNeedsViewportPatch) {
      inFlightFgSpread = null;
      const shouldContinue = await renderForegroundViewportPatches({
        docId,
        pageIndex,
        initialTwoPage,
        initialLayoutVersion,
        dpr,
        forceReload,
        viewportOnly,
        slotPlans,
      });
      if (!shouldContinue) {
        return "miss";
      }
    }

    if (viewportOnly) {
      return "miss";
    }

    const fullPlans = uncachedPlans.filter((plan) => !plan.needsViewportPatch);
    if (fullPlans.length === 0) {
      return "miss";
    }

    await renderForegroundFullPages({
      docId,
      pageIndex,
      initialTwoPage,
      initialLayoutVersion,
      isFit,
      dpr,
      maxFullPixels,
      forceReload,
      deferOverlays,
      fullPlans,
      fullRenderMatchKey,
    });
    return "miss";
  } catch (err) {
    if (docId === openedDocId && docId === activeDocId && pageIndex === currentPageIndex) {
      console.warn(`PDF render failed on page ${pageIndex + 1}:`, err);
      statusIndicator.set("error", "Load failed — click Reload");
    }
    return "miss";
  } finally {
    if (docId === openedDocId && docId === activeDocId) {
      fgInFlightCount = Math.max(0, fgInFlightCount - 1);
      if (fgInFlightCount === 0) {
        scheduleBackgroundPrerender(
          bgPrerenderConcurrency > 1 ? getBgYieldMs() : getBgIdleDelayMs()
        );
        scheduleCurrentPageZoomPrewarm();
        if (!statusIndicator.isError()) {
          lastBgRamRefreshAt = performance.now();
          statusIndicator.refreshMemory();
        }
      }
    }
  }
}

function scheduleInteractiveOverlaySync(docId: number, delayMs = OVERLAY_BUILD_DELAY_MS): void {
  clearOverlaySyncTimer();
  overlaySyncTimer = window.setTimeout(() => {
    overlaySyncTimer = null;
    if (!isDocOpen() || docId !== openedDocId || docId !== activeDocId) return;
    if (isDeferringHeavyPaint()) {
      pendingOverlaySync = true;
      return;
    }
    if (isContinuousMode()) {
      const layout = getOrBuildContinuousLayout();
      for (const pageIdx of continuousVisiblePages) {
        const mounted = continuousMountedSlots.get(pageIdx);
        const found = findContinuousSlotLayout(layout, pageIdx);
        if (mounted && found) {
          ensurePageMetadataLoaded(docId, pageIdx);
          renderContinuousSlotOverlays(
            mounted,
            pageIdx,
            found.slotLayout.cssWidth,
            found.slotLayout.cssHeight
          );
        }
      }
      return;
    }
    const dpr = window.devicePixelRatio || 1;
    const layout = computeActiveSpreadLayout(dpr);
    for (const slotLayout of layout.slots) {
      ensurePageMetadataLoaded(docId, slotLayout.pageIndex);
      renderInteractiveLayersForSlot(
        slots[slotLayout.slotIndex],
        slotLayout.pageIndex,
        slotLayout.cssWidth,
        slotLayout.cssHeight
      );
    }
  }, delayMs);
}

function tryDrawCachedSlotRender(
  slotLayout: SpreadSlotLayout,
  isFit: boolean,
  dpr: number,
  maxFullPixels: number,
  deferOverlays = false,
  skipStageGeometry = false,
  skipWebGlRender = false
): boolean {
  const { slotIndex, pageIndex, dims, cssScale, scaleKey, fitBounds } = slotLayout;
  const fullDevicePixels = dims.width * cssScale * dpr * (dims.height * cssScale * dpr);
  if (!isFit && fullDevicePixels > maxFullPixels) {
    return false;
  }

  const neededW = Math.max(1, Math.round(dims.width * cssScale * dpr));
  const neededH = Math.max(1, Math.round(dims.height * cssScale * dpr));
  const reusable = findReusableCachedRender(pageIndex, scaleKey, isFit, neededW, neededH);
  if (!reusable) {
    return false;
  }

  const targetScale = isFit ? getFitPageScaleForBounds(reusable.pageDims, fitBounds) : cssScale;
  const targetSize = computeDisplayCssSize(reusable.pageDims, targetScale, isFit, fitBounds);
  const slot = slots[slotIndex];
  requestClearSlotViewportPatch(slot);
  drawSurfaceToSlot(
    slot,
    pageIndex,
    reusable.surface,
    targetSize.cssWidth,
    targetSize.cssHeight,
    skipStageGeometry,
    skipWebGlRender
  );
  if (deferOverlays) {
    if (slot.renderedOverlayPage !== pageIndex) {
      clearSlotInteractiveOverlays(slot);
    }
  } else {
    renderInteractiveLayersForSlot(slot, pageIndex, targetSize.cssWidth, targetSize.cssHeight);
  }
  statusIndicator.clearError();
  if (!isDeferringHeavyPaint()) {
    statusIndicator.scheduleMemoryRefresh(250);
  }
  return true;
}

async function showOrRenderCurrentPage(
  options: {
    deferOverlays?: boolean;
    fromTurn?: boolean;
    inputTs?: number;
    enqueuedAt?: number;
  } = {}
): Promise<void> {
  if (!isDocOpen()) {
    statusIndicator.set("hidden");
    updateControls();
    return;
  }

  const docId = openedDocId;
  const targetPageIndex = currentPageIndex;
  const turnStart = options.fromTurn ? performance.now() : 0;
  if (options.fromTurn) {
    turnUploadMsAccum = 0;
  }
  const finishTurnPerf = (mode: "hit" | "join" | "miss"): void => {
    if (!options.fromTurn) return;
    const inputLagMs =
      options.inputTs !== undefined && options.enqueuedAt !== undefined
        ? Math.max(0, options.enqueuedAt - options.inputTs)
        : 0;
    const queueWaitMs =
      options.enqueuedAt !== undefined ? Math.max(0, turnStart - options.enqueuedAt) : 0;
    recordGlTurnPerf({
      mode,
      turnStart,
      jsMs: performance.now() - turnStart,
      inputLagMs,
      queueWaitMs,
      uploadMs: turnUploadMsAccum,
    });
  };

  const deferOverlays = options.deferOverlays ?? false;
  const dpr = window.devicePixelRatio || 1;
  if (isContinuousMode()) {
    handleContinuousViewportChanged({ immediateRender: true, deferOverlays });
    updateControls();
    return;
  }

  const layout = computeActiveSpreadLayout(dpr);
  const glActive = isWebGlActive();
  applySpreadStageGeometry(layout, { skipWebGlRender: glActive });
  currentCssScale = fitPage ? layout.effectiveFitScale : manualZoom;

  const maxFullPixels = getMaxFullPagePixels(layout.isSpread);

  let allCached = layout.slots.length > 0;
  for (const slotLayout of layout.slots) {
    if (
      tryDrawCachedSlotRender(
        slotLayout,
        fitPage,
        dpr,
        maxFullPixels,
        deferOverlays,
        true,
        glActive
      )
    ) {
      if (!deferOverlays) {
        ensurePageMetadataLoaded(docId, slotLayout.pageIndex);
      }
    } else {
      allCached = false;
      const slot = slots[slotLayout.slotIndex];
      const fallback = getBestFallbackRender(slotLayout.pageIndex);
      if (fallback) {
        clearSlotViewportPatch(slot);
        drawSurfaceToSlot(
          slot,
          slotLayout.pageIndex,
          fallback.surface,
          slotLayout.cssWidth,
          slotLayout.cssHeight,
          true,
          glActive
        );
      } else if (slot.drawnSurface === null) {
        clearSlotCanvasPixels(slot, slotLayout.cssWidth, slotLayout.cssHeight, glActive);
      } else {
        // Keep the previous rendered surface visible while waiting on an uncached foreground turn
        // instead of clearing the view white first, while stripping stale patches/overlays.
        clearSlotViewportPatch(slot);
      }
      if (deferOverlays) {
        if (slot.renderedOverlayPage !== slotLayout.pageIndex) {
          clearSlotInteractiveOverlays(slot);
        }
      } else {
        renderInteractiveLayersForSlot(
          slot,
          slotLayout.pageIndex,
          slotLayout.cssWidth,
          slotLayout.cssHeight
        );
      }
    }
  }

  if (glActive) {
    cancelScheduledPdfWebGlRender();
    renderPdfWebGlScene();
  }

  updateControls();
  if (allCached) {
    if (glActive) {
      skipNextBgUploadForPageTurn = true;
    }
    finishTurnPerf("hit");
    if (deferOverlays) {
      scheduleInteractiveOverlaySync(docId);
    }
    scheduleBackgroundPrerender(bgPrerenderConcurrency > 1 ? getBgYieldMs() : getBgIdleDelayMs());
    scheduleCurrentPageZoomPrewarm();
    return;
  }

  const mode = await renderCurrentPageForeground(targetPageIndex, { reason: "page", deferOverlays });
  if (
    isDocOpen() &&
    docId === openedDocId &&
    docId === activeDocId &&
    currentPageIndex === targetPageIndex
  ) {
    finishTurnPerf(mode);
  }
}

function schedulePostSettleZoomRender(reason: "zoom" | "fit"): void {
  pendingZoomRenderReason = reason;
  if (zoomRenderTimer !== null) {
    window.clearTimeout(zoomRenderTimer);
    zoomRenderTimer = null;
  }
  if (scrollSharpenTimer !== null) {
    window.clearTimeout(scrollSharpenTimer);
    scrollSharpenTimer = null;
  }
  if (!isDocOpen()) {
    pendingZoomRenderReason = null;
    return;
  }

  const delayMs = computePdfZoomSettleDelayMs(performance.now() - lastZoomStepAt);
  zoomRenderTimer = window.setTimeout(() => {
    zoomRenderTimer = null;
    if (!isDocOpen()) {
      pendingZoomRenderReason = null;
      return;
    }
    if (zoomCamera !== null || Boolean(panDrag?.moved)) {
      return;
    }
    const nextReason = pendingZoomRenderReason ?? reason;
    pendingZoomRenderReason = null;
    if (isContinuousMode()) {
      void renderContinuousVisibleForeground({ reason: nextReason });
    } else {
      void renderCurrentPageForeground(currentPageIndex, { reason: nextReason });
    }
  }, delayMs);
}

function scheduleZoomRender(
  reason: "zoom" | "fit" = "zoom",
  anchorClient?: ZoomAnchorClient | null,
  prevContinuousLayout?: ContinuousDocumentLayout | null
): void {
  if (!isDocOpen()) return;
  recordZoomOrPanInteraction();
  latestPatchJobId += 1;
  pendingZoomRenderReason = null;

  if (zoomRenderTimer !== null) {
    window.clearTimeout(zoomRenderTimer);
    zoomRenderTimer = null;
  }
  if (scrollSharpenTimer !== null) {
    window.clearTimeout(scrollSharpenTimer);
    scrollSharpenTimer = null;
  }
  if (bgPrerenderTimer !== null) {
    window.clearTimeout(bgPrerenderTimer);
    bgPrerenderTimer = null;
  }
  if (rustWarmTimer !== null) {
    window.clearTimeout(rustWarmTimer);
    rustWarmTimer = null;
  }

  const dpr = window.devicePixelRatio || 1;
  if (isContinuousMode()) {
    const targetLayout = computeContinuousLayoutSnapshot(dpr);
    currentCssScale = fitPage ? targetLayout.effectiveFitScale : manualZoom;
    lastZoomStepAt = performance.now();
    startOrRetargetZoomCamera(
      targetLayout.stageWidth,
      targetLayout.stageHeight,
      anchorClient,
      undefined,
      dpr,
      targetLayout,
      prevContinuousLayout
    );
    pruneInvalidGlUploads();
    updateControls();

    const win = findVisibleContinuousRows(
      targetLayout,
      zoomCamera ? zoomCamera.targetScreenY : 0,
      zoomCamera ? zoomCamera.targetClientH : viewportEl?.clientHeight || window.innerHeight,
      0
    );
    let allCached = win.visibleEndRow >= win.visibleStartRow;
    for (let rIdx = win.visibleStartRow; rIdx <= win.visibleEndRow; rIdx += 1) {
      const row = targetLayout.rows[rIdx];
      const maxPixels = getContinuousMaxFullPagePixels(row.isSpread);
      for (const slotLayout of row.slots) {
        const fullPx =
          slotLayout.dims.width *
          slotLayout.cssScale *
          dpr *
          (slotLayout.dims.height * slotLayout.cssScale * dpr);
        if (!fitPage && fullPx > maxPixels) {
          allCached = false;
          continue;
        }
        const neededW = Math.max(1, Math.round(slotLayout.dims.width * slotLayout.cssScale * dpr));
        const neededH = Math.max(1, Math.round(slotLayout.dims.height * slotLayout.cssScale * dpr));
        if (!findReusableCachedRender(slotLayout.pageIndex, slotLayout.scaleKey, fitPage, neededW, neededH)) {
          allCached = false;
        }
      }
    }

    if (allCached) {
      pendingZoomRenderReason = null;
      scheduleBackgroundPrerender();
      return;
    }

    pendingZoomRenderReason = reason;
    if (zoomCamera === null) {
      schedulePostSettleZoomRender(reason);
    }
    return;
  }
  const layout = computeActiveSpreadLayout(dpr);
  currentCssScale = fitPage ? layout.effectiveFitScale : manualZoom;
  const maxFullPixels = getMaxFullPagePixels(layout.isSpread);

  // Discard or retarget any deferred zoom-end paint from an earlier step so settling
  // after a zoom never shrinks any slot back to an older size or fit mode.
  for (const slot of slots) {
    const slotLayout = layout.slots[slot.slotIndex];
    if (
      slot.pendingPatchPaint &&
      (!slotLayout ||
        slot.pendingPatchPaint.pageIndex !== slotLayout.pageIndex ||
        slot.pendingPatchPaint.scaleKey !== slotLayout.scaleKey)
    ) {
      closeSurfacePacket(slot.pendingPatchPaint.packet);
      slot.pendingPatchPaint = null;
    }
    if (slot.pendingFullPaint) {
      if (!slotLayout || slot.pendingFullPaint.pageIndex !== slotLayout.pageIndex) {
        slot.pendingFullPaint = null;
      } else {
        const drawnPixels = slot.drawnSurface
          ? slot.drawnSurface.width * slot.drawnSurface.height
          : 0;
        const pendingPixels =
          slot.pendingFullPaint.surface.width * slot.pendingFullPaint.surface.height;
        if (slot.drawnSurface !== null && pendingPixels <= drawnPixels) {
          slot.pendingFullPaint = null;
        } else {
          slot.pendingFullPaint.cssWidth = slotLayout.cssWidth;
          slot.pendingFullPaint.cssHeight = slotLayout.cssHeight;
        }
      }
    }
  }

  lastZoomStepAt = performance.now();

  // Keep zooming 100% GPU-only while the camera is active so canvas uploads never stall frames.
  startOrRetargetZoomCamera(layout.stageWidth, layout.stageHeight, anchorClient, layout, dpr);
  pruneInvalidGlUploads();
  updateControls();

  if (drawCachedSpreadSlots(layout, fitPage, dpr, maxFullPixels)) {
    pendingZoomRenderReason = null;
    if (zoomRenderTimer !== null) {
      window.clearTimeout(zoomRenderTimer);
      zoomRenderTimer = null;
    }
    scheduleBackgroundPrerender();
    return;
  }

  pendingZoomRenderReason = reason;
  if (zoomCamera === null) {
    schedulePostSettleZoomRender(reason);
  }
}

function scheduleScrollSharpen(): void {
  if (!isPdfActive() || fitPage || panDrag?.moved) return;
  if (
    zoomCamera !== null ||
    pendingZoomRenderReason !== null ||
    zoomRenderTimer !== null ||
    fgInFlightCount > 0
  ) {
    if (scrollSharpenTimer !== null) {
      window.clearTimeout(scrollSharpenTimer);
      scrollSharpenTimer = null;
    }
    return;
  }
  if (performance.now() < suppressScrollSharpenUntil) return;

  const dpr = window.devicePixelRatio || 1;
  if (isContinuousMode()) {
    const layout = getOrBuildContinuousLayout(dpr);
    const anyContinuousNeedsPatch = (() => {
      for (let rIdx = continuousVisibleWindow.visibleStartRow; rIdx <= continuousVisibleWindow.visibleEndRow; rIdx += 1) {
        const row = layout.rows[rIdx];
        if (!row) continue;
        const maxPixels = getContinuousMaxFullPagePixels(row.isSpread);
        for (const slotLayout of row.slots) {
          const fullPx =
            slotLayout.dims.width *
            slotLayout.cssScale *
            dpr *
            (slotLayout.dims.height * slotLayout.cssScale * dpr);
          if (fullPx <= maxPixels) continue;
          const visibleClip = getSlotViewportClip(
            slotLayout.x,
            slotLayout.y,
            slotLayout.cssWidth,
            slotLayout.cssHeight,
            layout.stageWidth,
            layout.stageHeight,
            0
          );
          if (visibleClip.kind !== "clip") continue;
          const patchState = continuousPatches.get(slotLayout.pageIndex);
          if (
            patchState &&
            patchState.scaleKey === slotLayout.scaleKey &&
            isViewportClipCovered(patchState.clipRect, visibleClip.rect)
          ) {
            continue;
          }
          return true;
        }
      }
      return false;
    })();
    if (!anyContinuousNeedsPatch) {
      if (scrollSharpenTimer !== null) {
        window.clearTimeout(scrollSharpenTimer);
        scrollSharpenTimer = null;
      }
      return;
    }
    if (scrollSharpenTimer !== null) {
      window.clearTimeout(scrollSharpenTimer);
    }
    scrollSharpenTimer = window.setTimeout(() => {
      scrollSharpenTimer = null;
      if (isPdfActive() && isContinuousMode() && !fitPage && !panDrag?.moved) {
        void renderContinuousVisibleForeground({ viewportOnly: true, reason: "pan" });
      }
    }, SCROLL_SHARPEN_DELAY_MS);
    return;
  }

  const layout = computeActiveSpreadLayout(dpr);
  const maxFullPixels = getMaxFullPagePixels(layout.isSpread);

  const anySlotNeedsPatch = layout.slots.some((slotLayout) => {
    const fullDevicePixels =
      slotLayout.dims.width *
      slotLayout.cssScale *
      dpr *
      (slotLayout.dims.height * slotLayout.cssScale * dpr);
    if (fullDevicePixels <= maxFullPixels) return false;
    const visibleClip = getSlotViewportClip(
      slotLayout.offsetX,
      slotLayout.offsetY,
      slotLayout.cssWidth,
      slotLayout.cssHeight,
      layout.stageWidth,
      layout.stageHeight,
      0
    );
    if (visibleClip.kind !== "clip") return false;
    const slot = slots[slotLayout.slotIndex];
    if (
      slot.activePatchScaleKey === slotLayout.scaleKey &&
      isViewportClipCovered(slot.activePatchClipRect, visibleClip.rect)
    ) {
      return false;
    }
    return true;
  });

  if (!anySlotNeedsPatch) {
    if (scrollSharpenTimer !== null) {
      window.clearTimeout(scrollSharpenTimer);
      scrollSharpenTimer = null;
    }
    return;
  }

  if (scrollSharpenTimer !== null) {
    window.clearTimeout(scrollSharpenTimer);
  }
  scrollSharpenTimer = window.setTimeout(() => {
    scrollSharpenTimer = null;
    if (isPdfActive() && !fitPage && !panDrag?.moved) {
      void renderCurrentPageForeground(currentPageIndex, { viewportOnly: true, reason: "pan" });
    }
  }, SCROLL_SHARPEN_DELAY_MS);
}

function reloadCurrentPage(): void {
  if (!isDocOpen()) return;
  cancelPdfTurnAnimation("cancel");
  pdfTurnQueue.reset();
  pendingTurnTimings.length = 0;

  pendingZoomRenderReason = null;
  if (zoomRenderTimer !== null) {
    window.clearTimeout(zoomRenderTimer);
    zoomRenderTimer = null;
  }
  if (bgZoomPrewarmTimer !== null) {
    window.clearTimeout(bgZoomPrewarmTimer);
    bgZoomPrewarmTimer = null;
  }

  const activePages = isContinuousMode()
    ? continuousVisiblePages.length > 0
      ? [...continuousVisiblePages]
      : getActiveSpreadPages()
    : getActiveSpreadPages();
  for (const targetPage of activePages) {
    const existingFit = baseFitCache.get(targetPage);
    if (existingFit) {
      fitCacheBytes = Math.max(0, fitCacheBytes - existingFit.byteSize);
      releaseSurface(existingFit.surface);
      baseFitCache.delete(targetPage);
    }

    for (const [key, entry] of Array.from(zoomRenderCache.entries())) {
      if (entry.pageIndex === targetPage) {
        zoomCacheBytes = Math.max(0, zoomCacheBytes - entry.byteSize);
        releaseSurface(entry.surface);
        zoomRenderCache.delete(key);
      }
    }
    latestZoomByPage.delete(targetPage);
    pageMetadataCache.delete(targetPage);
    const warmPrefix = `${targetPage}:`;
    for (const token of Array.from(rustWarmedFitKeys)) {
      if (token.startsWith(warmPrefix)) {
        rustWarmedFitKeys.delete(token);
      }
    }
    for (const token of Array.from(attemptedZoomPrewarmTokens)) {
      if (token.startsWith(warmPrefix)) {
        attemptedZoomPrewarmTokens.delete(token);
      }
    }
  }

  clearAllViewportPatches();
  clearAllContinuousPatches();
  clearInteractiveOverlays();
  invalidateThumbnailPages(activePages);
  if (isWebGlActive()) {
    renderPdfWebGlScene();
  }

  for (const targetPage of activePages) {
    ensurePageMetadataLoaded(openedDocId, targetPage);
  }
  if (isContinuousMode()) {
    updateContinuousVisibleState({ deferOverlays: false });
    void renderContinuousVisibleForeground({ forceReload: true, reason: "reload" });
    return;
  }
  void renderCurrentPageForeground(currentPageIndex, { forceReload: true, reason: "reload" });
}

/** Releases the currently open PDF document, cached surfaces, overlays, and Rust memory. */
export function closePdf(): void {
  flushContinuousPositionSave();
  clearReaderContextMenuProvider("pdf");
  clearActiveSearch();
  clearPdfSearchState(false);
  pdfPageJump?.cancel(false);
  clearActiveToc();
  clearActiveThumbnails();
  cancelPdfTurnAnimation("cancel");
  pdfTurnQueue.reset();
  pendingTurnTimings.length = 0;
  activeDocId += 1;
  const closedId = lastStartedDocId;
  lastStartedDocId = 0;
  openedDocId = 0;
  latestPatchJobId = 0;
  fgInFlightCount = 0;
  inFlightFgSpread = null;
  continuousFgBatchJobId += 1;
  continuousFgBatchPromise = null;
  continuousFgBatchMatchKey = "";
  bgInFlightPages.clear();
  rustWarmInFlightPages.clear();
  rustWarmedFitKeys.clear();
  bgZoomPrewarmInFlight.clear();
  attemptedZoomPrewarmTokens.clear();
  wheelTurnDelta = 0;
  lastBgRamRefreshAt = 0;
  lastZoomOrPanAt = 0;
  lastPageTurnAt = 0;
  continuousScrollDirection = 1;
  continuousLastScrollTop = 0;
  continuousSuppressScrollSyncUntil = 0;

  clearPendingTimers();
  clearContinuousTimers();
  cancelOverlayScrollbarDrag();
  abortAllGlUploads();
  resetGlPerfMetrics();
  clearRenderCache();
  clearAllContinuousPatches();
  disposeContinuousPool();
  cachedSpreadLayout = null;
  cachedContinuousLayout = null;
  committedContinuousLayout = null;
  cachedViewportMetrics.cssWidth = 0;
  lastGlRenderedScrollLeft = -1;
  lastGlRenderedScrollTop = -1;
  pdfScrollTracker.reset();
  terminateDecodeWorker();
  statusIndicator.reset();
  viewportEl?.classList.remove("is-fit-lock", "is-fit-x", "is-fit-y", "is-continuous-mode");
  syncContinuousOverlayScrollbars();

  if (closedId > 0) {
    void invoke("pdf_close", { docId: closedId }).catch(() => {
      // Ignore close cleanup errors if already closed.
    });
  }

  currentPageIndex = 0;
  pageCount = 0;
  pdfSpreadLayout = buildSpreadLayout(0, false);
  pdfHasPairableSpreads = false;
  setSeparateCoverPage(DEFAULT_SEPARATE_COVER_PAGE);
  positionChangeCallback = undefined;
  currentCssScale = 1.0;

  clearAndHideRightSlot();
  clearSlotPendingPaints(slots[0]);
  clearSlotViewportPatch(slots[0]);
  clearSlotInteractiveOverlays(slots[0]);
  slots[0].drawnSurface = null;
  slots[0].drawnPageIndex = -1;
  if (slots[0].canvasEl) {
    slots[0].canvasEl.width = 0;
    slots[0].canvasEl.height = 0;
    slots[0].canvasEl.style.width = "";
    slots[0].canvasEl.style.height = "";
  }
  if (slots[0].rootEl) {
    slots[0].rootEl.style.width = "";
    slots[0].rootEl.style.height = "";
  }
  if (pageStageEl) {
    pageStageEl.hidden = false;
    pageStageEl.classList.remove("is-spread", "is-uniform-spread", "has-gutter", "is-gl-animating");
    pageStageEl.style.width = "";
    pageStageEl.style.height = "";
    pageStageEl.style.transform = "";
  }
  if (continuousStageEl) {
    continuousStageEl.hidden = true;
    continuousStageEl.classList.remove("is-gl-animating");
    continuousStageEl.style.width = "";
    continuousStageEl.style.height = "";
    continuousStageEl.style.transform = "";
  }

  pdfWebGl?.clear();

  if (viewerEl) {
    viewerEl.hidden = true;
  }

  updateControls();
}

function resetPdfStateForOpen(options?: OpenPdfOptions): number {
  flushContinuousPositionSave();
  clearActiveSearch();
  clearPdfSearchState(false);
  pdfPageJump?.cancel(false);
  clearActiveToc();
  clearActiveThumbnails();
  cancelPdfTurnAnimation("cancel");
  pdfTurnQueue.reset();
  pendingTurnTimings.length = 0;
  clearPendingTimers();
  clearContinuousTimers();
  cancelOverlayScrollbarDrag();
  abortAllGlUploads();
  resetGlPerfMetrics();
  clearRenderCache();
  clearAllContinuousPatches();
  disposeContinuousPool();
  cachedSpreadLayout = null;
  cachedContinuousLayout = null;
  committedContinuousLayout = null;
  continuousFgBatchJobId += 1;
  continuousFgBatchPromise = null;
  continuousFgBatchMatchKey = "";
  continuousScrollDirection = 1;
  continuousLastScrollTop = 0;
  continuousSuppressScrollSyncUntil = 0;
  cachedViewportMetrics.cssWidth = 0;
  lastGlRenderedScrollLeft = -1;
  lastGlRenderedScrollTop = -1;
  pdfScrollTracker.reset();
  clearAndHideRightSlot();
  pdfWebGl?.clear();
  viewportEl?.classList.remove("is-continuous-mode");
  syncContinuousOverlayScrollbars();
  if (pageStageEl) {
    pageStageEl.hidden = false;
    pageStageEl.classList.remove("is-spread", "is-uniform-spread", "has-gutter", "is-gl-animating");
    pageStageEl.style.transform = "";
  }
  if (continuousStageEl) {
    continuousStageEl.hidden = true;
    continuousStageEl.classList.remove("is-gl-animating");
    continuousStageEl.style.width = "";
    continuousStageEl.style.height = "";
    continuousStageEl.style.transform = "";
  }
  openedDocId = 0;
  pdfSpreadLayout = buildSpreadLayout(0, false);
  pdfHasPairableSpreads = false;
  setSeparateCoverPage(DEFAULT_SEPARATE_COVER_PAGE);
  latestPatchJobId = 0;
  fgInFlightCount = 0;
  inFlightFgSpread = null;
  bgInFlightPages.clear();
  rustWarmInFlightPages.clear();
  rustWarmedFitKeys.clear();
  bgZoomPrewarmInFlight.clear();
  attemptedZoomPrewarmTokens.clear();
  wheelTurnDelta = 0;
  lastBgRamRefreshAt = 0;
  lastZoomOrPanAt = 0;
  lastPageTurnAt = 0;
  positionChangeCallback = options?.onPositionChange;
  statusIndicator.reset();

  const docId = ++activeDocId;
  lastStartedDocId = docId;
  return docId;
}

function registerPdfSearchProvider(docId: number): void {
  setActiveSearchProvider({
    restoreFocusTarget: viewportEl,
    runSearch: async (query, signal) => {
      if (!isDocOpen() || docId !== openedDocId || docId !== activeDocId || signal.isCancelled()) {
        return null;
      }
      const searchId = ++nextPdfSearchId;
      activePdfSearchId = searchId;
      const result = await invoke<PdfSearchResult | null>("pdf_search_text", {
        docId,
        searchId,
        query,
        maxMatches: MAX_SEARCH_MATCHES,
      });
      if (
        !result ||
        signal.isCancelled() ||
        docId !== openedDocId ||
        docId !== activeDocId ||
        searchId !== activePdfSearchId
      ) {
        return null;
      }

      pdfSearchMatches = result.matches;
      pdfSearchMatchesByPage.clear();
      for (let i = 0; i < result.matches.length; i += 1) {
        const match = result.matches[i];
        let list = pdfSearchMatchesByPage.get(match.pageIndex);
        if (!list) {
          list = [];
          pdfSearchMatchesByPage.set(match.pageIndex, list);
        }
        list.push({ matchIndex: i, rects: match.rects });
      }
      activePdfSearchMatchIndex = -1;
      refreshPdfSearchHighlights();

      if (result.matches.length === 0) {
        return { totalMatches: 0, truncated: result.truncated, initialIndex: -1 };
      }

      const activePages = getActiveSpreadPages();
      const minVisiblePage = activePages.length > 0 ? Math.min(...activePages) : currentPageIndex;
      let initialIndex = result.matches.findIndex((m) => m.pageIndex >= minVisiblePage);
      if (initialIndex < 0) initialIndex = 0;
      return {
        totalMatches: result.matches.length,
        truncated: result.truncated,
        initialIndex,
      };
    },
    goToMatch: async (index) => {
      const match = pdfSearchMatches[index];
      if (!match || !isDocOpen() || docId !== openedDocId || docId !== activeDocId) {
        return;
      }
      activePdfSearchMatchIndex = index;
      const activePages = getActiveSpreadPages();
      if (!activePages.includes(match.pageIndex)) {
        await goToPdfPage(match.pageIndex);
        if (docId !== openedDocId || docId !== activeDocId) return;
      }
      refreshPdfSearchHighlights();
      scrollPdfMatchIntoView(match.pageIndex, match.rects);
    },
    clearHighlights: () => {
      clearPdfSearchState(true);
    },
    cancelSearch: () => {
      if (openedDocId === docId) {
        cancelBackendPdfSearch(docId);
      }
    },
  });
}

function finishOpeningPdf(
  docId: number,
  info: RustPdfOpenInfo,
  options?: OpenPdfOptions
): PdfOpenInfo {
  setSeparateCoverPage(options?.initialSeparateCover ?? DEFAULT_SEPARATE_COVER_PAGE);
  pageCount = info.pageCount;
  defaultPageDims = info.firstPageDims;
  if (Array.isArray(info.pageDims) && info.pageDims.length > 0) {
    for (let i = 0; i < info.pageDims.length; i += 1) {
      const dims = info.pageDims[i];
      if (dims && dims.width > 0 && dims.height > 0) {
        pageDimsCache.set(i, dims);
      }
    }
  }
  if (!pageDimsCache.has(0)) {
    pageDimsCache.set(0, info.firstPageDims);
  }

  options?.onBeforeRender?.();

  if (viewerEl) {
    viewerEl.hidden = false;
  }
  const continuous = isContinuousMode();
  if (pageStageEl) {
    pageStageEl.hidden = continuous;
    pageStageEl.style.transform = "";
  }
  if (continuousStageEl) {
    continuousStageEl.hidden = !continuous;
    continuousStageEl.style.transform = "";
  }
  if (viewportEl) {
    viewportEl.classList.toggle("is-continuous-mode", continuous);
    if (continuous) {
      viewportEl.classList.remove("is-fit-lock", "is-fit-x", "is-fit-y");
    } else {
      viewportEl.classList.add("is-fit-lock", "is-fit-x", "is-fit-y");
    }
    viewportEl.scrollTop = 0;
    viewportEl.scrollLeft = 0;
    pdfScrollTracker.syncFromViewport();
    const vpW = viewportEl.offsetWidth || viewportEl.clientWidth;
    const vpH = viewportEl.offsetHeight || viewportEl.clientHeight;
    lastViewportWidth = vpW;
    lastViewportHeight = vpH;
    lastViewportDpr = window.devicePixelRatio || 1;
    // Sync Auto-spread orientation from window size before marking `openedDocId` live so a
    // portrait/square-or-landscape flip never triggers `handlePdfSpreadLayoutChange` at page 0.
    const winSize = getWindowViewportSize();
    setSpreadViewportSize(winSize.width, winSize.height);
  }

  openedDocId = docId;
  rebuildPdfSpreadLayout();
  const rawInitialPage =
    typeof options?.initialPageIndex === "number" && Number.isFinite(options.initialPageIndex)
      ? Math.floor(options.initialPageIndex)
      : 0;
  const clampedInitialPage = clamp(rawInitialPage, 0, Math.max(0, info.pageCount - 1));
  currentPageIndex = normalizeSpreadAnchorInLayout(clampedInitialPage, pdfSpreadLayout);
  lastTurnDirection = 1;
  fitPage = true;
  manualZoom = 1.0;

  cachedSpreadLayout = null;
  cachedContinuousLayout = null;
  refreshCachedViewportMetrics();
  registerPdfSearchProvider(docId);
  registerPdfContextMenuProvider();
  setActiveThumbnailSource({
    format: "pdf",
    docId,
    frameEl: mainFrameEl,
    transitionContainerEl: viewerEl?.querySelector<HTMLElement>(".pdf-viewport-shell") ?? viewportEl,
    getPageStageEl: () => (isContinuousMode() ? null : pageStageEl),
    toolbarBtnEl: thumbsBtn,
    overviewBtnEl: overviewBtn,
    restoreFocusTarget: viewportEl,
    items: buildSpreadThumbnailItems({
      layout: pdfSpreadLayout,
      readingDirection: "ltr",
      getPageAspect: (idx) => {
        const dims = pageDimsCache.get(idx) ?? defaultPageDims;
        return dims.height > 0 ? dims.width / dims.height : 0.72;
      },
    }),
    activePages: getActiveDisplayPages(),
    readingDirection: "ltr",
    gutterEnabled: getBookGutterEnabled(),
    maxCacheBytes: pdfThumbCacheBytes,
    maxCacheEntries: pdfThumbMaxEntries,
    maxConcurrency: pdfThumbConcurrency,
    isBusy: () => {
      const now = performance.now();
      return (
        zoomCamera !== null ||
        fgInFlightCount > 0 ||
        now - lastPageTurnAt < 150 ||
        now - lastZoomOrPanAt < 150
      );
    },
    fetchPage: async (pageIndex) => {
      if (docId !== activeDocId || docId !== openedDocId) return null;
      const buf = await invoke<ArrayBuffer>("pdf_render_thumbnail", {
        docId,
        pageIndex,
        maxDim: THUMBNAIL_MAX_DIM_PX,
      });
      if (docId !== activeDocId || docId !== openedDocId || buf.byteLength === 0) {
        return null;
      }
      return createThumbnailImageFromBytes(buf, "image/jpeg");
    },
    onSelectPage: (pageIndex) => goToPdfPage(pageIndex),
  });

  if (continuous) {
    const layout = getOrBuildContinuousLayout();
    currentCssScale = fitPage ? layout.effectiveFitScale : manualZoom;
    applyContinuousStageGeometry(layout, { skipWebGlRender: true });
    if (viewportEl) {
      const targetTop = computeContinuousScrollTopForPage(
        layout,
        currentPageIndex,
        viewportEl.clientHeight,
        VIEWPORT_PADDING
      );
      continuousSuppressScrollSyncUntil = performance.now() + 48;
      viewportEl.scrollTop = targetTop;
      viewportEl.scrollLeft = 0;
      continuousLastScrollTop = viewportEl.scrollTop;
      pdfScrollTracker.syncFromViewport();
    }
    handleContinuousViewportChanged({ immediateRender: true, deferOverlays: false });
  } else {
    void showOrRenderCurrentPage();
  }
  viewportEl?.focus({ preventScroll: true });

  void invoke<RawTocItem[] | null>("pdf_get_toc", { docId })
    .then((rawToc) => {
      if (docId !== activeDocId || docId !== openedDocId || !rawToc) {
        return;
      }
      const items = normalizeTocTree(rawToc, { maxPageCount: info.pageCount });
      if (items.length === 0) {
        return;
      }
      setActiveToc({
        items,
        restoreFocusTarget: viewportEl,
        onSelect: (item) => {
          if (typeof item.pageIndex === "number") {
            void goToPdfPage(item.pageIndex);
          }
        },
      });
      updateActiveTocLocation({ visiblePageIndices: getActiveDisplayPages() });
    })
    .catch(() => {
      // Ignore non-critical PDF outline extraction failures cleanly.
    });

  return {
    pageCount: info.pageCount,
    title: info.title ?? undefined,
  };
}

/** Opens a PDF passed at app startup directly from its on-disk path in Rust. */
export async function openStartupPdf(options?: OpenPdfOptions): Promise<PdfOpenInfo> {
  const docId = resetPdfStateForOpen(options);
  const info = await invoke<RustPdfOpenInfo>("pdf_open_startup_file", { docId });

  if (docId !== activeDocId) {
    throw new Error("PDF opening was cancelled.");
  }

  return finishOpeningPdf(docId, info, options);
}

/** Opens a user-selected or dropped PDF File via the native Rust PDFium engine. */
export async function openPdfFile(file: File, options?: OpenPdfOptions): Promise<PdfOpenInfo> {
  const docId = resetPdfStateForOpen(options);
  const fingerprint = await computeFileFnv1aFingerprint(file);

  if (docId !== activeDocId) {
    throw new Error("PDF opening was cancelled.");
  }

  let info = await invoke<RustPdfOpenInfo | null>("pdf_open_file", {
    docId,
    name: file.name,
    size: file.size,
    fingerprint,
  });

  if (docId !== activeDocId) {
    throw new Error("PDF opening was cancelled.");
  }

  if (!info) {
    // Fallback for arbitrary folders: stream raw binary chunks (never JSON arrays).
    info = await streamFileInChunks<RustPdfOpenInfo>({
      file,
      docId,
      chunkBytes: STREAM_CHUNK_BYTES,
      appendCommand: "pdf_append_stream_chunk",
      finishCommand: "pdf_finish_stream_open",
      isCancelled: () => docId !== activeDocId,
      cancelMessage: "PDF opening was cancelled.",
    });
  }

  return finishOpeningPdf(docId, info, options);
}

async function goToPdfPage(
  index: number,
  force = false,
  options: {
    fromQueue?: boolean;
    deferOverlays?: boolean;
    inputTs?: number;
    enqueuedAt?: number;
  } = {}
): Promise<boolean> {
  if (!isDocOpen()) return false;
  if (!options.fromQueue) {
    cancelPdfTurnAnimation("cancel");
    pdfTurnQueue.reset();
    pendingTurnTimings.length = 0;
  }
  const continuous = isContinuousMode();
  const target = normalizeSpreadAnchorInLayout(index, pdfSpreadLayout);
  if (continuous) {
    const layout = getOrBuildContinuousLayout();
    const targetTop = viewportEl
      ? computeContinuousScrollTopForPage(
          layout,
          target,
          viewportEl.clientHeight,
          VIEWPORT_PADDING
        )
      : 0;
    const scrollNeedsUpdate =
      !viewportEl || Math.abs(viewportEl.scrollTop - targetTop) > 1;
    if (!force && target === currentPageIndex && !scrollNeedsUpdate) {
      return false;
    }

    recordUserInteraction();
    lastPageTurnAt = performance.now();
    if (target !== currentPageIndex) {
      lastTurnDirection = target > currentPageIndex ? 1 : -1;
      continuousScrollDirection = lastTurnDirection;
    } else if (viewportEl) {
      continuousScrollDirection = targetTop >= viewportEl.scrollTop ? 1 : -1;
    }
    currentPageIndex = target;
    attemptedZoomPrewarmTokens.clear();
    positionChangeCallback?.(currentPageIndex, getSeparateCoverPage());
    const sel = window.getSelection();
    if (sel && !sel.isCollapsed) {
      sel.removeAllRanges();
    }
    updateTextSelectionClass();

    cancelZoomCamera(false);
    pruneInvalidGlUploads();
    scheduleWillChangeCooldown();
    cancelSmoothScroll();
    activePanKeys.clear();
    panDrag = null;
    gesturePanning = false;
    pdfGestures.reset();
    clearSuppressLinkClick();
    clearTextHoverTimer();
    setTextHoverReady(false);

    if (viewportEl) {
      continuousSuppressScrollSyncUntil = performance.now() + 48;
      viewportEl.scrollTop = targetTop;
      continuousLastScrollTop = viewportEl.scrollTop;
      pdfScrollTracker.syncFromViewport();
    }
    pendingZoomRenderReason = null;
    clearPendingTimers();
    if (continuousScrollRenderTimer !== null) {
      window.clearTimeout(continuousScrollRenderTimer);
      continuousScrollRenderTimer = null;
    }
    handleContinuousViewportChanged({
      immediateRender: true,
      deferOverlays: options.deferOverlays ?? false,
    });
    if (isWebGlActive() && bgPrerenderConcurrency > 1) {
      scheduleRustWarmPrerender(12);
    }
    scheduleTextHoverIdleCheck();
    return true;
  }
  if (!force && target === currentPageIndex) return false;

  recordUserInteraction();
  lastPageTurnAt = performance.now();
  if (target !== currentPageIndex) {
    lastTurnDirection = target > currentPageIndex ? 1 : -1;
  }
  currentPageIndex = target;
  attemptedZoomPrewarmTokens.clear();
  cachedSpreadLayout = null;
  positionChangeCallback?.(currentPageIndex, getSeparateCoverPage());
  const sel = window.getSelection();
  if (sel && !sel.isCollapsed) {
    sel.removeAllRanges();
  }
  updateTextSelectionClass();

  clearPendingCanvasPaints();
  cancelZoomCamera(false);
  pruneInvalidGlUploads();
  scheduleWillChangeCooldown();
  cancelSmoothScroll();
  activePanKeys.clear();
  panDrag = null;
  cancelOverlayScrollbarDrag();
  gesturePanning = false;
  pdfGestures.reset();
  clearSuppressLinkClick();
  clearTextHoverTimer();
  setTextHoverReady(false);

  if (viewportEl) {
    let scrollChanged = false;
    if (viewportEl.scrollTop !== 0) {
      viewportEl.scrollTop = 0;
      scrollChanged = true;
    }
    if (viewportEl.scrollLeft !== 0) {
      viewportEl.scrollLeft = 0;
      scrollChanged = true;
    }
    if (scrollChanged || !fitPage) {
      pdfScrollTracker.syncFromViewport();
    }
  }
  pendingZoomRenderReason = null;
  if (zoomRenderTimer !== null) {
    window.clearTimeout(zoomRenderTimer);
    zoomRenderTimer = null;
  }
  if (bgZoomPrewarmTimer !== null) {
    window.clearTimeout(bgZoomPrewarmTimer);
    bgZoomPrewarmTimer = null;
  }
  if (scrollSharpenTimer !== null) {
    window.clearTimeout(scrollSharpenTimer);
    scrollSharpenTimer = null;
  }
  if (bgPrerenderTimer !== null) {
    window.clearTimeout(bgPrerenderTimer);
    bgPrerenderTimer = null;
  }
  if (rustWarmTimer !== null) {
    window.clearTimeout(rustWarmTimer);
    rustWarmTimer = null;
  }
  if (isWebGlActive() && bgPrerenderConcurrency > 1) {
    scheduleRustWarmPrerender(12);
  }
  await showOrRenderCurrentPage({
    deferOverlays: options.deferOverlays,
    fromTurn: true,
    inputTs: options.inputTs,
    enqueuedAt: options.enqueuedAt,
  });
  scheduleTextHoverIdleCheck();
  return true;
}

interface TurnInputTiming {
  dir: TurnDirection;
  kind: TurnInputKind;
  inputTs: number;
  enqueuedAt: number;
}
const pendingTurnTimings: TurnInputTiming[] = [];

function cancelPendingRepeatTimings(direction?: TurnDirection): void {
  for (let i = pendingTurnTimings.length - 1; i >= 0; i -= 1) {
    const entry = pendingTurnTimings[i];
    if (entry.kind === "repeat" && (direction === undefined || entry.dir === direction)) {
      pendingTurnTimings.splice(i, 1);
    }
  }
}

interface PdfGlTurnSnapshot {
  kind: "webgl";
  fromRow: PdfGlRowDraw;
  surfaces: CachedPageSurface[];
  pages: number[];
  hasClippedPatch: boolean;
}

interface PdfDomTurnSnapshot {
  kind: "dom";
  outgoingStageEl: HTMLElement;
  outLeftEl: HTMLElement | null;
  outRightEl: HTMLElement | null;
  stageWidth: number;
  stageHeight: number;
  isSpread: boolean;
  spineX: number;
  hasClippedPatch: boolean;
  cleanup: () => void;
}

type PdfOutgoingTurnSnapshot = PdfGlTurnSnapshot | PdfDomTurnSnapshot;

function captureOutgoingPdfTurnSnapshot(): PdfOutgoingTurnSnapshot | null {
  if (!isPdfActive() || isContinuousMode() || !viewportEl) return null;
  const dpr = window.devicePixelRatio || 1;
  const prevLayout = cachedSpreadLayout ?? computeActiveSpreadLayout(dpr);
  if (prevLayout.slots.length === 0) return null;

  const hasClippedPatch = prevLayout.slots.some((sl) => Boolean(slots[sl.slotIndex]?.activeGlPatch));
  if (isWebGlActive()) {
    if (cachedViewportMetrics.cssWidth <= 0) {
      refreshCachedViewportMetrics();
    }
    const clientWidth = cachedViewportMetrics.clientWidth || viewportEl.clientWidth || 800;
    const clientHeight = cachedViewportMetrics.clientHeight || viewportEl.clientHeight || 600;
    const origin = computeGlStageOrigin({
      clientWidth,
      clientHeight,
      scrollLeft: viewportEl.scrollLeft,
      scrollTop: viewportEl.scrollTop,
      stageWidth: prevLayout.stageWidth,
      stageHeight: prevLayout.stageHeight,
      viewportPadding: VIEWPORT_PADDING,
      fitsEntirely: cachedViewportMetrics.fitsEntirely,
      hasHScroll: cachedViewportMetrics.hasHScroll,
      hasVScroll: cachedViewportMetrics.hasVScroll,
    });
    const screenRects = computeGlSlotRects({
      stageX: origin.x,
      stageY: origin.y,
      stageWidth: prevLayout.stageWidth,
      stageHeight: prevLayout.stageHeight,
      baseStageWidth: prevLayout.stageWidth,
      baseStageHeight: prevLayout.stageHeight,
      slots: prevLayout.slots,
    });

    const surfaces: CachedPageSurface[] = [];
    const pages: number[] = [];
    const drawSlots: PdfGlSlotDraw[] = [];
    for (let i = 0; i < screenRects.length; i += 1) {
      const rect = screenRects[i];
      const slotLayout = prevLayout.slots[i];
      const slot = slots[rect.slotIndex];
      if (!slot.drawnSurface || slot.drawnSurface.kind !== "webgl") {
        return null;
      }
      surfaces.push(slot.drawnSurface);
      pages.push(slotLayout.pageIndex);
      if (slot.drawnPageIndex >= 0) {
        pages.push(slot.drawnPageIndex);
      }
      drawSlots.push({
        slotIndex: rect.slotIndex,
        x: rect.x,
        y: rect.y,
        width: rect.width,
        height: rect.height,
        radii: computeGlCornerRadii(prevLayout.isSpread, rect.slotIndex),
        baseTexture: slot.drawnSurface.texture,
        patch: null,
      });
    }

    const uniformSpread =
      prevLayout.isSpread &&
      prevLayout.slots.length === 2 &&
      Math.abs(prevLayout.slots[0].cssHeight - prevLayout.slots[1].cssHeight) <= 1;

    return {
      kind: "webgl",
      fromRow: {
        isSpread: prevLayout.isSpread,
        isUniformSpread: uniformSpread,
        hasGutter: prevLayout.isSpread && getBookGutterEnabled(),
        gutterHalfWidthCss: PDF_GL_GUTTER_HALF_WIDTH_PX,
        slots: drawSlots,
      },
      surfaces,
      pages,
      hasClippedPatch,
    };
  }

  if (!pageStageEl || !pageStageEl.parentElement) return null;
  const wrapEl = pageStageEl.parentElement;
  const outStage = document.createElement("div");
  outStage.className = `${pageStageEl.className} page-turn-outgoing`;
  outStage.style.width = `${prevLayout.stageWidth}px`;
  outStage.style.height = `${prevLayout.stageHeight}px`;
  outStage.style.setProperty("--turn-left", `${pageStageEl.offsetLeft}px`);
  outStage.style.setProperty("--turn-top", `${pageStageEl.offsetTop}px`);

  let outLeftEl: HTMLElement | null = null;
  let outRightEl: HTMLElement | null = null;
  for (const slotLayout of prevLayout.slots) {
    const slot = slots[slotLayout.slotIndex];
    if (!slot.canvasEl || slot.canvasEl.width <= 0 || slot.canvasEl.height <= 0) {
      return null;
    }
    const cloneSlot = document.createElement("div");
    cloneSlot.className = "pdf-page-slot";
    cloneSlot.style.width = `${slotLayout.cssWidth}px`;
    cloneSlot.style.height = `${slotLayout.cssHeight}px`;

    const cloneCanvas = document.createElement("canvas");
    cloneCanvas.className = "pdf-canvas";
    cloneCanvas.width = slot.canvasEl.width;
    cloneCanvas.height = slot.canvasEl.height;
    cloneCanvas.style.width = `${slotLayout.cssWidth}px`;
    cloneCanvas.style.height = `${slotLayout.cssHeight}px`;
    const ctx = cloneCanvas.getContext("2d", { alpha: false });
    if (!ctx) return null;
    ctx.drawImage(slot.canvasEl, 0, 0);
    cloneSlot.appendChild(cloneCanvas);
    outStage.appendChild(cloneSlot);
    if (slotLayout.slotIndex === 0) outLeftEl = cloneSlot;
    else outRightEl = cloneSlot;
  }

  wrapEl.classList.add("is-page-turning");
  wrapEl.appendChild(outStage);

  return {
    kind: "dom",
    outgoingStageEl: outStage,
    outLeftEl,
    outRightEl,
    stageWidth: prevLayout.stageWidth,
    stageHeight: prevLayout.stageHeight,
    isSpread: prevLayout.isSpread && prevLayout.slots.length === 2,
    spineX: prevLayout.slots[0]?.cssWidth ?? Math.round(prevLayout.stageWidth * 0.5),
    hasClippedPatch,
    cleanup: () => {
      outStage.remove();
      wrapEl.classList.remove("is-page-turning");
    },
  };
}

function buildCachedPdfGlRowForAnchor(
  anchorIndex: number,
  dpr = window.devicePixelRatio || 1,
  options?: { allowPlaceholder?: boolean }
): {
  row: PdfGlRowDraw;
  surfaces: CachedPageSurface[];
  pages: number[];
  clientWidth: number;
  missingSlots: Array<{ drawSlotIndex: number; slotLayout: SpreadSlotLayout }>;
} | null {
  if (!viewportEl || !isWebGlActive()) return null;
  if (cachedViewportMetrics.cssWidth <= 0) {
    refreshCachedViewportMetrics();
  }
  const clientWidth = cachedViewportMetrics.clientWidth || viewportEl.clientWidth || 800;
  const clientHeight = cachedViewportMetrics.clientHeight || viewportEl.clientHeight || 600;
  const layout = computeSpreadLayoutForAnchor(anchorIndex, dpr);
  if (layout.slots.length === 0) return null;

  const origin = computeGlStageOrigin({
    clientWidth,
    clientHeight,
    scrollLeft: 0,
    scrollTop: 0,
    stageWidth: layout.stageWidth,
    stageHeight: layout.stageHeight,
    viewportPadding: VIEWPORT_PADDING,
    fitsEntirely: true,
    hasHScroll: false,
    hasVScroll: false,
  });
  const screenRects = computeGlSlotRects({
    stageX: origin.x,
    stageY: origin.y,
    stageWidth: layout.stageWidth,
    stageHeight: layout.stageHeight,
    baseStageWidth: layout.stageWidth,
    baseStageHeight: layout.stageHeight,
    slots: layout.slots,
  });

  const surfaces: CachedPageSurface[] = [];
  const pages: number[] = [];
  const drawSlots: PdfGlSlotDraw[] = [];
  const missingSlots: Array<{ drawSlotIndex: number; slotLayout: SpreadSlotLayout }> = [];
  for (let i = 0; i < screenRects.length; i += 1) {
    const rect = screenRects[i];
    const slotLayout = layout.slots[i];
    const neededW = Math.max(1, Math.round(slotLayout.cssWidth * dpr));
    const neededH = Math.max(1, Math.round(slotLayout.cssHeight * dpr));
    if (options?.allowPlaceholder) {
      promoteBgGlUpload(slotLayout.pageIndex, slotLayout.scaleKey);
    }
    const cached = findReusableCachedRender(
      slotLayout.pageIndex,
      slotLayout.scaleKey,
      fitPage,
      neededW,
      neededH
    );
    let slotTexture: WebGLTexture | null = null;
    if (cached && cached.surface.kind === "webgl") {
      surfaces.push(cached.surface);
      pages.push(slotLayout.pageIndex);
      slotTexture = cached.surface.texture;
    } else if (options?.allowPlaceholder && pdfWebGl) {
      const placeholderTex = pdfWebGl.getPaperPlaceholderTexture();
      if (!placeholderTex) {
        return null;
      }
      slotTexture = placeholderTex;
      missingSlots.push({ drawSlotIndex: i, slotLayout });
    } else {
      return null;
    }
    drawSlots.push({
      slotIndex: rect.slotIndex,
      x: rect.x,
      y: rect.y,
      width: rect.width,
      height: rect.height,
      radii: computeGlCornerRadii(layout.isSpread, rect.slotIndex),
      baseTexture: slotTexture,
      patch: null,
      highlights: getSlotSearchHighlights(slotLayout.pageIndex),
    });
  }

  const uniformSpread =
    layout.isSpread &&
    layout.slots.length === 2 &&
    Math.abs(layout.slots[0].cssHeight - layout.slots[1].cssHeight) <= 1;

  return {
    row: {
      isSpread: layout.isSpread,
      isUniformSpread: uniformSpread,
      hasGutter: layout.isSpread && getBookGutterEnabled(),
      gutterHalfWidthCss: PDF_GL_GUTTER_HALF_WIDTH_PX,
      slots: drawSlots,
    },
    surfaces,
    pages,
    clientWidth,
    missingSlots,
  };
}

function isPdfInteractiveDragEnabled(): boolean {
  const plan = resolvePageTurnPlan({
    mode: getPageTurnAnimation(),
    reducedMotion: prefersReducedMotion(),
    isContinuousScroll: isContinuousMode(),
    inputKind: "discrete",
  });
  return (
    plan.animate &&
    isPdfActive() &&
    !isContinuousMode() &&
    isWebGlActive() &&
    !isZoomedInBeyondFit() &&
    !spaceKeyDown &&
    Boolean(viewportEl)
  );
}

function resolvePdfBookCoverCurl(
  fromRow: PdfGlRowDraw,
  toRow: PdfGlRowDraw,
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

function isPdfVirtualTwoPageWideCurl(
  fromRow: PdfGlRowDraw,
  toRow: PdfGlRowDraw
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

function splitPdfRowHalfSlots(slot: PdfGlSlotDraw): [PdfGlSlotDraw, PdfGlSlotDraw] {
  const halfW = Math.max(1, slot.width * 0.5);
  return [
    { ...slot, width: halfW },
    { ...slot, x: slot.x + halfW, width: Math.max(1, slot.width - halfW) },
  ];
}

function startPdfInteractiveDrag(info: InteractiveDragStartInfo): InteractiveDragTurnSession | null {
  settleActivePdfDragIfCommitting();
  if (!isPdfInteractiveDragEnabled() || !viewportEl) return null;

  const docId = openedDocId;
  const nextAnchor = stepSpreadAnchorInLayout(currentPageIndex, pdfSpreadLayout, info.turnDirection);
  if (nextAnchor === currentPageIndex) return null;

  if (zoomCamera) {
    settleZoomCamera();
  }
  cancelSmoothScroll();
  clearTextHoverTimer();
  setTextHoverReady(false);

  const fromSnapshot = captureOutgoingPdfTurnSnapshot();
  if (!fromSnapshot || fromSnapshot.kind !== "webgl") {
    if (fromSnapshot?.kind === "dom") {
      fromSnapshot.cleanup();
    }
    return null;
  }

  const dpr = window.devicePixelRatio || 1;
  const toPreview = buildCachedPdfGlRowForAnchor(nextAnchor, dpr, { allowPlaceholder: true });
  if (!toPreview) {
    return null;
  }

  const plan = resolvePageTurnPlan({
    mode: getPageTurnAnimation(),
    reducedMotion: prefersReducedMotion(),
    isContinuousScroll: false,
    inputKind: "discrete",
    hasClippedPatch: fromSnapshot.hasClippedPatch,
  });
  if (!plan.animate) return null;

  pdfTurnQueue.reset();
  pendingTurnTimings.length = 0;
  pendingPdfTurnCut = false;

  const fromRow = fromSnapshot.fromRow;
  const toRow = toPreview.row;
  const isTwoPageCurl = fromRow.slots.length === 2 && toRow.slots.length === 2;
  let effectiveMode: "slide" | "curl" = plan.effectiveMode === "curl" ? "curl" : "slide";
  const bookCoverCurl =
    effectiveMode === "curl" && !isTwoPageCurl
      ? resolvePdfBookCoverCurl(fromRow, toRow, info.visualDirection)
      : null;
  const virtualWideTwoPage =
    effectiveMode === "curl" &&
    !isTwoPageCurl &&
    !bookCoverCurl &&
    isPdfVirtualTwoPageWideCurl(fromRow, toRow);
  const effectiveTwoPageCurl = isTwoPageCurl || Boolean(bookCoverCurl) || virtualWideTwoPage;
  const maskedSingleCurl: MaskedSingleCurlSpec | null =
    effectiveMode === "curl" &&
    !effectiveTwoPageCurl &&
    fromRow.slots.length === 1 &&
    toRow.slots.length === 1
      ? buildMaskedSingleCurlSpec(
          fromRow.slots[0],
          toRow.slots[0],
          info.visualDirection,
          info.turnDirection
        )
      : null;
  if (effectiveMode === "curl" && !effectiveTwoPageCurl) {
    const peelRow = info.turnDirection < 0 ? toRow : fromRow;
    if (peelRow.slots.length !== 1) {
      effectiveMode = "slide";
    }
  }

  for (const s of fromSnapshot.surfaces) {
    pinnedTurnSurfaces.add(s);
  }
  for (const s of toPreview.surfaces) {
    pinnedTurnSurfaces.add(s);
  }
  for (const p of fromSnapshot.pages) {
    pinnedTurnPages.add(p);
  }
  for (const p of toPreview.pages) {
    pinnedTurnPages.add(p);
  }

  const vpRect = viewportEl.getBoundingClientRect();
  const vpTop = vpRect.top + viewportEl.clientTop;

  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  for (const row of [fromRow, toRow]) {
    for (const slot of row.slots) {
      minX = Math.min(minX, slot.x);
      maxX = Math.max(maxX, slot.x + slot.width);
    }
  }
  const spanW = Number.isFinite(minX) && Number.isFinite(maxX) ? maxX - minX : toPreview.clientWidth;
  const slideSpanPx = Math.max(toPreview.clientWidth, spanW) + 24;

  let curlFrontY = 0;
  let curlFrontH = 400;
  let twoPageSpreadCurl: TwoPageSpreadCurlSpec | null = null;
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

  if (effectiveMode === "curl") {
    const turningRightToLeft = info.visualDirection === 1;
    if (bookCoverCurl) {
      const geom0 = computeBookCoverCurlFrame(bookCoverCurl, 0);
      curlFrontY = geom0.frontRect[1];
      curlFrontH = Math.max(160, geom0.frontRect[3]);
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
      curlFrontY = mg0.peelRect[1];
      curlFrontH = Math.max(160, mg0.peelRect[3]);
      curlMeshGeom = {
        frontX: mg0.peelRect[0],
        frontY: mg0.peelRect[1],
        frontW: mg0.peelRect[2],
        frontH: mg0.peelRect[3],
        backX: mg0.peelRect[0],
        backY: mg0.peelRect[1],
        backW: mg0.peelRect[2],
        backH: mg0.peelRect[3],
        spineX: turningRightToLeft ? mg0.peelRect[0] : mg0.peelRect[0] + mg0.peelRect[2],
      };
    } else {
      const effFromSlots =
        virtualWideTwoPage && fromRow.slots.length === 1
          ? splitPdfRowHalfSlots(fromRow.slots[0])
          : fromRow.slots;
      const effToSlots =
        virtualWideTwoPage && toRow.slots.length === 1
          ? splitPdfRowHalfSlots(toRow.slots[0])
          : toRow.slots;
      const twoPageGeom = isTwoPageCurl || virtualWideTwoPage;
      if (twoPageGeom && effFromSlots.length === 2 && effToSlots.length === 2) {
        twoPageSpreadCurl = {
          fromLeft: {
            x: effFromSlots[0].x,
            y: effFromSlots[0].y,
            width: effFromSlots[0].width,
            height: effFromSlots[0].height,
            radii: [...effFromSlots[0].radii],
          },
          fromRight: {
            x: effFromSlots[1].x,
            y: effFromSlots[1].y,
            width: effFromSlots[1].width,
            height: effFromSlots[1].height,
            radii: [...effFromSlots[1].radii],
          },
          toLeft: {
            x: effToSlots[0].x,
            y: effToSlots[0].y,
            width: effToSlots[0].width,
            height: effToSlots[0].height,
            radii: [...effToSlots[0].radii],
          },
          toRight: {
            x: effToSlots[1].x,
            y: effToSlots[1].y,
            width: effToSlots[1].width,
            height: effToSlots[1].height,
            radii: [...effToSlots[1].radii],
          },
          visualDirection: info.visualDirection,
        };
      }
      const frontSlot = twoPageGeom
        ? turningRightToLeft
          ? effFromSlots[1]
          : effFromSlots[0]
        : (info.turnDirection < 0 ? effToSlots[0] : effFromSlots[0]);
      const backSlot = twoPageGeom
        ? turningRightToLeft
          ? effToSlots[0]
          : effToSlots[1]
        : null;

      if (frontSlot) {
        const safeBack = backSlot ?? frontSlot;
        curlFrontY = frontSlot.y;
        curlFrontH = Math.max(160, frontSlot.height);
        curlMeshGeom = {
          frontX: frontSlot.x,
          frontY: frontSlot.y,
          frontW: frontSlot.width,
          frontH: frontSlot.height,
          backX: safeBack.x,
          backY: safeBack.y,
          backW: safeBack.width,
          backH: safeBack.height,
          spineX: turningRightToLeft ? frontSlot.x : frontSlot.x + frontSlot.width,
        };
      } else {
        effectiveMode = "slide";
      }
    }
  }

  const getPointerYFraction = (clientY: number): number | undefined => {
    if (effectiveMode !== "curl") return undefined;
    return clamp((clientY - (vpTop + curlFrontY)) / Math.max(1, curlFrontH), 0, 1);
  };

  const isDark = getResolvedTheme() === "dark";
  const initialYFrac = getPointerYFraction(info.startClientY);
  const grabYFrac = clamp(initialYFrac ?? 0.5, 0.04, 0.96);
  let currentTiltTan: number | undefined = effectiveMode === "curl" ? 0 : undefined;
  let currentConeStrength: number | undefined = effectiveMode === "curl" ? 0 : undefined;
  const transitionObj: PdfGlTurnTransition = {
    mode: effectiveMode,
    visualDirection: info.visualDirection,
    turnDirection: info.turnDirection,
    easedProgress: 0,
    pointerYFraction: initialYFrac,
    tiltTan: currentTiltTan,
    coneStrength: currentConeStrength,
    fromRow,
    toRow,
    isTwoPageCurl: effectiveMode === "curl" && effectiveTwoPageCurl,
    bookCoverCurl: effectiveMode === "curl" ? (bookCoverCurl ?? undefined) : undefined,
    paperBackColor: isDark ? [0.85, 0.84, 0.82] : [0.95, 0.94, 0.92],
  };
  activePdfGlTransition = transitionObj;
  pageStageEl?.classList.add("is-gl-animating");
  if (isWebGlActive()) {
    renderPdfWebGlScene();
  }

  let currentProgress = 0;
  let currentYFrac = initialYFrac;
  let tornDown = false;

  if (toPreview.missingSlots.length > 0) {
    const applyHydratedEntry = (
      drawSlotIndex: number,
      pageIndex: number,
      entry: CachedPageRender
    ): void => {
      if (
        docId !== openedDocId ||
        docId !== activeDocId ||
        !isWebGlActive() ||
        entry.surface.kind !== "webgl" ||
        tornDown ||
        activePdfGlTransition !== transitionObj
      ) {
        return;
      }
      pinnedTurnSurfaces.add(entry.surface);
      pinnedTurnPages.add(pageIndex);
      toRow.slots[drawSlotIndex].baseTexture = entry.surface.texture;
      requestPdfWebGlRender();
    };

    for (const { drawSlotIndex, slotLayout } of toPreview.missingSlots) {
      const targetPage = slotLayout.pageIndex;
      const neededW = Math.max(1, Math.round(slotLayout.cssWidth * dpr));
      const neededH = Math.max(1, Math.round(slotLayout.cssHeight * dpr));
      const existingBg = fitPage ? bgInFlightPages.get(targetPage) : undefined;
      if (existingBg && existingBg.fitKey === slotLayout.fitKey) {
        promoteBgGlUpload(targetPage, slotLayout.fitKey);
        void existingBg.promise.then(() => {
          if (docId !== openedDocId || docId !== activeDocId) return;
          const cached = findReusableCachedRender(
            targetPage,
            slotLayout.scaleKey,
            fitPage,
            neededW,
            neededH
          );
          if (cached) {
            applyHydratedEntry(drawSlotIndex, targetPage, cached);
          }
        });
        continue;
      }

      const jobId = ++nextJobId;
      const promise = invokeRenderSurface({
        docId,
        jobId,
        pageIndex: targetPage,
        cssScale: slotLayout.cssScale,
        fitWidth: fitPage ? slotLayout.fitBounds.width : null,
        fitHeight: fitPage ? slotLayout.fitBounds.height : null,
        layoutMode: slotLayout.layoutMode,
        fitKey: slotLayout.scaleKey,
        dpr,
        isForeground: true,
        clip: null,
      })
        .then((packet) => {
          if (!packet) return;
          if (
            docId !== openedDocId ||
            docId !== activeDocId ||
            (packet.surface.kind === "webgl" && !isWebGlActive())
          ) {
            closeSurfacePacket(packet);
            return;
          }
          setPdfPageDims(targetPage, packet.pageDims);
          const { cssWidth, cssHeight } = computeDisplayCssSize(
            packet.pageDims,
            packet.cssScale,
            fitPage,
            slotLayout.fitBounds
          );
          const entry: CachedPageRender = {
            pageIndex: targetPage,
            scaleKey: slotLayout.scaleKey,
            cssScale: packet.cssScale,
            surface: packet.surface,
            cssWidth,
            cssHeight,
            pageDims: packet.pageDims,
            byteSize: packet.byteSize,
          };
          if (fitPage) {
            storeBaseFitRender(entry);
          } else {
            storeZoomRender(entry);
          }
          applyHydratedEntry(drawSlotIndex, targetPage, entry);
        })
        .catch(() => {
          // Non-fatal: placeholder stays clean until release commit finishes rendering.
        });

      if (fitPage) {
        const job: BgPrerenderJob = {
          fitKey: slotLayout.fitKey,
          estimatedBytes: estimateFitEntryBytes(targetPage, dpr),
          promise: promise.finally(() => {
            if (bgInFlightPages.get(targetPage) === job) {
              bgInFlightPages.delete(targetPage);
            }
          }),
        };
        bgInFlightPages.set(targetPage, job);
      }
    }
  }

  const abortDrag = (): void => {
    if (tornDown) return;
    tornDown = true;
    if (pdfInteractiveAbort === abortDrag) {
      pdfInteractiveAbort = null;
    }
    if (activePdfGlTransition === transitionObj) {
      releasePdfTurnResources();
      if (isWebGlActive() && isPdfActive()) {
        renderPdfWebGlScene();
      }
    }
  };

  pdfInteractiveAbort = abortDrag;

  return {
    update: (ev) => {
      if (tornDown || docId !== openedDocId || docId !== activeDocId) return;
      if (activePdfGlTransition !== transitionObj) return;
      currentYFrac = getPointerYFraction(ev.clientY);
      if (effectiveMode === "curl" && curlMeshGeom) {
        const solved = solvePaperCurlDragTarget({
          dx: ev.dx,
          dy: ev.dy,
          pointerYFraction: grabYFrac,
          grabYFraction: grabYFrac,
          visualDirection: info.visualDirection,
          turnDirection: info.turnDirection,
          isTwoPage: effectiveTwoPageCurl,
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
          spanPx: slideSpanPx,
        });
        currentProgress = mapped.progress;
      }
      transitionObj.easedProgress = currentProgress;
      transitionObj.pointerYFraction = currentYFrac;
      transitionObj.tiltTan = currentTiltTan;
      transitionObj.coneStrength = currentConeStrength;
      requestPdfWebGlRender();
    },

    end: (ev) => {
      if (tornDown || docId !== openedDocId || docId !== activeDocId) return;
      if (pdfInteractiveAbort === abortDrag) {
        pdfInteractiveAbort = null;
      }
      if (activePdfGlTransition !== transitionObj) {
        abortDrag();
        return;
      }

      currentYFrac = getPointerYFraction(ev.clientY);
      let outcomeProgress = 0;
      let velocityProgressPerMs = 0;
      if (effectiveMode === "curl" && curlMeshGeom) {
        const solved = solvePaperCurlDragTarget({
          dx: ev.dx,
          dy: ev.dy,
          pointerYFraction: grabYFrac,
          grabYFraction: grabYFrac,
          visualDirection: info.visualDirection,
          turnDirection: info.turnDirection,
          isTwoPage: effectiveTwoPageCurl,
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
          spanPx: slideSpanPx,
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
      pdfInteractiveCommitPending = willCommit;

      const finishSettle = (): void => {
        if (tornDown) return;
        tornDown = true;
        pdfInteractiveCommitPending = false;
        if (!willCommit || docId !== openedDocId || docId !== activeDocId) {
          if (activePdfGlTransition === transitionObj) {
            releasePdfTurnResources();
            if (isWebGlActive() && isPdfActive()) {
              renderPdfWebGlScene();
            }
          }
          return;
        }
        lastTurnDirection = info.turnDirection;
        void goToPdfPage(nextAnchor, false, {
          fromQueue: true,
          deferOverlays: true,
        }).finally(() => {
          if (activePdfGlTransition === transitionObj) {
            releasePdfTurnResources();
            if (isWebGlActive() && isPdfActive()) {
              renderPdfWebGlScene();
            }
          }
        });
      };

      const cancelSettle = (): void => {
        abortDrag();
      };

      if (settle.durationMs <= 0) {
        transitionObj.easedProgress = targetProgress;
        transitionObj.pointerYFraction = targetProgress === 1 || targetProgress === 0 ? 0.5 : startYFrac;
        transitionObj.tiltTan = effectiveMode === "curl" ? 0 : undefined;
        transitionObj.coneStrength = effectiveMode === "curl" ? 0 : undefined;
        finishSettle();
        return;
      }

      void pdfTurnAnimator.start({
        durationMs: settle.durationMs,
        onFrame: (rawU) => {
          if (tornDown || activePdfGlTransition !== transitionObj) return;
          const uClamped = Math.min(1, rawU);
          transitionObj.easedProgress = sampleInteractiveSettle(settle, rawU);
          transitionObj.pointerYFraction =
            typeof startYFrac === "number"
              ? startYFrac + (0.5 - startYFrac) * uClamped
              : undefined;
          transitionObj.tiltTan =
            typeof startTiltTan === "number" ? startTiltTan * (1 - uClamped) : undefined;
          transitionObj.coneStrength =
            typeof startConeStrength === "number" ? startConeStrength * (1 - uClamped) : undefined;
          renderPdfWebGlScene();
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

async function performPdfSequentialTurn(
  direction: TurnDirection,
  context?: TurnStepContext
): Promise<boolean> {
  const discreteIdx = pendingTurnTimings.findIndex((entry) => entry.kind === "discrete");
  const timing =
    discreteIdx >= 0
      ? pendingTurnTimings.splice(discreteIdx, 1)[0]
      : pendingTurnTimings.shift();
  if (!isDocOpen()) {
    pendingTurnTimings.length = 0;
    return false;
  }
  const next = stepSpreadAnchorInLayout(currentPageIndex, pdfSpreadLayout, direction);
  if (next === currentPageIndex) {
    pendingTurnTimings.length = 0;
    return false;
  }
  const snapshot = isContinuousMode() ? null : captureOutgoingPdfTurnSnapshot();
  const plan = resolvePageTurnPlan({
    mode: getPageTurnAnimation(),
    reducedMotion: prefersReducedMotion(),
    isContinuousScroll: isContinuousMode(),
    inputKind: context?.kind ?? "discrete",
    hasClippedPatch: snapshot?.hasClippedPatch,
  });

  if (!plan.animate || !snapshot) {
    if (snapshot?.kind === "dom") {
      snapshot.cleanup();
    }
    lastTurnDirection = direction;
    return goToPdfPage(next, false, {
      fromQueue: true,
      deferOverlays: true,
      inputTs: timing?.inputTs,
      enqueuedAt: timing?.enqueuedAt,
    });
  }

  const docId = openedDocId;
  pendingPdfTurnCut = false;
  const visualDirection = resolveVisualTurnDirection(direction, "ltr");
  const effectiveMode: "slide" | "curl" =
    plan.effectiveMode === "curl" ? "curl" : "slide";

  let isBookCoverCandidate = false;
  if (snapshot.kind === "webgl") {
    for (const s of snapshot.surfaces) {
      pinnedTurnSurfaces.add(s);
    }
    for (const p of snapshot.pages) {
      pinnedTurnPages.add(p);
    }
    const incomingPageCount = getSpreadPagesInLayout(next, pdfSpreadLayout).length;
    const isTwoPageCurl =
      effectiveMode === "curl" &&
      snapshot.fromRow.slots.length === 2 &&
      incomingPageCount === 2;
    isBookCoverCandidate =
      effectiveMode === "curl" && !isTwoPageCurl;
    const isDark = getResolvedTheme() === "dark";
    activePdfGlTransition = {
      mode: isBookCoverCandidate ? "slide" : effectiveMode,
      visualDirection,
      turnDirection: direction,
      easedProgress: 0,
      fromRow: snapshot.fromRow,
      isTwoPageCurl,
      paperBackColor: isDark ? [0.85, 0.84, 0.82] : [0.95, 0.94, 0.92],
    };
    pageStageEl?.classList.add("is-gl-animating");
  }

  lastTurnDirection = direction;
  const moved = await goToPdfPage(next, false, {
    fromQueue: true,
    deferOverlays: true,
    inputTs: timing?.inputTs,
    enqueuedAt: timing?.enqueuedAt,
  });

  if (
    !moved ||
    pendingPdfTurnCut ||
    !isPdfActive() ||
    docId !== openedDocId ||
    docId !== activeDocId ||
    isContinuousMode()
  ) {
    releasePdfTurnResources();
    if (snapshot.kind === "dom") {
      snapshot.cleanup();
    }
    if (isWebGlActive()) {
      renderPdfWebGlScene();
    }
    return moved;
  }

  if (snapshot.kind === "webgl") {
    if (!isWebGlActive() || !activePdfGlTransition) {
      releasePdfTurnResources();
      return moved;
    }
    const newLayout = cachedSpreadLayout ?? computeActiveSpreadLayout(window.devicePixelRatio || 1);
    const allNewTexturesReady =
      newLayout.slots.length > 0 &&
      newLayout.slots.every((sl) => slots[sl.slotIndex]?.drawnSurface?.kind === "webgl");
    if (!allNewTexturesReady) {
      releasePdfTurnResources();
      renderPdfWebGlScene();
      return moved;
    }

    if (isBookCoverCandidate && viewportEl) {
      if (cachedViewportMetrics.cssWidth <= 0) {
        refreshCachedViewportMetrics();
      }
      const clientWidth = cachedViewportMetrics.clientWidth || viewportEl.clientWidth || 800;
      const clientHeight = cachedViewportMetrics.clientHeight || viewportEl.clientHeight || 600;
      const origin = computeGlStageOrigin({
        clientWidth,
        clientHeight,
        scrollLeft: viewportEl.scrollLeft,
        scrollTop: viewportEl.scrollTop,
        stageWidth: newLayout.stageWidth,
        stageHeight: newLayout.stageHeight,
        viewportPadding: VIEWPORT_PADDING,
        fitsEntirely: cachedViewportMetrics.fitsEntirely,
        hasHScroll: cachedViewportMetrics.hasHScroll,
        hasVScroll: cachedViewportMetrics.hasVScroll,
      });
      const screenRects = computeGlSlotRects({
        stageX: origin.x,
        stageY: origin.y,
        stageWidth: newLayout.stageWidth,
        stageHeight: newLayout.stageHeight,
        baseStageWidth: newLayout.stageWidth,
        baseStageHeight: newLayout.stageHeight,
        slots: newLayout.slots,
      });
      const toSlots: PdfGlSlotDraw[] = screenRects.map((rect) => {
        const slot = slots[rect.slotIndex];
        return {
          slotIndex: rect.slotIndex,
          x: rect.x,
          y: rect.y,
          width: rect.width,
          height: rect.height,
          radii: computeGlCornerRadii(newLayout.isSpread, rect.slotIndex),
          baseTexture: slot.drawnSurface?.kind === "webgl" ? slot.drawnSurface.texture : null,
          patch: null,
        };
      });
      const toRow: PdfGlRowDraw = {
        isSpread: newLayout.isSpread,
        isUniformSpread:
          newLayout.isSpread &&
          newLayout.slots.length === 2 &&
          Math.abs(newLayout.slots[0].cssHeight - newLayout.slots[1].cssHeight) <= 1,
        hasGutter: newLayout.isSpread && getBookGutterEnabled(),
        gutterHalfWidthCss: PDF_GL_GUTTER_HALF_WIDTH_PX,
        slots: toSlots,
      };
      const bookCoverCurl = resolvePdfBookCoverCurl(snapshot.fromRow, toRow, visualDirection);
      const virtualWideTwoPage =
        !bookCoverCurl && isPdfVirtualTwoPageWideCurl(snapshot.fromRow, toRow);
      if (bookCoverCurl) {
        activePdfGlTransition.mode = "curl";
        activePdfGlTransition.isTwoPageCurl = true;
        activePdfGlTransition.bookCoverCurl = bookCoverCurl;
      } else if (virtualWideTwoPage) {
        activePdfGlTransition.mode = "curl";
        activePdfGlTransition.isTwoPageCurl = true;
      } else {
        const peelSlotCount = direction < 0 ? newLayout.slots.length : snapshot.fromRow.slots.length;
        activePdfGlTransition.mode = peelSlotCount === 1 ? "curl" : "slide";
      }
    } else if (
      activePdfGlTransition.mode === "curl" &&
      !activePdfGlTransition.isTwoPageCurl &&
      direction < 0 &&
      newLayout.slots.length !== 1
    ) {
      // Mismatched 2-page -> solo/spread backward uncurl degrades cleanly to Slide.
      activePdfGlTransition.mode = "slide";
    }

    await pdfTurnAnimator.start({
      durationMs: context?.isBurst ? Math.min(plan.durationMs, 140) : plan.durationMs,
      onFrame: (rawT) => {
        if (!activePdfGlTransition) return;
        activePdfGlTransition.easedProgress = easePageTurn(activePdfGlTransition.mode, rawT);
        renderPdfWebGlScene();
      },
      onFinish: () => {
        releasePdfTurnResources();
        if (isWebGlActive() && isPdfActive()) {
          renderPdfWebGlScene();
        }
      },
      onCancel: () => {
        releasePdfTurnResources();
        if (isWebGlActive() && isPdfActive()) {
          renderPdfWebGlScene();
        }
      },
    });
    return moved;
  }

  // 2D Canvas fallback path
  if (!pageStageEl) {
    snapshot.cleanup();
    return moved;
  }
  const incomingLayout = computeActiveSpreadLayout(window.devicePixelRatio || 1);
  const outgoingTwoPage = snapshot.isSpread && Boolean(snapshot.outLeftEl && snapshot.outRightEl);
  const incomingTwoPage =
    incomingLayout.isSpread &&
    incomingLayout.slots.length === 2 &&
    Boolean(slots[0]?.rootEl && slots[1]?.rootEl);
  const twoPageCurl = effectiveMode === "curl" && outgoingTwoPage && incomingTwoPage;
  let bookCoverMode: "open" | "close" | null = null;
  if (effectiveMode === "curl" && !twoPageCurl) {
    if (!snapshot.isSpread && incomingTwoPage) {
      if (
        isBookCoverSoloEligible(
          { width: snapshot.stageWidth, height: snapshot.stageHeight },
          { width: incomingLayout.slots[0].cssWidth, height: incomingLayout.slots[0].cssHeight },
          { width: incomingLayout.slots[1].cssWidth, height: incomingLayout.slots[1].cssHeight }
        )
      ) {
        bookCoverMode = "open";
      }
    } else if (outgoingTwoPage && !incomingLayout.isSpread && incomingLayout.slots.length === 1) {
      if (
        isBookCoverSoloEligible(
          { width: incomingLayout.slots[0].cssWidth, height: incomingLayout.slots[0].cssHeight },
          { width: Math.max(1, snapshot.spineX), height: snapshot.stageHeight },
          {
            width: Math.max(1, snapshot.stageWidth - snapshot.spineX),
            height: snapshot.stageHeight,
          }
        )
      ) {
        bookCoverMode = "close";
      }
    }
  }
  const hostEl = pageStageEl.parentElement;
  if (!hostEl) {
    snapshot.cleanup();
    return moved;
  }
  const overlays = effectiveMode === "curl" ? createDomCurlOverlays(pageStageEl) : null;
  const cleanupDomTurn = (): void => {
    overlays?.cleanup();
    snapshot.cleanup();
    clearDomTurnElementStyles(pageStageEl);
    clearDomTurnElementStyles(slots[0]?.rootEl);
    clearDomTurnElementStyles(slots[1]?.rootEl);
  };
  domTurnCleanup = cleanupDomTurn;
  pageStageEl.classList.add("page-turn-incoming", "is-gl-animating");
  alignOutgoingDomStageToIncoming(
    hostEl,
    snapshot.outgoingStageEl,
    pageStageEl,
    snapshot.stageWidth,
    snapshot.stageHeight
  );

  const travelPx = Math.max(
    viewportEl?.clientWidth || 800,
    Math.max(snapshot.stageWidth, incomingLayout.stageWidth)
  ) + 24;
  const uncurlIncoming = effectiveMode === "curl" && !twoPageCurl && !bookCoverMode && direction < 0;
  const inLeftEl = slots[0]?.rootEl ?? null;
  const inRightEl = slots[1]?.rootEl ?? null;
  const bookCoverSpreadSpineX =
    bookCoverMode === "open"
      ? (incomingLayout.slots[0]?.cssWidth ?? Math.round(incomingLayout.stageWidth * 0.5))
      : snapshot.spineX;

  await pdfTurnAnimator.start({
    durationMs: context?.isBurst ? Math.min(plan.durationMs, 140) : plan.durationMs,
    onFrame: (rawT) => {
      const easedT = easePageTurn(effectiveMode, rawT);
      if (effectiveMode === "curl" && overlays) {
        if (twoPageCurl) {
          applyDomTwoPageCurlFrame({
            outgoingEl: snapshot.outgoingStageEl,
            incomingEl: pageStageEl,
            outLeft: snapshot.outLeftEl,
            outRight: snapshot.outRightEl,
            inLeft: inLeftEl,
            inRight: inRightEl,
            shadowEl: overlays.shadowEl,
            sheenEl: overlays.sheenEl,
            visualDirection,
            easedT,
            spineX: snapshot.spineX,
            width: Math.max(snapshot.stageWidth, incomingLayout.stageWidth),
          });
        } else if (bookCoverMode) {
          applyDomBookCoverCurlFrame({
            mode: bookCoverMode,
            outgoingEl: snapshot.outgoingStageEl,
            incomingEl: pageStageEl,
            outLeft: snapshot.outLeftEl,
            outRight: snapshot.outRightEl,
            inLeft: inLeftEl,
            inRight: inRightEl,
            shadowEl: overlays.shadowEl,
            sheenEl: overlays.sheenEl,
            visualDirection,
            easedT,
            outWidth: snapshot.stageWidth,
            inWidth: incomingLayout.stageWidth,
            spreadSpineX: bookCoverSpreadSpineX,
          });
        } else {
          const topEl = uncurlIncoming ? pageStageEl : snapshot.outgoingStageEl;
          topEl.style.zIndex = "3";
          applyDomSingleCurlFrame({
            topEl,
            curlEdgeEl: overlays.curlEdgeEl,
            shadowEl: overlays.shadowEl,
            width: Math.max(snapshot.stageWidth, incomingLayout.stageWidth),
            visualDirection,
            uncurlIncoming,
            easedT,
          });
        }
      } else {
        applyDomSlideFrame({
          outgoingEl: snapshot.outgoingStageEl,
          incomingEl: pageStageEl,
          travelPx,
          visualDirection,
          easedT,
        });
      }
    },
    onFinish: () => {
      releasePdfTurnResources();
    },
    onCancel: () => {
      releasePdfTurnResources();
    },
  });
  return moved;
}

const pdfTurnQueue = createSequentialTurnQueue({
  performStep: performPdfSequentialTurn,
  maxDiscreteQueue: 2,
  onInputQueued: (ev) => {
    if (ev.reversed || ev.kind === "repeat" || ev.pendingCount >= 2) {
      pendingPdfTurnCut = true;
    }
    pdfTurnAnimator.handleQueuePressure(ev);
  },
});

function turnPage(delta: TurnDirection, kind: TurnInputKind = "discrete", inputEventTs?: number): void {
  if (!isDocOpen()) return;
  settleActivePdfDragIfCommitting();
  if (!getShowPdfPerfReadout()) {
    pdfTurnQueue.enqueue(delta, kind);
    return;
  }
  const now = performance.now();
  const inputTs =
    typeof inputEventTs === "number" &&
    Number.isFinite(inputEventTs) &&
    inputEventTs > 0 &&
    now >= inputEventTs &&
    now - inputEventTs < 60_000
      ? inputEventTs
      : now;
  if (!pdfTurnQueue.isBusy()) {
    pendingTurnTimings.length = 0;
    pendingTurnTimings.push({ dir: delta, kind, inputTs, enqueuedAt: now });
  } else {
    // Mirror `createSequentialTurnQueue` drop/replace behavior so overflow ticks never leave stale waits.
    for (let i = pendingTurnTimings.length - 1; i >= 0; i -= 1) {
      if (pendingTurnTimings[i].dir !== delta) {
        pendingTurnTimings.splice(i, 1);
      }
    }
    if (kind === "repeat") {
      const idx = pendingTurnTimings.findIndex((entry) => entry.kind === "repeat");
      const nextEntry: TurnInputTiming = { dir: delta, kind, inputTs, enqueuedAt: now };
      if (idx >= 0) {
        pendingTurnTimings[idx] = nextEntry;
      } else {
        pendingTurnTimings.push(nextEntry);
      }
    } else {
      let discreteCount = 0;
      for (const entry of pendingTurnTimings) {
        if (entry.kind === "discrete") discreteCount += 1;
      }
      if (discreteCount < 2) {
        pendingTurnTimings.push({ dir: delta, kind, inputTs, enqueuedAt: now });
      }
    }
  }
  pdfTurnQueue.enqueue(delta, kind);
}

function setPdfZoom(scale: number, anchorClient?: ZoomAnchorClient | null): void {
  if (!isDocOpen()) return;
  const clamped = clamp(scale, MIN_MANUAL_ZOOM, MAX_MANUAL_ZOOM);
  if (!fitPage && Math.abs(clamped - manualZoom) < 1e-6) {
    return;
  }
  const prevContinuousLayout = isContinuousMode()
    ? zoomCamera?.continuousLayout ??
      committedContinuousLayout ??
      cachedContinuousLayout ??
      getOrBuildContinuousLayout()
    : null;
  fitPage = false;
  manualZoom = clamped;
  scheduleZoomRender("zoom", anchorClient, prevContinuousLayout);
}

function stepZoomBy(stepDelta: number, anchorClient?: ZoomAnchorClient | null): void {
  if (!isDocOpen() || stepDelta === 0) return;
  const base = fitPage ? currentCssScale : manualZoom;
  const rawSteps = base / ZOOM_STEP;
  const nextStep =
    stepDelta > 0
      ? Math.floor(rawSteps + 0.001) + stepDelta
      : Math.ceil(rawSteps - 0.001) + stepDelta;
  setPdfZoom(nextStep * ZOOM_STEP, anchorClient);
}

function stepZoom(direction: 1 | -1, anchorClient?: ZoomAnchorClient | null): void {
  stepZoomBy(direction, anchorClient);
}

function toggleFitPage(anchorClient?: ZoomAnchorClient | null): void {
  if (!isDocOpen()) return;
  const prevContinuousLayout = isContinuousMode()
    ? zoomCamera?.continuousLayout ??
      committedContinuousLayout ??
      cachedContinuousLayout ??
      getOrBuildContinuousLayout()
    : null;
  fitPage = !fitPage;
  scheduleZoomRender(fitPage ? "fit" : "zoom", anchorClient, prevContinuousLayout);
}

function getArrowPanStep(key: string): { dx: number; dy: number } {
  switch (key) {
    case "ArrowLeft":
      return { dx: -KEY_PAN_TAP_PX, dy: 0 };
    case "ArrowRight":
      return { dx: KEY_PAN_TAP_PX, dy: 0 };
    case "ArrowUp":
      return { dx: 0, dy: -KEY_PAN_TAP_PX };
    case "ArrowDown":
      return { dx: 0, dy: KEY_PAN_TAP_PX };
    default:
      return { dx: 0, dy: 0 };
  }
}

function handleKeyDown(event: KeyboardEvent): void {
  if (
    !isPdfActive() ||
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
      pdfPageJump?.open();
    } else if (event.key === "=" || event.key === "+") {
      event.preventDefault();
      recordZoomOrPanInteraction();
      stepZoom(1);
    } else if (event.key === "-") {
      event.preventDefault();
      recordZoomOrPanInteraction();
      stepZoom(-1);
    } else if (event.key === "0") {
      event.preventDefault();
      recordZoomOrPanInteraction();
      setPdfZoom(1.0);
    }
    return;
  }

  const continuous = isContinuousMode();
  const zoomedIn = isZoomedInBeyondFit();
  const inputKind: TurnInputKind = event.repeat ? "repeat" : "discrete";

  switch (event.key) {
    case "ArrowLeft":
    case "ArrowRight":
    case "ArrowUp":
    case "ArrowDown": {
      event.preventDefault();
      const canContinuousPan =
        continuous &&
        (event.key === "ArrowUp" ||
          event.key === "ArrowDown" ||
          (viewportEl !== null && viewportEl.scrollWidth > viewportEl.clientWidth + 1));
      if (zoomedIn || canContinuousPan) {
        if (zoomCamera) {
          settleZoomCamera();
        }
        recordZoomOrPanInteraction();
        if (!event.repeat) {
          if (activePanKeys.size === 0) {
            keyPanHoldStartAt = performance.now();
          }
          activePanKeys.add(event.key);
          const step = getArrowPanStep(event.key);
          addSmoothScrollDelta(step.dx, step.dy);
        }
      } else if (continuous) {
        if (!event.repeat) {
          void stepContinuousRow(event.key === "ArrowLeft" ? -1 : 1);
        }
      } else {
        turnPage(
          event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 1,
          inputKind,
          event.timeStamp
        );
      }
      break;
    }
    case "PageUp":
      event.preventDefault();
      if (continuous) {
        if (zoomCamera) settleZoomCamera();
        recordZoomOrPanInteraction();
        const pageStep = Math.max(120, Math.round((viewportEl?.clientHeight || 600) * 0.9));
        addSmoothScrollDelta(0, -pageStep);
      } else {
        turnPage(-1, inputKind, event.timeStamp);
      }
      break;
    case "PageDown":
      event.preventDefault();
      if (continuous) {
        if (zoomCamera) settleZoomCamera();
        recordZoomOrPanInteraction();
        const pageStep = Math.max(120, Math.round((viewportEl?.clientHeight || 600) * 0.9));
        addSmoothScrollDelta(0, pageStep);
      } else {
        turnPage(1, inputKind, event.timeStamp);
      }
      break;
    case " ":
      if (event.target instanceof HTMLButtonElement) return;
      event.preventDefault();
      if (!event.repeat) {
        spaceKeyDown = true;
        spaceUsedForPan = false;
        clearTextHoverTimer();
        setTextHoverReady(false);
        updateViewportCursorClasses();
      }
      break;
    case "Home":
      event.preventDefault();
      void goToPdfPage(0);
      break;
    case "End":
      event.preventDefault();
      void goToPdfPage(pageCount - 1);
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
        if (canTogglePdfSpread()) {
          cycleSpreadMode();
        }
      }
      break;
    case "c":
    case "C":
      if (!event.shiftKey && !event.altKey) {
        event.preventDefault();
        togglePdfScrollMode();
      }
      break;
    case "g":
    case "G":
      event.preventDefault();
      if (isCurrentPdfSpreadPaired()) {
        toggleBookGutterEnabled();
      }
      break;
    case "f":
    case "F":
      event.preventDefault();
      toggleFitPage();
      break;
    case "+":
      event.preventDefault();
      recordZoomOrPanInteraction();
      stepZoom(1);
      break;
    case "-":
      event.preventDefault();
      recordZoomOrPanInteraction();
      stepZoom(-1);
      break;
  }
}

function getPdfNavDirectionForKey(key: string): TurnDirection | null {
  switch (key) {
    case "ArrowLeft":
    case "ArrowUp":
    case "PageUp":
      return -1;
    case "ArrowRight":
    case "ArrowDown":
    case "PageDown":
      return 1;
    default:
      return null;
  }
}

function handleKeyUp(event: KeyboardEvent): void {
  const navDir = getPdfNavDirectionForKey(event.key);
  if (navDir !== null) {
    pdfTurnQueue.cancelRepeat(navDir);
    cancelPendingRepeatTimings(navDir);
  }
  if (
    event.key === "ArrowLeft" ||
    event.key === "ArrowRight" ||
    event.key === "ArrowUp" ||
    event.key === "ArrowDown"
  ) {
    activePanKeys.delete(event.key);
    if (activePanKeys.size === 0 && smoothScrollRafId === null) {
      scheduleGlUploadStep();
    }
  }

  if (event.key === " " && spaceKeyDown) {
    const shouldTurn =
      !spaceUsedForPan &&
      isPdfActive() &&
      !isSettingsOpen() &&
      !isThumbnailOverviewOpen() &&
      !isContextMenuOpen() &&
      !isEditableTarget(event.target) &&
      !(event.target instanceof HTMLButtonElement);
    spaceKeyDown = false;
    spaceUsedForPan = false;
    updateViewportCursorClasses();
    scheduleTextHoverIdleCheck();
    if (shouldTurn) {
      if (isContinuousMode()) {
        if (zoomCamera) settleZoomCamera();
        recordZoomOrPanInteraction();
        const pageStep = Math.max(120, Math.round((viewportEl?.clientHeight || 600) * 0.9));
        addSmoothScrollDelta(0, (event.shiftKey ? -1 : 1) * pageStep);
      } else {
        turnPage(event.shiftKey ? -1 : 1, "discrete", event.timeStamp);
      }
    }
  }
}

function normalizeWheelDeltas(event: WheelEvent): { dx: number; dy: number } {
  let dx = event.deltaX;
  let dy = event.deltaY;
  if (event.deltaMode === 1) {
    dx *= 40;
    dy *= 40;
  } else if (event.deltaMode === 2) {
    dx *= viewportEl?.clientWidth || window.innerWidth;
    dy *= viewportEl?.clientHeight || window.innerHeight;
  }
  if (event.shiftKey && dx === 0 && dy !== 0) {
    dx = dy;
    dy = 0;
  }
  return { dx, dy };
}

function handleWheel(event: WheelEvent): void {
  if (!isPdfActive() || !viewportEl) return;

  if (event.ctrlKey || event.metaKey) {
    event.preventDefault();
    recordZoomOrPanInteraction();
    const anchor = { x: event.clientX, y: event.clientY };
    const dy =
      event.deltaMode === 1
        ? event.deltaY * 40
        : event.deltaMode === 2
          ? event.deltaY * (viewportEl.clientHeight || window.innerHeight)
          : event.deltaY;
    if (dy === 0) return;

    if (isDiscreteCtrlWheelEvent(event.deltaMode, dy)) {
      clearPinchSettleTimer();
      stepZoom(dy < 0 ? 1 : -1, anchor);
      return;
    }

    // Continuous touchpad pinch-to-zoom: scale smoothly per frame without 25% step jumps.
    const baseScale = fitPage ? currentCssScale : manualZoom;
    const nextScale = computeContinuousPinchZoom(baseScale, dy, MIN_MANUAL_ZOOM, MAX_MANUAL_ZOOM);
    applyDirectPinchZoom(nextScale, anchor);
    clearPinchSettleTimer();
    pinchSettleTimer = window.setTimeout(() => {
      pinchSettleTimer = null;
      if (zoomCamera?.isPinchControlled) {
        settleZoomCamera();
      }
    }, PINCH_SETTLE_IDLE_MS);
    return;
  }

  if (zoomCamera) {
    settleZoomCamera();
  }

  // While zoomed in or in Continuous scroll mode, wheel scrolling pans smoothly
  // inside the scrollable viewport instead of triggering discrete Paged page turns.
  if (isZoomedInBeyondFit() || isContinuousMode()) {
    wheelTurnDelta = 0;
    recordZoomOrPanInteraction();
    const { dx, dy } = normalizeWheelDeltas(event);
    if (dx === 0 && dy === 0) return;

    const isDiscreteWheel =
      event.deltaMode !== 0 ||
      event.shiftKey ||
      Math.abs(dy) >= 48 ||
      Math.abs(dx) >= 48;
    if (isDiscreteWheel) {
      event.preventDefault();
      addSmoothScrollDelta(dx, dy);
    } else {
      // Preserve native 1:1 WebView2 Precision Touchpad scrolling.
      cancelSmoothScroll();
    }
    return;
  }

  if (event.deltaY === 0 || Math.abs(event.deltaY) < Math.abs(event.deltaX)) {
    return;
  }

  const { dy: pixelDeltaY } = normalizeWheelDeltas(event);
  event.preventDefault();
  recordUserInteraction();

  if (wheelIdleTimer !== null) {
    window.clearTimeout(wheelIdleTimer);
  }
  wheelIdleTimer = window.setTimeout(() => {
    wheelIdleTimer = null;
    wheelTurnDelta = 0;
  }, 180);

  // Reset accumulated delta immediately when scrolling direction reverses.
  if (
    (wheelTurnDelta > 0 && pixelDeltaY < 0) ||
    (wheelTurnDelta < 0 && pixelDeltaY > 0)
  ) {
    wheelTurnDelta = 0;
  }

  wheelTurnDelta += pixelDeltaY;
  if (Math.abs(wheelTurnDelta) >= WHEEL_PIXELS_PER_PAGE) {
    const step: TurnDirection = wheelTurnDelta > 0 ? 1 : -1;
    wheelTurnDelta = 0;
    turnPage(step, "discrete", event.timeStamp);
  }
}

function isScrollbarClick(clientX: number, clientY: number): boolean {
  if (isContinuousMode()) return false;
  return isViewportScrollbarClick(viewportEl, clientX, clientY);
}

function shouldAllowTextSelectOnPress(
  button: number,
  target: EventTarget | null,
  clientX: number,
  clientY: number
): boolean {
  return (
    button === 0 &&
    !spaceKeyDown &&
    isTextHoverReady &&
    isTargetOrPointOverText(target, clientX, clientY)
  );
}

const pdfGestures = createReaderGestureController({
  getViewportEl: () => viewportEl,
  isActive: () => isPdfActive(),
  isZoomed: () => (isContinuousMode() ? canContinuousViewportScroll() : isZoomedInBeyondFit()),
  supportsZoom: () => true,
  supportsTextSelection: () => true,
  getReadingDirection: () => "ltr",
  isSpaceKeyDown: () => spaceKeyDown,
  isScrollbarHit: (clientX, clientY) => isScrollbarClick(clientX, clientY),
  isLinkTarget: (target) =>
    typeof Element !== "undefined" &&
    target instanceof Element &&
    Boolean(target.closest(".pdf-link-item")),
  isTextTarget: (target, localClientX, localClientY) =>
    isTargetOrPointOverText(target, localClientX, localClientY),
  hasTextSelection: () => {
    const sel = window.getSelection();
    return Boolean(
      sel &&
        !sel.isCollapsed &&
        sel.rangeCount > 0 &&
        sel.anchorNode &&
        (pageStageEl?.contains(sel.anchorNode) || continuousStageEl?.contains(sel.anchorNode))
    );
  },
  clearTextSelection: () => {
    const sel = window.getSelection();
    if (sel && !sel.isCollapsed) {
      sel.removeAllRanges();
    }
    updateTextSelectionClass();
  },
  onPreparePenTextSelect: () => {
    if (zoomCamera) {
      settleZoomCamera();
    }
    cancelSmoothScroll();
    clearTextHoverTimer();
    setTextHoverReady(true);
  },
  canStartInteractiveDrag: (pointerType, target, localClientX, localClientY) => {
    if (!isPdfInteractiveDragEnabled()) return false;
    if (
      pointerType === "mouse" &&
      shouldAllowTextSelectOnPress(0, target, localClientX, localClientY)
    ) {
      return false;
    }
    return true;
  },
  onStartInteractiveDrag: (info) => startPdfInteractiveDrag(info),
  onTurnPage: (dir, ts) => {
    if (isContinuousMode()) {
      void stepContinuousRow(dir);
    } else {
      turnPage(dir, "discrete", ts);
    }
  },
  onDoubleTapZoom: (anchor) => {
    recordZoomOrPanInteraction();
    if (fitPage) {
      setPdfZoom(DOUBLE_TAP_ZOOM_SCALE, anchor);
    } else {
      toggleFitPage(anchor);
    }
  },
  onPanStart: () => {
    if (zoomCamera) {
      settleZoomCamera();
    }
    recordZoomOrPanInteraction();
    cancelSmoothScroll();
    clearTextHoverTimer();
    setTextHoverReady(false);
    gesturePanning = true;
    updateViewportCursorClasses();
  },
  onPanMove: () => {
    recordZoomOrPanInteraction();
    if (isWebGlActive()) {
      requestPdfWebGlRender();
    }
  },
  onPanEnd: (moved, startedOnLink) => {
    gesturePanning = false;
    updateViewportCursorClasses();
    if (moved) {
      if (startedOnLink) {
        clearSuppressLinkClick();
        suppressNextLinkClick = true;
        suppressLinkClickTimer = window.setTimeout(() => {
          suppressLinkClickTimer = null;
          suppressNextLinkClick = false;
        }, 60);
      }
      flushPendingCanvasPaints();
      if (isWebGlActive()) {
        cancelScheduledPdfWebGlRender();
        renderPdfWebGlScene();
        finalizeGlPerfBurst("pan");
      }
      scheduleGlUploadStep();
      if (
        pendingZoomRenderReason !== null &&
        zoomCamera === null &&
        zoomRenderTimer === null &&
        isDocOpen()
      ) {
        schedulePostSettleZoomRender(pendingZoomRenderReason);
      } else {
        if (isContinuousMode()) {
          scheduleContinuousScrollRender(computeContinuousScrollRenderDelayMs(fitPage));
        }
        scheduleScrollSharpen();
      }
      scheduleBackgroundPrerender();
    } else {
      flushPendingCanvasPaints();
    }
  },
  onPinchStart: (center, distance) => {
    const activeStageEl = getActiveZoomStageEl();
    if (!viewportEl || !activeStageEl) return;
    panDrag = null;
    gesturePanning = false;
    cancelSmoothScroll();
    clearPinchSettleTimer();
    clearTextHoverTimer();
    setTextHoverReady(false);

    let vpLeft: number;
    let vpTop: number;
    let stageX: number;
    let stageY: number;
    let stageW: number;
    let stageH: number;
    if (zoomCamera) {
      vpLeft = zoomCamera.vpLeft;
      vpTop = zoomCamera.vpTop;
      stageX = zoomCamera.currScreenX;
      stageY = zoomCamera.currScreenY;
      stageW = zoomCamera.currW;
      stageH = zoomCamera.currH;
    } else {
      const vpRect = viewportEl.getBoundingClientRect();
      const stageRect = activeStageEl.getBoundingClientRect();
      vpLeft = vpRect.left + viewportEl.clientLeft;
      vpTop = vpRect.top + viewportEl.clientTop;
      stageX = stageRect.left - vpLeft;
      stageY = stageRect.top - vpTop;
      stageW = stageRect.width || activeStageEl.offsetWidth;
      stageH = stageRect.height || activeStageEl.offsetHeight;
    }

    const anchorVpX = center.x - vpLeft;
    const anchorVpY = center.y - vpTop;
    const anchorRelX = stageW > 0 ? clamp((anchorVpX - stageX) / stageW, 0, 1) : 0.5;
    const anchorRelY = stageH > 0 ? clamp((anchorVpY - stageY) / stageH, 0, 1) : 0.5;
    const startScale = fitPage ? currentCssScale : manualZoom;
    touchPinchState = {
      startDistance: distance,
      startScale,
      anchorRelX,
      anchorRelY,
    };
    applyDirectPinchZoom(startScale, center, { relX: anchorRelX, relY: anchorRelY });
  },
  onPinchMove: (center, distance) => {
    if (!touchPinchState) return;
    const nextScale = computePinchTargetScale(
      touchPinchState.startScale,
      touchPinchState.startDistance,
      distance,
      MIN_MANUAL_ZOOM,
      MAX_MANUAL_ZOOM
    );
    applyDirectPinchZoom(nextScale, center, {
      relX: touchPinchState.anchorRelX,
      relY: touchPinchState.anchorRelY,
    });
  },
  onPinchEnd: () => {
    touchPinchState = null;
    clearPinchSettleTimer();
    if (zoomCamera) {
      settleZoomCamera();
    }
    updateViewportCursorClasses();
  },
});

function handleViewportMouseDown(event: MouseEvent): void {
  if (!isPdfActive() || !viewportEl) return;
  const scrollbarHit = isScrollbarClick(event.clientX, event.clientY);
  if (scrollbarHit) {
    cancelSmoothScroll();
    return;
  }
  if (
    shouldUseNativeMiddleClickAutoscroll({
      isContinuousMode: isContinuousMode(),
      button: event.button,
      isScrollbarHit: false,
    })
  ) {
    return;
  }

  if (
    event.button === 1 ||
    (event.button === 0 &&
      !pdfGestures.isPenTextSelecting() &&
      !shouldAllowTextSelectOnPress(event.button, event.target, event.clientX, event.clientY))
  ) {
    event.preventDefault();
  }
}

function handleViewportPointerDown(event: PointerEvent): void {
  if (!isPdfActive() || !viewportEl) return;
  if (event.pointerType !== "mouse") return;
  if (event.button !== 0 && event.button !== 1) return;
  const scrollbarHit = isScrollbarClick(event.clientX, event.clientY);
  if (scrollbarHit) {
    if (zoomCamera) {
      settleZoomCamera();
    }
    cancelSmoothScroll();
    return;
  }
  if (
    shouldUseNativeMiddleClickAutoscroll({
      isContinuousMode: isContinuousMode(),
      button: event.button,
      isScrollbarHit: false,
    })
  ) {
    if (zoomCamera) {
      settleZoomCamera();
    }
    cancelSmoothScroll();
    clearTextHoverTimer();
    setTextHoverReady(false);
    return;
  }

  if (zoomCamera) {
    settleZoomCamera();
  }

  lastPointerClientX = event.clientX;
  lastPointerClientY = event.clientY;
  viewportEl.focus({ preventScroll: true });

  if (shouldAllowTextSelectOnPress(event.button, event.target, event.clientX, event.clientY)) {
    cancelSmoothScroll();
    return;
  }

  if (event.button === 0 && isPdfInteractiveDragEnabled()) {
    cancelSmoothScroll();
    return;
  }

  recordZoomOrPanInteraction();
  cancelSmoothScroll();
  clearTextHoverTimer();
  setTextHoverReady(false);

  if (spaceKeyDown && event.button === 0) {
    spaceUsedForPan = true;
  }

  const startedOnLink =
    event.target instanceof Element && Boolean(event.target.closest(".pdf-link-item"));
  panDrag = {
    pointerId: event.pointerId,
    button: event.button,
    startClientX: event.clientX,
    startClientY: event.clientY,
    startScrollLeft: viewportEl.scrollLeft,
    startScrollTop: viewportEl.scrollTop,
    moved: false,
    startedOnLink,
  };

  if (event.button === 1) {
    try {
      viewportEl.setPointerCapture(event.pointerId);
    } catch {
      // Ignore capture failures on synthetic/cancelled pointers.
    }
  }
}

function handleViewportPointerMove(event: PointerEvent): void {
  if (!isPdfActive() || !viewportEl || event.pointerType !== "mouse") return;
  lastPointerClientX = event.clientX;
  lastPointerClientY = event.clientY;

  if (panDrag) return;
  // Keep text-select mode active while dragging to highlight text.
  if ((event.buttons & 1) !== 0) return;

  if (spaceKeyDown) {
    clearTextHoverTimer();
    setTextHoverReady(false);
    return;
  }

  if (isTextHoverReady) {
    const stillOverText = isTargetOrPointOverText(event.target, event.clientX, event.clientY);
    const distSq =
      (event.clientX - textHoverAnchorX) ** 2 + (event.clientY - textHoverAnchorY) ** 2;
    if (!stillOverText || distSq > TEXT_HOVER_MOVE_TOLERANCE_PX * TEXT_HOVER_MOVE_TOLERANCE_PX) {
      setTextHoverReady(false);
      scheduleTextHoverIdleCheck();
    }
    return;
  }

  scheduleTextHoverIdleCheck();
}

function handleWindowPointerMove(event: PointerEvent): void {
  if (event.pointerType !== "mouse") return;
  if (!panDrag || event.pointerId !== panDrag.pointerId || !viewportEl) return;

  lastPointerClientX = event.clientX;
  lastPointerClientY = event.clientY;

  const dx = event.clientX - panDrag.startClientX;
  const dy = event.clientY - panDrag.startClientY;

  if (
    !panDrag.moved &&
    dx * dx + dy * dy >= PAN_DRAG_THRESHOLD_PX * PAN_DRAG_THRESHOLD_PX
  ) {
    panDrag.moved = true;
    updateViewportCursorClasses();
    try {
      viewportEl.setPointerCapture(event.pointerId);
    } catch {
      // Ignore if pointer already lifted.
    }
  }

  if (panDrag.moved) {
    recordZoomOrPanInteraction();
    viewportEl.scrollLeft = panDrag.startScrollLeft - dx;
    viewportEl.scrollTop = panDrag.startScrollTop - dy;
    if (isWebGlActive()) {
      requestPdfWebGlRender();
    }
  }
}

function finishPanDrag(event: PointerEvent): void {
  if (event.pointerType !== "mouse") return;

  if (!panDrag) {
    if (isPdfActive()) {
      updateTextSelectionClass();
      scheduleTextHoverIdleCheck();
    }
    return;
  }
  if (event.pointerId !== panDrag.pointerId) return;

  const finished = panDrag;
  panDrag = null;
  try {
    if (viewportEl?.hasPointerCapture(event.pointerId)) {
      viewportEl.releasePointerCapture(event.pointerId);
    }
  } catch {
    // Ignore release errors when pointer capture already ended.
  }

  updateViewportCursorClasses();

  if (finished.moved) {
    if (finished.startedOnLink) {
      clearSuppressLinkClick();
      suppressNextLinkClick = true;
      suppressLinkClickTimer = window.setTimeout(() => {
        suppressLinkClickTimer = null;
        suppressNextLinkClick = false;
      }, 60);
    }
    flushPendingCanvasPaints();
    if (isWebGlActive()) {
      cancelScheduledPdfWebGlRender();
      renderPdfWebGlScene();
      finalizeGlPerfBurst("pan");
    }
    scheduleGlUploadStep();
    if (
      pendingZoomRenderReason !== null &&
      zoomCamera === null &&
      zoomRenderTimer === null &&
      isDocOpen()
    ) {
      schedulePostSettleZoomRender(pendingZoomRenderReason);
    } else {
      if (isContinuousMode()) {
        scheduleContinuousScrollRender(computeContinuousScrollRenderDelayMs(fitPage));
      }
      scheduleScrollSharpen();
    }
    scheduleBackgroundPrerender();
  } else {
    if (finished.button === 0 && !finished.startedOnLink) {
      window.getSelection()?.removeAllRanges();
      updateTextSelectionClass();
    }
    flushPendingCanvasPaints();
  }

  scheduleTextHoverIdleCheck();
}

function handleViewportPointerLeave(event: PointerEvent): void {
  if (event.pointerType !== "mouse") return;
  lastPointerClientX = null;
  lastPointerClientY = null;
  clearTextHoverTimer();
  if (!panDrag) {
    setTextHoverReady(false);
  }
}

function handleWindowBlur(): void {
  pdfTurnQueue.cancelRepeat();
  cancelPendingRepeatTimings();
  if (!isPdfActive()) return;
  spaceKeyDown = false;
  spaceUsedForPan = false;
  activePanKeys.clear();
  touchPinchState = null;
  clearPinchSettleTimer();
  panDrag = null;
  cancelOverlayScrollbarDrag();
  gesturePanning = false;
  pdfGestures.reset();
  lastPointerClientX = null;
  lastPointerClientY = null;
  clearTextHoverTimer();
  setTextHoverReady(false);
  settleZoomCamera();
  cancelSmoothScroll();
  flushPendingCanvasPaints();
  finalizeGlPerfBurst("pan");
  scheduleGlUploadStep();
  updateViewportCursorClasses();
}

function resolvePdfContextLink(target: EventTarget | null): ContextMenuLinkInfo | null {
  if (!(target instanceof Element)) return null;
  const anchor = target.closest("a.pdf-link-item");
  if (!(anchor instanceof HTMLAnchorElement)) return null;

  const targetPageRaw = anchor.dataset.pdfTargetPage;
  if (targetPageRaw !== undefined) {
    const targetPage = Number.parseInt(targetPageRaw, 10);
    if (Number.isInteger(targetPage) && targetPage >= 0) {
      return {
        href: `#page-${targetPage + 1}`,
        isExternal: false,
        onOpen: () => {
          void goToPdfPage(targetPage);
        },
      };
    }
  }

  const uri = anchor.dataset.pdfExternalUri;
  if (uri) {
    return {
      href: uri,
      isExternal: true,
      onOpen: () => {
        void invoke("open_external_url", { url: uri }).catch((err) => {
          console.warn("Could not open PDF link:", err);
        });
      },
    };
  }
  return null;
}

function resolvePdfContextImage(parentX: number, parentY: number): ContextMenuImageSource | null {
  if (!isDocOpen()) return null;
  if (isContinuousMode()) {
    for (const slot of continuousMountedSlots.values()) {
      if (slot.rootEl.hidden || slot.pageIndex < 0) continue;
      const rect = slot.rootEl.getBoundingClientRect();
      if (
        rect.width <= 0 ||
        rect.height <= 0 ||
        parentX < rect.left ||
        parentX > rect.right ||
        parentY < rect.top ||
        parentY > rect.bottom
      ) {
        continue;
      }
      const meta = pageMetadataCache.get(slot.pageIndex);
      if (!meta?.images?.length) continue;
      const normX = (parentX - rect.left) / rect.width;
      const normY = (parentY - rect.top) / rect.height;
      const hit = hitTestPdfImageRect(meta.images, normX, normY);
      if (hit) {
        return {
          kind: "pdf",
          docId: openedDocId,
          pageIndex: slot.pageIndex,
          objectIndex: hit.objectIndex,
          suggestedName: `page-${slot.pageIndex + 1}-image.png`,
        };
      }
    }
    return null;
  }
  const activeLayout = computeActiveSpreadLayout();
  for (let i = 0; i < slots.length; i += 1) {
    const slot = slots[i];
    if (!slot.rootEl || slot.rootEl.hidden) continue;
    const rect = slot.rootEl.getBoundingClientRect();
    if (
      rect.width <= 0 ||
      rect.height <= 0 ||
      parentX < rect.left ||
      parentX > rect.right ||
      parentY < rect.top ||
      parentY > rect.bottom
    ) {
      continue;
    }
    const pageIndex =
      activeLayout.slots[i]?.pageIndex ??
      (slot.drawnPageIndex >= 0 ? slot.drawnPageIndex : -1);
    if (pageIndex < 0) continue;
    const meta = pageMetadataCache.get(pageIndex);
    if (!meta?.images?.length) continue;
    const normX = (parentX - rect.left) / rect.width;
    const normY = (parentY - rect.top) / rect.height;
    const hit = hitTestPdfImageRect(meta.images, normX, normY);
    if (hit) {
      return {
        kind: "pdf",
        docId: openedDocId,
        pageIndex,
        objectIndex: hit.objectIndex,
        suggestedName: `page-${pageIndex + 1}-image.png`,
      };
    }
  }
  return null;
}

function registerPdfContextMenuProvider(): void {
  registerReaderContextMenuProvider({
    id: "pdf",
    getViewportEl: () => viewportEl,
    resolveContext: ({ target, parentX, parentY, selectedText }) => {
      if (!isPdfActive()) return null;
      return {
        kind: "reader",
        format: "pdf",
        selectedText: selectedText.trim(),
        link: resolvePdfContextLink(target),
        image: resolvePdfContextImage(parentX, parentY),
        canJumpPage: pageCount > 0,
        hasToc: hasActiveToc(),
        canSearch: pageCount > 0,
        supportsZoom: true,
        isFitActive: fitPage,
        canResetZoom: fitPage || Math.abs(manualZoom - 1.0) >= 0.001,
        canToggleContinuousScroll: true,
        continuousScroll: isContinuousMode(),
        supportsFontScale: false,
        canResetFontScale: false,
        spreadMode: getSpreadMode(),
        canChangeSpreadMode: pdfHasPairableSpreads,
        canToggleSeparateCover: canTogglePdfSeparateCover(),
        separateCover: getSeparateCoverPage(),
        canToggleReadingDirection: false,
        readingDirection: "ltr",
        canToggleGutter: isCurrentPdfSpreadPaired(),
        gutterEnabled: getBookGutterEnabled(),
      };
    },
    jumpToPage: () => pdfPageJump?.open(),
    toggleToc: () => toggleTocSidebar(),
    toggleThumbnails: () => toggleThumbnailPanel(),
    toggleOverview: () => toggleThumbnailOverview(),
    openSearch: () => openSearchBar(),
    toggleFit: () => toggleFitPage(),
    resetZoom: () => setPdfZoom(1.0),
    toggleContinuousScroll: () => togglePdfScrollMode(),
    setSpreadMode: (mode) => {
      if (pdfHasPairableSpreads) {
        setSpreadMode(mode);
      }
    },
    toggleSeparateCover: () => {
      if (canTogglePdfSeparateCover()) {
        toggleSeparateCoverPage();
      }
    },
    toggleGutter: () => {
      if (isCurrentPdfSpreadPaired()) {
        toggleBookGutterEnabled();
      }
    },
    reloadPage: () => reloadCurrentPage(),
  });
}

/** Wires PDF toolbar buttons, keyboard shortcuts, smooth wheel/pan, and resize fitting. */
export function initPdfViewer(): void {
  if (initialized) return;
  initialized = true;

  if (glCanvasEl) {
    pdfWebGl = createPdfWebGlRenderer(glCanvasEl, {
      onContextLost: () => {
        cancelScheduledPdfWebGlRender();
        abortAllGlUploads();
        resetGlPerfMetrics();
        releaseAllWebGlResources(false);
      },
      onContextRestored: (restored) => {
        if (!restored) {
          disableWebGlFallback();
        } else {
          webGlEnabled = true;
          viewerEl?.classList.add("is-webgl-active");
          glCanvasEl.hidden = false;
        }
        if (isDocOpen()) {
          if (isContinuousMode()) {
            handleContinuousViewportChanged({ immediateRender: true, deferOverlays: false });
          } else {
            void showOrRenderCurrentPage();
          }
        }
      },
    });
    if (pdfWebGl) {
      webGlEnabled = true;
      viewerEl?.classList.add("is-webgl-active");
      glCanvasEl.hidden = false;
    }
  }

  void invoke<PdfCacheBudget>("pdf_get_cache_budget")
    .then((budget) => {
      if (Number.isFinite(budget.systemRamBytes) && budget.systemRamBytes > 0) {
        systemRamBytes = budget.systemRamBytes;
      }
      if (Number.isFinite(budget.bgConcurrency) && budget.bgConcurrency >= 1) {
        bgPrerenderConcurrency = Math.min(8, Math.floor(budget.bgConcurrency));
      }
      if (Number.isFinite(budget.webviewMaxFitPages) && budget.webviewMaxFitPages >= 1) {
        maxFitCachedPages = clamp(Math.floor(budget.webviewMaxFitPages), 12, 160);
      }
      if (Number.isFinite(budget.webviewFitCacheBytes) && budget.webviewFitCacheBytes > 0) {
        maxFitCacheBytes = Math.max(32 * 1024 * 1024, budget.webviewFitCacheBytes);
      }
      if (Number.isFinite(budget.webviewMaxZoomRenders) && budget.webviewMaxZoomRenders >= 1) {
        maxZoomCachedRenders = clamp(Math.floor(budget.webviewMaxZoomRenders), 2, 16);
      }
      if (Number.isFinite(budget.webviewZoomCacheBytes) && budget.webviewZoomCacheBytes > 0) {
        maxZoomCacheBytes = Math.max(64 * 1024 * 1024, budget.webviewZoomCacheBytes);
      }
      if (
        Number.isFinite(budget.webviewMaxSinglePagePixels) &&
        (budget.webviewMaxSinglePagePixels ?? 0) > 0
      ) {
        maxSinglePagePixels = clamp(
          Math.floor(budget.webviewMaxSinglePagePixels!),
          MIN_SINGLE_PAGE_PIXELS,
          DEFAULT_MAX_SINGLE_PAGE_PIXELS
        );
      }
      if (Number.isFinite(budget.webviewTotalCacheBytes) && budget.webviewTotalCacheBytes > 0) {
        maxTotalWebviewCacheBytes = Math.max(maxFitCacheBytes, budget.webviewTotalCacheBytes);
      }
    })
    .catch(() => {
      bgPrerenderConcurrency = 1;
    });

  void getReaderMemoryBudget().then((budget) => {
    if (!budget) return;
    if (
      typeof budget.thumbnailWebviewCacheBytes === "number" &&
      budget.thumbnailWebviewCacheBytes > 0
    ) {
      pdfThumbCacheBytes = budget.thumbnailWebviewCacheBytes;
    }
    if (typeof budget.thumbnailMaxEntries === "number" && budget.thumbnailMaxEntries > 0) {
      pdfThumbMaxEntries = budget.thumbnailMaxEntries;
    }
    if (typeof budget.thumbnailConcurrency === "number" && budget.thumbnailConcurrency > 0) {
      pdfThumbConcurrency = budget.thumbnailConcurrency;
    }
  });

  wireToolbarAction(homeBtn, viewportEl, () => {
    void goToPdfPage(0);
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
    updateControls();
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
    updateControls();
  });
  pdfPageJump = attachPageJumpInput({
    triggerBtn: pageInfoEl,
    inputEl: pageInputEl,
    viewportEl,
    getContext: () => {
      if (!isDocOpen() || pageCount < 1) return null;
      const visible = getActiveDisplayPages();
      return {
        currentPage: (visible[0] ?? currentPageIndex) + 1,
        totalPages: pageCount,
      };
    },
    onJump: (pageIndex) => {
      void goToPdfPage(pageIndex);
    },
  });
  wireToolbarAction(prevBtn, viewportEl, () =>
    isContinuousMode() ? void stepContinuousRow(-1) : turnPage(-1, "discrete")
  );
  wireToolbarAction(nextBtn, viewportEl, () =>
    isContinuousMode() ? void stepContinuousRow(1) : turnPage(1, "discrete")
  );
  wireToolbarAction(reloadBtn, viewportEl, () => reloadCurrentPage());
  wireToolbarAction(zoomOutBtn, viewportEl, () => stepZoom(-1));
  wireToolbarAction(zoomInBtn, viewportEl, () => stepZoom(1));
  wireToolbarAction(zoomResetBtn, viewportEl, () => setPdfZoom(1.0));
  wireToolbarAction(fitBtn, viewportEl, () => toggleFitPage());
  wireToolbarAction(scrollModeBtn, viewportEl, () => {
    togglePdfScrollMode();
  });
  subscribePdfScrollMode(() => {
    switchPdfScrollMode();
  });
  wireToolbarAction(coverBtn, viewportEl, () => {
    if (canTogglePdfSeparateCover()) {
      toggleSeparateCoverPage();
    }
  });
  wireToolbarAction(gutterBtn, viewportEl, () => {
    if (isCurrentPdfSpreadPaired()) {
      toggleBookGutterEnabled();
    }
  });

  subscribeBookGutterEnabled(() => {
    if (!isDocOpen()) {
      updateControls();
      return;
    }
    const continuous = isContinuousMode();
    pageStageEl?.classList.toggle(
      "has-gutter",
      !continuous && isCurrentPdfSpreadPaired() && getBookGutterEnabled()
    );
    updateThumbnailStripLayout({
      items: buildSpreadThumbnailItems({
        layout: pdfSpreadLayout,
        readingDirection: "ltr",
        getPageAspect: (idx) => {
          const dims = pageDimsCache.get(idx) ?? defaultPageDims;
          return dims.height > 0 ? dims.width / dims.height : 0.72;
        },
      }),
      activePages: getActiveDisplayPages(),
      readingDirection: "ltr",
      gutterEnabled: getBookGutterEnabled(),
    });
    if (continuous) {
      syncContinuousSlotPool(
        getOrBuildContinuousLayout(),
        continuousVisibleWindow,
        window.devicePixelRatio || 1,
        false
      );
    }
    updateControls();
    if (isWebGlActive()) {
      renderPdfWebGlScene();
    }
  });

  let lastSpreadChangeRendered = false;

  const handlePdfSpreadLayoutChange = (): void => {
    cancelPdfTurnAnimation("cancel");
    pdfSpreadLayoutVersion += 1;
    if (!isDocOpen()) {
      lastSpreadChangeRendered = false;
      updateControls();
      return;
    }
    pdfTurnQueue.reset();
    pendingTurnTimings.length = 0;
    cachedSpreadLayout = null;
    cachedContinuousLayout = null;
    const continuous = isContinuousMode();
    const prevVisible = getActiveDisplayPages();
    rebuildPdfSpreadLayout();
    currentPageIndex = normalizeSpreadAnchorInLayout(currentPageIndex, pdfSpreadLayout);
    updateThumbnailStripLayout({
      items: buildSpreadThumbnailItems({
        layout: pdfSpreadLayout,
        readingDirection: "ltr",
        getPageAspect: (idx) => {
          const dims = pageDimsCache.get(idx) ?? defaultPageDims;
          return dims.height > 0 ? dims.width / dims.height : 0.72;
        },
      }),
      activePages: getActiveDisplayPages(),
      readingDirection: "ltr",
      gutterEnabled: getBookGutterEnabled(),
    });
    if (continuous) {
      const layout = getOrBuildContinuousLayout();
      if (fitPage) {
        currentCssScale = layout.effectiveFitScale;
      }
      applyContinuousStageGeometry(layout, { skipWebGlRender: true });
      if (viewportEl) {
        const targetTop = computeContinuousScrollTopForPage(
          layout,
          currentPageIndex,
          viewportEl.clientHeight,
          VIEWPORT_PADDING
        );
        continuousSuppressScrollSyncUntil = performance.now() + 48;
        viewportEl.scrollTop = targetTop;
        continuousLastScrollTop = viewportEl.scrollTop;
        pdfScrollTracker.syncFromViewport();
      }
      lastSpreadChangeRendered = true;
      handleContinuousViewportChanged({ immediateRender: true, deferOverlays: false });
      positionChangeCallback?.(currentPageIndex, getSeparateCoverPage());
      updateControls();
      return;
    }
    const nextVisible = getActiveSpreadPages();
    if (
      prevVisible.length === nextVisible.length &&
      prevVisible.every((page, idx) => page === nextVisible[idx])
    ) {
      lastSpreadChangeRendered = false;
      positionChangeCallback?.(currentPageIndex, getSeparateCoverPage());
      updateControls();
      scheduleBackgroundPrerender();
      return;
    }
    lastSpreadChangeRendered = true;
    inFlightFgSpread = null;
    goToPdfPage(currentPageIndex, true);
  };

  subscribeTwoPageMode(handlePdfSpreadLayoutChange);
  subscribeSeparateCoverPage(handlePdfSpreadLayoutChange);
  subscribePageTurnAnimation((mode: PageTurnAnimation) => {
    if (mode === "none") {
      cancelPdfTurnAnimation("cancel");
    }
  });

  subscribeShowPdfPerfReadout((enabled) => {
    if (!enabled) {
      resetGlPerfMetrics();
      pendingTurnTimings.length = 0;
    }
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
        flushContinuousPositionSave();
      }
    },
    { capture: true }
  );
  window.addEventListener("pagehide", () => flushContinuousPositionSave(), { capture: true });
  window.addEventListener("beforeunload", () => flushContinuousPositionSave(), { capture: true });
  window.addEventListener("pointermove", handleWindowPointerMove);
  window.addEventListener("pointerup", finishPanDrag);
  window.addEventListener("pointercancel", finishPanDrag);
  document.addEventListener("selectionchange", updateTextSelectionClass);

  viewportEl?.addEventListener("wheel", handleWheel, { passive: false });
  viewportEl?.addEventListener(
    "scroll",
    () => {
      pdfScrollTracker.handleScrollEvent();
      if (isContinuousMode()) {
        if (zoomCamera === null && performance.now() >= continuousSuppressScrollSyncUntil) {
          handleContinuousViewportChanged({ immediateRender: false, deferOverlays: true });
        }
        return;
      }
      if (
        isWebGlActive() &&
        zoomCamera === null &&
        (viewportEl.scrollLeft !== lastGlRenderedScrollLeft ||
          viewportEl.scrollTop !== lastGlRenderedScrollTop)
      ) {
        requestPdfWebGlRender();
      }
      scheduleScrollSharpen();
    },
    { passive: true }
  );
  viewportEl?.addEventListener("mousedown", handleViewportMouseDown);
  viewportEl?.addEventListener("auxclick", (event) => {
    if (event.button === 1 && isPdfActive()) {
      event.preventDefault();
    }
  });
  viewportEl?.addEventListener("dragstart", (event) => {
    if (isPdfActive()) {
      event.preventDefault();
    }
  });
  viewportEl?.addEventListener("pointerdown", handleViewportPointerDown);
  viewportEl?.addEventListener("pointermove", handleViewportPointerMove);
  viewportEl?.addEventListener("pointerleave", handleViewportPointerLeave);
  pdfGestures.attachTarget(viewportEl);
  setupContinuousOverlayScrollbars();

  if (viewportEl) {
    const handlePdfViewportOrDprChange = (forceDprRefresh = false) => {
      if (!isPdfActive()) return;
      const nextWidth = viewportEl.offsetWidth || viewportEl.clientWidth;
      const nextHeight = viewportEl.offsetHeight || viewportEl.clientHeight;
      const nextDpr = window.devicePixelRatio || 1;
      const dprChanged = forceDprRefresh || nextDpr !== lastViewportDpr;
      if (!dprChanged && nextWidth === lastViewportWidth && nextHeight === lastViewportHeight) {
        return;
      }

      lastViewportWidth = nextWidth;
      lastViewportHeight = nextHeight;
      lastViewportDpr = nextDpr;
      cancelPdfTurnAnimation("cancel");
      cachedSpreadLayout = null;
      cachedContinuousLayout = null;
      refreshCachedViewportMetrics();
      const winSize = getWindowViewportSize();
      const modeFlipped = setSpreadViewportSize(winSize.width, winSize.height);
      if (modeFlipped && lastSpreadChangeRendered) {
        if (resizeRafId !== null) {
          cancelAnimationFrame(resizeRafId);
          resizeRafId = null;
        }
        if (resizeRenderTimer !== null) {
          window.clearTimeout(resizeRenderTimer);
          resizeRenderTimer = null;
        }
        return;
      }
      if (zoomCamera) {
        settleZoomCamera();
      }
      if (isContinuousMode()) {
        const anchorPage = currentPageIndex;
        const layout = getOrBuildContinuousLayout();
        if (!fitPage) {
          cancelSmoothScroll();
          applyContinuousStageGeometry(layout, { preserveCenterOnResize: true });
          updateContinuousVisibleState({ deferOverlays: true });
          if (dprChanged && isWebGlActive()) {
            cancelScheduledPdfWebGlRender();
            renderPdfWebGlScene();
          }
          scheduleInteractiveOverlaySync(openedDocId);
          scheduleScrollSharpen();
          return;
        }
        currentCssScale = layout.effectiveFitScale;
        if (resizeRafId === null) {
          resizeRafId = requestAnimationFrame(() => {
            resizeRafId = null;
            if (isPdfActive() && fitPage && isContinuousMode()) {
              applyImmediateCanvasSize();
              if (viewportEl) {
                const resizedLayout = getOrBuildContinuousLayout();
                const targetTop = computeContinuousScrollTopForPage(
                  resizedLayout,
                  anchorPage,
                  viewportEl.clientHeight,
                  VIEWPORT_PADDING
                );
                continuousSuppressScrollSyncUntil = performance.now() + 48;
                viewportEl.scrollTop = targetTop;
                continuousLastScrollTop = viewportEl.scrollTop;
                pdfScrollTracker.syncFromViewport();
              }
              updateContinuousVisibleState({ deferOverlays: true });
              syncContinuousOverlayScrollbars();
              if (isWebGlActive()) {
                cancelScheduledPdfWebGlRender();
                renderPdfWebGlScene();
              }
            }
          });
        }
        if (resizeRenderTimer !== null) {
          window.clearTimeout(resizeRenderTimer);
        }
        resizeRenderTimer = window.setTimeout(() => {
          resizeRenderTimer = null;
          if (isPdfActive() && fitPage && isContinuousMode()) {
            void renderContinuousVisibleForeground({ deferOverlays: false, reason: "resize" });
          }
        }, RESIZE_CRISP_DELAY_MS);
        return;
      }
      if (!fitPage) {
        cancelSmoothScroll();
        applySpreadStageGeometry(computeActiveSpreadLayout(), { preserveCenterOnResize: true });
        if (dprChanged && isWebGlActive()) {
          cancelScheduledPdfWebGlRender();
          renderPdfWebGlScene();
        }
        scheduleScrollSharpen();
        return;
      }

      if (resizeRafId === null) {
        resizeRafId = requestAnimationFrame(() => {
          resizeRafId = null;
          if (isPdfActive() && fitPage) {
            applyImmediateCanvasSize();
          }
        });
      }

      if (resizeRenderTimer !== null) {
        window.clearTimeout(resizeRenderTimer);
      }
      resizeRenderTimer = window.setTimeout(() => {
        resizeRenderTimer = null;
        if (isPdfActive() && fitPage) {
          void renderCurrentPageForeground(currentPageIndex, { reason: "resize" });
        }
      }, RESIZE_CRISP_DELAY_MS);
    };
    if (typeof ResizeObserver !== "undefined") {
      const observer = new ResizeObserver(() => handlePdfViewportOrDprChange(false));
      observer.observe(viewportEl);
    }
    subscribeDevicePixelRatioChange(() => handlePdfViewportOrDprChange(true));
  }

  updateControls();
}
