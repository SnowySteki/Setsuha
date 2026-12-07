// Shared parser for the 36-byte binary header + RGBA payload returned by Rust's
// `pdf_render_page` command, used by both `src/pdf-decode-worker.ts` and `src/pdf.ts`.

export const PDF_RENDER_PACKET_HEADER_BYTES = 36;
export const PDF_ZOOM_CACHE_TIERS = [0.5, 1.0, 2.0, 4.0] as const;
export const PDF_ZOOM_SETTLE_QUIET_MS = 140;
export const PDF_ZOOM_POST_SETTLE_MIN_MS = 24;
export const PDF_VIEWPORT_PATCH_TARGET_PIXELS = 11_500_000;
export const PDF_VIEWPORT_PATCH_MAX_MARGIN_FRAC = 0.25;
export const PDF_ZOOM_PREWARM_MIN_SYSTEM_RAM_BYTES = 10 * 1024 * 1024 * 1024;
export const PDF_ZOOM_PREWARM_HIGH_RAM_BYTES = 24 * 1024 * 1024 * 1024;
export const PDF_ZOOM_PREWARM_MEDIUM_SINGLE_PIXELS = 24_000_000;
export const PDF_ZOOM_PREWARM_MEDIUM_SPREAD_PIXELS = 12_000_000;
export const PDF_PINCH_WHEEL_SENSITIVITY = 0.01;

const MIN_PDF_MANUAL_ZOOM = 0.25;
const MAX_PDF_MANUAL_ZOOM = 4.0;
const PDF_ZOOM_DOWNSCALE_REUSE_RATIO = 2.5;

export interface PdfViewportClipRect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/**
 * Picks the smallest zoom cache tier (`[0.5, 1.0, 2.0, 4.0]`) within the 2.5x downscale reuse
 * limit and compact `maxFullPixels` ceiling so Fit–200% stays warm without giant canvases.
 */
export function computePdfZoomCacheTierScale(
  pageWidth: number,
  pageHeight: number,
  targetCssScale: number,
  dpr: number,
  maxFullPixels: number
): number {
  const safeW = Math.max(1, pageWidth);
  const safeH = Math.max(1, pageHeight);
  const safeDpr = Math.max(0.5, dpr);
  const hasMaxFullPixels = Number.isFinite(maxFullPixels) && maxFullPixels > 0;
  const fullDevicePixels = safeW * targetCssScale * safeDpr * (safeH * targetCssScale * safeDpr);
  if (hasMaxFullPixels && fullDevicePixels > maxFullPixels) {
    return targetCssScale;
  }

  const basePixels = Math.max(1, safeW * safeH * safeDpr * safeDpr);
  const maxFullScale = hasMaxFullPixels
    ? Math.sqrt(maxFullPixels / basePixels)
    : MAX_PDF_MANUAL_ZOOM;

  let desiredTier: number;
  if (targetCssScale > 2.0) {
    desiredTier = 4.0;
  } else if (targetCssScale >= 2.0 / PDF_ZOOM_DOWNSCALE_REUSE_RATIO) {
    desiredTier = 2.0;
  } else if (targetCssScale >= 1.0 / PDF_ZOOM_DOWNSCALE_REUSE_RATIO) {
    desiredTier = 1.0;
  } else {
    desiredTier = 0.5;
  }

  const safeMaxFullScale = hasMaxFullPixels
    ? Math.max(targetCssScale, maxFullScale * 0.999)
    : MAX_PDF_MANUAL_ZOOM;
  const clamped = Math.min(desiredTier, safeMaxFullScale);
  return Math.max(MIN_PDF_MANUAL_ZOOM, Math.min(MAX_PDF_MANUAL_ZOOM, clamped));
}

/**
 * Computes the background prewarm zoom scale for the active page so zooming up to 400%
 * hits GPU VRAM cleanly without blocking Low-RAM machines or wasting work near Fit size.
 */
export function computePdfCurrentPagePrewarmScale(params: {
  pageWidth: number;
  pageHeight: number;
  fitScale: number;
  dpr: number;
  maxFullPixels: number;
  systemRamBytes: number;
  isSpread: boolean;
}): number | null {
  if (
    !Number.isFinite(params.pageWidth) ||
    params.pageWidth <= 0 ||
    !Number.isFinite(params.pageHeight) ||
    params.pageHeight <= 0 ||
    !Number.isFinite(params.fitScale) ||
    params.fitScale <= 0 ||
    !Number.isFinite(params.dpr) ||
    params.dpr <= 0 ||
    !Number.isFinite(params.maxFullPixels) ||
    params.maxFullPixels <= 0
  ) {
    return null;
  }
  if (
    Number.isFinite(params.systemRamBytes) &&
    params.systemRamBytes > 0 &&
    params.systemRamBytes <= PDF_ZOOM_PREWARM_MIN_SYSTEM_RAM_BYTES
  ) {
    return null;
  }

  const isHighRam =
    Number.isFinite(params.systemRamBytes) &&
    params.systemRamBytes >= PDF_ZOOM_PREWARM_HIGH_RAM_BYTES;
  const targetPixelsCap = isHighRam
    ? params.maxFullPixels
    : Math.min(
        params.maxFullPixels,
        params.isSpread
          ? PDF_ZOOM_PREWARM_MEDIUM_SPREAD_PIXELS
          : PDF_ZOOM_PREWARM_MEDIUM_SINGLE_PIXELS
      );

  const safeW = Math.max(1, params.pageWidth);
  const safeH = Math.max(1, params.pageHeight);
  const safeDpr = Math.max(0.5, params.dpr);
  const basePixels = Math.max(1, safeW * safeH * safeDpr * safeDpr);
  const maxFullScale = Math.sqrt(targetPixelsCap / basePixels) * 0.999;
  const prewarmScale = Math.max(MIN_PDF_MANUAL_ZOOM, Math.min(MAX_PDF_MANUAL_ZOOM, maxFullScale));
  if (prewarmScale <= params.fitScale * 1.15) {
    return null;
  }
  return prewarmScale;
}

/** Scales zoom smoothly and exponentially from touchpad pinch `deltaY` input. */
export function computeContinuousPinchZoom(
  currentScale: number,
  deltaY: number,
  minScale = MIN_PDF_MANUAL_ZOOM,
  maxScale = MAX_PDF_MANUAL_ZOOM
): number {
  const safeMin = Number.isFinite(minScale) && minScale > 0 ? minScale : MIN_PDF_MANUAL_ZOOM;
  const safeMax = Number.isFinite(maxScale) && maxScale >= safeMin ? maxScale : MAX_PDF_MANUAL_ZOOM;
  const safeCurr = Number.isFinite(currentScale) && currentScale > 0 ? currentScale : 1.0;
  if (!Number.isFinite(deltaY) || deltaY === 0) {
    return Math.max(safeMin, Math.min(safeMax, safeCurr));
  }
  const scaled = safeCurr * Math.exp(-deltaY * PDF_PINCH_WHEEL_SENSITIVITY);
  if (!Number.isFinite(scaled)) {
    return Math.max(safeMin, Math.min(safeMax, safeCurr));
  }
  return Math.max(safeMin, Math.min(safeMax, scaled));
}

/** Distinguishes discrete mouse-wheel Ctrl+scroll ticks from fine touchpad pinch events. */
export function isDiscreteCtrlWheelEvent(deltaMode: number, normalizedDeltaY: number): boolean {
  if (deltaMode !== 0) return true;
  if (!Number.isFinite(normalizedDeltaY)) return false;
  return Number.isInteger(normalizedDeltaY) && Math.abs(normalizedDeltaY) >= 48;
}

/** Computes touch-pinch finger span and screen-space midpoint for 1:1 anchored zooming. */
export function computeTwoFingerPinchMetrics(
  p1: { x: number; y: number },
  p2: { x: number; y: number }
): { distance: number; centerX: number; centerY: number } {
  const dx = p2.x - p1.x;
  const dy = p2.y - p1.y;
  return {
    distance: Math.hypot(dx, dy),
    centerX: (p1.x + p2.x) * 0.5,
    centerY: (p1.y + p2.y) * 0.5,
  };
}

/** Computes the clamped target zoom scale from a two-finger touchscreen pinch ratio. */
export function computeTouchPinchTargetScale(
  startScale: number,
  startDistance: number,
  currentDistance: number,
  minScale = MIN_PDF_MANUAL_ZOOM,
  maxScale = MAX_PDF_MANUAL_ZOOM
): number {
  const safeMin = Number.isFinite(minScale) && minScale > 0 ? minScale : MIN_PDF_MANUAL_ZOOM;
  const safeMax = Number.isFinite(maxScale) && maxScale >= safeMin ? maxScale : MAX_PDF_MANUAL_ZOOM;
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

/** Waits until the zoom glide settles plus a brief quiet window after the last zoom input. */
export function computePdfZoomSettleDelayMs(elapsedSinceLastZoomMs: number): number {
  const safeElapsed =
    Number.isFinite(elapsedSinceLastZoomMs) && elapsedSinceLastZoomMs > 0
      ? elapsedSinceLastZoomMs
      : 0;
  return Math.max(
    PDF_ZOOM_POST_SETTLE_MIN_MS,
    Math.ceil(PDF_ZOOM_SETTLE_QUIET_MS - safeElapsed)
  );
}

/**
 * Sizes viewport patch edge overscan dynamically to keep sharpened overlays near
 * `targetPixels` on 4K (~10.7% cushion) while clamping to `25%` on smaller displays
 * and `0` on 5K+ screens so native 1:1 sharpness stays lightweight.
 */
export function computeViewportPatchMarginFrac(
  viewportCssWidth: number,
  viewportCssHeight: number,
  dpr: number,
  targetPixels = PDF_VIEWPORT_PATCH_TARGET_PIXELS
): number {
  const safeW = Math.max(1, viewportCssWidth);
  const safeH = Math.max(1, viewportCssHeight);
  const safeDpr = Math.max(0.5, dpr);
  const visibleDevicePixels = safeW * safeH * safeDpr * safeDpr;
  if (!Number.isFinite(visibleDevicePixels) || visibleDevicePixels <= 0) {
    return 0.1;
  }
  if (!Number.isFinite(targetPixels) || targetPixels <= 0) {
    return 0;
  }
  if (visibleDevicePixels >= targetPixels) {
    return 0;
  }
  const linearFactor = Math.sqrt(targetPixels / visibleDevicePixels);
  const rawMargin = (linearFactor - 1) / 2;
  return Math.max(0, Math.min(PDF_VIEWPORT_PATCH_MAX_MARGIN_FRAC, rawMargin));
}

/** Returns true when `renderedClip` completely covers `visibleClip` within `epsilon`. */
export function isViewportClipCovered(
  renderedClip: PdfViewportClipRect | null | undefined,
  visibleClip: PdfViewportClipRect,
  epsilon = 0.002
): boolean {
  if (!renderedClip) return false;
  return (
    renderedClip.x0 <= visibleClip.x0 + epsilon &&
    renderedClip.y0 <= visibleClip.y0 + epsilon &&
    renderedClip.x1 >= visibleClip.x1 - epsilon &&
    renderedClip.y1 >= visibleClip.y1 - epsilon
  );
}

export interface PdfFitCacheRank {
  isBehindTail: 0 | 1;
  dist: number;
  isBehind: 0 | 1;
}

/**
 * Ranks a PDF page for Fit cache retention: nearby ahead pages and immediate behind
 * pages (`-1`, `-2`) rank highest, while stale behind-tail pages (`> 2` behind) rank lowest.
 */
export function computePdfFitCacheRank(
  pageIndex: number,
  currentPageIndex: number,
  turnDirection: 1 | -1
): PdfFitCacheRank {
  const delta = pageIndex - currentPageIndex;
  const dist = Math.abs(delta);
  const isBehind: 0 | 1 = delta * turnDirection < 0 ? 1 : 0;
  const isBehindTail: 0 | 1 = isBehind === 1 && dist > 2 ? 1 : 0;
  return { isBehindTail, dist, isBehind };
}

/** Compares two Fit cache ranks (`< 0` means keep `a` over `b`; `> 0` means evict `a` before `b`). */
export function comparePdfFitCachePriority(a: PdfFitCacheRank, b: PdfFitCacheRank): number {
  if (a.isBehindTail !== b.isBehindTail) {
    return a.isBehindTail - b.isBehindTail;
  }
  if (a.dist !== b.dist) {
    return a.dist - b.dist;
  }
  return a.isBehind - b.isBehind;
}

/** Selects the lowest-priority cached Fit page to evict, protecting active/displayed pages first. */
export function selectPdfFitEvictionVictim(
  cachedPages: Iterable<number>,
  protectedPages: ReadonlySet<number>,
  currentPageIndex: number,
  turnDirection: 1 | -1
): number | undefined {
  const pickVictim = (skipProtected: boolean): number | undefined => {
    let victimPage: number | undefined;
    let victimRank: PdfFitCacheRank | null = null;
    for (const page of cachedPages) {
      if (skipProtected && protectedPages.has(page)) continue;
      const rank = computePdfFitCacheRank(page, currentPageIndex, turnDirection);
      if (victimRank === null || comparePdfFitCachePriority(rank, victimRank) > 0) {
        victimPage = page;
        victimRank = rank;
      }
    }
    return victimPage;
  };
  return pickVictim(true) ?? pickVictim(false);
}

export interface PdfFitCachedEntryInfo {
  pageIndex: number;
  byteSize: number;
}

/**
 * Checks whether `candidatePage` fits or can displace only strictly lower-priority cached
 * pages without breaking either the count or byte cap (preventing mixed-size thrashing).
 */
export function canPdfFitCandidateDisplace(params: {
  candidatePage: number;
  candidateBytes: number;
  cachedEntries: Iterable<PdfFitCachedEntryInfo>;
  protectedPages: ReadonlySet<number>;
  inFlightCount: number;
  inFlightBytes: number;
  maxPages: number;
  maxBytes: number;
  currentPageIndex: number;
  turnDirection: 1 | -1;
}): boolean {
  const safeInFlightCount = Number.isFinite(params.inFlightCount)
    ? Math.max(0, Math.floor(params.inFlightCount))
    : 0;
  const safeInFlightBytes = Number.isFinite(params.inFlightBytes)
    ? Math.max(0, params.inFlightBytes)
    : 0;
  const safeCandidateBytes = Number.isFinite(params.candidateBytes)
    ? Math.max(0, params.candidateBytes)
    : 0;
  const safeMaxPages = Number.isFinite(params.maxPages) ? Math.max(1, Math.floor(params.maxPages)) : 1;
  const safeMaxBytes = Number.isFinite(params.maxBytes) ? Math.max(1, params.maxBytes) : 1;

  let totalCachedCount = 0;
  let totalCachedBytes = 0;
  const evictable: Array<{ rank: PdfFitCacheRank; byteSize: number }> = [];
  for (const entry of params.cachedEntries) {
    const entryBytes = Number.isFinite(entry.byteSize) ? Math.max(0, entry.byteSize) : 0;
    totalCachedCount += 1;
    totalCachedBytes += entryBytes;
    if (params.protectedPages.has(entry.pageIndex)) continue;
    evictable.push({
      rank: computePdfFitCacheRank(entry.pageIndex, params.currentPageIndex, params.turnDirection),
      byteSize: entryBytes,
    });
  }

  let neededCount = totalCachedCount + safeInFlightCount + 1;
  let neededBytes = totalCachedBytes + safeInFlightBytes + safeCandidateBytes;
  if (neededCount <= safeMaxPages && neededBytes <= safeMaxBytes) {
    return true;
  }

  evictable.sort((a, b) => comparePdfFitCachePriority(b.rank, a.rank));
  const candidateRank = computePdfFitCacheRank(
    params.candidatePage,
    params.currentPageIndex,
    params.turnDirection
  );

  for (const victim of evictable) {
    // Stop before evicting any cached page ranked equal to or higher than the candidate.
    if (comparePdfFitCachePriority(candidateRank, victim.rank) >= 0) {
      return false;
    }
    neededCount -= 1;
    neededBytes -= victim.byteSize;
    if (neededCount <= safeMaxPages && neededBytes <= safeMaxBytes) {
      return true;
    }
  }

  return false;
}

export interface PdfPacketPageDimensions {
  width: number;
  height: number;
}

export interface DecodedRenderPacket {
  bitmap: ImageBitmap;
  width: number;
  height: number;
  fullWidth: number;
  fullHeight: number;
  pageDims: PdfPacketPageDimensions;
  cssScale: number;
  px0: number;
  py0: number;
  byteSize: number;
}

export interface ParsedPdfPacketHeader {
  width: number;
  height: number;
  fullWidth: number;
  fullHeight: number;
  pageDims: PdfPacketPageDimensions;
  cssScale: number;
  px0: number;
  py0: number;
  byteSize: number;
  pixelByteOffset: number;
}

/**
 * Sanitizes external `<a href>` URIs extracted from PDF links so only `http:`, `https:`,
 * and `mailto:` links without control characters are exposed in the DOM.
 */
export function sanitizePdfLinkHref(rawUri?: string | null): string {
  if (typeof rawUri !== "string") {
    return "#";
  }
  const trimmed = rawUri.trim();
  if (!trimmed || /[\u0000-\u001f\u007f]/.test(trimmed)) {
    return "#";
  }
  return /^(https?:|mailto:)/i.test(trimmed) ? trimmed : "#";
}

/**
 * Validates and reads the 36-byte header of a binary PDF render packet from Rust
 * without creating an `ImageBitmap`, so WebGL2 can upload pixels directly to the GPU.
 */
export function parsePdfRenderPacketHeader(raw: ArrayBuffer): ParsedPdfPacketHeader | null {
  if (raw.byteLength < PDF_RENDER_PACKET_HEADER_BYTES) {
    return null;
  }

  const view = new DataView(raw);
  const width = view.getUint32(0, true);
  const height = view.getUint32(4, true);
  const fullWidth = view.getUint32(8, true);
  const fullHeight = view.getUint32(12, true);
  const pageWidth = view.getFloat32(16, true);
  const pageHeight = view.getFloat32(20, true);
  const cssScale = view.getFloat32(24, true);
  const px0 = view.getUint32(28, true);
  const py0 = view.getUint32(32, true);

  const byteSize = width * height * 4;
  if (
    width === 0 ||
    height === 0 ||
    !Number.isFinite(pageWidth) ||
    !Number.isFinite(pageHeight) ||
    pageWidth <= 0 ||
    pageHeight <= 0 ||
    raw.byteLength < PDF_RENDER_PACKET_HEADER_BYTES + byteSize
  ) {
    return null;
  }

  return {
    width,
    height,
    fullWidth,
    fullHeight,
    pageDims: { width: pageWidth, height: pageHeight },
    cssScale,
    px0,
    py0,
    byteSize,
    pixelByteOffset: PDF_RENDER_PACKET_HEADER_BYTES,
  };
}

/** Parses one binary PDF render packet from Rust and decodes its pixels into an ImageBitmap. */
export async function decodePdfRenderPacket(
  raw: ArrayBuffer
): Promise<DecodedRenderPacket | null> {
  const header = parsePdfRenderPacketHeader(raw);
  if (!header) {
    return null;
  }

  const rgba = new Uint8ClampedArray(raw, header.pixelByteOffset, header.byteSize);
  const bitmap = await createImageBitmap(new ImageData(rgba, header.width, header.height));

  return {
    bitmap,
    width: header.width,
    height: header.height,
    fullWidth: header.fullWidth,
    fullHeight: header.fullHeight,
    pageDims: header.pageDims,
    cssScale: header.cssScale,
    px0: header.px0,
    py0: header.py0,
    byteSize: header.byteSize,
  };
}
