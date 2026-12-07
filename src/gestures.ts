// Shared pointer-gesture controller for touch and pen (stylus) input across PDF, CBZ, and EPUB.
// Keeps mouse input and Fluent overlay scrollbars untouched, avoids runtime sibling TS imports
// so `node --test` can load pure helpers directly, and supports clean listener teardown.

export type GesturePointerType = "touch" | "pen" | "mouse";
export type GestureReadingDirection = "ltr" | "rtl";
export type GestureTurnDirection = 1 | -1;
export type PenPointerAction = "select-text" | "pan" | "swipe-or-tap";

export const TOUCH_SWIPE_MIN_DISTANCE_PX = 48;
export const TOUCH_SWIPE_FLICK_MIN_DISTANCE_PX = 28;
export const TOUCH_SWIPE_FLICK_VELOCITY_PX_MS = 0.35;
export const TOUCH_SWIPE_MAX_DURATION_MS = 650;
export const PEN_SWIPE_MIN_DISTANCE_PX = 56;
export const SWIPE_HORIZONTAL_DOMINANCE = 1.35;
export const EDGE_TAP_ZONE_FRACTION = 0.18;
export const TAP_MAX_DISTANCE_PX = 10;
export const TAP_MAX_DURATION_MS = 300;
export const DOUBLE_TAP_MAX_INTERVAL_MS = 380;
export const DOUBLE_TAP_MAX_DISTANCE_PX = 24;
export const TOUCH_DOUBLE_TAP_MAX_DISTANCE_PX = 36;
export const DOUBLE_TAP_ZOOM_SCALE = 4.0;
// Backwards-compatible aliases kept for existing callers and tests.
export const PEN_DOUBLE_TAP_MAX_INTERVAL_MS = DOUBLE_TAP_MAX_INTERVAL_MS;
export const PEN_DOUBLE_TAP_MAX_DISTANCE_PX = DOUBLE_TAP_MAX_DISTANCE_PX;
export const PEN_DOUBLE_TAP_ZOOM_SCALE = DOUBLE_TAP_ZOOM_SCALE;
export const GESTURE_PAN_THRESHOLD_PX = 3;
export const GESTURE_DRAG_THRESHOLD_PX = 8;
export const GESTURE_DRAG_HORIZONTAL_DOMINANCE = 1.15;
export const GESTURE_DRAG_VELOCITY_WINDOW_MS = 90;
export const GESTURE_DRAG_VELOCITY_STALE_MS = 60;
export const GESTURE_DRAG_REVERSAL_PX = 6;
export const GESTURE_DRAG_RETRY_MS = 48;
export const GESTURE_FALLBACK_DRAG_MIN_PX = 36;

const RECENT_SWIPE_SUPPRESS_MS = 80;
const CONTEXT_MENU_SUPPRESS_MS = 80;

export interface GesturePoint {
  x: number;
  y: number;
}

export interface InteractiveDragStartInfo {
  pointerType: GesturePointerType;
  turnDirection: GestureTurnDirection;
  visualDirection: 1 | -1;
  startClientX: number;
  startClientY: number;
}

export interface InteractiveDragUpdateInfo {
  dx: number;
  dy: number;
  clientX: number;
  clientY: number;
  velocityPxMs: number;
}

export interface InteractiveDragEndInfo {
  dx: number;
  dy: number;
  clientX: number;
  clientY: number;
  velocityPxMs: number;
  cancelled: boolean;
}

export interface InteractiveDragTurnSession {
  update: (info: InteractiveDragUpdateInfo) => void;
  end: (info: InteractiveDragEndInfo) => void;
  abort: () => void;
}

export interface PinchMetrics {
  distance: number;
  centerX: number;
  centerY: number;
}

export interface DoubleTapRecord {
  pointerType?: GesturePointerType;
  x: number;
  y: number;
  timeStamp: number;
}

export interface PenTapRecord {
  x: number;
  y: number;
  timeStamp: number;
}

export interface GestureTargetLike {
  addEventListener: (
    type: string,
    listener: (event: Event) => void,
    options?: boolean | AddEventListenerOptions
  ) => void;
  removeEventListener: (
    type: string,
    listener: (event: Event) => void,
    options?: boolean | EventListenerOptions
  ) => void;
}

export interface ReaderGestureOptions {
  getViewportEl: () => HTMLElement | null;
  getScrollEl?: () => HTMLElement | null;
  isActive: () => boolean;
  isZoomed: () => boolean;
  supportsZoom: () => boolean;
  supportsTextSelection?: () => boolean;
  getReadingDirection?: () => GestureReadingDirection;
  isSpaceKeyDown?: () => boolean;
  isScrollbarHit?: (clientX: number, clientY: number) => boolean;
  isLinkTarget?: (target: EventTarget | null) => boolean;
  isTextTarget?: (
    target: EventTarget | null,
    localClientX: number,
    localClientY: number,
    doc: Document | null
  ) => boolean;
  hasTextSelection?: () => boolean;
  clearTextSelection?: () => void;
  onPreparePenTextSelect?: (doc: Document | null, localClientX: number, localClientY: number) => void;
  canStartInteractiveDrag?: (
    pointerType: GesturePointerType,
    target: EventTarget | null,
    localClientX: number,
    localClientY: number,
    doc: Document | null
  ) => boolean;
  onStartInteractiveDrag?: (info: InteractiveDragStartInfo) => InteractiveDragTurnSession | null;
  onTurnPage: (direction: GestureTurnDirection, inputEventTs?: number) => void;
  onDoubleTapZoom?: (anchorClient: GesturePoint) => void;
  onPenDoubleTapZoom?: (anchorClient: GesturePoint) => void;
  onPanStart?: (startedOnLink: boolean) => void;
  onPanMove?: () => void;
  onPanEnd?: (moved: boolean, startedOnLink: boolean) => void;
  onPinchStart?: (center: GesturePoint, distance: number) => void;
  onPinchMove?: (center: GesturePoint, distance: number) => void;
  onPinchEnd?: () => void;
}

export interface ReaderGestureController {
  attachTarget: (target: GestureTargetLike | null | undefined) => void;
  detachTarget: (target: GestureTargetLike | null | undefined) => void;
  detachAllTargets: () => void;
  isGestureActive: () => boolean;
  isPinchActive: () => boolean;
  isPenTextSelecting: () => boolean;
  wasRecentSwipe: () => boolean;
  reset: () => void;
  destroy: () => void;
}

interface GestureVelocitySample {
  x: number;
  t: number;
}

interface ActiveSingleGesture {
  pointerId: number;
  pointerType: "touch" | "pen" | "mouse";
  doc: Document | null;
  action: "pan" | "swipe-or-tap" | "mouse-drag" | "mouse-tap";
  startX: number;
  startY: number;
  lastX: number;
  lastY: number;
  dragStartX: number;
  dragStartY: number;
  maxTravelDist: number;
  startTime: number;
  startScrollLeft: number;
  startScrollTop: number;
  moved: boolean;
  dragAttempted: boolean;
  dragVisualDirection: 1 | -1 | null;
  dragSession: InteractiveDragTurnSession | null;
  lastDragRetryTs: number;
  velocitySamples: GestureVelocitySample[];
  isZoomedAtStart: boolean;
  barrelPressed: boolean;
  modifierPressed: boolean;
  startedOnLink: boolean;
  startedOnText: boolean;
  hadSelectionAtStart: boolean;
  captureEl: Element | null;
}

/** Computes recent horizontal pointer speed in px/ms (returns 0 if stale or insufficient). */
export function computeGestureDragVelocityPxMs(
  samples: readonly GestureVelocitySample[],
  nowMs?: number
): number {
  if (samples.length < 2) return 0;
  const last = samples[samples.length - 1];
  const checkNow = typeof nowMs === "number" && Number.isFinite(nowMs) ? nowMs : last.t;
  if (checkNow - last.t > GESTURE_DRAG_VELOCITY_STALE_MS) {
    return 0;
  }
  const cutoff = last.t - GESTURE_DRAG_VELOCITY_WINDOW_MS;
  let oldest = samples[0];
  for (let i = 0; i < samples.length - 1; i += 1) {
    if (samples[i].t >= cutoff) {
      oldest = samples[i];
      break;
    }
  }
  const dt = Math.max(1, last.t - oldest.t);
  const raw = (last.x - oldest.x) / dt;
  if (!Number.isFinite(raw)) return 0;
  return Math.max(-6, Math.min(6, raw));
}

/** Normalizes `PointerEvent.pointerType` to `"touch"`, `"pen"`, or `"mouse"`. */
export function normalizePointerType(raw?: string | null): GesturePointerType {
  if (raw === "touch" || raw === "pen") {
    return raw;
  }
  return "mouse";
}

/** Returns true when a stylus barrel/secondary button or Space modifier is active. */
export function isPenBarrelOrSecondary(params: {
  button: number;
  buttons: number;
  spaceKeyDown?: boolean;
}): boolean {
  return (
    params.button === 2 ||
    params.button === 5 ||
    (params.buttons & 2) !== 0 ||
    (params.buttons & 32) !== 0 ||
    Boolean(params.spaceKeyDown)
  );
}

/**
 * Classifies a stylus `pointerdown` so pen drags over text select immediately,
 * barrel/non-text drags pan when zoomed, and non-text strokes/taps navigate when unzoomed.
 */
export function classifyPenPointerDown(params: {
  isOverText: boolean;
  isZoomed: boolean;
  barrelPressed: boolean;
  spaceKeyDown?: boolean;
  supportsTextSelection: boolean;
}): PenPointerAction {
  const modifierHeld = params.barrelPressed || Boolean(params.spaceKeyDown);
  if (params.supportsTextSelection && params.isOverText && !modifierHeld) {
    return "select-text";
  }
  if (params.isZoomed) {
    return "pan";
  }
  return "swipe-or-tap";
}

/**
 * Resolves a horizontal swipe into a logical book turn (`1` forward, `-1` backward),
 * honoring LTR/RTL direction while rejecting vertical scrolls or slow drags.
 */
export function resolveSwipeTurnDirection(params: {
  dx: number;
  dy: number;
  durationMs: number;
  pointerType: "touch" | "pen";
  readingDirection: GestureReadingDirection;
}): GestureTurnDirection | null {
  const { dx, dy, durationMs, pointerType, readingDirection } = params;
  if (!Number.isFinite(dx) || !Number.isFinite(dy) || !Number.isFinite(durationMs)) {
    return null;
  }
  if (durationMs < 0 || durationMs > TOUCH_SWIPE_MAX_DURATION_MS) {
    return null;
  }

  const absX = Math.abs(dx);
  const absY = Math.abs(dy);
  if (absX < absY * SWIPE_HORIZONTAL_DOMINANCE) {
    return null;
  }

  if (pointerType === "pen") {
    if (absX < PEN_SWIPE_MIN_DISTANCE_PX) {
      return null;
    }
  } else {
    const safeDuration = Math.max(1, durationMs);
    const velocity = absX / safeDuration;
    const isFlick =
      absX >= TOUCH_SWIPE_FLICK_MIN_DISTANCE_PX && velocity >= TOUCH_SWIPE_FLICK_VELOCITY_PX_MS;
    if (absX < TOUCH_SWIPE_MIN_DISTANCE_PX && !isFlick) {
      return null;
    }
  }

  const rtl = readingDirection === "rtl";
  // Swiping left (`dx < 0`) moves toward the right-side page; swiping right (`dx > 0`) moves left.
  if (dx < 0) {
    return rtl ? -1 : 1;
  }
  return rtl ? 1 : -1;
}

/**
 * Resolves a fallback page turn when an interactive drag attempted to start while the neighbor
 * spread was still uncached; honors distance & dominance without an upper duration timeout.
 */
export function resolveFallbackDragTurnDirection(params: {
  dx: number;
  dy: number;
  readingDirection: GestureReadingDirection;
}): GestureTurnDirection | null {
  const { dx, dy, readingDirection } = params;
  if (!Number.isFinite(dx) || !Number.isFinite(dy)) {
    return null;
  }
  const absX = Math.abs(dx);
  const absY = Math.abs(dy);
  if (absX < GESTURE_FALLBACK_DRAG_MIN_PX || absX < absY * GESTURE_DRAG_HORIZONTAL_DOMINANCE) {
    return null;
  }
  const rtl = readingDirection === "rtl";
  if (dx < 0) {
    return rtl ? -1 : 1;
  }
  return rtl ? 1 : -1;
}

/** Maps a quick tap in the outer left/right viewport strips into an LTR/RTL page turn. */
export function resolveEdgeTapTurnDirection(params: {
  clientX: number;
  viewportLeft: number;
  viewportWidth: number;
  readingDirection: GestureReadingDirection;
  edgeZoneFraction?: number;
}): GestureTurnDirection | null {
  const { clientX, viewportLeft, viewportWidth, readingDirection } = params;
  const fraction = params.edgeZoneFraction ?? EDGE_TAP_ZONE_FRACTION;
  if (
    !Number.isFinite(clientX) ||
    !Number.isFinite(viewportLeft) ||
    !Number.isFinite(viewportWidth) ||
    viewportWidth <= 0 ||
    !Number.isFinite(fraction) ||
    fraction <= 0 ||
    fraction >= 0.5
  ) {
    return null;
  }

  const relX = (clientX - viewportLeft) / viewportWidth;
  if (relX < 0 || relX > 1) {
    return null;
  }

  const rtl = readingDirection === "rtl";
  if (relX <= fraction) {
    return rtl ? 1 : -1;
  }
  if (relX >= 1 - fraction) {
    return rtl ? -1 : 1;
  }
  return null;
}

/** Returns true when pointer travel and duration fit a clean tap rather than a drag/swipe. */
export function isTapGesture(params: { dx: number; dy: number; durationMs: number }): boolean {
  if (
    !Number.isFinite(params.dx) ||
    !Number.isFinite(params.dy) ||
    !Number.isFinite(params.durationMs)
  ) {
    return false;
  }
  if (params.durationMs < 0 || params.durationMs > TAP_MAX_DURATION_MS) {
    return false;
  }
  return Math.hypot(params.dx, params.dy) <= TAP_MAX_DISTANCE_PX;
}

/** Returns true when two consecutive non-text taps or clicks qualify for a double-tap zoom toggle. */
export function isDoubleTap(prev: DoubleTapRecord | null, curr: DoubleTapRecord): boolean {
  if (!prev) return false;
  if (prev.pointerType && curr.pointerType && prev.pointerType !== curr.pointerType) {
    return false;
  }
  const dt = curr.timeStamp - prev.timeStamp;
  if (!Number.isFinite(dt) || dt < 0 || dt > DOUBLE_TAP_MAX_INTERVAL_MS) {
    return false;
  }
  const maxDist =
    curr.pointerType === "touch" ? TOUCH_DOUBLE_TAP_MAX_DISTANCE_PX : DOUBLE_TAP_MAX_DISTANCE_PX;
  return Math.hypot(curr.x - prev.x, curr.y - prev.y) <= maxDist;
}

/** Returns true when two consecutive non-text pen taps qualify for a double-tap zoom toggle. */
export function isPenDoubleTap(prev: PenTapRecord | null, curr: PenTapRecord): boolean {
  return isDoubleTap(prev, curr);
}

/** Computes two-finger distance and midpoint in client coordinates for 1:1 anchored pinch zoom. */
export function computePinchMetrics(p1: GesturePoint, p2: GesturePoint): PinchMetrics {
  return {
    distance: Math.hypot(p2.x - p1.x, p2.y - p1.y),
    centerX: (p1.x + p2.x) * 0.5,
    centerY: (p1.y + p2.y) * 0.5,
  };
}

/** Computes a clamped target zoom multiplier from a two-finger pinch distance ratio. */
export function computePinchTargetScale(
  startScale: number,
  startDistance: number,
  currentDistance: number,
  minScale: number,
  maxScale: number
): number {
  const safeMin = Number.isFinite(minScale) && minScale > 0 ? minScale : 0.25;
  const safeMax = Number.isFinite(maxScale) && maxScale >= safeMin ? maxScale : 4.0;
  const safeStart = Number.isFinite(startScale) && startScale > 0 ? startScale : 1.0;
  if (
    !Number.isFinite(startDistance) ||
    startDistance < 4 ||
    !Number.isFinite(currentDistance) ||
    currentDistance <= 0
  ) {
    return Math.max(safeMin, Math.min(safeMax, safeStart));
  }
  const next = safeStart * (currentDistance / startDistance);
  if (!Number.isFinite(next)) {
    return Math.max(safeMin, Math.min(safeMax, safeStart));
  }
  return Math.max(safeMin, Math.min(safeMax, next));
}

/** Maps a PointerEvent (potentially inside a scaled EPUB iframe) into parent viewport coordinates. */
export function mapPointerClientToParent(event: {
  clientX: number;
  clientY: number;
  view?: Window | null;
}): GesturePoint {
  const view = event.view;
  const parentWin = typeof window !== "undefined" ? window : null;
  if (!view || !parentWin || view === parentWin) {
    return { x: event.clientX, y: event.clientY };
  }
  const frameEl = view.frameElement as HTMLElement | null | undefined;
  if (frameEl && typeof frameEl.getBoundingClientRect === "function") {
    const rect = frameEl.getBoundingClientRect();
    const scaleX = rect.width / Math.max(1, frameEl.offsetWidth || rect.width || 1);
    const scaleY = rect.height / Math.max(1, frameEl.offsetHeight || rect.height || 1);
    return {
      x: rect.left + event.clientX * scaleX,
      y: rect.top + event.clientY * scaleY,
    };
  }
  return { x: event.clientX, y: event.clientY };
}

function isDocumentTarget(target: GestureTargetLike): target is Document {
  return (
    typeof target === "object" &&
    target !== null &&
    "documentElement" in target &&
    "defaultView" in target
  );
}

function getEventTimestamp(event: { timeStamp?: number }): number {
  if (typeof event.timeStamp === "number" && Number.isFinite(event.timeStamp) && event.timeStamp > 0) {
    return event.timeStamp;
  }
  return typeof performance !== "undefined" ? performance.now() : Date.now();
}

function trySetPointerCapture(el: Element | null, pointerId: number): void {
  if (!el || typeof el.setPointerCapture !== "function") return;
  try {
    el.setPointerCapture(pointerId);
  } catch {
    // Ignore capture errors on synthetic or already-cancelled pointers.
  }
}

function tryReleasePointerCapture(el: Element | null, pointerId: number): void {
  if (!el || typeof el.releasePointerCapture !== "function") return;
  try {
    if (typeof el.hasPointerCapture === "function" && !el.hasPointerCapture(pointerId)) {
      return;
    }
    el.releasePointerCapture(pointerId);
  } catch {
    // Ignore release errors when pointer capture already ended.
  }
}

/**
 * Creates a reusable touch + pen gesture controller that ignores mouse pointers and
 * scrollbar hits, routes page turns through `onTurnPage`, supports 1-finger/pen panning
 * and 2-finger pinch zoom, and detaches all DOM/window listeners cleanly on destroy.
 */
export function createReaderGestureController(
  options: ReaderGestureOptions
): ReaderGestureController {
  const attachedTargets = new Map<
    GestureTargetLike,
    {
      doc: Document | null;
      onDown: (event: Event) => void;
      onMove: (event: Event) => void;
      onUp: (event: Event) => void;
      onCancel: (event: Event) => void;
      onContextMenu: (event: Event) => void;
    }
  >();

  const activeTouchPointers = new Map<
    number,
    { point: GesturePoint; doc: Document | null; captureEl: Element | null }
  >();
  const capturedPinchPointers = new Map<number, Element>();
  let pinchActive = false;
  let pinchPointerIds: [number, number] | null = null;
  let suppressUntilAllTouchesUp = false;
  let activeSingle: ActiveSingleGesture | null = null;
  let penTextSelecting: { pointerId: number; doc: Document | null } | null = null;
  let lastTap: DoubleTapRecord | null = null;
  let recentSwipeUntil = 0;
  let suppressContextMenuUntil = 0;
  let destroyed = false;
  let windowListenersAttached = false;

  function capturePinchPointer(pointerId: number, captureEl: Element | null): void {
    if (!captureEl) return;
    trySetPointerCapture(captureEl, pointerId);
    capturedPinchPointers.set(pointerId, captureEl);
  }

  function releasePinchPointer(pointerId: number): void {
    const captureEl = capturedPinchPointers.get(pointerId) ?? null;
    if (!captureEl) return;
    capturedPinchPointers.delete(pointerId);
    tryReleasePointerCapture(captureEl, pointerId);
  }

  function releaseAllPinchPointers(): void {
    for (const [pointerId, captureEl] of Array.from(capturedPinchPointers.entries())) {
      capturedPinchPointers.delete(pointerId);
      tryReleasePointerCapture(captureEl, pointerId);
    }
  }

  function endPinchIfBroken(): void {
    if (!pinchActive) return;
    const stillValid =
      pinchPointerIds !== null &&
      activeTouchPointers.has(pinchPointerIds[0]) &&
      activeTouchPointers.has(pinchPointerIds[1]);
    if (stillValid) return;
    pinchActive = false;
    pinchPointerIds = null;
    releaseAllPinchPointers();
    options.onPinchEnd?.();
  }

  // Deduplicate events that bubble from an attached element up to `window`.
  const seenEvents = new WeakSet<object>();

  const markEventSeen = (event: object): boolean => {
    if (seenEvents.has(event)) return false;
    seenEvents.add(event);
    return true;
  };

  const nowMs = (): number =>
    typeof performance !== "undefined" ? performance.now() : Date.now();

  const onWindowMove = (event: Event): void => handlePointerMove(event as PointerEvent);
  const onWindowUp = (event: Event): void => handlePointerUp(event as PointerEvent);
  const onWindowCancel = (event: Event): void => handlePointerCancel(event as PointerEvent);
  const onWindowContextMenu = (event: Event): void => handleContextMenu(event);

  function ensureWindowListeners(): void {
    if (destroyed || windowListenersAttached || typeof window === "undefined") return;
    windowListenersAttached = true;
    window.addEventListener("pointermove", onWindowMove);
    window.addEventListener("pointerup", onWindowUp);
    window.addEventListener("pointercancel", onWindowCancel);
    window.addEventListener("contextmenu", onWindowContextMenu, { capture: true });
  }

  function removeWindowListeners(): void {
    if (!windowListenersAttached || typeof window === "undefined") return;
    windowListenersAttached = false;
    window.removeEventListener("pointermove", onWindowMove);
    window.removeEventListener("pointerup", onWindowUp);
    window.removeEventListener("pointercancel", onWindowCancel);
    window.removeEventListener("contextmenu", onWindowContextMenu, { capture: true });
  }

  function getScrollElement(): HTMLElement | null {
    return options.getScrollEl ? options.getScrollEl() : options.getViewportEl();
  }

  function pushVelocitySample(entry: ActiveSingleGesture, x: number, t: number): void {
    const samples = entry.velocitySamples;
    if (samples.length > 0 && t < samples[samples.length - 1].t) {
      entry.velocitySamples = [{ x, t }];
      return;
    }
    samples.push({ x, t });
    const cutoff = t - GESTURE_DRAG_VELOCITY_WINDOW_MS;
    while (samples.length > 2 && samples[0].t < cutoff) {
      samples.shift();
    }
    if (samples.length > 16) {
      entry.velocitySamples = samples.slice(samples.length - 16);
    }
  }

  function resolveTurnDirectionForVisual(
    visualDirection: 1 | -1,
    readingDirection: GestureReadingDirection
  ): GestureTurnDirection {
    return readingDirection === "rtl"
      ? ((-visualDirection) as GestureTurnDirection)
      : visualDirection;
  }

  function getDoubleTapZoomHandler(): ((anchorClient: GesturePoint) => void) | null {
    return options.onDoubleTapZoom ?? options.onPenDoubleTapZoom ?? null;
  }

  function tryHandleDoubleTapZoom(
    pointerType: GesturePointerType,
    endPt: GesturePoint,
    endTs: number
  ): boolean {
    const handler = getDoubleTapZoomHandler();
    if (!options.supportsZoom() || !handler) {
      lastTap = null;
      return false;
    }
    const tapRecord: DoubleTapRecord = {
      pointerType,
      x: endPt.x,
      y: endPt.y,
      timeStamp: endTs,
    };
    if (isDoubleTap(lastTap, tapRecord)) {
      lastTap = null;
      handler({ x: endPt.x, y: endPt.y });
      return true;
    }
    lastTap = tapRecord;
    return false;
  }

  function abortSingleGesture(notifyEnd: boolean, cancelAsSnapBack = false): void {
    if (!activeSingle) return;
    const prev = activeSingle;
    activeSingle = null;
    tryReleasePointerCapture(prev.captureEl, prev.pointerId);
    if (prev.dragSession) {
      const session = prev.dragSession;
      prev.dragSession = null;
      if (cancelAsSnapBack) {
        session.end({
          dx: prev.lastX - prev.dragStartX,
          dy: prev.lastY - prev.dragStartY,
          clientX: prev.lastX,
          clientY: prev.lastY,
          velocityPxMs: 0,
          cancelled: true,
        });
      } else {
        session.abort();
      }
    }
    if (notifyEnd && prev.action === "pan") {
      options.onPanEnd?.(prev.moved, prev.startedOnLink);
    }
  }

  function handleContextMenu(event: Event): void {
    if (!markEventSeen(event)) return;
    if (suppressContextMenuUntil > nowMs()) {
      event.preventDefault();
      suppressContextMenuUntil = 0;
    }
  }

  function handlePointerDown(event: PointerEvent, doc: Document | null): void {
    if (destroyed || !markEventSeen(event)) return;
    if (!options.isActive()) return;

    const pointerType = normalizePointerType(event.pointerType);
    const parentPt = mapPointerClientToParent(event);

    if (pointerType === "mouse") {
      if (event.button !== 0 || options.isScrollbarHit?.(parentPt.x, parentPt.y)) {
        lastTap = null;
        return;
      }
      const modifierPressed =
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey ||
        event.metaKey ||
        Boolean(options.isSpaceKeyDown?.());
      const startedOnLink = Boolean(options.isLinkTarget?.(event.target));
      const startedOnText = Boolean(
        options.supportsTextSelection?.() &&
          options.isTextTarget?.(event.target, event.clientX, event.clientY, doc)
      );
      const canDrag =
        !options.isZoomed() &&
        Boolean(
          options.canStartInteractiveDrag?.("mouse", event.target, event.clientX, event.clientY, doc)
        );
      const canDoubleClickZoom =
        options.supportsZoom() &&
        Boolean(getDoubleTapZoomHandler()) &&
        !modifierPressed &&
        !startedOnLink &&
        !startedOnText;
      if (!canDrag && !canDoubleClickZoom) {
        lastTap = null;
        return;
      }
      const viewportEl = options.getViewportEl();
      if (!viewportEl) return;
      abortSingleGesture(true);
      const ts = getEventTimestamp(event);
      activeSingle = {
        pointerId: event.pointerId,
        pointerType: "mouse",
        doc,
        action: canDrag ? "mouse-drag" : "mouse-tap",
        startX: parentPt.x,
        startY: parentPt.y,
        lastX: parentPt.x,
        lastY: parentPt.y,
        dragStartX: parentPt.x,
        dragStartY: parentPt.y,
        maxTravelDist: 0,
        startTime: ts,
        startScrollLeft: 0,
        startScrollTop: 0,
        moved: false,
        dragAttempted: false,
        dragVisualDirection: null,
        dragSession: null,
        lastDragRetryTs: 0,
        velocitySamples: [{ x: parentPt.x, t: ts }],
        isZoomedAtStart: false,
        barrelPressed: false,
        modifierPressed,
        startedOnLink,
        startedOnText,
        hadSelectionAtStart: Boolean(options.hasTextSelection?.()),
        captureEl: doc ? doc.documentElement : viewportEl,
      };
      return;
    }

    if (pointerType === "touch") {
      if (activeTouchPointers.size === 0 && options.isScrollbarHit?.(parentPt.x, parentPt.y)) {
        lastTap = null;
        return;
      }

      const touchCaptureEl: Element | null = doc ? doc.documentElement : options.getViewportEl();
      activeTouchPointers.set(event.pointerId, {
        point: parentPt,
        doc,
        captureEl: touchCaptureEl,
      });

      if (
        !pinchActive &&
        !suppressUntilAllTouchesUp &&
        activeTouchPointers.size === 2 &&
        options.supportsZoom() &&
        options.onPinchStart
      ) {
        abortSingleGesture(true);
        penTextSelecting = null;
        lastTap = null;
        suppressUntilAllTouchesUp = true;
        pinchActive = true;
        const entries = Array.from(activeTouchPointers.entries());
        const [id1, p1] = entries[0];
        const [id2, p2] = entries[1];
        pinchPointerIds = [id1, id2];
        capturePinchPointer(id1, p1.captureEl);
        capturePinchPointer(id2, p2.captureEl);
        const metrics = computePinchMetrics(p1.point, p2.point);
        options.onPinchStart({ x: metrics.centerX, y: metrics.centerY }, metrics.distance);
        return;
      }

      if (activeTouchPointers.size > 1 || pinchActive || suppressUntilAllTouchesUp) {
        return;
      }

      const viewportEl = options.getViewportEl();
      if (!viewportEl) return;
      const scrollEl = getScrollElement();
      const isZoomed = options.isZoomed();
      const startedOnLink = Boolean(options.isLinkTarget?.(event.target));
      const startedOnText = Boolean(
        options.supportsTextSelection?.() &&
          options.isTextTarget?.(event.target, event.clientX, event.clientY, doc)
      );

      if (typeof viewportEl.focus === "function") {
        viewportEl.focus({ preventScroll: true });
      }

      const ts = getEventTimestamp(event);
      activeSingle = {
        pointerId: event.pointerId,
        pointerType: "touch",
        doc,
        action: isZoomed && scrollEl ? "pan" : "swipe-or-tap",
        startX: parentPt.x,
        startY: parentPt.y,
        lastX: parentPt.x,
        lastY: parentPt.y,
        dragStartX: parentPt.x,
        dragStartY: parentPt.y,
        maxTravelDist: 0,
        startTime: ts,
        startScrollLeft: scrollEl?.scrollLeft ?? 0,
        startScrollTop: scrollEl?.scrollTop ?? 0,
        moved: false,
        dragAttempted: false,
        dragVisualDirection: null,
        dragSession: null,
        lastDragRetryTs: 0,
        velocitySamples: [{ x: parentPt.x, t: ts }],
        isZoomedAtStart: isZoomed,
        barrelPressed: false,
        modifierPressed: false,
        startedOnLink,
        startedOnText,
        hadSelectionAtStart: Boolean(options.hasTextSelection?.()),
        captureEl: doc ? doc.documentElement : viewportEl,
      };
      return;
    }

    // Pen / stylus path
    if (options.isScrollbarHit?.(parentPt.x, parentPt.y)) {
      lastTap = null;
      return;
    }

    const viewportEl = options.getViewportEl();
    if (!viewportEl) return;
    if (typeof viewportEl.focus === "function") {
      viewportEl.focus({ preventScroll: true });
    }

    const barrelPressed = isPenBarrelOrSecondary({
      button: event.button,
      buttons: event.buttons,
      spaceKeyDown: options.isSpaceKeyDown?.(),
    });
    const supportsTextSelection = Boolean(options.supportsTextSelection?.());
    const isOverText =
      supportsTextSelection &&
      Boolean(options.isTextTarget?.(event.target, event.clientX, event.clientY, doc));
    const isZoomed = options.isZoomed();
    const action = classifyPenPointerDown({
      isOverText,
      isZoomed,
      barrelPressed,
      spaceKeyDown: options.isSpaceKeyDown?.(),
      supportsTextSelection,
    });

    if (action === "select-text") {
      abortSingleGesture(true);
      lastTap = null;
      penTextSelecting = { pointerId: event.pointerId, doc };
      options.onPreparePenTextSelect?.(doc, event.clientX, event.clientY);
      return;
    }

    const scrollEl = getScrollElement();
    const startedOnLink = Boolean(options.isLinkTarget?.(event.target));
    abortSingleGesture(true);
    penTextSelecting = null;

    const ts = getEventTimestamp(event);
    activeSingle = {
      pointerId: event.pointerId,
      pointerType: "pen",
      doc,
      action: action === "pan" && scrollEl ? "pan" : "swipe-or-tap",
      startX: parentPt.x,
      startY: parentPt.y,
      lastX: parentPt.x,
      lastY: parentPt.y,
      dragStartX: parentPt.x,
      dragStartY: parentPt.y,
      maxTravelDist: 0,
      startTime: ts,
      startScrollLeft: scrollEl?.scrollLeft ?? 0,
      startScrollTop: scrollEl?.scrollTop ?? 0,
      moved: false,
      dragAttempted: false,
      dragVisualDirection: null,
      dragSession: null,
      lastDragRetryTs: 0,
      velocitySamples: [{ x: parentPt.x, t: ts }],
      isZoomedAtStart: isZoomed,
      barrelPressed,
      modifierPressed: barrelPressed,
      startedOnLink,
      startedOnText: isOverText,
      hadSelectionAtStart: Boolean(options.hasTextSelection?.()),
      captureEl: doc ? doc.documentElement : viewportEl,
    };

    if (barrelPressed) {
      trySetPointerCapture(activeSingle.captureEl, event.pointerId);
    }
  }

  function handlePointerMove(event: PointerEvent): void {
    if (destroyed || !markEventSeen(event)) return;
    const pointerType = normalizePointerType(event.pointerType);
    if (
      pointerType === "mouse" &&
      (!activeSingle || activeSingle.pointerType !== "mouse" || activeSingle.pointerId !== event.pointerId)
    ) {
      return;
    }

    const parentPt = mapPointerClientToParent(event);

    if (pointerType === "touch") {
      const touchEntry = activeTouchPointers.get(event.pointerId);
      if (touchEntry) {
        touchEntry.point = parentPt;
        if (pinchActive && pinchPointerIds) {
          if (event.pointerId === pinchPointerIds[0] || event.pointerId === pinchPointerIds[1]) {
            const p1 = activeTouchPointers.get(pinchPointerIds[0]);
            const p2 = activeTouchPointers.get(pinchPointerIds[1]);
            if (p1 && p2) {
              const metrics = computePinchMetrics(p1.point, p2.point);
              options.onPinchMove?.({ x: metrics.centerX, y: metrics.centerY }, metrics.distance);
            }
          }
          return;
        }
        if (pinchActive || suppressUntilAllTouchesUp) {
          return;
        }
      }
    }

    if (!activeSingle || event.pointerId !== activeSingle.pointerId) {
      return;
    }

    activeSingle.lastX = parentPt.x;
    activeSingle.lastY = parentPt.y;
    const dx = parentPt.x - activeSingle.startX;
    const dy = parentPt.y - activeSingle.startY;
    const travel = Math.hypot(dx, dy);
    if (travel > activeSingle.maxTravelDist) {
      activeSingle.maxTravelDist = travel;
    }
    const eventTs = getEventTimestamp(event);

    if (activeSingle.action === "mouse-tap") {
      if (!activeSingle.moved && travel > TAP_MAX_DISTANCE_PX) {
        activeSingle.moved = true;
      }
      return;
    }

    if (!activeSingle.moved && travel >= GESTURE_PAN_THRESHOLD_PX) {
      activeSingle.moved = true;
      if (activeSingle.action === "pan") {
        trySetPointerCapture(activeSingle.captureEl, activeSingle.pointerId);
        options.onPanStart?.(activeSingle.startedOnLink);
      }
    }

    if (activeSingle.moved && activeSingle.action === "pan") {
      const scrollEl = getScrollElement();
      if (scrollEl) {
        scrollEl.scrollLeft = activeSingle.startScrollLeft - dx;
        scrollEl.scrollTop = activeSingle.startScrollTop - dy;
      }
      options.onPanMove?.();
      return;
    }

    if (
      (activeSingle.action === "swipe-or-tap" && !activeSingle.isZoomedAtStart && !activeSingle.barrelPressed) ||
      activeSingle.action === "mouse-drag"
    ) {
      pushVelocitySample(activeSingle, parentPt.x, eventTs);
      const readingDirection = options.getReadingDirection?.() ?? "ltr";

      if (
        !activeSingle.dragAttempted &&
        Math.abs(dx) >= GESTURE_DRAG_THRESHOLD_PX &&
        Math.abs(dx) >= Math.abs(dy) * GESTURE_DRAG_HORIZONTAL_DOMINANCE
      ) {
        const canDrag =
          activeSingle.pointerType === "mouse"
            ? true
            : (options.canStartInteractiveDrag?.(
                activeSingle.pointerType,
                event.target,
                event.clientX,
                event.clientY,
                activeSingle.doc
              ) ?? Boolean(options.onStartInteractiveDrag));
        if (canDrag) {
          activeSingle.dragAttempted = true;
          activeSingle.moved = true;
          const visualDir: 1 | -1 = dx < 0 ? 1 : -1;
          activeSingle.dragVisualDirection = visualDir;
          activeSingle.dragStartX = activeSingle.startX;
          activeSingle.dragStartY = activeSingle.startY;
          activeSingle.lastDragRetryTs = eventTs;
          trySetPointerCapture(activeSingle.captureEl, activeSingle.pointerId);
          activeSingle.dragSession =
            options.onStartInteractiveDrag?.({
              pointerType: activeSingle.pointerType,
              turnDirection: resolveTurnDirectionForVisual(visualDir, readingDirection),
              visualDirection: visualDir,
              startClientX: activeSingle.dragStartX,
              startClientY: activeSingle.dragStartY,
            }) ?? null;
        }
      }

      if (activeSingle.dragAttempted && activeSingle.dragVisualDirection !== null) {
        const signedFromOrigin =
          -activeSingle.dragVisualDirection * (parentPt.x - activeSingle.dragStartX);
        if (signedFromOrigin < -GESTURE_DRAG_REVERSAL_PX) {
          if (activeSingle.dragSession) {
            activeSingle.dragSession.abort();
            activeSingle.dragSession = null;
          }
          const flippedVisual = (-activeSingle.dragVisualDirection) as 1 | -1;
          activeSingle.dragVisualDirection = flippedVisual;
          activeSingle.dragStartX = parentPt.x;
          activeSingle.dragStartY = parentPt.y;
          activeSingle.lastDragRetryTs = eventTs;
          activeSingle.velocitySamples = [{ x: parentPt.x, t: eventTs }];
          activeSingle.dragSession =
            options.onStartInteractiveDrag?.({
              pointerType: activeSingle.pointerType,
              turnDirection: resolveTurnDirectionForVisual(flippedVisual, readingDirection),
              visualDirection: flippedVisual,
              startClientX: activeSingle.dragStartX,
              startClientY: activeSingle.dragStartY,
            }) ?? null;
        } else if (
          !activeSingle.dragSession &&
          signedFromOrigin >= GESTURE_DRAG_THRESHOLD_PX &&
          eventTs - activeSingle.lastDragRetryTs >= GESTURE_DRAG_RETRY_MS
        ) {
          activeSingle.lastDragRetryTs = eventTs;
          activeSingle.dragSession =
            options.onStartInteractiveDrag?.({
              pointerType: activeSingle.pointerType,
              turnDirection: resolveTurnDirectionForVisual(
                activeSingle.dragVisualDirection,
                readingDirection
              ),
              visualDirection: activeSingle.dragVisualDirection,
              startClientX: activeSingle.dragStartX,
              startClientY: activeSingle.dragStartY,
            }) ?? null;
        }

        if (activeSingle.dragSession) {
          const velocityPxMs = computeGestureDragVelocityPxMs(
            activeSingle.velocitySamples,
            eventTs
          );
          activeSingle.dragSession.update({
            dx: parentPt.x - activeSingle.dragStartX,
            dy: parentPt.y - activeSingle.dragStartY,
            clientX: parentPt.x,
            clientY: parentPt.y,
            velocityPxMs,
          });
        }
      }
    }
  }

  function handlePointerUp(event: PointerEvent): void {
    if (destroyed || !markEventSeen(event)) return;
    const pointerType = normalizePointerType(event.pointerType);
    if (
      pointerType === "mouse" &&
      (!activeSingle || activeSingle.pointerType !== "mouse" || activeSingle.pointerId !== event.pointerId)
    ) {
      return;
    }

    if (pointerType === "touch") {
      const hadTouch = activeTouchPointers.has(event.pointerId);
      activeTouchPointers.delete(event.pointerId);
      releasePinchPointer(event.pointerId);
      endPinchIfBroken();

      if (suppressUntilAllTouchesUp) {
        if (activeTouchPointers.size === 0) {
          suppressUntilAllTouchesUp = false;
        }
        if (!activeSingle || activeSingle.pointerId !== event.pointerId) {
          return;
        }
      }
      if (!hadTouch && (!activeSingle || activeSingle.pointerId !== event.pointerId)) {
        return;
      }
    }

    if (penTextSelecting?.pointerId === event.pointerId) {
      penTextSelecting = null;
      return;
    }

    if (!activeSingle || event.pointerId !== activeSingle.pointerId) {
      return;
    }

    const finished = activeSingle;
    activeSingle = null;
    tryReleasePointerCapture(finished.captureEl, finished.pointerId);

    const endPt = mapPointerClientToParent(event);
    const endTs = getEventTimestamp(event);
    const dx = endPt.x - finished.startX;
    const dy = endPt.y - finished.startY;
    const durationMs = endTs - finished.startTime;
    const maxTravel = Math.max(finished.maxTravelDist, Math.hypot(dx, dy));
    const isCleanTap = maxTravel <= TAP_MAX_DISTANCE_PX && isTapGesture({ dx, dy, durationMs });

    if (finished.pointerType === "pen" && finished.barrelPressed && finished.moved) {
      suppressContextMenuUntil = nowMs() + CONTEXT_MENU_SUPPRESS_MS;
    }

    if (finished.action === "pan") {
      options.onPanEnd?.(finished.moved, finished.startedOnLink);
      if (!finished.moved && !finished.startedOnLink && finished.hadSelectionAtStart) {
        lastTap = null;
        options.clearTextSelection?.();
        return;
      }
      if (
        isCleanTap &&
        !finished.barrelPressed &&
        !finished.startedOnLink &&
        !finished.startedOnText &&
        !finished.hadSelectionAtStart
      ) {
        tryHandleDoubleTapZoom(finished.pointerType, endPt, endTs);
        return;
      }
      lastTap = null;
      return;
    }

    if (finished.dragSession) {
      const dragSession = finished.dragSession;
      finished.dragSession = null;
      lastTap = null;
      recentSwipeUntil = nowMs() + RECENT_SWIPE_SUPPRESS_MS;
      const velocityPxMs = computeGestureDragVelocityPxMs(finished.velocitySamples, endTs);
      dragSession.end({
        dx: endPt.x - finished.dragStartX,
        dy: endPt.y - finished.dragStartY,
        clientX: endPt.x,
        clientY: endPt.y,
        velocityPxMs,
        cancelled: false,
      });
      return;
    }

    const readingDirection = options.getReadingDirection?.() ?? "ltr";

    if (finished.action === "mouse-drag" || finished.action === "mouse-tap") {
      if (finished.action === "mouse-drag" && finished.moved) {
        lastTap = null;
        const dragDx = finished.dragAttempted ? endPt.x - finished.dragStartX : dx;
        const dragDy = finished.dragAttempted ? endPt.y - finished.dragStartY : dy;
        const fallbackDir = finished.dragAttempted
          ? resolveFallbackDragTurnDirection({ dx: dragDx, dy: dragDy, readingDirection })
          : null;
        const swipeDir = resolveSwipeTurnDirection({
          dx: dragDx,
          dy: dragDy,
          durationMs,
          pointerType: "touch",
          readingDirection,
        });
        const turnDir = fallbackDir ?? swipeDir;
        if (turnDir !== null) {
          recentSwipeUntil = nowMs() + RECENT_SWIPE_SUPPRESS_MS;
          options.onTurnPage(turnDir, event.timeStamp);
          return;
        }
        if (finished.startedOnLink) {
          recentSwipeUntil = nowMs() + RECENT_SWIPE_SUPPRESS_MS;
        }
        return;
      }
      if (finished.hadSelectionAtStart && !finished.startedOnLink) {
        lastTap = null;
        if (finished.action === "mouse-drag") {
          options.clearTextSelection?.();
        }
        return;
      }
      if (
        isCleanTap &&
        !finished.dragAttempted &&
        !finished.startedOnLink &&
        !finished.startedOnText &&
        !finished.modifierPressed
      ) {
        tryHandleDoubleTapZoom("mouse", endPt, endTs);
      } else {
        lastTap = null;
      }
      return;
    }

    // `swipe-or-tap` when not zoomed
    if (finished.pointerType === "mouse") {
      return;
    }
    if (!finished.isZoomedAtStart) {
      const swipeDx = finished.dragAttempted ? endPt.x - finished.dragStartX : dx;
      const swipeDy = finished.dragAttempted ? endPt.y - finished.dragStartY : dy;
      const fallbackDir = finished.dragAttempted
        ? resolveFallbackDragTurnDirection({ dx: swipeDx, dy: swipeDy, readingDirection })
        : null;
      const swipeDir = resolveSwipeTurnDirection({
        dx: swipeDx,
        dy: swipeDy,
        durationMs,
        pointerType: finished.pointerType,
        readingDirection,
      });
      const turnDir = fallbackDir ?? swipeDir;
      if (turnDir !== null) {
        lastTap = null;
        recentSwipeUntil = nowMs() + RECENT_SWIPE_SUPPRESS_MS;
        options.onTurnPage(turnDir, event.timeStamp);
        return;
      }
    }

    if (isCleanTap && !finished.barrelPressed) {
      if (finished.hadSelectionAtStart && !finished.startedOnLink) {
        lastTap = null;
        options.clearTextSelection?.();
        return;
      }

      if (finished.startedOnLink) {
        lastTap = null;
        return;
      }

      const viewportEl = options.getViewportEl();
      if (viewportEl && !finished.isZoomedAtStart) {
        const rect = viewportEl.getBoundingClientRect();
        const edgeDir = resolveEdgeTapTurnDirection({
          clientX: endPt.x,
          viewportLeft: rect.left,
          viewportWidth: rect.width,
          readingDirection,
        });
        if (edgeDir !== null) {
          lastTap = null;
          options.onTurnPage(edgeDir, event.timeStamp);
          return;
        }
      }

      if (finished.startedOnText) {
        lastTap = null;
        return;
      }

      tryHandleDoubleTapZoom(finished.pointerType, endPt, endTs);
    } else {
      lastTap = null;
    }
  }

  function handlePointerCancel(event: PointerEvent): void {
    if (destroyed || !markEventSeen(event)) return;
    const pointerType = normalizePointerType(event.pointerType);
    if (
      pointerType === "mouse" &&
      (!activeSingle || activeSingle.pointerType !== "mouse" || activeSingle.pointerId !== event.pointerId)
    ) {
      return;
    }

    if (pointerType === "touch") {
      activeTouchPointers.delete(event.pointerId);
      releasePinchPointer(event.pointerId);
      endPinchIfBroken();
      if (activeTouchPointers.size === 0) {
        suppressUntilAllTouchesUp = false;
      }
    }

    if (penTextSelecting?.pointerId === event.pointerId) {
      penTextSelecting = null;
    }

    if (activeSingle && activeSingle.pointerId === event.pointerId) {
      lastTap = null;
      abortSingleGesture(true, true);
    }
  }

  function attachTarget(target: GestureTargetLike | null | undefined): void {
    if (destroyed || !target || attachedTargets.has(target)) return;
    ensureWindowListeners();
    const doc = isDocumentTarget(target) ? target : null;
    const onDown = (event: Event) => handlePointerDown(event as PointerEvent, doc);
    const onMove = (event: Event) => handlePointerMove(event as PointerEvent);
    const onUp = (event: Event) => handlePointerUp(event as PointerEvent);
    const onCancel = (event: Event) => handlePointerCancel(event as PointerEvent);
    const onContextMenu = (event: Event) => handleContextMenu(event);

    target.addEventListener("pointerdown", onDown);
    target.addEventListener("pointermove", onMove);
    target.addEventListener("pointerup", onUp);
    target.addEventListener("pointercancel", onCancel);
    target.addEventListener("contextmenu", onContextMenu, { capture: true });

    attachedTargets.set(target, {
      doc,
      onDown,
      onMove,
      onUp,
      onCancel,
      onContextMenu,
    });
  }

  function detachTarget(target: GestureTargetLike | null | undefined): void {
    if (!target) return;
    const entry = attachedTargets.get(target);
    if (!entry) return;
    attachedTargets.delete(target);
    target.removeEventListener("pointerdown", entry.onDown);
    target.removeEventListener("pointermove", entry.onMove);
    target.removeEventListener("pointerup", entry.onUp);
    target.removeEventListener("pointercancel", entry.onCancel);
    target.removeEventListener("contextmenu", entry.onContextMenu, { capture: true });
    if (entry.doc && activeSingle?.doc === entry.doc) {
      abortSingleGesture(true);
    }
    if (entry.doc && penTextSelecting?.doc === entry.doc) {
      penTextSelecting = null;
    }
    if (entry.doc) {
      for (const [pointerId, ptr] of Array.from(activeTouchPointers.entries())) {
        if (ptr.doc === entry.doc) {
          activeTouchPointers.delete(pointerId);
          releasePinchPointer(pointerId);
        }
      }
      for (const [pointerId, captureEl] of Array.from(capturedPinchPointers.entries())) {
        if (captureEl === entry.doc.documentElement) {
          releasePinchPointer(pointerId);
        }
      }
      endPinchIfBroken();
      if (activeTouchPointers.size === 0) {
        suppressUntilAllTouchesUp = false;
      }
    }
  }

  function detachAllTargets(): void {
    for (const target of Array.from(attachedTargets.keys())) {
      detachTarget(target);
    }
  }

  function reset(): void {
    const wasPinching = pinchActive;
    releaseAllPinchPointers();
    activeTouchPointers.clear();
    pinchActive = false;
    pinchPointerIds = null;
    suppressUntilAllTouchesUp = false;
    penTextSelecting = null;
    lastTap = null;
    recentSwipeUntil = 0;
    suppressContextMenuUntil = 0;
    abortSingleGesture(true);
    if (wasPinching) {
      options.onPinchEnd?.();
    }
  }

  function destroy(): void {
    if (destroyed) return;
    reset();
    detachAllTargets();
    removeWindowListeners();
    destroyed = true;
  }

  return {
    attachTarget,
    detachTarget,
    detachAllTargets,
    isGestureActive: () =>
      pinchActive ||
      penTextSelecting !== null ||
      Boolean(
        activeSingle &&
          activeSingle.action !== "mouse-tap" &&
          (activeSingle.action === "pan" || activeSingle.action === "mouse-drag"
            ? activeSingle.moved
            : true)
      ),
    isPinchActive: () => pinchActive,
    isPenTextSelecting: () => penTextSelecting !== null,
    wasRecentSwipe: () => recentSwipeUntil > nowMs(),
    reset,
    destroy,
  };
}
