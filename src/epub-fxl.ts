// Helpers for fixed-layout EPUB spread grouping, navigation, and serialized
// section loading so foliate-js asset reference counts stay consistent.

export { resolveEpubReadingDirection } from "./epub-reflow-layout.ts";

export type FixedSpreadSide = "left" | "right" | "center";

export interface FixedSpreadSectionHint {
  pageSpread?: FixedSpreadSide;
  isLandscape?: boolean;
}

export interface FixedSpreadGroup {
  left?: number;
  right?: number;
  center?: number;
  indices: number[];
}

export interface FixedSpreadPosition {
  spreadIndex: number;
  side: FixedSpreadSide;
}

export interface FixedSpreadStepOptions {
  rtl: boolean;
  portrait: boolean;
}

export interface FixedSectionLoadable {
  load: () => Promise<string | null>;
  unload?: () => void;
}

export interface SerializedFixedLoader {
  loadSection(index: number): Promise<string | null>;
  unloadOutside(getKeepSet: () => Set<number>): Promise<void>;
  unloadSections(indices: number[]): Promise<void>;
  isLoaded(index: number): boolean;
  getLoadedIndices(): number[];
  close(onDrained?: () => void): Promise<void>;
}

/**
 * Groups spine sections into EPUB 3 fixed-layout spreads following
 * `rendition:spread`, `pageSpread` hints, and reading direction (`ltr` / `rtl`).
 */
export function buildFixedSpreads(
  sections: readonly FixedSpreadSectionHint[],
  options: { spreadMode?: string; dir?: string } = {}
): {
  spreads: FixedSpreadGroup[];
  sectionToSpread: Map<number, number>;
  sectionSide: Map<number, FixedSpreadSide>;
} {
  const sectionToSpread = new Map<number, number>();
  const sectionSide = new Map<number, FixedSpreadSide>();

  if (sections.length === 0) {
    return { spreads: [], sectionToSpread, sectionSide };
  }

  if (options.spreadMode === "none") {
    const spreads: FixedSpreadGroup[] = sections.map((_, index) => {
      sectionToSpread.set(index, index);
      sectionSide.set(index, "center");
      return { center: index, indices: [index] };
    });
    return { spreads, sectionToSpread, sectionSide };
  }

  const rtl = options.dir === "rtl";
  const ltr = !rtl;
  const rawSpreads: Array<{ left?: number; right?: number; center?: number }> = [{}];

  const newSpread = (): { left?: number; right?: number; center?: number } => {
    const created: { left?: number; right?: number; center?: number } = {};
    rawSpreads.push(created);
    return created;
  };

  for (let i = 0; i < sections.length; i += 1) {
    const last = rawSpreads[rawSpreads.length - 1];
    const hint = sections[i];
    const pageSpread = hint?.isLandscape ? "center" : hint?.pageSpread;

    if (pageSpread === "center") {
      const target =
        last.left !== undefined || last.right !== undefined || last.center !== undefined
          ? newSpread()
          : last;
      target.center = i;
    } else if (pageSpread === "left") {
      const target =
        last.center !== undefined || last.left !== undefined || (ltr && i > 0)
          ? newSpread()
          : last;
      target.left = i;
    } else if (pageSpread === "right") {
      const target =
        last.center !== undefined || last.right !== undefined || (rtl && i > 0)
          ? newSpread()
          : last;
      target.right = i;
    } else if (ltr) {
      if (last.center !== undefined || last.right !== undefined) {
        newSpread().left = i;
      } else if (last.left !== undefined || i === 0) {
        last.right = i;
      } else {
        last.left = i;
      }
    } else if (last.center !== undefined || last.left !== undefined) {
      newSpread().right = i;
    } else if (last.right !== undefined || i === 0) {
      last.left = i;
    } else {
      last.right = i;
    }
  }

  // Center a solo cover page horizontally instead of pinning it to one half with an empty partner.
  if (rawSpreads.length > 0) {
    const first = rawSpreads[0];
    if (
      first.center === undefined &&
      ((first.left === 0 && first.right === undefined) ||
        (first.right === 0 && first.left === undefined))
    ) {
      rawSpreads[0] = { center: 0 };
    }
  }

  // Also center a solo final page so closing back onto it glides smoothly to center.
  if (rawSpreads.length > 1) {
    const lastIdx = rawSpreads.length - 1;
    const last = rawSpreads[lastIdx];
    const endSec = sections.length - 1;
    if (
      last.center === undefined &&
      ((last.left === endSec && last.right === undefined) ||
        (last.right === endSec && last.left === undefined))
    ) {
      rawSpreads[lastIdx] = { center: endSec };
    }
  }

  const spreads: FixedSpreadGroup[] = rawSpreads.map((raw, spreadIndex) => {
    const indexSet = new Set<number>();
    if (raw.left !== undefined) {
      indexSet.add(raw.left);
      sectionToSpread.set(raw.left, spreadIndex);
      sectionSide.set(raw.left, "left");
    }
    if (raw.right !== undefined) {
      indexSet.add(raw.right);
      sectionToSpread.set(raw.right, spreadIndex);
      sectionSide.set(raw.right, "right");
    }
    if (raw.center !== undefined) {
      indexSet.add(raw.center);
      sectionToSpread.set(raw.center, spreadIndex);
      sectionSide.set(raw.center, "center");
    }
    const indices = Array.from(indexSet).sort((a, b) => a - b);
    return {
      ...(raw.left !== undefined ? { left: raw.left } : {}),
      ...(raw.right !== undefined ? { right: raw.right } : {}),
      ...(raw.center !== undefined ? { center: raw.center } : {}),
      indices,
    };
  });

  return { spreads, sectionToSpread, sectionSide };
}

/** Returns true if at least one spread pairs two pages together under fixed-layout spread hints. */
export function hasPairableFixedSpreads(
  sections: readonly FixedSpreadSectionHint[],
  options: { spreadMode?: string; dir?: string } = {}
): boolean {
  return buildFixedSpreads(sections, options).spreads.some((group) => group.indices.length === 2);
}

/** Clamps and adjusts a fixed-layout position so `side` points to an occupied slot. */
export function normalizeFixedPosition(
  spreads: readonly FixedSpreadGroup[],
  pos: FixedSpreadPosition,
  rtl: boolean
): FixedSpreadPosition {
  if (spreads.length === 0) {
    return { spreadIndex: 0, side: "center" };
  }
  const spreadIndex = Math.max(
    0,
    Math.min(spreads.length - 1, Number.isFinite(pos.spreadIndex) ? Math.trunc(pos.spreadIndex) : 0)
  );
  const spread = spreads[spreadIndex];
  if (spread.center !== undefined) {
    return { spreadIndex, side: "center" };
  }
  const hasLeft = spread.left !== undefined;
  const hasRight = spread.right !== undefined;
  if (hasLeft && !hasRight) {
    return { spreadIndex, side: "left" };
  }
  if (!hasLeft && hasRight) {
    return { spreadIndex, side: "right" };
  }
  if (pos.side === "left" || pos.side === "right") {
    return { spreadIndex, side: pos.side };
  }
  return { spreadIndex, side: rtl ? "right" : "left" };
}

/** Returns the 0-based section indices currently visible on screen for a position. */
export function getVisibleFixedSectionsForPosition(
  spreads: readonly FixedSpreadGroup[],
  pos: FixedSpreadPosition,
  options: FixedSpreadStepOptions
): number[] {
  if (spreads.length === 0) return [];
  const norm = normalizeFixedPosition(spreads, pos, options.rtl);
  const spread = spreads[norm.spreadIndex];
  if (spread.center !== undefined) {
    return [spread.center];
  }
  if (options.portrait) {
    const active = spread[norm.side] ?? spread.left ?? spread.right;
    return active !== undefined ? [active] : [];
  }
  return [...spread.indices];
}

/** Steps forward (+1) or backward (-1) in reading order across fixed spreads and portrait pages. */
export function stepFixedSpreadPosition(
  spreads: readonly FixedSpreadGroup[],
  current: FixedSpreadPosition,
  direction: 1 | -1,
  options: FixedSpreadStepOptions
): FixedSpreadPosition {
  if (spreads.length === 0) {
    return { spreadIndex: 0, side: "center" };
  }
  const norm = normalizeFixedPosition(spreads, current, options.rtl);
  const spread = spreads[norm.spreadIndex];

  if (options.portrait && spread.left !== undefined && spread.right !== undefined) {
    const firstSide: FixedSpreadSide = options.rtl ? "right" : "left";
    const secondSide: FixedSpreadSide = options.rtl ? "left" : "right";
    if (direction > 0 && norm.side === firstSide) {
      return { spreadIndex: norm.spreadIndex, side: secondSide };
    }
    if (direction < 0 && norm.side === secondSide) {
      return { spreadIndex: norm.spreadIndex, side: firstSide };
    }
  }

  const nextSpreadIndex = norm.spreadIndex + direction;
  if (nextSpreadIndex < 0 || nextSpreadIndex >= spreads.length) {
    return norm;
  }

  const enteringSide: FixedSpreadSide =
    direction > 0 ? (options.rtl ? "right" : "left") : options.rtl ? "left" : "right";
  return normalizeFixedPosition(
    spreads,
    { spreadIndex: nextSpreadIndex, side: enteringSide },
    options.rtl
  );
}

/** Returns true when stepping forward (+1) or backward (-1) lands on a new position. */
export function canStepFixedSpread(
  spreads: readonly FixedSpreadGroup[],
  current: FixedSpreadPosition,
  direction: 1 | -1,
  options: FixedSpreadStepOptions
): boolean {
  if (spreads.length === 0) return false;
  const norm = normalizeFixedPosition(spreads, current, options.rtl);
  const next = stepFixedSpreadPosition(spreads, norm, direction, options);
  return next.spreadIndex !== norm.spreadIndex || next.side !== norm.side;
}

/**
 * Serializes every `section.load()` and `section.unload()` call through one FIFO queue.
 * foliate-js's internal asset Loader does not deduplicate concurrent loads of shared files
 * (such as `left.css`, `right.css`, or double-wide spread images), so running them one at a
 * time prevents refcounts from resetting and revoking blob URLs used by visible pages.
 */
export function createSerializedFixedLoader(
  sections: readonly FixedSectionLoadable[]
): SerializedFixedLoader {
  const origLoads = sections.map((section) => section.load.bind(section));
  const origUnloads = sections.map((section) => section.unload?.bind(section));
  const cachedUrls: Array<string | null> = new Array(sections.length).fill(null);

  let closed = false;
  let chain: Promise<void> = Promise.resolve();

  const enqueue = <T>(task: () => Promise<T>): Promise<T> => {
    const result = chain.then(task);
    chain = result.then(
      () => undefined,
      () => undefined
    );
    return result;
  };

  return {
    async loadSection(index: number): Promise<string | null> {
      if (index < 0 || index >= sections.length || closed) {
        return null;
      }
      const immediate = cachedUrls[index];
      if (immediate !== null) {
        return immediate;
      }
      return enqueue(async () => {
        if (closed) {
          return null;
        }
        const existing = cachedUrls[index];
        if (existing !== null) {
          return existing;
        }
        let url: string | null = null;
        try {
          url = await origLoads[index]();
        } catch (err) {
          if (closed) {
            return null;
          }
          throw err;
        }
        if (closed) {
          if (url) {
            try {
              origUnloads[index]?.();
            } catch {
              // Ignore cleanup errors when a load finishes after close().
            }
          }
          return null;
        }
        cachedUrls[index] = url ?? null;
        return cachedUrls[index];
      });
    },

    unloadOutside(getKeepSet: () => Set<number>): Promise<void> {
      return enqueue(async () => {
        if (closed) return;
        const keep = getKeepSet();
        for (let i = 0; i < cachedUrls.length; i += 1) {
          if (cachedUrls[i] !== null && !keep.has(i)) {
            cachedUrls[i] = null;
            origUnloads[i]?.();
          }
        }
      });
    },

    unloadSections(indices: number[]): Promise<void> {
      return enqueue(async () => {
        if (closed) return;
        for (const rawIndex of indices) {
          if (!Number.isInteger(rawIndex) || rawIndex < 0 || rawIndex >= cachedUrls.length) {
            continue;
          }
          if (cachedUrls[rawIndex] !== null) {
            cachedUrls[rawIndex] = null;
            origUnloads[rawIndex]?.();
          }
        }
      });
    },

    isLoaded(index: number): boolean {
      return Boolean(!closed && index >= 0 && index < cachedUrls.length && cachedUrls[index] !== null);
    },

    getLoadedIndices(): number[] {
      if (closed) return [];
      const indices: number[] = [];
      for (let i = 0; i < cachedUrls.length; i += 1) {
        if (cachedUrls[i] !== null) {
          indices.push(i);
        }
      }
      return indices;
    },

    close(onDrained?: () => void): Promise<void> {
      closed = true;
      const loadedToUnload: number[] = [];
      for (let i = 0; i < cachedUrls.length; i += 1) {
        if (cachedUrls[i] !== null) {
          loadedToUnload.push(i);
          cachedUrls[i] = null;
        }
      }
      return enqueue(async () => {
        for (const index of loadedToUnload) {
          try {
            origUnloads[index]?.();
          } catch {
            // Ignore unload cleanup errors while draining a closed loader.
          }
        }
        if (onDrained) {
          try {
            onDrained();
          } catch {
            // Ignore post-drain cleanup errors.
          }
        }
      });
    },
  };
}

export interface FixedFrameLayout {
  boxWidth: number;
  boxHeight: number;
  renderWidth: number;
  coverScale: number;
}

/**
 * Snaps a fixed-layout wrapper box down to whole physical pixels and slightly
 * overscans the inner iframe scale so subpixel or fractional-DPI rounding
 * never leaves a 1px bottom/right gap inside the clipped wrapper.
 */
export function computeFixedFrameLayout(
  frameWidth: number,
  frameHeight: number,
  scale: number,
  devicePixelRatio = 1,
  extraRightOverlapPx = 0
): FixedFrameLayout {
  const safeW = Math.max(1, frameWidth);
  const safeH = Math.max(1, frameHeight);
  const safeScale = Math.max(0.05, scale);
  const dpr = Number.isFinite(devicePixelRatio) && devicePixelRatio > 0 ? devicePixelRatio : 1;
  const onePhysicalPx = 1 / dpr;
  const snapDown = (px: number): number =>
    Math.max(onePhysicalPx, Math.floor(px * dpr) / dpr);

  const boxWidth = snapDown(safeW * safeScale);
  const boxHeight = snapDown(safeH * safeScale);
  const overlap =
    Number.isFinite(extraRightOverlapPx) && extraRightOverlapPx > 0 ? extraRightOverlapPx : 0;
  const renderWidth = boxWidth + overlap;
  const coverScale = Math.max(
    safeScale,
    (renderWidth + onePhysicalPx) / safeW,
    (boxHeight + onePhysicalPx) / safeH
  );

  return { boxWidth, boxHeight, renderWidth, coverScale };
}

export interface RectLike {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

export interface ImageCornerSamplePoint {
  x: number;
  y: number;
}

/**
 * Returns the source image pixel coordinates corresponding to the 4 viewport corners
 * when an `<img>` covers the entire fixed-layout page (within 1px), or `null` when
 * the image is smaller or inset and still needs a white paper backdrop behind it.
 */
export function getFullBleedImageCornerSamples(
  rect: RectLike,
  viewportWidth: number,
  viewportHeight: number,
  naturalWidth: number,
  naturalHeight: number
): [ImageCornerSamplePoint, ImageCornerSamplePoint, ImageCornerSamplePoint, ImageCornerSamplePoint] | null {
  if (
    viewportWidth <= 0 ||
    viewportHeight <= 0 ||
    naturalWidth <= 0 ||
    naturalHeight <= 0 ||
    rect.width <= 0 ||
    rect.height <= 0
  ) {
    return null;
  }

  if (rect.left > 1 || rect.top > 1 || rect.right < viewportWidth - 1 || rect.bottom < viewportHeight - 1) {
    return null;
  }

  const scaleX = naturalWidth / rect.width;
  const scaleY = naturalHeight / rect.height;
  const clampCoord = (value: number, max: number): number =>
    Math.min(max, Math.max(0, Math.round(value)));

  const sampleAt = (vx: number, vy: number): ImageCornerSamplePoint => ({
    x: clampCoord((vx - rect.left) * scaleX, naturalWidth - 1),
    y: clampCoord((vy - rect.top) * scaleY, naturalHeight - 1),
  });

  const maxVx = Math.max(0, viewportWidth - 1);
  const maxVy = Math.max(0, viewportHeight - 1);

  return [
    sampleAt(0, 0),
    sampleAt(maxVx, 0),
    sampleAt(0, maxVy),
    sampleAt(maxVx, maxVy),
  ];
}

export interface SimpleImageFixedPage {
  width: number;
  height: number;
  imageHref: string;
  align: "left" | "right";
  sizing: "natural" | "fill" | "contain";
  backgroundColor?: string;
}

export interface DirectImageBoxPlacement {
  leftPx: number;
  widthPx: number;
  heightPx: number;
  objectFit: "" | "fill" | "contain";
}

/**
 * Inspects image headers to detect guaranteed-opaque JPEG and non-alpha PNG files without
 * reading pixels back through a `<canvas>`. Returns `null` when alpha may be present.
 */
export function isOpaqueImageHeader(bytes: Uint8Array): boolean | null {
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    return true;
  }

  // PNG signature: 89 50 4E 47 0D 0A 1A 0A + IHDR (25 bytes min).
  if (
    bytes.length >= 33 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a &&
    bytes[12] === 0x49 &&
    bytes[13] === 0x48 &&
    bytes[14] === 0x44 &&
    bytes[15] === 0x52
  ) {
    const colorType = bytes[25];
    // Only grayscale (0) and RGB truecolor (2) can omit alpha; both can still carry a `tRNS` chunk.
    if (colorType !== 0 && colorType !== 2) {
      return null;
    }

    let pos = 8;
    while (pos + 8 <= bytes.length) {
      const len =
        ((bytes[pos] << 24) |
          (bytes[pos + 1] << 16) |
          (bytes[pos + 2] << 8) |
          bytes[pos + 3]) >>>
        0;
      const t0 = bytes[pos + 4];
      const t1 = bytes[pos + 5];
      const t2 = bytes[pos + 6];
      const t3 = bytes[pos + 7];

      if (t0 === 0x74 && t1 === 0x52 && t2 === 0x4e && t3 === 0x53) {
        return null; // `tRNS` transparency chunk present
      }
      if (t0 === 0x49 && t1 === 0x44 && t2 === 0x41 && t3 === 0x54) {
        return true; // Reached image data with no `tRNS` chunk
      }
      if (t0 === 0x49 && t1 === 0x45 && t2 === 0x4e && t3 === 0x44) {
        break;
      }

      const next = pos + 12 + len;
      if (next <= pos || next > bytes.length) {
        break;
      }
      pos = next;
    }
  }

  return null;
}

function decodeBasicXmlEntities(raw: string): string {
  return raw
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&apos;/gi, "'");
}

function readTagAttributesMap(attrsRaw: string): Map<string, string> {
  const map = new Map<string, string>();
  const attrRegex = /([^\s=/>]+)\s*(?:=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let match: RegExpExecArray | null;
  while ((match = attrRegex.exec(attrsRaw)) !== null) {
    const name = match[1]?.toLowerCase();
    if (!name) continue;
    const rawValue = match[2] ?? match[3] ?? match[4] ?? "";
    map.set(name, decodeBasicXmlEntities(rawValue));
  }
  return map;
}

function parseViewportDimsFromString(raw: string | undefined): { width: number; height: number } | null {
  if (!raw) return null;
  let width = 0;
  let height = 0;
  for (const match of raw.matchAll(/([a-z-]+)\s*=\s*([^\s,;]+)/gi)) {
    const key = match[1]?.toLowerCase();
    const rawVal = (match[2] ?? "").replace(/px$/i, "");
    const num = Number.parseFloat(rawVal);
    if (!Number.isFinite(num) || num <= 0) continue;
    if (key === "width") width = num;
    else if (key === "height") height = num;
  }
  return width > 0 && height > 0 ? { width, height } : null;
}

/** Extracts linked stylesheet `href`s from fixed-layout XHTML markup. */
export function extractStylesheetHrefsFromMarkup(xhtml: string): string[] {
  const cleaned = xhtml.replace(/<!--[\s\S]*?-->/g, "");
  const hrefs: string[] = [];
  const linkRegex = /<link\b((?:"[^"]*"|'[^']*'|[^>"'])*?)\/?\s*>/gi;
  let match: RegExpExecArray | null;
  while ((match = linkRegex.exec(cleaned)) !== null) {
    const attrs = readTagAttributesMap(match[1] ?? "");
    const rel = attrs.get("rel")?.toLowerCase().split(/\s+/) ?? [];
    if (!rel.includes("stylesheet")) continue;
    const href = attrs.get("href")?.trim();
    if (href) {
      hrefs.push(href);
    }
  }
  return hrefs;
}

function isZeroPxTokens(rawValue: string, maxTokens = 4): boolean {
  const tokens = rawValue.trim().toLowerCase().split(/\s+/);
  if (tokens.length === 0 || tokens.length > maxTokens) return false;
  return tokens.every((tok) => tok === "0" || tok === "0px");
}

function parseSafeBackgroundColor(rawValue: string): string | null {
  const cleaned = rawValue.trim();
  const lower = cleaned.toLowerCase();
  if (!cleaned || lower === "none" || lower === "transparent") {
    return "";
  }
  if (/url\(|gradient\(|,/i.test(cleaned)) {
    return null;
  }
  if (
    /^#[0-9a-f]{3,8}$/i.test(cleaned) ||
    /^rgba?\(\s*[\d.,%\s/]+\)$/i.test(cleaned) ||
    /^[a-z]{3,20}$/i.test(cleaned)
  ) {
    return cleaned;
  }
  return null;
}

/**
 * Checks whether a fixed-layout XHTML page and its linked CSS describe strictly a single
 * `<img src="...">` inside an explicit fixed viewport using only simple, predictable layout rules.
 * Any complex CSS, text, links, SVGs, or `<style>` blocks return `null` so the iframe path renders them.
 */
export function parseSimpleImageFixedPage(
  xhtml: string,
  stylesheets: readonly string[],
  resolveRelativeHref: (href: string) => string
): SimpleImageFixedPage | null {
  const cleaned = xhtml.replace(/<!--[\s\S]*?-->/g, "");
  if (/<(?:style|script|svg)\b/i.test(cleaned)) {
    return null;
  }

  // Reject stylesheets with non-screen media queries on <link>.
  const linkRegex = /<link\b((?:"[^"]*"|'[^']*'|[^>"'])*?)\/?\s*>/gi;
  let linkMatch: RegExpExecArray | null;
  while ((linkMatch = linkRegex.exec(cleaned)) !== null) {
    const attrs = readTagAttributesMap(linkMatch[1] ?? "");
    const rel = attrs.get("rel")?.toLowerCase().split(/\s+/) ?? [];
    if (!rel.includes("stylesheet")) continue;
    const media = attrs.get("media")?.trim().toLowerCase();
    if (media && media !== "all" && media !== "screen") {
      return null;
    }
  }

  const htmlOpenMatch = /<html\b((?:"[^"]*"|'[^']*'|[^>"'])*)>/i.exec(cleaned);
  if (htmlOpenMatch && readTagAttributesMap(htmlOpenMatch[1] ?? "").has("style")) {
    return null;
  }

  let viewportDims: { width: number; height: number } | null = null;
  const metaRegex = /<meta\b((?:"[^"]*"|'[^']*'|[^>"'])*?)\/?\s*>/gi;
  let metaMatch: RegExpExecArray | null;
  while ((metaMatch = metaRegex.exec(cleaned)) !== null) {
    const attrs = readTagAttributesMap(metaMatch[1] ?? "");
    if (attrs.get("name")?.trim().toLowerCase() === "viewport") {
      viewportDims = parseViewportDimsFromString(attrs.get("content"));
      if (viewportDims) break;
    }
  }
  if (!viewportDims) {
    return null;
  }

  const bodyMatch = /<body\b((?:"[^"]*"|'[^']*'|[^>"'])*)>([\s\S]*?)<\/body\s*>/i.exec(cleaned);
  if (!bodyMatch) {
    return null;
  }
  const bodyAttrs = readTagAttributesMap(bodyMatch[1] ?? "");
  if (bodyAttrs.has("style")) {
    return null;
  }

  const bodyInner = (bodyMatch[2] ?? "").trim();
  const imgMatch = /^<img\b((?:"[^"]*"|'[^']*'|[^>"'])*?)(?:\s*\/>|\s*>(?:\s*<\/img\s*>)?)$/i.exec(
    bodyInner
  );
  if (!imgMatch) {
    return null;
  }

  const imgAttrs = readTagAttributesMap(imgMatch[1] ?? "");
  if (
    imgAttrs.has("style") ||
    imgAttrs.has("srcset") ||
    imgAttrs.has("usemap") ||
    imgAttrs.has("width") ||
    imgAttrs.has("height")
  ) {
    return null;
  }
  for (const attrName of imgAttrs.keys()) {
    if (attrName.startsWith("on")) {
      return null;
    }
  }

  const rawSrc = imgAttrs.get("src")?.trim() ?? "";
  if (!rawSrc || rawSrc.startsWith("#")) {
    return null;
  }
  const normalizedUri = rawSrc.replace(/[\u0000-\u0020]+/g, "").toLowerCase();
  if (
    normalizedUri.startsWith("javascript:") ||
    normalizedUri.startsWith("vbscript:") ||
    normalizedUri.startsWith("data:")
  ) {
    return null;
  }

  const resolvedImageHref = resolveRelativeHref(rawSrc);
  if (!resolvedImageHref) {
    return null;
  }

  let sawLeft = false;
  let sawRight = false;
  let align: "left" | "right" = "left";
  let sawWidth100 = false;
  let sawHeight100 = false;
  let objectFit: "fill" | "contain" | null = null;
  let backgroundColor: string | undefined;

  for (const cssText of stylesheets) {
    let css = cssText.replace(/\/\*[\s\S]*?\*\//g, "");
    css = css.replace(/@charset\s+(?:"[^"]*"|'[^']*')\s*;/gi, "");
    if (/@/.test(css)) {
      return null;
    }

    const ruleRegex = /([^{}]+)\{([^{}]*)\}/g;
    let lastEnd = 0;
    let ruleMatch: RegExpExecArray | null;
    while ((ruleMatch = ruleRegex.exec(css)) !== null) {
      if (css.slice(lastEnd, ruleMatch.index).trim().length > 0) {
        return null;
      }
      lastEnd = ruleMatch.index + ruleMatch[0].length;

      const selectors = (ruleMatch[1] ?? "")
        .split(",")
        .map((s) => s.trim().toLowerCase())
        .filter((s) => s.length > 0);
      if (selectors.length === 0) {
        return null;
      }

      let hasRoot = false;
      let hasImg = false;
      for (const sel of selectors) {
        if (sel === "html" || sel === "body") {
          hasRoot = true;
        } else if (sel === "img") {
          hasImg = true;
        } else {
          return null;
        }
      }
      if (hasRoot && hasImg) {
        return null;
      }

      const decls = (ruleMatch[2] ?? "").split(";");
      for (const rawDecl of decls) {
        const decl = rawDecl.trim();
        if (!decl) continue;
        const colonIdx = decl.indexOf(":");
        if (colonIdx <= 0) {
          return null;
        }
        const prop = decl.slice(0, colonIdx).trim().toLowerCase();
        const val = decl
          .slice(colonIdx + 1)
          .replace(/!\s*important\s*$/i, "")
          .trim();
        const valLower = val.toLowerCase();

        if (hasRoot) {
          if (
            prop === "margin" ||
            prop === "padding" ||
            prop === "margin-top" ||
            prop === "margin-right" ||
            prop === "margin-bottom" ||
            prop === "margin-left" ||
            prop === "padding-top" ||
            prop === "padding-right" ||
            prop === "padding-bottom" ||
            prop === "padding-left"
          ) {
            if (!isZeroPxTokens(valLower, 4)) return null;
          } else if (prop === "border") {
            if (valLower !== "0" && valLower !== "0px" && valLower !== "none") return null;
          } else if (prop === "font-size") {
            if (valLower !== "0" && valLower !== "0px") return null;
          } else if (prop === "line-height") {
            if (valLower !== "0" && valLower !== "0px" && valLower !== "1") return null;
          } else if (prop === "width" || prop === "height") {
            if (valLower !== "100%") return null;
          } else if (prop === "overflow" || prop === "overflow-x" || prop === "overflow-y") {
            if (valLower !== "hidden") return null;
          } else if (
            prop === "user-select" ||
            prop === "-webkit-user-select" ||
            prop === "-moz-user-select" ||
            prop === "-webkit-touch-callout"
          ) {
            // Harmless selection hint.
          } else if (prop === "background" || prop === "background-color") {
            const parsedBg = parseSafeBackgroundColor(val);
            if (parsedBg === null) return null;
            backgroundColor = parsedBg || undefined;
          } else {
            return null;
          }
        } else if (hasImg) {
          if (prop === "position") {
            if (valLower !== "absolute" && valLower !== "relative" && valLower !== "static") {
              return null;
            }
          } else if (prop === "left") {
            if (valLower !== "0" && valLower !== "0px") return null;
            sawLeft = true;
            align = "left";
          } else if (prop === "right") {
            if (valLower !== "0" && valLower !== "0px") return null;
            sawRight = true;
            align = "right";
          } else if (prop === "top") {
            if (valLower !== "0" && valLower !== "0px") return null;
          } else if (prop === "margin" || prop === "padding") {
            if (!isZeroPxTokens(valLower, 4)) return null;
          } else if (prop === "border") {
            if (valLower !== "0" && valLower !== "0px" && valLower !== "none") return null;
          } else if (prop === "display") {
            if (valLower !== "block") return null;
          } else if (
            prop === "user-select" ||
            prop === "-webkit-user-select" ||
            prop === "-webkit-user-drag"
          ) {
            // Harmless interaction hint.
          } else if (prop === "width") {
            if (valLower !== "100%") return null;
            sawWidth100 = true;
          } else if (prop === "height") {
            if (valLower !== "100%") return null;
            sawHeight100 = true;
          } else if (prop === "object-fit") {
            if (valLower !== "contain" && valLower !== "fill") return null;
            objectFit = valLower;
          } else {
            return null;
          }
        }
      }
    }

    if (css.slice(lastEnd).trim().length > 0) {
      return null;
    }
  }

  if (sawLeft && sawRight) {
    return null;
  }
  if (sawWidth100 !== sawHeight100) {
    return null;
  }

  const sizing: "natural" | "fill" | "contain" =
    sawWidth100 && sawHeight100 ? (objectFit === "contain" ? "contain" : "fill") : "natural";

  return {
    width: viewportDims.width,
    height: viewportDims.height,
    imageHref: resolvedImageHref,
    align,
    sizing,
    ...(backgroundColor ? { backgroundColor } : {}),
  };
}

/**
 * Computes direct `<img>` placement inside `.epub-fxl-frame-wrap` to match iframe
 * fixed-viewport positioning identically (including right-pinned double-wide spreads).
 */
export function computeDirectImageBoxPlacement(
  frameWidth: number,
  frameHeight: number,
  naturalWidth: number,
  naturalHeight: number,
  coverScale: number,
  align: "left" | "right",
  sizing: "natural" | "fill" | "contain"
): DirectImageBoxPlacement {
  const safeFrameW = Math.max(1, frameWidth);
  const safeFrameH = Math.max(1, frameHeight);
  const safeNatW = naturalWidth > 0 ? naturalWidth : safeFrameW;
  const safeNatH = naturalHeight > 0 ? naturalHeight : safeFrameH;
  const safeScale = Math.max(0.05, coverScale);

  if (sizing === "natural") {
    const widthPx = safeNatW * safeScale;
    const heightPx = safeNatH * safeScale;
    const leftPx = align === "right" ? (safeFrameW - safeNatW) * safeScale : 0;
    return { leftPx, widthPx, heightPx, objectFit: "" };
  }

  return {
    leftPx: 0,
    widthPx: safeFrameW * safeScale,
    heightPx: safeFrameH * safeScale,
    objectFit: sizing,
  };
}

function stripNonVisibleMarkupBlocks(markup: string): string {
  return markup
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<(script|noscript|template|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, "");
}

function stripHiddenElementsFromMarkup(markup: string): string {
  const tagRegex = /<(\/?)([a-z][a-z0-9:-]*)\b((?:"[^"]*"|'[^']*'|[^>"'])*?)(\/?)>/gi;
  let out = "";
  let pos = 0;
  let hiddenTag: string | null = null;
  let hiddenDepth = 0;
  let match: RegExpExecArray | null;

  while ((match = tagRegex.exec(markup)) !== null) {
    const isClosing = match[1] === "/";
    const tagName = (match[2] ?? "").toLowerCase();
    const attrsRaw = match[3] ?? "";
    const isSelfClosing = match[4] === "/";

    if (hiddenTag !== null) {
      if (tagName === hiddenTag) {
        if (isClosing) {
          hiddenDepth -= 1;
          if (hiddenDepth <= 0) {
            hiddenTag = null;
            hiddenDepth = 0;
            pos = match.index + match[0].length;
          }
        } else if (!isSelfClosing) {
          hiddenDepth += 1;
        }
      }
      continue;
    }

    if (!isClosing && readTagAttributesMap(attrsRaw).has("hidden")) {
      out += markup.slice(pos, match.index);
      if (isSelfClosing) {
        pos = match.index + match[0].length;
      } else {
        hiddenTag = tagName;
        hiddenDepth = 1;
      }
    }
  }

  if (hiddenTag === null) {
    out += markup.slice(pos);
  }
  return out;
}

function isZeroFontSizeValue(rawValue: string): boolean {
  const cleaned = rawValue.replace(/!\s*important\s*$/i, "").trim().toLowerCase();
  return /^0(?:\.0+)?(?:px|pt|em|rem|%|vw|vh)?$/i.test(cleaned);
}

function isAbsoluteNonZeroFontSize(rawValue: string): boolean {
  const cleaned = rawValue.replace(/!\s*important\s*$/i, "").trim().toLowerCase();
  if (!cleaned || isZeroFontSizeValue(cleaned)) {
    return false;
  }
  if (/^(?:em|rem|%|inherit|initial|unset|revert)$/i.test(cleaned)) {
    return false;
  }
  if (/^-?[\d.]+(?:em|rem|%)$/i.test(cleaned)) {
    return false;
  }
  return true;
}

/**
 * Returns `true` when a fixed-layout XHTML page (such as an FXL `nav.xhtml` linked to
 * `font-size: 0` reset CSS) paints no visible text, images, vectors, canvas, or media.
 */
export function isFixedLayoutHtmlVisuallyBlank(
  rawMarkup: string,
  stylesheets: readonly string[]
): { isBlank: boolean; background?: string } {
  const withoutComments = rawMarkup.replace(/<!--[\s\S]*?-->/g, "");
  const inlineStyles: string[] = [];
  const styleRegex = /<style\b[^>]*>([\s\S]*?)<\/style\s*>/gi;
  let styleMatch: RegExpExecArray | null;
  while ((styleMatch = styleRegex.exec(withoutComments)) !== null) {
    inlineStyles.push(styleMatch[1] ?? "");
  }

  let rootFontSizeZero = false;
  let hasAbsoluteNonZeroFontSize = false;
  let background: string | undefined;

  const inspectInlineDecl = (styleText: string, isRoot: boolean): void => {
    for (const rawDecl of styleText.split(";")) {
      const colonIdx = rawDecl.indexOf(":");
      if (colonIdx <= 0) continue;
      const prop = rawDecl.slice(0, colonIdx).trim().toLowerCase();
      const val = rawDecl.slice(colonIdx + 1).trim();
      if (isRoot && (prop === "background" || prop === "background-color")) {
        const parsedBg = parseSafeBackgroundColor(val.replace(/!\s*important\s*$/i, "").trim());
        if (parsedBg) background = parsedBg;
      } else if (prop === "font-size") {
        if (isRoot) {
          if (isZeroFontSizeValue(val)) rootFontSizeZero = true;
          else if (isAbsoluteNonZeroFontSize(val)) rootFontSizeZero = false;
        } else if (isAbsoluteNonZeroFontSize(val)) {
          hasAbsoluteNonZeroFontSize = true;
        }
      }
    }
  };

  for (const cssRaw of [...stylesheets, ...inlineStyles]) {
    const css = cssRaw
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/@charset\s+(?:"[^"]*"|'[^']*')\s*;/gi, "");
    const ruleRegex = /([^{}]+)\{([^{}]*)\}/g;
    let ruleMatch: RegExpExecArray | null;
    while ((ruleMatch = ruleRegex.exec(css)) !== null) {
      const selectors = (ruleMatch[1] ?? "")
        .split(",")
        .map((s) => s.trim().toLowerCase())
        .filter((s) => s.length > 0);
      if (selectors.length === 0) continue;
      const targetsRoot = selectors.some((s) => s === "html" || s === "body");
      const targetsOther = selectors.some((s) => s !== "html" && s !== "body");
      const decls = ruleMatch[2] ?? "";
      if (targetsRoot) {
        inspectInlineDecl(decls, true);
      }
      if (targetsOther) {
        inspectInlineDecl(decls, false);
      }
    }
  }

  const htmlOpen = /<html\b((?:"[^"]*"|'[^']*'|[^>"'])*)>/i.exec(withoutComments);
  if (htmlOpen) {
    const htmlStyle = readTagAttributesMap(htmlOpen[1] ?? "").get("style");
    if (htmlStyle) inspectInlineDecl(htmlStyle, true);
  }

  const bodyMatch = /<body\b((?:"[^"]*"|'[^']*'|[^>"'])*)>([\s\S]*?)<\/body\s*>/i.exec(
    withoutComments
  );
  if (bodyMatch) {
    const bodyAttrs = readTagAttributesMap(bodyMatch[1] ?? "");
    if (bodyAttrs.has("hidden")) {
      return { isBlank: true, background };
    }
    const bodyStyle = bodyAttrs.get("style");
    if (bodyStyle) inspectInlineDecl(bodyStyle, true);
  }

  const rawBody = bodyMatch ? (bodyMatch[2] ?? "") : withoutComments;
  const visibleBody = stripHiddenElementsFromMarkup(stripNonVisibleMarkupBlocks(rawBody));

  if (/<(?:img|svg|canvas|video|object)\b/i.test(visibleBody)) {
    return { isBlank: false, background };
  }

  // Check remaining inline styles inside visible body for explicit non-zero font sizes.
  const openTagRegex = /<[a-z][a-z0-9:-]*\b((?:"[^"]*"|'[^']*'|[^>"'])*)>/gi;
  let tagMatch: RegExpExecArray | null;
  while ((tagMatch = openTagRegex.exec(visibleBody)) !== null) {
    const inlineStyle = readTagAttributesMap(tagMatch[1] ?? "").get("style");
    if (inlineStyle) inspectInlineDecl(inlineStyle, false);
  }

  const visibleText = visibleBody
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  if (visibleText.length === 0) {
    return { isBlank: true, background };
  }
  if (rootFontSizeZero && !hasAbsoluteNonZeroFontSize) {
    return { isBlank: true, background };
  }
  return { isBlank: false, background };
}

export interface FixedThumbnailCropHint {
  crop?: "left" | "right";
  viewportWidth?: number;
  viewportHeight?: number;
}

function selectorTargetsImage(selector: string): boolean {
  const cleaned = selector.replace(/::?[a-z-]+(?:\([^)]*\))?/gi, "").trim();
  if (!cleaned) return false;
  const parts = cleaned.split(/[\s>+~]+/);
  const last = parts[parts.length - 1] ?? "";
  return /^img(?:$|[.#[])/i.test(last);
}

/**
 * Detects whether a fixed-layout EPUB XHTML page renders only one half of a shared double-wide
 * image via CSS (`width: 200%`, negative offset, `object-fit: cover`, or absolute positioning)
 * or SVG `viewBox`, so thumbnails crop cleanly to match the displayed page.
 */
export function detectFixedLayoutThumbnailCrop(
  rawMarkup: string,
  stylesheets: readonly string[]
): FixedThumbnailCropHint {
  const withoutComments = rawMarkup.replace(/<!--[\s\S]*?-->/g, "");
  const inlineStyles: string[] = [];
  const styleRegex = /<style\b[^>]*>([\s\S]*?)<\/style\s*>/gi;
  let styleMatch: RegExpExecArray | null;
  while ((styleMatch = styleRegex.exec(withoutComments)) !== null) {
    inlineStyles.push(styleMatch[1] ?? "");
  }

  let widthIs200 = false;
  let hasExplicitWidth = false;
  let sawPositionAbsolute = false;
  let sawLeftZero = false;
  let sawRightZero = false;
  let sawNegativeShift = false;
  let objectFitCover = false;
  let objectPositionSide: "left" | "right" | null = null;

  const inspectImgDecls = (declsText: string): void => {
    for (const rawDecl of declsText.split(";")) {
      const colonIdx = rawDecl.indexOf(":");
      if (colonIdx <= 0) continue;
      const prop = rawDecl.slice(0, colonIdx).trim().toLowerCase();
      const valLower = rawDecl
        .slice(colonIdx + 1)
        .replace(/!\s*important\s*$/i, "")
        .trim()
        .toLowerCase();
      if (!valLower) continue;

      if (prop === "width") {
        if (valLower !== "auto") {
          hasExplicitWidth = true;
          const pctMatch = /^([\d.]+)(?:%|vw)$/i.exec(valLower);
          if (pctMatch) {
            const pct = Number.parseFloat(pctMatch[1] ?? "");
            widthIs200 = Number.isFinite(pct) && pct >= 185 && pct <= 215;
          } else {
            widthIs200 = false;
          }
        }
      } else if (prop === "position") {
        if (valLower === "absolute" || valLower === "fixed") {
          sawPositionAbsolute = true;
        }
      } else if (prop === "left") {
        if (/^-?0(?:\.0+)?(?:px|%|em|rem|vw)?$/.test(valLower)) {
          sawLeftZero = true;
          sawRightZero = false;
        } else {
          const negPct = /^(-\d+(?:\.\d+)?)%$/.exec(valLower);
          if (negPct && Number.parseFloat(negPct[1] ?? "") <= -50) {
            sawNegativeShift = true;
          }
        }
      } else if (prop === "right") {
        if (/^-?0(?:\.0+)?(?:px|%|em|rem|vw)?$/.test(valLower)) {
          sawRightZero = true;
          sawLeftZero = false;
        }
      } else if (prop === "margin-left") {
        const negPct = /^(-\d+(?:\.\d+)?)%$/.exec(valLower);
        if (negPct && Number.parseFloat(negPct[1] ?? "") <= -50) {
          sawNegativeShift = true;
        }
      } else if (prop === "transform") {
        if (/translateX?\(\s*-\s*(?:5\d|[6-9]\d|\d{3,})(?:\.\d+)?%/i.test(valLower)) {
          sawNegativeShift = true;
        }
      } else if (prop === "object-fit") {
        objectFitCover = valLower === "cover";
      } else if (prop === "object-position") {
        if (/^(?:left|0(?:\.0+)?(?:px|%)?)(?:\s|$)/.test(valLower)) {
          objectPositionSide = "left";
        } else if (/^(?:right|100(?:\.0+)?%)(?:\s|$)/.test(valLower)) {
          objectPositionSide = "right";
        }
      }
    }
  };

  for (const cssRaw of [...stylesheets, ...inlineStyles]) {
    const css = cssRaw
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/@charset\s+(?:"[^"]*"|'[^']*')\s*;/gi, "");
    const ruleRegex = /([^{}]+)\{([^{}]*)\}/g;
    let ruleMatch: RegExpExecArray | null;
    while ((ruleMatch = ruleRegex.exec(css)) !== null) {
      const selectors = (ruleMatch[1] ?? "")
        .split(",")
        .map((s) => s.trim())
        .filter((s) => s.length > 0);
      if (selectors.some((sel) => selectorTargetsImage(sel))) {
        inspectImgDecls(ruleMatch[2] ?? "");
      }
    }
  }

  const bodyMatch = /<body\b[^>]*>([\s\S]*?)<\/body\s*>/i.exec(withoutComments);
  const bodyHtml = bodyMatch ? (bodyMatch[1] ?? "") : withoutComments;
  const imgTagMatch = /<img\b((?:"[^"]*"|'[^']*'|[^>"'])*?)>/i.exec(bodyHtml);
  if (imgTagMatch) {
    const inlineStyle = readTagAttributesMap(imgTagMatch[1] ?? "").get("style");
    if (inlineStyle) {
      inspectImgDecls(inlineStyle);
    }
  }

  if (widthIs200) {
    return { crop: sawRightZero || sawNegativeShift ? "right" : "left" };
  }

  if (objectFitCover && objectPositionSide) {
    return { crop: objectPositionSide };
  }

  const svgMatch = /<svg\b((?:"[^"]*"|'[^']*'|[^>"'])*?)>([\s\S]*?)<\/svg\s*>/i.exec(bodyHtml);
  if (svgMatch) {
    const svgAttrs = readTagAttributesMap(svgMatch[1] ?? "");
    const vbNums = (svgAttrs.get("viewbox") ?? "")
      .trim()
      .split(/[\s,]+/)
      .map((n) => Number.parseFloat(n));
    const imageMatch = /<image\b((?:"[^"]*"|'[^']*'|[^>"'])*?)>/i.exec(svgMatch[2] ?? "");
    if (vbNums.length >= 4 && vbNums.every(Number.isFinite) && imageMatch) {
      const vx = vbNums[0] ?? 0;
      const vw = vbNums[2] ?? 0;
      const imageAttrs = readTagAttributesMap(imageMatch[1] ?? "");
      const iw = Number.parseFloat((imageAttrs.get("width") ?? "").replace(/px$/i, ""));
      const rawX = imageAttrs.get("x")?.replace(/px$/i, "") ?? "0";
      const ix = Number.parseFloat(rawX);
      const safeX = Number.isFinite(ix) ? ix : 0;
      if (vw > 0 && Number.isFinite(iw) && iw > vw * 1.4) {
        return { crop: vx >= vw * 0.4 || safeX <= -vw * 0.4 ? "right" : "left" };
      }
    }
  }

  if (sawPositionAbsolute && !hasExplicitWidth && (sawLeftZero || sawRightZero)) {
    const metaRegex = /<meta\b((?:"[^"]*"|'[^']*'|[^>"'])*?)\/?\s*>/gi;
    let metaMatch: RegExpExecArray | null;
    while ((metaMatch = metaRegex.exec(withoutComments)) !== null) {
      const attrs = readTagAttributesMap(metaMatch[1] ?? "");
      if (attrs.get("name")?.trim().toLowerCase() === "viewport") {
        const vp = parseViewportDimsFromString(attrs.get("content"));
        if (vp) {
          return {
            crop: sawRightZero ? "right" : "left",
            viewportWidth: Math.round(vp.width),
            viewportHeight: Math.round(vp.height),
          };
        }
      }
    }
  }

  return {};
}

export interface FixedEvictionCandidateRank {
  outside: number;
  dist: number;
  behind: number;
  seq: number;
}

/**
 * Ranks cached FXL assets for eviction: outside runway -> farthest distance (`+3`/`+2` before
 * `-1`/`+1`) -> behind direction before ahead at equal distance -> oldest LRU (`seq`).
 */
export function compareFixedEvictionCandidates(
  a: FixedEvictionCandidateRank,
  b: FixedEvictionCandidateRank
): number {
  if (a.outside !== b.outside) return b.outside - a.outside;
  if (a.dist !== b.dist) return b.dist - a.dist;
  if (a.behind !== b.behind) return b.behind - a.behind;
  return a.seq - b.seq;
}

/** Returns true when loading another spread fits cleanly within the FXL memory budget. */
export function shouldPreloadExtendedFixedSpread(params: {
  totalLoadedBytes: number;
  estimatedSpreadBytes: number;
  maxBudgetBytes: number;
}): boolean {
  if (!Number.isFinite(params.maxBudgetBytes) || params.maxBudgetBytes <= 0) {
    return false;
  }
  const current = Number.isFinite(params.totalLoadedBytes) ? Math.max(0, params.totalLoadedBytes) : 0;
  const est = Number.isFinite(params.estimatedSpreadBytes)
    ? Math.max(0, params.estimatedSpreadBytes)
    : 0;
  return current + est <= params.maxBudgetBytes;
}

const FXL_BLANK_SKIP_TAGS = new Set([
  "SCRIPT",
  "STYLE",
  "NOSCRIPT",
  "TEMPLATE",
  "HEAD",
  "META",
  "LINK",
  "TITLE",
]);

const FXL_BLANK_PAINTED_TAGS = new Set([
  "IMG",
  "SVG",
  "CANVAS",
  "VIDEO",
  "AUDIO",
  "TABLE",
  "IFRAME",
  "OBJECT",
  "EMBED",
  "HR",
  "INPUT",
  "TEXTAREA",
  "SELECT",
  "BUTTON",
]);

function parseCssColorAlphaAndKey(raw: string | null | undefined): {
  alpha: number;
  normalized: string;
} {
  const clean = (raw ?? "").trim().toLowerCase().replace(/\s+/g, "");
  if (!clean || clean === "transparent" || clean === "none") {
    return { alpha: 0, normalized: "transparent" };
  }
  const rgbaMatch = clean.match(/^rgba\(([^)]+)\)$/);
  if (rgbaMatch) {
    const parts = rgbaMatch[1].split(",");
    if (parts.length === 4) {
      const a = Number.parseFloat(parts[3]);
      if (!Number.isFinite(a) || a <= 0.005) {
        return { alpha: 0, normalized: "transparent" };
      }
    }
  }
  return { alpha: 1, normalized: clean };
}

function hasVisibleBoxBorder(style: CSSStyleDeclaration | Record<string, string>): boolean {
  const edges = [
    ["borderTopWidth", "borderTopStyle"],
    ["borderRightWidth", "borderRightStyle"],
    ["borderBottomWidth", "borderBottomStyle"],
    ["borderLeftWidth", "borderLeftStyle"],
  ] as const;
  for (const [widthProp, styleProp] of edges) {
    const w = Number.parseFloat(style[widthProp] ?? "0");
    const s = (style[styleProp] ?? "none").trim().toLowerCase();
    if (Number.isFinite(w) && w > 0.01 && s !== "none" && s !== "hidden") {
      return true;
    }
  }
  return false;
}

/**
 * Checks a live FXL iframe `Document` using computed styles to detect visually blank pages
 * (such as `font-size: 0` + `hidden` `nav.xhtml` files with no visible text, artwork, or borders).
 */
export function isFixedIframeDocumentVisuallyBlank(doc: Document | null | undefined): boolean {
  const body = doc?.body;
  const view = doc?.defaultView;
  if (!body || !view || typeof view.getComputedStyle !== "function") {
    return false;
  }

  const bodyStyle = view.getComputedStyle(body);
  if (!bodyStyle) return false;
  const bodyBg = parseCssColorAlphaAndKey(bodyStyle.backgroundColor);

  const stack: Element[] = [body];
  let visited = 0;

  while (stack.length > 0) {
    if (++visited > 500) {
      return false;
    }
    const el = stack.pop()!;
    const tag = (el.tagName || "").toUpperCase();
    if (FXL_BLANK_SKIP_TAGS.has(tag)) continue;
    if (typeof el.hasAttribute === "function" && el.hasAttribute("hidden")) continue;

    const style = el === body ? bodyStyle : view.getComputedStyle(el);
    if (!style) return false;

    const display = (style.display ?? "").trim().toLowerCase();
    if (display === "none") continue;

    const opacity = Number.parseFloat(style.opacity ?? "1");
    if (Number.isFinite(opacity) && opacity <= 0.001) continue;

    const visibility = (style.visibility ?? "visible").trim().toLowerCase();
    const isSelfVisible = visibility !== "hidden" && visibility !== "collapse";

    if (isSelfVisible) {
      if (FXL_BLANK_PAINTED_TAGS.has(tag)) {
        return false;
      }

      const bgImg = (style.backgroundImage ?? "none").trim().toLowerCase();
      if (bgImg && bgImg !== "none") {
        return false;
      }

      const boxShadow = (style.boxShadow ?? "none").trim().toLowerCase();
      if (boxShadow && boxShadow !== "none") {
        return false;
      }

      if (el !== body) {
        if (hasVisibleBoxBorder(style)) {
          return false;
        }
        const elBg = parseCssColorAlphaAndKey(style.backgroundColor);
        if (elBg.alpha > 0.005 && elBg.normalized !== bodyBg.normalized) {
          return false;
        }
      }

      const fontSize = Number.parseFloat(style.fontSize ?? "16");
      const textAlpha = parseCssColorAlphaAndKey(style.color ?? "rgb(0,0,0)").alpha;
      const textVisible = (!Number.isFinite(fontSize) || fontSize > 0.01) && textAlpha > 0.01;
      if (textVisible) {
        const children = el.childNodes;
        for (let i = 0; i < children.length; i += 1) {
          const child = children[i];
          if (child.nodeType === 3 && (child.textContent ?? "").trim().length > 0) {
            return false;
          }
        }
      }
    }

    const childNodes = el.childNodes;
    for (let i = childNodes.length - 1; i >= 0; i -= 1) {
      const child = childNodes[i];
      if (child.nodeType === 1) {
        stack.push(child as Element);
      }
    }
  }

  return true;
}
