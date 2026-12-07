// Shared anchored GPU zoom camera used by CBZ and fixed-layout EPUB so zooming
// matches PDF's smooth log-scale chase, cursor anchoring, and deferred layout settle.

export const ZOOM_CHASE_RATE = 48;
export const ZOOM_WILL_CHANGE_IDLE_MS = 350;
export const CTRL_WHEEL_MICRO_STEP_PX = 24;
export const FIT_OVERFLOW_TOLERANCE_PX = 2;
export const OVERLAY_SCROLLBAR_HIT_PX = 20;

export interface ZoomBounds {
  width: number;
  height: number;
}

export interface ZoomAnchorClient {
  x: number;
  y: number;
}

export interface ViewportFitAxes {
  fitsEntirely: boolean;
  hasHScroll: boolean;
  hasVScroll: boolean;
  clientW: number;
  clientH: number;
}

export interface ViewportScrollSnapshot {
  clientW: number;
  clientH: number;
  scrollLeft: number;
  scrollTop: number;
  hasHScroll: boolean;
  hasVScroll: boolean;
}

export interface ViewportScrollTracker {
  syncFromViewport: (axes?: ViewportFitAxes) => void;
  handleScrollEvent: () => void;
  applyAxesImmediate: (axes: ViewportFitAxes) => void;
  applyAxesForResize: (
    axes: ViewportFitAxes,
    stageW: number,
    stageH: number,
    viewportPadding: number
  ) => void;
  reset: () => void;
}

export interface TargetZoomLayout {
  targetScreenX: number;
  targetScreenY: number;
  targetClientW: number;
  targetClientH: number;
  targetScrollLeft: number;
  targetScrollTop: number;
  targetFitsEntirely: boolean;
  targetHasHScroll: boolean;
  targetHasVScroll: boolean;
}

export interface ZoomCameraOptions {
  getViewportEl: () => HTMLElement | null;
  getStageEl: () => HTMLElement | null;
  isActive: () => boolean;
  viewportPadding: number;
  isExternalRender?: () => boolean;
  onFrame?: (metrics: ZoomCameraVisualMetrics) => void;
  onSettle: (settled: TargetZoomLayout) => void;
  onFallbackImmediate: () => void;
}

export interface ZoomCameraVisualMetrics {
  vpLeft: number;
  vpTop: number;
  stageX: number;
  stageY: number;
  stageW: number;
  stageH: number;
}

export interface ZoomCameraController {
  isActive: () => boolean;
  getVisualMetrics: () => ZoomCameraVisualMetrics | null;
  startOrRetarget: (
    targetW: number,
    targetH: number,
    isFit: boolean,
    anchorClient?: ZoomAnchorClient | null
  ) => void;
  applyDirectPinch: (
    targetW: number,
    targetH: number,
    anchorClient: ZoomAnchorClient,
    fixedAnchorRel: { relX: number; relY: number }
  ) => void;
  settle: () => void;
  cancel: (clearWillChange?: boolean) => void;
}

interface ActiveZoomCameraState {
  viewportEl: HTMLElement;
  stageEl: HTMLElement;
  vpLeft: number;
  vpTop: number;
  vpOuterW: number;
  vpOuterH: number;
  frozenClientW: number;
  frozenClientH: number;
  baseW: number;
  baseH: number;
  baseScreenX: number;
  baseScreenY: number;
  currW: number;
  currH: number;
  currScreenX: number;
  currScreenY: number;
  segStartW: number;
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
  targetHasHScroll: boolean;
  targetHasVScroll: boolean;
  startedAt: number;
  lastFrameTs: number;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

let cachedScrollbarThickness: number | null = null;

/** Measures and caches the host platform's classic scrollbar width (`0` for overlay scrollbars). */
export function getScrollbarThickness(): number {
  if (cachedScrollbarThickness !== null) {
    return cachedScrollbarThickness;
  }
  if (typeof document === "undefined" || !document.body) return 0;
  const probe = document.createElement("div");
  probe.style.position = "fixed";
  probe.style.top = "-9999px";
  probe.style.left = "-9999px";
  probe.style.width = "100px";
  probe.style.height = "100px";
  probe.style.overflow = "scroll";
  probe.style.visibility = "hidden";
  probe.style.pointerEvents = "none";
  document.body.appendChild(probe);
  const thickness = Math.max(0, probe.offsetWidth - probe.clientWidth);
  probe.remove();
  cachedScrollbarThickness = thickness;
  return thickness;
}

/**
 * Determines whether a page of size `(targetW, targetH)` fits completely inside the
 * outer viewport `(vpOuterW, vpOuterH)` without needing scrollbars on either axis.
 * Outer canvas padding is omitted when an axis fits so nearly-fitting pages never spawn scrollbars.
 */
export function computeViewportFitAxes(
  vpOuterW: number,
  vpOuterH: number,
  targetW: number,
  targetH: number,
  scrollbarThickness: number,
  isFit: boolean
): ViewportFitAxes {
  const safeOuterW = Math.max(1, vpOuterW);
  const safeOuterH = Math.max(1, vpOuterH);
  const sb = Math.max(0, scrollbarThickness);

  const fitsEntirely =
    isFit ||
    (targetW <= safeOuterW + FIT_OVERFLOW_TOLERANCE_PX &&
      targetH <= safeOuterH + FIT_OVERFLOW_TOLERANCE_PX);

  let hasVScroll = false;
  let hasHScroll = false;

  if (!fitsEntirely) {
    hasVScroll = targetH > safeOuterH + FIT_OVERFLOW_TOLERANCE_PX;
    hasHScroll = targetW > safeOuterW + FIT_OVERFLOW_TOLERANCE_PX;
    if (sb > 0) {
      if (hasVScroll && targetW > safeOuterW - sb + FIT_OVERFLOW_TOLERANCE_PX) {
        hasHScroll = true;
      }
      if (hasHScroll && targetH > safeOuterH - sb + FIT_OVERFLOW_TOLERANCE_PX) {
        hasVScroll = true;
      }
    }
  }

  const clientW = Math.max(1, safeOuterW - (hasVScroll ? sb : 0));
  const clientH = Math.max(1, safeOuterH - (hasHScroll ? sb : 0));

  return {
    fitsEntirely,
    hasHScroll,
    hasVScroll,
    clientW,
    clientH,
  };
}

/**
 * Computes final viewport scrollbars, scroll offsets, and visual stage coordinates for a
 * target zoom size while keeping the normalized `(relX, relY)` anchor point under `(anchorVpX, anchorVpY)`.
 */
export function computeTargetZoomLayout(
  vpOuterW: number,
  vpOuterH: number,
  viewportPadding: number,
  scrollbarThickness: number,
  targetW: number,
  targetH: number,
  relX: number,
  relY: number,
  anchorVpX: number,
  anchorVpY: number,
  isFit: boolean
): TargetZoomLayout {
  const pad = viewportPadding / 2;
  const axes = computeViewportFitAxes(
    vpOuterW,
    vpOuterH,
    targetW,
    targetH,
    scrollbarThickness,
    isFit
  );
  const wrapW = targetW + viewportPadding;
  const wrapH = targetH + viewportPadding;

  let targetScrollLeft = 0;
  let targetScreenX: number;
  if (axes.fitsEntirely || !axes.hasHScroll) {
    targetScreenX = (axes.clientW - targetW) / 2;
  } else {
    const maxScrollLeft = Math.max(0, wrapW - axes.clientW);
    targetScrollLeft = clamp(pad + relX * targetW - anchorVpX, 0, maxScrollLeft);
    targetScreenX = pad - targetScrollLeft;
  }

  let targetScrollTop = 0;
  let targetScreenY: number;
  if (axes.fitsEntirely || !axes.hasVScroll) {
    targetScreenY = (axes.clientH - targetH) / 2;
  } else {
    const maxScrollTop = Math.max(0, wrapH - axes.clientH);
    targetScrollTop = clamp(pad + relY * targetH - anchorVpY, 0, maxScrollTop);
    targetScreenY = pad - targetScrollTop;
  }

  return {
    targetScreenX,
    targetScreenY,
    targetClientW: axes.clientW,
    targetClientH: axes.clientH,
    targetScrollLeft,
    targetScrollTop,
    targetFitsEntirely: axes.fitsEntirely,
    targetHasHScroll: axes.hasHScroll,
    targetHasVScroll: axes.hasVScroll,
  };
}

/**
 * Freezes existing viewport scrollbars during a GPU transform animation so temporary visual
 * overflow cannot spawn or hide scrollbars mid-flight (shifting `margin: auto` centering).
 */
export function computeFrozenViewportOverflow(
  offsetW: number,
  clientW: number,
  clientLeft: number,
  scrollW: number,
  offsetH: number,
  clientH: number,
  clientTop: number,
  scrollH: number,
  scrollbarThickness: number
): { overflowX: "hidden" | "scroll"; overflowY: "hidden" | "scroll" } {
  const hadVScroll =
    offsetW - clientLeft * 2 - clientW > 0 || (scrollbarThickness === 0 && scrollH > clientH + 1);
  const hadHScroll =
    offsetH - clientTop * 2 - clientH > 0 || (scrollbarThickness === 0 && scrollW > clientW + 1);
  return {
    overflowX: hadHScroll ? "scroll" : "hidden",
    overflowY: hadVScroll ? "scroll" : "hidden",
  };
}

function restoreViewportOverflow(vp: HTMLElement | null): void {
  if (!vp) return;
  vp.style.overflowX = "";
  vp.style.overflowY = "";
}

/**
 * Returns the viewport bounds used as the 100% zoom reference: live bounds while Fit is on,
 * or the locked bounds captured when Fit was turned off so resizing never changes zoom size.
 */
export function resolveZoomReferenceBounds<T extends ZoomBounds>(
  fitPage: boolean,
  liveBounds: T,
  lockedBounds: T | null
): T {
  return !fitPage && lockedBounds ? lockedBounds : liveBounds;
}

/**
 * Computes scroll offsets after a window resize so the point currently at the viewport center
 * stays centered even as scrollbars appear or disappear (and 8px per side / 16px total canvas wrap padding toggles).
 */
export function computeResizeScrollTarget(
  prev: ViewportScrollSnapshot,
  nextAxes: Pick<ViewportFitAxes, "fitsEntirely" | "hasHScroll" | "hasVScroll" | "clientW" | "clientH">,
  stageW: number,
  stageH: number,
  viewportPadding: number
): { scrollLeft: number; scrollTop: number } {
  const pad = viewportPadding / 2;

  let scrollLeft = 0;
  if (!nextAxes.fitsEntirely && nextAxes.hasHScroll) {
    const centerStageX = prev.hasHScroll ? prev.scrollLeft - pad + prev.clientW / 2 : stageW / 2;
    const maxScrollLeft = Math.max(0, stageW + viewportPadding - nextAxes.clientW);
    scrollLeft = clamp(pad + centerStageX - nextAxes.clientW / 2, 0, maxScrollLeft);
  }

  let scrollTop = 0;
  if (!nextAxes.fitsEntirely && nextAxes.hasVScroll) {
    const centerStageY = prev.hasVScroll ? prev.scrollTop - pad + prev.clientH / 2 : stageH / 2;
    const maxScrollTop = Math.max(0, stageH + viewportPadding - nextAxes.clientH);
    scrollTop = clamp(pad + centerStageY - nextAxes.clientH / 2, 0, maxScrollTop);
  }

  return { scrollLeft, scrollTop };
}

function readAxesFlagsFromViewport(vp: HTMLElement): { hasHScroll: boolean; hasVScroll: boolean } {
  const fitLock = vp.classList.contains("is-fit-lock");
  return {
    hasHScroll: !fitLock && !vp.classList.contains("is-fit-x"),
    hasVScroll: !fitLock && !vp.classList.contains("is-fit-y"),
  };
}

function applyViewportAxisClasses(vp: HTMLElement, axes: ViewportFitAxes): void {
  vp.classList.toggle("is-fit-lock", axes.fitsEntirely);
  vp.classList.toggle("is-fit-x", !axes.hasHScroll);
  vp.classList.toggle("is-fit-y", !axes.hasVScroll);
}

export interface ScrollbarHitTestParams {
  clientX: number;
  clientY: number;
  rectLeft: number;
  rectTop: number;
  rectRight: number;
  rectBottom: number;
  clientW: number;
  clientH: number;
  scrollW: number;
  scrollH: number;
  scrollbarThickness: number;
  allowHScroll: boolean;
  allowVScroll: boolean;
}

/**
 * Reports whether a pointer coordinate lies in either a classic scrollbar gutter or the
 * edge hit-strip of a floating overlay scrollbar so scrollbar drags never start pan-dragging.
 */
export function isPointInScrollbarTrack(params: ScrollbarHitTestParams): boolean {
  const {
    clientX,
    clientY,
    rectLeft,
    rectTop,
    rectRight,
    rectBottom,
    clientW,
    clientH,
    scrollW,
    scrollH,
    scrollbarThickness,
    allowHScroll,
    allowVScroll,
  } = params;

  const vGutter = rectRight - (rectLeft + clientW);
  const hGutter = rectBottom - (rectTop + clientH);
  // Ignore < 2px fractional-DPI rounding differences between `clientWidth` and `getBoundingClientRect()`.
  const hasClassicVBar = vGutter >= 2;
  const hasClassicHBar = hGutter >= 2;
  if (scrollbarThickness > 0 || hasClassicVBar || hasClassicHBar) {
    if (
      (hasClassicVBar && clientX >= rectLeft + clientW) ||
      (hasClassicHBar && clientY >= rectTop + clientH)
    ) {
      return true;
    }
    if (scrollbarThickness > 0) {
      return false;
    }
  }

  if (allowVScroll && scrollH > clientH + 1 && clientX >= rectRight - OVERLAY_SCROLLBAR_HIT_PX) {
    return true;
  }
  if (allowHScroll && scrollW > clientW + 1 && clientY >= rectBottom - OVERLAY_SCROLLBAR_HIT_PX) {
    return true;
  }
  return false;
}

/**
 * Checks whether a click inside `viewportEl` targets its native classic or overlay scrollbar.
 */
export function isViewportScrollbarClick(
  viewportEl: HTMLElement | null,
  clientX: number,
  clientY: number
): boolean {
  if (!viewportEl) return false;
  const rect = viewportEl.getBoundingClientRect();
  const axes = readAxesFlagsFromViewport(viewportEl);
  return isPointInScrollbarTrack({
    clientX,
    clientY,
    rectLeft: rect.left,
    rectTop: rect.top,
    rectRight: rect.right,
    rectBottom: rect.bottom,
    clientW: viewportEl.clientWidth,
    clientH: viewportEl.clientHeight,
    scrollW: viewportEl.scrollWidth,
    scrollH: viewportEl.scrollHeight,
    scrollbarThickness: getScrollbarThickness(),
    allowHScroll: axes.hasHScroll,
    allowVScroll: axes.hasVScroll,
  });
}

/**
 * Tracks a scrollable reader viewport across window resizes so toggling scrollbars (and outer
 * wrap padding) keeps the visible page center steady instead of jumping by 8px per side (16px total) or accumulating drift.
 */
export function createViewportScrollTracker(
  getViewportEl: () => HTMLElement | null
): ViewportScrollTracker {
  let snapshot: ViewportScrollSnapshot | null = null;
  let lastDomScrollLeft: number | null = null;
  let lastDomScrollTop: number | null = null;

  function reconcileScrollFromDom(vp: HTMLElement): void {
    if (!snapshot) return;
    if (lastDomScrollLeft === null || vp.scrollLeft !== lastDomScrollLeft) {
      snapshot.scrollLeft = vp.scrollLeft;
      lastDomScrollLeft = vp.scrollLeft;
    }
    if (lastDomScrollTop === null || vp.scrollTop !== lastDomScrollTop) {
      snapshot.scrollTop = vp.scrollTop;
      lastDomScrollTop = vp.scrollTop;
    }
  }

  function readCurrentFromViewport(vp: HTMLElement, axes?: ViewportFitAxes): ViewportScrollSnapshot {
    const flags = axes
      ? { hasHScroll: axes.hasHScroll, hasVScroll: axes.hasVScroll }
      : readAxesFlagsFromViewport(vp);
    return {
      clientW: Math.max(1, vp.clientWidth || vp.offsetWidth || axes?.clientW || 1),
      clientH: Math.max(1, vp.clientHeight || vp.offsetHeight || axes?.clientH || 1),
      scrollLeft: vp.scrollLeft,
      scrollTop: vp.scrollTop,
      hasHScroll: flags.hasHScroll,
      hasVScroll: flags.hasVScroll,
    };
  }

  function syncFromViewport(axes?: ViewportFitAxes): void {
    const vp = getViewportEl();
    if (!vp) {
      snapshot = null;
      lastDomScrollLeft = null;
      lastDomScrollTop = null;
      return;
    }
    snapshot = readCurrentFromViewport(vp, axes);
    lastDomScrollLeft = vp.scrollLeft;
    lastDomScrollTop = vp.scrollTop;
  }

  function handleScrollEvent(): void {
    const vp = getViewportEl();
    if (!vp) return;
    if (!snapshot) {
      syncFromViewport();
      return;
    }
    reconcileScrollFromDom(vp);
  }

  function applyAxesImmediate(axes: ViewportFitAxes): void {
    const vp = getViewportEl();
    if (!vp) return;
    applyViewportAxisClasses(vp, axes);
    if (!axes.hasHScroll) {
      vp.scrollLeft = 0;
    }
    if (!axes.hasVScroll) {
      vp.scrollTop = 0;
    }
    syncFromViewport(axes);
  }

  function applyAxesForResize(
    axes: ViewportFitAxes,
    stageW: number,
    stageH: number,
    viewportPadding: number
  ): void {
    const vp = getViewportEl();
    if (!vp) return;

    reconcileScrollFromDom(vp);
    const prev = snapshot ?? readCurrentFromViewport(vp);

    applyViewportAxisClasses(vp, axes);

    // Measure post-toggle client size so newly added/removed scrollbars are reflected immediately.
    const actualClientW = Math.max(1, vp.clientWidth || axes.clientW);
    const actualClientH = Math.max(1, vp.clientHeight || axes.clientH);
    const target = computeResizeScrollTarget(
      prev,
      {
        fitsEntirely: axes.fitsEntirely,
        hasHScroll: axes.hasHScroll,
        hasVScroll: axes.hasVScroll,
        clientW: actualClientW,
        clientH: actualClientH,
      },
      stageW,
      stageH,
      viewportPadding
    );

    const maxLeft = Math.max(0, vp.scrollWidth - vp.clientWidth);
    const maxTop = Math.max(0, vp.scrollHeight - vp.clientHeight);
    const nextLeft = !axes.fitsEntirely && axes.hasHScroll ? clamp(target.scrollLeft, 0, maxLeft) : 0;
    const nextTop = !axes.fitsEntirely && axes.hasVScroll ? clamp(target.scrollTop, 0, maxTop) : 0;

    vp.scrollLeft = nextLeft;
    vp.scrollTop = nextTop;

    // Keep exact float targets so repeated resize ticks never accumulate integer DOM rounding drift.
    snapshot = {
      clientW: actualClientW,
      clientH: actualClientH,
      scrollLeft: nextLeft,
      scrollTop: nextTop,
      hasHScroll: !axes.fitsEntirely && axes.hasHScroll,
      hasVScroll: !axes.fitsEntirely && axes.hasVScroll,
    };
    lastDomScrollLeft = vp.scrollLeft;
    lastDomScrollTop = vp.scrollTop;
  }

  function reset(): void {
    snapshot = null;
    lastDomScrollLeft = null;
    lastDomScrollTop = null;
  }

  return {
    syncFromViewport,
    handleScrollEvent,
    applyAxesImmediate,
    applyAxesForResize,
    reset,
  };
}

/** Creates an anchored log-scale GPU zoom camera controller for a scrollable reader stage. */
export function createZoomCamera(options: ZoomCameraOptions): ZoomCameraController {
  let activeCam: ActiveZoomCameraState | null = null;
  let zoomAnimRafId: number | null = null;
  let willChangeIdleTimer: number | null = null;

  function scheduleWillChangeCooldown(): void {
    if (willChangeIdleTimer !== null) {
      window.clearTimeout(willChangeIdleTimer);
      willChangeIdleTimer = null;
    }
    if (options.isExternalRender?.()) return;
    const stageEl = options.getStageEl();
    if (!stageEl) return;
    willChangeIdleTimer = window.setTimeout(() => {
      willChangeIdleTimer = null;
      const currentStage = options.getStageEl();
      if (activeCam === null && currentStage) {
        currentStage.style.willChange = "";
      }
    }, ZOOM_WILL_CHANGE_IDLE_MS);
  }

  function cancel(clearWillChange = true): void {
    if (zoomAnimRafId !== null) {
      cancelAnimationFrame(zoomAnimRafId);
      zoomAnimRafId = null;
    }
    const prevViewport = activeCam?.viewportEl ?? options.getViewportEl();
    const prevStage = activeCam?.stageEl ?? options.getStageEl();
    activeCam = null;
    restoreViewportOverflow(prevViewport);
    if (clearWillChange && willChangeIdleTimer !== null) {
      window.clearTimeout(willChangeIdleTimer);
      willChangeIdleTimer = null;
    }
    if (prevStage) {
      prevStage.style.transform = "";
      if (clearWillChange) {
        prevStage.style.willChange = "";
      }
    }
  }

  function settle(): void {
    const settled = activeCam;
    if (!settled) return;

    if (zoomAnimRafId !== null) {
      cancelAnimationFrame(zoomAnimRafId);
      zoomAnimRafId = null;
    }
    activeCam = null;

    restoreViewportOverflow(settled.viewportEl);
    settled.stageEl.style.transform = "";

    options.onSettle({
      targetScreenX: settled.targetScreenX,
      targetScreenY: settled.targetScreenY,
      targetClientW: settled.targetClientW,
      targetClientH: settled.targetClientH,
      targetScrollLeft: settled.targetScrollLeft,
      targetScrollTop: settled.targetScrollTop,
      targetFitsEntirely: settled.targetFitsEntirely,
      targetHasHScroll: settled.targetHasHScroll,
      targetHasVScroll: settled.targetHasVScroll,
    });
    scheduleWillChangeCooldown();
  }

  function stepZoomCameraLoop(now: number): void {
    zoomAnimRafId = null;
    const cam = activeCam;
    const viewportEl = options.getViewportEl();
    const stageEl = options.getStageEl();
    if (!cam || !viewportEl || !stageEl || stageEl !== cam.stageEl || !options.isActive()) {
      cancel(false);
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
    const logCurr = Math.log(Math.max(1, cam.currW));
    const logTarget = Math.log(Math.max(1, cam.targetW));
    const nextW = Math.exp(logCurr + (logTarget - logCurr) * blend);
    const nextH = nextW * (cam.targetH / cam.targetW);

    const spanW = cam.targetW - cam.segStartW;
    let nextScreenX: number;
    let nextScreenY: number;
    if (Math.abs(spanW) > 0.01) {
      const u = clamp((nextW - cam.segStartW) / spanW, 0, 1);
      nextScreenX = cam.segStartScreenX + (cam.targetScreenX - cam.segStartScreenX) * u;
      nextScreenY = cam.segStartScreenY + (cam.targetScreenY - cam.segStartScreenY) * u;
    } else {
      nextScreenX = cam.currScreenX + (cam.targetScreenX - cam.currScreenX) * blend;
      nextScreenY = cam.currScreenY + (cam.targetScreenY - cam.currScreenY) * blend;
    }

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
      settle();
      return;
    }

    if (options.isExternalRender?.()) {
      options.onFrame?.({
        vpLeft: cam.vpLeft,
        vpTop: cam.vpTop,
        stageX: nextScreenX,
        stageY: nextScreenY,
        stageW: nextW,
        stageH: nextH,
      });
    } else {
      const tx = nextScreenX - cam.baseScreenX;
      const ty = nextScreenY - cam.baseScreenY;
      const sx = nextW / cam.baseW;
      const sy = nextH / cam.baseH;
      cam.stageEl.style.transform = `translate3d(${tx.toFixed(2)}px, ${ty.toFixed(2)}px, 0) scale(${sx.toFixed(6)}, ${sy.toFixed(6)})`;
    }

    zoomAnimRafId = requestAnimationFrame(stepZoomCameraLoop);
  }

  function ensureCameraState(
    targetW: number,
    targetH: number,
    isFit: boolean
  ): ActiveZoomCameraState | null {
    const viewportEl = options.getViewportEl();
    const stageEl = options.getStageEl();
    if (!viewportEl || !stageEl || !options.isActive() || targetW <= 0 || targetH <= 0) {
      return null;
    }

    if (activeCam && activeCam.stageEl !== stageEl) {
      cancel(true);
    }

    if (willChangeIdleTimer !== null) {
      window.clearTimeout(willChangeIdleTimer);
      willChangeIdleTimer = null;
    }

    const now = performance.now();
    let cam = activeCam;

    if (!cam) {
      const baseW = stageEl.offsetWidth;
      const baseH = stageEl.offsetHeight;
      if (baseW <= 0 || baseH <= 0) {
        return null;
      }

      const vpRect = viewportEl.getBoundingClientRect();
      const stageRect = stageEl.getBoundingClientRect();
      const vpLeft = vpRect.left + viewportEl.clientLeft;
      const vpTop = vpRect.top + viewportEl.clientTop;
      const vpOuterW = Math.max(1, viewportEl.offsetWidth || viewportEl.clientWidth);
      const vpOuterH = Math.max(1, viewportEl.offsetHeight || viewportEl.clientHeight);
      const frozenClientW = Math.max(1, viewportEl.clientWidth || vpOuterW);
      const frozenClientH = Math.max(1, viewportEl.clientHeight || vpOuterH);
      const baseScreenX = stageRect.left - vpLeft;
      const baseScreenY = stageRect.top - vpTop;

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
        viewportEl,
        stageEl,
        vpLeft,
        vpTop,
        vpOuterW,
        vpOuterH,
        frozenClientW,
        frozenClientH,
        baseW,
        baseH,
        baseScreenX,
        baseScreenY,
        currW: baseW,
        currH: baseH,
        currScreenX: baseScreenX,
        currScreenY: baseScreenY,
        segStartW: baseW,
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
        targetFitsEntirely: isFit,
        targetHasHScroll: false,
        targetHasVScroll: false,
        startedAt: now,
        lastFrameTs: 0,
      };
      activeCam = cam;
      if (!options.isExternalRender?.() && stageEl.style.willChange !== "transform") {
        stageEl.style.willChange = "transform";
      }
    } else {
      cam.segStartW = cam.currW;
      cam.segStartScreenX = cam.currScreenX;
      cam.segStartScreenY = cam.currScreenY;
      cam.targetW = targetW;
      cam.targetH = targetH;
    }
    return cam;
  }

  function getVisualMetrics(): ZoomCameraVisualMetrics | null {
    if (activeCam) {
      return {
        vpLeft: activeCam.vpLeft,
        vpTop: activeCam.vpTop,
        stageX: activeCam.currScreenX,
        stageY: activeCam.currScreenY,
        stageW: activeCam.currW,
        stageH: activeCam.currH,
      };
    }
    const viewportEl = options.getViewportEl();
    const stageEl = options.getStageEl();
    if (!viewportEl || !stageEl || !options.isActive()) {
      return null;
    }
    const vpRect = viewportEl.getBoundingClientRect();
    const stageRect = stageEl.getBoundingClientRect();
    const vpLeft = vpRect.left + viewportEl.clientLeft;
    const vpTop = vpRect.top + viewportEl.clientTop;
    return {
      vpLeft,
      vpTop,
      stageX: stageRect.left - vpLeft,
      stageY: stageRect.top - vpTop,
      stageW: stageRect.width || stageEl.offsetWidth,
      stageH: stageRect.height || stageEl.offsetHeight,
    };
  }

  function startOrRetarget(
    targetW: number,
    targetH: number,
    isFit: boolean,
    anchorClient?: ZoomAnchorClient | null
  ): void {
    const cam = ensureCameraState(targetW, targetH, isFit);
    if (!cam) {
      cancel(true);
      options.onFallbackImmediate();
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
      options.viewportPadding,
      getScrollbarThickness(),
      targetW,
      targetH,
      relX,
      relY,
      anchorVpX,
      anchorVpY,
      isFit
    );

    cam.targetScreenX = layout.targetScreenX;
    cam.targetScreenY = layout.targetScreenY;
    cam.targetClientW = layout.targetClientW;
    cam.targetClientH = layout.targetClientH;
    cam.targetScrollLeft = layout.targetScrollLeft;
    cam.targetScrollTop = layout.targetScrollTop;
    cam.targetFitsEntirely = layout.targetFitsEntirely;
    cam.targetHasHScroll = layout.targetHasHScroll;
    cam.targetHasVScroll = layout.targetHasVScroll;

    if (
      Math.abs(cam.targetW - cam.currW) <= 0.35 &&
      Math.abs(cam.targetH - cam.currH) <= 0.35 &&
      Math.abs(cam.targetScreenX - cam.currScreenX) <= 0.35 &&
      Math.abs(cam.targetScreenY - cam.currScreenY) <= 0.35
    ) {
      settle();
      return;
    }

    if (zoomAnimRafId === null) {
      zoomAnimRafId = requestAnimationFrame(stepZoomCameraLoop);
    }
  }

  function applyDirectPinch(
    targetW: number,
    targetH: number,
    anchorClient: ZoomAnchorClient,
    fixedAnchorRel: { relX: number; relY: number }
  ): void {
    if (zoomAnimRafId !== null) {
      cancelAnimationFrame(zoomAnimRafId);
      zoomAnimRafId = null;
    }
    const cam = ensureCameraState(targetW, targetH, false);
    if (!cam) {
      cancel(true);
      options.onFallbackImmediate();
      return;
    }

    const anchorVpX = clamp(anchorClient.x - cam.vpLeft, 0, cam.frozenClientW);
    const anchorVpY = clamp(anchorClient.y - cam.vpTop, 0, cam.frozenClientH);

    const layout = computeTargetZoomLayout(
      cam.vpOuterW,
      cam.vpOuterH,
      options.viewportPadding,
      getScrollbarThickness(),
      targetW,
      targetH,
      fixedAnchorRel.relX,
      fixedAnchorRel.relY,
      anchorVpX,
      anchorVpY,
      false
    );

    cam.currW = targetW;
    cam.currH = targetH;
    cam.currScreenX = layout.targetScreenX;
    cam.currScreenY = layout.targetScreenY;
    cam.targetScreenX = layout.targetScreenX;
    cam.targetScreenY = layout.targetScreenY;
    cam.targetClientW = layout.targetClientW;
    cam.targetClientH = layout.targetClientH;
    cam.targetScrollLeft = layout.targetScrollLeft;
    cam.targetScrollTop = layout.targetScrollTop;
    cam.targetFitsEntirely = layout.targetFitsEntirely;
    cam.targetHasHScroll = layout.targetHasHScroll;
    cam.targetHasVScroll = layout.targetHasVScroll;

    if (options.isExternalRender?.()) {
      options.onFrame?.({
        vpLeft: cam.vpLeft,
        vpTop: cam.vpTop,
        stageX: cam.currScreenX,
        stageY: cam.currScreenY,
        stageW: cam.currW,
        stageH: cam.currH,
      });
    } else {
      const tx = cam.currScreenX - cam.baseScreenX;
      const ty = cam.currScreenY - cam.baseScreenY;
      const sx = cam.currW / cam.baseW;
      const sy = cam.currH / cam.baseH;
      cam.stageEl.style.transform = `translate3d(${tx.toFixed(2)}px, ${ty.toFixed(2)}px, 0) scale(${sx.toFixed(6)}, ${sy.toFixed(6)})`;
    }
  }

  return {
    isActive: () => activeCam !== null,
    getVisualMetrics,
    startOrRetarget,
    applyDirectPinch,
    settle,
    cancel,
  };
}
