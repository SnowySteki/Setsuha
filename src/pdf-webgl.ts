// Viewport-locked WebGL2 GPU renderer for PDF pages, shadows, center gutter,
// page-turn Slide/Curl transitions, and deep-zoom viewport patches, plus pure layout helpers.

import { computeCurlCylinderState } from "./page-turn.ts";
import {
  buildMaskedSingleCurlSpec,
  composeGlUvHalf,
  computeBookCoverCurlFrame,
  computeGlShadowBorderStrips,
  computeMaskedSingleCurlFrame,
  computeTwoPageSpreadCurlFrame,
  createPaperCurlGlPipeline,
  destroyPaperCurlGlPipeline,
  drawPaperCurlPass,
  isWideSingleSpreadComparedTo,
  type BookCoverCurlFrameGeometry,
  type BookCoverCurlSpec,
  type BookCoverSlotBox,
  type GlUvRect,
  type MaskedSingleCurlFrameGeometry,
  type PaperCurlGlPipeline,
} from "./paper-curl-gl.ts";

export { computeGlShadowBorderStrips };

export const PDF_GL_CORNER_RADIUS_PX = 4;
export const PDF_GL_SHADOW_OFFSET_Y_PX = 4;
export const PDF_GL_SHADOW_BLUR_PX = 20;
export const PDF_GL_SHADOW_ALPHA = 0.18;
export const PDF_GL_GUTTER_HALF_WIDTH_PX = 8;
export const PDF_GL_MAX_MIPMAP_PIXELS = 0;
export const PDF_GL_UPLOAD_SLICE_BYTES = 8 * 1024 * 1024;
export const PDF_GL_FG_UPLOAD_SLICE_BYTES = 16 * 1024 * 1024;
export const PDF_GL_FG_SLICE_THRESHOLD_BYTES = 24 * 1024 * 1024;

export interface GlRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface PdfGlClipRect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export interface PdfGlPatchDraw {
  texture: WebGLTexture;
  normRect: PdfGlClipRect;
}

export interface PdfGlHighlightRect {
  x: number;
  y: number;
  width: number;
  height: number;
  active: boolean;
}

export interface PdfGlSlotDraw {
  slotIndex: 0 | 1;
  x: number;
  y: number;
  width: number;
  height: number;
  radii: [number, number, number, number];
  baseTexture: WebGLTexture | null;
  uvRect?: GlUvRect;
  clipBox?: BookCoverSlotBox;
  patch: PdfGlPatchDraw | null;
  highlights?: PdfGlHighlightRect[];
}

export interface PdfGlRowDraw {
  isSpread: boolean;
  isUniformSpread: boolean;
  hasGutter: boolean;
  gutterHalfWidthCss: number;
  gutterOpacity?: number;
  gutterYRange?: [number, number] | null;
  slots: PdfGlSlotDraw[];
}

export interface PdfGlTurnTransition {
  mode: "slide" | "curl";
  visualDirection: 1 | -1;
  turnDirection: 1 | -1;
  easedProgress: number;
  pointerYFraction?: number;
  tiltTan?: number;
  coneStrength?: number;
  fromRow: PdfGlRowDraw;
  toRow?: PdfGlRowDraw;
  isTwoPageCurl: boolean;
  bookCoverCurl?: BookCoverCurlSpec;
  paperBackColor?: [number, number, number];
}

export interface PdfGlFrame {
  cssWidth: number;
  cssHeight: number;
  clientWidth: number;
  clientHeight: number;
  dpr: number;
  isSpread: boolean;
  isUniformSpread: boolean;
  hasGutter: boolean;
  gutterHalfWidthCss: number;
  slots: PdfGlSlotDraw[];
  rows?: PdfGlRowDraw[];
  placeholderColor?: [number, number, number, number];
  transition?: PdfGlTurnTransition | null;
}

export interface PdfWebGlCallbacks {
  onContextLost?: () => void;
  onContextRestored?: (restored: boolean) => void;
}

export interface PdfWebGlRenderer {
  isContextLost: () => boolean;
  getMaxTextureSize: () => number;
  resize: (cssWidth: number, cssHeight: number, dpr: number) => boolean;
  uploadRgbaTexture: (
    rgba: Uint8Array,
    width: number,
    height: number,
    generateMipmaps: boolean
  ) => WebGLTexture | null;
  beginSlicedRgbaTexture: (width: number, height: number) => WebGLTexture | null;
  uploadRgbaTextureRows: (
    texture: WebGLTexture,
    rgba: Uint8Array,
    width: number,
    startRow: number,
    rowCount: number
  ) => boolean;
  deleteTexture: (texture: WebGLTexture | null) => void;
  getPaperPlaceholderTexture: () => WebGLTexture | null;
  render: (frame: PdfGlFrame) => void;
  clear: () => void;
  dispose: () => void;
}

export interface ComputeGlStageOriginParams {
  clientWidth: number;
  clientHeight: number;
  scrollLeft: number;
  scrollTop: number;
  stageWidth: number;
  stageHeight: number;
  viewportPadding: number;
  fitsEntirely: boolean;
  hasHScroll: boolean;
  hasVScroll: boolean;
}

export interface ComputeGlSlotRectsParams {
  stageX: number;
  stageY: number;
  stageWidth: number;
  stageHeight: number;
  baseStageWidth: number;
  baseStageHeight: number;
  slots: ReadonlyArray<{
    slotIndex: 0 | 1;
    offsetX: number;
    offsetY: number;
    cssWidth: number;
    cssHeight: number;
  }>;
}

export interface GlSlotScreenRect {
  slotIndex: 0 | 1;
  x: number;
  y: number;
  width: number;
  height: number;
}

function clampValue(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

/**
 * Computes approximate GPU memory footprint in bytes for an RGBA8 texture,
 * adding the +33% mipmap pyramid overhead when mipmaps are generated.
 */
export function computeGlTextureByteSize(
  width: number,
  height: number,
  hasMipmaps: boolean
): number {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return 0;
  }
  const baseBytes = width * height * 4;
  return hasMipmaps ? Math.round((baseBytes * 4) / 3) : baseBytes;
}

/**
 * Picks how many RGBA texture rows fit inside `targetSliceBytes` so large background
 * GPU uploads can stream progressively over idle frames without stalling animations.
 */
export function computeGlUploadRowStep(
  width: number,
  height: number,
  targetSliceBytes = PDF_GL_UPLOAD_SLICE_BYTES
): number {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return 0;
  }
  const safeW = Math.floor(width);
  const safeH = Math.floor(height);
  if (safeW <= 0 || safeH <= 0) return 0;
  const rowBytes = safeW * 4;
  const safeBudget = Number.isFinite(targetSliceBytes) && targetSliceBytes > 0
    ? targetSliceBytes
    : PDF_GL_UPLOAD_SLICE_BYTES;
  if (rowBytes * safeH <= safeBudget) {
    return safeH;
  }
  return Math.min(safeH, Math.max(64, Math.floor(safeBudget / rowBytes)));
}

/**
 * Decides whether a foreground or background RGBA upload should stream in row slices across rAF
 * ticks instead of uploading in a single blocking `gl.texImage2D` call.
 */
export function shouldSliceGlUpload(params: {
  width: number;
  height: number;
  isForeground: boolean;
  generateMipmaps: boolean;
}): { slice: boolean; sliceBytes: number } {
  if (
    params.generateMipmaps ||
    !Number.isFinite(params.width) ||
    !Number.isFinite(params.height) ||
    params.width <= 0 ||
    params.height <= 0
  ) {
    return { slice: false, sliceBytes: 0 };
  }
  const byteSize = Math.floor(params.width) * Math.floor(params.height) * 4;
  if (!params.isForeground) {
    return {
      slice: byteSize > PDF_GL_UPLOAD_SLICE_BYTES,
      sliceBytes: PDF_GL_UPLOAD_SLICE_BYTES,
    };
  }
  return {
    slice: byteSize > PDF_GL_FG_SLICE_THRESHOLD_BYTES,
    sliceBytes: PDF_GL_FG_UPLOAD_SLICE_BYTES,
  };
}

/**
 * Matches `.pdf-canvas-wrap` CSS `margin: auto` + conditional `padding: 8px`
 * so WebGL stage coordinates align pixel-for-pixel with DOM text and link layers.
 */
export function computeGlStageOrigin(
  params: ComputeGlStageOriginParams
): { x: number; y: number } {
  const pad = params.viewportPadding / 2;
  const x =
    params.fitsEntirely ||
    !params.hasHScroll ||
    params.stageWidth + params.viewportPadding <= params.clientWidth
      ? (params.clientWidth - params.stageWidth) / 2
      : pad - params.scrollLeft;
  const y =
    params.fitsEntirely ||
    !params.hasVScroll ||
    params.stageHeight + params.viewportPadding <= params.clientHeight
      ? (params.clientHeight - params.stageHeight) / 2
      : pad - params.scrollTop;
  return { x, y };
}

/**
 * Projects settled or mid-glide stage slot boxes into CSS viewport coordinates
 * while scaling spread slot offsets proportionally so paired pages never separate.
 */
export function computeGlSlotRects(params: ComputeGlSlotRectsParams): GlSlotScreenRect[] {
  const sx = params.baseStageWidth > 0 ? params.stageWidth / params.baseStageWidth : 1;
  const sy = params.baseStageHeight > 0 ? params.stageHeight / params.baseStageHeight : 1;
  return params.slots.map((slot) => ({
    slotIndex: slot.slotIndex,
    x: params.stageX + slot.offsetX * sx,
    y: params.stageY + slot.offsetY * sy,
    width: slot.cssWidth * sx,
    height: slot.cssHeight * sy,
  }));
}

/**
 * Returns `[topLeft, topRight, bottomRight, bottomLeft]` corner radii so solo pages
 * round all 4 corners while two-page spreads stay square along the center seam.
 */
export function computeGlCornerRadii(
  isSpread: boolean,
  slotIndex: 0 | 1,
  radiusPx = PDF_GL_CORNER_RADIUS_PX
): [number, number, number, number] {
  if (!isSpread) {
    return [radiusPx, radiusPx, radiusPx, radiusPx];
  }
  return slotIndex === 0 ? [radiusPx, 0, 0, radiusPx] : [0, radiusPx, radiusPx, 0];
}

/**
 * Skips GPU mipmap chains so Windows ANGLE D3D11 avoids texture reallocation and
 * multi-pass `GenerateMips` stalls, fitting ~33% more Fit pages in cache.
 */
export function shouldGenerateGlMipmaps(
  width: number,
  height: number,
  isPatch: boolean
): boolean {
  if (
    PDF_GL_MAX_MIPMAP_PIXELS <= 0 ||
    isPatch ||
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width <= 0 ||
    height <= 0
  ) {
    return false;
  }
  return width * height <= PDF_GL_MAX_MIPMAP_PIXELS;
}

/** Returns true if any non-zero rounded corner of the page intersects `[0, clipW] x [0, clipH]`. */
export function areGlCornersVisible(
  x: number,
  y: number,
  w: number,
  h: number,
  radii: readonly [number, number, number, number],
  clipW: number,
  clipH: number
): boolean {
  if (w <= 0 || h <= 0 || clipW <= 0 || clipH <= 0) {
    return false;
  }
  const maxR = Math.min(w * 0.5, h * 0.5);
  const r0 = Math.min(Math.max(0, radii[0]), maxR);
  const r1 = Math.min(Math.max(0, radii[1]), maxR);
  const r2 = Math.min(Math.max(0, radii[2]), maxR);
  const r3 = Math.min(Math.max(0, radii[3]), maxR);

  const intersects = (rx: number, ry: number, rw: number, rh: number): boolean =>
    rw > 0 && rh > 0 && rx < clipW && ry < clipH && rx + rw > 0 && ry + rh > 0;

  return (
    intersects(x, y, r0, r0) ||
    intersects(x + w - r1, y, r1, r1) ||
    intersects(x + w - r2, y + h - r2, r2, r2) ||
    intersects(x, y + h - r3, r3, r3)
  );
}

/** Clips a screen-space quad to `[0, clipW] x [0, clipH]` and adjusts normalized UVs to match. */
export function computeClampedQuadAndUv(
  sx: number,
  sy: number,
  sw: number,
  sh: number,
  clipW: number,
  clipH: number
): { quad: GlRect; uv: GlRect } | null {
  if (sw <= 0 || sh <= 0 || clipW <= 0 || clipH <= 0) {
    return null;
  }
  const dx0 = Math.max(0, sx);
  const dy0 = Math.max(0, sy);
  const dx1 = Math.min(clipW, sx + sw);
  const dy1 = Math.min(clipH, sy + sh);
  if (dx1 <= dx0 || dy1 <= dy0) {
    return null;
  }
  return {
    quad: { x: dx0, y: dy0, w: dx1 - dx0, h: dy1 - dy0 },
    uv: {
      x: (dx0 - sx) / sw,
      y: (dy0 - sy) / sh,
      w: (dx1 - dx0) / sw,
      h: (dy1 - dy0) / sh,
    },
  };
}

function mapNormalizedUvIntoSubRect(uv: GlRect, sub?: GlUvRect): GlRect {
  if (!sub || (sub.x === 0 && sub.y === 0 && sub.w === 1 && sub.h === 1)) {
    return uv;
  }
  return {
    x: sub.x + uv.x * sub.w,
    y: sub.y + uv.y * sub.h,
    w: uv.w * sub.w,
    h: uv.h * sub.h,
  };
}

function computeClippedQuadAndUv(
  sx: number,
  sy: number,
  sw: number,
  sh: number,
  clipX0: number,
  clipY0: number,
  clipX1: number,
  clipY1: number
): { quad: GlRect; uv: GlRect } | null {
  if (sw <= 0 || sh <= 0 || clipX1 <= clipX0 || clipY1 <= clipY0) {
    return null;
  }
  const dx0 = Math.max(clipX0, sx);
  const dy0 = Math.max(clipY0, sy);
  const dx1 = Math.min(clipX1, sx + sw);
  const dy1 = Math.min(clipY1, sy + sh);
  if (dx1 <= dx0 || dy1 <= dy0) {
    return null;
  }
  return {
    quad: { x: dx0, y: dy0, w: dx1 - dx0, h: dy1 - dy0 },
    uv: {
      x: (dx0 - sx) / sw,
      y: (dy0 - sy) / sh,
      w: (dx1 - dx0) / sw,
      h: (dy1 - dy0) / sh,
    },
  };
}

function splitPdfSlotForWideSpread(slot: PdfGlSlotDraw): [PdfGlSlotDraw, PdfGlSlotDraw] {
  const halfW = Math.max(1, slot.width * 0.5);
  return [
    {
      ...slot,
      slotIndex: 0,
      width: halfW,
      radii: [slot.radii[0], 0, 0, slot.radii[3]],
      uvRect: composeGlUvHalf(slot.uvRect, "left"),
      patch: null,
    },
    {
      ...slot,
      slotIndex: 1,
      x: slot.x + halfW,
      width: Math.max(1, slot.width - halfW),
      radii: [0, slot.radii[1], slot.radii[2], 0],
      uvRect: composeGlUvHalf(slot.uvRect, "right"),
      patch: null,
    },
  ];
}

function toPdfSlotBox(slot: PdfGlSlotDraw): BookCoverSlotBox {
  return {
    x: slot.x,
    y: slot.y,
    width: slot.width,
    height: slot.height,
    radii: slot.radii,
  };
}

/** Normalizes single-row (Paged) and multi-row (Continuous) frames into a uniform row list. */
export function normalizeGlFrameRows(frame: PdfGlFrame): PdfGlRowDraw[] {
  if (frame.rows && frame.rows.length > 0) {
    return frame.rows;
  }
  if (frame.slots.length === 0) {
    return [];
  }
  return [
    {
      isSpread: frame.isSpread,
      isUniformSpread: frame.isUniformSpread,
      hasGutter: frame.hasGutter,
      gutterHalfWidthCss: frame.gutterHalfWidthCss,
      slots: frame.slots,
    },
  ];
}

function shiftGlRowHorizontal(row: PdfGlRowDraw, deltaX: number): PdfGlRowDraw {
  if (Math.abs(deltaX) < 0.001) return row;
  return {
    ...row,
    slots: row.slots.map((slot) => ({
      ...slot,
      x: slot.x + deltaX,
    })),
  };
}

/** Computes shifted `[outgoingRow, incomingRow]` pairs for a WebGL2 Slide page-turn frame. */
export function buildPdfGlSlideRows(
  fromRow: PdfGlRowDraw,
  toRow: PdfGlRowDraw,
  clientWidth: number,
  visualDirection: 1 | -1,
  easedProgress: number
): PdfGlRowDraw[] {
  const t = Math.max(0, Math.min(1, easedProgress));
  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  for (const row of [fromRow, toRow]) {
    for (const slot of row.slots) {
      minX = Math.min(minX, slot.x);
      maxX = Math.max(maxX, slot.x + slot.width);
    }
  }
  const spanW = Number.isFinite(minX) && Number.isFinite(maxX) ? maxX - minX : clientWidth;
  const travelCss = Math.max(clientWidth, spanW) + 24;
  const outOffset = -visualDirection * travelCss * t;
  const inOffset = visualDirection * travelCss * (1 - t);
  return [shiftGlRowHorizontal(fromRow, outOffset), shiftGlRowHorizontal(toRow, inOffset)];
}

const QUAD_VERTEX_SHADER = `#version 300 es
precision highp float;

layout(location = 0) in vec2 aPos;

uniform vec2 uCanvasSize;
uniform vec4 uQuadRect;
uniform vec4 uUvRect;

out vec2 vDevPos;
out vec2 vUv;

void main() {
  vec2 devPos = uQuadRect.xy + aPos * uQuadRect.zw;
  vec2 ndc = vec2(
    (devPos.x / uCanvasSize.x) * 2.0 - 1.0,
    1.0 - (devPos.y / uCanvasSize.y) * 2.0
  );
  gl_Position = vec4(ndc, 0.0, 1.0);
  vDevPos = devPos;
  vUv = uUvRect.xy + aPos * uUvRect.zw;
}
`;

const OPAQUE_PAGE_FRAGMENT_SHADER = `#version 300 es
precision highp float;

in vec2 vUv;

uniform sampler2D uTex;

out vec4 fragColor;

void main() {
  fragColor = vec4(texture(uTex, vUv).rgb, 1.0);
}
`;

const PAGE_FRAGMENT_SHADER = `#version 300 es
precision highp float;

in vec2 vDevPos;
in vec2 vUv;

uniform sampler2D uTex;
uniform vec4 uClipRect;
uniform vec4 uRadii;

out vec4 fragColor;

float selectCornerRadius(vec2 p, vec4 radii) {
  vec2 topBottom = (p.x >= 0.0) ? radii.yz : radii.xw;
  return (p.y < 0.0) ? topBottom.x : topBottom.y;
}

float computeCornerCoverage(vec2 pos, vec4 rect, vec4 radii) {
  vec2 halfSize = max(vec2(0.0), 0.5 * rect.zw);
  vec2 center = rect.xy + halfSize;
  vec2 p = pos - center;
  float rawRadius = selectCornerRadius(p, radii);
  // Keep flat spread seam corners unfeathered so touching pages never show a hairline gap.
  if (rawRadius <= 0.0) {
    return 1.0;
  }
  float r = min(rawRadius, min(halfSize.x, halfSize.y));
  vec2 q = abs(p) - halfSize + r;
  float d = min(max(q.x, q.y), 0.0) + length(max(q, 0.0)) - r;
  return 1.0 - smoothstep(-0.5, 0.5, d);
}

void main() {
  float coverage = computeCornerCoverage(vDevPos, uClipRect, uRadii);
  if (coverage <= 0.0) {
    discard;
  }
  vec4 texel = texture(uTex, vUv);
  fragColor = vec4(texel.rgb * texel.a, texel.a) * coverage;
}
`;

const SHADOW_FRAGMENT_SHADER = `#version 300 es
precision highp float;

in vec2 vDevPos;
in vec2 vUv;

uniform vec4 uBoxRect;
uniform vec4 uRadii;
uniform float uSigma;
uniform float uMaxAlpha;

out vec4 fragColor;

float selectCornerRadius(vec2 p, vec4 radii) {
  vec2 topBottom = (p.x >= 0.0) ? radii.yz : radii.xw;
  return (p.y < 0.0) ? topBottom.x : topBottom.y;
}

float sdRoundedBox(vec2 pos, vec4 rect, vec4 radii, float extraCornerRadius) {
  vec2 halfSize = max(vec2(0.0), 0.5 * rect.zw);
  vec2 center = rect.xy + halfSize;
  vec2 p = pos - center;
  float baseRadius = selectCornerRadius(p, radii);
  float r = min(baseRadius + extraCornerRadius, min(halfSize.x, halfSize.y));
  vec2 q = abs(p) - halfSize + r;
  return min(max(q.x, q.y), 0.0) + length(max(q, 0.0)) - r;
}

// Separable erf-based soft shadow integral matches CSS Gaussian box-shadow falloff cleanly.
float gaussianShadowCoverage(float d, float sigma) {
  float x = -d / max(0.001, sigma * 1.41421356);
  float s = sign(x);
  float ax = abs(x);
  float t = 1.0 / (1.0 + 0.3275911 * ax);
  float y = 1.0 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * exp(-ax * ax);
  return clamp(0.5 + 0.5 * s * y, 0.0, 1.0);
}

void main() {
  float sigma = max(0.5, uSigma);
  float d = sdRoundedBox(vDevPos, uBoxRect, uRadii, 0.45 * sigma);
  float outerFade = 1.0 - smoothstep(2.4 * sigma, 3.0 * sigma, d);
  if (outerFade <= 0.0) {
    discard;
  }
  float alpha = uMaxAlpha * gaussianShadowCoverage(d, sigma) * outerFade;
  fragColor = vec4(0.0, 0.0, 0.0, alpha);
}
`;

const GUTTER_FRAGMENT_SHADER = `#version 300 es
precision highp float;

in vec2 vDevPos;
in vec2 vUv;

// +1.0 for left page (gradient increases left->right toward center seam),
// -1.0 for right page (gradient increases right->left toward center seam); magnitude scales opacity.
uniform float uSeamSide;

out vec4 fragColor;

void main() {
  float t = (uSeamSide >= 0.0) ? vUv.x : (1.0 - vUv.x);
  float opacity = clamp(abs(uSeamSide), 0.0, 1.0);
  t = clamp(t, 0.0, 1.0);
  float a = 0.0;
  if (t <= 0.45) {
    a = mix(0.0, 0.015, t / 0.45);
  } else if (t <= 0.82) {
    a = mix(0.015, 0.05, (t - 0.45) / 0.37);
  } else {
    a = mix(0.05, 0.10, (t - 0.82) / 0.18);
  }
  fragColor = vec4(0.0, 0.0, 0.0, a * opacity);
}
`;

const HIGHLIGHT_FRAGMENT_SHADER = `#version 300 es
precision highp float;

in vec2 vDevPos;

uniform vec4 uColor;
uniform vec4 uClipRect;
uniform vec4 uRadii;

out vec4 fragColor;

float selectCornerRadius(vec2 p, vec4 radii) {
  vec2 topBottom = (p.x >= 0.0) ? radii.yz : radii.xw;
  return (p.y < 0.0) ? topBottom.x : topBottom.y;
}

float computeCornerCoverage(vec2 pos, vec4 rect, vec4 radii) {
  vec2 halfSize = max(vec2(0.0), 0.5 * rect.zw);
  vec2 center = rect.xy + halfSize;
  vec2 p = pos - center;
  float rawRadius = selectCornerRadius(p, radii);
  if (rawRadius <= 0.0) {
    return 1.0;
  }
  float r = min(rawRadius, min(halfSize.x, halfSize.y));
  vec2 q = abs(p) - halfSize + r;
  float d = min(max(q.x, q.y), 0.0) + length(max(q, 0.0)) - r;
  return 1.0 - smoothstep(-0.5, 0.5, d);
}

void main() {
  float coverage = computeCornerCoverage(vDevPos, uClipRect, uRadii);
  if (coverage <= 0.0) {
    discard;
  }
  fragColor = uColor * coverage;
}
`;

interface CompiledGlPipeline {
  vao: WebGLVertexArrayObject;
  vbo: WebGLBuffer;
  pageProgram: WebGLProgram;
  pageCanvasSizeLoc: WebGLUniformLocation | null;
  pageQuadRectLoc: WebGLUniformLocation | null;
  pageUvRectLoc: WebGLUniformLocation | null;
  pageClipRectLoc: WebGLUniformLocation | null;
  pageRadiiLoc: WebGLUniformLocation | null;
  pageTexLoc: WebGLUniformLocation | null;
  opaquePageProgram: WebGLProgram;
  opaqueCanvasSizeLoc: WebGLUniformLocation | null;
  opaqueQuadRectLoc: WebGLUniformLocation | null;
  opaqueUvRectLoc: WebGLUniformLocation | null;
  opaqueTexLoc: WebGLUniformLocation | null;
  shadowProgram: WebGLProgram;
  shadowCanvasSizeLoc: WebGLUniformLocation | null;
  shadowQuadRectLoc: WebGLUniformLocation | null;
  shadowUvRectLoc: WebGLUniformLocation | null;
  shadowBoxRectLoc: WebGLUniformLocation | null;
  shadowRadiiLoc: WebGLUniformLocation | null;
  shadowSigmaLoc: WebGLUniformLocation | null;
  shadowMaxAlphaLoc: WebGLUniformLocation | null;
  gutterProgram: WebGLProgram;
  gutterCanvasSizeLoc: WebGLUniformLocation | null;
  gutterQuadRectLoc: WebGLUniformLocation | null;
  gutterUvRectLoc: WebGLUniformLocation | null;
  gutterSeamSideLoc: WebGLUniformLocation | null;
  highlightProgram: WebGLProgram;
  highlightCanvasSizeLoc: WebGLUniformLocation | null;
  highlightQuadRectLoc: WebGLUniformLocation | null;
  highlightUvRectLoc: WebGLUniformLocation | null;
  highlightColorLoc: WebGLUniformLocation | null;
  highlightClipRectLoc: WebGLUniformLocation | null;
  highlightRadiiLoc: WebGLUniformLocation | null;
  paperCurl: PaperCurlGlPipeline;
  maxTextureSize: number;
  anisoExt: EXT_texture_filter_anisotropic | null;
  maxAnisotropy: number;
}

function compileShader(
  gl: WebGL2RenderingContext,
  type: number,
  source: string
): WebGLShader | null {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    console.warn("PDF WebGL2 shader compile failed:", gl.getShaderInfoLog(shader));
    gl.deleteShader(shader);
    return null;
  }
  return shader;
}

function linkProgram(
  gl: WebGL2RenderingContext,
  vsSource: string,
  fsSource: string
): WebGLProgram | null {
  const vs = compileShader(gl, gl.VERTEX_SHADER, vsSource);
  if (!vs) return null;
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fsSource);
  if (!fs) {
    gl.deleteShader(vs);
    return null;
  }

  const program = gl.createProgram();
  if (!program) {
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    return null;
  }
  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  gl.linkProgram(program);
  gl.deleteShader(vs);
  gl.deleteShader(fs);

  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    console.warn("PDF WebGL2 program link failed:", gl.getProgramInfoLog(program));
    gl.deleteProgram(program);
    return null;
  }
  return program;
}

function createGlPipeline(gl: WebGL2RenderingContext): CompiledGlPipeline | null {
  const pageProgram = linkProgram(gl, QUAD_VERTEX_SHADER, PAGE_FRAGMENT_SHADER);
  const opaquePageProgram = linkProgram(gl, QUAD_VERTEX_SHADER, OPAQUE_PAGE_FRAGMENT_SHADER);
  const shadowProgram = linkProgram(gl, QUAD_VERTEX_SHADER, SHADOW_FRAGMENT_SHADER);
  const gutterProgram = linkProgram(gl, QUAD_VERTEX_SHADER, GUTTER_FRAGMENT_SHADER);
  const highlightProgram = linkProgram(gl, QUAD_VERTEX_SHADER, HIGHLIGHT_FRAGMENT_SHADER);
  const paperCurl = createPaperCurlGlPipeline(gl);
  const vao = gl.createVertexArray();
  const vbo = gl.createBuffer();

  if (
    !pageProgram ||
    !opaquePageProgram ||
    !shadowProgram ||
    !gutterProgram ||
    !highlightProgram ||
    !paperCurl ||
    !vao ||
    !vbo
  ) {
    if (pageProgram) gl.deleteProgram(pageProgram);
    if (opaquePageProgram) gl.deleteProgram(opaquePageProgram);
    if (shadowProgram) gl.deleteProgram(shadowProgram);
    if (gutterProgram) gl.deleteProgram(gutterProgram);
    if (highlightProgram) gl.deleteProgram(highlightProgram);
    destroyPaperCurlGlPipeline(gl, paperCurl);
    if (vao) gl.deleteVertexArray(vao);
    if (vbo) gl.deleteBuffer(vbo);
    return null;
  }

  gl.bindVertexArray(vao);
  gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
  gl.bufferData(
    gl.ARRAY_BUFFER,
    new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]),
    gl.STATIC_DRAW
  );
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  gl.bindVertexArray(null);
  gl.bindBuffer(gl.ARRAY_BUFFER, null);

  const anisoExt = gl.getExtension("EXT_texture_filter_anisotropic");
  const maxAnisotropy = anisoExt
    ? Math.min(4, Number(gl.getParameter(anisoExt.MAX_TEXTURE_MAX_ANISOTROPY_EXT)) || 1)
    : 1;
  const maxTextureSize = Math.max(2048, Number(gl.getParameter(gl.MAX_TEXTURE_SIZE)) || 4096);

  return {
    vao,
    vbo,
    pageProgram,
    pageCanvasSizeLoc: gl.getUniformLocation(pageProgram, "uCanvasSize"),
    pageQuadRectLoc: gl.getUniformLocation(pageProgram, "uQuadRect"),
    pageUvRectLoc: gl.getUniformLocation(pageProgram, "uUvRect"),
    pageClipRectLoc: gl.getUniformLocation(pageProgram, "uClipRect"),
    pageRadiiLoc: gl.getUniformLocation(pageProgram, "uRadii"),
    pageTexLoc: gl.getUniformLocation(pageProgram, "uTex"),
    opaquePageProgram,
    opaqueCanvasSizeLoc: gl.getUniformLocation(opaquePageProgram, "uCanvasSize"),
    opaqueQuadRectLoc: gl.getUniformLocation(opaquePageProgram, "uQuadRect"),
    opaqueUvRectLoc: gl.getUniformLocation(opaquePageProgram, "uUvRect"),
    opaqueTexLoc: gl.getUniformLocation(opaquePageProgram, "uTex"),
    shadowProgram,
    shadowCanvasSizeLoc: gl.getUniformLocation(shadowProgram, "uCanvasSize"),
    shadowQuadRectLoc: gl.getUniformLocation(shadowProgram, "uQuadRect"),
    shadowUvRectLoc: gl.getUniformLocation(shadowProgram, "uUvRect"),
    shadowBoxRectLoc: gl.getUniformLocation(shadowProgram, "uBoxRect"),
    shadowRadiiLoc: gl.getUniformLocation(shadowProgram, "uRadii"),
    shadowSigmaLoc: gl.getUniformLocation(shadowProgram, "uSigma"),
    shadowMaxAlphaLoc: gl.getUniformLocation(shadowProgram, "uMaxAlpha"),
    gutterProgram,
    gutterCanvasSizeLoc: gl.getUniformLocation(gutterProgram, "uCanvasSize"),
    gutterQuadRectLoc: gl.getUniformLocation(gutterProgram, "uQuadRect"),
    gutterUvRectLoc: gl.getUniformLocation(gutterProgram, "uUvRect"),
    gutterSeamSideLoc: gl.getUniformLocation(gutterProgram, "uSeamSide"),
    highlightProgram,
    highlightCanvasSizeLoc: gl.getUniformLocation(highlightProgram, "uCanvasSize"),
    highlightQuadRectLoc: gl.getUniformLocation(highlightProgram, "uQuadRect"),
    highlightUvRectLoc: gl.getUniformLocation(highlightProgram, "uUvRect"),
    highlightColorLoc: gl.getUniformLocation(highlightProgram, "uColor"),
    highlightClipRectLoc: gl.getUniformLocation(highlightProgram, "uClipRect"),
    highlightRadiiLoc: gl.getUniformLocation(highlightProgram, "uRadii"),
    paperCurl,
    maxTextureSize,
    anisoExt,
    maxAnisotropy,
  };
}

function destroyGlPipeline(gl: WebGL2RenderingContext, pipeline: CompiledGlPipeline | null): void {
  if (!pipeline) return;
  gl.deleteVertexArray(pipeline.vao);
  gl.deleteBuffer(pipeline.vbo);
  gl.deleteProgram(pipeline.pageProgram);
  gl.deleteProgram(pipeline.opaquePageProgram);
  gl.deleteProgram(pipeline.shadowProgram);
  gl.deleteProgram(pipeline.gutterProgram);
  gl.deleteProgram(pipeline.highlightProgram);
  destroyPaperCurlGlPipeline(gl, pipeline.paperCurl);
}

/**
 * Creates a WebGL2 PDF renderer on a transparent viewport-locked `<canvas>` so
 * zooming and panning draw straight from GPU textures without DOM re-tiling.
 * Returns `null` cleanly if WebGL2 is unavailable so callers can fall back to 2D.
 */
export function createPdfWebGlRenderer(
  canvas: HTMLCanvasElement,
  callbacks?: PdfWebGlCallbacks
): PdfWebGlRenderer | null {
  const gl = canvas.getContext("webgl2", {
    alpha: true,
    premultipliedAlpha: true,
    antialias: false,
    depth: false,
    stencil: false,
    preserveDrawingBuffer: false,
    powerPreference: "high-performance",
  });
  if (!gl) {
    return null;
  }

  let pipeline = createGlPipeline(gl);
  if (!pipeline) {
    return null;
  }

  let contextLost = gl.isContextLost();
  let disposed = false;
  let paperPlaceholderTexture: WebGLTexture | null = null;

  const handleContextLost = (event: Event): void => {
    event.preventDefault();
    contextLost = true;
    pipeline = null;
    paperPlaceholderTexture = null;
    callbacks?.onContextLost?.();
  };

  const handleContextRestored = (): void => {
    if (disposed) return;
    contextLost = false;
    pipeline = createGlPipeline(gl);
    const ok = pipeline !== null;
    if (!ok) {
      contextLost = true;
    }
    callbacks?.onContextRestored?.(ok);
  };

  canvas.addEventListener("webglcontextlost", handleContextLost);
  canvas.addEventListener("webglcontextrestored", handleContextRestored);

  function isReady(): boolean {
    return !disposed && !contextLost && pipeline !== null && !gl!.isContextLost();
  }

  function resize(cssWidth: number, cssHeight: number, dpr: number): boolean {
    if (disposed) return false;
    const safeCssW = Math.max(1, cssWidth);
    const safeCssH = Math.max(1, cssHeight);
    const safeDpr = Number.isFinite(dpr) && dpr > 0 ? dpr : 1;
    const nextW = Math.max(1, Math.round(safeCssW * safeDpr));
    const nextH = Math.max(1, Math.round(safeCssH * safeDpr));
    if (canvas.width === nextW && canvas.height === nextH) {
      return false;
    }
    canvas.width = nextW;
    canvas.height = nextH;
    return true;
  }

  function uploadRgbaTexture(
    rgba: Uint8Array,
    width: number,
    height: number,
    generateMipmaps: boolean
  ): WebGLTexture | null {
    if (!isReady() || !pipeline) {
      return null;
    }
    if (
      width <= 0 ||
      height <= 0 ||
      width > pipeline.maxTextureSize ||
      height > pipeline.maxTextureSize ||
      rgba.byteLength < width * height * 4
    ) {
      return null;
    }

    const texture = gl!.createTexture();
    if (!texture) {
      return null;
    }

    const requiredBytes = width * height * 4;
    const pixelSlice =
      rgba.byteLength === requiredBytes ? rgba : rgba.subarray(0, requiredBytes);

    gl!.activeTexture(gl!.TEXTURE0);
    gl!.bindTexture(gl!.TEXTURE_2D, texture);
    gl!.pixelStorei(gl!.UNPACK_ALIGNMENT, 4);
    gl!.pixelStorei(gl!.UNPACK_PREMULTIPLY_ALPHA_WEBGL, 0);
    gl!.pixelStorei(gl!.UNPACK_FLIP_Y_WEBGL, 0);
    gl!.texParameteri(gl!.TEXTURE_2D, gl!.TEXTURE_WRAP_S, gl!.CLAMP_TO_EDGE);
    gl!.texParameteri(gl!.TEXTURE_2D, gl!.TEXTURE_WRAP_T, gl!.CLAMP_TO_EDGE);
    gl!.texImage2D(
      gl!.TEXTURE_2D,
      0,
      gl!.RGBA8,
      width,
      height,
      0,
      gl!.RGBA,
      gl!.UNSIGNED_BYTE,
      pixelSlice
    );

    if (generateMipmaps) {
      gl!.generateMipmap(gl!.TEXTURE_2D);
      gl!.texParameteri(gl!.TEXTURE_2D, gl!.TEXTURE_MIN_FILTER, gl!.LINEAR_MIPMAP_LINEAR);
      gl!.texParameteri(gl!.TEXTURE_2D, gl!.TEXTURE_MAG_FILTER, gl!.LINEAR);
      if (pipeline.anisoExt && pipeline.maxAnisotropy > 1) {
        gl!.texParameterf(
          gl!.TEXTURE_2D,
          pipeline.anisoExt.TEXTURE_MAX_ANISOTROPY_EXT,
          pipeline.maxAnisotropy
        );
      }
    } else {
      gl!.texParameteri(gl!.TEXTURE_2D, gl!.TEXTURE_MIN_FILTER, gl!.LINEAR);
      gl!.texParameteri(gl!.TEXTURE_2D, gl!.TEXTURE_MAG_FILTER, gl!.LINEAR);
    }

    gl!.bindTexture(gl!.TEXTURE_2D, null);
    return texture;
  }

  function beginSlicedRgbaTexture(width: number, height: number): WebGLTexture | null {
    if (!isReady() || !pipeline) {
      return null;
    }
    if (
      width <= 0 ||
      height <= 0 ||
      width > pipeline.maxTextureSize ||
      height > pipeline.maxTextureSize
    ) {
      return null;
    }

    const texture = gl!.createTexture();
    if (!texture) {
      return null;
    }

    gl!.activeTexture(gl!.TEXTURE0);
    gl!.bindTexture(gl!.TEXTURE_2D, texture);
    gl!.texParameteri(gl!.TEXTURE_2D, gl!.TEXTURE_WRAP_S, gl!.CLAMP_TO_EDGE);
    gl!.texParameteri(gl!.TEXTURE_2D, gl!.TEXTURE_WRAP_T, gl!.CLAMP_TO_EDGE);
    gl!.texParameteri(gl!.TEXTURE_2D, gl!.TEXTURE_MIN_FILTER, gl!.LINEAR);
    gl!.texParameteri(gl!.TEXTURE_2D, gl!.TEXTURE_MAG_FILTER, gl!.LINEAR);
    gl!.texStorage2D(gl!.TEXTURE_2D, 1, gl!.RGBA8, width, height);
    gl!.bindTexture(gl!.TEXTURE_2D, null);
    return texture;
  }

  function uploadRgbaTextureRows(
    texture: WebGLTexture,
    rgba: Uint8Array,
    width: number,
    startRow: number,
    rowCount: number
  ): boolean {
    if (!isReady() || !pipeline || width <= 0 || startRow < 0 || rowCount <= 0) {
      return false;
    }
    const rowBytes = width * 4;
    const byteOffset = startRow * rowBytes;
    const sliceBytes = rowCount * rowBytes;
    if (byteOffset + sliceBytes > rgba.byteLength) {
      return false;
    }

    const slice = rgba.subarray(byteOffset, byteOffset + sliceBytes);
    gl!.activeTexture(gl!.TEXTURE0);
    gl!.bindTexture(gl!.TEXTURE_2D, texture);
    gl!.pixelStorei(gl!.UNPACK_ALIGNMENT, 4);
    gl!.pixelStorei(gl!.UNPACK_PREMULTIPLY_ALPHA_WEBGL, 0);
    gl!.pixelStorei(gl!.UNPACK_FLIP_Y_WEBGL, 0);
    gl!.texSubImage2D(
      gl!.TEXTURE_2D,
      0,
      0,
      startRow,
      width,
      rowCount,
      gl!.RGBA,
      gl!.UNSIGNED_BYTE,
      slice
    );
    gl!.bindTexture(gl!.TEXTURE_2D, null);
    return true;
  }

  function deleteTexture(texture: WebGLTexture | null): void {
    if (!texture || disposed || contextLost || gl!.isContextLost()) {
      return;
    }
    gl!.deleteTexture(texture);
  }

  function getPaperPlaceholderTexture(): WebGLTexture | null {
    if (!isReady() || !pipeline) {
      return null;
    }
    if (paperPlaceholderTexture) {
      return paperPlaceholderTexture;
    }
    const texture = gl!.createTexture();
    if (!texture) {
      return null;
    }
    gl!.activeTexture(gl!.TEXTURE0);
    gl!.bindTexture(gl!.TEXTURE_2D, texture);
    gl!.pixelStorei(gl!.UNPACK_ALIGNMENT, 4);
    gl!.pixelStorei(gl!.UNPACK_PREMULTIPLY_ALPHA_WEBGL, 0);
    gl!.pixelStorei(gl!.UNPACK_FLIP_Y_WEBGL, 0);
    gl!.texParameteri(gl!.TEXTURE_2D, gl!.TEXTURE_WRAP_S, gl!.CLAMP_TO_EDGE);
    gl!.texParameteri(gl!.TEXTURE_2D, gl!.TEXTURE_WRAP_T, gl!.CLAMP_TO_EDGE);
    gl!.texParameteri(gl!.TEXTURE_2D, gl!.TEXTURE_MIN_FILTER, gl!.LINEAR);
    gl!.texParameteri(gl!.TEXTURE_2D, gl!.TEXTURE_MAG_FILTER, gl!.LINEAR);
    gl!.texImage2D(
      gl!.TEXTURE_2D,
      0,
      gl!.RGBA8,
      1,
      1,
      0,
      gl!.RGBA,
      gl!.UNSIGNED_BYTE,
      new Uint8Array([255, 255, 255, 255])
    );
    gl!.bindTexture(gl!.TEXTURE_2D, null);
    paperPlaceholderTexture = texture;
    return texture;
  }

  function clear(): void {
    if (!isReady()) return;
    gl!.disable(gl!.SCISSOR_TEST);
    gl!.viewport(0, 0, canvas.width, canvas.height);
    gl!.clearColor(0, 0, 0, 0);
    gl!.clear(gl!.COLOR_BUFFER_BIT);
  }

  function render(frame: PdfGlFrame): void {
    if (!isReady() || !pipeline) return;
    const pipe = pipeline;

    const safeCssW = Math.max(1, frame.cssWidth);
    const safeCssH = Math.max(1, frame.cssHeight);
    const safeDpr = Number.isFinite(frame.dpr) && frame.dpr > 0 ? frame.dpr : 1;
    resize(safeCssW, safeCssH, safeDpr);

    const devW = canvas.width;
    const devH = canvas.height;
    const scaleX = devW / safeCssW;
    const scaleY = devH / safeCssH;
    const radiusScale = Math.max(scaleX, scaleY);

    gl!.disable(gl!.SCISSOR_TEST);
    gl!.viewport(0, 0, devW, devH);

    const baseRows = normalizeGlFrameRows(frame);
    if (baseRows.length === 0) {
      gl!.clearColor(0, 0, 0, 0);
      gl!.clear(gl!.COLOR_BUFFER_BIT);
      return;
    }

    interface ActiveCurlDraw {
      isTwoPage: boolean;
      uncurlIncoming: boolean;
      visualDirection: 1 | -1;
      easedProgress: number;
      frontSlot: PdfGlSlotDraw;
      backSlot: PdfGlSlotDraw | null;
      paperBackColor: [number, number, number];
      coverGeom: BookCoverCurlFrameGeometry | null;
      maskedSingleGeom: MaskedSingleCurlFrameGeometry | null;
      shadowFrontBox: BookCoverSlotBox | null;
      shadowBackBox: BookCoverSlotBox | null;
      gutterHalfWidthCss: number;
      gutterOpacity: number;
      gutterYRange: [number, number] | null;
    }

    let rows = baseRows;
    let activeCurlDraw: ActiveCurlDraw | null = null;
    const transition = frame.transition ?? null;
    if (transition && baseRows.length === 1) {
      const toRow = transition.toRow ?? baseRows[0];
      const fromRow = transition.fromRow;
      if (transition.mode === "curl") {
        if (transition.bookCoverCurl) {
          const spec = transition.bookCoverCurl;
          const coverGeom = computeBookCoverCurlFrame(spec, transition.easedProgress);
          const turningRightToLeft = transition.visualDirection === 1;
          const isOpen = spec.mode === "open";
          let frontBase: PdfGlSlotDraw | undefined;
          let backBase: PdfGlSlotDraw | undefined;
          let underBase: PdfGlSlotDraw | undefined;
          let spreadHasGutter = false;
          let spreadGutterHalfW = 0;

          if (spec.virtualSplitSpread === "to" && toRow.slots.length === 1 && fromRow.slots.length === 1) {
            const [splitL, splitR] = splitPdfSlotForWideSpread(toRow.slots[0]);
            frontBase = fromRow.slots[0];
            backBase = turningRightToLeft ? splitL : splitR;
            underBase = turningRightToLeft ? splitR : splitL;
          } else if (spec.virtualSplitSpread === "from" && fromRow.slots.length === 1 && toRow.slots.length === 1) {
            const [splitL, splitR] = splitPdfSlotForWideSpread(fromRow.slots[0]);
            frontBase = turningRightToLeft ? splitR : splitL;
            backBase = toRow.slots[0];
            underBase = turningRightToLeft ? splitL : splitR;
          } else {
            frontBase = isOpen
              ? fromRow.slots[0]
              : turningRightToLeft
                ? fromRow.slots[1]
                : fromRow.slots[0];
            backBase = isOpen
              ? turningRightToLeft
                ? toRow.slots[0]
                : toRow.slots[1]
              : toRow.slots[0];
            underBase = isOpen
              ? turningRightToLeft
                ? toRow.slots[1]
                : toRow.slots[0]
              : turningRightToLeft
                ? fromRow.slots[0]
                : fromRow.slots[1];
            const spreadRefRow = isOpen ? toRow : fromRow;
            spreadHasGutter = spreadRefRow.hasGutter;
            spreadGutterHalfW = spreadRefRow.gutterHalfWidthCss;
          }

          if (frontBase?.baseTexture && backBase?.baseTexture && underBase) {
            const frontSlot: PdfGlSlotDraw = {
              ...frontBase,
              x: coverGeom.frontRect[0],
              y: coverGeom.frontRect[1],
              width: coverGeom.frontRect[2],
              height: coverGeom.frontRect[3],
              radii: [...coverGeom.frontRadii],
            };
            const backSlot: PdfGlSlotDraw = {
              ...backBase,
              x: coverGeom.backRect[0],
              y: coverGeom.backRect[1],
              width: coverGeom.backRect[2],
              height: coverGeom.backRect[3],
              radii: [...coverGeom.backRadii],
            };
            const underSlot: PdfGlSlotDraw = {
              ...underBase,
              x: coverGeom.underRect[0],
              y: coverGeom.underRect[1],
              width: coverGeom.underRect[2],
              height: coverGeom.underRect[3],
              radii: [...coverGeom.underRadii],
            };
            rows = [
              {
                isSpread: false,
                isUniformSpread: false,
                hasGutter: false,
                gutterHalfWidthCss: 0,
                slots: [underSlot],
              },
            ];
            activeCurlDraw = {
              isTwoPage: true,
              uncurlIncoming: false,
              visualDirection: transition.visualDirection,
              easedProgress: transition.easedProgress,
              frontSlot,
              backSlot,
              paperBackColor: transition.paperBackColor ?? [0.95, 0.94, 0.92],
              coverGeom,
              maskedSingleGeom: null,
              shadowFrontBox: null,
              shadowBackBox: null,
              gutterHalfWidthCss: spreadHasGutter ? spreadGutterHalfW : 0,
              gutterOpacity: coverGeom.gutterOpacity,
              gutterYRange: null,
            };
          } else {
            rows = buildPdfGlSlideRows(
              fromRow,
              toRow,
              frame.clientWidth,
              transition.visualDirection,
              transition.easedProgress
            );
          }
        } else {
          let effFromSlots = fromRow.slots;
          let effToSlots = toRow.slots;
          let effFromHasGutter = fromRow.hasGutter;
          let effFromGutterHalfW = fromRow.gutterHalfWidthCss;
          let effToHasGutter = toRow.hasGutter;
          let effToGutterHalfW = toRow.gutterHalfWidthCss;
          let effToUniform = toRow.isUniformSpread;

          if (
            transition.isTwoPageCurl &&
            fromRow.slots.length === 2 &&
            toRow.slots.length === 1 &&
            isWideSingleSpreadComparedTo(
              toRow.slots[0],
              Math.max(fromRow.slots[0].width, fromRow.slots[1].width)
            )
          ) {
            effToSlots = splitPdfSlotForWideSpread(toRow.slots[0]);
            effToHasGutter = false;
            effToGutterHalfW = 0;
            effToUniform = true;
          } else if (
            transition.isTwoPageCurl &&
            fromRow.slots.length === 1 &&
            toRow.slots.length === 2 &&
            isWideSingleSpreadComparedTo(
              fromRow.slots[0],
              Math.max(toRow.slots[0].width, toRow.slots[1].width)
            )
          ) {
            effFromSlots = splitPdfSlotForWideSpread(fromRow.slots[0]);
            effFromHasGutter = false;
            effFromGutterHalfW = 0;
          }

          if (
            transition.isTwoPageCurl &&
            effFromSlots.length === 2 &&
            effToSlots.length === 2
          ) {
            const curlFrame = computeTwoPageSpreadCurlFrame(
              {
                fromLeft: toPdfSlotBox(effFromSlots[0]),
                fromRight: toPdfSlotBox(effFromSlots[1]),
                toLeft: toPdfSlotBox(effToSlots[0]),
                toRight: toPdfSlotBox(effToSlots[1]),
                visualDirection: transition.visualDirection,
                fromHasGutter: effFromHasGutter,
                toHasGutter: effToHasGutter,
                fromGutterHalfWidthCss: effFromGutterHalfW,
                toGutterHalfWidthCss: effToGutterHalfW,
              },
              transition.easedProgress
            );
            const turningRightToLeft = transition.visualDirection === 1;
            const rawFront = turningRightToLeft ? effFromSlots[1] : effFromSlots[0];
            const rawBack = turningRightToLeft ? effToSlots[0] : effToSlots[1];
            const rawUnderLeft = turningRightToLeft ? effFromSlots[0] : effToSlots[0];
            const rawUnderRight = turningRightToLeft ? effToSlots[1] : effFromSlots[1];
            const frontSlot: PdfGlSlotDraw = {
              ...rawFront,
              x: curlFrame.frontBox.x,
              y: curlFrame.frontBox.y,
              width: curlFrame.frontBox.width,
              height: curlFrame.frontBox.height,
            };
            const backSlot: PdfGlSlotDraw = {
              ...rawBack,
              x: curlFrame.backBox.x,
              y: curlFrame.backBox.y,
              width: curlFrame.backBox.width,
              height: curlFrame.backBox.height,
            };
            const underLeft: PdfGlSlotDraw = {
              ...rawUnderLeft,
              x: curlFrame.underLeftBox.x,
              y: curlFrame.underLeftBox.y,
              width: curlFrame.underLeftBox.width,
              height: curlFrame.underLeftBox.height,
              clipBox: curlFrame.underLeftClipBox ?? undefined,
            };
            const underRight: PdfGlSlotDraw = {
              ...rawUnderRight,
              x: curlFrame.underRightBox.x,
              y: curlFrame.underRightBox.y,
              width: curlFrame.underRightBox.width,
              height: curlFrame.underRightBox.height,
              clipBox: curlFrame.underRightClipBox ?? undefined,
            };
            if (frontSlot.baseTexture && backSlot.baseTexture) {
              rows = [
                {
                  isSpread: true,
                  isUniformSpread: effToUniform && curlFrame.isUniformUnderSpread,
                  hasGutter: curlFrame.gutterOpacity > 0.002 && curlFrame.gutterHalfWidthCss > 0,
                  gutterHalfWidthCss: curlFrame.gutterHalfWidthCss,
                  gutterOpacity: curlFrame.gutterOpacity,
                  gutterYRange: curlFrame.gutterYRange,
                  slots: [underLeft, underRight],
                },
              ];
              activeCurlDraw = {
                isTwoPage: true,
                uncurlIncoming: false,
                visualDirection: transition.visualDirection,
                easedProgress: transition.easedProgress,
                frontSlot,
                backSlot,
                paperBackColor: transition.paperBackColor ?? [0.95, 0.94, 0.92],
                coverGeom: null,
                maskedSingleGeom: null,
                shadowFrontBox: curlFrame.shadowFrontBox,
                shadowBackBox: curlFrame.shadowBackBox,
                gutterHalfWidthCss: curlFrame.gutterHalfWidthCss,
                gutterOpacity: curlFrame.gutterOpacity,
                gutterYRange: curlFrame.gutterYRange,
              };
            } else {
              rows = buildPdfGlSlideRows(
                fromRow,
                toRow,
                frame.clientWidth,
                transition.visualDirection,
                transition.easedProgress
              );
            }
          } else {
            const uncurlIncoming = transition.turnDirection < 0;
            const peelRow = uncurlIncoming ? toRow : fromRow;
            const underRow = uncurlIncoming ? fromRow : toRow;
            if (peelRow.slots.length === 1 && peelRow.slots[0].baseTexture) {
              const maskedSpec =
                fromRow.slots.length === 1 && toRow.slots.length === 1
                  ? buildMaskedSingleCurlSpec(
                      toPdfSlotBox(fromRow.slots[0]),
                      toPdfSlotBox(toRow.slots[0]),
                      transition.visualDirection,
                      transition.turnDirection
                    )
                  : null;
              const maskedGeom = maskedSpec
                ? computeMaskedSingleCurlFrame(maskedSpec, transition.easedProgress)
                : null;
              const frontSlot: PdfGlSlotDraw = maskedGeom
                ? {
                    ...peelRow.slots[0],
                    x: maskedGeom.peelRect[0],
                    y: maskedGeom.peelRect[1],
                    width: maskedGeom.peelRect[2],
                    height: maskedGeom.peelRect[3],
                  }
                : peelRow.slots[0];
              rows =
                maskedGeom && underRow.slots.length === 1
                  ? [
                      {
                        ...underRow,
                        slots: [
                          {
                            ...underRow.slots[0],
                            clipBox: maskedGeom.underClipBox,
                          },
                        ],
                      },
                    ]
                  : [underRow];
              activeCurlDraw = {
                isTwoPage: false,
                uncurlIncoming,
                visualDirection: transition.visualDirection,
                easedProgress: transition.easedProgress,
                frontSlot,
                backSlot: null,
                paperBackColor: transition.paperBackColor ?? [0.95, 0.94, 0.92],
                coverGeom: null,
                maskedSingleGeom: maskedGeom,
                shadowFrontBox: maskedGeom ? maskedGeom.underClipBox : null,
                shadowBackBox: null,
                gutterHalfWidthCss: 0,
                gutterOpacity: 1,
                gutterYRange: null,
              };
            } else {
              rows = buildPdfGlSlideRows(
                fromRow,
                toRow,
                frame.clientWidth,
                transition.visualDirection,
                transition.easedProgress
              );
            }
          }
        }
      } else {
        rows = buildPdfGlSlideRows(
          fromRow,
          toRow,
          frame.clientWidth,
          transition.visualDirection,
          transition.easedProgress
        );
      }
    }

    // Scissor out classic scrollbar tracks if the host viewport is narrower than the shell.
    const clipDevW = clampValue(Math.round(frame.clientWidth * scaleX), 0, devW);
    const clipDevH = clampValue(Math.round(frame.clientHeight * scaleY), 0, devH);
    if (clipDevW <= 0 || clipDevH <= 0) {
      gl!.clearColor(0, 0, 0, 0);
      gl!.clear(gl!.COLOR_BUFFER_BIT);
      return;
    }

    const canSkipClear =
      !transition &&
      clipDevW === devW &&
      clipDevH === devH &&
      rows.some((row) =>
        row.slots.some((slot) => {
          if (!slot.baseTexture || slot.width <= 0 || slot.height <= 0) return false;
          const sx = slot.x * scaleX;
          const sy = slot.y * scaleY;
          const sw = slot.width * scaleX;
          const sh = slot.height * scaleY;
          if (sx > 0 || sy > 0 || sx + sw < devW || sy + sh < devH) {
            return false;
          }
          const devRadii: [number, number, number, number] = [
            slot.radii[0] * radiusScale,
            slot.radii[1] * radiusScale,
            slot.radii[2] * radiusScale,
            slot.radii[3] * radiusScale,
          ];
          return !areGlCornersVisible(sx, sy, sw, sh, devRadii, clipDevW, clipDevH);
        })
      );

    if (!canSkipClear) {
      gl!.clearColor(0, 0, 0, 0);
      gl!.clear(gl!.COLOR_BUFFER_BIT);
    }

    gl!.enable(gl!.SCISSOR_TEST);
    gl!.scissor(0, Math.max(0, devH - clipDevH), clipDevW, clipDevH);
    gl!.bindVertexArray(pipeline.vao);

    let blendEnabled: boolean | null = null;
    const setBlend = (enable: boolean): void => {
      if (blendEnabled === enable) return;
      blendEnabled = enable;
      if (enable) {
        gl!.enable(gl!.BLEND);
        gl!.blendFunc(gl!.ONE, gl!.ONE_MINUS_SRC_ALPHA);
      } else {
        gl!.disable(gl!.BLEND);
      }
    };

    const hasPlaceholder = Boolean(frame.placeholderColor && frame.placeholderColor[3] > 0);
    const isSlotDrawable = (slot: PdfGlSlotDraw): boolean =>
      (slot.baseTexture !== null || hasPlaceholder) && slot.width > 0 && slot.height > 0;

    // Pass 1: Soft page drop shadow border strips (skipping 100% hidden page interiors).
    const shadowSigma = (PDF_GL_SHADOW_BLUR_PX * 0.5) * radiusScale;
    const shadowOffsetY = PDF_GL_SHADOW_OFFSET_Y_PX * scaleY;
    const shadowMargin = Math.ceil(shadowSigma * 3.1);

    interface PendingShadowDraw {
      boxX: number;
      boxY: number;
      boxW: number;
      boxH: number;
      radii: [number, number, number, number];
      strips: GlRect[];
    }
    const shadowDraws: PendingShadowDraw[] = [];

    if (activeCurlDraw?.coverGeom || activeCurlDraw?.maskedSingleGeom) {
      const footprint = (activeCurlDraw.coverGeom ?? activeCurlDraw.maskedSingleGeom)!.deskFootprint;
      const bx = footprint.x * scaleX;
      const by = footprint.y * scaleY;
      const bw = footprint.width * scaleX;
      const bh = footprint.height * scaleY;
      const r0 = footprint.radii[0] * radiusScale;
      const r1 = footprint.radii[1] * radiusScale;
      const r2 = footprint.radii[2] * radiusScale;
      const r3 = footprint.radii[3] * radiusScale;
      const maxR = Math.max(r0, r1, r2, r3);
      const strips = computeGlShadowBorderStrips(
        bx,
        by,
        bw,
        bh,
        shadowMargin,
        shadowOffsetY,
        clipDevW,
        clipDevH,
        Math.ceil(maxR) + 1
      );
      if (strips.length > 0) {
        shadowDraws.push({
          boxX: bx,
          boxY: by,
          boxW: bw,
          boxH: bh,
          radii: [r0, r1, r2, r3],
          strips,
        });
      }
    } else {
      for (const row of rows) {
        if (
          row.isUniformSpread &&
          row.slots.length === 2 &&
          isSlotDrawable(row.slots[0]) &&
          isSlotDrawable(row.slots[1])
        ) {
          const left = row.slots[0].clipBox ?? row.slots[0];
          const right = row.slots[1].clipBox ?? row.slots[1];
          const minX = Math.min(left.x, right.x) * scaleX;
          const minY = Math.min(left.y, right.y) * scaleY;
          const maxX = Math.max(left.x + left.width, right.x + right.width) * scaleX;
          const maxY = Math.max(left.y + left.height, right.y + right.height) * scaleY;
          const boxW = maxX - minX;
          const boxH = maxY - minY;
          const cornerR = PDF_GL_CORNER_RADIUS_PX * radiusScale;
          const strips = computeGlShadowBorderStrips(
            minX,
            minY,
            boxW,
            boxH,
            shadowMargin,
            shadowOffsetY,
            clipDevW,
            clipDevH,
            Math.ceil(cornerR) + 1
          );
          if (strips.length > 0) {
            shadowDraws.push({
              boxX: minX,
              boxY: minY,
              boxW,
              boxH,
              radii: [cornerR, cornerR, cornerR, cornerR],
              strips,
            });
          }
        } else {
          for (const slot of row.slots) {
            if (!isSlotDrawable(slot)) continue;
            const sBox = slot.clipBox ?? slot;
            const bx = sBox.x * scaleX;
            const by = sBox.y * scaleY;
            const bw = sBox.width * scaleX;
            const bh = sBox.height * scaleY;
            const r0 = sBox.radii[0] * radiusScale;
            const r1 = sBox.radii[1] * radiusScale;
            const r2 = sBox.radii[2] * radiusScale;
            const r3 = sBox.radii[3] * radiusScale;
            const maxR = Math.max(r0, r1, r2, r3);
            const strips = computeGlShadowBorderStrips(
              bx,
              by,
              bw,
              bh,
              shadowMargin,
              shadowOffsetY,
              clipDevW,
              clipDevH,
              Math.ceil(maxR) + 1
            );
            if (strips.length > 0) {
              shadowDraws.push({
                boxX: bx,
                boxY: by,
                boxW: bw,
                boxH: bh,
                radii: [r0, r1, r2, r3],
                strips,
              });
            }
          }
        }
      }
    }

    if (shadowDraws.length > 0) {
      setBlend(true);
      gl!.useProgram(pipeline.shadowProgram);
      gl!.uniform2f(pipeline.shadowCanvasSizeLoc, devW, devH);
      gl!.uniform4f(pipeline.shadowUvRectLoc, 0, 0, 1, 1);
      gl!.uniform1f(pipeline.shadowSigmaLoc, shadowSigma);
      gl!.uniform1f(pipeline.shadowMaxAlphaLoc, PDF_GL_SHADOW_ALPHA);

      for (const draw of shadowDraws) {
        gl!.uniform4f(
          pipeline.shadowBoxRectLoc,
          draw.boxX,
          draw.boxY + shadowOffsetY,
          draw.boxW,
          draw.boxH
        );
        gl!.uniform4f(
          pipeline.shadowRadiiLoc,
          draw.radii[0],
          draw.radii[1],
          draw.radii[2],
          draw.radii[3]
        );
        for (const strip of draw.strips) {
          gl!.uniform4f(pipeline.shadowQuadRectLoc, strip.x, strip.y, strip.w, strip.h);
          gl!.drawArrays(gl!.TRIANGLE_STRIP, 0, 4);
        }
      }
    }

    // Pass 1.5: Rounded placeholder cards for visible cold pages still rendering in Continuous mode.
    if (hasPlaceholder && frame.placeholderColor) {
      let placeholderProgramActive = false;
      const [pr, pg, pb, pa] = frame.placeholderColor;
      for (const row of rows) {
        for (const slot of row.slots) {
          if (slot.baseTexture !== null || slot.width <= 0 || slot.height <= 0) continue;
          const sx = slot.x * scaleX;
          const sy = slot.y * scaleY;
          const sw = slot.width * scaleX;
          const sh = slot.height * scaleY;
          const clamped = computeClampedQuadAndUv(sx, sy, sw, sh, clipDevW, clipDevH);
          if (!clamped) continue;

          if (!placeholderProgramActive) {
            placeholderProgramActive = true;
            setBlend(true);
            gl!.useProgram(pipeline.highlightProgram);
            gl!.uniform2f(pipeline.highlightCanvasSizeLoc, devW, devH);
            gl!.uniform4f(pipeline.highlightColorLoc, pr * pa, pg * pa, pb * pa, pa);
          }

          gl!.uniform4f(pipeline.highlightClipRectLoc, sx, sy, sw, sh);
          gl!.uniform4f(
            pipeline.highlightRadiiLoc,
            slot.radii[0] * radiusScale,
            slot.radii[1] * radiusScale,
            slot.radii[2] * radiusScale,
            slot.radii[3] * radiusScale
          );
          gl!.uniform4f(
            pipeline.highlightQuadRectLoc,
            clamped.quad.x,
            clamped.quad.y,
            clamped.quad.w,
            clamped.quad.h
          );
          gl!.uniform4f(
            pipeline.highlightUvRectLoc,
            clamped.uv.x,
            clamped.uv.y,
            clamped.uv.w,
            clamped.uv.h
          );
          gl!.drawArrays(gl!.TRIANGLE_STRIP, 0, 4);
        }
      }
    }

    // Pass 2: Base Fit/tier page textures and crisp viewport patches (opaque fast path when corners are off-screen).
    let activePageProgram: WebGLProgram | null = null;
    gl!.activeTexture(gl!.TEXTURE0);

    for (const row of rows) {
      for (const slot of row.slots) {
        if (!slot.baseTexture || slot.width <= 0 || slot.height <= 0) continue;
        const sx = slot.x * scaleX;
        const sy = slot.y * scaleY;
        const sw = slot.width * scaleX;
        const sh = slot.height * scaleY;
        const clipBox = slot.clipBox;
        const cbx = clipBox ? clipBox.x * scaleX : sx;
        const cby = clipBox ? clipBox.y * scaleY : sy;
        const cbw = clipBox ? clipBox.width * scaleX : sw;
        const cbh = clipBox ? clipBox.height * scaleY : sh;
        const boundX0 = clipBox ? Math.max(0, cbx) : 0;
        const boundY0 = clipBox ? Math.max(0, cby) : 0;
        const boundX1 = clipBox ? Math.min(clipDevW, cbx + cbw) : clipDevW;
        const boundY1 = clipBox ? Math.min(clipDevH, cby + cbh) : clipDevH;

        const baseClamped = computeClippedQuadAndUv(sx, sy, sw, sh, boundX0, boundY0, boundX1, boundY1);
        if (!baseClamped) continue;

        const srcRadii = clipBox ? clipBox.radii : slot.radii;
        const devRadii: [number, number, number, number] = [
          srcRadii[0] * radiusScale,
          srcRadii[1] * radiusScale,
          srcRadii[2] * radiusScale,
          srcRadii[3] * radiusScale,
        ];
        const cornersVisible = clipBox
          ? true
          : areGlCornersVisible(sx, sy, sw, sh, devRadii, clipDevW, clipDevH);

        let patchClamped: { quad: GlRect; uv: GlRect } | null = null;
        let patchCoversBase = false;
        if (slot.patch) {
          const rect = slot.patch.normRect;
          const px = sx + rect.x0 * sw;
          const py = sy + rect.y0 * sh;
          const pw = (rect.x1 - rect.x0) * sw;
          const ph = (rect.y1 - rect.y0) * sh;
          patchClamped = computeClippedQuadAndUv(px, py, pw, ph, boundX0, boundY0, boundX1, boundY1);
          if (patchClamped) {
            patchCoversBase =
              px <= baseClamped.quad.x + 0.05 &&
              py <= baseClamped.quad.y + 0.05 &&
              px + pw >= baseClamped.quad.x + baseClamped.quad.w - 0.05 &&
              py + ph >= baseClamped.quad.y + baseClamped.quad.h - 0.05;
          }
        }

        if (cornersVisible) {
          setBlend(true);
          if (activePageProgram !== pipeline.pageProgram) {
            activePageProgram = pipeline.pageProgram;
            gl!.useProgram(pipeline.pageProgram);
            gl!.uniform2f(pipeline.pageCanvasSizeLoc, devW, devH);
            gl!.uniform1i(pipeline.pageTexLoc, 0);
          }
          gl!.uniform4f(pipeline.pageClipRectLoc, cbx, cby, cbw, cbh);
          gl!.uniform4f(
            pipeline.pageRadiiLoc,
            devRadii[0],
            devRadii[1],
            devRadii[2],
            devRadii[3]
          );
        } else {
          setBlend(false);
          if (activePageProgram !== pipeline.opaquePageProgram) {
            activePageProgram = pipeline.opaquePageProgram;
            gl!.useProgram(pipeline.opaquePageProgram);
            gl!.uniform2f(pipeline.opaqueCanvasSizeLoc, devW, devH);
            gl!.uniform1i(pipeline.opaqueTexLoc, 0);
          }
        }

        const drawClampedTexture = (
          tex: WebGLTexture,
          clipped: { quad: GlRect; uv: GlRect },
          subUv?: GlUvRect
        ): void => {
          const uv = mapNormalizedUvIntoSubRect(clipped.uv, subUv);
          gl!.bindTexture(gl!.TEXTURE_2D, tex);
          if (cornersVisible) {
            gl!.uniform4f(
              pipe.pageQuadRectLoc,
              clipped.quad.x,
              clipped.quad.y,
              clipped.quad.w,
              clipped.quad.h
            );
            gl!.uniform4f(
              pipe.pageUvRectLoc,
              uv.x,
              uv.y,
              uv.w,
              uv.h
            );
          } else {
            gl!.uniform4f(
              pipe.opaqueQuadRectLoc,
              clipped.quad.x,
              clipped.quad.y,
              clipped.quad.w,
              clipped.quad.h
            );
            gl!.uniform4f(
              pipe.opaqueUvRectLoc,
              uv.x,
              uv.y,
              uv.w,
              uv.h
            );
          }
          gl!.drawArrays(gl!.TRIANGLE_STRIP, 0, 4);
        };

        if (!patchCoversBase) {
          drawClampedTexture(slot.baseTexture, baseClamped, slot.uvRect);
        }
        if (slot.patch && patchClamped) {
          drawClampedTexture(slot.patch.texture, patchClamped);
        }
      }
    }

    gl!.bindTexture(gl!.TEXTURE_2D, null);

    // Pass 2.5: Search match highlight boxes clipped to page rounded corners.
    const hasHighlights = rows.some((row) =>
      row.slots.some((slot) => isSlotDrawable(slot) && slot.highlights && slot.highlights.length > 0)
    );
    if (hasHighlights) {
      setBlend(true);
      gl!.useProgram(pipeline.highlightProgram);
      gl!.uniform2f(pipeline.highlightCanvasSizeLoc, devW, devH);

      for (const row of rows) {
        for (const slot of row.slots) {
          if (!isSlotDrawable(slot) || !slot.highlights || slot.highlights.length === 0) continue;
          const sx = slot.x * scaleX;
          const sy = slot.y * scaleY;
          const sw = slot.width * scaleX;
          const sh = slot.height * scaleY;
          if (sw <= 0 || sh <= 0) continue;

          const clipBox = slot.clipBox;
          const cbx = clipBox ? clipBox.x * scaleX : sx;
          const cby = clipBox ? clipBox.y * scaleY : sy;
          const cbw = clipBox ? clipBox.width * scaleX : sw;
          const cbh = clipBox ? clipBox.height * scaleY : sh;
          if (cbw <= 0 || cbh <= 0) continue;
          const boundX0 = clipBox ? Math.max(0, cbx) : 0;
          const boundY0 = clipBox ? Math.max(0, cby) : 0;
          const boundX1 = clipBox ? Math.min(clipDevW, cbx + cbw) : clipDevW;
          const boundY1 = clipBox ? Math.min(clipDevH, cby + cbh) : clipDevH;
          if (boundX1 <= boundX0 || boundY1 <= boundY0) continue;

          const srcRadii = clipBox ? clipBox.radii : slot.radii;
          const devRadii: [number, number, number, number] = [
            srcRadii[0] * radiusScale,
            srcRadii[1] * radiusScale,
            srcRadii[2] * radiusScale,
            srcRadii[3] * radiusScale,
          ];
          gl!.uniform4f(pipeline.highlightClipRectLoc, cbx, cby, cbw, cbh);
          gl!.uniform4f(
            pipeline.highlightRadiiLoc,
            devRadii[0],
            devRadii[1],
            devRadii[2],
            devRadii[3]
          );

          const drawHighlightList = (activePass: boolean): void => {
            const r = 1.0;
            const g = activePass ? 0.52 : 0.78;
            const b = 0.0;
            const a = activePass ? 0.56 : 0.36;
            gl!.uniform4f(pipe.highlightColorLoc, r * a, g * a, b * a, a);
            for (const h of slot.highlights!) {
              if (Boolean(h.active) !== activePass) continue;
              const clipped = computeClippedQuadAndUv(
                sx + h.x * sw,
                sy + h.y * sh,
                h.width * sw,
                h.height * sh,
                boundX0,
                boundY0,
                boundX1,
                boundY1
              );
              if (!clipped) continue;
              gl!.uniform4f(
                pipe.highlightQuadRectLoc,
                clipped.quad.x,
                clipped.quad.y,
                clipped.quad.w,
                clipped.quad.h
              );
              gl!.uniform4f(
                pipe.highlightUvRectLoc,
                clipped.uv.x,
                clipped.uv.y,
                clipped.uv.w,
                clipped.uv.h
              );
              gl!.drawArrays(gl!.TRIANGLE_STRIP, 0, 4);
            }
          };

          // Draw inactive matches first so the active match renders cleanly on top.
          drawHighlightList(false);
          drawHighlightList(true);
        }
      }
    }

    // Pass 3: Center book-gutter crease gradient across the seam between spread pages.
    let gutterProgramActive = false;
    for (const row of rows) {
      if (
        !row.isSpread ||
        !row.hasGutter ||
        row.slots.length !== 2 ||
        row.slots[0].baseTexture === null ||
        row.slots[1].baseTexture === null ||
        row.gutterHalfWidthCss <= 0
      ) {
        continue;
      }

      const left = row.slots[0];
      const right = row.slots[1];
      const leftBox = left.clipBox ?? left;
      const rightBox = right.clipBox ?? right;
      const gOpacity =
        typeof row.gutterOpacity === "number" ? clampValue(row.gutterOpacity, 0, 1) : 1;
      if (gOpacity <= 0.002) {
        continue;
      }
      const spanTop = row.gutterYRange
        ? row.gutterYRange[0]
        : Math.max(leftBox.y, rightBox.y);
      const spanBottom = row.gutterYRange
        ? row.gutterYRange[1]
        : Math.min(leftBox.y + leftBox.height, rightBox.y + rightBox.height);
      if (spanBottom <= spanTop) {
        continue;
      }
      const leftTop = Math.max(leftBox.y, spanTop);
      const leftBottom = Math.min(leftBox.y + leftBox.height, spanBottom);
      const rightTop = Math.max(rightBox.y, spanTop);
      const rightBottom = Math.min(rightBox.y + rightBox.height, spanBottom);
      const leftHalfCss = Math.min(row.gutterHalfWidthCss, leftBox.width);
      const rightHalfCss = Math.min(row.gutterHalfWidthCss, rightBox.width);
      const leftClamped =
        leftHalfCss > 0 && leftBottom > leftTop
          ? computeClampedQuadAndUv(
              (leftBox.x + leftBox.width - leftHalfCss) * scaleX,
              leftTop * scaleY,
              leftHalfCss * scaleX,
              (leftBottom - leftTop) * scaleY,
              clipDevW,
              clipDevH
            )
          : null;
      const rightClamped =
        rightHalfCss > 0 && rightBottom > rightTop
          ? computeClampedQuadAndUv(
              rightBox.x * scaleX,
              rightTop * scaleY,
              rightHalfCss * scaleX,
              (rightBottom - rightTop) * scaleY,
              clipDevW,
              clipDevH
            )
          : null;

      if (leftClamped || rightClamped) {
        if (!gutterProgramActive) {
          gutterProgramActive = true;
          setBlend(true);
          gl!.useProgram(pipeline.gutterProgram);
          gl!.uniform2f(pipeline.gutterCanvasSizeLoc, devW, devH);
        }

        if (leftClamped) {
          gl!.uniform4f(
            pipeline.gutterQuadRectLoc,
            leftClamped.quad.x,
            leftClamped.quad.y,
            leftClamped.quad.w,
            leftClamped.quad.h
          );
          gl!.uniform4f(
            pipeline.gutterUvRectLoc,
            leftClamped.uv.x,
            leftClamped.uv.y,
            leftClamped.uv.w,
            leftClamped.uv.h
          );
          gl!.uniform1f(pipeline.gutterSeamSideLoc, 1.0 * gOpacity);
          gl!.drawArrays(gl!.TRIANGLE_STRIP, 0, 4);
        }

        if (rightClamped) {
          gl!.uniform4f(
            pipeline.gutterQuadRectLoc,
            rightClamped.quad.x,
            rightClamped.quad.y,
            rightClamped.quad.w,
            rightClamped.quad.h
          );
          gl!.uniform4f(
            pipeline.gutterUvRectLoc,
            rightClamped.uv.x,
            rightClamped.uv.y,
            rightClamped.uv.w,
            rightClamped.uv.h
          );
          gl!.uniform1f(pipeline.gutterSeamSideLoc, -1.0 * gOpacity);
          gl!.drawArrays(gl!.TRIANGLE_STRIP, 0, 4);
        }
      }
    }

    if (
      activeCurlDraw?.coverGeom &&
      activeCurlDraw.coverGeom.underGutterSide &&
      activeCurlDraw.coverGeom.gutterHalfWidthCss > 0 &&
      activeCurlDraw.coverGeom.gutterOpacity > 0.002
    ) {
      const underSlot = rows[0]?.slots[0];
      if (underSlot && underSlot.baseTexture !== null) {
        const geom = activeCurlDraw.coverGeom;
        const gCss = Math.min(geom.gutterHalfWidthCss, underSlot.width);
        const clamped =
          gCss > 0 && underSlot.height > 0
            ? computeClampedQuadAndUv(
                (geom.underGutterSide === "left"
                  ? underSlot.x + underSlot.width - gCss
                  : underSlot.x) * scaleX,
                underSlot.y * scaleY,
                gCss * scaleX,
                underSlot.height * scaleY,
                clipDevW,
                clipDevH
              )
            : null;
        if (clamped) {
          if (!gutterProgramActive) {
            gutterProgramActive = true;
            setBlend(true);
            gl!.useProgram(pipeline.gutterProgram);
            gl!.uniform2f(pipeline.gutterCanvasSizeLoc, devW, devH);
          }
          const seamSign = geom.underGutterSide === "left" ? 1.0 : -1.0;
          gl!.uniform4f(
            pipeline.gutterQuadRectLoc,
            clamped.quad.x,
            clamped.quad.y,
            clamped.quad.w,
            clamped.quad.h
          );
          gl!.uniform4f(
            pipeline.gutterUvRectLoc,
            clamped.uv.x,
            clamped.uv.y,
            clamped.uv.w,
            clamped.uv.h
          );
          gl!.uniform1f(pipeline.gutterSeamSideLoc, seamSign * geom.gutterOpacity);
          gl!.drawArrays(gl!.TRIANGLE_STRIP, 0, 4);
        }
      }
    }

    // Pass 4: 3D perspective curved paper-curl mesh + cast shadow (pops freely outside book bounds).
    if (activeCurlDraw && activeCurlDraw.frontSlot.baseTexture) {
      const frontTex = activeCurlDraw.frontSlot.baseTexture;
      const fSlot = activeCurlDraw.frontSlot;
      const bSlot = activeCurlDraw.backSlot;
      const coverGeom = activeCurlDraw.coverGeom;
      const backTex = bSlot?.baseTexture ?? frontTex;
      const fx = fSlot.x * scaleX;
      const fy = fSlot.y * scaleY;
      const fw = fSlot.width * scaleX;
      const fh = fSlot.height * scaleY;

      const cyl = computeCurlCylinderState({
        easedT: activeCurlDraw.easedProgress,
        visualDirection: activeCurlDraw.visualDirection,
        turnDirection: transition?.turnDirection ?? 1,
        isTwoPage: activeCurlDraw.isTwoPage,
        width: fw,
        height: fh,
        pointerYFraction: transition?.pointerYFraction,
      });

      const turningRightToLeft = activeCurlDraw.visualDirection === 1;
      const spineX = coverGeom
        ? coverGeom.spineX * scaleX
        : turningRightToLeft
          ? fx
          : fx + fw;
      const bx = bSlot ? bSlot.x * scaleX : fx;
      const by = bSlot ? bSlot.y * scaleY : fy;
      const bw = bSlot ? bSlot.width * scaleX : fw;
      const bh = bSlot ? bSlot.height * scaleY : fh;
      const bRadii = bSlot?.radii ?? fSlot.radii;
      const axisOffset = activeCurlDraw.isTwoPage ? fw * (1 - cyl.sweepT) : cyl.axisX;
      const sfBox = activeCurlDraw.shadowFrontBox;
      const sbBox = activeCurlDraw.shadowBackBox;
      const gRange = activeCurlDraw.gutterYRange;

      drawPaperCurlPass(gl!, pipeline.paperCurl, {
        devW,
        devH,
        clipDevW,
        clipDevH,
        frontRect: [fx, fy, fw, fh],
        backRect: [bx, by, bw, bh],
        frontRadii: [
          fSlot.radii[0] * radiusScale,
          fSlot.radii[1] * radiusScale,
          fSlot.radii[2] * radiusScale,
          fSlot.radii[3] * radiusScale,
        ],
        backRadii: [
          bRadii[0] * radiusScale,
          bRadii[1] * radiusScale,
          bRadii[2] * radiusScale,
          bRadii[3] * radiusScale,
        ],
        frontTex,
        backTex,
        frontUvRect: fSlot.uvRect,
        backUvRect: bSlot ? bSlot.uvRect : fSlot.uvRect,
        spineX,
        axisOffset,
        radius: cyl.radius,
        tiltTan:
          typeof transition?.tiltTan === "number" && Number.isFinite(transition.tiltTan)
            ? transition.tiltTan
            : Math.abs(Math.tan(cyl.tiltRad)),
        coneStrength:
          typeof transition?.coneStrength === "number" && Number.isFinite(transition.coneStrength)
            ? transition.coneStrength
            : 0.45,
        visualDirection: activeCurlDraw.visualDirection,
        isTwoPage: activeCurlDraw.isTwoPage,
        uncurlIncoming: activeCurlDraw.uncurlIncoming,
        sweepT: cyl.sweepT,
        shadowAlpha: cyl.shadowAlpha,
        shadowSides: coverGeom?.shadowSides,
        shadowFrontClipRect: sfBox
          ? [sfBox.x * scaleX, sfBox.y * scaleY, sfBox.width * scaleX, sfBox.height * scaleY]
          : undefined,
        shadowBackClipRect: sbBox
          ? [sbBox.x * scaleX, sbBox.y * scaleY, sbBox.width * scaleX, sbBox.height * scaleY]
          : undefined,
        shadowFrontClipRadii: sfBox
          ? [
              sfBox.radii[0] * radiusScale,
              sfBox.radii[1] * radiusScale,
              sfBox.radii[2] * radiusScale,
              sfBox.radii[3] * radiusScale,
            ]
          : undefined,
        shadowBackClipRadii: sbBox
          ? [
              sbBox.radii[0] * radiusScale,
              sbBox.radii[1] * radiusScale,
              sbBox.radii[2] * radiusScale,
              sbBox.radii[3] * radiusScale,
            ]
          : undefined,
        paperBackColor: activeCurlDraw.paperBackColor,
        gutterHalfWidthDev: coverGeom
          ? coverGeom.gutterHalfWidthCss * radiusScale
          : activeCurlDraw.isTwoPage
            ? activeCurlDraw.gutterHalfWidthCss * radiusScale
            : 0,
        gutterOpacity: coverGeom ? coverGeom.gutterOpacity : activeCurlDraw.gutterOpacity,
        gutterYRangeDev: gRange ? [gRange[0] * scaleY, gRange[1] * scaleY] : null,
      });
      blendEnabled = true;
    }

    gl!.bindVertexArray(null);
    setBlend(false);
    gl!.disable(gl!.SCISSOR_TEST);
  }

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    canvas.removeEventListener("webglcontextlost", handleContextLost);
    canvas.removeEventListener("webglcontextrestored", handleContextRestored);
    if (!contextLost && !gl!.isContextLost()) {
      if (paperPlaceholderTexture) {
        gl!.deleteTexture(paperPlaceholderTexture);
        paperPlaceholderTexture = null;
      }
      destroyGlPipeline(gl!, pipeline);
      gl!.getExtension("WEBGL_lose_context")?.loseContext();
    }
    pipeline = null;
  }

  return {
    isContextLost: () => contextLost || gl.isContextLost(),
    getMaxTextureSize: () => pipeline?.maxTextureSize ?? 4096,
    resize,
    uploadRgbaTexture,
    beginSlicedRgbaTexture,
    uploadRgbaTextureRows,
    deleteTexture,
    getPaperPlaceholderTexture,
    render,
    clear,
    dispose,
  };
}
