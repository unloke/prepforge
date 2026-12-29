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
import { extractOpponentDataset } from "./engine/opponent-model-encoding.js";
import { observedPositions } from "./scout-habits.js";
import { book, uciLine } from "./prep-book.fixture.js";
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
      sfClient,
      maxPly: 2,
      maxYouNodes: 4,
    });

    expect(plan.lines.length).toBeGreaterThan(0);
    expect(plan.lines.length).toBeLessThanOrEqual(8);
    const first = plan.lines[0];
    expect(first.personalModel.endCp).toBeTypeOf("number");
    expect(["novelty", "habit", "main"]).toContain(first.prepCategory);
    expect(first.sans).toHaveLength(first.ucis.length);
    expect(String(scoutPlanStatsHtml(first, "white"))).toContain("<dt>Eval</dt>");

    // Practice shows once a twin can be trained; while it trains it reads its progress.
    const profile = { total: 10, speedCounts: { blitz: 10 } };
    const ready = String(renderScoutProfile(profile, "rival", "all", { practice: "ready", streaming: false }));
    expect(ready).toContain("scout-practice-btn");
    expect(ready).toMatch(/>Play them</);
    const training = String(renderScoutProfile(profile, "rival", "all", { practice: 42, streaming: false }));
    expect(training).toMatch(/disabled>.*Learning 42%</);
    expect(String(renderScoutProfile(profile, "rival", "all", { practice: null }))).not.toContain("scout-practice-btn");
  });

  describe("with a repertoire", () => {
    // Twenty games, all 1.e4 c5; every other reply and every eval is level.
    const rows = extractOpponentDataset(Array.from({ length: 20 }, () => ({ color: "white", ucis: uciLine("e4 c5 Nf3 d6 d4"), rating: 1800, datestamp: 1 })),
      { openingOnly: true }).openingRows.white;
    const provider = { predictHPos: async (_model, items) => items.map((it) => {
      const at = observedPositions(rows).get(it.key);
      const lp = normalizeLogProbs(Float64Array.from(it.legalUcis, (u, i) => (at ? (at.moves.has(u) ? 4 : -6) : -i)));
      return { lpBase: lp, lpFinal: lp, nPos: at?.games || 0 };
    }) };
    const legal = (fen) => new Chess(fen).moves({ verbose: true }).map((m) => m.lan);
    const sfClient = {
      evalMultiPv: async (fen) => [{ uci: legal(fen).includes("e7e5") ? "e7e5" : legal(fen)[0], cp: 0 }],
      evalSingle: async (fen) => ({ cp: 0, uci: legal(fen)[0] }),
    };
    const planWith = (lookups, client = sfClient) => buildPersonalizedPlanForColor({
      oppColor: "white", provider, hposModel: null, observedRows: rows, lookups, sfClient: client, maxPly: 4, maxYouNodes: 6 });

    it("plays your moves, not the engine's", async () => {
      const plan = await planWith([book("e4 c5 Nf3 Nc6")]);
      const afterE4 = plan.lines.filter((l) => l.ucis[0] === "e2e4" && l.ucis.length > 1);
      expect(afterE4.length).toBeGreaterThan(0);
      expect(new Set(afterE4.map((l) => l.ucis[1]))).toEqual(new Set(["c7c5"]));
      const engineOnly = await planWith([]);
      expect(engineOnly.lines.some((l) => l.ucis[1] === "e7e5")).toBe(true);
    });

    it("puts lines you already answer after the ones you do not", async () => {
      const plan = await planWith([book("e4 c5 Nf3 Nc6 d4 cxd4 Nxd4 Nf6")]);
      const known = plan.lines.map((l) => l.ucis.join().startsWith(uciLine("e4 c5 Nf3").join()) && l.engineAnswer?.uci === "b8c6");
      expect(known).toContain(true);
      expect(known.indexOf(true)).toBeGreaterThan(known.lastIndexOf(false));
    });

    it("leaves a repertoire move that loses to the engine", async () => {
      const bad = { ...sfClient, evalSingle: async (fen) => ({ cp: fen.includes("6p1/4P3") ? 400 : 0, uci: legal(fen)[0] }) };
      const plan = await planWith([book("e4 g5")], bad);
      expect(plan.lines.some((l) => l.ucis[1] === "g7g5")).toBe(false);
      expect(plan.lines.length).toBeGreaterThan(0);
    });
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
