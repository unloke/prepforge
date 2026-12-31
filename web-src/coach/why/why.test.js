import { describe, expect, it } from "vitest";
import CARDS from "../fixtures/why-cards.json";
import { why } from "./index.js";

// Pool cards (production-depth Stockfish lines) with the frozen Python path's sentence
// (research/coach-relations/why/export_js.py parity), one or two per reason type. Where
// the material rule in index.js outranks the selector, or a fact there is no reason for a
// mistake, the sentence is index.js's.
describe("the reason sentence matches the frozen research path", () => {
  it.each(CARDS.map((c) => [c.id, c]))("%s", (_, card) => {
    expect(why(card)).toBe(card.text);
  });

  it("names the pawn a mistake drops, not a true fact beside it", () => {
    // 1.e4 c5 2.Nf3 e5 3.Nc3: Nxe5 was free.
    const text = why({ fen: "rnbqkbnr/pp1p1ppp/8/2p1p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 0 3", grade: "mistake",
      played: ["b1c3", "b8c6", "f1c4"], best: ["f3e5", "d8e7", "e5f3", "e7e4", "f1e2"],
      before: { cp: 130, mate: null }, after: { cp: 10, mate: null } });
    expect(text).not.toContain("c-pawn");
  });
});
