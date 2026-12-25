import { describe, expect, it } from "vitest";

import {
  renderScoutProfile,
  scoutAnalyzedLabel,
} from "./scout-report.js";
import { scoutWdlBar } from "./scout-report-metrics.js";
import { systemSetupName } from "./scout-stats.js";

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

  it("system setups get display names, not lowercase ids", () => {
    expect(systemSetupName("kia")).toBe("King's Indian Attack");
    expect(systemSetupName("london")).toBe("London");
    expect(systemSetupName("hippo")).toBe("Hippopotamus");
    expect(systemSetupName(null)).toBeNull();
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
