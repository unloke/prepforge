import { describe, expect, it } from "vitest";

import * as scout from "./scout.js";
import { buildScoutSectionReport } from "./scout-report.js";
import { buildScoutStats, repertoireFreshness } from "./scout-stats.js";
import { decisionGroups, decisionSpread } from "./scout-decisions.js";

const DAY = 86_400_000;
const E4 = { ucis: ["e2e4", "c7c5", "g1f3"], sans: ["e4", "c5", "Nf3"] };
const D4 = { ucis: ["d2d4", "g8f6", "c2c4"], sans: ["d4", "Nf6", "c4"] };
const E4_E5 = { ucis: ["e2e4", "e7e5", "g1f3"], sans: ["e4", "e5", "Nf3"] };

// Newest first, like the Lichess export.
const game = (i, line, color = "black") => ({
  gameId: `g${i}`, color, score: 0.5, speed: "blitz", datestamp: 1.7e12 - i * DAY, totalPly: 40, rating: 1800, ...line,
});

// A Black player with a fixed repertoire (1…c5 to 1.e4, 1…Nf6 to 1.d4) whose OPPONENTS
// switched from mostly 1.d4 (older games) to mostly 1.e4 (newest games).
const opponentsSwitched = () =>
  Array.from({ length: 40 }, (_, i) => game(i, (i < 20) === (i % 10 !== 0) ? E4 : D4));

describe("Black's first decision is their reply to the first move they face", () => {
  it("reads a fixed Black repertoire as unchanged", () => {
    const games = opponentsSwitched();
    const stats = buildScoutStats(games, { color: "black" });
    expect(stats.repertoireChangeTrend.points.every((p) => p === 100)).toBe(true);
    expect(stats.repertoireChangeTrend.trend).toBe("flat");
    expect(scout.currentOpeningGames(games, "black")).toHaveLength(40);
  });

  it("still sees a real change of reply, against the same first move", () => {
    // Newest 20: 1…e5 to 1.e4; older 20: 1…c5 to 1.e4.
    const games = Array.from({ length: 40 }, (_, i) => game(i, i < 20 ? E4_E5 : E4));
    expect(scout.currentOpeningGames(games, "black")).toHaveLength(20);
    const fresh = repertoireFreshness(games, "black", { recentWindow: 20, previousWindow: 20 });
    expect(fresh.freshFamilies.map((f) => f.label)).toEqual(["1. e4 e5"]);
  });

  it("does not call a reply new when they never faced that first move before", () => {
    // Newest games bring 1.d4 for the first time; their reply to it is untested, not new.
    const games = Array.from({ length: 40 }, (_, i) => game(i, i < 20 ? D4 : E4));
    expect(repertoireFreshness(games, "black", { recentWindow: 20, previousWindow: 20 }).freshFamilies).toEqual([]);
    expect(scout.currentOpeningGames(games, "black")).toHaveLength(40);
  });

  it("windows each colour on its own games, so a mostly-White history still checks Black", () => {
    const white = Array.from({ length: 60 }, (_, i) => game(100 + i, { ucis: ["e2e4"], sans: ["e4"] }, "white"));
    const black = Array.from({ length: 44 }, (_, i) => game(i, i < 20 ? E4_E5 : E4));
    const games = [...white.slice(0, 30), ...black, ...white.slice(30)];
    expect(scout.currentOpeningGames(games, "white")).toHaveLength(60);
    expect(scout.currentOpeningGames(games, "black")).toHaveLength(20);
  });

  it("keeps White's measures unchanged: one group over the first move", () => {
    const games = [
      ...Array.from({ length: 12 }, (_, i) => game(i, { ucis: ["d2d4"], sans: ["d4"] }, "white")),
      game(12, { ucis: ["d2d3"], sans: ["d3"] }, "white"),
    ];
    const spread = decisionSpread(decisionGroups(games, "white"), { minGames: 3 });
    expect(spread.topShare).toBeCloseTo(12 / 13);
  });

  it("draws the opening bar from their newest games after a change", () => {
    const bar = (games) => String(buildScoutSectionReport(scout, { games, profile: {}, username: "Zed" }, "black", [], {}).html)
      .match(/sob-head.*?<\/div>\s*<\/div>/s)[0].replace(/<[^>]+>/g, " ");
    const C6 = { ucis: ["e2e4", "c7c6", "d2d4"], sans: ["e4", "c6", "d4"] };
    const switched = Array.from({ length: 175 }, (_, i) => game(i, i < 25 && i % 5 ? C6 : E4_E5));
    expect(bar(switched)).toMatch(/last 20 games.*c6\s+80%/s);
    expect(bar(Array.from({ length: 60 }, (_, i) => game(i, i % 2 ? C6 : E4_E5)))).not.toContain("last");
  });
});
