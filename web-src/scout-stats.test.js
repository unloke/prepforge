import { describe, expect, it } from "vitest";

import {
  aggregateOpeningBranches,
  SCOUT_RECENCY_HALF_LIFE_DAYS,
} from "./scout.js";
import {
  ACTIVITY_RECENT_BUCKETS,
  activitySeries,
  buildScoutStats,
  confidence,
  FRESHNESS_MIN_RECENT,
  mainPath,
  personaTags,
  repertoireFreshness,
  SYSTEM_TAG_MIN_GAMES,
  SYSTEM_TAG_MIN_SHARE,
} from "./scout-stats.js";

function game({
  color = "white",
  score = 1,
  san = "e4",
  uci = "e2e4",
  sans,
  ucis,
  rating = 1800,
  opponentRating = 1800,
  datestamp = 1000,
  speed = "blitz",
  gameId = "g1",
}) {
  return {
    color,
    score,
    sans: sans || [san],
    ucis: ucis || [uci],
    rating,
    opponentRating,
    datestamp,
    speed,
    gameId,
  };
}

describe("confidence", () => {
  it("returns none for empty sample", () => {
    expect(confidence(0).level).toBe("none");
    expect(confidence(-1).level).toBe("none");
  });

  it("returns low for small sample", () => {
    expect(confidence(1).level).toBe("low");
    expect(confidence(4).level).toBe("low");
  });

  it("returns medium and high at thresholds", () => {
    expect(confidence(5).level).toBe("medium");
    expect(confidence(14).level).toBe("medium");
    expect(confidence(15).level).toBe("high");
  });
});

describe("activitySeries", () => {
  it("returns empty buckets for empty sample", () => {
    const out = activitySeries([]);
    expect(out.buckets).toEqual([]);
    expect(out.confidence.level).toBe("none");
  });

  it("handles small sample", () => {
    const out = activitySeries([game({ datestamp: Date.parse("2024-01-01") })]);
    expect(out.buckets).toHaveLength(1);
    expect(out.buckets[0].count).toBe(1);
    expect(out.confidence.level).toBe("low");
  });

  it("orders buckets chronologically", () => {
    const d1 = Date.parse("2024-01-01");
    const d2 = Date.parse("2024-01-15");
    const d3 = Date.parse("2024-02-01");
    const games = [
      game({ datestamp: d3, gameId: "c" }),
      game({ datestamp: d1, gameId: "a" }),
      game({ datestamp: d2, gameId: "b" }),
    ];
    const out = activitySeries(games, { bucketDays: 7 });
    expect(out.buckets[0].datestamp).toBeLessThan(out.buckets[out.buckets.length - 1].datestamp);
    expect(out.games).toBe(3);
  });

  it("filters by White/Black", () => {
    const day = Date.parse("2024-03-01");
    const games = [
      game({ color: "white", datestamp: day }),
      game({ color: "black", datestamp: day }),
      game({ color: "white", datestamp: day, gameId: "w2" }),
    ];
    const white = activitySeries(games, { color: "white" });
    expect(white.games).toBe(2);
    expect(white.buckets.reduce((n, b) => n + b.count, 0)).toBe(2);
  });

  it("zero-fills recent calendar buckets anchored on the newest game", () => {
    const y2022 = Date.parse("2022-06-01");
    const y2024 = Date.parse("2024-06-01");
    const y2026 = Date.parse("2026-06-01");
    const games = [
      game({ datestamp: y2022, gameId: "old" }),
      game({ datestamp: y2024, gameId: "mid" }),
      game({ datestamp: y2026, gameId: "new" }),
    ];
    const out = activitySeries(games, { recentBuckets: ACTIVITY_RECENT_BUCKETS });
    expect(out.buckets).toHaveLength(3);
    expect(out.recentWindow).toHaveLength(ACTIVITY_RECENT_BUCKETS);
    expect(out.recentGames).toBe(1);
    expect(out.recentWindow.every((b) => b.count === 0 || b.datestamp >= out.recentWindow[0].datestamp)).toBe(
      true,
    );
    const totalRecent = out.recentWindow.reduce((n, b) => n + b.count, 0);
    expect(totalRecent).toBe(1);
  });
});

describe("repertoireFreshness", () => {
  it("returns no fresh families for empty sample", () => {
    const out = repertoireFreshness([], "white");
    expect(out.freshFamilies).toEqual([]);
    expect(out.confidence.level).toBe("none");
  });

  it("flags families that appear only in the recent window", () => {
    const games = [
      game({ san: "d4", uci: "d2d4", datestamp: 3000, gameId: "r1" }),
      game({ san: "d4", uci: "d2d4", datestamp: 2900, gameId: "r2" }),
      game({ san: "d4", uci: "d2d4", datestamp: 2800, gameId: "r3" }),
      game({ san: "e4", uci: "e2e4", datestamp: 1000, gameId: "p1" }),
      game({ san: "e4", uci: "e2e4", datestamp: 900, gameId: "p2" }),
    ];
    const out = repertoireFreshness(games, "white", { minRecent: FRESHNESS_MIN_RECENT, recentWindow: 3, previousWindow: 2 });
    expect(out.freshFamilies).toHaveLength(1);
    expect(out.freshFamilies[0].san).toBe("d4");
    expect(out.freshFamilies[0].previousGames).toBe(0);
    expect(out.confidence.level).toBe("low");
  });

  it("respects newest-first ordering for recent vs previous windows", () => {
    const games = [
      game({ san: "c4", uci: "c2c4", datestamp: 5000, gameId: "new" }),
      game({ san: "e4", uci: "e2e4", datestamp: 4000, gameId: "old-recent" }),
      game({ san: "e4", uci: "e2e4", datestamp: 3000, gameId: "old-prev" }),
    ];
    const out = repertoireFreshness(games, "white", { minRecent: 1, recentWindow: 2, previousWindow: 1 });
    expect(out.freshFamilies.some((f) => f.san === "c4")).toBe(true);
    expect(out.freshFamilies.some((f) => f.san === "e4")).toBe(false);
  });

  it("filters by White/Black and reads Black's first decision as their reply", () => {
    const games = [
      game({ color: "white", san: "d4", uci: "d2d4", datestamp: 2000, gameId: "w1" }),
      game({ color: "white", san: "d4", uci: "d2d4", datestamp: 1900, gameId: "w2" }),
      game({ color: "white", san: "e4", uci: "e2e4", datestamp: 100, gameId: "w0" }),
      game({ color: "black", sans: ["e4", "c5"], ucis: ["e2e4", "c7c5"], datestamp: 1000, gameId: "b1" }),
      game({ color: "black", sans: ["e4", "e5"], ucis: ["e2e4", "e7e5"], datestamp: 500, gameId: "b0" }),
    ];
    const white = repertoireFreshness(games, "white", { minRecent: 2, recentWindow: 2, previousWindow: 2 });
    const black = repertoireFreshness(games, "black", { minRecent: 1, recentWindow: 1, previousWindow: 1 });
    expect(white.freshFamilies).toHaveLength(1);
    expect(black.freshFamilies).toHaveLength(1);
    expect(black.freshFamilies[0].san).toBe("c5");
    expect(black.freshFamilies[0].label).toBe("1. e4 c5");
  });

  it("never calls anything new without older games to compare against", () => {
    const games = Array.from({ length: 6 }, (_, i) =>
      game({ san: "d4", uci: "d2d4", datestamp: 2000 - i, gameId: `n${i}` }),
    );
    expect(repertoireFreshness(games, "white").freshFamilies).toEqual([]);
  });

  it("scales its windows so a couple of games in a big history is not 'new'", () => {
    // 300 older 1.e4 games, then the newest 60 hold two 1.b3 games.
    const older = Array.from({ length: 300 }, (_, i) =>
      game({ san: "e4", uci: "e2e4", datestamp: 1000 - i, gameId: `o${i}` }),
    );
    const recent = Array.from({ length: 60 }, (_, i) =>
      i < 2
        ? game({ san: "b3", uci: "b2b3", datestamp: 5000 - i, gameId: `r${i}` })
        : game({ san: "e4", uci: "e2e4", datestamp: 5000 - i, gameId: `r${i}` }),
    );
    expect(repertoireFreshness([...recent, ...older], "white").freshFamilies).toEqual([]);
    const switched = Array.from({ length: 60 }, (_, i) =>
      i < 20
        ? game({ san: "b3", uci: "b2b3", datestamp: 5000 - i, gameId: `r${i}` })
        : game({ san: "e4", uci: "e2e4", datestamp: 5000 - i, gameId: `r${i}` }),
    );
    const out = repertoireFreshness([...switched, ...older], "white");
    expect(out.freshFamilies.map((f) => f.san)).toEqual(["b3"]);
  });
});

describe("personaTags", () => {
  it("returns neutral defaults for empty sample", () => {
    const out = personaTags([], "white");
    expect(out.games).toBe(0);
    expect(out.aggression.label).toBe("balanced");
    expect(out.confidence.level).toBe("none");
  });

  it(`suppresses system tags below ${SYSTEM_TAG_MIN_GAMES} games`, () => {
    const london = {
      sans: ["d4", "Nf6", "Bf4", "e6", "e3"],
      ucis: ["d2d4", "g8f6", "c1f4", "e7e6", "e2e3"],
    };
    const games = [game({ ...london, gameId: "l1" })];
    const out = personaTags(games, "white");
    expect(out.systemSetup.detected).toBe(false);
    expect(out.systemSetup.label).toBeNull();
    expect(out.confidence.level).toBe("low");
  });

  it(`detects a London system when count and share clear thresholds`, () => {
    const london = {
      sans: ["d4", "Nf6", "Bf4", "e6", "e3"],
      ucis: ["d2d4", "g8f6", "c1f4", "e7e6", "e2e3"],
    };
    const other = {
      sans: ["e4", "e5", "Nf3"],
      ucis: ["e2e4", "e7e5", "g1f3"],
    };
    const games = [
      ...Array.from({ length: SYSTEM_TAG_MIN_GAMES }, (_, i) => game({ ...london, gameId: `l${i}` })),
      game({ ...other, gameId: "o1" }),
      game({ ...other, gameId: "o2" }),
    ];
    const out = personaTags(games, "white");
    expect(out.games).toBe(5);
    expect(out.systemSetup.detected).toBe(true);
    expect(out.systemSetup.label).toBe("london");
    expect(SYSTEM_TAG_MIN_GAMES / 5).toBeGreaterThanOrEqual(SYSTEM_TAG_MIN_SHARE);
  });

  it("does not tag a system when matches are too rare in a large sample", () => {
    const london = {
      sans: ["d4", "Nf6", "Bf4", "e6", "e3"],
      ucis: ["d2d4", "g8f6", "c1f4", "e7e6", "e2e3"],
    };
    const other = {
      sans: ["e4", "e5", "Nf3"],
      ucis: ["e2e4", "e7e5", "g1f3"],
    };
    const games = [
      ...Array.from({ length: SYSTEM_TAG_MIN_GAMES }, (_, i) => game({ ...london, gameId: `l${i}` })),
      ...Array.from({ length: 97 }, (_, i) => game({ ...other, gameId: `o${i}` })),
    ];
    const out = personaTags(games, "white");
    expect(out.games).toBe(100);
    expect(out.systemSetup.detected).toBe(false);
    expect(out.systemSetup.label).toBeNull();
    expect(SYSTEM_TAG_MIN_GAMES / 100).toBeLessThan(SYSTEM_TAG_MIN_SHARE);
  });

  it("does not treat Qxd5 recapture as an early queen trade", () => {
    const games = [
      game({
        color: "black",
        sans: ["e4", "d5", "exd5", "Qxd5", "Nc3", "Qa5"],
        ucis: ["e2e4", "d7d5", "e4d5", "d8d5", "b1c3", "d5a5"],
        gameId: "recapture",
      }),
    ];
    const out = personaTags(games, "black");
    expect(out.tradeSpeed.queenOffPly).toBeNull();
    expect(out.tradeSpeed.label).toBe("complicator");
  });

  it("detects a true queen trade after both queens leave the board", () => {
    const games = [
      game({
        color: "white",
        sans: ["e4", "e5", "Qh5", "Nc6", "Qxe5+", "Qe7", "Qxe7+", "Nxe7"],
        ucis: ["e2e4", "e7e5", "d1h5", "b8c6", "h5e5", "d8e7", "e5e7", "c6e7"],
        gameId: "trade",
      }),
    ];
    const out = personaTags(games, "white");
    expect(out.tradeSpeed.label).toBe("simplifier");
    expect(out.tradeSpeed.queenOffPly).toBe(4);
    expect(out.castling.label).toBe("uncastled");
    expect(out.aggression.score).toBeGreaterThan(0);
  });

  it("does not label Pirc/Modern structures as Hippo", () => {
    const games = [
      game({
        color: "black",
        sans: ["e4", "d6", "Nf3", "g6", "d4", "Bg7", "Nc3", "Nf6"],
        ucis: ["e2e4", "d7d6", "g1f3", "g7g6", "d2d4", "f8g7", "b1c3", "g8f6"],
        gameId: "pirc",
      }),
    ];
    const out = personaTags(games, "black");
    expect(out.systemSetup.label).toBeNull();
    expect(out.systemSetup.detected).toBe(false);
  });

  it("detects a paired-fianchetto Hippo after enough samples", () => {
    const hippo = {
      sans: ["d4", "b6", "e4", "Bb7", "Nf3", "g6", "Bd3", "Bg7", "c4", "d6", "Nc3", "e6"],
      ucis: [
        "d2d4", "b7b6", "e2e4", "c8b7", "g1f3", "g7g6", "f1d3", "f8g7",
        "c2c4", "d7d6", "b1c3", "e7e6",
      ],
    };
    const games = Array.from({ length: SYSTEM_TAG_MIN_GAMES }, (_, i) =>
      game({ color: "black", ...hippo, gameId: `h${i}` }),
    );
    const out = personaTags(games, "black");
    expect(out.systemSetup.detected).toBe(true);
    expect(out.systemSetup.label).toBe("hippo");
  });

  it("filters by White/Black", () => {
    const games = [
      game({
        color: "white",
        sans: ["d4", "Nf6", "Bf4", "e6", "e3"],
        ucis: ["d2d4", "g8f6", "c1f4", "e7e6", "e2e3"],
      }),
      game({
        color: "black",
        sans: ["e4", "e5", "Nf3"],
        ucis: ["e2e4", "e7e5", "g1f3"],
        gameId: "b1",
      }),
    ];
    expect(personaTags(games, "white").systemSetup.detected).toBe(false);
    expect(personaTags(games, "black").systemSetup.detected).toBe(false);
  });
});

function branchGame({
  color = "white",
  ucis,
  sans,
  score = 1,
  datestamp = 1000,
  gameId = "g1",
  totalPly = 80,
  clockAfterPly = null,
  timeControl = { baseSeconds: 180, incrementSeconds: 2 },
}) {
  return {
    color,
    score,
    sans,
    ucis,
    openingUcis: ucis,
    openingSans: sans,
    openingEndPly: ucis.length,
    totalPly,
    clockAfterPly: clockAfterPly ?? ucis.map(() => null),
    timeControl,
    nextOwnThinkSeconds: [],
    datestamp,
    speed: "blitz",
    gameId,
    rating: 1800,
    opponentRating: 1800,
  };
}

describe("aggregateOpeningBranches scoring", () => {
  const now = Date.parse("2026-06-24");

  it("weights recency, length, and fast-next-move think time", () => {
    const recentLongFast = branchGame({
      ucis: ["e2e4", "c7c5", "g1f3"],
      sans: ["e4", "c5", "Nf3"],
      datestamp: now,
      gameId: "fast",
      totalPly: 80,
      clockAfterPly: [180, 180, 180, 181, 180, 181],
    });
    const oldShortSlow = branchGame({
      ucis: ["d2d4"],
      sans: ["d4"],
      datestamp: now - 200 * 24 * 60 * 60 * 1000,
      gameId: "slow",
      totalPly: 12,
      clockAfterPly: [180, 170],
    });
    const { branches } = aggregateOpeningBranches(
      [recentLongFast, oldShortSlow],
      "white",
      { now },
    );
    const fast = branches.find((b) => b.ucis[0] === "e2e4");
    const slow = branches.find((b) => b.ucis[0] === "d2d4");
    expect(fast.branchScore).toBeGreaterThan(slow.branchScore);
  });

  it("uses neutral think-time multiplier when clocks are missing", () => {
    const withClock = branchGame({
      ucis: ["e2e4", "e7e5", "g1f3"],
      sans: ["e4", "e5", "Nf3"],
      gameId: "clk",
      clockAfterPly: [180, 180, 180, 179, 178],
    });
    const noClock = branchGame({
      ucis: ["d2d4", "d7d5", "c2c4"],
      sans: ["d4", "d5", "c4"],
      gameId: "nocl",
      timeControl: null,
      clockAfterPly: [null, null, null, null, null, null],
    });
    const { branches } = aggregateOpeningBranches([withClock, noClock], "white", { now });
    expect(branches).toHaveLength(2);
    for (const branch of branches) {
      expect(branch.branchScore).toBeGreaterThan(0);
    }
  });

  it("lets a single new line outrank an older repeated line", () => {
    const oldLine = branchGame({
      ucis: ["e2e4", "e7e5", "g1f3"],
      sans: ["e4", "e5", "Nf3"],
      datestamp: now - 120 * 24 * 60 * 60 * 1000,
      gameId: "old1",
      totalPly: 20,
    });
    const oldLine2 = branchGame({
      ucis: ["e2e4", "e7e5", "g1f3"],
      sans: ["e4", "e5", "Nf3"],
      datestamp: now - 150 * 24 * 60 * 60 * 1000,
      gameId: "old2",
      totalPly: 20,
    });
    const freshLine = branchGame({
      ucis: ["d2d4", "d7d5", "c2c4"],
      sans: ["d4", "d5", "c4"],
      datestamp: now,
      gameId: "new1",
      totalPly: 90,
      clockAfterPly: [180, 180, 180, 181, 180, 181],
    });
    const { branches } = aggregateOpeningBranches(
      [oldLine, oldLine2, freshLine],
      "white",
      { now },
    );
    branches.sort((a, b) => b.branchScore - a.branchScore);
    expect(branches[0].ucis[0]).toBe("d2d4");
    expect(branches.some((b) => b.line.includes("e2e4>e7e5>g1f3"))).toBe(true);
  });

  it("does not remove an old branch when a sibling branch appears", () => {
    const shared = branchGame({
      ucis: ["e2e4", "e7e5", "g1f3"],
      sans: ["e4", "e5", "Nf3"],
      gameId: "e5",
      datestamp: now - 10 * 24 * 60 * 60 * 1000,
    });
    const sibling = branchGame({
      ucis: ["e2e4", "c7c5", "g1f3"],
      sans: ["e4", "c5", "Nf3"],
      gameId: "c5",
      datestamp: now,
    });
    const { branches: before } = aggregateOpeningBranches([shared], "white", { now });
    const { branches: after } = aggregateOpeningBranches([shared, sibling], "white", { now });
    expect(after).toHaveLength(2);
    expect(after.find((b) => b.line.includes("e7e5")).games).toBe(before[0].games);
  });

  it("uses SCOUT_RECENCY_HALF_LIFE_DAYS for decay", () => {
    expect(SCOUT_RECENCY_HALF_LIFE_DAYS).toBe(90);
  });

  it("reports droppedCount for games without a valid opponent-terminal opening", () => {
    const valid = branchGame({
      ucis: ["e2e4", "e7e5", "g1f3"],
      sans: ["e4", "e5", "Nf3"],
      gameId: "ok",
    });
    const invalid = branchGame({
      ucis: ["e2e4"],
      sans: ["e4", "e5"],
      gameId: "bad",
    });
    const { branches, droppedCount } = aggregateOpeningBranches(
      [valid, invalid],
      "white",
      { now },
    );
    expect(branches).toHaveLength(1);
    expect(droppedCount).toBe(1);
  });
});

describe("buildScoutStats", () => {
  it("bundles per-color stats for report layer", () => {
    const games = [game({ color: "white" }), game({ color: "black", score: 0 })];
    const stats = buildScoutStats(games, { color: "white" });
    expect(stats.oppColor).toBe("white");
    expect(stats.activitySeries.games).toBe(1);
    expect(stats.repertoireFreshness.games).toBe(1);
    expect(stats.repertoireChangeTrend.games).toBe(1);
    expect(stats.personaTags.games).toBe(1);
    expect(stats.formTrend).toBeUndefined();
    expect(stats.ratingTrajectory).toBeUndefined();
    expect(stats.scoreVsStronger).toBeUndefined();
  });
});

describe("mainPath", () => {
  const line = (n, sans) => Array.from({ length: n }, (_, i) => ({ gameId: `${sans}${i}`, ucis: sans, sans }));

  it("follows their most common moves while a real share of the games does", () => {
    const games = [...line(6, ["e4", "e5", "Nf3"]), ...line(6, ["e4", "e5", "Bc4"]), ...line(4, ["d4", "d5"]), ...line(4, ["e4", "c5"])];
    expect(mainPath(games)).toEqual({ plies: 3, label: "1. e4 e5 2. Nf3", games: 6, share: 0.3 });
  });

  it("has nothing to say about a handful of games", () => {
    expect(mainPath(line(4, ["e4"]))).toBeNull();
  });
});
