// Phone audit regression: the Games outcome chips are the only control that
// narrows the ledger, and the shared `.sum-chip` is 26px tall. phone.css raises
// every button, tab and chip to the phone's target height once, so the Games
// sheet keeps only its own padding.
import { expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { cssSource } from "../test-styles-source.js";

const here = dirname(fileURLToPath(import.meta.url));
const css = readFileSync(join(here, "replay.css"), "utf8");
// Both phone blocks: round 1 (row geometry) and the r2 composition after it.
const phone = css.slice(css.indexOf("@media (max-width: 760px)"));
const shared = cssSource("phone.css");

it("the Games outcome chips take the shared control height on a phone", () => {
  expect(shared).toMatch(/\.sum-chip,\n  select,/);
  expect(shared).toMatch(/\{ min-height: var\(--control-h\); height: var\(--control-h\); \}/);
  expect(phone).not.toMatch(/\.sum-chip \{[^}]*height:/);
});

it("keeps the Games ledger before the selected detail on a phone", () => {
  expect(phone).toMatch(/\.triage \{ display: flex; flex-direction: column; \}/);
  expect(phone).not.toContain("column-reverse");
});

it("the phone stylesheet keeps the compact row geometry", () => {
  // Belt and braces: the chip bump must not have replaced the row rules.
  expect(phone).toMatch(/\.lr \{[\s\S]*?grid-template-columns: 1fr auto/);
});

it("keeps every readable line in the ledger and detail at 13px or more", () => {
  // The triage text (badges, date line, reasons, move list) was 11–12px.
  expect(css).toMatch(/#view-replay :is\([^)]*\.kind-badge[^)]*\) \{\s*font-size: 13px;/);
  expect(css).toMatch(/\.moveline \{[^}]*font: 13px/);
  expect(css).not.toMatch(/font: 12px\/1\.5 var\(--mono\)/);
});

it("draws the outcome grey at a readable contrast", () => {
  // "No repertoire" sat at 3.5:1 in --none on its own tint.
  expect(css).toMatch(/\.kind-badge\.t-none \{ color: var\(--muted\)/);
  expect(css).toMatch(/\.sum-chip\.t-none \{ color: var\(--muted\)/);
});

it("marks the open row with the current-row tint, not a resting shadow", () => {
  expect(css).toMatch(/\.lr\.is-open \{ background: var\(--here\); \}/);
  expect(css).not.toMatch(/\.lr\.is-open \{[^}]*box-shadow/);
});

it("colours the ledger score by outcome with no mark beside it", () => {
  // The score itself says win, loss or draw: no "+"/"−" square before it.
  expect(css).toMatch(/\.res\.r-win \{ color: var\(--good-text\)/);
  expect(css).not.toMatch(/\.res-mark/);
  expect(css).toMatch(/\.res \{[^}]*font-variant-numeric: tabular-nums/);
});
