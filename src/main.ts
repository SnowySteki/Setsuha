import { invoke } from "@tauri-apps/api/core";
import {
  adoptFileToCurrentRealm,
  inspectBookSource,
  type BookFormat,
  type BookSource,
} from "./book-inspect";
import { closeCbz, initCbzViewer, openCbzFile, openStartupCbz, type OpenCbzOptions } from "./cbz";
import {
  closeEpub,
  initEpubViewer,
  openEpubFile,
  openStartupEpub,
  type OpenEpubOptions,
} from "./epub";
import { closeContextMenu, initContextMenu } from "./context-menu";
import { createIconElement, initIcons } from "./icons";
import { closePdf, initPdfViewer, openPdfFile, openStartupPdf, type OpenPdfOptions } from "./pdf";
import {
  computeBookKey,
  flushProgressSave,
  getSavedBookProgress,
  initProgressPersistence,
  recordBookProgress,
  type BookProgressPosition,
} from "./progress";
import { isEditableTarget } from "./reader-utils";
import { clearActiveSearch, initSearchBar } from "./search";
import { initAppSettings, openSettingsSidebar } from "./settings";
import { clearActiveThumbnails, initThumbnailNavigator } from "./thumbnails";
import { initTitlebar } from "./titlebar";
import { clearActiveToc, initTocSidebar } from "./toc";
import { initTooltips } from "./tooltip";

export type { BookFormat, BookSource };

interface StartupFileInfo {
  name: string;
  size: number;
  modifiedMs?: number | null;
  error?: string | null;
}

interface OpenBookContext {
  savedPosition: BookProgressPosition | null;
  onPositionChange: (position: BookProgressPosition) => void;
  onBeforeRender: () => void;
  onDragFileEnter?: () => void;
  onDropFile?: (file: File) => void;
}

interface FormatOpener {
  openingMessage: string;
  errorTitle: string;
  openStartup: (context: OpenBookContext) => Promise<unknown>;
  openFile: (file: File, context: OpenBookContext) => Promise<unknown>;
}

function buildPdfOpenOptions(ctx: OpenBookContext): OpenPdfOptions {
  return {
    initialPageIndex: ctx.savedPosition?.format === "pdf" ? ctx.savedPosition.pageIndex : undefined,
    initialSeparateCover:
      ctx.savedPosition?.format === "pdf" ? ctx.savedPosition.separateCover : undefined,
    onPositionChange: (pageIndex, separateCover) =>
      ctx.onPositionChange({
        format: "pdf",
        pageIndex,
        ...(typeof separateCover === "boolean" ? { separateCover } : {}),
      }),
    onBeforeRender: ctx.onBeforeRender,
  };
}

function buildEpubOpenOptions(ctx: OpenBookContext): OpenEpubOptions {
  const initialPosition =
    ctx.savedPosition?.format === "epub-fixed" || ctx.savedPosition?.format === "epub-reflow"
      ? ctx.savedPosition
      : null;
  return {
    initialPosition,
    onPositionChange: (position) => ctx.onPositionChange(position),
    onBeforeRender: ctx.onBeforeRender,
    onDragFileEnter: ctx.onDragFileEnter,
    onDropFile: ctx.onDropFile,
  };
}

function buildCbzOpenOptions(ctx: OpenBookContext): OpenCbzOptions {
  return {
    initialPageIndex: ctx.savedPosition?.format === "cbz" ? ctx.savedPosition.pageIndex : undefined,
    initialSeparateCover:
      ctx.savedPosition?.format === "cbz" ? ctx.savedPosition.separateCover : undefined,
    initialReadingDirection:
      ctx.savedPosition?.format === "cbz" ? ctx.savedPosition.readingDirection : undefined,
    onPositionChange: (pageIndex, separateCover, readingDirection) =>
      ctx.onPositionChange({
        format: "cbz",
        pageIndex,
        ...(typeof separateCover === "boolean" ? { separateCover } : {}),
        ...(readingDirection ? { readingDirection } : {}),
      }),
    onBeforeRender: ctx.onBeforeRender,
  };
}

const FORMAT_OPENERS: Record<BookFormat, FormatOpener> = {
  pdf: {
    openingMessage: "Opening PDF…",
    errorTitle: "Could not open PDF",
    openStartup: (ctx) => openStartupPdf(buildPdfOpenOptions(ctx)),
    openFile: (file, ctx) => openPdfFile(file, buildPdfOpenOptions(ctx)),
  },
  epub: {
    openingMessage: "Opening EPUB…",
    errorTitle: "Could not open EPUB",
    openStartup: (ctx) => openStartupEpub(buildEpubOpenOptions(ctx)),
    openFile: (file, ctx) => openEpubFile(file, buildEpubOpenOptions(ctx)),
  },
  cbz: {
    openingMessage: "Opening CBZ…",
    errorTitle: "Could not open CBZ",
    openStartup: (ctx) => openStartupCbz(buildCbzOpenOptions(ctx)),
    openFile: (file, ctx) => openCbzFile(file, buildCbzOpenOptions(ctx)),
  },
};

const openFileBtn = document.getElementById("open-file-btn") as HTMLButtonElement | null;
const fileInput = document.getElementById("file-input") as HTMLInputElement | null;
const fileBadgeEl = document.getElementById("file-badge");
const fileNameEl = document.getElementById("file-name");
const readingAreaEl = document.getElementById("reading-area");
const readerCardEl = document.getElementById("reader-card");
const readerFormatEl = document.getElementById("reader-format");
const readerTitleEl = document.getElementById("reader-title");
const readerMessageEl = document.getElementById("reader-message");
const readerMetaEl = document.getElementById("reader-meta");
const dropOverlayEl = document.getElementById("drop-overlay");

let activeFileRequest = 0;
let dragDepth = 0;

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb.toFixed(1)} MB`;
  return `${(mb / 1024).toFixed(2)} GB`;
}

function fileToBookSource(file: File): BookSource {
  return {
    name: file.name,
    size: file.size,
    modifiedMs: file.lastModified,
    file,
    readSlice: async (start, end) => {
      const buffer = await file.slice(start, end).arrayBuffer();
      return new Uint8Array(buffer);
    },
  };
}

function startupInfoToBookSource(info: StartupFileInfo): BookSource {
  return {
    name: info.name,
    size: info.size,
    modifiedMs: info.modifiedMs ?? undefined,
    isStartup: true,
    readSlice: async (start, end) => {
      const buffer = await invoke<ArrayBuffer>("read_startup_file_slice", { start, end });
      return new Uint8Array(buffer);
    },
  };
}

function nextPaintedFrame(): Promise<void> {
  return new Promise((resolve) => {
    requestAnimationFrame(() => window.setTimeout(resolve, 0));
  });
}

function setDropOverlayVisible(visible: boolean): void {
  document.body.classList.toggle("is-file-dragging", visible);
  if (dropOverlayEl) {
    dropOverlayEl.hidden = !visible;
  }
}

function activateDropOverlay(): void {
  dragDepth = Math.max(dragDepth, 1);
  setDropOverlayVisible(true);
}

function resetDropOverlay(): void {
  dragDepth = 0;
  setDropOverlayVisible(false);
}

function setReadingMode(active: boolean): void {
  readingAreaEl?.classList.toggle("is-reading", active);
  if (readerCardEl) {
    readerCardEl.hidden = active;
  }
}

function setFileHeader(source: BookSource, format?: BookFormat): void {
  if (fileBadgeEl) {
    if (format) {
      fileBadgeEl.textContent = format.toUpperCase();
      fileBadgeEl.hidden = false;
    } else {
      fileBadgeEl.textContent = "";
      fileBadgeEl.hidden = true;
    }
  }
  if (fileNameEl) {
    fileNameEl.textContent = source.name;
    fileNameEl.title = source.name;
    fileNameEl.classList.toggle("has-file", Boolean(format));
  }
}

function showCheckingCard(source: BookSource): void {
  setFileHeader(source);
  if (readerCardEl) {
    readerCardEl.classList.remove("is-error");
    readerCardEl.classList.add("is-ready");
  }
  if (readerFormatEl) {
    readerFormatEl.textContent = formatFileSize(source.size);
    readerFormatEl.hidden = false;
  }
  if (readerTitleEl) {
    readerTitleEl.textContent = source.name;
  }
  if (readerMessageEl) {
    readerMessageEl.textContent = "Checking file…";
  }
  if (readerMetaEl) {
    readerMetaEl.hidden = true;
    readerMetaEl.textContent = "";
  }
}

function showStatusCard(
  source: BookSource,
  format: BookFormat,
  formatLabel: string,
  message: string
): void {
  setFileHeader(source, format);
  if (readerCardEl) {
    readerCardEl.classList.remove("is-error");
    readerCardEl.classList.add("is-ready");
  }
  if (readerFormatEl) {
    readerFormatEl.textContent = `${formatLabel} • ${formatFileSize(source.size)}`;
    readerFormatEl.hidden = false;
  }
  if (readerTitleEl) {
    readerTitleEl.textContent = source.name;
  }
  if (readerMessageEl) {
    readerMessageEl.textContent = message;
  }
  if (readerMetaEl) {
    readerMetaEl.hidden = true;
    readerMetaEl.textContent = "";
  }
}

function showFileError(source: BookSource, errorTitle: string, errorMessage: string): void {
  setFileHeader(source);
  if (readerCardEl) {
    readerCardEl.classList.remove("is-ready");
    readerCardEl.classList.add("is-error");
  }
  if (readerFormatEl) {
    readerFormatEl.textContent = "Cannot open file";
    readerFormatEl.hidden = false;
  }
  if (readerTitleEl) {
    readerTitleEl.textContent = errorTitle;
  }
  if (readerMessageEl) {
    readerMessageEl.textContent = errorMessage;
  }
  if (readerMetaEl) {
    readerMetaEl.textContent = `File: ${source.name} (${formatFileSize(source.size)})`;
    readerMetaEl.hidden = false;
  }
}

function closeActiveReaders(): void {
  closeContextMenu(false);
  clearActiveSearch();
  clearActiveToc();
  clearActiveThumbnails();
  closePdf();
  closeEpub();
  closeCbz();
}

async function handleBookSource(source: BookSource): Promise<void> {
  const requestId = ++activeFileRequest;
  // Flush any pending position save and close active/pending readers immediately before
  // inspecting slices so a previous in-flight open can never reveal its viewer element.
  void flushProgressSave();
  closeActiveReaders();
  setReadingMode(false);
  showCheckingCard(source);

  const result = await inspectBookSource(source);
  if (requestId !== activeFileRequest) return;

  if (!result.ok) {
    setReadingMode(false);
    showFileError(source, result.errorTitle, result.errorMessage);
    return;
  }

  const opener = FORMAT_OPENERS[result.format];
  setReadingMode(false);
  showStatusCard(source, result.format, result.formatLabel, opener.openingMessage);
  await nextPaintedFrame();
  if (requestId !== activeFileRequest) return;

  const bookKey = await computeBookKey(source).catch(() => null);
  if (requestId !== activeFileRequest) return;

  await flushProgressSave().catch(() => false);
  if (requestId !== activeFileRequest) return;

  const savedPosition = bookKey ? await getSavedBookProgress(bookKey) : null;
  if (requestId !== activeFileRequest) return;

  try {
    const openContext: OpenBookContext = {
      savedPosition,
      onPositionChange: (position) => {
        if (requestId === activeFileRequest && bookKey) {
          recordBookProgress(bookKey, position);
        }
      },
      onBeforeRender: () => {
        if (requestId === activeFileRequest) {
          setReadingMode(true);
        }
      },
    };
    if (result.format === "epub") {
      openContext.onDragFileEnter = activateDropOverlay;
      openContext.onDropFile = (droppedFile: File) => {
        resetDropOverlay();
        void handleFile(droppedFile);
      };
    }

    if (source.isStartup) {
      await opener.openStartup(openContext);
    } else if (source.file) {
      await opener.openFile(source.file, openContext);
    } else {
      throw new Error("Book source has no readable file handle.");
    }
    if (requestId !== activeFileRequest) return;
  } catch (err) {
    if (requestId !== activeFileRequest) return;
    closeActiveReaders();
    setReadingMode(false);
    showFileError(
      source,
      opener.errorTitle,
      err instanceof Error ? err.message : String(err)
    );
  }
}

async function handleFile(file: File): Promise<void> {
  const safeFile = adoptFileToCurrentRealm(file, window.File);
  const task = handleBookSource(fileToBookSource(safeFile));
  void invoke("clear_startup_file").catch(() => undefined);
  await task;
}

async function openStartupFileIfPresent(): Promise<void> {
  const requestBeforeCheck = activeFileRequest;
  let info: StartupFileInfo | null = null;
  try {
    info = await invoke<StartupFileInfo | null>("get_startup_file_info");
  } catch {
    return;
  }

  // Ignore startup launch args if the user already opened or dropped another file.
  if (!info || activeFileRequest !== requestBeforeCheck) {
    return;
  }

  const source = startupInfoToBookSource(info);
  if (info.error) {
    activeFileRequest += 1;
    closeActiveReaders();
    setReadingMode(false);
    showFileError(source, "Could not open file", info.error);
    return;
  }

  await handleBookSource(source);
}

function hasDraggedFiles(event: DragEvent): boolean {
  const types = event.dataTransfer?.types;
  return Boolean(types && Array.from(types).includes("Files"));
}

function setupFileOpening(): void {
  openFileBtn?.addEventListener("click", () => {
    fileInput?.click();
  });

  fileInput?.addEventListener("change", () => {
    const file = fileInput.files?.[0];
    if (file) {
      void handleFile(file);
    }
    fileInput.value = "";
  });

  window.addEventListener("dragenter", (event) => {
    if (!hasDraggedFiles(event)) return;
    event.preventDefault();
    dragDepth += 1;
    setDropOverlayVisible(true);
  });

  window.addEventListener("dragover", (event) => {
    if (!hasDraggedFiles(event)) return;
    event.preventDefault();
    if (event.dataTransfer) {
      event.dataTransfer.dropEffect = "copy";
    }
    if (dropOverlayEl?.hidden) {
      activateDropOverlay();
    }
  });

  window.addEventListener("dragleave", (event) => {
    if (dragDepth > 0) {
      dragDepth -= 1;
    }
    if (dragDepth === 0 || event.relatedTarget === null) {
      resetDropOverlay();
    }
  });

  window.addEventListener("drop", (event) => {
    event.preventDefault();
    resetDropOverlay();

    const file = event.dataTransfer?.files?.[0];
    if (file) {
      void handleFile(file);
    }
  });

  window.addEventListener("dragend", resetDropOverlay);
  window.addEventListener("blur", resetDropOverlay);
  window.addEventListener("pointermove", () => {
    if (document.body.classList.contains("is-file-dragging")) {
      resetDropOverlay();
    }
  });
  window.addEventListener("mousedown", () => {
    if (document.body.classList.contains("is-file-dragging")) {
      resetDropOverlay();
    }
  });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      resetDropOverlay();
    }
  });

  window.addEventListener("keydown", (event) => {
    if (
      (event.ctrlKey || event.metaKey) &&
      !event.altKey &&
      !event.shiftKey &&
      event.key.toLowerCase() === "o" &&
      !isEditableTarget(event.target)
    ) {
      event.preventDefault();
      fileInput?.click();
    }
  });
}

function init(): void {
  initIcons();
  initTitlebar();
  initTooltips();
  initContextMenu({
    openFile: () => fileInput?.click(),
    openSettings: () => openSettingsSidebar(),
    renderIcon: createIconElement,
  });
  initTocSidebar();
  initThumbnailNavigator();
  initSearchBar();
  initProgressPersistence();
  initPdfViewer();
  initEpubViewer();
  initCbzViewer();
  setupFileOpening();
  void (async () => {
    await initAppSettings();
    await openStartupFileIfPresent();
  })();
}

init();
