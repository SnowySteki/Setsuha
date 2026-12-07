import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  TOOLTIP_GAP_PX,
  TOOLTIP_VIEWPORT_MARGIN_PX,
  computeTooltipPosition,
} from "../src/tooltip.ts";

test("computeTooltipPosition anchors cleanly and clamps inside narrow viewports", () => {
  // Bottom toolbar button prefers placement above the control.
  const bottomBarTip = computeTooltipPosition({
    anchorLeft: 500,
    anchorTop: 710,
    anchorRight: 524,
    anchorBottom: 734,
    tipWidth: 160,
    tipHeight: 28,
    viewportWidth: 1100,
    viewportHeight: 750,
  });
  assert.equal(bottomBarTip.placement, "top");
  assert.equal(bottomBarTip.top, 710 - TOOLTIP_GAP_PX - 28);
  assert.equal(bottomBarTip.left, 432);

  // Top titlebar button prefers placement below the control.
  const topBarTip = computeTooltipPosition({
    anchorLeft: 20,
    anchorTop: 4,
    anchorRight: 110,
    anchorBottom: 28,
    tipWidth: 150,
    tipHeight: 28,
    viewportWidth: 480,
    viewportHeight: 360,
  });
  assert.equal(topBarTip.placement, "bottom");
  assert.equal(topBarTip.top, 28 + TOOLTIP_GAP_PX);
  assert.equal(topBarTip.left, TOOLTIP_VIEWPORT_MARGIN_PX);

  // Right-edge button clamps cleanly inside right margin.
  const rightEdgeTip = computeTooltipPosition({
    anchorLeft: 450,
    anchorTop: 710,
    anchorRight: 474,
    anchorBottom: 734,
    tipWidth: 160,
    tipHeight: 28,
    viewportWidth: 480,
    viewportHeight: 750,
  });
  assert.equal(rightEdgeTip.left, 480 - TOOLTIP_VIEWPORT_MARGIN_PX - 160);
});

test("app tooltip styles use rounded corners and even pixels", () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const css = readFileSync(resolve(here, "../src/styles.css"), "utf8");
  const blockMatch = css.match(/\.app-tooltip\s*\{[^}]*\}/);
  assert.ok(blockMatch, "expected .app-tooltip CSS rule");
  assert.match(blockMatch[0], /border-radius:\s*6px;/);
  assert.match(blockMatch[0], /white-space:\s*pre-line;/);
});
