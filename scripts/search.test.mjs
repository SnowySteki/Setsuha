import test from "node:test";
import assert from "node:assert/strict";
import {
  MAX_SEARCH_MATCHES,
  MAX_SEARCH_QUERY_CHARS,
  createSearchSessionTracker,
  findTextMatchesInRuns,
  formatSearchCountLabel,
  normalizeSearchQuery,
  stepSearchMatchIndex,
} from "../src/search.ts";

test("normalizeSearchQuery trims, collapses whitespace, and caps length", () => {
  assert.equal(normalizeSearchQuery(""), "");
  assert.equal(normalizeSearchQuery("   \n\t  "), "");
  assert.equal(normalizeSearchQuery("  hello   \n\t world  "), "hello world");
  assert.equal(normalizeSearchQuery("a".repeat(250)).length, MAX_SEARCH_QUERY_CHARS);
  assert.equal(normalizeSearchQuery("hello world", 6), "hello");
});

test("stepSearchMatchIndex wraps cleanly forward and backward", () => {
  assert.equal(stepSearchMatchIndex(-1, 0, 1), -1);
  assert.equal(stepSearchMatchIndex(0, 0, -1), -1);

  // Initial stepping from -1 starts at 0 forward or total-1 backward.
  assert.equal(stepSearchMatchIndex(-1, 5, 1), 0);
  assert.equal(stepSearchMatchIndex(-1, 5, -1), 4);

  // Wrapping at bounds and single-match stability.
  assert.equal(stepSearchMatchIndex(4, 5, 1), 0);
  assert.equal(stepSearchMatchIndex(0, 5, -1), 4);
  assert.equal(stepSearchMatchIndex(2, 5, 1), 3);
  assert.equal(stepSearchMatchIndex(2, 5, -1), 1);
  assert.equal(stepSearchMatchIndex(0, 1, 1), 0);
  assert.equal(stepSearchMatchIndex(0, 1, -1), 0);
});

test("formatSearchCountLabel formats empty, searching, error, zero, and capped counts", () => {
  assert.equal(
    formatSearchCountLabel({
      query: "",
      searching: false,
      activeIndex: -1,
      totalMatches: 0,
      truncated: false,
    }),
    ""
  );
  assert.equal(
    formatSearchCountLabel({
      query: "icon",
      searching: true,
      activeIndex: -1,
      totalMatches: 0,
      truncated: false,
    }),
    "Searching…"
  );
  assert.equal(
    formatSearchCountLabel({
      query: "icon",
      searching: false,
      activeIndex: -1,
      totalMatches: 0,
      truncated: false,
    }),
    "0 / 0"
  );
  assert.equal(
    formatSearchCountLabel({
      query: "icon",
      searching: false,
      activeIndex: 2,
      totalMatches: 24,
      truncated: false,
    }),
    "3 / 24"
  );
  assert.equal(
    formatSearchCountLabel({
      query: "icon",
      searching: false,
      activeIndex: 0,
      totalMatches: MAX_SEARCH_MATCHES,
      truncated: true,
    }),
    "1 / 2,000+"
  );
  assert.equal(
    formatSearchCountLabel({
      query: "icon",
      searching: false,
      activeIndex: -1,
      totalMatches: 0,
      truncated: false,
      error: "Failed",
    }),
    "Error"
  );
});

test("createSearchSessionTracker guards stale runs, supports wrapping, and resets cleanly", () => {
  const tracker = createSearchSessionTracker();

  const first = tracker.beginRun("apple");
  assert.equal(first.shouldRun, true);
  assert.equal(tracker.getState().searching, true);

  // Supersede with a newer query; older async result must be rejected.
  const second = tracker.beginRun("orange");
  assert.equal(second.runId, first.runId + 1);
  assert.deepEqual(
    tracker.applyResult(first.runId, first.query, { totalMatches: 12, initialIndex: 0 }),
    { applied: false, activeIndex: -1 }
  );
  assert.equal(tracker.applyError(first.runId, "stale error"), false);

  // Applying the active run updates state and lets step() wrap around.
  assert.deepEqual(
    tracker.applyResult(second.runId, second.query, {
      totalMatches: 3,
      truncated: false,
      initialIndex: 1,
    }),
    { applied: true, activeIndex: 1 }
  );
  assert.equal(tracker.step(1), 2);
  assert.equal(tracker.step(1), 0);
  assert.equal(tracker.step(-1), 2);

  // Cancel invalidates in-flight runs; reset clears all state.
  const third = tracker.beginRun("banana");
  tracker.cancel();
  assert.equal(tracker.getState().searching, false);
  assert.deepEqual(
    tracker.applyResult(third.runId, third.query, { totalMatches: 5 }),
    { applied: false, activeIndex: -1 }
  );

  tracker.reset();
  assert.deepEqual(
    {
      query: tracker.getState().query,
      searching: tracker.getState().searching,
      totalMatches: tracker.getState().totalMatches,
      activeIndex: tracker.getState().activeIndex,
      error: tracker.getState().error,
    },
    {
      query: "",
      searching: false,
      totalMatches: 0,
      activeIndex: -1,
      error: null,
    }
  );
});

test("findTextMatchesInRuns matches across inline runs, respects block breaks, and caps results", () => {
  // Cross-node inline match with collapsed whitespace.
  const inline = findTextMatchesInRuns(["Hello ", "  big\n", "World!"], "big world");
  assert.equal(inline.truncated, false);
  assert.deepEqual(inline.matches, [
    { startRun: 1, startOffset: 2, endRun: 2, endOffset: 5 },
  ]);

  // Adjacent inline tags join without spaces, while block breaks insert a space boundary.
  const joinedInline = findTextMatchesInRuns(["Hel", "lo"], "hello", 50, [false, false]);
  assert.equal(joinedInline.matches.length, 1);
  const separateBlocks = findTextMatchesInRuns(["Hel", "lo"], "hello", 50, [false, true]);
  assert.equal(separateBlocks.matches.length, 0);
  const crossBlockWords = findTextMatchesInRuns(["Hello", "world"], "hello world", 50, [false, true]);
  assert.deepEqual(crossBlockWords.matches, [
    { startRun: 0, startOffset: 0, endRun: 1, endOffset: 5 },
  ]);

  // Non-overlapping matches and cap truncation.
  const repeated = findTextMatchesInRuns(["aaaa aaaa"], "aa", 3);
  assert.equal(repeated.truncated, true);
  assert.equal(repeated.matches.length, 3);
  assert.deepEqual(repeated.matches[0], { startRun: 0, startOffset: 0, endRun: 0, endOffset: 2 });
  assert.deepEqual(repeated.matches[1], { startRun: 0, startOffset: 2, endRun: 0, endOffset: 4 });
  assert.deepEqual(repeated.matches[2], { startRun: 0, startOffset: 5, endRun: 0, endOffset: 7 });

  // Multi-code-unit lowercase expansion (Turkish dotted capital I: U+0130 -> "i\u0307").
  const unicode = findTextMatchesInRuns(["\u0130stanbul"], "\u0130stanbul");
  assert.equal(unicode.matches.length, 1);
  assert.deepEqual(unicode.matches[0], { startRun: 0, startOffset: 0, endRun: 0, endOffset: 8 });
});
