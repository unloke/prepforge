import { expect, it } from "vitest";
import { generateBuildPlan, SOURCE } from "./build-generator.js";

it("streams every change kind in exactly plan order", async () => {
  const events = [];
  const plan = await generateBuildPlan({
    repertoireColor: "white", rootNodeId: "root", plyDepth: 1,
    existingSubtree: { id: "root", fen: "black", children: [
      { id: "old", fen: "white", move_uci: "a7a6", source: SOURCE.GENERATED_MAIA3,
        is_mainline: true, children: [] },
      { id: "best", fen: "white", move_uci: "e7e5", source: SOURCE.GENERATED_MAIA3,
        is_mainline: false, children: [] },
    ] },
    chess: { sideToMove: (fen) => fen, applyUci: () => ({ fenAfter: "white" }) },
    engine: { candidates: async () => [{ moveUci: "e7e5", evaluation: { score_cp: 0 } }] },
    maia: { predictions: async () => [{ move_uci: "c7c5", probability: 0.4 }, { move_uci: "e7e5", probability: 0.3 }] },
    onEvent: (event) => { if (event.type === "change") events.push(event.change); },
  });
  expect(events).toEqual(plan.changes);
  expect(events.map((change) => change.action).sort()).toEqual(["planned_add", "updated"]);
});

const alternatingPositions = {
  repertoireColor: "white",
  rootNodeId: "anchor",
  rootFen: "black",
  chess: {
    sideToMove: (fen) => fen,
    applyUci: (fen) => ({ fenAfter: fen === "black" ? "white" : "black" }),
  },
  engine: { candidates: async (fen) => [{ moveUci: fen === "white" ? "answer" : "best" }] },
};

it("previews the main line first, then prioritizes the most reachable alternatives", async () => {
  const paths = new Map([["anchor", ""]]);
  let opponentSearches = 0;
  await generateBuildPlan({
    ...alternatingPositions,
    plyDepth: 4,
    maia: { predictions: async () => opponentSearches++ === 0
      ? [{ move_uci: "alternative", probability: 0.65 }, { move_uci: "best", probability: 0.35 }]
      : [{ move_uci: "other", probability: 0.8 }, { move_uci: "best", probability: 0.2 }] },
    onEvent: (event) => {
      if (event.type !== "change") return;
      const { tempId, parentRef, moveUci } = event.change;
      paths.set(tempId, paths.get(parentRef) + "/" + moveUci);
    },
  });
  expect([...paths.values()]).toEqual([
    "", "/best", "/best/answer", "/best/answer/best", "/best/answer/best/answer",
    "/alternative", "/alternative/answer", "/alternative/answer/best", "/alternative/answer/best/answer",
    "/alternative/answer/other", "/alternative/answer/other/answer", "/best/answer/other", "/best/answer/other/answer",
  ]);
});

it("streams every eligible move when the plan exceeds 2000 moves", async () => {
  let additions = 0;
  const plan = await generateBuildPlan({
    ...alternatingPositions,
    plyDepth: 12,
    minBranchReach: 0.001,
    maia: { predictions: async () => [
      { move_uci: "best", probability: 0.34 },
      { move_uci: "left", probability: 0.33 },
      { move_uci: "right", probability: 0.33 },
    ] },
    onEvent: (event) => { if (event.type === "change") additions++; },
  });
  expect(plan.addedCount).toBe(2184); // Six opponent turns, with three replies each and one answer per reply.
  expect(additions).toBe(plan.addedCount);
});

it("admits a common reply on a reachable sideline and drops a locally common reply on a rare mainline", async () => {
  let opponentSearches = 0;
  const maia = { predictions: async () => opponentSearches++ === 0
    ? [{ move_uci: "alternative", probability: 0.5 }, { move_uci: "best", probability: 0.05 }]
    : [{ move_uci: "reply", probability: 0.25 }, { move_uci: "best", probability: 0.12 }] };
  const paths = new Map([["anchor", ""]]);
  const plan = await generateBuildPlan({
    ...alternatingPositions,
    plyDepth: 4,
    minBranchReach: 0.1,
    maia,
  });
  for (const { tempId, parentRef, moveUci } of plan.changes) {
    paths.set(tempId, paths.get(parentRef) + "/" + moveUci);
  }
  expect([...paths.values()]).toEqual([
    "", "/best", "/best/answer", "/best/answer/best", "/best/answer/best/answer",
    "/alternative", "/alternative/answer", "/alternative/answer/best", "/alternative/answer/best/answer",
    "/alternative/answer/reply", "/alternative/answer/reply/answer",
  ]);
});

it.each([6, 10])("extends an admitted sideline through %i own moves at the same reach cutoff", async (depth) => {
  const plan = await generateBuildPlan({
    ...alternatingPositions,
    plyDepth: 2 * depth,
    minBranchReach: 0.05,
    maia: { predictions: async () => [{ move_uci: "best", probability: 0.5 }, { move_uci: "alternative", probability: 0.4 }] },
  });
  const paths = new Map([["anchor", ""]]);
  for (const { tempId, parentRef, moveUci } of plan.changes) {
    paths.set(tempId, paths.get(parentRef) + "/" + moveUci);
  }
  expect([...paths.values()]).toContain("/alternative/answer" + "/best/answer".repeat(depth - 1));
});
