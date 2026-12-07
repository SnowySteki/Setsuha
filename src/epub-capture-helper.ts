// Off-screen cloaked helper WebView2 runtime for pixel-identical reflowable EPUB screenshots.
// Receives chapter blob URLs and exact layout/typography/theme/search state over BroadcastChannel
// (zero Tauri IPC privileges) and paints onto `#epub-capture-sheet` for `CapturePreview`.

import {
  buildEpubCaptureChannelName,
  type ReflowCaptureChannelMessage,
  type ReflowCaptureRenderRequest,
} from "./epub-reflow-capture";
import { computeCenteredReflowSlotLeft } from "./epub-reflow-layout";
import {
  DARK_PAPER_BG,
  LIGHT_PAPER_BG,
  applySlotColumnStyles,
  buildSlotStyleKey,
  disposeReflowSlotElement,
  getSlotSurfaceBg,
  measureSlotPageCount,
  mountReflowIframeSlotFromUrl,
  positionMountedSlot,
  type MountedReflowSlot,
  type ReflowTheme,
} from "./epub-reflow-slot";
import { applyDocumentSearchHighlights, clearDocumentSearchHighlights } from "./search";

const MAX_HELPER_CACHED_SLOTS = 3;

interface HelperMountedEntry {
  srcUrl: string;
  slot: MountedReflowSlot;
}

const sheetEl = document.getElementById("epub-capture-sheet") as HTMLDivElement | null;
const channelToken =
  typeof window !== "undefined"
    ? new URLSearchParams(window.location.search).get("ch")?.trim() || undefined
    : undefined;
const channelName = buildEpubCaptureChannelName(channelToken);
const channel = typeof BroadcastChannel !== "undefined" ? new BroadcastChannel(channelName) : null;
let activeSessionToken: string | null = null;

const primarySlots = new Map<number, HelperMountedEntry>();
let mirrorEntry: HelperMountedEntry | null = null;
let renderSeq = 0;

function nextAnimationFrame(): Promise<void> {
  return new Promise((resolve) => window.requestAnimationFrame(() => resolve()));
}

async function waitForTwoPaintedFrames(): Promise<void> {
  await nextAnimationFrame();
  await nextAnimationFrame();
}

function disposeEntry(entry: HelperMountedEntry): void {
  disposeReflowSlotElement(entry.slot);
}

function clearMirrorEntry(): void {
  if (!mirrorEntry) return;
  const old = mirrorEntry;
  mirrorEntry = null;
  disposeEntry(old);
}

function clearAllEntries(): void {
  renderSeq += 1;
  clearMirrorEntry();
  for (const entry of primarySlots.values()) {
    disposeEntry(entry);
  }
  primarySlots.clear();
  if (sheetEl) {
    sheetEl.replaceChildren();
    sheetEl.style.backgroundColor = LIGHT_PAPER_BG;
  }
}

function trimUnusedSlots(keepSections: Set<number>): void {
  for (const [secIdx, entry] of Array.from(primarySlots.entries())) {
    if (!keepSections.has(secIdx)) {
      entry.slot.slotEl.classList.add("is-staging");
    }
  }
  while (primarySlots.size > MAX_HELPER_CACHED_SLOTS) {
    let victimKey: number | null = null;
    for (const secIdx of primarySlots.keys()) {
      if (!keepSections.has(secIdx)) {
        victimKey = secIdx;
        break;
      }
    }
    if (victimKey === null) break;
    const victim = primarySlots.get(victimKey);
    primarySlots.delete(victimKey);
    if (victim) {
      disposeEntry(victim);
    }
  }
}

async function ensureHelperSlot(
  sectionIndex: number,
  srcUrl: string,
  req: ReflowCaptureRenderRequest,
  mySeq: number,
  targetMap: "primary" | "mirror"
): Promise<MountedReflowSlot | null> {
  if (!sheetEl || mySeq !== renderSeq) return null;
  const targetStyleKey = buildSlotStyleKey(
    req.metrics,
    req.fontScale,
    req.theme,
    req.typography
  );

  if (targetMap === "primary") {
    const existing = primarySlots.get(sectionIndex);
    if (existing && existing.srcUrl === srcUrl && existing.slot.doc) {
      primarySlots.delete(sectionIndex);
      primarySlots.set(sectionIndex, existing);
      if (existing.slot.lastStyleKey !== targetStyleKey) {
        applySlotColumnStyles(
          existing.slot,
          req.metrics,
          req.fontScale,
          req.theme,
          req.typography
        );
        measureSlotPageCount(existing.slot, req.metrics);
      }
      return existing.slot;
    }
    if (existing) {
      primarySlots.delete(sectionIndex);
      disposeEntry(existing);
    }
  } else if (
    mirrorEntry &&
    mirrorEntry.slot.sectionIndex === sectionIndex &&
    mirrorEntry.srcUrl === srcUrl &&
    mirrorEntry.slot.doc
  ) {
    if (mirrorEntry.slot.lastStyleKey !== targetStyleKey) {
      applySlotColumnStyles(
        mirrorEntry.slot,
        req.metrics,
        req.fontScale,
        req.theme,
        req.typography
      );
      measureSlotPageCount(mirrorEntry.slot, req.metrics);
    }
    return mirrorEntry.slot;
  } else {
    clearMirrorEntry();
  }

  const slot = await mountReflowIframeSlotFromUrl({
    sectionIndex,
    srcUrl,
    sheetEl,
    metrics: req.metrics,
    packageDir: req.packageDir,
    getFontScale: () => req.fontScale,
    getResolvedTheme: () => req.theme,
    getTypography: () => req.typography,
    isStale: () => mySeq !== renderSeq,
  });

  if (mySeq !== renderSeq) {
    disposeReflowSlotElement(slot);
    return null;
  }

  if (targetMap === "primary") {
    const stale = primarySlots.get(sectionIndex);
    if (stale) disposeEntry(stale);
    primarySlots.set(sectionIndex, { srcUrl, slot });
  } else {
    clearMirrorEntry();
    mirrorEntry = { srcUrl, slot };
  }
  return slot;
}

function syncSlotHighlight(
  slot: MountedReflowSlot,
  searchQuery: string,
  searchTarget: { sectionIndex: number; matchIndexInSection: number } | null
): void {
  if (!slot.doc) return;
  if (!searchQuery) {
    clearDocumentSearchHighlights(slot.doc);
    return;
  }
  const targetIdx =
    searchTarget && searchTarget.sectionIndex === slot.sectionIndex
      ? searchTarget.matchIndexInSection
      : null;
  applyDocumentSearchHighlights(slot.doc, searchQuery, targetIdx);
}

function applyRootTheme(theme: ReflowTheme, bgColor: string): void {
  const fallbackBg = theme === "dark" ? DARK_PAPER_BG : LIGHT_PAPER_BG;
  const resolved = bgColor || fallbackBg;
  document.documentElement.style.backgroundColor = resolved;
  document.body.style.backgroundColor = resolved;
  if (sheetEl) {
    sheetEl.style.colorScheme = theme;
    sheetEl.style.backgroundColor = resolved;
  }
}

async function handleRenderRequest(req: ReflowCaptureRenderRequest): Promise<void> {
  if (!channel || !sheetEl) return;
  const mySeq = ++renderSeq;
  const urlBySection = new Map<number, string>();
  for (const item of req.sections) {
    urlBySection.set(item.sectionIndex, item.srcUrl);
  }

  const neededSections = new Set<number>();
  if (req.spread.left) neededSections.add(req.spread.left.sectionIndex);
  if (req.spread.right) neededSections.add(req.spread.right.sectionIndex);
  if (req.spread.center) neededSections.add(req.spread.center.sectionIndex);

  try {
    const readySlots = new Map<number, MountedReflowSlot>();
    for (const secIdx of neededSections) {
      const srcUrl = urlBySection.get(secIdx);
      if (!srcUrl) {
        throw new Error(`Missing blob URL for section ${secIdx}`);
      }
      const slot = await ensureHelperSlot(secIdx, srcUrl, req, mySeq, "primary");
      if (!slot || mySeq !== renderSeq) return;
      readySlots.set(secIdx, slot);
    }

    const leftRef = req.spread.left;
    const rightRef = req.spread.right;
    const centerRef = req.spread.center;
    let activeMirror: MountedReflowSlot | null = null;

    if (
      !centerRef &&
      req.spread.twoPage &&
      leftRef &&
      rightRef &&
      leftRef.sectionIndex === rightRef.sectionIndex
    ) {
      const primary = readySlots.get(leftRef.sectionIndex);
      if (primary && req.spread.rtl !== primary.columnsRtl) {
        const srcUrl = urlBySection.get(leftRef.sectionIndex);
        if (!srcUrl) throw new Error(`Missing mirror URL for section ${leftRef.sectionIndex}`);
        activeMirror = await ensureHelperSlot(leftRef.sectionIndex, srcUrl, req, mySeq, "mirror");
        if (!activeMirror || mySeq !== renderSeq) return;
      }
    }

    if (!activeMirror) {
      clearMirrorEntry();
    }

    trimUnusedSlots(neededSections);
    applyRootTheme(req.theme, req.sheetBgColor);

    if (centerRef) {
      const slot = readySlots.get(centerRef.sectionIndex)!;
      positionMountedSlot(
        slot,
        centerRef.pageIndex,
        1,
        computeCenteredReflowSlotLeft(req.metrics),
        req.metrics,
        req.theme
      );
      syncSlotHighlight(slot, req.searchQuery, req.searchTarget);
      if (req.theme === "light" && sheetEl) {
        sheetEl.style.backgroundColor = getSlotSurfaceBg(slot, req.theme);
      }
    } else if (
      req.spread.twoPage &&
      leftRef &&
      rightRef &&
      leftRef.sectionIndex === rightRef.sectionIndex
    ) {
      const slot = readySlots.get(leftRef.sectionIndex)!;
      if (req.spread.rtl === slot.columnsRtl) {
        const startPage = Math.min(leftRef.pageIndex, rightRef.pageIndex);
        positionMountedSlot(slot, startPage, 2, req.metrics.offsetLeft, req.metrics, req.theme);
        syncSlotHighlight(slot, req.searchQuery, req.searchTarget);
      } else if (activeMirror) {
        positionMountedSlot(
          activeMirror,
          leftRef.pageIndex,
          1,
          req.metrics.offsetLeft,
          req.metrics,
          req.theme
        );
        positionMountedSlot(
          slot,
          rightRef.pageIndex,
          1,
          req.metrics.offsetLeft + req.metrics.slotWidth,
          req.metrics,
          req.theme
        );
        syncSlotHighlight(activeMirror, req.searchQuery, req.searchTarget);
        syncSlotHighlight(slot, req.searchQuery, req.searchTarget);
      }
    } else {
      if (leftRef) {
        const leftSlot = readySlots.get(leftRef.sectionIndex)!;
        positionMountedSlot(
          leftSlot,
          leftRef.pageIndex,
          1,
          req.metrics.offsetLeft,
          req.metrics,
          req.theme
        );
        syncSlotHighlight(leftSlot, req.searchQuery, req.searchTarget);
      }
      if (rightRef) {
        const rightSlot = readySlots.get(rightRef.sectionIndex)!;
        positionMountedSlot(
          rightSlot,
          rightRef.pageIndex,
          1,
          req.metrics.offsetLeft + req.metrics.slotWidth,
          req.metrics,
          req.theme
        );
        syncSlotHighlight(rightSlot, req.searchQuery, req.searchTarget);
      }
    }

    await waitForTwoPaintedFrames();
    if (mySeq !== renderSeq) return;

    channel.postMessage({
      type: "rendered",
      sessionToken: req.sessionToken,
      reqId: req.reqId,
      ok: true,
    } satisfies ReflowCaptureChannelMessage);
  } catch (err) {
    if (mySeq !== renderSeq) return;
    channel.postMessage({
      type: "rendered",
      sessionToken: req.sessionToken,
      reqId: req.reqId,
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    } satisfies ReflowCaptureChannelMessage);
  }
}

if (channel) {
  channel.onmessage = (event: MessageEvent<ReflowCaptureChannelMessage>) => {
    const msg = event.data;
    if (!msg || typeof msg !== "object") return;
    if (msg.type === "ping") {
      if (typeof msg.sessionToken !== "string" || !msg.sessionToken) return;
      if (activeSessionToken === null) {
        activeSessionToken = msg.sessionToken;
      }
      if (msg.sessionToken !== activeSessionToken) return;
      channel.postMessage({
        type: "helper-ready",
        sessionToken: msg.sessionToken,
      } satisfies ReflowCaptureChannelMessage);
      return;
    }
    if (msg.type === "clear") {
      if (typeof msg.sessionToken !== "string" || !msg.sessionToken) return;
      if (activeSessionToken !== null && msg.sessionToken !== activeSessionToken) return;
      activeSessionToken = null;
      clearAllEntries();
      return;
    }
    if (msg.type === "render") {
      if (typeof msg.sessionToken !== "string" || !msg.sessionToken) return;
      if (activeSessionToken === null) {
        activeSessionToken = msg.sessionToken;
      }
      if (msg.sessionToken !== activeSessionToken) return;
      void handleRenderRequest(msg);
    }
  };
  channel.postMessage({ type: "helper-ready" } satisfies ReflowCaptureChannelMessage);
}
