import { describe, expect, it } from "vitest";
import { Chess } from "chess.js";
import { FIRST, FIRST_BASE } from "./repertoire-first.js";
import { planFor } from "./repertoire-plan.js";

const plan = (line = "") => {
  const chess = new Chess();
  for (const san of line.split(" ").filter(Boolean)) chess.move(san);
  const parts = [...planFor(chess.fen(), chess.moves({ verbose: true }).map((move) => move.lan))];
  return { chess, base: parts[0].base, by: Object.fromEntries(parts.map(({ from, setups }) => [from, setups])) };
};
const short = (setup) => setup.map(({ piece, from, to }) => piece + from + to).join(" ");

describe("the setups of White's army", () => {
  it("ships the starting position's as they are worked out", () => {
    const { by, base } = plan();
    expect(Object.fromEntries(Object.entries(by).map(([from, setups]) => [from, Object.fromEntries(Object.entries(setups).map(([to, setup]) => [to, short(setup)]))]))).toEqual(FIRST);
    expect(base).toEqual(FIRST_BASE);
  });
  it.each(["", "e4 e5", "e4 e5 Nf3 Nc6 Bc4 Bc5 O-O Nf6", "a3 e5 Nh3 d5 f3 c5 g4 Nc6", "e4 d5 exd5 Qxd5 Nc3 Qa5", "f3 e5 Kf2 d5 Ke3 Nf6"])("sends every man to a free square of its own after %s", (line) => {
    const { chess, by } = plan(line);
    for (const [held, setups] of Object.entries(by)) for (const [square, setup] of Object.entries(setups)) {
      const places = setup.map(({ to }) => to), leaving = new Set(setup.map(({ from }) => from));
      expect(new Set(places).size).toBe(places.length);
      expect(setup.length).toBeLessThanOrEqual(4);
      for (const { from, to, piece } of setup) {
        expect(chess.get(from)).toMatchObject({ color: "w", type: piece.toLowerCase() });
        expect(from).not.toBe(held);
        expect(to).not.toBe(square);
        if (chess.get(to) && to !== held) expect(leaving.has(to)).toBe(true);
      }
    }
  });
});
