// Always-on viewport-locked WebGL2 image renderer shared by CBZ and image-based
// fixed-layout EPUB, plus pure Fit-vs-Zoom sizing, VRAM cache, and UV helpers.
// Pure helpers avoid top-level DOM/window assumptions so Node tests can import directly.

import { computeCurlCylinderState } from "./page-turn.ts";
import {
  buildMaskedSingleCurlSpec,
  composeGlUvHalf,
  computeBookCoverCurlFrame,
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
import {
  areGlCornersVisible,
  computeClampedQuadAndUv,
  computeGlCornerRadii,
  computeGlShadowBorderStrips,
  computeGlSlotRects,
  computeGlStageOrigin,
  computeGlTextureByteSize,
  type GlRect,
} from "./pdf-webgl.ts";

export {
  areGlCornersVisible,
  computeClampedQuadAndUv,
  computeGlCornerRadii,
  computeGlShadowBorderStrips,
  computeGlSlotRects,
  computeGlStageOrigin,
  computeGlTextureByteSize,
  type GlRect,
  type GlUvRect,
};

export const IMAGE_GL_CORNER_RADIUS_PX = 4;
export const IMAGE_GL_SHADOW_OFFSET_Y_PX = 4;
export const IMAGE_GL_SHADOW_BLUR_PX = 20;
export const IMAGE_GL_SHADOW_ALPHA = 0.18;
export const IMAGE_GL_GUTTER_HALF_WIDTH_PX = 8;
export const IMAGE_GL_ZOOM_PROMOTE_THRESHOLD = 1.02;
export const IMAGE_GL_FIT_SIZE_TOLERANCE_PX = 2;
export const IMAGE_GL_FIT_SIZE_TOLERANCE_RATIO = 0.02;

const MIN_CBZ_VRAM_BYTES = 64 * 1024 * 1024;
const MAX_CBZ_VRAM_BYTES = 192 * 1024 * 1024;
const MIN_FXL_VRAM_BYTES = 48 * 1024 * 1024;
const MAX_FXL_VRAM_BYTES = 128 * 1024 * 1024;

export type ImageTextureTier = "fit" | "full";

export interface ImageGlSlotDraw {
  slotIndex: 0 | 1;
  x: number;
  y: number;
  width: number;
  height: number;
  radii: [number, number, number, number];
  texture: WebGLTexture | null;
  uvRect?: GlUvRect;
  clipBox?: BookCoverSlotBox;
  bgColor?: [number, number, number];
}

export interface ImageGlRowDraw {
  isSpread: boolean;
  isUniformSpread: boolean;
  hasGutter: boolean;
  gutterHalfWidthCss: number;
  gutterOpacity?: number;
  gutterYRange?: [number, number] | null;
  slots: ImageGlSlotDraw[];
}

export interface ImageGlTurnTransition {
  mode: "slide" | "curl";
  visualDirection: 1 | -1;
  turnDirection: 1 | -1;
  easedProgress: number;
  pointerYFraction?: number;
  tiltTan?: number;
  coneStrength?: number;
  fromRow: ImageGlRowDraw;
  toRow?: ImageGlRowDraw;
  isTwoPageCurl: boolean;
  bookCoverCurl?: BookCoverCurlSpec;
  paperBackColor?: [number, number, number];
}

function computeImageClippedQuadAndUv(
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

function splitImageSlotForWideSpread(slot: ImageGlSlotDraw): [ImageGlSlotDraw, ImageGlSlotDraw] {
  const halfW = Math.max(1, slot.width * 0.5);
  return [
    {
      ...slot,
      slotIndex: 0,
      width: halfW,
      radii: [slot.radii[0], 0, 0, slot.radii[3]],
      uvRect: composeGlUvHalf(slot.uvRect, "left"),
    },
    {
      ...slot,
      slotIndex: 1,
      x: slot.x + halfW,
      width: Math.max(1, slot.width - halfW),
      radii: [0, slot.radii[1], slot.radii[2], 0],
      uvRect: composeGlUvHalf(slot.uvRect, "right"),
    },
  ];
}

function toImageSlotBox(slot: ImageGlSlotDraw): BookCoverSlotBox {
  return {
    x: slot.x,
    y: slot.y,
    width: slot.width,
    height: slot.height,
    radii: slot.radii,
  };
}

export interface ImageGlFrame {
  cssWidth: number;
  cssHeight: number;
  clientWidth: number;
  clientHeight: number;
  dpr: number;
  row: ImageGlRowDraw | null;
  transition?: ImageGlTurnTransition | null;
}

export interface ImageWebGlCallbacks {
  onContextLost?: () => void;
  onContextRestored?: (restored: boolean) => void;
}

export interface ImageWebGlRenderer {
  isContextLost: () => boolean;
  getMaxTextureSize: () => number;
  resize: (cssWidth: number, cssHeight: number, dpr: number) => boolean;
  uploadTextureFromSource: (
    source: ImageBitmap | HTMLImageElement | HTMLCanvasElement,
    options: { width: number; height: number; generateMipmaps: boolean }
  ) => WebGLTexture | null;
  deleteTexture: (texture: WebGLTexture | null) => void;
  render: (frame: ImageGlFrame) => void;
  clear: () => void;
  dispose: () => void;
}

function clampValue(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

/**
 * Computes the bounded VRAM texture cache ceiling from `get_reader_memory_budget` tiers:
 * - CBZ: `64 MB` (Low) / `128 MB` (Medium) / `192 MB` (High)
 * - EPUB FXL: `48 MB` (Low) / `80 MB` (Medium) / `128 MB` (High)
 */
export function computeImageGlVramBudget(
  readerBudgetBytes: number,
  format: "cbz" | "epub-fxl"
): number {
  const safeBudget = Number.isFinite(readerBudgetBytes) && readerBudgetBytes > 0
    ? readerBudgetBytes
    : format === "cbz"
      ? 256 * 1024 * 1024
      : 128 * 1024 * 1024;
  if (format === "cbz") {
    return Math.round(clampValue(safeBudget * 0.5, MIN_CBZ_VRAM_BYTES, MAX_CBZ_VRAM_BYTES));
  }
  return Math.round(clampValue(safeBudget * 0.625, MIN_FXL_VRAM_BYTES, MAX_FXL_VRAM_BYTES));
}

/**
 * Chooses `"fit"` when viewing at rest / `<= 100%` (so resting flat view and Slide/Curl turns
 * share the exact 1:1 pre-scaled Fit texture with zero screentone shift), and `"full"` when
 * zoomed `> 102%` and the source image has higher resolution than the Fit texture.
 */
export function selectImageTextureTier(params: {
  isFitMode: boolean;
  zoomMultiplier: number;
  slotPhysWidth: number;
  slotPhysHeight: number;
  fitTexWidth?: number;
  fitTexHeight?: number;
  naturalWidth: number;
  naturalHeight: number;
  uvRect?: GlUvRect;
}): ImageTextureTier {
  const natW = Math.max(1, params.naturalWidth);
  const natH = Math.max(1, params.naturalHeight);
  const uv = params.uvRect ?? { x: 0, y: 0, w: 1, h: 1 };
  const uvW = Math.max(0.05, Math.abs(uv.w));
  const uvH = Math.max(0.05, Math.abs(uv.h));
  const targetSrcW = params.slotPhysWidth / uvW;
  const targetSrcH = params.slotPhysHeight / uvH;

  if (params.isFitMode || params.zoomMultiplier <= IMAGE_GL_ZOOM_PROMOTE_THRESHOLD) {
    return "fit";
  }

  if (
    params.fitTexWidth &&
    params.fitTexHeight &&
    params.fitTexWidth >= natW - 1 &&
    params.fitTexHeight >= natH - 1
  ) {
    return "fit";
  }

  if (
    params.fitTexWidth &&
    params.fitTexHeight &&
    targetSrcW <= params.fitTexWidth * 1.05 &&
    targetSrcH <= params.fitTexHeight * 1.05
  ) {
    return "fit";
  }

  return "full";
}

/**
 * Computes physical texture dimensions for the Fit tier so the sampled `uvRect` maps 1:1
 * to the slot's physical display pixels without upscaling past natural dimensions or exceeding `maxTextureSize`.
 */
export function computeFitTextureTargetSize(params: {
  naturalWidth: number;
  naturalHeight: number;
  slotCssWidth: number;
  slotCssHeight: number;
  dpr: number;
  uvRect?: GlUvRect;
  maxTextureSize: number;
}): { width: number; height: number; isFullRes: boolean } {
  const natW = Math.max(1, Math.round(params.naturalWidth));
  const natH = Math.max(1, Math.round(params.naturalHeight));
  const maxTex = Math.max(512, Math.floor(params.maxTextureSize || 4096));
  const dpr = Number.isFinite(params.dpr) && params.dpr > 0 ? params.dpr : 1;
  const slotPhysW = Math.max(1, Math.round(Math.max(1, params.slotCssWidth) * dpr));
  const slotPhysH = Math.max(1, Math.round(Math.max(1, params.slotCssHeight) * dpr));

  const uv = params.uvRect ?? { x: 0, y: 0, w: 1, h: 1 };
  const uvW = Math.max(0.05, Math.abs(uv.w));
  const uvH = Math.max(0.05, Math.abs(uv.h));

  // Scale down proportionally when natural dimensions exceed WebGL MAX_TEXTURE_SIZE.
  const maxClampScale = Math.min(1, maxTex / natW, maxTex / natH);
  const clampedNatW = Math.max(1, Math.floor(natW * maxClampScale));
  const clampedNatH = Math.max(1, Math.floor(natH * maxClampScale));

  const desiredW = Math.max(1, Math.round(slotPhysW / uvW));
  const desiredH = Math.max(1, Math.round(slotPhysH / uvH));

  if (desiredW >= clampedNatW - 1 && desiredH >= clampedNatH - 1) {
    return { width: clampedNatW, height: clampedNatH, isFullRes: true };
  }

  const downScale = Math.min(1, desiredW / natW, desiredH / natH);
  const targetW = clampValue(Math.round(natW * downScale), 1, clampedNatW);
  const targetH = clampValue(Math.round(natH * downScale), 1, clampedNatH);
  const isFullRes = targetW >= clampedNatW - 1 && targetH >= clampedNatH - 1;
  return { width: targetW, height: targetH, isFullRes };
}

/**
 * Returns `true` when an existing Fit texture differs enough from `targetW × targetH`
 * (after window resize or DPI change) to warrant a background re-scale.
 */
export function shouldRefreshFitTexture(
  currentW: number,
  currentH: number,
  targetW: number,
  targetH: number
): boolean {
  if (currentW <= 0 || currentH <= 0 || targetW <= 0 || targetH <= 0) {
    return true;
  }
  const diffW = Math.abs(currentW - targetW);
  const diffH = Math.abs(currentH - targetH);
  const driftW = diffW > IMAGE_GL_FIT_SIZE_TOLERANCE_PX && diffW / targetW > IMAGE_GL_FIT_SIZE_TOLERANCE_RATIO;
  const driftH = diffH > IMAGE_GL_FIT_SIZE_TOLERANCE_PX && diffH / targetH > IMAGE_GL_FIT_SIZE_TOLERANCE_RATIO;
  return driftW || driftH;
}

/** Composes a viewport-clamped slot quad UV `[0..1]` with the page's sub-crop `uvSubRect`. */
export function composeCroppedUvRect(quadUv: GlRect, subUv: GlUvRect): GlRect {
  return {
    x: subUv.x + quadUv.x * subUv.w,
    y: subUv.y + quadUv.y * subUv.h,
    w: quadUv.w * subUv.w,
    h: quadUv.h * subUv.h,
  };
}

function shiftImageGlRowHorizontal(row: ImageGlRowDraw, deltaX: number): ImageGlRowDraw {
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
export function buildImageGlSlideRows(
  fromRow: ImageGlRowDraw,
  toRow: ImageGlRowDraw,
  clientWidth: number,
  visualDirection: 1 | -1,
  easedProgress: number
): ImageGlRowDraw[] {
  const t = clampValue(easedProgress, 0, 1);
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
  return [shiftImageGlRowHorizontal(fromRow, outOffset), shiftImageGlRowHorizontal(toRow, inOffset)];
}

/** Resolves the primary row for a frame so transition draws still render when callers pass `row: null`. */
export function resolveImageGlBaseRow(
  frame: Pick<ImageGlFrame, "row" | "transition">
): ImageGlRowDraw | null {
  return frame.row ?? frame.transition?.toRow ?? frame.transition?.fromRow ?? null;
}

export interface ImageGlTextureEntry<T = WebGLTexture> {
  key: string;
  imageKey: string;
  tier: ImageTextureTier;
  texture: T;
  width: number;
  height: number;
  hasMipmaps: boolean;
  isFullRes: boolean;
  byteSize: number;
  lastUsedSeq: number;
}

export interface ImageGlEvictionPolicy {
  pinnedImageKeys?: ReadonlySet<string>;
  activeImageKeys?: ReadonlySet<string>;
  neighborImageKeys?: ReadonlySet<string>;
  behindImageKeys?: ReadonlySet<string>;
}

/**
 * Bounded VRAM texture cache keyed by `imageKey:tier` (`"fit"` vs `"full"`).
 * Protects pinned active/turn textures against mid-turn eviction and reclaims
 * non-active full-res zoom textures, out-of-window textures, and behind-direction textures first.
 */
export class ImageGlTextureCache<T = WebGLTexture> {
  private maxBytes: number;
  private totalBytes = 0;
  private useSeq = 0;
  private readonly entries = new Map<string, ImageGlTextureEntry<T>>();
  private readonly onDeleteTexture?: (texture: T) => void;

  constructor(options: {
    maxBytes: number;
    onDeleteTexture?: (texture: T) => void;
  }) {
    this.maxBytes = Math.max(0, Math.floor(options.maxBytes));
    this.onDeleteTexture = options.onDeleteTexture;
  }

  private static makeKey(imageKey: string, tier: ImageTextureTier): string {
    return `${imageKey}::${tier}`;
  }

  get bytes(): number {
    return this.totalBytes;
  }

  get size(): number {
    return this.entries.size;
  }

  get limitBytes(): number {
    return this.maxBytes;
  }

  setMaxBytes(nextMaxBytes: number, policy?: ImageGlEvictionPolicy): void {
    this.maxBytes = Math.max(0, Math.floor(nextMaxBytes));
    this.evictToBudget(0, policy);
  }

  has(imageKey: string, tier: ImageTextureTier): boolean {
    return this.entries.has(ImageGlTextureCache.makeKey(imageKey, tier));
  }

  get(imageKey: string, tier: ImageTextureTier): ImageGlTextureEntry<T> | undefined {
    const entry = this.entries.get(ImageGlTextureCache.makeKey(imageKey, tier));
    if (!entry) return undefined;
    entry.lastUsedSeq = ++this.useSeq;
    return entry;
  }

  getBestAvailable(
    imageKey: string,
    preferredTier: ImageTextureTier
  ): ImageGlTextureEntry<T> | undefined {
    const preferred = this.get(imageKey, preferredTier);
    if (preferred) return preferred;
    const fallbackTier: ImageTextureTier = preferredTier === "fit" ? "full" : "fit";
    return this.get(imageKey, fallbackTier);
  }

  put(
    params: {
      imageKey: string;
      tier: ImageTextureTier;
      texture: T;
      width: number;
      height: number;
      hasMipmaps: boolean;
      isFullRes: boolean;
    },
    policy?: ImageGlEvictionPolicy
  ): ImageGlTextureEntry<T> {
    const key = ImageGlTextureCache.makeKey(params.imageKey, params.tier);
    const prev = this.entries.get(key);
    if (prev) {
      this.entries.delete(key);
      this.totalBytes = Math.max(0, this.totalBytes - prev.byteSize);
      if (prev.texture !== params.texture) {
        this.onDeleteTexture?.(prev.texture);
      }
    }

    const byteSize = computeGlTextureByteSize(params.width, params.height, params.hasMipmaps);
    const mergedPolicy: ImageGlEvictionPolicy = {
      pinnedImageKeys: policy?.pinnedImageKeys,
      activeImageKeys: new Set([...(policy?.activeImageKeys ?? []), params.imageKey]),
      neighborImageKeys: policy?.neighborImageKeys,
      behindImageKeys: policy?.behindImageKeys,
    };
    this.evictToBudget(byteSize, mergedPolicy);

    const entry: ImageGlTextureEntry<T> = {
      key,
      imageKey: params.imageKey,
      tier: params.tier,
      texture: params.texture,
      width: params.width,
      height: params.height,
      hasMipmaps: params.hasMipmaps,
      isFullRes: params.isFullRes,
      byteSize,
      lastUsedSeq: ++this.useSeq,
    };
    this.entries.set(key, entry);
    this.totalBytes += byteSize;
    return entry;
  }

  deleteImageKey(imageKey: string): void {
    for (const tier of ["fit", "full"] as const) {
      const key = ImageGlTextureCache.makeKey(imageKey, tier);
      const existing = this.entries.get(key);
      if (existing) {
        this.entries.delete(key);
        this.totalBytes = Math.max(0, this.totalBytes - existing.byteSize);
        this.onDeleteTexture?.(existing.texture);
      }
    }
  }

  evictToBudget(incomingBytes = 0, policy?: ImageGlEvictionPolicy): void {
    const targetMax = Math.max(0, this.maxBytes - Math.max(0, incomingBytes));
    if (this.totalBytes <= targetMax) return;

    const pinned = policy?.pinnedImageKeys ?? new Set<string>();
    const active = policy?.activeImageKeys ?? new Set<string>();
    const neighbors = policy?.neighborImageKeys ?? new Set<string>();
    const behind = policy?.behindImageKeys ?? new Set<string>();

    const getPriorityBucket = (entry: ImageGlTextureEntry<T>): number => {
      const isActive = active.has(entry.imageKey);
      if (entry.tier === "full" && !isActive) return 0;
      if (!isActive && !neighbors.has(entry.imageKey)) return 1;
      if (!isActive && behind.has(entry.imageKey)) return 2;
      if (!isActive) return 3;
      return 4;
    };

    const candidates = Array.from(this.entries.values())
      .filter((entry) => !pinned.has(entry.imageKey) && !active.has(entry.imageKey))
      .sort((a, b) => {
        const bucketDiff = getPriorityBucket(a) - getPriorityBucket(b);
        if (bucketDiff !== 0) return bucketDiff;
        return a.lastUsedSeq - b.lastUsedSeq;
      });

    for (const victim of candidates) {
      if (this.totalBytes <= targetMax) break;
      this.entries.delete(victim.key);
      this.totalBytes = Math.max(0, this.totalBytes - victim.byteSize);
      this.onDeleteTexture?.(victim.texture);
    }

    // If still over budget and an active image has BOTH fit and full textures, drop the inactive tier.
    if (this.totalBytes > targetMax) {
      for (const entry of Array.from(this.entries.values())) {
        if (this.totalBytes <= targetMax) break;
        if (pinned.has(entry.imageKey)) continue;
        if (entry.tier === "fit" && this.entries.has(ImageGlTextureCache.makeKey(entry.imageKey, "full"))) {
          this.entries.delete(entry.key);
          this.totalBytes = Math.max(0, this.totalBytes - entry.byteSize);
          this.onDeleteTexture?.(entry.texture);
        }
      }
    }
  }

  clear(): void {
    for (const entry of this.entries.values()) {
      this.onDeleteTexture?.(entry.texture);
    }
    this.entries.clear();
    this.totalBytes = 0;
  }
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

const DROP_SHADOW_FRAGMENT_SHADER = `#version 300 es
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

interface CompiledImageGlPipeline {
  paperCurl: PaperCurlGlPipeline;
  shadowProgram: WebGLProgram;
  shadowCanvasSizeLoc: WebGLUniformLocation | null;
  shadowQuadRectLoc: WebGLUniformLocation | null;
  shadowUvRectLoc: WebGLUniformLocation | null;
  shadowBoxRectLoc: WebGLUniformLocation | null;
  shadowRadiiLoc: WebGLUniformLocation | null;
  shadowSigmaLoc: WebGLUniformLocation | null;
  shadowMaxAlphaLoc: WebGLUniformLocation | null;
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
    console.warn("Image WebGL2 shader compile failed:", gl.getShaderInfoLog(shader));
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
    console.warn("Image WebGL2 program link failed:", gl.getProgramInfoLog(program));
    gl.deleteProgram(program);
    return null;
  }
  return program;
}

function createImageGlPipeline(gl: WebGL2RenderingContext): CompiledImageGlPipeline | null {
  const paperCurl = createPaperCurlGlPipeline(gl);
  const shadowProgram = linkProgram(gl, QUAD_VERTEX_SHADER, DROP_SHADOW_FRAGMENT_SHADER);
  if (!paperCurl || !shadowProgram) {
    destroyPaperCurlGlPipeline(gl, paperCurl);
    if (shadowProgram) gl.deleteProgram(shadowProgram);
    return null;
  }

  const anisoExt = gl.getExtension("EXT_texture_filter_anisotropic");
  const maxAnisotropy = anisoExt
    ? Math.min(4, Number(gl.getParameter(anisoExt.MAX_TEXTURE_MAX_ANISOTROPY_EXT)) || 1)
    : 1;
  const maxTextureSize = Math.max(2048, Number(gl.getParameter(gl.MAX_TEXTURE_SIZE)) || 4096);

  return {
    paperCurl,
    shadowProgram,
    shadowCanvasSizeLoc: gl.getUniformLocation(shadowProgram, "uCanvasSize"),
    shadowQuadRectLoc: gl.getUniformLocation(shadowProgram, "uQuadRect"),
    shadowUvRectLoc: gl.getUniformLocation(shadowProgram, "uUvRect"),
    shadowBoxRectLoc: gl.getUniformLocation(shadowProgram, "uBoxRect"),
    shadowRadiiLoc: gl.getUniformLocation(shadowProgram, "uRadii"),
    shadowSigmaLoc: gl.getUniformLocation(shadowProgram, "uSigma"),
    shadowMaxAlphaLoc: gl.getUniformLocation(shadowProgram, "uMaxAlpha"),
    maxTextureSize,
    anisoExt,
    maxAnisotropy,
  };
}

function destroyImageGlPipeline(
  gl: WebGL2RenderingContext,
  pipeline: CompiledImageGlPipeline | null
): void {
  if (!pipeline) return;
  destroyPaperCurlGlPipeline(gl, pipeline.paperCurl);
  gl.deleteProgram(pipeline.shadowProgram);
}

/**
 * Off-thread Fit texture pre-scaler using `createImageBitmap(..., { resizeQuality: "high" })`.
 * Callers must always call `.close()` on the returned `ImageBitmap` right after `gl.texImage2D`.
 */
export async function createScaledImageBitmap(
  source: ImageBitmapSource,
  targetWidth: number,
  targetHeight: number
): Promise<ImageBitmap | null> {
  if (
    typeof createImageBitmap !== "function" ||
    targetWidth <= 0 ||
    targetHeight <= 0
  ) {
    return null;
  }
  try {
    return await createImageBitmap(source, {
      resizeWidth: Math.max(1, Math.round(targetWidth)),
      resizeHeight: Math.max(1, Math.round(targetHeight)),
      resizeQuality: "high",
    });
  } catch {
    return null;
  }
}

/**
 * Creates a persistent always-on WebGL2 image renderer on a transparent viewport-locked `<canvas>`
 * for CBZ and image-based fixed-layout EPUBs. Returns `null` when WebGL2 is unavailable.
 */
export function createImageWebGlRenderer(
  canvas: HTMLCanvasElement,
  callbacks?: ImageWebGlCallbacks
): ImageWebGlRenderer | null {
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

  let pipeline = createImageGlPipeline(gl);
  if (!pipeline) {
    return null;
  }

  let contextLost = gl.isContextLost();
  let disposed = false;

  const handleContextLost = (event: Event): void => {
    event.preventDefault();
    contextLost = true;
    pipeline = null;
    callbacks?.onContextLost?.();
  };

  const handleContextRestored = (): void => {
    if (disposed) return;
    contextLost = false;
    pipeline = createImageGlPipeline(gl);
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

  function uploadTextureFromSource(
    source: ImageBitmap | HTMLImageElement | HTMLCanvasElement,
    options: { width: number; height: number; generateMipmaps: boolean }
  ): WebGLTexture | null {
    if (!isReady() || !pipeline) return null;
    const { width, height, generateMipmaps } = options;
    if (
      width <= 0 ||
      height <= 0 ||
      width > pipeline.maxTextureSize ||
      height > pipeline.maxTextureSize
    ) {
      return null;
    }

    const texture = gl!.createTexture();
    if (!texture) return null;

    gl!.activeTexture(gl!.TEXTURE0);
    gl!.bindTexture(gl!.TEXTURE_2D, texture);
    gl!.texParameteri(gl!.TEXTURE_2D, gl!.TEXTURE_WRAP_S, gl!.CLAMP_TO_EDGE);
    gl!.texParameteri(gl!.TEXTURE_2D, gl!.TEXTURE_WRAP_T, gl!.CLAMP_TO_EDGE);
    gl!.pixelStorei(gl!.UNPACK_PREMULTIPLY_ALPHA_WEBGL, 0);
    gl!.pixelStorei(gl!.UNPACK_ALIGNMENT, 4);
    gl!.pixelStorei(gl!.UNPACK_FLIP_Y_WEBGL, 0);

    try {
      gl!.texImage2D(gl!.TEXTURE_2D, 0, gl!.RGBA8, gl!.RGBA, gl!.UNSIGNED_BYTE, source);
    } catch {
      let uploadedViaCanvas = false;
      if (typeof document !== "undefined") {
        const tmp = document.createElement("canvas");
        tmp.width = width;
        tmp.height = height;
        const ctx = tmp.getContext("2d");
        if (ctx) {
          try {
            ctx.drawImage(source, 0, 0, width, height);
            gl!.texImage2D(gl!.TEXTURE_2D, 0, gl!.RGBA8, gl!.RGBA, gl!.UNSIGNED_BYTE, tmp);
            uploadedViaCanvas = true;
          } catch {
            uploadedViaCanvas = false;
          }
        }
        tmp.width = 1;
        tmp.height = 1;
      }
      if (!uploadedViaCanvas) {
        gl!.bindTexture(gl!.TEXTURE_2D, null);
        gl!.deleteTexture(texture);
        return null;
      }
    }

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

  function deleteTexture(texture: WebGLTexture | null): void {
    if (!texture || disposed || contextLost || gl!.isContextLost()) return;
    gl!.deleteTexture(texture);
  }

  function clear(): void {
    if (!isReady()) return;
    gl!.disable(gl!.SCISSOR_TEST);
    gl!.viewport(0, 0, canvas.width, canvas.height);
    gl!.clearColor(0, 0, 0, 0);
    gl!.clear(gl!.COLOR_BUFFER_BIT);
  }

  function render(frame: ImageGlFrame): void {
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

    const baseRow = resolveImageGlBaseRow(frame);
    if (!baseRow || baseRow.slots.length === 0) {
      gl!.clearColor(0, 0, 0, 0);
      gl!.clear(gl!.COLOR_BUFFER_BIT);
      return;
    }

    interface ActiveCurlDraw {
      isTwoPage: boolean;
      uncurlIncoming: boolean;
      visualDirection: 1 | -1;
      easedProgress: number;
      frontSlot: ImageGlSlotDraw;
      backSlot: ImageGlSlotDraw | null;
      gutterHalfWidthCss: number;
      paperBackColor: [number, number, number];
      coverGeom: BookCoverCurlFrameGeometry | null;
      maskedSingleGeom: MaskedSingleCurlFrameGeometry | null;
      shadowFrontBox: BookCoverSlotBox | null;
      shadowBackBox: BookCoverSlotBox | null;
      gutterOpacity: number;
      gutterYRange: [number, number] | null;
    }

    let rows: ImageGlRowDraw[] = [baseRow];
    let activeCurlDraw: ActiveCurlDraw | null = null;
    const transition = frame.transition ?? null;

    if (transition) {
      const toRow = transition.toRow ?? baseRow;
      const fromRow = transition.fromRow;
      if (transition.mode === "curl") {
        if (transition.bookCoverCurl) {
          const spec = transition.bookCoverCurl;
          const coverGeom = computeBookCoverCurlFrame(spec, transition.easedProgress);
          const turningRightToLeft = transition.visualDirection === 1;
          const isOpen = spec.mode === "open";
          let frontBase: ImageGlSlotDraw | undefined;
          let backBase: ImageGlSlotDraw | undefined;
          let underBase: ImageGlSlotDraw | undefined;
          let spreadHasGutter = false;
          let spreadGutterHalfW = 0;

          if (spec.virtualSplitSpread === "to" && toRow.slots.length === 1 && fromRow.slots.length === 1) {
            const [splitL, splitR] = splitImageSlotForWideSpread(toRow.slots[0]);
            frontBase = fromRow.slots[0];
            backBase = turningRightToLeft ? splitL : splitR;
            underBase = turningRightToLeft ? splitR : splitL;
          } else if (spec.virtualSplitSpread === "from" && fromRow.slots.length === 1 && toRow.slots.length === 1) {
            const [splitL, splitR] = splitImageSlotForWideSpread(fromRow.slots[0]);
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

          if (frontBase?.texture && backBase?.texture && underBase) {
            const frontSlot: ImageGlSlotDraw = {
              ...frontBase,
              x: coverGeom.frontRect[0],
              y: coverGeom.frontRect[1],
              width: coverGeom.frontRect[2],
              height: coverGeom.frontRect[3],
              radii: [...coverGeom.frontRadii],
            };
            const backSlot: ImageGlSlotDraw = {
              ...backBase,
              x: coverGeom.backRect[0],
              y: coverGeom.backRect[1],
              width: coverGeom.backRect[2],
              height: coverGeom.backRect[3],
              radii: [...coverGeom.backRadii],
            };
            const underSlot: ImageGlSlotDraw = {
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
              gutterHalfWidthCss: spreadHasGutter ? spreadGutterHalfW : 0,
              paperBackColor: transition.paperBackColor ?? [0.95, 0.94, 0.92],
              coverGeom,
              maskedSingleGeom: null,
              shadowFrontBox: null,
              shadowBackBox: null,
              gutterOpacity: coverGeom.gutterOpacity,
              gutterYRange: null,
            };
          } else {
            rows = buildImageGlSlideRows(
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
            effToSlots = splitImageSlotForWideSpread(toRow.slots[0]);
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
            effFromSlots = splitImageSlotForWideSpread(fromRow.slots[0]);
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
                fromLeft: toImageSlotBox(effFromSlots[0]),
                fromRight: toImageSlotBox(effFromSlots[1]),
                toLeft: toImageSlotBox(effToSlots[0]),
                toRight: toImageSlotBox(effToSlots[1]),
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
            const frontSlot: ImageGlSlotDraw = {
              ...rawFront,
              x: curlFrame.frontBox.x,
              y: curlFrame.frontBox.y,
              width: curlFrame.frontBox.width,
              height: curlFrame.frontBox.height,
            };
            const backSlot: ImageGlSlotDraw = {
              ...rawBack,
              x: curlFrame.backBox.x,
              y: curlFrame.backBox.y,
              width: curlFrame.backBox.width,
              height: curlFrame.backBox.height,
            };
            const underLeft: ImageGlSlotDraw = {
              ...rawUnderLeft,
              x: curlFrame.underLeftBox.x,
              y: curlFrame.underLeftBox.y,
              width: curlFrame.underLeftBox.width,
              height: curlFrame.underLeftBox.height,
              clipBox: curlFrame.underLeftClipBox ?? undefined,
            };
            const underRight: ImageGlSlotDraw = {
              ...rawUnderRight,
              x: curlFrame.underRightBox.x,
              y: curlFrame.underRightBox.y,
              width: curlFrame.underRightBox.width,
              height: curlFrame.underRightBox.height,
              clipBox: curlFrame.underRightClipBox ?? undefined,
            };
            if (frontSlot.texture && backSlot.texture) {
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
                gutterHalfWidthCss: curlFrame.gutterHalfWidthCss,
                paperBackColor: transition.paperBackColor ?? [0.95, 0.94, 0.92],
                coverGeom: null,
                maskedSingleGeom: null,
                shadowFrontBox: curlFrame.shadowFrontBox,
                shadowBackBox: curlFrame.shadowBackBox,
                gutterOpacity: curlFrame.gutterOpacity,
                gutterYRange: curlFrame.gutterYRange,
              };
            } else {
              rows = buildImageGlSlideRows(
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
            if (peelRow.slots.length === 1 && peelRow.slots[0].texture) {
              const maskedSpec =
                fromRow.slots.length === 1 && toRow.slots.length === 1
                  ? buildMaskedSingleCurlSpec(
                      toImageSlotBox(fromRow.slots[0]),
                      toImageSlotBox(toRow.slots[0]),
                      transition.visualDirection,
                      transition.turnDirection
                    )
                  : null;
              const maskedGeom = maskedSpec
                ? computeMaskedSingleCurlFrame(maskedSpec, transition.easedProgress)
                : null;
              const frontSlot: ImageGlSlotDraw = maskedGeom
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
                gutterHalfWidthCss: 0,
                paperBackColor: transition.paperBackColor ?? [0.95, 0.94, 0.92],
                coverGeom: null,
                maskedSingleGeom: maskedGeom,
                shadowFrontBox: maskedGeom ? maskedGeom.underClipBox : null,
                shadowBackBox: null,
                gutterOpacity: 1,
                gutterYRange: null,
              };
            } else {
              rows = buildImageGlSlideRows(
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
        rows = buildImageGlSlideRows(
          fromRow,
          toRow,
          frame.clientWidth,
          transition.visualDirection,
          transition.easedProgress
        );
      }
    }

    const clipDevW = clampValue(Math.round(frame.clientWidth * scaleX), 0, devW);
    const clipDevH = clampValue(Math.round(frame.clientHeight * scaleY), 0, devH);
    if (clipDevW <= 0 || clipDevH <= 0) {
      gl!.clearColor(0, 0, 0, 0);
      gl!.clear(gl!.COLOR_BUFFER_BIT);
      return;
    }

    gl!.clearColor(0, 0, 0, 0);
    gl!.clear(gl!.COLOR_BUFFER_BIT);
    gl!.enable(gl!.SCISSOR_TEST);
    gl!.scissor(0, Math.max(0, devH - clipDevH), clipDevW, clipDevH);
    gl!.bindVertexArray(pipe.paperCurl.quadVao);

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

    const isSlotDrawable = (slot: ImageGlSlotDraw): boolean =>
      slot.texture !== null && slot.width > 0 && slot.height > 0;

    // Pass 1: Border-only Gaussian drop shadow strips around outer page bounds.
    const shadowSigma = (IMAGE_GL_SHADOW_BLUR_PX * 0.5) * radiusScale;
    const shadowOffsetY = IMAGE_GL_SHADOW_OFFSET_Y_PX * scaleY;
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
          const cornerR = IMAGE_GL_CORNER_RADIUS_PX * radiusScale;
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
      gl!.useProgram(pipe.shadowProgram);
      gl!.uniform2f(pipe.shadowCanvasSizeLoc, devW, devH);
      gl!.uniform4f(pipe.shadowUvRectLoc, 0, 0, 1, 1);
      gl!.uniform1f(pipe.shadowSigmaLoc, shadowSigma);
      gl!.uniform1f(pipe.shadowMaxAlphaLoc, IMAGE_GL_SHADOW_ALPHA);

      for (const draw of shadowDraws) {
        gl!.uniform4f(
          pipe.shadowBoxRectLoc,
          draw.boxX,
          draw.boxY + shadowOffsetY,
          draw.boxW,
          draw.boxH
        );
        gl!.uniform4f(
          pipe.shadowRadiiLoc,
          draw.radii[0],
          draw.radii[1],
          draw.radii[2],
          draw.radii[3]
        );
        for (const strip of draw.strips) {
          gl!.uniform4f(pipe.shadowQuadRectLoc, strip.x, strip.y, strip.w, strip.h);
          gl!.drawArrays(gl!.TRIANGLE_STRIP, 0, 4);
        }
      }
    }

    // Pass 2: Flat page quads using the shared `CURL_FLAT_FS` program so resting view,
    // cropped spreads, and 3D Curl share 100% identical sampling, corners, and paper fill.
    let flatProgramActive = false;
    gl!.activeTexture(gl!.TEXTURE0);

    for (const row of rows) {
      for (const slot of row.slots) {
        if (!slot.texture || slot.width <= 0 || slot.height <= 0) continue;
        const sx = slot.x * scaleX;
        const sy = slot.y * scaleY;
        const sw = slot.width * scaleX;
        const sh = slot.height * scaleY;
        const clipBox = slot.clipBox;
        const cbx = clipBox ? clipBox.x * scaleX : sx;
        const cby = clipBox ? clipBox.y * scaleY : sy;
        const cbw = clipBox ? clipBox.width * scaleX : sw;
        const cbh = clipBox ? clipBox.height * scaleY : sh;
        const clamped = computeImageClippedQuadAndUv(
          sx,
          sy,
          sw,
          sh,
          clipBox ? Math.max(0, cbx) : 0,
          clipBox ? Math.max(0, cby) : 0,
          clipBox ? Math.min(clipDevW, cbx + cbw) : clipDevW,
          clipBox ? Math.min(clipDevH, cby + cbh) : clipDevH
        );
        if (!clamped) continue;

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
        setBlend(cornersVisible);

        if (!flatProgramActive) {
          flatProgramActive = true;
          gl!.useProgram(pipe.paperCurl.flatProgram);
          gl!.uniform2f(pipe.paperCurl.flatCanvasSizeLoc, devW, devH);
          gl!.uniform1i(pipe.paperCurl.flatTexLoc, 0);
        }

        const uvSub = slot.uvRect ?? { x: 0, y: 0, w: 1, h: 1 };
        const bg = slot.bgColor ?? [1, 1, 1];
        gl!.bindTexture(gl!.TEXTURE_2D, slot.texture);
        gl!.uniform4f(
          pipe.paperCurl.flatQuadRectLoc,
          clamped.quad.x,
          clamped.quad.y,
          clamped.quad.w,
          clamped.quad.h
        );
        gl!.uniform4f(
          pipe.paperCurl.flatUvRectLoc,
          clamped.uv.x,
          clamped.uv.y,
          clamped.uv.w,
          clamped.uv.h
        );
        gl!.uniform4f(pipe.paperCurl.flatClipRectLoc, cbx, cby, cbw, cbh);
        gl!.uniform4f(
          pipe.paperCurl.flatRadiiLoc,
          devRadii[0],
          devRadii[1],
          devRadii[2],
          devRadii[3]
        );
        gl!.uniform4f(pipe.paperCurl.flatUvSubRectLoc, uvSub.x, uvSub.y, uvSub.w, uvSub.h);
        gl!.uniform3f(pipe.paperCurl.flatBgColorLoc, bg[0], bg[1], bg[2]);
        gl!.drawArrays(gl!.TRIANGLE_STRIP, 0, 4);
      }
    }

    gl!.bindTexture(gl!.TEXTURE_2D, null);

    // Pass 3: Center spine gutter crease across joined spread edges.
    let gutterProgramActive = false;
    for (const row of rows) {
      if (
        !row.isSpread ||
        !row.hasGutter ||
        row.slots.length !== 2 ||
        row.slots[0].texture === null ||
        row.slots[1].texture === null ||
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
          gl!.useProgram(pipe.paperCurl.gutterProgram);
          gl!.uniform2f(pipe.paperCurl.gutterCanvasSizeLoc, devW, devH);
        }

        if (leftClamped) {
          gl!.uniform4f(
            pipe.paperCurl.gutterQuadRectLoc,
            leftClamped.quad.x,
            leftClamped.quad.y,
            leftClamped.quad.w,
            leftClamped.quad.h
          );
          gl!.uniform4f(
            pipe.paperCurl.gutterUvRectLoc,
            leftClamped.uv.x,
            leftClamped.uv.y,
            leftClamped.uv.w,
            leftClamped.uv.h
          );
          gl!.uniform1f(pipe.paperCurl.gutterSeamSideLoc, 1.0 * gOpacity);
          gl!.drawArrays(gl!.TRIANGLE_STRIP, 0, 4);
        }

        if (rightClamped) {
          gl!.uniform4f(
            pipe.paperCurl.gutterQuadRectLoc,
            rightClamped.quad.x,
            rightClamped.quad.y,
            rightClamped.quad.w,
            rightClamped.quad.h
          );
          gl!.uniform4f(
            pipe.paperCurl.gutterUvRectLoc,
            rightClamped.uv.x,
            rightClamped.uv.y,
            rightClamped.uv.w,
            rightClamped.uv.h
          );
          gl!.uniform1f(pipe.paperCurl.gutterSeamSideLoc, -1.0 * gOpacity);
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
      if (underSlot && underSlot.texture !== null) {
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
            gl!.useProgram(pipe.paperCurl.gutterProgram);
            gl!.uniform2f(pipe.paperCurl.gutterCanvasSizeLoc, devW, devH);
          }
          const seamSign = geom.underGutterSide === "left" ? 1.0 : -1.0;
          gl!.uniform4f(
            pipe.paperCurl.gutterQuadRectLoc,
            clamped.quad.x,
            clamped.quad.y,
            clamped.quad.w,
            clamped.quad.h
          );
          gl!.uniform4f(
            pipe.paperCurl.gutterUvRectLoc,
            clamped.uv.x,
            clamped.uv.y,
            clamped.uv.w,
            clamped.uv.h
          );
          gl!.uniform1f(pipe.paperCurl.gutterSeamSideLoc, seamSign * geom.gutterOpacity);
          gl!.drawArrays(gl!.TRIANGLE_STRIP, 0, 4);
        }
      }
    }

    // Pass 4: 3D perspective cone paper-curl pass (analytic `textureGrad` + cast shadow).
    if (activeCurlDraw && activeCurlDraw.frontSlot.texture) {
      const fSlot = activeCurlDraw.frontSlot;
      const bSlot = activeCurlDraw.backSlot;
      const coverGeom = activeCurlDraw.coverGeom;
      const frontTex = fSlot.texture!;
      const backTex = bSlot?.texture ?? frontTex;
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

      drawPaperCurlPass(gl!, pipe.paperCurl, {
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
        frontBgColor: fSlot.bgColor,
        backBgColor: bSlot?.bgColor ?? fSlot.bgColor,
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
      destroyImageGlPipeline(gl!, pipeline);
      gl!.getExtension("WEBGL_lose_context")?.loseContext();
    }
    pipeline = null;
  }

  return {
    isContextLost: () => contextLost || gl.isContextLost(),
    getMaxTextureSize: () => pipeline?.maxTextureSize ?? 4096,
    resize,
    uploadTextureFromSource,
    deleteTexture,
    render,
    clear,
    dispose,
  };
}
