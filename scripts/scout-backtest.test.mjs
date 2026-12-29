import { describe, expect, it } from "vitest";
import { Chess } from "chess.js";
import { backtest, backtestPlan, mostPlayed, parseGames, scorePlan } from "./scout-backtest.mjs";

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

const line = (text) => {
  const chess = new Chess();
  chess.loadPgn(`${text} *`);
  return chess.history({ verbose: true }).map((m) => m.from + m.to);
};
const black = (text) => ({ color: "black", ucis: line(text) });

describe("scout plan backtest", () => {
  const later = [
    ...Array.from({ length: 6 }, () => black("1. e4 c5 2. Nf3 d6 3. d4")),
    ...Array.from({ length: 2 }, () => black("1. e4 c5 2. Nf3 Nc6")),
    // The same position as the first six, by another move order.
    black("1. Nf3 d6 2. e4 c5"),
    black("1. d4 Nf6"),
    { color: "white", ucis: line("1. e4 c5 2. Nf3 d6") },
  ];

  it("counts the later games that came to a row, and holds its chance against what was played", () => {
    const rows = [{ ucis: line("1. e4 c5 2. Nf3 Nc6"), chance: 0.5 }, { ucis: line("1. e4 c5 2. Nf3 d6"), chance: 0.5 }];
    const score = scorePlan(rows, later, "black");
    expect(score).toMatchObject({ games: 10, rows: 2, first: 0.2, three: 0.9, all: 0.9, asked: 16, said: 0.5 });
    expect(score.played).toBe(8 / 16);
  });

  it("takes the lines a player repeated as the plan to beat", () => {
    expect(mostPlayed(later, "black").map(({ ucis }) => ucis)).toEqual([line("1. e4 c5 2. Nf3 d6")]);
  });

  it("builds the page's own plan from the older games and scores the newer ones", async () => {
    const games = Array.from({ length: 50 }, (_, i) => ({ ...black(i % 5
      ? "1. e4 c5 2. Nf3 d6 3. d4 cxd4 4. Nxd4 Nf6 5. Nc3 a6" : "1. e4 c5 2. Nf3 Nc6 3. d4 cxd4 4. Nxd4 Nf6 5. Nc3 e5"), datestamp: i * DAY }));
    // An engine for which every move is level: the plan follows what they have met.
    const known = new Set(games.flatMap((g) => g.ucis));
    const moves = (fen) => new Chess(fen).moves({ verbose: true }).map((m) => m.from + m.to + (m.promotion || ""))
      .sort((a, b) => Number(known.has(b)) - Number(known.has(a)));
    const evalMultiPv = async (fen, n) => moves(fen).slice(0, n).map((uci) => ({ uci, cp: 0, mate: null }));
    const [plan, played] = await backtestPlan(games, { concurrency: 1, evalMultiPv, evalSingle: async (fen) => (await evalMultiPv(fen, 1))[0] });
    expect(plan).toMatchObject({ label: "plan", color: "black", games: 10 });
    expect(plan.asked).toBeGreaterThan(0);
    expect(plan.all).toBe(1);
    expect(played).toMatchObject({ label: "most played", rows: 2, all: 1 });
  });
});
