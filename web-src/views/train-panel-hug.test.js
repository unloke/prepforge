// The Train panel is only as tall as what it holds. Stretched to the board's
// height it showed ~400px of blank panel under the last row in setup, in
// session and on the result card, which reads as content that failed to load.
import { expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { eagerCss as css } from "../test-styles-source.js";


it("the desktop panel ends at its content instead of stretching to the board", () => {
  const desktop = css.match(/@media \(min-width: 1101px\)[^{]*\{\s*#view-train \.train-sidebar \{[^}]*\}\s*\}/);
  expect(desktop, "desktop Train panel rule").not.toBeNull();
  expect(desktop[0]).toMatch(/height: auto/);
  expect(desktop[0]).toMatch(/align-self: start/);
  // Long setup screens (Practice game's pickers) still stop at the viewport
  // and scroll inside: the cap lives on the unconditional rule.
  const base = css.match(/#view-train \.train-sidebar \{[^}]*\}/);
  expect(base[0]).toMatch(/max-height: var\(--study-h\)/);
});

// Every Home row is one grid: what starts it comes first, and an error takes
// the full width when there is one, so no gap is reserved for it.
it("every Home row starts with its action, and an error has the full width", () => {
  const read = (name) => readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", name), "utf8");
  expect(read("train-home.css")).toMatch(/\.train-row-error \{[^}]*grid-column: 1 \/ -1;/);
  const html = read("index.html");
  const home = html.slice(html.indexOf('id="train-home"'), html.indexOf('id="train-progress-panel"'));
  const rows = home.split('<section class="train-row"').slice(1);
  expect(rows).toHaveLength(3);
  for (const row of rows) expect(row.match(/<button[^>]*>/)[0]).toContain("btn disc train-row-go skeleton-control");
  // Maia's download stands on Maia's row, and nowhere else.
  expect(rows[2]).toContain('<div data-unlock-place="train-practice" hidden></div>');
  expect(home.match(/data-unlock-place=/g)).toHaveLength(1);
});
