import { Chess } from "chess.js";
import { describe, expect, it } from "vitest";
import { endingOf, netOf } from "./finale.js";
import { sharesOf } from "./sparring.js";
import { menOf, spotAt } from "./men.js";
import { gainOn, marksFor, pickReply, repliesTo } from "./position-marks.js";
import { shareSquares } from "./scout-futures.js";
import { choose } from "./scout-mind.js";
import { mannerOf, pickPressure, pressuresOf } from "./scout-pressure.js";
import { planWork } from "./teams-plan.js";

const after = (moves) => { const chess = new Chess(); for (const san of moves.split(" ")) chess.move(san); return chess; };
const said = (marks) => marks.map(({ kind, ink, from, to }) => `${kind[0]}:${ink}:${from || ""}${to}`);

describe("what a teammate marks", () => {
  it("draws a playable move in green first, and never more than three arrows and two circles", () => {
    for (const line of ["e4 e5", "e4 c5 Nf3 d6", "d4 Nf6 c4 e6 Nc3 Bb4", "e4 e5 Nf3 Nc6 Bc4 Bc5 O-O Nf6"]) {
      const chess = after(line), marks = marksFor(chess.fen());
      const move = marks.find((mark) => mark.kind === "arrow" && mark.ink === "g");
      expect(chess.moves({ verbose: true }).some(({ from, to }) => from === move.from && to === move.to)).toBe(true);
      expect(marks.filter(({ kind }) => kind === "arrow").length).toBeLessThanOrEqual(3);
      expect(marks.filter(({ kind }) => kind === "circle").length).toBeLessThanOrEqual(2);
    }
  });

  it("shows a check, a piece about to be lost and a pin", () => {
    expect(said(marksFor(after("e4 e5 f4 Qh4+").fen()))).toContain("a:r:h4e1");
    expect(said(marksFor("4k3/8/8/3p4/4N3/8/8/4K3 w - - 0 1"))).toContain("a:r:d5e4");
    expect(said(marksFor(after("e4 e5 Nf3 d6 Bb5+ Nc6").fen()))).toContain("a:b:b5e8");
  });

  it("counts an exchange to its end", () => {
    // A defended pawn costs the queen that takes it; an undefended one is won.
    expect(gainOn(new Chess("4k3/2p5/3p4/8/8/8/3Q4/4K3 w - - 0 1"), "d6", "w")).toBe(0);
    expect(gainOn(new Chess("4k3/8/3p4/8/8/8/3Q4/4K3 w - - 0 1"), "d6", "w")).toBe(1);
  });

  it("has nothing to draw once the game is over", () => {
    expect(marksFor(after("f3 e5 g4 Qh4#").fen()).some(({ ink, kind }) => kind === "arrow" && ink === "g")).toBe(false);
  });
});

describe("what the other side may play", () => {
  it("answers 1.e4 from the named openings, likeliest first, as shares of one", () => {
    const chess = after("e4"), replies = repliesTo(chess.fen());
    expect(replies.map(({ uci }) => uci)).toEqual(expect.arrayContaining(["e7e5", "c7c5"]));
    expect(replies.reduce((sum, { share }) => sum + share, 0)).toBeCloseTo(1);
    expect([...replies].sort((a, b) => b.share - a.share)).toEqual(replies);
    expect(pickReply(replies, 0)).toBe(replies[0]);
    expect(pickReply(replies, 0.9999)).toBe(replies.at(-1));
  });

  it("still answers where the names run out, and stays silent at mate", () => {
    const chess = after("a4 h5 h4 a5"), legal = chess.moves({ verbose: true }).map(({ lan }) => lan);
    const replies = repliesTo(chess.fen());
    expect(replies.length).toBeGreaterThan(0);
    expect(replies.every(({ uci }) => legal.includes(uci))).toBe(true);
    expect(repliesTo(after("f3 e5 g4 Qh4#").fen())).toEqual([]);
  });
});

describe("replies on the board", () => {
  it("gives every reply to one square its own part of it", () => {
    for (const ucis of [["e6d5"], ["c6d5", "e6d5"], ["c6d5", "e6d5", "f6d5"], ["c6d5", "e6d5", "f6d5", "d8d5"]]) {
      const parts = shareSquares([...ucis.map((uci) => ({ uci })), { uci: "a7a6" }]).slice(0, -1);
      const overlap = (a, b) => Math.abs(a.x - b.x) < (a.w + b.w) / 2 - 1e-9 && Math.abs(a.y - b.y) < (a.h + b.h) / 2 - 1e-9;
      expect(parts.some((a, i) => parts.slice(i + 1).some((b) => overlap(a, b)))).toBe(false);
      expect(parts.reduce((sum, { w, h }) => sum + w * h, 0)).toBeCloseTo(1);
      for (const { x, y, w, h } of parts) expect([x - w / 2 >= 3 - 1e-9, x + w / 2 <= 4 + 1e-9, y - h / 2 >= 3 - 1e-9, y + h / 2 <= 4 + 1e-9]).toEqual([true, true, true, true]);
    }
  });
});

describe("how the five share the work", () => {
  const live = (ink, from, to) => planWork([], [{ kind: from ? "arrow" : "circle", ink, from, to }]).draw[0];

  it("carries a near mark over, throws a far one away and draws the rest", () => {
    const near = live("g", "g1", "f3"), far = live("y", null, "a8");
    const { carry, spare, draw } = planWork([near, far], [
      { kind: "arrow", ink: "g", from: "f1", to: "c4" }, { kind: "circle", ink: "y", to: "h1" },
    ]);
    expect(carry.map(({ mark }) => mark)).toEqual([near]);
    expect(spare).toEqual([far]);
    expect(draw).toHaveLength(1);
  });

  it("leaves a mark that is already right alone", () => {
    const mark = live("g", "g1", "f3");
    expect(planWork([mark], [{ kind: "arrow", ink: "g", from: "g1", to: "f3" }])).toEqual({ carry: [], spare: [], draw: [] });
  });

  it("never turns an arrow into a circle", () => {
    const { carry, spare, draw } = planWork([live("g", "e2", "e4")], [{ kind: "circle", ink: "g", to: "e4" }]);
    expect([carry.length, spare.length, draw.length]).toEqual([0, 1, 1]);
  });
});

describe("a game on its reel", () => {
  it("follows each man through castling, captures and to the mated king", () => {
    const castled = menOf("e4 e5 Bc4 Nc6 Nf3 Bc5 O-O Nf6"), rook = castled.men.find(({ start }) => start === "h1");
    expect(castled.fens).toHaveLength(9);
    expect(rook.stops).toEqual([{ ply: 6, square: "f1" }]);
    expect(castled.king).toBe(null);
    const scholar = menOf("e4 e5 Bc4 Nc6 Qh5 Nf6 Qxf7#");
    expect(scholar.king.start).toBe("e8");
    expect(scholar.men.filter(({ fell }) => fell !== null).map(({ start, fell }) => [start, fell])).toEqual([["f7", 6]]);
    expect(menOf("e4 a6 e5 d5 exd6").men.find(({ start }) => start === "d7").fell).toBe(4);
  });

  it("puts every man where the position says, at every move, however the time got there", () => {
    const { men, fens } = menOf("e4 e5 Nf3 d6 d4 Bg4 dxe5 Bxf3 Qxf3 dxe5 Bc4 Nf6 Qb3 Qe7 Nc3 c6 Bg5 b5 Nxb5 cxb5 Bxb5+ Nbd7 O-O-O");
    fens.forEach((fen, ply) => {
      const standing = new Chess(fen).board().flat().filter(Boolean).map(({ square }) => square).sort();
      const spots = men.filter(({ fell }) => fell === null || fell >= ply).map((man) => spotAt(man, ply)).map(({ x, y }) => "abcdefgh"[x - 0.5] + (8.5 - y)).sort();
      expect(spots).toEqual(standing);
    });
  });
});

describe("how a game ends", () => {
  it("names the ending from the visitor's side", () => {
    expect(endingOf(after("e4 e5 Bc4 Nc6 Qh5 Nf6 Qxf7#"))).toBe("Checkmate in 4");
    expect(endingOf(after("f3 e5 g4 Qh4#"))).toBe("Mated in 2");
    expect(endingOf(after("Nf3 Nf6 Ng1 Ng8 Nf3 Nf6 Ng1 Ng8"))).toBe("Draw by repetition");
    expect(endingOf(new Chess("k7/8/1Q6/8/8/8/8/K7 b - - 0 1"))).toBe("Stalemate");
    expect(endingOf(after("e4 e5"))).toBe("");
  });

  it("finds who gives check and every square the king cannot take", () => {
    const { king, checks, shut } = netOf(after("e4 e5 Bc4 Nc6 Qh5 Nf6 Qxf7#"));
    expect([king, checks, shut]).toEqual(["e8", ["f7"], ["f7", "e7"]]);
  });
});

describe("a sparring move", () => {
  const moves = (...scores) => scores.map((score, i) => ({ uci: `m${i}`, score }));

  it("is likelier the less it gives up, never a blunder, and always a mate", () => {
    const shares = sharesOf(moves(0.5, 0.1, -1, -4));
    expect(shares.map(({ uci }) => uci)).toEqual(["m0", "m1", "m2"]);
    expect(shares.reduce((sum, { share }) => sum + share, 0)).toBeCloseTo(1);
    expect(shares[0].share).toBeGreaterThan(shares[1].share);
    expect(sharesOf(moves(99, 98, 5))).toEqual([{ uci: "m0", share: 1 }]);
  });
});

describe("the pressure that a move puts on the other side", () => {
  const felt = (moves, uci) => pressuresOf(after(moves), uci);

  it("finds each kind where it is, and only then", () => {
    expect(felt("e4 e5", "g1f3")[0]).toMatchObject({ kind: "hit", by: "f3", on: ["e5"] });
    expect(felt("d4 d5 c4 e6 Nc3 Nf6", "c1g5")[0]).toMatchObject({ kind: "pin", by: "g5", on: ["f6"], ties: ["d8"] });
    expect(felt("e4 e5 Nf3 Nc6", "f1c4")[0]).toMatchObject({ kind: "king", by: "c4", on: ["e8"], square: "f7" });
    expect(felt("d4 d5", "c2c4")[0]).toMatchObject({ kind: "clash", by: "c4", on: ["d5"] });
    expect(felt("e4 e5 Nf3 Nc6 Bc4 Nf6 Ng5 h6", "g5f7").map(({ kind }) => kind)).toContain("fork");
    expect(felt("e4 e5 Nf3 Nf6", "b1c3").find(({ kind }) => kind === "spoil")).toMatchObject({ on: ["f6"], square: "e4" });
    expect(felt("e4 e6 d4 d5", "e4e5").find(({ kind }) => kind === "block")).toMatchObject({ on: ["e6"], square: "e5" });
    // The bishop is about to be shut in.
    expect(felt("e4 e5 Nf3 Nc6 Bb5 a6 Ba4 b5 Bb3 Bc5 a4 Bb6 axb5 axb5", "c2c3").every(({ kind }) => kind !== "shut")).toBe(true);
    expect(pressuresOf(new Chess(), "e2e4")).toEqual([]);
    expect(felt("e4 e5 Nf3 Nc6 Bc4 Bc5", "e1g1")).toEqual([]);
  });

  it("does not show one kind over and over where there is another", () => {
    const found = [{ kind: "hit", weight: 0.3 }, { kind: "shut", weight: 0.2 }];
    expect(pickPressure(found, []).kind).toBe("hit");
    expect(pickPressure(found, ["hit"]).kind).toBe("shut");
  });
});

describe("how an answer goes", () => {
  const goes = (moves, uci, reply) => { const chess = after(moves), [pressure] = pressuresOf(chess, uci); chess.move(uci); return mannerOf(chess, reply, pressure); };

  it("says whom it concerns, and whether the pressure is off", () => {
    expect(goes("e4 e5", "g1f3", "b8c6")).toEqual({ manner: "guard", other: "e5", solved: true });
    expect(goes("e4 e5", "g1f3", "g8f6")).toEqual({ manner: "aim", other: "e4", solved: false });
    expect(goes("d4 d5 c4 e6 Nc3 Nf6", "c1g5", "f8e7")).toMatchObject({ solved: true });
    expect(mannerOf(after("d4"), "d7d5", null)).toEqual({ manner: "meet", other: "d4", solved: false });
    expect(mannerOf(after("e4 e5 Nf3 Nc6 Bc4 Bc5 O-O Nf6 d3"), "e8g8", null).manner).toBe("castle");
  });
});

describe("the answer Scout's opponent has ready", () => {
  const lines = (...moves) => moves.map(([uci, score]) => ({ uci, score }));

  it("plays what looks right among the good moves", () => {
    expect(choose(after("e4 e5 Nf3"), lines(["b8c6", -0.2], ["g8f6", -0.3], ["a7a6", -0.4]))).toMatchObject({ uci: "b8c6", wrong: false });
  });

  it("goes wrong only under pressure, and with a move that looks natural", () => {
    // Developing overlooks that e5 is attacked.
    const answer = (pressure) => choose(after("e4 e5 a3 Nf6 Nf3"), lines(["b8c6", 0], ["f8c5", -1.3]), 0, pressure);
    expect(answer(0)).toMatchObject({ uci: "b8c6", wrong: false });
    expect(answer(0.4)).toMatchObject({ uci: "f8c5", wrong: true, instead: "b8c6" });
  });
});
