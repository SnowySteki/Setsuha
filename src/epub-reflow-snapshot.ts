// Fast Canvas 2D visible-page rasterizer for reflowable EPUB curl turns.
// Snapshots only the active column slice(s) using already-loaded iframe `@font-face`
// fonts and decoded images, then shrinks temporary canvases immediately after WebGL2 upload.
// Pure math and formatting helpers avoid DOM globals so Node tests can import directly.

import type { ReflowSlotMetrics } from "./epub-reflow-layout.ts";
import { parseCssObjectPosition } from "./paper-curl-gl.ts";

const DEFAULT_MAX_SNAPSHOT_DIM = 4096;
const DEFAULT_SNAPSHOT_BUDGET_MS = 40;
const SKIP_TAG_NAMES = new Set([
  "SCRIPT",
  "STYLE",
  "NOSCRIPT",
  "TEMPLATE",
  "HEAD",
  "META",
  "LINK",
  "TITLE",
]);
const SVG_VECTOR_SELECTOR =
  "path, polygon, polyline, circle, ellipse, rect, line, text, use";

export interface ReflowPageCanvasLayout {
  xCss: number;
  yCss: number;
  widthCss: number;
  heightCss: number;
  contentOriginX: number;
  contentOriginY: number;
  radiiCss: [number, number, number, number];
}

export interface ObjectFitDrawRect {
  sx: number;
  sy: number;
  sw: number;
  sh: number;
  dx: number;
  dy: number;
  dw: number;
  dh: number;
}

export interface ReflowPageSnapshotOptions {
  doc: Document;
  colStartX: number;
  colWidth: number;
  colHeight: number;
  pageWidthCss: number;
  pageHeightCss: number;
  contentOriginX: number;
  contentOriginY: number;
  paperBgCss: string;
  dpr: number;
  maxCanvasDim?: number;
  timeBudgetMs?: number;
}

/**
 * Normalizes HTML/XHTML element tag names uppercase using `localName` first so
 * lowercase `application/xhtml+xml` elements (`img`, `svg`, `li`, `ol`) match consistently.
 */
export function normalizeElementTagName(el: { localName?: string; tagName?: string }): string {
  return (el.localName || el.tagName || "").toUpperCase();
}

/**
 * Returns `true` for CSS writing modes (such as vertical CJK) that Canvas 2D
 * horizontal `fillText` cannot reproduce accurately, triggering DOM curl fallback.
 */
export function isSnapshotUnsupportedStyle(writingMode: string | null | undefined): boolean {
  const norm = (writingMode ?? "").trim().toLowerCase();
  return norm.startsWith("vertical") || norm.startsWith("sideways");
}

/**
 * Builds a Canvas 2D `ctx.font` descriptor matching CSS computed typography fields.
 */
export function buildCanvasFontString(style: {
  fontStyle?: string;
  fontVariant?: string;
  fontWeight?: string;
  fontSize?: string;
  fontFamily?: string;
}): string {
  const rawStyle = (style.fontStyle ?? "").trim().toLowerCase();
  const fontStyle = rawStyle === "italic" || rawStyle === "oblique" ? rawStyle : "";

  const rawVariant = (style.fontVariant ?? "").trim().toLowerCase();
  const fontVariant = rawVariant === "small-caps" ? "small-caps" : "";

  const cleanWeight = (style.fontWeight ?? "400").replace(/[\u0000-\u001f\u007f;{}]/g, "").trim();
  const fontWeight = cleanWeight || "400";

  const cleanSize = (style.fontSize ?? "18px").replace(/[\u0000-\u001f\u007f;{}]/g, "").trim();
  const fontSize = cleanSize || "18px";

  const cleanFamily = (style.fontFamily ?? "serif")
    .replace(/[\u0000-\u001f\u007f;{}]/g, "")
    .trim();
  const fontFamily = cleanFamily || "serif";

  return [fontStyle, fontVariant, fontWeight, fontSize, fontFamily].filter(Boolean).join(" ");
}

/** Applies CSS `text-transform` rules before painting text tokens. */
export function applyCssTextTransform(
  text: string,
  transform: string | null | undefined
): string {
  const norm = (transform ?? "").trim().toLowerCase();
  if (norm === "uppercase") return text.toLocaleUpperCase();
  if (norm === "lowercase") return text.toLocaleLowerCase();
  if (norm === "capitalize") {
    return text.replace(/(^|[\s\u00A0(\["“‘\-/])([^\s\u00A0])/g, (_, sep: string, ch: string) => {
      return `${sep}${ch.toLocaleUpperCase()}`;
    });
  }
  return text;
}

/**
 * Splits a DOM `Text` node string into contiguous non-whitespace word/token spans
 * preserving exact UTF-16 `start` / `end` offsets for `Range.setStart`/`setEnd`.
 */
export function splitTextIntoPaintTokens(
  text: string
): Array<{ start: number; end: number; text: string }> {
  const tokens: Array<{ start: number; end: number; text: string }> = [];
  const re = /\S+/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(text)) !== null) {
    tokens.push({
      start: match.index,
      end: match.index + match[0].length,
      text: match[0],
    });
  }
  return tokens;
}

/**
 * Computes Canvas `alphabetic` baseline Y aligned cleanly inside an inline `DOMRect`
 * using the loaded font's ascent/descent metrics (falling back when unavailable).
 */
export function resolveInlineBaselineY(
  rectTop: number,
  rectHeight: number,
  fontAscent: number,
  fontDescent: number
): number {
  if (
    Number.isFinite(fontAscent) &&
    Number.isFinite(fontDescent) &&
    fontAscent > 0 &&
    fontDescent >= 0
  ) {
    const lead = (rectHeight - (fontAscent + fontDescent)) * 0.5;
    const raw = rectTop + lead + fontAscent;
    return Math.max(rectTop, Math.min(rectTop + Math.max(0, rectHeight), raw));
  }
  return rectTop + Math.max(0, rectHeight) * 0.8;
}

/**
 * Computes source/destination draw rectangles honoring CSS `object-fit` and `object-position`.
 */
export function computeObjectFitDrawRect(options: {
  boxX: number;
  boxY: number;
  boxW: number;
  boxH: number;
  natW: number;
  natH: number;
  objectFit?: string | null;
  objectPosition?: string | null;
}): ObjectFitDrawRect | null {
  const { boxX, boxY, boxW, boxH, natW, natH } = options;
  if (
    !Number.isFinite(boxW) ||
    !Number.isFinite(boxH) ||
    !Number.isFinite(natW) ||
    !Number.isFinite(natH) ||
    boxW <= 0 ||
    boxH <= 0 ||
    natW <= 0 ||
    natH <= 0
  ) {
    return null;
  }

  let fit = (options.objectFit ?? "fill").trim().toLowerCase();
  if (fit === "scale-down") {
    fit = natW <= boxW && natH <= boxH ? "none" : "contain";
  }

  const [posX, posY] = parseCssObjectPosition(options.objectPosition);

  if (fit === "fill") {
    return { sx: 0, sy: 0, sw: natW, sh: natH, dx: boxX, dy: boxY, dw: boxW, dh: boxH };
  }

  if (fit === "contain") {
    const scale = Math.min(boxW / natW, boxH / natH);
    const dw = natW * scale;
    const dh = natH * scale;
    return {
      sx: 0,
      sy: 0,
      sw: natW,
      sh: natH,
      dx: boxX + (boxW - dw) * posX,
      dy: boxY + (boxH - dh) * posY,
      dw,
      dh,
    };
  }

  if (fit === "cover") {
    const scale = Math.max(boxW / natW, boxH / natH);
    const sw = Math.min(natW, boxW / scale);
    const sh = Math.min(natH, boxH / scale);
    const sx = (natW - sw) * posX;
    const sy = (natH - sh) * posY;
    return { sx, sy, sw, sh, dx: boxX, dy: boxY, dw: boxW, dh: boxH };
  }

  if (fit === "none") {
    const visW = Math.min(boxW, natW);
    const visH = Math.min(boxH, natH);
    const sx = natW > boxW ? (natW - boxW) * posX : 0;
    const sy = natH > boxH ? (natH - boxH) * posY : 0;
    const dx = boxW > natW ? boxX + (boxW - natW) * posX : boxX;
    const dy = boxH > natH ? boxY + (boxH - natH) * posY : boxY;
    return { sx, sy, sw: visW, sh: visH, dx, dy, dw: visW, dh: visH };
  }

  return { sx: 0, sy: 0, sw: natW, sh: natH, dx: boxX, dy: boxY, dw: boxW, dh: boxH };
}

/**
 * Resolves full-height paper geometry inside `glHostEl` for a left, right, or single reflow page.
 */
export function computeReflowPageCanvasLayout(options: {
  side: "left" | "right" | "center";
  sheetX: number;
  sheetY: number;
  sheetW: number;
  sheetH: number;
  metrics: ReflowSlotMetrics;
  slotLeftPx?: number;
}): ReflowPageCanvasLayout {
  const { side, sheetX, sheetY, sheetW, sheetH, metrics, slotLeftPx } = options;
  const spineX = metrics.twoPage
    ? metrics.offsetLeft + metrics.slotWidth
    : Math.round(sheetW * 0.5);

  if (side === "left") {
    return {
      xCss: sheetX,
      yCss: sheetY,
      widthCss: Math.max(1, spineX),
      heightCss: Math.max(1, sheetH),
      contentOriginX: metrics.offsetLeft,
      contentOriginY: metrics.marginY,
      radiiCss: [4, 0, 0, 4],
    };
  }

  if (side === "right") {
    return {
      xCss: sheetX + spineX,
      yCss: sheetY,
      widthCss: Math.max(1, sheetW - spineX),
      heightCss: Math.max(1, sheetH),
      contentOriginX: 0,
      contentOriginY: metrics.marginY,
      radiiCss: [0, 4, 4, 0],
    };
  }

  return {
    xCss: sheetX,
    yCss: sheetY,
    widthCss: Math.max(1, sheetW),
    heightCss: Math.max(1, sheetH),
    contentOriginX: slotLeftPx ?? metrics.offsetLeft,
    contentOriginY: metrics.marginY,
    radiiCss: [4, 4, 4, 4],
  };
}

/** Releases temporary snapshot canvas backing buffers immediately after WebGL2 upload. */
export function releaseSnapshotCanvases(canvases: readonly HTMLCanvasElement[]): void {
  for (const canvas of canvases) {
    try {
      canvas.width = 1;
      canvas.height = 1;
    } catch {
      // Ignore cleanup errors on already-released canvases.
    }
  }
}

function parseCssPx(raw: string | null | undefined): number {
  const parsed = Number.parseFloat(raw ?? "");
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

function isCssColorVisible(raw: string | null | undefined): boolean {
  if (!raw || raw === "transparent") return false;
  const match = raw.match(
    /rgba?\(\s*[\d.]+\s*,\s*[\d.]+\s*,\s*[\d.]+(?:\s*,\s*([\d.]+))?\s*\)/i
  );
  if (!match) return false;
  if (match[1] === undefined) return true;
  const alpha = Number(match[1]);
  return Number.isFinite(alpha) && alpha > 0.005;
}

function fillRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  radii: [number, number, number, number]
): void {
  const maxR = Math.min(w, h) * 0.5;
  const clamped: [number, number, number, number] = [
    Math.min(maxR, Math.max(0, radii[0])),
    Math.min(maxR, Math.max(0, radii[1])),
    Math.min(maxR, Math.max(0, radii[2])),
    Math.min(maxR, Math.max(0, radii[3])),
  ];
  ctx.beginPath();
  if (
    typeof ctx.roundRect === "function" &&
    (clamped[0] > 0.5 || clamped[1] > 0.5 || clamped[2] > 0.5 || clamped[3] > 0.5)
  ) {
    ctx.roundRect(x, y, w, h, clamped);
  } else {
    ctx.rect(x, y, w, h);
  }
}

interface DecorationState {
  underlineColor: string | null;
  lineThroughColor: string | null;
}

/**
 * Snapshots a single visible reflowable column into a fresh `HTMLCanvasElement` created inside
 * the iframe's own `Document` so embedded `@font-face` fonts and decoded `<img>` assets draw
 * directly at full crispness. Returns `null` when unsupported content or time budget requires
 * falling back to the DOM curl.
 */
export function captureReflowPageCanvas(
  options: ReflowPageSnapshotOptions
): HTMLCanvasElement | null {
  const {
    doc,
    colStartX,
    colWidth,
    colHeight,
    pageWidthCss,
    pageHeightCss,
    contentOriginX,
    contentOriginY,
    paperBgCss,
    dpr,
    maxCanvasDim = DEFAULT_MAX_SNAPSHOT_DIM,
    timeBudgetMs = DEFAULT_SNAPSHOT_BUDGET_MS,
  } = options;

  const view = doc.defaultView;
  const body = doc.body;
  if (!view || !body) return null;

  const rootStyle = view.getComputedStyle(doc.documentElement);
  const bodyStyle = view.getComputedStyle(body);
  if (
    isSnapshotUnsupportedStyle(rootStyle.writingMode) ||
    isSnapshotUnsupportedStyle(bodyStyle.writingMode)
  ) {
    return null;
  }

  const safeW = Math.max(1, pageWidthCss);
  const safeH = Math.max(1, pageHeightCss);
  const baseDpr = Number.isFinite(dpr) && dpr > 0 ? dpr : 1;
  const maxScale = Math.min(maxCanvasDim / safeW, maxCanvasDim / safeH);
  const scale = Math.max(0.25, Math.min(baseDpr, maxScale));
  const pxW = Math.max(1, Math.round(safeW * scale));
  const pxH = Math.max(1, Math.round(safeH * scale));

  const canvas = (
    typeof doc.createElementNS === "function"
      ? doc.createElementNS("http://www.w3.org/1999/xhtml", "canvas")
      : doc.createElement("canvas")
  ) as HTMLCanvasElement;
  canvas.width = pxW;
  canvas.height = pxH;
  const ctx = canvas.getContext("2d", { alpha: false });
  if (!ctx) {
    releaseSnapshotCanvases([canvas]);
    return null;
  }

  const abort = (): null => {
    releaseSnapshotCanvases([canvas]);
    return null;
  };

  try {
    const startMs = performance.now();
    ctx.setTransform(pxW / safeW, 0, 0, pxH / safeH, 0, 0);
    ctx.fillStyle = paperBgCss;
    ctx.fillRect(0, 0, safeW, safeH);

    // Clip all inner column rendering cleanly to the visible margin box.
    ctx.save();
    ctx.beginPath();
    ctx.rect(contentOriginX, contentOriginY, Math.max(1, colWidth), Math.max(1, colHeight));
    ctx.clip();

    const colTopY = doc.documentElement.getBoundingClientRect().top;
    const colEndX = colStartX + colWidth;
    const toLocalX = (x: number): number => contentOriginX + (x - colStartX);
    const toLocalY = (y: number): number => contentOriginY + (y - colTopY);

    // Pass 1: Search highlights under text (CSS Custom Highlight API).
    const cssHighlights = (
      view as Window & {
        CSS?: { highlights?: Map<string, Iterable<Range>> };
      }
    ).CSS?.highlights;
    if (cssHighlights) {
      const paintHighlightSet = (name: string, fill: string): void => {
        const hl = cssHighlights.get(name);
        if (!hl) return;
        ctx.fillStyle = fill;
        for (const hlRange of hl) {
          const rects = hlRange.getClientRects();
          for (let i = 0; i < rects.length; i += 1) {
            const r = rects[i];
            if (r.width <= 0 || r.height <= 0) continue;
            if (r.right < colStartX - 1 || r.left > colEndX + 1) continue;
            ctx.fillRect(toLocalX(r.left), toLocalY(r.top), r.width, r.height);
          }
        }
      };
      paintHighlightSet("setsuha-search", "rgba(255, 212, 59, 0.42)");
      paintHighlightSet("setsuha-search-active", "rgba(255, 146, 43, 0.62)");
    }

    const workRange = doc.createRange();
    const fontMetricsCache = new Map<string, { ascent: number; descent: number }>();
    const ctxWithSpacing = ctx as CanvasRenderingContext2D & { letterSpacing?: string };
    let nodeSteps = 0;

    const checkBudgetExceeded = (): boolean => {
      nodeSteps += 1;
      return (nodeSteps & 63) === 0 && performance.now() - startMs > timeBudgetMs;
    };

    const getFontMetrics = (fontStr: string): { ascent: number; descent: number } => {
      const cached = fontMetricsCache.get(fontStr);
      if (cached) return cached;
      ctx.font = fontStr;
      const m = ctx.measureText("Hg");
      const entry = {
        ascent: m.fontBoundingBoxAscent || m.actualBoundingBoxAscent || 0,
        descent: m.fontBoundingBoxDescent || m.actualBoundingBoxDescent || 0,
      };
      fontMetricsCache.set(fontStr, entry);
      return entry;
    };

    const setCanvasLetterSpacing = (letterSpacingCss: string): void => {
      if (typeof ctxWithSpacing.letterSpacing !== "string") return;
      try {
        ctxWithSpacing.letterSpacing =
          letterSpacingCss && letterSpacingCss !== "normal" ? letterSpacingCss : "0px";
      } catch {
        ctxWithSpacing.letterSpacing = "0px";
      }
    };

    const drawTextRunWithDecorations = (
      text: string,
      xCss: number,
      yTopCss: number,
      wCss: number,
      hCss: number,
      fm: { ascent: number; descent: number },
      fillColor: string,
      deco: DecorationState
    ): void => {
      const localX = toLocalX(xCss);
      const baselineY = toLocalY(resolveInlineBaselineY(yTopCss, hCss, fm.ascent, fm.descent));
      ctx.fillStyle = fillColor;
      ctx.fillText(text, localX, baselineY);
      const thickness = Math.max(1, hCss * 0.065);
      if (deco.underlineColor) {
        ctx.fillStyle = deco.underlineColor;
        const underY = baselineY + Math.max(1.2, (fm.descent || hCss * 0.16) * 0.45);
        ctx.fillRect(localX, underY, wCss, thickness);
      }
      if (deco.lineThroughColor) {
        ctx.fillStyle = deco.lineThroughColor;
        const strikeY = toLocalY(yTopCss + hCss * 0.52);
        ctx.fillRect(localX, strikeY, wCss, thickness);
      }
    };

    const paintTextNode = (
      textNode: Text,
      style: CSSStyleDeclaration,
      deco: DecorationState
    ): boolean => {
      const raw = textNode.data;
      if (!raw || !raw.trim()) return true;

      workRange.selectNodeContents(textNode);
      const uRect = workRange.getBoundingClientRect();
      if (
        (uRect.width <= 0 && uRect.height <= 0) ||
        uRect.right < colStartX - 2 ||
        uRect.left > colEndX + 2
      ) {
        return true;
      }

      const fontStr = buildCanvasFontString(style);
      const fm = getFontMetrics(fontStr);
      ctx.font = fontStr;
      ctx.textBaseline = "alphabetic";
      ctx.textAlign = "left";
      setCanvasLetterSpacing(style.letterSpacing);

      const textColor = style.color || "#1b1b1b";
      const tokens = splitTextIntoPaintTokens(raw);
      for (const tok of tokens) {
        if (checkBudgetExceeded()) return false;
        workRange.setStart(textNode, tok.start);
        workRange.setEnd(textNode, tok.end);
        const rects = workRange.getClientRects();
        if (rects.length === 0) continue;

        if (rects.length === 1) {
          const r = rects[0];
          if (r.width <= 0 || r.height <= 0 || r.right < colStartX - 1 || r.left > colEndX + 1) {
            continue;
          }
          const paintedText = applyCssTextTransform(tok.text, style.textTransform);
          drawTextRunWithDecorations(paintedText, r.left, r.top, r.width, r.height, fm, textColor, deco);
          continue;
        }

        // Wrapped long/CJK token split across lines or columns: batch contiguous single-line runs.
        let segText = "";
        let segMinLeft = Number.POSITIVE_INFINITY;
        let segMaxRight = Number.NEGATIVE_INFINITY;
        let segTop = 0;
        let segHeight = 0;
        let segLastLeft = 0;

        const flushSegment = (): void => {
          if (!segText) return;
          const paintedText = applyCssTextTransform(segText, style.textTransform);
          drawTextRunWithDecorations(
            paintedText,
            segMinLeft,
            segTop,
            Math.max(0, segMaxRight - segMinLeft),
            segHeight,
            fm,
            textColor,
            deco
          );
          segText = "";
          segMinLeft = Number.POSITIVE_INFINITY;
          segMaxRight = Number.NEGATIVE_INFINITY;
        };

        for (let idx = tok.start; idx < tok.end; idx += 1) {
          const ch = raw[idx];
          const code = ch.charCodeAt(0);
          let endIdx = idx + 1;
          if (code >= 0xd800 && code <= 0xdbff && endIdx < tok.end) {
            const nextCode = raw.charCodeAt(endIdx);
            if (nextCode >= 0xdc00 && nextCode <= 0xdfff) {
              endIdx += 1;
            }
          }
          const glyphStr = raw.slice(idx, endIdx);
          idx = endIdx - 1;

          workRange.setStart(textNode, endIdx - glyphStr.length);
          workRange.setEnd(textNode, endIdx);
          const charRects = workRange.getClientRects();
          const cr = charRects[0];
          if (!cr || cr.width <= 0 || cr.height <= 0 || cr.right < colStartX - 1 || cr.left > colEndX + 1) {
            flushSegment();
            continue;
          }
          const sameLine =
            segText.length > 0 &&
            Math.abs(cr.top - segTop) <= Math.max(4, segHeight * 0.45) &&
            cr.left >= segLastLeft - 1;
          if (!sameLine) {
            flushSegment();
            segTop = cr.top;
            segHeight = cr.height;
          } else {
            segHeight = Math.max(segHeight, cr.height);
          }
          segText += glyphStr;
          segMinLeft = Math.min(segMinLeft, cr.left);
          segMaxRight = Math.max(segMaxRight, cr.right);
          segLastLeft = cr.left;
        }
        flushSegment();
      }
      return true;
    };

    const paintElementBoxesAndBorders = (el: Element, cs: CSSStyleDeclaration): void => {
      const hasBg = isCssColorVisible(cs.backgroundColor);
      const bt = parseCssPx(cs.borderTopWidth);
      const br = parseCssPx(cs.borderRightWidth);
      const bb = parseCssPx(cs.borderBottomWidth);
      const bl = parseCssPx(cs.borderLeftWidth);
      const hasTop = bt > 0 && isCssColorVisible(cs.borderTopColor) && cs.borderTopStyle !== "none";
      const hasRight =
        br > 0 && isCssColorVisible(cs.borderRightColor) && cs.borderRightStyle !== "none";
      const hasBottom =
        bb > 0 && isCssColorVisible(cs.borderBottomColor) && cs.borderBottomStyle !== "none";
      const hasLeft = bl > 0 && isCssColorVisible(cs.borderLeftColor) && cs.borderLeftStyle !== "none";

      if (!hasBg && !hasTop && !hasRight && !hasBottom && !hasLeft) return;

      const radii: [number, number, number, number] = [
        parseCssPx(cs.borderTopLeftRadius),
        parseCssPx(cs.borderTopRightRadius),
        parseCssPx(cs.borderBottomRightRadius),
        parseCssPx(cs.borderBottomLeftRadius),
      ];
      const rects = el.getClientRects();
      for (let i = 0; i < rects.length; i += 1) {
        const r = rects[i];
        if (r.width <= 0 || r.height <= 0) continue;
        if (r.right < colStartX - 2 || r.left > colEndX + 2) continue;
        const lx = toLocalX(r.left);
        const ly = toLocalY(r.top);
        if (hasBg) {
          ctx.fillStyle = cs.backgroundColor;
          fillRoundedRectPath(ctx, lx, ly, r.width, r.height, radii);
          ctx.fill();
        }
        if (hasTop) {
          ctx.fillStyle = cs.borderTopColor;
          ctx.fillRect(lx, ly, r.width, Math.min(bt, r.height));
        }
        if (hasBottom) {
          ctx.fillStyle = cs.borderBottomColor;
          const bh = Math.min(bb, r.height);
          ctx.fillRect(lx, ly + r.height - bh, r.width, bh);
        }
        if (hasLeft) {
          ctx.fillStyle = cs.borderLeftColor;
          ctx.fillRect(lx, ly, Math.min(bl, r.width), r.height);
        }
        if (hasRight) {
          ctx.fillStyle = cs.borderRightColor;
          const rw = Math.min(br, r.width);
          ctx.fillRect(lx + r.width - rw, ly, rw, r.height);
        }
      }
    };

    const paintListMarkerIfNeeded = (
      el: Element,
      cs: CSSStyleDeclaration,
      orderedIndex: number | null
    ): void => {
      if (normalizeElementTagName(el) !== "LI" || cs.display !== "list-item") return;
      const listType = (cs.listStyleType || "").trim().toLowerCase();
      if (!listType || listType === "none") return;
      const rects = el.getClientRects();
      let firstRect: DOMRect | null = null;
      for (let i = 0; i < rects.length; i += 1) {
        const r = rects[i];
        if (r.width > 0 && r.height > 0 && r.right >= colStartX - 2 && r.left <= colEndX + 2) {
          firstRect = r;
          break;
        }
      }
      if (!firstRect) return;

      const fontSize = parseCssPx(cs.fontSize) || 18;
      const color = cs.color || "#1b1b1b";
      ctx.fillStyle = color;

      if (orderedIndex !== null && (listType === "decimal" || listType === "decimal-leading-zero")) {
        const fontStr = buildCanvasFontString(cs);
        const fm = getFontMetrics(fontStr);
        ctx.font = fontStr;
        ctx.textBaseline = "alphabetic";
        ctx.textAlign = "right";
        const label =
          listType === "decimal-leading-zero" && orderedIndex < 10
            ? `0${orderedIndex}.`
            : `${orderedIndex}.`;
        const lineH = Math.min(firstRect.height, fontSize * 1.4);
        const baselineY = toLocalY(
          resolveInlineBaselineY(firstRect.top, lineH, fm.ascent, fm.descent)
        );
        ctx.fillText(label, toLocalX(firstRect.left - fontSize * 0.35), baselineY);
        ctx.textAlign = "left";
        return;
      }

      if (listType === "disc" || listType === "circle" || listType === "square") {
        const radius = Math.max(2, fontSize * 0.16);
        const cx = toLocalX(firstRect.left - fontSize * 0.65);
        const cy = toLocalY(firstRect.top + Math.min(firstRect.height, fontSize * 1.35) * 0.5);
        if (listType === "square") {
          ctx.fillRect(cx - radius, cy - radius, radius * 2, radius * 2);
        } else {
          ctx.beginPath();
          ctx.arc(cx, cy, radius, 0, Math.PI * 2);
          if (listType === "circle") {
            ctx.strokeStyle = color;
            ctx.lineWidth = Math.max(1, radius * 0.35);
            ctx.stroke();
          } else {
            ctx.fill();
          }
        }
      }
    };

    const visitElement = (
      el: Element,
      parentStyle: CSSStyleDeclaration,
      parentDeco: DecorationState,
      orderedIndex: number | null
    ): boolean => {
      if (checkBudgetExceeded()) return false;
      const tag = normalizeElementTagName(el);
      if (SKIP_TAG_NAMES.has(tag)) return true;

      const cs = el === body ? parentStyle : view.getComputedStyle(el);
      if (cs.display === "none" || cs.visibility === "hidden") return true;

      const opacity = Number.parseFloat(cs.opacity);
      if (Number.isFinite(opacity) && opacity <= 0.005) return true;

      const bRect = el.getBoundingClientRect();
      if (
        el !== body &&
        (bRect.width > 0 || bRect.height > 0) &&
        (bRect.right < colStartX - 2 || bRect.left > colEndX + 2)
      ) {
        return true;
      }

      // Abort into DOM fallback when encountering unsupported visual primitives in the active column.
      if (tag === "VIDEO" || tag === "CANVAS" || tag === "MATH") {
        return false;
      }
      if (isSnapshotUnsupportedStyle(cs.writingMode)) {
        return false;
      }
      const bgImg = (cs.backgroundImage ?? "").trim().toLowerCase();
      if (bgImg && bgImg !== "none") {
        return false;
      }
      const filterCss = (cs.filter ?? "").trim().toLowerCase();
      if (filterCss && filterCss !== "none") {
        return false;
      }

      const pushedOpacity = Number.isFinite(opacity) && opacity < 0.999;
      if (pushedOpacity) {
        ctx.save();
        ctx.globalAlpha *= opacity;
      }

      try {
        if (el !== body) {
          paintElementBoxesAndBorders(el, cs);
          paintListMarkerIfNeeded(el, cs, orderedIndex);
        }

        if (tag === "IMG") {
          const img = el as HTMLImageElement;
          if (img.complete && img.naturalWidth > 0 && img.naturalHeight > 0 && bRect.width > 0 && bRect.height > 0) {
            const drawSpec = computeObjectFitDrawRect({
              boxX: bRect.left,
              boxY: bRect.top,
              boxW: bRect.width,
              boxH: bRect.height,
              natW: img.naturalWidth,
              natH: img.naturalHeight,
              objectFit: cs.objectFit,
              objectPosition: cs.objectPosition,
            });
            if (drawSpec) {
              const radii: [number, number, number, number] = [
                parseCssPx(cs.borderTopLeftRadius),
                parseCssPx(cs.borderTopRightRadius),
                parseCssPx(cs.borderBottomRightRadius),
                parseCssPx(cs.borderBottomLeftRadius),
              ];
              const hasRadius =
                radii[0] > 0.5 || radii[1] > 0.5 || radii[2] > 0.5 || radii[3] > 0.5;
              if (hasRadius) {
                ctx.save();
                fillRoundedRectPath(ctx, toLocalX(bRect.left), toLocalY(bRect.top), bRect.width, bRect.height, radii);
                ctx.clip();
              }
              try {
                ctx.drawImage(
                  img,
                  drawSpec.sx,
                  drawSpec.sy,
                  drawSpec.sw,
                  drawSpec.sh,
                  toLocalX(drawSpec.dx),
                  toLocalY(drawSpec.dy),
                  drawSpec.dw,
                  drawSpec.dh
                );
              } catch {
                if (hasRadius) ctx.restore();
                return false;
              }
              if (hasRadius) ctx.restore();
            }
          }
          return true;
        }

        if (tag === "SVG") {
          if (el.querySelector(SVG_VECTOR_SELECTOR)) {
            return false;
          }
          const svgImages = el.querySelectorAll("image");
          if (svgImages.length === 0) {
            return false;
          }
          for (let i = 0; i < svgImages.length; i += 1) {
            const svgImg = svgImages[i];
            const ir = svgImg.getBoundingClientRect();
            if (ir.width <= 0 || ir.height <= 0 || ir.right < colStartX - 2 || ir.left > colEndX + 2) {
              continue;
            }
            try {
              ctx.drawImage(
                svgImg as unknown as CanvasImageSource,
                toLocalX(ir.left),
                toLocalY(ir.top),
                ir.width,
                ir.height
              );
            } catch {
              return false;
            }
          }
          return true;
        }

        const decoLine = cs.textDecorationLine || "";
        const nextDeco: DecorationState = {
          underlineColor: decoLine.includes("underline")
            ? cs.textDecorationColor || cs.color || parentDeco.underlineColor
            : parentDeco.underlineColor,
          lineThroughColor: decoLine.includes("line-through")
            ? cs.textDecorationColor || cs.color || parentDeco.lineThroughColor
            : parentDeco.lineThroughColor,
        };

        const shouldClipOverflow =
          el !== body &&
          (cs.overflowX === "hidden" || cs.overflowY === "hidden") &&
          bRect.width > 0 &&
          bRect.height > 0;
        if (shouldClipOverflow) {
          ctx.save();
          ctx.beginPath();
          ctx.rect(toLocalX(bRect.left), toLocalY(bRect.top), bRect.width, bRect.height);
          ctx.clip();
        }

        try {
          let olCounter =
            tag === "OL"
              ? (Number.parseInt(el.getAttribute("start") ?? "1", 10) || 1)
              : null;

          const childNodes = el.childNodes;
          for (let i = 0; i < childNodes.length; i += 1) {
            const child = childNodes[i];
            if (child.nodeType === 3) {
              if (!paintTextNode(child as Text, cs, nextDeco)) {
                return false;
              }
            } else if (child.nodeType === 1) {
              const childEl = child as Element;
              let childOrderIdx: number | null = null;
              if (olCounter !== null && normalizeElementTagName(childEl) === "LI") {
                const valAttr = childEl.getAttribute("value");
                if (valAttr !== null) {
                  const parsed = Number.parseInt(valAttr, 10);
                  if (Number.isFinite(parsed)) olCounter = parsed;
                }
                childOrderIdx = olCounter;
                olCounter += 1;
              }
              if (!visitElement(childEl, cs, nextDeco, childOrderIdx)) {
                return false;
              }
            }
          }
        } finally {
          if (shouldClipOverflow) {
            ctx.restore();
          }
        }
        return true;
      } finally {
        if (pushedOpacity) {
          ctx.restore();
        }
      }
    };

    const ok = visitElement(
      body,
      bodyStyle,
      { underlineColor: null, lineThroughColor: null },
      null
    );
    ctx.restore();
    if (!ok) {
      return abort();
    }
    return canvas;
  } catch {
    return abort();
  }
}
