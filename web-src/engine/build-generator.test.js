import { describe, it, expect, vi } from "vitest";

import { generateBuildPlan, buildExistingSubtreeFromFlatNodes, SOURCE } from "./build-generator.js";
import { createChessAdapter } from "./build-generate-runner.js";

// The planner is PURE (only injected adapters), so we drive it with a fully-controlled fake
// `chess` whose FENs encode side-to-move in the first char ("w|..." / "b|...") and whose
// applyUci flips the side and appends the move — every move is legal except the sentinel
// "ILLEGAL". This isolates the ranking and merge logic from real chess legality
// (which is Stage 2's adapter concern). Parity oracle: tests/test_opening_builder.py.

function makeChess() {
  return {
    isTerminal: () => false,
    sideToMove: (fen) => (fen[0] === "w" ? "white" : "black"),
    applyUci: (fen, uci) => {
      if (uci === "ILLEGAL") return null;
      const turn = fen[0] === "w" ? "b" : "w";
      return { uci, fenAfter: `${turn}|${fen.slice(2)}>${uci}` };
    },
  };
}

const W_ROOT = "w|root"; // white to move
const B_ROOT = "b|root"; // black to move

const cand = (moveUci, i = 1) => ({ moveUci, evaluation: { score_cp: 30 - i }, rank: i });
const pred = (move_uci, probability, rank = 1) => ({ move_uci, probability, rank });

const plannedAdds = (plan) => plan.changes.filter((c) => c.action === "planned_add");
const updates = (plan) => plan.changes.filter((c) => c.action === "updated");

// Default args; override per test.
function run(overrides = {}) {
  return generateBuildPlan({
    repertoireColor: "white",
    rootNodeId: "anchor",
    moves: 1, coverage: 1,
    maiaRating: 1500,
    chess: makeChess(),
    engine: { candidates: async () => [] },
    maia: { predictions: async () => [] },
    ...overrides,
  });
}

describe("opponent hints and verified mates", () => {
  const chess = createChessAdapter();

  it("searches the current position instead of trusting a stored shallow PV", async () => {
    const fen = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
    const saved = {
      id: "saved", fen: chess.applyUci(fen, "e2e4").fenAfter, move_uci: "e2e4", is_mainline: true,
      engine_evaluation: { engine: "fake-sf", depth: 1, score_cp: 40, pv: ["e2e4", "d7d5"] },
    };
    const plan = await run({
      moves: 2, chess, existingSubtree: { id: "anchor", fen, children: [saved] },
      engine: { candidates: async (position) => position === saved.fen ? [{ moveUci: "c7c5", evaluation: { score_cp: -90 } }] : [] },
      maia: { predictions: async (position) => position === saved.fen ? [pred("d7d5", 0.45), pred("c7c5", 0.40)] : [] },
    });
    expect(plannedAdds(plan)[0]).toMatchObject({ parentRef: "saved", moveUci: "c7c5", engineEvaluation: { score_cp: -90 } });
  });

  it("takes verified mate over a popular transposition with a centipawn advantage", async () => {
    const fen = "r1bqkb1r/pppp1ppp/2n2n2/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq - 4 4";
    const familiar = "d2d3";
    const plan = await run({
      rootFen: fen, chess,
      repertoireContext: { knownPositions: [chess.positionKey(chess.applyUci(fen, familiar).fenAfter)] },
      engine: { candidates: async () => [{ moveUci: familiar, evaluation: { score_cp: 40 } }] },
      maia: { predictions: async () => [pred("h5f7", 0.48), pred(familiar, 0.27)] },
    });
    expect(plannedAdds(plan)[0]).toMatchObject({ moveUci: "h5f7", engineEvaluation: { mate_in: 1 } });
  });
});

// The contract: the plan proposes INTENT only; the server recomputes final flags.
function assertNoFinalFlags(plan) {
  for (const c of plannedAdds(plan)) {
    expect(c).not.toHaveProperty("isMainline");
    expect(c).not.toHaveProperty("is_mainline");
    expect(c).not.toHaveProperty("isUserPreparedMove");
    expect(c).not.toHaveProperty("is_user_prepared_move");
    expect(c).toHaveProperty("intendedMainline");
  }
}

describe("saved opponent branches", () => {
  it("stops when no engine move or positive-probability reply survives", async () => {
    const plan = await run({ rootFen: B_ROOT, maia: { predictions: async () => [pred("e7e5", 0)] } });
    expect(plan.changes).toEqual([]);
  });

  it("merges eval + probability into an EXISTING child instead of duplicating (upgrades source)", async () => {
    const engine = { candidates: async (fen) => fen === B_ROOT ? [cand("e7e5")] : [] };
    const maia = { predictions: async () => [pred("e7e5", 0.45)] };
    const existingSubtree = {
      id: "anchor",
      fen: B_ROOT,
      side_to_move: "black",
      children: [
        {
          id: "ex",
          fen: "w|root>e7e5",
          side_to_move: "white",
          move_uci: "e7e5",
          source: SOURCE.GENERATED_MAIA3,
          maia_probability: 0.45, // already set → must NOT be re-written
          is_mainline: true,
          is_user_prepared_move: false,
          children: [],
        },
      ],
    };
    const plan = await run({ rootFen: B_ROOT, engine, maia, existingSubtree, moves: 1, coverage: 1 });

    expect(plan.addedCount).toBe(0); // no new node
    const u = updates(plan).find((c) => c.nodeId === "ex");
    expect(u.engineEvaluation).toBeTruthy(); // Stockfish eval filled (was null)
    expect(u.source).toBe(SOURCE.GENERATED_STOCKFISH); // upgraded from MAIA3
    expect(u).not.toHaveProperty("maiaProbability"); // already present → left untouched
  });

  it("keeps the existing mainline when Stockfish now prefers a generated sibling", async () => {
    const engine = { candidates: async (fen) => fen === B_ROOT ? [cand("g8f6")] : [] }; // Stockfish now prefers the branch
    const maia = { predictions: async () => [pred("e7e5", 0.5), pred("g8f6", 0.3)] };
    const kid = (id, move_uci, is_mainline) => ({
      id,
      fen: `w|root>${move_uci}`,
      side_to_move: "white",
      move_uci,
      source: SOURCE.GENERATED_MAIA3,
      maia_probability: is_mainline ? 0.5 : 0.3,
      is_mainline,
      is_user_prepared_move: false,
      children: [],
    });
    const existingSubtree = {
      id: "anchor",
      fen: B_ROOT,
      side_to_move: "black",
      children: [kid("old-main", "e7e5", true), kid("old-branch", "g8f6", false)],
    };
    const plan = await run({ rootFen: B_ROOT, engine, maia, existingSubtree, moves: 1, coverage: 1 });

    expect(plan.addedCount).toBe(0); // both moves already exist — nothing added
    const setMain = plan.changes.filter((c) => c.action === "set_mainline");
    expect(setMain).toHaveLength(0);
  });

  it("adds a new opponent candidate alongside the existing mainline", async () => {
    const engine = { candidates: async (fen) => fen === B_ROOT ? [cand("a7a6")] : [] }; // brand-new opponent best
    const maia = { predictions: async () => [pred("e7e5", 0.5), pred("a7a6", 0.1)] };
    const existingSubtree = {
      id: "anchor",
      fen: B_ROOT,
      side_to_move: "black",
      children: [
        {
          id: "old-main",
          fen: "w|root>e7e5",
          side_to_move: "white",
          move_uci: "e7e5",
          source: SOURCE.GENERATED_MAIA3,
          maia_probability: 0.5,
          is_mainline: true,
          is_user_prepared_move: false,
          children: [],
        },
      ],
    };
    const plan = await run({ rootFen: B_ROOT, engine, maia, existingSubtree, moves: 1, coverage: 1 });

    const a6 = plannedAdds(plan).find((c) => c.moveUci === "a7a6");
    expect(a6).toBeTruthy();
    const setMain = plan.changes.filter((c) => c.action === "set_mainline");
    expect(setMain).toHaveLength(0);
  });

  it("never demotes a MANUAL mainline sibling (no set_mainline emitted)", async () => {
    const engine = { candidates: async (fen) => fen === B_ROOT ? [cand("g8f6")] : [] };
    const maia = { predictions: async () => [pred("g8f6", 0.3)] };
    const existingSubtree = {
      id: "anchor",
      fen: B_ROOT,
      side_to_move: "black",
      children: [
        {
          id: "manual-main",
          fen: "w|root>e7e5",
          side_to_move: "white",
          move_uci: "e7e5",
          source: SOURCE.MANUAL,
          is_mainline: true,
          is_user_prepared_move: false,
          children: [],
        },
        {
          id: "gen-branch",
          fen: "w|root>g8f6",
          side_to_move: "white",
          move_uci: "g8f6",
          source: SOURCE.GENERATED_MAIA3,
          maia_probability: 0.3,
          is_mainline: false,
          is_user_prepared_move: false,
          children: [],
        },
      ],
    };
    const plan = await run({ rootFen: B_ROOT, engine, maia, existingSubtree, moves: 1, coverage: 1 });
    expect(plan.changes.filter((c) => c.action === "set_mainline")).toHaveLength(0);
  });
});

describe("upsert/merge into existing nodes (mirrors _upsert_child)", () => {
  it("fills eval/prob only when null; never overwrites MANUAL source; upgrades generated source", async () => {
    const maia = {
      predictions: async () => [pred("m1", 0.5), pred("m2", 0.4), pred("m3", 0.4), pred("m4", 0.4)],
    };
    const kid = (id, move_uci, source, maia_probability = null) => ({
      id,
      fen: `w|root>${move_uci}`,
      side_to_move: "white",
      move_uci,
      source,
      maia_probability,
      is_mainline: false,
      is_user_prepared_move: source === SOURCE.MANUAL,
      children: [],
    });
    const existingSubtree = {
      id: "anchor",
      fen: B_ROOT,
      side_to_move: "black",
      children: [
        kid("a", "m1", SOURCE.GENERATED_MAIA3, null), // prob filled
        kid("b", "m2", SOURCE.MANUAL, null), // prob filled, source NOT touched
        kid("c", "m3", SOURCE.GENERATED_MAIA3, 0.7), // already has prob → no change
        kid("d", "m4", SOURCE.GENERATED_STOCKFISH, null), // prob filled, source retained
      ],
    };

    const plan = await run({ rootFen: B_ROOT, maia, existingSubtree, moves: 1, coverage: 1 });

    expect(plan.addedCount).toBe(0);
    expect(plan.updatedCount).toBe(3);
    const byId = Object.fromEntries(updates(plan).map((u) => [u.nodeId, u]));
    expect(byId.a).toMatchObject({ maiaProbability: 0.5 });
    expect(byId.a).not.toHaveProperty("source");
    expect(byId.b).toEqual({ action: "updated", nodeId: "b", maiaProbability: 0.4 });
    expect(byId.c).toBeUndefined(); // unchanged
    expect(byId.d).toEqual({ action: "updated", nodeId: "d", maiaProbability: 0.4 });
  });
});

describe("final flags are server-side; the plan carries intent only", () => {
  it("emits intendedMainline (never a final flag) respecting an existing mainline sibling", async () => {
    const maia = { predictions: async () => [pred("m1", 0.5), pred("x", 0.4)] };
    const existingSubtree = {
      id: "anchor",
      fen: B_ROOT,
      side_to_move: "black",
      children: [
        {
          id: "ex",
          fen: "w|root>x",
          side_to_move: "white",
          move_uci: "x",
          source: SOURCE.GENERATED_MAIA3,
          maia_probability: 0.9,
          is_mainline: true,
          is_user_prepared_move: false,
          children: [],
        },
      ],
    };
    const plan = await run({ rootFen: B_ROOT, maia, existingSubtree, moves: 1, coverage: 1 });

    const m1 = plannedAdds(plan).find((c) => c.moveUci === "m1");
    expect(m1.intendedMainline).toBe(false);
    assertNoFinalFlags(plan);
  });
});

describe("topological ordering of changes", () => {
  it("a planned child's parentRef tempId always appears earlier in the change list", async () => {
    const maia = { predictions: async () => [pred("m1", 0.6)] };
    const engine = { candidates: async () => [cand("c1")] };
    const plan = await run({ rootFen: B_ROOT, maia, engine, moves: 1, coverage: 1 });

    const seenTemp = new Set();
    for (const c of plan.changes) {
      if (c.action === "planned_add") {
        // if parentRef is a temp id, it must have been declared earlier
        if (typeof c.parentRef === "string" && c.parentRef.startsWith("tmp-")) {
          expect(seenTemp.has(c.parentRef)).toBe(true);
        }
        seenTemp.add(c.tempId);
      }
    }
    expect(plan.changes.length).toBeGreaterThan(1);
  });
});

describe("abort", () => {
  it("adds nothing when stopped during the first engine call", async () => {
    const controller = new AbortController();
    const engine = {
      candidates: async () => {
        controller.abort();
        return [cand("e2e4")];
      },
    };
    expect(await run({ rootFen: W_ROOT, engine, signal: controller.signal })).toMatchObject({ addedCount: 0, changes: [] });
  });

  it("adds nothing when stopped during the first Maia call", async () => {
    const controller = new AbortController();
    const maia = {
      predictions: async () => {
        controller.abort();
        return [pred("e7e5", 0.5)];
      },
    };
    expect(await run({ rootFen: B_ROOT, maia, signal: controller.signal })).toMatchObject({ addedCount: 0, changes: [] });
  });

  it("searches nothing when already stopped", async () => {
    const controller = new AbortController(), predictions = vi.fn(async () => [pred("e7e5", 0.5)]);
    controller.abort();
    expect((await run({ rootFen: B_ROOT, maia: { predictions }, signal: controller.signal })).changes).toEqual([]);
    expect(predictions).not.toHaveBeenCalled();
  });
});

describe("terminal / empty adapter results", () => {
  it("returns no children when Maia has no predictions (opponent turn)", async () => {
    const plan = await run({ rootFen: B_ROOT, maia: { predictions: async () => [] } });
    expect(plan.addedCount).toBe(0);
    expect(plan.changes).toEqual([]);
  });

  it("returns no children when the engine has no candidates (user turn)", async () => {
    const plan = await run({ rootFen: W_ROOT, engine: { candidates: async () => [] } });
    expect(plan.addedCount).toBe(0);
    expect(plan.changes).toEqual([]);
  });
});

describe("illegal adapter move", () => {
  it("fails fast (throws) instead of silently skipping", async () => {
    const engine = { candidates: async () => [cand("ILLEGAL")] };
    await expect(run({ rootFen: W_ROOT, engine })).rejects.toThrow(/illegal move ILLEGAL/);
  });
});

describe("anchor id is required", () => {
  it("throws when neither existingSubtree.id nor rootNodeId is given", async () => {
    await expect(
      generateBuildPlan({
        repertoireColor: "white",
        rootFen: B_ROOT, // no rootNodeId, no existingSubtree
        moves: 1, coverage: 1,
        maiaRating: 1500,
        chess: makeChess(),
        engine: { candidates: async () => [] },
        maia: { predictions: async () => [pred("e7e5", 0.5)] },
      }),
    ).rejects.toThrow(/anchor node id/);
  });
});

describe("buildExistingSubtreeFromFlatNodes (real /api/build/load shape)", () => {
  // The real payload is FLAT `nodes` with `uci`, `is_prepared`, `parent_id` — not nested
  // `children` with `is_user_prepared_move`. Feeding it through the helper must preserve a
  // manual move and surface existing engine evals so merge stays fill-only-when-null.
  const flatNodes = [
    { id: "anchor", parent_id: null, depth: 0, fen: W_ROOT, side_to_move: "white", uci: null, source: "manual", is_mainline: true, is_prepared: false, maia_probability: null, engine_evaluation: null },
    { id: "n-e4", parent_id: "anchor", depth: 1, fen: "b|root>e2e4", side_to_move: "black", uci: "e2e4", source: "manual", is_mainline: true, is_prepared: true, maia_probability: null, engine_evaluation: null },
  ];

  it("nests the flat payload and maps is_prepared/uci so the manual move is preserved", async () => {
    const subtree = buildExistingSubtreeFromFlatNodes(flatNodes, "anchor");
    expect(subtree.id).toBe("anchor");
    expect(subtree.children[0]).toMatchObject({
      move_uci: "e2e4",
      is_user_prepared_move: true,
      source: "manual",
    });

    const plan = await run({ existingSubtree: subtree, rootFen: W_ROOT });
    expect(plan.changes).toEqual([]);
  });

  it("treats an existing engine_evaluation as present (no redundant update)", async () => {
    const nodes = [
      { id: "anchor", parent_id: null, fen: B_ROOT, side_to_move: "black", uci: null, source: "manual", is_mainline: true, is_prepared: false },
      // existing generated child for m1 that ALREADY has an engine eval and a maia prob
      { id: "c-m1", parent_id: "anchor", fen: "w|root>m1", side_to_move: "white", uci: "m1", source: SOURCE.GENERATED_MAIA3, is_mainline: false, is_prepared: false, maia_probability: 0.5, engine_evaluation: { engine: "sf", score_cp: 12 } },
    ];
    const subtree = buildExistingSubtreeFromFlatNodes(nodes, "anchor");
    // Maia re-proposes m1 with a probability; both eval and prob already set → no change.
    const maia = { predictions: async () => [pred("m1", 0.6)] };
    const plan = await run({ existingSubtree: subtree, rootFen: B_ROOT, maia, moves: 1, coverage: 1 });
    expect(plan.updatedCount).toBe(0);
    expect(plan.addedCount).toBe(0);
  });

  it("throws when the anchor id is missing from the flat nodes", () => {
    expect(() => buildExistingSubtreeFromFlatNodes(flatNodes, "nope")).toThrow(/anchor node nope not found/);
  });
});

describe("maiaRating clamping (mirrors _clamp_rating)", () => {
  const capture = () => {
    const seen = [];
    return { seen, maia: { predictions: async (_fen, rating) => { seen.push(rating); return [pred("e7e5", 0.5)]; } } };
  };

  it("clamps above the max to 2600", async () => {
    const { seen, maia } = capture();
    await run({ rootFen: B_ROOT, maia, maiaRating: 99999 });
    expect(seen[0]).toBe(2600);
  });
  it("clamps below the min to 600", async () => {
    const { seen, maia } = capture();
    await run({ rootFen: B_ROOT, maia, maiaRating: 100 });
    expect(seen[0]).toBe(600);
  });
  it("defaults garbage to 2200", async () => {
    const { seen, maia } = capture();
    await run({ rootFen: B_ROOT, maia, maiaRating: "abc" });
    expect(seen[0]).toBe(2200);
  });
});

describe("onEvent lifecycle stream (observational, never affects the plan)", () => {
  it("emits stockfish/maia search events and node-expanded events", async () => {
    const events = [];
    // White (user) at root → one Stockfish search; under e2e4 it's Black (opponent) →
    // Stockfish best + Maia branches.
    const engine = {
      candidates: async (fen, count) => {
        void count;
        return fen[0] === "w" ? [cand("e2e4", 1)] : [cand("e7e5", 1)];
      },
    };
    const maia = { predictions: async () => [pred("e7e5", 0.5), pred("c7c5", 0.4)] };

    const plan = await run({ rootFen: W_ROOT, moves: 2, coverage: 1, engine, maia, onEvent: (e) => events.push(e) });

    const searches = events.filter((e) => e.type === "search");
    expect(searches.some((e) => e.engine === "stockfish")).toBe(true);
    expect(searches.some((e) => e.engine === "maia")).toBe(true);
    expect(events.some((e) => e.type === "expanded" && e.relativePly === 0)).toBe(true);
    expect(events.some((e) => e.type === "expanded" && e.relativePly === 1)).toBe(true);
    // The stream is observational: the plan still has the expected adds.
    expect(plannedAdds(plan).length).toBeGreaterThan(0);
  });

  it("produces an identical plan whether or not onEvent is supplied (determinism)", async () => {
    const engine = {
      candidates: async (fen) => (fen[0] === "w" ? [cand("e2e4", 1)] : [cand("e7e5", 1)]),
    };
    const maia = { predictions: async () => [pred("e7e5", 0.5), pred("c7c5", 0.4)] };

    const withCb = await run({ rootFen: W_ROOT, moves: 2, coverage: 1, engine, maia, onEvent: () => {} });
    const without = await run({ rootFen: W_ROOT, moves: 2, coverage: 1, engine, maia });
    expect(JSON.stringify(withCb.changes)).toBe(JSON.stringify(without.changes));
  });

  it("a throwing onEvent listener never aborts plan generation (observational contract)", async () => {
    const engine = {
      candidates: async (fen) => (fen[0] === "w" ? [cand("e2e4", 1)] : [cand("e7e5", 1)]),
    };
    const maia = { predictions: async () => [pred("e7e5", 0.5), pred("c7c5", 0.4)] };

    // A listener that throws on every event must not change behavior: the plan must still
    // complete with the same adds as the no-op-listener run.
    const baseline = await run({ rootFen: W_ROOT, moves: 2, coverage: 1, engine, maia });
    const withThrow = await run({
      rootFen: W_ROOT,
      moves: 2, coverage: 1,
      engine,
      maia,
      onEvent: () => {
        throw new Error("listener boom");
      },
    });
    expect(JSON.stringify(withThrow.changes)).toBe(JSON.stringify(baseline.changes));
  });
});

describe("opponent turn — concurrent reads fail fast", () => {
  it("throws immediately on a provider error without waiting for the slow sibling", async () => {
    // Stockfish rejects fast; Maia would resolve much later. Fail-fast means we throw on the
    // Stockfish error promptly rather than blocking on Maia's slow settle (the allSettled bug).
    let maiaSettled = false;
    let maiaTimer;
    const engine = { candidates: async () => { throw new Error("stockfish died"); } };
    const maia = {
      predictions: async () =>
        new Promise((resolve) => {
          maiaTimer = setTimeout(() => {
            maiaSettled = true;
            resolve([pred("e7e5", 0.5)]);
          }, 1000);
        }),
    };

    const started = Date.now();
    await expect(run({ rootFen: B_ROOT, engine, maia })).rejects.toThrow(/stockfish died/);
    // We rejected before the 1s Maia timer fired — i.e. we did NOT wait on the slow sibling.
    expect(maiaSettled).toBe(false);
    expect(Date.now() - started).toBeLessThan(500);
    clearTimeout(maiaTimer); // don't leave the slow-sibling timer alive past the assertion
  });
});

describe("opponent turn — Stockfish and Maia run concurrently (deterministic)", () => {
  // Both reads are slow (50ms). If they ran sequentially the opponent node would take
  // ~100ms; concurrently it is ~50ms. We assert the two were IN FLIGHT at the same time,
  // which only holds if the planner overlaps them.
  it("overlaps the two engine reads of the same opponent FEN", async () => {
    let sfInFlight = 0;
    let maiaInFlight = 0;
    let observedOverlap = false;
    const slow = (fn) => async (...args) => {
      const isMaia = fn === "maia";
      if (isMaia) maiaInFlight += 1;
      else sfInFlight += 1;
      if (sfInFlight > 0 && maiaInFlight > 0) observedOverlap = true;
      await new Promise((r) => setTimeout(r, 50));
      if (isMaia) maiaInFlight -= 1;
      else sfInFlight -= 1;
      return isMaia ? [pred("e7e5", 0.5)] : [cand("e7e5", 1)];
    };
    const engine = { candidates: slow("sf") };
    const maia = { predictions: slow("maia") };

    await run({ rootFen: B_ROOT, moves: 1, coverage: 1, engine, maia });
    expect(observedOverlap).toBe(true);
  });

  it("produces the same plan regardless of which read resolves first", async () => {
    const mk = (sfDelay, maiaDelay) => ({
      engine: {
        candidates: async (fen) => {
          await new Promise((r) => setTimeout(r, sfDelay));
          return fen[0] === "w" ? [cand("e2e4", 1)] : [cand("e7e5", 1)];
        },
      },
      maia: {
        predictions: async () => {
          await new Promise((r) => setTimeout(r, maiaDelay));
          return [pred("e7e5", 0.5), pred("c7c5", 0.4)];
        },
      },
    });
    const sfFirst = mk(0, 30);
    const maiaFirst = mk(30, 0);
    const planA = await run({ rootFen: W_ROOT, moves: 1, coverage: 1, ...sfFirst });
    const planB = await run({ rootFen: W_ROOT, moves: 1, coverage: 1, ...maiaFirst });
    expect(JSON.stringify(planA.changes)).toBe(JSON.stringify(planB.changes));
  });
});

describe("soundness-guarded MultiPV own-move selector & transposition convergence", () => {
  it("chooses a natural human move within the soundness window while rejecting dubious human traps", async () => {
    const engine = {
      candidates: async () => [
        { moveUci: "comp", evaluation: { score_cp: 25 }, rank: 1 },
        { moveUci: "human_sound", evaluation: { score_cp: 21 }, rank: 2 },
        { moveUci: "human_blunder", evaluation: { score_cp: -80 }, rank: 3 },
      ],
    };
    const maia = {
      predictions: async () => [
        pred("human_blunder", 0.70, 1),
        pred("human_sound", 0.28, 2),
        pred("comp", 0.02, 3),
      ],
    };
    const plan = await run({ rootFen: W_ROOT, moves: 1, coverage: 1, engine, maia });
    expect(plannedAdds(plan)).toHaveLength(1);
    expect(plannedAdds(plan)[0].moveUci).toBe("human_sound");
  });

  it("steers a sound own move into an already-known canonical repertoire position (transposition convergence)", async () => {
    const chess = {
      ...makeChess(),
      positionKey: (fen) => fen,
      inspectPosition: () => ({ phase: "opening", inCheck: false, maturity: 0.5, easeKey: "ctx", schemaKey: "sch" }),
      actionToken: (_fen, uci) => uci,
    };
    const engine = {
      candidates: async () => [
        { moveUci: "diverge", evaluation: { score_cp: 24 }, rank: 1 },
        { moveUci: "converge", evaluation: { score_cp: 18 }, rank: 2 },
      ],
    };
    const maia = {
      predictions: async () => [pred("diverge", 0.45, 1), pred("converge", 0.35, 2)],
    };
    const plan = await run({
      rootFen: W_ROOT,
      moves: 1, coverage: 1,
      chess,
      engine,
      maia,
      repertoireContext: { knownPositions: new Set(["b|root>converge"]) },
    });
    expect(plannedAdds(plan)[0].moveUci).toBe("converge");
  });

  it("prioritizes objective gambit refutations on opponent turns while keeping noise sidelines in fallback", async () => {
    const engine = {
      candidates: async (fen, count) =>
        fen === B_ROOT
          // Black to move and ahead by +65cp (White-POV score_cp: -65) → objective gambit refutation!
          ? [{ moveUci: "refute", evaluation: { score_cp: -65 }, rank: 1 }, { moveUci: "common", evaluation: { score_cp: 0 }, rank: 2 }].slice(0, count)
          : [{ moveUci: "ans", evaluation: { score_cp: -60 }, rank: 1 }],
    };
    const maia = {
      predictions: async (fen) =>
        fen === B_ROOT
          ? [pred("common", 0.75, 1), pred("second", 0.22, 2), pred("refute", 0.01, 3), pred("noise", 0.02, 4)]
          : [],
    };
    const plan = await run({ rootFen: B_ROOT, moves: 1, coverage: 1, engine, maia });
    const oppMoves = plannedAdds(plan).filter((c) => c.parentRef === "anchor").map((c) => c.moveUci);
    expect(oppMoves).toContain("refute");
    expect(oppMoves).not.toContain("noise");
  });

  it("reuses parent own-move PV[1] on opponent turns to skip redundant opponent Stockfish searches", async () => {
    const chess = {
      ...makeChess(),
      positionKey: (fen) => fen,
      inspectPosition: () => ({ phase: "opening", inCheck: false, maturity: 0.25, easeKey: "ctx", schemaKey: "sch" }),
      actionToken: (_fen, uci) => uci,
    };
    const sfCalls = [];
    const engine = {
      candidates: async (fen, count) => {
        sfCalls.push({ fen, count });
        if (fen === W_ROOT) {
          return [{ moveUci: "e2e4", evaluation: { engine: "sf18", depth: 8, score_cp: 28, mate_in: null, best_move_uci: "e2e4", pv: ["e2e4", "c7c5", "g1f3"] }, rank: 1 }];
        }
        return [{ moveUci: "g1f3", evaluation: { engine: "sf18", depth: 8, score_cp: 30, mate_in: null, best_move_uci: "g1f3", pv: ["g1f3", "d7d6"] }, rank: 1 }];
      },
    };
    const maia = {
      predictions: async (fen) =>
        fen === W_ROOT
          ? [pred("e2e4", 0.72, 1), pred("d2d4", 0.15, 2)]
          : [pred("e7e5", 0.50, 1), pred("c7c5", 0.35, 2)],
    };
    const plan = await run({ rootFen: W_ROOT, moves: 2, coverage: 0, chess, engine, maia });
    expect(plan.addedCount).toBe(3);
    // W_ROOT ran concurrently with Maia, and b|root>e2e4 skipped SF completely via PV[1]!
    expect(sfCalls.find((c) => c.fen === W_ROOT)).toBeTruthy();
    expect(sfCalls.some((c) => c.fen === "b|root>e2e4")).toBe(false);
  });

  const blackCand = (moveUci, blackCp, rank) => ({ moveUci, evaluation: { score_cp: -blackCp }, rank }), opponentMoves = (plan) => plannedAdds(plan).filter((c) => c.parentRef === "anchor").map((c) => c.moveUci);
  const opponentScenario = ({ ranked, secondMove, disabled = [], rareMove = "only_equalizer", rareP = 0.006, onCount = null, noiseP = 0.024, popularP = 0.75 }) => run({ rootFen: B_ROOT, moves: 1, coverage: 1, existingSubtree: disabled.length ? { id: "anchor", fen: B_ROOT, side_to_move: "black", children: disabled.map((moveUci) => ({ id: `dis-${moveUci}`, fen: `w|root>${moveUci}`, side_to_move: "white", move_uci: moveUci, is_enabled: false, children: [] })) } : null, maia: { predictions: async (fen) => fen === B_ROOT ? [pred("popular_blunder", popularP, 1), pred(secondMove, 0.22, 2), pred(rareMove, rareP, 3), pred("noise", noiseP, 4)] : [] }, engine: { candidates: async (fen, count) => (onCount?.(fen, count), fen === B_ROOT ? ranked.slice(0, count).map((c, i) => ({ ...c, rank: i + 1 })) : fen[0] === "w" ? [{ moveUci: "ans", evaluation: { score_cp: 0 }, rank: 1 }] : []) } });
  const singularRanked = [blackCand("only_equalizer", 20, 1), blackCand("second_blunder", -50, 2), blackCand("popular_blunder", -55, 3)], playableRanked = [blackCand("only_equalizer", 20, 1), blackCand("second_human", 18, 2), blackCand("popular_blunder", -55, 3)];

  it("applies continuous criticality without probability or centipawn cliffs, with disabled-branch invariance", async () => {
    const lowDisabled = [blackCand("unrelated_disabled", -90, 4)], quirkRanked = [blackCand("rare_quirk", 60, 1), blackCand("second_human", 58, 2), blackCand("popular_blunder", 50, 3)], smoothRanked = (altCp) => [blackCand("only_equalizer", 5, 1), blackCand("second_human", altCp, 2), blackCand("popular_blunder", -55, 3)];
    for (const [ranked, secondMove, disabled, expected, rareMove, rareP, opts] of [
      ...[0.006, 0.01, 0.05].map((p) => [quirkRanked, "second_human", [], ["popular_blunder", "second_human"], "rare_quirk", p]), [playableRanked, "second_human", [], ["popular_blunder", "second_human"]],
      [singularRanked, "second_blunder", [], ["popular_blunder", "only_equalizer"]], [[blackCand("rare_refute", 75, 1), blackCand("second_human", 10, 2), blackCand("popular_blunder", -55, 3)], "second_human", [], ["popular_blunder", "rare_refute"], "rare_refute", 0.004],
      [smoothRanked(-35), "second_human", [], ["popular_blunder", "second_human", "only_equalizer"], "only_equalizer", 0.006, { noiseP: 0.08 }], [smoothRanked(3), "second_human", [], ["popular_blunder", "second_human", "noise"], "only_equalizer", 0.006, { noiseP: 0.08 }],
      [[...singularRanked, ...lowDisabled], "second_blunder", ["unrelated_disabled"], ["popular_blunder", "only_equalizer"]], [[...playableRanked, ...lowDisabled], "second_human", ["unrelated_disabled"], ["popular_blunder", "second_human"]], [playableRanked, "second_human", ["second_human"], ["popular_blunder", "only_equalizer"]],
    ]) expect(opponentMoves(await opponentScenario({ ranked, secondMove, disabled, rareMove, rareP, ...opts })).slice(0, expected.length)).toEqual(expected);
  });

  it("uses exact algebraic MultiPV=1 short-circuit when the engine best is already a main human reply", async () => {
    const counts = [], ranked = [blackCand("popular_blunder", 20, 1), blackCand("second_human", -10, 2), blackCand("only_equalizer", -20, 3)]; await opponentScenario({ ranked, secondMove: "second_human", popularP: 0.35, onCount: (fen, count) => fen === B_ROOT && counts.push(count) });
    expect(counts).toEqual([1]);
  });

  it("ranks an opponent forced mate ahead of a saved mainline floor even with tiny enabled mass", async () => {
    const chess = createChessAdapter(), fen = "rnbqkbnr/pppp1ppp/8/4p3/6P1/5P2/PPPPP2P/RNBQKBNR b KQkq - 0 2", child = (id, uci, extra = {}) => ({ id, fen: chess.applyUci(fen, uci).fenAfter, side_to_move: "white", move_uci: uci, is_mainline: false, is_user_prepared_move: false, children: [], ...extra });
    const plan = await run({ rootFen: fen, moves: 1, coverage: 1, chess, existingSubtree: { id: "anchor", fen, side_to_move: "black", children: [child("dis-g8f6", "g8f6", { is_enabled: false }), child("saved-b8c6", "b8c6", { is_mainline: true, source: SOURCE.MANUAL })] }, maia: { predictions: async (f) => f === fen ? [pred("g8f6", 0.985, 1), pred("b8c6", 0.010, 2), pred("d8h4", 0.004, 3)] : [] }, engine: { candidates: async (f, count) => f === fen ? [{ moveUci: "d8h4", evaluation: { mate_in: -1 }, rank: 1 }].slice(0, count) : [] } });
    expect(plannedAdds(plan).filter((c) => c.parentRef === "anchor").map((c) => c.moveUci)).toEqual(["d8h4"]);
  });

  it("recomputes the soundness prior when MultiPV=2 downgrades an unchanged best move", async () => {
    const plan = await run({ rootFen: B_ROOT, moves: 1, coverage: 1, engine: { candidates: async (fen, count) => fen === B_ROOT ? (count >= 2 ? [{ moveUci: "same_best", evaluation: { score_cp: 60 }, rank: 1 }, { moveUci: "second_human", evaluation: { score_cp: 62 }, rank: 2 }] : [{ moveUci: "same_best", evaluation: { score_cp: -15 }, rank: 1 }]).slice(0, count) : [{ moveUci: "ans", evaluation: { score_cp: 0 }, rank: 1 }] }, maia: { predictions: async (fen) => fen === B_ROOT ? [pred("popular", 0.72, 1), pred("second_human", 0.14, 2), pred("same_best", 0.12, 3), pred("noise", 0.02, 4)] : [] } });
    expect(plannedAdds(plan).filter((c) => c.parentRef === "anchor").map((c) => c.moveUci).slice(0, 2)).toEqual(["popular", "second_human"]);
  });

  it("preserves all enabled replies when a dominant 98.5% opponent move is disabled", async () => {
    const realChess = createChessAdapter(), startFen = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1", chess = { ...realChess, isTerminal: (fen) => fen !== startFen }, disabledFen = realChess.applyUci(startFen, "e2e4").fenAfter;
    const plan = await run({ rootFen: startFen, repertoireColor: "black", moves: 1, coverage: 1, chess, existingSubtree: { id: "anchor", fen: startFen, side_to_move: "white", children: [{ id: "dis-e4", fen: disabledFen, side_to_move: "black", move_uci: "e2e4", is_enabled: false, children: [] }] }, maia: { predictions: async (fen) => fen === startFen ? [pred("e2e4", 0.985, 1), pred("d2d4", 0.008, 2), pred("c2c4", 0.006, 3), pred("g1f3", 0.001, 4)] : [] }, engine: { candidates: async (fen, count) => fen === startFen ? [{ moveUci: "g1f3", evaluation: { score_cp: 20 }, rank: 1 }, { moveUci: "d2d4", evaluation: { score_cp: -50 }, rank: 2 }].slice(0, count) : [] } });
    expect(plannedAdds(plan).filter((c) => c.parentRef === "anchor").map((c) => c.moveUci).sort()).toEqual(["c2c4", "d2d4", "g1f3"]);
  });

  it("always answers a rare forced mate, and never lets it end the trunk", async () => {
    const engine = { candidates: async (fen, count) => fen === B_ROOT ? [{ moveUci: "mate_reply", evaluation: { mate_in: -3 }, rank: 1 }].slice(0, count) : [{ moveUci: "ans", evaluation: { score_cp: 0 }, rank: 1 }] };
    const maia = { predictions: async (fen) => fen === B_ROOT ? [pred("ordinary_a", 0.4, 1), pred("ordinary_b", 0.35, 2), pred("ordinary_c", 0.246, 3), pred("mate_reply", 0.004, 4)] : [] };
    expect(opponentMoves(await run({ rootFen: B_ROOT, moves: 1, coverage: 0.3, engine, maia }))).toEqual(["ordinary_a", "mate_reply"]);
  });

  it("expands a forced single-legal opponent reply without Maia or Stockfish searches on that node", async () => {
    const chess = createChessAdapter(), fen = "6k1/4KQ2/8/8/8/8/8/8 b - - 0 1", sfFens = [], maiaFens = [];
    const plan = await run({ rootFen: fen, moves: 1, coverage: 1, chess, engine: { candidates: async (f) => (sfFens.push(f), [{ moveUci: "f7f8", evaluation: { score_cp: 20, mate_in: null, pv: ["f7f8"] }, rank: 1 }]) }, maia: { predictions: async (f) => (maiaFens.push(f), []) } });
    expect(plannedAdds(plan).find((c) => c.parentRef === "anchor")?.moveUci).toBe("g8h8"); expect(sfFens).not.toContain(fen); expect(maiaFens).not.toContain(fen);
  });

  it("never downgrades a forced mate-in-1 to mate-in-2 for style or transposition bonuses", async () => {
    const chess = { ...makeChess(), positionKey: (fen) => fen, inspectPosition: () => ({ phase: "opening", inCheck: false, maturity: 0.5, easeKey: "ctx", schemaKey: "sch" }), actionToken: (_fen, uci) => uci };
    const plan = await run({ rootFen: W_ROOT, moves: 1, coverage: 1, chess, repertoireContext: { knownPositions: ["b|root>mate_two"] }, engine: { candidates: async (fen, count) => fen === W_ROOT ? [{ moveUci: "mate_one", evaluation: { mate_in: 1 }, rank: 1 }, { moveUci: "mate_two", evaluation: { mate_in: 2 }, rank: 2 }].slice(0, count) : [] }, maia: { predictions: async () => [pred("mate_two", 0.70, 1), pred("mate_one", 0.01, 2)] } });
    expect(plannedAdds(plan)[0]).toMatchObject({ moveUci: "mate_one", engineEvaluation: { mate_in: 1 } });
  });

  it("slices disabled-compensated Stockfish results so an unrelated disabled own branch cannot leak rank 2 into tie-breaking", async () => {
    const chess = { ...makeChess(), positionKey: (fen) => fen, inspectPosition: (fen) => ({ phase: "opening", inCheck: false, maturity: 0.25, easeKey: `e:${fen}`, schemaKey: `s:${fen}` }), actionToken: (_fen, uci) => uci, applyUci: (fen, uci) => ({ uci, fenAfter: `${fen[0] === "w" ? "b" : "w"}|${fen.slice(2)}>${uci}`, isQuiet: true, isForcing: false, isPawnBreak: false }) };
    const side1Fen = "w|root>side1", own1Fen = "b|root>side1>own1", targetFen = "w|root>side1>own1>side2";
    const node = (id, fen, move_uci, children = [], extra = {}) => ({ id, fen, side_to_move: chess.sideToMove(fen), move_uci, source: SOURCE.GENERATED_MAIA3, is_mainline: false, is_user_prepared_move: false, children, ...extra });
    const existingSubtree = node("anchor", B_ROOT, null, [node("main1", "w|root>main1", "main1", [], { is_mainline: true }), node("side1", side1Fen, "side1", [node("own1", own1Fen, "own1", [node("main2", "w|root>side1>own1>main2", "main2", [], { is_mainline: true }), node("side2", targetFen, "side2", [node("disabled-own", "b|root>side1>own1>side2>disabled_own", "disabled_own", [], { is_enabled: false })])], { is_user_prepared_move: true, source: SOURCE.MANUAL })])]);
    const sfCalls = []; const plan = await run({ rootFen: B_ROOT, existingSubtree, moves: 3, coverage: 1, chess, repertoireContext: { knownPositions: ["b|root>side1>own1>side2>sf_second"] }, maia: { predictions: async (fen) => fen === B_ROOT ? [pred("main1", 0.50, 1), pred("side1", 0.30, 2)] : fen === own1Fen ? [pred("main2", 0.50, 1), pred("side2", 0.30, 2)] : [] }, engine: { candidates: async (fen, count) => {
      sfCalls.push({ fen, count }); return fen === targetFen ? [{ moveUci: "sf_best", evaluation: { score_cp: 20 }, rank: 1 }, { moveUci: "sf_second", evaluation: { score_cp: 18 }, rank: 2 }, { moveUci: "disabled_own", evaluation: { score_cp: 15 }, rank: 3 }].slice(0, count) : [{ moveUci: fen[0] === "w" ? "white_answer" : "black_answer", evaluation: { score_cp: 0 }, rank: 1 }];
    } } });
    expect(sfCalls.find((c) => c.fen === targetFen)?.count).toBe(2); expect(plannedAdds(plan).find((c) => c.parentRef === "side2")).toMatchObject({ moveUci: "sf_best", engineEvaluation: { score_cp: 20 } });
  });

  it("rescues a high-consensus GM book move omitted by shallow MultiPV-3 when child verification confirms soundness", async () => {
    const chess = { ...makeChess(), positionKey: (fen) => fen, inspectPosition: () => ({ phase: "opening", inCheck: false, maturity: 0.5, easeKey: "ctx", schemaKey: "sch" }), actionToken: (_fen, uci) => uci };
    const engine = { candidates: async (fen) => {
      if (fen === W_ROOT) return [
        { moveUci: "d1c2", evaluation: { engine: "sf18", depth: 8, score_cp: 32, mate_in: null, best_move_uci: "d1c2", pv: ["d1c2", "d7d5"] }, rank: 1 },
        { moveUci: "a2a4", evaluation: { engine: "sf18", depth: 8, score_cp: 28, mate_in: null, best_move_uci: "a2a4", pv: ["a2a4", "d7d5"] }, rank: 2 },
        { moveUci: "h2h3", evaluation: { engine: "sf18", depth: 8, score_cp: 25, mate_in: null, best_move_uci: "h2h3", pv: ["h2h3", "d7d5"] }, rank: 3 },
      ];
      // Child verification after White castles (e1g1): White-POV +20cp (within consensus window)
      return [{ moveUci: "d7d5", evaluation: { engine: "sf18", depth: 8, score_cp: 20, mate_in: null, best_move_uci: "d7d5", pv: ["d7d5", "d2d4"] }, rank: 1 }];
    } };
    const maia = { predictions: async () => [pred("e1g1", 0.72, 1), pred("b1d2", 0.22, 2), pred("d1c2", 0.06, 3)] };
    const plan = await run({ rootFen: W_ROOT, moves: 1, coverage: 1, chess, engine, maia });
    expect(plannedAdds(plan)[0].moveUci).toBe("e1g1");
    expect(plannedAdds(plan)[0].engineEvaluation.pv[0]).toBe("e1g1");
  });

  it("stops concession sidelines after punishing a blunder while carrying legitimate contested sidelines deeper", async () => {
    const chess = { ...makeChess(), positionKey: (fen) => fen, inspectPosition: () => ({ phase: "opening", inCheck: false, maturity: 0.25, easeKey: "ctx", schemaKey: "sch" }), actionToken: (_fen, uci) => uci, applyUci: (fen, uci) => ({ uci, fenAfter: `${fen[0] === "w" ? "b" : "w"}|${fen.slice(2)}>${uci}`, isQuiet: true, isForcing: false, isPawnBreak: false }) };
    const engine = { candidates: async (fen) => fen.includes("blunder_side")
      // White punishes Black's concession sideline to +145cp → resolved after 1 reply!
      ? [{ moveUci: "punish", evaluation: { engine: "sf18", depth: 8, score_cp: 145, mate_in: null, best_move_uci: "punish", pv: ["punish", "b_next"] }, rank: 1 }]
      : [{ moveUci: "solid", evaluation: { engine: "sf18", depth: 8, score_cp: 20, mate_in: null, best_move_uci: "solid", pv: ["solid", "b_next"] }, rank: 1 }] };
    const maia = {
      predictions: async (fen) =>
        fen === B_ROOT
          ? [pred("main_line", 0.45, 1), pred("blunder_side", 0.28, 2), pred("sound_side", 0.22, 3)]
          : [pred("b_next", 0.65, 1)],
    };
    const plan = await run({ rootFen: B_ROOT, moves: 5, coverage: 1, chess, engine, maia });
    const adds = plannedAdds(plan), blunderNode = adds.find((c) => c.moveUci === "blunder_side"), soundNode = adds.find((c) => c.moveUci === "sound_side");
    const punishReply = adds.find((c) => c.parentRef === blunderNode.tempId), soundReply = adds.find((c) => c.parentRef === soundNode.tempId);
    // Punished concession sideline stops cleanly after 1 reply; sound contested sideline continues!
    expect(adds.filter((c) => c.parentRef === punishReply.tempId)).toHaveLength(0);
    expect(adds.filter((c) => c.parentRef === soundReply.tempId).length).toBeGreaterThan(0);
  });

  it("resets quietStreak on saved opponent captures and forcing own recaptures so tactical exchanges are not stopped early", async () => {
    const chess = { ...makeChess(), positionKey: (fen) => fen, inspectPosition: () => ({ phase: "opening", inCheck: false, maturity: 0.25, easeKey: "ctx", schemaKey: "sch" }), actionToken: (_fen, uci) => uci, applyUci: (fen, uci) => ({ uci, fenAfter: `${fen[0] === "w" ? "b" : "w"}|${fen.slice(2)}>${uci}`, piece: "n", capturedSquare: uci.includes("cap") ? "d4" : null, isQuiet: !uci.includes("cap"), isForcing: uci.includes("cap"), isPawnBreak: false }) };
    const existingSubtree = { id: "anchor", fen: B_ROOT, side_to_move: "black", children: [
      { id: "s-main", fen: "w|root>main_quiet", side_to_move: "white", move_uci: "main_quiet", source: SOURCE.MANUAL, is_mainline: true, is_user_prepared_move: false, children: [] }, { id: "s-cap", fen: "w|root>opp_cap", side_to_move: "white", move_uci: "opp_cap", source: SOURCE.MANUAL, is_mainline: false, is_user_prepared_move: false, children: [] }] };
    const engine = {
      candidates: async (fen) => fen.includes("opp_cap") && fen[0] === "w"
        // Temporary +140cp during capture sequence, but move is a forcing recapture (not quiet!) → must NOT stop early!
        ? [{ moveUci: "own_cap", evaluation: { engine: "sf18", depth: 8, score_cp: 140, mate_in: null, best_move_uci: "own_cap", pv: ["own_cap", "opp_recap"] }, rank: 1 }]
        : [{ moveUci: "solid", evaluation: { engine: "sf18", depth: 8, score_cp: 20, mate_in: null, best_move_uci: "solid", pv: ["solid", "b_next"] }, rank: 1 }],
    };
    const maia = {
      predictions: async (fen) => fen === B_ROOT
        ? [pred("main_quiet", 0.50, 1), pred("opp_cap", 0.35, 2)]
        : [pred(fen.includes("own_cap") ? "opp_recap" : "b_next", 0.75, 1)],
    };
    const plan = await run({ rootFen: B_ROOT, existingSubtree, moves: 4, coverage: 1, chess, engine, maia });
    const adds = plannedAdds(plan), ownCapNode = adds.find((c) => c.parentRef === "s-cap" && c.moveUci === "own_cap");
    expect(ownCapNode).toBeTruthy();
    expect(adds.some((c) => c.parentRef === ownCapNode.tempId && c.moveUci === "opp_recap")).toBe(true);
  });

  it("isolates disabled-branch choices at transpositions while sharing raw Stockfish candidates", async () => {
    const chess = { ...makeChess(), positionKey: (fen) => fen, inspectPosition: () => ({ phase: "opening", inCheck: false, maturity: 0.25, easeKey: "ctx", schemaKey: "sch" }), actionToken: (_fen, uci) => uci, applyUci: (fen, uci) => fen === "w|target" ? { uci, fenAfter: `b|target>${uci}` } : uci === "in" && (fen === "b|Ago" || fen === "b|Bgo") ? { uci, fenAfter: "w|target" } : { uci, fenAfter: `${fen[0] === "w" ? "b" : "w"}|${fen.slice(2)}>${uci}` } };
    const node = (id, fen, move_uci, children = [], extra = {}) => ({ id, fen, side_to_move: chess.sideToMove(fen), move_uci, children, ...extra }), targetA = node("targetA", "w|target", "in", [node("dis-mate", "b|target>h5f7", "h5f7", [], { is_enabled: false })]), targetB = node("targetB", "w|target", "in");
    const existingSubtree = node("anchor", B_ROOT, null, [node("a", "w|root>a", "a", [node("ago", "b|Ago", "go", [targetA])]), node("b", "w|root>b", "b", [node("bgo", "b|Bgo", "go", [targetB])])]);
    const sfCalls = [], plan = await run({ rootFen: B_ROOT, existingSubtree, moves: 4, coverage: 1, chess, engine: { candidates: async (fen, count) => (sfCalls.push({ fen, count }), fen === "w|target" ? [{ moveUci: "h5f7", evaluation: { mate_in: 1 }, rank: 1 }, { moveUci: "d2d3", evaluation: { score_cp: 20 }, rank: 2 }].slice(0, count) : [{ moveUci: fen.includes("root>") ? "go" : fen.includes("go") ? "in" : "x", evaluation: { score_cp: 0 }, rank: 1 }]) }, maia: { predictions: async (fen) => fen === B_ROOT ? [pred("a", 0.51, 1), pred("b", 0.49, 2)] : fen === "w|target" ? [pred("h5f7", 0.4, 1), pred("d2d3", 0.3, 2)] : [pred(fen.includes("root>") ? "go" : "in", 1, 1)] } });
    const adds = plannedAdds(plan); expect(adds.find((c) => c.parentRef === "targetA")?.moveUci).toBe("d2d3"); expect(adds.find((c) => c.parentRef === "targetB")?.moveUci).toBe("h5f7"); expect(sfCalls.filter((c) => c.fen === "w|target")).toHaveLength(1);
  });

  it("stops generation at threefold repetition without engine or Maia calls", async () => {
    const chess = createChessAdapter(); let fen = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"; const rootHistoryFens = [fen];
    for (const uci of ["g1f3", "g8f6", "f3g1", "f6g8", "g1f3", "g8f6", "f3g1", "f6g8"]) { fen = chess.applyUci(fen, uci).fenAfter; rootHistoryFens.push(fen); }
    let calls = 0; const plan = await run({ rootFen: fen, moves: 1, coverage: 1, chess, repertoireContext: { rootHistoryFens }, engine: { candidates: async () => (calls++, []) }, maia: { predictions: async () => (calls++, []) } });
    expect(plan.addedCount).toBe(0); expect(calls).toBe(0);
  });

  it("avoids a threefold draw when a better non-repeating move exists", async () => {
    const chess = createChessAdapter(); let fen = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"; const rootHistoryFens = [fen]; for (const uci of ["g1f3", "g8f6", "f3g1", "f6g8", "g1f3", "g8f6", "f3g1"]) { fen = chess.applyUci(fen, uci).fenAfter; rootHistoryFens.push(fen); }
    const root = fen, plan = await run({ rootFen: root, repertoireColor: "black", moves: 1, coverage: 1, chess, repertoireContext: { rootHistoryFens }, engine: { candidates: async (f, count) => f === root ? [{ moveUci: "f6g8", evaluation: { score_cp: -150 }, rank: 1 }, { moveUci: "e7e5", evaluation: { score_cp: -90 }, rank: 2 }].slice(0, count) : [] }, maia: { predictions: async () => [] } });
    expect(plannedAdds(plan)[0]).toMatchObject({ moveUci: "e7e5", engineEvaluation: { score_cp: -90 } }); expect(plan.addedCount).toBe(1); });

  it("stores an honest zero evaluation when taking a threefold draw over losing alternatives", async () => {
    const chess = createChessAdapter(); let fen = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"; const rootHistoryFens = [fen]; for (const uci of ["g1f3", "g8f6", "f3g1", "f6g8", "g1f3", "g8f6", "f3g1"]) { fen = chess.applyUci(fen, uci).fenAfter; rootHistoryFens.push(fen); }
    const root = fen, plan = await run({ rootFen: root, repertoireColor: "black", moves: 1, coverage: 1, chess, repertoireContext: { rootHistoryFens }, engine: { candidates: async (f, count) => f === root ? [{ moveUci: "f6g8", evaluation: { score_cp: -150 }, rank: 1 }, { moveUci: "e7e5", evaluation: { score_cp: 80 }, rank: 2 }].slice(0, count) : [] }, maia: { predictions: async () => [] } });
    expect(plannedAdds(plan)[0]).toMatchObject({ moveUci: "f6g8", engineEvaluation: { score_cp: 0, mate_in: null, best_move_uci: "f6g8" } }); expect(plan.addedCount).toBe(1); });

  it("injects a legal threefold draw omitted by Stockfish MultiPV unless that move is disabled", async () => {
    const chess = createChessAdapter(); let fen = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"; const rootHistoryFens = [fen]; for (const uci of ["g1f3", "g8f6", "f3g1", "f6g8", "g1f3", "g8f6", "f3g1"]) { fen = chess.applyUci(fen, uci).fenAfter; rootHistoryFens.push(fen); }
    const root = fen, engine = { candidates: async (f, count) => f === root ? [{ moveUci: "e7e5", evaluation: { score_cp: 80 }, rank: 1 }, { moveUci: "d7d5", evaluation: { score_cp: 90 }, rank: 2 }, { moveUci: "c7c5", evaluation: { score_cp: 100 }, rank: 3 }].slice(0, count) : [] }, maia = { predictions: async () => [pred("e7e5", 0.5, 1), pred("d7d5", 0.3, 2), pred("c7c5", 0.199, 3), pred("f6g8", 0.001, 4)] };
    const plan = await run({ rootFen: root, repertoireColor: "black", moves: 1, coverage: 1, chess, repertoireContext: { rootHistoryFens }, engine, maia });
    expect(plannedAdds(plan)[0]).toMatchObject({ moveUci: "f6g8", engineEvaluation: { score_cp: 0, mate_in: null, best_move_uci: "f6g8" } }); expect(plan.addedCount).toBe(1);
    const disabledFen = chess.applyUci(root, "f6g8").fenAfter, blocked = await run({ rootFen: root, repertoireColor: "black", moves: 1, coverage: 1, chess, repertoireContext: { rootHistoryFens }, engine, maia, existingSubtree: { id: "anchor", fen: root, side_to_move: "black", children: [{ id: "dis-rep", fen: disabledFen, side_to_move: "white", move_uci: "f6g8", is_enabled: false, children: [] }] } });
    expect(plannedAdds(blocked)[0]).toMatchObject({ moveUci: "e7e5", engineEvaluation: { score_cp: 80 } }); });
});
