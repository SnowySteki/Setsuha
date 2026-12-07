// Bounded OS WebView2 screenshot cache, invalidation keys, UV-split GL spec builder,
// and BroadcastChannel + Tauri IPC client for pixel-identical reflowable EPUB curls.
// Pure exports avoid top-level DOM/Tauri side effects so Node tests can import directly.

import { invoke } from "@tauri-apps/api/core";
import {
  computeCenteredReflowSlotLeft,
  type EpubTypographySettings,
  type ReflowPageRef,
  type ReflowSlotMetrics,
  type ReflowSpread,
} from "./epub-reflow-layout.ts";
import type { CapturedSpreadGlSpecs, DomImagePageSpec } from "./paper-curl-gl.ts";

export const EPUB_CAPTURE_CHANNEL_NAME = "setsuha-epub-capture-v1";

/** Returns the per-helper-instance BroadcastChannel name when a channel token is provided. */
export function buildEpubCaptureChannelName(token?: string | null): string {
  const clean = typeof token === "string" ? token.trim() : "";
  return clean ? `${EPUB_CAPTURE_CHANNEL_NAME}-${clean}` : EPUB_CAPTURE_CHANNEL_NAME;
}
export const MAX_REFLOW_CAPTURE_SPREADS = 3;
export const MAX_REFLOW_CAPTURE_BYTES = 72 * 1024 * 1024;
const CAPTURE_RENDER_TIMEOUT_MS = 2500;
const CAPTURE_HANDSHAKE_TIMEOUT_MS = 3000;

export type ReflowCaptureTheme = "light" | "dark";

export interface CaptureBitmapLike {
  readonly width: number;
  readonly height: number;
  close(): void;
}

export interface ReflowCaptureSectionPayload {
  sectionIndex: number;
  srcUrl: string;
}

export interface ReflowCaptureRenderRequest {
  type: "render";
  sessionToken: string;
  reqId: number;
  sheetWidth: number;
  sheetHeight: number;
  theme: ReflowCaptureTheme;
  sheetBgColor: string;
  fontScale: number;
  typography: EpubTypographySettings;
  packageDir: "ltr" | "rtl" | null;
  metrics: ReflowSlotMetrics;
  spread: ReflowSpread;
  sections: ReflowCaptureSectionPayload[];
  searchQuery: string;
  searchTarget: { sectionIndex: number; matchIndexInSection: number } | null;
}

export type ReflowCaptureChannelMessage =
  | { type: "helper-ready"; sessionToken?: string }
  | { type: "ping"; sessionToken: string }
  | { type: "clear"; sessionToken: string }
  | ReflowCaptureRenderRequest
  | {
      type: "rendered";
      sessionToken: string;
      reqId: number;
      ok: boolean;
      error?: string;
    };

export interface ReflowCaptureEnvKeyInput {
  docEpoch: number;
  sheetWidth: number;
  sheetHeight: number;
  dpr: number;
  metrics: ReflowSlotMetrics;
  fontScale: number;
  theme: ReflowCaptureTheme;
  typographyKey: string;
  packageDir: "ltr" | "rtl" | null;
  bookRtl: boolean;
  searchQuery: string;
  searchTarget: { sectionIndex: number; matchIndexInSection: number } | null;
}

/** Builds a strict invalidation key covering size, DPI, layout, typography, theme, RTL, and search highlights. */
export function buildReflowCaptureEnvKey(input: ReflowCaptureEnvKeyInput): string {
  const m = input.metrics;
  const searchPart = input.searchQuery
    ? `${input.searchQuery}@${input.searchTarget ? `${input.searchTarget.sectionIndex}:${input.searchTarget.matchIndexInSection}` : "-"}`
    : "";
  return [
    input.docEpoch,
    Math.round(input.sheetWidth * 100),
    Math.round(input.sheetHeight * 100),
    Math.round(input.dpr * 1000),
    m.twoPage ? 2 : 1,
    m.sheetWidth,
    m.sheetHeight,
    m.slotWidth,
    m.slotHeight,
    m.offsetLeft,
    m.marginY,
    m.padX,
    m.colWidth,
    m.colGap,
    Math.round(input.fontScale * 1000),
    input.theme,
    input.typographyKey,
    input.packageDir ?? "",
    input.bookRtl ? "rtl" : "ltr",
    searchPart,
  ].join("|");
}

function fmtPageRef(ref: ReflowPageRef | null): string {
  return ref ? `${ref.sectionIndex}:${ref.pageIndex}:${ref.pageCount}` : "_";
}

/** Builds a deterministic cache key for one reflowable spread within a given environment key. */
export function buildReflowSpreadCacheKey(spread: ReflowSpread): string {
  if (spread.center) {
    return `c:${fmtPageRef(spread.center)}:${spread.twoPage ? 2 : 1}:${spread.rtl ? "r" : "l"}`;
  }
  return `s:${fmtPageRef(spread.left)}:${fmtPageRef(spread.right)}:${spread.twoPage ? 2 : 1}:${spread.rtl ? "r" : "l"}`;
}

/**
 * Estimates decoded RGBA memory footprint (`width * height * 4`) for cache eviction accounting.
 */
export function estimateCaptureBitmapBytes(width: number, height: number): number {
  const w = Math.max(1, Math.trunc(Number.isFinite(width) ? width : 1));
  const h = Math.max(1, Math.trunc(Number.isFinite(height) ? height : 1));
  return w * h * 4;
}

/**
 * Wraps one captured full-sheet `ImageBitmap` into `CapturedSpreadGlSpecs` for `DomImageCurlGlOverlay`.
 * Two-page spreads split the shared bitmap across `[0, spineFrac]` and `[spineFrac, 1]` UV rectangles
 * so WebGL2 uploads only one GPU texture per spread.
 */
export function buildCapturedSpreadGlSpecsFromBitmap(options: {
  bitmap: ImageBitmap;
  spread: ReflowSpread;
  metrics: ReflowSlotMetrics;
  sheetX: number;
  sheetY: number;
  sheetW: number;
  sheetH: number;
  hasGutter: boolean;
  bgColor: [number, number, number];
}): CapturedSpreadGlSpecs {
  const { bitmap, spread, metrics, sheetX, sheetY, sheetW, sheetH, hasGutter, bgColor } = options;
  const safeW = Math.max(1, sheetW);
  const safeH = Math.max(1, sheetH);

  if (spread.twoPage && spread.left && spread.right) {
    const rawSpine = metrics.offsetLeft + metrics.slotWidth;
    const spineX = Math.max(1, Math.min(safeW - 1, rawSpine));
    const leftFrac = Math.max(0.01, Math.min(0.99, spineX / safeW));
    const left: DomImagePageSpec = {
      image: bitmap,
      xCss: sheetX,
      yCss: sheetY,
      widthCss: spineX,
      heightCss: safeH,
      radiiCss: [4, 0, 0, 4],
      uvRect: { x: 0, y: 0, w: leftFrac, h: 1 },
      bgColor,
    };
    const right: DomImagePageSpec = {
      image: bitmap,
      xCss: sheetX + spineX,
      yCss: sheetY,
      widthCss: Math.max(1, safeW - spineX),
      heightCss: safeH,
      radiiCss: [0, 4, 4, 0],
      uvRect: { x: leftFrac, y: 0, w: Math.max(0.01, 1 - leftFrac), h: 1 },
      bgColor,
    };
    return {
      isSpread: true,
      hasGutter,
      left,
      right,
      center: null,
    };
  }

  if (spread.twoPage && spread.center) {
    const soloLeft = Math.max(0, Math.min(safeW - 1, computeCenteredReflowSlotLeft(metrics)));
    const soloW = Math.max(1, Math.min(safeW - soloLeft, metrics.slotWidth));
    const center: DomImagePageSpec = {
      image: bitmap,
      xCss: sheetX + soloLeft,
      yCss: sheetY,
      widthCss: soloW,
      heightCss: safeH,
      radiiCss: [4, 4, 4, 4],
      uvRect: {
        x: soloLeft / safeW,
        y: 0,
        w: Math.max(0.01, soloW / safeW),
        h: 1,
      },
      bgColor,
    };
    return {
      isSpread: false,
      hasGutter: false,
      left: null,
      right: null,
      center,
    };
  }

  const center: DomImagePageSpec = {
    image: bitmap,
    xCss: sheetX,
    yCss: sheetY,
    widthCss: safeW,
    heightCss: safeH,
    radiiCss: [4, 4, 4, 4],
    uvRect: { x: 0, y: 0, w: 1, h: 1 },
    bgColor,
  };
  return {
    isSpread: false,
    hasGutter: false,
    left: null,
    right: null,
    center,
  };
}

interface CacheEntry<T extends CaptureBitmapLike> {
  key: string;
  bitmap: T;
  bytes: number;
}

/**
 * Tiny bounded LRU cache holding at most `maxSpreads` (default 3) and `maxBytes` (default 72 MiB)
 * of decoded spread bitmaps, immediately calling `.close()` on every eviction or invalidation.
 */
export class ReflowCaptureCache<T extends CaptureBitmapLike = ImageBitmap> {
  private readonly maxSpreads: number;
  private readonly maxBytes: number;
  private envKey = "";
  private totalBytes = 0;
  private readonly entries = new Map<string, CacheEntry<T>>();
  private readonly pinnedKeys = new Set<string>();

  constructor(options?: { maxSpreads?: number; maxBytes?: number }) {
    this.maxSpreads = Math.max(1, options?.maxSpreads ?? MAX_REFLOW_CAPTURE_SPREADS);
    this.maxBytes = Math.max(1024 * 1024, options?.maxBytes ?? MAX_REFLOW_CAPTURE_BYTES);
  }

  getEnvKey(): string {
    return this.envKey;
  }

  getSize(): number {
    return this.entries.size;
  }

  getTotalBytes(): number {
    return this.totalBytes;
  }

  has(envKey: string, spreadKey: string): boolean {
    return this.envKey === envKey && this.entries.has(spreadKey);
  }

  get(envKey: string, spreadKey: string): T | null {
    if (this.envKey !== envKey) {
      return null;
    }
    const existing = this.entries.get(spreadKey);
    if (!existing) {
      return null;
    }
    // Refresh LRU order.
    this.entries.delete(spreadKey);
    this.entries.set(spreadKey, existing);
    return existing.bitmap;
  }

  setEnvironment(envKey: string): void {
    if (this.envKey === envKey) {
      return;
    }
    this.clear();
    this.envKey = envKey;
  }

  pin(keys: Iterable<string>): void {
    for (const k of keys) {
      if (k) this.pinnedKeys.add(k);
    }
  }

  unpinAll(): void {
    this.pinnedKeys.clear();
  }

  put(envKey: string, spreadKey: string, bitmap: T): boolean {
    if (this.envKey !== envKey) {
      this.clear();
      this.envKey = envKey;
    }
    const bytes = estimateCaptureBitmapBytes(bitmap.width, bitmap.height);
    if (bytes > this.maxBytes) {
      bitmap.close();
      return false;
    }

    const old = this.entries.get(spreadKey);
    if (old) {
      this.entries.delete(spreadKey);
      this.totalBytes = Math.max(0, this.totalBytes - old.bytes);
      if (old.bitmap !== bitmap) {
        old.bitmap.close();
      }
    }

    this.entries.set(spreadKey, { key: spreadKey, bitmap, bytes });
    this.totalBytes += bytes;
    this.evictIfNeeded(spreadKey);
    return true;
  }

  clear(): void {
    this.pinnedKeys.clear();
    for (const entry of this.entries.values()) {
      try {
        entry.bitmap.close();
      } catch {
        // Ignore already-closed bitmaps.
      }
    }
    this.entries.clear();
    this.totalBytes = 0;
  }

  private evictIfNeeded(protectedKey: string): void {
    while (this.entries.size > this.maxSpreads || this.totalBytes > this.maxBytes) {
      let victimKey: string | null = null;
      for (const candidateKey of this.entries.keys()) {
        if (candidateKey === protectedKey || this.pinnedKeys.has(candidateKey)) {
          continue;
        }
        victimKey = candidateKey;
        break;
      }
      if (!victimKey) {
        // Fallback if only non-protected pinned entries exist and we're over byte cap.
        for (const candidateKey of this.entries.keys()) {
          if (candidateKey !== protectedKey) {
            victimKey = candidateKey;
            break;
          }
        }
      }
      if (!victimKey) {
        break;
      }
      const victim = this.entries.get(victimKey);
      this.entries.delete(victimKey);
      if (victim) {
        this.totalBytes = Math.max(0, this.totalBytes - victim.bytes);
        try {
          victim.bitmap.close();
        } catch {
          // Ignore already-closed bitmaps.
        }
      }
    }
  }
}

export interface ReflowOsCaptureEnsureResult {
  supported: boolean;
  physicalWidth: number;
  physicalHeight: number;
  generation: number;
  channelToken?: string;
}

export interface ReflowOsCaptureClient {
  captureSpread: (
    request: Omit<ReflowCaptureRenderRequest, "type" | "sessionToken" | "reqId"> & {
      dpr: number;
    },
    isCancelled: () => boolean
  ) => Promise<ImageBitmap | null>;
  isUnavailable: () => boolean;
  destroy: () => void;
}

export interface CreateReflowOsCaptureClientDeps {
  ensureHelper?: (args: {
    widthCss: number;
    heightCss: number;
    dpr: number;
  }) => Promise<ReflowOsCaptureEnsureResult>;
  capturePng?: (expectedGeneration: number) => Promise<ArrayBuffer>;
  destroyHelper?: () => Promise<void>;
  decodePng?: (bytes: ArrayBuffer) => Promise<ImageBitmap>;
  createChannel?: (name: string) => BroadcastChannel;
}

/**
 * Manages the lazy cloaked helper WebView2 lifecycle, BroadcastChannel rendering handshake,
 * raw binary `epub_capture_screenshot` PNG retrieval, and immediate teardown.
 */
export function createReflowOsCaptureClient(
  deps?: CreateReflowOsCaptureClientDeps
): ReflowOsCaptureClient {
  const ensureHelper =
    deps?.ensureHelper ??
    ((args) =>
      invoke<ReflowOsCaptureEnsureResult>("epub_capture_ensure", {
        widthCss: args.widthCss,
        heightCss: args.heightCss,
        dpr: args.dpr,
      }));
  const capturePng =
    deps?.capturePng ??
    ((expectedGeneration) =>
      invoke<ArrayBuffer>("epub_capture_screenshot", { expectedGeneration }));
  const destroyHelper =
    deps?.destroyHelper ?? (() => invoke<void>("epub_capture_destroy").catch(() => undefined));
  const decodePng =
    deps?.decodePng ??
    (async (bytes: ArrayBuffer) => {
      const blob = new Blob([bytes], { type: "image/png" });
      return createImageBitmap(blob);
    });

  const sessionToken =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `setsuha-cap-${Date.now()}-${Math.random().toString(36).slice(2)}`;

  let channel: BroadcastChannel | null = null;
  let activeChannelToken: string | null = null;
  let helperReady = false;
  let readyWaiters: Array<(ready: boolean) => void> = [];
  const renderWaiters = new Map<number, (ok: boolean) => void>();
  let nextReqId = 1;
  let permanentlyUnavailable = false;
  let destroyed = false;
  let activeGeneration = 0;
  let serialChain: Promise<unknown> = Promise.resolve();

  function resolveAllWaiters(ok: boolean): void {
    const rw = readyWaiters;
    readyWaiters = [];
    for (const resolve of rw) resolve(ok);
    const entries = Array.from(renderWaiters.values());
    renderWaiters.clear();
    for (const resolve of entries) resolve(ok);
  }

  function closeChannel(): void {
    if (!channel) return;
    try {
      channel.postMessage({ type: "clear", sessionToken } satisfies ReflowCaptureChannelMessage);
    } catch {
      // Ignore channel post errors during teardown.
    }
    try {
      channel.close();
    } catch {
      // Ignore channel close errors.
    }
    channel = null;
    activeChannelToken = null;
  }

  function ensureChannel(token?: string | null): BroadcastChannel | null {
    const normalizedToken = typeof token === "string" ? token.trim() : "";
    if (channel && activeChannelToken === normalizedToken) {
      return channel;
    }
    if (channel) {
      closeChannel();
      helperReady = false;
      resolveAllWaiters(false);
    }
    if (typeof BroadcastChannel === "undefined" && !deps?.createChannel) {
      return null;
    }
    const channelName = buildEpubCaptureChannelName(normalizedToken);
    try {
      const ch = deps?.createChannel
        ? deps.createChannel(channelName)
        : new BroadcastChannel(channelName);
      ch.onmessage = (event: MessageEvent<ReflowCaptureChannelMessage>) => {
        const msg = event.data;
        if (!msg || typeof msg !== "object") return;
        if (msg.type === "helper-ready") {
          if (msg.sessionToken && msg.sessionToken !== sessionToken) {
            return;
          }
          helperReady = true;
          const rw = readyWaiters;
          readyWaiters = [];
          for (const resolve of rw) resolve(true);
          return;
        }
        if (msg.type === "rendered" && msg.sessionToken === sessionToken) {
          const resolve = renderWaiters.get(msg.reqId);
          if (resolve) {
            renderWaiters.delete(msg.reqId);
            resolve(Boolean(msg.ok));
          }
        }
      };
      channel = ch;
      activeChannelToken = normalizedToken;
      return ch;
    } catch {
      return null;
    }
  }

  async function waitForHelperReady(ch: BroadcastChannel, isCancelled: () => boolean): Promise<boolean> {
    if (helperReady) return true;
    return new Promise<boolean>((resolve) => {
      let settled = false;
      const done = (ok: boolean) => {
        if (settled) return;
        settled = true;
        const idx = readyWaiters.indexOf(done);
        if (idx >= 0) {
          readyWaiters.splice(idx, 1);
        }
        globalThis.clearTimeout(timer);
        globalThis.clearInterval(pingInterval);
        resolve(ok);
      };
      readyWaiters.push(done);
      const sendPing = () => {
        if (destroyed || isCancelled()) {
          done(false);
          return;
        }
        try {
          ch.postMessage({ type: "ping", sessionToken } satisfies ReflowCaptureChannelMessage);
        } catch {
          done(false);
        }
      };
      const pingInterval = globalThis.setInterval(sendPing, 60);
      const timer = globalThis.setTimeout(() => done(false), CAPTURE_HANDSHAKE_TIMEOUT_MS);
      sendPing();
    });
  }

  async function renderInHelper(
    ch: BroadcastChannel,
    req: Omit<ReflowCaptureRenderRequest, "type" | "sessionToken" | "reqId">,
    isCancelled: () => boolean
  ): Promise<boolean> {
    const reqId = nextReqId++;
    return new Promise<boolean>((resolve) => {
      let settled = false;
      const done = (ok: boolean) => {
        if (settled) return;
        settled = true;
        globalThis.clearTimeout(timer);
        globalThis.clearTimeout(cancelPoll);
        renderWaiters.delete(reqId);
        resolve(ok);
      };
      renderWaiters.set(reqId, done);
      const timer = globalThis.setTimeout(() => done(false), CAPTURE_RENDER_TIMEOUT_MS);
      const checkCancel = () => {
        if (settled) return;
        if (isCancelled()) {
          done(false);
          return;
        }
        cancelPoll = globalThis.setTimeout(checkCancel, 40);
      };
      let cancelPoll = globalThis.setTimeout(checkCancel, 40);

      try {
        ch.postMessage({
          ...req,
          type: "render",
          sessionToken,
          reqId,
        } satisfies ReflowCaptureRenderRequest);
      } catch {
        done(false);
      }
    });
  }

  async function runCaptureOnce(
    request: Omit<ReflowCaptureRenderRequest, "type" | "sessionToken" | "reqId"> & {
      dpr: number;
    },
    isCancelled: () => boolean
  ): Promise<ImageBitmap | null> {
    if (destroyed || permanentlyUnavailable || isCancelled()) {
      return null;
    }
    if (typeof BroadcastChannel === "undefined" && !deps?.createChannel) {
      permanentlyUnavailable = true;
      return null;
    }

    let ensured: ReflowOsCaptureEnsureResult;
    try {
      ensured = await ensureHelper({
        widthCss: request.sheetWidth,
        heightCss: request.sheetHeight,
        dpr: request.dpr,
      });
    } catch {
      // Transient/cancellation errors must not permanently disable capture; only `supported: false` does.
      return null;
    }

    if (destroyed || isCancelled()) {
      return null;
    }
    if (ensured.supported === false) {
      permanentlyUnavailable = true;
      return null;
    }
    const ch = ensureChannel(ensured.channelToken);
    if (!ch) {
      return null;
    }
    if (ensured.generation !== activeGeneration) {
      activeGeneration = ensured.generation;
      helperReady = false;
    }
    if (destroyed || isCancelled()) {
      return null;
    }

    const ready = await waitForHelperReady(ch, () => destroyed || isCancelled());
    if (!ready || destroyed || isCancelled()) {
      return null;
    }

    const rendered = await renderInHelper(ch, request, () => destroyed || isCancelled());
    if (!rendered || destroyed || isCancelled()) {
      return null;
    }

    let pngBytes: ArrayBuffer;
    try {
      pngBytes = await capturePng(activeGeneration);
    } catch {
      return null;
    }
    if (!pngBytes || pngBytes.byteLength === 0 || destroyed || isCancelled()) {
      return null;
    }

    let bitmap: ImageBitmap;
    try {
      bitmap = await decodePng(pngBytes);
    } catch {
      return null;
    }

    if (destroyed || isCancelled() || bitmap.width <= 0 || bitmap.height <= 0) {
      try {
        bitmap.close();
      } catch {
        // Ignore already-closed bitmaps.
      }
      return null;
    }

    return bitmap;
  }

  function captureSpread(
    request: Omit<ReflowCaptureRenderRequest, "type" | "sessionToken" | "reqId"> & {
      dpr: number;
    },
    isCancelled: () => boolean
  ): Promise<ImageBitmap | null> {
    if (destroyed || permanentlyUnavailable || isCancelled()) {
      return Promise.resolve(null);
    }
    const task = serialChain.then(() => runCaptureOnce(request, isCancelled));
    serialChain = task.catch(() => undefined);
    return task;
  }

  function destroy(): void {
    destroyed = true;
    helperReady = false;
    activeGeneration = 0;
    resolveAllWaiters(false);
    closeChannel();
    void destroyHelper();
  }

  return {
    captureSpread,
    isUnavailable: () => permanentlyUnavailable,
    destroy,
  };
}
