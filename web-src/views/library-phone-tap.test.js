// Library phone tap targets. The 2026-10-01 walkthrough set 44px as the mobile
// target; the Library's own phone controls (filter chips, Today Train, Get
// started dismiss/CTA) were built at 34-36px and measured under the 40px floor
// at 390x660. This pins the phone rules so a later density pass cannot shrink
// them back.
import { expect, it } from "vitest";
import { phoneLibraryCss, libraryCss } from "../test-styles-source.js";

const css = phoneLibraryCss;

function rule(selector) {
  const start = css.indexOf(selector);
  expect(start, selector).toBeGreaterThan(-1);
  const open = css.indexOf("{", start);
  return css.slice(open, css.indexOf("}", open));
}

it("Library phone controls take the shared control height", () => {
  // No Library button is given a height of its own: the shared rule owns it.
  expect(css).not.toMatch(/#view-dashboard :is\(\.today, \.step\)[^{]*\{[^}]*height:\s*\d+px/);
  // Inline visible row menu button (no clip-path hiding or absolute overlay).
  const menu = rule(".lib-row .row-menu-btn");
  expect(menu).not.toMatch(/clip-path:\s*inset\(50%\)/);
  expect(menu).not.toMatch(/position:\s*absolute/);
  expect(menu).not.toMatch(/display:\s*none/);
});

it("keeps the phone Actions button inline in its own grid column", () => {
  const menu = rule(".lib-row .row-menu-btn {");
  expect(menu).toMatch(/grid-column:\s*2/);
  expect(menu).toMatch(/width:\s*36px/);
  expect(menu).toMatch(/height:\s*36px/);
});

// Source chips (Games and Scout share them) are drawn at the phone's 36px
// control height like the toolbar's other controls; the × that drops a source
// keeps a 44px target.
it("source chips take the control height and their × a 44px target on a phone", () => {
  const styles = libraryCss;
  // The chip's phone block starts at the media query whose first rule is the ×.
  const from = styles.indexOf("@media (max-width: 760px) and (orientation: portrait), (max-width: 760px) and (min-height: 521px) {\n  .src-chip-x {");
  expect(from, "the chip phone block").toBeGreaterThan(-1);
  const phoneBlock = styles.slice(from, styles.indexOf("\n}", from));
  const chip = phoneBlock.match(/\.src-chip \{[^}]*\}/);
  expect(chip, "the phone chip rule").not.toBeNull();
  expect(chip[0]).toMatch(/min-height:\s*var\(--control-h\)/);
  const x = phoneBlock.match(/\.src-chip-x \{[^}]*\}/);
  expect(x, "the phone chip × rule").not.toBeNull();
  expect(x[0]).toMatch(/width:\s*44px/);
  expect(x[0]).toMatch(/height:\s*44px/);
});

it("the Library row's Train control has a 24px target on a phone", () => {
  const chip = rule("#view-dashboard .lib-row .lib-cell-queue .kchip {");
  expect(chip).toMatch(/min-height:\s*24px/);
});
