import { describe, it, expect } from "vitest";
import { Chess } from "chess.js";
import {
  buildPersonalizedPlanForColor,
  createPrepTreeSfClient,
  verifyPlanRow,
  PLAN_USER_FLOOR_CP,
} from "./scout-personalize.js";
import { createScanEvalCache, SCOUT_ENGINE_DEPTH } from "./scout-engine.js";
import { normalizeLogProbs } from "./engine/opponent-hpos.js";
import { renderScoutProfile, scoutPlanStatsHtml } from "./scout-report.js";

describe("scout-personalize", () => {
  it("builds personalized B4 prep tree lines with novelty badge and reason copy", async () => {
    // Mock HPOS provider where 1.d4 triggers an opponent blunder 1...g5 (novelty nPos=0!)
    const mockProvider = {
      predictHPos: async (_model, items) =>
        items.map((it) => {
          const lpBase = normalizeLogProbs(new Float64Array(it.cols.length).fill(0));
          const lpFinal = new Float64Array(it.cols.length).fill(-6);
          const idx = it.key.includes("3P4") ? 0 : Math.min(1, it.cols.length - 1);
          lpFinal[idx] = 4;
          return { lpBase, lpFinal: normalizeLogProbs(lpFinal), nPos: it.key.includes("3P4") ? 0 : 10 };
        }),
    };

    const sfClient = {
      evalMultiPv: async (fen) => {
        const c = new Chess(fen);
        const leg = c.moves({ verbose: true }).map((m) => m.from + m.to + (m.promotion || ""));
        if (fen.startsWith("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w")) {
          return [{ uci: "e2e4", cp: 20 }, { uci: "d2d4", cp: 10 }];
        }
        return [{ uci: leg[0], cp: 15 }];
      },
      evalSingle: async (fen) => {
        const uci = new Chess(fen).moves({ verbose: true })[0]?.lan;
        // 1.d4 lines favour White (you): +1.6 from White's side, whoever is to move.
        if (fen.includes("3P4")) return { cp: fen.split(" ")[1] === "b" ? -160 : 160, uci };
        return { cp: 15, uci };
      },
    };

    const plan = await buildPersonalizedPlanForColor({
      oppColor: "black",
      provider: mockProvider,
      hposModel: null,
      medianElo: 1750,
      observedLines: [],
      sfClient,
      maxPly: 2,
      maxYouNodes: 4,
      budget: 6,
    });

    expect(plan.lines.length).toBeGreaterThan(0);
    expect(plan.lines.length).toBeLessThanOrEqual(8);
    const first = plan.lines[0];
    expect(first.personalModel.endCp).toBeTypeOf("number");
    expect(["novelty", "habit", "main"]).toContain(first.prepCategory);
    expect(first.sans).toHaveLength(first.ucis.length);
    expect(String(scoutPlanStatsHtml(first, "white"))).toContain("<dt>Eval</dt>");

    // Practice shows once a twin can be trained; while it trains it reads its progress.
    const profile = { total: 10, speedCounts: { blitz: 10 }, skipped: 0 };
    const ready = String(renderScoutProfile(profile, "rival", "all", { practice: "ready", streaming: false }));
    expect(ready).toContain("scout-practice-btn");
    expect(ready).toMatch(/>Play them</);
    const training = String(renderScoutProfile(profile, "rival", "all", { practice: 42, streaming: false }));
    expect(training).toMatch(/disabled>.*Learning 42%</);
    expect(String(renderScoutProfile(profile, "rival", "all", { practice: null }))).not.toContain("scout-practice-btn");
  });

  describe("verifyPlanRow", () => {
    // Side-to-move reads keyed by the position after a move; anything else reads level.
    const client = (reads) => ({
      evalSingle: async (fen) => {
        const board = fen.split(" ")[0];
        return reads[board] ?? { cp: 0, uci: new Chess(fen).moves({ verbose: true })[0]?.lan };
      },
    });
    const boardAfter = (...ucis) => {
      const c = new Chess();
      for (const u of ucis) c.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] });
      return c.fen().split(" ")[0];
    };
    const row = (ucis) => ({ ucis, personalModel: { tier: "HPOS_HYB" } });

    it("adds your engine answer and scores the position it ends in", async () => {
      // You are White: 1.e4 e5, then the engine answers 2.Nf3 and Black to move reads −0.35.
      const sf = client({
        [boardAfter("e2e4", "e7e5")]: { cp: 30, uci: "g1f3" },
        [boardAfter("e2e4", "e7e5", "g1f3")]: { cp: -35 },
      });
      const out = await verifyPlanRow(row(["e2e4", "e7e5"]), { oppColor: "black", sfClient: sf });
      expect(out.engineAnswer).toEqual({ uci: "g1f3", san: "Nf3" });
      expect(out.personalModel.endCp).toBe(35);
      expect(out.ucis).toEqual(["e2e4", "e7e5"]);
    });

    it("drops a row once one of your moves falls below the floor", async () => {
      // A copied 2.Qh5 that leaves you a pawn and a half down kills the row.
      const sf = client({ [boardAfter("e2e4", "e7e5", "d1h5")]: { cp: 150 } });
      const out = await verifyPlanRow(row(["e2e4", "e7e5", "d1h5", "b8c6"]), { oppColor: "black", sfClient: sf });
      expect(out).toBeNull();
      expect(PLAN_USER_FLOOR_CP).toBe(-90);
    });

    it("keeps a slightly worse but sound line and drops one that walks into mate", async () => {
      const ok = client({ [boardAfter("e2e4", "e7e5", "f2f4")]: { cp: 80 } });
      expect(await verifyPlanRow(row(["e2e4", "e7e5", "f2f4", "e5f4"]), { oppColor: "black", sfClient: ok })).not.toBeNull();
      const mated = client({ [boardAfter("e2e4", "e7e5", "f2f4")]: { mate: 3 } });
      expect(await verifyPlanRow(row(["e2e4", "e7e5", "f2f4", "e5f4"]), { oppColor: "black", sfClient: mated })).toBeNull();
    });
  });

  it("createPrepTreeSfClient reuses deeper Deep Scan cache hits without starting Stockfish", async () => {
    const sharedEvalCache = createScanEvalCache();
    const c = new Chess();
    c.move("e4");
    const fenAfterE4 = c.fen(); // Black to move; White +40cp -> STM (Black) -40cp
    sharedEvalCache.set(SCOUT_ENGINE_DEPTH, fenAfterE4, {
      score_cp: 40,
      mate_in: null,
      best_move_uci: "c7c5",
      pv: ["c7c5"],
      depth: SCOUT_ENGINE_DEPTH,
    });
    let providerCreated = false;
    const sfClient = createPrepTreeSfClient({
      createProvider: () => {
        providerCreated = true;
        throw new Error("should not invoke Stockfish on shared cache hit");
      },
      sharedEvalCache,
    });
    const res = await sfClient.evalSingle(fenAfterE4);
    expect(providerCreated).toBe(false);
    expect(res).toEqual({ uci: "c7c5", cp: -40, mate: null });
    await sfClient.close();
  });
});

it("never caches an empty engine snapshot as equality", async () => {
  let pvs = [];
  const client = createPrepTreeSfClient({ createProvider: () => ({
    open: async () => {}, update: async () => {}, close: async () => {},
    snapshot: () => ({ running: false, current_depth: 1, pvs }),
  }) });
  const verify = () => verifyPlanRow({ ucis: ["e2e4"] }, { oppColor: "black", sfClient: client });
  try {
    expect(await verify()).toBeNull();
    pvs = [{ score_cp: NaN }];
    expect(await verify()).toBeNull();
    pvs = [{ score_cp: 0, pv_uci: ["e7e5"] }];
    expect((await verify()).personalModel.endCp).toBeCloseTo(0);
  } finally { await client.close(); }
});

it("withholds unknown evaluations and distinguishes equal, winning and losing scores", async () => {
  const verify = value => verifyPlanRow({ ucis: ["e2e4"] }, { oppColor: "black", sfClient: { evalSingle: async () => value } });
  for (const value of [null, {}, { cp: NaN }, { cp: Infinity }, { cp: "0" }, { wp: NaN }, { mate: 0 }, { mate: 2 }, { cp: 91 }])
    expect(await verify(value)).toBeNull();
  for (const [value, cp] of [[{ cp: 0 }, 0], [{ cp: 90 }, -90], [{ cp: -5 }, 5], [{ mate: -2 }, 10000], [{ wp: 0.5 }, 0]])
    expect((await verify(value)).personalModel.endCp).toBeCloseTo(cp);
});
