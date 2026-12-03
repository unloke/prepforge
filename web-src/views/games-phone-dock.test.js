// The phone runs Check from the existing Games header.
import { expect, it } from "vitest";
import { cssSource } from "../test-styles-source.js";

const css = cssSource("phone.css");

function rule(selector) {
  const start = css.indexOf(selector);
  expect(start, selector).toBeGreaterThan(-1);
  const open = css.indexOf("{", start);
  return css.slice(open, css.indexOf("}", open));
}

it("uses the header action when there is a source and hides the duplicate toolbar control", () => {
  expect(rule("#view-replay .toolbar > :is(#lichess-compare-btn, #scout-btn)")).toMatch(/display:\s*none/);
  expect(rule("#view-replay .games-panel:has(#games-source-chips:empty, .src-chip-signin) .games-refresh-btn")).toMatch(/display:\s*none/);
});

it("keeps the link or sign-in inside the source row", () => {
  const chip = rule("#view-replay .games-panel .src-chip.src-chip-signin {");
  expect(chip).not.toMatch(/position:\s*fixed/);
  expect(chip).not.toMatch(/width:\s*100%/);
  expect(chip).toMatch(/height:\s*var\(--control-h\)/);
});
