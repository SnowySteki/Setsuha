// Import only the exact Duotone SVG files we use so Vite tree-shakes the rest.
import appWindowDuotone from "@phosphor-icons/core/duotone/app-window-duotone.svg?raw";
import arrowClockwiseDuotone from "@phosphor-icons/core/duotone/arrow-clockwise-duotone.svg?raw";
import arrowSquareOutDuotone from "@phosphor-icons/core/duotone/arrow-square-out-duotone.svg?raw";
import arrowsLeftRightDuotone from "@phosphor-icons/core/duotone/arrows-left-right-duotone.svg?raw";
import arrowsOutSimpleDuotone from "@phosphor-icons/core/duotone/arrows-out-simple-duotone.svg?raw";
import bookDuotone from "@phosphor-icons/core/duotone/book-duotone.svg?raw";
import bookOpenDuotone from "@phosphor-icons/core/duotone/book-open-duotone.svg?raw";
import cardsThreeDuotone from "@phosphor-icons/core/duotone/cards-three-duotone.svg?raw";
import caretDownDuotone from "@phosphor-icons/core/duotone/caret-down-duotone.svg?raw";
import caretLeftDuotone from "@phosphor-icons/core/duotone/caret-left-duotone.svg?raw";
import caretRightDuotone from "@phosphor-icons/core/duotone/caret-right-duotone.svg?raw";
import caretUpDuotone from "@phosphor-icons/core/duotone/caret-up-duotone.svg?raw";
import checkCircleDuotone from "@phosphor-icons/core/duotone/check-circle-duotone.svg?raw";
import clipboardTextDuotone from "@phosphor-icons/core/duotone/clipboard-text-duotone.svg?raw";
import copyDuotone from "@phosphor-icons/core/duotone/copy-duotone.svg?raw";
import downloadSimpleDuotone from "@phosphor-icons/core/duotone/download-simple-duotone.svg?raw";
import fileDuotone from "@phosphor-icons/core/duotone/file-duotone.svg?raw";
import folderOpenDuotone from "@phosphor-icons/core/duotone/folder-open-duotone.svg?raw";
import frameCornersDuotone from "@phosphor-icons/core/duotone/frame-corners-duotone.svg?raw";
import gearSixDuotone from "@phosphor-icons/core/duotone/gear-six-duotone.svg?raw";
import hashDuotone from "@phosphor-icons/core/duotone/hash-duotone.svg?raw";
import houseDuotone from "@phosphor-icons/core/duotone/house-duotone.svg?raw";
import imageDuotone from "@phosphor-icons/core/duotone/image-duotone.svg?raw";
import lineVerticalDuotone from "@phosphor-icons/core/duotone/line-vertical-duotone.svg?raw";
import linkSimpleDuotone from "@phosphor-icons/core/duotone/link-simple-duotone.svg?raw";
import listBulletsDuotone from "@phosphor-icons/core/duotone/list-bullets-duotone.svg?raw";
import magnifyingGlassDuotone from "@phosphor-icons/core/duotone/magnifying-glass-duotone.svg?raw";
import magnifyingGlassMinusDuotone from "@phosphor-icons/core/duotone/magnifying-glass-minus-duotone.svg?raw";
import magnifyingGlassPlusDuotone from "@phosphor-icons/core/duotone/magnifying-glass-plus-duotone.svg?raw";
import microphoneDuotone from "@phosphor-icons/core/duotone/microphone-duotone.svg?raw";
import monitorDuotone from "@phosphor-icons/core/duotone/monitor-duotone.svg?raw";
import moonDuotone from "@phosphor-icons/core/duotone/moon-duotone.svg?raw";
import rowsDuotone from "@phosphor-icons/core/duotone/rows-duotone.svg?raw";
import scissorsDuotone from "@phosphor-icons/core/duotone/scissors-duotone.svg?raw";
import selectionAllDuotone from "@phosphor-icons/core/duotone/selection-all-duotone.svg?raw";
import sidebarSimpleDuotone from "@phosphor-icons/core/duotone/sidebar-simple-duotone.svg?raw";
import sparkleDuotone from "@phosphor-icons/core/duotone/sparkle-duotone.svg?raw";
import squareHalfBottomDuotone from "@phosphor-icons/core/duotone/square-half-bottom-duotone.svg?raw";
import squaresFourDuotone from "@phosphor-icons/core/duotone/squares-four-duotone.svg?raw";
import sunDuotone from "@phosphor-icons/core/duotone/sun-duotone.svg?raw";
import textAaDuotone from "@phosphor-icons/core/duotone/text-aa-duotone.svg?raw";
import xRegular from "@phosphor-icons/core/regular/x.svg?raw";

const winMinimizeSvg =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1"><line x1="1" y1="6.5" x2="11" y2="6.5" shape-rendering="crispEdges"/></svg>';
const winMaximizeSvg =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1"><rect x="1.5" y="1.5" width="9" height="9" rx="1"/></svg>';
const winRestoreSvg =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1"><rect x="1.5" y="3.5" width="7" height="7" rx="1"/><path d="M3.5 3.5V2.5a1 1 0 0 1 1-1h5a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1H8.5"/></svg>';
const winCloseSvg =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1" stroke-linecap="round"><path d="M2 2l8 8M10 2l-8 8"/></svg>';

const ICONS = {
  reload: arrowClockwiseDuotone,
  prev: caretLeftDuotone,
  next: caretRightDuotone,
  "zoom-out": magnifyingGlassMinusDuotone,
  "zoom-in": magnifyingGlassPlusDuotone,
  fit: frameCornersDuotone,
  "cover-page": bookDuotone,
  "reading-dir": arrowsLeftRightDuotone,
  home: houseDuotone,
  "open-file": folderOpenDuotone,
  gutter: lineVerticalDuotone,
  toc: listBulletsDuotone,
  thumbnails: cardsThreeDuotone,
  overview: squaresFourDuotone,
  "dock-left": sidebarSimpleDuotone,
  "dock-bottom": squareHalfBottomDuotone,
  search: magnifyingGlassDuotone,
  "search-prev": caretUpDuotone,
  "search-next": caretDownDuotone,
  "chevron-down": caretDownDuotone,
  "chevron-right": caretRightDuotone,
  settings: gearSixDuotone,
  close: xRegular,
  sun: sunDuotone,
  moon: moonDuotone,
  system: monitorDuotone,
  "match-app": appWindowDuotone,
  cut: scissorsDuotone,
  copy: copyDuotone,
  paste: clipboardTextDuotone,
  "select-all": selectionAllDuotone,
  "voice-typing": microphoneDuotone,
  "open-link": arrowSquareOutDuotone,
  "copy-link": linkSimpleDuotone,
  "copy-image": imageDuotone,
  "save-image": downloadSimpleDuotone,
  "jump-page": hashDuotone,
  "page-view": bookOpenDuotone,
  "page-view-auto": sparkleDuotone,
  "page-view-single": fileDuotone,
  "page-view-double": bookOpenDuotone,
  "continuous-scroll": rowsDuotone,
  "reset-zoom": arrowsOutSimpleDuotone,
  "reset-text": textAaDuotone,
  check: checkCircleDuotone,
  "win-minimize": winMinimizeSvg,
  "win-maximize": winMaximizeSvg,
  "win-restore": winRestoreSvg,
  "win-close": winCloseSvg,
} as const;

export type IconName = keyof typeof ICONS;

function createSvgIcon(markup: string): SVGElement | null {
  const doc = new DOMParser().parseFromString(markup, "image/svg+xml");
  const svg = doc.documentElement;
  if (!(svg instanceof SVGElement)) return null;
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");
  return document.importNode(svg, true);
}

/** Creates a fresh SVG element for a named icon so dynamic menus can reuse bundled SVGs. */
export function createIconElement(name: IconName): SVGElement | null {
  if (!(name in ICONS)) return null;
  return createSvgIcon(ICONS[name]);
}

/** Inserts bundled Phosphor Duotone SVG icons into every `[data-icon]` placeholder. */
export function initIcons(): void {
  const slots = document.querySelectorAll<HTMLElement>("[data-icon]");
  for (const slot of slots) {
    const name = slot.dataset.icon as IconName | undefined;
    if (!name || !(name in ICONS)) continue;
    const svg = createSvgIcon(ICONS[name]);
    if (svg) {
      slot.replaceChildren(svg);
    }
  }
}
