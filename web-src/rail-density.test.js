// The desktop rail: eight destinations and three foot controls, each an icon
// over its name, in a fixed track. A window too short for the names drops them
// rather than scrolling the account chip off the screen.
import { expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { eagerCss as css } from "./test-styles-source.js";

const html = readFileSync(new URL("./index.html", import.meta.url), "utf8");
const rail = html.slice(html.indexOf('id="app-rail"'), html.indexOf("</nav>"));
const px = (re, from = css) => parseFloat(re.exec(from)[1]);

it("fits every named row at the height where the names start to show", () => {
  const rows = rail.match(/<button/g).length;
  const row = px(/\.rail :is\(\.tab, \.rail-btn, \.account-btn\) \{[^}]*height:\s*(\d+)px/);
  const short = px(/@media \(max-height: (\d+)px\) \{\s*:root \{ --rail-w/);
  const chrome = 24 + 26 + 8; // the rail's padding, the mark and its margin
  expect(rows * (row + 2) + chrome).toBeLessThanOrEqual(short);
});

it("reserves the rail's own width beside the page", () => {
  expect(css).toMatch(/\.rail \{[^}]*width: var\(--rail-w\)/);
  expect(css).toMatch(/padding-left: var\(--rail-w\)/);
});
