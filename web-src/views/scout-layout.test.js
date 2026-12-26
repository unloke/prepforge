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
