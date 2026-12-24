import { afterEach, expect, it, vi } from "vitest";
import { Chess } from "chess.js";
import { previewCoverageReplies } from "./coverage-replies.js";
import { createEngineProvider } from "../engine/stockfish-provider.js";

vi.mock("../engine/compute-budget.js", () => ({ stockfishBudget: { snapshot: () => ({ limit: 2 }) } }));
vi.mock("../engine/stockfish-provider.js", () => ({
  createEngineProvider: vi.fn(() => ({ close: vi.fn() })),
}));

afterEach(() => vi.unstubAllGlobals());

it("previews in parallel within budget and applies only selected rows while current", async () => {
  vi.stubGlobal("document", { getElementById: () => null });
  const fen = new Chess().fen();
  const gaps = ["e2e4", "d2d4", "c2c4"].map(moveUci => ({ nodeId: "r", fen, moveUci, scopeId: "r" }));
  const build = { repertoire_id: "rep", color: "black", nodes: [{ id: "base", depth: 0, fen }, { id: "r", parent_id: "base", depth: 1, fen }] };
  let active = 0, peak = 0, valid = true;
  const generate = async ({ rootNodeId }) => {
    peak = Math.max(peak, ++active);
    await Promise.resolve();
    active--;
    return { changes: [{ action: "planned_add", tempId: "tmp-1", parentRef: rootNodeId, moveUci: "g8f6" }] };
  };
  const postBuildWrite = vi.fn(async () => ({ id_map: { "tmp-coverage-0-1": "saved" } }));
  const trainRepertoire = vi.fn();
  const preview = await previewCoverageReplies(gaps, { isValid: () => valid }, {
    isBuildReadOnly: () => false, isBrowserEngineAvailable: () => true,
    notices: { isBusy: () => false, startJob: vi.fn(), updateJob: vi.fn(), completeJob: vi.fn() },
    hardFlushBuild: vi.fn(), captureBuildContext: () => () => true, getBuild: () => build,
    effectiveMaiaRating: () => 1700, effectiveStockfishDepth: () => 10,
    getGenerator: () => ({ runBrowserBuildGenerate: generate }), getProvider: vi.fn(),
    postBuildWrite, hydrateBuild: vi.fn(), trainRepertoire,
  });
  expect(peak).toBe(2);
  expect(createEngineProvider).toHaveBeenCalledTimes(2);
  for (const engine of createEngineProvider.mock.results) expect(engine.value.close).toHaveBeenCalledOnce();
  expect(postBuildWrite).not.toHaveBeenCalled();
  const selection = preview.ready.filter(row => row.gap === gaps[1]);
  await preview.save(selection, true);
  expect(postBuildWrite.mock.calls[0][1]).toMatchObject({ root_node_id: "r", plan: { rootNodeId: "r" } });
  expect(postBuildWrite.mock.calls[0][1].plan.changes.map(c => c.moveUci)).toEqual(["d2d4", "g8f6"]);
  expect(trainRepertoire).toHaveBeenCalledWith("rep", { targetNodeIds: ["saved"], fresh: true, onlyTargetNodes: true });
  valid = false;
  await expect(preview.save(selection, false)).rejects.toThrow(/changed/);
  expect(postBuildWrite).toHaveBeenCalledOnce();
});
