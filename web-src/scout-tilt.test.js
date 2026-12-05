import { describe, expect, it } from "vitest";
import { Chess } from "chess.js";
import { findTiltTargets, fitTilt, keptMoves, personalLoss, tiltRows, tiltedPolicy } from "./scout-tilt.js";

const uniform = (fen) => {
  const moves = new Chess(fen).moves({ verbose: true });
  // f3 and e4 lead so they sit inside the kept mass; the rest share what is left.
  const lead = { f2f3: 0.3, e2e4: 0.3 };
  const rest = (1 - moves.reduce((a, m) => a + (lead[m.from + m.to] || 0), 0)) / moves.filter((m) => !lead[m.from + m.to]).length;
  return moves.map((m) => ({ move_uci: m.from + m.to + (m.promotion || ""), probability: lead[m.from + m.to] ?? rest }));
};
// Your score is 0.8 after 1. f3 (Black to move) and 0.5 everywhere else.
const fakeRead = async (fens) =>
  fens.map((fen) => ({
    predictions: uniform(fen),
    wdl: fen.startsWith("rnbqkbnr/pppppppp/8/8/8/5P2/") ? { win: 700, draw: 200, loss: 100 } : { win: 400, draw: 200, loss: 400 },
  }));

const game = (ucis) => ({ color: "white", ucis });

describe("Track B tilt for Scout", () => {
  it("leaves Maia's policy alone without the player's counts", () => {
    const p0 = new Map([["e2e4", 0.6], ["d2d4", 0.4]]);
    const pi = tiltedPolicy(fitTilt([], () => null), { own: null, both: "x", kpf: "y", key: "z" }, p0);
    expect(pi.get("e2e4")).toBeCloseTo(0.6);
    expect(pi.get("d2d4")).toBeCloseTo(0.4);
  });

  it("tilts toward what the player keeps playing", () => {
    const rows = tiltRows([game(["e2e4", "e7e5"]), game(["e2e4", "c7c5"]), game(["e2e4", "e7e6"])], "white");
    const policy = (fen) => new Map(uniform(fen).map((p) => [p.move_uci, p.probability]));
    const model = fitTilt(rows, policy);
    const pi = tiltedPolicy(model, rows[0], policy(rows[0].fen));
    expect(pi.get("e2e4")).toBeGreaterThan(0.3);
    expect(pi.get("d2d4")).toBeLessThan(policy(rows[0].fen).get("d2d4"));
  });

  it("keeps the top mass, capped", () => {
    expect(keptMoves(new Map([["a", 0.9], ["b", 0.08], ["c", 0.02]]))).toEqual(["a", "b"]);
    expect(keptMoves(new Map(Array.from({ length: 20 }, (_, i) => [`m${i}`, 0.05])))).toHaveLength(8);
  });

  it("names the over-played move that costs the most", () => {
    const p0 = new Map([["a", 0.5], ["b", 0.5]]);
    const pi = new Map([["a", 0.9], ["b", 0.1]]);
    const { loss, habit } = personalLoss(p0, pi, ["a", "b"], (u) => (u === "a" ? 0.8 : 0.5));
    expect(loss).toBeCloseTo(0.12);
    expect(habit.uci).toBe("a");
  });

  it("prefers a habit they actually played here", () => {
    const p0 = new Map([["a", 0.4], ["b", 0.3], ["c", 0.3]]);
    const pi = new Map([["a", 0.6], ["b", 0.35], ["c", 0.05]]);
    const value = (u) => ({ a: 0.9, b: 0.6, c: 0.2 })[u];
    expect(personalLoss(p0, pi, ["a", "b", "c"], value).habit.uci).toBe("a");
    expect(personalLoss(p0, pi, ["a", "b", "c"], value, new Set(["b"])).habit.uci).toBe("b");
  });

  it("finds the habit that gives you the most, along their games", async () => {
    const games = [
      game(["f2f3", "e7e5", "g2g4"]),
      game(["f2f3", "e7e5", "g2g4"]),
      game(["f2f3", "d7d5", "e2e4"]),
      game(["f2f3", "e7e5", "e2e4"]),
      game(["e2e4", "e7e5", "g1f3"]),
    ];
    const targets = await findTiltTargets(games, "white", fakeRead);
    expect(targets[0].ucis).toEqual(["f2f3"]);
    expect(targets[0].sans).toEqual(["f3"]);
    expect(targets[0].reach).toBe(1);
    expect(targets[0].habit.played).toBe(4);
    expect(targets[0].loss).toBeGreaterThan(0);
  });
});

describe("Track B plan tree", async () => {
  const { tiltLines, tiltPlanHtml } = await import("./scout-tilt-plan.js");
  const habit = { played: 3, p0: 0.2 };
  const lines = tiltLines([
    { ucis: ["e2e4", "c7c6", "d2d4", "d7d5"], sans: ["e4", "c6", "d4", "d5"], reach: 0.5, loss: 0.015, visits: 3, habit },
    { ucis: ["e2e4", "c7c6"], sans: ["e4", "c6"], reach: 0.8, loss: 0.01, visits: 4, habit },
  ], "black");

  it("orders rows by path and indents what they share", () => {
    const out = String(tiltPlanHtml(lines, "black"));
    expect(out.indexOf('data-row-idx="1"')).toBeLessThan(out.indexOf('data-row-idx="0"'));
    expect(out).toContain("--shared:1");
    expect(out.match(/tm habit/g)).toHaveLength(2);
    expect(out).toContain("+1.5");
  });
});
