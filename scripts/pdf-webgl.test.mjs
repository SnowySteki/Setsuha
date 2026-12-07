import test from "node:test";
import assert from "node:assert/strict";
import {
  PDF_RENDER_PACKET_HEADER_BYTES,
  parsePdfRenderPacketHeader,
} from "../src/pdf-packet.ts";
import {
  PDF_GL_CORNER_RADIUS_PX,
  PDF_GL_FG_SLICE_THRESHOLD_BYTES,
  PDF_GL_FG_UPLOAD_SLICE_BYTES,
  PDF_GL_MAX_MIPMAP_PIXELS,
  PDF_GL_UPLOAD_SLICE_BYTES,
  areGlCornersVisible,
  buildPdfGlSlideRows,
  computeClampedQuadAndUv,
  computeGlCornerRadii,
  computeGlShadowBorderStrips,
  computeGlSlotRects,
  computeGlStageOrigin,
  computeGlTextureByteSize,
  computeGlUploadRowStep,
  normalizeGlFrameRows,
  shouldGenerateGlMipmaps,
  shouldSliceGlUpload,
} from "../src/pdf-webgl.ts";

function buildPacketBuffer({
  width = 4,
  height = 3,
  fullWidth = 8,
  fullHeight = 6,
  pageWidth = 612,
  pageHeight = 792,
  cssScale = 1.5,
  px0 = 2,
  py0 = 1,
  extraPixelBytes = 0,
} = {}) {
  const pixelBytes = Math.max(0, width * height * 4 + extraPixelBytes);
  const buf = new ArrayBuffer(PDF_RENDER_PACKET_HEADER_BYTES + pixelBytes);
  const view = new DataView(buf);
  view.setUint32(0, width, true);
  view.setUint32(4, height, true);
  view.setUint32(8, fullWidth, true);
  view.setUint32(12, fullHeight, true);
  view.setFloat32(16, pageWidth, true);
  view.setFloat32(20, pageHeight, true);
  view.setFloat32(24, cssScale, true);
  view.setUint32(28, px0, true);
  view.setUint32(32, py0, true);
  return buf;
}

test("parsePdfRenderPacketHeader parses valid headers and rejects malformed buffers", () => {
  assert.equal(PDF_RENDER_PACKET_HEADER_BYTES, 36);
  const valid = buildPacketBuffer();
  const parsed = parsePdfRenderPacketHeader(valid);
  assert.ok(parsed);
  assert.equal(parsed.width, 4);
  assert.equal(parsed.height, 3);
  assert.equal(parsed.fullWidth, 8);
  assert.equal(parsed.fullHeight, 6);
  assert.deepEqual(parsed.pageDims, { width: 612, height: 792 });
  assert.equal(parsed.cssScale, 1.5);
  assert.equal(parsed.px0, 2);
  assert.equal(parsed.py0, 1);
  assert.equal(parsed.byteSize, 4 * 3 * 4);
  assert.equal(parsed.pixelByteOffset, PDF_RENDER_PACKET_HEADER_BYTES);

  // Large clip offsets (> 65535) must not clamp/truncate to u16.
  const hugeOffset = parsePdfRenderPacketHeader(
    buildPacketBuffer({ fullWidth: 160_000, fullHeight: 200_000, px0: 70_000, py0: 120_000 })
  );
  assert.ok(hugeOffset);
  assert.equal(hugeOffset.px0, 70_000);
  assert.equal(hugeOffset.py0, 120_000);

  // Truncated header or missing trailing RGBA payload must be rejected cleanly.
  assert.equal(parsePdfRenderPacketHeader(new ArrayBuffer(16)), null);
  assert.equal(parsePdfRenderPacketHeader(buildPacketBuffer({ extraPixelBytes: -4 })), null);
  assert.equal(parsePdfRenderPacketHeader(buildPacketBuffer({ width: 0 })), null);
  assert.equal(parsePdfRenderPacketHeader(buildPacketBuffer({ height: 0 })), null);
  assert.equal(parsePdfRenderPacketHeader(buildPacketBuffer({ pageWidth: 0 })), null);
  assert.equal(parsePdfRenderPacketHeader(buildPacketBuffer({ pageHeight: -10 })), null);
  assert.equal(parsePdfRenderPacketHeader(buildPacketBuffer({ pageWidth: Number.NaN })), null);
});

test("computeGlTextureByteSize accounts for base RGBA8 and optional mipmap chain", () => {
  assert.equal(computeGlTextureByteSize(1000, 500, false), 2_000_000);
  assert.equal(computeGlTextureByteSize(1000, 500, true), Math.round((2_000_000 * 4) / 3));
  assert.equal(computeGlTextureByteSize(0, 500, false), 0);
  assert.equal(computeGlTextureByteSize(500, -1, true), 0);
  assert.equal(computeGlTextureByteSize(Number.NaN, 500, false), 0);
});

test("computeGlStageOrigin matches flexbox centering and 8px wrap padding across scroll modes", () => {
  // Fit-locked or small page centers inside client box with zero scroll offset.
  assert.deepEqual(
    computeGlStageOrigin({
      clientWidth: 1920,
      clientHeight: 1016,
      scrollLeft: 0,
      scrollTop: 0,
      stageWidth: 800,
      stageHeight: 1000,
      viewportPadding: 16,
      fitsEntirely: true,
      hasHScroll: false,
      hasVScroll: false,
    }),
    { x: 560, y: 8 }
  );

  // Narrow tall page scrolls vertically with 8px top padding while horizontally centered.
  assert.deepEqual(
    computeGlStageOrigin({
      clientWidth: 1920,
      clientHeight: 1016,
      scrollLeft: 0,
      scrollTop: 240,
      stageWidth: 1200,
      stageHeight: 2000,
      viewportPadding: 16,
      fitsEntirely: false,
      hasHScroll: false,
      hasVScroll: true,
    }),
    { x: 360, y: 8 - 240 }
  );

  // Zoomed on both axes shifts smoothly by half-padding minus scroll offset.
  assert.deepEqual(
    computeGlStageOrigin({
      clientWidth: 1920,
      clientHeight: 1016,
      scrollLeft: 125.5,
      scrollTop: 310.25,
      stageWidth: 2600,
      stageHeight: 3400,
      viewportPadding: 16,
      fitsEntirely: false,
      hasHScroll: true,
      hasVScroll: true,
    }),
    { x: 8 - 125.5, y: 8 - 310.25 }
  );
});

test("computeGlSlotRects projects solo and spread slots seamlessly when settled and zooming", () => {
  // Single page settled
  assert.deepEqual(
    computeGlSlotRects({
      stageX: 100,
      stageY: 20,
      stageWidth: 600,
      stageHeight: 800,
      baseStageWidth: 600,
      baseStageHeight: 800,
      slots: [{ slotIndex: 0, offsetX: 0, offsetY: 0, cssWidth: 600, cssHeight: 800 }],
    }),
    [{ slotIndex: 0, x: 100, y: 20, width: 600, height: 800 }]
  );

  // Two-page spread with slightly unequal page heights mid-zoom-glide (0.5x -> 1.5x)
  const rects = computeGlSlotRects({
    stageX: 50,
    stageY: 10,
    stageWidth: 1500,
    stageHeight: 1200,
    baseStageWidth: 1000,
    baseStageHeight: 800,
    slots: [
      { slotIndex: 0, offsetX: 0, offsetY: 0, cssWidth: 500, cssHeight: 800 },
      { slotIndex: 1, offsetX: 500, offsetY: 20, cssWidth: 500, cssHeight: 760 },
    ],
  });
  assert.equal(rects.length, 2);
  assert.deepEqual(rects[0], { slotIndex: 0, x: 50, y: 10, width: 750, height: 1200 });
  assert.deepEqual(rects[1], { slotIndex: 1, x: 800, y: 40, width: 750, height: 1140 });
  // Center seam must touch with zero gap so WebGL never draws a background hairline.
  assert.equal(rects[0].x + rects[0].width, rects[1].x);
});

test("computeGlCornerRadii rounds solo outer corners and leaves spread center seam square", () => {
  assert.deepEqual(computeGlCornerRadii(false, 0), [
    PDF_GL_CORNER_RADIUS_PX,
    PDF_GL_CORNER_RADIUS_PX,
    PDF_GL_CORNER_RADIUS_PX,
    PDF_GL_CORNER_RADIUS_PX,
  ]);
  assert.deepEqual(computeGlCornerRadii(true, 0), [
    PDF_GL_CORNER_RADIUS_PX,
    0,
    0,
    PDF_GL_CORNER_RADIUS_PX,
  ]);
  assert.deepEqual(computeGlCornerRadii(true, 1), [
    0,
    PDF_GL_CORNER_RADIUS_PX,
    PDF_GL_CORNER_RADIUS_PX,
    0,
  ]);
});

test("shouldGenerateGlMipmaps disables GPU mipmaps to prevent ANGLE D3D11 stalls and shrink Fit cache", () => {
  assert.equal(PDF_GL_MAX_MIPMAP_PIXELS, 0);
  assert.equal(shouldGenerateGlMipmaps(3840, 2064, false), false);
  assert.equal(shouldGenerateGlMipmaps(4000, 3000, false), false);
  assert.equal(shouldGenerateGlMipmaps(6000, 4000, false), false);
  assert.equal(shouldGenerateGlMipmaps(6000, 6000, false), false);
  assert.equal(shouldGenerateGlMipmaps(1920, 1080, true), false);
  assert.equal(shouldGenerateGlMipmaps(0, 1080, false), false);
  assert.equal(shouldGenerateGlMipmaps(1920, -1, false), false);
});

test("computeGlShadowBorderStrips skips hidden interior pixels and never overlaps", () => {
  // Zoomed past viewport: opaque interior completely covers [0, 3840] x [0, 2064] -> 0 strips.
  assert.deepEqual(
    computeGlShadowBorderStrips(-200, -150, 4400, 2500, 62, 8, 3840, 2064, 9),
    []
  );

  // Fit page on 4K screen: returns 4 disjoint outer border strips leaving the page interior untouched.
  const strips = computeGlShadowBorderStrips(420, 40, 3000, 1984, 62, 8, 3840, 2064, 9);
  assert.equal(strips.length, 4);
  for (let i = 0; i < strips.length; i += 1) {
    for (let j = i + 1; j < strips.length; j += 1) {
      const a = strips[i];
      const b = strips[j];
      const overlapX = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
      const overlapY = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
      assert.ok(overlapX <= 0 || overlapY <= 0, `strips ${i} and ${j} overlap`);
    }
  }
  const stripArea = strips.reduce((sum, s) => sum + s.w * s.h, 0);
  assert.ok(stripArea < 3840 * 2064 * 0.2, `expected shadow strips << 20% of 4K, got ${stripArea}`);

  // Partially off-screen on top & left: only bottom and right border strips remain inside viewport.
  const partialStrips = computeGlShadowBorderStrips(-300, -200, 2000, 1500, 62, 8, 3840, 2064, 9);
  assert.equal(partialStrips.length, 2);
  for (const s of partialStrips) {
    assert.ok(s.x >= 0 && s.y >= 0 && s.x + s.w <= 3840 && s.y + s.h <= 2064);
  }
});

test("areGlCornersVisible and computeClampedQuadAndUv clip off-screen geometry cleanly", () => {
  assert.equal(areGlCornersVisible(-200, -200, 4400, 2500, [8, 8, 8, 8], 3840, 2064), false);
  assert.equal(areGlCornersVisible(100, 100, 1000, 1000, [0, 0, 0, 0], 3840, 2064), false);
  assert.equal(areGlCornersVisible(-200, -200, 3900, 2200, [8, 8, 8, 8], 3840, 2064), true);

  assert.equal(computeClampedQuadAndUv(-500, 0, 400, 500, 1920, 1080), null);

  const clamped = computeClampedQuadAndUv(-200, -100, 2000, 1000, 1500, 800);
  assert.ok(clamped);
  assert.deepEqual(clamped.quad, { x: 0, y: 0, w: 1500, h: 800 });
  assert.ok(Math.abs(clamped.uv.x - 0.1) < 1e-9);
  assert.ok(Math.abs(clamped.uv.y - 0.1) < 1e-9);
  assert.ok(Math.abs(clamped.uv.w - 0.75) < 1e-9);
  assert.ok(Math.abs(clamped.uv.h - 0.8) < 1e-9);
});

test("computeGlUploadRowStep slices large textures cleanly and keeps small textures single-shot", () => {
  assert.equal(PDF_GL_UPLOAD_SLICE_BYTES, 8 * 1024 * 1024);
  assert.equal(computeGlUploadRowStep(0, 1000), 0);
  assert.equal(computeGlUploadRowStep(1000, -10), 0);
  assert.equal(computeGlUploadRowStep(1920, 1080), 1080);

  // 4K Fit texture (3840x2064 = ~31.7 MB) slices into ~546-row chunks (~8 MB each).
  const step4k = computeGlUploadRowStep(3840, 2064);
  assert.ok(step4k >= 64 && step4k < 2064);
  assert.ok(step4k * 3840 * 4 <= PDF_GL_UPLOAD_SLICE_BYTES);

  // 36 MP zoom texture (6000x6000 = 144 MB) slices into ~349-row chunks.
  const step36mp = computeGlUploadRowStep(6000, 6000);
  assert.ok(step36mp >= 64 && step36mp < 6000);
  assert.ok(step36mp * 6000 * 4 <= PDF_GL_UPLOAD_SLICE_BYTES);
});

test("normalizeGlFrameRows preserves single-row Paged frames and multi-row Continuous frames", () => {
  const dummySlot = {
    x: 100,
    y: 40,
    width: 800,
    height: 1100,
    texture: null,
    isSpread: false,
    slotIndex: 0,
    isUniformSpread: false,
    patch: null,
    highlights: [],
  };

  // Legacy single-row frame with empty rows array normalizes into one row.
  const pagedRows = normalizeGlFrameRows({
    canvasWidth: 3840,
    canvasHeight: 2064,
    viewportCssWidth: 1920,
    viewportCssHeight: 1032,
    dpr: 2,
    clearColor: [0, 0, 0, 1],
    isSpread: false,
    isUniformSpread: false,
    hasGutter: false,
    gutterHalfWidthCss: 14,
    slots: [dummySlot],
  });
  assert.equal(pagedRows.length, 1);
  assert.equal(pagedRows[0].slots.length, 1);
  assert.equal(pagedRows[0].slots[0].x, 100);

  // Empty frame returns zero rows.
  assert.deepEqual(
    normalizeGlFrameRows({
      canvasWidth: 1920,
      canvasHeight: 1080,
      viewportCssWidth: 1920,
      viewportCssHeight: 1080,
      dpr: 1,
      clearColor: [0, 0, 0, 1],
      isSpread: false,
      isUniformSpread: false,
      hasGutter: false,
      gutterHalfWidthCss: 14,
      slots: [],
    }),
    []
  );

  // Explicit multi-row Continuous frame takes precedence and supports placeholder fallback color.
  const continuousRows = normalizeGlFrameRows({
    canvasWidth: 3840,
    canvasHeight: 2064,
    viewportCssWidth: 1920,
    viewportCssHeight: 1032,
    dpr: 2,
    clearColor: [0, 0, 0, 1],
    placeholderColor: [0.18, 0.19, 0.21, 1],
    isSpread: false,
    isUniformSpread: false,
    hasGutter: false,
    gutterHalfWidthCss: 14,
    slots: [],
    rows: [
      {
        isSpread: false,
        isUniformSpread: false,
        hasGutter: false,
        gutterHalfWidthCss: 14,
        slots: [dummySlot],
      },
      {
        isSpread: true,
        isUniformSpread: true,
        hasGutter: true,
        gutterHalfWidthCss: 14,
        slots: [
          { ...dummySlot, x: 50, y: 1200, isSpread: true, slotIndex: 0, isUniformSpread: true },
          { ...dummySlot, x: 850, y: 1200, isSpread: true, slotIndex: 1, isUniformSpread: true },
        ],
      },
    ],
  });
  assert.equal(continuousRows.length, 2);
  assert.equal(continuousRows[1].slots.length, 2);
  assert.equal(continuousRows[1].hasGutter, true);
});

test("buildPdfGlSlideRows aligns start/end coordinates cleanly for both LTR and RTL directions", () => {
  const mkRow = (x) => ({
    isSpread: false,
    isUniformSpread: false,
    hasGutter: false,
    gutterHalfWidthCss: 8,
    slots: [
      {
        slotIndex: 0,
        x,
        y: 20,
        width: 600,
        height: 800,
        radii: [4, 4, 4, 4],
        baseTexture: null,
        patch: null,
      },
    ],
  });

  const fromRow = mkRow(200);
  const toRow = mkRow(200);

  // At t=0: outgoing is centered (x=200), incoming waits off-screen right (+1) or left (-1).
  const startLtr = buildPdfGlSlideRows(fromRow, toRow, 1000, 1, 0);
  assert.equal(startLtr[0].slots[0].x, 200);
  assert.ok(startLtr[1].slots[0].x > 1000);

  const startRtl = buildPdfGlSlideRows(fromRow, toRow, 1000, -1, 0);
  assert.equal(startRtl[0].slots[0].x, 200);
  assert.ok(startRtl[1].slots[0].x < -600);

  // At t=1: incoming lands exactly at x=200 regardless of direction.
  const endLtr = buildPdfGlSlideRows(fromRow, toRow, 1000, 1, 1);
  assert.equal(endLtr[1].slots[0].x, 200);
  assert.ok(endLtr[0].slots[0].x < -600);

  const endRtl = buildPdfGlSlideRows(fromRow, toRow, 1000, -1, 1);
  assert.equal(endRtl[1].slots[0].x, 200);
  assert.ok(endRtl[0].slots[0].x > 1000);
});

test("shouldSliceGlUpload keeps small foreground textures synchronous and slices large foreground/background uploads", () => {
  assert.equal(PDF_GL_FG_SLICE_THRESHOLD_BYTES, 24 * 1024 * 1024);
  assert.equal(PDF_GL_FG_UPLOAD_SLICE_BYTES, 16 * 1024 * 1024);

  // Foreground <= 24 MiB (e.g., 2400x2400 = ~23.04 MB) uploads in one call.
  assert.deepEqual(
    shouldSliceGlUpload({ width: 2400, height: 2400, isForeground: true, generateMipmaps: false }),
    { slice: false, sliceBytes: PDF_GL_FG_UPLOAD_SLICE_BYTES }
  );

  // Foreground > 24 MiB (e.g., 4000x3000 = 48 MB, or 400% ~206 MB) streams in 16 MiB slices.
  assert.deepEqual(
    shouldSliceGlUpload({ width: 4000, height: 3000, isForeground: true, generateMipmaps: false }),
    { slice: true, sliceBytes: PDF_GL_FG_UPLOAD_SLICE_BYTES }
  );

  // Background > 8 MiB slices at 8 MiB; <= 8 MiB stays unsliced.
  assert.deepEqual(
    shouldSliceGlUpload({ width: 1000, height: 1000, isForeground: false, generateMipmaps: false }),
    { slice: false, sliceBytes: PDF_GL_UPLOAD_SLICE_BYTES }
  );
  assert.deepEqual(
    shouldSliceGlUpload({ width: 2000, height: 2000, isForeground: false, generateMipmaps: false }),
    { slice: true, sliceBytes: PDF_GL_UPLOAD_SLICE_BYTES }
  );

  // Mipmapped or invalid textures never slice.
  assert.deepEqual(
    shouldSliceGlUpload({ width: 4000, height: 3000, isForeground: true, generateMipmaps: true }),
    { slice: false, sliceBytes: 0 }
  );
  assert.deepEqual(
    shouldSliceGlUpload({ width: 0, height: 3000, isForeground: true, generateMipmaps: false }),
    { slice: false, sliceBytes: 0 }
  );
});
