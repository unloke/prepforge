import { describe, expect, it } from "vitest";
import { Chess } from "chess.js";
import { bookRepFromTree } from "./analyze-book-tree.js";
import { gradePrepared, matchPreparation, preparedMove } from "./prep-match.js";

const START = new Chess().fen();
function rep(ucis, color = "white", root = START) {
  const nodes = [{ id: "n0", parent_id: null }, ...ucis.map((uci, i) => ({ id: `n${i + 1}`, parent_id: `n${i}`, uci }))];
  return bookRepFromTree({ id: ucis.join(), name: "Rep", color, root_fen: root, nodes });
}
// "f4:mistake" is 2.f4 with the engine's grade.
function review(text) {
  const chess = new Chess();
  const moves = text.split(" ").map((word, i) => {
    const [san, classification = "best"] = word.split(":");
    const fen_before = chess.fen();
    const move = chess.move(san);
    return { ply: i + 1, side: move.color === "w" ? "white" : "black", san, uci: move.lan, fen_before, fen_after: chess.fen(), classification };
  });
  return { moves, eval_graph: moves.map(({ ply, classification }) => ({ ply, classification, score_cp: 7 })) };
}
const grades = (analysis) => analysis.moves.map((m) => m.classification);
const GAMBIT = rep(["e2e4", "e7e5", "f2f4", "e5f4"]);

describe("prepared moves are book", () => {
  it("whatever the engine thinks of them, and only for the side that prepared them", () => {
    const game = review("e4:excellent e5:good f4:mistake exf4 Nf3:inaccuracy");
    expect(gradePrepared(game, [GAMBIT], "white")).toBe(true);
    expect(grades(game)).toEqual(["book", "good", "book", "best", "inaccuracy"]);
    expect(game.eval_graph.map((p) => p.classification)).toEqual(grades(game));
    expect(game.eval_graph[2].score_cp).toBe(7);
    expect(game.moves[2].engine_grade).toBe("mistake");
    expect(gradePrepared(game, [GAMBIT], "white")).toBe(false);
    // The move leaves the repertoire, or the reader is on the other side: the engine's grade is back.
    expect(gradePrepared(game, [GAMBIT], "black")).toBe(true);
    expect(grades(game)).toEqual(["excellent", "good", "mistake", "best", "inaccuracy"]);
  });

  it("takes each side's own repertoire when nobody knows whose game it is", () => {
    const game = review("e4:good c5:good Nf3:good d6:good");
    gradePrepared(game, [rep(["e2e4", "e7e5"]), rep(["e2e4", "c7c5", "g1f3"], "black")], null);
    expect(grades(game)).toEqual(["book", "book", "good", "good"]);
  });

  it("keeps the grades that say more than book", () => {
    const game = review("e4:best e5 f4:brilliant");
    expect(gradePrepared(game, [GAMBIT], "white")).toBe(false);
    expect(grades(game)).toEqual(["best", "best", "brilliant"]);
  });

  it("follows a transposition and a repertoire that starts later", () => {
    const later = review("e4 e5 Nf3").moves[2].fen_before;
    const game = review("e3 e5 e4:inaccuracy Nc6 f4:mistake");
    gradePrepared(game, [rep(["f2f4"], "white", later)], "white");
    expect(grades(game)).toEqual(["best", "best", "inaccuracy", "best", "mistake"]);
    const other = review("e4 e5 f4:mistake");
    gradePrepared(other, [rep(["f2f4"], "white", later)], "white");
    expect(grades(other)).toEqual(["best", "best", "book"]);
  });
});

describe("the move prepared in a position", () => {
  const fen = (text) => review(text).moves.at(-1).fen_after;
  it("is the owner's, at their turn, by any move order", () => {
    expect(preparedMove(fen("e4 e5"), [GAMBIT], "white")).toEqual({ uci: "f2f4", san: "f4" });
    expect(preparedMove(fen("e3 e5 e4"), [rep(["e2e4", "e7e5"], "black")], "black")).toBeNull();
    expect(preparedMove(fen("e4"), [GAMBIT], "white")).toBeNull();
    expect(preparedMove(fen("e4 c5"), [GAMBIT], "white")).toBeNull();
    expect(preparedMove(fen("e4 e5"), [GAMBIT], "black")).toBeNull();
  });

  it("is the prepared move the game went on with, where there are several", () => {
    const two = [GAMBIT, rep(["e2e4", "e7e5", "g1f3"])];
    const at = new Chess();
    at.move("e4"); at.move("e5");
    expect(preparedMove(at.fen(), two, "white", "g1f3")?.san).toBe("Nf3");
    expect(preparedMove(at.fen(), two, "white", "f1c4")?.san).toBe("f4");
  });
});

describe("where the player left their preparation", () => {
  const at = (text, reps, side) => matchPreparation(review(text).moves, reps, side)?.index ?? null;

  it("is nowhere when their own first move chose another opening", () => {
    expect(at("d4 d5 c4", [GAMBIT], "white")).toBe(null);
    expect(at("e4 c5 Nf3", [rep(["e2e4", "e7e5"], "black")], "black")).toBe(null);
  });

  it("is the first own move off the line after that, and the opponent's from the start", () => {
    expect(at("e4 e5 Nf3", [GAMBIT], "white")).toBe(2);
    expect(at("e4 c5", [GAMBIT], "white")).toBe(1);
    expect(at("d4 d5", [rep(["e2e4", "e7e5"], "black")], "black")).toBe(0);
  });
});
