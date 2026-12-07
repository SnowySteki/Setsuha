// Pure TOC tree normalization/matching plus the frosted Acrylic left slide-over
// Table of Contents sidebar for EPUB and PDF.

import { isContextMenuOpen } from "./context-menu.ts";
import { isElementNode } from "./reader-utils.ts";
import { closeSettingsSidebar, isSettingsOpen, subscribeSettingsOpen } from "./settings.ts";
import { isThumbnailOverviewOpen, subscribeThumbnailOverviewOpen } from "./thumbnails.ts";

export const MAX_TOC_DEPTH = 12;
export const MAX_TOC_ITEMS = 4000;
export const MAX_TOC_LABEL_CHARS = 300;
export const MAX_TOC_TARGET_CHARS = 2048;

export interface RawTocItem {
  title?: string | null;
  label?: string | null;
  pageIndex?: number | null;
  sectionIndex?: number | null;
  href?: string | null;
  cfi?: string | null;
  children?: readonly RawTocItem[] | null;
  subitems?: readonly RawTocItem[] | null;
}

export interface TocItem {
  id: string;
  title: string;
  pageIndex?: number;
  sectionIndex?: number;
  href?: string;
  cfi?: string;
  children: TocItem[];
}

export interface TocLocation {
  visiblePageIndices?: readonly number[];
  pageIndex?: number;
  sectionIndex?: number;
}

export interface NormalizeTocOptions {
  maxDepth?: number;
  maxItems?: number;
  maxLabelChars?: number;
  maxTargetChars?: number;
  maxPageCount?: number;
}

export interface TocStateSnapshot {
  hasToc: boolean;
  isOpen: boolean;
}

export interface SetActiveTocOptions {
  items: TocItem[];
  onSelect: (item: TocItem) => void;
  restoreFocusTarget?: HTMLElement | null;
}

function normalizeTocTitle(rawTitle: unknown, maxChars: number): string {
  if (typeof rawTitle !== "string") return "";
  const collapsed = rawTitle.replace(/\s+/g, " ").trim();
  if (!collapsed) return "";
  const chars = Array.from(collapsed);
  if (chars.length <= maxChars) return collapsed;
  return `${chars.slice(0, Math.max(1, maxChars - 1)).join("")}…`;
}

function normalizeNonNegativeInt(raw: unknown, maxExclusive?: number): number | undefined {
  if (typeof raw !== "number" || !Number.isInteger(raw) || raw < 0) {
    return undefined;
  }
  if (typeof maxExclusive === "number" && Number.isInteger(maxExclusive) && raw >= maxExclusive) {
    return undefined;
  }
  return raw;
}

function normalizeBoundedTargetString(raw: unknown, maxChars: number): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > maxChars) return undefined;
  return trimmed;
}

/**
 * Normalizes raw EPUB or PDF outline entries into a bounded, safe tree of `TocItem`s.
 * Drops empty targetless leaves and caps recursion depth and total node count.
 */
export function normalizeTocTree(
  rawItems: readonly RawTocItem[] | null | undefined,
  options: NormalizeTocOptions = {}
): TocItem[] {
  if (!Array.isArray(rawItems) || rawItems.length === 0) {
    return [];
  }

  const maxDepth = Math.max(1, Math.floor(options.maxDepth ?? MAX_TOC_DEPTH));
  const maxItems = Math.max(1, Math.floor(options.maxItems ?? MAX_TOC_ITEMS));
  const maxLabelChars = Math.max(8, Math.floor(options.maxLabelChars ?? MAX_TOC_LABEL_CHARS));
  const maxTargetChars = Math.max(16, Math.floor(options.maxTargetChars ?? MAX_TOC_TARGET_CHARS));
  const maxPageCount = options.maxPageCount;

  let nextId = 0;
  let emitted = 0;

  const visitList = (list: readonly RawTocItem[] | null | undefined, depth: number): TocItem[] => {
    if (!Array.isArray(list) || depth >= maxDepth || emitted >= maxItems) {
      return [];
    }

    const out: TocItem[] = [];
    for (const raw of list) {
      if (emitted >= maxItems) break;
      if (!raw || typeof raw !== "object") continue;

      const rawLabel = normalizeTocTitle(raw.title ?? raw.label, maxLabelChars);
      const pageIndex = normalizeNonNegativeInt(raw.pageIndex, maxPageCount);
      const sectionIndex = normalizeNonNegativeInt(raw.sectionIndex);
      const href = normalizeBoundedTargetString(raw.href, maxTargetChars);
      const cfi = normalizeBoundedTargetString(raw.cfi, maxTargetChars);
      const hasTarget =
        pageIndex !== undefined || sectionIndex !== undefined || href !== undefined || cfi !== undefined;

      // Reserve this slot before recursing so the total emitted tree stays strictly <= maxItems.
      const id = `toc-${nextId++}`;
      emitted += 1;

      const rawChildren = Array.isArray(raw.children)
        ? raw.children
        : Array.isArray(raw.subitems)
          ? raw.subitems
          : null;
      const children = depth + 1 < maxDepth ? visitList(rawChildren, depth + 1) : [];

      if (!rawLabel && !hasTarget && children.length === 0) {
        // Reclaim unused slot for completely empty targetless leaf entries.
        emitted -= 1;
        continue;
      }

      const item: TocItem = {
        id,
        title: rawLabel || "Untitled",
        children,
      };
      if (pageIndex !== undefined) item.pageIndex = pageIndex;
      if (sectionIndex !== undefined) item.sectionIndex = sectionIndex;
      if (href !== undefined) item.href = href;
      if (cfi !== undefined) item.cfi = cfi;

      out.push(item);
    }
    return out;
  };

  return visitList(rawItems, 0);
}

export interface RawEpubTocEntry {
  label?: string | null;
  href?: string | null;
  subitems?: readonly RawEpubTocEntry[] | null;
}

export interface MapEpubTocOptions {
  isFixedLayout: boolean;
  sectionCount: number;
  resolveHref?: (href: string) => { index?: number } | null | undefined;
  maxDepth?: number;
  maxVisited?: number;
}

/**
 * Maps raw `foliate-js` EPUB TOC entries into `RawTocItem`s with strict recursion-depth
 * (`MAX_TOC_DEPTH`) and shared visited-node (`MAX_TOC_ITEMS * 2`) caps so malformed or
 * cyclic EPUB outlines cannot overflow the call stack before `normalizeTocTree`.
 */
export function mapBoundedEpubTocItems(
  items: readonly RawEpubTocEntry[] | null | undefined,
  options: MapEpubTocOptions
): RawTocItem[] {
  if (!Array.isArray(items) || items.length === 0) return [];

  const maxDepth = Math.max(1, Math.floor(options.maxDepth ?? MAX_TOC_DEPTH));
  const maxVisited = Math.max(1, Math.floor(options.maxVisited ?? MAX_TOC_ITEMS * 2));
  const sectionCount = Math.max(0, Math.floor(options.sectionCount));
  let visited = 0;

  const visit = (
    list: readonly RawEpubTocEntry[] | null | undefined,
    depth: number
  ): RawTocItem[] => {
    if (!Array.isArray(list) || list.length === 0 || depth >= maxDepth || visited >= maxVisited) {
      return [];
    }

    const mapped: RawTocItem[] = [];
    for (const entry of list) {
      if (visited >= maxVisited) break;
      if (!entry || typeof entry !== "object") continue;
      visited += 1;

      const href =
        typeof entry.href === "string" && entry.href.trim() ? entry.href.trim() : undefined;
      const resolved = href ? options.resolveHref?.(href) : null;
      const resolvedIndex =
        resolved &&
        typeof resolved.index === "number" &&
        resolved.index >= 0 &&
        resolved.index < sectionCount
          ? resolved.index
          : undefined;

      const children =
        depth + 1 < maxDepth && visited < maxVisited ? visit(entry.subitems, depth + 1) : [];

      mapped.push({
        label: entry.label,
        href,
        pageIndex: options.isFixedLayout ? resolvedIndex : undefined,
        sectionIndex: !options.isFixedLayout ? resolvedIndex : undefined,
        children,
      });
    }
    return mapped;
  };

  return visit(items, 0);
}

/** Returns the ID of the active TOC item for the current page(s) or reflowable section. */
export function findActiveTocItemId(
  items: readonly TocItem[],
  location: TocLocation
): string | null {
  if (!Array.isArray(items) || items.length === 0) {
    return null;
  }

  let targetPage: number | null = null;
  if (Array.isArray(location.visiblePageIndices) && location.visiblePageIndices.length > 0) {
    let maxVisible = -1;
    for (const idx of location.visiblePageIndices) {
      if (typeof idx === "number" && Number.isInteger(idx) && idx >= 0 && idx > maxVisible) {
        maxVisible = idx;
      }
    }
    if (maxVisible >= 0) {
      targetPage = maxVisible;
    }
  } else if (
    typeof location.pageIndex === "number" &&
    Number.isInteger(location.pageIndex) &&
    location.pageIndex >= 0
  ) {
    targetPage = location.pageIndex;
  }

  if (targetPage !== null) {
    let bestId: string | null = null;
    const walkPages = (nodes: readonly TocItem[]): void => {
      for (const node of nodes) {
        if (node.pageIndex !== undefined && node.pageIndex <= targetPage) {
          bestId = node.id;
        }
        if (node.children.length > 0) {
          walkPages(node.children);
        }
      }
    };
    walkPages(items);
    return bestId;
  }

  if (
    typeof location.sectionIndex === "number" &&
    Number.isInteger(location.sectionIndex) &&
    location.sectionIndex >= 0
  ) {
    const targetSection = location.sectionIndex;
    let bestBeforeOrEqual: string | null = null;
    let firstExact: string | null = null;
    const walkSections = (nodes: readonly TocItem[]): void => {
      for (const node of nodes) {
        if (node.sectionIndex !== undefined) {
          if (node.sectionIndex === targetSection && firstExact === null) {
            firstExact = node.id;
          }
          if (node.sectionIndex <= targetSection) {
            bestBeforeOrEqual = node.id;
          }
        }
        if (node.children.length > 0) {
          walkSections(node.children);
        }
      }
    };
    walkSections(items);
    return firstExact ?? bestBeforeOrEqual;
  }

  return null;
}

const CHEVRON_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256" fill="currentColor" aria-hidden="true" focusable="false"><path d="M181.66,133.66l-80,80a8,8,0,0,1-11.32-11.32L164.69,128,90.34,53.66a8,8,0,0,1,11.32-11.32l80,80A8,8,0,0,1,181.66,133.66Z"/></svg>';

function createChevronSvg(): SVGElement | null {
  if (typeof DOMParser === "undefined") return null;
  const doc = new DOMParser().parseFromString(CHEVRON_SVG, "image/svg+xml");
  const svg = doc.documentElement;
  return svg instanceof SVGElement ? document.importNode(svg, true) : null;
}

interface TocDom {
  backdrop: HTMLElement | null;
  drawer: HTMLElement | null;
  closeBtn: HTMLButtonElement | null;
  listEl: HTMLElement | null;
}

function queryTocDom(): TocDom {
  return {
    backdrop: document.getElementById("toc-backdrop"),
    drawer: document.getElementById("toc-drawer"),
    closeBtn: document.getElementById("toc-close-btn") as HTMLButtonElement | null,
    listEl: document.getElementById("toc-list"),
  };
}

let initialized = false;
let tocOpen = false;
let activeItems: TocItem[] = [];
let activeSelectHandler: ((item: TocItem) => void) | null = null;
let activeRestoreFocusTarget: HTMLElement | null = null;
let activeItemId: string | null = null;
let lastLocation: TocLocation | null = null;

const expandedIds = new Set<string>();
const parentById = new Map<string, string | null>();
const rowElementsById = new Map<
  string,
  {
    nodeEl: HTMLLIElement;
    itemBtn: HTMLButtonElement;
    toggleBtn?: HTMLButtonElement;
    childrenList?: HTMLUListElement;
  }
>();
const tocStateListeners = new Set<(state: TocStateSnapshot) => void>();

function notifyTocState(): void {
  const snapshot: TocStateSnapshot = {
    hasToc: activeItems.length > 0,
    isOpen: tocOpen,
  };
  for (const listener of Array.from(tocStateListeners)) {
    listener(snapshot);
  }
}

function indexTocParents(nodes: readonly TocItem[], parentId: string | null): void {
  for (const node of nodes) {
    parentById.set(node.id, parentId);
    if (node.children.length > 0) {
      indexTocParents(node.children, node.id);
    }
  }
}

function setNodeExpanded(id: string, expanded: boolean): void {
  const entry = rowElementsById.get(id);
  if (!entry || !entry.childrenList || !entry.toggleBtn) return;
  if (expanded) {
    expandedIds.add(id);
  } else {
    expandedIds.delete(id);
  }
  entry.nodeEl.setAttribute("aria-expanded", String(expanded));
  entry.toggleBtn.setAttribute("aria-expanded", String(expanded));
  entry.toggleBtn.classList.toggle("is-expanded", expanded);
  entry.childrenList.hidden = !expanded;
}

function expandAncestorsOf(itemId: string | null): void {
  let cursor = itemId ? parentById.get(itemId) ?? null : null;
  while (cursor) {
    setNodeExpanded(cursor, true);
    cursor = parentById.get(cursor) ?? null;
  }
}

function applyActiveHighlight(nextId: string | null, scrollIntoView: boolean): void {
  if (activeItemId && activeItemId !== nextId) {
    const prev = rowElementsById.get(activeItemId);
    if (prev) {
      prev.itemBtn.classList.remove("is-active");
      prev.itemBtn.removeAttribute("aria-current");
    }
  }

  activeItemId = nextId;
  if (!nextId) return;

  expandAncestorsOf(nextId);
  const current = rowElementsById.get(nextId);
  if (current) {
    current.itemBtn.classList.add("is-active");
    current.itemBtn.setAttribute("aria-current", "location");
    if (scrollIntoView && tocOpen) {
      current.itemBtn.scrollIntoView({ block: "nearest" });
    }
  }
}

function renderTocTreeDom(): void {
  if (typeof document === "undefined") return;
  const dom = queryTocDom();
  if (!dom.listEl) return;

  rowElementsById.clear();
  dom.listEl.replaceChildren();

  if (activeItems.length === 0) {
    return;
  }

  const buildBranch = (nodes: readonly TocItem[], depth: number): HTMLUListElement => {
    const ul = document.createElement("ul");
    ul.className = depth === 0 ? "toc-list" : "toc-children";
    ul.setAttribute("role", depth === 0 ? "tree" : "group");

    for (const item of nodes) {
      const hasChildren = item.children.length > 0;
      const expanded = hasChildren && expandedIds.has(item.id);

      const li = document.createElement("li");
      li.className = "toc-node";
      li.setAttribute("role", "treeitem");
      if (hasChildren) {
        li.setAttribute("aria-expanded", String(expanded));
      }

      const row = document.createElement("div");
      row.className = "toc-row";
      row.style.setProperty("--toc-depth", String(depth));

      let toggleBtn: HTMLButtonElement | undefined;
      if (hasChildren) {
        toggleBtn = document.createElement("button");
        toggleBtn.type = "button";
        toggleBtn.className = expanded ? "toc-toggle-btn is-expanded" : "toc-toggle-btn";
        toggleBtn.setAttribute("aria-label", expanded ? `Collapse ${item.title}` : `Expand ${item.title}`);
        toggleBtn.setAttribute("aria-expanded", String(expanded));
        const chevron = createChevronSvg();
        if (chevron) {
          toggleBtn.append(chevron);
        }
        toggleBtn.addEventListener("click", (event) => {
          event.stopPropagation();
          const next = !expandedIds.has(item.id);
          setNodeExpanded(item.id, next);
          toggleBtn?.setAttribute("aria-label", next ? `Collapse ${item.title}` : `Expand ${item.title}`);
        });
        row.append(toggleBtn);
      } else {
        const spacer = document.createElement("span");
        spacer.className = "toc-toggle-spacer";
        spacer.setAttribute("aria-hidden", "true");
        row.append(spacer);
      }

      const hasTarget =
        item.pageIndex !== undefined ||
        item.sectionIndex !== undefined ||
        item.href !== undefined ||
        item.cfi !== undefined;

      const itemBtn = document.createElement("button");
      itemBtn.type = "button";
      itemBtn.className = "toc-item-btn";
      itemBtn.title = item.title;

      const labelEl = document.createElement("span");
      labelEl.className = "toc-item-label";
      labelEl.textContent = item.title;
      itemBtn.append(labelEl);

      if (item.pageIndex !== undefined) {
        const pageEl = document.createElement("span");
        pageEl.className = "toc-item-page";
        pageEl.textContent = String(item.pageIndex + 1);
        itemBtn.append(pageEl);
      }

      itemBtn.addEventListener("click", () => {
        if (hasTarget) {
          const handler = activeSelectHandler;
          closeTocSidebar(true);
          handler?.(item);
        } else if (hasChildren) {
          const next = !expandedIds.has(item.id);
          setNodeExpanded(item.id, next);
        }
      });

      row.append(itemBtn);
      li.append(row);

      let childrenList: HTMLUListElement | undefined;
      if (hasChildren) {
        childrenList = buildBranch(item.children, depth + 1);
        childrenList.hidden = !expanded;
        li.append(childrenList);
      }

      rowElementsById.set(item.id, {
        nodeEl: li,
        itemBtn,
        toggleBtn,
        childrenList,
      });

      ul.append(li);
    }

    return ul;
  };

  const rootTree = buildBranch(activeItems, 0);
  dom.listEl.append(rootTree);
  if (activeItemId) {
    applyActiveHighlight(activeItemId, false);
  }
}

function setTocDrawerOpen(open: boolean, restoreFocus = false): void {
  if (typeof document === "undefined") return;
  const next = Boolean(open) && activeItems.length > 0;
  if (next === tocOpen) return;
  tocOpen = next;

  if (next && isSettingsOpen()) {
    closeSettingsSidebar(false);
  }

  const dom = queryTocDom();
  document.body?.classList.toggle("is-toc-open", next);

  if (dom.backdrop) {
    dom.backdrop.classList.toggle("is-open", next);
    dom.backdrop.setAttribute("aria-hidden", String(!next));
  }
  if (dom.drawer) {
    dom.drawer.classList.toggle("is-open", next);
    dom.drawer.setAttribute("aria-hidden", String(!next));
    dom.drawer.inert = !next;
  }

  notifyTocState();

  if (next) {
    if (lastLocation) {
      applyActiveHighlight(findActiveTocItemId(activeItems, lastLocation), true);
    } else if (activeItemId) {
      applyActiveHighlight(activeItemId, true);
    }
    const activeRow = activeItemId ? rowElementsById.get(activeItemId)?.itemBtn : null;
    (activeRow ?? dom.closeBtn)?.focus({ preventScroll: true });
  } else if (restoreFocus) {
    activeRestoreFocusTarget?.focus({ preventScroll: true });
  }
}

/** Returns true while the slide-over Table of Contents sidebar is open. */
export function isTocOpen(): boolean {
  return tocOpen;
}

/** Returns true when the active document exposes at least one TOC entry. */
export function hasActiveToc(): boolean {
  return activeItems.length > 0;
}

/** Subscribes to TOC availability and open/close state updates. */
export function subscribeTocState(listener: (state: TocStateSnapshot) => void): () => void {
  tocStateListeners.add(listener);
  return () => {
    tocStateListeners.delete(listener);
  };
}

/** Opens the slide-over TOC sidebar when the current book has entries. */
export function openTocSidebar(): void {
  setTocDrawerOpen(true);
}

/** Closes the slide-over TOC sidebar and optionally restores focus to the active reader. */
export function closeTocSidebar(restoreFocus = true): void {
  setTocDrawerOpen(false, restoreFocus);
}

/** Toggles the slide-over TOC sidebar when the current book has entries. */
export function toggleTocSidebar(): void {
  if (activeItems.length === 0) return;
  setTocDrawerOpen(!tocOpen, tocOpen);
}

/** Loads a normalized TOC tree for the current book and updates sidebar UI. */
export function setActiveToc(options: SetActiveTocOptions): void {
  activeItems = options.items;
  activeSelectHandler = options.onSelect;
  activeRestoreFocusTarget = options.restoreFocusTarget ?? null;
  activeItemId = null;
  expandedIds.clear();
  parentById.clear();

  if (activeItems.length > 0) {
    indexTocParents(activeItems, null);
    if (activeItems.length <= 30) {
      for (const item of activeItems) {
        if (item.children.length > 0) {
          expandedIds.add(item.id);
        }
      }
    }
  }

  renderTocTreeDom();
  if (activeItems.length === 0 && tocOpen) {
    setTocDrawerOpen(false, false);
  } else {
    if (lastLocation) {
      applyActiveHighlight(findActiveTocItemId(activeItems, lastLocation), tocOpen);
    }
    notifyTocState();
  }
}

/** Clears active TOC data and closes the TOC sidebar cleanly on book switch/close. */
export function clearActiveToc(): void {
  activeItems = [];
  activeSelectHandler = null;
  activeRestoreFocusTarget = null;
  activeItemId = null;
  lastLocation = null;
  expandedIds.clear();
  parentById.clear();
  rowElementsById.clear();
  if (typeof document !== "undefined") {
    queryTocDom().listEl?.replaceChildren();
  }
  if (tocOpen) {
    setTocDrawerOpen(false, false);
  } else {
    notifyTocState();
  }
}

/** Updates the active chapter highlight inside the TOC sidebar for the current page/section. */
export function updateActiveTocLocation(location: TocLocation): void {
  lastLocation = location;
  if (activeItems.length === 0) return;
  const nextId = findActiveTocItemId(activeItems, location);
  applyActiveHighlight(nextId, tocOpen);
}

/** Wires the TOC sidebar close button, backdrop, Settings coordination, and `T`/`Esc` hotkeys. */
export function initTocSidebar(): void {
  if (initialized || typeof document === "undefined") return;
  initialized = true;

  const dom = queryTocDom();
  if (dom.drawer) {
    dom.drawer.inert = !tocOpen;
  }

  dom.closeBtn?.addEventListener("click", () => {
    closeTocSidebar(true);
  });
  dom.backdrop?.addEventListener("click", () => {
    closeTocSidebar(true);
  });

  subscribeSettingsOpen((open) => {
    if (open && tocOpen) {
      closeTocSidebar(false);
    }
  });
  subscribeThumbnailOverviewOpen((open) => {
    if (open && tocOpen) {
      closeTocSidebar(false);
    }
  });

  if (typeof window !== "undefined") {
    window.addEventListener(
      "keydown",
      (event) => {
        if (event.defaultPrevented) return;
        if (isContextMenuOpen()) return;
        if (event.key === "Escape" && tocOpen) {
          event.preventDefault();
          event.stopPropagation();
          closeTocSidebar(true);
          return;
        }
        if (event.ctrlKey || event.metaKey || event.altKey) {
          return;
        }
        if ((event.key === "t" || event.key === "T") && activeItems.length > 0) {
          if (isSettingsOpen() || isThumbnailOverviewOpen()) return;
          const target = event.target;
          if (
            isElementNode(target) &&
            (target.tagName.toUpperCase() === "INPUT" ||
              target.tagName.toUpperCase() === "TEXTAREA" ||
              target.tagName.toUpperCase() === "SELECT" ||
              (target as HTMLElement).isContentEditable === true)
          ) {
            return;
          }
          event.preventDefault();
          event.stopPropagation();
          toggleTocSidebar();
        }
      },
      { capture: true }
    );
  }
}
