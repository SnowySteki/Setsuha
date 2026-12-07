import test from "node:test";
import assert from "node:assert/strict";

import {
  IMAGE_GL_CORNER_RADIUS_PX,
  IMAGE_GL_GUTTER_HALF_WIDTH_PX,
  ImageGlTextureCache,
  buildImageGlSlideRows,
  computeFitTextureTargetSize,
  computeGlCornerRadii,
  computeGlSlotRects,
  computeGlStageOrigin,
  computeGlTextureByteSize,
  computeImageGlVramBudget,
  composeCroppedUvRect,
  resolveImageGlBaseRow,
  selectImageTextureTier,
  shouldRefreshFitTexture,
} from "../src/image-webgl.ts";
import { computeDirectImageUvRect } from "../src/paper-curl-gl.ts";

const MB = 1024 * 1024;

test("computeImageGlVramBudget maps Low/Medium/High RAM tiers for CBZ and EPUB FXL", () => {
  assert.equal(computeImageGlVramBudget(128 * MB, "cbz"), 64 * MB);
  assert.equal(computeImageGlVramBudget(256 * MB, "cbz"), 128 * MB);
  assert.equal(computeImageGlVramBudget(384 * MB, "cbz"), 192 * MB);

  assert.equal(computeImageGlVramBudget(64 * MB, "epub-fxl"), 48 * MB);
  assert.equal(computeImageGlVramBudget(128 * MB, "epub-fxl"), 80 * MB);
  assert.equal(computeImageGlVramBudget(256 * MB, "epub-fxl"), 128 * MB);
});

test("selectImageTextureTier stays on Fit at rest/<=102% and promotes to Full when zoomed", () => {
  assert.equal(
    selectImageTextureTier({
      isFitMode: true,
      zoomMultiplier: 1.0,
      slotPhysWidth: 1000,
      slotPhysHeight: 1400,
      fitTexWidth: 1000,
      fitTexHeight: 1400,
      naturalWidth: 2000,
      naturalHeight: 2800,
    }),
    "fit"
  );

  // Within <= 1.02 threshold still stays on Fit for zero screentone shift.
  assert.equal(
    selectImageTextureTier({
      isFitMode: false,
      zoomMultiplier: 1.02,
      slotPhysWidth: 1020,
      slotPhysHeight: 1428,
      fitTexWidth: 1000,
      fitTexHeight: 1400,
      naturalWidth: 2000,
      naturalHeight: 2800,
    }),
    "fit"
  );

  // Zoomed > 102% with higher-res natural image promotes to Full.
  assert.equal(
    selectImageTextureTier({
      isFitMode: false,
      zoomMultiplier: 1.5,
      slotPhysWidth: 1500,
      slotPhysHeight: 2100,
      fitTexWidth: 1000,
      fitTexHeight: 1400,
      naturalWidth: 2000,
      naturalHeight: 2800,
    }),
    "full"
  );

  // If Fit texture already equals natural dimensions, zooming does not upload redundant Full.
  assert.equal(
    selectImageTextureTier({
      isFitMode: false,
      zoomMultiplier: 2.0,
      slotPhysWidth: 2000,
      slotPhysHeight: 2800,
      fitTexWidth: 1200,
      fitTexHeight: 1680,
      naturalWidth: 1200,
      naturalHeight: 1680,
    }),
    "fit"
  );
});

test("computeFitTextureTargetSize handles 1:1 Fit, never upscales, respects MAX_TEXTURE_SIZE, and accounts for uvRect crops", () => {
  // High-res manga page scaled down to slot physical pixels.
  const scaled = computeFitTextureTargetSize({
    naturalWidth: 2400,
    naturalHeight: 3400,
    slotCssWidth: 800,
    slotCssHeight: 1133,
    dpr: 1.25,
    maxTextureSize: 8192,
  });
  assert.deepEqual(scaled, { width: 1000, height: 1416, isFullRes: false });

  // Small image never upscales past natural resolution.
  const noUpscale = computeFitTextureTargetSize({
    naturalWidth: 640,
    naturalHeight: 900,
    slotCssWidth: 1200,
    slotCssHeight: 1688,
    dpr: 1.5,
    maxTextureSize: 8192,
  });
  assert.deepEqual(noUpscale, { width: 640, height: 900, isFullRes: true });

  // 200%-wide spread crop (`uvRect.w = 0.5`) computes Fit size at 2x slot width so each half stays 1:1.
  const halfSpread = computeFitTextureTargetSize({
    naturalWidth: 4000,
    naturalHeight: 2800,
    slotCssWidth: 800,
    slotCssHeight: 1120,
    dpr: 1.25,
    uvRect: { x: 0.5, y: 0, w: 0.5, h: 1 },
    maxTextureSize: 8192,
  });
  assert.deepEqual(halfSpread, { width: 2000, height: 1400, isFullRes: false });

  // Respects MAX_TEXTURE_SIZE clamp proportionally.
  const gpuClamped = computeFitTextureTargetSize({
    naturalWidth: 10000,
    naturalHeight: 5000,
    slotCssWidth: 5000,
    slotCssHeight: 2500,
    dpr: 2,
    maxTextureSize: 4096,
  });
  assert.deepEqual(gpuClamped, { width: 4096, height: 2048, isFullRes: true });
});

test("shouldRefreshFitTexture applies 2px + 2% tolerance", () => {
  assert.equal(shouldRefreshFitTexture(1000, 1400, 1002, 1402), false);
  assert.equal(shouldRefreshFitTexture(1000, 1400, 1015, 1400), false);
  assert.equal(shouldRefreshFitTexture(1000, 1400, 1050, 1400), true);
  assert.equal(shouldRefreshFitTexture(0, 1400, 1000, 1400), true);
});

test("ImageGlTextureCache enforces VRAM budget, protects pinned/active textures, and prioritizes eviction order", () => {
  const deleted = [];
  // 1024x1024 RGBA = 4 MiB; with mipmaps ~ 5.33 MiB. Budget = 10 MiB holds ~2 Fit textures.
  const cache = new ImageGlTextureCache({
    maxBytes: 10 * MB,
    onDeleteTexture: (tex) => deleted.push(tex),
  });

  const policy = {
    pinnedImageKeys: new Set(["page:0"]),
    activeImageKeys: new Set(["page:1"]),
    neighborImageKeys: new Set(["page:2", "page:3"]),
    behindImageKeys: new Set(["page:3"]),
  };

  cache.put(
    {
      imageKey: "page:0",
      tier: "fit",
      texture: "tex-0-fit",
      width: 1024,
      height: 1024,
      hasMipmaps: false,
      isFullRes: false,
    },
    policy
  );
  cache.put(
    {
      imageKey: "page:1",
      tier: "fit",
      texture: "tex-1-fit",
      width: 1024,
      height: 1024,
      hasMipmaps: false,
      isFullRes: false,
    },
    policy
  );
  assert.equal(cache.bytes, computeGlTextureByteSize(1024, 1024, false) * 2);

  // Add non-active out-of-window Full texture + behind neighbor within a larger temp budget, then shrink budget.
  cache.setMaxBytes(25 * MB, policy);
  cache.put(
    {
      imageKey: "page:4",
      tier: "full",
      texture: "tex-4-full",
      width: 1024,
      height: 1024,
      hasMipmaps: true,
      isFullRes: true,
    },
    policy
  );
  cache.put(
    {
      imageKey: "page:5",
      tier: "fit",
      texture: "tex-5-fit",
      width: 1024,
      height: 1024,
      hasMipmaps: false,
      isFullRes: false,
    },
    policy
  );
  cache.put(
    {
      imageKey: "page:3",
      tier: "fit",
      texture: "tex-3-behind",
      width: 1024,
      height: 1024,
      hasMipmaps: false,
      isFullRes: false,
    },
    policy
  );

  // Shrinking back to 12 MiB keeps pinned page:0 + active page:1 + ahead/behind only up to cap,
  // deleting non-active Full (page:4) before out-of-window (page:5) before behind neighbor (page:3).
  cache.setMaxBytes(10 * MB, policy);
  assert.ok(cache.has("page:0", "fit"));
  assert.ok(cache.has("page:1", "fit"));
  assert.deepEqual(deleted, ["tex-4-full", "tex-5-fit", "tex-3-behind"]);

  cache.clear();
  assert.equal(cache.size, 0);
  assert.equal(cache.bytes, 0);
  assert.ok(deleted.includes("tex-0-fit"));
  assert.ok(deleted.includes("tex-1-fit"));
});

test("Stage/slot alignment and Slide row geometry match viewport padding and direction", () => {
  const originFit = computeGlStageOrigin({
    clientWidth: 1200,
    clientHeight: 900,
    scrollLeft: 0,
    scrollTop: 0,
    stageWidth: 800,
    stageHeight: 600,
    viewportPadding: 16,
    fitsEntirely: true,
    hasHScroll: false,
    hasVScroll: false,
  });
  assert.deepEqual(originFit, { x: 200, y: 150 });

  const rects = computeGlSlotRects({
    stageX: originFit.x,
    stageY: originFit.y,
    stageWidth: 800,
    stageHeight: 600,
    baseStageWidth: 800,
    baseStageHeight: 600,
    slots: [
      { slotIndex: 0, offsetX: 0, offsetY: 0, cssWidth: 400, cssHeight: 600 },
      { slotIndex: 1, offsetX: 400, offsetY: 0, cssWidth: 400, cssHeight: 600 },
    ],
  });
  assert.equal(rects[0].x, 200);
  assert.equal(rects[1].x, 600);
  assert.equal(rects[1].width, 400);

  const fromRow = {
    isSpread: false,
    isUniformSpread: false,
    hasGutter: false,
    gutterHalfWidthCss: IMAGE_GL_GUTTER_HALF_WIDTH_PX,
    slots: [
      {
        slotIndex: 0,
        x: 200,
        y: 150,
        width: 800,
        height: 600,
        radii: computeGlCornerRadii(false, 0, IMAGE_GL_CORNER_RADIUS_PX),
        texture: null,
      },
    ],
  };
  const toRow = {
    ...fromRow,
    slots: [{ ...fromRow.slots[0], x: 200 }],
  };

  const mid = buildImageGlSlideRows(fromRow, toRow, 1200, 1, 0.5);
  assert.equal(mid.length, 2);
  // travelCss = 1200 + 24 = 1224 -> 0.5 progress shifts out -612, in +612.
  assert.equal(mid[0].slots[0].x, 200 - 612);
  assert.equal(mid[1].slots[0].x, 200 + 612);
});

test("Crop UV math accurately handles 200%-wide FXL spreads and sub-crops", () => {
  // Left half of 200%-wide spread positioned at (0, 0) in 1000px wrapper with 2000px image width.
  const leftUv = computeDirectImageUvRect({
    wrapperLeft: 0,
    wrapperTop: 0,
    wrapperWidth: 500,
    wrapperHeight: 700,
    imgLeft: 0,
    imgTop: 0,
    imgWidth: 1000,
    imgHeight: 700,
    naturalWidth: 2000,
    naturalHeight: 1400,
    objectFit: "fill",
    objectPosition: "50% 50%",
  });
  assert.ok(Math.abs(leftUv.x - 0) < 1e-6);
  assert.ok(Math.abs(leftUv.w - 0.5) < 1e-6);

  // Right half of 200%-wide spread shifted left by -500px inside 500px wrapper.
  const rightUv = computeDirectImageUvRect({
    wrapperLeft: 0,
    wrapperTop: 0,
    wrapperWidth: 500,
    wrapperHeight: 700,
    imgLeft: -500,
    imgTop: 0,
    imgWidth: 1000,
    imgHeight: 700,
    naturalWidth: 2000,
    naturalHeight: 1400,
    objectFit: "fill",
    objectPosition: "50% 50%",
  });
  assert.ok(Math.abs(rightUv.x - 0.5) < 1e-6);
  assert.ok(Math.abs(rightUv.w - 0.5) < 1e-6);

  // Composing clamped viewport UV with right-half crop maps cleanly into [0.5, 1.0].
  const composed = composeCroppedUvRect({ x: 0.25, y: 0, w: 0.5, h: 1 }, rightUv);
  assert.ok(Math.abs(composed.x - 0.625) < 1e-6);
  assert.ok(Math.abs(composed.w - 0.25) < 1e-6);
});

test("resolveImageGlBaseRow preserves transition frames even when row is null", () => {
  const fromRow = {
    isSpread: false,
    isUniformSpread: false,
    hasGutter: false,
    gutterHalfWidthCss: 8,
    slots: [
      {
        slotIndex: 0,
        x: 0,
        y: 0,
        width: 400,
        height: 600,
        radii: [4, 4, 4, 4],
        texture: null,
      },
    ],
  };
  const toRow = {
    ...fromRow,
    slots: [{ ...fromRow.slots[0], x: 10 }],
  };

  assert.equal(resolveImageGlBaseRow({ row: fromRow, transition: null }), fromRow);
  assert.equal(
    resolveImageGlBaseRow({
      row: null,
      transition: {
        mode: "curl",
        visualDirection: 1,
        turnDirection: 1,
        easedProgress: 0.5,
        fromRow,
        toRow,
        isTwoPageCurl: false,
      },
    }),
    toRow
  );
  assert.equal(
    resolveImageGlBaseRow({
      row: null,
      transition: {
        mode: "slide",
        visualDirection: 1,
        turnDirection: 1,
        easedProgress: 0.5,
        fromRow,
        isTwoPageCurl: false,
      },
    }),
    fromRow
  );
  assert.equal(resolveImageGlBaseRow({ row: null, transition: null }), null);
});
