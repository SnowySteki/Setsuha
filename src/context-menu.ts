// Custom frosted Light/Dark right-click context menu across the main window,
// text inputs (with Cut/Copy/Paste/Select all/Voice typing), PDF, CBZ, and
// sandboxed EPUB iframes, structured as an extensible action registry.

import { invoke } from "@tauri-apps/api/core";
import { prefersReducedMotion } from "./page-turn.ts";
import { isElementNode, resolveTargetElement } from "./reader-utils.ts";
import { subscribeSettingsOpen } from "./settings.ts";
import { isSpreadMode, type ReadingDirection, type SpreadMode } from "./spread.ts";
import { subscribeTocState } from "./toc.ts";
import { subscribeSearchState } from "./search.ts";
import { subscribeThumbnailOverviewOpen } from "./thumbnails.ts";

export { isElementNode, resolveTargetElement };

export interface ContextPoint {
  x: number;
  y: number;
}

export interface ContextRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

export interface PdfImageRectLike {
  objectIndex: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ContextMenuLinkInfo {
  label?: string;
  href: string;
  isExternal: boolean;
  onOpen: () => void;
}

export type ContextMenuImageSource =
  | {
      kind: "element";
      imgEl: HTMLImageElement;
      suggestedName?: string;
    }
  | {
      kind: "url";
      url: string;
      suggestedName?: string;
    }
  | {
      kind: "pdf";
      docId: number;
      pageIndex: number;
      objectIndex: number;
      suggestedName?: string;
    };

export interface TextInputContext {
  kind: "text-input";
  inputEl: HTMLInputElement | HTMLTextAreaElement | null;
  hasSelection: boolean;
  hasValue: boolean;
  readOnly: boolean;
  selectedText: string;
  selectionStart: number;
  selectionEnd: number;
}

export interface ReaderContextState {
  kind: "reader";
  format: "pdf" | "cbz" | "epub-reflow" | "epub-fxl";
  selectedText: string;
  link: ContextMenuLinkInfo | null;
  image: ContextMenuImageSource | null;
  canJumpPage: boolean;
  hasToc: boolean;
  canSearch: boolean;
  supportsZoom: boolean;
  isFitActive: boolean;
  canResetZoom: boolean;
  canToggleContinuousScroll?: boolean;
  continuousScroll?: boolean;
  supportsFontScale: boolean;
  canResetFontScale: boolean;
  spreadMode: SpreadMode;
  canChangeSpreadMode: boolean;
  canToggleSeparateCover: boolean;
  separateCover: boolean;
  canToggleReadingDirection: boolean;
  readingDirection: ReadingDirection;
  canToggleGutter: boolean;
  gutterEnabled: boolean;
}

export interface AppContextState {
  kind: "app";
}

export type ContextMenuState = TextInputContext | ReaderContextState | AppContextState;

export type ContextMenuIconName =
  | "cut"
  | "copy"
  | "paste"
  | "select-all"
  | "voice-typing"
  | "open-link"
  | "copy-link"
  | "copy-image"
  | "save-image"
  | "jump-page"
  | "toc"
  | "thumbnails"
  | "overview"
  | "search"
  | "fit"
  | "continuous-scroll"
  | "reset-zoom"
  | "reset-text"
  | "page-view"
  | "cover-page"
  | "reading-dir"
  | "gutter"
  | "reload"
  | "open-file"
  | "settings"
  | "check"
  | "chevron-right";

export interface ContextMenuRuntimeActions {
  copyText: (text: string) => Promise<void>;
  readClipboardText: () => Promise<string>;
  cutInput: (inputCtx: TextInputContext) => Promise<void>;
  copyInput: (inputCtx: TextInputContext) => Promise<void>;
  pasteInput: (inputCtx: TextInputContext) => Promise<void>;
  selectAllInput: (inputCtx: TextInputContext) => void;
  voiceTypeInput: (inputCtx: TextInputContext) => Promise<void>;
  copyImage: (image: ContextMenuImageSource) => Promise<void>;
  saveImage: (image: ContextMenuImageSource) => Promise<void>;
  openFile: () => void;
  openSettings: () => void;
  reader?: ReaderContextMenuProvider | null;
}

export interface ContextMenuActionDefinition {
  id: string;
  group: string;
  label: string;
  shortcut?: string;
  icon?: ContextMenuIconName;
  role?: "menuitem" | "menuitemcheckbox" | "menuitemradio";
  when?: (ctx: ContextMenuState) => boolean;
  disabled?: (ctx: ContextMenuState) => boolean;
  checked?: (ctx: ContextMenuState) => boolean;
  children?: ContextMenuActionDefinition[];
  run?: (ctx: ContextMenuState, runtime: ContextMenuRuntimeActions) => void | Promise<void>;
}

export type ContextMenuEntry =
  | { kind: "separator" }
  | {
      kind: "item";
      id: string;
      label: string;
      shortcut?: string;
      icon?: ContextMenuIconName;
      role: "menuitem" | "menuitemcheckbox" | "menuitemradio";
      disabled: boolean;
      checked: boolean;
      children?: ContextMenuEntry[];
      action: ContextMenuActionDefinition;
    };

export interface ReaderContextMenuProvider {
  id: string;
  getViewportEl: () => HTMLElement | null;
  resolveContext: (params: {
    target: EventTarget | null;
    doc: Document;
    clientX: number;
    clientY: number;
    parentX: number;
    parentY: number;
    selectedText: string;
  }) => ReaderContextState | null;
  jumpToPage: () => void;
  toggleToc?: () => void;
  toggleThumbnails?: () => void;
  toggleOverview?: () => void;
  openSearch?: () => void;
  toggleFit?: () => void;
  toggleContinuousScroll?: () => void;
  resetZoom?: () => void;
  resetFontScale?: () => void;
  setSpreadMode: (mode: SpreadMode) => void;
  toggleSeparateCover?: () => void;
  toggleReadingDirection?: () => void;
  toggleGutter?: () => void;
  reloadPage: () => void;
}

export interface ContextMenuInitOptions {
  openFile: () => void;
  openSettings: () => void;
  renderIcon?: (name: ContextMenuIconName) => SVGElement | null;
}

export const CONTEXT_MENU_MARGIN_PX = 8;
export const CONTEXT_MENU_TOP_INSET_PX = 0;
export const CONTEXT_SUBMENU_OVERLAP_X_PX = 4;
export const CONTEXT_SUBMENU_OFFSET_Y_PX = -4;
export const CONTEXT_MENU_CLOSE_MS = 80;
export const CONTEXT_SUBMENU_CLOSE_MS = 70;
export const SUBMENU_HOVER_OPEN_DELAY_MS = 70;
export const SUBMENU_SAFE_TRIANGLE_DWELL_MS = 240;
export const SUBMENU_TRAJECTORY_WINDOW_MS = 120;
export const SUBMENU_TRIANGLE_APEX_PAD_PX = 4;
export const SUBMENU_TRIANGLE_EDGE_PAD_PX = 8;
export const MAX_SUGGESTED_IMAGE_NAME_CHARS = 120;
const MAX_CLIPBOARD_IMAGE_PIXELS = 36_000_000;
const MAX_IMAGE_DATA_URI_CHARS = 180_000_000;
const SUBMENU_TRAIL_MAX_AGE_MS = 250;
const SUBMENU_TRAIL_MAX_SAMPLES = 8;

export interface SubmenuTrajectorySample {
  x: number;
  y: number;
  t: number;
}

export interface SubmenuTrajectoryCheckInput {
  anchor: ContextPoint;
  current: ContextPoint;
  submenuRect: { left: number; top: number; right: number; bottom: number };
  submenuSide: "left" | "right";
  apexPadPx?: number;
  edgePadPx?: number;
}

/**
 * Strips control characters, caps code points without splitting surrogate pairs,
 * and percent-encodes suggested image filenames into an ASCII-safe HTTP header value.
 */
export function encodeSuggestedImageNameHeader(
  rawName?: string,
  fallback = "image.png"
): string {
  const stripControlsAndTrim = (value: string): string => {
    let cleaned = "";
    for (const ch of value) {
      const code = ch.codePointAt(0) ?? 0;
      if (code < 0x20 || code === 0x7f) continue;
      cleaned += ch;
    }
    return cleaned.trim();
  };

  const safeFallback = stripControlsAndTrim(fallback) || "image.png";
  const candidate = stripControlsAndTrim(rawName ?? "") || safeFallback;
  const capped = Array.from(candidate).slice(0, MAX_SUGGESTED_IMAGE_NAME_CHARS).join("");

  try {
    return encodeURIComponent(capped);
  } catch {
    try {
      return encodeURIComponent(safeFallback);
    } catch {
      return "image.png";
    }
  }
}

/**
 * Decodes an inline `data:image/...` URI directly in JS without `fetch()`,
 * because main-window CSP `connect-src` intentionally blocks `data:` fetches.
 */
export function decodeImageDataUri(url: string): Uint8Array | null {
  if (typeof url !== "string" || url.length > MAX_IMAGE_DATA_URI_CHARS) {
    return null;
  }
  const trimmed = url.trim();
  if (!/^data:/i.test(trimmed)) {
    return null;
  }
  const commaIdx = trimmed.indexOf(",");
  if (commaIdx < 0) {
    return null;
  }

  const meta = trimmed.slice(5, commaIdx);
  const payload = trimmed.slice(commaIdx + 1);
  if (!payload) {
    return null;
  }

  const parts = meta
    .split(";")
    .map((part) => part.trim())
    .filter(Boolean);
  const mime = (parts[0] ?? "").toLowerCase();
  if (!mime.startsWith("image/")) {
    return null;
  }

  const isBase64 = parts.slice(1).some((part) => part.toLowerCase() === "base64");
  try {
    if (isBase64) {
      const normalized = payload.replace(/\s+/g, "");
      if (!normalized) return null;
      const binary = atob(normalized);
      if (binary.length === 0) return null;
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i += 1) {
        bytes[i] = binary.charCodeAt(i);
      }
      return bytes;
    }

    const decoded = decodeURIComponent(payload);
    if (!decoded) return null;
    const encoded = new TextEncoder().encode(decoded);
    return encoded.byteLength > 0 ? encoded : null;
  } catch {
    return null;
  }
}

const EDITABLE_INPUT_TYPES = new Set([
  "",
  "text",
  "search",
  "url",
  "tel",
  "email",
  "password",
  "number",
]);

/** Translates client coordinates inside an iframe (handling CSS scale transforms) to main-window coords. */
export function translateClientPointToWindow(
  point: ContextPoint,
  frameRect?: { left: number; top: number; width: number; height: number } | null,
  frameOffsetSize?: { width: number; height: number } | null
): ContextPoint {
  if (!frameRect) {
    return { x: point.x, y: point.y };
  }
  const baseW =
    frameOffsetSize && frameOffsetSize.width > 0 ? frameOffsetSize.width : frameRect.width;
  const baseH =
    frameOffsetSize && frameOffsetSize.height > 0 ? frameOffsetSize.height : frameRect.height;
  const scaleX = baseW > 0 ? frameRect.width / baseW : 1;
  const scaleY = baseH > 0 ? frameRect.height / baseH : 1;
  return {
    x: frameRect.left + point.x * scaleX,
    y: frameRect.top + point.y * scaleY,
  };
}

/** Clamps primary context menu coordinates strictly inside the main window bounds. */
export function clampContextMenuPosition(params: {
  anchorX: number;
  anchorY: number;
  menuWidth: number;
  menuHeight: number;
  viewportWidth: number;
  viewportHeight: number;
  margin?: number;
  topInset?: number;
}): ContextPoint {
  const margin = params.margin ?? CONTEXT_MENU_MARGIN_PX;
  const minX = margin;
  const minY = Math.max(margin, params.topInset ?? CONTEXT_MENU_TOP_INSET_PX);
  const maxX = Math.max(minX, params.viewportWidth - params.menuWidth - margin);
  const maxY = Math.max(minY, params.viewportHeight - params.menuHeight - margin);

  let x = params.anchorX;
  if (x + params.menuWidth > params.viewportWidth - margin) {
    x = params.anchorX - params.menuWidth;
  }

  let y = params.anchorY;
  if (y + params.menuHeight > params.viewportHeight - margin) {
    y = params.anchorY - params.menuHeight;
  }

  return {
    x: Math.round(Math.max(minX, Math.min(maxX, x))),
    y: Math.round(Math.max(minY, Math.min(maxY, y))),
  };
}

/** Positions a submenu beside its parent item, flipping left near the right edge and clamping vertically. */
export function clampSubmenuPosition(params: {
  parentItemRect: { left: number; top: number; right: number; bottom: number };
  submenuWidth: number;
  submenuHeight: number;
  viewportWidth: number;
  viewportHeight: number;
  margin?: number;
  topInset?: number;
  overlapX?: number;
  offsetY?: number;
}): ContextPoint {
  const margin = params.margin ?? CONTEXT_MENU_MARGIN_PX;
  const overlapX = params.overlapX ?? CONTEXT_SUBMENU_OVERLAP_X_PX;
  const offsetY = params.offsetY ?? CONTEXT_SUBMENU_OFFSET_Y_PX;
  const minX = margin;
  const minY = Math.max(margin, params.topInset ?? CONTEXT_MENU_TOP_INSET_PX);
  const maxX = Math.max(minX, params.viewportWidth - params.submenuWidth - margin);
  const maxY = Math.max(minY, params.viewportHeight - params.submenuHeight - margin);

  let x = params.parentItemRect.right - overlapX;
  if (x + params.submenuWidth > params.viewportWidth - margin) {
    const flippedX = params.parentItemRect.left - params.submenuWidth + overlapX;
    x = flippedX >= minX ? flippedX : maxX;
  }

  let y = params.parentItemRect.top + offsetY;
  if (y + params.submenuHeight > params.viewportHeight - margin) {
    y = params.parentItemRect.bottom - params.submenuHeight - offsetY;
  }

  return {
    x: Math.round(Math.max(minX, Math.min(maxX, x))),
    y: Math.round(Math.max(minY, Math.min(maxY, y))),
  };
}

function cross2d(a: ContextPoint, b: ContextPoint, c: ContextPoint): number {
  return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
}

/** Returns true when `point` lies inside or on the edges of non-degenerate triangle `(a, b, c)`. */
export function isPointInTriangle(
  point: ContextPoint,
  a: ContextPoint,
  b: ContextPoint,
  c: ContextPoint
): boolean {
  if (
    !Number.isFinite(point.x) ||
    !Number.isFinite(point.y) ||
    !Number.isFinite(a.x) ||
    !Number.isFinite(a.y) ||
    !Number.isFinite(b.x) ||
    !Number.isFinite(b.y) ||
    !Number.isFinite(c.x) ||
    !Number.isFinite(c.y)
  ) {
    return false;
  }
  const area2 = cross2d(a, b, c);
  if (Math.abs(area2) <= 1e-6) {
    return false;
  }
  const d1 = cross2d(point, a, b);
  const d2 = cross2d(point, b, c);
  const d3 = cross2d(point, c, a);
  const hasNeg = d1 < -1e-6 || d2 < -1e-6 || d3 < -1e-6;
  const hasPos = d1 > 1e-6 || d2 > 1e-6 || d3 > 1e-6;
  return !(hasNeg && hasPos);
}

/** Picks the oldest cursor sample inside `windowMs` to form a stable safe-triangle apex. */
export function pickTrajectoryAnchor(
  trail: readonly SubmenuTrajectorySample[],
  nowMs: number,
  windowMs: number = SUBMENU_TRAJECTORY_WINDOW_MS
): ContextPoint | null {
  if (!Array.isArray(trail) || trail.length === 0) {
    return null;
  }
  const safeWindow = Number.isFinite(windowMs) && windowMs >= 0 ? windowMs : SUBMENU_TRAJECTORY_WINDOW_MS;
  for (let i = 0; i < trail.length; i += 1) {
    const sample = trail[i];
    if (
      Number.isFinite(sample.x) &&
      Number.isFinite(sample.y) &&
      Number.isFinite(sample.t) &&
      nowMs - sample.t <= safeWindow
    ) {
      return { x: sample.x, y: sample.y };
    }
  }
  const last = trail[trail.length - 1];
  if (last && Number.isFinite(last.x) && Number.isFinite(last.y)) {
    return { x: last.x, y: last.y };
  }
  return null;
}

/** Returns true when cursor motion stays inside the triangular corridor toward the open submenu. */
export function isCursorMovingTowardSubmenu(input: SubmenuTrajectoryCheckInput): boolean {
  const { anchor, current, submenuRect, submenuSide } = input;
  if (
    !Number.isFinite(anchor.x) ||
    !Number.isFinite(anchor.y) ||
    !Number.isFinite(current.x) ||
    !Number.isFinite(current.y) ||
    !Number.isFinite(submenuRect.left) ||
    !Number.isFinite(submenuRect.top) ||
    !Number.isFinite(submenuRect.right) ||
    !Number.isFinite(submenuRect.bottom) ||
    submenuRect.right <= submenuRect.left ||
    submenuRect.bottom <= submenuRect.top
  ) {
    return false;
  }

  // Pulling away horizontally from the open submenu cancels safe protection immediately.
  if (submenuSide === "right" ? current.x < anchor.x - 2 : current.x > anchor.x + 2) {
    return false;
  }

  const apexPad =
    typeof input.apexPadPx === "number" && Number.isFinite(input.apexPadPx)
      ? Math.max(0, input.apexPadPx)
      : SUBMENU_TRIANGLE_APEX_PAD_PX;
  const edgePad =
    typeof input.edgePadPx === "number" && Number.isFinite(input.edgePadPx)
      ? Math.max(0, input.edgePadPx)
      : SUBMENU_TRIANGLE_EDGE_PAD_PX;

  const paddedTop = submenuRect.top - edgePad;
  const paddedBottom = submenuRect.bottom + edgePad;

  if (submenuSide === "right") {
    if (current.x >= submenuRect.left && current.y >= paddedTop && current.y <= paddedBottom) {
      return true;
    }
    const apex = { x: anchor.x - apexPad, y: anchor.y };
    const topVertex = { x: submenuRect.left, y: paddedTop };
    const bottomVertex = { x: submenuRect.left, y: paddedBottom };
    return isPointInTriangle(current, apex, topVertex, bottomVertex);
  }

  if (current.x <= submenuRect.right && current.y >= paddedTop && current.y <= paddedBottom) {
    return true;
  }
  const apex = { x: anchor.x + apexPad, y: anchor.y };
  const topVertex = { x: submenuRect.right, y: paddedTop };
  const bottomVertex = { x: submenuRect.right, y: paddedBottom };
  return isPointInTriangle(current, apex, topVertex, bottomVertex);
}

/** Returns true when `target` is a text input or textarea eligible for custom text-edit actions. */
export function isTextInputElement(
  target: unknown
): target is HTMLInputElement | HTMLTextAreaElement {
  if (!target || typeof target !== "object") return false;
  const candidate = target as { tagName?: unknown; type?: unknown };
  if (typeof candidate.tagName !== "string") return false;
  const tag = candidate.tagName.toUpperCase();
  if (tag === "TEXTAREA") return true;
  if (tag === "INPUT") {
    const rawType = typeof candidate.type === "string" ? candidate.type.toLowerCase() : "text";
    return EDITABLE_INPUT_TYPES.has(rawType);
  }
  return false;
}

/** Extracts selection and readonly state from a text input element cleanly. */
export function resolveTextInputContext(
  target: HTMLInputElement | HTMLTextAreaElement
): TextInputContext {
  const value = target.value ?? "";
  const start = typeof target.selectionStart === "number" ? target.selectionStart : value.length;
  const end = typeof target.selectionEnd === "number" ? target.selectionEnd : value.length;
  const lo = Math.max(0, Math.min(start, end));
  const hi = Math.max(lo, Math.min(value.length, Math.max(start, end)));
  const selectedText = value.slice(lo, hi);
  return {
    kind: "text-input",
    inputEl: target,
    hasSelection: hi > lo,
    hasValue: value.length > 0,
    readOnly: Boolean(target.readOnly || target.disabled),
    selectedText,
    selectionStart: lo,
    selectionEnd: hi,
  };
}

/** Hit-tests normalized `[0..1]` PDF image boxes, preferring the smallest / topmost painted image. */
export function hitTestPdfImageRect<T extends PdfImageRectLike>(
  images: readonly T[] | null | undefined,
  normX: number,
  normY: number
): T | null {
  if (!Array.isArray(images) || images.length === 0) return null;
  if (!Number.isFinite(normX) || !Number.isFinite(normY)) return null;

  let best: T | null = null;
  let bestArea = Number.POSITIVE_INFINITY;

  for (const img of images) {
    if (
      img.width <= 0 ||
      img.height <= 0 ||
      normX < img.x ||
      normX > img.x + img.width ||
      normY < img.y ||
      normY > img.y + img.height
    ) {
      continue;
    }
    const area = img.width * img.height;
    if (
      best === null ||
      area < bestArea - 1e-6 ||
      (Math.abs(area - bestArea) <= 1e-6 && img.objectIndex > best.objectIndex)
    ) {
      best = img;
      bestArea = area;
    }
  }

  return best;
}

/** Built-in extensible action list ordered cleanly by group across all contexts. */
export const BUILTIN_CONTEXT_MENU_ACTIONS: readonly ContextMenuActionDefinition[] = [
  // --- Text input actions ---
  {
    id: "input-cut",
    group: "input-edit",
    label: "Cut",
    shortcut: "Ctrl+X",
    icon: "cut",
    when: (ctx) => ctx.kind === "text-input",
    disabled: (ctx) => ctx.kind !== "text-input" || !ctx.hasSelection || ctx.readOnly,
    run: async (ctx, rt) => {
      if (ctx.kind === "text-input") {
        await rt.cutInput(ctx);
      }
    },
  },
  {
    id: "input-copy",
    group: "input-edit",
    label: "Copy",
    shortcut: "Ctrl+C",
    icon: "copy",
    when: (ctx) => ctx.kind === "text-input",
    disabled: (ctx) => ctx.kind !== "text-input" || !ctx.hasSelection,
    run: async (ctx, rt) => {
      if (ctx.kind === "text-input") {
        await rt.copyInput(ctx);
      }
    },
  },
  {
    id: "input-paste",
    group: "input-edit",
    label: "Paste",
    shortcut: "Ctrl+V",
    icon: "paste",
    when: (ctx) => ctx.kind === "text-input",
    disabled: (ctx) => ctx.kind !== "text-input" || ctx.readOnly,
    run: async (ctx, rt) => {
      if (ctx.kind === "text-input") {
        await rt.pasteInput(ctx);
      }
    },
  },
  {
    id: "input-select-all",
    group: "input-select",
    label: "Select all",
    shortcut: "Ctrl+A",
    icon: "select-all",
    when: (ctx) => ctx.kind === "text-input",
    disabled: (ctx) => ctx.kind !== "text-input" || !ctx.hasValue,
    run: (ctx, rt) => {
      if (ctx.kind === "text-input") {
        rt.selectAllInput(ctx);
      }
    },
  },
  {
    id: "input-voice-typing",
    group: "input-assist",
    label: "Voice typing",
    shortcut: "Win+H",
    icon: "voice-typing",
    when: (ctx) => ctx.kind === "text-input",
    disabled: (ctx) => ctx.kind !== "text-input" || ctx.readOnly,
    run: async (ctx, rt) => {
      if (ctx.kind === "text-input") {
        await rt.voiceTypeInput(ctx);
      }
    },
  },

  // --- Contextual selection / link / image actions ---
  {
    id: "reader-copy-text",
    group: "context",
    label: "Copy",
    shortcut: "Ctrl+C",
    icon: "copy",
    when: (ctx) => ctx.kind === "reader" && ctx.selectedText.length > 0,
    run: async (ctx, rt) => {
      if (ctx.kind === "reader" && ctx.selectedText) {
        await rt.copyText(ctx.selectedText);
      }
    },
  },
  {
    id: "reader-open-link",
    group: "context",
    label: "Open link",
    icon: "open-link",
    when: (ctx) => ctx.kind === "reader" && ctx.link !== null,
    run: (ctx) => {
      if (ctx.kind === "reader" && ctx.link) {
        ctx.link.onOpen();
      }
    },
  },
  {
    id: "reader-copy-link",
    group: "context",
    label: "Copy link address",
    icon: "copy-link",
    when: (ctx) => ctx.kind === "reader" && Boolean(ctx.link?.isExternal && ctx.link.href),
    run: async (ctx, rt) => {
      if (ctx.kind === "reader" && ctx.link?.href) {
        await rt.copyText(ctx.link.href);
      }
    },
  },
  {
    id: "reader-copy-image",
    group: "context",
    label: "Copy image",
    icon: "copy-image",
    when: (ctx) => ctx.kind === "reader" && ctx.image !== null,
    run: async (ctx, rt) => {
      if (ctx.kind === "reader" && ctx.image) {
        await rt.copyImage(ctx.image);
      }
    },
  },
  {
    id: "reader-save-image",
    group: "context",
    label: "Save image as…",
    icon: "save-image",
    when: (ctx) => ctx.kind === "reader" && ctx.image !== null,
    run: async (ctx, rt) => {
      if (ctx.kind === "reader" && ctx.image) {
        await rt.saveImage(ctx.image);
      }
    },
  },

  // --- Navigation ---
  {
    id: "reader-toc",
    group: "navigation",
    label: "Table of Contents",
    shortcut: "T",
    icon: "toc",
    when: (ctx) => ctx.kind === "reader" && ctx.hasToc,
    run: (_ctx, rt) => rt.reader?.toggleToc?.(),
  },
  {
    id: "reader-thumbnails",
    group: "navigation",
    label: "Navigator",
    shortcut: "N",
    icon: "thumbnails",
    when: (ctx) => ctx.kind === "reader",
    run: (_ctx, rt) => rt.reader?.toggleThumbnails?.(),
  },
  {
    id: "reader-overview",
    group: "navigation",
    label: "Overview",
    shortcut: "O",
    icon: "overview",
    when: (ctx) => ctx.kind === "reader",
    run: (_ctx, rt) => rt.reader?.toggleOverview?.(),
  },
  {
    id: "reader-jump-page",
    group: "navigation",
    label: "Jump to page…",
    shortcut: "Ctrl+G",
    icon: "jump-page",
    when: (ctx) => ctx.kind === "reader" && ctx.canJumpPage,
    run: (_ctx, rt) => rt.reader?.jumpToPage(),
  },
  {
    id: "reader-search",
    group: "navigation",
    label: "Find in book…",
    shortcut: "Ctrl+F",
    icon: "search",
    when: (ctx) => ctx.kind === "reader" && ctx.canSearch,
    run: (_ctx, rt) => rt.reader?.openSearch?.(),
  },

  // --- View & Spread ---
  {
    id: "reader-fit",
    group: "view",
    label: "Fit to window",
    shortcut: "F",
    icon: "fit",
    role: "menuitemcheckbox",
    when: (ctx) => ctx.kind === "reader" && ctx.supportsZoom,
    checked: (ctx) => ctx.kind === "reader" && ctx.isFitActive,
    run: (_ctx, rt) => rt.reader?.toggleFit?.(),
  },
  {
    id: "reader-continuous-scroll",
    group: "view",
    label: "Continuous scroll",
    shortcut: "C",
    icon: "continuous-scroll",
    role: "menuitemcheckbox",
    when: (ctx) => ctx.kind === "reader" && Boolean(ctx.canToggleContinuousScroll),
    checked: (ctx) => ctx.kind === "reader" && Boolean(ctx.continuousScroll),
    run: (_ctx, rt) => rt.reader?.toggleContinuousScroll?.(),
  },
  {
    id: "reader-reset-zoom",
    group: "view",
    label: "Reset zoom (100%)",
    shortcut: "Ctrl+0",
    icon: "reset-zoom",
    when: (ctx) => ctx.kind === "reader" && ctx.supportsZoom,
    disabled: (ctx) => ctx.kind !== "reader" || !ctx.canResetZoom,
    run: (_ctx, rt) => rt.reader?.resetZoom?.(),
  },
  {
    id: "reader-reset-font-scale",
    group: "view",
    label: "Reset text size (100%)",
    shortcut: "Ctrl+0",
    icon: "reset-text",
    when: (ctx) => ctx.kind === "reader" && ctx.supportsFontScale,
    disabled: (ctx) => ctx.kind !== "reader" || !ctx.canResetFontScale,
    run: (_ctx, rt) => rt.reader?.resetFontScale?.(),
  },
  {
    id: "reader-page-view",
    group: "view",
    label: "Page view",
    shortcut: "D",
    icon: "page-view",
    when: (ctx) => ctx.kind === "reader",
    disabled: (ctx) => ctx.kind !== "reader" || !ctx.canChangeSpreadMode,
    children: [
      {
        id: "reader-page-view-auto",
        group: "spread-mode",
        label: "Auto",
        role: "menuitemradio",
        checked: (ctx) => ctx.kind === "reader" && ctx.spreadMode === "auto",
        run: (_ctx, rt) => rt.reader?.setSpreadMode("auto"),
      },
      {
        id: "reader-page-view-single",
        group: "spread-mode",
        label: "Single page",
        role: "menuitemradio",
        checked: (ctx) => ctx.kind === "reader" && ctx.spreadMode === "single",
        run: (_ctx, rt) => rt.reader?.setSpreadMode("single"),
      },
      {
        id: "reader-page-view-double",
        group: "spread-mode",
        label: "Double page",
        role: "menuitemradio",
        checked: (ctx) => ctx.kind === "reader" && ctx.spreadMode === "double",
        run: (_ctx, rt) => rt.reader?.setSpreadMode("double"),
      },
    ],
  },
  {
    id: "reader-separate-cover",
    group: "view",
    label: "Separate cover page",
    icon: "cover-page",
    role: "menuitemcheckbox",
    when: (ctx) => ctx.kind === "reader" && ctx.canToggleSeparateCover,
    checked: (ctx) => ctx.kind === "reader" && ctx.separateCover,
    run: (_ctx, rt) => rt.reader?.toggleSeparateCover?.(),
  },
  {
    id: "reader-rtl-direction",
    group: "view",
    label: "Right-to-left reading",
    icon: "reading-dir",
    role: "menuitemcheckbox",
    when: (ctx) => ctx.kind === "reader" && ctx.canToggleReadingDirection,
    checked: (ctx) => ctx.kind === "reader" && ctx.readingDirection === "rtl",
    run: (_ctx, rt) => rt.reader?.toggleReadingDirection?.(),
  },
  {
    id: "reader-gutter",
    group: "view",
    label: "Center gutter",
    shortcut: "G",
    icon: "gutter",
    role: "menuitemcheckbox",
    when: (ctx) => ctx.kind === "reader" && ctx.canToggleGutter,
    checked: (ctx) => ctx.kind === "reader" && ctx.gutterEnabled,
    run: (_ctx, rt) => rt.reader?.toggleGutter?.(),
  },

  // --- Page reload ---
  {
    id: "reader-reload",
    group: "page",
    label: "Reload page",
    shortcut: "R",
    icon: "reload",
    when: (ctx) => ctx.kind === "reader",
    run: (_ctx, rt) => rt.reader?.reloadPage(),
  },

  // --- Welcome / App chrome ---
  {
    id: "app-open-file",
    group: "file",
    label: "Open file…",
    shortcut: "Ctrl+O",
    icon: "open-file",
    when: (ctx) => ctx.kind === "app",
    run: (_ctx, rt) => rt.openFile(),
  },

  // --- App settings ---
  {
    id: "app-settings",
    group: "app",
    label: "Settings",
    shortcut: "Ctrl+,",
    icon: "settings",
    when: (ctx) => ctx.kind !== "text-input",
    run: (_ctx, rt) => rt.openSettings(),
  },
];

const registeredExtensions: ContextMenuActionDefinition[] = [];

/** Registers a future extension action (for example File details or Share in v1.2). */
export function registerContextMenuExtension(action: ContextMenuActionDefinition): () => void {
  const existingIdx = registeredExtensions.findIndex((item) => item.id === action.id);
  if (existingIdx !== -1) {
    registeredExtensions[existingIdx] = action;
  } else {
    registeredExtensions.push(action);
  }
  return () => {
    const idx = registeredExtensions.indexOf(action);
    if (idx !== -1) {
      registeredExtensions.splice(idx, 1);
    }
  };
}

/**
 * Filters and groups an action registry for `ctx`, inserting separators cleanly
 * only between non-empty groups and pruning empty submenus.
 */
export function buildContextMenuEntries(
  ctx: ContextMenuState,
  actions: readonly ContextMenuActionDefinition[] = [
    ...BUILTIN_CONTEXT_MENU_ACTIONS,
    ...registeredExtensions,
  ]
): ContextMenuEntry[] {
  const entries: ContextMenuEntry[] = [];
  let lastGroup: string | null = null;

  for (const action of actions) {
    if (action.when && !action.when(ctx)) {
      continue;
    }

    let builtChildren: ContextMenuEntry[] | undefined;
    if (Array.isArray(action.children)) {
      builtChildren = buildContextMenuEntries(ctx, action.children);
      if (builtChildren.length === 0) {
        continue;
      }
    }

    if (lastGroup !== null && action.group !== lastGroup) {
      entries.push({ kind: "separator" });
    }
    lastGroup = action.group;

    entries.push({
      kind: "item",
      id: action.id,
      label: action.label,
      shortcut: action.shortcut,
      icon: action.icon,
      role: action.role ?? "menuitem",
      disabled: Boolean(action.disabled?.(ctx)),
      checked: Boolean(action.checked?.(ctx)),
      ...(builtChildren ? { children: builtChildren } : {}),
      action,
    });
  }

  return entries;
}

// ---------------------------------------------------------------------------
// Runtime clipboard, image export, DOM menu, keyboard, and EPUB iframe bridge
// ---------------------------------------------------------------------------

let initialized = false;
let menuOpen = false;
let initOptions: ContextMenuInitOptions | null = null;
let activeProvider: ReaderContextMenuProvider | null = null;
let activeState: ContextMenuState | null = null;
let previousFocusEl: HTMLElement | null = null;
let activeSubmenuParentIndex = -1;
let activeSubmenuSide: "left" | "right" = "right";
let pendingHoverParentIndex = -1;
let submenuHoverTimer: number | null = null;
let submenuSafeTriangleTimer: number | null = null;
let menuCloseTimer: number | null = null;
let submenuCloseTimer: number | null = null;
let cursorTrail: SubmenuTrajectorySample[] = [];

let menuItemButtons: HTMLButtonElement[] = [];
let menuEntries: Array<Extract<ContextMenuEntry, { kind: "item" }>> = [];
let submenuItemButtons: HTMLButtonElement[] = [];
let submenuEntries: Array<Extract<ContextMenuEntry, { kind: "item" }>> = [];

const attachedDocuments = new Map<Document, () => void>();

function queryMenuDom(): {
  menuEl: HTMLElement | null;
  submenuEl: HTMLElement | null;
} {
  if (typeof document === "undefined") {
    return { menuEl: null, submenuEl: null };
  }
  return {
    menuEl: document.getElementById("context-menu"),
    submenuEl: document.getElementById("context-submenu"),
  };
}

function nowTimestampMs(): number {
  return typeof performance !== "undefined" ? performance.now() : Date.now();
}

function clearSubmenuTimer(): void {
  if (submenuHoverTimer !== null && typeof window !== "undefined") {
    window.clearTimeout(submenuHoverTimer);
    submenuHoverTimer = null;
  }
}

function clearMenuCloseTimer(): void {
  if (menuCloseTimer !== null && typeof window !== "undefined") {
    window.clearTimeout(menuCloseTimer);
    menuCloseTimer = null;
  }
}

function clearSubmenuCloseTimer(): void {
  if (submenuCloseTimer !== null && typeof window !== "undefined") {
    window.clearTimeout(submenuCloseTimer);
    submenuCloseTimer = null;
  }
}

function clearSubmenuSafeTriangle(): void {
  if (submenuSafeTriangleTimer !== null && typeof window !== "undefined") {
    window.clearTimeout(submenuSafeTriangleTimer);
    submenuSafeTriangleTimer = null;
  }
  pendingHoverParentIndex = -1;
  queryMenuDom().menuEl?.classList.remove("is-submenu-safe-hover");
}

function recordCursorPoint(x: number, y: number): void {
  if (!Number.isFinite(x) || !Number.isFinite(y)) return;
  const t = nowTimestampMs();
  cursorTrail.push({ x, y, t });
  const cutoff = t - SUBMENU_TRAIL_MAX_AGE_MS;
  while (cursorTrail.length > 1 && cursorTrail[0].t < cutoff) {
    cursorTrail.shift();
  }
  if (cursorTrail.length > SUBMENU_TRAIL_MAX_SAMPLES) {
    cursorTrail = cursorTrail.slice(cursorTrail.length - SUBMENU_TRAIL_MAX_SAMPLES);
  }
}

function isPointProtectedByOpenSubmenu(clientX: number, clientY: number): boolean {
  if (activeSubmenuParentIndex < 0) return false;
  const { submenuEl } = queryMenuDom();
  if (!submenuEl || submenuEl.hidden || !submenuEl.classList.contains("is-open")) {
    return false;
  }
  const subRect = submenuEl.getBoundingClientRect();
  if (subRect.width <= 0 || subRect.height <= 0) {
    return false;
  }
  const anchor = pickTrajectoryAnchor(cursorTrail, nowTimestampMs(), SUBMENU_TRAJECTORY_WINDOW_MS);
  if (!anchor) return false;
  return isCursorMovingTowardSubmenu({
    anchor,
    current: { x: clientX, y: clientY },
    submenuRect: subRect,
    submenuSide: activeSubmenuSide,
  });
}

function resolveHoveredPrimaryIndex(target: EventTarget | null): number {
  const el = resolveTargetElement(target);
  if (!el || typeof el.closest !== "function") return -1;
  const btn = el.closest(".context-menu-item");
  if (!btn || !(btn instanceof HTMLButtonElement)) return -1;
  return menuItemButtons.indexOf(btn);
}

async function copyTextToClipboard(text: string): Promise<void> {
  if (!text) return;
  try {
    await invoke("clipboard_write_text", { text });
    return;
  } catch {
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
    }
  }
}

async function readTextFromClipboard(): Promise<string> {
  try {
    return await invoke<string>("clipboard_read_text");
  } catch {
    if (typeof navigator !== "undefined" && navigator.clipboard?.readText) {
      return await navigator.clipboard.readText();
    }
    return "";
  }
}

function fitDimensionsToPixelCap(
  width: number,
  height: number,
  maxPixels = MAX_CLIPBOARD_IMAGE_PIXELS
): { width: number; height: number } {
  const safeW = Math.max(1, Math.round(width));
  const safeH = Math.max(1, Math.round(height));
  const total = safeW * safeH;
  if (total <= maxPixels) {
    return { width: safeW, height: safeH };
  }
  const scale = Math.sqrt(maxPixels / total);
  return {
    width: Math.max(1, Math.floor(safeW * scale)),
    height: Math.max(1, Math.floor(safeH * scale)),
  };
}

async function canvasToPngBytes(canvas: HTMLCanvasElement): Promise<Uint8Array> {
  const blob = await new Promise<Blob | null>((resolve) => {
    canvas.toBlob((result) => resolve(result), "image/png");
  });
  if (!blob) {
    throw new Error("Could not encode PNG image.");
  }
  return new Uint8Array(await blob.arrayBuffer());
}

function drawImageElementToCanvas(img: HTMLImageElement): {
  canvas: HTMLCanvasElement;
  rgba: Uint8ClampedArray;
  width: number;
  height: number;
} {
  const naturalW = img.naturalWidth || img.width;
  const naturalH = img.naturalHeight || img.height;
  if (naturalW <= 0 || naturalH <= 0) {
    throw new Error("Image is not loaded yet.");
  }
  const { width, height } = fitDimensionsToPixelCap(naturalW, naturalH);
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    throw new Error("2D canvas is unavailable.");
  }
  ctx.drawImage(img, 0, 0, width, height);
  const rgba = ctx.getImageData(0, 0, width, height).data;
  return { canvas, rgba, width, height };
}

async function loadImageElementFromUrl(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.decoding = "sync";
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("Could not decode image."));
    img.src = url;
  });
}

async function rgbaPacketToCanvas(
  width: number,
  height: number,
  rgbaBytes: Uint8ClampedArray
): Promise<HTMLCanvasElement> {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    throw new Error("2D canvas is unavailable.");
  }
  const copy = new Uint8ClampedArray(rgbaBytes.length);
  copy.set(rgbaBytes);
  const imgData = new ImageData(copy, width, height);
  ctx.putImageData(imgData, 0, 0);
  return canvas;
}

async function extractPdfImageRgba(
  docId: number,
  pageIndex: number,
  objectIndex: number
): Promise<{ width: number; height: number; rgba: Uint8ClampedArray }> {
  const buffer = await invoke<ArrayBuffer>("pdf_extract_page_image", {
    docId,
    pageIndex,
    objectIndex,
  });
  if (!(buffer instanceof ArrayBuffer) || buffer.byteLength <= 8) {
    throw new Error("Could not extract PDF image.");
  }
  const view = new DataView(buffer);
  const width = view.getUint32(0, true);
  const height = view.getUint32(4, true);
  const expected = 8 + width * height * 4;
  if (width === 0 || height === 0 || buffer.byteLength !== expected) {
    throw new Error("Extracted PDF image buffer was invalid.");
  }
  return {
    width,
    height,
    rgba: new Uint8ClampedArray(buffer, 8),
  };
}

function buildClipboardImagePacket(
  width: number,
  height: number,
  png: Uint8Array,
  rgba: Uint8ClampedArray
): Uint8Array {
  const packet = new Uint8Array(12 + png.length + rgba.byteLength);
  const view = new DataView(packet.buffer);
  view.setUint32(0, width, true);
  view.setUint32(4, height, true);
  view.setUint32(8, png.length, true);
  packet.set(png, 12);
  packet.set(rgba, 12 + png.length);
  return packet;
}

async function copyImageSource(source: ContextMenuImageSource): Promise<void> {
  if (source.kind === "pdf") {
    const extracted = await extractPdfImageRgba(
      source.docId,
      source.pageIndex,
      source.objectIndex
    );
    const canvas = await rgbaPacketToCanvas(extracted.width, extracted.height, extracted.rgba);
    try {
      const png = await canvasToPngBytes(canvas);
      const packet = buildClipboardImagePacket(
        extracted.width,
        extracted.height,
        png,
        extracted.rgba
      );
      await invoke("clipboard_write_image", packet.buffer as ArrayBuffer);
    } finally {
      canvas.width = 0;
      canvas.height = 0;
    }
    return;
  }

  const imgEl =
    source.kind === "element" ? source.imgEl : await loadImageElementFromUrl(source.url);
  const { canvas, rgba, width, height } = drawImageElementToCanvas(imgEl);
  try {
    const png = await canvasToPngBytes(canvas);
    const packet = buildClipboardImagePacket(width, height, png, rgba);
    await invoke("clipboard_write_image", packet.buffer as ArrayBuffer);
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}

function toExactArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  if (
    bytes.buffer instanceof ArrayBuffer &&
    bytes.byteOffset === 0 &&
    bytes.byteLength === bytes.buffer.byteLength
  ) {
    return bytes.buffer;
  }
  return bytes.slice().buffer;
}

async function saveImageSource(source: ContextMenuImageSource): Promise<void> {
  if (source.kind === "pdf") {
    const extracted = await extractPdfImageRgba(
      source.docId,
      source.pageIndex,
      source.objectIndex
    );
    const canvas = await rgbaPacketToCanvas(extracted.width, extracted.height, extracted.rgba);
    let png: Uint8Array;
    try {
      png = await canvasToPngBytes(canvas);
    } finally {
      canvas.width = 0;
      canvas.height = 0;
    }
    const encodedName = encodeSuggestedImageNameHeader(
      source.suggestedName,
      `page-${source.pageIndex + 1}-image.png`
    );
    await invoke<boolean>("save_image_file", toExactArrayBuffer(png), {
      headers: { "x-suggested-name": encodedName },
    });
    return;
  }

  const srcUrl = source.kind === "element" ? source.imgEl.currentSrc || source.imgEl.src : source.url;
  let bytes: Uint8Array | null = null;
  if (srcUrl && /^data:/i.test(srcUrl)) {
    bytes = decodeImageDataUri(srcUrl);
  } else if (srcUrl && srcUrl.startsWith("blob:")) {
    try {
      const resp = await fetch(srcUrl);
      if (resp.ok) {
        const buf = await resp.arrayBuffer();
        if (buf.byteLength > 0) {
          bytes = new Uint8Array(buf);
        }
      }
    } catch {
      bytes = null;
    }
  }

  if (!bytes) {
    const imgEl =
      source.kind === "element" ? source.imgEl : await loadImageElementFromUrl(source.url);
    const { canvas } = drawImageElementToCanvas(imgEl);
    try {
      bytes = await canvasToPngBytes(canvas);
    } finally {
      canvas.width = 0;
      canvas.height = 0;
    }
  }

  const encodedName = encodeSuggestedImageNameHeader(source.suggestedName, "image.png");
  await invoke<boolean>("save_image_file", toExactArrayBuffer(bytes), {
    headers: { "x-suggested-name": encodedName },
  });
}

function restoreInputSelection(ctx: TextInputContext): HTMLInputElement | HTMLTextAreaElement | null {
  const el = ctx.inputEl;
  if (!el || !el.isConnected) return null;
  el.focus({ preventScroll: true });
  try {
    el.setSelectionRange(ctx.selectionStart, ctx.selectionEnd);
  } catch {
    // Some input types (e.g. number) disallow setSelectionRange; focus is enough.
  }
  return el;
}

function buildRuntimeActions(): ContextMenuRuntimeActions {
  return {
    copyText: copyTextToClipboard,
    readClipboardText: readTextFromClipboard,
    cutInput: async (ctx) => {
      if (!ctx.hasSelection || ctx.readOnly) return;
      try {
        await copyTextToClipboard(ctx.selectedText);
      } catch (err) {
        restoreInputSelection(ctx);
        throw err;
      }
      const el = restoreInputSelection(ctx);
      if (!el) return;
      el.setRangeText("", ctx.selectionStart, ctx.selectionEnd, "start");
      el.dispatchEvent(new Event("input", { bubbles: true }));
    },
    copyInput: async (ctx) => {
      if (!ctx.hasSelection) return;
      try {
        await copyTextToClipboard(ctx.selectedText);
      } finally {
        restoreInputSelection(ctx);
      }
    },
    pasteInput: async (ctx) => {
      if (ctx.readOnly) return;
      const clipText = await readTextFromClipboard();
      const el = restoreInputSelection(ctx);
      if (!el || !clipText) return;
      try {
        el.setRangeText(clipText, ctx.selectionStart, ctx.selectionEnd, "end");
      } catch {
        const current = el.value ?? "";
        el.value =
          current.slice(0, ctx.selectionStart) + clipText + current.slice(ctx.selectionEnd);
      }
      el.dispatchEvent(new Event("input", { bubbles: true }));
    },
    selectAllInput: (ctx) => {
      const el = ctx.inputEl;
      if (!el || !el.isConnected) return;
      el.focus({ preventScroll: true });
      el.select();
    },
    voiceTypeInput: async (ctx) => {
      const el = restoreInputSelection(ctx);
      if (!el) return;
      await new Promise((resolve) => window.setTimeout(resolve, 40));
      await invoke("trigger_voice_typing").catch(() => undefined);
    },
    copyImage: copyImageSource,
    saveImage: saveImageSource,
    openFile: () => initOptions?.openFile(),
    openSettings: () => initOptions?.openSettings(),
    reader: activeProvider,
  };
}

function renderIconNode(name: ContextMenuIconName): SVGElement | null {
  return initOptions?.renderIcon?.(name) ?? null;
}

function setKeyboardNavMode(enabled: boolean): void {
  const { menuEl, submenuEl } = queryMenuDom();
  menuEl?.classList.toggle("is-keyboard-nav", enabled);
  submenuEl?.classList.toggle("is-keyboard-nav", enabled);
}

function setActiveButton(
  buttons: HTMLButtonElement[],
  index: number,
  fromKeyboard: boolean
): void {
  for (let i = 0; i < buttons.length; i += 1) {
    buttons[i].classList.toggle("is-focused", i === index && !buttons[i].disabled);
  }
  setKeyboardNavMode(fromKeyboard);
  if (fromKeyboard) {
    if (index >= 0 && buttons[index] && !buttons[index].disabled) {
      buttons[index].focus({ preventScroll: true });
    }
    return;
  }

  // Never call .focus() on mouse hover so Chromium :focus-visible does not paint
  // a keyboard outline; move lingering item focus back to the container instead.
  if (typeof document !== "undefined") {
    const active = document.activeElement;
    if (
      active instanceof HTMLButtonElement &&
      (menuItemButtons.includes(active) || submenuItemButtons.includes(active))
    ) {
      if (activeState?.kind === "text-input") {
        active.blur();
      } else {
        queryMenuDom().menuEl?.focus({ preventScroll: true });
      }
    }
  }
}

function findNextEnabledIndex(
  buttons: HTMLButtonElement[],
  fromIndex: number,
  delta: 1 | -1
): number {
  if (buttons.length === 0) return -1;
  let idx = fromIndex;
  for (let step = 0; step < buttons.length; step += 1) {
    idx = (idx + delta + buttons.length) % buttons.length;
    if (!buttons[idx].disabled) {
      return idx;
    }
  }
  return -1;
}

function closeSubmenu(immediate = false): void {
  clearSubmenuTimer();
  clearSubmenuSafeTriangle();
  clearSubmenuCloseTimer();
  const { submenuEl } = queryMenuDom();
  if (activeSubmenuParentIndex >= 0 && menuItemButtons[activeSubmenuParentIndex]) {
    menuItemButtons[activeSubmenuParentIndex].classList.remove("is-submenu-open");
    menuItemButtons[activeSubmenuParentIndex].setAttribute("aria-expanded", "false");
  }
  activeSubmenuParentIndex = -1;
  submenuItemButtons = [];
  submenuEntries = [];

  if (!submenuEl) return;

  const shouldAnimateClose =
    !immediate &&
    !prefersReducedMotion() &&
    typeof window !== "undefined" &&
    !submenuEl.hidden &&
    submenuEl.classList.contains("is-open");

  if (!shouldAnimateClose) {
    submenuEl.classList.remove("is-open", "is-closing", "is-keyboard-nav");
    submenuEl.setAttribute("aria-hidden", "true");
    submenuEl.hidden = true;
    submenuEl.replaceChildren();
    return;
  }

  submenuEl.classList.remove("is-open", "is-keyboard-nav");
  submenuEl.classList.add("is-closing");
  submenuEl.setAttribute("aria-hidden", "true");
  submenuCloseTimer = window.setTimeout(() => {
    submenuCloseTimer = null;
    const { submenuEl: currentSubEl } = queryMenuDom();
    if (!currentSubEl || !currentSubEl.classList.contains("is-closing")) {
      return;
    }
    currentSubEl.classList.remove("is-closing");
    currentSubEl.hidden = true;
    currentSubEl.replaceChildren();
  }, CONTEXT_SUBMENU_CLOSE_MS);
}

function renderEntryButton(
  entry: Extract<ContextMenuEntry, { kind: "item" }>,
  onExecute: (entry: Extract<ContextMenuEntry, { kind: "item" }>) => void
): HTMLButtonElement {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "context-menu-item";
  btn.setAttribute("role", entry.role);
  btn.disabled = entry.disabled;
  btn.tabIndex = -1;

  if (entry.role === "menuitemcheckbox" || entry.role === "menuitemradio") {
    btn.setAttribute("aria-checked", String(entry.checked));
    btn.classList.toggle("is-checked", entry.checked);
  }
  if (entry.children && entry.children.length > 0) {
    btn.setAttribute("aria-haspopup", "menu");
    btn.setAttribute("aria-expanded", "false");
  }

  const iconSlot = document.createElement("span");
  iconSlot.className = "context-menu-icon";
  if (entry.role === "menuitemcheckbox" || entry.role === "menuitemradio") {
    if (entry.checked) {
      iconSlot.classList.add("is-check");
      const checkSvg = renderIconNode("check");
      if (checkSvg) iconSlot.append(checkSvg);
    } else if (entry.icon) {
      const iconSvg = renderIconNode(entry.icon);
      if (iconSvg) iconSlot.append(iconSvg);
    }
  } else if (entry.icon) {
    const iconSvg = renderIconNode(entry.icon);
    if (iconSvg) iconSlot.append(iconSvg);
  }
  btn.append(iconSlot);

  const labelEl = document.createElement("span");
  labelEl.className = "context-menu-label";
  labelEl.textContent = entry.label;
  btn.append(labelEl);

  if (entry.shortcut) {
    const shortcutEl = document.createElement("span");
    shortcutEl.className = "context-menu-shortcut";
    shortcutEl.textContent = entry.shortcut;
    btn.append(shortcutEl);
  }

  if (entry.children && entry.children.length > 0) {
    const caretEl = document.createElement("span");
    caretEl.className = "context-menu-caret";
    const chevron = renderIconNode("chevron-right");
    if (chevron) caretEl.append(chevron);
    btn.append(caretEl);
  }

  btn.addEventListener("mousedown", (event) => {
    // Keep text-input selection intact until action execution.
    event.preventDefault();
  });

  btn.addEventListener("click", (event) => {
    event.stopPropagation();
    if (btn.disabled) return;
    onExecute(entry);
  });

  return btn;
}

function executeEntry(entry: Extract<ContextMenuEntry, { kind: "item" }>): void {
  const state = activeState;
  if (!state || entry.disabled || !entry.action.run) return;
  const shouldRestoreFocus = state.kind !== "text-input";
  const runtime = buildRuntimeActions();
  closeContextMenu(shouldRestoreFocus, true);
  void Promise.resolve(entry.action.run(state, runtime)).catch((err) => {
    console.warn("Context menu action failed:", err);
  });
}

function openSubmenuForParent(parentIdx: number, focusFirst = false): void {
  const parentEntry = menuEntries[parentIdx];
  const parentBtn = menuItemButtons[parentIdx];
  const { submenuEl } = queryMenuDom();
  if (!parentEntry || !parentBtn || !submenuEl || !parentEntry.children?.length || parentEntry.disabled) {
    return;
  }

  clearSubmenuSafeTriangle();
  clearSubmenuCloseTimer();

  // Keep the already-open submenu alive without replaying the enter animation on hover re-entry.
  if (
    activeSubmenuParentIndex === parentIdx &&
    !submenuEl.hidden &&
    submenuEl.classList.contains("is-open")
  ) {
    if (focusFirst) {
      const firstIdx = findNextEnabledIndex(submenuItemButtons, -1, 1);
      if (firstIdx >= 0) {
        setActiveButton(submenuItemButtons, firstIdx, true);
      }
    }
    return;
  }

  closeSubmenu(true);
  activeSubmenuParentIndex = parentIdx;
  parentBtn.classList.add("is-submenu-open");
  parentBtn.setAttribute("aria-expanded", "true");

  const nextButtons: HTMLButtonElement[] = [];
  const nextEntries: Array<Extract<ContextMenuEntry, { kind: "item" }>> = [];
  const nodes: HTMLElement[] = [];

  for (const child of parentEntry.children) {
    if (child.kind === "separator") {
      const sep = document.createElement("div");
      sep.className = "context-menu-separator";
      sep.setAttribute("role", "separator");
      nodes.push(sep);
      continue;
    }
    const idx = nextButtons.length;
    const btn = renderEntryButton(child, executeEntry);
    btn.addEventListener("mouseenter", () => {
      clearSubmenuSafeTriangle();
      for (const itemBtn of menuItemButtons) {
        itemBtn.classList.remove("is-focused");
      }
      setActiveButton(submenuItemButtons, btn.disabled ? -1 : idx, false);
    });
    nextButtons.push(btn);
    nextEntries.push(child);
    nodes.push(btn);
  }

  submenuItemButtons = nextButtons;
  submenuEntries = nextEntries;
  submenuEl.replaceChildren(...nodes);
  submenuEl.classList.remove("is-open", "is-closing", "is-keyboard-nav");
  submenuEl.hidden = false;
  submenuEl.setAttribute("aria-hidden", "false");
  submenuEl.style.left = "0px";
  submenuEl.style.top = "0px";

  const parentRect = parentBtn.getBoundingClientRect();
  const subRect = submenuEl.getBoundingClientRect();
  const subWidth = Math.ceil(submenuEl.offsetWidth || subRect.width);
  const subHeight = Math.ceil(submenuEl.offsetHeight || subRect.height);
  const pos = clampSubmenuPosition({
    parentItemRect: parentRect,
    submenuWidth: subWidth,
    submenuHeight: subHeight,
    viewportWidth: window.innerWidth,
    viewportHeight: window.innerHeight,
  });
  activeSubmenuSide =
    pos.x + subWidth * 0.5 >= parentRect.left + parentRect.width * 0.5 ? "right" : "left";
  const subOriginX = activeSubmenuSide === "right" ? "left" : "right";
  const subOriginY =
    pos.y + subHeight * 0.5 < parentRect.top + parentRect.height * 0.5 ? "bottom" : "top";
  submenuEl.style.left = `${pos.x}px`;
  submenuEl.style.top = `${pos.y}px`;
  submenuEl.style.transformOrigin = `${subOriginX} ${subOriginY}`;
  if (typeof submenuEl.style.setProperty === "function") {
    submenuEl.style.setProperty(
      "--context-submenu-enter-x",
      activeSubmenuSide === "right" ? "-4px" : "4px"
    );
  }

  // Flush the closed initial transform before adding `.is-open` so CSS transitions play cleanly.
  void submenuEl.offsetWidth;
  submenuEl.classList.add("is-open");

  if (focusFirst) {
    const firstIdx = findNextEnabledIndex(submenuItemButtons, -1, 1);
    if (firstIdx >= 0) {
      setActiveButton(submenuItemButtons, firstIdx, true);
    }
  }
}

function applyPrimaryItemHover(idx: number): void {
  if (!menuOpen || idx < 0 || idx >= menuEntries.length) return;
  const entry = menuEntries[idx];
  const btn = menuItemButtons[idx];
  if (!entry || !btn) return;

  clearSubmenuTimer();
  setActiveButton(submenuItemButtons, -1, false);
  setActiveButton(menuItemButtons, btn.disabled ? -1 : idx, false);
  if (entry.children && entry.children.length > 0 && !entry.disabled) {
    submenuHoverTimer = window.setTimeout(() => {
      submenuHoverTimer = null;
      if (menuOpen) {
        openSubmenuForParent(idx, false);
      }
    }, SUBMENU_HOVER_OPEN_DELAY_MS);
  } else {
    closeSubmenu(false);
  }
}

function scheduleSafeTriangleDwell(idx: number): void {
  if (submenuSafeTriangleTimer !== null && typeof window !== "undefined") {
    window.clearTimeout(submenuSafeTriangleTimer);
    submenuSafeTriangleTimer = null;
  }
  pendingHoverParentIndex = idx;
  queryMenuDom().menuEl?.classList.add("is-submenu-safe-hover");
  if (typeof window === "undefined") return;
  submenuSafeTriangleTimer = window.setTimeout(() => {
    submenuSafeTriangleTimer = null;
    const hoveredIdx = pendingHoverParentIndex;
    clearSubmenuSafeTriangle();
    if (menuOpen && hoveredIdx >= 0) {
      applyPrimaryItemHover(hoveredIdx);
    }
  }, SUBMENU_SAFE_TRIANGLE_DWELL_MS);
}

function renderAndOpenMenu(
  state: ContextMenuState,
  anchorX: number,
  anchorY: number,
  restoreFocusTarget: HTMLElement | null
): void {
  const { menuEl } = queryMenuDom();
  if (!menuEl || typeof window === "undefined") return;

  const entries = buildContextMenuEntries(state);
  if (entries.length === 0) return;

  clearMenuCloseTimer();
  closeSubmenu(true);
  clearSubmenuSafeTriangle();
  cursorTrail = [{ x: anchorX, y: anchorY, t: nowTimestampMs() }];
  setKeyboardNavMode(false);
  activeState = state;
  previousFocusEl = restoreFocusTarget;
  menuOpen = true;
  document.body?.classList.add("is-context-menu-open");

  const nextButtons: HTMLButtonElement[] = [];
  const nextEntries: Array<Extract<ContextMenuEntry, { kind: "item" }>> = [];
  const nodes: HTMLElement[] = [];

  for (const entry of entries) {
    if (entry.kind === "separator") {
      const sep = document.createElement("div");
      sep.className = "context-menu-separator";
      sep.setAttribute("role", "separator");
      nodes.push(sep);
      continue;
    }

    const idx = nextButtons.length;
    const btn = renderEntryButton(entry, (clicked) => {
      if (clicked.children && clicked.children.length > 0) {
        openSubmenuForParent(idx, false);
      } else {
        executeEntry(clicked);
      }
    });

    btn.addEventListener("mouseenter", (event) => {
      recordCursorPoint(event.clientX, event.clientY);
      if (idx === activeSubmenuParentIndex) {
        clearSubmenuSafeTriangle();
        setActiveButton(submenuItemButtons, -1, false);
        setActiveButton(menuItemButtons, btn.disabled ? -1 : idx, false);
        return;
      }
      if (activeSubmenuParentIndex >= 0 && isPointProtectedByOpenSubmenu(event.clientX, event.clientY)) {
        scheduleSafeTriangleDwell(idx);
        return;
      }
      clearSubmenuSafeTriangle();
      applyPrimaryItemHover(idx);
    });

    nextButtons.push(btn);
    nextEntries.push(entry);
    nodes.push(btn);
  }

  menuItemButtons = nextButtons;
  menuEntries = nextEntries;
  menuEl.replaceChildren(...nodes);
  menuEl.classList.remove("is-open", "is-closing", "is-submenu-safe-hover", "is-keyboard-nav");
  menuEl.hidden = false;
  menuEl.setAttribute("aria-hidden", "false");
  menuEl.style.left = "0px";
  menuEl.style.top = "0px";

  const rect = menuEl.getBoundingClientRect();
  const menuWidth = Math.ceil(menuEl.offsetWidth || rect.width);
  const menuHeight = Math.ceil(menuEl.offsetHeight || rect.height);
  const clamped = clampContextMenuPosition({
    anchorX,
    anchorY,
    menuWidth,
    menuHeight,
    viewportWidth: window.innerWidth,
    viewportHeight: window.innerHeight,
  });
  const originX = clamped.x + menuWidth * 0.5 < anchorX ? "right" : "left";
  const originY = clamped.y + menuHeight * 0.5 < anchorY ? "bottom" : "top";
  menuEl.style.left = `${clamped.x}px`;
  menuEl.style.top = `${clamped.y}px`;
  menuEl.style.transformOrigin = `${originX} ${originY}`;
  if (typeof menuEl.style.setProperty === "function") {
    menuEl.style.setProperty("--context-menu-enter-y", originY === "bottom" ? "4px" : "-4px");
  }

  // Force layout commit in the closed transform state so CSS enter transition runs smoothly.
  void menuEl.offsetWidth;
  menuEl.classList.add("is-open");

  if (state.kind !== "text-input") {
    menuEl.focus({ preventScroll: true });
  }
}

function getSelectedTextForDocument(doc: Document): string {
  try {
    const winSelection = doc.defaultView?.getSelection?.()?.toString() ?? "";
    if (winSelection.trim().length > 0) {
      return winSelection;
    }
    if (typeof window !== "undefined" && doc !== document) {
      return window.getSelection()?.toString() ?? "";
    }
  } catch {
    // Ignore selection errors in detached iframes.
  }
  return "";
}

function findTextInputAtTarget(target: EventTarget | null): HTMLInputElement | HTMLTextAreaElement | null {
  if (isTextInputElement(target)) {
    return target;
  }
  if (target && typeof target === "object" && "closest" in target) {
    const el = target as Element;
    const found = el.closest?.("input, textarea");
    if (isTextInputElement(found)) {
      return found;
    }
  }
  return null;
}

function handleContextMenuEvent(event: MouseEvent, sourceDoc: Document): void {
  if (event.defaultPrevented) {
    return;
  }

  event.preventDefault();
  event.stopPropagation();

  const targetEl = resolveTargetElement(event.target);
  if (typeof targetEl?.closest === "function" && targetEl.closest("#thumbnail-overview")) {
    closeContextMenu(false);
    return;
  }

  const textInput = findTextInputAtTarget(event.target);
  if (textInput) {
    const pos = mapEventPointToMainWindow(event, sourceDoc);
    renderAndOpenMenu(resolveTextInputContext(textInput), pos.x, pos.y, textInput);
    return;
  }

  const pos = mapEventPointToMainWindow(event, sourceDoc);
  const selectedText = getSelectedTextForDocument(sourceDoc);
  const activeEl =
    typeof document !== "undefined" && document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null;

  if (activeProvider) {
    const providerViewport = activeProvider.getViewportEl();
    const isFromIframe = sourceDoc !== document;
    const insideViewport =
      isFromIframe ||
      (providerViewport &&
        event.target instanceof Node &&
        providerViewport.contains(event.target));

    if (insideViewport) {
      const readerState = activeProvider.resolveContext({
        target: event.target,
        doc: sourceDoc,
        clientX: event.clientX,
        clientY: event.clientY,
        parentX: pos.x,
        parentY: pos.y,
        selectedText,
      });
      if (readerState) {
        renderAndOpenMenu(
          readerState,
          pos.x,
          pos.y,
          providerViewport ?? activeEl
        );
        return;
      }
    }
  }

  renderAndOpenMenu({ kind: "app" }, pos.x, pos.y, activeEl);
}

function mapEventPointToMainWindow(event: MouseEvent, sourceDoc: Document): ContextPoint {
  if (typeof window === "undefined" || sourceDoc === document) {
    return { x: event.clientX, y: event.clientY };
  }
  const frameEl = sourceDoc.defaultView?.frameElement as HTMLElement | null | undefined;
  if (!frameEl || typeof frameEl.getBoundingClientRect !== "function") {
    return { x: event.clientX, y: event.clientY };
  }
  const rect = frameEl.getBoundingClientRect();
  return translateClientPointToWindow(
    { x: event.clientX, y: event.clientY },
    rect,
    { width: frameEl.offsetWidth || rect.width, height: frameEl.offsetHeight || rect.height }
  );
}

function handleMenuKeyDown(event: KeyboardEvent): void {
  if (!menuOpen) return;
  clearSubmenuSafeTriangle();

  const inSubmenu = activeSubmenuParentIndex >= 0 && submenuItemButtons.length > 0;
  const focusedInSubmenu =
    inSubmenu &&
    submenuItemButtons.some(
      (btn) => btn === document.activeElement || btn.classList.contains("is-focused")
    );

  if (event.key === "Escape") {
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation?.();
    if (focusedInSubmenu) {
      const parentIdx = activeSubmenuParentIndex;
      closeSubmenu();
      setActiveButton(menuItemButtons, parentIdx, true);
    } else {
      closeContextMenu(true);
    }
    return;
  }

  if (event.key === "Tab") {
    closeContextMenu(false);
    return;
  }

  const activeButtons = focusedInSubmenu ? submenuItemButtons : menuItemButtons;
  const activeEntries = focusedInSubmenu ? submenuEntries : menuEntries;
  let currentIdx = activeButtons.findIndex((btn) => btn === document.activeElement);
  if (currentIdx < 0) {
    currentIdx = activeButtons.findIndex((btn) => btn.classList.contains("is-focused"));
  }

  if (event.key === "ArrowDown") {
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation?.();
    const nextIdx = findNextEnabledIndex(activeButtons, currentIdx, 1);
    if (nextIdx >= 0) setActiveButton(activeButtons, nextIdx, true);
    return;
  }

  if (event.key === "ArrowUp") {
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation?.();
    const nextIdx = findNextEnabledIndex(
      activeButtons,
      currentIdx < 0 ? 0 : currentIdx,
      -1
    );
    if (nextIdx >= 0) setActiveButton(activeButtons, nextIdx, true);
    return;
  }

  if (event.key === "Home") {
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation?.();
    const firstIdx = findNextEnabledIndex(activeButtons, -1, 1);
    if (firstIdx >= 0) setActiveButton(activeButtons, firstIdx, true);
    return;
  }

  if (event.key === "End") {
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation?.();
    const lastIdx = findNextEnabledIndex(activeButtons, 0, -1);
    if (lastIdx >= 0) setActiveButton(activeButtons, lastIdx, true);
    return;
  }

  if (event.key === "ArrowRight" && !focusedInSubmenu && currentIdx >= 0) {
    const entry = menuEntries[currentIdx];
    if (entry?.children?.length && !entry.disabled) {
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation?.();
      openSubmenuForParent(currentIdx, true);
    }
    return;
  }

  if (event.key === "ArrowLeft" && focusedInSubmenu) {
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation?.();
    const parentIdx = activeSubmenuParentIndex;
    closeSubmenu();
    if (parentIdx >= 0) {
      setActiveButton(menuItemButtons, parentIdx, true);
    }
    return;
  }

  if ((event.key === "Enter" || event.key === " ") && currentIdx >= 0) {
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation?.();
    const entry = activeEntries[currentIdx];
    if (!entry || entry.disabled) return;
    if (!focusedInSubmenu && entry.children?.length) {
      openSubmenuForParent(currentIdx, true);
    } else {
      executeEntry(entry);
    }
  }
}

/** Returns true while the custom right-click context menu is open. */
export function isContextMenuOpen(): boolean {
  return menuOpen;
}

/** Closes the custom context menu and optional submenu cleanly. */
export function closeContextMenu(restoreFocus = false, executingAction = false): void {
  if (!menuOpen) return;
  clearMenuCloseTimer();
  closeSubmenu(executingAction);
  clearSubmenuSafeTriangle();
  cursorTrail = [];
  menuOpen = false;
  activeState = null;
  menuItemButtons = [];
  menuEntries = [];

  if (typeof document !== "undefined") {
    document.body?.classList.remove("is-context-menu-open");
    const { menuEl } = queryMenuDom();
    if (menuEl) {
      const shouldAnimateClose =
        !executingAction &&
        !prefersReducedMotion() &&
        typeof window !== "undefined" &&
        !menuEl.hidden &&
        menuEl.classList.contains("is-open");

      if (shouldAnimateClose) {
        menuEl.classList.remove("is-open", "is-keyboard-nav", "is-submenu-safe-hover");
        menuEl.classList.add("is-closing");
        menuEl.setAttribute("aria-hidden", "true");
        menuCloseTimer = window.setTimeout(() => {
          menuCloseTimer = null;
          const { menuEl: currentMenuEl } = queryMenuDom();
          if (!currentMenuEl || !currentMenuEl.classList.contains("is-closing")) {
            return;
          }
          currentMenuEl.classList.remove("is-closing");
          currentMenuEl.hidden = true;
          currentMenuEl.replaceChildren();
        }, CONTEXT_MENU_CLOSE_MS);
      } else {
        menuEl.classList.remove("is-open", "is-closing", "is-keyboard-nav", "is-submenu-safe-hover");
        menuEl.setAttribute("aria-hidden", "true");
        menuEl.hidden = true;
        menuEl.replaceChildren();
      }
    }
  }

  const restoreTarget = previousFocusEl;
  previousFocusEl = null;
  if (restoreFocus && restoreTarget && restoreTarget.isConnected) {
    restoreTarget.focus({ preventScroll: true });
  } else if (
    !executingAction &&
    !restoreFocus &&
    restoreTarget &&
    restoreTarget.isConnected &&
    restoreTarget.classList.contains("page-jump-input") &&
    typeof document !== "undefined" &&
    document.activeElement !== restoreTarget
  ) {
    restoreTarget.dispatchEvent(new FocusEvent("blur"));
  }
}

/** Registers the active book reader's context-menu action & hit-test provider. */
export function registerReaderContextMenuProvider(provider: ReaderContextMenuProvider): void {
  activeProvider = provider;
}

/** Clears the active reader provider when that reader closes. */
export function clearReaderContextMenuProvider(providerId?: string): void {
  if (!providerId || activeProvider?.id === providerId) {
    activeProvider = null;
    closeContextMenu(false);
  }
}

/** Attaches context-menu open & dismissal listeners to a sandboxed EPUB iframe document. */
export function attachContextMenuDocument(doc: Document | null | undefined): void {
  if (!doc || attachedDocuments.has(doc)) return;

  const onContextMenu = (event: Event) => {
    handleContextMenuEvent(event as MouseEvent, doc);
  };
  const onPointerDown = () => {
    if (menuOpen) closeContextMenu(false);
  };
  const onWheel = () => {
    if (menuOpen) closeContextMenu(false);
  };
  const onKeyDown = (event: Event) => {
    if (menuOpen) {
      handleMenuKeyDown(event as KeyboardEvent);
    }
  };

  doc.addEventListener("contextmenu", onContextMenu);
  doc.addEventListener("pointerdown", onPointerDown, { capture: true });
  doc.addEventListener("wheel", onWheel, { capture: true, passive: true });
  doc.addEventListener("keydown", onKeyDown, { capture: true });
  // Never listen for `blur` on `doc.defaultView`: focusing `#context-menu` in the parent
  // window immediately blurs the iframe and would close the menu before it even paints.
  // Switching apps is covered by parent `window` `blur`; clicking the iframe hits `pointerdown`.

  attachedDocuments.set(doc, () => {
    doc.removeEventListener("contextmenu", onContextMenu);
    doc.removeEventListener("pointerdown", onPointerDown, { capture: true });
    doc.removeEventListener("wheel", onWheel, { capture: true });
    doc.removeEventListener("keydown", onKeyDown, { capture: true });
  });
}

/** Detaches context-menu listeners from an EPUB iframe document before it leaves the DOM. */
export function detachContextMenuDocument(doc: Document | null | undefined): void {
  if (!doc) return;
  const cleanup = attachedDocuments.get(doc);
  if (!cleanup) return;
  attachedDocuments.delete(doc);
  cleanup();
}

/** Initializes global context-menu listeners on the main window. */
export function initContextMenu(options: ContextMenuInitOptions): void {
  initOptions = options;
  if (initialized || typeof window === "undefined" || typeof document === "undefined") {
    return;
  }
  initialized = true;

  const { menuEl: initMenuEl, submenuEl: initSubmenuEl } = queryMenuDom();
  initMenuEl?.addEventListener("mouseleave", () => {
    clearSubmenuSafeTriangle();
    if (menuOpen && activeSubmenuParentIndex < 0 && !initMenuEl.classList.contains("is-keyboard-nav")) {
      setActiveButton(menuItemButtons, -1, false);
    }
  });
  initSubmenuEl?.addEventListener("mouseenter", () => {
    clearSubmenuSafeTriangle();
  });
  initSubmenuEl?.addEventListener("mouseleave", () => {
    if (menuOpen && !initSubmenuEl.classList.contains("is-keyboard-nav")) {
      setActiveButton(submenuItemButtons, -1, false);
    }
  });

  window.addEventListener("mousemove", (event) => {
    if (!menuOpen) return;
    recordCursorPoint(event.clientX, event.clientY);
    if (pendingHoverParentIndex < 0 || activeSubmenuParentIndex < 0) return;

    const { submenuEl } = queryMenuDom();
    const targetNode = event.target as Node | null;
    const parentBtn = menuItemButtons[activeSubmenuParentIndex];
    if (
      targetNode &&
      ((submenuEl && submenuEl.contains(targetNode)) || (parentBtn && parentBtn.contains(targetNode)))
    ) {
      clearSubmenuSafeTriangle();
      return;
    }

    const hoveredIdx = resolveHoveredPrimaryIndex(event.target);
    if (isPointProtectedByOpenSubmenu(event.clientX, event.clientY)) {
      if (hoveredIdx >= 0 && hoveredIdx !== pendingHoverParentIndex) {
        scheduleSafeTriangleDwell(hoveredIdx);
      }
      return;
    }

    const fallbackIdx = hoveredIdx >= 0 ? hoveredIdx : -1;
    clearSubmenuSafeTriangle();
    if (fallbackIdx >= 0) {
      applyPrimaryItemHover(fallbackIdx);
    }
  });

  window.addEventListener("contextmenu", (event) => {
    handleContextMenuEvent(event, document);
  });

  window.addEventListener(
    "pointerdown",
    (event) => {
      if (!menuOpen) return;
      const { menuEl, submenuEl } = queryMenuDom();
      const target = event.target as Node | null;
      if (
        target &&
        ((menuEl && menuEl.contains(target)) || (submenuEl && submenuEl.contains(target)))
      ) {
        return;
      }
      closeContextMenu(false);
    },
    { capture: true }
  );

  window.addEventListener(
    "wheel",
    (event) => {
      if (!menuOpen) return;
      const { menuEl, submenuEl } = queryMenuDom();
      const target = event.target as Node | null;
      if (
        target &&
        ((menuEl && menuEl.contains(target)) || (submenuEl && submenuEl.contains(target)))
      ) {
        return;
      }
      closeContextMenu(false);
    },
    { capture: true, passive: true }
  );

  window.addEventListener(
    "scroll",
    () => {
      if (menuOpen) closeContextMenu(false);
    },
    { capture: true, passive: true }
  );

  window.addEventListener("resize", () => {
    if (menuOpen) closeContextMenu(false);
  });

  window.addEventListener("blur", () => {
    if (menuOpen) closeContextMenu(false);
  });

  document.addEventListener("visibilitychange", () => {
    if (document.hidden && menuOpen) {
      closeContextMenu(false);
    }
  });

  window.addEventListener(
    "keydown",
    (event) => {
      if (!menuOpen) return;
      handleMenuKeyDown(event);
    },
    { capture: true }
  );

  subscribeSettingsOpen((open) => {
    if (open && menuOpen) closeContextMenu(false);
  });
  subscribeTocState((state) => {
    if (state.isOpen && menuOpen) closeContextMenu(false);
  });
  subscribeSearchState((state) => {
    if (state.isOpen && menuOpen) closeContextMenu(false);
  });
  subscribeThumbnailOverviewOpen((open) => {
    if (open && menuOpen) closeContextMenu(false);
  });
}

// Re-export `isSpreadMode` usage check cleanly if needed by tests.
export { isSpreadMode };
