import { describe, expect, it } from "vitest";
import { prepareLocalReview, reviewGame } from "./local-review.js";

function review(text, values, reads = {}) {
  const prep = prepareLocalReview(text, "single", 0, 12);
  const evals = new Map(prep.positions.map((fen, i) => [fen, {
    depth: 12, best_move_uci: prep.moves[i]?.uci, score_cp: 0, ...values[i],
  }]));
  return reviewGame(prep, evals, Object.entries(reads).map(([index, read]) => ({
    fen: prep.moves[index].fen_before, uci: prep.moves[index].uci, ...read,
  })), "test", 1600);
}

describe("browser game review", () => {
  it("keeps variations out of the mainline and splits a batch at headers, even without Event", () => {
    const text = '[White "A"]\n\n1. e4 (1. d4) e5 *\n\n[White "B"]\n\n1. c4 {note} *';
    expect(() => prepareLocalReview(text, "single", 0, 12)).toThrow(/2 games/);
    const first = prepareLocalReview(text, "multi", 0, 12);
    expect(first.moves.map(m => m.san)).toEqual(["e4", "e5"]);
    expect(first.positions).toHaveLength(3);
    const second = prepareLocalReview(text, "multi", 1, 12);
    expect(second.moves[0]).toMatchObject({ san: "c4", comment: "note" });
    expect(second.game_id).toBeNull();
  });

  it("splits headerless games only after mainline results", () => {
    const text = "1. e4 {1-0} (1. c4 *) e5 1/2-1/2 ; note\n{end}\n1. d4 *";
    expect(prepareLocalReview(text, "multi", 1, 12).pgn).toBe("1. d4 *");
    expect(() => prepareLocalReview("1. e4 *\n".repeat(21), "multi", 0, 12)).toThrow(/20 games/);
  });

  it("stores a reason with a mate let go, which the save cannot do without", () => {
    const report = review("1. e4 e5", [{ best_move_uci: "d2d4", mate_in: 2, score_cp: null }, { score_cp: 900 }]);
    expect(report.moves[0]).toMatchObject({ classification: "missed_win", generated_comment: expect.stringMatching(/./) });
  });

  it("grades from the mover's side and reports depth once per position", () => {
    const report = review("1. e4 e5", [{ best_move_uci: "d2d4" }, { depth: 8, best_move_uci: "c7c5" },
      { depth: 0, mate_in: 3, score_cp: null }]);
    expect(report.summary).toEqual({ excellent: 1, blunder: 1 });
    expect(report.quality).toMatchObject({ shallow_positions: 1, terminal_positions: 1,
      actual_depth_avg: 6.7, completeness: "partial-shallow,no-maia" });
    expect(report.eval_graph[1].bounded_score_cp).toBe(1000);
  });

  it("rounds half tenths up in the depth average", () => {
    const values = [10, 10, 10, 11].map(depth => ({ depth }));
    expect(review("1. e4 e5 2. Nf3", values).quality.actual_depth_avg).toBe(10.3);
  });

  it.each([
    [0.049, 0.2, "best"], [0.05, 0.049, "great"], [0.05, 0.05, "brilliant"],
  ])("keeps trap and only-move gaps on their respective scales (%s, %s)", (trap_gap, only_move_gap, grade) => {
    const report = review("1. e4", [], { 0: { human_probability: 0.05, win_chance_after: 0.1, trap_gap, only_move_gap } });
    expect(report.moves[0].classification).toBe(grade);
    expect(report.quality.completeness).toBe("complete");
  });

  it("supports the critical Great route but excludes obvious recaptures", () => {
    const read = { human_probability: 0.3, win_chance_after: 0.5, trap_gap: 0.1, two_move_gap: 0.1 };
    const report = review("1. e4 d5 2. exd5 Qxd5", [], { 0: read, 3: read });
    expect(report.moves.map(m => m.classification)).toEqual(["great", "best", "best", "best"]);
  });

  it("refuses to report a missing evaluation as equal", () => {
    const prep = prepareLocalReview("1. d4", "single", 0, 10);
    expect(() => reviewGame(prep, new Map(), [], "test", null)).toThrow(/Incomplete/);
  });
});

it("keeps readable invalid slots and starts on a playable game", () => {
  const bad = '[White "Broken"]\n\n1. e5 *', good = '[White "Valid"]\n\n1. d4 d5 *';
  for (const games of [[bad, good], [good, bad, good], [good, bad]]) {
    const result = prepareLocalReview(games.join("\n\n"), "multi", 0, 10);
    expect(result.pgn).toBe(good);
    expect(result.import_summary.games[games.indexOf(bad)]).toMatchObject({ status: "failed", white: "Broken" });
  }
  expect(() => prepareLocalReview([bad, bad].join("\n\n"), "multi", 0, 10)).toThrow(/Game 2/);
});

it("keeps a headers-only first game as its own failed slot", () => {
  const batch = prepareLocalReview('[Event "Empty"]\n[White "A"]\n\n[Event "Played"]\n[White "B"]\n\n1. d4 *', "multi", null, 10);
  expect(batch.import_summary).toMatchObject({ selected_index: 1,
    games: [{ status: "failed", white: "A" }, { status: "local", white: "B" }] });
});

it("reviews a game whose side line breaks off, and names the spot", () => {
  const { moves, import_summary } = prepareLocalReview("1. e4 e5 (1... c5 2. --) 2. Nf3 *", "single", 0, 10);
  expect(moves.map((move) => move.san)).toEqual(["e4", "e5", "Nf3"]);
  expect(import_summary.games[0].left_out).toEqual(["2. --"]);
});
