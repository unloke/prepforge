import { describe, it, expect } from "vitest";
import { Chess } from "chess.js";
import {
  cpToWinProb,
  sfEvalToStmWinProb,
  keptReplyIndices,
  buildScoutPrepTree,
} from "./scout-prep-tree.js";
import { scorePassiveExcess } from "./scout-personalize.js";
import { normalizeLogProbs } from "./engine/opponent-hpos.js";
import { encodeBoardInt8, packHistory8, posKey, pawnFileKey } from "./engine/opponent-model-encoding.js";

describe("scout-prep-tree", () => {
  it("converts centipawns and mates cleanly to side-to-move win probability", () => {
    expect(cpToWinProb(0)).toBeCloseTo(0.5, 6);
    expect(cpToWinProb(200)).toBeGreaterThan(0.65);
    expect(cpToWinProb(-200)).toBeLessThan(0.35);
    expect(sfEvalToStmWinProb({ mate: 3 })).toBe(1);
    expect(sfEvalToStmWinProb({ mate: -2 })).toBe(0);
    expect(sfEvalToStmWinProb({ cp: 0 })).toBeCloseTo(0.5, 6);
  });

  it("selects top replies up to cap=4 / mass=0.90", () => {
    const lp = normalizeLogProbs(new Float64Array([0, 3, 2.5, -5, -6]));
    const kept = keptReplyIndices(lp, { mass: 0.9, cap: 4 });
    expect(kept[0]).toBe(1);
    expect(kept[1]).toBe(2);
    expect(kept.length).toBeLessThanOrEqual(3);
  });

  it("B4 bottom-up DP picks a sound non-SF_BEST move that exploits an opponent's personalized blunder", async () => {
    // Opponent plays Black. At ply 0 (YOUR turn), Stockfish says 1.e4 (+20cp) is slightly better than 1.d4 (+5cp).
    // However, against 1.d4 the opponent almost always plays a dubious reply (g7g5 -> +250cp for White!),
    // whereas against 1.e4 they play solidly (e7e5 -> +10cp).
    // B4 Expectimax must choose 1.d4 over 1.e4 and report positive treeGainVsSfWp + novelty tag!
    const policyBatchFn = async (items) =>
      items.map((it) => {
        const logits = new Float64Array(it.legalUcis.length).fill(-6);
        const baseLogits = new Float64Array(it.legalUcis.length).fill(-6);
        // After 1.d4 (fen has white pawn on d4 -> "3P4")
        if (it.fen.includes("3P4")) {
          const g5 = it.legalUcis.indexOf("g7g5");
          const d5 = it.legalUcis.indexOf("d7d5");
          if (g5 >= 0) logits[g5] = 4; // personalized: opponent loves 1...g5!
          if (d5 >= 0) baseLogits[d5] = 4; // base peers play 1...d5
        } else {
          const e5 = it.legalUcis.indexOf("e7e5");
          if (e5 >= 0) {
            logits[e5] = 4;
            baseLogits[e5] = 4;
          }
        }
        return {
          lpBase: normalizeLogProbs(baseLogits),
          lpFinal: normalizeLogProbs(logits),
          nPos: it.fen.includes("3P4") ? 0 : 10, // 1.d4 is an unseen novelty!
        };
      });

    const sfMultiPvFn = async (fen) => {
      const c = new Chess(fen);
      const legal = c.moves({ verbose: true }).map((m) => m.from + m.to + (m.promotion || ""));
      if (fen.startsWith("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w")) {
        return [
          { uci: "e2e4", cp: 20 },
          { uci: "d2d4", cp: 5 },
          { uci: "c2c4", cp: -200 }, // unsound, must be filtered out
        ];
      }
      return [{ uci: legal[0], cp: 10 }];
    };

    const sfSingleFn = async (fen) => {
      // Position after 1.d4 g5 (White to move): huge advantage for White (+250cp)!
      if (fen.includes("6p1/3P4")) return { cp: 250 };
      return { cp: 10 };
    };

    const tree = await buildScoutPrepTree({
      oppColor: "black",
      policyBatchFn,
      sfMultiPvFn,
      sfSingleFn,
      maxPly: 2,
      maxYouNodes: 8,
      gamma: 0.5,
      soundness: "sound",
      budget: 8,
    });

    expect(tree.treeGainVsSfWp).toBeGreaterThan(0.15);
    expect(tree.lines.length).toBeGreaterThan(0);
    // Top recommended line must start with 1.d4 and be tagged as novelty (nPos === 0)
    expect(tree.lines[0].ucis[0]).toBe("d2d4");
    expect(tree.lines[0].isNovelty).toBe(true);
    expect(tree.lines[0].userScorePct).toBeGreaterThan(65);
  });

  it("B2 scorePassiveExcess ranks positions where opponent plays worse than rating peers highest", async () => {
    const c1 = new Chess();
    c1.move("e4");
    const c2 = new Chess();
    c2.move("d4");

    const candidates = [
      { ucis: ["e2e4"], fen: c1.fen(), key: posKey(c1), boards: packHistory8([encodeBoardInt8(c1)]), reach: 0.5, kpf: pawnFileKey(c1) },
      { ucis: ["d2d4"], fen: c2.fen(), key: posKey(c2), boards: packHistory8([encodeBoardInt8(c2)]), reach: 0.5, kpf: pawnFileKey(c2) },
    ];

    const policyBatchFn = async (items) =>
      items.map((it) => {
        const lpB = new Float64Array(it.legalUcis.length).fill(-6);
        const lpP = new Float64Array(it.legalUcis.length).fill(-6);
        if (it.ucis[0] === "d2d4") {
          lpB[it.legalUcis.indexOf("d7d5")] = 4;
          lpP[it.legalUcis.indexOf("f7f5")] = 4; // opponent plays dubious move here
        } else {
          lpB[it.legalUcis.indexOf("e7e5")] = 4;
          lpP[it.legalUcis.indexOf("e7e5")] = 4; // plays solidly here
        }
        return { lpBase: normalizeLogProbs(lpB), lpFinal: normalizeLogProbs(lpP), nPos: 5 };
      });

    const sfSingleFn = async (fen) => {
      // After 1.d4 f5 -> White is +180cp
      if (fen.includes("5p2/3P4")) return { cp: 180 };
      return { cp: 15 };
    };

    const ranked = await scorePassiveExcess({ candidates, policyBatchFn, sfSingleFn });
    expect(ranked.length).toBe(2);
    expect(ranked[0].ucis[0]).toBe("d2d4");
    expect(ranked[0].excessWp).toBeGreaterThan(0.1);
    expect(ranked[1].excessWp).toBeCloseTo(0, 4);
  });

  it("does not inflate YOU-layer transposition reachEst ahead of higher-probability branches", async () => {
    const expanded = [];
    const policyBatchFn = async (items) =>
      items.map((it) => {
        const lp = new Float64Array(it.legalUcis.length).fill(-20);
        const setP = (uci, p) => {
          const idx = it.legalUcis.indexOf(uci);
          if (idx >= 0) lp[idx] = Math.log(p);
        };
        if (it.ply === 1) {
          if (it.ucis[0] === "d2d4") { setP("g8f6", 0.45); setP("d7d5", 0.55); }
          else if (it.ucis[0] === "c2c4") { setP("g8f6", 0.45); setP("e7e5", 0.55); }
        } else if (it.ply === 3) {
          setP("e7e6", 1.0);
        }
        return { lpBase: normalizeLogProbs(lp), lpFinal: normalizeLogProbs(lp), nPos: 10 };
      });
    const sfMultiPvFn = async (fen) => {
      expanded.push(fen);
      const c = new Chess(fen);
      const ucis = c.moves({ verbose: true }).map((m) => m.from + m.to);
      const pick = (u) => (ucis.includes(u) ? [{ uci: u, cp: 20 }] : []);
      if (c.fen() === new Chess().fen()) return [...pick("d2d4"), ...pick("c2c4")];
      if (c.get("d4") && c.get("f6")) return pick("c2c4");
      if (c.get("c4") && c.get("f6")) return pick("d2d4");
      if (c.get("d4") && c.get("d5")) return pick("c2c4");
      if (c.get("c4") && c.get("e5")) return pick("b1c3");
      return ucis.length ? [{ uci: ucis[0], cp: 20 }] : [];
    };
    const sfSingleFn = async () => ({ cp: 20 });

    const res = await buildScoutPrepTree({
      oppColor: "black",
      policyBatchFn,
      sfMultiPvFn,
      sfSingleFn,
      maxPly: 6,
      maxYouNodes: 6,
    });
    expect(res).toBeTruthy();
    // Ply 0 (1) + ply 2 (4) = 5 YOU nodes, leaving 1 slot at ply 4:
    // the 0.55-reach branch must be expanded before the transposed 0.45-reach branch.
    const ply4Fen = expanded[5];
    expect(new Chess(ply4Fen).get("f6")).toBeFalsy();
  });

  it("best-first expansion dives past ply 6 on dominant main lines before spending budget on rare ply-2 sidelines", async () => {
    // Opponent plays Black. After 1.e4 they play 1...e5 85% of the time and 1...a6 15% of the time.
    // With maxPly=8 and a tight maxYouNodes=5 budget, best-first must follow the 85% main line
    // down to ply 6+ instead of exhausting budget on the 15% sideline.
    const expandedPlies = [];
    const policyBatchFn = async (items) =>
      items.map((it) => {
        const lp = new Float64Array(it.legalUcis.length).fill(-20);
        const setP = (uci, p) => {
          const idx = it.legalUcis.indexOf(uci);
          if (idx >= 0) lp[idx] = Math.log(p);
        };
        if (it.ply === 1) {
          setP("e7e5", 0.85);
          setP("a7a6", 0.15);
        } else {
          setP(it.legalUcis[0], 1.0);
        }
        return { lpBase: normalizeLogProbs(lp), lpFinal: normalizeLogProbs(lp), nPos: 12 };
      });
    const sfMultiPvFn = async (fen) => {
      const c = new Chess(fen);
      const ucis = c.moves({ verbose: true }).map((m) => m.from + m.to);
      expandedPlies.push(c.moveNumber());
      if (fen.startsWith("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w")) return [{ uci: "e2e4", cp: 20 }];
      return [{ uci: ucis[0], cp: 20 }];
    };
    const res = await buildScoutPrepTree({
      oppColor: "black",
      policyBatchFn,
      sfMultiPvFn,
      sfSingleFn: async () => ({ cp: 20 }),
      maxPly: 8,
      maxYouNodes: 4,
    });
    expect(res).toBeTruthy();
    expect(Math.max(...expandedPlies)).toBeGreaterThanOrEqual(4);
    expect(res.lines[0].ucis.length).toBeGreaterThanOrEqual(7);
  });
});

it("reports unconditional policy mass, including across layers and transpositions", async () => {
  const args = { oppColor: "white", sfSingleFn: async () => ({ cp: 0 }),
    sfMultiPvFn: async () => [{ uci: "d7d5", cp: 0 }] };
  const uniform = async items => items.map(it => ({ lpFinal: it.legalUcis.map(() => -Math.log(it.legalUcis.length)) }));
  const root = await buildScoutPrepTree({ ...args, maxPly: 1, policyBatchFn: uniform });
  expect(root.allLines).toHaveLength(4);
  expect(root.allLines.reduce((sum, line) => sum + line.reach, 0)).toBeCloseTo(0.2);
  for (const line of root.allLines) expect(line.lastReplyProb).toBeCloseTo(0.05);
  const policyBatchFn = async items => items.map(it => {
    const probs = it.ply === 0 ? { g1f3: 0.6, g2g3: 0.4 } :
      it.ucis[0] === "g1f3" ? { g2g3: 1 } : { g1f3: 1 };
    return { lpFinal: it.legalUcis.map(u => Math.log(probs[u] || 0)) };
  });
  const transposed = await buildScoutPrepTree({ ...args, maxPly: 3, policyBatchFn });
  expect(transposed.allLines).toHaveLength(1);
  expect(transposed.allLines[0].reach).toBeCloseTo(0.6);
  const deep = await buildScoutPrepTree({ ...args, maxPly: 3, policyBatchFn: uniform });
  const line = deep.allLines.find(l => l.ucis.length === 3);
  expect(line.reach).toBeCloseTo(0.05 * line.lastReplyProb, 8);
});
