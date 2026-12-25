import { describe, expect, it } from "vitest";
import { Chess as Standard } from "chess.js";
import { Chess, isChess960 } from "./chess.js";
import { parsePgn } from "./analyze-pgn.js";
import { boardTransition } from "./board/move-motion.js";
import { describeRetryHint } from "./analyze-retry-plan.js";
import { buildCommentary } from "./coach/commentary.js";
// [fen, legal moves, move, SAN, fen after], written by the server's cozy-chess board.
import positions from "./chess960-fixture.json";

const START = "nrnkbrqb/pppppppp/8/8/8/8/PPPPPPPP/NRNKBRQB w KQkq - 0 1";

describe("Chess960", () => {
  it("agrees with the server's rules, SAN and FEN", () => {
    for (const [fen, legal, uci, san, after] of positions) {
      const chess = new Chess(fen);
      expect(chess.moves({ verbose: true }).map((move) => move.lan).sort().join(" ")).toBe(legal);
      expect(chess.move(san)).toMatchObject({ lan: uci, before: fen, after });
      expect(chess.fen()).toBe(after);
      chess.undo();
      expect(chess.fen()).toBe(fen);
    }
  });

  it("leaves standard positions, and rights without a rook, to standard castling", () => {
    const fen = "r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1";
    expect(isChess960(fen)).toBe(false);
    expect(new Chess(fen).moves()).toEqual(new Standard(fen).moves());
    expect(new Chess(fen).move("O-O").lan).toBe("e1g1");
    expect(isChess960("4k3/8/8/8/8/8/8/4K3 w KQkq - 0 1")).toBe(false);
    expect(new Chess("4k3/8/8/8/8/8/8/4K3 w KQkq - 0 1").moves()).not.toContain("O-O");
  });

  it("reads a Chess960 game, castling included, in X-FEN or rook-file rights", () => {
    for (const fen of [START, START.replace("KQkq", "FBfb")]) {
      const { ok, root } = parsePgn(`[Variant "Chess960"]\n[SetUp "1"]\n[FEN "${fen}"]\n\n1. e3 g5 2. Nd3 Nd6 3. O-O-O O-O-O *`);
      expect(ok).toBe(true);
      const line = [];
      for (let node = root.children[0]; node; node = node.children[0]) line.push(node);
      expect(line.slice(-2).map((node) => node.uci)).toEqual(["d1b1", "d8b8"]);
      expect(line.at(-1).fenAfter).toBe("n1krbrqb/pppppp1p/3n4/6p1/8/3NP3/PPPP1PPP/N1KRBRQB w - - 4 4");
    }
  });

  it("slides both pieces when they castle, and hints at the king's safety", () => {
    const before = "n2kbrqb/pppppp1p/3n4/6p1/8/3NP3/PPPP1PPP/NR1KBRQB w KQk - 2 3";
    const after = new Chess(before).move("O-O-O").after;
    expect(boardTransition(before, after)).toEqual({ movers: [{ from: "d1", to: "c1" }, { from: "b1", to: "d1" }], gone: [], restored: [] });
    expect(boardTransition(after, before).movers).toEqual([{ from: "c1", to: "d1" }, { from: "d1", to: "b1" }]);
    expect(describeRetryHint(before, "d1b1")).toBe("Hint · Get your king to safety");
  });

  it("names the best move when the coach's reason would need to read a Chess960 castling", () => {
    const fenBefore = "n2kbrqb/pppppp1p/3n4/6p1/8/3NP3/PPPP1PPP/NR1KBRQB w KQk - 2 3";
    const { prose } = buildCommentary({ classification: { code: "blunder", label: "Blunder", tone: "bad" }, mover: "white",
      fenBefore, fenAfter: new Chess(fenBefore).move("a3").after, san: "a3", uci: "a2a3", bestSan: "O-O-O",
      playedPvUci: ["a2a3", "a7a6"], bestPvUci: ["d1b1"], evalBeforeCp: 100, evalAfterCp: -300 });
    expect(prose).toContain("O-O-O was the move.");
  });
});
