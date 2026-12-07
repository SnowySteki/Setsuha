import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  attachContextMenuDocument,
  buildContextMenuEntries,
  clampContextMenuPosition,
  clampSubmenuPosition,
  CONTEXT_MENU_CLOSE_MS,
  CONTEXT_SUBMENU_CLOSE_MS,
  decodeImageDataUri,
  detachContextMenuDocument,
  encodeSuggestedImageNameHeader,
  hitTestPdfImageRect,
  isCursorMovingTowardSubmenu,
  isPointInTriangle,
  isTextInputElement,
  MAX_SUGGESTED_IMAGE_NAME_CHARS,
  pickTrajectoryAnchor,
  registerContextMenuExtension,
  resolveTargetElement,
  resolveTextInputContext,
  SUBMENU_SAFE_TRIANGLE_DWELL_MS,
  translateClientPointToWindow,
} from "../src/context-menu.ts";

function makeBaseReaderContext(overrides = {}) {
  return {
    kind: "reader",
    format: "pdf",
    selectedText: "",
    link: null,
    image: null,
    canJumpPage: true,
    hasToc: true,
    canSearch: true,
    supportsZoom: true,
    isFitActive: true,
    canResetZoom: false,
    supportsFontScale: false,
    canResetFontScale: false,
    spreadMode: "auto",
    canChangeSpreadMode: true,
    canToggleSeparateCover: true,
    separateCover: true,
    canToggleReadingDirection: false,
    readingDirection: "ltr",
    canToggleGutter: true,
    gutterEnabled: true,
    ...overrides,
  };
}

function getItemIds(entries) {
  return entries.map((entry) => (entry.kind === "separator" ? "---" : entry.id));
}

test("translateClientPointToWindow maps unscaled and CSS-scaled iframe coordinates cleanly", () => {
  assert.deepEqual(translateClientPointToWindow({ x: 120, y: 80 }), { x: 120, y: 80 });

  // Unscaled iframe positioned at (40, 60)
  assert.deepEqual(
    translateClientPointToWindow(
      { x: 100, y: 50 },
      { left: 40, top: 60, width: 500, height: 700 },
      { width: 500, height: 700 }
    ),
    { x: 140, y: 110 }
  );

  // CSS-scaled FXL iframe (offset 1000x1400 scaled to rect 500x700 -> 0.5x)
  assert.deepEqual(
    translateClientPointToWindow(
      { x: 200, y: 100 },
      { left: 50, top: 20, width: 500, height: 700 },
      { width: 1000, height: 1400 }
    ),
    { x: 150, y: 70 }
  );
});

test("clampContextMenuPosition flips near edges and clamps inside window bounds", () => {
  // Plenty of space: opens at cursor
  assert.deepEqual(
    clampContextMenuPosition({
      anchorX: 300,
      anchorY: 200,
      menuWidth: 220,
      menuHeight: 280,
      viewportWidth: 1100,
      viewportHeight: 750,
    }),
    { x: 300, y: 200 }
  );

  // Near bottom-right corner: flips left and up
  assert.deepEqual(
    clampContextMenuPosition({
      anchorX: 1080,
      anchorY: 730,
      menuWidth: 220,
      menuHeight: 280,
      viewportWidth: 1100,
      viewportHeight: 750,
    }),
    { x: 860, y: 450 }
  );

  // Tiny window where even flipping would hit negative coords: clamps to margin
  assert.deepEqual(
    clampContextMenuPosition({
      anchorX: 100,
      anchorY: 90,
      menuWidth: 240,
      menuHeight: 300,
      viewportWidth: 220,
      viewportHeight: 260,
      margin: 8,
      topInset: 32,
    }),
    { x: 8, y: 32 }
  );
});

test("clampSubmenuPosition opens right when space allows and flips left near right edge", () => {
  assert.deepEqual(
    clampSubmenuPosition({
      parentItemRect: { left: 200, top: 300, right: 420, bottom: 328 },
      submenuWidth: 168,
      submenuHeight: 96,
      viewportWidth: 1100,
      viewportHeight: 750,
    }),
    { x: 416, y: 296 }
  );

  // Flips cleanly to left side when right side overflows
  assert.deepEqual(
    clampSubmenuPosition({
      parentItemRect: { left: 820, top: 680, right: 1040, bottom: 708 },
      submenuWidth: 168,
      submenuHeight: 96,
      viewportWidth: 1100,
      viewportHeight: 750,
    }),
    { x: 656, y: 616 }
  );
});

test("isTextInputElement and resolveTextInputContext handle text inputs vs non-text controls", () => {
  assert.equal(isTextInputElement({ tagName: "INPUT", type: "text" }), true);
  assert.equal(isTextInputElement({ tagName: "input", type: "search" }), true);
  assert.equal(isTextInputElement({ tagName: "TEXTAREA" }), true);
  assert.equal(isTextInputElement({ tagName: "INPUT", type: "checkbox" }), false);
  assert.equal(isTextInputElement({ tagName: "BUTTON" }), false);

  const ctx = resolveTextInputContext({
    value: "hello world",
    selectionStart: 6,
    selectionEnd: 11,
    readOnly: false,
    disabled: false,
  });
  assert.equal(ctx.kind, "text-input");
  assert.equal(ctx.hasSelection, true);
  assert.equal(ctx.hasValue, true);
  assert.equal(ctx.selectedText, "world");
});

test("buildContextMenuEntries builds custom text-input menu with Voice typing and right-aligned shortcuts", () => {
  const emptyEntries = buildContextMenuEntries({
    kind: "text-input",
    inputEl: null,
    hasSelection: false,
    hasValue: false,
    readOnly: false,
    selectedText: "",
    selectionStart: 0,
    selectionEnd: 0,
  });

  assert.deepEqual(getItemIds(emptyEntries), [
    "input-cut",
    "input-copy",
    "input-paste",
    "---",
    "input-select-all",
    "---",
    "input-voice-typing",
  ]);
  const items = emptyEntries.filter((e) => e.kind === "item");
  assert.deepEqual(
    items.map((i) => [i.label, i.shortcut, i.disabled]),
    [
      ["Cut", "Ctrl+X", true],
      ["Copy", "Ctrl+C", true],
      ["Paste", "Ctrl+V", false],
      ["Select all", "Ctrl+A", true],
      ["Voice typing", "Win+H", false],
    ]
  );

  const selectedEntries = buildContextMenuEntries({
    kind: "text-input",
    inputEl: null,
    hasSelection: true,
    hasValue: true,
    readOnly: false,
    selectedText: "hello",
    selectionStart: 0,
    selectionEnd: 5,
  }).filter((e) => e.kind === "item");
  assert.equal(selectedEntries[0].disabled, false);
  assert.equal(selectedEntries[1].disabled, false);
  assert.equal(selectedEntries[3].disabled, false);
});

test("buildContextMenuEntries builds context-aware items across PDF, EPUB, CBZ, App, and extensions", () => {
  // 1. PDF with selection, external link, and image
  const pdfEntries = buildContextMenuEntries(
    makeBaseReaderContext({
      format: "pdf",
      selectedText: "Setsuha",
      link: { href: "https://example.com", isExternal: true, onOpen: () => {} },
      image: { kind: "pdf", docId: 1, pageIndex: 0, objectIndex: 3 },
      spreadMode: "double",
    })
  );
  assert.deepEqual(getItemIds(pdfEntries), [
    "reader-copy-text",
    "reader-open-link",
    "reader-copy-link",
    "reader-copy-image",
    "reader-save-image",
    "---",
    "reader-toc",
    "reader-thumbnails",
    "reader-overview",
    "reader-jump-page",
    "reader-search",
    "---",
    "reader-fit",
    "reader-reset-zoom",
    "reader-page-view",
    "reader-separate-cover",
    "reader-gutter",
    "---",
    "reader-reload",
    "---",
    "app-settings",
  ]);
  const pageView = pdfEntries.find((e) => e.kind === "item" && e.id === "reader-page-view");
  assert.ok(pageView && pageView.kind === "item" && pageView.children);
  const navThumb = pdfEntries.find((e) => e.kind === "item" && e.id === "reader-thumbnails");
  assert.equal(navThumb?.kind === "item" ? navThumb.shortcut : null, "N");
  assert.deepEqual(
    pageView.children.map((c) => (c.kind === "item" ? [c.label, c.checked] : null)),
    [
      ["Auto", false],
      ["Single page", false],
      ["Double page", true],
    ]
  );

  // 2. Reflowable EPUB: shows Reset text size, omits Fit/Cover/RTL
  const reflowEntries = buildContextMenuEntries(
    makeBaseReaderContext({
      format: "epub-reflow",
      supportsZoom: false,
      supportsFontScale: true,
      canResetFontScale: true,
      canToggleSeparateCover: false,
    })
  );
  assert.deepEqual(getItemIds(reflowEntries), [
    "reader-toc",
    "reader-thumbnails",
    "reader-overview",
    "reader-jump-page",
    "reader-search",
    "---",
    "reader-reset-font-scale",
    "reader-page-view",
    "reader-gutter",
    "---",
    "reader-reload",
    "---",
    "app-settings",
  ]);

  // 3. CBZ: includes Right-to-left reading and image actions, omits TOC and Search
  const cbzEntries = buildContextMenuEntries(
    makeBaseReaderContext({
      format: "cbz",
      image: { kind: "url", url: "blob:cbz-1", suggestedName: "001.jpg" },
      hasToc: false,
      canSearch: false,
      canToggleReadingDirection: true,
      readingDirection: "rtl",
    })
  );
  assert.deepEqual(getItemIds(cbzEntries), [
    "reader-copy-image",
    "reader-save-image",
    "---",
    "reader-thumbnails",
    "reader-overview",
    "reader-jump-page",
    "---",
    "reader-fit",
    "reader-reset-zoom",
    "reader-page-view",
    "reader-separate-cover",
    "reader-rtl-direction",
    "reader-gutter",
    "---",
    "reader-reload",
    "---",
    "app-settings",
  ]);

  // 4. App / Welcome context
  assert.deepEqual(getItemIds(buildContextMenuEntries({ kind: "app" })), [
    "app-open-file",
    "---",
    "app-settings",
  ]);

  // 5. Extensible future v1.2 actions plug into the shared list cleanly
  const unregisterDetails = registerContextMenuExtension({
    id: "v12-file-details",
    group: "extensions",
    label: "File details",
    shortcut: "Ctrl+I",
    when: (ctx) => ctx.kind === "reader",
  });
  try {
    const withExt = buildContextMenuEntries(
      makeBaseReaderContext({ hasToc: false, canSearch: false })
    );
    assert.ok(getItemIds(withExt).includes("v12-file-details"));
    // Never emits leading, trailing, or duplicate separators
    const ids = getItemIds(withExt);
    assert.notEqual(ids[0], "---");
    assert.notEqual(ids[ids.length - 1], "---");
    for (let i = 1; i < ids.length; i += 1) {
      assert.ok(!(ids[i] === "---" && ids[i - 1] === "---"));
    }
  } finally {
    unregisterDetails();
  }
});

test("hitTestPdfImageRect picks smallest / topmost overlapping PDF image box", () => {
  const images = [
    { objectIndex: 1, x: 0.1, y: 0.1, width: 0.8, height: 0.8 }, // big background
    { objectIndex: 4, x: 0.25, y: 0.25, width: 0.2, height: 0.2 }, // smaller foreground
    { objectIndex: 7, x: 0.25, y: 0.25, width: 0.2, height: 0.2 }, // equal size, higher objectIndex
  ];

  assert.equal(hitTestPdfImageRect(images, 0.3, 0.3)?.objectIndex, 7);
  assert.equal(hitTestPdfImageRect(images, 0.15, 0.15)?.objectIndex, 1);
  assert.equal(hitTestPdfImageRect(images, 0.05, 0.05), null);
});

test("context-menu styles in src/styles.css obey even-pixel rule", () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const css = readFileSync(resolve(here, "../src/styles.css"), "utf8");
  const start = css.indexOf(".context-menu {");
  assert.ok(start > 0, "expected .context-menu styles in src/styles.css");
  const snippet = css.slice(start);
  const pxMatches = [...snippet.matchAll(/(\d+)px/g)];
  assert.ok(pxMatches.length > 0);
  for (const match of pxMatches) {
    const val = Number.parseInt(match[1], 10);
    if (val === 1) continue; // 1px hairline border/divider allowed
    assert.equal(val % 2, 0, `expected even px value in .context-menu CSS, got ${match[0]}`);
  }
});

test("resolveTargetElement handles cross-realm elements, text nodes, and non-elements", () => {
  const crossRealmElement = { nodeType: 1, tagName: "A" };
  const parentElement = { nodeType: 1, tagName: "P" };
  const crossRealmTextNode = { nodeType: 3, parentElement };
  const orphanTextNode = { nodeType: 3, parentElement: null };
  const docNode = { nodeType: 9 };

  assert.equal(resolveTargetElement(crossRealmElement), crossRealmElement);
  assert.equal(resolveTargetElement(crossRealmTextNode), parentElement);
  assert.equal(resolveTargetElement(orphanTextNode), null);
  assert.equal(resolveTargetElement(docNode), null);
  assert.equal(resolveTargetElement({}), null);
  assert.equal(resolveTargetElement(null), null);
});

test("attachContextMenuDocument wires iframe input events without a view blur listener and detaches cleanly", () => {
  const docListeners = new Map();
  const viewListeners = new Map();

  const fakeDoc = {
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, new Set());
      docListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      docListeners.get(type)?.delete(fn);
    },
    defaultView: {
      addEventListener(type, fn) {
        if (!viewListeners.has(type)) viewListeners.set(type, new Set());
        viewListeners.get(type).add(fn);
      },
      removeEventListener(type, fn) {
        viewListeners.get(type)?.delete(fn);
      },
    },
  };

  attachContextMenuDocument(fakeDoc);

  assert.equal(docListeners.get("contextmenu")?.size, 1);
  assert.equal(docListeners.get("pointerdown")?.size, 1);
  assert.equal(docListeners.get("wheel")?.size, 1);
  assert.equal(docListeners.get("keydown")?.size, 1);
  // Iframe window blur must NOT be attached (focusing parent #context-menu blurs the iframe).
  assert.equal(viewListeners.get("blur")?.size ?? 0, 0);

  // Calling attach twice for the same document does not duplicate listeners.
  attachContextMenuDocument(fakeDoc);
  assert.equal(docListeners.get("contextmenu")?.size, 1);

  detachContextMenuDocument(fakeDoc);
  assert.equal(docListeners.get("contextmenu")?.size, 0);
  assert.equal(docListeners.get("pointerdown")?.size, 0);
  assert.equal(docListeners.get("wheel")?.size, 0);
  assert.equal(docListeners.get("keydown")?.size, 0);
});

test("context-menu keyboard focus ring is scoped to .is-keyboard-nav, check-circle icon is used, and Page view uses icon buttons", () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const css = readFileSync(resolve(here, "../src/styles.css"), "utf8");
  const iconsTs = readFileSync(resolve(here, "../src/icons.ts"), "utf8");
  const html = readFileSync(resolve(here, "../index.html"), "utf8");

  assert.match(css, /\.context-menu\.is-keyboard-nav\s+\.context-menu-item:focus-visible/);
  assert.doesNotMatch(css, /(?:^|\n)\.context-menu-item:focus-visible\b/);
  assert.match(iconsTs, /check-circle-duotone\.svg\?raw/);
  assert.match(html, /data-setting-spread="double"[^>]*aria-label="Page view: Double page"/);
});

test("encodeSuggestedImageNameHeader handles Japanese, emoji, control chars, and surrogate-safe length caps", () => {
  const jp = encodeSuggestedImageNameHeader(" \x00表紙_01📖\r\n.png ", "fallback.png");
  assert.equal(decodeURIComponent(jp), "表紙_01📖.png");
  assert.equal(/^[\x20-\x7e]+$/.test(jp), true, "header value must be pure printable ASCII");

  // Fallback when empty or control-only
  assert.equal(encodeSuggestedImageNameHeader(" \x07\n ", "page-1-image.png"), "page-1-image.png");

  // Emoji surrogate pairs must never be split at MAX_SUGGESTED_IMAGE_NAME_CHARS
  const longEmoji = "📖".repeat(MAX_SUGGESTED_IMAGE_NAME_CHARS + 20);
  const encodedLong = encodeSuggestedImageNameHeader(longEmoji);
  const decodedLong = decodeURIComponent(encodedLong);
  assert.equal(Array.from(decodedLong).length, MAX_SUGGESTED_IMAGE_NAME_CHARS);
  assert.equal(decodedLong, "📖".repeat(MAX_SUGGESTED_IMAGE_NAME_CHARS));
});

test("decodeImageDataUri decodes base64 PNG and percent-encoded SVG while rejecting non-images", () => {
  const pngBytes = decodeImageDataUri("data:image/png;base64,iVBORw0KGgo=");
  assert.ok(pngBytes instanceof Uint8Array);
  assert.deepEqual(Array.from(pngBytes.slice(0, 4)), [0x89, 0x50, 0x4e, 0x47]);

  const svgBytes = decodeImageDataUri("data:image/svg+xml;charset=utf-8,%3Csvg%3E%3C/svg%3E");
  assert.ok(svgBytes instanceof Uint8Array);
  assert.equal(new TextDecoder().decode(svgBytes), "<svg></svg>");

  assert.equal(decodeImageDataUri("data:text/html,<script>alert(1)</script>"), null);
  assert.equal(decodeImageDataUri("data:image/png;base64,not_valid_b64!!!"), null);
  assert.equal(decodeImageDataUri("blob:https://localhost/123"), null);
});

test("reader context menu exposes Continuous scroll toggle only when supported (PDF)", () => {
  const pdfPaged = buildContextMenuEntries(
    makeBaseReaderContext({
      format: "pdf",
      canToggleContinuousScroll: true,
      continuousScroll: false,
    })
  );
  const pagedEntry = pdfPaged.find((e) => e.id === "reader-continuous-scroll");
  assert.ok(pagedEntry);
  assert.equal(pagedEntry.shortcut, "C");
  assert.equal(pagedEntry.role, "menuitemcheckbox");
  assert.equal(pagedEntry.checked, false);

  const pdfContinuous = buildContextMenuEntries(
    makeBaseReaderContext({
      format: "pdf",
      canToggleContinuousScroll: true,
      continuousScroll: true,
    })
  );
  const contEntry = pdfContinuous.find((e) => e.id === "reader-continuous-scroll");
  assert.ok(contEntry);
  assert.equal(contEntry.checked, true);

  const epubEntries = buildContextMenuEntries(
    makeBaseReaderContext({
      format: "epub",
      canToggleContinuousScroll: false,
    })
  );
  assert.equal(
    epubEntries.some((e) => e.id === "reader-continuous-scroll"),
    false
  );
});

test("isPointInTriangle evaluates inside, edges, outside, degenerate, and non-finite inputs", () => {
  const a = { x: 0, y: 0 };
  const b = { x: 100, y: -50 };
  const c = { x: 100, y: 50 };

  assert.equal(isPointInTriangle({ x: 50, y: 0 }, a, b, c), true);
  assert.equal(isPointInTriangle({ x: 50, y: -25 }, a, b, c), true);
  assert.equal(isPointInTriangle({ x: 50, y: 30 }, a, b, c), false);
  assert.equal(isPointInTriangle({ x: -1, y: 0 }, a, b, c), false);

  // Degenerate collinear triangle and non-finite coordinates fail closed
  assert.equal(
    isPointInTriangle({ x: 10, y: 0 }, { x: 0, y: 0 }, { x: 20, y: 0 }, { x: 40, y: 0 }),
    false
  );
  assert.equal(isPointInTriangle({ x: Number.NaN, y: 0 }, a, b, c), false);
});

test("pickTrajectoryAnchor selects the oldest sample within the trajectory window", () => {
  const trail = [
    { x: 100, y: 200, t: 100 },
    { x: 140, y: 205, t: 220 },
    { x: 170, y: 220, t: 260 },
  ];
  assert.deepEqual(pickTrajectoryAnchor(trail, 300, 120), { x: 140, y: 205 });
  assert.deepEqual(pickTrajectoryAnchor(trail, 500, 120), { x: 170, y: 220 });
  assert.equal(pickTrajectoryAnchor([], 300, 120), null);
});

test("isCursorMovingTowardSubmenu protects diagonal trajectories on right and flipped-left submenus", () => {
  assert.equal(CONTEXT_MENU_CLOSE_MS, 80);
  assert.equal(CONTEXT_SUBMENU_CLOSE_MS, 70);
  assert.equal(SUBMENU_SAFE_TRIANGLE_DWELL_MS, 240);

  // Right-opening submenu
  const rightSubRect = { left: 320, top: 200, right: 488, bottom: 320 };
  const rightAnchor = { x: 220, y: 214 };

  // Gliding diagonally down-right toward the bottom item of the submenu stays protected
  assert.equal(
    isCursorMovingTowardSubmenu({
      anchor: rightAnchor,
      current: { x: 270, y: 255 },
      submenuRect: rightSubRect,
      submenuSide: "right",
    }),
    true
  );

  // Steep near-chevron glide diagonally toward the bottom edge also stays protected
  assert.equal(
    isCursorMovingTowardSubmenu({
      anchor: { x: 300, y: 214 },
      current: { x: 312, y: 280 },
      submenuRect: rightSubRect,
      submenuSide: "right",
    }),
    true
  );

  // Moving straight down to a sibling row does not stay in the triangle
  assert.equal(
    isCursorMovingTowardSubmenu({
      anchor: rightAnchor,
      current: { x: 220, y: 260 },
      submenuRect: rightSubRect,
      submenuSide: "right",
    }),
    false
  );

  // Pulling away left from the submenu cancels immediately
  assert.equal(
    isCursorMovingTowardSubmenu({
      anchor: rightAnchor,
      current: { x: 205, y: 220 },
      submenuRect: rightSubRect,
      submenuSide: "right",
    }),
    false
  );

  // Cursor reaching submenu horizontal span within padded vertical bounds stays protected
  assert.equal(
    isCursorMovingTowardSubmenu({
      anchor: rightAnchor,
      current: { x: 320, y: 326 },
      submenuRect: rightSubRect,
      submenuSide: "right",
    }),
    true
  );

  // Flipped left-opening submenu (near right edge of window)
  const leftSubRect = { left: 600, top: 200, right: 768, bottom: 320 };
  const leftAnchor = { x: 860, y: 214 };

  assert.equal(
    isCursorMovingTowardSubmenu({
      anchor: leftAnchor,
      current: { x: 810, y: 260 },
      submenuRect: leftSubRect,
      submenuSide: "left",
    }),
    true
  );

  // Straight vertical drop on left-flipped submenu exits the triangle
  assert.equal(
    isCursorMovingTowardSubmenu({
      anchor: leftAnchor,
      current: { x: 860, y: 260 },
      submenuRect: leftSubRect,
      submenuSide: "left",
    }),
    false
  );

  // Pulling away right on left-flipped submenu cancels immediately
  assert.equal(
    isCursorMovingTowardSubmenu({
      anchor: leftAnchor,
      current: { x: 875, y: 220 },
      submenuRect: leftSubRect,
      submenuSide: "left",
    }),
    false
  );
});
