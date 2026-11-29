// The desktop Analyze panel: the coach, the engine's lines, the score sheet,
// then the folds. The move list is always on screen (no tab to find it), the
// game report is one closed row under it, and the game's sources are the two
// folds after that. The tabs are the stacked tablet's and the phone's.
import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";
import { cssSource, eagerCss } from "./test-styles-source.js";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const html = read("./index.html");
const css = cssSource("views/analyze-chart.css");

const view = html.slice(html.indexOf('id="view-analyze"'), html.indexOf('id="view-build"'));
const panes = view.slice(view.indexOf('id="analyze-panes"'), view.indexOf('id="analyze-open"'));
const sources = view.slice(view.indexOf('id="analyze-open"'));

describe("Analyze's desktop panel", () => {
  it("keeps the score sheet on screen without a tab", () => {
    expect(panes).toContain('id="analysis-results"');
    // No tab is needed to see it: the pane is shown whenever a game is on the
    // board, and only the stacked and phone bands gate panes on data-pane.
    expect(css).not.toMatch(/^#view-analyze:not\(\[data-pane="moves"\]\) \.moves-pane/m);
    expect(css).toMatch(/\.an-panes > \.moves-pane:not\(\[hidden\]\) \{ flex: none; \}/);
    // The sheet is one of the column's panes, before the report.
    expect(panes.indexOf('id="analysis-results"')).toBeLessThan(panes.indexOf('id="analysis-report"'));
    // The tab strip is off at a side-by-side width; only the stacked and phone
    // bands turn it on.
    expect(css).toMatch(/\.an-tabs \{[^}]*display: none;/);
    expect(css).toMatch(/@media \(min-width: 761px\) and \(max-width: 860px\)[\s\S]*?\.an-tabs \{ display: flex;/);
  });

  it("keeps the game report a closed fold that stays compact when opened", () => {
    expect(panes).toMatch(/<details class="drawer an-pane report-pane" id="analysis-report"[^>]*>\s*<summary>Game report<\/summary>/);
    expect(panes).not.toMatch(/id="analysis-report"[^>]*\sopen(?=[\s>])/);
    // Opened, it takes under half the screen and scrolls inside itself, so the
    // score sheet keeps its place.
    expect(css).toMatch(/\.an-panes > \.report-pane\[open\] \{[^}]*max-height: min\(45vh, 420px\);[^}]*overflow: auto;/);
    // Every part of the report lives inside the fold, not in a pane of its own.
    for (const id of ["analysis-summary", "analysis-handoff"]) expect(panes).toContain(`id="${id}"`);
  });

  it("keeps the game's sources as the panel's last two folds", () => {
    expect(sources).toMatch(/id="pgn-drawer">\s*<summary>PGN<\/summary>/);
    expect(sources).toMatch(/id="history-drawer"[^>]*>\s*<summary>Recent analyses<\/summary>/);
    // They sit outside the panes, after the report.
    expect(view.indexOf('id="analyze-open"')).toBeGreaterThan(view.indexOf('id="analyze-panes"'));
  });
});

describe("Analyze title", () => {
  it("names the loaded game in the page's h1, under the board", () => {
    // The caption is the screen's title (inspector: every screen has one h1);
    // it stays empty until a game is loaded, so no standing label is drawn.
    expect(html).toMatch(/<h1 class="board-label board-caption" id="analysis-board-caption"/);
  });
});

describe("Analyze phone panes", () => {
  it("has no move-list pane on a phone, so a stored 'moves' opens the coach", async () => {
    const { paneFor } = await import("./views/analyze-panes.js");
    expect(paneFor("moves", { phone: true })).toBe("coach");
    expect(paneFor("moves", { phone: false })).toBe("moves");
  });
});

describe("Analyze desktop geometry", () => {
  const styles = eagerCss;

  it("centers accuracy across the player's name and error status", () => {
    const report = read("./views/analyze-report.css");
    expect(report).toMatch(/#analysis-summary > \.rp-summary \.rp-acc \{[^}]*grid-column: 3; grid-row: 1 \/ 3;/);
    expect(report).toMatch(/#analysis-summary > \.rp-summary \.rp-errs \{[^}]*grid-column: 2; grid-row: 2; white-space: normal;/);
    expect(report).toMatch(/#analysis-summary > \.rp-summary \.rp-side \{[^}]*align-items: center;/);
  });

  it("does not stretch the board column past the board on desktop", () => {
    // The board is a square capped by its width share, so a stretched column
    // left a tall empty area under it (175px at 1180x900) while the panel
    // stayed full height.
    expect(styles).toMatch(/@media \(min-width: 960px\) \{[^@]*?\.study \.board-area \{[^}]*align-self: start;/);
  });
});

describe("Analyze Review progress in the eval card", () => {
  it("hides the eval head whenever a Review job is running, and gives the dock row 1 full width with a visible track", () => {
    // A running Review job must never bring back the horizontal eval meter above the chart.
    expect(css).toMatch(/#analysis-eval-card:has\(> \.analysis-job-dock:not\(:empty\)\) \.ev-head \{ display: none; \}/);
    expect(css).toMatch(/#view-analyze:has\(#analysis-eval-rail:not\(\[hidden\]\)\) #analysis-eval-card \.ev-head/);
    // The card stays transparent and single-row while idle; the dock adds its own 22px row.
    expect(css).toMatch(/#view-analyze #analysis-eval-card \{[^}]*grid-template-rows: minmax\(0, 1fr\);[^}]*background: none;/);
    expect(css).toMatch(/#analysis-eval-card:has\(> \.analysis-job-dock:not\(:empty\)\) \{[^}]*grid-template-rows: 22px minmax\(0, 1fr\);/);
    expect(css).not.toMatch(/#analysis-eval-card[^}]*:not\(:has\(\.notice\[data-state="running"\]\)\)/);
    // The dock spans the full width of row 1, flush with the chart.
    expect(css).toMatch(/#analysis-eval-card > \.analysis-job-dock:not\(:empty\) \{[^}]*grid-row: 1;[^}]*grid-column: 1 \/ -1;[^}]*justify-self: stretch;/s);
    // The progress track is shown inline inside the dock, not hidden.
    expect(css).toMatch(/\.analysis-job-dock > \.notice \.notice-track \{[^}]*display: block;[^}]*flex: 1 1 auto;/);
    const dockBlock = /\.analysis-job-dock :is\(\.notice-icon, \.notice-close\)[^}]*/.exec(css);
    expect(dockBlock).not.toBeNull();
    expect(dockBlock[0]).not.toContain("notice-track");
    // Idle children fill the single row; the retry button stays clickable-guarded.
    expect(css).toMatch(/#analysis-eval-card:not\(:has\(> \.analysis-job-dock:not\(:empty\)\)\) > :not\(\.ev-head\) \{[^}]*grid-row: 1 \/ -1;/s);
    expect(css).toMatch(/\.coach-review \.cr-retry:disabled/);
    // On the phone the track stays out of the narrow column.
    expect(css).toMatch(/@media \(max-width: 760px\)[\s\S]*?\.analysis-job-dock [^{]*\.notice-track \{ display: none; \}/);
  });

  it("keeps the coach review pinned to the right column even when the move head is hidden", () => {
    expect(css).not.toMatch(/#analysis-explain:has\(> \.an-move-head\[hidden\]\) > \.coach-review/);
    expect(css).toMatch(/#view-analyze #analysis-explain > \.coach-review \{[^}]*grid-area: 2 \/ 2;[^}]*justify-self: end;/s);
  });
});
