// Scout's layout rules, read from its stylesheet.
//
// The failed-source block used to fill with the danger tint, and its retry
// button sat in the middle of the row because nothing pushed it to the end.
// These checks keep that fixed.
import { expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { cssSource } from "../test-styles-source.js";

const root = dirname(fileURLToPath(import.meta.url));
const css = readFileSync(join(root, "scout.css"), "utf8");

// The body of a rule, matched on the selector itself.
function rule(selector) {
  const start = css.indexOf(`\n${selector} {`);
  expect(start, selector).toBeGreaterThan(-1);
  const open = css.indexOf("{", start);
  return css.slice(open, css.indexOf("}", open));
}

it("a failed source is a panel block with a red edge, not a red slab", () => {
  const error = rule(".scout-error");
  expect(error).toMatch(/background:\s*var\(--panel\)/);
  expect(error).not.toMatch(/danger-soft/);
  expect(error).toMatch(/border-left:\s*2px solid var\(--danger\)/);
});

it("the retry action sits at the end of the error row", () => {
  expect(rule(".scout-error .btn")).toMatch(/margin-left:\s*auto/);
});

it("on a phone the engine offer waits for the report and follows it", () => {
  const phone = cssSource("phone.css");
  expect(phone).toMatch(/\.scout-panel:not\(:has\(#scout-results:not\(:empty\)\)\) \.scout-main > \[data-unlock-place="scout"\] \{ display: none; \}/);
  expect(phone).toMatch(/\.scout-main > \[data-unlock-place="scout"\] \{ order: 2; \}/);
});

// The identity is one line above the tabs, and the engine status takes no height
// in that line: on the desktop it sits over the tabs' row, out of the flow.
it("on a phone Scout puts Start in its existing page header", () => {
  const phone = cssSource("phone.css");
  expect(phone).not.toMatch(/#scout-btn\)\s*\{[^}]*position:\s*fixed/);
  expect(phone).toMatch(/\.scout-panel \.page-head > \.scout-head-action \{[^}]*display: inline-flex;/);
  // Games and Scout share the pages' 44px title row (it docks as the nav bar).
  expect(phone).not.toMatch(/\.scout-panel > \.page-head \{ min-height: 0; \}/);
  expect(phone).toMatch(/#view-replay \.review > section > \.page-head \{ display: flex; \}/);
});
