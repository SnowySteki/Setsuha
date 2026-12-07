import test from "node:test";
import assert from "node:assert/strict";

import {
  EPUB_CAPTURE_CHANNEL_NAME,
  MAX_REFLOW_CAPTURE_BYTES,
  MAX_REFLOW_CAPTURE_SPREADS,
  ReflowCaptureCache,
  buildCapturedSpreadGlSpecsFromBitmap,
  buildEpubCaptureChannelName,
  buildReflowCaptureEnvKey,
  buildReflowSpreadCacheKey,
  createReflowOsCaptureClient,
  estimateCaptureBitmapBytes,
} from "../src/epub-reflow-capture.ts";
import { computeReflowSlotMetrics, createDefaultEpubTypography } from "../src/epub-reflow-layout.ts";

function makeFakeBitmap(width = 1600, height = 900) {
  let closed = 0;
  return {
    width,
    height,
    get closeCount() {
      return closed;
    },
    close() {
      closed += 1;
    },
  };
}

function makeFakeSpread(leftSec, leftPage, rightSec = null, rightPage = null) {
  const left = { sectionIndex: leftSec, pageIndex: leftPage, pageCount: 10 };
  if (rightSec === null) {
    return {
      left: null,
      right: null,
      center: left,
      twoPage: false,
      rtl: false,
      orderedPages: [left],
    };
  }
  const right = { sectionIndex: rightSec, pageIndex: rightPage ?? 0, pageCount: 10 };
  return {
    left,
    right,
    center: null,
    twoPage: true,
    rtl: false,
    orderedPages: [left, right],
  };
}

test("buildReflowCaptureEnvKey invalidates on resize, DPI, typography, theme, spread, RTL, and search changes", () => {
  const metricsTwo = computeReflowSlotMetrics(1400, 900, true, "normal");
  const base = {
    docEpoch: 1,
    sheetWidth: 1400,
    sheetHeight: 900,
    dpr: 1.5,
    metrics: metricsTwo,
    fontScale: 1.0,
    theme: "light",
    typographyKey: "18.00:light:default:1.6:0.00:0.00",
    packageDir: "ltr",
    bookRtl: false,
    searchQuery: "",
    searchTarget: null,
  };

  const k0 = buildReflowCaptureEnvKey(base);
  assert.equal(k0, buildReflowCaptureEnvKey({ ...base }));

  assert.notEqual(k0, buildReflowCaptureEnvKey({ ...base, docEpoch: 2 }));
  assert.notEqual(k0, buildReflowCaptureEnvKey({ ...base, sheetWidth: 1401 }));
  assert.notEqual(k0, buildReflowCaptureEnvKey({ ...base, sheetHeight: 902 }));
  assert.notEqual(k0, buildReflowCaptureEnvKey({ ...base, dpr: 2.0 }));
  assert.notEqual(k0, buildReflowCaptureEnvKey({ ...base, fontScale: 1.1 }));
  assert.notEqual(k0, buildReflowCaptureEnvKey({ ...base, theme: "dark" }));
  assert.notEqual(
    k0,
    buildReflowCaptureEnvKey({ ...base, typographyKey: "18.00:light:serif:1.6:0.00:0.00" })
  );
  assert.notEqual(
    k0,
    buildReflowCaptureEnvKey({
      ...base,
      metrics: computeReflowSlotMetrics(1400, 900, false, "normal"),
    })
  );
  assert.notEqual(k0, buildReflowCaptureEnvKey({ ...base, bookRtl: true }));
  assert.notEqual(k0, buildReflowCaptureEnvKey({ ...base, searchQuery: "apple" }));

  const kSearch = buildReflowCaptureEnvKey({
    ...base,
    searchQuery: "apple",
    searchTarget: { sectionIndex: 3, matchIndexInSection: 1 },
  });
  assert.notEqual(
    kSearch,
    buildReflowCaptureEnvKey({
      ...base,
      searchQuery: "apple",
      searchTarget: { sectionIndex: 3, matchIndexInSection: 2 },
    })
  );
});

test("ReflowCaptureCache enforces 3-spread LRU cap, byte cap, pinning, and closes evicted bitmaps", () => {
  const cache = new ReflowCaptureCache({
    maxSpreads: MAX_REFLOW_CAPTURE_SPREADS,
    maxBytes: MAX_REFLOW_CAPTURE_BYTES,
  });
  const env = "env-a";

  const b1 = makeFakeBitmap(1200, 800);
  const b2 = makeFakeBitmap(1200, 800);
  const b3 = makeFakeBitmap(1200, 800);
  const b4 = makeFakeBitmap(1200, 800);

  assert.equal(cache.put(env, "s1", b1), true);
  assert.equal(cache.put(env, "s2", b2), true);
  assert.equal(cache.put(env, "s3", b3), true);
  assert.equal(cache.getSize(), 3);

  // Touch s1 so s2 becomes least-recently-used.
  assert.equal(cache.get(env, "s1"), b1);
  assert.equal(cache.put(env, "s4", b4), true);

  assert.equal(cache.getSize(), 3);
  assert.equal(cache.has(env, "s2"), false);
  assert.equal(b2.closeCount, 1);
  assert.equal(b1.closeCount, 0);
  assert.equal(b3.closeCount, 0);
  assert.equal(b4.closeCount, 0);

  // Pin s1 and s3, then insert another entry -> evicts unpinned s4.
  cache.pin(["s1", "s3"]);
  const b5 = makeFakeBitmap(1200, 800);
  assert.equal(cache.put(env, "s5", b5), true);
  assert.equal(cache.has(env, "s1"), true);
  assert.equal(cache.has(env, "s3"), true);
  assert.equal(cache.has(env, "s4"), false);
  assert.equal(b4.closeCount, 1);
  cache.unpinAll();

  // Environment invalidation immediately closes all remaining bitmaps.
  cache.setEnvironment("env-b");
  assert.equal(cache.getSize(), 0);
  assert.equal(cache.getTotalBytes(), 0);
  assert.equal(b1.closeCount, 1);
  assert.equal(b3.closeCount, 1);
  assert.equal(b5.closeCount, 1);

  // Byte-cap trim: two 4K-ish spreads (~31.9 MiB each) fit under 72 MiB, third evicts oldest.
  const k1 = makeFakeBitmap(3840, 2080);
  const k2 = makeFakeBitmap(3840, 2080);
  const k3 = makeFakeBitmap(3840, 2080);
  assert.equal(cache.put("env-b", "4k-1", k1), true);
  assert.equal(cache.put("env-b", "4k-2", k2), true);
  assert.equal(cache.getSize(), 2);
  assert.equal(cache.put("env-b", "4k-3", k3), true);
  assert.equal(cache.getSize(), 2);
  assert.ok(cache.getTotalBytes() <= MAX_REFLOW_CAPTURE_BYTES);
  assert.equal(k1.closeCount, 1);

  // Oversized bitmap above maxBytes is rejected and closed immediately.
  const huge = makeFakeBitmap(5000, 5000);
  assert.equal(estimateCaptureBitmapBytes(5000, 5000) > MAX_REFLOW_CAPTURE_BYTES, true);
  assert.equal(cache.put("env-b", "huge", huge), false);
  assert.equal(huge.closeCount, 1);

  cache.clear();
  assert.equal(k2.closeCount, 1);
  assert.equal(k3.closeCount, 1);
});

test("buildCapturedSpreadGlSpecsFromBitmap splits two-page spreads cleanly and shares one bitmap", () => {
  const bitmap = makeFakeBitmap(2400, 1400);
  const metricsTwo = computeReflowSlotMetrics(1200, 700, true, "normal");
  const spreadTwo = makeFakeSpread(2, 0, 2, 1);
  assert.notEqual(buildReflowSpreadCacheKey(spreadTwo), "");

  const specsTwo = buildCapturedSpreadGlSpecsFromBitmap({
    bitmap,
    spread: spreadTwo,
    metrics: metricsTwo,
    sheetX: 8,
    sheetY: 8,
    sheetW: 1200,
    sheetH: 700,
    hasGutter: true,
    bgColor: [1, 1, 1],
  });

  assert.equal(specsTwo.isSpread, true);
  assert.equal(specsTwo.hasGutter, true);
  assert.equal(specsTwo.left?.image, bitmap);
  assert.equal(specsTwo.right?.image, bitmap);
  assert.deepEqual(specsTwo.left?.radiiCss, [4, 0, 0, 4]);
  assert.deepEqual(specsTwo.right?.radiiCss, [0, 4, 4, 0]);
  assert.ok(Math.abs((specsTwo.left?.uvRect?.w ?? 0) - 0.5) < 1e-6);
  assert.ok(Math.abs((specsTwo.right?.uvRect?.x ?? 0) - 0.5) < 1e-6);
  assert.ok(Math.abs((specsTwo.right?.uvRect?.w ?? 0) - 0.5) < 1e-6);

  const spreadSolo = makeFakeSpread(0, 0);
  const specsSolo = buildCapturedSpreadGlSpecsFromBitmap({
    bitmap,
    spread: spreadSolo,
    metrics: metricsTwo,
    sheetX: 8,
    sheetY: 8,
    sheetW: 1200,
    sheetH: 700,
    hasGutter: false,
    bgColor: [0.12, 0.12, 0.12],
  });
  assert.equal(specsSolo.isSpread, false);
  assert.equal(specsSolo.hasGutter, false);
  assert.equal(specsSolo.center?.image, bitmap);
  assert.deepEqual(specsSolo.center?.uvRect, { x: 0, y: 0, w: 1, h: 1 });
  assert.deepEqual(specsSolo.center?.radiiCss, [4, 4, 4, 4]);

  // Solo cover/end page in two-page mode crops horizontally to the centered half-width sheet.
  const page0 = { sectionIndex: 0, pageIndex: 0, pageCount: 1 };
  const specsCenteredTwoPage = buildCapturedSpreadGlSpecsFromBitmap({
    bitmap,
    spread: {
      left: null,
      right: null,
      center: page0,
      twoPage: true,
      rtl: false,
      orderedPages: [page0],
    },
    metrics: metricsTwo,
    sheetX: 8,
    sheetY: 8,
    sheetW: 1200,
    sheetH: 700,
    hasGutter: false,
    bgColor: [1, 1, 1],
  });
  assert.equal(specsCenteredTwoPage.isSpread, false);
  assert.equal(specsCenteredTwoPage.center?.xCss, 308);
  assert.equal(specsCenteredTwoPage.center?.widthCss, 600);
  assert.deepEqual(specsCenteredTwoPage.center?.uvRect, { x: 0.25, y: 0, w: 0.5, h: 1 });
  assert.deepEqual(specsCenteredTwoPage.center?.radiiCss, [4, 4, 4, 4]);
});

test("createReflowOsCaptureClient handles unsupported/failing captures, cancellation cleanup, and teardown", async () => {
  function createMockChannel() {
    const posted = [];
    const ch = {
      onmessage: null,
      closed: false,
      postMessage(msg) {
        posted.push(msg);
        if (msg.type === "ping") {
          queueMicrotask(() => {
            ch.onmessage?.({ data: { type: "helper-ready" } });
          });
        } else if (msg.type === "render") {
          queueMicrotask(() => {
            ch.onmessage?.({
              data: {
                type: "rendered",
                sessionToken: msg.sessionToken,
                reqId: msg.reqId,
                ok: true,
              },
            });
          });
        }
      },
      close() {
        ch.closed = true;
      },
    };
    return { ch, posted };
  }

  const baseReq = {
    sheetWidth: 1000,
    sheetHeight: 700,
    dpr: 1,
    theme: "light",
    sheetBgColor: "#ffffff",
    fontScale: 1,
    typography: createDefaultEpubTypography(),
    packageDir: "ltr",
    metrics: computeReflowSlotMetrics(1000, 700, true, "normal"),
    spread: makeFakeSpread(1, 0, 1, 1),
    sections: [{ sectionIndex: 1, srcUrl: "blob:fake-1" }],
    searchQuery: "",
    searchTarget: null,
  };

  // 1. Unsupported platform triggers instant unavailable state for fallback.
  {
    const { ch } = createMockChannel();
    const client = createReflowOsCaptureClient({
      createChannel: () => ch,
      ensureHelper: async () => ({
        supported: false,
        physicalWidth: 0,
        physicalHeight: 0,
        generation: 0,
      }),
    });
    const res = await client.captureSpread(baseReq, () => false);
    assert.equal(res, null);
    assert.equal(client.isUnavailable(), true);
    client.destroy();
  }

  // 2. Empty PNG response falls back cleanly without crashing.
  {
    const { ch } = createMockChannel();
    const client = createReflowOsCaptureClient({
      createChannel: () => ch,
      ensureHelper: async () => ({
        supported: true,
        physicalWidth: 1000,
        physicalHeight: 700,
        generation: 1,
      }),
      capturePng: async () => new ArrayBuffer(0),
    });
    const res = await client.captureSpread(baseReq, () => false);
    assert.equal(res, null);
    assert.equal(client.isUnavailable(), false);
    client.destroy();
  }

  // 3. Cancellation after decode immediately closes bitmap and returns null.
  {
    const { ch } = createMockChannel();
    const decoded = makeFakeBitmap(1000, 700);
    let cancelled = false;
    const client = createReflowOsCaptureClient({
      createChannel: () => ch,
      ensureHelper: async () => ({
        supported: true,
        physicalWidth: 1000,
        physicalHeight: 700,
        generation: 1,
      }),
      capturePng: async () => new Uint8Array([137, 80, 78, 71]).buffer,
      decodePng: async () => {
        cancelled = true;
        return decoded;
      },
    });
    const res = await client.captureSpread(baseReq, () => cancelled);
    assert.equal(res, null);
    assert.equal(decoded.closeCount, 1);
    client.destroy();
  }

  // 4. Happy path returns decoded bitmap and destroy clears helper cleanly.
  {
    const { ch, posted } = createMockChannel();
    const decoded = makeFakeBitmap(1000, 700);
    let destroyedCalled = 0;
    const client = createReflowOsCaptureClient({
      createChannel: () => ch,
      ensureHelper: async () => ({
        supported: true,
        physicalWidth: 1000,
        physicalHeight: 700,
        generation: 1,
      }),
      capturePng: async () => new Uint8Array([137, 80, 78, 71]).buffer,
      decodePng: async () => decoded,
      destroyHelper: async () => {
        destroyedCalled += 1;
      },
    });
    const res = await client.captureSpread(baseReq, () => false);
    assert.equal(res, decoded);
    assert.equal(decoded.closeCount, 0);
    client.destroy();
    assert.equal(ch.closed, true);
    assert.equal(destroyedCalled, 1);
    assert.equal(posted.some((m) => m.type === "clear"), true);

    // Subsequent captures after destroy() immediately return null without invoking ensureHelper.
    assert.equal(await client.captureSpread(baseReq, () => false), null);
  }

  // 5. Transient ensureHelper failure does NOT mark client permanently unavailable;
  //    channel binds per-helper token; cancelled handshake cleans up waiter cleanly.
  {
    const createdChannels = [];
    let attempt = 0;
    const decoded = makeFakeBitmap(1000, 700);
    const client = createReflowOsCaptureClient({
      createChannel: (name) => {
        const mock = createMockChannel();
        createdChannels.push({ name, ...mock });
        return mock.ch;
      },
      ensureHelper: async () => {
        attempt += 1;
        if (attempt === 1) {
          throw new Error("transient helper build error");
        }
        return {
          supported: true,
          physicalWidth: 1000,
          physicalHeight: 700,
          generation: 2,
          channelToken: "tok-abc",
        };
      },
      capturePng: async () => new Uint8Array([137, 80, 78, 71]).buffer,
      decodePng: async () => decoded,
    });

    assert.equal(await client.captureSpread(baseReq, () => false), null);
    assert.equal(client.isUnavailable(), false);
    assert.equal(createdChannels.length, 0);

    const retryRes = await client.captureSpread(baseReq, () => false);
    assert.equal(retryRes, decoded);
    assert.equal(
      createdChannels[0].name,
      buildEpubCaptureChannelName("tok-abc")
    );
    assert.equal(createdChannels[0].name, `${EPUB_CAPTURE_CHANNEL_NAME}-tok-abc`);
    client.destroy();
  }
});
