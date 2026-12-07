// Shared UI, memory-indicator, RAM-budget, and chunked-upload utilities used by
// the CBZ, EPUB, and PDF readers.

import { invoke } from "@tauri-apps/api/core";

export interface AppMemoryUsage {
  totalRamBytes: number;
  appRamBytes: number;
  webviewRamBytes: number;
  workingSetBytes: number;
  processCount: number;
}

export interface ReaderMemoryBudget {
  systemRamBytes: number;
  ramTier: "low" | "medium" | "high";
  cbzDecodedCacheBytes: number;
  epubFxlLoadedBytes: number;
  thumbnailWebviewCacheBytes?: number;
  thumbnailMaxEntries?: number;
  thumbnailRustCacheBytes?: number;
  thumbnailDiskCacheBytes?: number;
  thumbnailConcurrency?: number;
}

export type StatusIndicatorMode = "hidden" | "loading" | "error" | "memory";

export interface StatusMemoryControllerOptions {
  indicatorEl: HTMLElement | null;
  textEl: HTMLElement | null;
  defaultLoadingText: string;
  defaultErrorText?: string;
  defaultSettleDelayMs?: number;
  canShowMemory: () => boolean;
  isMemoryReadoutEnabled?: () => boolean;
  isCachingActive?: () => boolean;
  // Optional diagnostic suffix appended after RAM usage (used by PDF debug perf readout).
  getExtraSuffix?: () => { text: string; tooltip?: string } | null;
}

export interface StatusMemoryController {
  set: (mode: StatusIndicatorMode, text?: string, tooltip?: string) => void;
  refreshMemory: () => void;
  scheduleMemoryRefresh: (delayMs?: number) => void;
  isError: () => boolean;
  clearError: () => void;
  clearTimer: () => void;
  reset: () => void;
}

const MIN_MEMORY_POLL_INTERVAL_MS = 1000;

let cachedReaderBudgetPromise: Promise<ReaderMemoryBudget | null> | null = null;

/** Clamps `value` cleanly into `[min, max]`. */
export function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

/**
 * Cross-realm element check (`nodeType === 1`) that works for nodes inside EPUB
 * iframes, which belong to a separate `Window` realm and fail `instanceof Element`.
 */
export function isElementNode(value: unknown): value is Element {
  return (
    typeof value === "object" &&
    value !== null &&
    "nodeType" in value &&
    (value as { nodeType: unknown }).nodeType === 1
  );
}

/**
 * Resolves an `EventTarget` from the main window or an EPUB iframe into an `Element`.
 * Uses `nodeType` instead of `instanceof Element` so iframe nodes resolve cleanly.
 */
export function resolveTargetElement(target: EventTarget | null): Element | null {
  if (!target || typeof target !== "object" || !("nodeType" in target)) {
    return null;
  }
  const node = target as Node;
  if (node.nodeType === 1) {
    return target as Element;
  }
  if (node.nodeType === 3) {
    return node.parentElement ?? null;
  }
  return null;
}

/**
 * Returns true only for local `blob:` or `data:image/` URLs so SVG `<image>` export
 * never fetches remote `http(s):` or disallowed URIs.
 */
export function isSafeLocalImageUrl(rawUrl: string | null | undefined): boolean {
  if (typeof rawUrl !== "string") return false;
  const trimmed = rawUrl.trim();
  return /^blob:/i.test(trimmed) || /^data:image\//i.test(trimmed);
}

/** Returns true when keyboard focus is inside a text input/control or a slide-over sidebar is open. */
export function isEditableTarget(target: EventTarget | null): boolean {
  if (
    typeof document !== "undefined" &&
    (document.body?.classList.contains("is-settings-open") ||
      document.body?.classList.contains("is-toc-open") ||
      document.body?.classList.contains("is-context-menu-open") ||
      document.body?.classList.contains("is-thumb-overview-open"))
  ) {
    return true;
  }
  if (!isElementNode(target)) return false;
  const tag = target.tagName.toUpperCase();
  return (
    tag === "INPUT" ||
    tag === "TEXTAREA" ||
    tag === "SELECT" ||
    (target as HTMLElement).isContentEditable === true
  );
}

/** Returns true when modal UI or editable focus must block reader navigation/action hotkeys. */
export function shouldIgnoreReaderHotkey(state: {
  isSettingsOpen: boolean;
  isOverviewOpen: boolean;
  isContextMenuOpen: boolean;
  isEditable: boolean;
}): boolean {
  return (
    state.isSettingsOpen ||
    state.isOverviewOpen ||
    state.isContextMenuOpen ||
    state.isEditable
  );
}

/**
 * Global shortcuts (`Escape`, `Ctrl+F`, `Ctrl+,`, `N`, `O`, `T`) are handled by parent-window
 * listeners (`search.ts`, `settings.ts`, `thumbnails.ts`, `toc.ts`); EPUB only handles them
 * when forwarded from a sandboxed chapter `iframe` (`isIframeEvent === true`).
 */
export function shouldHandleEpubForwardedShortcut(
  isIframeEvent: boolean,
  key: string,
  modifiers: { ctrlOrMeta?: boolean; shiftKey?: boolean; altKey?: boolean } = {}
): boolean {
  if (!isIframeEvent) return false;
  if (key === "Escape") return true;
  const lower = key.toLowerCase();
  if (modifiers.ctrlOrMeta) {
    return !modifiers.altKey && (lower === "f" || key === ",");
  }
  return !modifiers.shiftKey && !modifiers.altKey && (lower === "n" || lower === "o" || lower === "t");
}

/**
 * Subscribes to monitor DPI / devicePixelRatio changes (via CSS `resolution` media queries
 * and Tauri's `onScaleChanged` window event) without polling.
 */
export function subscribeDevicePixelRatioChange(listener: (dpr: number) => void): () => void {
  if (typeof window === "undefined") {
    return () => {};
  }
  let disposed = false;
  let lastDpr = window.devicePixelRatio || 1;
  let activeMq: MediaQueryList | null = null;
  let unlistenScale: (() => void) | null = null;

  const notifyIfChanged = () => {
    if (disposed) return;
    const nextDpr = window.devicePixelRatio || 1;
    if (nextDpr !== lastDpr) {
      lastDpr = nextDpr;
      listener(nextDpr);
    }
    bindMediaQuery();
  };

  const bindMediaQuery = () => {
    if (activeMq) {
      activeMq.removeEventListener("change", notifyIfChanged);
      activeMq = null;
    }
    if (disposed || typeof window.matchMedia !== "function") return;
    try {
      const mq = window.matchMedia(`(resolution: ${lastDpr}dppx)`);
      mq.addEventListener("change", notifyIfChanged);
      activeMq = mq;
    } catch {
      // Ignore matchMedia errors in restricted environments.
    }
  };

  bindMediaQuery();

  if ("__TAURI_INTERNALS__" in window) {
    void import("@tauri-apps/api/window")
      .then(({ getCurrentWindow }) => {
        if (disposed) return;
        return getCurrentWindow().onScaleChanged(({ payload }) => {
          if (disposed) return;
          const nextDpr =
            typeof payload?.scaleFactor === "number" &&
            Number.isFinite(payload.scaleFactor) &&
            payload.scaleFactor > 0
              ? payload.scaleFactor
              : window.devicePixelRatio || 1;
          if (nextDpr !== lastDpr) {
            lastDpr = nextDpr;
            listener(nextDpr);
            bindMediaQuery();
          }
        });
      })
      .then((unlisten) => {
        if (!unlisten) return;
        if (disposed) {
          unlisten();
        } else {
          unlistenScale = unlisten;
        }
      })
      .catch(() => {
        // Ignore when running outside Tauri windowing.
      });
  }

  return () => {
    disposed = true;
    if (activeMq) {
      activeMq.removeEventListener("change", notifyIfChanged);
      activeMq = null;
    }
    if (unlistenScale) {
      unlistenScale();
      unlistenScale = null;
    }
  };
}

/**
 * Marks a toolbar button disabled using `aria-disabled` instead of HTML `disabled`,
 * because native `<button disabled>` suppresses hover tooltips in Chromium/WebView2.
 */
export function setToolbarButtonDisabled(btn: HTMLButtonElement | null, disabled: boolean): void {
  if (!btn) return;
  btn.disabled = false;
  if (disabled) {
    btn.setAttribute("aria-disabled", "true");
    btn.tabIndex = -1;
  } else {
    btn.removeAttribute("aria-disabled");
    btn.tabIndex = 0;
  }
}

/** Wires a toolbar button click and returns focus to the reader viewport after mouse clicks. */
export function wireToolbarAction(
  btn: HTMLButtonElement | null,
  viewportEl: HTMLElement | null,
  action: () => void
): void {
  btn?.addEventListener("click", (event) => {
    if (btn.disabled || btn.getAttribute("aria-disabled") === "true") {
      return;
    }
    action();
    if (event.detail > 0) {
      viewportEl?.focus({ preventScroll: true });
    }
  });
}

const PAGE_VIEW_TOOLTIPS: Record<"auto" | "single" | "double", string> = {
  auto:
    "Page view: Auto (D)\nUses two pages in square and landscape windows, and one page in portrait windows.",
  single: "Page view: Single page (D)",
  double: "Page view: Double page (D)",
};

/** Synchronizes the bottom-right 3-icon Page view segmented group across readers. */
export function syncPageViewGroupControls(
  groupEl: HTMLElement | null,
  enabled: boolean,
  disabledTooltip?: string
): void {
  if (!groupEl) return;
  const buttons = groupEl.querySelectorAll<HTMLButtonElement>("[data-setting-spread]");
  for (const btn of buttons) {
    setToolbarButtonDisabled(btn, !enabled);
    if (!enabled && disabledTooltip) {
      btn.title = disabledTooltip;
      continue;
    }
    const mode = btn.dataset.settingSpread;
    if (mode === "auto" || mode === "single" || mode === "double") {
      btn.title = PAGE_VIEW_TOOLTIPS[mode];
    }
  }
}

/** Queries Rust once for the system-RAM-scaled CBZ and fixed-layout EPUB cache limits. */
export function getReaderMemoryBudget(): Promise<ReaderMemoryBudget | null> {
  if (!cachedReaderBudgetPromise) {
    cachedReaderBudgetPromise = invoke<ReaderMemoryBudget>("get_reader_memory_budget").catch(
      () => null
    );
  }
  return cachedReaderBudgetPromise;
}

function formatMemoryMb(bytes: number): string {
  return `${Math.round(bytes / (1024 * 1024)).toLocaleString("en-US")} MB`;
}

/** Creates the shared status/RAM indicator controller for a reader's bottom toolbar pill. */
export function createStatusMemoryController(
  options: StatusMemoryControllerOptions
): StatusMemoryController {
  const {
    indicatorEl,
    textEl,
    defaultLoadingText,
    defaultErrorText = "Load failed",
    defaultSettleDelayMs = 160,
    canShowMemory,
    isMemoryReadoutEnabled = () => true,
    isCachingActive,
    getExtraSuffix,
  } = options;

  let lastMemoryStats: AppMemoryUsage | null = null;
  let memoryRefreshSeq = 0;
  let memorySettleTimer: number | null = null;
  let lastMemoryPollAt = 0;
  let memoryPollInFlight = false;

  const clearTimer = (): void => {
    if (memorySettleTimer !== null) {
      window.clearTimeout(memorySettleTimer);
      memorySettleTimer = null;
    }
  };

  const isError = (): boolean => Boolean(indicatorEl?.classList.contains("is-error"));

  const clearError = (): void => {
    indicatorEl?.classList.remove("is-error");
  };

  const set = (mode: StatusIndicatorMode, text?: string, tooltip?: string): void => {
    if (mode !== "memory") {
      memoryRefreshSeq += 1;
      clearTimer();
    }
    if (!indicatorEl) return;

    if (mode === "hidden") {
      indicatorEl.hidden = true;
      indicatorEl.classList.remove("is-error", "is-memory");
      indicatorEl.removeAttribute("title");
      return;
    }

    indicatorEl.hidden = false;
    indicatorEl.classList.toggle("is-error", mode === "error");
    indicatorEl.classList.toggle("is-memory", mode === "memory");
    if (tooltip) {
      indicatorEl.title = tooltip;
    } else {
      indicatorEl.removeAttribute("title");
    }
    if (textEl) {
      textEl.textContent = text ?? (mode === "error" ? defaultErrorText : defaultLoadingText);
    }
  };

  const renderMemoryStats = (stats: AppMemoryUsage): void => {
    // Append optional PDF debug perf metrics beside the RAM label when enabled.
    const extra = getExtraSuffix?.();
    const extraText = extra?.text ? ` • ${extra.text}` : "";
    const text = `RAM: ${formatMemoryMb(stats.totalRamBytes)}${extraText}`;
    const cachingNote = isCachingActive?.() ? " • caching nearby pages…" : "";
    const extraTooltip = extra?.tooltip ? ` • ${extra.tooltip}` : "";
    const tooltip = `${stats.processCount} processes • App: ${formatMemoryMb(stats.appRamBytes)} • WebView2: ${formatMemoryMb(stats.webviewRamBytes)} • Working Set: ${formatMemoryMb(stats.workingSetBytes)}${cachingNote}${extraTooltip}`;
    set("memory", text, tooltip);
  };

  const refreshMemory = (): void => {
    if (!isMemoryReadoutEnabled()) {
      clearTimer();
      memoryRefreshSeq += 1;
      memoryPollInFlight = false;
      if (!isError() && (canShowMemory() || indicatorEl?.classList.contains("is-memory"))) {
        set("hidden");
      }
      return;
    }
    if (!canShowMemory() || isError()) {
      return;
    }

    if (lastMemoryStats) {
      renderMemoryStats(lastMemoryStats);
    }

    // Avoid overlapping or rapid-fire Win32 process tree snapshots during fast page flipping.
    if (memoryPollInFlight) {
      return;
    }

    const now = Date.now();
    if (lastMemoryPollAt > 0) {
      const elapsed = now - lastMemoryPollAt;
      if (elapsed < MIN_MEMORY_POLL_INTERVAL_MS) {
        scheduleMemoryRefresh(Math.ceil(MIN_MEMORY_POLL_INTERVAL_MS - elapsed));
        return;
      }
    }

    const seq = ++memoryRefreshSeq;
    memoryPollInFlight = true;
    lastMemoryPollAt = now;
    void invoke<AppMemoryUsage | null>("get_memory_usage")
      .then((stats) => {
        if (seq !== memoryRefreshSeq || !isMemoryReadoutEnabled() || !canShowMemory() || isError()) {
          return;
        }
        if (!stats) {
          if (!lastMemoryStats) {
            set("hidden");
          }
          return;
        }
        lastMemoryStats = stats;
        renderMemoryStats(stats);
      })
      .catch(() => {
        // Non-critical diagnostic readout; ignore polling errors cleanly.
      })
      .finally(() => {
        if (seq === memoryRefreshSeq) {
          memoryPollInFlight = false;
        }
      });
  };

  const scheduleMemoryRefresh = (delayMs = defaultSettleDelayMs): void => {
    clearTimer();
    if (!isMemoryReadoutEnabled()) {
      memoryRefreshSeq += 1;
      memoryPollInFlight = false;
      if (!isError() && (canShowMemory() || indicatorEl?.classList.contains("is-memory"))) {
        set("hidden");
      }
      return;
    }
    if (!canShowMemory()) return;
    if (lastMemoryStats && !isError()) {
      renderMemoryStats(lastMemoryStats);
    }
    memorySettleTimer = window.setTimeout(() => {
      memorySettleTimer = null;
      refreshMemory();
    }, delayMs);
  };

  const reset = (): void => {
    lastMemoryStats = null;
    memoryRefreshSeq += 1;
    lastMemoryPollAt = 0;
    memoryPollInFlight = false;
    clearTimer();
    set("hidden");
  };

  return {
    set,
    refreshMemory,
    scheduleMemoryRefresh,
    isError,
    clearError,
    clearTimer,
    reset,
  };
}

/** Streams a browser File to Rust in raw binary chunks when no direct disk path matched. */
export async function streamFileInChunks<T>(options: {
  file: File;
  docId: number;
  chunkBytes: number;
  appendCommand: string;
  finishCommand: string;
  isCancelled: () => boolean;
  cancelMessage: string;
}): Promise<T> {
  let offset = 0;
  while (offset < options.file.size) {
    if (options.isCancelled()) {
      throw new Error(options.cancelMessage);
    }
    const end = Math.min(options.file.size, offset + options.chunkBytes);
    const buffer = await options.file.slice(offset, end).arrayBuffer();
    if (options.isCancelled()) {
      throw new Error(options.cancelMessage);
    }
    await invoke(options.appendCommand, buffer, {
      headers: { "x-doc-id": String(options.docId) },
    });
    offset = end;
  }

  const result = await invoke<T>(options.finishCommand, { docId: options.docId });
  if (options.isCancelled()) {
    throw new Error(options.cancelMessage);
  }
  return result;
}
