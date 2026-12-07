// Two-slot reflowable EPUB spread renderer matching Apple Books layout:
// loads only active chapter(s) via foliate-js's book sections + SerializedFixedLoader,
// strips iframe scripts, and flows short/front-matter files side-by-side continuously.

import type { EpubBook } from "foliate-js/epub.js";
import * as CFI from "foliate-js/epubcfi.js";
import type { SerializedFixedLoader } from "./epub-fxl";
import {
  MAX_SEARCH_MATCHES,
  applyDocumentSearchHighlights,
  clearDocumentSearchHighlights,
  collectSearchableTextEntries,
  findTextMatchesInRuns,
} from "./search";
import {
  buildEndSpread,
  buildReflowTypographyCss,
  buildSpreadFromAnchor,
  computeCenteredReflowSlotLeft,
  computeReflowBookProgress,
  computeReflowSlotMetrics,
  getLinearSectionIndices,
  isSoloCenteredReflowSpread,
  resolveReflowTargetPage,
  stepReflowSpread,
  stepReflowSpreadSync,
  type EpubTypographySettings,
  type ReflowPageRef,
  type ReflowSlotMetrics,
  type ReflowSpread,
} from "./epub-reflow-layout";
import type { InteractiveDragStartInfo, InteractiveDragTurnSession } from "./gestures";
import { resolveTargetElement } from "./reader-utils";
import { getBookGutterEnabled } from "./spread";
import {
  applyDomMultiSlotCurlFrame,
  applyDomReflowTwoPageCurlFrame,
  clearDomTurnElementStyles,
  computeCurlDragGeometry,
  computeInteractiveSettleParams,
  computeInteractiveTurnProgress,
  computeReflowSameChapterSlideGutterOffsets,
  createDomCurlOverlays,
  createPageTurnAnimator,
  createReflowSlideGutterOverlays,
  decideInteractiveTurnOutcome,
  easePageTurn,
  prefersReducedMotion,
  resolvePageTurnPlan,
  resolveVisualTurnDirection,
  sampleInteractiveSettle,
  type DomCurlSlotRect,
  type PageTurnAnimation,
  type PageTurnQueuePressureEvent,
} from "./page-turn";
import {
  computeBookCoverCurlFrame,
  createDomImageCurlGlOverlay,
  parseCssOpaqueRgbColor,
  prepareSpreadCurlSession,
  solvePaperCurlDragTarget,
  type CapturedSpreadGlSpecs,
  type DomImageCurlGlOverlay,
  type DomImagePageSpec,
} from "./paper-curl-gl";
import {
  captureReflowPageCanvas,
  computeReflowPageCanvasLayout,
  releaseSnapshotCanvases,
} from "./epub-reflow-snapshot";
import {
  DARK_PAPER_BG,
  LIGHT_PAPER_BG,
  SupersededReflowLoadError,
  applySlotColumnStyles,
  applySlotThemeAndTypography,
  buildSlotStyleKey,
  disposeReflowSlotElement,
  getSlotSurfaceBg,
  measureSlotPageCount as measureRawSlotPageCount,
  mountReflowIframeSlotFromUrl,
  positionMountedSlot as positionRawMountedSlot,
  type MountedReflowSlot,
  type ReflowTheme,
} from "./epub-reflow-slot";
import {
  ReflowCaptureCache,
  buildCapturedSpreadGlSpecsFromBitmap,
  buildReflowCaptureEnvKey,
  buildReflowSpreadCacheKey,
  createReflowOsCaptureClient,
  type ReflowCaptureSectionPayload,
  type ReflowOsCaptureClient,
} from "./epub-reflow-capture";

const NEXT_SECTION_PRELOAD_DELAY_MS = 120;
const CURL_PARTNER_PREWARM_DELAY_MS = 40;
const CAPTURE_SETTLE_DELAY_MS = 80;

export type { ReflowTheme };

export interface ReflowViewState {
  isTwoPage: boolean;
  isPaired: boolean;
  atStart: boolean;
  atEnd: boolean;
  fraction: number;
  chapPage: number;
  chapPages: number;
  secCurrent: number;
  secTotal: number;
  sectionIndex: number;
  visibleSectionIndices: number[];
}

export interface CreateReflowControllerOptions {
  book: EpubBook;
  loader: SerializedFixedLoader;
  sheetEl: HTMLDivElement;
  overlayHostEl?: HTMLElement | null;
  getAvailableSize: () => { width: number; height: number };
  getTwoPageMode: () => boolean;
  getFontScale: () => number;
  getTypography: () => EpubTypographySettings;
  getResolvedTheme: () => ReflowTheme;
  getPageTurnAnimation?: () => PageTurnAnimation;
  packageDir?: "ltr" | "rtl" | null;
  onWireDocument: (doc: Document) => void;
  onUnwireDocument?: (doc: Document) => void;
  shouldSuppressLinkClick?: () => boolean;
  onExternalLink: (href: string) => void;
  onStateChange: () => void;
  onGutterSync: () => void;
}

export interface ReflowSavedPosition {
  cfi?: string;
  sectionIndex: number;
  sectionProgress: number;
}

export interface ReflowProgressSnapshot {
  cfi: string;
  sectionIndex: number;
  sectionProgress: number;
}

export interface ReflowController {
  openInitial: (saved?: ReflowSavedPosition | null) => Promise<void>;
  step: (
    direction: 1 | -1,
    inputKind?: "discrete" | "repeat",
    isBurst?: boolean
  ) => Promise<boolean>;
  startInteractiveDrag: (info: InteractiveDragStartInfo) => InteractiveDragTurnSession | null;
  handleTurnQueuePressure: (event: PageTurnQueuePressureEvent) => void;
  cancelTurnAnimation: () => void;
  syncPageTurnAnimationMode: (mode: PageTurnAnimation) => void;
  goToStart: () => Promise<void>;
  goToEnd: () => Promise<void>;
  goToPageInChapter: (pageIndex: number) => Promise<void>;
  goToSectionIndex: (sectionIndex: number) => Promise<boolean>;
  goToHref: (href: string) => Promise<boolean>;
  goToCfi: (cfi: string) => Promise<boolean>;
  goToSearchMatch: (
    sectionIndex: number,
    query: string,
    matchIndexInSection: number
  ) => Promise<boolean>;
  setSearchHighlights: (
    query: string,
    target: { sectionIndex: number; matchIndexInSection: number } | null
  ) => void;
  clearSearchHighlights: () => void;
  relayout: (reason: "resize" | "spread" | "font") => Promise<void>;
  reload: () => Promise<void>;
  setTheme: (theme: ReflowTheme) => void;
  getState: () => ReflowViewState;
  getSectionIndexForDocument: (doc: Document | null) => number | null;
  getProgressSnapshot: () => ReflowProgressSnapshot | null;
  destroy: () => void;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

/** Creates the Apple Books-style two-slot controller for reflowable EPUBs. */
export function createReflowController(options: CreateReflowControllerOptions): ReflowController {
  const {
    book,
    loader,
    sheetEl,
    overlayHostEl = null,
    getAvailableSize,
    getTwoPageMode,
    getFontScale,
    getTypography,
    getResolvedTheme,
    getPageTurnAnimation = () => "none",
    packageDir = null,
    onWireDocument,
    onUnwireDocument,
    shouldSuppressLinkClick,
    onExternalLink,
    onStateChange,
    onGutterSync,
  } = options;

  const glHostEl = overlayHostEl ?? sheetEl.parentElement ?? sheetEl;
  const linearIndices = getLinearSectionIndices(book.sections);
  const sectionSizes = book.sections.map((section) => Math.max(1, section.size || 1));
  const bookRtl = book.dir === "rtl";

  const mountedSlots = new Map<number, MountedReflowSlot>();
  const pendingSlotPromises = new Map<
    number,
    { epoch: number; promise: Promise<MountedReflowSlot> }
  >();
  const wiredDocs = new WeakSet<Document>();
  let mirrorSlot: MountedReflowSlot | null = null;
  let slotEpoch = 0;
  let mirrorLoadSeq = 0;
  let pendingMirrorLoad: {
    epoch: number;
    seq: number;
    sectionIndex: number;
    promise: Promise<MountedReflowSlot>;
  } | null = null;

  interface AuxCurlSlotHolder {
    slot: MountedReflowSlot | null;
    loading: { sectionIndex: number; promise: Promise<MountedReflowSlot | null> } | null;
    seq: number;
  }

  const reflowTurnAnimator = createPageTurnAnimator();
  let reflowTurnCleanup: (() => void) | null = null;
  let pendingReflowTurnCut = false;
  let reflowInteractiveAbort: (() => void) | null = null;
  let reflowInteractiveCommitPending = false;
  let reflowCurlGlOverlay: DomImageCurlGlOverlay | null = null;
  let reflowGlSnapshotFallbackNeeded = false;
  let captureCache: ReflowCaptureCache<ImageBitmap> | null = null;
  let osCaptureClient: ReflowOsCaptureClient | null = null;
  let captureTimer: number | null = null;
  let captureSeq = 0;
  let captureEpoch = 1;
  const captureKeepSections = new Set<number>();
  const knownSectionPageCounts = new Map<number, number>();
  const curlPartnerHolder: AuxCurlSlotHolder = { slot: null, loading: null, seq: 0 };
  const curlLeafHolder: AuxCurlSlotHolder = { slot: null, loading: null, seq: 0 };
  let curlPartnerTimer: number | null = null;

  let destroyed = false;
  let navSeq = 0;
  let currentSpread: ReflowSpread | null = null;
  let currentMetrics: ReflowSlotMetrics = computeMetrics();
  let navInFlight = false;
  let relayoutQueued = false;
  let preloadedSectionIndex: number | null = null;
  let preloadTimer: number | null = null;
  let activeSearchQuery = "";
  let activeSearchTarget: { sectionIndex: number; matchIndexInSection: number } | null = null;

  function syncSlotHighlight(slot: MountedReflowSlot): void {
    if (!slot.doc) return;
    if (!activeSearchQuery) {
      clearDocumentSearchHighlights(slot.doc);
      return;
    }
    const targetIdx =
      activeSearchTarget && activeSearchTarget.sectionIndex === slot.sectionIndex
        ? activeSearchTarget.matchIndexInSection
        : null;
    applyDocumentSearchHighlights(slot.doc, activeSearchQuery, targetIdx);
  }

  function syncMountedSlotHighlights(): void {
    for (const slot of mountedSlots.values()) {
      syncSlotHighlight(slot);
    }
    if (mirrorSlot) {
      syncSlotHighlight(mirrorSlot);
    }
    if (curlPartnerHolder.slot) {
      syncSlotHighlight(curlPartnerHolder.slot);
    }
    if (curlLeafHolder.slot) {
      syncSlotHighlight(curlLeafHolder.slot);
    }
  }

  function clearCurlPartnerTimer(): void {
    if (curlPartnerTimer !== null) {
      window.clearTimeout(curlPartnerTimer);
      curlPartnerTimer = null;
    }
  }

  function disposeAuxCurlSlotHolder(holder: AuxCurlSlotHolder): void {
    holder.seq += 1;
    holder.loading = null;
    if (!holder.slot) return;
    const old = holder.slot;
    holder.slot = null;
    disposeSlotElement(old);
  }

  function disposeCurlPartnerSlot(): void {
    clearCurlPartnerTimer();
    disposeAuxCurlSlotHolder(curlPartnerHolder);
    disposeAuxCurlSlotHolder(curlLeafHolder);
  }

  function releaseReflowTurnResources(): void {
    reflowInteractiveCommitPending = false;
    if (reflowTurnCleanup) {
      const cleanup = reflowTurnCleanup;
      reflowTurnCleanup = null;
      cleanup();
    }
    captureCache?.unpinAll();
    sheetEl.style.visibility = "";
    sheetEl.classList.remove(
      "is-page-turning",
      "is-curl-turning",
      "is-gl-curl-turning",
      "is-slide-turning"
    );
  }

  function cancelReflowTurnAnimation(mode: "cancel" | "cut" = "cancel"): void {
    pendingReflowTurnCut = true;
    const interactiveAbort = reflowInteractiveAbort;
    reflowInteractiveAbort = null;
    if (reflowTurnAnimator.isActive()) {
      if (mode === "cut") {
        reflowTurnAnimator.cut();
      } else {
        reflowTurnAnimator.cancel();
      }
    } else if (interactiveAbort) {
      interactiveAbort();
    }
    releaseReflowTurnResources();
  }

  function settleActiveReflowDragIfCommitting(): void {
    if (reflowInteractiveCommitPending) {
      cancelReflowTurnAnimation("cut");
    } else if (reflowInteractiveAbort || reflowTurnAnimator.isActive()) {
      cancelReflowTurnAnimation("cancel");
    }
  }

  function ensureAuxCurlSlot(
    holder: AuxCurlSlotHolder,
    targetSec: number,
    metrics: ReflowSlotMetrics,
    checkAborted: () => boolean
  ): Promise<MountedReflowSlot | null> {
    if (destroyed || getPageTurnAnimation() !== "curl" || prefersReducedMotion() || checkAborted()) {
      return Promise.resolve(null);
    }

    const targetStyleKey = buildSlotStyleKey(
      metrics,
      getFontScale(),
      getResolvedTheme(),
      getTypography()
    );

    if (holder.slot && holder.slot.sectionIndex === targetSec && holder.slot.doc) {
      if (holder.slot.lastStyleKey !== targetStyleKey) {
        applySlotColumnStyles(
          holder.slot,
          metrics,
          getFontScale(),
          getResolvedTheme(),
          getTypography()
        );
        measureSlotPageCount(holder.slot, metrics);
      }
      return Promise.resolve(holder.slot);
    }

    if (holder.loading && holder.loading.sectionIndex === targetSec) {
      return holder.loading.promise.then((loaded) => {
        if (!loaded || destroyed || checkAborted() || holder.slot !== loaded) {
          return null;
        }
        if (loaded.lastStyleKey !== targetStyleKey) {
          applySlotColumnStyles(
            loaded,
            metrics,
            getFontScale(),
            getResolvedTheme(),
            getTypography()
          );
          measureSlotPageCount(loaded, metrics);
        }
        return loaded;
      });
    }

    const myAuxSeq = ++holder.seq;
    const myEpoch = slotEpoch;
    if (holder.slot && holder.slot.sectionIndex !== targetSec) {
      const old = holder.slot;
      holder.slot = null;
      disposeSlotElement(old);
    }

    const isMountStale = (): boolean =>
      destroyed ||
      myEpoch !== slotEpoch ||
      myAuxSeq !== holder.seq ||
      getPageTurnAnimation() !== "curl" ||
      checkAborted();

    let loadEntry: { sectionIndex: number; promise: Promise<MountedReflowSlot | null> };
    const promise = createMountedSlotForSection(targetSec, metrics, isMountStale)
      .then((auxSlot) => {
        if (holder.loading === loadEntry) {
          holder.loading = null;
        }
        if (
          destroyed ||
          myEpoch !== slotEpoch ||
          myAuxSeq !== holder.seq ||
          getPageTurnAnimation() !== "curl"
        ) {
          disposeSlotElement(auxSlot);
          return null;
        }
        if (holder.slot && holder.slot !== auxSlot) {
          disposeSlotElement(holder.slot);
        }
        auxSlot.slotEl.classList.add("is-staging");
        holder.slot = auxSlot;
        syncSlotHighlight(auxSlot);
        return checkAborted() ? null : auxSlot;
      })
      .catch(() => {
        if (holder.loading === loadEntry) {
          holder.loading = null;
        }
        return null;
      });

    loadEntry = { sectionIndex: targetSec, promise };
    holder.loading = loadEntry;
    return promise;
  }

  function scheduleCurlPartnerPrewarm(spread: ReflowSpread, seq: number): void {
    clearCurlPartnerTimer();
    if (
      destroyed ||
      !reflowGlSnapshotFallbackNeeded ||
      getPageTurnAnimation() !== "curl" ||
      prefersReducedMotion()
    ) {
      if (!reflowGlSnapshotFallbackNeeded || getPageTurnAnimation() !== "curl" || prefersReducedMotion()) {
        disposeCurlPartnerSlot();
      }
      return;
    }
    const targetSec =
      spread.orderedPages[spread.orderedPages.length - 1]?.sectionIndex ??
      spread.orderedPages[0]?.sectionIndex;
    if (targetSec === undefined) {
      disposeCurlPartnerSlot();
      return;
    }
    const needTwoPageLeaf = Boolean(spread.twoPage && spread.left && spread.right);
    if (!needTwoPageLeaf) {
      disposeAuxCurlSlotHolder(curlLeafHolder);
    }
    const targetStyleKey = buildSlotStyleKey(
      currentMetrics,
      getFontScale(),
      getResolvedTheme(),
      getTypography()
    );
    const partnerReady = Boolean(
      curlPartnerHolder.slot &&
        curlPartnerHolder.slot.sectionIndex === targetSec &&
        curlPartnerHolder.slot.lastStyleKey === targetStyleKey
    );
    const leafReady =
      !needTwoPageLeaf ||
      Boolean(
        curlLeafHolder.slot &&
          curlLeafHolder.slot.sectionIndex === targetSec &&
          curlLeafHolder.slot.lastStyleKey === targetStyleKey
      );
    if (partnerReady && leafReady) {
      return;
    }

    curlPartnerTimer = window.setTimeout(() => {
      curlPartnerTimer = null;
      if (
        destroyed ||
        seq !== navSeq ||
        navInFlight ||
        getPageTurnAnimation() !== "curl" ||
        prefersReducedMotion()
      ) {
        return;
      }
      void ensureAuxCurlSlot(curlPartnerHolder, targetSec, currentMetrics, () => seq !== navSeq);
      if (needTwoPageLeaf) {
        void ensureAuxCurlSlot(curlLeafHolder, targetSec, currentMetrics, () => seq !== navSeq);
      }
    }, CURL_PARTNER_PREWARM_DELAY_MS);
  }

  function clearPreloadTimer(): void {
    if (preloadTimer !== null) {
      window.clearTimeout(preloadTimer);
      preloadTimer = null;
    }
  }

  function resolveNextLinearSection(spread: ReflowSpread): number | null {
    const ordered = spread.orderedPages;
    if (ordered.length === 0 || linearIndices.length === 0) return null;
    const lastSec = ordered[ordered.length - 1].sectionIndex;
    const linearPos = linearIndices.indexOf(lastSec);
    if (linearPos !== -1) {
      return linearPos + 1 < linearIndices.length ? linearIndices[linearPos + 1] : null;
    }
    const nextIdx = linearIndices.find((idx) => idx > lastSec);
    return nextIdx ?? null;
  }

  function getActiveKeepSectionSet(): Set<number> {
    const keep = new Set<number>();
    if (currentSpread?.left) keep.add(currentSpread.left.sectionIndex);
    if (currentSpread?.right) keep.add(currentSpread.right.sectionIndex);
    if (currentSpread?.center) keep.add(currentSpread.center.sectionIndex);
    if (preloadedSectionIndex !== null) keep.add(preloadedSectionIndex);
    for (const secIdx of captureKeepSections) keep.add(secIdx);
    return keep;
  }

  function scheduleNextSectionPreload(spread: ReflowSpread, seq: number): void {
    clearPreloadTimer();
    const nextSec = resolveNextLinearSection(spread);
    if (nextSec === null) return;
    if (mountedSlots.has(nextSec) || loader.isLoaded(nextSec)) {
      preloadedSectionIndex = nextSec;
      return;
    }

    preloadTimer = window.setTimeout(() => {
      preloadTimer = null;
      if (destroyed || seq !== navSeq) return;
      preloadedSectionIndex = nextSec;
      void loader.loadSection(nextSec).catch(() => undefined);
    }, NEXT_SECTION_PRELOAD_DELAY_MS);
  }

  function computeMetrics(): ReflowSlotMetrics {
    const avail = getAvailableSize();
    return computeReflowSlotMetrics(
      avail.width,
      avail.height,
      getTwoPageMode(),
      getTypography().marginPreset
    );
  }

  function disposeSlotElement(slot: MountedReflowSlot): void {
    disposeReflowSlotElement(slot, onUnwireDocument);
  }

  function unmountMirrorSlot(): void {
    mirrorLoadSeq += 1;
    pendingMirrorLoad = null;
    if (!mirrorSlot) return;
    const old = mirrorSlot;
    mirrorSlot = null;
    disposeSlotElement(old);
  }

  function unmountSlot(sectionIndex: number): void {
    const slot = mountedSlots.get(sectionIndex);
    if (!slot) return;
    mountedSlots.delete(sectionIndex);
    disposeSlotElement(slot);
  }

  function measureSlotPageCount(slot: MountedReflowSlot, metrics: ReflowSlotMetrics): number {
    const pageCount = measureRawSlotPageCount(slot, metrics);
    knownSectionPageCounts.set(slot.sectionIndex, pageCount);
    return pageCount;
  }

  function getColumnRangeForPage(
    slot: MountedReflowSlot,
    pageIndex: number,
    metrics: ReflowSlotMetrics
  ): { startX: number; endX: number } {
    if (slot.columnsRtl) {
      // RTL positions column 0 at the right end once marginLeft offsets the other columns leftwards.
      const colLeft = Math.max(0, (slot.pageCount - 1 - pageIndex) * metrics.slotWidth);
      return { startX: colLeft, endX: colLeft + metrics.slotWidth };
    }
    const colLeft = pageIndex * metrics.slotWidth;
    return { startX: colLeft, endX: colLeft + metrics.slotWidth };
  }

  function positionMountedSlot(
    slot: MountedReflowSlot,
    startPage: number,
    spanCols: 1 | 2,
    slotLeftPx: number,
    metrics: ReflowSlotMetrics
  ): void {
    positionRawMountedSlot(slot, startPage, spanCols, slotLeftPx, metrics, getResolvedTheme());
  }

  function wireSlotLinks(slot: MountedReflowSlot, doc: Document): void {
    if (wiredDocs.has(doc)) return;
    wiredDocs.add(doc);

    onWireDocument(doc);
    doc.addEventListener("click", (event) => {
      if (destroyed) return;
      if (shouldSuppressLinkClick?.()) {
        event.preventDefault();
        return;
      }
      if (event.defaultPrevented || event.button !== 0) return;

      const targetEl = resolveTargetElement(event.target);
      const linkEl = targetEl?.closest?.("a");
      if (!linkEl) return;

      const rawHref =
        linkEl.getAttribute("href") ??
        linkEl.getAttributeNS("http://www.w3.org/1999/xlink", "href");
      if (!rawHref) return;

      event.preventDefault();
      if (book.isExternal?.(rawHref) || /^(https?:|mailto:)/i.test(rawHref.trim())) {
        onExternalLink(rawHref.trim());
        return;
      }

      const section = book.sections[slot.sectionIndex];
      const resolvedHref = section?.resolveHref?.(rawHref) ?? rawHref;
      const dest = book.resolveHref?.(resolvedHref);
      if (dest && typeof dest.index === "number") {
        void navigateToTarget(dest.index, dest.anchor);
      }
    });
  }

  async function createMountedSlotForSection(
    sectionIndex: number,
    metrics: ReflowSlotMetrics,
    isStale: () => boolean = () => false
  ): Promise<MountedReflowSlot> {
    if (destroyed || isStale()) {
      throw new SupersededReflowLoadError();
    }
    const srcUrl = await loader.loadSection(sectionIndex);
    if (destroyed || isStale()) {
      throw new SupersededReflowLoadError();
    }
    if (!srcUrl) {
      throw new Error(`Could not load section ${sectionIndex}.`);
    }
    const slot = await mountReflowIframeSlotFromUrl({
      sectionIndex,
      srcUrl,
      sheetEl,
      metrics,
      packageDir,
      getFontScale,
      getResolvedTheme,
      getTypography,
      isStale: () => destroyed || isStale(),
      onWireDocument: (mounted, doc) => wireSlotLinks(mounted, doc),
      onUnwireDocument,
    });
    knownSectionPageCounts.set(sectionIndex, slot.pageCount);
    return slot;
  }

  async function ensureSlotLoaded(
    sectionIndex: number,
    metrics: ReflowSlotMetrics
  ): Promise<MountedReflowSlot> {
    const myEpoch = slotEpoch;
    const theme = getResolvedTheme();
    const typography = getTypography();
    const targetStyleKey = buildSlotStyleKey(metrics, getFontScale(), theme, typography);
    const existing = mountedSlots.get(sectionIndex);
    if (existing && existing.doc) {
      if (existing.lastStyleKey !== targetStyleKey) {
        applySlotColumnStyles(existing, metrics, getFontScale(), theme, typography);
        measureSlotPageCount(existing, metrics);
      }
      return existing;
    }

    const inFlight = pendingSlotPromises.get(sectionIndex);
    if (inFlight && inFlight.epoch === myEpoch) {
      const slot = await inFlight.promise;
      if (destroyed || myEpoch !== slotEpoch) {
        throw new SupersededReflowLoadError();
      }
      const latestTheme = getResolvedTheme();
      const latestTypography = getTypography();
      if (
        slot.lastStyleKey !== buildSlotStyleKey(metrics, getFontScale(), latestTheme, latestTypography)
      ) {
        applySlotColumnStyles(slot, metrics, getFontScale(), latestTheme, latestTypography);
        measureSlotPageCount(slot, metrics);
      }
      return slot;
    }

    const pendingEntry: { epoch: number; promise: Promise<MountedReflowSlot> } = {
      epoch: myEpoch,
      promise: null as unknown as Promise<MountedReflowSlot>,
    };
    const loadTask = (async () => {
      try {
        const slot = await createMountedSlotForSection(
          sectionIndex,
          metrics,
          () => myEpoch !== slotEpoch
        );
        if (destroyed || myEpoch !== slotEpoch) {
          disposeSlotElement(slot);
          throw new SupersededReflowLoadError();
        }
        const staleExisting = mountedSlots.get(sectionIndex);
        if (staleExisting && staleExisting !== slot) {
          disposeSlotElement(staleExisting);
        }
        mountedSlots.set(sectionIndex, slot);
        return slot;
      } finally {
        if (pendingSlotPromises.get(sectionIndex) === pendingEntry) {
          pendingSlotPromises.delete(sectionIndex);
        }
      }
    })();

    pendingEntry.promise = loadTask;
    pendingSlotPromises.set(sectionIndex, pendingEntry);
    return loadTask;
  }

  async function ensureMirrorSlotLoaded(
    sectionIndex: number,
    metrics: ReflowSlotMetrics
  ): Promise<MountedReflowSlot> {
    const myEpoch = slotEpoch;
    const theme = getResolvedTheme();
    const typography = getTypography();
    const targetStyleKey = buildSlotStyleKey(metrics, getFontScale(), theme, typography);
    if (mirrorSlot && mirrorSlot.sectionIndex === sectionIndex && mirrorSlot.doc) {
      if (mirrorSlot.lastStyleKey !== targetStyleKey) {
        applySlotColumnStyles(mirrorSlot, metrics, getFontScale(), theme, typography);
        measureSlotPageCount(mirrorSlot, metrics);
      }
      return mirrorSlot;
    }

    if (
      pendingMirrorLoad &&
      pendingMirrorLoad.epoch === myEpoch &&
      pendingMirrorLoad.sectionIndex === sectionIndex
    ) {
      const slot = await pendingMirrorLoad.promise;
      if (destroyed || myEpoch !== slotEpoch || mirrorSlot !== slot) {
        throw new SupersededReflowLoadError();
      }
      const latestTheme = getResolvedTheme();
      const latestTypography = getTypography();
      if (
        slot.lastStyleKey !==
        buildSlotStyleKey(metrics, getFontScale(), latestTheme, latestTypography)
      ) {
        applySlotColumnStyles(slot, metrics, getFontScale(), latestTheme, latestTypography);
        measureSlotPageCount(slot, metrics);
      }
      return slot;
    }

    unmountMirrorSlot();
    const myMirrorSeq = ++mirrorLoadSeq;
    const loadTask = (async () => {
      try {
        const created = await createMountedSlotForSection(
          sectionIndex,
          metrics,
          () => myEpoch !== slotEpoch || myMirrorSeq !== mirrorLoadSeq
        );
        if (destroyed || myEpoch !== slotEpoch || myMirrorSeq !== mirrorLoadSeq) {
          disposeSlotElement(created);
          throw new SupersededReflowLoadError();
        }
        if (mirrorSlot && mirrorSlot !== created) {
          disposeSlotElement(mirrorSlot);
        }
        mirrorSlot = created;
        return created;
      } finally {
        if (pendingMirrorLoad?.seq === myMirrorSeq) {
          pendingMirrorLoad = null;
        }
      }
    })();

    pendingMirrorLoad = {
      epoch: myEpoch,
      seq: myMirrorSeq,
      sectionIndex,
      promise: loadTask,
    };
    return loadTask;
  }

  function makePageCountResolver(
    metrics: ReflowSlotMetrics,
    mySeq: number
  ): (sectionIndex: number) => Promise<number> {
    return async (sectionIndex: number) => {
      if (destroyed || mySeq !== navSeq) {
        throw new Error("Superseded");
      }
      const slot = await ensureSlotLoaded(sectionIndex, metrics);
      return slot.pageCount;
    };
  }

  function resolveSheetBgForSpread(spread: ReflowSpread | null, theme: ReflowTheme): string {
    if (theme === "dark") {
      return DARK_PAPER_BG;
    }
    if (!spread) {
      return LIGHT_PAPER_BG;
    }
    if (spread.center && !isFirstVisibleSpread(spread)) {
      return mountedSlots.get(spread.center.sectionIndex)?.backgroundColor ?? LIGHT_PAPER_BG;
    }
    if (spread.left) {
      return mountedSlots.get(spread.left.sectionIndex)?.backgroundColor ?? LIGHT_PAPER_BG;
    }
    if (spread.right && !isFirstVisibleSpread(spread)) {
      return mountedSlots.get(spread.right.sectionIndex)?.backgroundColor ?? LIGHT_PAPER_BG;
    }
    return LIGHT_PAPER_BG;
  }

  function syncSoloSheetLayout(spread: ReflowSpread, metrics: ReflowSlotMetrics): void {
    const solo = isSoloCenteredReflowSpread(spread);
    sheetEl.classList.toggle("is-solo-book-page", solo);
    if (solo) {
      sheetEl.style.setProperty("--reflow-solo-width", `${Math.max(1, metrics.slotWidth)}px`);
    } else {
      sheetEl.style.removeProperty("--reflow-solo-width");
    }
  }

  function applyCommittedSpreadSlots(
    spread: ReflowSpread,
    readySlots: Map<number, MountedReflowSlot>,
    mirrorLeftSlot: MountedReflowSlot | null,
    neededSections: Set<number>,
    metrics: ReflowSlotMetrics,
    mySeq: number,
    commitOptions?: { deferUnmount?: boolean }
  ): number[] {
    syncSoloSheetLayout(spread, metrics);
    const leftRef = spread.left;
    const rightRef = spread.right;
    const centerRef = spread.center;
    let usesMirrorSlot = false;

    if (centerRef) {
      const centerSlot = readySlots.get(centerRef.sectionIndex)!;
      positionMountedSlot(
        centerSlot,
        centerRef.pageIndex,
        1,
        isSoloCenteredReflowSpread(spread) ? 0 : computeCenteredReflowSlotLeft(metrics),
        metrics
      );
    } else if (
      spread.twoPage &&
      leftRef &&
      rightRef &&
      leftRef.sectionIndex === rightRef.sectionIndex
    ) {
      const slot = readySlots.get(leftRef.sectionIndex)!;
      if (spread.rtl === slot.columnsRtl) {
        const startPage = Math.min(leftRef.pageIndex, rightRef.pageIndex);
        positionMountedSlot(slot, startPage, 2, metrics.offsetLeft, metrics);
      } else if (mirrorLeftSlot) {
        usesMirrorSlot = true;
        positionMountedSlot(mirrorLeftSlot, leftRef.pageIndex, 1, metrics.offsetLeft, metrics);
        positionMountedSlot(
          slot,
          rightRef.pageIndex,
          1,
          metrics.offsetLeft + metrics.slotWidth,
          metrics
        );
      }
    } else {
      if (leftRef) {
        const leftSlot = readySlots.get(leftRef.sectionIndex)!;
        positionMountedSlot(leftSlot, leftRef.pageIndex, 1, metrics.offsetLeft, metrics);
      }
      if (rightRef) {
        const rightSlot = readySlots.get(rightRef.sectionIndex)!;
        positionMountedSlot(
          rightSlot,
          rightRef.pageIndex,
          1,
          metrics.offsetLeft + metrics.slotWidth,
          metrics
        );
      }
    }
    if (!usesMirrorSlot) {
      unmountMirrorSlot();
    }
    sheetEl.style.backgroundColor = resolveSheetBgForSpread(spread, getResolvedTheme());

    const deferredUnmountSections: number[] = [];
    for (const idx of Array.from(mountedSlots.keys())) {
      if (!neededSections.has(idx)) {
        if (commitOptions?.deferUnmount) {
          deferredUnmountSections.push(idx);
        } else {
          unmountSlot(idx);
        }
      }
    }

    currentSpread = spread;
    currentMetrics = metrics;

    const nextLinearSec = resolveNextLinearSection(spread);
    if (preloadedSectionIndex !== nextLinearSec && !neededSections.has(preloadedSectionIndex ?? -1)) {
      preloadedSectionIndex = null;
    }

    // Unload distant sections off the critical turn path so sequential flipping never blocks.
    if (!commitOptions?.deferUnmount) {
      void loader.unloadOutside(getActiveKeepSectionSet);
    }
    scheduleNextSectionPreload(spread, mySeq);
    scheduleCurlPartnerPrewarm(spread, mySeq);
    scheduleCapturePrewarm(spread, mySeq);

    syncMountedSlotHighlights();
    onGutterSync();
    onStateChange();
    return deferredUnmountSections;
  }

  async function commitSpread(
    spread: ReflowSpread,
    metrics: ReflowSlotMetrics,
    mySeq: number,
    commitOptions?: { deferUnmount?: boolean }
  ): Promise<number[]> {
    if (destroyed || mySeq !== navSeq) return [];

    const neededSections = new Set<number>();
    if (spread.left) neededSections.add(spread.left.sectionIndex);
    if (spread.right) neededSections.add(spread.right.sectionIndex);
    if (spread.center) neededSections.add(spread.center.sectionIndex);

    const readySlots = new Map<number, MountedReflowSlot>();
    for (const secIdx of neededSections) {
      const slot = await ensureSlotLoaded(secIdx, metrics);
      if (destroyed || mySeq !== navSeq) return [];
      readySlots.set(secIdx, slot);
    }

    const leftRef = spread.left;
    const rightRef = spread.right;
    let mirrorLeftSlot: MountedReflowSlot | null = null;
    if (
      !spread.center &&
      spread.twoPage &&
      leftRef &&
      rightRef &&
      leftRef.sectionIndex === rightRef.sectionIndex
    ) {
      const slot = readySlots.get(leftRef.sectionIndex)!;
      if (spread.rtl !== slot.columnsRtl) {
        // When spread order (`book.dir`) differs from CSS column flow (`slot.columnsRtl`),
        // render each half in its own 1-column slot so RTL spreads place page N+1 left and page N right.
        mirrorLeftSlot = await ensureMirrorSlotLoaded(leftRef.sectionIndex, metrics);
        if (destroyed || mySeq !== navSeq) return [];
      }
    }

    return applyCommittedSpreadSlots(
      spread,
      readySlots,
      mirrorLeftSlot,
      neededSections,
      metrics,
      mySeq,
      commitOptions
    );
  }

  function commitPreloadedInteractiveSpreadSync(
    spread: ReflowSpread,
    metrics: ReflowSlotMetrics,
    mySeq: number,
    commitOptions?: { deferUnmount?: boolean }
  ): number[] {
    if (destroyed || mySeq !== navSeq) return [];
    const neededSections = new Set<number>();
    if (spread.left) neededSections.add(spread.left.sectionIndex);
    if (spread.right) neededSections.add(spread.right.sectionIndex);
    if (spread.center) neededSections.add(spread.center.sectionIndex);

    const readySlots = new Map<number, MountedReflowSlot>();
    for (const secIdx of neededSections) {
      const slot = mountedSlots.get(secIdx);
      if (!slot) return [];
      readySlots.set(secIdx, slot);
    }
    return applyCommittedSpreadSlots(
      spread,
      readySlots,
      null,
      neededSections,
      metrics,
      mySeq,
      commitOptions
    );
  }

  function isFirstVisibleSpread(spread: ReflowSpread): boolean {
    if (linearIndices.length === 0 || spread.orderedPages.length === 0) return true;
    const first = spread.orderedPages[0];
    return first.sectionIndex === linearIndices[0] && first.pageIndex === 0;
  }

  function rectOverlapsColumn(rect: DOMRect, startX: number, endX: number): boolean {
    return (rect.width > 0 || rect.height > 0) && rect.right >= startX + 2 && rect.left < endX - 2;
  }

  function rangeOverlapsColumn(range: Range, startX: number, endX: number): boolean {
    const rects = range.getClientRects();
    for (let i = 0; i < rects.length; i += 1) {
      if (rectOverlapsColumn(rects[i], startX, endX)) {
        return true;
      }
    }
    return rectOverlapsColumn(range.getBoundingClientRect(), startX, endX);
  }

  function findVisibleTextOffsetInColumn(
    doc: Document,
    node: Text,
    startX: number,
    endX: number,
    rtl: boolean
  ): number | null {
    const text = node.textContent ?? "";
    if (!text.trim()) return null;

    const charRange = doc.createRange();
    const isNonSpace = (idx: number): boolean =>
      idx >= 0 && idx < text.length && !/\s/.test(text[idx]);

    const findNearestNonSpace = (target: number, minIdx: number, maxIdx: number): number => {
      if (isNonSpace(target)) return target;
      for (let d = 1; target - d >= minIdx || target + d <= maxIdx; d += 1) {
        if (target + d <= maxIdx && isNonSpace(target + d)) return target + d;
        if (target - d >= minIdx && isNonSpace(target - d)) return target - d;
      }
      return -1;
    };

    let lo = 0;
    let hi = text.length - 1;
    let firstInCol = -1;

    while (lo <= hi) {
      const mid = Math.floor((lo + hi) / 2);
      const probe = findNearestNonSpace(mid, lo, hi);
      if (probe === -1) break;

      charRange.setStart(node, probe);
      charRange.setEnd(node, probe + 1);
      const rect = charRange.getBoundingClientRect();

      const isBefore = rtl ? rect.left >= endX - 2 : rect.right < startX + 2;
      const isAfter = rtl ? rect.right < startX + 2 : rect.left >= endX - 2;
      if (!isBefore && !isAfter && (rect.width > 0 || rect.height > 0)) {
        firstInCol = probe;
        hi = probe - 1;
      } else if (isBefore) {
        lo = probe + 1;
      } else {
        hi = probe - 1;
      }
    }

    return firstInCol >= 0 ? firstInCol : null;
  }

  function captureVisibleTextRange(
    page: ReflowPageRef,
    metrics: ReflowSlotMetrics,
    allowPageZero = false
  ): { sectionIndex: number; range: Range; fallbackRatio: number } | null {
    const slot = mountedSlots.get(page.sectionIndex);
    const doc = slot?.doc;
    if (!slot || !doc || !doc.body || (!allowPageZero && page.pageIndex === 0)) return null;

    if (slot.columnsRtl && slot.pageCount > 1) {
      doc.documentElement.style.marginLeft = `${(slot.pageCount - 1) * metrics.slotWidth}px`;
    }
    const { startX, endX } = getColumnRangeForPage(slot, page.pageIndex, metrics);
    const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
    let node: Node | null;
    while ((node = walker.nextNode())) {
      const text = node.textContent;
      if (!text || !text.trim()) continue;
      const nodeRange = doc.createRange();
      nodeRange.selectNodeContents(node);
      if (!rangeOverlapsColumn(nodeRange, startX, endX)) continue;

      const offset = findVisibleTextOffsetInColumn(
        doc,
        node as Text,
        startX,
        endX,
        slot.columnsRtl
      );
      if (offset !== null) {
        const collapsed = doc.createRange();
        collapsed.setStart(node, offset);
        collapsed.collapse(true);
        return {
          sectionIndex: page.sectionIndex,
          range: collapsed,
          fallbackRatio: page.pageIndex / Math.max(1, page.pageCount - 1),
        };
      }

      return {
        sectionIndex: page.sectionIndex,
        range: nodeRange,
        fallbackRatio: page.pageIndex / Math.max(1, page.pageCount - 1),
      };
    }
    return null;
  }

  function resolvePageForRange(
    slot: MountedReflowSlot,
    target: unknown,
    metrics: ReflowSlotMetrics
  ): number | null {
    const doc = slot.doc;
    if (!doc || !target) return null;

    if (slot.columnsRtl && slot.pageCount > 1) {
      doc.documentElement.style.marginLeft = `${(slot.pageCount - 1) * metrics.slotWidth}px`;
    }

    try {
      return resolveReflowTargetPage({
        target,
        slotWidth: metrics.slotWidth,
        pageCount: slot.pageCount,
        columnsRtl: slot.columnsRtl,
        createRange: () => doc.createRange(),
      });
    } finally {
      doc.documentElement.style.marginLeft = "";
    }
  }

  async function navigateToTarget(
    sectionIndex: number,
    anchorResolver?: (doc: Document) => unknown,
    fallbackProgress = 0
  ): Promise<boolean> {
    if (destroyed) return false;
    cancelReflowTurnAnimation("cancel");
    const mySeq = ++navSeq;
    const metrics = computeMetrics();
    const clampedSec = clamp(sectionIndex, 0, Math.max(0, book.sections.length - 1));
    try {
      const slot = await ensureSlotLoaded(clampedSec, metrics);
      if (destroyed || mySeq !== navSeq) return false;

      const maxPage = Math.max(0, slot.pageCount - 1);
      let targetPageIndex = clamp(Math.round(clamp(fallbackProgress, 0, 1) * maxPage), 0, maxPage);

      if (anchorResolver && slot.doc) {
        try {
          const resolved = anchorResolver(slot.doc);
          if (typeof resolved === "number" && Number.isFinite(resolved)) {
            targetPageIndex = clamp(Math.floor(resolved * maxPage), 0, maxPage);
          } else if (resolved) {
            const resolvedPage = resolvePageForRange(slot, resolved, metrics);
            if (resolvedPage !== null) {
              targetPageIndex = resolvedPage;
            }
          }
        } catch {
          // Invalid or stale anchors fall back safely to `fallbackProgress`.
        }
      }

      const anchorPage: ReflowPageRef = {
        sectionIndex: clampedSec,
        pageIndex: targetPageIndex,
        pageCount: slot.pageCount,
      };
      const spread = await buildSpreadFromAnchor(
        anchorPage,
        linearIndices,
        { twoPage: metrics.twoPage, rtl: bookRtl || slot.columnsRtl },
        makePageCountResolver(metrics, mySeq)
      );
      await commitSpread(spread, metrics, mySeq);
      return !destroyed && mySeq === navSeq;
    } catch (err) {
      if (err instanceof SupersededReflowLoadError) {
        return false;
      }
      throw err;
    }
  }

  async function openInitial(saved?: ReflowSavedPosition | null): Promise<void> {
    if (saved) {
      const rawCfi = saved.cfi?.trim() ?? "";
      if (rawCfi && rawCfi.includes("!") && book.resolveCFI) {
        try {
          const dest = book.resolveCFI(rawCfi);
          if (
            dest &&
            typeof dest.index === "number" &&
            dest.index >= 0 &&
            dest.index < book.sections.length
          ) {
            await navigateToTarget(
              dest.index,
              (doc) => dest.anchor?.(doc) ?? null,
              saved.sectionProgress
            );
            return;
          }
        } catch {
          // Fall back to section index + progress if the CFI cannot be resolved.
        }
      }

      const fallbackSection = clamp(
        saved.sectionIndex,
        0,
        Math.max(0, book.sections.length - 1)
      );
      await navigateToTarget(fallbackSection, undefined, saved.sectionProgress);
      return;
    }

    const startSec = linearIndices[0] ?? 0;
    await navigateToTarget(startSec);
  }

  function computeSlotIframeTx(
    slot: MountedReflowSlot,
    startPage: number,
    spanCols: 1 | 2,
    metrics: ReflowSlotMetrics
  ): number {
    const maxStart = Math.max(0, slot.pageCount - spanCols);
    const safeStart = clamp(startPage, 0, maxStart);
    return slot.columnsRtl
      ? -((slot.pageCount - spanCols - safeStart) * metrics.slotWidth)
      : -(safeStart * metrics.slotWidth);
  }

  function getSpreadSlotElements(
    spread: ReflowSpread,
    overridePrimary?: MountedReflowSlot
  ): {
    all: HTMLElement[];
    leftEl: HTMLElement | null;
    rightEl: HTMLElement | null;
    primaryEl: HTMLElement | null;
  } {
    const resolveSlotEl = (secIdx: number): HTMLElement | null => {
      if (overridePrimary && overridePrimary.sectionIndex === secIdx) {
        return overridePrimary.slotEl;
      }
      return mountedSlots.get(secIdx)?.slotEl ?? null;
    };

    if (spread.center) {
      const el = resolveSlotEl(spread.center.sectionIndex);
      return { all: el ? [el] : [], leftEl: null, rightEl: null, primaryEl: el };
    }
    const leftSec = spread.left?.sectionIndex;
    const rightSec = spread.right?.sectionIndex;
    if (spread.twoPage && leftSec !== undefined && rightSec !== undefined) {
      if (leftSec === rightSec) {
        const rightSlot =
          overridePrimary && overridePrimary.sectionIndex === rightSec
            ? overridePrimary
            : mountedSlots.get(rightSec);
        if (
          !overridePrimary &&
          rightSlot &&
          spread.rtl !== rightSlot.columnsRtl &&
          mirrorSlot &&
          mirrorSlot.sectionIndex === leftSec
        ) {
          return {
            all: [mirrorSlot.slotEl, rightSlot.slotEl],
            leftEl: mirrorSlot.slotEl,
            rightEl: rightSlot.slotEl,
            primaryEl: mirrorSlot.slotEl,
          };
        }
        const sharedEl = rightSlot?.slotEl ?? null;
        return {
          all: sharedEl ? [sharedEl] : [],
          leftEl: null,
          rightEl: null,
          primaryEl: sharedEl,
        };
      }
      const leftEl = resolveSlotEl(leftSec);
      const rightEl = resolveSlotEl(rightSec);
      const all = [leftEl, rightEl].filter((el): el is HTMLElement => Boolean(el));
      return { all, leftEl, rightEl, primaryEl: leftEl ?? rightEl };
    }
    const singleSec = leftSec ?? rightSec;
    const el = singleSec !== undefined ? resolveSlotEl(singleSec) : null;
    return { all: el ? [el] : [], leftEl: null, rightEl: null, primaryEl: el };
  }

  function positionPartnerAtSpreadSection(
    partner: MountedReflowSlot,
    spread: ReflowSpread,
    targetSec: number,
    slotMetrics: ReflowSlotMetrics
  ): void {
    if (spread.center?.sectionIndex === targetSec) {
      positionMountedSlot(
        partner,
        spread.center.pageIndex,
        1,
        isSoloCenteredReflowSpread(spread) ? 0 : computeCenteredReflowSlotLeft(slotMetrics),
        slotMetrics
      );
    } else if (
      spread.twoPage &&
      spread.left &&
      spread.right &&
      spread.left.sectionIndex === targetSec &&
      spread.right.sectionIndex === targetSec
    ) {
      const spanStart = Math.min(spread.left.pageIndex, spread.right.pageIndex);
      positionMountedSlot(partner, spanStart, 2, slotMetrics.offsetLeft, slotMetrics);
    } else if (spread.left?.sectionIndex === targetSec) {
      positionMountedSlot(
        partner,
        spread.left.pageIndex,
        1,
        slotMetrics.offsetLeft,
        slotMetrics
      );
    } else if (spread.right?.sectionIndex === targetSec) {
      positionMountedSlot(
        partner,
        spread.right.pageIndex,
        1,
        slotMetrics.offsetLeft + slotMetrics.slotWidth,
        slotMetrics
      );
    }
  }

  function collectSlotRects(els: readonly HTMLElement[], fallbackW: number): DomCurlSlotRect[] {
    return els.map((el) => ({
      el,
      left: el.offsetLeft,
      width: el.offsetWidth || fallbackW,
    }));
  }

  function clearLeafSlotTurnGeometry(slot: MountedReflowSlot): void {
    clearDomTurnElementStyles(slot.slotEl);
    slot.slotEl.style.paddingTop = "";
    slot.slotEl.style.paddingLeft = "";
    slot.slotEl.style.boxSizing = "";
    slot.slotEl.style.borderRadius = "";
    slot.iframeEl.style.clipPath = "";
  }

  function positionLeafSlotForHalf(
    slot: MountedReflowSlot,
    pageIndex: number,
    side: "left" | "right",
    slotMetrics: ReflowSlotMetrics,
    sheetW: number,
    sheetH: number
  ): void {
    const spineX = slotMetrics.twoPage
      ? slotMetrics.offsetLeft + slotMetrics.slotWidth
      : Math.round(sheetW * 0.5);
    const leafWidth = side === "left" ? spineX : Math.max(1, sheetW - spineX);
    const totalW = Math.max(1, slot.pageCount) * slotMetrics.slotWidth;
    const tx = computeSlotIframeTx(slot, pageIndex, 1, slotMetrics);

    positionMountedSlot(slot, pageIndex, 1, 0, slotMetrics);
    slot.slotEl.style.top = "0px";
    slot.slotEl.style.left = "0px";
    slot.slotEl.style.width = `${leafWidth}px`;
    slot.slotEl.style.height = `${sheetH}px`;
    slot.slotEl.style.paddingTop = `${slotMetrics.marginY}px`;
    slot.slotEl.style.paddingLeft = side === "left" ? `${slotMetrics.offsetLeft}px` : "0px";
    slot.slotEl.style.boxSizing = "border-box";
    slot.slotEl.style.borderRadius = side === "left" ? "4px 0 0 4px" : "0 4px 4px 0";

    // Clip iframe strictly to the single column so adjacent columns never bleed into padding/margins.
    const leftClip = Math.max(0, -tx);
    const rightClip = Math.max(0, totalW - (-tx + slotMetrics.slotWidth));
    slot.iframeEl.style.clipPath =
      leftClip <= 0.01 && rightClip <= 0.01
        ? ""
        : `inset(0px ${rightClip.toFixed(2)}px 0px ${leftClip.toFixed(2)}px)`;
  }

  function syncSlotColumnCanvasExtent(
    slot: MountedReflowSlot,
    slotMetrics: ReflowSlotMetrics
  ): void {
    const totalW = Math.max(1, slot.pageCount) * slotMetrics.slotWidth;
    const totalWCss = `${totalW}px`;
    const heightCss = `${slotMetrics.slotHeight}px`;
    if (slot.iframeEl.style.width !== totalWCss) slot.iframeEl.style.width = totalWCss;
    if (slot.iframeEl.style.height !== heightCss) slot.iframeEl.style.height = heightCss;
    if (slot.doc) {
      const targetMarginLeft =
        slot.columnsRtl && slot.pageCount > 1
          ? `${(slot.pageCount - 1) * slotMetrics.slotWidth}px`
          : "";
      if (slot.doc.documentElement.style.marginLeft !== targetMarginLeft) {
        slot.doc.documentElement.style.marginLeft = targetMarginLeft;
      }
    }
  }

  function resolveSlotForSpreadPage(
    spread: ReflowSpread,
    page: ReflowPageRef,
    side: "left" | "right" | "center"
  ): MountedReflowSlot | null {
    const primary = mountedSlots.get(page.sectionIndex) ?? null;
    if (
      side === "left" &&
      mirrorSlot &&
      mirrorSlot.sectionIndex === page.sectionIndex &&
      spread.twoPage &&
      spread.left &&
      spread.right &&
      spread.left.sectionIndex === spread.right.sectionIndex &&
      (!primary || spread.rtl !== primary.columnsRtl)
    ) {
      return mirrorSlot;
    }
    return primary;
  }

  function resolveReflowPaperBackColor(): [number, number, number] {
    const bgCss = getResolvedTheme() === "dark" ? DARK_PAPER_BG : LIGHT_PAPER_BG;
    return parseCssOpaqueRgbColor(bgCss) ?? [1, 1, 1];
  }

  function clearCaptureTimer(): void {
    if (captureTimer !== null) {
      window.clearTimeout(captureTimer);
      captureTimer = null;
    }
  }

  function getFullSheetMetricsInHost(
    slotMetrics: ReflowSlotMetrics,
    hostEl: HTMLElement
  ): {
    sheetX: number;
    sheetY: number;
    sheetW: number;
    sheetH: number;
  } | null {
    const sheetRect = sheetEl.getBoundingClientRect();
    const hostRect = hostEl.getBoundingClientRect();
    if (sheetRect.width <= 0 || sheetRect.height <= 0 || hostRect.width <= 0 || hostRect.height <= 0) {
      return null;
    }
    const isSoloSheet = sheetEl.classList.contains("is-solo-book-page");
    const rawSheetX = sheetRect.left - (hostRect.left + hostEl.clientLeft);
    const sheetY = sheetRect.top - (hostRect.top + hostEl.clientTop);
    const sheetW = isSoloSheet ? slotMetrics.sheetWidth : sheetRect.width;
    const sheetH = sheetRect.height;
    const sheetX = isSoloSheet
      ? rawSheetX - Math.max(0, (sheetW - sheetRect.width) * 0.5)
      : rawSheetX;
    return {
      sheetX,
      sheetY,
      sheetW,
      sheetH,
    };
  }

  function getCurrentCaptureEnvKey(
    slotMetrics: ReflowSlotMetrics,
    dpr = window.devicePixelRatio || 1
  ): string {
    const theme = getResolvedTheme();
    const fontScale = getFontScale();
    const typography = getTypography();
    const { typographyKey } = buildReflowTypographyCss({ fontScale, theme, typography });
    return buildReflowCaptureEnvKey({
      docEpoch: captureEpoch,
      sheetWidth: slotMetrics.sheetWidth,
      sheetHeight: slotMetrics.sheetHeight,
      dpr,
      metrics: slotMetrics,
      fontScale,
      theme,
      typographyKey,
      packageDir,
      bookRtl,
      searchQuery: activeSearchQuery,
      searchTarget: activeSearchTarget,
    });
  }

  function invalidateCaptureCache(): void {
    captureSeq += 1;
    clearCaptureTimer();
    captureCache?.clear();
    captureKeepSections.clear();
  }

  function teardownOsCapture(): void {
    invalidateCaptureCache();
    if (osCaptureClient) {
      osCaptureClient.destroy();
      osCaptureClient = null;
    }
    if (!destroyed) {
      void loader.unloadOutside(getActiveKeepSectionSet);
    }
  }

  function scheduleCapturePrewarm(spread: ReflowSpread | null, seq: number): void {
    clearCaptureTimer();
    if (
      destroyed ||
      !spread ||
      getPageTurnAnimation() !== "curl" ||
      prefersReducedMotion() ||
      osCaptureClient?.isUnavailable()
    ) {
      return;
    }

    captureTimer = window.setTimeout(() => {
      captureTimer = null;
      void runCapturePrewarm(spread, seq);
    }, CAPTURE_SETTLE_DELAY_MS);
  }

  async function runCapturePrewarm(spread: ReflowSpread, seq: number): Promise<void> {
    const isStale = (): boolean =>
      destroyed ||
      seq !== navSeq ||
      navInFlight ||
      getPageTurnAnimation() !== "curl" ||
      prefersReducedMotion() ||
      Boolean(osCaptureClient?.isUnavailable());

    if (isStale()) return;

    const myCaptureSeq = ++captureSeq;
    const isRunStale = (): boolean => isStale() || myCaptureSeq !== captureSeq;

    const metrics = currentMetrics;
    const sheetRect = sheetEl.getBoundingClientRect();
    if (sheetRect.width <= 0 || sheetRect.height <= 0) return;

    const dpr = window.devicePixelRatio || 1;
    const envKey = getCurrentCaptureEnvKey(metrics, dpr);

    if (!captureCache) {
      captureCache = new ReflowCaptureCache<ImageBitmap>();
    }
    captureCache.setEnvironment(envKey);
    if (!reflowCurlGlOverlay) {
      reflowCurlGlOverlay = createDomImageCurlGlOverlay();
    }
    reflowCurlGlOverlay.prewarm();

    let nextSpread: ReflowSpread | null = null;
    let prevSpread: ReflowSpread | null = null;
    try {
      const countResolver = makePageCountResolver(metrics, seq);
      nextSpread = await stepReflowSpread(spread, 1, linearIndices, countResolver);
      if (isRunStale()) return;
      prevSpread = await stepReflowSpread(spread, -1, linearIndices, countResolver);
    } catch {
      return;
    }
    if (isRunStale()) return;

    const candidates = [spread, nextSpread, prevSpread].filter(
      (item): item is ReflowSpread => Boolean(item)
    );
    const neededKeep = new Set<number>();
    for (const cand of candidates) {
      for (const page of cand.orderedPages) {
        neededKeep.add(page.sectionIndex);
      }
    }
    captureKeepSections.clear();
    for (const secIdx of neededKeep) {
      captureKeepSections.add(secIdx);
    }

    if (!osCaptureClient) {
      osCaptureClient = createReflowOsCaptureClient();
    }

    for (const cand of candidates) {
      if (isRunStale()) return;
      const latestEnvKey = getCurrentCaptureEnvKey(currentMetrics);
      if (latestEnvKey !== envKey) {
        captureCache.setEnvironment(latestEnvKey);
        return;
      }
      const spreadKey = buildReflowSpreadCacheKey(cand);
      if (captureCache.has(envKey, spreadKey)) {
        continue;
      }

      const secIndices = Array.from(new Set(cand.orderedPages.map((p) => p.sectionIndex)));
      const sections: ReflowCaptureSectionPayload[] = [];
      let sectionFailed = false;
      for (const secIdx of secIndices) {
        try {
          const srcUrl = await loader.loadSection(secIdx);
          if (!srcUrl || isRunStale()) {
            sectionFailed = true;
            break;
          }
          sections.push({ sectionIndex: secIdx, srcUrl });
        } catch {
          sectionFailed = true;
          break;
        }
      }
      if (sectionFailed || isRunStale()) return;

      const theme = getResolvedTheme();
      const bitmap = await osCaptureClient.captureSpread(
        {
          sheetWidth: metrics.sheetWidth,
          sheetHeight: metrics.sheetHeight,
          dpr,
          theme,
          sheetBgColor: resolveSheetBgForSpread(cand, theme),
          fontScale: getFontScale(),
          typography: getTypography(),
          packageDir,
          metrics,
          spread: cand,
          sections,
          searchQuery: activeSearchQuery,
          searchTarget: activeSearchTarget,
        },
        isRunStale
      );

      if (!bitmap) {
        if (osCaptureClient.isUnavailable()) {
          return;
        }
        continue;
      }

      if (isRunStale() || getCurrentCaptureEnvKey(currentMetrics) !== envKey) {
        try {
          bitmap.close();
        } catch {
          // Ignore already-closed bitmaps.
        }
        return;
      }

      captureCache.put(envKey, spreadKey, bitmap);
    }
  }

  function tryGetCachedSpreadForTurn(
    spread: ReflowSpread,
    slotMetrics: ReflowSlotMetrics,
    hostEl: HTMLElement,
    dpr: number
  ): { specs: CapturedSpreadGlSpecs; canvases: HTMLCanvasElement[]; pinnedKey: string | null } | null {
    if (!captureCache) {
      return null;
    }
    const fullMetrics = getFullSheetMetricsInHost(slotMetrics, hostEl);
    if (!fullMetrics) {
      return null;
    }
    const envKey = getCurrentCaptureEnvKey(slotMetrics, dpr);
    const spreadKey = buildReflowSpreadCacheKey(spread);
    const cachedBitmap = captureCache.get(envKey, spreadKey);
    if (!cachedBitmap) {
      return null;
    }
    const bgColor =
      parseCssOpaqueRgbColor(resolveSheetBgForSpread(spread, getResolvedTheme())) ?? [1, 1, 1];
    return {
      specs: buildCapturedSpreadGlSpecsFromBitmap({
        bitmap: cachedBitmap,
        spread,
        metrics: slotMetrics,
        sheetX: fullMetrics.sheetX,
        sheetY: fullMetrics.sheetY,
        sheetW: fullMetrics.sheetW,
        sheetH: fullMetrics.sheetH,
        hasGutter: getBookGutterEnabled(),
        bgColor,
      }),
      canvases: [],
      pinnedKey: spreadKey,
    };
  }

  function captureSpreadForTurn(
    spread: ReflowSpread,
    slotMetrics: ReflowSlotMetrics,
    hostEl: HTMLElement,
    dpr: number
  ): { specs: CapturedSpreadGlSpecs; canvases: HTMLCanvasElement[]; pinnedKey: string | null } | null {
    const cached = tryGetCachedSpreadForTurn(spread, slotMetrics, hostEl, dpr);
    if (cached) {
      return cached;
    }

    const fallback = captureReflowSpreadGlSpecs(spread, slotMetrics, hostEl, dpr);
    return fallback ? { ...fallback, pinnedKey: null } : null;
  }

  function captureReflowSpreadGlSpecs(
    spread: ReflowSpread,
    slotMetrics: ReflowSlotMetrics,
    hostEl: HTMLElement,
    dpr: number
  ): { specs: CapturedSpreadGlSpecs; canvases: HTMLCanvasElement[] } | null {
    const fullMetrics = getFullSheetMetricsInHost(slotMetrics, hostEl);
    if (!fullMetrics) {
      return null;
    }
    const { sheetX, sheetY, sheetW, sheetH } = fullMetrics;
    const theme = getResolvedTheme();
    const canvases: HTMLCanvasElement[] = [];

    const captureOne = (
      page: ReflowPageRef,
      side: "left" | "right" | "center",
      slotLeftPx?: number,
      overrideSheetX?: number,
      overrideSheetW?: number
    ): DomImagePageSpec | null => {
      const slot = resolveSlotForSpreadPage(spread, page, side);
      const doc = slot?.doc;
      if (!slot || !doc) return null;

      syncSlotColumnCanvasExtent(slot, slotMetrics);
      const colRange = getColumnRangeForPage(slot, page.pageIndex, slotMetrics);
      const layout = computeReflowPageCanvasLayout({
        side,
        sheetX: overrideSheetX ?? sheetX,
        sheetY,
        sheetW: overrideSheetW ?? sheetW,
        sheetH,
        metrics: slotMetrics,
        slotLeftPx,
      });
      const paperBgCss = getSlotSurfaceBg(slot, theme);
      const canvas = captureReflowPageCanvas({
        doc,
        colStartX: colRange.startX,
        colWidth: slotMetrics.slotWidth,
        colHeight: slotMetrics.slotHeight,
        pageWidthCss: layout.widthCss,
        pageHeightCss: layout.heightCss,
        contentOriginX: layout.contentOriginX,
        contentOriginY: layout.contentOriginY,
        paperBgCss,
        dpr,
      });
      if (!canvas) return null;

      canvases.push(canvas);
      return {
        image: canvas,
        xCss: layout.xCss,
        yCss: layout.yCss,
        widthCss: layout.widthCss,
        heightCss: layout.heightCss,
        radiiCss: layout.radiiCss,
        uvRect: { x: 0, y: 0, w: 1, h: 1 },
        bgColor: parseCssOpaqueRgbColor(paperBgCss) ?? [1, 1, 1],
      };
    };

    if (spread.twoPage && spread.left && spread.right) {
      const left = captureOne(spread.left, "left");
      if (!left) {
        releaseSnapshotCanvases(canvases);
        return null;
      }
      const right = captureOne(spread.right, "right");
      if (!right) {
        releaseSnapshotCanvases(canvases);
        return null;
      }
      return {
        specs: {
          isSpread: true,
          hasGutter: getBookGutterEnabled(),
          left,
          right,
          center: null,
        },
        canvases,
      };
    }

    const soloRef = spread.center ?? spread.left ?? spread.right;
    if (!soloRef) return null;
    const soloCentered = isSoloCenteredReflowSpread(spread);
    const soloLeft = soloCentered
      ? Math.max(0, Math.min(sheetW - 1, computeCenteredReflowSlotLeft(slotMetrics)))
      : 0;
    const soloW = soloCentered ? Math.max(1, Math.min(sheetW - soloLeft, slotMetrics.slotWidth)) : sheetW;
    const center = soloCentered
      ? captureOne(soloRef, "center", 0, sheetX + soloLeft, soloW)
      : captureOne(soloRef, "center", slotMetrics.offsetLeft);
    if (!center) {
      releaseSnapshotCanvases(canvases);
      return null;
    }
    return {
      specs: {
        isSpread: false,
        hasGutter: false,
        left: null,
        right: null,
        center,
      },
      canvases,
    };
  }

  function startInteractiveDrag(info: InteractiveDragStartInfo): InteractiveDragTurnSession | null {
    settleActiveReflowDragIfCommitting();
    if (destroyed || !currentSpread || navInFlight) return null;

    const plan = resolvePageTurnPlan({
      mode: getPageTurnAnimation(),
      reducedMotion: prefersReducedMotion(),
      inputKind: "discrete",
    });
    if (!plan.animate) return null;

    const metrics = computeMetrics();
    const prevSpread = currentSpread;
    const prevMetrics = currentMetrics;
    const prevMirrorActive = mirrorSlot !== null;
    const nextSpread = stepReflowSpreadSync(
      prevSpread,
      info.turnDirection,
      linearIndices,
      (secIdx) => mountedSlots.get(secIdx)?.pageCount ?? knownSectionPageCounts.get(secIdx) ?? null
    );
    if (!nextSpread) return null;

    const targetStyleKey = buildSlotStyleKey(
      metrics,
      getFontScale(),
      getResolvedTheme(),
      getTypography()
    );
    if (metrics.slotWidth !== prevMetrics.slotWidth || metrics.slotHeight !== prevMetrics.slotHeight) {
      return null;
    }

    const prevSecSet = new Set(prevSpread.orderedPages.map((p) => p.sectionIndex));
    const nextSecSet = new Set(nextSpread.orderedPages.map((p) => p.sectionIndex));
    const prevPrimarySec = prevSpread.orderedPages[0]?.sectionIndex;
    const nextPrimarySec = nextSpread.orderedPages[0]?.sectionIndex;
    const singleSharedPrimary =
      prevPrimarySec !== undefined &&
      prevSecSet.size === 1 &&
      nextSecSet.size === 1 &&
      prevPrimarySec === nextPrimarySec;
    const primarySlot =
      prevPrimarySec !== undefined ? mountedSlots.get(prevPrimarySec) ?? null : null;
    const nextUsesMirror = Boolean(
      nextSpread.twoPage &&
        nextSpread.left &&
        nextSpread.right &&
        nextSpread.left.sectionIndex === nextSpread.right.sectionIndex &&
        primarySlot &&
        nextSpread.rtl !== primarySlot.columnsRtl
    );
    if (prevMirrorActive || nextUsesMirror) return null;

    let nextSlotsMounted = true;
    for (const secIdx of nextSecSet) {
      const slot = mountedSlots.get(secIdx);
      if (!slot || !slot.doc || slot.lastStyleKey !== targetStyleKey) {
        nextSlotsMounted = false;
        break;
      }
    }

    const effectiveMode: "slide" | "curl" = plan.effectiveMode === "curl" ? "curl" : "slide";
    const visualDirection = info.visualDirection;
    const sheetW = sheetEl.clientWidth || metrics.sheetWidth;
    const sheetH = sheetEl.clientHeight || metrics.sheetHeight;
    const prevHadGutter = sheetEl.classList.contains("has-gutter");
    const spineX = metrics.twoPage
      ? metrics.offsetLeft + metrics.slotWidth
      : Math.round(sheetW * 0.5);

    const canTwoPageBookCurl =
      effectiveMode === "curl" &&
      Boolean(prevSpread.twoPage && prevSpread.left && prevSpread.right) &&
      Boolean(nextSpread.twoPage && nextSpread.left && nextSpread.right);
    const sharedSecs = Array.from(prevSecSet).filter((sec) => nextSecSet.has(sec));
    const sharesAnySection = sharedSecs.length > 0;

    type DragDriver = {
      mode: "slide" | "curl";
      spanPx: number;
      grabOffsetPx?: number;
      drawAt: (progress: number) => void;
      updateDrag?: (ev: { dx: number; dy: number; clientY: number }) => {
        currentProgress: number;
        effectiveSpanPx: number;
      };
      solveEnd?: (ev: {
        dx: number;
        dy: number;
        clientY: number;
        velocityPxMs: number;
      }) => {
        startProgress: number;
        outcomeProgress: number;
        velocityProgressPerMs: number;
        onSettleFrame: (progress: number, rawU: number) => void;
        onInstantEnd: (targetProgress: 0 | 1) => void;
      };
      commitVisualsSync: (mySeq: number) => void;
      commitVisualsAsync?: (mySeq: number, onDone: () => void) => void;
      rollbackVisualsSync: () => void;
    };

    const buildDriver = (): DragDriver | null => {
      // Case 0: WebGL2 3D perspective cone Curl (OS WebView2 screenshot cache -> Canvas 2D snapshot fallback).
      if (effectiveMode === "curl") {
        let prevSlotsMounted = true;
        for (const secIdx of prevSecSet) {
          const slot = mountedSlots.get(secIdx);
          if (!slot || !slot.doc || slot.lastStyleKey !== targetStyleKey) {
            prevSlotsMounted = false;
            break;
          }
        }
        const dpr = window.devicePixelRatio || 1;
        const outCap = prevSlotsMounted
          ? captureSpreadForTurn(prevSpread, prevMetrics, glHostEl, dpr)
          : tryGetCachedSpreadForTurn(prevSpread, prevMetrics, glHostEl, dpr);
        const inCap = outCap
          ? nextSlotsMounted
            ? captureSpreadForTurn(nextSpread, metrics, glHostEl, dpr)
            : tryGetCachedSpreadForTurn(nextSpread, metrics, glHostEl, dpr)
          : null;
        if (outCap && inCap) {
          const pinnedKeys = [outCap.pinnedKey, inCap.pinnedKey].filter(
            (k): k is string => Boolean(k)
          );
          if (pinnedKeys.length > 0) {
            captureCache?.pin(pinnedKeys);
          }
          const prepared = prepareSpreadCurlSession({
            hostEl: glHostEl,
            dpr,
            outgoing: outCap.specs,
            incoming: inCap.specs,
            visualDirection,
            turnDirection: info.turnDirection,
            paperBackColor: resolveReflowPaperBackColor(),
            drawDropShadow: true,
            soloIsLandscape: false,
          });
          if (!reflowCurlGlOverlay) {
            reflowCurlGlOverlay = createDomImageCurlGlOverlay();
          }
          const glOk = Boolean(prepared && reflowCurlGlOverlay.begin(prepared.session));
          releaseSnapshotCanvases([...outCap.canvases, ...inCap.canvases]);

          if (glOk && prepared && reflowCurlGlOverlay) {
            const glOverlay = reflowCurlGlOverlay;
            reflowGlSnapshotFallbackNeeded = false;
            sheetEl.classList.add("is-gl-curl-turning");

            const hostRect = glHostEl.getBoundingClientRect();
            const hostOriginTop = hostRect.top + glHostEl.clientTop;
            const front = prepared.session.front;
            const back = prepared.session.back ?? front;
            const bookCoverCurl = prepared.session.bookCoverCurl;
            const coverGeom0 = bookCoverCurl ? computeBookCoverCurlFrame(bookCoverCurl, 0) : null;
            const curlMeshGeom = coverGeom0
              ? {
                  frontX: coverGeom0.frontRect[0],
                  frontY: coverGeom0.frontRect[1],
                  frontW: coverGeom0.frontRect[2],
                  frontH: coverGeom0.frontRect[3],
                  backX: coverGeom0.backRect[0],
                  backY: coverGeom0.backRect[1],
                  backW: coverGeom0.backRect[2],
                  backH: coverGeom0.backRect[3],
                  spineX: coverGeom0.spineX,
                }
              : {
                  frontX: front.xCss,
                  frontY: front.yCss,
                  frontW: front.widthCss,
                  frontH: front.heightCss,
                  backX: back.xCss,
                  backY: back.yCss,
                  backW: back.widthCss,
                  backH: back.heightCss,
                  spineX:
                    prepared.session.visualDirection === 1 ? front.xCss : front.xCss + front.widthCss,
                };

            const getPointerYFraction = (clientY: number): number =>
              clamp(
                (clientY - (hostOriginTop + curlMeshGeom.frontY)) / Math.max(1, curlMeshGeom.frontH),
                0,
                1
              );

            let currentYFrac = getPointerYFraction(info.startClientY);
            const grabYFrac = clamp(currentYFrac, 0.04, 0.96);
            let currentTiltTan = 0;
            let currentConeStrength = 0;

            const solveAtPointer = (dx: number, dy: number, clientY: number) => {
              currentYFrac = getPointerYFraction(clientY);
              const solved = solvePaperCurlDragTarget({
                dx,
                dy,
                pointerYFraction: grabYFrac,
                grabYFraction: grabYFrac,
                visualDirection: info.visualDirection,
                turnDirection: info.turnDirection,
                isTwoPage: prepared.session.isTwoPage,
                bookCoverCurl,
                ...curlMeshGeom,
              });
              currentTiltTan = solved.tiltTan;
              currentConeStrength = solved.coneStrength;
              return solved;
            };

            return {
              mode: "curl",
              spanPx: Math.max(160, curlMeshGeom.frontW),
              drawAt: (progress: number) => {
                prepared.renderAt(glOverlay, progress, currentYFrac, currentTiltTan, currentConeStrength);
              },
              updateDrag: (ev) => {
                const solved = solveAtPointer(ev.dx, ev.dy, ev.clientY);
                prepared.renderAt(
                  glOverlay,
                  solved.meshProgress,
                  currentYFrac,
                  currentTiltTan,
                  currentConeStrength
                );
                return {
                  currentProgress: solved.meshProgress,
                  effectiveSpanPx: 1 / Math.max(1e-4, solved.meshProgressPerForwardPx),
                };
              },
              solveEnd: (ev) => {
                const solved = solveAtPointer(ev.dx, ev.dy, ev.clientY);
                const startYFrac = currentYFrac;
                const startTiltTan = currentTiltTan;
                const startConeStrength = currentConeStrength;
                return {
                  startProgress: solved.meshProgress,
                  outcomeProgress: solved.visualProgress,
                  velocityProgressPerMs:
                    (-info.visualDirection * ev.velocityPxMs) * solved.meshProgressPerForwardPx,
                  onSettleFrame: (progress: number, rawU: number) => {
                    const uClamped = Math.min(1, rawU);
                    const yFrac = startYFrac + (0.5 - startYFrac) * uClamped;
                    const tiltTan = startTiltTan * (1 - uClamped);
                    const coneStrength = startConeStrength * (1 - uClamped);
                    prepared.renderAt(glOverlay, progress, yFrac, tiltTan, coneStrength);
                  },
                  onInstantEnd: (targetProgress: 0 | 1) => {
                    const yFrac = targetProgress === 1 || targetProgress === 0 ? 0.5 : startYFrac;
                    prepared.renderAt(glOverlay, targetProgress, yFrac, 0, 0);
                  },
                };
              },
              commitVisualsSync: (commitSeq: number) => {
                commitPreloadedInteractiveSpreadSync(nextSpread, metrics, commitSeq);
                captureCache?.unpinAll();
                sheetEl.classList.remove("is-gl-curl-turning");
                glOverlay.end();
              },
              commitVisualsAsync: nextSlotsMounted
                ? undefined
                : (commitSeq: number, onDone: () => void) => {
                    prepared.renderAt(glOverlay, 1, 0.5, 0, 0);
                    void commitSpread(nextSpread, metrics, commitSeq)
                      .catch(() => undefined)
                      .finally(() => {
                        captureCache?.unpinAll();
                        sheetEl.classList.remove("is-gl-curl-turning");
                        glOverlay.end();
                        onDone();
                      });
                  },
              rollbackVisualsSync: () => {
                captureCache?.unpinAll();
                sheetEl.classList.remove("is-gl-curl-turning");
                glOverlay.end();
              },
            };
          } else {
            captureCache?.unpinAll();
          }
        } else {
          if (outCap) releaseSnapshotCanvases(outCap.canvases);
          if (inCap) releaseSnapshotCanvases(inCap.canvases);
        }

        // Snapshot unsupported or GL disabled: trigger lazy DOM fallback prewarm and fall through.
        reflowGlSnapshotFallbackNeeded = true;
        scheduleCurlPartnerPrewarm(prevSpread, navSeq);
      }

      if (!nextSlotsMounted) {
        return null;
      }

      // Case 1: Two-page continuous paper-roll Curl using already-prewarmed aux slots.
      if (
        canTwoPageBookCurl &&
        sharedSecs.length <= 1 &&
        prevSpread.left &&
        prevSpread.right &&
        nextSpread.left &&
        nextSpread.right &&
        curlLeafHolder.slot?.doc
      ) {
        const turningRightToLeft = visualDirection === 1;
        const inLandRef = turningRightToLeft ? nextSpread.left : nextSpread.right;
        const inStaticRef = turningRightToLeft ? nextSpread.right : nextSpread.left;
        const leafSlot = curlLeafHolder.slot;
        if (leafSlot.sectionIndex !== inLandRef.sectionIndex) {
          return null;
        }
        if (leafSlot.lastStyleKey !== targetStyleKey) {
          applySlotColumnStyles(leafSlot, metrics, getFontScale(), getResolvedTheme(), getTypography());
          measureSlotPageCount(leafSlot, metrics);
        }

        let partnerSlot: MountedReflowSlot | null = null;
        if (sharedSecs.length === 1) {
          const aux = curlPartnerHolder.slot;
          if (!aux || !aux.doc || aux.sectionIndex !== sharedSecs[0]) {
            return null;
          }
          if (aux.lastStyleKey !== targetStyleKey) {
            applySlotColumnStyles(aux, metrics, getFontScale(), getResolvedTheme(), getTypography());
            measureSlotPageCount(aux, metrics);
          }
          partnerSlot = aux;
          positionPartnerAtSpreadSection(partnerSlot, prevSpread, sharedSecs[0], prevMetrics);
        }

        const staticOutEls = getSpreadSlotElements(prevSpread, partnerSlot ?? undefined).all;
        const inStaticSlot = mountedSlots.get(inStaticRef.sectionIndex) ?? null;
        if (staticOutEls.length === 0 || !inStaticSlot) {
          if (partnerSlot) {
            partnerSlot.slotEl.classList.add("is-staging");
            clearDomTurnElementStyles(partnerSlot.slotEl);
          }
          return null;
        }

        // Snapshot how to restore `inStaticSlot` if shared with `prevSpread` and cancelled.
        const staticSharedSec = sharedSecs.length === 1 ? sharedSecs[0] : null;
        positionPartnerAtSpreadSection(inStaticSlot, nextSpread, inStaticRef.sectionIndex, metrics);
        inStaticSlot.slotEl.classList.remove("is-staging");
        positionLeafSlotForHalf(
          leafSlot,
          inLandRef.pageIndex,
          turningRightToLeft ? "left" : "right",
          metrics,
          sheetW,
          sheetH
        );

        const overlays = createDomCurlOverlays(sheetEl);
        sheetEl.classList.add("is-page-turning", "is-curl-turning");
        for (const el of staticOutEls) {
          el.style.pointerEvents = "none";
        }
        const staticOutRects = collectSlotRects(staticOutEls, sheetW);
        const staticInRects = collectSlotRects([inStaticSlot.slotEl], sheetW);

        const sheetRect = sheetEl.getBoundingClientRect();
        const geom = computeCurlDragGeometry({
          isTwoPage: true,
          visualDirection,
          frontScreenLeft: turningRightToLeft ? sheetRect.left + spineX : sheetRect.left,
          frontWidth: turningRightToLeft ? Math.max(1, sheetW - spineX) : spineX,
          backScreenLeft: turningRightToLeft ? sheetRect.left : sheetRect.left + spineX,
          backWidth: turningRightToLeft ? spineX : Math.max(1, sheetW - spineX),
          startClientX: info.startClientX,
        });

        const clearTurnStyles = (): void => {
          overlays.cleanup();
          for (const el of staticOutEls) {
            clearDomTurnElementStyles(el);
          }
          clearDomTurnElementStyles(inStaticSlot.slotEl);
          clearLeafSlotTurnGeometry(leafSlot);
          leafSlot.slotEl.classList.add("is-staging");
          if (partnerSlot) {
            partnerSlot.slotEl.classList.add("is-staging");
            clearDomTurnElementStyles(partnerSlot.slotEl);
          }
          sheetEl.classList.remove("is-page-turning", "is-curl-turning");
        };

        return {
          mode: "curl",
          spanPx: geom.spanPx,
          grabOffsetPx: geom.grabOffsetPx,
          drawAt: (progress: number) => {
            applyDomReflowTwoPageCurlFrame({
              staticOutSlots: staticOutRects,
              staticInSlots: staticInRects,
              leafEl: leafSlot.slotEl,
              curlEdgeEl: overlays.curlEdgeEl,
              shadowEl: overlays.shadowEl,
              sheenEl: overlays.sheenEl,
              sheetWidth: sheetW,
              spineX,
              visualDirection,
              easedT: progress,
            });
          },
          commitVisualsSync: (commitSeq: number) => {
            const deferred = commitPreloadedInteractiveSpreadSync(nextSpread, metrics, commitSeq, {
              deferUnmount: true,
            });
            clearTurnStyles();
            for (const secIdx of deferred) {
              unmountSlot(secIdx);
            }
            if (deferred.length > 0) {
              void loader.unloadOutside(getActiveKeepSectionSet);
            }
          },
          rollbackVisualsSync: () => {
            if (staticSharedSec !== null && inStaticSlot.sectionIndex === staticSharedSec) {
              positionPartnerAtSpreadSection(inStaticSlot, prevSpread, staticSharedSec, prevMetrics);
            } else {
              inStaticSlot.slotEl.classList.add("is-staging");
            }
            clearTurnStyles();
          },
        };
      }

      // Case 2: Single-page / cover Curl (same chapter) using prewarmed companion slot.
      if (
        effectiveMode === "curl" &&
        singleSharedPrimary &&
        primarySlot &&
        prevPrimarySec !== undefined &&
        curlPartnerHolder.slot?.doc &&
        curlPartnerHolder.slot.sectionIndex === prevPrimarySec
      ) {
        const partner = curlPartnerHolder.slot;
        if (partner.lastStyleKey !== targetStyleKey) {
          applySlotColumnStyles(partner, metrics, getFontScale(), getResolvedTheme(), getTypography());
          measureSlotPageCount(partner, metrics);
        }
        positionPartnerAtSpreadSection(partner, prevSpread, prevPrimarySec, prevMetrics);
        positionPartnerAtSpreadSection(primarySlot, nextSpread, prevPrimarySec, metrics);

        const overlays = createDomCurlOverlays(sheetEl);
        sheetEl.classList.add("is-page-turning");
        partner.slotEl.style.pointerEvents = "none";
        const outRects = collectSlotRects([partner.slotEl], sheetW);
        const inRects = collectSlotRects([primarySlot.slotEl], sheetW);
        const uncurlIncoming = info.turnDirection < 0;

        const sheetRect = sheetEl.getBoundingClientRect();
        const geom = computeCurlDragGeometry({
          isTwoPage: false,
          visualDirection,
          frontScreenLeft: sheetRect.left,
          frontWidth: sheetW,
          startClientX: info.startClientX,
        });

        const clearTurnStyles = (): void => {
          overlays.cleanup();
          clearDomTurnElementStyles(partner.slotEl);
          clearDomTurnElementStyles(primarySlot.slotEl);
          partner.slotEl.classList.add("is-staging");
          sheetEl.classList.remove("is-page-turning");
        };

        return {
          mode: "curl",
          spanPx: geom.spanPx,
          grabOffsetPx: geom.grabOffsetPx,
          drawAt: (progress: number) => {
            applyDomMultiSlotCurlFrame({
              outgoingSlots: outRects,
              incomingSlots: inRects,
              curlEdgeEl: overlays.curlEdgeEl,
              shadowEl: overlays.shadowEl,
              sheetWidth: sheetW,
              spineX: Math.round(sheetW * 0.5),
              isTwoPage: false,
              visualDirection,
              uncurlIncoming,
              easedT: progress,
            });
          },
          commitVisualsSync: (commitSeq: number) => {
            commitPreloadedInteractiveSpreadSync(nextSpread, metrics, commitSeq);
            clearTurnStyles();
          },
          rollbackVisualsSync: () => {
            positionPartnerAtSpreadSection(primarySlot, prevSpread, prevPrimarySec, prevMetrics);
            clearTurnStyles();
          },
        };
      }

      // Case 3: Same-chapter Slide (scrubs iframe translate3d + moving center gutters 1:1).
      if (effectiveMode === "slide" && singleSharedPrimary && primarySlot) {
        const sameColumnSpan =
          !prevSpread.center &&
          !nextSpread.center &&
          prevSpread.orderedPages.length === nextSpread.orderedPages.length &&
          prevSpread.orderedPages.length > 0;
        if (sameColumnSpan) {
          const spanCols: 1 | 2 =
            prevSpread.twoPage && prevSpread.left && prevSpread.right ? 2 : 1;
          const prevStart = Math.min(...prevSpread.orderedPages.map((p) => p.pageIndex));
          const nextStart = Math.min(...nextSpread.orderedPages.map((p) => p.pageIndex));
          const prevTx = computeSlotIframeTx(primarySlot, prevStart, spanCols, prevMetrics);
          const nextTx = computeSlotIframeTx(primarySlot, nextStart, spanCols, metrics);
          const slideSpan = Math.max(160, Math.abs(nextTx - prevTx));

          const nextHasGutter =
            getBookGutterEnabled() && Boolean(nextSpread.twoPage && nextSpread.left && nextSpread.right);
          const slideGutters = createReflowSlideGutterOverlays(sheetEl, {
            showOutgoing: prevHadGutter,
            showIncoming: nextHasGutter,
          });
          sheetEl.classList.add("is-page-turning", "is-slide-turning");

          return {
            mode: "slide",
            spanPx: slideSpan,
            drawAt: (progress: number) => {
              const tx = prevTx + (nextTx - prevTx) * progress;
              primarySlot.iframeEl.style.transform = `translate3d(${tx.toFixed(2)}px, 0, 0)`;
              const offsets = computeReflowSameChapterSlideGutterOffsets(prevTx, nextTx, tx);
              slideGutters.update(offsets.outOffset, offsets.inOffset);
            },
            commitVisualsSync: (commitSeq: number) => {
              slideGutters.cleanup();
              commitPreloadedInteractiveSpreadSync(nextSpread, metrics, commitSeq);
              sheetEl.classList.remove("is-page-turning", "is-slide-turning");
            },
            rollbackVisualsSync: () => {
              slideGutters.cleanup();
              primarySlot.iframeEl.style.transform = `translate3d(${prevTx}px, 0, 0)`;
              sheetEl.classList.remove("is-page-turning", "is-slide-turning");
            },
          };
        }
      }

      // Case 4: Cross-chapter Slide when neighbor chapter slot(s) are already mounted.
      if (effectiveMode === "slide" && !sharesAnySection) {
        const outDom = getSpreadSlotElements(prevSpread);
        const inSlots: Array<{ secIdx: number; slot: MountedReflowSlot }> = [];
        for (const secIdx of nextSecSet) {
          const s = mountedSlots.get(secIdx);
          if (s) {
            positionPartnerAtSpreadSection(s, nextSpread, secIdx, metrics);
            s.slotEl.classList.remove("is-staging");
            inSlots.push({ secIdx, slot: s });
          }
        }
        const inEls = inSlots.map((item) => item.slot.slotEl);
        if (outDom.all.length === 0 || inEls.length === 0) {
          for (const item of inSlots) {
            item.slot.slotEl.classList.add("is-staging");
          }
          return null;
        }

        const travelPx = sheetW + 24;
        const nextHasGutter =
          getBookGutterEnabled() && Boolean(nextSpread.twoPage && nextSpread.left && nextSpread.right);
        const slideGutters = createReflowSlideGutterOverlays(sheetEl, {
          showOutgoing: prevHadGutter,
          showIncoming: nextHasGutter,
        });
        sheetEl.classList.add("is-page-turning", "is-slide-turning");
        for (const el of outDom.all) {
          el.style.pointerEvents = "none";
        }

        return {
          mode: "slide",
          spanPx: travelPx,
          drawAt: (progress: number) => {
            const outOffset = -visualDirection * travelPx * progress;
            const inOffset = visualDirection * travelPx * (1 - progress);
            for (const el of outDom.all) {
              el.style.transform = `translate3d(${outOffset.toFixed(2)}px, 0, 0)`;
            }
            for (const el of inEls) {
              el.style.transform = `translate3d(${inOffset.toFixed(2)}px, 0, 0)`;
            }
            slideGutters.update(outOffset, inOffset);
          },
          commitVisualsSync: (commitSeq: number) => {
            slideGutters.cleanup();
            for (const el of outDom.all) {
              clearDomTurnElementStyles(el);
            }
            for (const el of inEls) {
              clearDomTurnElementStyles(el);
            }
            commitPreloadedInteractiveSpreadSync(nextSpread, metrics, commitSeq);
            sheetEl.classList.remove("is-page-turning", "is-slide-turning");
          },
          rollbackVisualsSync: () => {
            slideGutters.cleanup();
            for (const el of outDom.all) {
              clearDomTurnElementStyles(el);
            }
            for (const item of inSlots) {
              clearDomTurnElementStyles(item.slot.slotEl);
              item.slot.slotEl.classList.add("is-staging");
            }
            sheetEl.classList.remove("is-page-turning", "is-slide-turning");
          },
        };
      }

      return null;
    };

    const mySeq = ++navSeq;
    const driver = buildDriver();
    if (!driver) {
      return null;
    }

    navInFlight = true;
    pendingReflowTurnCut = false;
    let currentProgress = 0;
    let effectiveSpanPx = driver.spanPx;
    let tornDown = false;

    const releaseNavLock = (): void => {
      navInFlight = false;
      if (relayoutQueued && !destroyed) {
        relayoutQueued = false;
        void relayout("resize");
      } else if (!destroyed && currentSpread && getPageTurnAnimation() === "curl" && !prefersReducedMotion()) {
        scheduleCurlPartnerPrewarm(currentSpread, navSeq);
        scheduleCapturePrewarm(currentSpread, navSeq);
      }
    };

    const abortDrag = (): void => {
      if (tornDown) return;
      tornDown = true;
      if (reflowInteractiveAbort === abortDrag) {
        reflowInteractiveAbort = null;
      }
      reflowInteractiveCommitPending = false;
      driver.rollbackVisualsSync();
      releaseNavLock();
    };

    reflowInteractiveAbort = abortDrag;
    driver.drawAt(0);

    return {
      update: (ev) => {
        if (tornDown || destroyed || mySeq !== navSeq) return;
        if (driver.updateDrag) {
          const res = driver.updateDrag(ev);
          currentProgress = res.currentProgress;
          effectiveSpanPx = res.effectiveSpanPx;
          return;
        }
        const mapped = computeInteractiveTurnProgress({
          dx: ev.dx,
          visualDirection,
          mode: driver.mode,
          spanPx: driver.spanPx,
          grabOffsetPx: driver.grabOffsetPx,
        });
        currentProgress = mapped.progress;
        effectiveSpanPx = mapped.effectiveSpanPx;
        driver.drawAt(currentProgress);
      },

      end: (ev) => {
        if (tornDown || destroyed || mySeq !== navSeq) return;
        if (reflowInteractiveAbort === abortDrag) {
          reflowInteractiveAbort = null;
        }
        const solvedEnd = driver.solveEnd ? driver.solveEnd(ev) : null;
        let outcomeProgress: number;
        let velocityProgressPerMs: number;
        if (solvedEnd) {
          currentProgress = solvedEnd.startProgress;
          outcomeProgress = solvedEnd.outcomeProgress;
          velocityProgressPerMs = solvedEnd.velocityProgressPerMs;
        } else {
          const mapped = computeInteractiveTurnProgress({
            dx: ev.dx,
            visualDirection,
            mode: driver.mode,
            spanPx: driver.spanPx,
            grabOffsetPx: driver.grabOffsetPx,
          });
          currentProgress = mapped.progress;
          effectiveSpanPx = mapped.effectiveSpanPx;
          outcomeProgress = mapped.progress;
          velocityProgressPerMs =
            (-visualDirection * ev.velocityPxMs) / Math.max(1, effectiveSpanPx);
        }

        const willCommit = decideInteractiveTurnOutcome({
          progress: outcomeProgress,
          velocityPxMs: ev.velocityPxMs,
          visualDirection,
          cancelled: ev.cancelled,
        });
        const targetProgress: 0 | 1 = willCommit ? 1 : 0;
        const settle = computeInteractiveSettleParams({
          startProgress: currentProgress,
          targetProgress,
          velocityProgressPerMs,
          mode: driver.mode,
        });

        reflowInteractiveCommitPending = willCommit;

        const finishSettle = (): void => {
          if (tornDown) return;
          tornDown = true;
          reflowTurnCleanup = null;
          reflowInteractiveCommitPending = false;
          if (willCommit && !destroyed && mySeq === navSeq) {
            if (driver.commitVisualsAsync) {
              driver.commitVisualsAsync(mySeq, releaseNavLock);
              return;
            }
            driver.commitVisualsSync(mySeq);
          } else {
            driver.rollbackVisualsSync();
          }
          releaseNavLock();
        };

        const cancelSettle = (): void => {
          abortDrag();
        };

        reflowTurnCleanup = cancelSettle;

        if (settle.durationMs <= 0) {
          if (solvedEnd) {
            solvedEnd.onInstantEnd(targetProgress);
          } else {
            driver.drawAt(targetProgress);
          }
          finishSettle();
          return;
        }

        void reflowTurnAnimator.start({
          durationMs: settle.durationMs,
          onFrame: (rawU) => {
            if (tornDown || mySeq !== navSeq) return;
            const p = sampleInteractiveSettle(settle, rawU);
            if (solvedEnd) {
              solvedEnd.onSettleFrame(p, rawU);
            } else {
              driver.drawAt(p);
            }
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

  async function step(
    direction: 1 | -1,
    inputKind: "discrete" | "repeat" = "discrete",
    isBurst = false
  ): Promise<boolean> {
    settleActiveReflowDragIfCommitting();
    if (destroyed || !currentSpread || navInFlight) return false;
    navInFlight = true;
    const mySeq = ++navSeq;
    try {
      const metrics = computeMetrics();
      const prevSpread = currentSpread;
      const prevMetrics = currentMetrics;
      const prevMirrorActive = mirrorSlot !== null;
      const next = await stepReflowSpread(
        prevSpread,
        direction,
        linearIndices,
        makePageCountResolver(metrics, mySeq)
      );
      if (!next || destroyed || mySeq !== navSeq) return false;

      const plan = resolvePageTurnPlan({
        mode: getPageTurnAnimation(),
        reducedMotion: prefersReducedMotion(),
        inputKind,
      });

      if (!plan.animate) {
        await commitSpread(next, metrics, mySeq);
        return true;
      }

      pendingReflowTurnCut = false;
      const effectiveMode: "slide" | "curl" = plan.effectiveMode === "curl" ? "curl" : "slide";
      const visualDirection = resolveVisualTurnDirection(direction, bookRtl ? "rtl" : "ltr");
      const durationMs = isBurst ? Math.min(plan.durationMs, 140) : plan.durationMs;

      const prevSecSet = new Set(prevSpread.orderedPages.map((p) => p.sectionIndex));
      const nextSecSet = new Set(next.orderedPages.map((p) => p.sectionIndex));
      const prevPrimarySec = prevSpread.orderedPages[0]?.sectionIndex;
      const nextPrimarySec = next.orderedPages[0]?.sectionIndex;
      const singleSharedPrimary =
        prevPrimarySec !== undefined &&
        prevSecSet.size === 1 &&
        nextSecSet.size === 1 &&
        prevPrimarySec === nextPrimarySec;
      const primarySlot =
        prevPrimarySec !== undefined ? mountedSlots.get(prevPrimarySec) ?? null : null;
      const nextUsesMirror =
        Boolean(
          next.twoPage &&
            next.left &&
            next.right &&
            next.left.sectionIndex === next.right.sectionIndex &&
            primarySlot &&
            next.rtl !== primarySlot.columnsRtl
        );

      const runTwoPageBookCurl = async (opts: {
        staticOutEls: readonly HTMLElement[];
        staticInEls: readonly HTMLElement[];
        leafSlot: MountedReflowSlot;
        inLandRef: ReflowPageRef;
        onFinishCleanup: () => void;
      }): Promise<void> => {
        const { staticOutEls, staticInEls, leafSlot, inLandRef, onFinishCleanup } = opts;
        const sheetW = sheetEl.clientWidth || metrics.sheetWidth;
        const sheetH = sheetEl.clientHeight || metrics.sheetHeight;
        const spineX = metrics.twoPage
          ? metrics.offsetLeft + metrics.slotWidth
          : Math.round(sheetW * 0.5);
        const turningRightToLeft = visualDirection === 1;
        const inLeafSide: "left" | "right" = turningRightToLeft ? "left" : "right";

        positionLeafSlotForHalf(leafSlot, inLandRef.pageIndex, inLeafSide, metrics, sheetW, sheetH);

        const overlays = createDomCurlOverlays(sheetEl);
        sheetEl.classList.add("is-page-turning", "is-curl-turning");
        for (const el of staticOutEls) {
          el.style.pointerEvents = "none";
        }
        const staticOutRects = collectSlotRects(staticOutEls, sheetW);
        const staticInRects = collectSlotRects(staticInEls, sheetW);

        reflowTurnCleanup = () => {
          overlays.cleanup();
          for (const el of staticOutEls) {
            clearDomTurnElementStyles(el);
          }
          for (const el of staticInEls) {
            clearDomTurnElementStyles(el);
          }
          clearLeafSlotTurnGeometry(leafSlot);
          if (leafSlot === curlPartnerHolder.slot || leafSlot === curlLeafHolder.slot) {
            leafSlot.slotEl.classList.add("is-staging");
          }
          onFinishCleanup();
          sheetEl.classList.remove("is-page-turning", "is-curl-turning");
        };

        await reflowTurnAnimator.start({
          durationMs,
          onFrame: (rawT) => {
            const easedT = easePageTurn("curl", rawT);
            applyDomReflowTwoPageCurlFrame({
              staticOutSlots: staticOutRects,
              staticInSlots: staticInRects,
              leafEl: leafSlot.slotEl,
              curlEdgeEl: overlays.curlEdgeEl,
              shadowEl: overlays.shadowEl,
              sheenEl: overlays.sheenEl,
              sheetWidth: sheetW,
              spineX,
              visualDirection,
              easedT,
            });
          },
          onFinish: () => {
            releaseReflowTurnResources();
          },
          onCancel: () => {
            releaseReflowTurnResources();
          },
        });
      };

      const runMultiSlotCurl = async (
        outgoingEls: readonly HTMLElement[],
        incomingEls: readonly HTMLElement[],
        onFinishCleanup: () => void
      ): Promise<void> => {
        const sheetW = sheetEl.clientWidth || metrics.sheetWidth;
        const spineX = Math.round(sheetW * 0.5);
        const twoPageCurl =
          Boolean(prevSpread.twoPage && prevSpread.left && prevSpread.right) &&
          Boolean(next.twoPage && next.left && next.right);
        const uncurlIncoming = !twoPageCurl && direction < 0;
        const overlays = createDomCurlOverlays(sheetEl);
        sheetEl.classList.add("is-page-turning");
        for (const el of outgoingEls) {
          el.style.pointerEvents = "none";
        }
        const outRects = collectSlotRects(outgoingEls, sheetW);
        const inRects = collectSlotRects(incomingEls, sheetW);

        reflowTurnCleanup = () => {
          overlays.cleanup();
          for (const el of outgoingEls) {
            clearDomTurnElementStyles(el);
          }
          for (const el of incomingEls) {
            clearDomTurnElementStyles(el);
          }
          onFinishCleanup();
          sheetEl.classList.remove("is-page-turning");
        };

        await reflowTurnAnimator.start({
          durationMs,
          onFrame: (rawT) => {
            const easedT = easePageTurn("curl", rawT);
            applyDomMultiSlotCurlFrame({
              outgoingSlots: outRects,
              incomingSlots: inRects,
              curlEdgeEl: overlays.curlEdgeEl,
              shadowEl: overlays.shadowEl,
              sheetWidth: sheetW,
              spineX,
              isTwoPage: twoPageCurl,
              visualDirection,
              uncurlIncoming,
              easedT,
            });
          },
          onFinish: () => {
            releaseReflowTurnResources();
          },
          onCancel: () => {
            releaseReflowTurnResources();
          },
        });
      };

      const prevHadGutter = sheetEl.classList.contains("has-gutter");
      const checkAborted = (): boolean => pendingReflowTurnCut || destroyed || mySeq !== navSeq;

      // Subcase A-GL: Per-pixel WebGL2 3D perspective cone Curl (OS WebView2 screenshot cache -> Canvas 2D snapshot fallback).
      if (effectiveMode === "curl") {
        const dpr = window.devicePixelRatio || 1;
        const outCap = captureSpreadForTurn(prevSpread, prevMetrics, glHostEl, dpr);
        if (outCap) {
          let inCap = tryGetCachedSpreadForTurn(next, metrics, glHostEl, dpr);
          if (!inCap) {
            let loadCancelled = false;
            for (const secIdx of nextSecSet) {
              await ensureSlotLoaded(secIdx, metrics);
              if (checkAborted()) {
                loadCancelled = true;
                break;
              }
            }
            if (!loadCancelled && nextUsesMirror && next.left) {
              await ensureMirrorSlotLoaded(next.left.sectionIndex, metrics);
              if (checkAborted()) {
                loadCancelled = true;
              }
            }
            if (loadCancelled) {
              releaseSnapshotCanvases(outCap.canvases);
              if (destroyed || mySeq !== navSeq) return false;
              await commitSpread(next, metrics, mySeq);
              return true;
            }
            inCap = captureSpreadForTurn(next, metrics, glHostEl, dpr);
          }

          if (inCap) {
            const pinnedKeys = [outCap.pinnedKey, inCap.pinnedKey].filter(
              (k): k is string => Boolean(k)
            );
            if (pinnedKeys.length > 0) {
              captureCache?.pin(pinnedKeys);
            }
            const prepared = prepareSpreadCurlSession({
              hostEl: glHostEl,
              dpr,
              outgoing: outCap.specs,
              incoming: inCap.specs,
              visualDirection,
              turnDirection: direction,
              paperBackColor: resolveReflowPaperBackColor(),
              drawDropShadow: true,
              soloIsLandscape: false,
            });
            if (!reflowCurlGlOverlay) {
              reflowCurlGlOverlay = createDomImageCurlGlOverlay();
            }
            const glOk = Boolean(prepared && reflowCurlGlOverlay.begin(prepared.session));
            releaseSnapshotCanvases([...outCap.canvases, ...inCap.canvases]);

            if (glOk && prepared && reflowCurlGlOverlay) {
              const glOverlay = reflowCurlGlOverlay;
              reflowGlSnapshotFallbackNeeded = false;
              sheetEl.classList.add("is-gl-curl-turning");
              prepared.renderAt(glOverlay, 0);
              reflowTurnCleanup = () => {
                captureCache?.unpinAll();
                sheetEl.classList.remove("is-gl-curl-turning");
                glOverlay.end();
              };
              await reflowTurnAnimator.start({
                durationMs,
                onFrame: (rawT) => {
                  prepared.renderAt(glOverlay, easePageTurn("curl", rawT));
                },
                onFinish: () => {
                  // Hold the settled final frame until commitSpread completes to prevent flashes or pre-turn DOM stalls.
                  prepared.renderAt(glOverlay, 1);
                },
                onCancel: () => {
                  if (destroyed || mySeq !== navSeq) {
                    releaseReflowTurnResources();
                  } else {
                    prepared.renderAt(glOverlay, 1);
                  }
                },
              });
              if (destroyed || mySeq !== navSeq) {
                releaseReflowTurnResources();
                return false;
              }
              try {
                await commitSpread(next, metrics, mySeq);
              } finally {
                releaseReflowTurnResources();
              }
              return true;
            }
            captureCache?.unpinAll();
          } else {
            releaseSnapshotCanvases(outCap.canvases);
          }
        }
        reflowGlSnapshotFallbackNeeded = true;
      }

      const canTwoPageBookCurl =
        effectiveMode === "curl" &&
        Boolean(prevSpread.twoPage && prevSpread.left && prevSpread.right) &&
        Boolean(next.twoPage && next.left && next.right) &&
        !prevMirrorActive &&
        !nextUsesMirror;

      // Subcase A0: Two-page continuous cylindrical paper-roll Curl across same-chapter and cross-chapter spreads.
      const sharedSecsPre = Array.from(prevSecSet).filter((sec) => nextSecSet.has(sec));
      if (
        canTwoPageBookCurl &&
        sharedSecsPre.length <= 1 &&
        prevSpread.left &&
        prevSpread.right &&
        next.left &&
        next.right
      ) {
        const turningRightToLeft = visualDirection === 1;
        const inLandRef = turningRightToLeft ? next.left : next.right;
        const inStaticRef = turningRightToLeft ? next.right : next.left;

        let partnerSlot: MountedReflowSlot | null = null;
        if (sharedSecsPre.length === 1) {
          partnerSlot = await ensureAuxCurlSlot(
            curlPartnerHolder,
            sharedSecsPre[0],
            prevMetrics,
            checkAborted
          );
          if (partnerSlot) {
            positionPartnerAtSpreadSection(
              partnerSlot,
              prevSpread,
              sharedSecsPre[0],
              prevMetrics
            );
          }
        }

        const leafSlot =
          sharedSecsPre.length === 0 || partnerSlot
            ? await ensureAuxCurlSlot(curlLeafHolder, inLandRef.sectionIndex, metrics, checkAborted)
            : null;

        if (leafSlot) {
          const staticOutEls = getSpreadSlotElements(prevSpread, partnerSlot ?? undefined).all;
          const deferredSections = await commitSpread(next, metrics, mySeq, {
            deferUnmount: true,
          });
          const finishDeferred = (): void => {
            if (partnerSlot) {
              partnerSlot.slotEl.classList.add("is-staging");
              clearDomTurnElementStyles(partnerSlot.slotEl);
            }
            for (const secIdx of deferredSections) {
              unmountSlot(secIdx);
            }
            if (deferredSections.length > 0) {
              void loader.unloadOutside(getActiveKeepSectionSet);
            }
          };

          if (checkAborted()) {
            finishDeferred();
            return true;
          }

          const staticInEl = mountedSlots.get(inStaticRef.sectionIndex)?.slotEl ?? null;
          if (staticOutEls.length > 0 && staticInEl) {
            await runTwoPageBookCurl({
              staticOutEls,
              staticInEls: [staticInEl],
              leafSlot,
              inLandRef,
              onFinishCleanup: finishDeferred,
            });
            return true;
          }
          finishDeferred();
        } else if (partnerSlot) {
          partnerSlot.slotEl.classList.add("is-staging");
          clearDomTurnElementStyles(partnerSlot.slotEl);
        }
      }

      const canSameChapterCurl =
        effectiveMode === "curl" &&
        singleSharedPrimary &&
        !prevMirrorActive &&
        !nextUsesMirror &&
        primarySlot !== null &&
        prevPrimarySec !== undefined;

      // Subcase A: Same-chapter single/cover Curl (ensures companion iframe on demand if prewarm is pending).
      if (canSameChapterCurl && primarySlot && prevPrimarySec !== undefined) {
        const partner = await ensureAuxCurlSlot(
          curlPartnerHolder,
          prevPrimarySec,
          prevMetrics,
          checkAborted
        );
        if (partner) {
          positionPartnerAtSpreadSection(partner, prevSpread, prevPrimarySec, prevMetrics);
          await commitSpread(next, metrics, mySeq);
          if (checkAborted()) {
            partner.slotEl.classList.add("is-staging");
            clearDomTurnElementStyles(partner.slotEl);
            return true;
          }
          await runMultiSlotCurl([partner.slotEl], [primarySlot.slotEl], () => {
            partner.slotEl.classList.add("is-staging");
          });
          return true;
        }
      }

      // Subcase B: Same-chapter Slide (when Slide is selected, mirror-slot flips, or Curl mount unavailable).
      if (singleSharedPrimary && primarySlot) {
        const sameColumnSpan =
          !prevMirrorActive &&
          !nextUsesMirror &&
          !prevSpread.center &&
          !next.center &&
          prevSpread.orderedPages.length === next.orderedPages.length;
        if (sameColumnSpan && prevSpread.orderedPages.length > 0) {
          const spanCols: 1 | 2 = prevSpread.twoPage && prevSpread.left && prevSpread.right ? 2 : 1;
          const prevStart = Math.min(...prevSpread.orderedPages.map((p) => p.pageIndex));
          const nextStart = Math.min(...next.orderedPages.map((p) => p.pageIndex));
          const prevTx = computeSlotIframeTx(primarySlot, prevStart, spanCols, prevMetrics);
          const nextTx = computeSlotIframeTx(primarySlot, nextStart, spanCols, metrics);
          await commitSpread(next, metrics, mySeq);
          if (checkAborted()) {
            return true;
          }
          const nextHasGutter = sheetEl.classList.contains("has-gutter");
          const slideGutters = createReflowSlideGutterOverlays(sheetEl, {
            showOutgoing: prevHadGutter,
            showIncoming: nextHasGutter,
          });
          sheetEl.classList.add("is-page-turning", "is-slide-turning");
          primarySlot.iframeEl.style.transform = `translate3d(${prevTx}px, 0, 0)`;
          const startOffsets = computeReflowSameChapterSlideGutterOffsets(prevTx, nextTx, prevTx);
          slideGutters.update(startOffsets.outOffset, startOffsets.inOffset);

          reflowTurnCleanup = () => {
            slideGutters.cleanup();
            primarySlot.iframeEl.style.transform = `translate3d(${nextTx}px, 0, 0)`;
            sheetEl.classList.remove("is-page-turning", "is-slide-turning");
          };
          await reflowTurnAnimator.start({
            durationMs,
            onFrame: (rawT) => {
              const easedT = easePageTurn("slide", rawT);
              const tx = prevTx + (nextTx - prevTx) * easedT;
              primarySlot.iframeEl.style.transform = `translate3d(${tx.toFixed(2)}px, 0, 0)`;
              const offsets = computeReflowSameChapterSlideGutterOffsets(prevTx, nextTx, tx);
              slideGutters.update(offsets.outOffset, offsets.inOffset);
            },
            onFinish: () => {
              releaseReflowTurnResources();
            },
            onCancel: () => {
              releaseReflowTurnResources();
            },
          });
          return true;
        }
      }

      // Subcase C: Chapter-boundary transitions (shared chapter via companion slot, or pure cross-chapter).
      const sharedSecs = Array.from(prevSecSet).filter((sec) => nextSecSet.has(sec));
      let boundaryPartner: MountedReflowSlot | null = null;
      if (effectiveMode === "curl" && sharedSecs.length === 1 && !prevMirrorActive) {
        const sharedSec = sharedSecs[0];
        boundaryPartner = await ensureAuxCurlSlot(
          curlPartnerHolder,
          sharedSec,
          prevMetrics,
          checkAborted
        );
        if (boundaryPartner) {
          positionPartnerAtSpreadSection(boundaryPartner, prevSpread, sharedSec, prevMetrics);
        }
      }

      const outDom = getSpreadSlotElements(prevSpread, boundaryPartner ?? undefined);
      const sharesAnySection = sharedSecs.length > 0 && !boundaryPartner;
      const deferredSections = await commitSpread(next, metrics, mySeq, {
        deferUnmount: !sharesAnySection,
      });

      const finishDeferred = (): void => {
        if (boundaryPartner) {
          boundaryPartner.slotEl.classList.add("is-staging");
        }
        for (const secIdx of deferredSections) {
          unmountSlot(secIdx);
        }
        if (deferredSections.length > 0) {
          void loader.unloadOutside(getActiveKeepSectionSet);
        }
      };

      if (checkAborted()) {
        if (boundaryPartner) {
          clearDomTurnElementStyles(boundaryPartner.slotEl);
        }
        finishDeferred();
        return true;
      }

      const inDom = getSpreadSlotElements(next);
      const sheetW = sheetEl.clientWidth || metrics.sheetWidth;
      const travelPx = sheetW + 24;

      if (effectiveMode === "curl" && !sharesAnySection && outDom.all.length > 0 && inDom.all.length > 0) {
        if (
          isSoloCenteredReflowSpread(prevSpread) &&
          !isSoloCenteredReflowSpread(next) &&
          outDom.primaryEl
        ) {
          outDom.primaryEl.style.left = `${computeCenteredReflowSlotLeft(prevMetrics)}px`;
        }
        await runMultiSlotCurl(outDom.all, inDom.all, finishDeferred);
        return true;
      }

      const nextHasGutter = sheetEl.classList.contains("has-gutter");
      if (sharesAnySection || outDom.all.length === 0 || inDom.all.length === 0) {
        // Slide fallback when shared chapter couldn't clone cleanly.
        const slideGutters = createReflowSlideGutterOverlays(sheetEl, {
          showOutgoing: false,
          showIncoming: nextHasGutter,
        });
        sheetEl.classList.add("is-page-turning", "is-slide-turning");
        reflowTurnCleanup = () => {
          slideGutters.cleanup();
          for (const el of inDom.all) {
            clearDomTurnElementStyles(el);
          }
          finishDeferred();
          sheetEl.classList.remove("is-page-turning", "is-slide-turning");
        };
        await reflowTurnAnimator.start({
          durationMs: effectiveMode === "curl" ? Math.min(durationMs, 220) : durationMs,
          onFrame: (rawT) => {
            const easedT = easePageTurn("slide", rawT);
            const inOffset = visualDirection * travelPx * (1 - easedT);
            for (const el of inDom.all) {
              el.style.transform = `translate3d(${inOffset.toFixed(2)}px, 0, 0)`;
            }
            slideGutters.update(0, inOffset);
          },
          onFinish: () => {
            releaseReflowTurnResources();
          },
          onCancel: () => {
            releaseReflowTurnResources();
          },
        });
        return true;
      }

      const slideGutters = createReflowSlideGutterOverlays(sheetEl, {
        showOutgoing: prevHadGutter,
        showIncoming: nextHasGutter,
      });
      sheetEl.classList.add("is-page-turning", "is-slide-turning");
      for (const el of outDom.all) {
        el.style.pointerEvents = "none";
      }

      reflowTurnCleanup = () => {
        slideGutters.cleanup();
        for (const el of outDom.all) {
          clearDomTurnElementStyles(el);
        }
        for (const el of inDom.all) {
          clearDomTurnElementStyles(el);
        }
        finishDeferred();
        sheetEl.classList.remove("is-page-turning", "is-slide-turning");
      };

      await reflowTurnAnimator.start({
        durationMs,
        onFrame: (rawT) => {
          const easedT = easePageTurn("slide", rawT);
          const outOffset = -visualDirection * travelPx * easedT;
          const inOffset = visualDirection * travelPx * (1 - easedT);
          for (const el of outDom.all) {
            el.style.transform = `translate3d(${outOffset.toFixed(2)}px, 0, 0)`;
          }
          for (const el of inDom.all) {
            el.style.transform = `translate3d(${inOffset.toFixed(2)}px, 0, 0)`;
          }
          slideGutters.update(outOffset, inOffset);
        },
        onFinish: () => {
          releaseReflowTurnResources();
        },
        onCancel: () => {
          releaseReflowTurnResources();
        },
      });
      return true;
    } catch (err) {
      if (err instanceof SupersededReflowLoadError) {
        return false;
      }
      throw err;
    } finally {
      navInFlight = false;
      if (relayoutQueued && !destroyed) {
        relayoutQueued = false;
        void relayout("resize");
      } else if (!destroyed && currentSpread && getPageTurnAnimation() === "curl" && !prefersReducedMotion()) {
        scheduleCurlPartnerPrewarm(currentSpread, navSeq);
        scheduleCapturePrewarm(currentSpread, navSeq);
      }
    }
  }

  async function goToStart(): Promise<void> {
    if (destroyed) return;
    const startSec = linearIndices[0] ?? 0;
    await navigateToTarget(startSec);
  }

  async function goToEnd(): Promise<void> {
    if (destroyed) return;
    cancelReflowTurnAnimation("cancel");
    const mySeq = ++navSeq;
    const metrics = computeMetrics();
    try {
      const endSpread = await buildEndSpread(
        linearIndices,
        { twoPage: metrics.twoPage, rtl: bookRtl },
        makePageCountResolver(metrics, mySeq)
      );
      if (!endSpread || destroyed || mySeq !== navSeq) return;
      const anchorSec = endSpread.orderedPages[0]?.sectionIndex;
      const endSlot = anchorSec !== undefined ? mountedSlots.get(anchorSec) : undefined;
      const resolvedSpread =
        endSlot && endSlot.columnsRtl && !endSpread.rtl
          ? await buildEndSpread(
              linearIndices,
              { twoPage: metrics.twoPage, rtl: true },
              makePageCountResolver(metrics, mySeq)
            )
          : endSpread;
      if (!resolvedSpread || destroyed || mySeq !== navSeq) return;
      await commitSpread(resolvedSpread, metrics, mySeq);
    } catch (err) {
      if (err instanceof SupersededReflowLoadError) return;
      throw err;
    }
  }

  async function goToPageInChapter(pageIndex: number): Promise<void> {
    if (destroyed || !currentSpread || navInFlight) return;
    cancelReflowTurnAnimation("cancel");
    const ordered = currentSpread.orderedPages;
    const anchor = ordered[ordered.length - 1] ?? ordered[0];
    if (!anchor) return;
    navInFlight = true;
    const mySeq = ++navSeq;
    try {
      const metrics = computeMetrics();
      const slot = await ensureSlotLoaded(anchor.sectionIndex, metrics);
      if (destroyed || mySeq !== navSeq) return;
      const targetPage = clamp(Math.trunc(pageIndex), 0, Math.max(0, slot.pageCount - 1));
      const spread = await buildSpreadFromAnchor(
        {
          sectionIndex: anchor.sectionIndex,
          pageIndex: targetPage,
          pageCount: slot.pageCount,
        },
        linearIndices,
        { twoPage: metrics.twoPage, rtl: bookRtl || slot.columnsRtl },
        makePageCountResolver(metrics, mySeq)
      );
      await commitSpread(spread, metrics, mySeq);
    } catch (err) {
      if (err instanceof SupersededReflowLoadError) return;
      throw err;
    } finally {
      navInFlight = false;
      if (relayoutQueued && !destroyed) {
        relayoutQueued = false;
        void relayout("resize");
      }
    }
  }

  async function goToHref(href: string): Promise<boolean> {
    if (destroyed) return false;
    const dest = book.resolveHref?.(href);
    if (!dest || typeof dest.index !== "number" || dest.index < 0 || dest.index >= book.sections.length) {
      return false;
    }
    return navigateToTarget(dest.index, dest.anchor);
  }

  async function goToSectionIndex(sectionIndex: number): Promise<boolean> {
    if (destroyed || !Number.isInteger(sectionIndex) || sectionIndex < 0 || sectionIndex >= book.sections.length) {
      return false;
    }
    return navigateToTarget(sectionIndex, undefined, 0);
  }

  async function goToCfi(cfi: string): Promise<boolean> {
    if (destroyed || !CFI.isCFI.test(cfi) || !book.resolveCFI) return false;
    try {
      const dest = book.resolveCFI(cfi);
      if (!dest || typeof dest.index !== "number" || dest.index < 0 || dest.index >= book.sections.length) {
        return false;
      }
      return await navigateToTarget(dest.index, dest.anchor);
    } catch {
      return false;
    }
  }

  async function relayout(reason: "resize" | "spread" | "font"): Promise<void> {
    if (destroyed || !currentSpread) return;
    cancelReflowTurnAnimation("cancel");
    disposeCurlPartnerSlot();
    invalidateCaptureCache();
    if (navInFlight) {
      relayoutQueued = true;
      return;
    }
    const anchorBefore = currentSpread.orderedPages[0];
    if (!anchorBefore) return;

    knownSectionPageCounts.clear();
    navInFlight = true;
    const mySeq = ++navSeq;
    try {
      const nextMetrics = computeMetrics();
      const capturedRange =
        anchorBefore.pageIndex > 0 ? captureVisibleTextRange(anchorBefore, currentMetrics) : null;
      const ratio = anchorBefore.pageIndex / Math.max(1, anchorBefore.pageCount - 1);

      const slot = await ensureSlotLoaded(anchorBefore.sectionIndex, nextMetrics);
      if (destroyed || mySeq !== navSeq) return;

      let nextPageIndex = 0;
      if (anchorBefore.pageIndex > 0) {
        const resolvedPage =
          capturedRange && capturedRange.sectionIndex === anchorBefore.sectionIndex
            ? resolvePageForRange(slot, capturedRange.range, nextMetrics)
            : null;
        if (resolvedPage !== null) {
          nextPageIndex = resolvedPage;
        } else {
          nextPageIndex = clamp(
            Math.round(ratio * Math.max(0, slot.pageCount - 1)),
            0,
            Math.max(0, slot.pageCount - 1)
          );
        }
      }

      const spread = await buildSpreadFromAnchor(
        {
          sectionIndex: anchorBefore.sectionIndex,
          pageIndex: nextPageIndex,
          pageCount: slot.pageCount,
        },
        linearIndices,
        { twoPage: nextMetrics.twoPage, rtl: bookRtl || slot.columnsRtl },
        makePageCountResolver(nextMetrics, mySeq)
      );
      await commitSpread(spread, nextMetrics, mySeq);
    } catch (err) {
      if (err instanceof SupersededReflowLoadError) return;
      throw err;
    } finally {
      navInFlight = false;
      if (relayoutQueued && !destroyed) {
        relayoutQueued = false;
        void relayout(reason);
      }
    }
  }

  async function reload(): Promise<void> {
    if (destroyed) return;
    cancelReflowTurnAnimation("cancel");
    disposeCurlPartnerSlot();
    captureEpoch += 1;
    invalidateCaptureCache();
    clearPreloadTimer();
    knownSectionPageCounts.clear();
    preloadedSectionIndex = null;
    const anchor = currentSpread?.orderedPages[0] ?? {
      sectionIndex: linearIndices[0] ?? 0,
      pageIndex: 0,
      pageCount: 1,
    };
    const ratio = anchor.pageIndex / Math.max(1, anchor.pageCount - 1);
    const mySeq = ++navSeq;

    // Invalidate all in-flight slot and mirror loads before unmounting so stale async
    // promises self-dispose and never repopulate `mountedSlots` or `mirrorSlot`.
    slotEpoch += 1;
    pendingSlotPromises.clear();
    unmountMirrorSlot();
    const indicesToReload = Array.from(mountedSlots.keys());
    for (const idx of indicesToReload) {
      unmountSlot(idx);
    }
    await loader.unloadOutside(() => new Set());
    if (destroyed || mySeq !== navSeq) return;

    try {
      const metrics = computeMetrics();
      const slot = await ensureSlotLoaded(anchor.sectionIndex, metrics);
      if (destroyed || mySeq !== navSeq) return;

      const targetPageIndex =
        anchor.pageIndex > 0
          ? clamp(Math.round(ratio * Math.max(0, slot.pageCount - 1)), 0, Math.max(0, slot.pageCount - 1))
          : 0;
      const spread = await buildSpreadFromAnchor(
        {
          sectionIndex: anchor.sectionIndex,
          pageIndex: targetPageIndex,
          pageCount: slot.pageCount,
        },
        linearIndices,
        { twoPage: metrics.twoPage, rtl: bookRtl || slot.columnsRtl },
        makePageCountResolver(metrics, mySeq)
      );
      await commitSpread(spread, metrics, mySeq);
    } catch (err) {
      if (err instanceof SupersededReflowLoadError) return;
      throw err;
    }
  }

  function getState(): ReflowViewState {
    const spread = currentSpread;
    const ordered = spread?.orderedPages ?? [];
    const lastVisible = ordered[ordered.length - 1];
    const progress = computeReflowBookProgress(spread, linearIndices, sectionSizes);
    const chapPages = Math.max(1, lastVisible?.pageCount ?? 1);
    const chapPage = clamp((lastVisible?.pageIndex ?? 0) + 1, 1, chapPages);
    const sectionIndex = lastVisible?.sectionIndex ?? (linearIndices[0] ?? 0);
    const visibleSectionIndices = Array.from(new Set(ordered.map((p) => p.sectionIndex)));

    return {
      isTwoPage: currentMetrics.twoPage,
      isPaired: Boolean(spread?.twoPage && spread.left && spread.right),
      atStart: progress.atStart,
      atEnd: progress.atEnd,
      fraction: progress.fraction,
      chapPage,
      chapPages,
      secCurrent: sectionIndex + 1,
      secTotal: Math.max(1, book.sections.length),
      sectionIndex,
      visibleSectionIndices,
    };
  }

  function getProgressSnapshot(): ReflowProgressSnapshot | null {
    const anchor = currentSpread?.orderedPages[0];
    if (!anchor) return null;

    const sectionIndex = anchor.sectionIndex;
    const sectionProgress =
      anchor.pageCount > 1 ? clamp(anchor.pageIndex / (anchor.pageCount - 1), 0, 1) : 0;
    const sectionCfi = book.sections[sectionIndex]?.cfi;

    let cfi = "";
    try {
      const captured = captureVisibleTextRange(anchor, currentMetrics, true);
      if (sectionCfi && captured) {
        cfi = CFI.joinIndir(sectionCfi, CFI.fromRange(captured.range));
      } else if (sectionCfi) {
        // Image-only sections (such as covers) still need an internal `/4` step so
        // foliate-js `resolveCFI` never receives an empty local part list.
        cfi = CFI.joinIndir(sectionCfi, "/4");
      }
    } catch {
      cfi = sectionCfi ? CFI.joinIndir(sectionCfi, "/4") : "";
    }

    return {
      cfi,
      sectionIndex,
      sectionProgress,
    };
  }

  async function goToSearchMatch(
    sectionIndex: number,
    query: string,
    matchIndexInSection: number
  ): Promise<boolean> {
    if (destroyed || sectionIndex < 0 || sectionIndex >= book.sections.length) {
      return false;
    }
    activeSearchQuery = query;
    activeSearchTarget = { sectionIndex, matchIndexInSection };
    const navigated = await navigateToTarget(
      sectionIndex,
      (doc) => {
        const { nodes, blockBreaks } = collectSearchableTextEntries(doc);
        if (nodes.length === 0) return null;
        const { matches } = findTextMatchesInRuns(
          nodes.map((n) => n.data),
          query,
          MAX_SEARCH_MATCHES,
          blockBreaks
        );
        const match = matches[matchIndexInSection];
        if (!match) return null;
        const startNode = nodes[match.startRun];
        const endNode = nodes[match.endRun];
        if (!startNode || !endNode) return null;
        const range = doc.createRange();
        range.setStart(startNode, Math.min(match.startOffset, startNode.length));
        range.setEnd(endNode, Math.min(match.endOffset, endNode.length));
        return range;
      },
      0
    );
    if (!navigated) {
      return false;
    }
    syncMountedSlotHighlights();
    return true;
  }

  function setSearchHighlights(
    query: string,
    target: { sectionIndex: number; matchIndexInSection: number } | null
  ): void {
    if (destroyed) return;
    activeSearchQuery = query;
    activeSearchTarget = target;
    syncMountedSlotHighlights();
    invalidateCaptureCache();
    if (currentSpread && !navInFlight) {
      scheduleCapturePrewarm(currentSpread, navSeq);
    }
  }

  function clearSearchHighlights(): void {
    activeSearchQuery = "";
    activeSearchTarget = null;
    for (const slot of mountedSlots.values()) {
      clearDocumentSearchHighlights(slot.doc);
    }
    if (mirrorSlot) {
      clearDocumentSearchHighlights(mirrorSlot.doc);
    }
    if (curlPartnerHolder.slot) {
      clearDocumentSearchHighlights(curlPartnerHolder.slot.doc);
    }
    if (curlLeafHolder.slot) {
      clearDocumentSearchHighlights(curlLeafHolder.slot.doc);
    }
    invalidateCaptureCache();
    if (currentSpread && !navInFlight) {
      scheduleCapturePrewarm(currentSpread, navSeq);
    }
  }

  function setTheme(theme: ReflowTheme): void {
    if (destroyed) return;
    const fontScale = getFontScale();
    const typography = getTypography();
    const styleKey = buildSlotStyleKey(currentMetrics, fontScale, theme, typography);
    for (const slot of mountedSlots.values()) {
      applySlotThemeAndTypography(slot, fontScale, theme, typography);
      slot.lastStyleKey = styleKey;
      slot.slotEl.style.backgroundColor = getSlotSurfaceBg(slot, theme);
    }
    if (mirrorSlot) {
      applySlotThemeAndTypography(mirrorSlot, fontScale, theme, typography);
      mirrorSlot.lastStyleKey = styleKey;
      mirrorSlot.slotEl.style.backgroundColor = getSlotSurfaceBg(mirrorSlot, theme);
    }
    if (curlPartnerHolder.slot) {
      applySlotThemeAndTypography(curlPartnerHolder.slot, fontScale, theme, typography);
      curlPartnerHolder.slot.lastStyleKey = styleKey;
      curlPartnerHolder.slot.slotEl.style.backgroundColor = getSlotSurfaceBg(
        curlPartnerHolder.slot,
        theme
      );
    }
    if (curlLeafHolder.slot) {
      applySlotThemeAndTypography(curlLeafHolder.slot, fontScale, theme, typography);
      curlLeafHolder.slot.lastStyleKey = styleKey;
      curlLeafHolder.slot.slotEl.style.backgroundColor = getSlotSurfaceBg(
        curlLeafHolder.slot,
        theme
      );
    }
    sheetEl.style.backgroundColor = resolveSheetBgForSpread(currentSpread, theme);
    syncMountedSlotHighlights();
    invalidateCaptureCache();
    if (currentSpread && !navInFlight) {
      scheduleCapturePrewarm(currentSpread, navSeq);
    }
  }

  function getSectionIndexForDocument(doc: Document | null): number | null {
    if (!doc) return null;
    if (mirrorSlot?.doc === doc) {
      return mirrorSlot.sectionIndex;
    }
    if (curlPartnerHolder.slot?.doc === doc) {
      return curlPartnerHolder.slot.sectionIndex;
    }
    if (curlLeafHolder.slot?.doc === doc) {
      return curlLeafHolder.slot.sectionIndex;
    }
    for (const slot of mountedSlots.values()) {
      if (slot.doc === doc) {
        return slot.sectionIndex;
      }
    }
    return null;
  }

  function handleTurnQueuePressure(event: PageTurnQueuePressureEvent): void {
    if (event.reversed || event.kind === "repeat" || event.pendingCount >= 2) {
      pendingReflowTurnCut = true;
    }
    reflowTurnAnimator.handleQueuePressure(event);
  }

  function syncPageTurnAnimationMode(mode: PageTurnAnimation): void {
    if (mode === "none") {
      cancelReflowTurnAnimation("cancel");
    }
    if (mode !== "curl" || prefersReducedMotion()) {
      reflowGlSnapshotFallbackNeeded = false;
      reflowCurlGlOverlay?.dispose();
      reflowCurlGlOverlay = null;
      disposeCurlPartnerSlot();
      teardownOsCapture();
    } else if (currentSpread && !navInFlight && !destroyed) {
      scheduleCurlPartnerPrewarm(currentSpread, navSeq);
      scheduleCapturePrewarm(currentSpread, navSeq);
    }
  }

  function destroy(): void {
    destroyed = true;
    navSeq += 1;
    slotEpoch += 1;
    mirrorLoadSeq += 1;
    pendingMirrorLoad = null;
    cancelReflowTurnAnimation("cancel");
    teardownOsCapture();
    reflowCurlGlOverlay?.dispose();
    reflowCurlGlOverlay = null;
    sheetEl.classList.remove("is-solo-book-page");
    sheetEl.style.removeProperty("--reflow-solo-width");
    sheetEl.style.visibility = "";
    disposeCurlPartnerSlot();
    clearPreloadTimer();
    preloadedSectionIndex = null;
    activeSearchQuery = "";
    activeSearchTarget = null;
    unmountMirrorSlot();
    for (const idx of Array.from(mountedSlots.keys())) {
      unmountSlot(idx);
    }
    mountedSlots.clear();
    pendingSlotPromises.clear();
    knownSectionPageCounts.clear();
    currentSpread = null;
  }

  return {
    openInitial,
    step,
    startInteractiveDrag,
    handleTurnQueuePressure,
    cancelTurnAnimation: () => cancelReflowTurnAnimation("cancel"),
    syncPageTurnAnimationMode,
    goToStart,
    goToEnd,
    goToPageInChapter,
    goToSectionIndex,
    goToHref,
    goToCfi,
    goToSearchMatch,
    setSearchHighlights,
    clearSearchHighlights,
    relayout,
    reload,
    setTheme,
    getState,
    getSectionIndexForDocument,
    getProgressSnapshot,
    destroy,
  };
}
