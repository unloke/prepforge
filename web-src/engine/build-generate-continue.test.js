// Build anchors Generate on the end of the selected position's main line, so a
// prepared line keeps growing each time Generate runs.
import { describe, expect, it } from "vitest";
import { createChessAdapter, runBrowserBuildGenerate } from "./build-generate-runner.js";
import { mainlineEnd } from "../build-tree.js";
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
  it("continues a prepared line from its last move, so Generate run again keeps extending it", async () => {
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
      build: { ...build, nodes }, maiaRating: 1500, coverageTarget: 0.7,
      createEngine: () => fakeEngineProvider(pvs), createMaia: () => fakeMaiaProvider(reads),
      isEngineAvailable: () => true,
    };
    // Measured from the start, the line already covers its first two moves.
    expect((await runBrowserBuildGenerate({ ...options, rootNodeId: "anchor" })).changes).toEqual([]);
    // Build anchors Generate on the end of the line instead, and the line grows.
    const anchor = mainlineEnd({ revision: 1, nodes }, "anchor");
    expect(anchor).toBe(leaf.id);
    const plan = await runBrowserBuildGenerate({ ...options, rootNodeId: anchor });
    expect(plan.changes.slice(0, 2)).toMatchObject([
      { action: "planned_add", parentRef: leaf.id, moveUci: "a7a6", intendedMainline: true },
      { action: "planned_add", moveUci: "b5a4", intendedMainline: true },
    ]);
  });
});
