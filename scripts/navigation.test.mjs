import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  initContextMenu,
  isContextMenuOpen,
} from "../src/context-menu.ts";
import { parseJumpPageInput } from "../src/page-jump.ts";
import {
  clearActiveSearch,
  initSearchBar,
  isSearchOpen,
  openSearchBar,
  setActiveSearchProvider,
} from "../src/search.ts";
import {
  isEditableTarget,
  shouldHandleEpubForwardedShortcut,
  shouldIgnoreReaderHotkey,
} from "../src/reader-utils.ts";
import {
  MAX_TOC_DEPTH,
  MAX_TOC_ITEMS,
  MAX_TOC_TARGET_CHARS,
  clearActiveToc,
  findActiveTocItemId,
  initTocSidebar,
  isTocOpen,
  mapBoundedEpubTocItems,
  normalizeTocTree,
  openTocSidebar,
  setActiveToc,
} from "../src/toc.ts";

test("parseJumpPageInput parses 1-based integers and clamps into valid page bounds", () => {
  assert.deepEqual(parseJumpPageInput("1", 50), { valid: true, pageNumber: 1, pageIndex: 0 });
  assert.deepEqual(parseJumpPageInput("  24 ", 50), { valid: true, pageNumber: 24, pageIndex: 23 });
  assert.deepEqual(parseJumpPageInput("50", 50), { valid: true, pageNumber: 50, pageIndex: 49 });

  // Out-of-range integers clamp cleanly into [1, totalPages].
  assert.deepEqual(parseJumpPageInput("0", 50), { valid: true, pageNumber: 1, pageIndex: 0 });
  assert.deepEqual(parseJumpPageInput("-12", 50), { valid: true, pageNumber: 1, pageIndex: 0 });
  assert.deepEqual(parseJumpPageInput("999", 50), { valid: true, pageNumber: 50, pageIndex: 49 });
  assert.deepEqual(parseJumpPageInput("5", 1), { valid: true, pageNumber: 1, pageIndex: 0 });

  // Empty, fractional, mixed, or zero-total inputs are rejected cleanly.
  assert.deepEqual(parseJumpPageInput("", 50), { valid: false });
  assert.deepEqual(parseJumpPageInput("   ", 50), { valid: false });
  assert.deepEqual(parseJumpPageInput("abc", 50), { valid: false });
  assert.deepEqual(parseJumpPageInput("12px", 50), { valid: false });
  assert.deepEqual(parseJumpPageInput("3.5", 50), { valid: false });
  assert.deepEqual(parseJumpPageInput("5", 0), { valid: false });
  assert.deepEqual(parseJumpPageInput("5", Number.NaN), { valid: false });
});

test("normalizeTocTree cleans titles, drops empty leaves, and enforces depth and count caps", () => {
  const normalized = normalizeTocTree(
    [
      {
        label: "  Chapter   1 \n Overview ",
        href: "ch1.xhtml",
        sectionIndex: 0,
        subitems: [
          { label: "", href: null, subitems: [] },
          { label: "   ", href: "ch1.xhtml#sec1", sectionIndex: 0 },
          { label: "Section 1.2", pageIndex: 999, sectionIndex: 1 },
        ],
      },
      {
        title: "A".repeat(400),
        pageIndex: 4,
        children: [
          {
            title: "Deep",
            pageIndex: 5,
            children: [{ title: "Too Deep", pageIndex: 6 }],
          },
        ],
      },
    ],
    { maxDepth: 2, maxLabelChars: 20, maxPageCount: 20 }
  );

  assert.equal(normalized.length, 2);
  assert.equal(normalized[0].title, "Chapter 1 Overview");
  assert.equal(normalized[0].children.length, 2);
  assert.equal(normalized[0].children[0].title, "Untitled");
  assert.equal(normalized[0].children[0].href, "ch1.xhtml#sec1");
  // Out-of-range pageIndex is stripped while sectionIndex remains valid.
  assert.equal(normalized[0].children[1].pageIndex, undefined);
  assert.equal(normalized[0].children[1].sectionIndex, 1);

  assert.equal(normalized[1].title, `${"A".repeat(19)}…`);
  assert.equal(normalized[1].children.length, 1);
  // Depth >= maxDepth (2) is truncated.
  assert.equal(normalized[1].children[0].children.length, 0);

  // Item count cap across many entries.
  const many = Array.from({ length: 100 }, (_, i) => ({
    title: `Item ${i + 1}`,
    pageIndex: i,
  }));
  const capped = normalizeTocTree(many, { maxItems: 15 });
  assert.equal(capped.length, 15);
  assert.ok(MAX_TOC_DEPTH >= 10 && MAX_TOC_ITEMS >= 1000);
});

test("findActiveTocItemId matches spread pages and reflowable sections accurately", () => {
  const pageTree = normalizeTocTree([
    {
      title: "Part I",
      pageIndex: 2,
      children: [
        { title: "Chapter 1", pageIndex: 2 },
        { title: "Chapter 2", pageIndex: 10 },
      ],
    },
    {
      title: "Part II",
      pageIndex: 20,
      children: [{ title: "Chapter 3", pageIndex: 25 }],
    },
  ]);

  // Before the first bookmark, no chapter is active.
  assert.equal(findActiveTocItemId(pageTree, { visiblePageIndices: [0] }), null);
  assert.equal(findActiveTocItemId(pageTree, { visiblePageIndices: [2] }), pageTree[0].children[0].id);
  // Two-page spread [9, 10] picks Chapter 2 starting on page 10.
  assert.equal(
    findActiveTocItemId(pageTree, { visiblePageIndices: [9, 10] }),
    pageTree[0].children[1].id
  );
  assert.equal(
    findActiveTocItemId(pageTree, { visiblePageIndices: [22] }),
    pageTree[1].id
  );
  assert.equal(
    findActiveTocItemId(pageTree, { visiblePageIndices: [40] }),
    pageTree[1].children[0].id
  );

  const sectionTree = normalizeTocTree([
    { label: "Cover", href: "cover.xhtml", sectionIndex: 0 },
    { label: "Prologue", href: "p1.xhtml", sectionIndex: 2 },
    { label: "Chapter 1", href: "c1.xhtml", sectionIndex: 5 },
  ]);

  assert.equal(findActiveTocItemId(sectionTree, { sectionIndex: 0 }), sectionTree[0].id);
  // Between Prologue (2) and Chapter 1 (5), Prologue remains active.
  assert.equal(findActiveTocItemId(sectionTree, { sectionIndex: 4 }), sectionTree[1].id);
  assert.equal(findActiveTocItemId(sectionTree, { sectionIndex: 5 }), sectionTree[2].id);
});

test("bottom-left Home buttons exist across PDF, EPUB, and CBZ toolbars with hoverable tooltips", () => {
  const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const html = readFileSync(resolve(rootDir, "index.html"), "utf8");
  const iconsSource = readFileSync(resolve(rootDir, "src", "icons.ts"), "utf8");

  assert.match(iconsSource, /house-duotone\.svg\?raw/);
  assert.match(iconsSource, /\bhome:\s*houseDuotone\b/);

  for (const [homeBtnId, tocBtnId] of [
    ["pdf-home-btn", "pdf-toc-btn"],
    ["epub-home-btn", "epub-toc-btn"],
    ["cbz-home-btn", "cbz-toc-btn"],
  ]) {
    const homePos = html.indexOf(`id="${homeBtnId}"`);
    const tocPos = html.indexOf(`id="${tocBtnId}"`);
    assert.ok(homePos !== -1, `expected #${homeBtnId} in index.html`);
    assert.ok(tocPos !== -1 && homePos < tocPos, `expected #${homeBtnId} before #${tocBtnId}`);

    const blockMatch = html.match(
      new RegExp(`<button[^>]*id="${homeBtnId}"[^>]*>[\\s\\S]*?<\\/button>`)
    );
    assert.ok(blockMatch, `expected complete button markup for #${homeBtnId}`);
    const block = blockMatch[0];
    assert.match(block, /\btitle="[^"]+"/);
    assert.match(block, /\baria-disabled="true"/);
    assert.match(block, /data-icon="home"/);
    assert.equal(/\sdisabled(?:=|\s|>)/.test(block), false, `expected #${homeBtnId} not to use native disabled`);
  }
});

test("normalizeTocTree caps href and cfi lengths at MAX_TOC_TARGET_CHARS", () => {
  assert.equal(MAX_TOC_TARGET_CHARS, 2048);
  const validTarget = "a".repeat(MAX_TOC_TARGET_CHARS);
  const oversizedTarget = "b".repeat(MAX_TOC_TARGET_CHARS + 1);

  const normalized = normalizeTocTree([
    { title: "Valid href", href: validTarget },
    { title: "Valid cfi", cfi: validTarget },
    { title: "Too long href with title", href: oversizedTarget },
    { title: "", href: oversizedTarget, cfi: oversizedTarget },
  ]);

  assert.equal(normalized.length, 3);
  assert.equal(normalized[0].href, validTarget);
  assert.equal(normalized[1].cfi, validTarget);
  assert.equal(normalized[2].title, "Too long href with title");
  assert.equal(normalized[2].href, undefined);
});

test("mapBoundedEpubTocItems caps deep chains, cycles, and huge flat TOCs safely", () => {
  // 5,000-level deeply nested TOC must not stack-overflow and must stop at MAX_TOC_DEPTH (12).
  let deep = { label: "Leaf", href: "leaf.xhtml", subitems: [] };
  for (let i = 0; i < 5000; i += 1) {
    deep = { label: `Level ${i}`, href: `sec${i}.xhtml`, subitems: [deep] };
  }
  const mappedDeep = mapBoundedEpubTocItems([deep], {
    isFixedLayout: true,
    sectionCount: 6000,
    resolveHref: () => ({ index: 1 }),
  });
  let depthCount = 0;
  let cur = mappedDeep[0];
  while (cur) {
    depthCount += 1;
    cur = cur.children?.[0];
  }
  assert.equal(depthCount, MAX_TOC_DEPTH);

  // Cyclic subitems terminate cleanly.
  const cyclic = { label: "Loop", href: "loop.xhtml", subitems: [] };
  cyclic.subitems = [cyclic];
  const mappedCyclic = mapBoundedEpubTocItems([cyclic], {
    isFixedLayout: false,
    sectionCount: 10,
    resolveHref: () => ({ index: 0 }),
  });
  assert.equal(mappedCyclic.length, 1);

  // Huge flat TOC is capped at MAX_TOC_ITEMS * 2 visited entries before normalizeTocTree.
  const huge = Array.from({ length: MAX_TOC_ITEMS * 3 }, (_, idx) => ({
    label: `Entry ${idx}`,
    href: `ch${idx}.xhtml`,
  }));
  const mappedHuge = mapBoundedEpubTocItems(huge, {
    isFixedLayout: false,
    sectionCount: MAX_TOC_ITEMS * 3,
    resolveHref: () => ({ index: 0 }),
  });
  assert.equal(mappedHuge.length, MAX_TOC_ITEMS * 2);
});

test("src/main.ts registers initContextMenu before initTocSidebar and initSearchBar and Esc closes only context menu", () => {
  const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const mainTs = readFileSync(resolve(rootDir, "src", "main.ts"), "utf8");
  const ctxPos = mainTs.indexOf("initContextMenu(");
  const tocPos = mainTs.indexOf("initTocSidebar(");
  const searchPos = mainTs.indexOf("initSearchBar(");
  assert.ok(ctxPos !== -1 && tocPos !== -1 && searchPos !== -1);
  assert.ok(ctxPos < tocPos, "initContextMenu must be registered before initTocSidebar");
  assert.ok(ctxPos < searchPos, "initContextMenu must be registered before initSearchBar");

  // Behavioral test with minimal mock DOM/window matching main.ts registration order.
  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;
  const prevHTMLElement = globalThis.HTMLElement;
  const prevHTMLButtonElement = globalThis.HTMLButtonElement;
  const prevNode = globalThis.Node;

  const windowCaptureListeners = new Map();
  const windowBubbleListeners = new Map();
  const makeClassList = () => {
    const set = new Set();
    return {
      add: (...c) => c.forEach((x) => set.add(x)),
      remove: (...c) => c.forEach((x) => set.delete(x)),
      toggle: (c, force) => {
        if (force === undefined) {
          if (set.has(c)) {
            set.delete(c);
            return false;
          }
          set.add(c);
          return true;
        }
        if (force) set.add(c);
        else set.delete(c);
        return force;
      },
      contains: (c) => set.has(c),
    };
  };

  class MockElement {
    constructor(tagName = "DIV") {
      this.tagName = tagName;
      this.nodeType = 1;
      this.className = "";
      this.classList = makeClassList();
      this.style = {};
      this.attrs = new Map();
      this.children = [];
      this.hidden = false;
      this.inert = false;
      this.disabled = false;
      this.isConnected = true;
      this.listeners = new Map();
    }
    setAttribute(k, v) {
      this.attrs.set(k, String(v));
    }
    removeAttribute(k) {
      this.attrs.delete(k);
    }
    getAttribute(k) {
      return this.attrs.get(k) ?? null;
    }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    }
    removeEventListener(type, fn) {
      const list = this.listeners.get(type);
      if (list) this.listeners.set(type, list.filter((x) => x !== fn));
    }
    append(...nodes) {
      this.children.push(...nodes);
    }
    replaceChildren(...nodes) {
      this.children = [...nodes];
    }
    contains(node) {
      return node === this || this.children.includes(node);
    }
    focus() {}
    blur() {}
    select() {}
    getBoundingClientRect() {
      return { left: 0, top: 0, right: 160, bottom: 120, width: 160, height: 120 };
    }
  }
  class MockButton extends MockElement {
    constructor() {
      super("BUTTON");
    }
  }

  const menuEl = new MockElement("DIV");
  const submenuEl = new MockElement("DIV");
  const searchInputEl = new MockElement("INPUT");
  const bodyEl = new MockElement("BODY");
  const elementsById = new Map([
    ["context-menu", menuEl],
    ["context-submenu", submenuEl],
    ["search-input", searchInputEl],
  ]);

  const mockWindow = {
    innerWidth: 1280,
    innerHeight: 800,
    setTimeout,
    clearTimeout,
    addEventListener(type, fn, opts) {
      const capture = typeof opts === "object" ? Boolean(opts?.capture) : Boolean(opts);
      const map = capture ? windowCaptureListeners : windowBubbleListeners;
      if (!map.has(type)) map.set(type, []);
      map.get(type).push(fn);
    },
    removeEventListener() {},
  };

  const mockDocument = {
    hidden: false,
    body: bodyEl,
    activeElement: null,
    getElementById: (id) => elementsById.get(id) ?? null,
    createElement: (tag) => (tag.toLowerCase() === "button" ? new MockButton() : new MockElement(tag.toUpperCase())),
    addEventListener() {},
    removeEventListener() {},
  };

  const dispatchWindowKeydown = (key, extra = {}) => {
    let stoppedImmediate = false;
    let prevented = false;
    const event = {
      key,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      shiftKey: false,
      defaultPrevented: false,
      target: bodyEl,
      preventDefault() {
        prevented = true;
        this.defaultPrevented = true;
      },
      stopPropagation() {},
      stopImmediatePropagation() {
        stoppedImmediate = true;
      },
      ...extra,
    };
    for (const fn of windowCaptureListeners.get("keydown") ?? []) {
      fn(event);
      if (stoppedImmediate) break;
    }
    return { prevented, stoppedImmediate };
  };

  try {
    globalThis.HTMLElement = MockElement;
    globalThis.HTMLButtonElement = MockButton;
    globalThis.Node = MockElement;
    globalThis.window = mockWindow;
    globalThis.document = mockDocument;

    initContextMenu({ openFile: () => {}, openSettings: () => {} });
    initTocSidebar();
    initSearchBar();

    setActiveToc({
      items: [{ id: "toc-0", title: "Chapter 1", pageIndex: 0, children: [] }],
      onSelect: () => {},
    });
    setActiveSearchProvider({
      runSearch: async () => ({ totalMatches: 0 }),
      goToMatch: () => {},
      clearHighlights: () => {},
    });

    const openContextMenu = () => {
      const contextMenuListeners = windowBubbleListeners.get("contextmenu") ?? [];
      assert.equal(contextMenuListeners.length, 1);
      contextMenuListeners[0]({
        defaultPrevented: false,
        clientX: 100,
        clientY: 100,
        target: bodyEl,
        preventDefault() {
          this.defaultPrevented = true;
        },
        stopPropagation() {},
      });
      assert.equal(isContextMenuOpen(), true);
    };

    // Phase A: Context menu open over TOC sidebar
    openTocSidebar();
    assert.equal(isTocOpen(), true);
    openContextMenu();

    // T must not toggle TOC while context menu is open.
    dispatchWindowKeydown("t");
    assert.equal(isTocOpen(), true);
    assert.equal(isContextMenuOpen(), true);

    // First Esc closes ONLY context menu, leaving TOC open.
    const escOverToc = dispatchWindowKeydown("Escape");
    assert.equal(escOverToc.prevented, true);
    assert.equal(escOverToc.stoppedImmediate, true);
    assert.equal(isContextMenuOpen(), false);
    assert.equal(isTocOpen(), true);

    // Next Esc closes TOC.
    dispatchWindowKeydown("Escape");
    assert.equal(isTocOpen(), false);

    // Phase B: Context menu open over Search bar
    openSearchBar();
    assert.equal(isSearchOpen(), true);
    openContextMenu();

    let searchFocused = false;
    searchInputEl.focus = () => {
      searchFocused = true;
    };
    dispatchWindowKeydown("f", { ctrlKey: true });
    assert.equal(searchFocused, false);
    dispatchWindowKeydown("F3");
    assert.equal(isSearchOpen(), true);

    // First Esc closes ONLY context menu, leaving Search open.
    const escOverSearch = dispatchWindowKeydown("Escape");
    assert.equal(escOverSearch.prevented, true);
    assert.equal(escOverSearch.stoppedImmediate, true);
    assert.equal(isContextMenuOpen(), false);
    assert.equal(isSearchOpen(), true);

    // Next Esc closes Search.
    dispatchWindowKeydown("Escape");
    assert.equal(isSearchOpen(), false);

    // Phase C: Already-defaultPrevented Escape must not toggle TOC.
    openTocSidebar();
    assert.equal(isTocOpen(), true);
    const alreadyHandled = dispatchWindowKeydown("Escape", { defaultPrevented: true });
    assert.equal(alreadyHandled.prevented, false);
    assert.equal(isTocOpen(), true);
    dispatchWindowKeydown("Escape");
    assert.equal(isTocOpen(), false);

    // Cross-realm editable target and Overview-open state block hotkeys.
    assert.equal(isEditableTarget({ nodeType: 1, tagName: "INPUT" }), true);
    bodyEl.classList.add("is-thumb-overview-open");
    assert.equal(isEditableTarget(bodyEl), true);
    bodyEl.classList.remove("is-thumb-overview-open");
  } finally {
    clearActiveToc();
    clearActiveSearch();
    globalThis.window = prevWindow;
    globalThis.document = prevDocument;
    globalThis.HTMLElement = prevHTMLElement;
    globalThis.HTMLButtonElement = prevHTMLButtonElement;
    globalThis.Node = prevNode;
  }
});

test("EPUB forwarded shortcuts, modal hotkey guards, and cross-realm editable detection", () => {
  // Parent window (isIframeEvent = false) must NOT re-handle N/O/T/Escape/Ctrl+F/Ctrl+,
  for (const [key, mods] of [
    ["Escape", {}],
    ["n", {}],
    ["N", {}],
    ["o", {}],
    ["O", {}],
    ["t", {}],
    ["T", {}],
    ["f", { ctrlOrMeta: true }],
    [",", { ctrlOrMeta: true }],
  ]) {
    assert.equal(shouldHandleEpubForwardedShortcut(false, key, mods), false);
    assert.equal(shouldHandleEpubForwardedShortcut(true, key, mods), true);
  }
  assert.equal(shouldHandleEpubForwardedShortcut(true, "N", { shiftKey: true }), false);
  assert.equal(shouldHandleEpubForwardedShortcut(true, "t", { altKey: true }), false);

  // Any open modal/overview/menu or editable focus blocks reader hotkeys.
  assert.equal(
    shouldIgnoreReaderHotkey({
      isSettingsOpen: false,
      isOverviewOpen: false,
      isContextMenuOpen: false,
      isEditable: false,
    }),
    false
  );
  for (const field of ["isSettingsOpen", "isOverviewOpen", "isContextMenuOpen", "isEditable"]) {
    assert.equal(
      shouldIgnoreReaderHotkey({
        isSettingsOpen: field === "isSettingsOpen",
        isOverviewOpen: field === "isOverviewOpen",
        isContextMenuOpen: field === "isContextMenuOpen",
        isEditable: field === "isEditable",
      }),
      true
    );
  }

  // Cross-realm iframe elements (without `instanceof HTMLElement`) resolve via nodeType === 1.
  assert.equal(isEditableTarget({ nodeType: 1, tagName: "input" }), true);
  assert.equal(isEditableTarget({ nodeType: 1, tagName: "TEXTAREA" }), true);
  assert.equal(isEditableTarget({ nodeType: 1, tagName: "DIV", isContentEditable: true }), true);
  assert.equal(isEditableTarget({ nodeType: 1, tagName: "DIV", isContentEditable: false }), false);
});
