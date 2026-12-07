// Lightweight ZIP and PDF pre-validation that reads small header/tail slices
// before handing large books off to the Rust backend.

export type BookFormat = "epub" | "pdf" | "cbz";

export interface BookSource {
  name: string;
  size: number;
  modifiedMs?: number;
  readSlice: (start: number, end: number) => Promise<Uint8Array>;
  file?: File;
  isStartup?: boolean;
}

export type InspectResult =
  | {
      ok: true;
      format: BookFormat;
      formatLabel: string;
    }
  | {
      ok: false;
      errorTitle: string;
      errorMessage: string;
    };

export const FORMAT_LABELS: Record<BookFormat, string> = {
  epub: "EPUB Book",
  pdf: "PDF Document",
  cbz: "CBZ Comic",
};

const COMIC_IMAGE_EXTENSIONS = new Set([
  ".jpg",
  ".jpeg",
  ".png",
  ".webp",
  ".gif",
  ".bmp",
  ".avif",
]);

export const MAX_CENTRAL_DIR_READ = 2 * 1024 * 1024;
export const ZIP_TAIL_WINDOW = 65558;
export const PDF_TAIL_WINDOW = 65536;
export const FNV1A_FINGERPRINT_SAMPLE_BYTES = 64 * 1024;

const FNV1A_128_OFFSET = 0x6c62272e07bb014262b821756295c58dn;
const FNV1A_128_PRIME = 0x0000000001000000000000000000013bn;
const U128_MASK = (1n << 128n) - 1n;

/** Computes Rust's exact 128-bit FNV-1a partial fingerprint from size + head/tail 64 KB samples. */
export function computeFnv1a128FromSamples(
  fileSize: number,
  head: Uint8Array,
  tail: Uint8Array = new Uint8Array(0)
): string {
  const safeSize = Number.isFinite(fileSize) && fileSize > 0 ? Math.floor(fileSize) : 0;
  let hash = FNV1A_128_OFFSET;
  const feed = (bytes: Uint8Array): void => {
    for (let i = 0; i < bytes.length; i += 1) {
      hash = ((hash ^ BigInt(bytes[i])) * FNV1A_128_PRIME) & U128_MASK;
    }
  };

  const sizeBuf = new Uint8Array(8);
  const sizeView = new DataView(sizeBuf.buffer);
  sizeView.setUint32(0, safeSize >>> 0, true);
  sizeView.setUint32(4, Math.floor(safeSize / 0x1_0000_0000) >>> 0, true);
  feed(sizeBuf);
  feed(head);
  if (tail.length > 0) {
    feed(tail);
  }

  return hash.toString(16).padStart(32, "0");
}

/** Reads at most the first and last 64 KB of a File/BookSource and returns its 32-char hex FNV-1a fingerprint. */
export async function computeFileFnv1aFingerprint(
  source: Pick<BookSource, "size" | "readSlice"> | File
): Promise<string> {
  const fileSize = Number.isFinite(source.size) && source.size > 0 ? Math.floor(source.size) : 0;
  const readSlice = async (start: number, end: number): Promise<Uint8Array> => {
    if ("readSlice" in source) {
      return source.readSlice(start, end);
    }
    return new Uint8Array(await source.slice(start, end).arrayBuffer());
  };

  const headLen = Math.min(FNV1A_FINGERPRINT_SAMPLE_BYTES, fileSize);
  const head = headLen > 0 ? await readSlice(0, headLen) : new Uint8Array(0);

  let tail: Uint8Array = new Uint8Array(0);
  if (fileSize > FNV1A_FINGERPRINT_SAMPLE_BYTES) {
    const tailLen = Math.min(
      FNV1A_FINGERPRINT_SAMPLE_BYTES,
      fileSize - FNV1A_FINGERPRINT_SAMPLE_BYTES
    );
    if (tailLen > 0) {
      tail = await readSlice(fileSize - tailLen, fileSize);
    }
  }

  return computeFnv1a128FromSamples(fileSize, head, tail);
}

function getExtension(fileName: string): string {
  const dotIndex = fileName.lastIndexOf(".");
  if (dotIndex <= 0 || dotIndex === fileName.length - 1) {
    return "";
  }
  return fileName.slice(dotIndex).toLowerCase();
}

function decodeAscii(bytes: Uint8Array): string {
  return new TextDecoder("latin1").decode(bytes);
}

/** Validates PDF header (%PDF-) and trailer (%%EOF) using small slices so large PDFs open fast. */
async function inspectPdfSource(source: BookSource): Promise<InspectResult> {
  if (source.size < 16) {
    return {
      ok: false,
      errorTitle: "Broken PDF file",
      errorMessage: "This file is not a valid PDF or appears to be incomplete or corrupted.",
    };
  }

  const headBytes = await source.readSlice(0, Math.min(1024, source.size));
  const tailStart = Math.max(0, source.size - PDF_TAIL_WINDOW);
  const tailBytes = await source.readSlice(tailStart, source.size);

  if (!decodeAscii(headBytes).includes("%PDF-") || !decodeAscii(tailBytes).includes("%%EOF")) {
    return {
      ok: false,
      errorTitle: "Broken PDF file",
      errorMessage: "This file is not a valid PDF or appears to be incomplete or corrupted.",
    };
  }

  return {
    ok: true,
    format: "pdf",
    formatLabel: FORMAT_LABELS.pdf,
  };
}

function parseCentralDirectoryNames(cdBytes: Uint8Array): string[] {
  const names: string[] = [];
  const view = new DataView(cdBytes.buffer, cdBytes.byteOffset, cdBytes.byteLength);
  const utf8Decoder = new TextDecoder("utf-8");
  let pos = 0;

  while (pos + 46 <= cdBytes.length) {
    // Central Directory File Header signature: PK\x01\x02
    if (
      cdBytes[pos] !== 0x50 ||
      cdBytes[pos + 1] !== 0x4b ||
      cdBytes[pos + 2] !== 0x01 ||
      cdBytes[pos + 3] !== 0x02
    ) {
      break;
    }

    const nameLen = view.getUint16(pos + 28, true);
    const extraLen = view.getUint16(pos + 30, true);
    const commentLen = view.getUint16(pos + 32, true);
    const nameStart = pos + 46;
    const nameEnd = nameStart + nameLen;

    if (nameEnd > cdBytes.length) {
      break;
    }

    names.push(utf8Decoder.decode(cdBytes.subarray(nameStart, nameEnd)));
    pos = nameEnd + extraLen + commentLen;
  }

  return names;
}

function normalizeZipEntryName(name: string): string {
  let normalized = name.replace(/\\/g, "/");
  while (normalized.startsWith("/") || normalized.startsWith("./")) {
    normalized = normalized.startsWith("/") ? normalized.slice(1) : normalized.slice(2);
  }
  return normalized;
}

function hasValidEpubEntries(entryNames: string[]): boolean {
  return entryNames.some((name) => {
    const lower = normalizeZipEntryName(name).toLowerCase();
    return (
      lower === "meta-inf/container.xml" ||
      lower === "mimetype" ||
      lower.endsWith(".opf")
    );
  });
}

function hasValidCbzImages(entryNames: string[]): boolean {
  return entryNames.some((name) => {
    const normalized = name.replace(/\\/g, "/");
    if (!normalized || normalized.endsWith("/")) return false;
    const segments = normalized.split("/").filter(Boolean);
    if (segments.length === 0) return false;
    if (segments.some((seg) => seg.toLowerCase() === "__macosx" || seg.startsWith("."))) {
      return false;
    }
    const baseName = segments[segments.length - 1];
    const ext = getExtension(baseName);
    return COMIC_IMAGE_EXTENSIONS.has(ext);
  });
}

/** Validates ZIP-based book archives (EPUB and CBZ) via header, EOCD, and entry names. */
async function inspectZipBookSource(source: BookSource, format: "epub" | "cbz"): Promise<InspectResult> {
  const upperFormat = format.toUpperCase();
  if (source.size < 22) {
    return {
      ok: false,
      errorTitle: `Broken ${upperFormat} file`,
      errorMessage: `This file is corrupted or is not a valid ${upperFormat} archive.`,
    };
  }

  const headBytes = await source.readSlice(0, 4);
  if (
    headBytes.length < 4 ||
    headBytes[0] !== 0x50 ||
    headBytes[1] !== 0x4b ||
    headBytes[2] !== 0x03 ||
    headBytes[3] !== 0x04
  ) {
    return {
      ok: false,
      errorTitle: `Broken ${upperFormat} file`,
      errorMessage: `This file is corrupted or is not a valid ${upperFormat} archive.`,
    };
  }

  const tailStart = Math.max(0, source.size - ZIP_TAIL_WINDOW);
  const tailBytes = await source.readSlice(tailStart, source.size);
  const tailView = new DataView(tailBytes.buffer, tailBytes.byteOffset, tailBytes.byteLength);

  // Scan backwards for End of Central Directory (PK\x05\x06) whose comment length reaches EOF,
  // so matching bytes inside an archive comment are never mistaken for the real EOCD record.
  let eocdPos = -1;
  for (let i = tailBytes.length - 22; i >= 0; i--) {
    if (
      tailBytes[i] === 0x50 &&
      tailBytes[i + 1] === 0x4b &&
      tailBytes[i + 2] === 0x05 &&
      tailBytes[i + 3] === 0x06
    ) {
      const commentLength = tailView.getUint16(i + 20, true);
      if (commentLength === tailBytes.length - (i + 22)) {
        eocdPos = i;
        break;
      }
    }
  }

  if (eocdPos === -1 || eocdPos + 22 > tailBytes.length) {
    return {
      ok: false,
      errorTitle: `Broken ${upperFormat} file`,
      errorMessage: "This archive appears to be incomplete or corrupted.",
    };
  }

  const cdSize = tailView.getUint32(eocdPos + 12, true);
  const cdOffset = tailView.getUint32(eocdPos + 16, true);
  const isZip64 = cdOffset === 0xffffffff || cdSize === 0xffffffff;

  if (!isZip64) {
    if (cdSize === 0 || cdOffset + cdSize > source.size) {
      return {
        ok: false,
        errorTitle: `Broken ${upperFormat} file`,
        errorMessage: "This archive appears to be incomplete or corrupted.",
      };
    }

    // Large central directories (> 2 MiB) pass through to Rust's ZipArchive validator,
    // matching ZIP64 handling so truncated CD reads never falsely reject huge valid books.
    if (cdSize <= MAX_CENTRAL_DIR_READ) {
      const cdBytes = await source.readSlice(cdOffset, cdOffset + cdSize);
      const entryNames = parseCentralDirectoryNames(cdBytes);

      if (entryNames.length === 0) {
        return {
          ok: false,
          errorTitle: `Broken ${upperFormat} file`,
          errorMessage: "This archive appears to be incomplete or corrupted.",
        };
      }

      if (format === "epub" && !hasValidEpubEntries(entryNames)) {
        return {
          ok: false,
          errorTitle: "Invalid EPUB file",
          errorMessage:
            "This archive does not contain valid EPUB book structure (missing META-INF/container.xml).",
        };
      }

      if (format === "cbz" && !hasValidCbzImages(entryNames)) {
        return {
          ok: false,
          errorTitle: "Invalid CBZ file",
          errorMessage: "This CBZ archive does not contain any readable comic page images.",
        };
      }
    }
  }

  return {
    ok: true,
    format,
    formatLabel: FORMAT_LABELS[format],
  };
}

/** Detects file type and checks basic integrity without reading the whole book into memory. */
export async function inspectBookSource(source: BookSource): Promise<InspectResult> {
  const ext = getExtension(source.name);
  if (ext !== ".epub" && ext !== ".pdf" && ext !== ".cbz") {
    const extLabel = ext ? `"${ext}"` : "no file extension";
    return {
      ok: false,
      errorTitle: "Unsupported file format",
      errorMessage: `Setsuha opens EPUB, PDF and CBZ files. This file has ${extLabel} and cannot be opened.`,
    };
  }

  if (source.size === 0) {
    return {
      ok: false,
      errorTitle: "Empty file",
      errorMessage: "This file is empty (0 bytes) and cannot be opened.",
    };
  }

  try {
    if (ext === ".pdf") {
      return await inspectPdfSource(source);
    }
    return await inspectZipBookSource(source, ext === ".epub" ? "epub" : "cbz");
  } catch (err) {
    return {
      ok: false,
      errorTitle: "Could not read file",
      errorMessage: `Setsuha could not read this file: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

/**
 * Re-wraps a File dropped inside an EPUB iframe into the main window's realm.
 * In Chromium/WebView2, calling `file.slice().arrayBuffer()` on a File whose owning
 * iframe was navigated to `about:blank` or detached hangs forever; re-wrapping clones
 * the underlying OS Blob handle into the main realm without reading the file into RAM.
 */
export function adoptFileToCurrentRealm(file: File, FileCtor: typeof File = File): File {
  if ((file as unknown) instanceof FileCtor) {
    return file;
  }
  return new FileCtor([file], file.name, {
    type: file.type,
    lastModified: file.lastModified,
  });
}
