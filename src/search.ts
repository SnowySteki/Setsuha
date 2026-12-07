// Shared compact frosted in-book search bar (`Ctrl+F`) plus pure search state,
// wrapping, cancellation, and EPUB text-run matching/highlighting helpers.

import { isContextMenuOpen } from "./context-menu.ts";
import { closeSettingsSidebar, isSettingsOpen } from "./settings.ts";
import { isThumbnailOverviewOpen, subscribeThumbnailOverviewOpen } from "./thumbnails.ts";
import { closeTocSidebar, isTocOpen } from "./toc.ts";

export const MAX_SEARCH_QUERY_CHARS = 200;
export const MAX_SEARCH_MATCHES = 2000;
export const SEARCH_DEBOUNCE_MS = 180;

export interface SearchSignal {
  id: number;
  isCancelled: () => boolean;
}

export interface SearchRunOutcome {
  totalMatches: number;
  truncated?: boolean;
  initialIndex?: number;
}

export interface SearchProvider {
  runSearch: (query: string, signal: SearchSignal) => Promise<SearchRunOutcome | null>;
  goToMatch: (index: number) => Promise<void> | void;
  clearHighlights: () => void;
  cancelSearch?: () => void;
  restoreFocusTarget?: HTMLElement | null;
}

export interface SearchStateSnapshot {
  available: boolean;
  isOpen: boolean;
}

export interface SearchCountLabelInput {
  query: string;
  searching: boolean;
  activeIndex: number;
  totalMatches: number;
  truncated: boolean;
  error?: string | null;
}

export interface TextRunMatch {
  startRun: number;
  startOffset: number;
  endRun: number;
  endOffset: number;
}

export interface SearchableTextEntries {
  nodes: Text[];
  blockBreaks: boolean[];
}

export const SKIPPED_SEARCH_TAGS = new Set([
  "script",
  "style",
  "noscript",
  "template",
  "head",
  "title",
]);

const BLOCK_BOUNDARY_TAGS = new Set([
  "address",
  "article",
  "aside",
  "blockquote",
  "dd",
  "div",
  "dl",
  "dt",
  "figcaption",
  "figure",
  "footer",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "header",
  "hr",
  "li",
  "main",
  "nav",
  "ol",
  "p",
  "pre",
  "section",
  "table",
  "td",
  "th",
  "tr",
  "ul",
]);

/** Trims and collapses whitespace runs in a search query, capping length cleanly. */
export function normalizeSearchQuery(raw: string, maxChars = MAX_SEARCH_QUERY_CHARS): string {
  if (typeof raw !== "string") return "";
  const collapsed = raw.replace(/\s+/g, " ").trim();
  if (!collapsed) return "";
  const safeMax = Math.max(1, Math.floor(maxChars));
  const chars = Array.from(collapsed);
  if (chars.length <= safeMax) return collapsed;
  return chars.slice(0, safeMax).join("").trimEnd();
}

/** Steps `currentIndex` forward or backward with wrap-around across `[0, total - 1]`. */
export function stepSearchMatchIndex(
  currentIndex: number,
  total: number,
  delta: 1 | -1
): number {
  if (!Number.isInteger(total) || total <= 0) {
    return -1;
  }
  if (!Number.isInteger(currentIndex) || currentIndex < 0 || currentIndex >= total) {
    return delta > 0 ? 0 : total - 1;
  }
  return (currentIndex + delta + total) % total;
}

/** Formats the compact status label shown inside the search bar (`3 / 24`, `1 / 2,000+`, etc.). */
export function formatSearchCountLabel(input: SearchCountLabelInput): string {
  if (!input.query) {
    return "";
  }
  if (input.error) {
    return "Error";
  }
  if (input.searching) {
    return "Searching…";
  }
  if (input.totalMatches <= 0) {
    return "0 / 0";
  }
  const current =
    input.activeIndex >= 0 && input.activeIndex < input.totalMatches ? input.activeIndex + 1 : 1;
  const totalFormatted = input.totalMatches.toLocaleString("en-US");
  const suffix = input.truncated ? "+" : "";
  return `${current.toLocaleString("en-US")} / ${totalFormatted}${suffix}`;
}

export interface SearchSessionTracker {
  beginRun: (rawQuery: string) => {
    query: string;
    runId: number;
    shouldRun: boolean;
  };
  applyResult: (
    runId: number,
    query: string,
    outcome: SearchRunOutcome | null
  ) => { applied: boolean; activeIndex: number };
  applyError: (runId: number, message: string) => boolean;
  step: (delta: 1 | -1) => number;
  cancel: () => void;
  reset: () => void;
  getState: () => {
    runId: number;
    query: string;
    searching: boolean;
    totalMatches: number;
    activeIndex: number;
    truncated: boolean;
    error: string | null;
  };
}

/** Pure search session state tracker guarding stale async runs and match index wrapping. */
export function createSearchSessionTracker(): SearchSessionTracker {
  let runId = 0;
  let query = "";
  let searching = false;
  let totalMatches = 0;
  let activeIndex = -1;
  let truncated = false;
  let error: string | null = null;

  const beginRun = (rawQuery: string) => {
    runId += 1;
    query = normalizeSearchQuery(rawQuery);
    error = null;
    totalMatches = 0;
    activeIndex = -1;
    truncated = false;
    if (!query) {
      searching = false;
      return { query, runId, shouldRun: false };
    }
    searching = true;
    return { query, runId, shouldRun: true };
  };

  const applyResult = (
    targetRunId: number,
    targetQuery: string,
    outcome: SearchRunOutcome | null
  ): { applied: boolean; activeIndex: number } => {
    if (targetRunId !== runId || targetQuery !== query || !outcome) {
      return { applied: false, activeIndex };
    }
    searching = false;
    error = null;
    totalMatches = Math.max(0, Math.floor(outcome.totalMatches));
    truncated = Boolean(outcome.truncated);
    if (totalMatches === 0) {
      activeIndex = -1;
    } else if (
      typeof outcome.initialIndex === "number" &&
      Number.isInteger(outcome.initialIndex) &&
      outcome.initialIndex >= 0 &&
      outcome.initialIndex < totalMatches
    ) {
      activeIndex = outcome.initialIndex;
    } else {
      activeIndex = 0;
    }
    return { applied: true, activeIndex };
  };

  const applyError = (targetRunId: number, message: string): boolean => {
    if (targetRunId !== runId) {
      return false;
    }
    searching = false;
    totalMatches = 0;
    activeIndex = -1;
    truncated = false;
    error = message || "Search failed";
    return true;
  };

  const step = (delta: 1 | -1): number => {
    if (searching || totalMatches <= 0) {
      return -1;
    }
    activeIndex = stepSearchMatchIndex(activeIndex, totalMatches, delta);
    return activeIndex;
  };

  const cancel = (): void => {
    runId += 1;
    searching = false;
  };

  const reset = (): void => {
    runId += 1;
    query = "";
    searching = false;
    totalMatches = 0;
    activeIndex = -1;
    truncated = false;
    error = null;
  };

  return {
    beginRun,
    applyResult,
    applyError,
    step,
    cancel,
    reset,
    getState: () => ({
      runId,
      query,
      searching,
      totalMatches,
      activeIndex,
      truncated,
      error,
    }),
  };
}

/**
 * Searches case-insensitively across an ordered list of text runs (such as DOM Text nodes),
 * collapsing whitespace runs cleanly while mapping every match back to exact UTF-16 run offsets.
 */
export function findTextMatchesInRuns(
  runs: readonly string[],
  rawQuery: string,
  maxMatches = MAX_SEARCH_MATCHES,
  blockBreaks?: readonly boolean[]
): { matches: TextRunMatch[]; truncated: boolean } {
  const normQuery = normalizeSearchQuery(rawQuery).toLowerCase();
  const safeCap = Math.max(1, Math.floor(maxMatches));
  if (!normQuery || runs.length === 0) {
    return { matches: [], truncated: false };
  }

  const normalizedChars: string[] = [];
  const charRun: number[] = [];
  const charStart: number[] = [];
  const charEnd: number[] = [];
  let lastWasSpace = false;

  for (let runIdx = 0; runIdx < runs.length; runIdx += 1) {
    if (blockBreaks?.[runIdx] && normalizedChars.length > 0 && !lastWasSpace) {
      normalizedChars.push(" ");
      charRun.push(-1);
      charStart.push(0);
      charEnd.push(0);
      lastWasSpace = true;
    }

    const text = runs[runIdx];
    if (!text) continue;

    for (let i = 0; i < text.length; ) {
      const cp = text.codePointAt(i);
      if (cp === undefined) break;
      const unitLen = cp > 0xffff ? 2 : 1;
      const ch = text.slice(i, i + unitLen);

      if (/\s/.test(ch)) {
        if (normalizedChars.length > 0 && !lastWasSpace) {
          normalizedChars.push(" ");
          charRun.push(runIdx);
          charStart.push(i);
          charEnd.push(i + unitLen);
          lastWasSpace = true;
        }
      } else {
        const lower = ch.toLowerCase();
        for (let k = 0; k < lower.length; k += 1) {
          normalizedChars.push(lower[k]);
          charRun.push(runIdx);
          charStart.push(i);
          charEnd.push(i + unitLen);
        }
        lastWasSpace = false;
      }

      i += unitLen;
    }
  }

  if (normalizedChars.length === 0) {
    return { matches: [], truncated: false };
  }

  const haystack = normalizedChars.join("");
  const matches: TextRunMatch[] = [];
  let truncated = false;
  let pos = 0;

  while (pos <= haystack.length - normQuery.length) {
    const found = haystack.indexOf(normQuery, pos);
    if (found === -1) break;

    if (matches.length >= safeCap) {
      truncated = true;
      break;
    }

    const endIdx = found + normQuery.length - 1;
    const startRun = charRun[found];
    const endRun = charRun[endIdx];
    if (startRun >= 0 && endRun >= 0) {
      matches.push({
        startRun,
        startOffset: charStart[found],
        endRun,
        endOffset: charEnd[endIdx],
      });
    }
    pos = found + normQuery.length;
  }

  return { matches, truncated };
}

function getNearestBlockContainer(node: Node, root: Element): Element | null {
  let cursor = node.parentElement;
  while (cursor && cursor !== root) {
    const tag = cursor.localName.toLowerCase();
    if (BLOCK_BOUNDARY_TAGS.has(tag)) {
      return cursor;
    }
    cursor = cursor.parentElement;
  }
  return root;
}

/** Collects visible searchable `Text` nodes inside an HTML/XHTML/SVG document with block boundary flags. */
export function collectSearchableTextEntries(doc: Document): SearchableTextEntries {
  const root = doc.body ?? doc.documentElement;
  if (!root || typeof doc.createTreeWalker !== "function" || typeof NodeFilter === "undefined") {
    return { nodes: [], blockBreaks: [] };
  }

  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  const blockBreaks: boolean[] = [];
  let prevBlock: Element | null = null;

  let current: Node | null;
  while ((current = walker.nextNode())) {
    if (current.nodeType !== 3) continue;
    let skipped = false;
    let parent = current.parentElement;
    while (parent) {
      if (SKIPPED_SEARCH_TAGS.has(parent.localName.toLowerCase())) {
        skipped = true;
        break;
      }
      parent = parent.parentElement;
    }
    if (skipped) continue;

    const textNode = current as Text;
    if (!textNode.data) continue;
    const block = getNearestBlockContainer(textNode, root);
    blockBreaks.push(prevBlock !== null && block !== prevBlock);
    prevBlock = block;
    nodes.push(textNode);
  }

  return { nodes, blockBreaks };
}

/** Collects searchable `Text` nodes inside a document while skipping scripts and styles. */
export function collectSearchableTextNodes(doc: Document): Text[] {
  return collectSearchableTextEntries(doc).nodes;
}

function ensureSearchHighlightStyles(doc: Document): void {
  if (doc.querySelector('style[data-setsuha-search="1"]')) return;
  const target = doc.head ?? doc.documentElement;
  if (!target) return;
  const style = doc.createElement("style");
  style.setAttribute("data-setsuha-search", "1");
  style.textContent = `
    ::highlight(setsuha-search) {
      background-color: rgba(255, 204, 0, 0.42);
      color: inherit;
    }
    ::highlight(setsuha-search-active) {
      background-color: rgba(255, 136, 0, 0.72);
      color: #111111;
    }
    .setsuha-search-fallback-layer {
      position: absolute;
      inset: 0;
      pointer-events: none;
      z-index: 9999;
    }
    .setsuha-search-fallback-rect {
      position: absolute;
      border-radius: 2px;
      background: rgba(255, 204, 0, 0.36);
      pointer-events: none;
    }
    .setsuha-search-fallback-rect.is-active {
      background: rgba(255, 136, 0, 0.56);
      outline: 1px solid rgba(217, 95, 0, 0.85);
    }
  `;
  target.append(style);
}

/** Removes all active search highlights from an EPUB chapter/page document. */
export function clearDocumentSearchHighlights(doc: Document | null | undefined): void {
  if (!doc) return;
  const win = doc.defaultView as
    | (Window & {
        CSS?: {
          highlights?: {
            delete: (name: string) => void;
          };
        };
      })
    | null;
  win?.CSS?.highlights?.delete("setsuha-search");
  win?.CSS?.highlights?.delete("setsuha-search-active");
  for (const el of doc.querySelectorAll('[data-setsuha-search-fallback="1"]')) {
    el.remove();
  }
}

/**
 * Highlights all matches of `query` inside `doc` non-destructively using the CSS Custom
 * Highlight API (`CSS.highlights`), returning the `Range` for `activeMatchIndexInDoc` if present.
 */
export function applyDocumentSearchHighlights(
  doc: Document | null | undefined,
  query: string,
  activeMatchIndexInDoc: number | null
): Range | null {
  if (!doc) return null;
  clearDocumentSearchHighlights(doc);

  const normQuery = normalizeSearchQuery(query);
  if (!normQuery) return null;

  const { nodes, blockBreaks } = collectSearchableTextEntries(doc);
  if (nodes.length === 0) return null;

  const runs = nodes.map((n) => n.data);
  const { matches } = findTextMatchesInRuns(runs, normQuery, MAX_SEARCH_MATCHES, blockBreaks);
  if (matches.length === 0) return null;

  ensureSearchHighlightStyles(doc);

  const ranges: Range[] = [];
  let activeRange: Range | null = null;
  for (let i = 0; i < matches.length; i += 1) {
    const m = matches[i];
    const startNode = nodes[m.startRun];
    const endNode = nodes[m.endRun];
    if (!startNode || !endNode) continue;
    try {
      const range = doc.createRange();
      range.setStart(startNode, Math.min(m.startOffset, startNode.length));
      range.setEnd(endNode, Math.min(m.endOffset, endNode.length));
      ranges.push(range);
      if (activeMatchIndexInDoc === i) {
        activeRange = range;
      }
    } catch {
      // Ignore malformed range offsets safely.
    }
  }

  if (ranges.length === 0) return null;

  const win = doc.defaultView as
    | (Window & {
        Highlight?: new (...ranges: AbstractRange[]) => unknown;
        CSS?: {
          highlights?: {
            set: (name: string, highlight: unknown) => void;
          };
        };
      })
    | null;

  if (win && typeof win.Highlight === "function" && win.CSS?.highlights) {
    const otherRanges = activeRange ? ranges.filter((r) => r !== activeRange) : ranges;
    if (otherRanges.length > 0) {
      win.CSS.highlights.set("setsuha-search", new win.Highlight(...otherRanges));
    }
    if (activeRange) {
      win.CSS.highlights.set("setsuha-search-active", new win.Highlight(activeRange));
    }
    return activeRange;
  }

  // Fallback overlay rects if CSS Custom Highlight API is unavailable.
  const host = doc.body ?? doc.documentElement;
  if (host) {
    const layer = doc.createElement("div");
    layer.className = "setsuha-search-fallback-layer";
    layer.setAttribute("data-setsuha-search-fallback", "1");
    const scrollX = win?.scrollX ?? 0;
    const scrollY = win?.scrollY ?? 0;
    for (const range of ranges) {
      const isActive = range === activeRange;
      for (const rect of range.getClientRects()) {
        if (rect.width <= 0 || rect.height <= 0) continue;
        const box = doc.createElement("div");
        box.className = isActive
          ? "setsuha-search-fallback-rect is-active"
          : "setsuha-search-fallback-rect";
        box.style.left = `${rect.left + scrollX}px`;
        box.style.top = `${rect.top + scrollY}px`;
        box.style.width = `${rect.width}px`;
        box.style.height = `${rect.height}px`;
        layer.append(box);
      }
    }
    host.append(layer);
  }

  return activeRange;
}

interface SearchBarDom {
  barEl: HTMLElement | null;
  inputEl: HTMLInputElement | null;
  spinnerEl: HTMLElement | null;
  countEl: HTMLElement | null;
  prevBtn: HTMLButtonElement | null;
  nextBtn: HTMLButtonElement | null;
  closeBtn: HTMLButtonElement | null;
}

function querySearchBarDom(): SearchBarDom {
  if (typeof document === "undefined") {
    return {
      barEl: null,
      inputEl: null,
      spinnerEl: null,
      countEl: null,
      prevBtn: null,
      nextBtn: null,
      closeBtn: null,
    };
  }
  return {
    barEl: document.getElementById("search-bar"),
    inputEl: document.getElementById("search-input") as HTMLInputElement | null,
    spinnerEl: document.getElementById("search-spinner"),
    countEl: document.getElementById("search-count"),
    prevBtn: document.getElementById("search-prev-btn") as HTMLButtonElement | null,
    nextBtn: document.getElementById("search-next-btn") as HTMLButtonElement | null,
    closeBtn: document.getElementById("search-close-btn") as HTMLButtonElement | null,
  };
}

let initialized = false;
let searchOpen = false;
let activeProvider: SearchProvider | null = null;
let debounceTimer: number | null = null;
let lastSearchedQuery = "";

const session = createSearchSessionTracker();
const stateListeners = new Set<(state: SearchStateSnapshot) => void>();

function notifySearchState(): void {
  const snapshot: SearchStateSnapshot = {
    available: activeProvider !== null,
    isOpen: searchOpen,
  };
  for (const listener of Array.from(stateListeners)) {
    listener(snapshot);
  }
}

function clearDebounceTimer(): void {
  if (debounceTimer !== null && typeof window !== "undefined") {
    window.clearTimeout(debounceTimer);
    debounceTimer = null;
  }
}

function syncSearchBarUi(): void {
  if (typeof document === "undefined") return;
  const dom = querySearchBarDom();
  const st = session.getState();

  if (dom.barEl) {
    dom.barEl.classList.toggle("is-open", searchOpen);
    dom.barEl.setAttribute("aria-hidden", String(!searchOpen));
    dom.barEl.inert = !searchOpen;
  }
  document.body?.classList.toggle("is-search-open", searchOpen);

  if (dom.spinnerEl) {
    dom.spinnerEl.hidden = !st.searching;
  }
  if (dom.countEl) {
    const label = formatSearchCountLabel(st);
    dom.countEl.textContent = label;
    dom.countEl.hidden = label === "";
    dom.countEl.classList.toggle("is-empty", !st.searching && st.query !== "" && st.totalMatches === 0);
    dom.countEl.classList.toggle("is-error", Boolean(st.error));
    if (st.error) {
      dom.countEl.title = st.error;
    } else if (st.truncated && st.totalMatches > 0) {
      dom.countEl.title = `Showing first ${st.totalMatches.toLocaleString("en-US")} matches`;
    } else {
      dom.countEl.removeAttribute("title");
    }
  }

  const canStep = !st.searching && st.totalMatches > 0;
  if (dom.prevBtn) dom.prevBtn.disabled = !canStep;
  if (dom.nextBtn) dom.nextBtn.disabled = !canStep;
}

async function executeSearch(rawQuery: string): Promise<void> {
  clearDebounceTimer();
  const provider = activeProvider;
  if (!provider || !searchOpen) return;

  const { query, runId, shouldRun } = session.beginRun(rawQuery);
  lastSearchedQuery = query;
  syncSearchBarUi();

  if (!shouldRun) {
    provider.cancelSearch?.();
    provider.clearHighlights();
    syncSearchBarUi();
    return;
  }

  const signal: SearchSignal = {
    id: runId,
    isCancelled: () =>
      !searchOpen || activeProvider !== provider || session.getState().runId !== runId,
  };

  try {
    const outcome = await provider.runSearch(query, signal);
    if (signal.isCancelled()) return;
    const applied = session.applyResult(runId, query, outcome);
    syncSearchBarUi();
    if (applied.applied && applied.activeIndex >= 0) {
      await provider.goToMatch(applied.activeIndex);
    }
  } catch (err) {
    if (signal.isCancelled()) return;
    const msg = err instanceof Error ? err.message : String(err);
    session.applyError(runId, msg);
    syncSearchBarUi();
  }
}

async function stepActiveMatch(delta: 1 | -1): Promise<void> {
  const provider = activeProvider;
  if (!provider || !searchOpen) return;

  const dom = querySearchBarDom();
  const inputQuery = normalizeSearchQuery(dom.inputEl?.value ?? "");
  const currentState = session.getState();

  if (inputQuery !== lastSearchedQuery || (inputQuery !== "" && currentState.searching)) {
    await executeSearch(dom.inputEl?.value ?? "");
    return;
  }

  const nextIdx = session.step(delta);
  syncSearchBarUi();
  if (nextIdx >= 0) {
    await provider.goToMatch(nextIdx);
  }
}

/** Returns true while the compact in-book search bar is open. */
export function isSearchOpen(): boolean {
  return searchOpen;
}

/** Returns true when a searchable book (PDF or EPUB) is currently active. */
export function hasActiveSearchProvider(): boolean {
  return activeProvider !== null;
}

/** Subscribes to search availability and open/close state updates. */
export function subscribeSearchState(listener: (state: SearchStateSnapshot) => void): () => void {
  stateListeners.add(listener);
  return () => {
    stateListeners.delete(listener);
  };
}

/** Registers the active reader's search provider when opening a PDF or EPUB book. */
export function setActiveSearchProvider(provider: SearchProvider): void {
  clearActiveSearch();
  activeProvider = provider;
  notifySearchState();
}

/** Opens and focuses the compact frosted search bar if a searchable book is open. */
export function openSearchBar(): void {
  if (!activeProvider || typeof document === "undefined") return;

  if (isSettingsOpen()) {
    closeSettingsSidebar(false);
  }
  if (isTocOpen()) {
    closeTocSidebar(false);
  }

  const wasOpen = searchOpen;
  searchOpen = true;
  syncSearchBarUi();
  if (!wasOpen) {
    notifySearchState();
  }

  const dom = querySearchBarDom();
  dom.inputEl?.focus({ preventScroll: true });
  dom.inputEl?.select();
}

/** Closes the search bar, cancels any active search, clears highlights, and optionally restores focus. */
export function clearSearchAndClose(restoreFocus = true): void {
  clearDebounceTimer();
  const provider = activeProvider;
  const wasOpen = searchOpen;
  session.reset();
  lastSearchedQuery = "";
  searchOpen = false;

  provider?.cancelSearch?.();
  provider?.clearHighlights();

  if (typeof document !== "undefined") {
    const dom = querySearchBarDom();
    if (dom.inputEl) {
      dom.inputEl.value = "";
    }
    syncSearchBarUi();
    if (restoreFocus && wasOpen) {
      provider?.restoreFocusTarget?.focus({ preventScroll: true });
    }
  }

  if (wasOpen) {
    notifySearchState();
  }
}

/** Closes the search bar while keeping the active reader provider registered. */
export function closeSearchBar(restoreFocus = true): void {
  clearSearchAndClose(restoreFocus);
}

/** Clears active search state and detaches the search provider on book switch or close. */
export function clearActiveSearch(): void {
  clearSearchAndClose(false);
  if (activeProvider !== null) {
    activeProvider = null;
    notifySearchState();
  }
}

/** Wires the compact search bar controls, debounced live search, and global `Ctrl+F` / `Esc` shortcuts. */
export function initSearchBar(): void {
  if (initialized || typeof document === "undefined") return;
  initialized = true;

  const dom = querySearchBarDom();
  if (dom.barEl) {
    dom.barEl.inert = !searchOpen;
  }
  syncSearchBarUi();

  dom.inputEl?.addEventListener("input", () => {
    if (!searchOpen || !activeProvider) return;
    const raw = dom.inputEl?.value ?? "";
    const norm = normalizeSearchQuery(raw);
    clearDebounceTimer();
    if (!norm) {
      void executeSearch("");
      return;
    }
    if (typeof window !== "undefined") {
      debounceTimer = window.setTimeout(() => {
        debounceTimer = null;
        void executeSearch(dom.inputEl?.value ?? "");
      }, SEARCH_DEBOUNCE_MS);
    }
  });

  dom.inputEl?.addEventListener("keydown", (event) => {
    if (isContextMenuOpen()) return;
    event.stopPropagation();
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "f") {
      event.preventDefault();
      dom.inputEl?.select();
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      void stepActiveMatch(event.shiftKey ? -1 : 1);
      return;
    }
    if (event.key === "F3") {
      event.preventDefault();
      void stepActiveMatch(event.shiftKey ? -1 : 1);
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      closeSearchBar(true);
    }
  });

  dom.inputEl?.addEventListener("keyup", (event) => {
    event.stopPropagation();
  });

  dom.prevBtn?.addEventListener("click", () => {
    void stepActiveMatch(-1);
  });
  dom.nextBtn?.addEventListener("click", () => {
    void stepActiveMatch(1);
  });
  dom.closeBtn?.addEventListener("click", () => {
    closeSearchBar(true);
  });

  subscribeThumbnailOverviewOpen((open) => {
    if (open && searchOpen) {
      closeSearchBar(false);
    }
  });

  if (typeof window !== "undefined") {
    window.addEventListener(
      "keydown",
      (event) => {
        if (isContextMenuOpen()) return;
        if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === "f") {
          if (activeProvider && !isThumbnailOverviewOpen()) {
            event.preventDefault();
            event.stopPropagation();
            openSearchBar();
          }
          return;
        }
        if (event.key === "F3" && searchOpen && activeProvider && !isThumbnailOverviewOpen()) {
          event.preventDefault();
          event.stopPropagation();
          void stepActiveMatch(event.shiftKey ? -1 : 1);
          return;
        }
        if (
          event.key === "Escape" &&
          searchOpen &&
          !isSettingsOpen() &&
          !isTocOpen() &&
          !isThumbnailOverviewOpen()
        ) {
          event.preventDefault();
          event.stopPropagation();
          closeSearchBar(true);
        }
      },
      { capture: true }
    );
  }
}
