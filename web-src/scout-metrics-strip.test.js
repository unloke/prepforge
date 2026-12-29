import { describe, expect, it } from "vitest";

import { buildOpeningTrie, moveDistribution, opponentColorStats } from "./scout.js";
import { scoutDisplayDistribution } from "./scout-report.js";
import { scoutMetricsStripHtml } from "./scout-report-metrics.js";

const REPLIES = [["e7e5", "e5"], ["c7c5", "c5"], ["e7e6", "e6"], ["c7c6", "c6"]];
const game = (i, reply, score) => ({
  gameId: `g${i}`, color: "white", score, speed: "blitz", datestamp: 1.7e12 - i * 864e5, totalPly: 60,
  ucis: ["e2e4", REPLIES[reply][0], "g1f3"], sans: ["e4", REPLIES[reply][1], "Nf3"],
});
function strip(games) {
  const trie = buildOpeningTrie(games, "white");
  return String(scoutMetricsStripHtml(games, "white", "all", {
    trie, moveDistribution, distMoves: scoutDisplayDistribution(trie, moveDistribution),
    baseline: opponentColorStats(games, "white").scorePct,
  }));
}
// A small seeded generator: the same 200 opponents every run.
function random(seed) {
  let a = seed;
  return () => { a = (a * 1103515245 + 12345) % 2147483648; return a / 2147483648; };
}

describe("the weakest reply", () => {
  it("is not claimed for an opponent who scores evenly against everything", () => {
    let claimed = 0;
    for (let s = 1; s <= 200; s += 1) {
      const r = random(s * 7919);
      const games = Array.from({ length: 40 }, (_, i) => game(i, Math.floor(r() * 4), r() < 0.5 ? 1 : 0));
      if (strip(games).includes("weakest")) claimed += 1;
    }
    expect(claimed).toBeLessThanOrEqual(10);
  });

  it("is named with its games when they really lose there", () => {
    const games = Array.from({ length: 80 }, (_, i) => (i % 2 ? game(i, 0, i % 4 === 1 ? 1 : 0.5) : game(i, 1, i % 8 === 0 ? 1 : 0)));
    const html = strip(games);
    expect(html).toContain("weakest");
    expect(html).toContain("1… c5 25%");
    expect(html).toContain("40 games");
  });
});
