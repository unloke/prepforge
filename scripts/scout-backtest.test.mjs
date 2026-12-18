import { describe, expect, it } from "vitest";
import { backtest, parseGames } from "./scout-backtest.mjs";

const DAY = 86_400_000;

function pgn(white, black, date, moves) {
  return `[Event "Rated blitz game"]\n[White "${white}"]\n[Black "${black}"]\n[UTCDate "${date}"]\n[UTCTime "12:00:00"]\n\n${moves} *`;
}

describe("scout backtest", () => {
  it("reads the player's colour, moves and date from a Lichess export", () => {
    const games = parseGames([
      pgn("Me", "x", "2026.03.01", "1. d4 d5"),
      pgn("y", "me", "2026.01.01", "1. e4 c5"),
      pgn("y", "z", "2026.02.01", "1. e4 e5"),
    ].join("\n\n"), "ME");
    expect(games.map((g) => [g.color, g.ucis[0]])).toEqual([["black", "e2e4"], ["white", "d2d4"]]);
    expect(games[1].datestamp - games[0].datestamp).toBe(59 * DAY);
  });

  it("scores the newest games with a model fitted on the older ones", () => {
    // The player switched from 1.e4 to 1.d4 halfway: only recency sees it.
    const texts = [];
    for (let i = 0; i < 40; i++) {
      const date = new Date(Date.UTC(2025, 0, 1) + i * 10 * DAY).toISOString().slice(0, 10).replaceAll("-", ".");
      texts.push(pgn("me", "x", date, i < 20 ? "1. e4 e5" : "1. d4 d5"));
    }
    const { train, test, results } = backtest(parseGames(texts.join("\n\n"), "me"), { testShare: 0.25 });
    expect([train, test]).toEqual([30, 10]);
    const by = Object.fromEntries(results.map((r) => [r.label, r]));
    expect(by["half-life 30d"].loss).toBeLessThan(by["no recency"].loss);
    expect(by["no recency"].loss).toBeLessThan(by.uniform.loss);
    expect(by["half-life 30d"].top1).toBe(1);
  });
});
