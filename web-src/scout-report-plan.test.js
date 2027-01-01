import { describe, expect, it } from "vitest";

import * as scoutModule from "./scout.js";
import { buildScoutSectionReport } from "./scout-report.js";
import { LOOKUPS, PLAN_GAMES, scoutGameRecord } from "./scout-report-fixtures.js";
import { book, uciLine } from "./prep-book.fixture.js";

describe("scout section plan", () => {

  it("drops Add all lines and the empty first-move heading when the plan has no rows", () => {
    const profile = {};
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
    // A line your repertoire never lets them play is not one of yours to prepare.
    const mine = buildScoutSectionReport(scoutModule, { games, profile: {} }, "white", [book("e4 e5")], { planState });
    expect(mine.sectionData.prepTargets.map((t) => t.sans[1])).toEqual(["e5"]);
  });

  it("shows the lines they have played while the plan is built, and keeps the one being read", () => {
    const games = Array.from({ length: 5 }, (_, i) => scoutGameRecord({ color: "white", score: 1, speed: "blitz",
      sans: "e4 e5 Nf3 Nc6 Bb5".split(" "), ucis: uciLine("e4 e5 Nf3 Nc6 Bb5"), datestamp: 1000 + i, gameId: `g${i}` }));
    const section = (options) => buildScoutSectionReport(scoutModule, { games, profile: {} }, "white", [], options);
    const pending = section({ planState: "loading" });
    expect(pending.sectionData.prepTargets.map((t) => t.sans.join(" "))).toEqual(["e4 e5 Nf3 Nc6 Bb5"]);
    expect(String(pending.html)).not.toContain("scout-plan-pending");
    expect(String(section({ planState: "streaming" }).html)).toContain("scout-plan-pending");
    const personalizedPlan = { lines: [{ ucis: uciLine("d4 d5"), sans: ["d4", "d5"], personalModel: { reachPct: 10 } }] };
    const first = ({ sectionData }) => sectionData.prepTargets.map((t) => t.sans[0]);
    expect(first(section({ planState: "ready", personalizedPlan }))).toEqual(["d4"]);
    const openKeys = new Set([scoutModule.scoutLineKey?.(uciLine("e4 e5 Nf3 Nc6 Bb5")) ?? uciLine("e4 e5 Nf3 Nc6 Bb5").join(">")]);
    expect(first(section({ planState: "ready", personalizedPlan, openKeys }))).toEqual(["d4", "e4"]);
  });
});
