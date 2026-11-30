import { expect, it } from "vitest";
import { generateBuildPlan, SOURCE } from "./build-generator.js";

const policies = {
  root: [["popular", 0.65], ["best", 0.35]],
};

function run(budget, overrides = {}) {
  return generateBuildPlan({
    budget,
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

it("ranks opponent replies using the hybrid policy and keeps original Maia probabilities", async () => {
  const plan = await run(3);
  expect(plan.changes.map(change => change.moveUci)).toEqual(["popular", "answer", "best", "answer", "other", "answer"]);
  expect(plan.changes[2]).toMatchObject({ source: SOURCE.GENERATED_STOCKFISH, maiaProbability: 0.35 });
  expect(plan.changes[4].parentRef).toBe(plan.changes[1].tempId);
});

it("larger preparation sizes extend the same preview prefix with complete reply-answer pairs", async () => {
  const events = [];
  const small = await run(4, { onEvent: event => {
    if (event.type === "change") events.push(event.change);
  } });
  const large = await run(1000);
  expect(events).toEqual(small.changes);
  expect(small.changes).toEqual(large.changes.slice(0, 8));
  expect(large.addedCount).toBe(2000);
  for (let index = 0; index < large.changes.length; index += 2) {
    expect(large.changes[index + 1].parentRef).toBe(large.changes[index].tempId);
  }
});

it("stops at 24 plies from the anchor when one line dominates", async () => {
  const plan = await run(32, { maia: { predictions: async () => [{ move_uci: "best", probability: 1 }] } });
  expect(plan.addedCount).toBe(24);
});

it("emits saved metadata changes in plan order without charging them to the budget", async () => {
  const events = [];
  const plan = await run(1, {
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
