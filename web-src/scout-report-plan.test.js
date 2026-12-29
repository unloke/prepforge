import { describe, expect, it } from "vitest";

import * as scoutModule from "./scout.js";
import { buildScoutSectionReport } from "./scout-report.js";
import { LOOKUPS, PLAN_GAMES, scoutGameRecord } from "./scout-report-fixtures.js";
import { book, uciLine } from "./prep-book.fixture.js";

describe("scout section plan", () => {

  it("drops Add all gaps and the empty first-move heading when the plan has no rows", () => {
    const profile = { recentlyChanged: { white: false, black: false } };
    const one = PLAN_GAMES.slice(0, 1);
    const { html, sectionData } = buildScoutSectionReport(scoutModule, { games: one, profile, username: "rival" }, "white", LOOKUPS.black, { speedFilter: "all" });
    expect(sectionData.prepTargets).toHaveLength(0);
    expect(String(html)).not.toContain("scout-prepare-all");
    expect(String(html)).not.toContain("scout-first-moves");
  });

  it.each(["failed", "unavailable"])("lists the lines they have played most when the model is %s", (planState) => {
    const lines = [[9, "e4 c5 Nf3 d6 d4 cxd4"], [5, "e4 e5 Nf3 Nc6 Bb5"], [2, "d4 Nf6 c4 e6"]];
    const games = lines.flatMap(([n, line]) => Array.from({ length: n }, (_, i) => scoutGameRecord({ color: "white", score: 1, speed: "blitz",
      sans: line.split(" "), ucis: uciLine(line), datestamp: 1000 + i, gameId: `${line}${i}` })));
    const { html, sectionData } = buildScoutSectionReport(scoutModule, { games, profile: {} }, "white", [], { planState });
    expect(sectionData.prepTargets.map((t) => t.sans.join(" "))).toEqual(["e4 c5 Nf3 d6 d4", "e4 e5 Nf3 Nc6 Bb5"]);
    expect(sectionData.prepTargets[0].personalModel.reachPct).toBeCloseTo((14 / 16) * 100);
    expect(String(html)).toContain("scout-plan-blocked");
    // Your repertoire's lines come first.
    const mine = buildScoutSectionReport(scoutModule, { games, profile: {} }, "white", [book("e4 e5")], { planState });
    expect(mine.sectionData.prepTargets[0].sans[1]).toBe("e5");
  });
});
