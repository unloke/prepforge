import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { createLiveGrader, liveGrade, doubtfulPositions } from "./analyze-live-grades.js";

const move = (ply, side, uci, before, after) => ({ ply, side, uci, fen_before: before, fen_after: after });

describe("liveGrade", () => {
  it("is Best for the engine's first choice, whatever the evals say", () => {
    expect(liveGrade(move(1, "white", "e2e4"), { score_cp: 30, best_move_uci: "e2e4" }, { score_cp: -400 })).toBe("best");
  });

  it("grades the mover's win-chance loss on the server's thresholds", () => {
    const grade = (side, beforeCp, afterCp) => liveGrade(move(1, side, "a2a3"), { score_cp: beforeCp, best_move_uci: "e2e4" }, { score_cp: afterCp });
    expect(grade("white", 30, 20)).toBe("excellent");
    expect(grade("white", 30, -10)).toBe("good");
    expect(grade("white", 30, -60)).toBe("inaccuracy");
    expect(grade("white", 30, -120)).toBe("mistake");
    expect(grade("white", 30, -300)).toBe("blunder");
    // Black's loss is White's gain; a move that helps the mover never loses.
    expect(grade("black", -30, 300)).toBe("blunder");
    expect(grade("black", 30, -300)).toBe("excellent");
  });

  it("reads a mate as a saturated score, like the server", () => {
    const mated = liveGrade(move(1, "white", "a2a3"), { score_cp: 0, best_move_uci: "e2e4" }, { score_cp: null, mate_in: -3 });
    expect(mated).toBe("blunder");
    const otherMate = liveGrade(move(1, "white", "a2a3"), { mate_in: 2, best_move_uci: "e2e4" }, { score_cp: 100000, depth: 0 });
    expect(otherMate).toBe("excellent");
  });

  it("calls a short forced mate let go a missed win, however won the game stays", () => {
    const grade = (before, after, side = "white") =>
      liveGrade(move(1, side, "a2a3"), { mate_in: before, best_move_uci: "e2e4" }, after);
    expect(grade(1, { score_cp: 900 })).toBe("missed_win");
    expect(grade(-5, { score_cp: -700 }, "black")).toBe("missed_win");
    expect(grade(1, { mate_in: 4 })).toBe("excellent"); // still mating
    expect(grade(6, { score_cp: 900 })).toBe("excellent"); // too long to blame
    expect(grade(-3, { score_cp: 0 })).toBe("excellent"); // the other side's mate
    expect(grade(2, { score_cp: 0 })).toBe("blunder");
    expect(grade(2, { score_cp: 0, depth: 0 })).toBe("blunder"); // stalemate
  });

  it("gives the server's grade for every case of the shared classification fixture", () => {
    const golden = JSON.parse(readFileSync(new URL("../tests/fixtures/classification_golden.json", import.meta.url), "utf8"));
    const ev = (spec, best) => ({ score_cp: spec.cp ?? null, mate_in: spec.mate ?? null, best_move_uci: best });
    expect(golden.cases.length).toBeGreaterThan(10);
    for (const c of golden.cases) {
      const graded = liveGrade({ side: c.side_to_move, uci: c.played.uci },
        ev(c.best_eval_after, c.best.uci), ev(c.played_eval_after));
      expect(graded, c.id).toBe(c.expected.server);
    }
  });
});

describe("createLiveGrader", () => {
  const moves = [move(1, "white", "e2e4", "A", "B"), move(2, "black", "e7e5", "B", "C"), move(3, "white", "g1f3", "C", "D")];

  it("grades a move once both its positions are read, in any order", () => {
    const onGrade = vi.fn();
    const grader = createLiveGrader(moves, onGrade);
    grader.push("C", { score_cp: 300, best_move_uci: "g1f3" });
    grader.push("A", { score_cp: 20, best_move_uci: "e2e4" });
    expect(onGrade).not.toHaveBeenCalled();
    grader.push("B", { score_cp: 25, best_move_uci: "c7c5" });
    expect(onGrade.mock.calls).toEqual([[1, "best"], [2, "blunder"]]);
    grader.push("B", { score_cp: -900, best_move_uci: "c7c5" }); // a repeat changes nothing
    grader.push("D", { score_cp: 280 });
    expect([...grader.grades]).toEqual([[1, "best"], [2, "blunder"], [3, "best"]]);
    expect(onGrade).toHaveBeenCalledTimes(3);
  });
});

describe("which grades get a second look", () => {
  const move = (n, side = "white") => ({ side, uci: "a2a3", fen_before: `p${n}`, fen_after: `p${n + 1}` });
  const ev = (score_cp, extra = {}) => ({ score_cp, mate_in: null, best_move_uci: "h2h3", depth: 16, ...extra });
  const look = (before, after) => doubtfulPositions([move(0)], new Map([["p0", before], ["p1", after]]));

  it("those at or just short of a mistake, not the small ones or the hopeless", () => {
    expect(look(ev(0), ev(-60))).toEqual([]); // 5.5 points
    expect(look(ev(0), ev(-100))).toEqual(["p0", "p1"]); // 9.1
    expect(look(ev(0), ev(-200))).toEqual(["p0", "p1"]); // 17.6
    expect(look(ev(0), ev(-500))).toEqual([]);
    expect(look(ev(0, { best_move_uci: "a2a3" }), ev(-200))).toEqual([]);
  });

  it("a mate let go, and never a finished game's last position", () => {
    expect(look(ev(null, { mate_in: 2 }), ev(900))).toEqual(["p0", "p1"]);
    expect(look(ev(120), ev(0, { depth: 0 }))).toEqual(["p0"]);
  });
});
