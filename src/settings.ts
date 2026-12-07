// Central user settings state, versioned JSON persistence (`settings.json`),
// Light/Dark/System app & EPUB theme switching, Windows blur effect control,
// and the slide-over Settings sidebar UI.

import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  applyBlurEffect,
  DEFAULT_BLUR_EFFECT,
  EFFECT_LABELS,
  isEffectChoice,
  type EffectChoice,
} from "./blur.ts";
import {
  createDefaultEpubTypography,
  DEFAULT_EPUB_FONT_FAMILY,
  DEFAULT_EPUB_LETTER_SPACING,
  DEFAULT_EPUB_LINE_HEIGHT,
  DEFAULT_EPUB_MARGIN_PRESET,
  DEFAULT_EPUB_WORD_SPACING,
  EPUB_LETTER_SPACING_STEP,
  EPUB_LINE_HEIGHT_STEP,
  EPUB_WORD_SPACING_STEP,
  isDefaultEpubTypography,
  isEpubMarginPreset,
  MAX_EPUB_LETTER_SPACING,
  MAX_EPUB_LINE_HEIGHT,
  MAX_EPUB_WORD_SPACING,
  MIN_EPUB_LETTER_SPACING,
  MIN_EPUB_LINE_HEIGHT,
  MIN_EPUB_WORD_SPACING,
  normalizeEpubFontFamily,
  normalizeEpubLetterSpacing,
  normalizeEpubLineHeight,
  normalizeEpubWordSpacing,
  type EpubMarginPreset,
  type EpubTypographySettings,
} from "./epub-reflow-layout.ts";
import {
  DEFAULT_PAGE_TURN_ANIMATION,
  isPageTurnAnimation,
  prefersReducedMotion,
  subscribeReducedMotion,
  type PageTurnAnimation,
} from "./page-turn.ts";
import {
  DEFAULT_SPREAD_MODE,
  getSpreadMode,
  isSpreadMode,
  setSpreadMode,
  subscribeSpreadMode,
  syncSpreadWindowSize,
  type SpreadMode,
} from "./spread.ts";
import {
  createVersionedJsonStore,
  type StorageBackend,
  type VersionedJsonLoadResult,
} from "./storage.ts";

export {
  createDefaultEpubTypography,
  DEFAULT_EPUB_FONT_FAMILY,
  DEFAULT_EPUB_LETTER_SPACING,
  DEFAULT_EPUB_LINE_HEIGHT,
  DEFAULT_EPUB_MARGIN_PRESET,
  DEFAULT_EPUB_WORD_SPACING,
  EPUB_LETTER_SPACING_STEP,
  EPUB_LINE_HEIGHT_STEP,
  EPUB_WORD_SPACING_STEP,
  isDefaultEpubTypography,
  isEpubMarginPreset,
  MAX_EPUB_LETTER_SPACING,
  MAX_EPUB_LINE_HEIGHT,
  MAX_EPUB_WORD_SPACING,
  MIN_EPUB_LETTER_SPACING,
  MIN_EPUB_LINE_HEIGHT,
  MIN_EPUB_WORD_SPACING,
  normalizeEpubFontFamily,
  normalizeEpubLetterSpacing,
  normalizeEpubLineHeight,
  normalizeEpubWordSpacing,
  resolveEpubFontFamilyCss,
  type EpubMarginPreset,
  type EpubTypographySettings,
} from "./epub-reflow-layout.ts";

export {
  DEFAULT_PAGE_TURN_ANIMATION,
  isPageTurnAnimation,
  type PageTurnAnimation,
} from "./page-turn.ts";

export const SETTINGS_SCHEMA_VERSION = 1;

export type ThemeChoice = "system" | "light" | "dark";
export type EpubThemeChoice = "app" | "light" | "dark";
export type ResolvedTheme = "light" | "dark";
export type PdfScrollMode = "paged" | "continuous";

export const DEFAULT_THEME: ThemeChoice = "system";
export const DEFAULT_EPUB_THEME: EpubThemeChoice = "app";
export const MIN_EPUB_FONT_SCALE = 0.7;
export const MAX_EPUB_FONT_SCALE = 2.2;
export const EPUB_FONT_STEP = 0.1;
export const DEFAULT_EPUB_FONT_SCALE = 1.0;
export const DEFAULT_PDF_SCROLL_MODE: PdfScrollMode = "paged";
export const DEFAULT_SHOW_PDF_PERF_READOUT = false;
export const DEFAULT_THUMBNAIL_NAVIGATOR_OPEN = true;

export interface WindowSizeSettings {
  width: number;
  height: number;
  maximized: boolean;
}

export interface AppSettings {
  theme: ThemeChoice;
  epubTheme: EpubThemeChoice;
  epubFontScale: number;
  epubFontFamily: string;
  epubLineHeight: number;
  epubLetterSpacing: number;
  epubWordSpacing: number;
  epubMarginPreset: EpubMarginPreset;
  blurEffect: EffectChoice;
  spreadMode: SpreadMode;
  pdfScrollMode: PdfScrollMode;
  pageTurnAnimation: PageTurnAnimation;
  showPdfPerfReadout: boolean;
  thumbnailNavigatorOpen: boolean;
  window?: WindowSizeSettings;
}

export type AppSettingsPatch = Partial<Omit<AppSettings, "window">>;

export interface SettingsManager {
  load: () => Promise<AppSettings>;
  loadWithStatus: () => Promise<VersionedJsonLoadResult<AppSettings>>;
  update: (patch: AppSettingsPatch) => Promise<boolean>;
  saveSpreadMode: (mode: SpreadMode) => Promise<boolean>;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Returns true when `value` is a supported app theme preference (`light`, `dark`, or `system`). */
export function isThemeChoice(value: unknown): value is ThemeChoice {
  return value === "system" || value === "light" || value === "dark";
}

/** Returns true when `value` is a supported EPUB theme preference (`light`, `dark`, or `app`). */
export function isEpubThemeChoice(value: unknown): value is EpubThemeChoice {
  return value === "app" || value === "light" || value === "dark";
}

/** Returns true when `value` is a supported PDF scroll layout mode (`paged` or `continuous`). */
export function isPdfScrollMode(value: unknown): value is PdfScrollMode {
  return value === "paged" || value === "continuous";
}

/** Clamps and rounds an EPUB font scale into `[0.7, 2.2]` at `0.1` steps, falling back to `1.0`. */
export function normalizeEpubFontScale(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return DEFAULT_EPUB_FONT_SCALE;
  }
  const clamped = Math.max(MIN_EPUB_FONT_SCALE, Math.min(MAX_EPUB_FONT_SCALE, value));
  return Math.round(clamped * 10) / 10;
}

/** Resolves an app theme preference (`system`, `light`, `dark`) to an effective palette (`light` or `dark`). */
export function resolveEffectiveTheme(
  choice: ThemeChoice,
  systemPrefersDark: boolean
): ResolvedTheme {
  if (choice === "light") return "light";
  if (choice === "dark") return "dark";
  return systemPrefersDark ? "dark" : "light";
}

/** Resolves an EPUB theme preference (`app`, `light`, `dark`) against the effective app theme. */
export function resolveEffectiveEpubTheme(
  choice: EpubThemeChoice,
  resolvedAppTheme: ResolvedTheme
): ResolvedTheme {
  if (choice === "light") return "light";
  if (choice === "dark") return "dark";
  return resolvedAppTheme;
}

/** Returns a fresh default settings object for first launch or recovery from broken JSON. */
export function createDefaultAppSettings(): AppSettings {
  return {
    theme: DEFAULT_THEME,
    epubTheme: DEFAULT_EPUB_THEME,
    epubFontScale: DEFAULT_EPUB_FONT_SCALE,
    epubFontFamily: DEFAULT_EPUB_FONT_FAMILY,
    epubLineHeight: DEFAULT_EPUB_LINE_HEIGHT,
    epubLetterSpacing: DEFAULT_EPUB_LETTER_SPACING,
    epubWordSpacing: DEFAULT_EPUB_WORD_SPACING,
    epubMarginPreset: DEFAULT_EPUB_MARGIN_PRESET,
    blurEffect: DEFAULT_BLUR_EFFECT,
    spreadMode: DEFAULT_SPREAD_MODE,
    pdfScrollMode: DEFAULT_PDF_SCROLL_MODE,
    pageTurnAnimation: DEFAULT_PAGE_TURN_ANIMATION,
    showPdfPerfReadout: DEFAULT_SHOW_PDF_PERF_READOUT,
    thumbnailNavigatorOpen: DEFAULT_THUMBNAIL_NAVIGATOR_OPEN,
  };
}

/** Validates persisted `settings.json` payloads and drops malformed optional fields safely. */
export function validateAppSettings(raw: unknown): AppSettings | null {
  if (!isPlainObject(raw)) {
    return null;
  }

  const theme: ThemeChoice = isThemeChoice(raw.theme) ? raw.theme : DEFAULT_THEME;
  const epubTheme: EpubThemeChoice = isEpubThemeChoice(raw.epubTheme)
    ? raw.epubTheme
    : DEFAULT_EPUB_THEME;
  const epubFontScale = normalizeEpubFontScale(raw.epubFontScale);
  const epubFontFamily = normalizeEpubFontFamily(raw.epubFontFamily);
  const epubLineHeight = normalizeEpubLineHeight(raw.epubLineHeight);
  const epubLetterSpacing = normalizeEpubLetterSpacing(raw.epubLetterSpacing);
  const epubWordSpacing = normalizeEpubWordSpacing(raw.epubWordSpacing);
  const epubMarginPreset: EpubMarginPreset = isEpubMarginPreset(raw.epubMarginPreset)
    ? raw.epubMarginPreset
    : DEFAULT_EPUB_MARGIN_PRESET;
  const blurEffect: EffectChoice = isEffectChoice(raw.blurEffect)
    ? raw.blurEffect
    : DEFAULT_BLUR_EFFECT;
  // Migrate legacy v1 `twoPageMode` booleans when `spreadMode` is not yet stored.
  const spreadMode: SpreadMode = isSpreadMode(raw.spreadMode)
    ? raw.spreadMode
    : typeof raw.twoPageMode === "boolean"
      ? raw.twoPageMode
        ? "double"
        : "single"
      : DEFAULT_SPREAD_MODE;
  const pdfScrollMode: PdfScrollMode = isPdfScrollMode(raw.pdfScrollMode)
    ? raw.pdfScrollMode
    : DEFAULT_PDF_SCROLL_MODE;
  const pageTurnAnimation: PageTurnAnimation = isPageTurnAnimation(raw.pageTurnAnimation)
    ? raw.pageTurnAnimation
    : DEFAULT_PAGE_TURN_ANIMATION;
  const showPdfPerfReadout =
    typeof raw.showPdfPerfReadout === "boolean"
      ? raw.showPdfPerfReadout
      : DEFAULT_SHOW_PDF_PERF_READOUT;
  const thumbnailNavigatorOpen =
    typeof raw.thumbnailNavigatorOpen === "boolean"
      ? raw.thumbnailNavigatorOpen
      : DEFAULT_THUMBNAIL_NAVIGATOR_OPEN;

  let windowSettings: WindowSizeSettings | undefined;
  if (isPlainObject(raw.window)) {
    const { width, height, maximized } = raw.window;
    if (
      typeof width === "number" &&
      Number.isInteger(width) &&
      width >= 1 &&
      typeof height === "number" &&
      Number.isInteger(height) &&
      height >= 1
    ) {
      windowSettings = {
        width,
        height,
        maximized: typeof maximized === "boolean" ? maximized : false,
      };
    }
  }

  const validated: AppSettings = {
    theme,
    epubTheme,
    epubFontScale,
    epubFontFamily,
    epubLineHeight,
    epubLetterSpacing,
    epubWordSpacing,
    epubMarginPreset,
    blurEffect,
    spreadMode,
    pdfScrollMode,
    pageTurnAnimation,
    showPdfPerfReadout,
    thumbnailNavigatorOpen,
  };
  if (windowSettings) {
    validated.window = windowSettings;
  }
  return validated;
}

/** Creates a settings manager backed by the shared versioned JSON storage helper. */
export function createSettingsManager(options: { backend?: StorageBackend } = {}): SettingsManager {
  const store = createVersionedJsonStore<AppSettings>({
    storeName: "settings",
    schemaVersion: SETTINGS_SCHEMA_VERSION,
    defaultValue: createDefaultAppSettings,
    validate: validateAppSettings,
    backend: options.backend,
  });

  let saveQueue: Promise<boolean> = Promise.resolve(true);

  async function loadWithStatus(): Promise<VersionedJsonLoadResult<AppSettings>> {
    return store.load();
  }

  async function load(): Promise<AppSettings> {
    return (await store.load()).data;
  }

  function update(patch: AppSettingsPatch): Promise<boolean> {
    const task = saveQueue.then(async () => {
      const loaded = await store.load();
      if (loaded.status === "io_error" || loaded.status === "version_mismatch") {
        return false;
      }
      // Merge with disk state so Rust-saved `window` bounds and untouched settings stay intact.
      const merged: AppSettings = {
        ...loaded.data,
      };
      if (patch.theme !== undefined) {
        merged.theme = isThemeChoice(patch.theme) ? patch.theme : DEFAULT_THEME;
      }
      if (patch.epubTheme !== undefined) {
        merged.epubTheme = isEpubThemeChoice(patch.epubTheme)
          ? patch.epubTheme
          : DEFAULT_EPUB_THEME;
      }
      if (patch.epubFontScale !== undefined) {
        merged.epubFontScale = normalizeEpubFontScale(patch.epubFontScale);
      }
      if (patch.epubFontFamily !== undefined) {
        merged.epubFontFamily = normalizeEpubFontFamily(patch.epubFontFamily);
      }
      if (patch.epubLineHeight !== undefined) {
        merged.epubLineHeight = normalizeEpubLineHeight(patch.epubLineHeight);
      }
      if (patch.epubLetterSpacing !== undefined) {
        merged.epubLetterSpacing = normalizeEpubLetterSpacing(patch.epubLetterSpacing);
      }
      if (patch.epubWordSpacing !== undefined) {
        merged.epubWordSpacing = normalizeEpubWordSpacing(patch.epubWordSpacing);
      }
      if (patch.epubMarginPreset !== undefined) {
        merged.epubMarginPreset = isEpubMarginPreset(patch.epubMarginPreset)
          ? patch.epubMarginPreset
          : DEFAULT_EPUB_MARGIN_PRESET;
      }
      if (patch.blurEffect !== undefined) {
        merged.blurEffect = isEffectChoice(patch.blurEffect)
          ? patch.blurEffect
          : DEFAULT_BLUR_EFFECT;
      }
      if (patch.spreadMode !== undefined) {
        merged.spreadMode = isSpreadMode(patch.spreadMode)
          ? patch.spreadMode
          : DEFAULT_SPREAD_MODE;
      }
      if (patch.pdfScrollMode !== undefined) {
        merged.pdfScrollMode = isPdfScrollMode(patch.pdfScrollMode)
          ? patch.pdfScrollMode
          : DEFAULT_PDF_SCROLL_MODE;
      }
      if (patch.pageTurnAnimation !== undefined) {
        merged.pageTurnAnimation = isPageTurnAnimation(patch.pageTurnAnimation)
          ? patch.pageTurnAnimation
          : DEFAULT_PAGE_TURN_ANIMATION;
      }
      if (patch.showPdfPerfReadout !== undefined) {
        merged.showPdfPerfReadout = Boolean(patch.showPdfPerfReadout);
      }
      if (patch.thumbnailNavigatorOpen !== undefined) {
        merged.thumbnailNavigatorOpen = Boolean(patch.thumbnailNavigatorOpen);
      }
      return store.save(merged);
    });
    saveQueue = task.catch(() => false);
    return task;
  }

  function saveSpreadMode(mode: SpreadMode): Promise<boolean> {
    return update({ spreadMode: mode });
  }

  return {
    load,
    loadWithStatus,
    update,
    saveSpreadMode,
  };
}

const defaultSettingsManager = createSettingsManager();

let initPromise: Promise<void> | null = null;
let initializedUi = false;

let currentThemeChoice: ThemeChoice = DEFAULT_THEME;
let currentSystemDark = false;
let currentResolvedTheme: ResolvedTheme = "light";
const resolvedThemeListeners = new Set<(theme: ResolvedTheme) => void>();

let currentEpubThemeChoice: EpubThemeChoice = DEFAULT_EPUB_THEME;
let currentResolvedEpubTheme: ResolvedTheme = "light";
const resolvedEpubThemeListeners = new Set<(theme: ResolvedTheme) => void>();

let currentEpubFontScale = DEFAULT_EPUB_FONT_SCALE;
const epubFontScaleListeners = new Set<(scale: number) => void>();

let currentEpubTypography: EpubTypographySettings = createDefaultEpubTypography();
const epubTypographyListeners = new Set<(typography: EpubTypographySettings) => void>();
let cachedSystemFonts: string[] | null = null;
let systemFontsLoadPromise: Promise<string[]> | null = null;

let currentBlurEffect: EffectChoice = DEFAULT_BLUR_EFFECT;
let lastAppliedBlurEffect: EffectChoice = "none";
let blurStatusNote = "";
let currentPdfScrollMode: PdfScrollMode = DEFAULT_PDF_SCROLL_MODE;
const pdfScrollModeListeners = new Set<(mode: PdfScrollMode) => void>();
let currentPageTurnAnimation: PageTurnAnimation = DEFAULT_PAGE_TURN_ANIMATION;
const pageTurnAnimationListeners = new Set<(mode: PageTurnAnimation) => void>();
let currentShowPdfPerfReadout = DEFAULT_SHOW_PDF_PERF_READOUT;
const pdfPerfReadoutListeners = new Set<(enabled: boolean) => void>();
let currentThumbnailNavigatorOpen = DEFAULT_THUMBNAIL_NAVIGATOR_OPEN;
const thumbnailNavigatorOpenListeners = new Set<(open: boolean) => void>();
let settingsOpen = false;
const settingsOpenListeners = new Set<(open: boolean) => void>();

let themeApplySeq = 0;
let blurUiSeq = 0;
let persistSpreadOnChange = false;

const EPUB_MARGIN_PRESETS: readonly EpubMarginPreset[] = [
  "compact",
  "normal",
  "wide",
  "extra-wide",
];

const EPUB_MARGIN_LABELS: Record<EpubMarginPreset, string> = {
  compact: "Compact",
  normal: "Normal",
  wide: "Wide",
  "extra-wide": "Extra",
};

let fontDropdownOpen = false;

const PRESET_FONT_OPTIONS: ReadonlyArray<{ value: string; label: string }> = [
  { value: "default", label: "Book default" },
  { value: "serif", label: "Serif" },
  { value: "sans", label: "Sans-serif" },
  { value: "mono", label: "Monospace" },
];

interface SidebarDom {
  triggerBtn: HTMLButtonElement | null;
  closeBtn: HTMLButtonElement | null;
  backdrop: HTMLElement | null;
  drawer: HTMLElement | null;
  themeButtons: HTMLButtonElement[];
  epubThemeButtons: HTMLButtonElement[];
  epubFontPicker: HTMLElement | null;
  epubFontBtn: HTMLButtonElement | null;
  epubFontLabel: HTMLElement | null;
  epubFontMenu: HTMLElement | null;
  epubLineHeightDecBtn: HTMLButtonElement | null;
  epubLineHeightValEl: HTMLElement | null;
  epubLineHeightIncBtn: HTMLButtonElement | null;
  epubLetterSpacingDecBtn: HTMLButtonElement | null;
  epubLetterSpacingValEl: HTMLElement | null;
  epubLetterSpacingIncBtn: HTMLButtonElement | null;
  epubWordSpacingDecBtn: HTMLButtonElement | null;
  epubWordSpacingValEl: HTMLElement | null;
  epubWordSpacingIncBtn: HTMLButtonElement | null;
  epubMarginDecBtn: HTMLButtonElement | null;
  epubMarginValEl: HTMLElement | null;
  epubMarginIncBtn: HTMLButtonElement | null;
  epubTypoResetBtn: HTMLButtonElement | null;
  blurButtons: HTMLButtonElement[];
  blurStatusEl: HTMLElement | null;
  pageTurnButtons: HTMLButtonElement[];
  pageTurnStatusEl: HTMLElement | null;
  spreadButtons: HTMLButtonElement[];
  pdfPerfReadoutSwitch: HTMLButtonElement | null;
}

function querySidebarDom(): SidebarDom {
  return {
    triggerBtn: document.getElementById("settings-btn") as HTMLButtonElement | null,
    closeBtn: document.getElementById("settings-close-btn") as HTMLButtonElement | null,
    backdrop: document.getElementById("settings-backdrop"),
    drawer: document.getElementById("settings-drawer"),
    themeButtons: Array.from(
      document.querySelectorAll<HTMLButtonElement>("[data-setting-theme]")
    ),
    epubThemeButtons: Array.from(
      document.querySelectorAll<HTMLButtonElement>("[data-setting-epub-theme]")
    ),
    epubFontPicker: document.getElementById("settings-epub-font-picker"),
    epubFontBtn: document.getElementById("settings-epub-font-btn") as HTMLButtonElement | null,
    epubFontLabel: document.getElementById("settings-epub-font-label"),
    epubFontMenu: document.getElementById("settings-epub-font-menu"),
    epubLineHeightDecBtn: document.getElementById(
      "settings-line-height-dec"
    ) as HTMLButtonElement | null,
    epubLineHeightValEl: document.getElementById("settings-line-height-val"),
    epubLineHeightIncBtn: document.getElementById(
      "settings-line-height-inc"
    ) as HTMLButtonElement | null,
    epubLetterSpacingDecBtn: document.getElementById(
      "settings-letter-spacing-dec"
    ) as HTMLButtonElement | null,
    epubLetterSpacingValEl: document.getElementById("settings-letter-spacing-val"),
    epubLetterSpacingIncBtn: document.getElementById(
      "settings-letter-spacing-inc"
    ) as HTMLButtonElement | null,
    epubWordSpacingDecBtn: document.getElementById(
      "settings-word-spacing-dec"
    ) as HTMLButtonElement | null,
    epubWordSpacingValEl: document.getElementById("settings-word-spacing-val"),
    epubWordSpacingIncBtn: document.getElementById(
      "settings-word-spacing-inc"
    ) as HTMLButtonElement | null,
    epubMarginDecBtn: document.getElementById(
      "settings-margin-dec"
    ) as HTMLButtonElement | null,
    epubMarginValEl: document.getElementById("settings-margin-val"),
    epubMarginIncBtn: document.getElementById(
      "settings-margin-inc"
    ) as HTMLButtonElement | null,
    epubTypoResetBtn: document.getElementById(
      "settings-epub-typo-reset"
    ) as HTMLButtonElement | null,
    blurButtons: Array.from(
      document.querySelectorAll<HTMLButtonElement>("[data-setting-blur]")
    ),
    blurStatusEl: document.getElementById("settings-blur-status"),
    pageTurnButtons: Array.from(
      document.querySelectorAll<HTMLButtonElement>("[data-setting-page-turn]")
    ),
    pageTurnStatusEl: document.getElementById("settings-page-turn-status"),
    spreadButtons: Array.from(
      document.querySelectorAll<HTMLButtonElement>("[data-setting-spread]")
    ),
    pdfPerfReadoutSwitch: document.getElementById(
      "settings-pdf-perf-switch"
    ) as HTMLButtonElement | null,
  };
}

function getMediaPrefersDark(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return false;
  }
  return window.matchMedia("(prefers-color-scheme: dark)").matches;
}

function applyResolvedThemeToDom(resolved: ResolvedTheme): void {
  if (typeof document === "undefined") return;
  document.documentElement.dataset.theme = resolved;
  document.documentElement.style.colorScheme = resolved;
}

function applyResolvedEpubThemeToDom(resolved: ResolvedTheme): void {
  if (typeof document === "undefined") return;
  document.documentElement.dataset.epubTheme = resolved;
}

function setSegmentSelection(
  buttons: HTMLButtonElement[],
  matchFn: (btn: HTMLButtonElement) => boolean
): void {
  for (const btn of buttons) {
    const active = matchFn(btn);
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-checked", String(active));
  }
}

function syncThemeButtonsUi(): void {
  if (typeof document === "undefined") return;
  setSegmentSelection(
    querySidebarDom().themeButtons,
    (btn) => btn.dataset.settingTheme === currentThemeChoice
  );
}

function syncEpubThemeButtonsUi(): void {
  if (typeof document === "undefined") return;
  setSegmentSelection(
    querySidebarDom().epubThemeButtons,
    (btn) => btn.dataset.settingEpubTheme === currentEpubThemeChoice
  );
}

function syncBlurButtonsUi(): void {
  if (typeof document === "undefined") return;
  const dom = querySidebarDom();
  setSegmentSelection(dom.blurButtons, (btn) => btn.dataset.settingBlur === currentBlurEffect);
  if (dom.blurStatusEl) {
    dom.blurStatusEl.textContent = blurStatusNote;
    dom.blurStatusEl.hidden = !blurStatusNote;
  }
}

function syncPageTurnButtonsUi(): void {
  if (typeof document === "undefined") return;
  const dom = querySidebarDom();
  setSegmentSelection(
    dom.pageTurnButtons,
    (btn) => btn.dataset.settingPageTurn === currentPageTurnAnimation
  );
  if (dom.pageTurnStatusEl) {
    const showNote = currentPageTurnAnimation !== "none" && prefersReducedMotion();
    dom.pageTurnStatusEl.textContent = showNote
      ? "Paused while Windows Reduce Motion is enabled."
      : "";
    dom.pageTurnStatusEl.hidden = !showNote;
  }
}

function syncSpreadButtonsUi(): void {
  if (typeof document === "undefined") return;
  const activeMode = getSpreadMode();
  setSegmentSelection(
    querySidebarDom().spreadButtons,
    (btn) => btn.dataset.settingSpread === activeMode
  );
}

function syncPdfPerfReadoutButtonsUi(): void {
  if (typeof document === "undefined") return;
  querySidebarDom().pdfPerfReadoutSwitch?.setAttribute(
    "aria-checked",
    String(currentShowPdfPerfReadout)
  );
}

function formatSpacingEmLabel(value: number): string {
  return value <= 0.001 ? "Default" : `+${value.toFixed(2)} em`;
}

function formatFontFamilyLabel(value: string): string {
  const preset = PRESET_FONT_OPTIONS.find((opt) => opt.value === value);
  if (preset) return preset.label;
  if (value.startsWith("custom:")) return value.slice(7);
  return "Book default";
}

function createFontOptionButton(
  value: string,
  label: string,
  isSelected: boolean
): HTMLButtonElement {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.role = "option";
  btn.className = isSelected ? "settings-dropdown-option active" : "settings-dropdown-option";
  btn.dataset.fontValue = value;
  btn.setAttribute("aria-selected", String(isSelected));
  btn.textContent = label;
  return btn;
}

function renderFontDropdownMenu(
  menuEl: HTMLElement,
  fonts: readonly string[],
  selectedValue: string
): void {
  const nodes: HTMLElement[] = [];

  const presetsLabel = document.createElement("div");
  presetsLabel.className = "settings-dropdown-group-label";
  presetsLabel.setAttribute("role", "presentation");
  presetsLabel.textContent = "Presets";
  nodes.push(presetsLabel);

  for (const preset of PRESET_FONT_OPTIONS) {
    nodes.push(createFontOptionButton(preset.value, preset.label, selectedValue === preset.value));
  }

  const installedValues = fonts.map((name) => ({
    value: `custom:${name}`,
    label: name,
  }));
  // Keep a previously saved custom font selectable even if not present in `fonts` yet.
  if (
    selectedValue.startsWith("custom:") &&
    !installedValues.some((entry) => entry.value === selectedValue)
  ) {
    installedValues.unshift({
      value: selectedValue,
      label: selectedValue.slice(7),
    });
  }

  if (installedValues.length > 0) {
    const installedLabel = document.createElement("div");
    installedLabel.className = "settings-dropdown-group-label";
    installedLabel.setAttribute("role", "presentation");
    installedLabel.textContent = "Installed fonts";
    nodes.push(installedLabel);

    for (const entry of installedValues) {
      nodes.push(
        createFontOptionButton(entry.value, entry.label, selectedValue === entry.value)
      );
    }
  }

  menuEl.replaceChildren(...nodes);
}

function setFontDropdownOpen(open: boolean, restoreFocus = false): void {
  if (typeof document === "undefined") return;
  const dom = querySidebarDom();
  const next = Boolean(open);
  fontDropdownOpen = next;

  dom.epubFontBtn?.setAttribute("aria-expanded", String(next));
  if (dom.epubFontMenu) {
    dom.epubFontMenu.hidden = !next;
    if (next) {
      const activeOption = dom.epubFontMenu.querySelector<HTMLButtonElement>(
        ".settings-dropdown-option.active"
      );
      activeOption?.scrollIntoView({ block: "nearest" });
    }
  }

  if (!next && restoreFocus) {
    dom.epubFontBtn?.focus({ preventScroll: true });
  }
}

function loadSystemFontsOnce(): Promise<string[]> {
  if (cachedSystemFonts !== null) {
    return Promise.resolve(cachedSystemFonts);
  }
  if (!systemFontsLoadPromise) {
    systemFontsLoadPromise = invoke<string[]>("list_system_fonts")
      .then((rawList) => {
        const list = Array.isArray(rawList)
          ? rawList.filter((name): name is string => typeof name === "string" && name.trim().length > 0)
          : [];
        cachedSystemFonts = list;
        syncEpubTypographyUi();
        return list;
      })
      .catch(() => {
        cachedSystemFonts = [];
        return [];
      });
  }
  return systemFontsLoadPromise;
}

function syncEpubTypographyUi(): void {
  if (typeof document === "undefined") return;
  const dom = querySidebarDom();
  const typo = currentEpubTypography;

  if (dom.epubFontLabel) {
    dom.epubFontLabel.textContent = formatFontFamilyLabel(typo.fontFamily);
  }
  if (dom.epubFontMenu) {
    renderFontDropdownMenu(dom.epubFontMenu, cachedSystemFonts ?? [], typo.fontFamily);
  }
  if (dom.epubLineHeightValEl) {
    dom.epubLineHeightValEl.textContent = typo.lineHeight.toFixed(1);
  }
  if (dom.epubLineHeightDecBtn) {
    dom.epubLineHeightDecBtn.disabled = typo.lineHeight <= MIN_EPUB_LINE_HEIGHT + 0.001;
  }
  if (dom.epubLineHeightIncBtn) {
    dom.epubLineHeightIncBtn.disabled = typo.lineHeight >= MAX_EPUB_LINE_HEIGHT - 0.001;
  }

  if (dom.epubLetterSpacingValEl) {
    dom.epubLetterSpacingValEl.textContent = formatSpacingEmLabel(typo.letterSpacing);
  }
  if (dom.epubLetterSpacingDecBtn) {
    dom.epubLetterSpacingDecBtn.disabled = typo.letterSpacing <= MIN_EPUB_LETTER_SPACING + 0.001;
  }
  if (dom.epubLetterSpacingIncBtn) {
    dom.epubLetterSpacingIncBtn.disabled = typo.letterSpacing >= MAX_EPUB_LETTER_SPACING - 0.001;
  }

  if (dom.epubWordSpacingValEl) {
    dom.epubWordSpacingValEl.textContent = formatSpacingEmLabel(typo.wordSpacing);
  }
  if (dom.epubWordSpacingDecBtn) {
    dom.epubWordSpacingDecBtn.disabled = typo.wordSpacing <= MIN_EPUB_WORD_SPACING + 0.001;
  }
  if (dom.epubWordSpacingIncBtn) {
    dom.epubWordSpacingIncBtn.disabled = typo.wordSpacing >= MAX_EPUB_WORD_SPACING - 0.001;
  }

  const marginIdx = Math.max(0, EPUB_MARGIN_PRESETS.indexOf(typo.marginPreset));
  if (dom.epubMarginValEl) {
    dom.epubMarginValEl.textContent = EPUB_MARGIN_LABELS[typo.marginPreset];
  }
  if (dom.epubMarginDecBtn) {
    dom.epubMarginDecBtn.disabled = marginIdx <= 0;
  }
  if (dom.epubMarginIncBtn) {
    dom.epubMarginIncBtn.disabled = marginIdx >= EPUB_MARGIN_PRESETS.length - 1;
  }

  if (dom.epubTypoResetBtn) {
    dom.epubTypoResetBtn.disabled = isDefaultEpubTypography(typo);
  }
}

function syncAllSidebarUi(): void {
  syncThemeButtonsUi();
  syncEpubThemeButtonsUi();
  syncEpubTypographyUi();
  syncBlurButtonsUi();
  syncPageTurnButtonsUi();
  syncSpreadButtonsUi();
  syncPdfPerfReadoutButtonsUi();
}

function syncResolvedEpubTheme(): void {
  const next = resolveEffectiveEpubTheme(currentEpubThemeChoice, currentResolvedTheme);
  applyResolvedEpubThemeToDom(next);
  if (next === currentResolvedEpubTheme) return;
  currentResolvedEpubTheme = next;
  for (const listener of Array.from(resolvedEpubThemeListeners)) {
    listener(next);
  }
}

function syncResolvedTheme(): void {
  const next = resolveEffectiveTheme(currentThemeChoice, currentSystemDark);
  applyResolvedThemeToDom(next);
  if (next !== currentResolvedTheme) {
    currentResolvedTheme = next;
    for (const listener of Array.from(resolvedThemeListeners)) {
      listener(next);
    }
  }
  syncResolvedEpubTheme();
}

/** Returns the active resolved app palette (`light` or `dark`). */
export function getResolvedTheme(): ResolvedTheme {
  return currentResolvedTheme;
}

/** Subscribes to changes in the active resolved app palette (`light` or `dark`). */
export function subscribeResolvedTheme(listener: (theme: ResolvedTheme) => void): () => void {
  resolvedThemeListeners.add(listener);
  return () => {
    resolvedThemeListeners.delete(listener);
  };
}

/** Returns the active resolved EPUB paper palette (`light` or `dark`). */
export function getResolvedEpubTheme(): ResolvedTheme {
  return currentResolvedEpubTheme;
}

/** Subscribes to changes in the active resolved EPUB paper palette (`light` or `dark`). */
export function subscribeResolvedEpubTheme(listener: (theme: ResolvedTheme) => void): () => void {
  resolvedEpubThemeListeners.add(listener);
  return () => {
    resolvedEpubThemeListeners.delete(listener);
  };
}

/** Returns the current reflowable EPUB font scale multiplier (e.g. `1.0` = `100%`). */
export function getEpubFontScale(): number {
  return currentEpubFontScale;
}

/** Updates the persisted EPUB font scale across the reader toolbar and `settings.json`. */
export function setEpubFontScale(
  scale: number,
  options: { persist?: boolean } = {}
): number {
  const next = normalizeEpubFontScale(scale);
  const changed = Math.abs(next - currentEpubFontScale) >= 0.001;
  if (changed) {
    currentEpubFontScale = next;
    for (const listener of Array.from(epubFontScaleListeners)) {
      listener(currentEpubFontScale);
    }
  }
  if (options.persist !== false && changed) {
    void defaultSettingsManager.update({ epubFontScale: currentEpubFontScale });
  }
  return currentEpubFontScale;
}

/** Subscribes to EPUB font scale updates. */
export function subscribeEpubFontScale(listener: (scale: number) => void): () => void {
  epubFontScaleListeners.add(listener);
  return () => {
    epubFontScaleListeners.delete(listener);
  };
}

/** Returns a snapshot of the active reflowable EPUB typography settings. */
export function getEpubTypography(): EpubTypographySettings {
  return { ...currentEpubTypography };
}

/** Updates one or more reflowable EPUB typography settings and persists them in `settings.json`. */
export function setEpubTypography(
  patch: Partial<EpubTypographySettings>,
  options: { persist?: boolean } = {}
): EpubTypographySettings {
  const next: EpubTypographySettings = {
    fontFamily:
      patch.fontFamily !== undefined
        ? normalizeEpubFontFamily(patch.fontFamily)
        : currentEpubTypography.fontFamily,
    lineHeight:
      patch.lineHeight !== undefined
        ? normalizeEpubLineHeight(patch.lineHeight)
        : currentEpubTypography.lineHeight,
    letterSpacing:
      patch.letterSpacing !== undefined
        ? normalizeEpubLetterSpacing(patch.letterSpacing)
        : currentEpubTypography.letterSpacing,
    wordSpacing:
      patch.wordSpacing !== undefined
        ? normalizeEpubWordSpacing(patch.wordSpacing)
        : currentEpubTypography.wordSpacing,
    marginPreset:
      patch.marginPreset !== undefined
        ? isEpubMarginPreset(patch.marginPreset)
          ? patch.marginPreset
          : DEFAULT_EPUB_MARGIN_PRESET
        : currentEpubTypography.marginPreset,
  };

  const changed =
    next.fontFamily !== currentEpubTypography.fontFamily ||
    Math.abs(next.lineHeight - currentEpubTypography.lineHeight) >= 0.001 ||
    Math.abs(next.letterSpacing - currentEpubTypography.letterSpacing) >= 0.001 ||
    Math.abs(next.wordSpacing - currentEpubTypography.wordSpacing) >= 0.001 ||
    next.marginPreset !== currentEpubTypography.marginPreset;

  currentEpubTypography = next;
  syncEpubTypographyUi();

  if (changed) {
    const snapshot = { ...currentEpubTypography };
    for (const listener of Array.from(epubTypographyListeners)) {
      listener(snapshot);
    }
    if (options.persist !== false) {
      void defaultSettingsManager.update({
        epubFontFamily: snapshot.fontFamily,
        epubLineHeight: snapshot.lineHeight,
        epubLetterSpacing: snapshot.letterSpacing,
        epubWordSpacing: snapshot.wordSpacing,
        epubMarginPreset: snapshot.marginPreset,
      });
    }
  }

  return { ...currentEpubTypography };
}

/** Resets all reflowable EPUB typography settings (font, spacing, margins) to defaults. */
export function resetEpubTypography(
  options: { persist?: boolean } = {}
): EpubTypographySettings {
  return setEpubTypography(createDefaultEpubTypography(), options);
}

/** Subscribes to reflowable EPUB typography updates. */
export function subscribeEpubTypography(
  listener: (typography: EpubTypographySettings) => void
): () => void {
  epubTypographyListeners.add(listener);
  return () => {
    epubTypographyListeners.delete(listener);
  };
}

/** Returns the persisted PDF vertical scroll mode (`"paged"` or `"continuous"`). */
export function getPdfScrollMode(): PdfScrollMode {
  return currentPdfScrollMode;
}

/** Updates the PDF scroll mode and optionally persists it in `settings.json`. */
export function setPdfScrollMode(
  mode: PdfScrollMode,
  options: { persist?: boolean } = {}
): PdfScrollMode {
  const next = isPdfScrollMode(mode) ? mode : DEFAULT_PDF_SCROLL_MODE;
  const changed = next !== currentPdfScrollMode;
  currentPdfScrollMode = next;
  if (changed) {
    for (const listener of Array.from(pdfScrollModeListeners)) {
      listener(currentPdfScrollMode);
    }
    if (options.persist !== false) {
      void defaultSettingsManager.update({ pdfScrollMode: currentPdfScrollMode });
    }
  }
  return currentPdfScrollMode;
}

/** Toggles between Paged and Continuous vertical scroll modes for PDF. */
export function togglePdfScrollMode(options: { persist?: boolean } = {}): PdfScrollMode {
  return setPdfScrollMode(currentPdfScrollMode === "continuous" ? "paged" : "continuous", options);
}

/** Subscribes to PDF scroll mode changes (`paged` vs `continuous`). */
export function subscribePdfScrollMode(listener: (mode: PdfScrollMode) => void): () => void {
  pdfScrollModeListeners.add(listener);
  return () => {
    pdfScrollModeListeners.delete(listener);
  };
}

/** Returns the persisted page-turn animation style (`"none"`, `"slide"`, or `"curl"`). */
export function getPageTurnAnimation(): PageTurnAnimation {
  return currentPageTurnAnimation;
}

/** Updates the page-turn animation style and optionally persists it in `settings.json`. */
export function setPageTurnAnimation(
  mode: PageTurnAnimation,
  options: { persist?: boolean } = {}
): PageTurnAnimation {
  const next = isPageTurnAnimation(mode) ? mode : DEFAULT_PAGE_TURN_ANIMATION;
  const changed = next !== currentPageTurnAnimation;
  currentPageTurnAnimation = next;
  syncPageTurnButtonsUi();
  if (changed) {
    for (const listener of Array.from(pageTurnAnimationListeners)) {
      listener(currentPageTurnAnimation);
    }
    if (options.persist !== false) {
      void defaultSettingsManager.update({ pageTurnAnimation: currentPageTurnAnimation });
    }
  }
  return currentPageTurnAnimation;
}

/** Subscribes to page-turn animation changes (`none`, `slide`, `curl`). */
export function subscribePageTurnAnimation(
  listener: (mode: PageTurnAnimation) => void
): () => void {
  pageTurnAnimationListeners.add(listener);
  return () => {
    pageTurnAnimationListeners.delete(listener);
  };
}

/** Returns true when the debug PDF FPS/timing readout beside RAM is enabled. */
export function getShowPdfPerfReadout(): boolean {
  return currentShowPdfPerfReadout;
}

/** Subscribes to debug PDF performance readout toggle changes. */
export function subscribeShowPdfPerfReadout(listener: (enabled: boolean) => void): () => void {
  pdfPerfReadoutListeners.add(listener);
  return () => {
    pdfPerfReadoutListeners.delete(listener);
  };
}

/** Returns whether the Thumbnail Navigator panel is open by default / last session. */
export function getThumbnailNavigatorOpen(): boolean {
  return currentThumbnailNavigatorOpen;
}

/** Updates the Thumbnail Navigator open state and optionally persists it in `settings.json`. */
export function setThumbnailNavigatorOpenSetting(
  open: boolean,
  options: { persist?: boolean } = {}
): boolean {
  const next = Boolean(open);
  const changed = next !== currentThumbnailNavigatorOpen;
  currentThumbnailNavigatorOpen = next;
  if (changed) {
    for (const listener of Array.from(thumbnailNavigatorOpenListeners)) {
      listener(currentThumbnailNavigatorOpen);
    }
    if (options.persist !== false) {
      void defaultSettingsManager.update({ thumbnailNavigatorOpen: currentThumbnailNavigatorOpen });
    }
  }
  return currentThumbnailNavigatorOpen;
}

/** Subscribes to persisted Thumbnail Navigator open/closed setting updates. */
export function subscribeThumbnailNavigatorOpenSetting(
  listener: (open: boolean) => void
): () => void {
  thumbnailNavigatorOpenListeners.add(listener);
  return () => {
    thumbnailNavigatorOpenListeners.delete(listener);
  };
}

/** Returns true while the slide-over Settings sidebar is open. */
export function isSettingsOpen(): boolean {
  return settingsOpen;
}

/** Subscribes to open/close state changes of the Settings sidebar. */
export function subscribeSettingsOpen(listener: (open: boolean) => void): () => void {
  settingsOpenListeners.add(listener);
  return () => {
    settingsOpenListeners.delete(listener);
  };
}

function setSidebarOpen(open: boolean, restoreFocus = false): void {
  if (typeof document === "undefined") return;
  const next = Boolean(open);
  if (next === settingsOpen) return;
  settingsOpen = next;

  const dom = querySidebarDom();
  document.body?.classList.toggle("is-settings-open", next);
  dom.triggerBtn?.setAttribute("aria-expanded", String(next));
  dom.triggerBtn?.classList.toggle("active", next);

  if (dom.backdrop) {
    dom.backdrop.classList.toggle("is-open", next);
    dom.backdrop.setAttribute("aria-hidden", String(!next));
  }
  if (dom.drawer) {
    dom.drawer.classList.toggle("is-open", next);
    dom.drawer.setAttribute("aria-hidden", String(!next));
    dom.drawer.inert = !next;
  }

  for (const listener of Array.from(settingsOpenListeners)) {
    listener(next);
  }

  if (next) {
    void loadSystemFontsOnce();
    syncAllSidebarUi();
    dom.closeBtn?.focus({ preventScroll: true });
  } else {
    setFontDropdownOpen(false, false);
    if (restoreFocus) {
      dom.triggerBtn?.focus({ preventScroll: true });
    }
  }
}

/** Opens the slide-over Settings sidebar. */
export function openSettingsSidebar(): void {
  setSidebarOpen(true);
}

/** Closes the slide-over Settings sidebar and returns focus to the Settings button. */
export function closeSettingsSidebar(restoreFocus = true): void {
  setSidebarOpen(false, restoreFocus);
}

/** Toggles the slide-over Settings sidebar open or closed. */
export function toggleSettingsSidebar(): void {
  setSidebarOpen(!settingsOpen, settingsOpen);
}

async function applyThemePreference(
  choice: ThemeChoice,
  options: { persist: boolean }
): Promise<void> {
  const seq = ++themeApplySeq;
  currentThemeChoice = choice;
  syncThemeButtonsUi();

  if (choice !== "system") {
    // Apply explicit Light/Dark immediately before awaiting native window calls.
    syncResolvedTheme();
  }

  if (options.persist) {
    void defaultSettingsManager.update({ theme: choice });
  }

  try {
    const appWindow = getCurrentWindow();
    await appWindow.setTheme(choice === "system" ? null : choice);
    if (seq !== themeApplySeq) return;

    if (choice === "system") {
      // Query Tauri's native window theme once `setTheme(null)` restores system tracking.
      const nativeTheme = await appWindow.theme().catch(() => null);
      if (seq !== themeApplySeq) return;
      currentSystemDark = nativeTheme ? nativeTheme === "dark" : getMediaPrefersDark();
      syncResolvedTheme();
    }
  } catch (err) {
    if (seq !== themeApplySeq) return;
    console.warn("Could not update window theme:", err);
    if (choice === "system") {
      currentSystemDark = getMediaPrefersDark();
      syncResolvedTheme();
    }
  }
}

function applyEpubThemePreference(
  choice: EpubThemeChoice,
  options: { persist: boolean }
): void {
  currentEpubThemeChoice = choice;
  syncEpubThemeButtonsUi();
  syncResolvedEpubTheme();
  if (options.persist) {
    void defaultSettingsManager.update({ epubTheme: choice });
  }
}

async function applyBlurPreference(
  choice: EffectChoice,
  options: { persist: boolean }
): Promise<void> {
  const seq = ++blurUiSeq;
  currentBlurEffect = choice;
  blurStatusNote = "";
  syncBlurButtonsUi();

  try {
    await applyBlurEffect(choice);
    if (seq !== blurUiSeq) return;
    lastAppliedBlurEffect = choice;
    if (options.persist) {
      void defaultSettingsManager.update({ blurEffect: choice });
    }
  } catch (err) {
    if (seq !== blurUiSeq) return;
    console.warn(`${EFFECT_LABELS[choice]} effect is unavailable on this system:`, err);

    if (choice !== "none") {
      const fallback = lastAppliedBlurEffect !== choice ? lastAppliedBlurEffect : "none";
      try {
        await applyBlurEffect(fallback);
        if (seq !== blurUiSeq) return;
        lastAppliedBlurEffect = fallback;
        currentBlurEffect = fallback;
      } catch {
        if (seq !== blurUiSeq) return;
        lastAppliedBlurEffect = "none";
        currentBlurEffect = "none";
        if (typeof document !== "undefined" && document.body) {
          document.body.dataset.effect = "none";
        }
      }
    } else {
      lastAppliedBlurEffect = "none";
      currentBlurEffect = "none";
      if (typeof document !== "undefined" && document.body) {
        document.body.dataset.effect = "none";
      }
    }

    blurStatusNote = `${EFFECT_LABELS[choice]} is unavailable on this system; using ${EFFECT_LABELS[currentBlurEffect]}.`;
    syncBlurButtonsUi();
  }
}

function applyShowPdfPerfReadoutPreference(
  enabled: boolean,
  options: { persist: boolean }
): void {
  const next = Boolean(enabled);
  const changed = next !== currentShowPdfPerfReadout;
  currentShowPdfPerfReadout = next;
  syncPdfPerfReadoutButtonsUi();
  if (changed) {
    for (const listener of Array.from(pdfPerfReadoutListeners)) {
      listener(next);
    }
  }
  if (options.persist) {
    void defaultSettingsManager.update({ showPdfPerfReadout: next });
  }
}

function wireSidebarControls(): void {
  if (initializedUi || typeof document === "undefined") return;
  initializedUi = true;

  const dom = querySidebarDom();
  if (dom.drawer) {
    dom.drawer.inert = !settingsOpen;
  }

  dom.triggerBtn?.addEventListener("click", () => {
    toggleSettingsSidebar();
  });
  dom.closeBtn?.addEventListener("click", () => {
    closeSettingsSidebar(true);
  });
  dom.backdrop?.addEventListener("click", () => {
    closeSettingsSidebar(true);
  });

  for (const btn of dom.themeButtons) {
    btn.addEventListener("click", () => {
      const raw = btn.dataset.settingTheme;
      if (!isThemeChoice(raw)) return;
      void applyThemePreference(raw, { persist: true });
    });
  }

  for (const btn of dom.epubThemeButtons) {
    btn.addEventListener("click", () => {
      const raw = btn.dataset.settingEpubTheme;
      if (!isEpubThemeChoice(raw)) return;
      applyEpubThemePreference(raw, { persist: true });
    });
  }

  dom.epubFontBtn?.addEventListener("click", (event) => {
    event.stopPropagation();
    setFontDropdownOpen(!fontDropdownOpen);
  });
  dom.epubFontBtn?.addEventListener("keydown", (event) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    if (!fontDropdownOpen) {
      setFontDropdownOpen(true);
    }
    const targetOption =
      dom.epubFontMenu?.querySelector<HTMLButtonElement>(".settings-dropdown-option.active") ??
      dom.epubFontMenu?.querySelector<HTMLButtonElement>(".settings-dropdown-option");
    targetOption?.focus({ preventScroll: true });
  });
  dom.epubFontMenu?.addEventListener("click", (event) => {
    const option = (event.target as Element | null)?.closest<HTMLButtonElement>(
      ".settings-dropdown-option"
    );
    const fontFamily = option?.dataset.fontValue;
    if (!fontFamily) return;
    setEpubTypography({ fontFamily });
    setFontDropdownOpen(false, true);
  });
  dom.epubFontMenu?.addEventListener("keydown", (event) => {
    if (!dom.epubFontMenu) return;
    const options = Array.from(
      dom.epubFontMenu.querySelectorAll<HTMLButtonElement>(".settings-dropdown-option")
    );
    if (options.length === 0) return;
    const activeEl = document.activeElement as HTMLButtonElement | null;
    const currentIndex = activeEl ? options.indexOf(activeEl) : -1;
    let nextIndex = -1;
    if (event.key === "ArrowDown") {
      nextIndex = currentIndex < 0 ? 0 : (currentIndex + 1) % options.length;
    } else if (event.key === "ArrowUp") {
      nextIndex = currentIndex <= 0 ? options.length - 1 : currentIndex - 1;
    } else if (event.key === "Home") {
      nextIndex = 0;
    } else if (event.key === "End") {
      nextIndex = options.length - 1;
    }
    if (nextIndex >= 0) {
      event.preventDefault();
      options[nextIndex]?.focus({ preventScroll: true });
    }
  });
  dom.epubLineHeightDecBtn?.addEventListener("click", () => {
    setEpubTypography({ lineHeight: currentEpubTypography.lineHeight - EPUB_LINE_HEIGHT_STEP });
  });
  dom.epubLineHeightIncBtn?.addEventListener("click", () => {
    setEpubTypography({ lineHeight: currentEpubTypography.lineHeight + EPUB_LINE_HEIGHT_STEP });
  });
  dom.epubLetterSpacingDecBtn?.addEventListener("click", () => {
    setEpubTypography({
      letterSpacing: currentEpubTypography.letterSpacing - EPUB_LETTER_SPACING_STEP,
    });
  });
  dom.epubLetterSpacingIncBtn?.addEventListener("click", () => {
    setEpubTypography({
      letterSpacing: currentEpubTypography.letterSpacing + EPUB_LETTER_SPACING_STEP,
    });
  });
  dom.epubWordSpacingDecBtn?.addEventListener("click", () => {
    setEpubTypography({
      wordSpacing: currentEpubTypography.wordSpacing - EPUB_WORD_SPACING_STEP,
    });
  });
  dom.epubWordSpacingIncBtn?.addEventListener("click", () => {
    setEpubTypography({
      wordSpacing: currentEpubTypography.wordSpacing + EPUB_WORD_SPACING_STEP,
    });
  });
  dom.epubMarginDecBtn?.addEventListener("click", () => {
    const idx = EPUB_MARGIN_PRESETS.indexOf(currentEpubTypography.marginPreset);
    if (idx > 0) {
      setEpubTypography({ marginPreset: EPUB_MARGIN_PRESETS[idx - 1] });
    }
  });
  dom.epubMarginIncBtn?.addEventListener("click", () => {
    const idx = EPUB_MARGIN_PRESETS.indexOf(currentEpubTypography.marginPreset);
    if (idx >= 0 && idx < EPUB_MARGIN_PRESETS.length - 1) {
      setEpubTypography({ marginPreset: EPUB_MARGIN_PRESETS[idx + 1] });
    }
  });
  dom.epubTypoResetBtn?.addEventListener("click", () => {
    resetEpubTypography();
  });

  for (const btn of dom.blurButtons) {
    btn.addEventListener("click", () => {
      const raw = btn.dataset.settingBlur;
      if (!isEffectChoice(raw)) return;
      void applyBlurPreference(raw, { persist: true });
    });
  }

  for (const btn of dom.pageTurnButtons) {
    btn.addEventListener("click", () => {
      const raw = btn.dataset.settingPageTurn;
      if (!isPageTurnAnimation(raw)) return;
      setPageTurnAnimation(raw, { persist: true });
    });
  }

  subscribeReducedMotion(() => {
    syncPageTurnButtonsUi();
  });

  for (const btn of dom.spreadButtons) {
    btn.addEventListener("click", (event) => {
      if (btn.disabled || btn.getAttribute("aria-disabled") === "true") {
        return;
      }
      const raw = btn.dataset.settingSpread;
      if (!isSpreadMode(raw)) return;
      setSpreadMode(raw);
      if (event.detail > 0) {
        const viewer = btn.closest(".pdf-viewer, .epub-viewer, .cbz-viewer");
        const viewport = viewer?.querySelector<HTMLElement>(
          ".pdf-viewport, .epub-viewport, .cbz-viewport"
        );
        viewport?.focus({ preventScroll: true });
      }
    });
  }

  dom.pdfPerfReadoutSwitch?.addEventListener("click", () => {
    applyShowPdfPerfReadoutPreference(!currentShowPdfPerfReadout, { persist: true });
  });

  subscribeSpreadMode((mode) => {
    syncSpreadButtonsUi();
    if (persistSpreadOnChange) {
      void defaultSettingsManager.saveSpreadMode(mode);
    }
  });

  document.addEventListener("pointerdown", (event) => {
    if (!fontDropdownOpen) return;
    const target = event.target as Node | null;
    const picker = document.getElementById("settings-epub-font-picker");
    if (picker && target && !picker.contains(target)) {
      setFontDropdownOpen(false, false);
    }
  });

  if (typeof window !== "undefined") {
    window.addEventListener(
      "keydown",
      (event) => {
        if ((event.ctrlKey || event.metaKey) && event.key === ",") {
          event.preventDefault();
          event.stopPropagation();
          toggleSettingsSidebar();
          return;
        }
        if (event.key === "Escape") {
          if (fontDropdownOpen) {
            event.preventDefault();
            event.stopPropagation();
            setFontDropdownOpen(false, true);
            return;
          }
          if (settingsOpen) {
            event.preventDefault();
            event.stopPropagation();
            closeSettingsSidebar(true);
          }
        }
      },
      { capture: true }
    );
  }
}

function registerSystemThemeListeners(): void {
  if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const onMediaChange = (event: MediaQueryListEvent) => {
      if (currentThemeChoice !== "system") return;
      currentSystemDark = event.matches;
      syncResolvedTheme();
    };
    mq.addEventListener("change", onMediaChange);
  }

  try {
    void getCurrentWindow()
      .onThemeChanged(({ payload }) => {
        // Ignore events caused by explicit Light/Dark calls so system preference stays clean.
        if (currentThemeChoice !== "system") return;
        currentSystemDark = payload === "dark";
        syncResolvedTheme();
      })
      .catch(() => undefined);
  } catch {
    // Ignore when running outside Tauri.
  }
}

/** Restores persisted app settings before opening books and wires the Settings sidebar UI. */
export function initAppSettings(): Promise<void> {
  if (!initPromise) {
    initPromise = (async () => {
      wireSidebarControls();
      registerSystemThemeListeners();

      const settings = await defaultSettingsManager.load();

      currentSystemDark = getMediaPrefersDark();
      currentThemeChoice = settings.theme;
      currentResolvedTheme = resolveEffectiveTheme(currentThemeChoice, currentSystemDark);
      applyResolvedThemeToDom(currentResolvedTheme);

      currentEpubThemeChoice = settings.epubTheme;
      currentResolvedEpubTheme = resolveEffectiveEpubTheme(
        currentEpubThemeChoice,
        currentResolvedTheme
      );
      applyResolvedEpubThemeToDom(currentResolvedEpubTheme);

      // Apply theme and Windows backdrop first so the window matches the saved theme right away.
      await applyThemePreference(settings.theme, { persist: false });
      await applyBlurPreference(settings.blurEffect, { persist: false });

      setEpubFontScale(settings.epubFontScale, { persist: false });
      setEpubTypography(
        {
          fontFamily: settings.epubFontFamily,
          lineHeight: settings.epubLineHeight,
          letterSpacing: settings.epubLetterSpacing,
          wordSpacing: settings.epubWordSpacing,
          marginPreset: settings.epubMarginPreset,
        },
        { persist: false }
      );
      if (typeof window !== "undefined" && typeof document !== "undefined") {
        void loadSystemFontsOnce();
      }
      applyShowPdfPerfReadoutPreference(settings.showPdfPerfReadout, { persist: false });
      setPdfScrollMode(settings.pdfScrollMode, { persist: false });
      setPageTurnAnimation(settings.pageTurnAnimation, { persist: false });
      setThumbnailNavigatorOpenSetting(settings.thumbnailNavigatorOpen, { persist: false });
      if (typeof document !== "undefined" && typeof window !== "undefined") {
        syncSpreadWindowSize();
      }
      persistSpreadOnChange = false;
      setSpreadMode(settings.spreadMode);
      persistSpreadOnChange = true;

      syncAllSidebarUi();
    })();
  }
  return initPromise;
}
