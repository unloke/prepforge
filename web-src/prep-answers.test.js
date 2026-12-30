import { describe, expect, it } from "vitest";
import { Chess } from "chess.js";
import { fitsPreparation, preparedMoves } from "./prep-answers.js";
import { book, uciLine } from "./prep-book.fixture.js";

const fenAfter = (sans) => {
  const chess = new Chess();
  for (const san of sans.split(" ").filter(Boolean)) chess.move(san);
  return chess.fen();
};
describe("what your repertoires play in a position", () => {
  const books = [book("d4 Nf6 c4 e6 Nc3", "d4 d5 c4"), book("d4 Nf6 Nf3")];

  it("joins every repertoire's moves there, mainlines first", () => {
    expect(preparedMoves(books, fenAfter("d4 Nf6"))).toEqual(["c2c4", "g1f3"]);
    expect(preparedMoves(books, fenAfter("d4 d5 c4"))).toEqual([]);
    expect(preparedMoves(books, fenAfter("e4"))).toBeNull();
  });

  it("finds it whatever move order reached it", () => {
    expect(preparedMoves(books, fenAfter("c4 e6 d4 Nf6"))).toEqual(["b1c3"]);
  });

  it("a line fits while your own moves in it are ones you prepare, or have none for", () => {
    expect(fitsPreparation(books, uciLine("d4 Nf6 Nf3 g6 g3"), "white")).toBe(true);
    expect(fitsPreparation(books, uciLine("d4 g6 e4"), "white")).toBe(true);
    expect(fitsPreparation(books, uciLine("e4 e5"), "white")).toBe(false);
    expect(fitsPreparation([], uciLine("e4 e5"), "white")).toBe(true);
  });
});
