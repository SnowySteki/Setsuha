import test from "node:test";
import assert from "node:assert/strict";
import { createVersionedJsonStore } from "../src/storage.ts";
import {
  computeBookKey,
  createProgressTracker,
  FINGERPRINT_SAMPLE_BYTES,
  PROGRESS_SCHEMA_VERSION,
  validateProgressStoreData,
} from "../src/progress.ts";
import {
  createDefaultAppSettings,
  createSettingsManager,
  SETTINGS_SCHEMA_VERSION,
  validateAppSettings,
} from "../src/settings.ts";

function createMemoryBackend(initialRaw = null) {
  let stored = initialRaw;
  let readCount = 0;
  let writeCount = 0;

  return {
    getReadCount: () => readCount,
    getWriteCount: () => writeCount,
    getStored: () => stored,
    setStored: (next) => {
      stored = next;
    },
    backend: {
      async read() {
        readCount += 1;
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

function makeVirtualBookSource({ size, modifiedMs, fill = 0x41, headByte, tailByte }) {
  const rangesRead = [];
  let totalBytesRead = 0;

  const source = {
    size,
    modifiedMs,
    async readSlice(start, end) {
      const clampedStart = Math.max(0, start);
      const clampedEnd = Math.min(size, end);
      rangesRead.push([clampedStart, clampedEnd]);
      const out = new Uint8Array(Math.max(0, clampedEnd - clampedStart));
      out.fill(fill);
      if (headByte !== undefined && clampedStart <= 10 && clampedEnd > 10) {
        out[10 - clampedStart] = headByte;
      }
      if (tailByte !== undefined && size > 10 && clampedStart <= size - 10 && clampedEnd > size - 10) {
        out[size - 10 - clampedStart] = tailByte;
      }
      totalBytesRead += out.length;
      return out;
    },
  };

  return {
    source,
    getTotalBytesRead: () => totalBytesRead,
    getRangesRead: () => rangesRead,
  };
}

test("createVersionedJsonStore handles missing, valid round-trip, corrupted, and versioned data", async () => {
  const mem = createMemoryBackend();
  const validate = (raw) => {
    if (typeof raw === "object" && raw !== null && typeof raw.theme === "string") {
      return { theme: raw.theme };
    }
    return null;
  };

  const store = createVersionedJsonStore({
    storeName: "settings",
    schemaVersion: 2,
    defaultValue: () => ({ theme: "light" }),
    validate,
    migrate: (oldVersion, raw) => {
      if (oldVersion === 1 && typeof raw === "object" && raw !== null && raw.dark === true) {
        return { theme: "dark" };
      }
      return null;
    },
    backend: mem.backend,
  });

  // 1. Missing store falls back to default.
  assert.deepEqual(await store.load(), {
    data: { theme: "light" },
    status: "missing",
  });

  // 2. Save + load round-trip.
  assert.equal(await store.save({ theme: "dark" }), true);
  assert.deepEqual(await store.load(), {
    data: { theme: "dark" },
    status: "loaded",
    foundVersion: 2,
  });

  // 3. Corrupted read from backend falls back safely.
  mem.setStored({ status: "corrupted" });
  assert.deepEqual(await store.load(), {
    data: { theme: "light" },
    status: "corrupted",
  });

  // 4. Valid JSON envelope with wrong payload shape falls back as corrupted.
  mem.setStored({ status: "loaded", schemaVersion: 2, data: { theme: 999 } });
  assert.deepEqual(await store.load(), {
    data: { theme: "light" },
    status: "corrupted",
    foundVersion: 2,
  });

  // 5. Older schema version migrates cleanly when `migrate` matches, or returns version_mismatch.
  mem.setStored({ status: "loaded", schemaVersion: 1, data: { dark: true } });
  assert.deepEqual(await store.load(), {
    data: { theme: "dark" },
    status: "migrated",
    foundVersion: 1,
  });

  mem.setStored({ status: "loaded", schemaVersion: 99, data: { theme: "future" } });
  assert.deepEqual(await store.load(), {
    data: { theme: "light" },
    status: "version_mismatch",
    foundVersion: 99,
  });

  // 6. Backend io_error or thrown IPC read error returns status: "io_error".
  mem.setStored({ status: "io_error" });
  assert.deepEqual(await store.load(), {
    data: { theme: "light" },
    status: "io_error",
  });

  const throwingStore = createVersionedJsonStore({
    storeName: "settings",
    schemaVersion: 1,
    defaultValue: () => ({ theme: "light" }),
    validate,
    backend: {
      async read() {
        throw new Error("IPC failed");
      },
      async write() {},
    },
  });
  assert.deepEqual(await throwingStore.load(), {
    data: { theme: "light" },
    status: "io_error",
  });
});

test("createVersionedJsonStore serializes overlapping save() calls in order", async () => {
  const writtenThemes = [];
  let releaseFirstWrite;
  const firstWriteGate = new Promise((resolve) => {
    releaseFirstWrite = resolve;
  });

  const store = createVersionedJsonStore({
    storeName: "settings",
    schemaVersion: 1,
    defaultValue: () => ({ theme: "light" }),
    validate: (raw) => (raw && typeof raw.theme === "string" ? { theme: raw.theme } : null),
    backend: {
      async read() {
        return { status: "missing" };
      },
      async write(_store, _ver, data) {
        if (writtenThemes.length === 0) {
          await firstWriteGate;
        }
        writtenThemes.push(data.theme);
      },
    },
  });

  const p1 = store.save({ theme: "first" });
  const p2 = store.save({ theme: "second" });
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepEqual(writtenThemes, []);

  releaseFirstWrite();
  assert.deepEqual(await Promise.all([p1, p2]), [true, true]);
  assert.deepEqual(writtenThemes, ["first", "second"]);
});

test("computeBookKey identifies 500 MB books from <= 128 KB head/tail samples and detects edits", async () => {
  const size500Mb = 500 * 1024 * 1024;
  const mtimeMs = 1_760_000_000_123;

  const bookA = makeVirtualBookSource({
    size: size500Mb,
    modifiedMs: mtimeMs,
    headByte: 0x01,
    tailByte: 0x02,
  });
  const bookASameSecond = makeVirtualBookSource({
    size: size500Mb,
    modifiedMs: mtimeMs + 400, // same whole second
    headByte: 0x01,
    tailByte: 0x02,
  });

  const keyA = await computeBookKey(bookA.source);
  const keyASameSecond = await computeBookKey(bookASameSecond.source);
  assert.equal(keyA, keyASameSecond);
  assert.ok(keyA.startsWith(`v1:${size500Mb}:1760000000:`));

  // Verify only head and tail windows (<= 128 KB total) were read, never the middle 500 MB.
  assert.equal(bookA.getTotalBytesRead(), 2 * FINGERPRINT_SAMPLE_BYTES);
  assert.deepEqual(bookA.getRangesRead(), [
    [0, FINGERPRINT_SAMPLE_BYTES],
    [size500Mb - FINGERPRINT_SAMPLE_BYTES, size500Mb],
  ]);

  const diffSize = makeVirtualBookSource({
    size: size500Mb + 1,
    modifiedMs: mtimeMs,
    headByte: 0x01,
    tailByte: 0x02,
  });
  const diffTime = makeVirtualBookSource({
    size: size500Mb,
    modifiedMs: mtimeMs + 2000,
    headByte: 0x01,
    tailByte: 0x02,
  });
  const diffHead = makeVirtualBookSource({
    size: size500Mb,
    modifiedMs: mtimeMs,
    headByte: 0x99,
    tailByte: 0x02,
  });
  const diffTail = makeVirtualBookSource({
    size: size500Mb,
    modifiedMs: mtimeMs,
    headByte: 0x01,
    tailByte: 0x88,
  });

  assert.notEqual(await computeBookKey(diffSize.source), keyA);
  assert.notEqual(await computeBookKey(diffTime.source), keyA);
  assert.notEqual(await computeBookKey(diffHead.source), keyA);
  assert.notEqual(await computeBookKey(diffTail.source), keyA);
});

test("progress tracker saves/restores all formats, recovers from partial corruption, debounces, merges windows, and prunes", async () => {
  const mem = createMemoryBackend({
    status: "loaded",
    schemaVersion: PROGRESS_SCHEMA_VERSION,
    data: {
      books: {
        valid_pdf: { position: { format: "pdf", pageIndex: 14 }, updatedAt: 100 },
        bad_entry: { position: { format: "pdf", pageIndex: -5 }, updatedAt: 200 },
        bad_format: { position: { format: "unknown", pageIndex: 3 }, updatedAt: 300 },
      },
    },
  });

  // 1. Validate drops malformed individual entries while preserving valid ones.
  const validated = validateProgressStoreData(mem.backend ? mem.getStored().data : null);
  assert.deepEqual(Object.keys(validated.books), ["valid_pdf"]);

  let clock = 1000;
  const trackerA = createProgressTracker({
    backend: mem.backend,
    debounceMs: 30,
    maxEntries: 3,
    now: () => ++clock,
  });
  const trackerB = createProgressTracker({
    backend: mem.backend,
    debounceMs: 30,
    maxEntries: 3,
    now: () => ++clock,
  });

  assert.deepEqual(await trackerA.getSavedPosition("valid_pdf"), {
    format: "pdf",
    pageIndex: 14,
  });
  assert.equal(await trackerA.getSavedPosition("bad_entry"), null);

  // 2. Rapid flips debounce into a single disk write.
  const writesBefore = mem.getWriteCount();
  trackerA.recordPosition("comic_1", { format: "cbz", pageIndex: 1 });
  trackerA.recordPosition("comic_1", { format: "cbz", pageIndex: 2 });
  trackerA.recordPosition("comic_1", { format: "cbz", pageIndex: 7 });
  assert.equal(mem.getWriteCount(), writesBefore);
  assert.equal(await trackerA.flush(), true);
  assert.equal(mem.getWriteCount(), writesBefore + 1);
  assert.deepEqual(await trackerA.getSavedPosition("comic_1"), { format: "cbz", pageIndex: 7 });

  // 3. Second tracker merges without overwriting `comic_1`, saving both EPUB kinds too.
  trackerB.recordPosition("fxl_epub", { format: "epub-fixed", pageIndex: 42 });
  assert.equal(await trackerB.flush(), true);

  trackerA.recordPosition("reflow_epub", {
    format: "epub-reflow",
    cfi: "epubcfi(/6/12!/4/2/14/1:18)",
    sectionIndex: 5,
    sectionProgress: 0.625,
  });
  assert.equal(await trackerA.flush(), true);

  // `maxEntries = 3`: oldest (`valid_pdf`) was evicted, newest 3 remain across both trackers.
  assert.equal(await trackerB.getSavedPosition("valid_pdf"), null);
  assert.deepEqual(await trackerB.getSavedPosition("comic_1"), { format: "cbz", pageIndex: 7 });
  assert.deepEqual(await trackerB.getSavedPosition("fxl_epub"), {
    format: "epub-fixed",
    pageIndex: 42,
  });
  assert.deepEqual(await trackerB.getSavedPosition("reflow_epub"), {
    format: "epub-reflow",
    cfi: "epubcfi(/6/12!/4/2/14/1:18)",
    sectionIndex: 5,
    sectionProgress: 0.625,
  });

  // 4. Debounce timer fires automatically without manual flush.
  trackerA.recordPosition("comic_1", { format: "cbz", pageIndex: 11 });
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.deepEqual(await trackerB.getSavedPosition("comic_1"), { format: "cbz", pageIndex: 11 });

  // 5. Corrupted progress.json on disk recovers safely without crashing.
  mem.setStored({ status: "corrupted" });
  assert.equal(await trackerA.getSavedPosition("comic_1"), null);
  assert.equal(trackerA.getLastLoadStatus(), "corrupted");
});

test("settings manager restores and persists spreadMode while preserving window size and recovering from corruption", async () => {
  const mem = createMemoryBackend();
  const manager = createSettingsManager({ backend: mem.backend });

  // 1. Missing settings.json falls back to defaults (system theme, 100% EPUB font, Mica, auto view).
  assert.deepEqual(await manager.load(), createDefaultAppSettings());

  // 2. Saving spreadMode preserves existing `window` bounds saved by Rust.
  mem.setStored({
    status: "loaded",
    schemaVersion: SETTINGS_SCHEMA_VERSION,
    data: {
      twoPageMode: false,
      window: { width: 1400, height: 900, maximized: true },
    },
  });
  assert.equal(await manager.saveSpreadMode("double"), true);
  assert.deepEqual(await manager.load(), {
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
    window: { width: 1400, height: 900, maximized: true },
  });

  // 3. Corrupted settings.json recovers safely to default.
  mem.setStored({ status: "corrupted" });
  assert.deepEqual(await manager.load(), createDefaultAppSettings());
  assert.equal(validateAppSettings(["not-an-object"]), null);
});

test("progress tracker persists separateCover per book without changing other files", async () => {
  const mem = createMemoryBackend();
  let clock = 100;
  const tracker = createProgressTracker({
    backend: mem.backend,
    debounceMs: 10,
    now: () => ++clock,
  });

  // Legacy saved positions without `separateCover` load cleanly without inventing a field.
  mem.setStored({
    status: "loaded",
    schemaVersion: PROGRESS_SCHEMA_VERSION,
    data: {
      books: {
        legacy_pdf: { position: { format: "pdf", pageIndex: 4 }, updatedAt: 50 },
      },
    },
  });
  assert.deepEqual(await tracker.getSavedPosition("legacy_pdf"), {
    format: "pdf",
    pageIndex: 4,
  });

  // Toggling `separateCover` on the same `pageIndex` still triggers a save and persists per file.
  tracker.recordPosition("book_a", { format: "cbz", pageIndex: 0, separateCover: true });
  assert.equal(await tracker.flush(), true);
  tracker.recordPosition("book_a", { format: "cbz", pageIndex: 0, separateCover: false });
  assert.equal(await tracker.flush(), true);

  tracker.recordPosition("book_b", { format: "pdf", pageIndex: 2, separateCover: true });
  assert.equal(await tracker.flush(), true);

  assert.deepEqual(await tracker.getSavedPosition("book_a"), {
    format: "cbz",
    pageIndex: 0,
    separateCover: false,
  });
  assert.deepEqual(await tracker.getSavedPosition("book_b"), {
    format: "pdf",
    pageIndex: 2,
    separateCover: true,
  });

  // Invalid non-boolean `separateCover` values are safely ignored on load.
  assert.deepEqual(
    validateProgressStoreData({
      books: {
        bad_cover_flag: {
          position: { format: "pdf", pageIndex: 1, separateCover: "yes" },
          updatedAt: 10,
        },
      },
    })?.books.bad_cover_flag.position,
    { format: "pdf", pageIndex: 1 }
  );
});

test("progress tracker preserves pending updates and skips disk writes on io_error or version_mismatch", async () => {
  const initialStored = {
    status: "loaded",
    schemaVersion: PROGRESS_SCHEMA_VERSION,
    data: {
      books: {
        existing_book: { position: { format: "pdf", pageIndex: 3 }, updatedAt: 10 },
      },
    },
  };
  const mem = createMemoryBackend({ status: "io_error" });
  let clock = 500;
  const tracker = createProgressTracker({
    backend: mem.backend,
    debounceMs: 60_000,
    now: () => ++clock,
  });

  tracker.recordPosition("new_book", { format: "cbz", pageIndex: 8 });
  assert.equal(await tracker.flush(), false);
  assert.equal(tracker.getLastLoadStatus(), "io_error");
  assert.equal(mem.getWriteCount(), 0);

  // Future schema version also aborts flush without overwriting disk.
  const futureStored = {
    status: "loaded",
    schemaVersion: PROGRESS_SCHEMA_VERSION + 1,
    data: { books: { future_book: { position: { format: "pdf", pageIndex: 99 }, updatedAt: 1 } } },
  };
  mem.setStored(futureStored);
  assert.equal(await tracker.flush(), false);
  assert.equal(tracker.getLastLoadStatus(), "version_mismatch");
  assert.equal(mem.getWriteCount(), 0);
  assert.deepEqual(mem.getStored(), futureStored);

  // Once the transient error clears, the still-queued update flushes and merges cleanly.
  mem.setStored(initialStored);
  assert.equal(await tracker.flush(), true);
  assert.equal(mem.getWriteCount(), 1);
  assert.deepEqual(await tracker.getSavedPosition("existing_book"), { format: "pdf", pageIndex: 3 });
  assert.deepEqual(await tracker.getSavedPosition("new_book"), { format: "cbz", pageIndex: 8 });
});

test("progress tracker persists per-book CBZ readingDirection and drops invalid values", async () => {
  const mem = createMemoryBackend();
  let clock = 200;
  const tracker = createProgressTracker({
    backend: mem.backend,
    debounceMs: 10,
    now: () => ++clock,
  });

  tracker.recordPosition("manga_vol1", {
    format: "cbz",
    pageIndex: 4,
    separateCover: true,
    readingDirection: "rtl",
  });
  assert.equal(await tracker.flush(), true);

  // Flipping direction on the exact same page index must persist cleanly.
  tracker.recordPosition("manga_vol1", {
    format: "cbz",
    pageIndex: 4,
    separateCover: true,
    readingDirection: "ltr",
  });
  assert.equal(await tracker.flush(), true);

  tracker.recordPosition("manga_vol2", {
    format: "cbz",
    pageIndex: 0,
    readingDirection: "rtl",
  });
  assert.equal(await tracker.flush(), true);

  assert.deepEqual(await tracker.getSavedPosition("manga_vol1"), {
    format: "cbz",
    pageIndex: 4,
    separateCover: true,
    readingDirection: "ltr",
  });
  assert.deepEqual(await tracker.getSavedPosition("manga_vol2"), {
    format: "cbz",
    pageIndex: 0,
    readingDirection: "rtl",
  });

  assert.deepEqual(
    validateProgressStoreData({
      books: {
        bad_dir: {
          position: { format: "cbz", pageIndex: 2, readingDirection: "ttb" },
          updatedAt: 10,
        },
      },
    })?.books.bad_dir.position,
    { format: "cbz", pageIndex: 2 }
  );
});
