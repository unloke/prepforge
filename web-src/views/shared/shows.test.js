import { Chess } from "chess.js";
import { describe, expect, it } from "vitest";
import { endingOf, netOf } from "./finale.js";
import { sharesOf } from "./sparring.js";
import { menOf, spotAt } from "./men.js";
import { gainOn, marksFor, pickReply, repliesTo } from "./position-marks.js";
import { shareSquares } from "./scout-futures.js";
import { beaten, jumpsOf, rattledReply, scares, spares, storyOf } from "./scout-nerves.js";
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

describe("the carrot and the horses", () => {
  const story = (chess) => storyOf(chess.history({ verbose: true }));

  it("smells a fork, and not a jump that loses the horse", () => {
    const [best] = jumpsOf(new Chess("r3kb1r/pp1ppppp/2n2n2/3N4/8/8/PPPPPPPP/R1BQKB1R w KQkq - 0 1"));
    expect([best.from, best.to, best.fork]).toEqual(["d5", "c7", 5]);
    expect(jumpsOf(after("Nf3 e5 h3 Nc6"))).toEqual([]);
    expect(jumpsOf(after("Nf3 e5")).map(({ to, taken }) => to + taken)).toEqual(["e5p"]);
  });

  it("is scared by a horse that comes, not by one that goes home or by anyone else", () => {
    const last = (moves) => { const chess = after(moves); return scares(chess, chess.history({ verbose: true }).at(-1)); };
    expect([last("Nf3"), last("e4"), last("Nf3 e5 Ng1")]).toEqual([true, false, false]);
  });

  it("does not dare take a horse at first, dares the second time, and leaves the last one be", () => {
    const chess = after("Nf3 Nc6 Ne5");
    expect(rattledReply(chess).shied).toBe("c6e5");
    expect(rattledReply(chess, { passed: true })).toEqual({ uci: "c6e5", brave: true });
    const last = new Chess("r1bqkbnr/pppppppp/2n5/4N3/8/8/PPPPPPPP/R1BQKB1R b KQkq - 0 1");
    expect(rattledReply(last, { passed: true }).brave).toBeUndefined();
    expect(spares(last, [{ uci: "c6e5", share: 0.9 }, { uci: "e7e6", share: 0.1 }]).map(({ uci }) => uci)).toEqual(["e7e6"]);
  });

  it("never mates the visitor and never leaves its queen to a horse", () => {
    const mate = after("f3 e5 g4"), replies = spares(mate, [{ uci: "d8h4", share: 1 }]);
    expect(replies.map(({ uci }) => uci)).not.toContain("d8h4");
    const queen = after("Nf3 e5 Nc3 Qf6 Nd5");
    queen.move(rattledReply(queen).uci);
    expect(jumpsOf(queen).some(({ taken }) => taken === "q")).toBe(false);
  });

  it("counts its bites, and gives up when there is little left", () => {
    const chess = after("Nf3 e5 Nxe5 Qf6 Nxf7 h6");
    expect([story(chess).bites, story(chess).homeOf("f7"), beaten(chess)]).toEqual([2, "g1", false]);
    chess.move("Nxh8"); chess.move("a6"); chess.move("Ng6"); chess.move("a5"); chess.move("Nxf8");
    expect([story(chess).bites, beaten(chess)]).toEqual([5, true]);
  });
});
