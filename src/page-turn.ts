// Shared page-turn animation state machine, easing/curl math, and GPU-composited
// DOM Slide/Curl helpers used across PDF (2D fallback), CBZ, and EPUB readers.
// Pure functions here avoid top-level DOM/window assumptions so Node tests can import directly.

export type PageTurnAnimation = "none" | "slide" | "curl";
export type PageTurnAnimatorState = "idle" | "running" | "accelerated";

export const DEFAULT_PAGE_TURN_ANIMATION: PageTurnAnimation = "none";
export const SLIDE_TURN_DURATION_MS = 220;
export const CURL_TURN_DURATION_MS = 320;
export const BURST_ACCEL_MAX_REMAINING_MS = 90;
export const BURST_ACCEL_FACTOR = 2.8;
export const DRAG_TURN_THRESHOLD_PX = 8;
export const DRAG_TURN_HORIZONTAL_DOMINANCE = 1.15;
export const DRAG_VELOCITY_WINDOW_MS = 90;
export const DRAG_VELOCITY_STALE_MS = 60;
export const INTERACTIVE_COMMIT_PROGRESS = 0.35;
export const INTERACTIVE_COMMIT_VELOCITY_PX_MS = 0.35;
export const INTERACTIVE_CANCEL_VELOCITY_PX_MS = -0.35;
export const INTERACTIVE_FLICK_MIN_PROGRESS = 0.04;
export const INTERACTIVE_SETTLE_MIN_MS = 75;

/** Returns true when `value` is a valid page-turn animation setting (`none`, `slide`, `curl`). */
export function isPageTurnAnimation(value: unknown): value is PageTurnAnimation {
  return value === "none" || value === "slide" || value === "curl";
}

/** Returns true when the OS/browser requests reduced motion (`prefers-reduced-motion: reduce`). */
export function prefersReducedMotion(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return false;
  }
  try {
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  } catch {
    return false;
  }
}

/** Subscribes to changes in the OS `prefers-reduced-motion: reduce` media query. */
export function subscribeReducedMotion(listener: (reduced: boolean) => void): () => void {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return () => {};
  }
  try {
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const onChange = (event: MediaQueryListEvent) => {
      listener(event.matches);
    };
    mq.addEventListener("change", onChange);
    return () => {
      mq.removeEventListener("change", onChange);
    };
  } catch {
    return () => {};
  }
}

/**
 * Maps a logical reading-order turn (`1` forward, `-1` backward) and book direction
 * (`ltr` / `rtl`) to visual horizontal screen motion:
 * - `+1` = right-to-left visual motion (LTR forward, RTL backward)
 * - `-1` = left-to-right visual motion (LTR backward, RTL forward)
 */
export function resolveVisualTurnDirection(
  turnDirection: 1 | -1,
  readingDirection: "ltr" | "rtl"
): 1 | -1 {
  return readingDirection === "rtl" ? ((-turnDirection) as 1 | -1) : turnDirection;
}

export interface PageTurnPlanInput {
  mode: PageTurnAnimation;
  reducedMotion: boolean;
  isContinuousScroll?: boolean;
  inputKind: "discrete" | "repeat";
  hasClippedPatch?: boolean;
}

export interface PageTurnPlan {
  animate: boolean;
  effectiveMode: PageTurnAnimation;
  durationMs: number;
}

/** Resolves whether a page turn should animate and which mode/duration to run. */
export function resolvePageTurnPlan(input: PageTurnPlanInput): PageTurnPlan {
  if (
    input.mode === "none" ||
    input.reducedMotion ||
    input.isContinuousScroll ||
    input.inputKind === "repeat"
  ) {
    return {
      animate: false,
      effectiveMode: "none",
      durationMs: 0,
    };
  }

  // Deeply zoomed PDFs with clipped viewport patches glide cleanly with Slide instead of distorting UV patches.
  const effectiveMode: PageTurnAnimation =
    input.mode === "curl" && input.hasClippedPatch ? "slide" : input.mode;
  const durationMs =
    effectiveMode === "curl" ? CURL_TURN_DURATION_MS : SLIDE_TURN_DURATION_MS;

  return {
    animate: true,
    effectiveMode,
    durationMs,
  };
}

/** Applies the easing curve for `"slide"` (cubic-out) or `"curl"` (cubic-in-out). */
export function easePageTurn(mode: "slide" | "curl", rawT: number): number {
  const t = Number.isFinite(rawT) ? Math.max(0, Math.min(1, rawT)) : 0;
  if (mode === "slide") {
    const inv = 1 - t;
    return 1 - inv * inv * inv;
  }
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

export interface CurlCylinderInput {
  easedT: number;
  visualDirection: 1 | -1;
  turnDirection: 1 | -1;
  isTwoPage: boolean;
  width: number;
  height: number;
  pointerYFraction?: number;
}

export interface CurlCylinderState {
  sweepT: number;
  axisX: number;
  radius: number;
  tiltRad: number;
  shadowAlpha: number;
  uncurlIncoming: boolean;
}

/**
 * Computes cylindrical curl geometry in local leaf coordinates (`[0, width] x [0, height]`)
 * with exact zero-radius, zero-tilt, zero-shadow endpoints at `easedT = 0` and `easedT = 1`.
 */
export function computeCurlCylinderState(input: CurlCylinderInput): CurlCylinderState {
  const t = Number.isFinite(input.easedT) ? Math.max(0, Math.min(1, input.easedT)) : 0;
  const width = Number.isFinite(input.width) && input.width > 0 ? input.width : 1;
  const height = Number.isFinite(input.height) && input.height > 0 ? input.height : 1;
  const uncurlIncoming = !input.isTwoPage && input.turnDirection < 0;

  // Sweep moves right->left when visualDirection is +1 (or left->right when -1).
  // In single-page backward turns (`uncurlIncoming`), the incoming sheet uncurls back over the
  // outgoing sheet along the same sweep edge progression so endpoints match seamlessly.
  const sweepRightToLeft = input.visualDirection === 1;
  const axisFrac = sweepRightToLeft ? 1 - t : t;
  const axisX = axisFrac * width;

  const envelope = t <= 0 || t >= 1 ? 0 : Math.max(0, Math.sin(Math.PI * t));
  const maxRadius = Math.min(width, height) * (input.isTwoPage ? 0.125 : 0.14);
  const radius = Math.max(0, maxRadius * envelope);
  const baseTilt = input.isTwoPage ? 0.045 : 0.07;
  let tiltMagnitude = baseTilt;
  if (typeof input.pointerYFraction === "number" && Number.isFinite(input.pointerYFraction)) {
    const yFrac = Math.max(0, Math.min(1, input.pointerYFraction));
    const yBias = (0.5 - yFrac) * 2;
    tiltMagnitude = baseTilt + yBias * (input.isTwoPage ? 0.11 : 0.14);
  }
  const rawTilt = tiltMagnitude * envelope * (sweepRightToLeft ? 1 : -1);
  const tiltRad = rawTilt === 0 ? 0 : rawTilt;
  const shadowAlpha = Math.max(0, 0.28 * envelope);

  return {
    sweepT: t,
    axisX,
    radius,
    tiltRad,
    shadowAlpha,
    uncurlIncoming,
  };
}

export interface DragVelocityTracker {
  reset: (x: number, tMs: number) => void;
  push: (x: number, tMs: number) => void;
  getVelocityPxMs: (nowMs?: number) => number;
}

/** Tracks recent pointer X velocity over a short sliding window for flick detection & release momentum. */
export function createDragVelocityTracker(): DragVelocityTracker {
  let samples: Array<{ x: number; t: number }> = [];

  return {
    reset(x: number, tMs: number): void {
      if (!Number.isFinite(x) || !Number.isFinite(tMs)) {
        samples = [];
        return;
      }
      samples = [{ x, t: tMs }];
    },

    push(x: number, tMs: number): void {
      if (!Number.isFinite(x) || !Number.isFinite(tMs)) return;
      if (samples.length > 0 && tMs < samples[samples.length - 1].t) {
        samples = [{ x, t: tMs }];
        return;
      }
      samples.push({ x, t: tMs });
      const cutoff = tMs - DRAG_VELOCITY_WINDOW_MS;
      while (samples.length > 2 && samples[0].t < cutoff) {
        samples.shift();
      }
      if (samples.length > 16) {
        samples = samples.slice(samples.length - 16);
      }
    },

    getVelocityPxMs(nowMs?: number): number {
      if (samples.length < 2) return 0;
      const last = samples[samples.length - 1];
      const checkNow = typeof nowMs === "number" && Number.isFinite(nowMs) ? nowMs : last.t;
      if (checkNow - last.t > DRAG_VELOCITY_STALE_MS) {
        return 0;
      }
      const cutoff = last.t - DRAG_VELOCITY_WINDOW_MS;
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
    },
  };
}

/** Computes the effective drag span and grab offset across single-page and two-page Curl spreads. */
export function computeCurlDragGeometry(input: {
  isTwoPage: boolean;
  visualDirection: 1 | -1;
  frontScreenLeft: number;
  frontWidth: number;
  backScreenLeft?: number;
  backWidth?: number;
  startClientX: number;
}): { spanPx: number; grabOffsetPx: number } {
  const fW = Math.max(160, Number.isFinite(input.frontWidth) ? input.frontWidth : 160);
  const fL = Number.isFinite(input.frontScreenLeft) ? input.frontScreenLeft : 0;
  const startX = Number.isFinite(input.startClientX) ? input.startClientX : fL;
  if (
    input.isTwoPage &&
    typeof input.backScreenLeft === "number" &&
    Number.isFinite(input.backScreenLeft) &&
    typeof input.backWidth === "number" &&
    Number.isFinite(input.backWidth) &&
    input.backWidth > 0
  ) {
    const bW = Math.max(160, input.backWidth);
    const bL = input.backScreenLeft;
    const spanPx = fW + bW;
    const landingEdgeX = input.visualDirection === 1 ? bL : bL + bW;
    const rawOffset =
      input.visualDirection === 1 ? startX - landingEdgeX : landingEdgeX - startX;
    return {
      spanPx,
      grabOffsetPx: Math.max(0, rawOffset),
    };
  }
  const landingEdgeX = input.visualDirection === 1 ? fL : fL + fW;
  const rawOffset =
    input.visualDirection === 1 ? startX - landingEdgeX : landingEdgeX - startX;
  return {
    spanPx: fW,
    grabOffsetPx: Math.max(0, rawOffset),
  };
}

/** Computes the effective drag travel span in pixels for 1:1 Slide or edge-relative Curl tracking. */
export function computeInteractiveTurnSpanPx(input: {
  mode: "slide" | "curl";
  spanPx: number;
  grabOffsetPx?: number;
}): number {
  const safeSpan = Number.isFinite(input.spanPx) && input.spanPx > 0 ? input.spanPx : 160;
  if (input.mode === "slide") {
    return Math.max(160, safeSpan);
  }
  const minCurlSpan = Math.max(160, safeSpan * 0.55);
  const maxCurlSpan = Math.max(160, safeSpan);
  if (typeof input.grabOffsetPx === "number" && Number.isFinite(input.grabOffsetPx)) {
    return Math.max(minCurlSpan, Math.min(maxCurlSpan, input.grabOffsetPx));
  }
  return Math.max(160, safeSpan * 0.85);
}

/** Maps horizontal pointer displacement into normalized `[0, 1]` Slide/Curl turn progress. */
export function computeInteractiveTurnProgress(input: {
  dx: number;
  visualDirection: 1 | -1;
  mode: "slide" | "curl";
  spanPx: number;
  grabOffsetPx?: number;
}): { progress: number; effectiveSpanPx: number } {
  const effectiveSpanPx = computeInteractiveTurnSpanPx(input);
  const safeDx = Number.isFinite(input.dx) ? input.dx : 0;
  const raw = (-input.visualDirection * safeDx) / effectiveSpanPx;
  return {
    progress: Math.max(0, Math.min(1, raw)),
    effectiveSpanPx,
  };
}

/** Decides whether releasing an interactive drag should commit (`true`) or spring back (`false`). */
export function decideInteractiveTurnOutcome(input: {
  progress: number;
  velocityPxMs: number;
  visualDirection: 1 | -1;
  cancelled?: boolean;
}): boolean {
  if (input.cancelled) return false;
  const progress = Number.isFinite(input.progress) ? Math.max(0, Math.min(1, input.progress)) : 0;
  const vel = Number.isFinite(input.velocityPxMs) ? input.velocityPxMs : 0;
  const forwardSpeed = -input.visualDirection * vel;
  if (forwardSpeed <= INTERACTIVE_CANCEL_VELOCITY_PX_MS && progress < 0.85) {
    return false;
  }
  if (progress >= INTERACTIVE_COMMIT_PROGRESS) {
    return true;
  }
  if (forwardSpeed >= INTERACTIVE_COMMIT_VELOCITY_PX_MS && progress >= INTERACTIVE_FLICK_MIN_PROGRESS) {
    return true;
  }
  return false;
}

export interface InteractiveSettleParams {
  durationMs: number;
  startProgress: number;
  targetProgress: 0 | 1;
  initialSlope: number;
}

/** Computes velocity-matched monotonic settle parameters from release progress and speed. */
export function computeInteractiveSettleParams(input: {
  startProgress: number;
  targetProgress: 0 | 1;
  velocityProgressPerMs: number;
  mode: "slide" | "curl";
}): InteractiveSettleParams {
  const startProgress = Number.isFinite(input.startProgress)
    ? Math.max(0, Math.min(1, input.startProgress))
    : 0;
  const targetProgress = input.targetProgress;
  const distance = Math.abs(targetProgress - startProgress);
  if (distance <= 0.001) {
    return {
      durationMs: 0,
      startProgress,
      targetProgress,
      initialSlope: 0,
    };
  }

  const dir = targetProgress > startProgress ? 1 : -1;
  const vel = Number.isFinite(input.velocityProgressPerMs) ? input.velocityProgressPerMs : 0;
  const speedTowardTarget = Math.max(0, vel * dir);
  const baseMax = input.mode === "curl" ? CURL_TURN_DURATION_MS : SLIDE_TURN_DURATION_MS;
  const distDuration = Math.max(110, Math.min(baseMax, baseMax * (0.35 + 0.65 * distance)));

  let durationMs = distDuration;
  if (speedTowardTarget > 0.0004) {
    const velDuration = (2.0 * distance) / speedTowardTarget;
    durationMs = Math.max(INTERACTIVE_SETTLE_MIN_MS, Math.min(distDuration, velDuration));
  }

  const delta = targetProgress - startProgress;
  const rawSlope = (vel * durationMs) / delta;
  const initialSlope = Number.isFinite(rawSlope) ? Math.max(0, Math.min(2.6, rawSlope)) : 0;

  return {
    durationMs,
    startProgress,
    targetProgress,
    initialSlope,
  };
}

/** Evaluates monotonic cubic Hermite settle progress in `[0, 1]` without overshoot. */
export function sampleInteractiveSettle(
  params: Pick<InteractiveSettleParams, "startProgress" | "targetProgress" | "initialSlope">,
  rawU: number
): number {
  const u = Number.isFinite(rawU) ? Math.max(0, Math.min(1, rawU)) : 0;
  const s0 = Number.isFinite(params.initialSlope) ? Math.max(0, Math.min(2.6, params.initialSlope)) : 0;
  const h = (s0 - 2) * u * u * u + (3 - 2 * s0) * u * u + s0 * u;
  const val = params.startProgress + (params.targetProgress - params.startProgress) * h;
  return Math.max(0, Math.min(1, val));
}

export interface PageTurnAnimatorStartConfig {
  durationMs: number;
  onFrame: (rawT: number) => void;
  onFinish: () => void;
  onCancel?: () => void;
}

export interface PageTurnQueuePressureEvent {
  direction: 1 | -1;
  kind: "discrete" | "repeat";
  activeDirection: 1 | -1 | null;
  pendingCount: number;
  reversed: boolean;
}

export interface PageTurnAnimatorOptions {
  now?: () => number;
  requestFrame?: (cb: (ts: number) => void) => number;
  cancelFrame?: (id: number) => void;
}

export interface PageTurnAnimator {
  start: (config: PageTurnAnimatorStartConfig) => Promise<void>;
  accelerate: () => void;
  cut: () => void;
  cancel: () => void;
  handleQueuePressure: (event: PageTurnQueuePressureEvent) => void;
  isActive: () => boolean;
  getState: () => PageTurnAnimatorState;
}

/**
 * Reusable rAF-driven state machine for page-turn animations.
 * Guarantees single-shot cleanup across normal completion, burst acceleration,
 * rapid-input cuts, and external cancellations.
 */
export function createPageTurnAnimator(options: PageTurnAnimatorOptions = {}): PageTurnAnimator {
  const nowFn =
    options.now ??
    (() => (typeof performance !== "undefined" ? performance.now() : Date.now()));
  const requestFrameFn =
    options.requestFrame ??
    ((cb: (ts: number) => void) =>
      typeof requestAnimationFrame === "function"
        ? requestAnimationFrame(cb)
        : (setTimeout(() => cb(nowFn()), 16) as unknown as number));
  const cancelFrameFn =
    options.cancelFrame ??
    ((id: number) => {
      if (typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(id);
      } else {
        clearTimeout(id as unknown as ReturnType<typeof setTimeout>);
      }
    });

  let state: PageTurnAnimatorState = "idle";
  let activeRun: {
    startMs: number;
    durationMs: number;
    lastProgress: number;
    rafId: number | null;
    settled: boolean;
    config: PageTurnAnimatorStartConfig;
    resolve: () => void;
  } | null = null;

  function stopRaf(run: NonNullable<typeof activeRun>): void {
    if (run.rafId !== null) {
      cancelFrameFn(run.rafId);
      run.rafId = null;
    }
  }

  function settleRun(kind: "finish" | "cut" | "cancel"): void {
    const run = activeRun;
    if (!run || run.settled) return;
    run.settled = true;
    activeRun = null;
    state = "idle";
    stopRaf(run);

    try {
      if (kind === "cut") {
        run.config.onFrame(1);
        run.config.onFinish();
      } else if (kind === "finish") {
        run.config.onFinish();
      } else {
        (run.config.onCancel ?? run.config.onFinish)();
      }
    } finally {
      run.resolve();
    }
  }

  function scheduleNextTick(run: NonNullable<typeof activeRun>): void {
    run.rafId = requestFrameFn((ts: number) => {
      if (activeRun !== run || run.settled) return;
      run.rafId = null;
      const elapsed = Math.max(0, ts - run.startMs);
      const rawT =
        run.durationMs > 0 ? Math.max(run.lastProgress, Math.min(1, elapsed / run.durationMs)) : 1;
      run.lastProgress = rawT;
      run.config.onFrame(rawT);
      if (activeRun !== run || run.settled) return;
      if (rawT >= 1) {
        settleRun("finish");
        return;
      }
      scheduleNextTick(run);
    });
  }

  return {
    start(config: PageTurnAnimatorStartConfig): Promise<void> {
      if (activeRun && !activeRun.settled) {
        settleRun("cancel");
      }

      const durationMs =
        Number.isFinite(config.durationMs) && config.durationMs > 0 ? config.durationMs : 0;
      if (durationMs <= 0) {
        state = "idle";
        config.onFrame(1);
        config.onFinish();
        return Promise.resolve();
      }

      return new Promise<void>((resolve) => {
        const run = {
          startMs: nowFn(),
          durationMs,
          lastProgress: 0,
          rafId: null as number | null,
          settled: false,
          config,
          resolve,
        };
        activeRun = run;
        state = "running";
        config.onFrame(0);
        if (activeRun !== run || run.settled) return;
        scheduleNextTick(run);
      });
    },

    accelerate(): void {
      const run = activeRun;
      if (!run || run.settled || state !== "running") return;
      const now = nowFn();
      const elapsed = Math.max(0, now - run.startMs);
      const currentProgress =
        run.durationMs > 0 ? Math.max(run.lastProgress, Math.min(0.99, elapsed / run.durationMs)) : 1;
      const remaining = Math.max(0, run.durationMs * (1 - currentProgress));
      const accelRemaining = Math.min(remaining / BURST_ACCEL_FACTOR, BURST_ACCEL_MAX_REMAINING_MS);
      if (accelRemaining <= 16) {
        settleRun("cut");
        return;
      }
      // Re-anchor `startMs` + `durationMs` so `progress` remains strictly monotonic without jumping.
      const nextTotalDuration = accelRemaining / Math.max(0.01, 1 - currentProgress);
      run.durationMs = nextTotalDuration;
      run.startMs = now - currentProgress * nextTotalDuration;
      run.lastProgress = currentProgress;
      state = "accelerated";
    },

    cut(): void {
      settleRun("cut");
    },

    cancel(): void {
      settleRun("cancel");
    },

    handleQueuePressure(event: PageTurnQueuePressureEvent): void {
      if (!activeRun || activeRun.settled) return;
      if (event.reversed || event.kind === "repeat" || event.pendingCount >= 2) {
        settleRun("cut");
      } else if (event.pendingCount >= 1) {
        this.accelerate();
      }
    },

    isActive(): boolean {
      return activeRun !== null && !activeRun.settled;
    },

    getState(): PageTurnAnimatorState {
      return state;
    },
  };
}

// =============================================================================
// GPU-Composited DOM Transition Runners (CBZ, EPUB FXL, EPUB Reflow, PDF 2D)
// =============================================================================

export interface DomSlideFrameParams {
  outgoingEl: HTMLElement | null;
  incomingEl: HTMLElement | null;
  travelPx: number;
  visualDirection: 1 | -1;
  easedT: number;
}

/** Updates GPU `translate3d` offsets on outgoing and incoming DOM layers during a Slide turn. */
export function applyDomSlideFrame(params: DomSlideFrameParams): void {
  const { outgoingEl, incomingEl, travelPx, visualDirection, easedT } = params;
  const outOffset = -visualDirection * travelPx * easedT;
  const inOffset = visualDirection * travelPx * (1 - easedT);
  if (outgoingEl) {
    outgoingEl.style.transform = `translate3d(${outOffset.toFixed(2)}px, 0, 0)`;
  }
  if (incomingEl) {
    incomingEl.style.transform = `translate3d(${inOffset.toFixed(2)}px, 0, 0)`;
  }
}

export interface DomCurlOverlayHandles {
  curlEdgeEl: HTMLDivElement;
  shadowEl: HTMLDivElement;
  sheenEl: HTMLDivElement;
  cleanup: () => void;
}

/** Creates transient pointer-inert curl highlight & shadow layers inside `hostEl`. */
export function createDomCurlOverlays(hostEl: HTMLElement): DomCurlOverlayHandles {
  const shadowEl = document.createElement("div");
  shadowEl.className = "page-turn-curl-shadow";
  shadowEl.setAttribute("aria-hidden", "true");

  const curlEdgeEl = document.createElement("div");
  curlEdgeEl.className = "page-turn-curl-edge";
  curlEdgeEl.setAttribute("aria-hidden", "true");

  const sheenEl = document.createElement("div");
  sheenEl.className = "page-turn-two-page-sheen";
  sheenEl.setAttribute("aria-hidden", "true");

  hostEl.append(shadowEl, curlEdgeEl, sheenEl);

  return {
    curlEdgeEl,
    shadowEl,
    sheenEl,
    cleanup: () => {
      shadowEl.remove();
      curlEdgeEl.remove();
      sheenEl.remove();
    },
  };
}

export interface DomSingleCurlFrameParams {
  topEl: HTMLElement;
  curlEdgeEl: HTMLElement;
  shadowEl: HTMLElement;
  width: number;
  visualDirection: 1 | -1;
  uncurlIncoming: boolean;
  easedT: number;
}

/**
 * Animates a GPU-composited single-page peel curl using `clip-path` on `topEl`
 * plus translated curl-lip and cast-shadow overlays.
 */
export function applyDomSingleCurlFrame(params: DomSingleCurlFrameParams): void {
  const { topEl, curlEdgeEl, shadowEl, width, visualDirection, uncurlIncoming, easedT } = params;
  const safeW = Math.max(1, width);
  const t = Math.max(0, Math.min(1, easedT));
  const envelope = t <= 0 || t >= 1 ? 0 : Math.max(0, Math.sin(Math.PI * t));

  const seamOnRightToLeft = visualDirection === 1;
  const seamX = (seamOnRightToLeft ? 1 - t : t) * safeW;
  const clipRightSide = seamOnRightToLeft !== uncurlIncoming;

  if (clipRightSide) {
    const rightInset = Math.max(0, safeW - seamX);
    topEl.style.clipPath = `inset(0px ${rightInset.toFixed(2)}px 0px 0px)`;
  } else {
    const leftInset = Math.max(0, seamX);
    topEl.style.clipPath = `inset(0px 0px 0px ${leftInset.toFixed(2)}px)`;
  }

  const flapW = Math.min(72, safeW * 0.14) * envelope;
  const shadowW = Math.min(84, safeW * 0.16) * envelope;

  // Curled lip always sits on the paper side of the seam; shadow falls onto the exposed sheet side.
  if (clipRightSide) {
    curlEdgeEl.style.display = flapW > 0.5 ? "block" : "none";
    curlEdgeEl.style.width = `${flapW.toFixed(2)}px`;
    curlEdgeEl.style.transform = `translate3d(${(seamX - flapW).toFixed(2)}px, 0, 0)`;
    curlEdgeEl.dataset.side = "right";
    curlEdgeEl.style.opacity = `${Math.min(1, envelope * 1.15).toFixed(3)}`;

    shadowEl.style.display = shadowW > 0.5 ? "block" : "none";
    shadowEl.style.width = `${shadowW.toFixed(2)}px`;
    shadowEl.style.transform = `translate3d(${seamX.toFixed(2)}px, 0, 0)`;
    shadowEl.dataset.side = "right";
    shadowEl.style.opacity = `${(0.34 * envelope).toFixed(3)}`;
  } else {
    curlEdgeEl.style.display = flapW > 0.5 ? "block" : "none";
    curlEdgeEl.style.width = `${flapW.toFixed(2)}px`;
    curlEdgeEl.style.transform = `translate3d(${seamX.toFixed(2)}px, 0, 0)`;
    curlEdgeEl.dataset.side = "left";
    curlEdgeEl.style.opacity = `${Math.min(1, envelope * 1.15).toFixed(3)}`;

    shadowEl.style.display = shadowW > 0.5 ? "block" : "none";
    shadowEl.style.width = `${shadowW.toFixed(2)}px`;
    shadowEl.style.transform = `translate3d(${(seamX - shadowW).toFixed(2)}px, 0, 0)`;
    shadowEl.dataset.side = "left";
    shadowEl.style.opacity = `${(0.34 * envelope).toFixed(3)}`;
  }
}

export interface DomCurlSlotRect {
  el: HTMLElement;
  left: number;
  width: number;
}

export interface DomMultiSlotCurlFrameParams {
  outgoingSlots: DomCurlSlotRect[];
  incomingSlots: DomCurlSlotRect[];
  curlEdgeEl: HTMLElement;
  shadowEl: HTMLElement;
  sheetWidth: number;
  spineX: number;
  isTwoPage: boolean;
  visualDirection: 1 | -1;
  uncurlIncoming: boolean;
  easedT: number;
}

/**
 * Computes CSS `clip-path: inset(...)` horizontal trim in a slot's local coordinates
 * given a sheet-space sweep seam `seamX`.
 */
export function computeSlotLocalClipInset(
  slotLeft: number,
  slotWidth: number,
  seamX: number,
  clipRightSide: boolean
): { leftInset: number; rightInset: number } {
  const safeW = Math.max(0, slotWidth);
  if (safeW <= 0) {
    return { leftInset: 0, rightInset: 0 };
  }
  if (clipRightSide) {
    return {
      leftInset: 0,
      rightInset: Math.max(0, Math.min(safeW, slotLeft + safeW - seamX)),
    };
  }
  return {
    leftInset: Math.max(0, Math.min(safeW, seamX - slotLeft)),
    rightInset: 0,
  };
}

function applyClipToCurlSlots(
  slots: readonly DomCurlSlotRect[],
  seamX: number,
  clipRightSide: boolean,
  zIndex: string
): void {
  for (const slot of slots) {
    slot.el.style.zIndex = zIndex;
    const { leftInset, rightInset } = computeSlotLocalClipInset(
      slot.left,
      slot.width,
      seamX,
      clipRightSide
    );
    if (leftInset <= 0.01 && rightInset <= 0.01) {
      slot.el.style.clipPath = "";
    } else {
      slot.el.style.clipPath = `inset(0px ${rightInset.toFixed(2)}px 0px ${leftInset.toFixed(2)}px)`;
    }
  }
}

function clearClipFromCurlSlots(slots: readonly DomCurlSlotRect[], zIndex: string): void {
  for (const slot of slots) {
    slot.el.style.zIndex = zIndex;
    slot.el.style.clipPath = "";
  }
}

function positionCurlSeamOverlays(
  curlEdgeEl: HTMLElement,
  shadowEl: HTMLElement,
  seamX: number,
  flapW: number,
  shadowW: number,
  envelope: number,
  clipRightSide: boolean
): void {
  const showFlap = flapW > 0.5 && envelope > 0.01;
  const showShadow = shadowW > 0.5 && envelope > 0.01;
  if (clipRightSide) {
    curlEdgeEl.style.display = showFlap ? "block" : "none";
    curlEdgeEl.style.width = `${flapW.toFixed(2)}px`;
    curlEdgeEl.style.transform = `translate3d(${(seamX - flapW).toFixed(2)}px, 0, 0)`;
    curlEdgeEl.dataset.side = "right";
    curlEdgeEl.style.opacity = `${Math.min(1, envelope * 1.15).toFixed(3)}`;

    shadowEl.style.display = showShadow ? "block" : "none";
    shadowEl.style.width = `${shadowW.toFixed(2)}px`;
    shadowEl.style.transform = `translate3d(${seamX.toFixed(2)}px, 0, 0)`;
    shadowEl.dataset.side = "right";
    shadowEl.style.opacity = `${(0.32 * envelope).toFixed(3)}`;
  } else {
    curlEdgeEl.style.display = showFlap ? "block" : "none";
    curlEdgeEl.style.width = `${flapW.toFixed(2)}px`;
    curlEdgeEl.style.transform = `translate3d(${seamX.toFixed(2)}px, 0, 0)`;
    curlEdgeEl.dataset.side = "left";
    curlEdgeEl.style.opacity = `${Math.min(1, envelope * 1.15).toFixed(3)}`;

    shadowEl.style.display = showShadow ? "block" : "none";
    shadowEl.style.width = `${shadowW.toFixed(2)}px`;
    shadowEl.style.transform = `translate3d(${(seamX - shadowW).toFixed(2)}px, 0, 0)`;
    shadowEl.dataset.side = "left";
    shadowEl.style.opacity = `${(0.32 * envelope).toFixed(3)}`;
  }
}

/**
 * Animates a spine-synchronized Curl transition across single or multi-slot reflowable
 * spreads (1->1, 1->2, 2->1, or 2->2) using sheet-space clip seams with zero iframe reparenting.
 */
export function applyDomMultiSlotCurlFrame(params: DomMultiSlotCurlFrameParams): void {
  const {
    outgoingSlots,
    incomingSlots,
    curlEdgeEl,
    shadowEl,
    sheetWidth,
    spineX,
    isTwoPage,
    visualDirection,
    uncurlIncoming,
    easedT,
  } = params;

  const safeW = Math.max(1, sheetWidth);
  const t = Math.max(0, Math.min(1, easedT));
  const envelope = t <= 0 || t >= 1 ? 0 : Math.max(0, Math.sin(Math.PI * t));
  const flapW = Math.min(72, safeW * 0.12) * envelope;
  const shadowW = Math.min(84, safeW * 0.14) * envelope;

  if (!isTwoPage) {
    const seamOnRightToLeft = visualDirection === 1;
    const seamX = (seamOnRightToLeft ? 1 - t : t) * safeW;
    const clipRightSide = seamOnRightToLeft !== uncurlIncoming;
    const topSlots = uncurlIncoming ? incomingSlots : outgoingSlots;
    const bottomSlots = uncurlIncoming ? outgoingSlots : incomingSlots;
    clearClipFromCurlSlots(bottomSlots, "1");
    applyClipToCurlSlots(topSlots, seamX, clipRightSide, "2");
    positionCurlSeamOverlays(
      curlEdgeEl,
      shadowEl,
      seamX,
      flapW,
      shadowW,
      envelope,
      clipRightSide
    );
    return;
  }

  const turningRightToLeft = visualDirection === 1;
  const safeSpineX = Math.max(0, Math.min(safeW, spineX));
  const leftW = Math.max(1, safeSpineX);
  const rightW = Math.max(1, safeW - safeSpineX);

  if (t <= 0.5) {
    const phase = t * 2;
    const seamX = turningRightToLeft ? safeW - phase * rightW : phase * leftW;
    clearClipFromCurlSlots(incomingSlots, "1");
    applyClipToCurlSlots(outgoingSlots, seamX, turningRightToLeft, "2");
    positionCurlSeamOverlays(
      curlEdgeEl,
      shadowEl,
      seamX,
      flapW,
      shadowW,
      envelope,
      turningRightToLeft
    );
  } else {
    const phase = (t - 0.5) * 2;
    const seamX = turningRightToLeft
      ? safeSpineX * (1 - phase)
      : safeSpineX + rightW * phase;
    clearClipFromCurlSlots(outgoingSlots, "1");
    applyClipToCurlSlots(incomingSlots, seamX, !turningRightToLeft, "2");
    positionCurlSeamOverlays(
      curlEdgeEl,
      shadowEl,
      seamX,
      flapW,
      shadowW,
      envelope,
      !turningRightToLeft
    );
  }
}

export interface DomTwoPageCurlFrameParams {
  outgoingEl: HTMLElement;
  incomingEl: HTMLElement;
  outLeft: HTMLElement | null;
  outRight: HTMLElement | null;
  inLeft: HTMLElement | null;
  inRight: HTMLElement | null;
  shadowEl: HTMLElement;
  sheenEl: HTMLElement;
  visualDirection: 1 | -1;
  easedT: number;
  spineX: number;
  width: number;
}

/**
 * Animates a two-page spread fold across the center spine with zero iframe reparenting:
 * Phase 1 (`0..0.5`) folds the outgoing leaf to `90deg` revealing the incoming under-half;
 * Phase 2 (`0.5..1`) swaps container z-index at the edge-on midpoint and unfolds the incoming leaf to `0deg`.
 */
export function applyDomTwoPageCurlFrame(params: DomTwoPageCurlFrameParams): void {
  const {
    outgoingEl,
    incomingEl,
    outLeft,
    outRight,
    inLeft,
    inRight,
    shadowEl,
    sheenEl,
    visualDirection,
    easedT,
    spineX,
    width,
  } = params;

  const t = Math.max(0, Math.min(1, easedT));
  const turningRightToLeft = visualDirection === 1;
  const safeSpineX = Math.max(0, Math.min(width, spineX));
  const leftW = safeSpineX;
  const rightW = Math.max(1, width - safeSpineX);

  // When a shared 2-column reflowable container holds both pages in one element (no separate
  // left/right DOM halves), run a spine-synchronized 2-phase peel & uncurl with clip-path.
  if (!outLeft || !outRight || !inLeft || !inRight) {
    const envelope = t <= 0 || t >= 1 ? 0 : Math.max(0, Math.sin(Math.PI * t));
    const flapW = Math.min(64, width * 0.1) * envelope;
    const shadowW = Math.min(76, width * 0.12) * envelope;
    if (t <= 0.5) {
      const phase = t * 2;
      outgoingEl.style.zIndex = "2";
      incomingEl.style.zIndex = "1";
      incomingEl.style.clipPath = "";
      const seamX = turningRightToLeft
        ? width - phase * rightW
        : phase * leftW;
      if (turningRightToLeft) {
        outgoingEl.style.clipPath = `inset(0px ${Math.max(0, width - seamX).toFixed(2)}px 0px 0px)`;
        sheenEl.style.display = flapW > 0.5 ? "block" : "none";
        sheenEl.style.width = `${flapW.toFixed(2)}px`;
        sheenEl.style.transform = `translate3d(${(seamX - flapW).toFixed(2)}px, 0, 0)`;
        sheenEl.style.opacity = `${(0.85 * Math.min(1, envelope * 1.1)).toFixed(3)}`;
        shadowEl.style.display = shadowW > 0.5 ? "block" : "none";
        shadowEl.style.width = `${shadowW.toFixed(2)}px`;
        shadowEl.style.transform = `translate3d(${seamX.toFixed(2)}px, 0, 0)`;
        shadowEl.dataset.side = "right";
        shadowEl.style.opacity = `${(0.32 * envelope).toFixed(3)}`;
      } else {
        outgoingEl.style.clipPath = `inset(0px 0px 0px ${Math.max(0, seamX).toFixed(2)}px)`;
        sheenEl.style.display = flapW > 0.5 ? "block" : "none";
        sheenEl.style.width = `${flapW.toFixed(2)}px`;
        sheenEl.style.transform = `translate3d(${seamX.toFixed(2)}px, 0, 0)`;
        sheenEl.style.opacity = `${(0.85 * Math.min(1, envelope * 1.1)).toFixed(3)}`;
        shadowEl.style.display = shadowW > 0.5 ? "block" : "none";
        shadowEl.style.width = `${shadowW.toFixed(2)}px`;
        shadowEl.style.transform = `translate3d(${(seamX - shadowW).toFixed(2)}px, 0, 0)`;
        shadowEl.dataset.side = "left";
        shadowEl.style.opacity = `${(0.32 * envelope).toFixed(3)}`;
      }
    } else {
      const phase = (t - 0.5) * 2;
      outgoingEl.style.zIndex = "1";
      incomingEl.style.zIndex = "2";
      outgoingEl.style.clipPath = "";
      const seamX = turningRightToLeft
        ? safeSpineX * (1 - phase)
        : safeSpineX + rightW * phase;
      if (turningRightToLeft) {
        incomingEl.style.clipPath = `inset(0px 0px 0px ${Math.max(0, seamX).toFixed(2)}px)`;
        sheenEl.style.display = flapW > 0.5 ? "block" : "none";
        sheenEl.style.width = `${flapW.toFixed(2)}px`;
        sheenEl.style.transform = `translate3d(${seamX.toFixed(2)}px, 0, 0)`;
        sheenEl.style.opacity = `${(0.85 * Math.min(1, envelope * 1.1)).toFixed(3)}`;
        shadowEl.style.display = shadowW > 0.5 ? "block" : "none";
        shadowEl.style.width = `${shadowW.toFixed(2)}px`;
        shadowEl.style.transform = `translate3d(${(seamX - shadowW).toFixed(2)}px, 0, 0)`;
        shadowEl.dataset.side = "left";
        shadowEl.style.opacity = `${(0.32 * envelope).toFixed(3)}`;
      } else {
        incomingEl.style.clipPath = `inset(0px ${Math.max(0, width - seamX).toFixed(2)}px 0px 0px)`;
        sheenEl.style.display = flapW > 0.5 ? "block" : "none";
        sheenEl.style.width = `${flapW.toFixed(2)}px`;
        sheenEl.style.transform = `translate3d(${(seamX - flapW).toFixed(2)}px, 0, 0)`;
        sheenEl.style.opacity = `${(0.85 * Math.min(1, envelope * 1.1)).toFixed(3)}`;
        shadowEl.style.display = shadowW > 0.5 ? "block" : "none";
        shadowEl.style.width = `${shadowW.toFixed(2)}px`;
        shadowEl.style.transform = `translate3d(${seamX.toFixed(2)}px, 0, 0)`;
        shadowEl.dataset.side = "right";
        shadowEl.style.opacity = `${(0.32 * envelope).toFixed(3)}`;
      }
    }
    return;
  }

  if (t <= 0.5) {
    const phase = t * 2;
    outgoingEl.style.zIndex = "2";
    incomingEl.style.zIndex = "1";

    const angle = turningRightToLeft ? -phase * 90 : phase * 90;
    const tiltDeg = (turningRightToLeft ? -1.6 : 1.6) * Math.sin(Math.PI * phase);
    const activeLeaf = turningRightToLeft ? outRight : outLeft;
    const flatOutLeaf = turningRightToLeft ? outLeft : outRight;
    const activeInLeaf = turningRightToLeft ? inLeft : inRight;
    const revealedInLeaf = turningRightToLeft ? inRight : inLeft;

    if (flatOutLeaf) {
      flatOutLeaf.style.visibility = "visible";
      flatOutLeaf.style.transform = "";
      flatOutLeaf.style.transformOrigin = "";
    }
    if (activeLeaf) {
      activeLeaf.style.visibility = "visible";
      activeLeaf.style.transformOrigin = turningRightToLeft ? "left center" : "right center";
      activeLeaf.style.transform = `perspective(1500px) rotateY(${angle.toFixed(2)}deg) skewY(${tiltDeg.toFixed(2)}deg)`;
    }
    if (activeInLeaf) {
      activeInLeaf.style.visibility = "visible";
      activeInLeaf.style.transform = "";
      activeInLeaf.style.transformOrigin = "";
    }
    if (revealedInLeaf) {
      revealedInLeaf.style.visibility = "visible";
      revealedInLeaf.style.transform = "";
      revealedInLeaf.style.transformOrigin = "";
    }

    const activeLeafW = turningRightToLeft ? rightW : leftW;
    const movingEdgeX = turningRightToLeft
      ? safeSpineX + activeLeafW * Math.cos((phase * Math.PI) / 2)
      : safeSpineX - activeLeafW * Math.cos((phase * Math.PI) / 2);
    const shadowW = Math.max(12, activeLeafW * (0.22 + 0.28 * phase));
    shadowEl.style.display = "block";
    shadowEl.style.width = `${shadowW.toFixed(2)}px`;
    shadowEl.style.transform = `translate3d(${(turningRightToLeft ? safeSpineX : safeSpineX - shadowW).toFixed(2)}px, 0, 0)`;
    shadowEl.dataset.side = turningRightToLeft ? "right" : "left";
    shadowEl.style.opacity = `${(0.28 * Math.sin(Math.PI * 0.5 * phase)).toFixed(3)}`;

    const sheenW = Math.min(56, activeLeafW * 0.14) * Math.sin(Math.PI * 0.5 * phase);
    sheenEl.style.display = sheenW > 2 ? "block" : "none";
    sheenEl.style.width = `${sheenW.toFixed(2)}px`;
    sheenEl.style.transform = `translate3d(${(turningRightToLeft ? movingEdgeX - sheenW : movingEdgeX).toFixed(2)}px, 0, 0)`;
    sheenEl.style.opacity = `${(0.75 * Math.sin(Math.PI * 0.5 * phase)).toFixed(3)}`;
  } else {
    const phase = (t - 0.5) * 2;
    outgoingEl.style.zIndex = "1";
    incomingEl.style.zIndex = "2";

    const angle = turningRightToLeft ? (1 - phase) * 90 : -(1 - phase) * 90;
    const remain = 1 - phase;
    const tiltDeg = (turningRightToLeft ? 1.6 : -1.6) * Math.sin(Math.PI * remain);
    const hiddenOutLeaf = turningRightToLeft ? outRight : outLeft;
    const underOutLeaf = turningRightToLeft ? outLeft : outRight;
    const landingInLeaf = turningRightToLeft ? inLeft : inRight;
    const flatInLeaf = turningRightToLeft ? inRight : inLeft;

    if (hiddenOutLeaf) {
      hiddenOutLeaf.style.visibility = "hidden";
      hiddenOutLeaf.style.transform = "";
      hiddenOutLeaf.style.transformOrigin = "";
    }
    if (underOutLeaf) {
      underOutLeaf.style.visibility = "visible";
      underOutLeaf.style.transform = "";
      underOutLeaf.style.transformOrigin = "";
    }
    if (flatInLeaf) {
      flatInLeaf.style.visibility = "visible";
      flatInLeaf.style.transform = "";
      flatInLeaf.style.transformOrigin = "";
    }
    if (landingInLeaf) {
      landingInLeaf.style.visibility = "visible";
      landingInLeaf.style.transformOrigin = turningRightToLeft ? "right center" : "left center";
      landingInLeaf.style.transform = `perspective(1500px) rotateY(${angle.toFixed(2)}deg) skewY(${tiltDeg.toFixed(2)}deg)`;
    }

    const landingLeafW = turningRightToLeft ? leftW : rightW;
    const movingEdgeX = turningRightToLeft
      ? safeSpineX - landingLeafW * Math.sin((phase * Math.PI) / 2)
      : safeSpineX + landingLeafW * Math.sin((phase * Math.PI) / 2);
    const shadowW = Math.max(12, landingLeafW * (0.22 + 0.28 * remain));
    shadowEl.style.display = remain > 0.01 ? "block" : "none";
    shadowEl.style.width = `${shadowW.toFixed(2)}px`;
    shadowEl.style.transform = `translate3d(${(turningRightToLeft ? safeSpineX - shadowW : safeSpineX).toFixed(2)}px, 0, 0)`;
    shadowEl.dataset.side = turningRightToLeft ? "left" : "right";
    shadowEl.style.opacity = `${(0.28 * Math.sin(Math.PI * 0.5 * remain)).toFixed(3)}`;

    const sheenW = Math.min(56, landingLeafW * 0.14) * Math.sin(Math.PI * 0.5 * remain);
    sheenEl.style.display = sheenW > 2 && remain > 0.01 ? "block" : "none";
    sheenEl.style.width = `${sheenW.toFixed(2)}px`;
    sheenEl.style.transform = `translate3d(${(turningRightToLeft ? movingEdgeX : movingEdgeX - sheenW).toFixed(2)}px, 0, 0)`;
    sheenEl.style.opacity = `${(0.75 * Math.sin(Math.PI * 0.5 * remain)).toFixed(3)}`;
  }
}

export interface DomBookCoverCurlFrameParams {
  mode: "open" | "close";
  outgoingEl: HTMLElement;
  incomingEl: HTMLElement;
  outLeft: HTMLElement | null;
  outRight: HTMLElement | null;
  inLeft: HTMLElement | null;
  inRight: HTMLElement | null;
  shadowEl: HTMLElement;
  sheenEl: HTMLElement;
  visualDirection: 1 | -1;
  easedT: number;
  outWidth: number;
  inWidth: number;
  spreadSpineX: number;
}

/**
 * Animates a DOM-fallback book-opening (`1->2`) or book-closing (`2->1`) curl
 * while gliding the book horizontally so it remains smoothly centered throughout.
 */
export function applyDomBookCoverCurlFrame(params: DomBookCoverCurlFrameParams): void {
  const {
    mode,
    outgoingEl,
    incomingEl,
    outLeft,
    outRight,
    inLeft,
    inRight,
    shadowEl,
    sheenEl,
    visualDirection,
    easedT,
    outWidth,
    inWidth,
    spreadSpineX,
  } = params;

  const t = Math.max(0, Math.min(1, easedT));
  const slideU = Math.max(0, Math.min(1, (t - 0.15) / 0.85));
  const slideSmooth = slideU * slideU * (3 - 2 * slideU);
  const slideT = Math.pow(slideSmooth, 1.5);
  const turningRightToLeft = visualDirection === 1;
  const safeOutW = Math.max(1, outWidth);
  const safeInW = Math.max(1, inWidth);
  const alignLeft = (safeInW - safeOutW) * 0.5;

  const outSpineInInFrame =
    mode === "open"
      ? alignLeft + (turningRightToLeft ? 0 : safeOutW)
      : alignLeft + spreadSpineX;
  const inSpineInInFrame =
    mode === "open"
      ? spreadSpineX
      : turningRightToLeft
        ? safeInW
        : 0;

  const currentSpineX = outSpineInInFrame + (inSpineInInFrame - outSpineInInFrame) * slideT;
  const outShiftX = currentSpineX - outSpineInInFrame;
  const inShiftX = currentSpineX - inSpineInInFrame;

  const leafW =
    mode === "open"
      ? turningRightToLeft
        ? Math.max(1, safeInW - spreadSpineX)
        : Math.max(1, spreadSpineX)
      : turningRightToLeft
        ? Math.max(1, safeOutW - spreadSpineX)
        : Math.max(1, spreadSpineX);

  if (mode === "open") {
    incomingEl.style.visibility = "visible";
    incomingEl.style.transform = "";
    incomingEl.style.transformOrigin = "";
    const inStaticLeaf = turningRightToLeft ? inRight : inLeft;
    const inLandingLeaf = turningRightToLeft ? inLeft : inRight;
    if (inStaticLeaf) {
      inStaticLeaf.style.visibility = "visible";
      inStaticLeaf.style.transformOrigin = "";
      inStaticLeaf.style.transform = `translate3d(${inShiftX.toFixed(2)}px, 0, 0)`;
    }

    if (t <= 0.5) {
      const phase = t * 2;
      outgoingEl.style.zIndex = "2";
      incomingEl.style.zIndex = "1";
      outgoingEl.style.visibility = "visible";
      const angle = turningRightToLeft ? -phase * 90 : phase * 90;
      const tiltDeg = (turningRightToLeft ? -1.4 : 1.4) * Math.sin(Math.PI * phase);
      outgoingEl.style.transformOrigin = turningRightToLeft ? "left center" : "right center";
      outgoingEl.style.transform = `translate3d(${outShiftX.toFixed(2)}px, 0, 0) perspective(1500px) rotateY(${angle.toFixed(2)}deg) skewY(${tiltDeg.toFixed(2)}deg)`;
      if (inLandingLeaf) {
        inLandingLeaf.style.visibility = "hidden";
      }

      const movingEdgeX = turningRightToLeft
        ? currentSpineX + safeOutW * Math.cos((phase * Math.PI) / 2)
        : currentSpineX - safeOutW * Math.cos((phase * Math.PI) / 2);
      const shadowW = Math.max(12, safeOutW * (0.22 + 0.28 * phase));
      shadowEl.style.display = phase > 0.01 ? "block" : "none";
      shadowEl.style.width = `${shadowW.toFixed(2)}px`;
      shadowEl.style.transform = `translate3d(${(turningRightToLeft ? currentSpineX : currentSpineX - shadowW).toFixed(2)}px, 0, 0)`;
      shadowEl.dataset.side = turningRightToLeft ? "right" : "left";
      shadowEl.style.opacity = `${(0.28 * Math.sin(Math.PI * 0.5 * phase)).toFixed(3)}`;

      const sheenW = Math.min(56, safeOutW * 0.14) * Math.sin(Math.PI * 0.5 * phase);
      sheenEl.style.display = sheenW > 2 ? "block" : "none";
      sheenEl.style.width = `${sheenW.toFixed(2)}px`;
      sheenEl.style.transform = `translate3d(${(turningRightToLeft ? movingEdgeX - sheenW : movingEdgeX).toFixed(2)}px, 0, 0)`;
      sheenEl.style.opacity = `${(0.75 * Math.sin(Math.PI * 0.5 * phase)).toFixed(3)}`;
    } else {
      const phase = (t - 0.5) * 2;
      const remain = 1 - phase;
      outgoingEl.style.zIndex = "1";
      incomingEl.style.zIndex = "2";
      outgoingEl.style.visibility = "hidden";
      const angle = turningRightToLeft ? remain * 90 : -remain * 90;
      const tiltDeg = (turningRightToLeft ? 1.4 : -1.4) * Math.sin(Math.PI * remain);
      if (inLandingLeaf) {
        inLandingLeaf.style.visibility = "visible";
        inLandingLeaf.style.transformOrigin = turningRightToLeft ? "right center" : "left center";
        inLandingLeaf.style.transform = `translate3d(${inShiftX.toFixed(2)}px, 0, 0) perspective(1500px) rotateY(${angle.toFixed(2)}deg) skewY(${tiltDeg.toFixed(2)}deg)`;
      }
      shadowEl.style.display = "none";
      const landingW = turningRightToLeft ? spreadSpineX : Math.max(1, safeInW - spreadSpineX);
      const movingEdgeX = turningRightToLeft
        ? currentSpineX - landingW * Math.sin((phase * Math.PI) / 2)
        : currentSpineX + landingW * Math.sin((phase * Math.PI) / 2);
      const sheenW = Math.min(56, landingW * 0.14) * Math.sin(Math.PI * 0.5 * remain);
      sheenEl.style.display = sheenW > 2 && remain > 0.01 ? "block" : "none";
      sheenEl.style.width = `${sheenW.toFixed(2)}px`;
      sheenEl.style.transform = `translate3d(${(turningRightToLeft ? movingEdgeX : movingEdgeX - sheenW).toFixed(2)}px, 0, 0)`;
      sheenEl.style.opacity = `${(0.75 * Math.sin(Math.PI * 0.5 * remain)).toFixed(3)}`;
    }
    return;
  }

  // Book closing (2 -> 1)
  outgoingEl.style.visibility = "visible";
  outgoingEl.style.transform = "";
  outgoingEl.style.transformOrigin = "";
  const outStaticLeaf = turningRightToLeft ? outLeft : outRight;
  const outTurningLeaf = turningRightToLeft ? outRight : outLeft;
  if (outStaticLeaf) {
    outStaticLeaf.style.visibility = "visible";
    outStaticLeaf.style.transformOrigin = "";
    outStaticLeaf.style.transform = `translate3d(${outShiftX.toFixed(2)}px, 0, 0)`;
  }

  if (t <= 0.5) {
    const phase = t * 2;
    outgoingEl.style.zIndex = "2";
    incomingEl.style.zIndex = "1";
    incomingEl.style.visibility = "hidden";
    const angle = turningRightToLeft ? -phase * 90 : phase * 90;
    const tiltDeg = (turningRightToLeft ? -1.4 : 1.4) * Math.sin(Math.PI * phase);
    if (outTurningLeaf) {
      outTurningLeaf.style.visibility = "visible";
      outTurningLeaf.style.transformOrigin = turningRightToLeft ? "left center" : "right center";
      outTurningLeaf.style.transform = `translate3d(${outShiftX.toFixed(2)}px, 0, 0) perspective(1500px) rotateY(${angle.toFixed(2)}deg) skewY(${tiltDeg.toFixed(2)}deg)`;
    }
    shadowEl.style.display = "none";
    sheenEl.style.display = "none";
  } else {
    const phase = (t - 0.5) * 2;
    const remain = 1 - phase;
    outgoingEl.style.zIndex = "1";
    incomingEl.style.zIndex = "2";
    if (outTurningLeaf) {
      outTurningLeaf.style.visibility = "hidden";
    }
    const angle = turningRightToLeft ? remain * 90 : -remain * 90;
    const tiltDeg = (turningRightToLeft ? 1.4 : -1.4) * Math.sin(Math.PI * remain);
    incomingEl.style.visibility = "visible";
    incomingEl.style.transformOrigin = turningRightToLeft ? "right center" : "left center";
    incomingEl.style.transform = `translate3d(${inShiftX.toFixed(2)}px, 0, 0) perspective(1500px) rotateY(${angle.toFixed(2)}deg) skewY(${tiltDeg.toFixed(2)}deg)`;

    const localSpineX = turningRightToLeft ? safeInW : 0;
    const shadowW = Math.max(12, leafW * (0.22 + 0.28 * remain));
    shadowEl.style.display = remain > 0.01 ? "block" : "none";
    shadowEl.style.width = `${shadowW.toFixed(2)}px`;
    shadowEl.style.transform = `translate3d(${(turningRightToLeft ? localSpineX - shadowW : localSpineX).toFixed(2)}px, 0, 0)`;
    shadowEl.dataset.side = turningRightToLeft ? "left" : "right";
    shadowEl.style.opacity = `${(0.28 * Math.sin(Math.PI * 0.5 * remain)).toFixed(3)}`;
    sheenEl.style.display = "none";
  }
}

export interface ReflowSlideGutterOffsets {
  outOffset: number;
  inOffset: number;
}

/**
 * Computes horizontal gutter offsets relative to `sheetEl`'s center spine
 * for a same-chapter Slide translating an iframe from `prevTx` to `nextTx`.
 */
export function computeReflowSameChapterSlideGutterOffsets(
  prevTx: number,
  nextTx: number,
  currentTx: number
): ReflowSlideGutterOffsets {
  return {
    outOffset: currentTx - prevTx,
    inOffset: currentTx - nextTx,
  };
}

export interface ReflowSlideGutterOverlayHandles {
  update: (outOffsetPx: number, inOffsetPx: number) => void;
  cleanup: () => void;
}

/**
 * Creates transient moving center-gutter strips attached to the outgoing and incoming
 * spreads during reflowable EPUB Slide animations so the book spine slides with the text.
 */
export function createReflowSlideGutterOverlays(
  sheetEl: HTMLElement,
  options: { showOutgoing: boolean; showIncoming: boolean }
): ReflowSlideGutterOverlayHandles {
  const createGutterEl = (): HTMLDivElement => {
    const el = document.createElement("div");
    el.className = "epub-reflow-slide-gutter";
    el.setAttribute("aria-hidden", "true");
    return el;
  };

  const outEl = options.showOutgoing ? createGutterEl() : null;
  const inEl = options.showIncoming ? createGutterEl() : null;
  if (outEl) sheetEl.append(outEl);
  if (inEl) sheetEl.append(inEl);

  const update = (outOffsetPx: number, inOffsetPx: number): void => {
    if (outEl) {
      outEl.style.transform = `translate3d(calc(-50% + ${outOffsetPx.toFixed(2)}px), 0, 0)`;
    }
    if (inEl) {
      inEl.style.transform = `translate3d(calc(-50% + ${inOffsetPx.toFixed(2)}px), 0, 0)`;
    }
  };

  return {
    update,
    cleanup: () => {
      outEl?.remove();
      inEl?.remove();
    },
  };
}

export interface ReflowTwoPageLeafFrameInput {
  sheetWidth: number;
  spineX: number;
  visualDirection: 1 | -1;
  easedT: number;
}

export interface ReflowTwoPageLeafFrameState {
  turningRightToLeft: boolean;
  foldX: number;
  tipX: number;
  flapWidth: number;
  leafWidth: number;
  leafTranslateX: number;
  leafClipLeft: number;
  leafClipRight: number;
  liftScaleY: number;
  transformOrigin: string;
  creaseShadowX: number;
  creaseShadowWidth: number;
  creaseShadowSide: "left" | "right";
  creaseShadowOpacity: number;
  tipShadowX: number;
  tipShadowWidth: number;
  tipShadowSide: "left" | "right";
  tipShadowOpacity: number;
  rollCrestX: number;
  rollCrestWidth: number;
  rollCrestSide: "left" | "right";
  rollCrestOpacity: number;
}

/**
 * Computes pure per-frame geometry for a continuous cylindrical paper-roll Curl on a
 * two-page reflowable spread (`foldX` peels the outgoing page back to `spineX` while the
 * rolled leaf carries the landing page across the spine with gentle vertical arch lift).
 */
export function computeReflowTwoPageLeafFrame(
  input: ReflowTwoPageLeafFrameInput
): ReflowTwoPageLeafFrameState {
  const safeW = Math.max(2, input.sheetWidth);
  const safeSpineX = Math.max(1, Math.min(safeW - 1, input.spineX));
  const leftW = safeSpineX;
  const rightW = Math.max(1, safeW - safeSpineX);
  const t = Math.max(0, Math.min(1, input.easedT));
  const turningRightToLeft = input.visualDirection === 1;
  const envelope = t <= 0 || t >= 1 ? 0 : Math.max(0, Math.sin(Math.PI * t));
  const active = envelope > 0.001;
  const liftScaleY = active ? 1 + 0.016 * envelope : 1;

  const baseCreaseW = Math.min(92, safeW * 0.11) * envelope;
  const baseTipW = Math.min(56, safeW * 0.07) * envelope;
  const baseCrestW = Math.min(88, safeW * 0.095) * (0.35 + 0.65 * envelope);

  if (turningRightToLeft) {
    const foldX = safeW - rightW * t;
    const flapWidth = leftW * t;
    const tipX = foldX - flapWidth;
    const leafWidth = leftW;
    const leafTranslateX = tipX;
    const leafClipLeft = 0;
    const leafClipRight = Math.max(0, leafWidth - flapWidth);

    const creaseShadowWidth = Math.max(0, Math.min(baseCreaseW, safeW - foldX));
    const tipShadowWidth = Math.max(0, Math.min(baseTipW, tipX));
    const rollCrestWidth = active ? Math.max(0, Math.min(flapWidth, baseCrestW)) : 0;

    return {
      turningRightToLeft: true,
      foldX,
      tipX,
      flapWidth,
      leafWidth,
      leafTranslateX,
      leafClipLeft,
      leafClipRight,
      liftScaleY,
      transformOrigin: "0% 50%",
      creaseShadowX: foldX,
      creaseShadowWidth,
      creaseShadowSide: "right",
      creaseShadowOpacity: active ? 0.34 * envelope : 0,
      tipShadowX: tipX - tipShadowWidth,
      tipShadowWidth,
      tipShadowSide: "left",
      tipShadowOpacity: active && tipShadowWidth > 0.5 ? 0.24 * envelope : 0,
      rollCrestX: flapWidth - rollCrestWidth,
      rollCrestWidth,
      rollCrestSide: "right",
      rollCrestOpacity: active && rollCrestWidth > 0.5 ? Math.min(1, 0.92 * envelope) : 0,
    };
  }

  const foldX = leftW * t;
  const flapWidth = rightW * t;
  const tipX = foldX + flapWidth;
  const leafWidth = rightW;
  const leafTranslateX = tipX - rightW;
  const leafClipLeft = Math.max(0, leafWidth - flapWidth);
  const leafClipRight = 0;

  const creaseShadowWidth = Math.max(0, Math.min(baseCreaseW, foldX));
  const tipShadowWidth = Math.max(0, Math.min(baseTipW, safeW - tipX));
  const rollCrestWidth = active ? Math.max(0, Math.min(flapWidth, baseCrestW)) : 0;

  return {
    turningRightToLeft: false,
    foldX,
    tipX,
    flapWidth,
    leafWidth,
    leafTranslateX,
    leafClipLeft,
    leafClipRight,
    liftScaleY,
    transformOrigin: "100% 50%",
    creaseShadowX: foldX - creaseShadowWidth,
    creaseShadowWidth,
    creaseShadowSide: "left",
    creaseShadowOpacity: active ? 0.34 * envelope : 0,
    tipShadowX: tipX,
    tipShadowWidth,
    tipShadowSide: "right",
    tipShadowOpacity: active && tipShadowWidth > 0.5 ? 0.24 * envelope : 0,
    rollCrestX: rightW - flapWidth,
    rollCrestWidth,
    rollCrestSide: "left",
    rollCrestOpacity: active && rollCrestWidth > 0.5 ? Math.min(1, 0.92 * envelope) : 0,
  };
}

export interface DomReflowTwoPageCurlFrameParams {
  staticOutSlots: readonly DomCurlSlotRect[];
  staticInSlots: readonly DomCurlSlotRect[];
  leafEl: HTMLElement;
  curlEdgeEl: HTMLElement;
  shadowEl: HTMLElement;
  sheenEl: HTMLElement;
  sheetWidth: number;
  spineX: number;
  visualDirection: 1 | -1;
  easedT: number;
}

/**
 * Applies one frame of a soft GPU-composited cylindrical paper-roll Curl on a two-page
 * reflowable spread using only `transform`, `clip-path`, and gradient overlays.
 */
export function applyDomReflowTwoPageCurlFrame(params: DomReflowTwoPageCurlFrameParams): void {
  const {
    staticOutSlots,
    staticInSlots,
    leafEl,
    curlEdgeEl,
    shadowEl,
    sheenEl,
    sheetWidth,
    spineX,
    visualDirection,
    easedT,
  } = params;

  const frame = computeReflowTwoPageLeafFrame({
    sheetWidth,
    spineX,
    visualDirection,
    easedT,
  });

  applyClipToCurlSlots(staticInSlots, spineX, !frame.turningRightToLeft, "1");
  applyClipToCurlSlots(staticOutSlots, frame.foldX, frame.turningRightToLeft, "2");

  leafEl.style.visibility = frame.flapWidth > 0.25 ? "visible" : "hidden";
  leafEl.style.zIndex = "4";
  leafEl.style.transformOrigin = frame.transformOrigin;
  leafEl.style.transform = `translate3d(${frame.leafTranslateX.toFixed(2)}px, 0, 0) scaleY(${frame.liftScaleY.toFixed(5)})`;
  leafEl.style.clipPath =
    frame.leafClipLeft <= 0.01 && frame.leafClipRight <= 0.01
      ? ""
      : `inset(0px ${frame.leafClipRight.toFixed(2)}px 0px ${frame.leafClipLeft.toFixed(2)}px)`;

  shadowEl.style.zIndex = "3";
  shadowEl.style.display = frame.creaseShadowOpacity > 0.005 ? "block" : "none";
  shadowEl.style.width = `${frame.creaseShadowWidth.toFixed(2)}px`;
  shadowEl.style.transform = `translate3d(${frame.creaseShadowX.toFixed(2)}px, 0, 0)`;
  shadowEl.dataset.side = frame.creaseShadowSide;
  shadowEl.style.opacity = `${frame.creaseShadowOpacity.toFixed(3)}`;

  curlEdgeEl.classList.add("is-tip-shadow");
  curlEdgeEl.style.zIndex = "3";
  curlEdgeEl.style.display = frame.tipShadowOpacity > 0.005 ? "block" : "none";
  curlEdgeEl.style.width = `${frame.tipShadowWidth.toFixed(2)}px`;
  curlEdgeEl.style.transform = `translate3d(${frame.tipShadowX.toFixed(2)}px, 0, 0)`;
  curlEdgeEl.dataset.side = frame.tipShadowSide;
  curlEdgeEl.style.opacity = `${frame.tipShadowOpacity.toFixed(3)}`;

  if (sheenEl.parentElement !== leafEl) {
    sheenEl.classList.add("is-roll-crest");
    leafEl.append(sheenEl);
  }
  sheenEl.style.display = frame.rollCrestOpacity > 0.005 ? "block" : "none";
  sheenEl.style.width = `${frame.rollCrestWidth.toFixed(2)}px`;
  sheenEl.style.transform = `translate3d(${frame.rollCrestX.toFixed(2)}px, 0, 0)`;
  sheenEl.dataset.side = frame.rollCrestSide;
  sheenEl.style.opacity = `${frame.rollCrestOpacity.toFixed(3)}`;
}

/** Clears transient inline styles left by DOM Slide/Curl frames. */
export function clearDomTurnElementStyles(el: HTMLElement | null | undefined): void {
  if (!el) return;
  el.style.transform = "";
  el.style.transformOrigin = "";
  el.style.clipPath = "";
  el.style.visibility = "";
  el.style.zIndex = "";
  el.style.pointerEvents = "";
}
