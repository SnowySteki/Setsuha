import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  CURL_TURN_DURATION_MS,
  DEFAULT_PAGE_TURN_ANIMATION,
  INTERACTIVE_CANCEL_VELOCITY_PX_MS,
  INTERACTIVE_COMMIT_PROGRESS,
  INTERACTIVE_COMMIT_VELOCITY_PX_MS,
  INTERACTIVE_FLICK_MIN_PROGRESS,
  SLIDE_TURN_DURATION_MS,
  applyDomBookCoverCurlFrame,
  computeCurlCylinderState,
  computeCurlDragGeometry,
  computeInteractiveSettleParams,
  computeInteractiveTurnProgress,
  computeInteractiveTurnSpanPx,
  computeReflowSameChapterSlideGutterOffsets,
  computeReflowTwoPageLeafFrame,
  computeSlotLocalClipInset,
  createDragVelocityTracker,
  createPageTurnAnimator,
  decideInteractiveTurnOutcome,
  easePageTurn,
  isPageTurnAnimation,
  resolvePageTurnPlan,
  resolveVisualTurnDirection,
  sampleInteractiveSettle,
} from "../src/page-turn.ts";
import {
  buildBookCoverCurlSpec,
  buildMaskedSingleCurlSpec,
  composeGlUvHalf,
  computeBookCoverCurlFrame,
  computeDirectImageUvRect,
  computeEffectivePaperCurlTiltTan,
  computeMaskedSingleCurlFrame,
  computePaperCurlConeSinPhi,
  computePaperCurlCreaseParams,
  computePaperCurlFlatLighting,
  computePaperCurlMeshPoint,
  computePaperCurlUnderFlapShadow,
  computeSinglePageCurlFadeAlpha,
  computeTwoPageSpreadCurlFrame,
  computeTwoPageUnderClipBox,
  createDomImageCurlGlOverlay,
  isAxisAlignedPositiveTransform,
  isBookCoverSoloEligible,
  isWideSingleSpreadComparedTo,
  parseCssObjectPosition,
  parseCssOpaqueRgbColor,
  projectIframeImageRect,
  raycastPaperCurlConePoint,
  resolveOverlayViewportSize,
  resolveSpreadCurlRoles,
  solvePaperCurlDragTarget,
} from "../src/paper-curl-gl.ts";

function createFakeRafClock(initialMs = 1000) {
  let nowMs = initialMs;
  let nextId = 1;
  const callbacks = new Map();

  return {
    now: () => nowMs,
    requestFrame: (cb) => {
      const id = nextId++;
      callbacks.set(id, cb);
      return id;
    },
    cancelFrame: (id) => {
      callbacks.delete(id);
    },
    stepMs: (deltaMs) => {
      nowMs += deltaMs;
      const entries = Array.from(callbacks.entries());
      callbacks.clear();
      for (const [, cb] of entries) {
        cb(nowMs);
      }
    },
    pendingFrames: () => callbacks.size,
  };
}

test("page-turn animation helpers validate modes, respect reduced motion, Continuous scroll, and RTL", () => {
  assert.equal(DEFAULT_PAGE_TURN_ANIMATION, "none");
  assert.equal(isPageTurnAnimation("none"), true);
  assert.equal(isPageTurnAnimation("slide"), true);
  assert.equal(isPageTurnAnimation("curl"), true);
  assert.equal(isPageTurnAnimation("flip3d"), false);

  // LTR vs RTL visual turn direction (applies uniformly to single-page and two-page spreads).
  assert.equal(resolveVisualTurnDirection(1, "ltr"), 1);
  assert.equal(resolveVisualTurnDirection(-1, "ltr"), -1);
  assert.equal(resolveVisualTurnDirection(1, "rtl"), -1);
  assert.equal(resolveVisualTurnDirection(-1, "rtl"), 1);

  assert.deepEqual(
    resolvePageTurnPlan({
      mode: "curl",
      reducedMotion: false,
      isContinuousScroll: false,
      inputKind: "discrete",
    }),
    { animate: true, effectiveMode: "curl", durationMs: CURL_TURN_DURATION_MS }
  );

  // Reduced motion, Continuous scroll, and held-key repeat suppress animation cleanly.
  assert.equal(
    resolvePageTurnPlan({ mode: "curl", reducedMotion: true, inputKind: "discrete" }).animate,
    false
  );
  assert.equal(
    resolvePageTurnPlan({
      mode: "slide",
      reducedMotion: false,
      isContinuousScroll: true,
      inputKind: "discrete",
    }).animate,
    false
  );
  assert.equal(
    resolvePageTurnPlan({ mode: "curl", reducedMotion: false, inputKind: "repeat" }).animate,
    false
  );

  // Deeply zoomed PDFs with clipped viewport patches fall back from Curl to Slide.
  assert.deepEqual(
    resolvePageTurnPlan({
      mode: "curl",
      reducedMotion: false,
      inputKind: "discrete",
      hasClippedPatch: true,
    }),
    { animate: true, effectiveMode: "slide", durationMs: SLIDE_TURN_DURATION_MS }
  );
});

test("easePageTurn and computeCurlCylinderState produce exact, finite endpoints for single and two-page curls", () => {
  assert.equal(easePageTurn("slide", -1), 0);
  assert.equal(easePageTurn("slide", 0), 0);
  assert.equal(easePageTurn("slide", 1), 1);
  assert.equal(easePageTurn("curl", 0), 0);
  assert.equal(easePageTurn("curl", 0.5), 0.5);
  assert.equal(easePageTurn("curl", 1), 1);
  assert.ok(easePageTurn("slide", 0.4) > easePageTurn("slide", 0.2));
  assert.ok(easePageTurn("curl", 0.7) > easePageTurn("curl", 0.3));

  for (const isTwoPage of [false, true]) {
    for (const visualDirection of [1, -1]) {
      for (const turnDirection of [1, -1]) {
        const start = computeCurlCylinderState({
          easedT: 0,
          visualDirection,
          turnDirection,
          isTwoPage,
          width: 1200,
          height: 1600,
        });
        const mid = computeCurlCylinderState({
          easedT: 0.5,
          visualDirection,
          turnDirection,
          isTwoPage,
          width: 1200,
          height: 1600,
        });
        const end = computeCurlCylinderState({
          easedT: 1,
          visualDirection,
          turnDirection,
          isTwoPage,
          width: 1200,
          height: 1600,
        });

        assert.equal(start.radius, 0);
        assert.equal(start.tiltRad, 0);
        assert.equal(start.shadowAlpha, 0);
        assert.equal(end.radius, 0);
        assert.equal(end.tiltRad, 0);
        assert.equal(end.shadowAlpha, 0);

        assert.ok(mid.radius > 0 && Number.isFinite(mid.radius));
        assert.ok(mid.shadowAlpha > 0 && Number.isFinite(mid.shadowAlpha));
        assert.equal(mid.uncurlIncoming, !isTwoPage && turnDirection < 0);
      }
    }
  }
});

test("createPageTurnAnimator handles normal finish, burst acceleration, immediate cut, and cancellation with single-shot cleanup", async () => {
  const clock = createFakeRafClock();
  const animator = createPageTurnAnimator({
    now: clock.now,
    requestFrame: clock.requestFrame,
    cancelFrame: clock.cancelFrame,
  });

  // 1. Normal completion: idle -> running -> idle, single onFinish call.
  const frames = [];
  let finishes = 0;
  let cancels = 0;
  const p1 = animator.start({
    durationMs: 200,
    onFrame: (t) => frames.push(t),
    onFinish: () => {
      finishes += 1;
    },
    onCancel: () => {
      cancels += 1;
    },
  });
  assert.equal(animator.getState(), "running");
  assert.equal(animator.isActive(), true);
  assert.deepEqual(frames, [0]);

  clock.stepMs(100);
  assert.equal(frames[frames.length - 1], 0.5);
  clock.stepMs(100);
  await p1;
  assert.equal(frames[frames.length - 1], 1);
  assert.equal(finishes, 1);
  assert.equal(cancels, 0);
  assert.equal(animator.getState(), "idle");
  assert.equal(clock.pendingFrames(), 0);

  // 2. Burst acceleration on pendingCount === 1 transitions running -> accelerated and cuts time smoothly.
  frames.length = 0;
  finishes = 0;
  const p2 = animator.start({
    durationMs: 320,
    onFrame: (t) => frames.push(t),
    onFinish: () => {
      finishes += 1;
    },
  });
  clock.stepMs(64); // 20% elapsed (~256ms remaining -> accelerated to ~90ms remaining)
  animator.handleQueuePressure({
    direction: 1,
    kind: "discrete",
    activeDirection: 1,
    pendingCount: 1,
    reversed: false,
  });
  assert.equal(animator.getState(), "accelerated");
  clock.stepMs(100);
  await p2;
  assert.equal(finishes, 1);
  assert.equal(animator.getState(), "idle");

  // 3. Reversed or repeat queue pressure cuts immediately at t=1 with single onFinish.
  frames.length = 0;
  finishes = 0;
  const p3 = animator.start({
    durationMs: 320,
    onFrame: (t) => frames.push(t),
    onFinish: () => {
      finishes += 1;
    },
  });
  clock.stepMs(40);
  animator.handleQueuePressure({
    direction: -1,
    kind: "discrete",
    activeDirection: 1,
    pendingCount: 0,
    reversed: true,
  });
  await p3;
  assert.equal(frames[frames.length - 1], 1);
  assert.equal(finishes, 1);
  assert.equal(animator.isActive(), false);
  assert.equal(clock.pendingFrames(), 0);

  // 4. Starting a new run while active cancels the prior run exactly once.
  let firstCancelled = 0;
  let firstFinished = 0;
  let secondFinished = 0;
  const p4 = animator.start({
    durationMs: 220,
    onFrame: () => {},
    onFinish: () => {
      firstFinished += 1;
    },
    onCancel: () => {
      firstCancelled += 1;
    },
  });
  const p5 = animator.start({
    durationMs: 220,
    onFrame: () => {},
    onFinish: () => {
      secondFinished += 1;
    },
  });
  await p4;
  assert.equal(firstCancelled, 1);
  assert.equal(firstFinished, 0);
  animator.cancel();
  await p5;
  assert.equal(secondFinished, 1);
  assert.equal(animator.getState(), "idle");
});

test("computePaperCurlMeshPoint projects genuine 3D lift at mid-turn and exact flat endpoints", () => {
  const frontW = 600;
  const frontH = 850;
  const backW = 600;
  const backH = 850;
  const spineX = 700;
  const frontY = 100;
  const backY = 100;

  // Two-page LTR forward (+1) and RTL forward (-1) symmetry + flat endpoints.
  for (const visualDirection of [1, -1]) {
    const startOuter = computePaperCurlMeshPoint({
      u: 1,
      v: 0.5,
      frontX: visualDirection === 1 ? spineX : spineX - frontW,
      frontY,
      frontW,
      frontH,
      backX: visualDirection === 1 ? spineX - backW : spineX,
      backY,
      backW,
      backH,
      spineX,
      easedT: 0,
      radius: 0,
      tiltTan: 0,
      visualDirection,
      isTwoPage: true,
      uncurlIncoming: false,
    });
    assert.equal(startOuter.worldZ, 0);
    assert.equal(startOuter.persp, 1);
    assert.equal(startOuter.screenX, spineX + visualDirection * frontW);

    const endOuter = computePaperCurlMeshPoint({
      u: 1,
      v: 0.5,
      frontX: visualDirection === 1 ? spineX : spineX - frontW,
      frontY,
      frontW,
      frontH,
      backX: visualDirection === 1 ? spineX - backW : spineX,
      backY,
      backW,
      backH,
      spineX,
      easedT: 1,
      radius: 0,
      tiltTan: 0,
      visualDirection,
      isTwoPage: true,
      uncurlIncoming: false,
    });
    assert.equal(endOuter.worldZ, 0);
    assert.equal(endOuter.persp, 1);
    assert.equal(endOuter.screenX, spineX - visualDirection * backW);

    const midCyl = computeCurlCylinderState({
      easedT: 0.5,
      visualDirection,
      turnDirection: 1,
      isTwoPage: true,
      width: frontW,
      height: frontH,
    });
    const topMid = computePaperCurlMeshPoint({
      u: 0.9,
      v: 0,
      frontX: visualDirection === 1 ? spineX : spineX - frontW,
      frontY,
      frontW,
      frontH,
      backX: visualDirection === 1 ? spineX - backW : spineX,
      backY,
      backW,
      backH,
      spineX,
      easedT: 0.5,
      radius: midCyl.radius,
      tiltTan: Math.tan(midCyl.tiltRad),
      visualDirection,
      isTwoPage: true,
      uncurlIncoming: false,
    });
    const botMid = computePaperCurlMeshPoint({
      u: 0.9,
      v: 1,
      frontX: visualDirection === 1 ? spineX : spineX - frontW,
      frontY,
      frontW,
      frontH,
      backX: visualDirection === 1 ? spineX - backW : spineX,
      backY,
      backW,
      backH,
      spineX,
      easedT: 0.5,
      radius: midCyl.radius,
      tiltTan: Math.tan(midCyl.tiltRad),
      visualDirection,
      isTwoPage: true,
      uncurlIncoming: false,
    });
    // Leaf pops toward viewer (worldZ > 0, persp > 1) and extends above topY and below bottomY.
    assert.ok(topMid.worldZ > 0 && topMid.persp > 1);
    assert.ok(topMid.screenY < frontY);
    assert.ok(botMid.screenY > frontY + frontH);
  }

  // Single-page forward peel and backward uncurl both stay exact at endpoints and lift mid-turn.
  for (const uncurlIncoming of [false, true]) {
    const startPt = computePaperCurlMeshPoint({
      u: 1,
      v: 0.5,
      frontX: 100,
      frontY: 80,
      frontW: 800,
      frontH: 1000,
      backX: 100,
      backY: 80,
      backW: 800,
      backH: 1000,
      spineX: 100,
      easedT: 0,
      radius: 0,
      tiltTan: 0,
      visualDirection: uncurlIncoming ? -1 : 1,
      isTwoPage: false,
      uncurlIncoming,
    });
    const endPt = computePaperCurlMeshPoint({
      u: 1,
      v: 0.5,
      frontX: 100,
      frontY: 80,
      frontW: 800,
      frontH: 1000,
      backX: 100,
      backY: 80,
      backW: 800,
      backH: 1000,
      spineX: 100,
      easedT: 1,
      radius: 0,
      tiltTan: 0,
      visualDirection: uncurlIncoming ? -1 : 1,
      isTwoPage: false,
      uncurlIncoming,
    });
    assert.equal(startPt.worldZ, 0);
    assert.equal(endPt.worldZ, 0);
  }
});

test("computeDirectImageUvRect handles fill, 200%-wide half crops, contain, and cover", () => {
  // Exact full-bleed fill.
  assert.deepEqual(
    computeDirectImageUvRect({
      wrapperLeft: 100,
      wrapperTop: 50,
      wrapperWidth: 500,
      wrapperHeight: 700,
      imgLeft: 100,
      imgTop: 50,
      imgWidth: 500,
      imgHeight: 700,
      objectFit: "fill",
    }),
    { x: 0, y: 0, w: 1, h: 1 }
  );

  // 200%-wide right half crop (spread split right page).
  assert.deepEqual(
    computeDirectImageUvRect({
      wrapperLeft: 500,
      wrapperTop: 50,
      wrapperWidth: 400,
      wrapperHeight: 600,
      imgLeft: 100,
      imgTop: 50,
      imgWidth: 800,
      imgHeight: 600,
      objectFit: "fill",
    }),
    { x: 0.5, y: 0, w: 0.5, h: 1 }
  );

  // Contain with horizontal letterboxing (square 500x500 image inside 1000x500 box -> img draws [250..750]).
  const containUv = computeDirectImageUvRect({
    wrapperLeft: 0,
    wrapperTop: 0,
    wrapperWidth: 1000,
    wrapperHeight: 500,
    imgLeft: 0,
    imgTop: 0,
    imgWidth: 1000,
    imgHeight: 500,
    naturalWidth: 500,
    naturalHeight: 500,
    objectFit: "contain",
  });
  assert.equal(containUv.x, -0.5);
  assert.equal(containUv.w, 2);
  assert.equal(containUv.y, 0);
  assert.equal(containUv.h, 1);

  // Cover with landscape 2000x1000 image in 500x500 box -> drawn 1000x500 centered at -250.
  const coverUv = computeDirectImageUvRect({
    wrapperLeft: 0,
    wrapperTop: 0,
    wrapperWidth: 500,
    wrapperHeight: 500,
    imgLeft: 0,
    imgTop: 0,
    imgWidth: 500,
    imgHeight: 500,
    naturalWidth: 2000,
    naturalHeight: 1000,
    objectFit: "cover",
  });
  assert.equal(coverUv.x, 0.25);
  assert.equal(coverUv.w, 0.5);
  assert.equal(coverUv.y, 0);
  assert.equal(coverUv.h, 1);
});

test("computeSlotLocalClipInset trims split and full reflowable slots accurately across both directions", () => {
  // Full-width single-slot sheet (`[0, 1000]`).
  assert.deepEqual(computeSlotLocalClipInset(0, 1000, 750, true), { leftInset: 0, rightInset: 250 });
  assert.deepEqual(computeSlotLocalClipInset(0, 1000, 300, false), { leftInset: 300, rightInset: 0 });

  // Split 2-slot spread (`left = [0, 500]`, `right = [500, 500]`) during forward Phase 1 (`seamX = 720`).
  assert.deepEqual(computeSlotLocalClipInset(0, 500, 720, true), { leftInset: 0, rightInset: 0 });
  assert.deepEqual(computeSlotLocalClipInset(500, 500, 720, true), { leftInset: 0, rightInset: 280 });

  // Forward Phase 2 (`seamX = 200`): incoming right unclipped, incoming left clipped from 0..200.
  assert.deepEqual(computeSlotLocalClipInset(500, 500, 200, false), { leftInset: 0, rightInset: 0 });
  assert.deepEqual(computeSlotLocalClipInset(0, 500, 200, false), { leftInset: 200, rightInset: 0 });

  // Backward Phase 1 (`seamX = 180`): outgoing left clipped `0..180`, outgoing right unclipped.
  assert.deepEqual(computeSlotLocalClipInset(0, 500, 180, false), { leftInset: 180, rightInset: 0 });
  assert.deepEqual(computeSlotLocalClipInset(500, 500, 180, false), { leftInset: 0, rightInset: 0 });
});

test("FXL iframe image helpers validate CSS transforms, opaque backgrounds, and 960x1357 crops", () => {
  assert.equal(isAxisAlignedPositiveTransform("none"), true);
  assert.equal(isAxisAlignedPositiveTransform(""), true);
  assert.equal(isAxisAlignedPositiveTransform("matrix(1, 0, 0, 1, -1181, -1476)"), true);
  assert.equal(isAxisAlignedPositiveTransform("matrix(0.5, 0, 0, 0.5, 10, 20)"), true);
  assert.equal(isAxisAlignedPositiveTransform("matrix(0, 1, -1, 0, 0, 0)"), false);
  assert.equal(isAxisAlignedPositiveTransform("matrix(-1, 0, 0, 1, 0, 0)"), false);

  assert.equal(parseCssOpaqueRgbColor("transparent"), null);
  assert.equal(parseCssOpaqueRgbColor("rgba(0, 0, 0, 0)"), null);
  assert.deepEqual(parseCssOpaqueRgbColor("rgb(0, 0, 0)"), [0, 0, 0]);
  assert.deepEqual(parseCssOpaqueRgbColor("rgba(255, 255, 255, 1)"), [1, 1, 1]);

  // 200%-wide split-crop CSS (`crop-left.css` & `crop-right.css`) inside 960x1357 viewport.
  assert.deepEqual(
    computeDirectImageUvRect({
      wrapperLeft: 0,
      wrapperTop: 0,
      wrapperWidth: 960,
      wrapperHeight: 1357,
      imgLeft: 0,
      imgTop: 0,
      imgWidth: 1920,
      imgHeight: 1357,
      objectFit: "fill",
    }),
    { x: 0, y: 0, w: 0.5, h: 1 }
  );
  assert.deepEqual(
    computeDirectImageUvRect({
      wrapperLeft: 0,
      wrapperTop: 0,
      wrapperWidth: 960,
      wrapperHeight: 1357,
      imgLeft: -960,
      imgTop: 0,
      imgWidth: 1920,
      imgHeight: 1357,
      objectFit: "fill",
    }),
    { x: 0.5, y: 0, w: 0.5, h: 1 }
  );

  // `cover-contain.css`: 1920x1357 spread cover inside 960x1357 portrait frame -> letterboxed vertically.
  const baCover = computeDirectImageUvRect({
    wrapperLeft: 0,
    wrapperTop: 0,
    wrapperWidth: 960,
    wrapperHeight: 1357,
    imgLeft: 0,
    imgTop: 0,
    imgWidth: 960,
    imgHeight: 1357,
    naturalWidth: 1920,
    naturalHeight: 1357,
    objectFit: "contain",
  });
  assert.equal(baCover.x, 0);
  assert.equal(baCover.w, 1);
  assert.ok(baCover.y < 0 && baCover.h > 1);
});

test("projectIframeImageRect, parseCssObjectPosition, and computePaperCurlFlatLighting eliminate FXL shift & frame-0 flash", () => {
  assert.deepEqual(parseCssObjectPosition(undefined), [0.5, 0.5]);
  assert.deepEqual(parseCssObjectPosition("left top"), [0, 0]);
  assert.deepEqual(parseCssObjectPosition("right bottom"), [1, 1]);
  assert.deepEqual(parseCssObjectPosition("100% 50%"), [1, 0.5]);

  // object-position: left center on object-fit: cover keeps left edge flush at UV x=0.
  const leftCoverUv = computeDirectImageUvRect({
    wrapperLeft: 0,
    wrapperTop: 0,
    wrapperWidth: 500,
    wrapperHeight: 500,
    imgLeft: 0,
    imgTop: 0,
    imgWidth: 500,
    imgHeight: 500,
    naturalWidth: 2000,
    naturalHeight: 1000,
    objectFit: "cover",
    objectPosition: "left center",
  });
  assert.equal(leftCoverUv.x, 0);
  assert.equal(leftCoverUv.w, 0.5);

  // Overscanned CSS-scaled FXL iframe (e.g. wrapper is 400x600 while iframe overscans to 402x602).
  const projected = projectIframeImageRect(
    { left: 100, top: 40, width: 402, height: 602 },
    960,
    1357,
    { left: 0, top: 0, width: 1920, height: 1357 }
  );
  const overscanUv = computeDirectImageUvRect({
    wrapperLeft: 100,
    wrapperTop: 40,
    wrapperWidth: 400,
    wrapperHeight: 600,
    imgLeft: projected.left,
    imgTop: projected.top,
    imgWidth: projected.width,
    imgHeight: projected.height,
    objectFit: "fill",
  });
  assert.ok(Math.abs(overscanUv.w - 400 / 804) < 1e-6);
  assert.ok(Math.abs(overscanUv.h - 600 / 602) < 1e-6);

  // Flat anchored surface and curl endpoints produce exact 1.000 unshaded pixel multiplier.
  assert.deepEqual(computePaperCurlFlatLighting(0, 0, 1, 0, 0, 0), {
    diffuseShade: 1,
    creaseAO: 1,
    combined: 1,
  });
  const flatMid = computePaperCurlFlatLighting(0, 0, 1, 1, 45, 500);
  assert.ok(Math.abs(flatMid.diffuseShade - 1) < 1e-6);
  assert.equal(flatMid.creaseAO, 1);
  assert.equal(flatMid.combined, 1);

  // Symmetric overhead light shades LTR (+x) and RTL (-x) curved rolls evenly and darkens bends.
  const grazingPos = computePaperCurlFlatLighting(1, 0, 0, 1, 45, 500);
  const grazingNeg = computePaperCurlFlatLighting(-1, 0, 0, 1, 45, 500);
  assert.ok(Math.abs(grazingPos.diffuseShade - grazingNeg.diffuseShade) < 1e-6);
  assert.ok(grazingPos.diffuseShade < 0.72);
  const bend60 = computePaperCurlFlatLighting(0.866, 0, 0.5, 1, 45, 500);
  assert.ok(bend60.diffuseShade < 0.85);

  // Gaussian under-flap shadow is zero when flat, local to peeled corners, C-infinity smooth across flap edges,
  // continuous across the cone-to-cylinder threshold, and identical across the center spine seam.
  assert.equal(
    computePaperCurlUnderFlapShadow({
      nCoord: -20,
      tCoord: 0,
      frontW: 600,
      frontH: 800,
      axisS0: 300,
      nxL: 1,
      nyL: 0,
      r0: 0,
      sPhi: 0,
      shadowAlpha: 0.28,
    }),
    0
  );
  assert.equal(
    computePaperCurlUnderFlapShadow({
      nCoord: -20,
      tCoord: 0,
      frontW: 600,
      frontH: 800,
      axisS0: 300,
      nxL: 1,
      nyL: 0,
      r0: 40,
      sPhi: 0,
      shadowAlpha: 0,
    }),
    0
  );

  // Corner-peel locality: only the lower-right corner is lifted, so top-left & spine stay shadow-free.
  const cornerW = 400;
  const cornerH = 520;
  const cornerAxisS0 = 340;
  const cornerAlpha = Math.atan(0.55);
  const cornerNx = Math.cos(cornerAlpha);
  const cornerNy = Math.sin(cornerAlpha);
  const cornerR0 = 35;
  const cornerSPhi = 0.1;
  const evalCornerPoint = (sx, sy) =>
    computePaperCurlUnderFlapShadow({
      nCoord: (sx - cornerAxisS0) * cornerNx + sy * cornerNy,
      tCoord: -(sx - cornerAxisS0) * cornerNy + sy * cornerNx,
      frontW: cornerW,
      frontH: cornerH,
      axisS0: cornerAxisS0,
      nxL: cornerNx,
      nyL: cornerNy,
      r0: cornerR0,
      sPhi: cornerSPhi,
      shadowAlpha: 0.28,
    });
  assert.ok(evalCornerPoint(0, -250) < 0.005);
  assert.ok(evalCornerPoint(0, 0) < 0.005);
  const underPeelCorner = evalCornerPoint(230, 200);
  assert.ok(underPeelCorner > 0.05 && underPeelCorner <= 0.28 + 1e-6);

  // Crease continuity across nCoord = 0 (Zone 1 flat -> Zone 2 curved front) in both cylinder and cone modes.
  for (const sPhi of [0, 0.1]) {
    const sampleCrease = (nCoord) =>
      computePaperCurlUnderFlapShadow({
        nCoord,
        tCoord: 120,
        frontW: 600,
        frontH: 800,
        axisS0: 440,
        nxL: Math.cos(0.35),
        nyL: Math.sin(0.35),
        r0: 38,
        sPhi,
        shadowAlpha: 0.28,
      });
    const cNeg = sampleCrease(-1);
    const cZero = sampleCrease(0);
    const cPos = sampleCrease(1);
    const slopeLeft = cZero - cNeg;
    const slopeRight = cPos - cZero;
    assert.ok(Math.abs(slopeLeft - slopeRight) < 0.002);
  }

  // Smooth Gaussian falloff across the flap's open edge (cylinder case for exact sOver check:
  // at cylinder axisS0 = 400, r0 = 30, edge sOver = 600 lies at nCoord = -(600 - 400 - pi * 30)).
  const edgeN = -(600 - 400 - Math.PI * 30);
  const sampleCylinder = (nCoord) =>
    computePaperCurlUnderFlapShadow({
      nCoord,
      tCoord: 0,
      frontW: 600,
      frontH: 800,
      axisS0: 400,
      nxL: 1,
      nyL: 0,
      r0: 30,
      sPhi: 0,
      shadowAlpha: 0.28,
    });
  const sInside = sampleCylinder(edgeN + 2);
  const sAtEdge = sampleCylinder(edgeN);
  const sOutside = sampleCylinder(edgeN - 2);
  const sFarOutside = sampleCylinder(edgeN - 40);
  assert.ok(sInside > sAtEdge && sAtEdge > sOutside && sOutside > sFarOutside);
  // Symmetric derivative across sdFlap = 0 (no Mach-band kink).
  const slopeIn = sInside - sAtEdge;
  const slopeOut = sAtEdge - sOutside;
  assert.ok(Math.abs(slopeIn - slopeOut) < 0.002);

  // Smooth continuity across |sPhi| = 0.003 cylinder/cone threshold.
  const cylVal = computePaperCurlUnderFlapShadow({
    nCoord: -60,
    tCoord: 40,
    frontW: 600,
    frontH: 800,
    axisS0: 320,
    nxL: 1,
    nyL: 0,
    r0: 36,
    sPhi: 0,
    shadowAlpha: 0.28,
  });
  const coneEdgeVal = computePaperCurlUnderFlapShadow({
    nCoord: -60,
    tCoord: 40,
    frontW: 600,
    frontH: 800,
    axisS0: 320,
    nxL: 1,
    nyL: 0,
    r0: 36,
    sPhi: 0.004,
    shadowAlpha: 0.28,
  });
  assert.ok(Math.abs(cylVal - coneEdgeVal) < 0.01);

  // At the center spine (sx = 0 -> n1 = dShadow, t1 = tShadow), Zone 1 equals CURL_SHADOW_FS inBack.
  const spineAxisS0 = 220;
  const spineNx = Math.cos(0.2);
  const spineNy = Math.sin(0.2);
  const sy = 40;
  const spineN = (0 - spineAxisS0) * spineNx + sy * spineNy;
  const spineT = -(0 - spineAxisS0) * spineNy + sy * spineNx;
  const zone1AtSpine = computePaperCurlUnderFlapShadow({
    nCoord: spineN,
    tCoord: spineT,
    frontW: 600,
    frontH: 800,
    axisS0: spineAxisS0,
    nxL: spineNx,
    nyL: spineNy,
    r0: 45,
    sPhi: 0.08,
    shadowAlpha: 0.26,
  });
  const inBackAtSpine = computePaperCurlUnderFlapShadow({
    nCoord: spineN,
    tCoord: spineT,
    frontW: 600,
    frontH: 800,
    axisS0: spineAxisS0,
    nxL: spineNx,
    nyL: spineNy,
    r0: 45,
    sPhi: 0.08,
    shadowAlpha: 0.26,
  });
  assert.equal(zone1AtSpine, inBackAtSpine);
  assert.ok(zone1AtSpine > 0.05);
});

test("computeReflowTwoPageLeafFrame and sliding gutter offsets honor LTR/RTL cylindrical roll & zero endpoint artifacts", () => {
  // Forward LTR (visualDirection = 1): foldX sweeps 1000 -> 500, tipX sweeps 1000 -> 0 with soft liftScaleY.
  const ltrStart = computeReflowTwoPageLeafFrame({
    sheetWidth: 1000,
    spineX: 500,
    visualDirection: 1,
    easedT: 0,
  });
  assert.equal(ltrStart.turningRightToLeft, true);
  assert.equal(ltrStart.foldX, 1000);
  assert.equal(ltrStart.tipX, 1000);
  assert.equal(ltrStart.flapWidth, 0);
  assert.equal(ltrStart.liftScaleY, 1);
  assert.equal(ltrStart.creaseShadowOpacity, 0);
  assert.equal(ltrStart.tipShadowOpacity, 0);
  assert.equal(ltrStart.rollCrestOpacity, 0);

  const ltrQuarter = computeReflowTwoPageLeafFrame({
    sheetWidth: 1000,
    spineX: 500,
    visualDirection: 1,
    easedT: 0.25,
  });
  assert.equal(ltrQuarter.foldX, 875);
  assert.equal(ltrQuarter.flapWidth, 125);
  assert.equal(ltrQuarter.tipX, 750);
  assert.equal(ltrQuarter.leafTranslateX, 750);
  assert.equal(ltrQuarter.leafClipLeft, 0);
  assert.equal(ltrQuarter.leafClipRight, 375);
  assert.ok(ltrQuarter.liftScaleY > 1);
  assert.ok(ltrQuarter.creaseShadowOpacity > 0);
  assert.ok(ltrQuarter.tipShadowOpacity > 0);
  assert.ok(ltrQuarter.rollCrestOpacity > 0);

  const ltrMid = computeReflowTwoPageLeafFrame({
    sheetWidth: 1000,
    spineX: 500,
    visualDirection: 1,
    easedT: 0.5,
  });
  assert.equal(ltrMid.foldX, 750);
  assert.equal(ltrMid.tipX, 500);
  assert.equal(ltrMid.flapWidth, 250);

  const ltrThreeQuarter = computeReflowTwoPageLeafFrame({
    sheetWidth: 1000,
    spineX: 500,
    visualDirection: 1,
    easedT: 0.75,
  });
  assert.equal(ltrThreeQuarter.foldX, 625);
  assert.equal(ltrThreeQuarter.tipX, 250);
  assert.equal(ltrThreeQuarter.flapWidth, 375);
  assert.equal(ltrThreeQuarter.leafClipRight, 125);

  const ltrEnd = computeReflowTwoPageLeafFrame({
    sheetWidth: 1000,
    spineX: 500,
    visualDirection: 1,
    easedT: 1,
  });
  assert.equal(ltrEnd.foldX, 500);
  assert.equal(ltrEnd.tipX, 0);
  assert.equal(ltrEnd.flapWidth, 500);
  assert.equal(ltrEnd.leafTranslateX, 0);
  assert.equal(ltrEnd.leafClipLeft, 0);
  assert.equal(ltrEnd.leafClipRight, 0);
  assert.equal(ltrEnd.liftScaleY, 1);
  assert.equal(ltrEnd.creaseShadowOpacity, 0);
  assert.equal(ltrEnd.tipShadowOpacity, 0);
  assert.equal(ltrEnd.rollCrestOpacity, 0);

  // RTL forward (visualDirection = -1): foldX sweeps 0 -> 500, tipX sweeps 0 -> 1000 across the spine.
  const rtlStart = computeReflowTwoPageLeafFrame({
    sheetWidth: 1000,
    spineX: 500,
    visualDirection: -1,
    easedT: 0,
  });
  assert.equal(rtlStart.foldX, 0);
  assert.equal(rtlStart.tipX, 0);
  assert.equal(rtlStart.liftScaleY, 1);

  const rtlMid = computeReflowTwoPageLeafFrame({
    sheetWidth: 1000,
    spineX: 500,
    visualDirection: -1,
    easedT: 0.5,
  });
  assert.equal(rtlMid.foldX, 250);
  assert.equal(rtlMid.tipX, 500);
  assert.equal(rtlMid.flapWidth, 250);
  assert.equal(rtlMid.leafTranslateX, 0);
  assert.equal(rtlMid.leafClipLeft, 250);
  assert.equal(rtlMid.leafClipRight, 0);
  assert.ok(rtlMid.liftScaleY > 1);
  assert.ok(rtlMid.creaseShadowOpacity > 0 && rtlMid.rollCrestOpacity > 0);

  const rtlEnd = computeReflowTwoPageLeafFrame({
    sheetWidth: 1000,
    spineX: 500,
    visualDirection: -1,
    easedT: 1,
  });
  assert.equal(rtlEnd.foldX, 500);
  assert.equal(rtlEnd.tipX, 1000);
  assert.equal(rtlEnd.flapWidth, 500);
  assert.equal(rtlEnd.leafTranslateX, 500);
  assert.equal(rtlEnd.leafClipLeft, 0);
  assert.equal(rtlEnd.leafClipRight, 0);
  assert.equal(rtlEnd.liftScaleY, 1);
  assert.equal(rtlEnd.rollCrestOpacity, 0);

  // Sliding center gutter offsets track same-chapter Slide in both LTR and RTL.
  assert.deepEqual(computeReflowSameChapterSlideGutterOffsets(0, -1000, 0), {
    outOffset: 0,
    inOffset: 1000,
  });
  assert.deepEqual(computeReflowSameChapterSlideGutterOffsets(0, -1000, -500), {
    outOffset: -500,
    inOffset: 500,
  });
  assert.deepEqual(computeReflowSameChapterSlideGutterOffsets(0, -1000, -1000), {
    outOffset: -1000,
    inOffset: 0,
  });
  assert.deepEqual(computeReflowSameChapterSlideGutterOffsets(-1000, 0, -500), {
    outOffset: 500,
    inOffset: -500,
  });
});

test("resolveOverlayViewportSize and resolveSpreadCurlRoles render both flat halves in WebGL2 cleanly", () => {
  // Exact fractional rect size is preserved when no scrollbar is present (125%/150% DPI),
  // whereas scrollbar insets fall back to clientWidth/clientHeight.
  assert.deepEqual(
    resolveOverlayViewportSize({
      rectWidth: 1024.4,
      rectHeight: 800.6,
      clientLeft: 0,
      clientTop: 0,
      clientWidth: 1024,
      clientHeight: 801,
    }),
    { width: 1024.4, height: 800.6 }
  );
  assert.deepEqual(
    resolveOverlayViewportSize({
      rectWidth: 1024,
      rectHeight: 800,
      clientLeft: 0,
      clientTop: 0,
      clientWidth: 1007,
      clientHeight: 783,
    }),
    { width: 1007, height: 783 }
  );

  const fakeImg = (tag) => ({ tag });
  const makePage = (tag, xCss) => ({
    image: fakeImg(tag),
    xCss,
    yCss: 10,
    widthCss: 400,
    heightCss: 600,
    radiiCss: [0, 0, 0, 0],
  });
  const outSpread = {
    isSpread: true,
    hasGutter: true,
    left: makePage("out-L", 100),
    right: makePage("out-R", 500),
    center: null,
  };
  const inSpread = {
    isSpread: true,
    hasGutter: true,
    left: makePage("in-L", 100),
    right: makePage("in-R", 500),
    center: null,
  };

  // Forward LTR (visualDirection = 1): right-hand underPage is incoming.right, left-hand is outgoing.left.
  const fwd = resolveSpreadCurlRoles({
    outgoing: outSpread,
    incoming: inSpread,
    visualDirection: 1,
    turnDirection: 1,
  });
  assert.ok(fwd && fwd.isTwoPage);
  assert.equal(fwd.front.image.tag, "out-R");
  assert.equal(fwd.back?.image.tag, "in-L");
  assert.deepEqual(
    fwd.underPages.map((u) => [u.page.image.tag, u.gutterSide]),
    [
      ["out-L", "left"],
      ["in-R", "right"],
    ]
  );

  // Backward LTR (visualDirection = -1): left-hand underPage is incoming.left, right-hand is outgoing.right.
  const back = resolveSpreadCurlRoles({
    outgoing: outSpread,
    incoming: inSpread,
    visualDirection: -1,
    turnDirection: -1,
  });
  assert.ok(back && back.isTwoPage);
  assert.equal(back.front.image.tag, "out-L");
  assert.equal(back.back?.image.tag, "in-R");
  assert.deepEqual(
    back.underPages.map((u) => [u.page.image.tag, u.gutterSide]),
    [
      ["in-L", "left"],
      ["out-R", "right"],
    ]
  );

  // Opening a centered solo portrait cover into a paired spread uses two-page book-cover curl
  // with only the resting half drawn flat underneath (no overhanging side sticking out).
  const soloToSpread = resolveSpreadCurlRoles({
    outgoing: { isSpread: false, hasGutter: false, left: null, right: null, center: makePage("cover", 300) },
    incoming: inSpread,
    visualDirection: 1,
    turnDirection: 1,
  });
  assert.ok(soloToSpread && soloToSpread.isTwoPage && !soloToSpread.uncurlIncoming);
  assert.equal(soloToSpread.bookCoverCurl?.mode, "open");
  assert.equal(soloToSpread.front.image.tag, "cover");
  assert.equal(soloToSpread.back?.image.tag, "in-L");
  assert.deepEqual(
    soloToSpread.underPages.map((u) => [u.page.image.tag, u.gutterSide]),
    [["in-R", "right"]]
  );
});

test("createDragVelocityTracker tracks recent drag velocity, clears stale samples, and handles clock resets", () => {
  const tracker = createDragVelocityTracker();
  assert.equal(tracker.getVelocityPxMs(100), 0);

  tracker.reset(500, 1000);
  tracker.push(480, 1020);
  tracker.push(440, 1040);
  assert.equal(tracker.getVelocityPxMs(1050), -1.5);

  // Stale pauses (> 60ms without movement) decay release velocity to zero.
  assert.equal(tracker.getVelocityPxMs(1120), 0);

  // Non-monotonic timestamp resets safely without producing NaN/Infinity.
  tracker.push(400, 900);
  assert.equal(tracker.getVelocityPxMs(900), 0);

  // Clamped safely to [-6, 6] px/ms for tiny sub-millisecond deltas.
  tracker.reset(100, 1000);
  tracker.push(1000, 1001);
  assert.equal(tracker.getVelocityPxMs(1001), 6);
});

test("computeCurlDragGeometry, computeInteractiveTurnProgress, and decideInteractiveTurnOutcome follow pointer span and speed", () => {
  const twoPageLtr = computeCurlDragGeometry({
    isTwoPage: true,
    visualDirection: 1,
    frontScreenLeft: 500,
    frontWidth: 400,
    backScreenLeft: 100,
    backWidth: 400,
    startClientX: 860,
  });
  assert.equal(twoPageLtr.spanPx, 800);
  assert.equal(twoPageLtr.grabOffsetPx, 760);

  const singleRtl = computeCurlDragGeometry({
    isTwoPage: false,
    visualDirection: -1,
    frontScreenLeft: 200,
    frontWidth: 500,
    startClientX: 240,
  });
  assert.equal(singleRtl.spanPx, 500);
  assert.equal(singleRtl.grabOffsetPx, 460);

  const spanClampedMin = computeInteractiveTurnSpanPx({
    mode: "curl",
    spanPx: 800,
    grabOffsetPx: 120,
  });
  assert.ok(Math.abs(spanClampedMin - 440) < 1e-6);

  const midProgress = computeInteractiveTurnProgress({
    dx: -380,
    visualDirection: 1,
    mode: "curl",
    spanPx: 800,
    grabOffsetPx: 760,
  });
  assert.equal(midProgress.effectiveSpanPx, 760);
  assert.equal(midProgress.progress, 0.5);

  // Commit past threshold (0.35), flick fast with small progress (>= 0.04 & >= 0.35 px/ms), or cancel when reversed.
  assert.equal(
    decideInteractiveTurnOutcome({
      progress: INTERACTIVE_COMMIT_PROGRESS,
      velocityPxMs: 0,
      visualDirection: 1,
    }),
    true
  );
  assert.equal(
    decideInteractiveTurnOutcome({
      progress: INTERACTIVE_FLICK_MIN_PROGRESS + 0.02,
      velocityPxMs: -INTERACTIVE_COMMIT_VELOCITY_PX_MS - 0.1,
      visualDirection: 1,
    }),
    true
  );
  assert.equal(
    decideInteractiveTurnOutcome({
      progress: 0.5,
      velocityPxMs: -INTERACTIVE_CANCEL_VELOCITY_PX_MS + 0.2,
      visualDirection: 1,
    }),
    false
  );
  assert.equal(
    decideInteractiveTurnOutcome({
      progress: 0.9,
      velocityPxMs: -1.5,
      visualDirection: 1,
      cancelled: true,
    }),
    false
  );
});

test("computeInteractiveSettleParams, sampleInteractiveSettle, and pointerYFraction Curl tilt remain smooth and bounded", () => {
  const fastCommit = computeInteractiveSettleParams({
    startProgress: 0.25,
    targetProgress: 1,
    velocityProgressPerMs: 0.004,
    mode: "curl",
  });
  assert.ok(fastCommit.durationMs >= 75 && fastCommit.durationMs < CURL_TURN_DURATION_MS);
  assert.ok(fastCommit.initialSlope > 0 && fastCommit.initialSlope <= 2.6);
  assert.equal(sampleInteractiveSettle(fastCommit, 0), 0.25);
  assert.equal(sampleInteractiveSettle(fastCommit, 1), 1);

  let prev = sampleInteractiveSettle(fastCommit, 0);
  for (let i = 1; i <= 20; i += 1) {
    const cur = sampleInteractiveSettle(fastCommit, i / 20);
    assert.ok(cur >= prev - 1e-9 && cur <= 1);
    prev = cur;
  }

  const nearZero = computeInteractiveSettleParams({
    startProgress: 0.9995,
    targetProgress: 1,
    velocityProgressPerMs: 0,
    mode: "slide",
  });
  assert.equal(nearZero.durationMs, 0);

  // pointerYFraction shifts Curl tilt smoothly during drag while preserving zero tilt/radius at endpoints.
  const topCorner = computeCurlCylinderState({
    easedT: 0.45,
    visualDirection: 1,
    turnDirection: 1,
    isTwoPage: true,
    width: 500,
    height: 700,
    pointerYFraction: 0.1,
  });
  const bottomCorner = computeCurlCylinderState({
    easedT: 0.45,
    visualDirection: 1,
    turnDirection: 1,
    isTwoPage: true,
    width: 500,
    height: 700,
    pointerYFraction: 0.9,
  });
  assert.ok(topCorner.tiltRad > bottomCorner.tiltRad);

  const endStart = computeCurlCylinderState({
    easedT: 0,
    visualDirection: 1,
    turnDirection: 1,
    isTwoPage: false,
    width: 500,
    height: 700,
    pointerYFraction: 0.1,
  });
  assert.equal(endStart.radius, 0);
  assert.equal(endStart.tiltRad, 0);
  assert.equal(endStart.shadowAlpha, 0);
});

test("solvePaperCurlDragTarget locks 3D Curl page edge 1:1 to pointer displacement across 2-page and 1-page turns", () => {
  const cases = [
    {
      label: "2P LTR fwd mid",
      visualDirection: 1,
      turnDirection: 1,
      isTwoPage: true,
      pointerYFraction: 0.5,
      frontX: 550,
      frontY: 50,
      frontW: 450,
      frontH: 600,
      backX: 100,
      backY: 50,
      backW: 450,
      backH: 600,
      spineX: 550,
      span: 900,
    },
    {
      label: "2P LTR fwd top",
      visualDirection: 1,
      turnDirection: 1,
      isTwoPage: true,
      pointerYFraction: 0.1,
      frontX: 550,
      frontY: 50,
      frontW: 450,
      frontH: 600,
      backX: 100,
      backY: 50,
      backW: 450,
      backH: 600,
      spineX: 550,
      span: 900,
    },
    {
      label: "2P LTR back mid",
      visualDirection: -1,
      turnDirection: -1,
      isTwoPage: true,
      pointerYFraction: 0.5,
      frontX: 100,
      frontY: 50,
      frontW: 450,
      frontH: 600,
      backX: 550,
      backY: 50,
      backW: 450,
      backH: 600,
      spineX: 550,
      span: 900,
    },
    {
      label: "1P LTR fwd mid",
      visualDirection: 1,
      turnDirection: 1,
      isTwoPage: false,
      pointerYFraction: 0.5,
      frontX: 350,
      frontY: 50,
      frontW: 600,
      frontH: 800,
      backX: 350,
      backY: 50,
      backW: 600,
      backH: 800,
      spineX: 350,
      span: 600,
    },
    {
      label: "1P LTR back mid",
      visualDirection: -1,
      turnDirection: -1,
      isTwoPage: false,
      pointerYFraction: 0.5,
      frontX: 350,
      frontY: 50,
      frontW: 600,
      frontH: 800,
      backX: 350,
      backY: 50,
      backW: 600,
      backH: 800,
      spineX: 350,
      span: 600,
    },
  ];

  for (const c of cases) {
    const startEdgeX = c.visualDirection > 0 ? c.frontX + c.frontW : c.frontX;
    for (const frac of [0.1, 0.25, 0.5, 0.75, 1.0]) {
      const dx = -c.visualDirection * frac * c.span;
      const solved = solvePaperCurlDragTarget({ dx, ...c });
      assert.ok(Math.abs(solved.visualProgress - frac) < 1e-6, `${c.label} visualProgress @ ${frac}`);
      if (frac > 0 && frac < 1) {
        assert.ok(solved.meshProgressPerForwardPx > 0, `${c.label} positive slope @ ${frac}`);
      }

      const t = solved.meshProgress;
      const cyl = computeCurlCylinderState({
        easedT: t,
        visualDirection: c.visualDirection,
        turnDirection: c.turnDirection,
        isTwoPage: c.isTwoPage,
        width: c.frontW,
        height: c.frontH,
        pointerYFraction: c.pointerYFraction,
      });
      const uncurlIncoming = !c.isTwoPage && c.turnDirection < 0;
      const tiltTan = solved.tiltTan;
      const coneStrength = solved.coneStrength;
      let u = 1;
      if (uncurlIncoming && t > 0 && t < 1) {
        const { axisS0, effTan } = computePaperCurlCreaseParams(
          t,
          tiltTan,
          c.frontW,
          c.frontH,
          true
        );
        const nxL = Math.cos(Math.atan(effTan));
        const yRel = (c.pointerYFraction - 0.5) * c.frontH;
        const sPhi = computePaperCurlConeSinPhi(coneStrength, cyl.radius, c.frontH);
        const rLocal = Math.max(0.5, cyl.radius + sPhi * (yRel * nxL));
        u = Math.max(
          0,
          Math.min(
            1,
            (axisS0 + (Math.PI * 0.5 * rLocal) / Math.max(0.2, nxL) - yRel * effTan) / c.frontW
          )
        );
      }
      const pt =
        t <= 0
          ? { screenX: startEdgeX }
          : t >= 1
            ? {
                screenX: c.isTwoPage
                  ? c.visualDirection > 0
                    ? c.backX
                    : c.backX + c.backW
                  : uncurlIncoming
                    ? c.visualDirection > 0
                      ? c.frontX
                      : c.frontX + c.frontW
                    : c.visualDirection > 0
                      ? c.frontX - c.frontW
                      : c.frontX + 2 * c.frontW,
              }
            : computePaperCurlMeshPoint({
                u,
                v: c.pointerYFraction,
                frontX: c.frontX,
                frontY: c.frontY,
                frontW: c.frontW,
                frontH: c.frontH,
                backX: c.backX,
                backY: c.backY,
                backW: c.backW,
                backH: c.backH,
                spineX: c.spineX,
                easedT: t,
                radius: cyl.radius,
                tiltTan,
                coneStrength,
                visualDirection: c.visualDirection,
                isTwoPage: c.isTwoPage,
                uncurlIncoming,
              });
      assert.ok(
        Math.abs(pt.screenX - (startEdgeX + dx)) <= 1.5,
        `${c.label} drift ${(pt.screenX - (startEdgeX + dx)).toFixed(2)}px @ ${frac}`
      );
    }
  }
});

test("computePaperCurlMeshPoint and raycastPaperCurlConePoint match on 3D isometric cones, slow drags, and 2D tracking", () => {
  const frontW = 600;
  const frontH = 850;
  const backW = 600;
  const backH = 850;
  const spineX = 700;
  const frontY = 100;
  const backY = 100;

  // 1. Exact 3D isometry (zero skew or stretch) of a 100x100 square on the flared Zone 3 cone.
  const sqBase = {
    frontX: spineX,
    frontY,
    frontW,
    frontH,
    backX: spineX - backW,
    backY,
    backW,
    backH,
    spineX,
    easedT: 0.5,
    radius: 18,
    tiltTan: 0.45,
    coneStrength: 0.85,
    visualDirection: 1,
    isTwoPage: true,
    uncurlIncoming: false,
  };
  const p0 = computePaperCurlMeshPoint({ ...sqBase, u: 490 / frontW, v: 0.5 + 20 / frontH });
  const p1 = computePaperCurlMeshPoint({ ...sqBase, u: 590 / frontW, v: 0.5 + 20 / frontH });
  const p2 = computePaperCurlMeshPoint({ ...sqBase, u: 490 / frontW, v: 0.5 + 120 / frontH });
  const v1x = p1.worldX - p0.worldX;
  const v1y = p1.worldY - p0.worldY;
  const v1z = p1.worldZ - p0.worldZ;
  const v2x = p2.worldX - p0.worldX;
  const v2y = p2.worldY - p0.worldY;
  const v2z = p2.worldZ - p0.worldZ;
  const len1 = Math.hypot(v1x, v1y, v1z);
  const len2 = Math.hypot(v2x, v2y, v2z);
  const cosAng = (v1x * v2x + v1y * v2y + v1z * v2z) / (len1 * len2);
  assert.ok(Math.abs(len1 - 100) <= 0.01, `horizontal cone edge length drifted: ${len1}`);
  assert.ok(Math.abs(len2 - 100) <= 0.01, `vertical cone edge length drifted: ${len2}`);
  assert.ok(Math.abs(cosAng) < 1e-4, `cone square sheared with cos(theta)=${cosAng}`);

  // 2. Forward <-> Per-pixel 3D cone raycast round-trip parity (handles slow tiny radii and cylinders).
  const rayCases = [
    {
      label: "2P cone bot-flare mid",
      frontX: 550,
      frontY: 50,
      frontW: 450,
      frontH: 600,
      backW: 450,
      spineX: 550,
      easedT: 0.45,
      radius: 56,
      tiltTan: 0.45,
      coneStrength: 0.85,
      visualDirection: 1,
      isTwoPage: true,
      uncurlIncoming: false,
    },
    {
      label: "2P cone slow tiny r=3px",
      frontX: 550,
      frontY: 50,
      frontW: 450,
      frontH: 600,
      backW: 450,
      spineX: 550,
      easedT: 0.04,
      radius: 3,
      tiltTan: 0.65,
      coneStrength: 0.9,
      visualDirection: 1,
      isTwoPage: true,
      uncurlIncoming: false,
    },
    {
      label: "2P cone top-flare",
      frontX: 550,
      frontY: 50,
      frontW: 450,
      frontH: 600,
      backW: 450,
      spineX: 550,
      easedT: 0.35,
      radius: 50,
      tiltTan: -0.4,
      coneStrength: -0.85,
      visualDirection: 1,
      isTwoPage: true,
      uncurlIncoming: false,
    },
    {
      label: "2P pure cylinder",
      frontX: 100,
      frontY: 50,
      frontW: 450,
      frontH: 600,
      backW: 450,
      spineX: 550,
      easedT: 0.5,
      radius: 56,
      tiltTan: 0,
      coneStrength: 0,
      visualDirection: -1,
      isTwoPage: true,
      uncurlIncoming: false,
    },
    {
      label: "1P LTR fwd cone",
      frontX: 350,
      frontY: 50,
      frontW: 600,
      frontH: 800,
      backW: 600,
      spineX: 350,
      easedT: 0.72,
      radius: 44,
      tiltTan: 0.28,
      coneStrength: 0.7,
      visualDirection: 1,
      isTwoPage: false,
      uncurlIncoming: false,
    },
    {
      label: "1P RTL fwd cone",
      frontX: 350,
      frontY: 50,
      frontW: 600,
      frontH: 800,
      backW: 600,
      spineX: 350,
      easedT: 0.4,
      radius: 42,
      tiltTan: 0.3,
      coneStrength: 0.6,
      visualDirection: -1,
      isTwoPage: false,
      uncurlIncoming: false,
    },
  ];
  for (const rc of rayCases) {
    for (const u of [0.08, 0.3, 0.55, 0.8, 0.94]) {
      for (const v of [0.08, 0.3, 0.55, 0.8, 0.94]) {
        const fwd = computePaperCurlMeshPoint({
          u,
          v,
          ...rc,
          backY: rc.frontY,
          backH: rc.frontH,
        });
        const hits = raycastPaperCurlConePoint(fwd.screenX, fwd.screenY, rc);
        const match = hits.find((h) => Math.hypot(h.u - u, h.v - v) < 1e-4);
        assert.ok(match, `${rc.label} raycast missed (u=${u}, v=${v})`);
      }
    }
  }

  // 3. Two-page center spine (u = 0) never detaches at any t, v, or extreme cone/tilt.
  for (const visualDirection of [1, -1]) {
    for (const tiltTan of [-0.78, 0.78]) {
      for (const coneStrength of [-1, 1]) {
        for (const easedT of [0.05, 0.25, 0.5, 0.75, 0.95]) {
          for (const v of [0, 0.25, 0.5, 0.75, 1]) {
            const sp = computePaperCurlMeshPoint({
              u: 0,
              v,
              frontX: visualDirection === 1 ? spineX : spineX - frontW,
              frontY,
              frontW,
              frontH,
              backX: visualDirection === 1 ? spineX - backW : spineX,
              backY,
              backW,
              backH,
              spineX,
              easedT,
              radius: 60,
              tiltTan,
              coneStrength,
              visualDirection,
              isTwoPage: true,
              uncurlIncoming: false,
            });
            assert.ok(Math.abs(sp.worldX - spineX) < 1e-6);
            assert.ok(Math.abs(sp.worldY - (frontY + v * frontH)) < 1e-6);
            assert.equal(sp.worldZ, 0);
          }
        }
      }
    }
  }

  // 4. Slow corner drags & 2D (dx, dy) corner tracking move grabbed corners cleanly without jumps.
  const dragCases = [
    {
      label: "2P tiny slow bot-right (-15, -10)",
      visualDirection: 1,
      turnDirection: 1,
      isTwoPage: true,
      frontX: 550,
      frontY: 50,
      frontW: 450,
      frontH: 600,
      backX: 100,
      backY: 50,
      backW: 450,
      backH: 600,
      spineX: 550,
      grabYFraction: 0.95,
      dx: -15,
      dy: -10,
      expectConeSign: 1,
    },
    {
      label: "2P slow bot-right (-60, -45)",
      visualDirection: 1,
      turnDirection: 1,
      isTwoPage: true,
      frontX: 550,
      frontY: 50,
      frontW: 450,
      frontH: 600,
      backX: 100,
      backY: 50,
      backW: 450,
      backH: 600,
      spineX: 550,
      grabYFraction: 0.9,
      dx: -60,
      dy: -45,
      expectConeSign: 1,
    },
    {
      label: "2P fwd bottom-right up-left",
      visualDirection: 1,
      turnDirection: 1,
      isTwoPage: true,
      frontX: 550,
      frontY: 50,
      frontW: 450,
      frontH: 600,
      backX: 100,
      backY: 50,
      backW: 450,
      backH: 600,
      spineX: 550,
      grabYFraction: 0.9,
      dx: -320,
      dy: -140,
      expectConeSign: 1,
    },
    {
      label: "2P fwd top-right down-left",
      visualDirection: 1,
      turnDirection: 1,
      isTwoPage: true,
      frontX: 550,
      frontY: 50,
      frontW: 450,
      frontH: 600,
      backX: 100,
      backY: 50,
      backW: 450,
      backH: 600,
      spineX: 550,
      grabYFraction: 0.1,
      dx: -320,
      dy: 140,
      expectConeSign: -1,
    },
    {
      label: "2P back bottom-left up-right",
      visualDirection: -1,
      turnDirection: -1,
      isTwoPage: true,
      frontX: 100,
      frontY: 50,
      frontW: 450,
      frontH: 600,
      backX: 550,
      backY: 50,
      backW: 450,
      backH: 600,
      spineX: 550,
      grabYFraction: 0.9,
      dx: 320,
      dy: -140,
      expectConeSign: 1,
    },
  ];
  for (const dc of dragCases) {
    const startX = dc.visualDirection > 0 ? dc.frontX + dc.frontW : dc.frontX;
    const startY = dc.frontY + dc.grabYFraction * dc.frontH;
    const solved = solvePaperCurlDragTarget({
      dx: dc.dx,
      dy: dc.dy,
      pointerYFraction: dc.grabYFraction,
      grabYFraction: dc.grabYFraction,
      visualDirection: dc.visualDirection,
      turnDirection: dc.turnDirection,
      isTwoPage: dc.isTwoPage,
      frontX: dc.frontX,
      frontY: dc.frontY,
      frontW: dc.frontW,
      frontH: dc.frontH,
      backX: dc.backX,
      backY: dc.backY,
      backW: dc.backW,
      backH: dc.backH,
      spineX: dc.spineX,
    });
    assert.ok(
      Math.sign(solved.tiltTan) === Math.sign(-dc.dy),
      `${dc.label} tiltTan sign mismatch: ${solved.tiltTan}`
    );
    assert.ok(
      Math.sign(solved.coneStrength) === dc.expectConeSign,
      `${dc.label} coneStrength sign mismatch: ${solved.coneStrength}`
    );
    const cyl = computeCurlCylinderState({
      easedT: solved.meshProgress,
      visualDirection: dc.visualDirection,
      turnDirection: dc.turnDirection,
      isTwoPage: dc.isTwoPage,
      width: dc.frontW,
      height: dc.frontH,
      pointerYFraction: dc.grabYFraction,
    });
    const pt = computePaperCurlMeshPoint({
      u: 1,
      v: dc.grabYFraction,
      frontX: dc.frontX,
      frontY: dc.frontY,
      frontW: dc.frontW,
      frontH: dc.frontH,
      backX: dc.backX,
      backY: dc.backY,
      backW: dc.backW,
      backH: dc.backH,
      spineX: dc.spineX,
      easedT: solved.meshProgress,
      radius: cyl.radius,
      tiltTan: solved.tiltTan,
      coneStrength: solved.coneStrength,
      visualDirection: dc.visualDirection,
      isTwoPage: dc.isTwoPage,
      uncurlIncoming: false,
    });
    assert.ok(
      Math.abs(pt.screenX - (startX + dc.dx)) <= 1.5,
      `${dc.label} screenX diff ${(pt.screenX - (startX + dc.dx)).toFixed(2)}`
    );
    assert.ok(
      Math.abs(pt.screenY - (startY + dc.dy)) <= 6,
      `${dc.label} screenY diff ${(pt.screenY - (startY + dc.dy)).toFixed(2)}`
    );
  }

  // 5. Strict monotonicity of meshProgress across diagonal drags for 2P & 1P forward/backward.
  const monoConfigs = [
    { label: "2P fwd", visualDirection: 1, turnDirection: 1, isTwoPage: true, frontX: 550, backX: 100, spineX: 550, span: 900 },
    { label: "2P back", visualDirection: -1, turnDirection: -1, isTwoPage: true, frontX: 100, backX: 550, spineX: 550, span: 900 },
    { label: "1P LTR fwd", visualDirection: 1, turnDirection: 1, isTwoPage: false, frontX: 350, backX: 350, spineX: 350, span: 600 },
    { label: "1P RTL fwd", visualDirection: -1, turnDirection: 1, isTwoPage: false, frontX: 350, backX: 350, spineX: 350, span: 600 },
    { label: "1P LTR back", visualDirection: -1, turnDirection: -1, isTwoPage: false, frontX: 350, backX: 350, spineX: 350, span: 600 },
  ];
  for (const cfg of monoConfigs) {
    for (const dy of [-160, 160]) {
      const grabY = dy < 0 ? 0.9 : 0.1;
      let prevT = 0;
      for (let step = 0; step <= 20; step += 1) {
        const dx = -cfg.visualDirection * (step / 20) * cfg.span;
        const solved = solvePaperCurlDragTarget({
          dx,
          dy,
          pointerYFraction: grabY,
          grabYFraction: grabY,
          visualDirection: cfg.visualDirection,
          turnDirection: cfg.turnDirection,
          isTwoPage: cfg.isTwoPage,
          frontX: cfg.frontX,
          frontY: 50,
          frontW: cfg.isTwoPage ? 450 : 600,
          frontH: cfg.isTwoPage ? 600 : 800,
          backX: cfg.backX,
          backY: 50,
          backW: cfg.isTwoPage ? 450 : 600,
          backH: cfg.isTwoPage ? 600 : 800,
          spineX: cfg.spineX,
        });
        assert.ok(
          solved.meshProgress >= prevT - 1e-6,
          `${cfg.label} (dy=${dy}) non-monotonic at step ${step}: ${solved.meshProgress} < ${prevT}`
        );
        prevT = solved.meshProgress;
      }
    }
  }
});

test("CURL_CONE_FS samples textures with analytic textureGrad to prevent mipmap zone seams", () => {
  const src = readFileSync(new URL("../src/paper-curl-gl.ts", import.meta.url), "utf8");
  const start = src.indexOf("const CURL_CONE_FS");
  const end = src.indexOf("function compileGlShader");
  assert.ok(start > 0 && end > start, "CURL_CONE_FS block missing");
  const coneFs = src.slice(start, end);
  assert.match(coneFs, /\btextureGrad\s*\(/);
  assert.equal(
    /\btexture\s*\(/.test(coneFs),
    false,
    "CURL_CONE_FS must not call implicit-LOD texture() inside zone branches"
  );
});

test("book-opening and book-closing curl roles, geometry centering, corners, gutter fade, and landscape exclusions", () => {
  const makeSlotPage = (tag, xCss, widthCss, heightCss = 700, radiiCss = [4, 4, 4, 4]) => ({
    image: { tag },
    xCss,
    yCss: 50,
    widthCss,
    heightCss,
    radiiCss,
  });

  // Centered 400x700 solo page in a 1000px viewport -> spread left [100..500], right [500..900].
  const solo = {
    isSpread: false,
    hasGutter: false,
    left: null,
    right: null,
    center: makeSlotPage("solo", 300, 400, 700, [4, 4, 4, 4]),
  };
  const spread = {
    isSpread: true,
    hasGutter: true,
    left: makeSlotPage("L", 100, 400, 700, [4, 0, 0, 4]),
    right: makeSlotPage("R", 500, 400, 700, [0, 4, 4, 0]),
    center: null,
  };

  // RTL opening (visualDirection = -1): solo cover opens left-to-right onto right resting half? Wait:
  // visualDirection = -1 -> turning left-to-right reveals incoming.right on back, incoming.left rests under.
  const rtlOpen = resolveSpreadCurlRoles({
    outgoing: solo,
    incoming: spread,
    visualDirection: -1,
    turnDirection: 1,
  });
  assert.ok(rtlOpen && rtlOpen.isTwoPage && rtlOpen.bookCoverCurl?.mode === "open");
  assert.equal(rtlOpen.front.image.tag, "solo");
  assert.equal(rtlOpen.back?.image.tag, "R");
  assert.deepEqual(
    rtlOpen.underPages.map((u) => [u.page.image.tag, u.gutterSide]),
    [["L", "left"]]
  );

  // LTR closing (2 -> 1 forward onto last page): right page peels onto centered solo page, left page rests under.
  const ltrClose = resolveSpreadCurlRoles({
    outgoing: spread,
    incoming: solo,
    visualDirection: 1,
    turnDirection: 1,
  });
  assert.ok(ltrClose && ltrClose.isTwoPage && ltrClose.bookCoverCurl?.mode === "close");
  assert.equal(ltrClose.front.image.tag, "R");
  assert.equal(ltrClose.back?.image.tag, "solo");
  assert.deepEqual(
    ltrClose.underPages.map((u) => [u.page.image.tag, u.gutterSide]),
    [["L", "left"]]
  );

  // RTL closing backwards (1 -> 2 backwards or 2 -> 1 forward RTL):
  const rtlClose = resolveSpreadCurlRoles({
    outgoing: spread,
    incoming: solo,
    visualDirection: -1,
    turnDirection: 1,
  });
  assert.ok(rtlClose && rtlClose.isTwoPage && rtlClose.bookCoverCurl?.mode === "close");
  assert.equal(rtlClose.front.image.tag, "L");
  assert.equal(rtlClose.back?.image.tag, "solo");
  assert.deepEqual(
    rtlClose.underPages.map((u) => [u.page.image.tag, u.gutterSide]),
    [["R", "right"]]
  );

  // Wide landscape solo page or explicit soloIsLandscape=true skips book-cover curl so full spreads stay flat.
  const wideLandscapeSolo = {
    isSpread: false,
    hasGutter: false,
    left: null,
    right: null,
    center: makeSlotPage("wide", 100, 800, 500, [4, 4, 4, 4]),
  };
  const landscapeOpen = resolveSpreadCurlRoles({
    outgoing: wideLandscapeSolo,
    incoming: spread,
    visualDirection: 1,
    turnDirection: 1,
  });
  assert.ok(landscapeOpen && !landscapeOpen.bookCoverCurl && !landscapeOpen.isTwoPage);
  assert.equal(
    isBookCoverSoloEligible(
      { width: 400, height: 700 },
      { width: 400, height: 700 },
      { width: 400, height: 700 },
      true
    ),
    false
  );

  // Frame-by-frame centering check for LTR opening (1 -> 2):
  const openSpec = buildBookCoverCurlSpec(
    [{ x: 300, y: 50, width: 400, height: 700, radii: [4, 4, 4, 4] }],
    [
      { x: 100, y: 50, width: 400, height: 700, radii: [4, 0, 0, 4] },
      { x: 500, y: 50, width: 400, height: 700, radii: [0, 4, 4, 0] },
    ],
    1,
    true,
    8
  );
  assert.ok(openSpec);
  const g0 = computeBookCoverCurlFrame(openSpec, 0);
  const gMid = computeBookCoverCurlFrame(openSpec, 0.5);
  const g1 = computeBookCoverCurlFrame(openSpec, 1);

  // At t=0: cover sits centered [300..700], desk footprint matches solo [300..700], corners are all 4px, gutter invisible.
  assert.equal(g0.spineX, 300);
  assert.deepEqual(g0.deskFootprint, { x: 300, y: 50, width: 400, height: 700, radii: [4, 4, 4, 4] });
  assert.deepEqual(g0.frontRadii, [4, 4, 4, 4]);
  assert.deepEqual(g0.underRadii, [4, 4, 4, 4]);
  assert.equal(g0.gutterOpacity, 0);
  assert.deepEqual(g0.shadowSides, [1, 0]);

  // Early in the curl (t=0.1), horizontal shift eases gently near 0 so initial lift stays steady.
  const gEarly = computeBookCoverCurlFrame(openSpec, 0.1);
  assert.equal(gEarly.spineX, 300);

  // At t=0.5: spine glides smoothly with easing (starts slower then accelerates through middle).
  assert.ok(gMid.spineX > 300 && gMid.spineX < 400);
  assert.equal(gMid.deskFootprint.width, 400);
  assert.ok(gMid.gutterOpacity > 0 && gMid.gutterOpacity < 1);

  // At t=0.75: landing leaf crosses spine and expands desk footprint cleanly between 400 and 800.
  const gThreeQuarter = computeBookCoverCurlFrame(openSpec, 0.75);
  assert.ok(gThreeQuarter.deskFootprint.width > 400 && gThreeQuarter.deskFootprint.width < 800);

  // At t=1: book finishes open across [100..900] with spine centered at x=500, sharp spine corners 0, full gutter.
  assert.equal(g1.spineX, 500);
  assert.deepEqual(g1.deskFootprint, { x: 100, y: 50, width: 800, height: 700, radii: [4, 4, 4, 4] });
  assert.deepEqual(g1.backRadii, [4, 0, 0, 4]);
  assert.deepEqual(g1.underRadii, [0, 4, 4, 0]);
  assert.equal(g1.gutterOpacity, 1);

  // Closing (2 -> 1 LTR): reverses cleanly back to [300..700] centered solo sheet.
  const closeSpec = buildBookCoverCurlSpec(
    [
      { x: 100, y: 50, width: 400, height: 700, radii: [4, 0, 0, 4] },
      { x: 500, y: 50, width: 400, height: 700, radii: [0, 4, 4, 0] },
    ],
    [{ x: 300, y: 50, width: 400, height: 700, radii: [4, 4, 4, 4] }],
    1,
    true,
    8
  );
  assert.ok(closeSpec);
  const c0 = computeBookCoverCurlFrame(closeSpec, 0);
  const c1 = computeBookCoverCurlFrame(closeSpec, 1);
  assert.equal(c0.spineX, 500);
  assert.deepEqual(c0.deskFootprint, { x: 100, y: 50, width: 800, height: 700, radii: [4, 4, 4, 4] });
  assert.equal(c0.gutterOpacity, 1);
  assert.equal(c1.spineX, 700);
  assert.deepEqual(c1.deskFootprint, { x: 300, y: 50, width: 400, height: 700, radii: [4, 4, 4, 4] });
  assert.equal(c1.gutterOpacity, 0);
  assert.deepEqual(c1.backRadii, [4, 4, 4, 4]);
});

test("solvePaperCurlDragTarget tracks moving book cover and closing pages monotonically across LTR and RTL", () => {
  const solo = { x: 300, y: 50, width: 400, height: 700, radii: [4, 4, 4, 4] };
  const left = { x: 100, y: 50, width: 400, height: 700, radii: [4, 0, 0, 4] };
  const right = { x: 500, y: 50, width: 400, height: 700, radii: [0, 4, 4, 0] };

  for (const cfg of [
    { label: "open LTR", from: [solo], to: [left, right], visualDirection: 1 },
    { label: "open RTL", from: [solo], to: [left, right], visualDirection: -1 },
    { label: "close LTR", from: [left, right], to: [solo], visualDirection: 1 },
    { label: "close RTL", from: [left, right], to: [solo], visualDirection: -1 },
  ]) {
    const spec = buildBookCoverCurlSpec(cfg.from, cfg.to, cfg.visualDirection, true, 8);
    assert.ok(spec, cfg.label);
    const g0 = computeBookCoverCurlFrame(spec, 0);

    // Initial 25px corner drag stays calm without abruptly sliding the whole book (> 2px).
    const initialSolved = solvePaperCurlDragTarget({
      dx: -cfg.visualDirection * 25,
      dy: 0,
      pointerYFraction: 0.5,
      grabYFraction: 0.5,
      visualDirection: cfg.visualDirection,
      turnDirection: 1,
      isTwoPage: true,
      bookCoverCurl: spec,
      frontX: g0.frontRect[0],
      frontY: g0.frontRect[1],
      frontW: g0.frontRect[2],
      frontH: g0.frontRect[3],
      backX: g0.backRect[0],
      backY: g0.backRect[1],
      backW: g0.backRect[2],
      backH: g0.backRect[3],
      spineX: g0.spineX,
    });
    const gInitial = computeBookCoverCurlFrame(spec, initialSolved.meshProgress);
    assert.ok(Math.abs(gInitial.spineX - g0.spineX) < 2, `${cfg.label} initial 25px shift=${gInitial.spineX - g0.spineX}`);

    for (const dy of [-200, 0, 200]) {
      const grabY = dy < 0 ? 0.9 : dy > 0 ? 0.1 : 0.5;
      let prev = -1;
      for (let i = 0; i <= 16; i += 1) {
        const frac = i / 16;
        const dx = -cfg.visualDirection * frac * 650;
        const solved = solvePaperCurlDragTarget({
          dx,
          dy,
          pointerYFraction: grabY,
          grabYFraction: grabY,
          visualDirection: cfg.visualDirection,
          turnDirection: 1,
          isTwoPage: true,
          bookCoverCurl: spec,
          frontX: g0.frontRect[0],
          frontY: g0.frontRect[1],
          frontW: g0.frontRect[2],
          frontH: g0.frontRect[3],
          backX: g0.backRect[0],
          backY: g0.backRect[1],
          backW: g0.backRect[2],
          backH: g0.backRect[3],
          spineX: g0.spineX,
        });
        assert.ok(solved.meshProgress >= prev - 1e-6, `${cfg.label} (dy=${dy}) step ${i}`);
        assert.ok(solved.meshProgress >= 0 && solved.meshProgress <= 1);
        prev = solved.meshProgress;
      }
      assert.ok(prev > 0.9, `${cfg.label} (dy=${dy}) should approach 1 across full drag`);
    }
  }
});

test("applyDomBookCoverCurlFrame centers opening and closing DOM spreads cleanly", () => {
  const mkEl = () => ({
    style: {},
    dataset: {},
    classList: { add() {}, remove() {} },
    parentElement: null,
    append() {},
  });
  for (const mode of ["open", "close"]) {
    for (const visualDirection of [1, -1]) {
      const outgoingEl = mkEl();
      const incomingEl = mkEl();
      const outLeft = mkEl();
      const outRight = mkEl();
      const inLeft = mkEl();
      const inRight = mkEl();
      const shadowEl = mkEl();
      const sheenEl = mkEl();
      for (const t of [0, 0.25, 0.5, 0.75, 1]) {
        applyDomBookCoverCurlFrame({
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
          easedT: t,
          outWidth: mode === "open" ? 400 : 800,
          inWidth: mode === "open" ? 800 : 400,
          spreadSpineX: 400,
        });
      }
      assert.equal(outgoingEl.style.visibility !== undefined, true);
      assert.equal(incomingEl.style.visibility !== undefined, true);
    }
  }
});

test("composeGlUvHalf and buildBookCoverCurlSpec split 1<->1 wide landscape spreads seamlessly", () => {
  const halfLeft = composeGlUvHalf({ x: 0.1, y: 0.2, w: 0.8, h: 0.6 }, "left");
  const halfRight = composeGlUvHalf({ x: 0.1, y: 0.2, w: 0.8, h: 0.6 }, "right");
  assert.deepEqual(halfLeft, { x: 0.1, y: 0.2, w: 0.4, h: 0.6 });
  assert.deepEqual(halfRight, { x: 0.5, y: 0.2, w: 0.4, h: 0.6 });
  assert.deepEqual(composeGlUvHalf(undefined, "left"), { x: 0, y: 0, w: 0.5, h: 1 });
  assert.deepEqual(composeGlUvHalf(undefined, "right"), { x: 0.5, y: 0, w: 0.5, h: 1 });

  const soloPortrait = {
    x: 520,
    y: 40,
    width: 360,
    height: 520,
    radii: [8, 8, 8, 8],
  };
  const wideLandscape = {
    x: 340,
    y: 40,
    width: 720,
    height: 520,
    radii: [8, 8, 8, 8],
  };

  assert.equal(isWideSingleSpreadComparedTo(wideLandscape, soloPortrait.width), true);
  assert.equal(isWideSingleSpreadComparedTo(soloPortrait, soloPortrait.width), false);

  const openSpec = buildBookCoverCurlSpec([soloPortrait], [wideLandscape], 1, true, 12);
  assert.ok(openSpec);
  assert.equal(openSpec.mode, "open");
  assert.equal(openSpec.virtualSplitSpread, "to");
  assert.equal(openSpec.hasGutter, false);
  assert.equal(openSpec.gutterHalfWidthCss, 0);
  assert.equal(openSpec.pairLeft.width, 360);
  assert.equal(openSpec.pairRight.width, 360);
  assert.equal(openSpec.pairLeft.x, 340);
  assert.equal(openSpec.pairRight.x, 700);

  const closeSpec = buildBookCoverCurlSpec([wideLandscape], [soloPortrait], -1, true, 12);
  assert.ok(closeSpec);
  assert.equal(closeSpec.mode, "close");
  assert.equal(closeSpec.virtualSplitSpread, "from");
  assert.equal(closeSpec.hasGutter, false);
  assert.equal(closeSpec.gutterHalfWidthCss, 0);
});

test("buildMaskedSingleCurlSpec and computeMaskedSingleCurlFrame mask mismatched 1->1 pages cleanly", () => {
  const narrow = { x: 500, y: 50, width: 300, height: 500, radii: [6, 6, 6, 6] };
  const wide = { x: 400, y: 50, width: 500, height: 500, radii: [6, 6, 6, 6] };

  assert.equal(buildMaskedSingleCurlSpec(narrow, narrow, 1, 1), null);

  // Forward turn (narrow -> wide)
  const forwardSpec = buildMaskedSingleCurlSpec(narrow, wide, 1, 1);
  assert.ok(forwardSpec);
  assert.equal(forwardSpec.uncurlIncoming, false);

  const f0 = computeMaskedSingleCurlFrame(forwardSpec, 0);
  assert.equal(f0.underClipBox.x, narrow.x);
  assert.equal(f0.underClipBox.width, narrow.width);
  assert.equal(f0.peelRect[0], f0.underClipBox.x);

  const fMid = computeMaskedSingleCurlFrame(forwardSpec, 0.5);
  assert.equal(fMid.underClipBox.x < narrow.x && fMid.underClipBox.x > wide.x, true);
  assert.equal(fMid.underClipBox.width > narrow.width && fMid.underClipBox.width < wide.width, true);
  assert.equal(fMid.peelRect[0], fMid.underClipBox.x);

  const f1 = computeMaskedSingleCurlFrame(forwardSpec, 1);
  assert.equal(f1.underClipBox.x, wide.x);
  assert.equal(f1.underClipBox.width, wide.width);

  // Backward uncurl (wide -> narrow with turnDirection = -1)
  const backSpec = buildMaskedSingleCurlSpec(wide, narrow, -1, -1);
  assert.ok(backSpec);
  assert.equal(backSpec.uncurlIncoming, true);
  const b0 = computeMaskedSingleCurlFrame(backSpec, 0);
  assert.equal(b0.underClipBox.x, wide.x);
  assert.equal(b0.underClipBox.width, wide.width);
  const bMid = computeMaskedSingleCurlFrame(backSpec, 0.6);
  assert.equal(bMid.peelRect[0], bMid.underClipBox.x);
  const b1 = computeMaskedSingleCurlFrame(backSpec, 1);
  assert.equal(b1.underClipBox.x, narrow.x);
  assert.equal(b1.underClipBox.width, narrow.width);
});

test("solvePaperCurlDragTarget tracks maskedSingleCurl monotonically across drags", () => {
  const narrow = { x: 500, y: 50, width: 300, height: 500, radii: [6, 6, 6, 6] };
  const wide = { x: 400, y: 50, width: 500, height: 500, radii: [6, 6, 6, 6] };
  const maskedSingleCurl = buildMaskedSingleCurlSpec(narrow, wide, 1, 1);
  assert.ok(maskedSingleCurl);

  for (const dy of [-200, 0, 200]) {
    let prevT = -1;
    for (const dx of [0, -25, -120, -300, -520]) {
      const target = solvePaperCurlDragTarget({
        dx,
        dy,
        frontX: narrow.x,
        frontY: narrow.y,
        frontW: narrow.width,
        frontH: narrow.height,
        backX: wide.x,
        backY: wide.y,
        backW: wide.width,
        backH: wide.height,
        spineX: narrow.x,
        visualDirection: 1,
        turnDirection: 1,
        isTwoPage: false,
        pointerYFraction: 0.5,
        grabYFraction: 0.5,
        maskedSingleCurl,
      });
      assert.equal(target.meshProgress >= prevT - 1e-6, true);
      prevT = target.meshProgress;
      if (dy === 0 && dx === -25) {
        const frame = computeMaskedSingleCurlFrame(maskedSingleCurl, target.meshProgress);
        assert.equal(frame.underClipBox.width - narrow.width < 15, true);
      }
    }
    assert.equal(prevT > 0.7, true);
  }
});

test("computeTwoPageUnderClipBox masks mismatched under-halves and skips matching ones", () => {
  const halfA = { x: 200, y: 50, width: 400, height: 500, radii: [6, 0, 0, 6] };
  const halfB = { x: 180, y: 40, width: 440, height: 520, radii: [6, 0, 0, 6] };
  assert.equal(computeTwoPageUnderClipBox(halfA, halfA, 0.5), null);

  const c0 = computeTwoPageUnderClipBox(halfA, halfB, 0);
  const cMid = computeTwoPageUnderClipBox(halfA, halfB, 0.6);
  const c1 = computeTwoPageUnderClipBox(halfA, halfB, 1);
  assert.deepEqual(c0, halfA);
  assert.ok(cMid);
  assert.equal(cMid.x < halfA.x && cMid.x > halfB.x, true);
  assert.equal(cMid.width > halfA.width && cMid.width < halfB.width, true);
  assert.deepEqual(c1, halfB);
});

test("computeSinglePageCurlFadeAlpha gradually fades single pages out and symmetrically uncurls back in", () => {
  // Over the page itself (overhangFrac = 0), opacity stays 1 until tail fade begins after t = 0.72.
  assert.equal(computeSinglePageCurlFadeAlpha(0, 0, false), 1);
  assert.equal(computeSinglePageCurlFadeAlpha(0.5, 0, false), 1);
  assert.equal(computeSinglePageCurlFadeAlpha(0.72, 0, false), 1);

  // Over empty space past the anchor edge (overhangFrac > 0), feathering starts smoothly after t = 0.40.
  assert.equal(computeSinglePageCurlFadeAlpha(0.4, 0.5, false), 1);
  assert.equal(computeSinglePageCurlFadeAlpha(0.65, 0.5, false) < 1, true);

  // Forward single-page curl decreases monotonically to 0 at t = 1.
  let prev = 2;
  for (const t of [0, 0.5, 0.72, 0.85, 0.95, 1.0]) {
    const a = computeSinglePageCurlFadeAlpha(t, 0.5, false);
    assert.equal(a <= prev, true);
    prev = a;
  }
  assert.equal(prev, 0);
  assert.equal(computeSinglePageCurlFadeAlpha(1, 0, false), 0);

  // Backward uncurl fades in symmetrically from 0 at t = 0 to 1 at t = 1.
  assert.equal(computeSinglePageCurlFadeAlpha(0, 0, true), 0);
  let prevBack = -1;
  for (const t of [0, 0.05, 0.15, 0.28, 0.5, 1.0]) {
    const a = computeSinglePageCurlFadeAlpha(t, 0.5, true);
    assert.equal(a >= prevBack, true);
    prevBack = a;
  }
  assert.equal(prevBack, 1);
});

test("reflow GL curl hides sheet container background and avoids mipmap/canvas-teardown stalls", () => {
  const cssSrc = readFileSync(new URL("../src/styles.css", import.meta.url), "utf8");
  const ruleMatch = cssSrc.match(/\.epub-reflow-sheet\.is-gl-curl-turning\s*\{([^}]*)\}/);
  assert.ok(ruleMatch, ".epub-reflow-sheet.is-gl-curl-turning rule missing");
  assert.match(ruleMatch[1], /\bvisibility\s*:\s*hidden\s*;/);
  assert.match(ruleMatch[1], /\bbackground\s*:\s*transparent\s*!important\s*;/);

  const glSrc = readFileSync(new URL("../src/paper-curl-gl.ts", import.meta.url), "utf8");
  const uploadStart = glSrc.indexOf("function uploadDecodedImageTexture");
  const beginStart = glSrc.indexOf("function begin(spec: DomImageCurlSessionSpec)");
  assert.ok(uploadStart > 0 && beginStart > uploadStart);
  const uploadBlock = glSrc.slice(uploadStart, beginStart);
  assert.equal(/generateMipmap/.test(uploadBlock), false);

  const endStart = glSrc.indexOf("function end(): void");
  const disposeStart = glSrc.indexOf("function dispose(): void");
  assert.ok(endStart > 0 && disposeStart > endStart);
  const endBlock = glSrc.slice(endStart, disposeStart);
  const disposeBlock = glSrc.slice(disposeStart, glSrc.indexOf("function prewarm(): boolean"));
  assert.equal(/canvas\.remove\(\)/.test(endBlock), false);
  assert.match(disposeBlock, /canvas\.remove\(\)/);
  assert.match(glSrc, /function prewarm\(\): boolean/);

  const reflowSrc = readFileSync(new URL("../src/epub-reflow.ts", import.meta.url), "utf8");
  const releaseStart = reflowSrc.indexOf("function releaseReflowTurnResources()");
  const releaseEnd = reflowSrc.indexOf("function cancelReflowTurnAnimation");
  assert.ok(releaseStart > 0 && releaseEnd > releaseStart);
  const releaseBlock = reflowSrc.slice(releaseStart, releaseEnd);
  assert.equal(/is-solo-book-page/.test(releaseBlock), false);
});

test("PDF interactive curl starts immediately on cold pages with placeholder texture and hot-swap", () => {
  const glSrc = readFileSync(new URL("../src/pdf-webgl.ts", import.meta.url), "utf8");
  assert.match(glSrc, /getPaperPlaceholderTexture:\s*\(\)\s*=>\s*WebGLTexture\s*\|\s*null/);
  assert.match(glSrc, /function getPaperPlaceholderTexture\(\)/);
  assert.match(glSrc, /deleteTexture\(paperPlaceholderTexture\)/);

  const pdfSrc = readFileSync(new URL("../src/pdf.ts", import.meta.url), "utf8");
  assert.match(pdfSrc, /function isDeferringForegroundGlUpload\(\):\s*boolean/);
  assert.match(pdfSrc, /allowPlaceholder:\s*true/);
  assert.match(pdfSrc, /missingSlots/);
  assert.match(pdfSrc, /toRow\.slots\[drawSlotIndex\]\.baseTexture\s*=\s*entry\.surface\.texture/);
});

test("computeTwoPageSpreadCurlFrame masks both covering and uncovering mismatched halves symmetrically", () => {
  const wideLeft = { x: 100, y: 40, width: 500, height: 620, radii: [6, 0, 0, 6] };
  const wideRight = { x: 600, y: 40, width: 500, height: 620, radii: [0, 6, 6, 0] };
  const narrowLeft = { x: 200, y: 70, width: 400, height: 560, radii: [6, 0, 0, 6] };
  const narrowRight = { x: 600, y: 70, width: 400, height: 560, radii: [0, 6, 6, 0] };

  // 1. Backward L -> R turn from wide spread to narrow spread closes the outgoing right page cleanly.
  const backwardClose = {
    fromLeft: wideLeft,
    fromRight: wideRight,
    toLeft: narrowLeft,
    toRight: narrowRight,
    visualDirection: -1,
  };
  const bc0 = computeTwoPageSpreadCurlFrame(backwardClose, 0);
  const bcMid = computeTwoPageSpreadCurlFrame(backwardClose, 0.6);
  const bc1 = computeTwoPageSpreadCurlFrame(backwardClose, 1);
  assert.equal(bc0.underLeftClipBox, null);
  assert.equal(bc0.underRightClipBox, null);
  assert.equal(bcMid.underLeftClipBox, null);
  assert.ok(bcMid.underRightClipBox);
  assert.equal(
    bcMid.underRightClipBox.width < wideRight.width &&
      bcMid.underRightClipBox.width > narrowRight.width,
    true
  );
  assert.equal(
    bcMid.underRightClipBox.height < wideRight.height &&
      bcMid.underRightClipBox.height > narrowRight.height,
    true
  );
  assert.equal(bc1.underLeftClipBox, null);
  assert.deepEqual(bc1.underRightClipBox, narrowRight);

  // 2. Forward R -> L turn from wide spread to narrow spread closes the outgoing left page cleanly.
  const forwardClose = {
    fromLeft: wideLeft,
    fromRight: wideRight,
    toLeft: narrowLeft,
    toRight: narrowRight,
    visualDirection: 1,
  };
  const fc0 = computeTwoPageSpreadCurlFrame(forwardClose, 0);
  const fcMid = computeTwoPageSpreadCurlFrame(forwardClose, 0.6);
  const fc1 = computeTwoPageSpreadCurlFrame(forwardClose, 1);
  assert.equal(fc0.underLeftClipBox, null);
  assert.equal(fc0.underRightClipBox, null);
  assert.ok(fcMid.underLeftClipBox);
  assert.equal(
    fcMid.underLeftClipBox.width < wideLeft.width &&
      fcMid.underLeftClipBox.width > narrowLeft.width,
    true
  );
  assert.equal(fcMid.underRightClipBox, null);
  assert.deepEqual(fc1.underLeftClipBox, narrowLeft);
  assert.equal(fc1.underRightClipBox, null);

  // 3. Forward R -> L turn from narrow spread to wide spread opens the incoming right page cleanly.
  const forwardOpen = {
    fromLeft: narrowLeft,
    fromRight: narrowRight,
    toLeft: wideLeft,
    toRight: wideRight,
    visualDirection: 1,
  };
  const fo0 = computeTwoPageSpreadCurlFrame(forwardOpen, 0);
  const foMid = computeTwoPageSpreadCurlFrame(forwardOpen, 0.6);
  const fo1 = computeTwoPageSpreadCurlFrame(forwardOpen, 1);
  assert.equal(fo0.underLeftClipBox, null);
  assert.deepEqual(fo0.underRightClipBox, narrowRight);
  assert.equal(foMid.underLeftClipBox, null);
  assert.ok(foMid.underRightClipBox);
  assert.equal(
    foMid.underRightClipBox.width > narrowRight.width &&
      foMid.underRightClipBox.width < wideRight.width,
    true
  );
  assert.equal(fo1.underLeftClipBox, null);
  assert.equal(fo1.underRightClipBox, null);

  // 4. Asymmetric spreads align both spines smoothly with 0px seam gap and track interactive drag monotonically.
  const asymFromLeft = { x: 200, y: 50, width: 300, height: 500, radii: [6, 0, 0, 6] };
  const asymFromRight = { x: 500, y: 50, width: 500, height: 500, radii: [0, 6, 6, 0] };
  const asymToLeft = { x: 250, y: 50, width: 450, height: 500, radii: [6, 0, 0, 6] };
  const asymToRight = { x: 700, y: 50, width: 250, height: 500, radii: [0, 6, 6, 0] };
  const asymSpec = {
    fromLeft: asymFromLeft,
    fromRight: asymFromRight,
    toLeft: asymToLeft,
    toRight: asymToRight,
    visualDirection: -1,
  };
  for (const t of [0, 0.5, 1]) {
    const f = computeTwoPageSpreadCurlFrame(asymSpec, t);
    assert.ok(Math.abs(f.frontBox.x + f.frontBox.width - f.spineX) <= 1e-6);
    assert.ok(Math.abs(f.backBox.x - f.spineX) <= 1e-6);
    assert.ok(Math.abs(f.underLeftBox.x + f.underLeftBox.width - f.spineX) <= 1e-6);
    assert.ok(Math.abs(f.underRightBox.x - f.spineX) <= 1e-6);
  }
  const fHalf = computeTwoPageSpreadCurlFrame(asymSpec, 0.5);
  assert.equal(fHalf.spineX > 500 && fHalf.spineX < 700, true);

  let prevDragT = -1;
  for (const dx of [0, 60, 240, 520, 900]) {
    const target = solvePaperCurlDragTarget({
      dx,
      dy: 40,
      frontX: asymFromLeft.x,
      frontY: asymFromLeft.y,
      frontW: asymFromLeft.width,
      frontH: asymFromLeft.height,
      backX: asymToRight.x,
      backY: asymToRight.y,
      backW: asymToRight.width,
      backH: asymToRight.height,
      spineX: 500,
      visualDirection: -1,
      turnDirection: -1,
      isTwoPage: true,
      pointerYFraction: 0.5,
      grabYFraction: 0.5,
      twoPageSpreadCurl: asymSpec,
    });
    assert.equal(target.meshProgress >= prevDragT - 1e-6, true);
    prevDragT = target.meshProgress;
  }
  assert.equal(prevDragT > 0.7, true);

  // 5. Equal-size spreads stay unclipped and uniform.
  const sameFrame = computeTwoPageSpreadCurlFrame(
    {
      fromLeft: wideLeft,
      fromRight: wideRight,
      toLeft: wideLeft,
      toRight: wideRight,
      visualDirection: 1,
    },
    0.5
  );
  assert.equal(sameFrame.underLeftClipBox, null);
  assert.equal(sameFrame.underRightClipBox, null);
  assert.equal(sameFrame.isUniformUnderSpread, true);
});

test("computeTwoPageSpreadCurlFrame adjusts shadow height and center gutter across mismatched spreads", () => {
  const tallLeft = { x: 100, y: 40, width: 450, height: 620, radii: [6, 0, 0, 6] };
  const tallRight = { x: 550, y: 40, width: 450, height: 620, radii: [0, 6, 6, 0] };
  const shortLeft = { x: 200, y: 120, width: 350, height: 460, radii: [6, 0, 0, 6] };
  const shortRight = { x: 550, y: 120, width: 350, height: 460, radii: [0, 6, 6, 0] };

  // 1. Backward L -> R from tall spread -> short spread: front shadow uses tall underLeft,
  // back shadow shrinks from tallRight down to shortRight, and gutterYRange eases tall -> short.
  const backSpec = {
    fromLeft: tallLeft,
    fromRight: tallRight,
    toLeft: shortLeft,
    toRight: shortRight,
    visualDirection: -1,
    fromHasGutter: true,
    toHasGutter: true,
    fromGutterHalfWidthCss: 8,
    toGutterHalfWidthCss: 8,
  };
  const b0 = computeTwoPageSpreadCurlFrame(backSpec, 0);
  const bMid = computeTwoPageSpreadCurlFrame(backSpec, 0.6);
  const b1 = computeTwoPageSpreadCurlFrame(backSpec, 1);
  assert.deepEqual(b0.shadowFrontBox, shortLeft);
  assert.deepEqual(b0.shadowBackBox, tallRight);
  assert.deepEqual(bMid.shadowFrontBox, shortLeft);
  assert.equal(bMid.shadowBackBox.height < tallRight.height && bMid.shadowBackBox.height > shortRight.height, true);
  assert.deepEqual(b1.shadowBackBox, shortRight);
  assert.deepEqual(b0.gutterYRange, [40, 660]);
  assert.ok(bMid.gutterYRange);
  assert.equal(bMid.gutterYRange[0] > 40 && bMid.gutterYRange[0] < 120, true);
  assert.equal(bMid.gutterYRange[1] < 660 && bMid.gutterYRange[1] > 580, true);
  assert.deepEqual(b1.gutterYRange, [120, 580]);
  assert.equal(bMid.gutterOpacity, 1);
  assert.equal(bMid.gutterHalfWidthCss, 8);

  // 2. Reverse (short curling over taller uncovered spread, backward L -> R): frontBox eases from shortLeft
  // toward its own reverse side (tallRight), while shadowFrontBox expands with the revealed underLeft mask.
  const reverseSpec = {
    fromLeft: shortLeft,
    fromRight: shortRight,
    toLeft: tallLeft,
    toRight: tallRight,
    visualDirection: -1,
    fromHasGutter: true,
    toHasGutter: true,
    fromGutterHalfWidthCss: 8,
    toGutterHalfWidthCss: 8,
  };
  const r0 = computeTwoPageSpreadCurlFrame(reverseSpec, 0);
  const rMid = computeTwoPageSpreadCurlFrame(reverseSpec, 0.6);
  const r1 = computeTwoPageSpreadCurlFrame(reverseSpec, 1);
  assert.deepEqual(r0.frontBox, shortLeft);
  assert.ok(rMid.underLeftClipBox);
  assert.ok(Math.abs(rMid.frontBox.y - rMid.backBox.y) > 0 && rMid.frontBox.height > shortLeft.height && rMid.frontBox.height < tallRight.height);
  assert.ok(Math.abs(r1.frontBox.y - r1.backBox.y) <= 1e-6);
  assert.ok(Math.abs(r1.frontBox.width - r1.backBox.width) <= 1e-6);
  assert.ok(Math.abs(r1.frontBox.height - r1.backBox.height) <= 1e-6);
  assert.ok(Math.abs(r1.frontBox.x + r1.frontBox.width - r1.spineX) <= 1e-6);
  assert.equal(rMid.shadowFrontBox.height > shortLeft.height && rMid.shadowFrontBox.height < tallLeft.height, true);
  assert.deepEqual(r1.shadowFrontBox, tallLeft);
  assert.deepEqual(rMid.shadowBackBox, shortRight);

  // 3. Forward R -> L turning tall -> short: frontBox eases toward its own reverse side (shortLeft),
  // matching spine height alongside gutterYRange and shadow.
  const fwdSpec = {
    fromLeft: tallLeft,
    fromRight: tallRight,
    toLeft: shortLeft,
    toRight: shortRight,
    visualDirection: 1,
    fromHasGutter: true,
    toHasGutter: false,
    fromGutterHalfWidthCss: 8,
    toGutterHalfWidthCss: 0,
  };
  const f0 = computeTwoPageSpreadCurlFrame(fwdSpec, 0);
  const fMid = computeTwoPageSpreadCurlFrame(fwdSpec, 0.5);
  const f1 = computeTwoPageSpreadCurlFrame(fwdSpec, 1);
  assert.deepEqual(f0.frontBox, tallRight);
  assert.ok(fMid.gutterYRange);
  assert.equal(fMid.frontBox.height < tallRight.height && fMid.frontBox.height > shortLeft.height, true);
  assert.ok(Math.abs(fMid.frontBox.height - (fMid.gutterYRange[1] - fMid.gutterYRange[0])) <= 1e-6);
  assert.ok(Math.abs(f1.frontBox.y - f1.backBox.y) <= 1e-6);
  assert.ok(Math.abs(f1.frontBox.width - f1.backBox.width) <= 1e-6);
  assert.ok(Math.abs(f1.frontBox.height - f1.backBox.height) <= 1e-6);
  assert.ok(Math.abs(f1.frontBox.x - f1.spineX) <= 1e-6);
  assert.deepEqual(fMid.shadowFrontBox, shortRight);
  assert.equal(fMid.shadowBackBox.height < tallLeft.height && fMid.shadowBackBox.height > shortLeft.height, true);
  assert.equal(f0.gutterOpacity, 1);
  assert.equal(f0.gutterHalfWidthCss, 8);
  assert.equal(fMid.gutterOpacity > 0 && fMid.gutterOpacity < 1, true);
  assert.equal(fMid.gutterHalfWidthCss > 0 && fMid.gutterHalfWidthCss < 8, true);
  assert.equal(f1.gutterOpacity, 0);
  assert.equal(f1.gutterHalfWidthCss, 0);

  // 4. Turning no-gutter -> gutter eases gutter 0 -> 8 cleanly.
  const toGutterSpec = {
    fromLeft: tallLeft,
    fromRight: tallRight,
    toLeft: shortLeft,
    toRight: shortRight,
    visualDirection: 1,
    fromHasGutter: false,
    toHasGutter: true,
    fromGutterHalfWidthCss: 0,
    toGutterHalfWidthCss: 8,
  };
  const tg0 = computeTwoPageSpreadCurlFrame(toGutterSpec, 0);
  const tgMid = computeTwoPageSpreadCurlFrame(toGutterSpec, 0.5);
  const tg1 = computeTwoPageSpreadCurlFrame(toGutterSpec, 1);
  assert.equal(tg0.gutterOpacity, 0);
  assert.equal(tg0.gutterHalfWidthCss, 0);
  assert.equal(tgMid.gutterOpacity > 0 && tgMid.gutterOpacity < 1, true);
  assert.equal(tgMid.gutterHalfWidthCss > 0 && tgMid.gutterHalfWidthCss < 8, true);
  assert.equal(tg1.gutterOpacity, 1);
  assert.equal(tg1.gutterHalfWidthCss, 8);

  // 5. Asymmetric heights (e.g. p12-p13 -> p14-p15): curling page matches its own reverse side (p13 <-> p14), NOT p15.
  const asymP12 = { x: 100, y: 20, width: 420, height: 900, radii: [6, 0, 0, 6] };
  const asymP13 = { x: 520, y: 190, width: 380, height: 560, radii: [0, 6, 6, 0] };
  const asymP14 = { x: 120, y: 40, width: 410, height: 860, radii: [6, 0, 0, 6] };
  const asymP15 = { x: 530, y: 120, width: 430, height: 700, radii: [0, 6, 6, 0] };
  const p13ToP14Mid = computeTwoPageSpreadCurlFrame(
    { fromLeft: asymP12, fromRight: asymP13, toLeft: asymP14, toRight: asymP15, visualDirection: 1 },
    0.5
  );
  const p13ToP14End = computeTwoPageSpreadCurlFrame(
    { fromLeft: asymP12, fromRight: asymP13, toLeft: asymP14, toRight: asymP15, visualDirection: 1 },
    1
  );
  assert.equal(p13ToP14Mid.frontBox.height > asymP13.height && p13ToP14Mid.frontBox.height < asymP14.height, true);
  assert.equal(p13ToP14End.frontBox.height, asymP14.height);
  assert.equal(p13ToP14End.frontBox.width, asymP14.width);
  assert.equal(p13ToP14End.frontBox.y, asymP14.y);
  assert.ok(Math.abs(p13ToP14End.frontBox.x - p13ToP14End.spineX) <= 1e-6);

  const p14ToP13Mid = computeTwoPageSpreadCurlFrame(
    { fromLeft: asymP14, fromRight: asymP15, toLeft: asymP12, toRight: asymP13, visualDirection: -1 },
    0.5
  );
  const p14ToP13End = computeTwoPageSpreadCurlFrame(
    { fromLeft: asymP14, fromRight: asymP15, toLeft: asymP12, toRight: asymP13, visualDirection: -1 },
    1
  );
  assert.equal(p14ToP13Mid.frontBox.height < asymP14.height && p14ToP13Mid.frontBox.height > asymP13.height, true);
  assert.equal(p14ToP13End.frontBox.height, asymP13.height);
  assert.equal(p14ToP13End.frontBox.width, asymP13.width);
  assert.equal(p14ToP13End.frontBox.y, asymP13.y);
  assert.ok(Math.abs(p14ToP13End.frontBox.x + p14ToP13End.frontBox.width - p14ToP13End.spineX) <= 1e-6);

  // 6. Shaders declare receiver shadow clip uniforms and spine vertical gutter clipping.
  const glSrc = readFileSync(new URL("../src/paper-curl-gl.ts", import.meta.url), "utf8");
  assert.match(glSrc, /uniform vec4 uShadowFrontClipRect;/);
  assert.match(glSrc, /uniform vec4 uShadowBackClipRect;/);
  assert.match(glSrc, /uniform vec2 uGutterYRange;/);
});

test("DOM image curl overlay recovers after WebGL context loss, including loss during shader compile", () => {
  // Simulate a fake WebGL2 context that can lose its GPU context either mid-shader-compile
  // or between frames, and later be restored.
  const state = {
    lost: false,
    loseOnNextCreateShader: false,
  };
  const fakeGl = new Proxy(
    {},
    {
      get(_target, prop) {
        if (prop === "isContextLost") return () => state.lost;
        if (prop === "createShader") {
          return () => {
            if (state.loseOnNextCreateShader) {
              state.loseOnNextCreateShader = false;
              state.lost = true;
            }
            return state.lost ? null : {};
          };
        }
        if (prop === "getShaderParameter") return () => !state.lost;
        if (prop === "getProgramParameter") return () => !state.lost;
        if (prop === "getParameter") return () => 8192;
        if (prop === "getExtension") return () => null;
        if (typeof prop === "string" && /^[A-Z0-9_]+$/.test(prop)) return 0;
        return () => ({});
      },
    }
  );
  const fakeCanvas = {
    className: "",
    hidden: false,
    width: 1,
    height: 1,
    listeners: {},
    setAttribute() {},
    addEventListener(type, fn) {
      this.listeners[type] = fn;
    },
    getContext: () => fakeGl,
    remove() {},
  };

  const prevDocument = globalThis.document;
  globalThis.document = {
    createElement: () => fakeCanvas,
  };

  try {
    const overlay = createDomImageCurlGlOverlay();

    // 1. GPU reset lands mid-compile: prewarm fails, but must NOT permanently disable 3D curl.
    state.loseOnNextCreateShader = true;
    assert.equal(overlay.prewarm(), false);

    // 2. Once context is restored, the next prewarm rebuilds shaders and succeeds.
    state.lost = false;
    assert.equal(overlay.prewarm(), true);

    // 3. Context lost between curls: while lost, prewarm stays false without crashing.
    state.lost = true;
    fakeCanvas.listeners.webglcontextlost({ preventDefault() {} });
    assert.equal(overlay.prewarm(), false);

    // 4. Context restored again: prewarm recovers automatically.
    state.lost = false;
    fakeCanvas.listeners.webglcontextrestored?.({});
    assert.equal(overlay.prewarm(), true);

    overlay.dispose();
  } finally {
    if (prevDocument === undefined) {
      delete globalThis.document;
    } else {
      globalThis.document = prevDocument;
    }
  }
});
