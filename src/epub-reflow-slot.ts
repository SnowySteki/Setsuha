// Shared DOM slot helpers for reflowable EPUB chapter iframes.
// Used identically by `src/epub-reflow.ts` and the hidden `src/epub-capture-helper.ts`
// renderer so typography, column geometry, RTL mirroring, and SVG fixes stay 100% pixel-identical.

import {
  buildReflowTypographyCss,
  type EpubTypographySettings,
  type ReflowSlotMetrics,
} from "./epub-reflow-layout";
import { pickOpaqueBackgroundColor, shouldPreserveSvgImageAspectRatio } from "./spread";

export const REFLOW_FONT_LOAD_TIMEOUT_MS = 250;
export const REFLOW_IMAGE_LOAD_TIMEOUT_MS = 600;
export const LIGHT_PAPER_BG = "#ffffff";
export const DARK_PAPER_BG = "#1e1e1e";

export type ReflowTheme = "light" | "dark";

export interface MountedReflowSlot {
  sectionIndex: number;
  slotEl: HTMLDivElement;
  iframeEl: HTMLIFrameElement;
  doc: Document | null;
  beforeStyleEl: HTMLStyleElement | null;
  afterStyleEl: HTMLStyleElement | null;
  colStyleEl: HTMLStyleElement | null;
  columnsRtl: boolean;
  backgroundColor: string;
  pageCount: number;
  lastStyleKey: string;
  lastTypographyKey: string;
  lastLayoutKey: string;
}

export class SupersededReflowLoadError extends Error {
  constructor(message = "Superseded EPUB reflow slot load.") {
    super(message);
    this.name = "SupersededReflowLoadError";
  }
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function waitMs(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

export function fixStretchedSvgImages(doc: Document): void {
  for (const svg of doc.querySelectorAll("svg")) {
    const shouldFix = shouldPreserveSvgImageAspectRatio({
      preserveAspectRatio: svg.getAttribute("preserveAspectRatio"),
      viewBox: svg.getAttribute("viewBox"),
      hasImage: svg.querySelector("image") !== null,
      hasVectorShapes:
        svg.querySelector("path, rect, circle, ellipse, line, polyline, polygon, text") !== null,
    });
    if (!shouldFix) continue;
    svg.setAttribute("preserveAspectRatio", "xMidYMid meet");
    for (const img of svg.querySelectorAll("image")) {
      if (img.getAttribute("preserveAspectRatio")?.trim().toLowerCase() === "none") {
        img.setAttribute("preserveAspectRatio", "xMidYMid meet");
      }
    }
  }
}

export async function waitForSlotAssetsReady(doc: Document): Promise<void> {
  const fontsReady = doc.fonts?.ready
    ? Promise.race([doc.fonts.ready.catch(() => undefined), waitMs(REFLOW_FONT_LOAD_TIMEOUT_MS)])
    : Promise.resolve();

  const pendingImages: Promise<void>[] = [];
  for (const img of doc.querySelectorAll("img")) {
    if (img.complete) continue;
    pendingImages.push(
      new Promise<void>((resolve) => {
        const done = () => resolve();
        img.addEventListener("load", done, { once: true });
        img.addEventListener("error", done, { once: true });
      })
    );
  }

  const imagesReady =
    pendingImages.length > 0
      ? Promise.race([
          Promise.all(pendingImages).then(() => undefined),
          waitMs(REFLOW_IMAGE_LOAD_TIMEOUT_MS),
        ])
      : Promise.resolve();

  await Promise.all([fontsReady, imagesReady]);
}

export function getSlotSurfaceBg(slot: MountedReflowSlot, theme: ReflowTheme): string {
  return theme === "dark" ? DARK_PAPER_BG : slot.backgroundColor;
}

export function buildSlotLayoutKey(metrics: ReflowSlotMetrics): string {
  return `${metrics.slotWidth}:${metrics.slotHeight}:${metrics.marginY}:${metrics.padX}:${metrics.colWidth}:${metrics.colGap}`;
}

export function buildSlotStyleKey(
  metrics: ReflowSlotMetrics,
  fontScale: number,
  theme: ReflowTheme,
  typography: EpubTypographySettings
): string {
  const { typographyKey } = buildReflowTypographyCss({ fontScale, theme, typography });
  return `${buildSlotLayoutKey(metrics)}:${typographyKey}`;
}

export function applySlotThemeAndTypography(
  slot: MountedReflowSlot,
  fontScale: number,
  theme: ReflowTheme,
  typography: EpubTypographySettings
): void {
  const doc = slot.doc;
  if (!doc) return;

  const { beforeCss, afterCss, typographyKey } = buildReflowTypographyCss({
    fontScale,
    theme,
    typography,
  });
  if (slot.lastTypographyKey === typographyKey) return;
  slot.lastTypographyKey = typographyKey;

  if (slot.beforeStyleEl) {
    slot.beforeStyleEl.textContent = beforeCss;
  }
  if (slot.afterStyleEl) {
    slot.afterStyleEl.textContent = afterCss;
  }

  slot.iframeEl.style.colorScheme = theme;
}

export function applySlotColumnStyles(
  slot: MountedReflowSlot,
  metrics: ReflowSlotMetrics,
  fontScale: number,
  theme: ReflowTheme,
  typography: EpubTypographySettings
): void {
  const doc = slot.doc;
  if (!doc) return;

  applySlotThemeAndTypography(slot, fontScale, theme, typography);

  const layoutKey = buildSlotLayoutKey(metrics);
  if (slot.lastLayoutKey !== layoutKey) {
    slot.lastLayoutKey = layoutKey;

    if (slot.colStyleEl) {
      slot.colStyleEl.textContent = `
        html {
          box-sizing: border-box !important;
          column-width: ${metrics.colWidth}px !important;
          column-gap: ${metrics.colGap}px !important;
          column-fill: auto !important;
          width: ${metrics.slotWidth}px !important;
          height: ${metrics.slotHeight}px !important;
          padding: 0 ${metrics.padX}px !important;
          margin: 0 !important;
          border: 0 !important;
          overflow: hidden !important;
          overflow-wrap: break-word !important;
          position: static !important;
          max-width: none !important;
          max-height: none !important;
          min-width: 0 !important;
          min-height: 0 !important;
          touch-action: none !important;
        }
        body {
          margin: 0 !important;
          max-width: none !important;
          max-height: none !important;
        }
        img, svg, video {
          max-height: ${metrics.slotHeight}px !important;
          max-width: 100% !important;
          object-fit: contain !important;
          page-break-inside: avoid !important;
          break-inside: avoid !important;
          box-sizing: border-box !important;
        }
      `;
    }

    doc.documentElement.style.setProperty("--pl-vw", `${(metrics.slotWidth / 100).toFixed(3)}px`);
  }

  slot.lastStyleKey = buildSlotStyleKey(metrics, fontScale, theme, typography);

  // Clear RTL offset before measuring raw column extent, then re-apply on commit.
  doc.documentElement.style.marginLeft = "";
  slot.slotEl.style.width = `${metrics.slotWidth}px`;
  slot.slotEl.style.height = `${metrics.slotHeight}px`;
  slot.iframeEl.style.width = `${metrics.slotWidth}px`;
  slot.iframeEl.style.height = `${metrics.slotHeight}px`;
  slot.iframeEl.style.transform = "";
}

export function measureSlotPageCount(slot: MountedReflowSlot, metrics: ReflowSlotMetrics): number {
  const doc = slot.doc;
  if (!doc || !doc.body) return 1;

  const rootRect = doc.documentElement.getBoundingClientRect();
  const range = doc.createRange();
  range.selectNodeContents(doc.body);
  const contentRect = range.getBoundingClientRect();

  let contentEnd = 0;
  if (contentRect.width > 0 || contentRect.height > 0) {
    contentEnd = slot.columnsRtl
      ? rootRect.right - contentRect.left
      : contentRect.right - rootRect.left;
  } else {
    contentEnd = doc.documentElement.scrollWidth;
  }

  const pageCount = Math.max(1, Math.ceil((contentEnd - 4) / Math.max(1, metrics.slotWidth)));
  slot.pageCount = pageCount;
  return pageCount;
}

export function positionMountedSlot(
  slot: MountedReflowSlot,
  startPage: number,
  spanCols: 1 | 2,
  slotLeftPx: number,
  metrics: ReflowSlotMetrics,
  theme: ReflowTheme
): void {
  const totalW = Math.max(1, slot.pageCount) * metrics.slotWidth;
  const visibleW = spanCols * metrics.slotWidth;
  const doc = slot.doc;

  if (doc) {
    const targetMarginLeft =
      slot.columnsRtl && slot.pageCount > 1
        ? `${(slot.pageCount - 1) * metrics.slotWidth}px`
        : "";
    if (doc.documentElement.style.marginLeft !== targetMarginLeft) {
      doc.documentElement.style.marginLeft = targetMarginLeft;
    }
  }

  slot.slotEl.classList.remove("is-staging");
  const leftCss = `${slotLeftPx}px`;
  const topCss = `${metrics.marginY}px`;
  const visibleWCss = `${visibleW}px`;
  const heightCss = `${metrics.slotHeight}px`;
  const totalWCss = `${totalW}px`;
  const bgCss = getSlotSurfaceBg(slot, theme);

  // Skip unchanged geometry writes so same-chapter page flips only update transform.
  if (slot.slotEl.style.left !== leftCss) slot.slotEl.style.left = leftCss;
  if (slot.slotEl.style.top !== topCss) slot.slotEl.style.top = topCss;
  if (slot.slotEl.style.width !== visibleWCss) slot.slotEl.style.width = visibleWCss;
  if (slot.slotEl.style.height !== heightCss) slot.slotEl.style.height = heightCss;
  if (slot.slotEl.style.backgroundColor !== bgCss) slot.slotEl.style.backgroundColor = bgCss;

  if (slot.iframeEl.style.width !== totalWCss) slot.iframeEl.style.width = totalWCss;
  if (slot.iframeEl.style.height !== heightCss) slot.iframeEl.style.height = heightCss;

  const maxStart = Math.max(0, slot.pageCount - spanCols);
  const safeStart = clamp(startPage, 0, maxStart);
  const tx = slot.columnsRtl
    ? -((slot.pageCount - spanCols - safeStart) * metrics.slotWidth)
    : -(safeStart * metrics.slotWidth);
  slot.iframeEl.style.transform = `translate3d(${tx}px, 0, 0)`;
}

export function disposeReflowSlotElement(
  slot: MountedReflowSlot,
  onUnwireDocument?: (doc: Document) => void
): void {
  if (slot.doc) {
    onUnwireDocument?.(slot.doc);
  }
  try {
    slot.iframeEl.src = "about:blank";
  } catch {
    // Ignore cleanup errors on detaching iframes.
  }
  slot.slotEl.remove();
}

export async function mountReflowIframeSlotFromUrl(options: {
  sectionIndex: number;
  srcUrl: string;
  sheetEl: HTMLElement;
  metrics: ReflowSlotMetrics;
  packageDir: "ltr" | "rtl" | null;
  getFontScale: () => number;
  getResolvedTheme: () => ReflowTheme;
  getTypography: () => EpubTypographySettings;
  isStale: () => boolean;
  onWireDocument?: (slot: MountedReflowSlot, doc: Document) => void;
  onUnwireDocument?: (doc: Document) => void;
}): Promise<MountedReflowSlot> {
  const {
    sectionIndex,
    srcUrl,
    sheetEl,
    metrics,
    packageDir,
    getFontScale,
    getResolvedTheme,
    getTypography,
    isStale,
    onWireDocument,
    onUnwireDocument,
  } = options;

  if (isStale()) {
    throw new SupersededReflowLoadError();
  }

  const slotEl = document.createElement("div");
  slotEl.className = "epub-reflow-slot is-staging";

  const iframeEl = document.createElement("iframe");
  iframeEl.className = "epub-reflow-iframe";
  // Never grant allow-scripts to chapter documents; parent document handles navigation and layout.
  iframeEl.setAttribute("sandbox", "allow-same-origin");
  iframeEl.setAttribute("scrolling", "no");

  slotEl.append(iframeEl);
  sheetEl.append(slotEl);

  const slot: MountedReflowSlot = {
    sectionIndex,
    slotEl,
    iframeEl,
    doc: null,
    beforeStyleEl: null,
    afterStyleEl: null,
    colStyleEl: null,
    columnsRtl: packageDir === "rtl",
    backgroundColor: LIGHT_PAPER_BG,
    pageCount: 1,
    lastStyleKey: "",
    lastTypographyKey: "",
    lastLayoutKey: "",
  };

  try {
    await new Promise<void>((resolve, reject) => {
      const onLoad = () => resolve();
      const onError = () => reject(new Error(`Failed to render section ${sectionIndex}.`));
      iframeEl.addEventListener("load", onLoad, { once: true });
      iframeEl.addEventListener("error", onError, { once: true });
      iframeEl.src = srcUrl;
    });

    if (isStale()) {
      throw new SupersededReflowLoadError();
    }

    const doc = iframeEl.contentDocument;
    if (!doc) {
      throw new Error(`Section ${sectionIndex} document is unavailable.`);
    }
    slot.doc = doc;

    fixStretchedSvgImages(doc);

    const view = doc.defaultView;
    if (view) {
      const initialStyle = view.getComputedStyle(doc.documentElement);
      const isHorizontalWriting =
        !initialStyle.writingMode || initialStyle.writingMode.startsWith("horizontal");
      if (
        packageDir === "rtl" &&
        isHorizontalWriting &&
        !doc.documentElement.hasAttribute("dir") &&
        !doc.body?.hasAttribute("dir") &&
        initialStyle.direction !== "rtl"
      ) {
        doc.documentElement.setAttribute("dir", "rtl");
      }
      const docStyle = view.getComputedStyle(doc.documentElement);
      slot.columnsRtl = docStyle.direction === "rtl";
      slot.backgroundColor = pickOpaqueBackgroundColor([
        doc.body ? view.getComputedStyle(doc.body).backgroundColor : null,
        docStyle.backgroundColor,
      ]);
    }
    if (doc.body) {
      doc.body.style.background = "none";
    }
    doc.documentElement.style.background = "none";

    const head = doc.head ?? doc.documentElement;
    const beforeStyleEl = doc.createElement("style");
    beforeStyleEl.setAttribute("data-setsuha-reflow", "before");
    head.prepend(beforeStyleEl);

    const afterStyleEl = doc.createElement("style");
    afterStyleEl.setAttribute("data-setsuha-reflow", "after");
    head.append(afterStyleEl);

    const colStyleEl = doc.createElement("style");
    colStyleEl.setAttribute("data-setsuha-reflow", "columns");
    head.append(colStyleEl);

    slot.beforeStyleEl = beforeStyleEl;
    slot.afterStyleEl = afterStyleEl;
    slot.colStyleEl = colStyleEl;

    onWireDocument?.(slot, doc);
    applySlotColumnStyles(slot, metrics, getFontScale(), getResolvedTheme(), getTypography());
    await waitForSlotAssetsReady(doc);
    if (isStale()) {
      throw new SupersededReflowLoadError();
    }

    applySlotColumnStyles(slot, metrics, getFontScale(), getResolvedTheme(), getTypography());
    measureSlotPageCount(slot, metrics);
    return slot;
  } catch (err) {
    disposeReflowSlotElement(slot, onUnwireDocument);
    throw err;
  }
}
