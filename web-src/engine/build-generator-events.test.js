import { expect, it } from "vitest";
import { MAX_PLAN_CHANGES } from "../generated/shared-constants.js";
import { generateBuildPlan, SOURCE } from "./build-generator.js";

const policies = {
  root: [["popular", 0.65], ["best", 0.35]],
};

function run(size, overrides = {}) {
  return generateBuildPlan({
    ...size,
    repertoireColor: "white",
    rootNodeId: "root",
    rootFen: "black:root",
    chess: {
      isTerminal: () => false,
      sideToMove: fen => fen.split(":")[0],
      applyUci: (fen, move) => ({ fenAfter: `${fen.startsWith("black") ? "white" : "black"}:${move}` }),
    },
    engine: { candidates: async fen => [{
      moveUci: fen.startsWith("white") ? "answer" : "best",
      evaluation: { score_cp: 0 },
    }] },
    maia: { predictions: async fen => (policies[fen.split(":")[1]] ?? [["other", 0.8], ["best", 0.2]])
      .map(([move_uci, probability]) => ({ move_uci, probability })) },
    ...overrides,
  });
}

const line = (plan) => {
  const kids = (ref) => plan.changes.filter((change) => change.parentRef === ref);
  const moves = [];
  for (let next = kids("root")[0]; next; next = kids(next.tempId).find((change) => change.intendedMainline)) moves.push(next.moveUci);
  return moves;
};
const deepest = (plan, first) => {
  const depth = new Map([[first.tempId, 1]]);
  for (const change of plan.changes) if (depth.has(change.parentRef)) depth.set(change.tempId, depth.get(change.parentRef) + 1);
  return Math.max(...depth.values());
};

it("prepares the whole trunk first, as deep as it was asked for", async () => {
  const plan = await run({ moves: 6, coverage: 0.9 });
  expect(plan.changes.slice(0, 12).map(change => change.moveUci)).toEqual(line(plan));
  expect(line(plan)).toEqual(["popular", "answer", ...Array(5).fill(["other", "answer"]).flat()]);
});

it("answers only the most played reply at zero coverage, and rarer ones as it rises", async () => {
  expect((await run({ moves: 6, coverage: 0 })).addedCount).toBe(12);
  const sizes = await Promise.all([0.5, 0.7, 0.9].map(async coverage => (await run({ moves: 6, coverage })).addedCount));
  expect(sizes).toEqual([...sizes].sort((a, b) => a - b));
  expect(sizes[2]).toBeGreaterThan(12);
});

it("leaves saved branches alone when only the main line is asked for", async () => {
  const saved = (id, move_uci, extra) => ({ id, fen: `white:${move_uci}`, move_uci, source: SOURCE.MANUAL, children: [], ...extra });
  const plan = await run({ moves: 1, coverage: 0 }, {
    existingSubtree: { id: "root", fen: "black:root", children: [saved("main", "popular", { is_mainline: true }), saved("side", "best")] },
  });
  expect(plan.changes.filter(change => change.action === "planned_add").map(change => change.parentRef)).toEqual(["main"]);
});

it("runs a branch as deep as its reply is played, next to the main one", async () => {
  const plan = await run({ moves: 9, coverage: 0.9 });
  const side = plan.changes.find(change => change.moveUci === "best" && change.parentRef === "root");
  expect(side).toMatchObject({ source: SOURCE.GENERATED_STOCKFISH, maiaProbability: 0.35, intendedMainline: false });
  // The trunk has 8 moves to go; two thirds of them here (the engine's own choice counts 1.25 times).
  expect(deepest(plan, side)).toBe(2 + 2 * 5);
});

it("reports the plan's changes as they are made", async () => {
  const events = [];
  const plan = await run({ moves: 5, coverage: 0.9 }, { onEvent: event => { if (event.type === "change") events.push(event.change); } });
  expect(events).toEqual(plan.changes);
});

it("keeps every finished step when stopped, and leaves no reply unanswered", async () => {
  const whole = await run({ moves: 6, coverage: 0.9 });
  for (let calls = 1; calls < 30; calls += 1) {
    const controller = new AbortController();
    let left = calls;
    const plan = await run({ moves: 6, coverage: 0.9 }, {
      signal: controller.signal,
      onEvent: event => { if (event.type === "search" && --left === 0) controller.abort(); },
    });
    expect(plan.changes).toEqual(whole.changes.slice(0, plan.changes.length));
    expect(plan.addedCount).toBe(plan.changes.length);
    const answered = new Set(plan.changes.map(change => change.parentRef));
    for (const change of plan.changes) if (change.moveUci !== "answer") expect(answered).toContain(change.tempId);
    if (calls === 29) expect(plan.addedCount).toBeGreaterThan(12);
  }
});

it("still fails when a search breaks without a stop", async () => {
  await expect(run({ moves: 6, coverage: 0 }, { engine: { candidates: async () => { throw new Error("engine died"); } } }))
    .rejects.toThrow("engine died");
});

it("never plans more changes than the server takes", async () => {
  const plan = await run({ moves: 40, coverage: 1 });
  expect(plan.changes.length).toBeGreaterThan(1500);
  expect(plan.changes.length).toBeLessThanOrEqual(MAX_PLAN_CHANGES);
  expect(line(plan)).toHaveLength(80);
});

it("emits saved metadata changes in plan order", async () => {
  const events = [];
  const plan = await run({ moves: 2, coverage: 0 }, {
    existingSubtree: { id: "root", fen: "black:root", children: [
      { id: "saved", fen: "white:best", move_uci: "best", source: SOURCE.GENERATED_MAIA3, is_mainline: true, children: [
        { id: "prepared", fen: "black:answer", move_uci: "answer", source: SOURCE.MANUAL, is_mainline: true },
      ] },
    ] },
    maia: { predictions: async fen => fen === "black:root"
      ? [{ move_uci: "best", probability: 0.8 }, { move_uci: "popular", probability: 0.2 }]
      : [{ move_uci: "other", probability: 1 }] },
    onEvent: event => { if (event.type === "change") events.push(event.change); },
  });
  expect(events).toEqual(plan.changes);
  expect(plan.changes[0]).toMatchObject({ action: "updated", nodeId: "saved", maiaProbability: 0.8 });
  expect(plan.changes[1]).toMatchObject({ action: "planned_add", parentRef: "prepared" });
  expect(plan.addedCount).toBe(2);
});
