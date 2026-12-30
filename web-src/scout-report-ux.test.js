import { describe, expect, it } from "vitest";

import {
  renderScoutIntelSummary,
  renderScoutProfile,
  scoutAnalyzedLabel,
} from "./scout-report.js";
import { scoutWdlBar } from "./scout-report-metrics.js";
import { buildScoutStats } from "./scout-stats.js";

// UX walkthrough 2026-09-30, P2-8: the Scout "lines" table.


describe("scout lines table", () => {

  it("W/D/L bar is three segments with the counts beside it", () => {
    const html = scoutWdlBar(1, 0, 0);
    expect(String(html)).toContain("scout-wdlbar-w");
    expect(String(html)).toContain("scout-wdlbar-d");
    expect(String(html)).toContain("scout-wdlbar-l");
    expect(String(html)).toContain("1W");
    expect(String(html)).toContain("0D");
    expect(String(html)).toContain("0L");
  });

  it("labels only the games in the rendered report, never the live fetch lag", () => {
    expect(scoutAnalyzedLabel(66)).toBe("66 games");
    expect(scoutAnalyzedLabel(1)).toBe("1 game");
    const html = renderScoutProfile({ total: 59, speedCounts: {} }, "DrNykterstein", "all");
    expect(String(html)).toContain("59 games");
    expect(String(html)).not.toMatch(/ of \d+ games/);
  });
});

describe("Scout report while games still stream", () => {
  it("says the count is not final until the fetch ends", () => {
    expect(scoutAnalyzedLabel(215, 3, { streaming: true })).toBe("215 games…");
    expect(scoutAnalyzedLabel(1, 0, { streaming: true })).toBe("1 game…");
    expect(String(renderScoutProfile({ total: 59, speedCounts: {} }, "DrNykterstein", "all", { streaming: true }))).toContain("59 games…");
    expect(String(renderScoutProfile({ total: 59, speedCounts: {} }, "DrNykterstein", "all"))).toContain("59 games");
  });
});

describe("Scout report claims", () => {
  // 1.d4 2.Nf3 3.e3 is the first page of a dozen openings, not "the London".
  it("names no system or playing style from a few shared moves", () => {
    const sans = ["d4", "Nf6", "Nf3", "e6", "e3", "c5", "c4", "d5"];
    const ucis = ["d2d4", "g8f6", "g1f3", "e7e6", "e2e3", "c7c5", "c2c4", "d7d5"];
    const games = Array.from({ length: 12 }, (_, i) => ({ gameId: `g${i}`, color: "white", speed: "blitz", score: 1, datestamp: 1e12 - i, sans, ucis }));
    const text = String(renderScoutIntelSummary(buildScoutStats(games, { color: "white" })));
    expect(text).toContain("Main line");
    expect(text).not.toMatch(/London|System|Style/);
  });
});
