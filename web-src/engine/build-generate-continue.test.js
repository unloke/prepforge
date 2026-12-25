// Generate runs from the selected position: the line it already has counts
// toward the depth asked for, and grows on from its last move.
import { describe, expect, it } from "vitest";
import { createChessAdapter, runBrowserBuildGenerate } from "./build-generate-runner.js";
import { pv, fakeEngineProvider, fakeMaiaProvider } from "./generation-providers.fixture.js";

const START_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
const build = {
  color: "white",
  repertoire_id: "r1",
  nodes: [
    { id: "anchor", parent_id: null, depth: 0, fen: START_FEN, side_to_move: "white", uci: null, source: "manual", is_mainline: true, is_prepared: false },
  ],
};

describe("Generate on a prepared line", () => {
  it("extends a prepared line past its last move once more depth is asked for", async () => {
    const chess = createChessAdapter();
    const line = ["e2e4", "e7e5", "g1f3", "b8c6", "f1b5"];
    const nodes = [...build.nodes];
    for (const [index, move] of line.entries()) {
      const parent = nodes.at(-1);
      nodes.push({ id: String(index), parent_id: parent.id, depth: index + 1, uci: move,
        fen: chess.applyUci(parent.fen, move).fenAfter, is_prepared: !(index % 2), is_mainline: true });
    }
    const leaf = nodes.at(-1);
    const afterA6 = chess.applyUci(leaf.fen, "a7a6").fenAfter;
    const afterBa4 = chess.applyUci(afterA6, "b5a4").fenAfter;
    const pvs = { [leaf.fen]: [pv(1, ["a7a6"], 20)], [afterA6]: [pv(1, ["b5a4"], 25)], [afterBa4]: [pv(1, ["g8f6"], 20)] };
    const reads = { [leaf.fen]: [{ move_uci: "a7a6", probability: 0.95 }], [afterBa4]: [{ move_uci: "g8f6", probability: 0.95 }] };
    const options = {
      build: { ...build, nodes }, rootNodeId: "anchor", maiaRating: 1500, coverage: 0,
      createEngine: () => fakeEngineProvider(pvs), createMaia: () => fakeMaiaProvider(reads),
      isEngineAvailable: () => true,
    };
    expect((await runBrowserBuildGenerate({ ...options, moves: 3 })).addedCount).toBe(0);
    const plan = await runBrowserBuildGenerate({ ...options, moves: 4 });
    expect(plan.changes.filter((c) => c.action === "planned_add")).toMatchObject([
      { action: "planned_add", parentRef: leaf.id, moveUci: "a7a6", intendedMainline: true },
      { action: "planned_add", moveUci: "b5a4", intendedMainline: true },
    ]);
  });
});
