import { describe, it, expect } from "vitest";
import { Chess } from "chess.js";

import { buildMoveFeatures } from "./features.js";
import { buildCommentary, buildOpponentCommentary, bucket } from "./commentary.js";
import { lineOutcome, netFor, gainPhrase, numberLine } from "./move-facts.js";
import { motifPhrase, participle } from "./motifs.js";
import RATED from "./fixtures/rated-moves.json";

function play(fen, sans) {
  const c = new Chess(fen);
  const out = [];
  for (const san of sans) {
    const mv = c.move(san);
    out.push(mv.from + mv.to + (mv.promotion || ""));
  }
  return out;
}

// A move with a best line and a played line, given as SAN from fenBefore.
function scenario({ fen, san, best, bestLine, playedLine, before = 0, after = 0, mover, prev, ply = 1 }) {
  const c = new Chess(fen);
  const mv = c.move(san);
  const fenAfter = c.fen();
  const bestUcis = play(fen, bestLine || [best]);
  const playedUcis = play(fenAfter, playedLine || []);
  return buildMoveFeatures({
    ply,
    mover: mover || (fen.split(" ")[1] === "w" ? "white" : "black"),
    uci: mv.from + mv.to,
    san: mv.san,
    fenBefore: fen,
    fenAfter,
    prevSan: prev?.san ?? null,
    prevUci: prev?.uci ?? null,
    prevFenBefore: prev?.fenBefore ?? null,
    beforeEval: { lines: [{ uci: bestUcis[0], san: best, cp: before, mate: null, pvUci: bestUcis, pvSan: bestLine || [best] }] },
    afterEval: { cp: after, mate: null, pvUci: playedUcis, pvSan: playedLine || [] },
  });
}

describe("rated positions from coach-review-ratings.json (real Stockfish lines)", () => {
  // Each of these was marked wrong under the old coach; the expected prose is the new read.
  for (const { input, prose } of RATED) {
    it(`${input.san} (ply ${input.ply})`, () => {
      expect(buildCommentary(buildMoveFeatures(input), { selfSide: "white" }).prose).toBe(prose);
    });
  }

  it("never claims a pin, space or open diagonal, and never restates a static material count", () => {
    for (const { prose } of RATED) {
      expect(prose).not.toMatch(/(pins?|pinned|space|diagonal|eyes)|two pawns to the good|extra two pawns/i);
    }
  });

  it("names both pieces a double attack hits", () => {
    const rc6 = RATED.find((r) => r.input.san === "Rc6");
    expect(rc6.prose).toMatch(/27\.\.\.Ne5, when the knight on e5 attacks the bishop on f3 and the rook on c6 at once/);
  });

  it("calls an even exchange a trade, and the opposite-coloured bishops it leaves", () => {
    const rxd4 = RATED.find((r) => r.input.san === "Rxd4");
    expect(rxd4.prose).toMatch(/trades rooks, leaving opposite-coloured bishops/);
    expect(rxd4.prose).not.toMatch(/takes back|takes it back/);
  });
});

describe("move-facts material reading", () => {
  it("counts material at a quiet point of the engine line, not mid-exchange", () => {
    // 1.e4 d5 2.exd5 Qxd5: an even pawn trade, even though the line ends on a capture.
    const start = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1";
    const out = lineOutcome(start, play(start, ["d5", "exd5", "Qxd5", "Nc3"]));
    expect(out.quiet).toBe(true);
    expect(netFor(out, "w")).toEqual({ p: 0, n: 0, b: 0, r: 0, q: 0 });
  });

  it("reports an unfinished exchange as not quiet", () => {
    const start = "rnbqkbnr/ppp1pppp/8/3p4/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2";
    const out = lineOutcome(start, play(start, ["exd5"]));
    expect(out.quiet).toBe(false);
  });

  it("phrases imbalances the way players say them", () => {
    expect(gainPhrase({ r: 1, b: -1 })).toBe("the exchange");
    expect(gainPhrase({ b: 1, p: -1 })).toBe("a bishop for a pawn");
    expect(gainPhrase({ n: 1, b: 1, p: -2 })).toBe("two pieces for two pawns");
    expect(gainPhrase({ p: 2 })).toBe("two pawns");
  });

  it("numbers a line from the side to move", () => {
    expect(numberLine("8/8/8/8/8/8/8/K6k b - - 0 16", ["e5", "Qc2", "exd4"])).toBe("16...e5 17.Qc2 exd4");
  });
});

describe("buildCommentary", () => {
  it("recognizes a recapture even when the player was already ahead in material", () => {
    const prevFen = "6k1/8/8/3p4/4P3/5B2/8/1R4K1 b - - 0 1";
    const c = new Chess(prevFen);
    c.move("dxe4");
    const f = scenario({ fen: c.fen(), san: "Bxe4", best: "Bxe4", playedLine: ["Kf7"],
      prev: { san: "dxe4", uci: "d5e4", fenBefore: prevFen } });
    expect(buildCommentary(f).prose).toMatch(/takes back the pawn/);
  });
  it("leads a winning move's read with the tactic that wins the material", () => {
    const f = scenario({
      fen: "r3k3/8/8/1N6/8/8/8/4K3 w - - 0 1",
      san: "Nc7+",
      best: "Nc7+",
      bestLine: ["Nc7+", "Kd7", "Nxa8", "Kc8"],
      before: 500,
      after: 500,
      playedLine: ["Kd7", "Nxa8", "Kc8"],
    });
    expect(buildCommentary(f).prose).toBe("Good move. Nc7+ forks the king and the rook on a8, winning a rook.");
  });

  it("names pins and skewers set up by the moved piece", () => {
    expect(motifPhrase("3k4/8/5n2/8/7B/8/8/4K3 w - - 0 1", "h4g5", "Bg5")).toBe("pins the knight to the king");
    expect(motifPhrase("4r1k1/8/8/4q3/8/8/4R3/3K4 w - - 0 1", "e2e1", "Re1")).toBe("skewers the queen and the rook behind it");
    expect(motifPhrase("3k4/8/8/8/8/8/8/1N2K3 w - - 0 1", "b1c3", "Nc3")).toBe("");
    expect(["forks a", "pins a", "skewers a"].map(participle)).toEqual(["forking a", "pinning a", "skewering a"]);
  });

  it("tells a take-back from the capture that starts a new trade", () => {
    // 1.e4 e5 2.Nf3 Nc6 3.Bb5 Nf6 4.Bxc6 dxc6: dxc6 takes back the bishop.
    const fen = "r1bqkb1r/pppp1ppp/2B2n2/4p3/4P3/5N2/PPPP1PPP/RNBQK2R b KQkq - 0 4";
    const prevFenBefore = "r1bqkb1r/pppp1ppp/2n2n2/1B2p3/4P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4";
    const takeBack = scenario({
      fen,
      san: "dxc6",
      best: "dxc6",
      before: 0,
      after: 0,
      playedLine: ["O-O"],
      prev: { san: "Bxc6", uci: "b5c6", fenBefore: prevFenBefore },
    });
    expect(buildCommentary(takeBack).prose).toMatch(/dxc6 takes back the bishop\.$/);

    // Queens facing on the open d-file: ...Qxd1+ starts the trade and Kxd1 takes back, while a
    // queen capture that opens the exchange is a trade, not a take-back.
    const qFen = "rnb1kbnr/ppp2ppp/8/4p3/4P3/8/PPP2PPP/R2qKBNR w KQkq - 0 4";
    const qPrev = "rnbqkbnr/ppp2ppp/8/4p3/4P3/8/PPP2PPP/R2QKBNR b KQkq - 0 3";
    const kxd1 = scenario({
      fen: qFen,
      san: "Kxd1",
      best: "Kxd1",
      playedLine: ["Nc6"],
      prev: { san: "Qxd1+", uci: "d8d1", fenBefore: qPrev },
    });
    expect(buildCommentary(kxd1).prose).toMatch(/Kxd1 takes back the queen/);
    const qxd8 = scenario({
      fen: qPrev.replace(" b ", " w "),
      san: "Qxd8+",
      best: "Qxd8+",
      bestLine: ["Qxd8+", "Kxd8"],
      playedLine: ["Kxd8", "Nf3"],
      mover: "white",
    });
    expect(buildCommentary(qxd8).prose).toMatch(/Qxd8\+ trades queens/);
  });

  it("states checkmate and forced moves plainly", () => {
    const mate = scenario({
      fen: "6k1/5ppp/8/8/8/8/8/R5K1 w - - 0 1",
      san: "Ra8#",
      best: "Ra8#",
      before: 0,
    });
    mate.afterEval = { mate: 1 };
    expect(buildCommentary(mate, { selfSide: "white" }).prose).toBe("Checkmate. Well played.");
    expect(buildCommentary(mate).prose).toBe("Checkmate.");
  });

  it("keeps every read short and clean", () => {
    for (const { prose } of RATED) {
      expect(prose.length).toBeLessThanOrEqual(240);
      expect(prose).not.toMatch(/\{|\}|undefined|null|NaN| {2}|(^|[^.])\.\.(?!\.)|—/);
      expect(prose.split(/(?<=[.!])\s/).length).toBeLessThanOrEqual(4);
    }
  });
});

describe("the opponent's move, read for the user", () => {
  const afterNf3 = "rnbqkbnr/pppp1ppp/8/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq - 1 2";

  it("gives a slip the reason the user's own error would get, the punishing reply included", () => {
    const f = scenario({ fen: afterNf3, san: "Qh4", best: "Nc6", before: 30, after: 900, playedLine: ["Nxh4"] });
    const read = buildOpponentCommentary(f, { selfSide: "white" });
    expect(read.prose).toBe(`${buildCommentary(f, { selfSide: "black" }).prose} You're winning.`);
    expect(read.prose).toBe("Blunder. Qh4 loses the queen after 3.Nxh4. Nc6 was the move. You're winning.");
    expect(read.tone).toBe("good");
  });

  it("is what buildCommentary returns for a move flagged as the opponent's", () => {
    const f = scenario({ fen: afterNf3, san: "Qh4", best: "Nc6", before: 30, after: 900, playedLine: ["Nxh4"] });
    f.opponentRead = true;
    expect(buildCommentary(f, { selfSide: "white" })).toEqual(buildOpponentCommentary(f, { selfSide: "white" }));
  });

  it("says what a sound move asks of you, and your best reply", () => {
    const f = scenario({ fen: afterNf3, san: "Nf6", best: "Nf6", before: 30, after: 30, playedLine: ["Nxe5"] });
    const read = buildOpponentCommentary(f, { selfSide: "white" });
    expect(read.prose).toMatch(/^[A-Z][^:.]*\. 2\.\.\.Nf6 develops the knight and attacks your pawn on e4\. Answer with 3\.Nxe5 and it's level\.$/);
    expect(read.prose).not.toMatch(/engine|White|Black|Best reply/);
    expect(read.tone).toBe("warn");
  });

  it("answers a sound move with what you have prepared, and a slip with what punishes it", () => {
    const sound = scenario({ fen: afterNf3, san: "Nf6", best: "Nf6", before: 30, after: 30, playedLine: ["Nxe5"] });
    expect(buildOpponentCommentary(sound, { selfSide: "white", prepared: { uci: "d2d4", san: "d4" } }).prose).toMatch(/Your prep answers 3\.d4\.$/);
    const slip = scenario({ fen: afterNf3, san: "a6", best: "Nc6", before: 30, after: 160, playedLine: ["Nxe5"] });
    expect(buildOpponentCommentary(slip, { selfSide: "white", prepared: { uci: "d2d4", san: "d4" } }).prose).not.toContain("prep");
  });

  it("talks about their good move as a coach would: you and they, never the engine or a colour", () => {
    const f = scenario({ fen: "8/3R4/5pk1/3p3p/4r2P/6K1/8/8 b - - 1 48", san: "Rg4+", best: "Rg4+",
      before: -560, after: -571, playedLine: ["Kh3", "Rd4"], ply: 96 });
    const { prose } = buildOpponentCommentary(f, { selfSide: "white" });
    expect(prose).toMatch(/48\.\.\.Rg4\+ takes the open g-file with check\. 49\.Kh3 is your most stubborn defence, but you're losing\.$/);
    expect(prose).not.toMatch(/engine|White|Black|Best reply/);
  });

  it("reads their best move in a lost position as a stubborn try, not a grade", () => {
    const f = scenario({ fen: afterNf3, san: "Nc6", best: "Nc6", before: 900, after: 900, playedLine: ["Nxe5"] });
    const read = buildOpponentCommentary(f, { selfSide: "white" });
    expect(read.prose).toBe("2...Nc6 is their most stubborn try, but you're still winning. Keep going with 3.Nxe5.");
    expect(read.tone).toBe("good");
    expect(read.quality).toBe(f.classification.code);
  });

  it("points out a positional slip with their better move and where your reply leaves you", () => {
    const f = scenario({ fen: afterNf3, san: "a6", best: "Nc6", before: 30, after: 160, playedLine: ["Nxe5"] });
    const read = buildOpponentCommentary(f, { selfSide: "white" });
    expect(read.prose.startsWith(buildCommentary(f, { selfSide: "black" }).prose)).toBe(true);
    expect(read.prose).toMatch(/loses a pawn after 3\.Nxe5\. .* You're (slightly|clearly) better\.$/);
  });

  it("calls out a move that walks into mate", () => {
    const fen = "3r2k1/5ppp/8/8/8/8/5PPP/R5K1 b - - 0 1";
    const c = new Chess(fen);
    const mv = c.move("Rd2");
    const f = buildMoveFeatures({
      ply: 2,
      mover: "black",
      uci: mv.from + mv.to,
      san: mv.san,
      fenBefore: fen,
      fenAfter: c.fen(),
      beforeEval: { lines: [{ uci: "g8f8", san: "Kf8", cp: 0, mate: null, pvUci: ["g8f8"], pvSan: ["Kf8"] }] },
      afterEval: { cp: null, mate: 2, pvUci: play(c.fen(), ["Ra8+", "Rd8", "Rxd8#"]), pvSan: ["Ra8+", "Rd8", "Rxd8#"] },
    });
    expect(buildOpponentCommentary(f, { selfSide: "white" }).prose).toBe("1...Rd2 walks into mate in 2. It starts with 2.Ra8+.");
  });

  it("stays short and clean, and needs a known side", () => {
    const f = scenario({ fen: afterNf3, san: "Qh4", best: "Nc6", before: 30, after: 900, playedLine: ["Nxh4"] });
    expect(buildOpponentCommentary(f, {}).prose).toBe("");
    for (const { input } of RATED) {
      const self = input.mover === "white" ? "black" : "white";
      const { prose } = buildOpponentCommentary(buildMoveFeatures(input), { selfSide: self });
      expect(prose.length).toBeLessThanOrEqual(240);
      expect(prose).not.toMatch(/\{|\}|undefined|null|NaN| {2}|(^|[^.])\.\.(?!\.)|—/);
      // the reason (with its one-word grade), then the reply that punishes it
      expect(prose.split(/(?<=[.!])\s/).length).toBeLessThanOrEqual(4);
    }
  });

  it("does not call a reply on the capture square a hanging piece", () => {
    const f = scenario({ fen: "4k3/8/8/8/4b3/3P4/8/3QK3 b - - 0 1", san: "Bxd3",
      best: "Bf5", before: 0, after: 300, playedLine: ["Qxd3", "Kf7"] });
    const { prose } = buildOpponentCommentary(f, { selfSide: "white" });
    expect(prose).not.toContain("hanging");
    expect(prose).toContain("Qxd3");
  });

  it("reads a mating reply from either user's side with White-POV mate signs", () => {
    for (const [fen, mover, selfSide, mate, reply] of [
      ["3r2k1/5ppp/8/8/8/8/5PPP/R5K1 b - - 0 1", "black", "white", 2, ["Ra8+", "Rd8", "Rxd8#"]],
      ["r5k1/5ppp/8/8/8/8/5PPP/3R2K1 w - - 0 1", "white", "black", -2, ["Ra1+", "Rd1", "Rxd1#"]],
    ]) {
      const c = new Chess(fen);
      const mv = c.move("Rd2");
      const best = mover === "white" ? "Kf1" : "Kf8";
      const f = buildMoveFeatures({ mover, san: mv.san, uci: mv.from + mv.to, fenBefore: fen, fenAfter: c.fen(),
        beforeEval: { lines: [{ uci: play(fen, [best])[0], san: best, cp: 0, pvUci: play(fen, [best]) }] },
        afterEval: { mate, pvUci: play(c.fen(), reply), pvSan: reply } });
      expect(f.inMateNet).toBe(true);
      const { prose } = buildOpponentCommentary(f, { selfSide });
      expect(prose).toContain("walks into mate in 2");
      expect(prose).toContain(reply[0]);
    }
  });

  it("names the tactic your reply uses to punish a slip, not just the material", () => {
    const f = scenario({ fen: "r3k3/7p/8/3N4/8/8/8/4K3 b - - 0 1", san: "h6", best: "Kd7",
      before: 0, after: 500, playedLine: ["Nc7+", "Kd7", "Nxa8", "Kc6"] });
    const read = buildOpponentCommentary(f, { selfSide: "white" });
    expect(read.prose).toContain("Punish it with 2.Nc7+, forking the king and the rook on a8, and you're winning.");
    expect(read.tone).toBe("good");
  });

  it("calls out a win they missed", () => {
    const f = scenario({ fen: "4k3/7p/8/8/1n6/8/8/R3K3 b - - 0 1", san: "h6", best: "Nc2+",
      bestLine: ["Nc2+", "Kd2", "Nxa1", "Kc1"], before: -500, after: 0, playedLine: ["Kd2"] });
    const { prose } = buildOpponentCommentary(f, { selfSide: "white" });
    expect(prose).toMatch(/^Blunder\. h6 misses Nc2\+/);
  });

  it("reads a sound capture by the opponent as the material it wins", () => {
    const f = scenario({ fen: "4k3/1n6/8/8/8/8/8/1R2K3 w - - 0 1", san: "Rxb7", best: "Rxb7",
      before: 500, after: 500, playedLine: ["Kd8"] });
    const read = buildOpponentCommentary(f, { selfSide: "black" });
    expect(read.prose).toMatch(/^[A-Z][^:.]*\. 1\.Rxb7 wins a knight\./);
    expect(read.tone).toBe("warn");
  });

  it("keeps the opponent's own piece as 'the' and the user's targets as 'your'", () => {
    const f = scenario({ fen: afterNf3, san: "Nf6", best: "Nf6", before: 30, after: 30, playedLine: ["Nxe5"] });
    const { prose } = buildOpponentCommentary(f, { selfSide: "white" });
    expect(prose).toContain("develops the knight");
    expect(prose).toContain("your pawn on e4");
  });

  it("reads their missed mate as a reprieve for the user", () => {
    const c = new Chess();
    ["f3", "e5", "g4"].forEach((san) => c.move(san));
    const fen = c.fen();
    const mv = c.move("Nc6");
    const f = buildMoveFeatures({ mover: "black", san: mv.san, uci: mv.from + mv.to, fenBefore: fen, fenAfter: c.fen(),
      beforeEval: { lines: [{ uci: "d8h4", san: "Qh4#", mate: -1, pvUci: ["d8h4"] }] },
      afterEval: { cp: 0, pvUci: play(c.fen(), ["Nh3"]), pvSan: ["Nh3"] } });
    expect(f.missedMate).toBe(true);
    expect(buildOpponentCommentary(f, { selfSide: "white" }).prose).toContain("They had mate with Qh4# and missed it.");
  });
});

describe("a piece taken only for a moment", () => {
  it("is taken, not won, when the line gives it back", () => {
    const f = scenario({
      fen: "r1bqk2r/pppp1ppp/2n5/8/1bBPn3/2N2N2/PP3PPP/R1BQ1RK1 b kq - 1 8", san: "Bxc3", best: "Bxc3", before: 30, after: 39, ply: 16,
      playedLine: ["d5", "Bf6", "Re1", "Ne7", "Rxe4", "d6", "h4", "h6"],
    });
    const { prose } = buildOpponentCommentary(f, { selfSide: "white" });
    expect(prose).toContain("8...Bxc3 takes your knight on c3");
    expect(prose).not.toContain("wins");
  });
});

describe("bucket", () => {
  it("maps win% to the standing scale", () => {
    expect([90, 70, 60, 50, 40, 30, 5].map(bucket)).toEqual([3, 2, 1, 0, -1, -2, -3]);
  });

  it("puts +1.8 at clearly better and +3.3 at winning", () => {
    const win = (pawns) => 100 / (1 + Math.exp(-0.368208 * pawns));
    expect([0.5, 1.1, 1.8, 3.3].map((p) => bucket(win(p)))).toEqual([0, 1, 2, 3]);
  });
});

// Stockfish depth-22 reads (side-to-move POV) taken in the coach-v5 SFT experiment (2026-10-11).
function fromRead(fen, uci, before, after) {
  const pov = (f, r) => (f.split(" ")[1] === "b" ? -r : r);
  const c = new Chess(fen);
  const mv = c.move({ from: uci.slice(0, 2), to: uci.slice(2, 4) });
  const fenAfter = c.fen();
  const sans = (f, pv) => {
    const b = new Chess(f);
    return pv.map((u) => b.move({ from: u.slice(0, 2), to: u.slice(2, 4) }).san);
  };
  return buildMoveFeatures({
    mover: mv.color === "w" ? "white" : "black",
    uci,
    san: mv.san,
    fenBefore: fen,
    fenAfter,
    beforeEval: { lines: [{ uci: before.pv[0], san: sans(fen, before.pv)[0], cp: before.cp === null ? null : pov(fen, before.cp), mate: before.mate === null ? null : pov(fen, before.mate), pvUci: before.pv, pvSan: sans(fen, before.pv) }] },
    afterEval: { cp: after.cp === null ? null : pov(fenAfter, after.cp), mate: after.mate === null ? null : pov(fenAfter, after.mate), pvUci: after.pv, pvSan: sans(fenAfter, after.pv) },
  });
}
const read = (...a) => buildCommentary(fromRead(...a), { selfSide: "white" }).prose;

it("does not call a pawn won that the line gives straight back", () => {
  // 1.d4 d5 2.Nf3 c5 3.dxc5 e6 4.e4 Bxc5
  const fen = "rnbqkbnr/pp2pppp/8/2pp4/3P4/5N2/PPP1PPPP/RNBQKB1R w KQkq - 0 3";
  const best = { cp: 60, mate: null, pv: ["d4c5", "e7e6", "e2e4", "f8c5", "e4d5", "e6d5", "f1b5", "b8c6"] };
  expect(read(fen, "d4c5", best, { cp: -60, mate: null, pv: best.pv.slice(1) })).not.toMatch(/wins/);
  const kept = ["e7e6", "b2b4", "a7a5", "c2c3", "g8f6", "e2e3"];
  expect(read(fen, "d4c5", { ...best, pv: ["d4c5", ...kept] }, { cp: -60, mate: null, pv: kept })).toMatch(/dxc5 wins a pawn/);
});

describe("mate lines", () => {
  it("writes out the whole missed mate", () => {
    const prose = read("r1bq1rk1/pppp2p1/2n4p/2bNppN1/2B5/8/PPPP1PPP/R1BQK2R w KQ - 0 9", "d5c7",
      { cp: null, mate: 2, pv: ["d5e7", "g8h8", "e7g6"] }, { cp: -425, mate: null, pv: ["g8h8", "d1h5", "d7d5", "c4d5"] });
    expect(prose).toBe("Missed win. Ne7+ was mate in 2: 9.Ne7+ Kh8 10.Ng6#.");
  });

  it("says a mate in one was missed instead of praising the move played", () => {
    const prose = read("r6k/1p4pp/2pb4/p7/2RP2b1/1P4P1/P4rBK/5q2 b - - 0 1", "f2f5",
      { cp: null, mate: 1, pv: ["f1g2"] }, { cp: -900, mate: null, pv: ["g2f1", "f5f1"] });
    expect(prose).toBe("Missed win. Qxg2# was mate.");
  });

  it("writes out the whole mate an error allows, ahead of a higher-scored reason", () => {
    const prose = read("r3k2r/1pp5/p2p2p1/3Np2p/4PPbq/P6n/1PPBBP1K/R2QR3 w kq - 1 21", "d2e3",
      { cp: -678, mate: null, pv: ["h2g2", "h4f2", "g2h1", "f2h4"] }, { cp: null, mate: 4, pv: ["h3f2", "h2g2", "h4h3", "g2f2", "h3h2", "f2f1", "g4h3"] });
    expect(prose).toBe("Be3 allows mate in four: 21...Nxf2+ 22.Kg2 Qh3+ 23.Kxf2 Qh2+ 24.Kf1 Bh3#. Kg2 was the move.");
  });

  it("does not praise a move when every move is mated", () => {
    const prose = read("r1b1k2r/pp1p1p1p/4p3/6K1/3PPn2/1P3P2/P5P1/RNq5 w kq - 1 21", "g5h6",
      { cp: null, mate: -5, pv: ["g5h6", "h8g8", "b1d2", "c1a1"] }, { cp: null, mate: 6, pv: ["f4d5", "b1d2", "c1d2", "h6g7"] });
    expect(prose).toBe("Nothing helps here: mate in 6 is coming whatever you play.");
  });

});

it("says first that the move ended the game in a draw", () => {
  // Qb6 stalemates; Qb7 was mate.
  const fen = "k7/8/2K5/8/8/8/8/1Q6 w - - 0 1";
  const slip = { ...scenario({ fen, san: "Qb6", best: "Qb7#", before: 900, after: 0 }), draw: "stalemate" };
  expect(slip.classification.code).toBe("blunder");
  expect(buildCommentary(slip).prose).toMatch(/^Stalemate, so the game is a draw\. ./);
  const fine = { ...slip, classification: { ...slip.classification, code: "best" } };
  expect(buildCommentary(fine).prose).toBe("Stalemate, so the game is a draw.");
});
