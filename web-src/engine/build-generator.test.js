import { describe, it, expect } from "vitest";

import { generateBuildPlan, buildExistingSubtreeFromFlatNodes, SOURCE } from "./build-generator.js";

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
    budget: 1,
    maiaRating: 1500,
    chess: makeChess(),
    engine: { candidates: async () => [] },
    maia: { predictions: async () => [] },
    ...overrides,
  });
}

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
    const plan = await run({ rootFen: B_ROOT, engine, maia, existingSubtree, budget: 1 });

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
    const plan = await run({ rootFen: B_ROOT, engine, maia, existingSubtree, budget: 1 });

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
    const plan = await run({ rootFen: B_ROOT, engine, maia, existingSubtree, budget: 1 });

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
    const plan = await run({ rootFen: B_ROOT, engine, maia, existingSubtree, budget: 1 });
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

    const plan = await run({ rootFen: B_ROOT, maia, existingSubtree, budget: 1 });

    expect(plan.addedCount).toBe(0);
    expect(plan.updatedCount).toBe(2);
    const byId = Object.fromEntries(updates(plan).map((u) => [u.nodeId, u]));
    expect(byId.a).toMatchObject({ maiaProbability: 0.5 });
    expect(byId.a).not.toHaveProperty("source");
    expect(byId.b).toBeUndefined(); // Authored choices are reused verbatim.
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
    const plan = await run({ rootFen: B_ROOT, maia, existingSubtree, budget: 1 });

    const m1 = plannedAdds(plan).find((c) => c.moveUci === "m1");
    expect(m1.intendedMainline).toBe(false);
    assertNoFinalFlags(plan);
  });
});

describe("topological ordering of changes", () => {
  it("a planned child's parentRef tempId always appears earlier in the change list", async () => {
    const maia = { predictions: async () => [pred("m1", 0.6)] };
    const engine = { candidates: async () => [cand("c1")] };
    const plan = await run({ rootFen: B_ROOT, maia, engine, budget: 3 });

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
  it("throws AbortError when aborted during an engine call (no partial plan)", async () => {
    const controller = new AbortController();
    const engine = {
      candidates: async () => {
        controller.abort();
        return [cand("e2e4")];
      },
    };
    await expect(
      run({ rootFen: W_ROOT, engine, signal: controller.signal }),
    ).rejects.toMatchObject({ name: "AbortError" });
  });

  it("throws AbortError when aborted during a Maia call", async () => {
    const controller = new AbortController();
    const maia = {
      predictions: async () => {
        controller.abort();
        return [pred("e7e5", 0.5)];
      },
    };
    await expect(
      run({ rootFen: B_ROOT, maia, signal: controller.signal }),
    ).rejects.toMatchObject({ name: "AbortError" });
  });

  it("throws AbortError if already aborted before the first call", async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(
      run({ rootFen: B_ROOT, maia: { predictions: async () => [pred("e7e5", 0.5)] }, signal: controller.signal }),
    ).rejects.toMatchObject({ name: "AbortError" });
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
        budget: 1,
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
    const plan = await run({ existingSubtree: subtree, rootFen: B_ROOT, maia, budget: 1 });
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

    const plan = await run({ rootFen: W_ROOT, budget: 3, engine, maia, onEvent: (e) => events.push(e) });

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

    const withCb = await run({ rootFen: W_ROOT, budget: 3, engine, maia, onEvent: () => {} });
    const without = await run({ rootFen: W_ROOT, budget: 3, engine, maia });
    expect(JSON.stringify(withCb.changes)).toBe(JSON.stringify(without.changes));
  });

  it("a throwing onEvent listener never aborts plan generation (observational contract)", async () => {
    const engine = {
      candidates: async (fen) => (fen[0] === "w" ? [cand("e2e4", 1)] : [cand("e7e5", 1)]),
    };
    const maia = { predictions: async () => [pred("e7e5", 0.5), pred("c7c5", 0.4)] };

    // A listener that throws on every event must not change behavior: the plan must still
    // complete with the same adds as the no-op-listener run.
    const baseline = await run({ rootFen: W_ROOT, budget: 3, engine, maia });
    const withThrow = await run({
      rootFen: W_ROOT,
      budget: 3,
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

    await run({ rootFen: B_ROOT, budget: 1, engine, maia });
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
    const planA = await run({ rootFen: W_ROOT, budget: 3, ...sfFirst });
    const planB = await run({ rootFen: W_ROOT, budget: 3, ...maiaFirst });
    expect(JSON.stringify(planA.changes)).toBe(JSON.stringify(planB.changes));
  });
});
