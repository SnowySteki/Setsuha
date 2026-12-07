import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  DEFAULT_PAGE_TURN_ANIMATION,
  DEFAULT_PDF_SCROLL_MODE,
  DEFAULT_THUMBNAIL_NAVIGATOR_OPEN,
  SETTINGS_SCHEMA_VERSION,
  createDefaultAppSettings,
  createSettingsManager,
  isPageTurnAnimation,
  isPdfScrollMode,
  normalizeEpubFontFamily,
  normalizeEpubFontScale,
  normalizeEpubLetterSpacing,
  normalizeEpubLineHeight,
  normalizeEpubWordSpacing,
  resolveEffectiveEpubTheme,
  resolveEffectiveTheme,
  resolveEpubFontFamilyCss,
  validateAppSettings,
} from "../src/settings.ts";

function createMemoryBackend(initialRaw = null) {
  let stored = initialRaw;
  let writeCount = 0;

  return {
    getWriteCount: () => writeCount,
    getStored: () => stored,
    setStored: (next) => {
      stored = next;
    },
    backend: {
      async read() {
        if (!stored) {
          return { status: "missing" };
        }
        return stored;
      },
      async write(_store, schemaVersion, data) {
        writeCount += 1;
        stored = {
          status: "loaded",
          schemaVersion,
          data: structuredClone(data),
        };
      },
    },
  };
}

test("settings defaults, round-trip persistence, and window preservation work", async () => {
  const mem = createMemoryBackend();
  const manager = createSettingsManager({ backend: mem.backend });

  // Missing settings file returns clean defaults.
  const initial = await manager.loadWithStatus();
  assert.equal(initial.status, "missing");
  assert.deepEqual(initial.data, {
    theme: "system",
    epubTheme: "app",
    epubFontScale: 1.0,
    epubFontFamily: "default",
    epubLineHeight: 1.6,
    epubLetterSpacing: 0,
    epubWordSpacing: 0,
    epubMarginPreset: "normal",
    blurEffect: "mica",
    spreadMode: "auto",
    pdfScrollMode: "paged",
    pageTurnAnimation: "none",
    showPdfPerfReadout: false,
    thumbnailNavigatorOpen: true,
  });

  // Seed Rust-saved window bounds on disk, then update user settings.
  mem.setStored({
    status: "loaded",
    schemaVersion: SETTINGS_SCHEMA_VERSION,
    data: {
      window: { width: 1360, height: 860, maximized: false },
    },
  });

  assert.equal(
    await manager.update({
      theme: "dark",
      epubTheme: "light",
      epubFontScale: 1.4,
      epubFontFamily: "custom:Georgia",
      epubLineHeight: 1.8,
      epubLetterSpacing: 0.04,
      epubWordSpacing: 0.12,
      epubMarginPreset: "wide",
      blurEffect: "acrylic",
      spreadMode: "double",
      pdfScrollMode: "continuous",
      pageTurnAnimation: "curl",
      showPdfPerfReadout: true,
      thumbnailNavigatorOpen: false,
    }),
    true
  );

  const reloaded = await manager.loadWithStatus();
  assert.equal(reloaded.status, "loaded");
  assert.deepEqual(reloaded.data, {
    theme: "dark",
    epubTheme: "light",
    epubFontScale: 1.4,
    epubFontFamily: "custom:Georgia",
    epubLineHeight: 1.8,
    epubLetterSpacing: 0.04,
    epubWordSpacing: 0.12,
    epubMarginPreset: "wide",
    blurEffect: "acrylic",
    spreadMode: "double",
    pdfScrollMode: "continuous",
    pageTurnAnimation: "curl",
    showPdfPerfReadout: true,
    thumbnailNavigatorOpen: false,
    window: { width: 1360, height: 860, maximized: false },
  });
});

test("legacy Step 7/v1 settings migrate cleanly and partially invalid fields fall back safely per field", async () => {
  // Legacy v1 stored `twoPageMode` + `window`; newer fields migrate/inherit defaults cleanly.
  assert.deepEqual(
    validateAppSettings({
      twoPageMode: true,
      window: { width: 1200, height: 800, maximized: true },
    }),
    {
      theme: "system",
      epubTheme: "app",
      epubFontScale: 1.0,
      epubFontFamily: "default",
      epubLineHeight: 1.6,
      epubLetterSpacing: 0,
      epubWordSpacing: 0,
      epubMarginPreset: "normal",
      blurEffect: "mica",
      spreadMode: "double",
      pdfScrollMode: "paged",
      pageTurnAnimation: "none",
      showPdfPerfReadout: false,
      thumbnailNavigatorOpen: true,
      window: { width: 1200, height: 800, maximized: true },
    }
  );
  assert.equal(validateAppSettings({ twoPageMode: false })?.spreadMode, "single");

  // Explicit `spreadMode` takes precedence over legacy `twoPageMode`.
  assert.equal(
    validateAppSettings({ spreadMode: "auto", twoPageMode: true })?.spreadMode,
    "auto"
  );

  // Invalid individual fields fall back cleanly without discarding valid sibling fields.
  assert.deepEqual(
    validateAppSettings({
      theme: "sepia",
      epubTheme: "sepia",
      epubFontScale: 9.5,
      epubFontFamily: 'custom:Bad";url(https://evil.test)',
      epubLineHeight: 4.5,
      epubLetterSpacing: -1,
      epubWordSpacing: 2.0,
      epubMarginPreset: "huge",
      blurEffect: "blur", // removed Windows 10 effect
      spreadMode: "quad",
      twoPageMode: "yes",
      pageTurnAnimation: "flip",
      showPdfPerfReadout: "off",
      thumbnailNavigatorOpen: "yes",
      window: { width: -10, height: 800 },
    }),
    {
      theme: "system",
      epubTheme: "app",
      epubFontScale: 2.2,
      epubFontFamily: "default",
      epubLineHeight: 2.2,
      epubLetterSpacing: 0,
      epubWordSpacing: 0.4,
      epubMarginPreset: "normal",
      blurEffect: "mica",
      spreadMode: "auto",
      pdfScrollMode: "paged",
      pageTurnAnimation: "none",
      showPdfPerfReadout: false,
      thumbnailNavigatorOpen: true,
    }
  );

  assert.deepEqual(
    validateAppSettings({
      theme: "light",
      epubTheme: "dark",
      epubFontScale: Number.NaN,
      epubFontFamily: "serif",
      epubLineHeight: Number.NaN,
      epubLetterSpacing: 0.05,
      epubWordSpacing: 0.09,
      epubMarginPreset: "compact",
      blurEffect: "tabbed",
      spreadMode: "single",
      pageTurnAnimation: "slide",
      showPdfPerfReadout: true,
      thumbnailNavigatorOpen: true,
    }),
    {
      theme: "light",
      epubTheme: "dark",
      epubFontScale: 1.0,
      epubFontFamily: "serif",
      epubLineHeight: 1.6,
      epubLetterSpacing: 0.06,
      epubWordSpacing: 0.08,
      epubMarginPreset: "compact",
      blurEffect: "tabbed",
      spreadMode: "single",
      pdfScrollMode: "paged",
      pageTurnAnimation: "slide",
      showPdfPerfReadout: true,
      thumbnailNavigatorOpen: true,
    }
  );

  assert.equal(normalizeEpubFontScale(0.2), 0.7);
  assert.equal(normalizeEpubFontScale(1.34), 1.3);
  assert.equal(normalizeEpubFontScale("1.5"), 1.0);
});

test("broken JSON, wrong root types, and schema version mismatch fall back to defaults", async () => {
  const mem = createMemoryBackend({ status: "corrupted" });
  const manager = createSettingsManager({ backend: mem.backend });

  const corrupted = await manager.loadWithStatus();
  assert.equal(corrupted.status, "corrupted");
  assert.deepEqual(corrupted.data, createDefaultAppSettings());

  for (const badRoot of [null, "settings", 42, ["dark"], undefined]) {
    assert.equal(validateAppSettings(badRoot), null);
  }

  // Non-object JSON envelope payload is rejected as corrupted and falls back to defaults.
  mem.setStored({
    status: "loaded",
    schemaVersion: SETTINGS_SCHEMA_VERSION,
    data: ["invalid-root"],
  });
  const badPayload = await manager.loadWithStatus();
  assert.equal(badPayload.status, "corrupted");
  assert.deepEqual(badPayload.data, createDefaultAppSettings());

  // Unsupported future schema version falls back safely without crashing.
  mem.setStored({
    status: "loaded",
    schemaVersion: 99,
    data: { theme: "dark" },
  });
  const futureVersion = await manager.loadWithStatus();
  assert.equal(futureVersion.status, "version_mismatch");
  assert.deepEqual(futureVersion.data, createDefaultAppSettings());
});

test("resolveEffectiveTheme and resolveEffectiveEpubTheme handle all combinations", () => {
  assert.equal(resolveEffectiveTheme("light", false), "light");
  assert.equal(resolveEffectiveTheme("light", true), "light");
  assert.equal(resolveEffectiveTheme("dark", false), "dark");
  assert.equal(resolveEffectiveTheme("dark", true), "dark");
  assert.equal(resolveEffectiveTheme("system", false), "light");
  assert.equal(resolveEffectiveTheme("system", true), "dark");

  assert.equal(resolveEffectiveEpubTheme("light", "light"), "light");
  assert.equal(resolveEffectiveEpubTheme("light", "dark"), "light");
  assert.equal(resolveEffectiveEpubTheme("dark", "light"), "dark");
  assert.equal(resolveEffectiveEpubTheme("dark", "dark"), "dark");
  assert.equal(resolveEffectiveEpubTheme("app", "light"), "light");
  assert.equal(resolveEffectiveEpubTheme("app", "dark"), "dark");
});

test("overlapping settings manager update() calls serialize without clobbering fields", async () => {
  let releaseFirstRead;
  const firstReadGate = new Promise((resolve) => {
    releaseFirstRead = resolve;
  });

  let stored = {
    status: "loaded",
    schemaVersion: SETTINGS_SCHEMA_VERSION,
    data: {
      theme: "system",
      epubTheme: "app",
      epubFontScale: 1.0,
      blurEffect: "mica",
      twoPageMode: false,
      window: { width: 1280, height: 780, maximized: false },
    },
  };
  let readCount = 0;

  const manager = createSettingsManager({
    backend: {
      async read() {
        readCount += 1;
        if (readCount === 1) {
          await firstReadGate;
        }
        return stored;
      },
      async write(_store, schemaVersion, data) {
        stored = {
          status: "loaded",
          schemaVersion,
          data: structuredClone(data),
        };
      },
    },
  });

  const p1 = manager.update({ theme: "dark" });
  const p2 = manager.update({ epubTheme: "light", epubFontScale: 1.6 });
  const p3 = manager.update({
    blurEffect: "none",
    spreadMode: "double",
    showPdfPerfReadout: false,
  });

  await new Promise((resolve) => setTimeout(resolve, 10));
  releaseFirstRead();

  assert.deepEqual(await Promise.all([p1, p2, p3]), [true, true, true]);
  assert.deepEqual(await manager.load(), {
    theme: "dark",
    epubTheme: "light",
    epubFontScale: 1.6,
    epubFontFamily: "default",
    epubLineHeight: 1.6,
    epubLetterSpacing: 0,
    epubWordSpacing: 0,
    epubMarginPreset: "normal",
    blurEffect: "none",
    spreadMode: "double",
    pdfScrollMode: "paged",
    pageTurnAnimation: "none",
    showPdfPerfReadout: false,
    thumbnailNavigatorOpen: true,
    window: { width: 1280, height: 780, maximized: false },
  });
});

test("EPUB typography normalizers sanitize fonts, clamp spacing, and emit zero remote URLs", () => {
  assert.equal(normalizeEpubFontFamily("serif"), "serif");
  assert.equal(normalizeEpubFontFamily("sans"), "sans");
  assert.equal(normalizeEpubFontFamily("mono"), "mono");
  assert.equal(normalizeEpubFontFamily("custom:  Segoe UI  "), "custom:Segoe UI");
  assert.equal(normalizeEpubFontFamily("custom:@MS Gothic"), "default");
  assert.equal(normalizeEpubFontFamily('custom:Bad";font'), "default");
  assert.equal(normalizeEpubFontFamily("custom:Bad{font}"), "default");
  assert.equal(normalizeEpubFontFamily("unknown-preset"), "default");

  assert.equal(resolveEpubFontFamilyCss("default"), null);
  assert.ok(resolveEpubFontFamilyCss("serif")?.includes("Georgia"));
  assert.ok(resolveEpubFontFamilyCss("sans")?.includes("Segoe UI"));
  assert.ok(resolveEpubFontFamilyCss("mono")?.includes("monospace"));
  assert.equal(resolveEpubFontFamilyCss("custom:Palatino"), '"Palatino", serif');
  for (const choice of ["serif", "sans", "mono", "custom:Georgia"]) {
    const css = resolveEpubFontFamilyCss(choice) ?? "";
    assert.equal(/url\(|https?:/i.test(css), false, `unexpected remote URL in ${css}`);
  }

  assert.equal(normalizeEpubLineHeight(0.5), 1.2);
  assert.equal(normalizeEpubLineHeight(1.74), 1.7);
  assert.equal(normalizeEpubLineHeight(3.0), 2.2);
  assert.equal(normalizeEpubLetterSpacing(-0.1), 0);
  assert.equal(normalizeEpubLetterSpacing(0.055), 0.06);
  assert.equal(normalizeEpubLetterSpacing(0.5), 0.16);
  assert.equal(normalizeEpubWordSpacing(-0.2), 0);
  assert.equal(normalizeEpubWordSpacing(0.11), 0.12);
  assert.equal(normalizeEpubWordSpacing(0.9), 0.4);
});

test("Settings sidebar separates Book settings and App settings, unifies typography control widths, uses custom font dropdown and a toggle switch", () => {
  const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const html = readFileSync(resolve(rootDir, "index.html"), "utf8");
  const css = readFileSync(resolve(rootDir, "src/styles.css"), "utf8");

  const bookIdx = html.indexOf('id="settings-group-book"');
  const appIdx = html.indexOf('id="settings-group-app"');
  assert.ok(bookIdx > 0 && appIdx > bookIdx, "expected Book group followed by App group");
  assert.match(html, /class="settings-group"[^>]*aria-labelledby="settings-group-book"/);
  assert.match(html, /id="settings-group-book"[^>]*>Book settings</);
  assert.match(html, /class="settings-group"[^>]*aria-labelledby="settings-group-app"/);
  assert.match(html, /id="settings-group-app"[^>]*>App settings</);

  for (const id of ["settings-margin-dec", "settings-margin-val", "settings-margin-inc"]) {
    assert.ok(html.includes(`id="${id}"`), `expected #${id} Margins stepper element`);
  }
  assert.equal(
    html.includes("data-setting-epub-margin"),
    false,
    "expected Margins segmented buttons to be replaced by stepper"
  );

  // Custom font dropdown replaces native <select>.
  assert.equal(html.includes('id="settings-epub-font-select"'), false);
  assert.ok(html.includes('id="settings-epub-font-btn"'));
  assert.ok(html.includes('id="settings-epub-font-menu"'));
  assert.match(css, /\.settings-font-picker\s*\{[^}]*width:\s*180px;/);
  assert.match(css, /\.settings-stepper\s*\{[^}]*width:\s*180px;/);

  // Bottom-right toolbar hosts the compact 3-icon Page view control (not #settings-drawer).
  assert.equal(html.includes('id="settings-spread-heading"'), false);
  for (const id of ["pdf-spread-group", "epub-spread-group", "cbz-spread-group"]) {
    assert.ok(html.includes(`id="${id}"`), `expected #${id} toolbar Page view group`);
  }

  // Performance readout uses a role="switch" button rather than a radiogroup.
  assert.equal(html.includes("data-setting-pdf-perf"), false);
  assert.match(html, /id="settings-pdf-perf-heading"[^>]*>Performance readout</);
  assert.match(html, /id="settings-pdf-perf-switch"[^>]*role="switch"/);
});

test("settings manager update() does not overwrite disk on io_error or version_mismatch", async () => {
  const mem = createMemoryBackend({ status: "io_error" });
  const manager = createSettingsManager({ backend: mem.backend });

  assert.equal(await manager.update({ theme: "dark" }), false);
  assert.equal(mem.getWriteCount(), 0);

  const futureData = {
    status: "loaded",
    schemaVersion: SETTINGS_SCHEMA_VERSION + 1,
    data: { theme: "dark", futureSetting: 42 },
  };
  mem.setStored(futureData);
  assert.equal(await manager.update({ theme: "light" }), false);
  assert.equal(mem.getWriteCount(), 0);
  assert.deepEqual(mem.getStored(), futureData);
});

test("pdfScrollMode persists cleanly in settings.json without adding a settings-drawer toggle", async () => {
  assert.equal(DEFAULT_PDF_SCROLL_MODE, "paged");
  assert.equal(isPdfScrollMode("paged"), true);
  assert.equal(isPdfScrollMode("continuous"), true);
  assert.equal(isPdfScrollMode("infinite"), false);

  const defaults = createDefaultAppSettings();
  assert.equal(defaults.pdfScrollMode, "paged");

  const validContinuous = validateAppSettings({ pdfScrollMode: "continuous" });
  assert.equal(validContinuous.pdfScrollMode, "continuous");

  const invalidFallback = validateAppSettings({ pdfScrollMode: "vertical" });
  assert.equal(invalidFallback.pdfScrollMode, "paged");

  const mem = createMemoryBackend();
  const manager = createSettingsManager({ backend: mem.backend });
  assert.equal((await manager.load()).pdfScrollMode, "paged");
  assert.equal(await manager.update({ pdfScrollMode: "continuous" }), true);
  assert.equal(mem.getStored()?.data?.pdfScrollMode, "continuous");

  const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const html = readFileSync(resolve(rootDir, "index.html"), "utf8");
  assert.ok(html.includes('id="pdf-scroll-btn"'));
  const drawerStart = html.indexOf('id="settings-drawer"');
  const drawerEnd = html.indexOf("</aside>", drawerStart);
  const drawerHtml = html.slice(drawerStart, drawerEnd);
  assert.equal(drawerHtml.includes("pdf-scroll"), false);
  assert.equal(drawerHtml.includes("data-setting-pdf-scroll"), false);
});

test("pageTurnAnimation persists cleanly in settings.json and renders 3-option segmented UI in Book settings", async () => {
  assert.equal(DEFAULT_PAGE_TURN_ANIMATION, "none");
  assert.equal(isPageTurnAnimation("none"), true);
  assert.equal(isPageTurnAnimation("slide"), true);
  assert.equal(isPageTurnAnimation("curl"), true);
  assert.equal(isPageTurnAnimation("zoom"), false);

  const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const html = readFileSync(resolve(rootDir, "index.html"), "utf8");
  assert.match(html, /id="settings-page-turn-heading"[^>]*>Page turn animation</);
  for (const val of ["none", "slide", "curl"]) {
    assert.ok(html.includes(`data-setting-page-turn="${val}"`), `expected ${val} button`);
  }
  assert.ok(html.includes('id="settings-page-turn-status"'));
});

test("thumbnailNavigatorOpen defaults to true, persists false/true across sessions, and falls back to true", async () => {
  assert.equal(DEFAULT_THUMBNAIL_NAVIGATOR_OPEN, true);
  assert.equal(createDefaultAppSettings().thumbnailNavigatorOpen, true);
  assert.equal(validateAppSettings({ thumbnailNavigatorOpen: false })?.thumbnailNavigatorOpen, false);
  assert.equal(validateAppSettings({ thumbnailNavigatorOpen: "auto" })?.thumbnailNavigatorOpen, true);

  const mem = createMemoryBackend();
  const manager = createSettingsManager({ backend: mem.backend });
  assert.equal((await manager.load()).thumbnailNavigatorOpen, true);
  assert.equal(await manager.update({ thumbnailNavigatorOpen: false }), true);
  assert.equal((await manager.load()).thumbnailNavigatorOpen, false);
});
