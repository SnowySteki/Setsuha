// Per-book reading progress identification and debounced persistence.
// Books are identified by byte size + modified timestamp (seconds) + a fast
// partial fingerprint of only the first and last 64 KB so huge books never stall.

import type { BookSource } from "./book-inspect.ts";
import { isReadingDirection, type ReadingDirection } from "./spread.ts";
import {
  createVersionedJsonStore,
  type StorageBackend,
  type StorageLoadStatus,
} from "./storage.ts";

export const PROGRESS_SCHEMA_VERSION = 1;
export const FINGERPRINT_SAMPLE_BYTES = 64 * 1024;
export const MAX_PROGRESS_ENTRIES = 500;
export const DEFAULT_SAVE_DEBOUNCE_MS = 250;

export type BookProgressPosition =
  | {
      format: "pdf";
      pageIndex: number;
      separateCover?: boolean;
    }
  | {
      format: "cbz";
      pageIndex: number;
      separateCover?: boolean;
      readingDirection?: ReadingDirection;
    }
  | {
      format: "epub-fixed";
      pageIndex: number;
    }
  | {
      format: "epub-reflow";
      cfi: string;
      sectionIndex: number;
      sectionProgress: number;
    };

export interface BookProgressEntry {
  position: BookProgressPosition;
  updatedAt: number;
}

export interface ProgressStoreData {
  books: Record<string, BookProgressEntry>;
}

export interface ProgressTrackerOptions {
  backend?: StorageBackend;
  debounceMs?: number;
  maxEntries?: number;
  now?: () => number;
}

export interface ProgressTracker {
  getSavedPosition: (bookKey: string) => Promise<BookProgressPosition | null>;
  recordPosition: (bookKey: string, position: BookProgressPosition) => void;
  flush: () => Promise<boolean>;
  getLastLoadStatus: () => StorageLoadStatus | null;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function bytesToHex(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 1) {
    out += bytes[i].toString(16).padStart(2, "0");
  }
  return out;
}

function fallbackHash128Hex(bytes: Uint8Array): string {
  const lanes = new Uint32Array([0x811c9dc5, 0x9e3779b9, 0x85ebca6b, 0xc2b2ae35]);
  const primes = [0x01000193, 0x85ebca77, 0xc2b2ae3d, 0x27d4eb2f];
  for (let i = 0; i < bytes.length; i += 1) {
    const b = bytes[i];
    for (let lane = 0; lane < 4; lane += 1) {
      lanes[lane] ^= b ^ ((i + lane * 31) & 0xff);
      lanes[lane] = Math.imul(lanes[lane], primes[lane]) >>> 0;
    }
  }
  let out = "";
  for (let lane = 0; lane < 4; lane += 1) {
    out += lanes[lane].toString(16).padStart(8, "0");
  }
  return out;
}

/** Normalizes `lastModified` milliseconds to whole seconds so minor FS jitter stays stable. */
export function normalizeModifiedSeconds(modifiedMs?: number): number {
  if (typeof modifiedMs !== "number" || !Number.isFinite(modifiedMs) || modifiedMs <= 0) {
    return 0;
  }
  return Math.floor(modifiedMs / 1000);
}

/** Computes a fast 128-bit partial fingerprint from size + first 64 KB + last 64 KB only. */
export async function computePartialFingerprintHex(
  source: Pick<BookSource, "size" | "readSlice">
): Promise<string> {
  const fileSize = Number.isFinite(source.size) && source.size > 0 ? Math.floor(source.size) : 0;
  const headEnd = Math.min(FINGERPRINT_SAMPLE_BYTES, fileSize);
  const head = headEnd > 0 ? await source.readSlice(0, headEnd) : new Uint8Array(0);

  let tail: Uint8Array = new Uint8Array(0);
  if (fileSize > FINGERPRINT_SAMPLE_BYTES) {
    const tailLen = Math.min(FINGERPRINT_SAMPLE_BYTES, fileSize - FINGERPRINT_SAMPLE_BYTES);
    if (tailLen > 0) {
      tail = await source.readSlice(fileSize - tailLen, fileSize);
    }
  }

  const sampleBuffer = new ArrayBuffer(8 + head.length + tail.length);
  const sample = new Uint8Array(sampleBuffer);
  const view = new DataView(sampleBuffer);
  view.setUint32(0, fileSize >>> 0, true);
  view.setUint32(4, Math.floor(fileSize / 0x1_0000_0000) >>> 0, true);
  sample.set(head, 8);
  sample.set(tail, 8 + head.length);

  if (globalThis.crypto?.subtle?.digest) {
    try {
      const digest = await globalThis.crypto.subtle.digest("SHA-256", sampleBuffer);
      return bytesToHex(new Uint8Array(digest, 0, 16));
    } catch {
      // Fall back cleanly if subtle crypto is unavailable in an environment.
    }
  }

  return fallbackHash128Hex(sample);
}

/** Builds a stable per-book storage key using size, modified second, and partial fingerprint. */
export async function computeBookKey(
  source: Pick<BookSource, "size" | "modifiedMs" | "readSlice">
): Promise<string> {
  const safeSize = Number.isFinite(source.size) && source.size > 0 ? Math.floor(source.size) : 0;
  const mtimeSec = normalizeModifiedSeconds(source.modifiedMs);
  const fingerprintHex = await computePartialFingerprintHex(source);
  return `v1:${safeSize}:${mtimeSec}:${fingerprintHex}`;
}

/** Validates a persisted reading position for any supported format. */
export function validateBookProgressPosition(raw: unknown): BookProgressPosition | null {
  if (!isPlainObject(raw) || typeof raw.format !== "string") {
    return null;
  }

  switch (raw.format) {
    case "pdf": {
      if (typeof raw.pageIndex !== "number" || !Number.isInteger(raw.pageIndex) || raw.pageIndex < 0) {
        return null;
      }
      return {
        format: "pdf",
        pageIndex: raw.pageIndex,
        ...(typeof raw.separateCover === "boolean" ? { separateCover: raw.separateCover } : {}),
      };
    }
    case "cbz": {
      if (typeof raw.pageIndex !== "number" || !Number.isInteger(raw.pageIndex) || raw.pageIndex < 0) {
        return null;
      }
      return {
        format: "cbz",
        pageIndex: raw.pageIndex,
        ...(typeof raw.separateCover === "boolean" ? { separateCover: raw.separateCover } : {}),
        ...(isReadingDirection(raw.readingDirection)
          ? { readingDirection: raw.readingDirection }
          : {}),
      };
    }
    case "epub-fixed": {
      if (typeof raw.pageIndex !== "number" || !Number.isInteger(raw.pageIndex) || raw.pageIndex < 0) {
        return null;
      }
      return {
        format: raw.format,
        pageIndex: raw.pageIndex,
      };
    }
    case "epub-reflow": {
      if (typeof raw.cfi !== "string") {
        return null;
      }
      if (
        typeof raw.sectionIndex !== "number" ||
        !Number.isInteger(raw.sectionIndex) ||
        raw.sectionIndex < 0
      ) {
        return null;
      }
      if (typeof raw.sectionProgress !== "number" || !Number.isFinite(raw.sectionProgress)) {
        return null;
      }
      const cfi = raw.cfi.trim();
      const clampedProgress = Math.max(0, Math.min(1, raw.sectionProgress));
      return {
        format: "epub-reflow",
        cfi,
        sectionIndex: raw.sectionIndex,
        sectionProgress: clampedProgress,
      };
    }
    default:
      return null;
  }
}

/** Keeps at most `maxEntries` book entries sorted by most recent `updatedAt`. */
export function pruneProgressEntries(
  books: Record<string, BookProgressEntry>,
  maxEntries = MAX_PROGRESS_ENTRIES
): Record<string, BookProgressEntry> {
  const entries = Object.entries(books);
  if (entries.length <= maxEntries) {
    return { ...books };
  }
  entries.sort((a, b) => b[1].updatedAt - a[1].updatedAt || a[0].localeCompare(b[0]));
  const pruned: Record<string, BookProgressEntry> = {};
  for (let i = 0; i < Math.max(0, maxEntries) && i < entries.length; i += 1) {
    pruned[entries[i][0]] = entries[i][1];
  }
  return pruned;
}

/** Validates loaded `progress.json` data, skipping malformed book entries while keeping valid ones. */
export function validateProgressStoreData(raw: unknown): ProgressStoreData | null {
  if (!isPlainObject(raw) || !isPlainObject(raw.books)) {
    return null;
  }

  const validBooks: Record<string, BookProgressEntry> = {};
  for (const [bookKey, entry] of Object.entries(raw.books)) {
    if (!bookKey || !isPlainObject(entry)) {
      continue;
    }
    const position = validateBookProgressPosition(entry.position);
    if (!position) {
      continue;
    }
    const updatedAt =
      typeof entry.updatedAt === "number" && Number.isFinite(entry.updatedAt) && entry.updatedAt >= 0
        ? Math.floor(entry.updatedAt)
        : 0;
    validBooks[bookKey] = { position, updatedAt };
  }

  return {
    books: pruneProgressEntries(validBooks, MAX_PROGRESS_ENTRIES),
  };
}

function serializePosition(position: BookProgressPosition): string {
  switch (position.format) {
    case "pdf":
      return `pdf:${position.pageIndex}:${position.separateCover === undefined ? "d" : position.separateCover ? "1" : "0"}`;
    case "cbz":
      return `cbz:${position.pageIndex}:${position.separateCover === undefined ? "d" : position.separateCover ? "1" : "0"}:${position.readingDirection ?? "d"}`;
    case "epub-fixed":
      return `${position.format}:${position.pageIndex}`;
    case "epub-reflow":
      return `${position.format}:${position.sectionIndex}:${position.sectionProgress.toFixed(6)}:${position.cfi}`;
  }
}

/** Creates a debounced, multi-window-safe progress tracker backed by versioned JSON storage. */
export function createProgressTracker(options: ProgressTrackerOptions = {}): ProgressTracker {
  const debounceMs = Math.max(0, options.debounceMs ?? DEFAULT_SAVE_DEBOUNCE_MS);
  const maxEntries = Math.max(1, options.maxEntries ?? MAX_PROGRESS_ENTRIES);
  const now = options.now ?? Date.now;

  const store = createVersionedJsonStore<ProgressStoreData>({
    storeName: "progress",
    schemaVersion: PROGRESS_SCHEMA_VERSION,
    defaultValue: () => ({ books: {} }),
    validate: validateProgressStoreData,
    backend: options.backend,
  });

  const pendingUpdates = new Map<string, BookProgressEntry>();
  const lastKnownPositions = new Map<string, string>();
  let debounceTimer: ReturnType<typeof setTimeout> | null = null;
  let activeFlush: Promise<boolean> | null = null;
  let lastLoadStatus: StorageLoadStatus | null = null;

  function clearDebounceTimer(): void {
    if (debounceTimer !== null) {
      clearTimeout(debounceTimer);
      debounceTimer = null;
    }
  }

  async function flushOnce(): Promise<boolean> {
    if (pendingUpdates.size === 0) {
      return true;
    }

    const snapshot = new Map(pendingUpdates);
    pendingUpdates.clear();

    const loaded = await store.load();
    lastLoadStatus = loaded.status;

    if (loaded.status === "io_error" || loaded.status === "version_mismatch") {
      for (const [bookKey, entry] of snapshot.entries()) {
        if (!pendingUpdates.has(bookKey)) {
          pendingUpdates.set(bookKey, entry);
        }
      }
      return false;
    }

    const merged: Record<string, BookProgressEntry> = { ...loaded.data.books };
    for (const [bookKey, entry] of snapshot.entries()) {
      const existing = merged[bookKey];
      if (!existing || entry.updatedAt >= existing.updatedAt) {
        merged[bookKey] = entry;
      }
    }

    const pruned = pruneProgressEntries(merged, maxEntries);
    const saved = await store.save({ books: pruned });

    if (!saved) {
      // Re-queue failed entries unless the user already moved to a newer position while saving.
      for (const [bookKey, entry] of snapshot.entries()) {
        if (!pendingUpdates.has(bookKey)) {
          pendingUpdates.set(bookKey, entry);
        }
      }
    }

    return saved;
  }

  async function flush(): Promise<boolean> {
    clearDebounceTimer();
    if (activeFlush) {
      return activeFlush;
    }

    activeFlush = (async () => {
      let allSaved = true;
      while (pendingUpdates.size > 0) {
        const ok = await flushOnce();
        if (!ok) {
          allSaved = false;
          break;
        }
      }
      return allSaved;
    })();

    try {
      return await activeFlush;
    } finally {
      activeFlush = null;
    }
  }

  async function getSavedPosition(bookKey: string): Promise<BookProgressPosition | null> {
    const pending = pendingUpdates.get(bookKey);
    if (pending) {
      return pending.position;
    }

    const loaded = await store.load();
    lastLoadStatus = loaded.status;

    const entry = loaded.data.books[bookKey];
    if (!entry) {
      return null;
    }

    lastKnownPositions.set(bookKey, serializePosition(entry.position));
    return entry.position;
  }

  function recordPosition(bookKey: string, position: BookProgressPosition): void {
    const validated = validateBookProgressPosition(position);
    if (!bookKey || !validated) {
      return;
    }

    const serialized = serializePosition(validated);
    if (lastKnownPositions.get(bookKey) === serialized) {
      return;
    }

    lastKnownPositions.set(bookKey, serialized);
    pendingUpdates.set(bookKey, {
      position: validated,
      updatedAt: Math.max(0, Math.floor(now())),
    });

    clearDebounceTimer();
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      void flush();
    }, debounceMs);
  }

  return {
    getSavedPosition,
    recordPosition,
    flush,
    getLastLoadStatus: () => lastLoadStatus,
  };
}

const defaultTracker = createProgressTracker();
let persistenceListenersWired = false;

export function getSavedBookProgress(bookKey: string): Promise<BookProgressPosition | null> {
  return defaultTracker.getSavedPosition(bookKey);
}

export function recordBookProgress(bookKey: string, position: BookProgressPosition): void {
  defaultTracker.recordPosition(bookKey, position);
}

export function flushProgressSave(): Promise<boolean> {
  return defaultTracker.flush();
}

/** Flushes any unsaved reading position when hiding or closing the app window. */
export function initProgressPersistence(): void {
  if (persistenceListenersWired || typeof window === "undefined") {
    return;
  }
  persistenceListenersWired = true;

  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) {
        void flushProgressSave();
      }
    });
  }
  window.addEventListener("pagehide", () => {
    void flushProgressSave();
  });
  window.addEventListener("beforeunload", () => {
    void flushProgressSave();
  });
}
