import { describe, expect, it } from "vitest";

import * as scoutModule from "./scout.js";
import { buildScoutSectionReport } from "./scout-report.js";
import { LOOKUPS, PLAN_GAMES } from "./scout-report-fixtures.js";

describe("scout section plan", () => {

  it("drops Add all gaps and the empty first-move heading when the plan has no rows", () => {
    const profile = { recentlyChanged: { white: false, black: false } };
    const one = PLAN_GAMES.slice(0, 1);
    const { html, sectionData } = buildScoutSectionReport(scoutModule, { games: one, profile, username: "rival" }, "white", LOOKUPS.black, { speedFilter: "all" });
    expect(sectionData.prepTargets).toHaveLength(0);
    expect(String(html)).not.toContain("scout-prepare-all");
    expect(String(html)).not.toContain("scout-first-moves");
  });
});
