import { expect, it } from "vitest";
import { pgnSide } from "./pgn-side.js";

it("takes the side a file names", () => {
  expect(pgnSide('[PrepForgeColor "black"]\n\n1. e4 (1. d4) *')).toBe("black");
  expect(pgnSide('[Event "Study: Chapter 1"]\n[Orientation "black"]\n\n1. e4 c6 *')).toBe("black");
});

it("tells the owner by who has one move in each position", () => {
  expect(pgnSide("1. e4 (1. d4 d5 2. c4 e6) 1... c6 2. d4 (2. Nc3 d5) 2... d5 *")).toBe("black");
  expect(pgnSide("1. e4 e5 (1... c5 2. Nf3) (1... e6 2. d4 d5) 2. Nf3 Nc6 (2... Nf6 3. Nxe5) 3. Bb5 *")).toBe("white");
});

it("reads the lines of several games as one tree", () => {
  const game = (moves) => `[Event "x"]\n[Result "*"]\n\n${moves} *\n\n`;
  expect(pgnSide(game("1. e4 c6 2. d4 d5") + game("1. d4 d5 2. c4 e6") + game("1. d4 d5 2. Bf4 c5"))).toBe("black");
  expect(pgnSide(game("1. e4 c5 2. Nf3") + game("1. e4 e5 2. Nf3"))).toBe("white");
});

it("is not misled by comments, marks or the numbers in front of moves", () => {
  expect(pgnSide("1. e4 {better than (1. d4 d5)} 1... e5! $1 (1...c5?! { [%eval 0.3] (2. d4) }) 2.Nf3 *")).toBe("white");
});

it("follows castling, promotions and a position of its own", () => {
  const fen = '[SetUp "1"]\n[FEN "r3k2r/8/8/8/8/8/P7/R3K2R b KQkq - 0 1"]\n\n';
  expect(pgnSide(`${fen}1... O-O (1... O-O-O 2. O-O) 2. O-O *`)).toBe("white");
});

it("says nothing of one line, or of no moves at all", () => {
  expect(pgnSide("1. e4 e5 2. Nf3 Nc6 1-0")).toBeNull();
  expect(pgnSide("")).toBeNull();
  expect(pgnSide("hello there")).toBeNull();
});
