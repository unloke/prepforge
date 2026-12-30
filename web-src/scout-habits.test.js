import { describe, expect, it } from "vitest";
import { findHabits, observedChance, observedPositions } from "./scout-habits.js";
import { normalizeLogProbs } from "./engine/opponent-hpos.js";
import { extractOpponentDataset } from "./engine/opponent-model-encoding.js";
import { uciLine } from "./prep-book.fixture.js";

// `n` Black games of the scouted player along each line, as the opponent model reads them.
const rowsOf = (...lines) => extractOpponentDataset(
  lines.flatMap(([n, line]) => Array.from({ length: n }, () => ({ color: "black", ucis: uciLine(line), rating: 1800, datestamp: 1 }))),
  { openingOnly: true },
).openingRows.black;
const position = (positions, line) => [...positions.values()].find((at) => at.ucis.join() === uciLine(line).join());

describe("their games by position", () => {
  const positions = observedPositions(rowsOf([3, "d4 Nf6 c4 e6"], [1, "c4 Nf6 d4 g6"], [4, "e4 c5"]));

  it("counts a position once per game, whatever move order reached it", () => {
    const at = position(positions, "c4 Nf6 d4") || position(positions, "d4 Nf6 c4");
    expect(at.games).toBe(4);
    expect(Object.fromEntries(at.moves)).toEqual({ e7e6: 3, g7g6: 1 });
  });

  it("the chance of a line is theirs alone: your moves are given", () => {
    expect(observedChance(positions, uciLine("d4 Nf6 c4 e6"), "black")).toBeCloseTo(0.75);
    expect(observedChance(positions, uciLine("e4 c5"), "black")).toBe(1);
    expect(observedChance(positions, uciLine("e4 e5"), "black")).toBe(0);
  });
});

describe("habits", () => {
  // Their level answers 1.d4 with 1…d5; this player has played 1…f5, worth +1.8 to you.
  const policyBatchFn = async (items) => items.map((it) => {
    const towards = (move) => normalizeLogProbs(Float64Array.from(it.legalUcis, (u) => (u === move ? 4 : -6)));
    const after = it.ucis[0];
    return { lpBase: towards(after === "d2d4" ? "d7d5" : "e7e5"), lpFinal: towards(after === "d2d4" ? "f7f5" : "e7e5") };
  });
  const sfSingleFn = async (fen) => ({ cp: fen.includes("5p2/3P4") ? 180 : 15 });
  const habits = (...lines) => findHabits({ positions: observedPositions(rowsOf(...lines)).values(), policyBatchFn, sfSingleFn });

  it("name the move they repeat that suits you, never one like their level's", async () => {
    const found = await habits([5, "d4 f5"], [5, "e4 e5"]);
    expect(found).toHaveLength(1);
    expect(found[0].ucis).toEqual(["d2d4", "f7f5"]);
    expect(found[0].gain).toBeGreaterThan(0.1);
  });

  it("need three games: one or two are not a habit, whatever the model says", async () => {
    expect(await habits([2, "d4 f5"], [5, "e4 e5"])).toEqual([]);
    expect(await habits([3, "d4 f5"])).toHaveLength(1);
  });
});
