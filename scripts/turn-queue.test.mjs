import test from "node:test";
import assert from "node:assert/strict";
import { createSequentialTurnQueue } from "../src/turn-queue.ts";

function createDeferred() {
  let resolve;
  const promise = new Promise((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

async function flush() {
  for (let i = 0; i < 6; i += 1) {
    await Promise.resolve();
  }
}

test("executes turns strictly sequentially and waits for each paint frame before starting the next", async () => {
  const events = [];
  let currentStep = null;
  let currentPaint = null;
  let concurrent = 0;
  let maxConcurrent = 0;
  let page = 0;

  const queue = createSequentialTurnQueue({
    async performStep(dir) {
      concurrent += 1;
      maxConcurrent = Math.max(maxConcurrent, concurrent);
      page += dir;
      events.push(`start:${page}`);
      currentStep = createDeferred();
      await currentStep.promise;
      events.push(`done:${page}`);
      concurrent -= 1;
      return true;
    },
    async waitForPaintFrame() {
      events.push(`paintStart:${page}`);
      currentPaint = createDeferred();
      await currentPaint.promise;
      events.push(`paintDone:${page}`);
    },
  });

  queue.enqueue(1, "discrete");
  queue.enqueue(1, "discrete");
  assert.equal(queue.isBusy(), true);
  assert.deepEqual(events, ["start:1"]);

  // Step 2 must not start until Step 1 completes AND its paint frame finishes.
  currentStep.resolve();
  await flush();
  assert.deepEqual(events, ["start:1", "done:1", "paintStart:1"]);

  currentPaint.resolve();
  await flush();
  assert.deepEqual(events, ["start:1", "done:1", "paintStart:1", "paintDone:1", "start:2"]);

  currentStep.resolve();
  await flush();
  currentPaint.resolve();
  await flush();

  assert.equal(maxConcurrent, 1);
  assert.equal(page, 2);
  assert.equal(queue.isBusy(), false);
});

test("held-key repeat caps pending depth at 1 and cancelRepeat stops without runaway coasting", async () => {
  const pages = [];
  let page = 0;
  let gate = null;

  const queue = createSequentialTurnQueue({
    async performStep(dir) {
      page += dir;
      pages.push(page);
      gate = createDeferred();
      await gate.promise;
      return true;
    },
    waitForPaintFrame: async () => {},
  });

  // Burst 10 key-repeat events while step 1 is still loading.
  for (let i = 0; i < 10; i += 1) {
    queue.enqueue(1, "repeat");
  }
  assert.deepEqual(pages, [1]);

  // Finish step 1 -> only ONE pending repeat should advance to page 2 (never 10).
  gate.resolve();
  await flush();
  assert.deepEqual(pages, [1, 2]);

  // Enqueue more repeats during step 2, then release key (cancelRepeat) before step 2 finishes.
  queue.enqueue(1, "repeat");
  queue.enqueue(1, "repeat");
  queue.cancelRepeat(1);

  gate.resolve();
  await flush();
  assert.deepEqual(pages, [1, 2]);
  assert.equal(queue.isBusy(), false);
});

test("discrete queue caps backlog at maxDiscreteQueue without skipping intermediate steps", async () => {
  const visited = [];
  let page = 0;
  let gate = null;

  const queue = createSequentialTurnQueue({
    maxDiscreteQueue: 2,
    async performStep(dir) {
      page += dir;
      visited.push(page);
      gate = createDeferred();
      await gate.promise;
      return true;
    },
    waitForPaintFrame: async () => {},
  });

  // 1 active + 5 rapid wheel notches -> runs active + 2 buffered (pages 1, 2, 3 sequentially).
  for (let i = 0; i < 6; i += 1) {
    queue.enqueue(1, "discrete");
  }
  assert.deepEqual(visited, [1]);

  gate.resolve();
  await flush();
  assert.deepEqual(visited, [1, 2]);

  gate.resolve();
  await flush();
  assert.deepEqual(visited, [1, 2, 3]);

  gate.resolve();
  await flush();
  assert.deepEqual(visited, [1, 2, 3]);
  assert.equal(queue.isBusy(), false);
});

test("reversing direction clears stale opposite steps and boundary return false stops same-direction backlog", async () => {
  const visited = [];
  let page = 2;
  let gate = null;

  const queue = createSequentialTurnQueue({
    maxDiscreteQueue: 2,
    async performStep(dir) {
      const next = page + dir;
      if (next < 0 || next > 3) {
        return false;
      }
      page = next;
      visited.push(page);
      gate = createDeferred();
      await gate.promise;
      return true;
    },
    waitForPaintFrame: async () => {},
  });

  // Active forward -> 3, queue forward twice, then reverse backward twice before step finishes.
  queue.enqueue(1, "discrete");
  queue.enqueue(1, "discrete");
  queue.enqueue(1, "repeat");
  queue.enqueue(-1, "discrete");
  queue.enqueue(-1, "repeat");
  assert.deepEqual(visited, [3]);

  gate.resolve();
  await flush();
  // Reversing cleared forward backlog; executes discrete (-1 -> 2), then repeat (-1 -> 1).
  assert.deepEqual(visited, [3, 2]);

  gate.resolve();
  await flush();
  assert.deepEqual(visited, [3, 2, 1]);

  gate.resolve();
  await flush();
  assert.equal(queue.isBusy(), false);

  // Hit boundary at page 0 and verify remaining same-direction queued steps drop cleanly.
  page = 0;
  visited.length = 0;
  queue.enqueue(-1, "discrete");
  queue.enqueue(-1, "discrete");
  queue.enqueue(-1, "repeat");
  await flush();
  assert.deepEqual(visited, []);
  assert.equal(queue.isBusy(), false);
});

test("reset() stops an in-flight pump cleanly and discards all queued turns", async () => {
  const visited = [];
  let gate = null;
  let page = 0;

  const queue = createSequentialTurnQueue({
    async performStep(dir) {
      page += dir;
      visited.push(page);
      gate = createDeferred();
      await gate.promise;
      return true;
    },
    waitForPaintFrame: async () => {},
  });

  queue.enqueue(1, "discrete");
  queue.enqueue(1, "discrete");
  queue.enqueue(1, "repeat");
  assert.deepEqual(visited, [1]);

  queue.reset();
  assert.equal(queue.isBusy(), false);

  gate.resolve();
  await flush();
  assert.deepEqual(visited, [1]);
  assert.equal(queue.isBusy(), false);

  // Queue stays usable after reset().
  queue.enqueue(1, "discrete");
  assert.deepEqual(visited, [1, 2]);
  gate.resolve();
  await flush();
  assert.equal(queue.isBusy(), false);
});

test("exposes TurnStepContext and notifies onInputQueued for burst pressure and direction reversals", async () => {
  const stepContexts = [];
  const pressureEvents = [];
  let gate = null;

  const queue = createSequentialTurnQueue({
    maxDiscreteQueue: 2,
    async performStep(dir, ctx) {
      stepContexts.push({ dir, ...ctx });
      gate = createDeferred();
      await gate.promise;
      return true;
    },
    waitForPaintFrame: async () => {},
    onInputQueued: (ev) => {
      pressureEvents.push(ev);
    },
  });

  queue.enqueue(1, "discrete");
  queue.enqueue(1, "discrete");
  assert.equal(pressureEvents.length, 1);
  assert.deepEqual(pressureEvents[0], {
    direction: 1,
    kind: "discrete",
    activeDirection: 1,
    pendingCount: 1,
    reversed: false,
  });

  queue.enqueue(-1, "discrete");
  assert.equal(pressureEvents.length, 2);
  assert.deepEqual(pressureEvents[1], {
    direction: -1,
    kind: "discrete",
    activeDirection: 1,
    pendingCount: 1,
    reversed: true,
  });

  gate.resolve();
  await flush();
  gate.resolve();
  await flush();

  assert.equal(stepContexts.length, 2);
  assert.equal(stepContexts[0].kind, "discrete");
  assert.equal(stepContexts[1].dir, -1);
  assert.equal(stepContexts[1].isBurst, true);
  assert.equal(queue.isBusy(), false);
});
