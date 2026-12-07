// Pure layout and spread-stepping math for reflowable EPUBs (Apple Books model):
// Page 1 (cover) sits centered alone; subsequent pages pair continuously across
// chapter boundaries whenever two-page mode fits cleanly.

import { isElementNode } from "./reader-utils.ts";

export interface ReflowPageRef {
  sectionIndex: number;
  pageIndex: number;
  pageCount: number;
}

export interface ReflowSpread {
  left: ReflowPageRef | null;
  right: ReflowPageRef | null;
  center: ReflowPageRef | null;
  twoPage: boolean;
  rtl: boolean;
  orderedPages: ReflowPageRef[];
}

export interface ReflowSlotMetrics {
  twoPage: boolean;
  sheetWidth: number;
  sheetHeight: number;
  slotWidth: number;
  slotHeight: number;
  offsetLeft: number;
  marginY: number;
  padX: number;
  colWidth: number;
  colGap: number;
}

export type ReflowPageCountResolver = (sectionIndex: number) => Promise<number>;

export type EpubMarginPreset = "compact" | "normal" | "wide" | "extra-wide";

export interface EpubTypographySettings {
  fontFamily: string;
  lineHeight: number;
  letterSpacing: number;
  wordSpacing: number;
  marginPreset: EpubMarginPreset;
}

export const DEFAULT_EPUB_FONT_FAMILY = "default";
export const MIN_EPUB_LINE_HEIGHT = 1.2;
export const MAX_EPUB_LINE_HEIGHT = 2.2;
export const EPUB_LINE_HEIGHT_STEP = 0.1;
export const DEFAULT_EPUB_LINE_HEIGHT = 1.6;
export const MIN_EPUB_LETTER_SPACING = 0;
export const MAX_EPUB_LETTER_SPACING = 0.16;
export const EPUB_LETTER_SPACING_STEP = 0.02;
export const DEFAULT_EPUB_LETTER_SPACING = 0;
export const MIN_EPUB_WORD_SPACING = 0;
export const MAX_EPUB_WORD_SPACING = 0.4;
export const EPUB_WORD_SPACING_STEP = 0.04;
export const DEFAULT_EPUB_WORD_SPACING = 0;
export const DEFAULT_EPUB_MARGIN_PRESET: EpubMarginPreset = "normal";

const BASE_REFLOW_FONT_PX = 18;
const LIGHT_PAPER_BG = "#ffffff";
const DARK_PAPER_BG = "#1e1e1e";

const PRESET_FONT_FAMILIES = new Set(["default", "serif", "sans", "mono"]);
const UNSAFE_CSS_FONT_CHARS_RE = /[\u0000-\u001f\u007f"'\\;{}()<>]/;

const TWO_PAGE_MIN_WIDTH = 240;

interface MarginPresetSpec {
  marginYCompact: number;
  marginYNormal: number;
  twoPagePadFrac: number;
  twoPageMinPadX: number;
  twoPageMaxPadX: number;
  singleFrac: number;
  singleMinWidth: number;
  singleMaxWidth: number;
  singlePadFrac: number;
  singleMinPadX: number;
  singleMaxPadX: number;
}

const MARGIN_PRESET_SPECS: Record<EpubMarginPreset, MarginPresetSpec> = {
  compact: {
    marginYCompact: 16,
    marginYNormal: 24,
    twoPagePadFrac: 0.05,
    twoPageMinPadX: 12,
    twoPageMaxPadX: 40,
    singleFrac: 0.74,
    singleMinWidth: 600,
    singleMaxWidth: 980,
    singlePadFrac: 0.05,
    singleMinPadX: 12,
    singleMaxPadX: 40,
  },
  normal: {
    marginYCompact: 24,
    marginYNormal: 36,
    twoPagePadFrac: 0.085,
    twoPageMinPadX: 20,
    twoPageMaxPadX: 64,
    singleFrac: 0.62,
    singleMinWidth: 560,
    singleMaxWidth: 860,
    singlePadFrac: 0.08,
    singleMinPadX: 20,
    singleMaxPadX: 64,
  },
  wide: {
    marginYCompact: 32,
    marginYNormal: 48,
    twoPagePadFrac: 0.125,
    twoPageMinPadX: 28,
    twoPageMaxPadX: 96,
    singleFrac: 0.54,
    singleMinWidth: 480,
    singleMaxWidth: 740,
    singlePadFrac: 0.115,
    singleMinPadX: 28,
    singleMaxPadX: 96,
  },
  "extra-wide": {
    marginYCompact: 40,
    marginYNormal: 60,
    twoPagePadFrac: 0.165,
    twoPageMinPadX: 36,
    twoPageMaxPadX: 128,
    singleFrac: 0.46,
    singleMinWidth: 420,
    singleMaxWidth: 640,
    singlePadFrac: 0.15,
    singleMinPadX: 36,
    singleMaxPadX: 128,
  },
};

/** Returns true when `value` is a supported reflowable EPUB margin preset. */
export function isEpubMarginPreset(value: unknown): value is EpubMarginPreset {
  return value === "compact" || value === "normal" || value === "wide" || value === "extra-wide";
}

/** Validates and normalizes an EPUB font family choice (`default`/`serif`/`sans`/`mono` or `custom:<SafeName>`). */
export function normalizeEpubFontFamily(value: unknown): string {
  if (typeof value !== "string") {
    return DEFAULT_EPUB_FONT_FAMILY;
  }
  const trimmed = value.trim();
  if (PRESET_FONT_FAMILIES.has(trimmed)) {
    return trimmed;
  }
  if (trimmed.startsWith("custom:")) {
    const fontName = trimmed.slice(7).trim();
    if (
      fontName.length >= 1 &&
      fontName.length <= 100 &&
      !fontName.startsWith("@") &&
      !UNSAFE_CSS_FONT_CHARS_RE.test(fontName)
    ) {
      return `custom:${fontName}`;
    }
  }
  return DEFAULT_EPUB_FONT_FAMILY;
}

/** Resolves a normalized EPUB font family setting into a local CSP-safe CSS `font-family` stack, or `null` for book default. */
export function resolveEpubFontFamilyCss(value: string): string | null {
  const normalized = normalizeEpubFontFamily(value);
  switch (normalized) {
    case "default":
      return null;
    case "serif":
      return 'Georgia, "Palatino Linotype", "Book Antiqua", "Times New Roman", serif';
    case "sans":
      return '"Segoe UI", system-ui, -apple-system, sans-serif';
    case "mono":
      return '"Cascadia Mono", Consolas, ui-monospace, monospace';
    default: {
      if (normalized.startsWith("custom:")) {
        const name = normalized.slice(7);
        return `"${name}", serif`;
      }
      return null;
    }
  }
}

function clampSteppedNumber(
  value: unknown,
  min: number,
  max: number,
  step: number,
  fallback: number,
  decimals: number
): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return fallback;
  }
  const clamped = Math.max(min, Math.min(max, value));
  const snapped = Math.round((clamped - min) / step) * step + min;
  const bounded = Math.max(min, Math.min(max, snapped));
  return Number(bounded.toFixed(decimals));
}

/** Clamps and snaps reflowable EPUB line height into `[1.2, 2.2]` at `0.1` steps. */
export function normalizeEpubLineHeight(value: unknown): number {
  return clampSteppedNumber(
    value,
    MIN_EPUB_LINE_HEIGHT,
    MAX_EPUB_LINE_HEIGHT,
    EPUB_LINE_HEIGHT_STEP,
    DEFAULT_EPUB_LINE_HEIGHT,
    1
  );
}

/** Clamps and snaps reflowable EPUB letter spacing into `[0, 0.16]` em at `0.02` steps. */
export function normalizeEpubLetterSpacing(value: unknown): number {
  return clampSteppedNumber(
    value,
    MIN_EPUB_LETTER_SPACING,
    MAX_EPUB_LETTER_SPACING,
    EPUB_LETTER_SPACING_STEP,
    DEFAULT_EPUB_LETTER_SPACING,
    2
  );
}

/** Clamps and snaps reflowable EPUB word spacing into `[0, 0.40]` em at `0.04` steps. */
export function normalizeEpubWordSpacing(value: unknown): number {
  return clampSteppedNumber(
    value,
    MIN_EPUB_WORD_SPACING,
    MAX_EPUB_WORD_SPACING,
    EPUB_WORD_SPACING_STEP,
    DEFAULT_EPUB_WORD_SPACING,
    2
  );
}

/** Returns fresh default reflowable EPUB typography settings. */
export function createDefaultEpubTypography(): EpubTypographySettings {
  return {
    fontFamily: DEFAULT_EPUB_FONT_FAMILY,
    lineHeight: DEFAULT_EPUB_LINE_HEIGHT,
    letterSpacing: DEFAULT_EPUB_LETTER_SPACING,
    wordSpacing: DEFAULT_EPUB_WORD_SPACING,
    marginPreset: DEFAULT_EPUB_MARGIN_PRESET,
  };
}

/** Returns true when all reflowable EPUB typography fields match their default values. */
export function isDefaultEpubTypography(typography: EpubTypographySettings): boolean {
  return (
    normalizeEpubFontFamily(typography.fontFamily) === DEFAULT_EPUB_FONT_FAMILY &&
    Math.abs(normalizeEpubLineHeight(typography.lineHeight) - DEFAULT_EPUB_LINE_HEIGHT) < 0.001 &&
    Math.abs(normalizeEpubLetterSpacing(typography.letterSpacing) - DEFAULT_EPUB_LETTER_SPACING) <
      0.001 &&
    Math.abs(normalizeEpubWordSpacing(typography.wordSpacing) - DEFAULT_EPUB_WORD_SPACING) < 0.001 &&
    typography.marginPreset === DEFAULT_EPUB_MARGIN_PRESET
  );
}

/** Builds CSP-safe light/dark and typography stylesheets for a reflowable EPUB chapter iframe. */
export function buildReflowTypographyCss(options: {
  fontScale: number;
  theme: "light" | "dark";
  typography: EpubTypographySettings;
}): { beforeCss: string; afterCss: string; typographyKey: string } {
  const { fontScale, theme, typography } = options;
  const safeScale = Number.isFinite(fontScale) && fontScale > 0 ? fontScale : 1;
  const basePx = (BASE_REFLOW_FONT_PX * safeScale).toFixed(2);
  const fontFamily = normalizeEpubFontFamily(typography.fontFamily);
  const fontFamilyCss = resolveEpubFontFamilyCss(fontFamily);
  const lineHeight = normalizeEpubLineHeight(typography.lineHeight).toFixed(1);
  const letterSpacing = normalizeEpubLetterSpacing(typography.letterSpacing);
  const wordSpacing = normalizeEpubWordSpacing(typography.wordSpacing);
  const letterCss = letterSpacing > 0 ? `${letterSpacing.toFixed(2)}em` : "";
  const wordCss = wordSpacing > 0 ? `${wordSpacing.toFixed(2)}em` : "";
  const isDark = theme === "dark";

  const typographyKey = `${basePx}:${theme}:${fontFamily}:${lineHeight}:${letterSpacing.toFixed(2)}:${wordSpacing.toFixed(2)}`;

  const beforeCss = isDark
    ? `
      html, body {
        color-scheme: dark;
        background: ${DARK_PAPER_BG};
        color: #e6e6e6;
      }
      a:link {
        color: #6bcbff;
      }
      img, svg {
        max-width: 100%;
      }
    `
    : `
      html, body {
        color-scheme: light;
        background: ${LIGHT_PAPER_BG};
        color: #1b1b1b;
      }
      a:link {
        color: #0067c0;
      }
      img, svg {
        max-width: 100%;
      }
    `;

  const bodyExtras: string[] = [];
  if (fontFamilyCss) {
    bodyExtras.push(`font-family: ${fontFamilyCss} !important;`);
  }
  if (letterCss) {
    bodyExtras.push(`letter-spacing: ${letterCss} !important;`);
  }
  if (wordCss) {
    bodyExtras.push(`word-spacing: ${wordCss} !important;`);
  }

  const proseBlocks: string[] = [
    `
      body :is(p, li, dt, dd, blockquote) {
        line-height: ${lineHeight} !important;
      }
    `,
  ];

  if (fontFamilyCss) {
    if (fontFamily === "mono") {
      proseBlocks.push(`
        body :is(p, div, span, li, dt, dd, blockquote, pre, code, kbd, samp, tt, h1, h2, h3, h4, h5, h6, td, th, caption, figcaption, cite, em, strong, b, i, small, sup, sub, a) {
          font-family: ${fontFamilyCss} !important;
        }
      `);
    } else {
      proseBlocks.push(`
        body :is(p, div, span, li, dt, dd, blockquote, h1, h2, h3, h4, h5, h6, td, th, caption, figcaption, cite, em, strong, b, i, small, sup, sub, a):not(:is(pre, code, kbd, samp, tt) *) {
          font-family: ${fontFamilyCss} !important;
        }
      `);
    }
  }

  if (letterCss || wordCss) {
    const spacingRules = [
      letterCss ? `letter-spacing: ${letterCss} !important;` : "",
      wordCss ? `word-spacing: ${wordCss} !important;` : "",
    ]
      .filter(Boolean)
      .join(" ");
    proseBlocks.push(`
      body :is(p, div, span, li, dt, dd, blockquote, h1, h2, h3, h4, h5, h6, td, th, caption, figcaption, cite, em, strong, b, i, small, a):not(:is(pre, code, kbd, samp, tt) *) {
        ${spacingRules}
      }
    `);
  }

  const darkRules = isDark
    ? `
      body :is(p, div, span, li, dt, dd, blockquote, pre, code, h1, h2, h3, h4, h5, h6, td, th, caption, figcaption, cite, em, strong, b, i, small, sup, sub) {
        color: inherit !important;
        background-color: transparent !important;
      }
      hr, table, td, th {
        border-color: rgba(255, 255, 255, 0.2) !important;
      }
      a:link, a:visited {
        color: #6bcbff !important;
      }
    `
    : "";

  const afterCss = `
    html {
      font-size: ${basePx}px !important;
      ${isDark ? `color-scheme: dark !important; background-color: ${DARK_PAPER_BG} !important; color: #e6e6e6 !important;` : ""}
    }
    body {
      font-size: 1rem !important;
      line-height: ${lineHeight} !important;
      ${isDark ? "background-color: transparent !important; color: #e6e6e6 !important;" : ""}
      ${bodyExtras.join("\n      ")}
    }
    ${proseBlocks.join("\n    ")}
    ${darkRules}
  `;

  return { beforeCss, afterCss, typographyKey };
}

/** Resolves EPUB reading direction from OPF `<spine page-progression-direction>`, `<package dir>`, or fallback. */
export function resolveEpubReadingDirection(options: {
  pageProgressionDirection?: string | null;
  packageDir?: string | null;
  fallbackDirection?: string | null;
}): "ltr" | "rtl" {
  const candidates = [
    options.pageProgressionDirection,
    options.packageDir,
    options.fallbackDirection,
  ];
  for (const raw of candidates) {
    const norm = raw?.trim().toLowerCase();
    if (norm === "rtl" || norm === "ltr") {
      return norm;
    }
  }
  return "ltr";
}

/** Returns spine section indices that participate in linear reading flow. */
export function getLinearSectionIndices(
  sections: ReadonlyArray<{ linear?: string }>
): number[] {
  const linear: number[] = [];
  for (let i = 0; i < sections.length; i += 1) {
    if (sections[i]?.linear !== "no") {
      linear.push(i);
    }
  }
  if (linear.length > 0) {
    return linear;
  }
  return sections.map((_, idx) => idx);
}

/**
 * Computes integer pixel geometry for one or two reflowable EPUB column slots inside `.epub-reflow-sheet`.
 * Guarantees `colWidth + colGap === slotWidth` so consecutive CSS columns step with zero subpixel drift.
 */
export function computeReflowSlotMetrics(
  sheetWidth: number,
  sheetHeight: number,
  twoPageRequested: boolean,
  marginPreset: EpubMarginPreset = DEFAULT_EPUB_MARGIN_PRESET
): ReflowSlotMetrics {
  const spec = MARGIN_PRESET_SPECS[isEpubMarginPreset(marginPreset) ? marginPreset : "normal"];
  const safeW = Math.max(120, Math.floor(Number.isFinite(sheetWidth) ? sheetWidth : 800));
  const safeH = Math.max(120, Math.floor(Number.isFinite(sheetHeight) ? sheetHeight : 600));
  const marginY = safeH < 420 ? spec.marginYCompact : spec.marginYNormal;
  const slotHeight = Math.max(80, safeH - marginY * 2);
  // Auto portrait vs square/landscape orientation is resolved from the window size in `spread.ts`,
  // so reflowable EPUB stays two-page in square windows and when the left navigator narrows the sheet.
  const twoPage = twoPageRequested && safeW >= TWO_PAGE_MIN_WIDTH;

  let slotWidth: number;
  let offsetLeft: number;
  let rawPadX: number;

  if (twoPage) {
    slotWidth = Math.max(120, Math.floor(safeW / 2));
    offsetLeft = Math.floor((safeW - slotWidth * 2) / 2);
    rawPadX = Math.max(
      spec.twoPageMinPadX,
      Math.min(spec.twoPageMaxPadX, Math.round(slotWidth * spec.twoPagePadFrac))
    );
  } else {
    slotWidth = Math.min(
      safeW,
      Math.max(
        spec.singleMinWidth,
        Math.min(spec.singleMaxWidth, Math.round(safeW * spec.singleFrac))
      )
    );
    offsetLeft = Math.floor((safeW - slotWidth) / 2);
    rawPadX = Math.max(
      spec.singleMinPadX,
      Math.min(spec.singleMaxPadX, Math.round(slotWidth * spec.singlePadFrac))
    );
  }

  const maxPadX = Math.max(0, Math.floor((slotWidth - 80) / 2));
  const minPadX = Math.min(8, maxPadX);
  const padX = slotWidth <= 80 ? 0 : Math.max(minPadX, Math.min(rawPadX, maxPadX));
  const colGap = padX * 2;
  const colWidth = Math.max(1, slotWidth - colGap);

  return {
    twoPage,
    sheetWidth: safeW,
    sheetHeight: safeH,
    slotWidth,
    slotHeight,
    offsetLeft,
    marginY,
    padX,
    colWidth,
    colGap,
  };
}

/** Computes the horizontal `left` offset (px) that centers a solo slot on `.epub-reflow-sheet`. */
export function computeCenteredReflowSlotLeft(
  metrics: Pick<ReflowSlotMetrics, "sheetWidth" | "slotWidth">
): number {
  return Math.max(0, Math.floor((metrics.sheetWidth - metrics.slotWidth) / 2));
}

/** Returns true when `page` is the very first page of the first linear spine section. */
export function isFirstReflowPage(
  page: Pick<ReflowPageRef, "sectionIndex" | "pageIndex">,
  linearIndices: readonly number[]
): boolean {
  if (linearIndices.length === 0) return false;
  return page.sectionIndex === linearIndices[0] && page.pageIndex === 0;
}

/** Returns true when `spread` renders as a centered half-width solo book sheet in two-page mode. */
export function isSoloCenteredReflowSpread(spread: ReflowSpread): boolean {
  return Boolean(spread.twoPage && spread.center);
}

/** Builds a visual spread assignment (left/right/center/orderedPages) respecting RTL reading order. */
export function buildReflowSpread(
  first: ReflowPageRef,
  second: ReflowPageRef | null,
  options: { twoPage: boolean; rtl: boolean; soloRecto?: boolean; soloCenter?: boolean }
): ReflowSpread {
  const { twoPage, rtl, soloRecto = false, soloCenter = false } = options;

  if (!twoPage) {
    return {
      left: first,
      right: null,
      center: null,
      twoPage: false,
      rtl,
      orderedPages: [first],
    };
  }

  if (soloCenter) {
    return {
      left: null,
      right: null,
      center: first,
      twoPage: true,
      rtl,
      orderedPages: [first],
    };
  }

  if (soloRecto) {
    return rtl
      ? { left: first, right: null, center: null, twoPage: true, rtl: true, orderedPages: [first] }
      : { left: null, right: first, center: null, twoPage: true, rtl: false, orderedPages: [first] };
  }

  const orderedPages = second ? [first, second] : [first];
  return rtl
    ? { left: second, right: first, center: null, twoPage: true, rtl: true, orderedPages }
    : { left: first, right: second, center: null, twoPage: true, rtl: false, orderedPages };
}

function findLinearPos(sectionIndex: number, linearIndices: readonly number[]): number {
  return linearIndices.indexOf(sectionIndex);
}

function findAdjacentLinearSectionIndex(
  sectionIndex: number,
  linearIndices: readonly number[],
  delta: 1 | -1
): number | null {
  if (linearIndices.length === 0) return null;
  const linearPos = findLinearPos(sectionIndex, linearIndices);
  if (delta > 0) {
    const nextLinearPos =
      linearPos !== -1 ? linearPos + 1 : linearIndices.findIndex((idx) => idx > sectionIndex);
    if (nextLinearPos < 0 || nextLinearPos >= linearIndices.length) return null;
    return linearIndices[nextLinearPos];
  }
  let prevLinearPos = -1;
  if (linearPos !== -1) {
    prevLinearPos = linearPos - 1;
  } else {
    for (let i = linearIndices.length - 1; i >= 0; i -= 1) {
      if (linearIndices[i] < sectionIndex) {
        prevLinearPos = i;
        break;
      }
    }
  }
  if (prevLinearPos < 0 || prevLinearPos >= linearIndices.length) return null;
  return linearIndices[prevLinearPos];
}

/** Resolves the page immediately following `page` in linear reading order, or `null` at book end. */
export async function resolveNextReflowPage(
  page: ReflowPageRef,
  linearIndices: readonly number[],
  getPageCount: ReflowPageCountResolver
): Promise<ReflowPageRef | null> {
  if (linearIndices.length === 0) return null;

  if (page.pageIndex + 1 < page.pageCount) {
    return {
      sectionIndex: page.sectionIndex,
      pageIndex: page.pageIndex + 1,
      pageCount: page.pageCount,
    };
  }

  const nextSection = findAdjacentLinearSectionIndex(page.sectionIndex, linearIndices, 1);
  if (nextSection === null) return null;

  const nextCount = Math.max(1, await getPageCount(nextSection));
  return {
    sectionIndex: nextSection,
    pageIndex: 0,
    pageCount: nextCount,
  };
}

/** Resolves the page immediately preceding `page` in linear reading order, or `null` at book start. */
export async function resolvePrevReflowPage(
  page: ReflowPageRef,
  linearIndices: readonly number[],
  getPageCount: ReflowPageCountResolver
): Promise<ReflowPageRef | null> {
  if (linearIndices.length === 0) return null;

  if (page.pageIndex > 0) {
    return {
      sectionIndex: page.sectionIndex,
      pageIndex: page.pageIndex - 1,
      pageCount: page.pageCount,
    };
  }

  const prevSection = findAdjacentLinearSectionIndex(page.sectionIndex, linearIndices, -1);
  if (prevSection === null) return null;

  const prevCount = Math.max(1, await getPageCount(prevSection));
  return {
    sectionIndex: prevSection,
    pageIndex: prevCount - 1,
    pageCount: prevCount,
  };
}

/** Builds a spread anchored at `anchor` (centering the solo cover page in two-page mode). */
export async function buildSpreadFromAnchor(
  anchor: ReflowPageRef,
  linearIndices: readonly number[],
  options: { twoPage: boolean; rtl: boolean },
  getPageCount: ReflowPageCountResolver
): Promise<ReflowSpread> {
  const { twoPage, rtl } = options;
  if (!twoPage) {
    return buildReflowSpread(anchor, null, { twoPage: false, rtl });
  }
  if (isFirstReflowPage(anchor, linearIndices)) {
    return buildReflowSpread(anchor, null, { twoPage: true, rtl, soloCenter: true });
  }
  const second = await resolveNextReflowPage(anchor, linearIndices, getPageCount);
  return buildReflowSpread(anchor, second, {
    twoPage: true,
    rtl,
    soloCenter: !second,
  });
}

/** Steps one spread forward (+1) or backward (-1), returning `null` if already at the boundary. */
export async function stepReflowSpread(
  current: ReflowSpread,
  direction: 1 | -1,
  linearIndices: readonly number[],
  getPageCount: ReflowPageCountResolver
): Promise<ReflowSpread | null> {
  const ordered = current.orderedPages;
  if (ordered.length === 0) return null;

  const { twoPage, rtl } = current;

  if (direction > 0) {
    const last = ordered[ordered.length - 1];
    const p1 = await resolveNextReflowPage(last, linearIndices, getPageCount);
    if (!p1) return null;
    if (!twoPage) {
      return buildReflowSpread(p1, null, { twoPage: false, rtl });
    }
    const p2 = await resolveNextReflowPage(p1, linearIndices, getPageCount);
    return buildReflowSpread(p1, p2, {
      twoPage: true,
      rtl,
      soloCenter: !p2,
    });
  }

  const first = ordered[0];
  const p2 = await resolvePrevReflowPage(first, linearIndices, getPageCount);
  if (!p2) return null;

  if (!twoPage) {
    return buildReflowSpread(p2, null, { twoPage: false, rtl });
  }

  if (isFirstReflowPage(p2, linearIndices)) {
    return buildReflowSpread(p2, null, { twoPage: true, rtl, soloCenter: true });
  }

  const p1 = await resolvePrevReflowPage(p2, linearIndices, getPageCount);
  // Keep page 1 (cover) solo so stepping back from page 3 never pulls the cover onto the spread.
  if (!p1 || isFirstReflowPage(p1, linearIndices)) {
    return buildReflowSpread(p2, null, { twoPage: true, rtl, soloCenter: true });
  }

  return buildReflowSpread(p1, p2, { twoPage: true, rtl });
}

type SyncPageStep =
  | { status: "ok"; page: ReflowPageRef }
  | { status: "boundary" }
  | { status: "uncached" };

function resolveNextReflowPageSync(
  page: ReflowPageRef,
  linearIndices: readonly number[],
  getCachedPageCount: (sectionIndex: number) => number | null
): SyncPageStep {
  if (linearIndices.length === 0) return { status: "boundary" };
  if (page.pageIndex + 1 < page.pageCount) {
    return {
      status: "ok",
      page: {
        sectionIndex: page.sectionIndex,
        pageIndex: page.pageIndex + 1,
        pageCount: page.pageCount,
      },
    };
  }
  const nextSection = findAdjacentLinearSectionIndex(page.sectionIndex, linearIndices, 1);
  if (nextSection === null) return { status: "boundary" };
  const cachedCount = getCachedPageCount(nextSection);
  if (cachedCount === null) return { status: "uncached" };
  return {
    status: "ok",
    page: { sectionIndex: nextSection, pageIndex: 0, pageCount: Math.max(1, cachedCount) },
  };
}

function resolvePrevReflowPageSync(
  page: ReflowPageRef,
  linearIndices: readonly number[],
  getCachedPageCount: (sectionIndex: number) => number | null
): SyncPageStep {
  if (linearIndices.length === 0) return { status: "boundary" };
  if (page.pageIndex > 0) {
    return {
      status: "ok",
      page: {
        sectionIndex: page.sectionIndex,
        pageIndex: page.pageIndex - 1,
        pageCount: page.pageCount,
      },
    };
  }
  const prevSection = findAdjacentLinearSectionIndex(page.sectionIndex, linearIndices, -1);
  if (prevSection === null) return { status: "boundary" };
  const cachedCount = getCachedPageCount(prevSection);
  if (cachedCount === null) return { status: "uncached" };
  const prevCount = Math.max(1, cachedCount);
  return {
    status: "ok",
    page: { sectionIndex: prevSection, pageIndex: prevCount - 1, pageCount: prevCount },
  };
}

/** Synchronously steps one spread using cached section page counts; returns `null` at boundary or cache miss. */
export function stepReflowSpreadSync(
  current: ReflowSpread,
  direction: 1 | -1,
  linearIndices: readonly number[],
  getCachedPageCount: (sectionIndex: number) => number | null
): ReflowSpread | null {
  const ordered = current.orderedPages;
  if (ordered.length === 0) return null;

  const { twoPage, rtl } = current;
  if (direction > 0) {
    const step1 = resolveNextReflowPageSync(
      ordered[ordered.length - 1],
      linearIndices,
      getCachedPageCount
    );
    if (step1.status !== "ok") return null;
    if (!twoPage) {
      return buildReflowSpread(step1.page, null, { twoPage: false, rtl });
    }
    const step2 = resolveNextReflowPageSync(step1.page, linearIndices, getCachedPageCount);
    if (step2.status === "uncached") return null;
    return buildReflowSpread(step1.page, step2.status === "ok" ? step2.page : null, {
      twoPage: true,
      rtl,
      soloCenter: step2.status === "boundary",
    });
  }

  const step2 = resolvePrevReflowPageSync(ordered[0], linearIndices, getCachedPageCount);
  if (step2.status !== "ok") return null;
  if (!twoPage) {
    return buildReflowSpread(step2.page, null, { twoPage: false, rtl });
  }
  if (isFirstReflowPage(step2.page, linearIndices)) {
    return buildReflowSpread(step2.page, null, { twoPage: true, rtl, soloCenter: true });
  }
  const step1 = resolvePrevReflowPageSync(step2.page, linearIndices, getCachedPageCount);
  if (step1.status === "uncached") return null;
  if (step1.status === "boundary" || isFirstReflowPage(step1.page, linearIndices)) {
    return buildReflowSpread(step2.page, null, { twoPage: true, rtl, soloCenter: true });
  }
  return buildReflowSpread(step1.page, step2.page, { twoPage: true, rtl });
}

/** Builds the final spread at the end of the book. */
export async function buildEndSpread(
  linearIndices: readonly number[],
  options: { twoPage: boolean; rtl: boolean },
  getPageCount: ReflowPageCountResolver
): Promise<ReflowSpread | null> {
  if (linearIndices.length === 0) return null;
  const { twoPage, rtl } = options;
  const lastSection = linearIndices[linearIndices.length - 1];
  const lastCount = Math.max(1, await getPageCount(lastSection));
  const lastPage: ReflowPageRef = {
    sectionIndex: lastSection,
    pageIndex: lastCount - 1,
    pageCount: lastCount,
  };

  if (!twoPage || isFirstReflowPage(lastPage, linearIndices)) {
    return buildReflowSpread(lastPage, null, {
      twoPage,
      rtl,
      soloCenter: twoPage && isFirstReflowPage(lastPage, linearIndices),
    });
  }

  const prevPage = await resolvePrevReflowPage(lastPage, linearIndices, getPageCount);
  if (!prevPage || isFirstReflowPage(prevPage, linearIndices)) {
    return buildReflowSpread(lastPage, null, { twoPage: true, rtl, soloCenter: true });
  }

  return buildReflowSpread(prevPage, lastPage, { twoPage: true, rtl });
}

/** Computes approximate whole-book reading fraction (weighted by spine section sizes) and bounds. */
export function computeReflowBookProgress(
  spread: ReflowSpread | null,
  linearIndices: readonly number[],
  sectionSizes: ReadonlyArray<number>
): { fraction: number; atStart: boolean; atEnd: boolean } {
  if (!spread || spread.orderedPages.length === 0 || linearIndices.length === 0) {
    return { fraction: 0, atStart: true, atEnd: true };
  }

  const firstVisible = spread.orderedPages[0];
  const lastVisible = spread.orderedPages[spread.orderedPages.length - 1];
  const firstLinear = linearIndices[0];
  const lastLinear = linearIndices[linearIndices.length - 1];

  const atStart = firstVisible.sectionIndex === firstLinear && firstVisible.pageIndex === 0;
  const atEnd =
    lastVisible.sectionIndex === lastLinear &&
    lastVisible.pageIndex >= Math.max(0, lastVisible.pageCount - 1);

  if (atStart) {
    return { fraction: 0, atStart: true, atEnd };
  }
  if (atEnd) {
    return { fraction: 1, atStart, atEnd: true };
  }

  let totalWeight = 0;
  const weights = new Map<number, number>();
  for (const idx of linearIndices) {
    const w = Math.max(1, sectionSizes[idx] ?? 1);
    weights.set(idx, w);
    totalWeight += w;
  }
  if (totalWeight <= 0) {
    return { fraction: 0, atStart, atEnd };
  }

  let beforeWeight = 0;
  for (const idx of linearIndices) {
    if (idx === lastVisible.sectionIndex) break;
    beforeWeight += weights.get(idx) ?? 1;
  }
  const activeWeight = weights.get(lastVisible.sectionIndex) ?? 1;
  const sectionFrac = (lastVisible.pageIndex + 1) / Math.max(1, lastVisible.pageCount);
  const fraction = Math.max(0, Math.min(1, (beforeWeight + activeWeight * sectionFrac) / totalWeight));

  return { fraction, atStart, atEnd };
}

/**
 * Maps a resolved `Range` or cross-iframe `Element` anchor (e.g. `#fragment` links)
 * to its 0-based multi-column page index inside a reflowable slot.
 */
export function resolveReflowTargetPage(params: {
  target: unknown;
  slotWidth: number;
  pageCount: number;
  columnsRtl: boolean;
  createRange?: () => Range;
}): number | null {
  const { target, slotWidth, pageCount, columnsRtl, createRange } = params;
  if (!target || !Number.isFinite(slotWidth) || slotWidth <= 0 || pageCount <= 0) {
    return null;
  }

  let rect: DOMRect | null = null;
  // Check cross-realm Element (`nodeType === 1`) before Range methods so iframe `#fragment` anchors work.
  if (isElementNode(target) && typeof target.getBoundingClientRect === "function") {
    rect = target.getBoundingClientRect();
  } else if (typeof (target as Range).getBoundingClientRect === "function") {
    let probeRange = target as Range;
    // Collapsed text ranges can report all-zero bounding rects in multi-column layouts,
    // so expand a cloned 1-char probe range around the saved text offset first.
    if (probeRange.collapsed) {
      const container = probeRange.startContainer as { nodeType?: number; length?: number } | null;
      if (container && container.nodeType === 3 && createRange) {
        const len = container.length ?? 0;
        if (len > 0) {
          const expanded = createRange();
          const textNode = probeRange.startContainer as Text;
          if (probeRange.startOffset < len) {
            expanded.setStart(textNode, probeRange.startOffset);
            expanded.setEnd(textNode, probeRange.startOffset + 1);
          } else {
            expanded.setStart(textNode, probeRange.startOffset - 1);
            expanded.setEnd(textNode, probeRange.startOffset);
          }
          probeRange = expanded;
        }
      } else if (
        isElementNode(probeRange.startContainer) &&
        typeof probeRange.startContainer.getBoundingClientRect === "function"
      ) {
        rect = probeRange.startContainer.getBoundingClientRect();
      }
    }

    if (!rect) {
      const rects = typeof probeRange.getClientRects === "function" ? probeRange.getClientRects() : [];
      for (let i = 0; i < rects.length; i += 1) {
        const candidate = rects[i];
        if (candidate && (candidate.width > 0 || candidate.height > 0)) {
          rect = candidate;
          break;
        }
      }
      if (!rect) {
        rect = probeRange.getBoundingClientRect();
      }
    }
  }

  if (!rect || (rect.width === 0 && rect.height === 0 && rect.left === 0)) {
    return null;
  }

  const maxPage = Math.max(0, pageCount - 1);
  if (columnsRtl) {
    const distFromRight = pageCount * slotWidth - rect.right;
    return Math.max(0, Math.min(maxPage, Math.floor(Math.max(0, distFromRight) / slotWidth)));
  }
  return Math.max(0, Math.min(maxPage, Math.floor(Math.max(0, rect.left) / slotWidth)));
}
