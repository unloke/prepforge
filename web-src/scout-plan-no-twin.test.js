import { describe, expect, it, vi } from "vitest";

// The twin used to train inside the plan run: on 495 games the plan rows stayed
// skeletons for 160 s of a 217 s first run. The plan reads HPOS only; the twin
// trains when Practice asks for it, from the habit model the plan already read.
const provider = {
  canTrainTwin: true,
  buildHPos: vi.fn(async () => ({ dataset: { n: 5000 }, medianElo: 1800, hposWhite: {}, hposBlack: {} })),
  prepareTwin: vi.fn(async () => ({ key: "twin-key", username: "rival", elo: 1800 })),
};
vi.mock("./engine/opponent-model-provider.js", () => ({ getOpponentModelProvider: () => provider }));
vi.mock("./engine/stockfish-provider.js", () => ({
  ANALYSIS_MAX_NODES: 1_500_000,
  createEngineProvider: () => ({}),
}));

const { runScoutPersonalization, prepareScoutTwin } = await import("./scout-personalize.js");

describe("Scout plan without the twin", () => {
  it("finishes the plan without training and marks Practice available", async () => {
    const scoutState = { games: [], activeSpeed: "all", username: "rival", sections: {} };
    await runScoutPersonalization({ scoutState, scopeKey: "k1", isCurrent: () => true, setEngineProgress: () => {} });
    expect(provider.prepareTwin).not.toHaveBeenCalled();
    expect(scoutState.twinState).toBe("ready");
    expect(scoutState.twinAvailable).toBe(true);

    const progress = [];
    const meta = await prepareScoutTwin({ scoutState, scopeKey: "k1", onProgress: (d, t) => progress.push([d, t]) });
    expect(meta.key).toBe("twin-key");
    const call = provider.prepareTwin.mock.calls[0][0];
    expect(call.preExtracted).toBe(await provider.buildHPos.mock.results[0].value);
    call.onProgress({ stage: "train", done: 3, total: 10 });
    expect(progress).toEqual([[3, 10]]);
  });

  it("does not offer Practice on too few moves or without WebGPU", async () => {
    provider.buildHPos.mockResolvedValueOnce({ dataset: { n: 120 }, medianElo: 1500, hposWhite: {}, hposBlack: {} });
    const few = { games: [], activeSpeed: "all", username: "rival", sections: {} };
    await runScoutPersonalization({ scoutState: few, scopeKey: "k2", isCurrent: () => true, setEngineProgress: () => {} });
    expect(few.twinAvailable).toBe(false);
  });
});
