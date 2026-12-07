import test from "node:test";
import assert from "node:assert/strict";
import {
  adoptFileToCurrentRealm,
  computeFileFnv1aFingerprint,
  inspectBookSource,
  MAX_CENTRAL_DIR_READ,
} from "../src/book-inspect.ts";

const textEncoder = new TextEncoder();

function sourceFromBytes(name, bytes) {
  return {
    name,
    size: bytes.length,
    readSlice: async (start, end) => bytes.subarray(start, end),
  };
}

function buildMinimalZip(entryNames, commentBytes = new Uint8Array(0)) {
  const localChunks = [];
  const cdChunks = [];
  let offset = 0;

  for (const name of entryNames) {
    const nameBytes = textEncoder.encode(name);
    const localHeader = new Uint8Array(30 + nameBytes.length);
    const localView = new DataView(localHeader.buffer);
    localView.setUint32(0, 0x04034b50, true); // PK\x03\x04
    localView.setUint16(26, nameBytes.length, true);
    localHeader.set(nameBytes, 30);
    localChunks.push(localHeader);

    const cdHeader = new Uint8Array(46 + nameBytes.length);
    const cdView = new DataView(cdHeader.buffer);
    cdView.setUint32(0, 0x02014b50, true); // PK\x01\x02
    cdView.setUint16(28, nameBytes.length, true);
    cdView.setUint32(42, offset, true);
    cdHeader.set(nameBytes, 46);
    cdChunks.push(cdHeader);

    offset += localHeader.length;
  }

  const cdOffset = offset;
  const cdSize = cdChunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const eocd = new Uint8Array(22 + commentBytes.length);
  const eocdView = new DataView(eocd.buffer);
  eocdView.setUint32(0, 0x06054b50, true); // PK\x05\x06
  eocdView.setUint16(8, entryNames.length, true);
  eocdView.setUint16(10, entryNames.length, true);
  eocdView.setUint32(12, cdSize, true);
  eocdView.setUint32(16, cdOffset, true);
  eocdView.setUint16(20, commentBytes.length, true);
  eocd.set(commentBytes, 22);

  const totalSize = cdOffset + cdSize + eocd.length;
  const out = new Uint8Array(totalSize);
  let cursor = 0;
  for (const chunk of [...localChunks, ...cdChunks, eocd]) {
    out.set(chunk, cursor);
    cursor += chunk.length;
  }
  return out;
}

test("inspectBookSource rejects empty, unsupported, and extensionless files", async () => {
  const unsupported = await inspectBookSource(
    sourceFromBytes("notes.txt", textEncoder.encode("hello"))
  );
  assert.equal(unsupported.ok, false);
  assert.equal(unsupported.errorTitle, "Unsupported file format");

  const noExt = await inspectBookSource(sourceFromBytes("README", textEncoder.encode("hello")));
  assert.equal(noExt.ok, false);
  assert.equal(noExt.errorTitle, "Unsupported file format");

  for (const name of ["empty.epub", "empty.pdf", "empty.cbz"]) {
    const empty = await inspectBookSource(sourceFromBytes(name, new Uint8Array(0)));
    assert.equal(empty.ok, false);
    assert.equal(empty.errorTitle, "Empty file");
  }
});

test("inspectBookSource validates PDF header and trailer", async () => {
  const validPdf = textEncoder.encode("%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF\n");
  const okResult = await inspectBookSource(sourceFromBytes("book.pdf", validPdf));
  assert.deepEqual(okResult, {
    ok: true,
    format: "pdf",
    formatLabel: "PDF Document",
  });

  const missingEof = textEncoder.encode("%PDF-1.7\n1 0 obj\n<<>>\nendobj\n");
  const badResult = await inspectBookSource(sourceFromBytes("broken.pdf", missingEof));
  assert.equal(badResult.ok, false);
  assert.equal(badResult.errorTitle, "Broken PDF file");
});

test("inspectBookSource matches true EOCD via commentLength when archive comment contains PK\\x05\\x06", async () => {
  // Craft a ZIP archive comment containing a decoy PK\x05\x06 signature with invalid sizes/commentLength.
  const commentWithFakeEocd = new Uint8Array(32);
  const fakeView = new DataView(commentWithFakeEocd.buffer);
  fakeView.setUint32(4, 0x06054b50, true); // PK\x05\x06 inside comment
  fakeView.setUint32(16, 0x7fffffff, true); // bogus cdSize
  fakeView.setUint32(20, 0x7fffffff, true); // bogus cdOffset
  fakeView.setUint16(24, 0, true); // mismatch vs remaining bytes to EOF

  const epubBytes = buildMinimalZip(["META-INF/container.xml"], commentWithFakeEocd);
  const epubResult = await inspectBookSource(sourceFromBytes("commented.epub", epubBytes));
  assert.deepEqual(epubResult, {
    ok: true,
    format: "epub",
    formatLabel: "EPUB Book",
  });

  const cbzBytes = buildMinimalZip(["001.jpg"], commentWithFakeEocd);
  const cbzResult = await inspectBookSource(sourceFromBytes("commented.cbz", cbzBytes));
  assert.deepEqual(cbzResult, {
    ok: true,
    format: "cbz",
    formatLabel: "CBZ Comic",
  });
});

test("inspectBookSource passes through large central directories (> 2 MiB) while rejecting out-of-bounds CD", async () => {
  const largeCdSize = MAX_CENTRAL_DIR_READ + 512;
  const cdOffset = 100;
  const totalSize = cdOffset + largeCdSize + 22;

  const makeVirtualLargeZip = (declaredCdSize, declaredCdOffset) => {
    const eocd = new Uint8Array(22);
    const eocdView = new DataView(eocd.buffer);
    eocdView.setUint32(0, 0x06054b50, true);
    eocdView.setUint32(12, declaredCdSize, true);
    eocdView.setUint32(16, declaredCdOffset, true);
    eocdView.setUint16(20, 0, true);

    return {
      name: "large.cbz",
      size: totalSize,
      readSlice: async (start, end) => {
        if (start === 0 && end <= 4) {
          return new Uint8Array([0x50, 0x4b, 0x03, 0x04]).subarray(0, end);
        }
        if (end === totalSize && start <= totalSize - 22) {
          const slice = new Uint8Array(end - start);
          slice.set(eocd, slice.length - 22);
          return slice;
        }
        throw new Error(`Unexpected CD slice read [${start}, ${end}) for >2 MiB central directory`);
      },
    };
  };

  const passResult = await inspectBookSource(makeVirtualLargeZip(largeCdSize, cdOffset));
  assert.deepEqual(passResult, {
    ok: true,
    format: "cbz",
    formatLabel: "CBZ Comic",
  });

  const outOfBoundsResult = await inspectBookSource(makeVirtualLargeZip(largeCdSize + 100, cdOffset));
  assert.equal(outOfBoundsResult.ok, false);
  assert.equal(outOfBoundsResult.errorTitle, "Broken CBZ file");
});

test("inspectBookSource normalizes backslash and ./ paths in EPUBs and rejects missing EPUB/CBZ content", async () => {
  const backslashEpub = buildMinimalZip([".\\META-INF\\container.xml"]);
  const backslashResult = await inspectBookSource(sourceFromBytes("win.epub", backslashEpub));
  assert.deepEqual(backslashResult, {
    ok: true,
    format: "epub",
    formatLabel: "EPUB Book",
  });

  const opfEpub = buildMinimalZip(["./OEBPS\\package.opf"]);
  const opfResult = await inspectBookSource(sourceFromBytes("opf.epub", opfEpub));
  assert.deepEqual(opfResult, {
    ok: true,
    format: "epub",
    formatLabel: "EPUB Book",
  });

  const invalidEpub = buildMinimalZip(["chapter1.xhtml"]);
  const badEpubResult = await inspectBookSource(sourceFromBytes("not-an-epub.epub", invalidEpub));
  assert.equal(badEpubResult.ok, false);
  assert.equal(badEpubResult.errorTitle, "Invalid EPUB file");

  const invalidCbz = buildMinimalZip(["__MACOSX/001.png", ".hidden.jpg", "readme.txt"]);
  const badCbzResult = await inspectBookSource(sourceFromBytes("empty-comic.cbz", invalidCbz));
  assert.equal(badCbzResult.ok, false);
  assert.equal(badCbzResult.errorTitle, "Invalid CBZ file");
});

test("adoptFileToCurrentRealm preserves local Files and re-wraps foreign-realm Files", async () => {
  const payload = textEncoder.encode("sample-book-header");
  const localFile = new File([payload], "local.epub", {
    type: "application/epub+zip",
    lastModified: 1_700_000_000_000,
  });

  assert.equal(adoptFileToCurrentRealm(localFile, File), localFile);

  class ForeignRealmFile extends Blob {
    constructor(parts, name, options = {}) {
      super(parts, options);
      this.name = name;
      this.lastModified = options.lastModified ?? 0;
    }
  }

  const foreignFile = new ForeignRealmFile([payload], "foreign.cbz", {
    type: "application/vnd.comicbook+zip",
    lastModified: 1_700_000_123_456,
  });

  const adopted = adoptFileToCurrentRealm(foreignFile, File);
  assert.notEqual(adopted, foreignFile);
  assert.equal(adopted instanceof File, true);
  assert.equal(adopted.name, "foreign.cbz");
  assert.equal(adopted.type, "application/vnd.comicbook+zip");
  assert.equal(adopted.lastModified, 1_700_000_123_456);
  const bytes = new Uint8Array(await adopted.slice(0, 6).arrayBuffer());
  assert.equal(new TextDecoder().decode(bytes), "sample");
});

test("computeFileFnv1aFingerprint matches Rust 128-bit FNV-1a vectors across small, medium, and large files", async () => {
  const smallBytes = textEncoder.encode("Setsuha-FNV1a-Test-Vector");
  const midBytes = Uint8Array.from({ length: 70_000 }, (_, i) => i % 199);
  const largeBytes = Uint8Array.from({ length: 200_000 }, (_, i) => i % 251);

  assert.equal(
    await computeFileFnv1aFingerprint(sourceFromBytes("small.bin", smallBytes)),
    "1c09093e9277aa52117c042c5bf50edb"
  );
  assert.equal(
    await computeFileFnv1aFingerprint(sourceFromBytes("mid.bin", midBytes)),
    "389a362c531c149e83dab745b4f78353"
  );
  assert.equal(
    await computeFileFnv1aFingerprint(new File([largeBytes], "large.bin")),
    "ae73af8f064aaff3eb2644807c97d880"
  );
});
