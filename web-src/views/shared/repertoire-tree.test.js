import { describe, expect, it } from "vitest";
import { Chess } from "chess.js";
import { createBranch, movetext, playOn, startPosition } from "./repertoire-tree.js";

const play = (...ucis) => ucis.reduce(playOn, startPosition());
const standing = ({ men }) => Object.fromEntries(men.filter(({ gone }) => !gone).map(({ square, piece }) => [square, piece]));

describe("a repertoire being grown", () => {
  it("knows where every man stands after castling, en passant and promotion", () => {
    const line = "e2e4 a7a6 e4e5 d7d5 e5d6 g8f6 g1f3 g7g6 f1c4 f8g7 e1g1 e8g8 d6c7 a6a5 c7b8q".split(" ");
    const end = play(...line), chess = new Chess(end.fen);
    expect(standing(end)).toEqual(Object.fromEntries(chess.board().flat().filter(Boolean).map(({ square, color, type }) => [square, color === "w" ? type.toUpperCase() : type])));
  });

  it("is written out with a variation for every other reply", () => {
    const root = createBranch(null, null);
    root.answer = play("e2e4");
    for (const [reply, answer] of [["e7e5", "g1f3"], ["c7c5", "b1c3"], ["e7e6", null]]) {
      const kid = createBranch(root, playOn(root.answer, reply));
      if (answer) kid.answer = playOn(kid.reply, answer);
      root.kids.push(kid);
    }
    const text = movetext(root).join(" "), chess = new Chess();
    expect(text).toBe("1. e4 1... e5 ( 1... c5 2. Nc3 ) ( 1... e6 ) 2. Nf3");
    chess.loadPgn(`${text} *`);
    expect(chess.history()).toEqual(["e4", "e5", "Nf3"]);
  });
});
