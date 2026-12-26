import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { planRowEntranceEnabled, scoutRenderDebounceMs, scoutRenderForceEvery } from "./scout.js";
import { eagerCss } from "../test-styles-source.js";

const here = dirname(fileURLToPath(import.meta.url));

describe("scout streaming render cadence", () => {
  it("forces fewer rerenders as game count grows", () => {
    expect(scoutRenderForceEvery(50)).toBe(25);
    expect(scoutRenderForceEvery(150)).toBe(50);
    expect(scoutRenderForceEvery(400)).toBe(100);
    expect(scoutRenderForceEvery(800)).toBe(200);
  });

  it("waits longer between debounced rerenders for large histories", () => {
    expect(scoutRenderDebounceMs(100)).toBe(400);
    expect(scoutRenderDebounceMs(300)).toBe(800);
    expect(scoutRenderDebounceMs(700)).toBe(1200);
  });

  it("does not hold new plan rows invisible while games stream", () => {
    // A streaming rebuild must paint rows immediately; the staggered enter fade
    // (opacity 0 for up to ~385ms, animation-fill-mode: both) left blank gaps.
    expect(planRowEntranceEnabled("running")).toBe(false);
    expect(planRowEntranceEnabled("idle")).toBe(true);
    expect(planRowEntranceEnabled(undefined)).toBe(true);
  });
});

describe("scout toolbar counter", () => {
  const html = readFileSync(resolve(here, "../index.html"), "utf8");
  const view = readFileSync(resolve(here, "./scout.js"), "utf8");

  it("agrees the fetched noun with the count", () => {
    // "1 games fetched" was left by the round-1 lane: the noun sat in the
    // markup as a constant while the number changed.
    expect(html).toMatch(/id="scout-live-count"[^>]*>0<\/span> <span id="scout-live-noun">games<\/span> fetched/);
    expect(view).toMatch(/nounOf\(fetched, "game"\)/);
  });
});


describe("scout report type", () => {
  const css = readFileSync(resolve(here, "./scout.css"), "utf8");

  it("keeps monospace for nothing on the report: notation is set in the text face", () => {
    // The inspector flags any JetBrains Mono outside <code>: the report set SAN,
    // bar labels and chart axes in it. Figures now use tabular numbers instead.
    expect(css).not.toMatch(/var\(--mono\)/);
    expect(css).toMatch(/\.scout-board-nav \{[^}]*font-variant-numeric: tabular-nums/);
    expect(css).toMatch(/\.scout-bar-val \{[^}]*font-variant-numeric: tabular-nums/);
  });

  it("raises the report one step above the app's small sizes", () => {
    // 12px meta and 11px labels read as captions; nothing read is under 13px.
    expect(css).toContain(".scout-panel { --fs-s: 13px; --fs-xs: 12px; }");
    expect(css).not.toMatch(/font-size: 11px/);
    // <small> is 0.83em of its parent: the tab and speed-chip counts rendered
    // at 10.8px. They are compared figures, so they take the label's size.
    expect(css).toMatch(/\.scout-color-tab small,\n\.speed small \{ font-size: var\(--fs-s\);/);
  });
});



describe("scout streaming skeleton", () => {
  const css = eagerCss;
  const html = readFileSync(resolve(here, "../index.html"), "utf8");

  it("holds the report's shape while games stream, and only then", () => {
    // Mid-fetch the page was one spinner over blank ground; the report then
    // landed into empty space. The skeleton marks the cards that will arrive.
    expect(html).toContain('class="scout-skeleton" aria-hidden="true"');
    expect(css).toContain(".scout-skeleton, .scout-loading-side { display: none; }");
    expect(css).toContain(".scout-panel.is-streaming:has(#scout-results:empty) .scout-skeleton { display: flex; }");
    expect(css).toContain(".scout-panel.is-streaming:has(#scout-results:empty) .scout-loading-side { display: flex; }");
    expect(html).toContain('class="scout-profile"');
    expect(html).toContain('class="scout-color-tabs"');
  });
});

describe("scout error state", () => {
  const css = readFileSync(resolve(here, "./scout.css"), "utf8");

  it("gives the error a title and one plain sentence, not a 182-character strip", () => {
    // The strip was one pink line with no heading: it read as a page banner,
    // and its sentence ran the full width of the window.
    expect(css).toMatch(/\.scout-error-title \{[^}]*font: 400 28px/);
    expect(css).toMatch(/\.scout-error-body \{[^}]*max-width: 70ch/);
    // The sentence is read like the rest of the page's running text.
    expect(css).toMatch(/\.scout-error-body \{[^}]*font-size: 16px/);
  });
});



describe("scout line detail card", () => {
  const css = eagerCss;

  it("ends with its content instead of stretching to the grid row", () => {
    // A line's detail runs 448-536px; stretched to the 808px row it left a
    // 284px white hole under the actions.
    const rule = css.match(/\.scout-side \{[^}]*\}/)[0];
    expect(rule).toContain("align-self: start;");
    expect(rule).toContain("max-height: 100%;");
  });
});


describe("scout stacked detail", () => {
  const js = readFileSync(resolve(here, "./scout.js"), "utf8");

  it("brings the detail into view wherever it stacks under the plan", () => {
    // The card stacks below 1020px; the reveal only fired below 760px, so at
    // 768-1020 opening a row changed something 1,400px below the fold.
    const fn = js.match(/function revealScoutDetail\(\) \{[\s\S]*?\n  \}/)[0];
    expect(fn).toContain('"(max-width: 1020px)"');
  });
});

describe("scout report reading type", () => {
  const css = readFileSync(resolve(here, "./scout.css"), "utf8");

  it("sets the chart labels above the row meta", () => {
    // The labels on the chart bars were set at the same size as the row meta;
    // they are the reading layer.
    expect(css).toMatch(/\.scout-bar-label \{[^}]*font-size: 14px/);
  });
});

describe("scout line detail", () => {
  it("shares the loading board and move strip geometry", () => {
    const markup = readFileSync(resolve(here, "../index.html"), "utf8");
    const skeleton = markup.split('id="scout-side-wait"')[1].split("</aside>")[0];
    expect(skeleton).toMatch(/scout-line-name[\s\S]*scout-miniboard-wrap[\s\S]*scout-board-nav[\s\S]*scout-plan-stats[\s\S]*scout-side-meta[\s\S]*scout-line-action-row/);
  });
});
