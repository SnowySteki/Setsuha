import test from "node:test";
import assert from "node:assert/strict";
import {
  DOUBLE_TAP_MAX_DISTANCE_PX,
  DOUBLE_TAP_MAX_INTERVAL_MS,
  DOUBLE_TAP_ZOOM_SCALE,
  GESTURE_DRAG_HORIZONTAL_DOMINANCE,
  GESTURE_DRAG_REVERSAL_PX,
  GESTURE_DRAG_RETRY_MS,
  GESTURE_DRAG_THRESHOLD_PX,
  GESTURE_FALLBACK_DRAG_MIN_PX,
  PEN_SWIPE_MIN_DISTANCE_PX,
  TOUCH_DOUBLE_TAP_MAX_DISTANCE_PX,
  TOUCH_SWIPE_MIN_DISTANCE_PX,
  classifyPenPointerDown,
  computeGestureDragVelocityPxMs,
  computePinchMetrics,
  computePinchTargetScale,
  createReaderGestureController,
  isDoubleTap,
  isPenBarrelOrSecondary,
  isPenDoubleTap,
  isTapGesture,
  normalizePointerType,
  resolveEdgeTapTurnDirection,
  resolveFallbackDragTurnDirection,
  resolveSwipeTurnDirection,
} from "../src/gestures.ts";

class MockViewportTarget {
  constructor() {
    this.listeners = new Map();
    this.scrollLeft = 0;
    this.scrollTop = 0;
    this.focused = false;
    this.rect = { left: 100, top: 50, width: 1000, height: 800 };
    this.captured = new Set();
  }

  addEventListener(type, listener, options) {
    const capture = Boolean(typeof options === "object" ? options?.capture : options);
    const key = `${type}:${capture ? 1 : 0}`;
    if (!this.listeners.has(key)) {
      this.listeners.set(key, new Set());
    }
    this.listeners.get(key).add(listener);
  }

  removeEventListener(type, listener, options) {
    const capture = Boolean(typeof options === "object" ? options?.capture : options);
    const key = `${type}:${capture ? 1 : 0}`;
    this.listeners.get(key)?.delete(listener);
  }

  listenerCount(type, capture = false) {
    return this.listeners.get(`${type}:${capture ? 1 : 0}`)?.size ?? 0;
  }

  totalListenerCount() {
    let total = 0;
    for (const set of this.listeners.values()) {
      total += set.size;
    }
    return total;
  }

  dispatch(type, event, capture = false) {
    const key = `${type}:${capture ? 1 : 0}`;
    for (const fn of Array.from(this.listeners.get(key) ?? [])) {
      fn(event);
    }
  }

  getBoundingClientRect() {
    return this.rect;
  }

  focus() {
    this.focused = true;
  }

  setPointerCapture(pointerId) {
    this.captured.add(pointerId);
  }

  hasPointerCapture(pointerId) {
    return this.captured.has(pointerId);
  }

  releasePointerCapture(pointerId) {
    this.captured.delete(pointerId);
  }
}

function makePointerEvent(overrides = {}) {
  let prevented = false;
  return {
    pointerId: 1,
    pointerType: "touch",
    clientX: 500,
    clientY: 400,
    button: 0,
    buttons: 1,
    timeStamp: 1000,
    target: null,
    view: null,
    preventDefault() {
      prevented = true;
    },
    get defaultPrevented() {
      return prevented;
    },
    ...overrides,
  };
}

test("resolveSwipeTurnDirection honors touch distance/flick velocity, pen thresholds, dominance, and RTL", () => {
  // Touch standard swipe >= 48px
  assert.equal(
    resolveSwipeTurnDirection({
      dx: -TOUCH_SWIPE_MIN_DISTANCE_PX,
      dy: 8,
      durationMs: 260,
      pointerType: "touch",
      readingDirection: "ltr",
    }),
    1
  );
  assert.equal(
    resolveSwipeTurnDirection({
      dx: TOUCH_SWIPE_MIN_DISTANCE_PX,
      dy: -6,
      durationMs: 260,
      pointerType: "touch",
      readingDirection: "ltr",
    }),
    -1
  );

  // RTL flips horizontal swipe turn direction
  assert.equal(
    resolveSwipeTurnDirection({
      dx: -60,
      dy: 0,
      durationMs: 180,
      pointerType: "touch",
      readingDirection: "rtl",
    }),
    -1
  );
  assert.equal(
    resolveSwipeTurnDirection({
      dx: 60,
      dy: 0,
      durationMs: 180,
      pointerType: "touch",
      readingDirection: "rtl",
    }),
    1
  );

  // Brisk touch flick (>= 28px and >= 0.35 px/ms) turns even below 48px; slow short drag does not
  assert.equal(
    resolveSwipeTurnDirection({
      dx: -32,
      dy: 0,
      durationMs: 60,
      pointerType: "touch",
      readingDirection: "ltr",
    }),
    1
  );
  assert.equal(
    resolveSwipeTurnDirection({
      dx: -32,
      dy: 0,
      durationMs: 250,
      pointerType: "touch",
      readingDirection: "ltr",
    }),
    null
  );

  // Pen requires 56px minimum (no short flick shortcut)
  assert.equal(
    resolveSwipeTurnDirection({
      dx: -48,
      dy: 0,
      durationMs: 80,
      pointerType: "pen",
      readingDirection: "ltr",
    }),
    null
  );
  assert.equal(
    resolveSwipeTurnDirection({
      dx: -PEN_SWIPE_MIN_DISTANCE_PX,
      dy: 10,
      durationMs: 150,
      pointerType: "pen",
      readingDirection: "ltr",
    }),
    1
  );

  // Vertical-dominant or overly slow swipes are rejected
  assert.equal(
    resolveSwipeTurnDirection({
      dx: -70,
      dy: 65,
      durationMs: 120,
      pointerType: "touch",
      readingDirection: "ltr",
    }),
    null
  );
  assert.equal(
    resolveSwipeTurnDirection({
      dx: -90,
      dy: 0,
      durationMs: 700,
      pointerType: "touch",
      readingDirection: "ltr",
    }),
    null
  );
});

test("resolveEdgeTapTurnDirection and tap/double-tap helpers handle zones and timing", () => {
  assert.equal(
    resolveEdgeTapTurnDirection({
      clientX: 150,
      viewportLeft: 100,
      viewportWidth: 1000,
      readingDirection: "ltr",
    }),
    -1
  );
  assert.equal(
    resolveEdgeTapTurnDirection({
      clientX: 950,
      viewportLeft: 100,
      viewportWidth: 1000,
      readingDirection: "ltr",
    }),
    1
  );
  assert.equal(
    resolveEdgeTapTurnDirection({
      clientX: 550,
      viewportLeft: 100,
      viewportWidth: 1000,
      readingDirection: "ltr",
    }),
    null
  );
  assert.equal(
    resolveEdgeTapTurnDirection({
      clientX: 150,
      viewportLeft: 100,
      viewportWidth: 1000,
      readingDirection: "rtl",
    }),
    1
  );

  assert.equal(isTapGesture({ dx: 4, dy: -6, durationMs: 120 }), true);
  assert.equal(isTapGesture({ dx: 12, dy: 0, durationMs: 120 }), false);
  assert.equal(isTapGesture({ dx: 2, dy: 2, durationMs: 350 }), false);

  assert.equal(
    isPenDoubleTap({ x: 500, y: 400, timeStamp: 1000 }, { x: 512, y: 408, timeStamp: 1240 }),
    true
  );
  assert.equal(
    isPenDoubleTap({ x: 500, y: 400, timeStamp: 1000 }, { x: 540, y: 400, timeStamp: 1200 }),
    false
  );
  assert.equal(
    isPenDoubleTap({ x: 500, y: 400, timeStamp: 1000 }, { x: 505, y: 405, timeStamp: 1450 }),
    false
  );
});

test("pinch metrics and scale clamping compute accurate 1:1 anchored zoom ratios", () => {
  const m = computePinchMetrics({ x: 100, y: 200 }, { x: 400, y: 600 });
  assert.equal(m.distance, 500);
  assert.equal(m.centerX, 250);
  assert.equal(m.centerY, 400);

  assert.equal(computePinchTargetScale(1.0, 200, 300, 0.25, 4.0), 1.5);
  assert.equal(computePinchTargetScale(2.5, 100, 300, 0.25, 4.0), 4.0);
  assert.equal(computePinchTargetScale(0.5, 200, 50, 0.25, 4.0), 0.25);
  // Tiny/invalid initial finger span must hold startScale safely.
  assert.equal(computePinchTargetScale(1.25, 2, 100, 0.25, 4.0), 1.25);
});

test("pen vs touch vs mouse disambiguation separates text selection, pan, and navigation", () => {
  assert.equal(normalizePointerType("touch"), "touch");
  assert.equal(normalizePointerType("pen"), "pen");
  assert.equal(normalizePointerType("mouse"), "mouse");
  assert.equal(normalizePointerType(""), "mouse");

  assert.equal(isPenBarrelOrSecondary({ button: 0, buttons: 1 }), false);
  assert.equal(isPenBarrelOrSecondary({ button: 2, buttons: 2 }), true);
  assert.equal(isPenBarrelOrSecondary({ button: 5, buttons: 32 }), true);
  assert.equal(isPenBarrelOrSecondary({ button: 0, buttons: 1, spaceKeyDown: true }), true);

  assert.equal(
    classifyPenPointerDown({
      isOverText: true,
      isZoomed: false,
      barrelPressed: false,
      supportsTextSelection: true,
    }),
    "select-text"
  );
  assert.equal(
    classifyPenPointerDown({
      isOverText: true,
      isZoomed: true,
      barrelPressed: true,
      supportsTextSelection: true,
    }),
    "pan"
  );
  assert.equal(
    classifyPenPointerDown({
      isOverText: false,
      isZoomed: true,
      barrelPressed: false,
      supportsTextSelection: true,
    }),
    "pan"
  );
  assert.equal(
    classifyPenPointerDown({
      isOverText: false,
      isZoomed: false,
      barrelPressed: false,
      supportsTextSelection: false,
    }),
    "swipe-or-tap"
  );
});

test("createReaderGestureController handles touch swipe, pinch canceling pan, pen text select, mouse bypass, and cleanup", () => {
  const viewport = new MockViewportTarget();
  let zoomed = false;
  let readingDirection = "ltr";
  let overText = false;
  let scrollbarHit = false;
  const events = [];

  const controller = createReaderGestureController({
    getViewportEl: () => viewport,
    isActive: () => true,
    isZoomed: () => zoomed,
    supportsZoom: () => true,
    supportsTextSelection: () => true,
    getReadingDirection: () => readingDirection,
    isScrollbarHit: () => scrollbarHit,
    isTextTarget: () => overText,
    onPreparePenTextSelect: () => events.push("pen-select"),
    onTurnPage: (dir) => events.push(`turn:${dir}`),
    onPenDoubleTapZoom: (pt) => events.push(`pen-zoom:${pt.x},${pt.y}`),
    onPanStart: () => events.push("pan-start"),
    onPanMove: () => events.push("pan-move"),
    onPanEnd: (moved) => events.push(`pan-end:${moved}`),
    onPinchStart: (_c, d) => events.push(`pinch-start:${Math.round(d)}`),
    onPinchMove: (_c, d) => events.push(`pinch-move:${Math.round(d)}`),
    onPinchEnd: () => events.push("pinch-end"),
  });

  controller.attachTarget(viewport);
  assert.equal(viewport.listenerCount("pointerdown"), 1);

  // Mouse events are completely ignored
  viewport.dispatch("pointerdown", makePointerEvent({ pointerType: "mouse", pointerId: 10 }));
  assert.equal(controller.isGestureActive(), false);

  // Scrollbar hits are ignored
  scrollbarHit = true;
  viewport.dispatch("pointerdown", makePointerEvent({ pointerType: "touch", pointerId: 11 }));
  assert.equal(controller.isGestureActive(), false);
  scrollbarHit = false;

  // Touch horizontal swipe honors LTR & RTL
  viewport.dispatch(
    "pointerdown",
    makePointerEvent({ pointerType: "touch", pointerId: 1, clientX: 600, clientY: 400, timeStamp: 100 })
  );
  viewport.dispatch(
    "pointerup",
    makePointerEvent({ pointerType: "touch", pointerId: 1, clientX: 520, clientY: 405, timeStamp: 220 })
  );
  readingDirection = "rtl";
  viewport.dispatch(
    "pointerdown",
    makePointerEvent({ pointerType: "touch", pointerId: 2, clientX: 600, clientY: 400, timeStamp: 300 })
  );
  viewport.dispatch(
    "pointerup",
    makePointerEvent({ pointerType: "touch", pointerId: 2, clientX: 520, clientY: 405, timeStamp: 420 })
  );
  assert.deepEqual(events, ["turn:1", "turn:-1"]);
  events.length = 0;

  // Touch 1-finger pan when zoomed gets canceled cleanly by 2-finger pinch without post-pinch tap
  zoomed = true;
  viewport.scrollLeft = 100;
  viewport.scrollTop = 100;
  viewport.dispatch(
    "pointerdown",
    makePointerEvent({ pointerType: "touch", pointerId: 3, clientX: 300, clientY: 300, timeStamp: 500 })
  );
  viewport.dispatch(
    "pointermove",
    makePointerEvent({ pointerType: "touch", pointerId: 3, clientX: 280, clientY: 290, timeStamp: 520 })
  );
  assert.equal(viewport.scrollLeft, 120);
  assert.equal(viewport.scrollTop, 110);

  viewport.dispatch(
    "pointerdown",
    makePointerEvent({ pointerType: "touch", pointerId: 4, clientX: 500, clientY: 300, timeStamp: 540 })
  );
  assert.equal(controller.isPinchActive(), true);
  viewport.dispatch(
    "pointermove",
    makePointerEvent({ pointerType: "touch", pointerId: 4, clientX: 600, clientY: 300, timeStamp: 560 })
  );
  viewport.dispatch(
    "pointerup",
    makePointerEvent({ pointerType: "touch", pointerId: 4, clientX: 600, clientY: 300, timeStamp: 600 })
  );
  viewport.dispatch(
    "pointerup",
    makePointerEvent({ pointerType: "touch", pointerId: 3, clientX: 280, clientY: 290, timeStamp: 620 })
  );
  assert.equal(controller.isPinchActive(), false);
  assert.deepEqual(events, [
    "pan-start",
    "pan-move",
    "pan-end:true",
    "pinch-start:220",
    "pinch-move:320",
    "pinch-end",
  ]);
  events.length = 0;

  // Pen over text enters text selection immediately without turning pages
  zoomed = false;
  readingDirection = "ltr";
  overText = true;
  viewport.dispatch(
    "pointerdown",
    makePointerEvent({ pointerType: "pen", pointerId: 5, clientX: 400, clientY: 400, timeStamp: 700 })
  );
  assert.equal(controller.isPenTextSelecting(), true);
  viewport.dispatch(
    "pointerup",
    makePointerEvent({ pointerType: "pen", pointerId: 5, clientX: 520, clientY: 400, timeStamp: 850 })
  );
  assert.equal(controller.isPenTextSelecting(), false);
  assert.deepEqual(events, ["pen-select"]);
  events.length = 0;

  // Pen double-tap on non-text center area triggers zoom toggle
  overText = false;
  viewport.dispatch(
    "pointerdown",
    makePointerEvent({ pointerType: "pen", pointerId: 6, clientX: 550, clientY: 400, timeStamp: 900 })
  );
  viewport.dispatch(
    "pointerup",
    makePointerEvent({ pointerType: "pen", pointerId: 6, clientX: 550, clientY: 400, timeStamp: 940 })
  );
  viewport.dispatch(
    "pointerdown",
    makePointerEvent({ pointerType: "pen", pointerId: 7, clientX: 552, clientY: 402, timeStamp: 1100 })
  );
  viewport.dispatch(
    "pointerup",
    makePointerEvent({ pointerType: "pen", pointerId: 7, clientX: 552, clientY: 402, timeStamp: 1140 })
  );
  assert.deepEqual(events, ["pen-zoom:552,402"]);
  events.length = 0;

  // pointercancel aborts cleanly without firing turns
  viewport.dispatch(
    "pointerdown",
    makePointerEvent({ pointerType: "touch", pointerId: 8, clientX: 600, clientY: 400, timeStamp: 1200 })
  );
  viewport.dispatch(
    "pointercancel",
    makePointerEvent({ pointerType: "touch", pointerId: 8, clientX: 450, clientY: 400, timeStamp: 1250 })
  );
  assert.equal(controller.isGestureActive(), false);
  assert.deepEqual(events, []);

  // destroy() detaches every listener
  controller.destroy();
  assert.equal(viewport.totalListenerCount(), 0);
});

function makeMockIframeDoc() {
  const docEl = new MockViewportTarget();
  const doc = new MockViewportTarget();
  doc.documentElement = docEl;
  doc.defaultView = {};
  return { doc, docEl };
}

test("iframe pinch captures and releases on doc.documentElement, locks to 2 initial fingers, and cleans up on detach/cancel/reset", () => {
  const viewport = new MockViewportTarget();
  const { doc: iframeDoc, docEl: iframeDocEl } = makeMockIframeDoc();
  const events = [];
  let overText = true;

  const controller = createReaderGestureController({
    getViewportEl: () => viewport,
    isActive: () => true,
    isZoomed: () => false,
    supportsZoom: () => true,
    supportsTextSelection: () => true,
    isTextTarget: () => overText,
    onPreparePenTextSelect: () => events.push("pen-select"),
    onTurnPage: (dir) => events.push(`turn:${dir}`),
    onPinchStart: (c, d) => events.push(`pinch-start:${Math.round(c.x)},${Math.round(c.y)}:${Math.round(d)}`),
    onPinchMove: (c, d) => events.push(`pinch-move:${Math.round(c.x)},${Math.round(c.y)}:${Math.round(d)}`),
    onPinchEnd: () => events.push("pinch-end"),
  });

  controller.attachTarget(viewport);
  controller.attachTarget(iframeDoc);

  // 1) 2-finger pinch inside iframe captures BOTH pointers on iframeDocEl (not viewport),
  //    ignores a 3rd finger move/lift, and releases captures on pointerup.
  iframeDoc.dispatch(
    "pointerdown",
    makePointerEvent({ pointerType: "touch", pointerId: 101, clientX: 200, clientY: 200, timeStamp: 10 })
  );
  iframeDoc.dispatch(
    "pointerdown",
    makePointerEvent({ pointerType: "touch", pointerId: 102, clientX: 400, clientY: 200, timeStamp: 20 })
  );
  assert.equal(controller.isPinchActive(), true);
  assert.deepEqual(Array.from(iframeDocEl.captured).sort((a, b) => a - b), [101, 102]);
  assert.equal(viewport.captured.size, 0);

  // 3rd finger arrives, moves, and lifts: must NOT jump pinch metrics or end pinch.
  iframeDoc.dispatch(
    "pointerdown",
    makePointerEvent({ pointerType: "touch", pointerId: 103, clientX: 900, clientY: 700, timeStamp: 30 })
  );
  iframeDoc.dispatch(
    "pointermove",
    makePointerEvent({ pointerType: "touch", pointerId: 103, clientX: 950, clientY: 750, timeStamp: 40 })
  );
  iframeDoc.dispatch(
    "pointerup",
    makePointerEvent({ pointerType: "touch", pointerId: 103, clientX: 950, clientY: 750, timeStamp: 50 })
  );
  assert.equal(controller.isPinchActive(), true);
  assert.deepEqual(events, ["pinch-start:300,200:200"]);

  // Original finger 102 moves -> pinch-move fires accurately; lifting 102 ends pinch and releases captures.
  iframeDoc.dispatch(
    "pointermove",
    makePointerEvent({ pointerType: "touch", pointerId: 102, clientX: 500, clientY: 200, timeStamp: 60 })
  );
  iframeDoc.dispatch(
    "pointerup",
    makePointerEvent({ pointerType: "touch", pointerId: 102, clientX: 500, clientY: 200, timeStamp: 70 })
  );
  iframeDoc.dispatch(
    "pointerup",
    makePointerEvent({ pointerType: "touch", pointerId: 101, clientX: 200, clientY: 200, timeStamp: 80 })
  );
  assert.equal(controller.isPinchActive(), false);
  assert.equal(iframeDocEl.captured.size, 0);
  assert.deepEqual(events, [
    "pinch-start:300,200:200",
    "pinch-move:350,200:300",
    "pinch-end",
  ]);
  events.length = 0;

  // 2) pointercancel during iframe pinch releases capture and resets pinch state.
  iframeDoc.dispatch(
    "pointerdown",
    makePointerEvent({ pointerType: "touch", pointerId: 201, clientX: 200, clientY: 200, timeStamp: 110 })
  );
  iframeDoc.dispatch(
    "pointerdown",
    makePointerEvent({ pointerType: "touch", pointerId: 202, clientX: 300, clientY: 200, timeStamp: 120 })
  );
  assert.deepEqual(Array.from(iframeDocEl.captured).sort((a, b) => a - b), [201, 202]);
  iframeDoc.dispatch(
    "pointercancel",
    makePointerEvent({ pointerType: "touch", pointerId: 202, clientX: 300, clientY: 200, timeStamp: 130 })
  );
  assert.equal(controller.isPinchActive(), false);
  assert.equal(iframeDocEl.captured.size, 0);
  iframeDoc.dispatch(
    "pointercancel",
    makePointerEvent({ pointerType: "touch", pointerId: 201, clientX: 200, clientY: 200, timeStamp: 140 })
  );
  events.length = 0;

  // 3) detachTarget(iframeDoc) mid-pinch releases captures, clears pinch + suppressUntilAllTouchesUp,
  //    and lets a subsequent viewport swipe work immediately.
  iframeDoc.dispatch(
    "pointerdown",
    makePointerEvent({ pointerType: "touch", pointerId: 301, clientX: 200, clientY: 200, timeStamp: 210 })
  );
  iframeDoc.dispatch(
    "pointerdown",
    makePointerEvent({ pointerType: "touch", pointerId: 302, clientX: 350, clientY: 200, timeStamp: 220 })
  );
  assert.equal(controller.isPinchActive(), true);
  controller.detachTarget(iframeDoc);
  assert.equal(controller.isPinchActive(), false);
  assert.equal(iframeDocEl.captured.size, 0);
  assert.equal(iframeDoc.totalListenerCount(), 0);
  assert.deepEqual(events, ["pinch-start:275,200:150", "pinch-end"]);
  events.length = 0;

  viewport.dispatch(
    "pointerdown",
    makePointerEvent({ pointerType: "touch", pointerId: 303, clientX: 600, clientY: 300, timeStamp: 300 })
  );
  viewport.dispatch(
    "pointerup",
    makePointerEvent({ pointerType: "touch", pointerId: 303, clientX: 520, clientY: 300, timeStamp: 380 })
  );
  assert.deepEqual(events, ["turn:1"]);
  events.length = 0;

  // 4) detachTarget(iframeDoc) mid-pen-text-selection clears penTextSelecting cleanly.
  const { doc: iframeDoc2, docEl: iframeDocEl2 } = makeMockIframeDoc();
  controller.attachTarget(iframeDoc2);
  overText = true;
  iframeDoc2.dispatch(
    "pointerdown",
    makePointerEvent({ pointerType: "pen", pointerId: 401, clientX: 300, clientY: 300, timeStamp: 410 })
  );
  assert.equal(controller.isPenTextSelecting(), true);
  assert.equal(controller.isGestureActive(), true);
  controller.detachTarget(iframeDoc2);
  assert.equal(controller.isPenTextSelecting(), false);
  assert.equal(controller.isGestureActive(), false);

  // 5) reset() mid-pinch releases stored iframe captures cleanly.
  controller.attachTarget(iframeDoc2);
  iframeDoc2.dispatch(
    "pointerdown",
    makePointerEvent({ pointerType: "touch", pointerId: 501, clientX: 200, clientY: 200, timeStamp: 510 })
  );
  iframeDoc2.dispatch(
    "pointerdown",
    makePointerEvent({ pointerType: "touch", pointerId: 502, clientX: 360, clientY: 200, timeStamp: 520 })
  );
  assert.deepEqual(Array.from(iframeDocEl2.captured).sort((a, b) => a - b), [501, 502]);
  controller.reset();
  assert.equal(controller.isPinchActive(), false);
  assert.equal(iframeDocEl2.captured.size, 0);

  controller.destroy();
});

test("computeGestureDragVelocityPxMs computes window velocity, rejects stale pauses, and clamps extremes", () => {
  assert.equal(computeGestureDragVelocityPxMs([]), 0);
  assert.equal(computeGestureDragVelocityPxMs([{ x: 100, t: 10 }]), 0);

  const samples = [
    { x: 500, t: 100 },
    { x: 470, t: 120 },
    { x: 420, t: 140 },
  ];
  assert.equal(computeGestureDragVelocityPxMs(samples, 150), -2);
  assert.equal(computeGestureDragVelocityPxMs(samples, 220), 0);
  assert.equal(
    computeGestureDragVelocityPxMs(
      [
        { x: 100, t: 100 },
        { x: 900, t: 101 },
      ],
      101
    ),
    6
  );
});

test("createReaderGestureController handles touch, pen, and mouse interactive drag sessions, reversals, cancellations, and fallbacks", () => {
  const viewport = new MockViewportTarget();
  let allowDrag = true;
  let allowStartSession = true;
  let readingDirection = "ltr";
  const events = [];
  const sessions = [];

  const controller = createReaderGestureController({
    getViewportEl: () => viewport,
    isActive: () => true,
    isZoomed: () => false,
    supportsZoom: () => true,
    getReadingDirection: () => readingDirection,
    canStartInteractiveDrag: () => allowDrag,
    onStartInteractiveDrag: (info) => {
      events.push(`start:${info.pointerType}:${info.visualDirection}:${info.turnDirection}`);
      if (!allowStartSession) return null;
      const log = [];
      sessions.push(log);
      return {
        update: (u) => log.push({ kind: "update", dx: u.dx, clientX: u.clientX, clientY: u.clientY, v: u.velocityPxMs }),
        end: (e) => log.push({ kind: "end", dx: e.dx, cancelled: e.cancelled, v: e.velocityPxMs }),
        abort: () => log.push({ kind: "abort" }),
      };
    },
    onTurnPage: (dir) => events.push(`turn:${dir}`),
    onPinchStart: () => events.push("pinch-start"),
    onPinchEnd: () => events.push("pinch-end"),
  });

  controller.attachTarget(viewport);

  // 1) Touch drag starts after threshold + dominance, streams updates, ends cleanly without onTurnPage.
  viewport.dispatch(
    "pointerdown",
    makePointerEvent({ pointerType: "touch", pointerId: 1, clientX: 600, clientY: 300, timeStamp: 100 })
  );
  viewport.dispatch(
    "pointermove",
    makePointerEvent({ pointerType: "touch", pointerId: 1, clientX: 600 - GESTURE_DRAG_THRESHOLD_PX - 4, clientY: 302, timeStamp: 120 })
  );
  viewport.dispatch(
    "pointermove",
    makePointerEvent({ pointerType: "touch", pointerId: 1, clientX: 500, clientY: 310, timeStamp: 140 })
  );
  viewport.dispatch(
    "pointerup",
    makePointerEvent({ pointerType: "touch", pointerId: 1, clientX: 480, clientY: 310, timeStamp: 160 })
  );
  assert.deepEqual(events, ["start:touch:1:1"]);
  assert.equal(sessions.length, 1);
  assert.equal(sessions[0].some((entry) => entry.kind === "update" && entry.dx === -100 && entry.v < 0), true);
  assert.deepEqual(sessions[0][sessions[0].length - 1], {
    kind: "end",
    dx: -120,
    cancelled: false,
    v: sessions[0][sessions[0].length - 1].v,
  });
  events.length = 0;
  sessions.length = 0;

  // 2) Mouse mid-drag reversal past GESTURE_DRAG_REVERSAL_PX aborts first session and restarts opposite direction.
  viewport.dispatch(
    "pointerdown",
    makePointerEvent({ pointerType: "mouse", pointerId: 2, button: 0, clientX: 500, clientY: 300, timeStamp: 200 })
  );
  viewport.dispatch(
    "pointermove",
    makePointerEvent({ pointerType: "mouse", pointerId: 2, clientX: 480, clientY: 300, timeStamp: 220 })
  );
  viewport.dispatch(
    "pointermove",
    makePointerEvent({ pointerType: "mouse", pointerId: 2, clientX: 500 + GESTURE_DRAG_REVERSAL_PX + 8, clientY: 300, timeStamp: 240 })
  );
  viewport.dispatch(
    "pointerup",
    makePointerEvent({ pointerType: "mouse", pointerId: 2, clientX: 540, clientY: 300, timeStamp: 260 })
  );
  assert.deepEqual(events, ["start:mouse:1:1", "start:mouse:-1:-1"]);
  assert.equal(sessions.length, 2);
  assert.equal(sessions[0].some((entry) => entry.kind === "abort"), true);
  assert.equal(sessions[1].some((entry) => entry.kind === "end" && !entry.cancelled), true);
  events.length = 0;
  sessions.length = 0;

  // 3) pointercancel ends with cancelled: true; pinch/reset/detach abort active drag.
  viewport.dispatch(
    "pointerdown",
    makePointerEvent({ pointerType: "pen", pointerId: 3, clientX: 500, clientY: 300, timeStamp: 300 })
  );
  viewport.dispatch(
    "pointermove",
    makePointerEvent({ pointerType: "pen", pointerId: 3, clientX: 460, clientY: 302, timeStamp: 320 })
  );
  viewport.dispatch(
    "pointercancel",
    makePointerEvent({ pointerType: "pen", pointerId: 3, clientX: 460, clientY: 302, timeStamp: 340 })
  );
  assert.equal(sessions[0][sessions[0].length - 1].kind, "end");
  assert.equal(sessions[0][sessions[0].length - 1].cancelled, true);
  events.length = 0;
  sessions.length = 0;

  viewport.dispatch(
    "pointerdown",
    makePointerEvent({ pointerType: "touch", pointerId: 4, clientX: 500, clientY: 300, timeStamp: 400 })
  );
  viewport.dispatch(
    "pointermove",
    makePointerEvent({ pointerType: "touch", pointerId: 4, clientX: 470, clientY: 300, timeStamp: 420 })
  );
  viewport.dispatch(
    "pointerdown",
    makePointerEvent({ pointerType: "touch", pointerId: 5, clientX: 600, clientY: 300, timeStamp: 430 })
  );
  assert.equal(sessions[0].some((entry) => entry.kind === "abort"), true);
  viewport.dispatch("pointercancel", makePointerEvent({ pointerType: "touch", pointerId: 4, timeStamp: 440 }));
  viewport.dispatch("pointercancel", makePointerEvent({ pointerType: "touch", pointerId: 5, timeStamp: 450 }));
  events.length = 0;
  sessions.length = 0;

  // 4) Mouse click without drag and vertical mouse drag do not start drag or turn pages; canStartInteractiveDrag=false blocks mouse drag.
  viewport.dispatch(
    "pointerdown",
    makePointerEvent({ pointerType: "mouse", pointerId: 6, button: 0, clientX: 500, clientY: 300, timeStamp: 500 })
  );
  viewport.dispatch(
    "pointerup",
    makePointerEvent({ pointerType: "mouse", pointerId: 6, clientX: 500, clientY: 300, timeStamp: 520 })
  );
  viewport.dispatch(
    "pointerdown",
    makePointerEvent({ pointerType: "mouse", pointerId: 7, button: 0, clientX: 500, clientY: 300, timeStamp: 540 })
  );
  viewport.dispatch(
    "pointermove",
    makePointerEvent({
      pointerType: "mouse",
      pointerId: 7,
      clientX: 504,
      clientY: 300 + Math.ceil(4 * GESTURE_DRAG_HORIZONTAL_DOMINANCE) + 12,
      timeStamp: 560,
    })
  );
  viewport.dispatch(
    "pointerup",
    makePointerEvent({ pointerType: "mouse", pointerId: 7, clientX: 504, clientY: 340, timeStamp: 580 })
  );
  allowDrag = false;
  viewport.dispatch(
    "pointerdown",
    makePointerEvent({ pointerType: "mouse", pointerId: 8, button: 0, clientX: 500, clientY: 300, timeStamp: 600 })
  );
  viewport.dispatch(
    "pointermove",
    makePointerEvent({ pointerType: "mouse", pointerId: 8, clientX: 400, clientY: 300, timeStamp: 620 })
  );
  viewport.dispatch(
    "pointerup",
    makePointerEvent({ pointerType: "mouse", pointerId: 8, clientX: 400, clientY: 300, timeStamp: 640 })
  );
  assert.deepEqual(events, []);
  allowDrag = true;

  // 5) Returning null from onStartInteractiveDrag (uncached neighbor) falls back to swipe on release, and RTL flips turnDirection.
  allowStartSession = false;
  readingDirection = "rtl";
  viewport.dispatch(
    "pointerdown",
    makePointerEvent({ pointerType: "touch", pointerId: 9, clientX: 500, clientY: 300, timeStamp: 700 })
  );
  viewport.dispatch(
    "pointermove",
    makePointerEvent({ pointerType: "touch", pointerId: 9, clientX: 460, clientY: 300, timeStamp: 730 })
  );
  viewport.dispatch(
    "pointerup",
    makePointerEvent({ pointerType: "touch", pointerId: 9, clientX: 430, clientY: 300, timeStamp: 760 })
  );
  assert.deepEqual(events, ["start:touch:1:-1", "turn:-1"]);

  controller.destroy();
});

test("resolveFallbackDragTurnDirection handles slow uncached drags, RTL flipping, and rejects vertical/short drags", () => {
  assert.equal(
    resolveFallbackDragTurnDirection({
      dx: -GESTURE_FALLBACK_DRAG_MIN_PX,
      dy: 6,
      readingDirection: "ltr",
    }),
    1
  );
  assert.equal(
    resolveFallbackDragTurnDirection({
      dx: GESTURE_FALLBACK_DRAG_MIN_PX + 10,
      dy: -6,
      readingDirection: "rtl",
    }),
    1
  );
  assert.equal(
    resolveFallbackDragTurnDirection({
      dx: -(GESTURE_FALLBACK_DRAG_MIN_PX - 4),
      dy: 0,
      readingDirection: "ltr",
    }),
    null
  );
  assert.equal(
    resolveFallbackDragTurnDirection({
      dx: -45,
      dy: 45,
      readingDirection: "ltr",
    }),
    null
  );
});

test("createReaderGestureController retries late mid-drag attachment and falls back cleanly on slow uncached drags", () => {
  const viewport = new MockViewportTarget();
  let neighborReady = false;
  const events = [];
  const updates = [];
  const ends = [];

  const controller = createReaderGestureController({
    getViewportEl: () => viewport,
    isActive: () => true,
    isZoomed: () => false,
    supportsZoom: () => false,
    canStartInteractiveDrag: () => true,
    onStartInteractiveDrag: (info) => {
      events.push(`start:${info.pointerType}:${info.turnDirection}`);
      if (!neighborReady) return null;
      return {
        update: (u) => updates.push(u.dx),
        end: (e) => ends.push({ dx: e.dx, cancelled: e.cancelled }),
        abort: () => {},
      };
    },
    onTurnPage: (dir) => events.push(`turn:${dir}`),
  });

  controller.attachTarget(viewport);

  // 1) Initial drag fails while neighbor decodes, then attaches cleanly once neighborReady flips true after retry delay.
  viewport.dispatch(
    "pointerdown",
    makePointerEvent({ pointerType: "mouse", pointerId: 1, button: 0, clientX: 600, clientY: 300, timeStamp: 100 })
  );
  viewport.dispatch(
    "pointermove",
    makePointerEvent({ pointerType: "mouse", pointerId: 1, clientX: 580, clientY: 300, timeStamp: 120 })
  );
  // Before retry interval: still not retried
  viewport.dispatch(
    "pointermove",
    makePointerEvent({ pointerType: "mouse", pointerId: 1, clientX: 560, clientY: 300, timeStamp: 135 })
  );
  neighborReady = true;
  // After GESTURE_DRAG_RETRY_MS: retries and streams update immediately
  viewport.dispatch(
    "pointermove",
    makePointerEvent({ pointerType: "mouse", pointerId: 1, clientX: 520, clientY: 300, timeStamp: 120 + GESTURE_DRAG_RETRY_MS + 5 })
  );
  viewport.dispatch(
    "pointerup",
    makePointerEvent({ pointerType: "mouse", pointerId: 1, clientX: 500, clientY: 300, timeStamp: 240 })
  );
  assert.deepEqual(events, ["start:mouse:1", "start:mouse:1"]);
  assert.deepEqual(updates, [-80]);
  assert.deepEqual(ends, [{ dx: -100, cancelled: false }]);
  events.length = 0;
  updates.length = 0;
  ends.length = 0;

  // 2) Slow uncached mouse drag (> 650ms, >= 36px) still fires onTurnPage instead of dropping.
  neighborReady = false;
  viewport.dispatch(
    "pointerdown",
    makePointerEvent({ pointerType: "mouse", pointerId: 2, button: 0, clientX: 600, clientY: 300, timeStamp: 1000 })
  );
  viewport.dispatch(
    "pointermove",
    makePointerEvent({ pointerType: "mouse", pointerId: 2, clientX: 580, clientY: 300, timeStamp: 1030 })
  );
  viewport.dispatch(
    "pointerup",
    makePointerEvent({ pointerType: "mouse", pointerId: 2, clientX: 520, clientY: 305, timeStamp: 2200 })
  );
  assert.deepEqual(events, ["start:mouse:1", "turn:1"]);
  events.length = 0;

  // 3) Slow uncached touch drag (> 650ms, >= 36px) also registers turn on release.
  viewport.dispatch(
    "pointerdown",
    makePointerEvent({ pointerType: "touch", pointerId: 3, clientX: 600, clientY: 300, timeStamp: 3000 })
  );
  viewport.dispatch(
    "pointermove",
    makePointerEvent({ pointerType: "touch", pointerId: 3, clientX: 580, clientY: 300, timeStamp: 3040 })
  );
  viewport.dispatch(
    "pointerup",
    makePointerEvent({ pointerType: "touch", pointerId: 3, clientX: 530, clientY: 300, timeStamp: 4200 })
  );
  assert.deepEqual(events, ["start:touch:1", "turn:1"]);

  controller.destroy();
});

test("createReaderGestureController starts mouse, touch, and pen drags across the full viewport", () => {
  const viewport = new MockViewportTarget();
  viewport.rect = { left: 0, top: 0, width: 1200, height: 900 };
  const events = [];

  const controller = createReaderGestureController({
    getViewportEl: () => viewport,
    isActive: () => true,
    isZoomed: () => false,
    supportsZoom: () => true,
    canStartInteractiveDrag: () => true,
    onStartInteractiveDrag: (info) => {
      events.push(`drag:${info.pointerType}:${info.visualDirection}`);
      return {
        update: () => {},
        end: () => events.push(`end:${info.pointerType}`),
        abort: () => {},
      };
    },
    onTurnPage: (dir) => events.push(`turn:${dir}`),
  });

  controller.attachTarget(viewport);

  const fullWindowStarts = [
    { pointerType: "mouse", x: 16, y: 450, dx: 40 },
    { pointerType: "touch", x: 1180, y: 450, dx: -40 },
    { pointerType: "pen", x: 600, y: 12, dx: -40 },
    { pointerType: "touch", x: 600, y: 888, dx: 40 },
    { pointerType: "mouse", x: 600, y: 450, dx: -40 },
  ];
  let pid = 10;
  for (const caseItem of fullWindowStarts) {
    events.length = 0;
    const expectedDir = caseItem.dx < 0 ? 1 : -1;
    viewport.dispatch(
      "pointerdown",
      makePointerEvent({
        pointerType: caseItem.pointerType,
        pointerId: pid,
        button: 0,
        clientX: caseItem.x,
        clientY: caseItem.y,
        timeStamp: pid * 100,
      })
    );
    viewport.dispatch(
      "pointermove",
      makePointerEvent({
        pointerType: caseItem.pointerType,
        pointerId: pid,
        clientX: caseItem.x + caseItem.dx,
        clientY: caseItem.y,
        timeStamp: pid * 100 + 20,
      })
    );
    viewport.dispatch(
      "pointerup",
      makePointerEvent({
        pointerType: caseItem.pointerType,
        pointerId: pid,
        clientX: caseItem.x + caseItem.dx * 2,
        clientY: caseItem.y,
        timeStamp: pid * 100 + 40,
      })
    );
    assert.deepEqual(events, [
      `drag:${caseItem.pointerType}:${expectedDir}`,
      `end:${caseItem.pointerType}`,
    ]);
    pid += 1;
  }

  controller.destroy();
});

test("isDoubleTap enforces timing, pointer-type matching, and touch vs pen/mouse distance limits", () => {
  assert.equal(DOUBLE_TAP_ZOOM_SCALE, 4.0);
  assert.equal(
    isDoubleTap(
      { pointerType: "mouse", x: 500, y: 400, timeStamp: 1000 },
      { pointerType: "mouse", x: 500 + DOUBLE_TAP_MAX_DISTANCE_PX, y: 400, timeStamp: 1000 + DOUBLE_TAP_MAX_INTERVAL_MS }
    ),
    true
  );
  assert.equal(
    isDoubleTap(
      { pointerType: "mouse", x: 500, y: 400, timeStamp: 1000 },
      { pointerType: "mouse", x: 505, y: 405, timeStamp: 1000 + DOUBLE_TAP_MAX_INTERVAL_MS + 70 }
    ),
    false
  );
  // Mismatched pointer types do not pair into a double-tap.
  assert.equal(
    isDoubleTap(
      { pointerType: "mouse", x: 500, y: 400, timeStamp: 1000 },
      { pointerType: "touch", x: 500, y: 400, timeStamp: 1150 }
    ),
    false
  );
  // Finger (touch) allows slightly larger slop than mouse/pen.
  assert.equal(
    isDoubleTap(
      { pointerType: "touch", x: 500, y: 400, timeStamp: 1000 },
      { pointerType: "touch", x: 500 + TOUCH_DOUBLE_TAP_MAX_DISTANCE_PX, y: 400, timeStamp: 1200 }
    ),
    true
  );
  assert.equal(
    isDoubleTap(
      { pointerType: "pen", x: 500, y: 400, timeStamp: 1000 },
      { pointerType: "pen", x: 500 + TOUCH_DOUBLE_TAP_MAX_DISTANCE_PX, y: 400, timeStamp: 1200 }
    ),
    false
  );
});

test("createReaderGestureController triggers double-click and double-tap zoom for mouse, touch, and pen on non-text only", () => {
  const viewport = new MockViewportTarget();
  viewport.rect = { left: 100, top: 50, width: 1000, height: 800 };
  let zoomed = false;
  let supportsZoom = true;
  let supportsTextSelection = true;
  let overText = false;
  let overLink = false;
  let scrollbarHit = false;
  let hasSelection = false;
  let allowDrag = true;
  const zoomCalls = [];
  const turnCalls = [];
  const dragStarts = [];

  const controller = createReaderGestureController({
    getViewportEl: () => viewport,
    isActive: () => true,
    isZoomed: () => zoomed,
    supportsZoom: () => supportsZoom,
    supportsTextSelection: () => supportsTextSelection,
    isScrollbarHit: () => scrollbarHit,
    isLinkTarget: () => overLink,
    isTextTarget: () => overText,
    hasTextSelection: () => hasSelection,
    clearTextSelection: () => {
      hasSelection = false;
    },
    canStartInteractiveDrag: () => allowDrag,
    onStartInteractiveDrag: (info) => {
      dragStarts.push(info.pointerType);
      return { update: () => {}, end: () => {}, abort: () => {} };
    },
    onTurnPage: (dir) => turnCalls.push(dir),
    onDoubleTapZoom: (pt) => zoomCalls.push({ x: pt.x, y: pt.y }),
  });

  controller.attachTarget(viewport);

  const clickOnce = (pointerType, x, y, timeStamp, overrides = {}) => {
    const pointerId = overrides.pointerId ?? 1;
    viewport.dispatch(
      "pointerdown",
      makePointerEvent({ pointerType, pointerId, button: 0, clientX: x, clientY: y, timeStamp, ...overrides })
    );
    if (pointerType === "mouse") {
      assert.equal(controller.isGestureActive(), false);
    }
    viewport.dispatch(
      "pointerup",
      makePointerEvent({ pointerType, pointerId, button: 0, clientX: x, clientY: y, timeStamp: timeStamp + 20, ...overrides })
    );
  };

  // 1) Mouse double-click on non-text works unzoomed (with Curl enabled and disabled) and zoomed.
  clickOnce("mouse", 550, 400, 100, { pointerId: 1 });
  clickOnce("mouse", 552, 402, 240, { pointerId: 2 });
  assert.deepEqual(zoomCalls, [{ x: 552, y: 402 }]);
  zoomCalls.length = 0;

  allowDrag = false;
  zoomed = true;
  clickOnce("mouse", 620, 440, 400, { pointerId: 3 });
  clickOnce("mouse", 621, 441, 560, { pointerId: 4 });
  assert.deepEqual(zoomCalls, [{ x: 621, y: 441 }]);
  zoomCalls.length = 0;
  allowDrag = true;
  zoomed = false;

  // Mouse double-click skips text, links, scrollbars, modifier keys, selection-dismissing click, and drags.
  overText = true;
  clickOnce("mouse", 550, 400, 700, { pointerId: 5 });
  clickOnce("mouse", 550, 400, 820, { pointerId: 6 });
  assert.deepEqual(zoomCalls, []);
  overText = false;

  overLink = true;
  clickOnce("mouse", 550, 400, 900, { pointerId: 7 });
  clickOnce("mouse", 550, 400, 1020, { pointerId: 8 });
  assert.deepEqual(zoomCalls, []);
  overLink = false;

  scrollbarHit = true;
  clickOnce("mouse", 1095, 400, 1100, { pointerId: 9 });
  clickOnce("mouse", 1095, 400, 1220, { pointerId: 10 });
  assert.deepEqual(zoomCalls, []);
  scrollbarHit = false;

  clickOnce("mouse", 550, 400, 1300, { pointerId: 11, ctrlKey: true });
  clickOnce("mouse", 550, 400, 1420, { pointerId: 12, ctrlKey: true });
  assert.deepEqual(zoomCalls, []);

  hasSelection = true;
  clickOnce("mouse", 550, 400, 1500, { pointerId: 13 });
  assert.equal(hasSelection, false);
  clickOnce("mouse", 550, 400, 1620, { pointerId: 14 });
  assert.deepEqual(zoomCalls, []);

  viewport.dispatch(
    "pointerdown",
    makePointerEvent({ pointerType: "mouse", pointerId: 15, button: 0, clientX: 550, clientY: 400, timeStamp: 1800 })
  );
  viewport.dispatch(
    "pointermove",
    makePointerEvent({ pointerType: "mouse", pointerId: 15, clientX: 500, clientY: 400, timeStamp: 1830 })
  );
  viewport.dispatch(
    "pointerup",
    makePointerEvent({ pointerType: "mouse", pointerId: 15, clientX: 490, clientY: 400, timeStamp: 1860 })
  );
  clickOnce("mouse", 490, 400, 1920, { pointerId: 16 });
  assert.deepEqual(zoomCalls, []);
  dragStarts.length = 0;

  // 2) Touch (finger) double-tap zooms on center non-text at Fit, preserves edge-tap turns at Fit,
  //    and works anywhere on non-text when zoomed in (even with slight pan-threshold jitter <= 10px).
  clickOnce("touch", 550, 400, 2100, { pointerId: 20 });
  clickOnce("touch", 556, 404, 2260, { pointerId: 21 });
  assert.deepEqual(zoomCalls, [{ x: 556, y: 404 }]);
  zoomCalls.length = 0;

  // Outer 18% edge taps still turn pages at Fit instead of double-tap zooming.
  clickOnce("touch", 150, 400, 2400, { pointerId: 22 });
  clickOnce("touch", 150, 400, 2550, { pointerId: 23 });
  assert.deepEqual(turnCalls, [-1, -1]);
  assert.deepEqual(zoomCalls, []);
  turnCalls.length = 0;

  // When zoomed in, double-tap near edge with tiny 5px jitter during pan toggles back to Fit.
  zoomed = true;
  for (const [id, t] of [
    [24, 2700],
    [25, 2860],
  ]) {
    viewport.dispatch(
      "pointerdown",
      makePointerEvent({ pointerType: "touch", pointerId: id, clientX: 150, clientY: 400, timeStamp: t })
    );
    viewport.dispatch(
      "pointermove",
      makePointerEvent({ pointerType: "touch", pointerId: id, clientX: 155, clientY: 400, timeStamp: t + 10 })
    );
    viewport.dispatch(
      "pointerup",
      makePointerEvent({ pointerType: "touch", pointerId: id, clientX: 150, clientY: 400, timeStamp: t + 25 })
    );
  }
  assert.deepEqual(zoomCalls, [{ x: 150, y: 400 }]);
  zoomCalls.length = 0;

  // Touch over text does not trigger double-tap zoom.
  overText = true;
  clickOnce("touch", 550, 400, 3000, { pointerId: 26 });
  clickOnce("touch", 550, 400, 3140, { pointerId: 27 });
  assert.deepEqual(zoomCalls, []);
  overText = false;

  // 3) Pen double-tap works zoomed in on non-text too, while pen on text skips zoom.
  clickOnce("pen", 700, 500, 3300, { pointerId: 28 });
  clickOnce("pen", 702, 501, 3440, { pointerId: 29 });
  assert.deepEqual(zoomCalls, [{ x: 702, y: 501 }]);
  zoomCalls.length = 0;

  overText = true;
  clickOnce("pen", 700, 500, 3600, { pointerId: 30 });
  clickOnce("pen", 700, 500, 3720, { pointerId: 31 });
  assert.deepEqual(zoomCalls, []);
  overText = false;
  zoomed = false;

  // 4) Reflowable EPUB mode (supportsZoom = false) never triggers double-click/double-tap zoom.
  supportsZoom = false;
  supportsTextSelection = false;
  for (const pt of ["mouse", "touch", "pen"]) {
    clickOnce(pt, 550, 400, 4000, { pointerId: 40 });
    clickOnce(pt, 550, 400, 4120, { pointerId: 41 });
  }
  assert.deepEqual(zoomCalls, []);

  controller.destroy();
});
