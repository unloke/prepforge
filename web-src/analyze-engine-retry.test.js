import { parsePgn } from "./analyze-pgn.js";
import { sameLines } from "./analyze-node-path.js";
import { doubtfulPositions } from "./analyze-live-grades.js";
import { startReviewArchive } from "./analyze-saved-run.js";
import { prepareReview } from "./local-review.js";
import { leftOutNote } from "./plural.js";
import { expect, it, vi } from "vitest";
import { appSource } from "./test-app-source.js";
import { createEngineProfileManager, CRASH_KEY } from "./engine/engine-profile.js";
import { createPositionAnalysisStore } from "./engine/position-analysis-store.js";
import { analyzeGamePositions } from "./engine/game-analyzer.js";
import { asSlices } from "./state/as-slices.fixture.js";

const source = appSource();
const start = source.indexOf("async function runAnalysis(");
const code = source.slice(start, source.indexOf("function renderImportPicker(", start));
const positions = [
  "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
  "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1",
];

function fixture({ fail = (_net, fen, workers) => workers === 2 && fen === positions[1], cancel = false, save, assess, score = () => 25, best = "e2e4" } = {}) {
  const data = new Map();
  const manager = createEngineProfileManager({ assetState: () => ({ phase: "ready" }), beginSession: () => () => {},
    // A real desktop reports both signals; the no-memory-signal (phone-safe) case
    // has its own test in engine-profile.test.js.
    device: () => ({ hardwareConcurrency: 8, deviceMemory: 8 }),
    subscribeAsset: () => () => {}, storage: () => ({ getItem: k => data.get(k) ?? null,
    setItem: (k, v) => data.set(k, v), removeItem: k => data.delete(k) }) });
  manager.setEngineProfile({ net: "big", workers: 2 });
  const searches = [], limits = [];
  const createProvider = ({ net }) => {
    let snapshot;
    const read = async ({ fen, depth, nodes }) => {
      searches.push([net, fen]);
      limits.push([depth, nodes]);
      if (fail(net, fen, manager.engineProfile().workers)) throw new Error("Aborted(OOM)");
      snapshot = { running: false, fen, current_depth: depth,
        pvs: [{ score_cp: score(fen, depth), mate_in: null, pv_uci: [best] }] };
    };
    return { open: read, update: read, snapshot: () => snapshot, close: async () => {} };
  };
  const store = createPositionAnalysisStore({ createProvider,
    analyzeFn: options => analyzeGamePositions({ ...options, concurrency: 1, createProvider }) });
  manager.subscribeEngineProfile(() => store.clear());
  const engineIdentity = (net = manager.engineProfile().net) => `sf-${net}`;
  const button = { disabled: false };
  const kept = { reads: new Map(), add: vi.fn(), end: vi.fn(async () => {}) };
  const keepRun = vi.fn(async () => kept);
  const deps = {
    isBrowserEngineAvailable: () => true, reviewGame: vi.fn(() => ({ moves: [], quality: { maia: {} } })),
    document: { getElementById: id => id === "pgn-input" ? { value: "1. e4" } : button },
    notices: { isBusy: () => false, queueJob: () => false, startJob: vi.fn(job => { if (cancel) job.onCancel(); }),
      updateJob: vi.fn(), lockJob: vi.fn(), completeJob: vi.fn(), cancelJob: vi.fn(), failJob: vi.fn() },
    invalidateAnalysisSource: () => 1, analysisRecallSeq: 1, currentOwnerId: () => "owner", ...asSlices({}), 
    hideAnalysisHandoff: vi.fn(), loadPgnIntoAnalyze: async () => true, engineLifecycleMark: vi.fn(() => 0),
    prepareReview, leftOutNote, effectiveStockfishDepth: () => 12, postJson: vi.fn(async path => path === "/api/analyze/prepare"
      ? { game_id: "game", pgn: "1. e4", positions, depth: 12, brilliant: { enabled: !!assess }, moves: [{}] } : (save ? save() : { moves: [] })),
    renderImportPicker: vi.fn(), maiaAnalysisEnabled: () => !!assess, isHandheld: () => true,
    getSharedMaia3Provider: () => ({ warmup: async () => {}, subscribeInitProgress: () => () => {} }),
    effectiveMaiaRating: () => 1500,
    _coachReady: Promise.resolve({ createBrilliantAssessor: options => ({
      push: vi.fn(), finish: evals => assess(options, store, evals),
    }) }),
    analysisStore: async () => store, ensureAnalyzeView: async () => ({ liveEvalChart: () => vi.fn() }),
    createEngineAnalysisRun: manager.createEngineAnalysisRun, readyForRun: manager.readyForRun,
    parsePgn, sameLines, keepRun, doubtfulPositions, ANALYSIS_MAX_NODES: 100, renderInstantCoach: vi.fn(),
    engineIdentity, startReviewArchive, api: vi.fn(),
    saveCheckpoint: vi.fn(async () => true), finishAnalyzeCheckpoint: vi.fn(async () => {}),
    refreshAnalysisHistoryIfOpen: vi.fn(), resetAnalysisVariations: vi.fn(), showAnalysisPly: vi.fn(),
    rebuildAnalysisVariations: vi.fn(async () => true),
    selectedNodePath: () => "root", ANALYSIS_ROOT_PATH: "root", selectAnalysisNodePath: vi.fn(async () => true),
    renderAnalysis: vi.fn(), activeViewName: () => "analyze", revealAnalysisResults: vi.fn(), updateAnalysisHandoff: vi.fn(),
    appState: { signedIn: true }, isAuthError: () => false, setStatusError: vi.fn(), showAnalysisRetrySave: vi.fn(),
    setCoachProse: vi.fn(),
  };
  const run = new Function(...Object.keys(deps), `${code}\nreturn runAnalysis;`)(...Object.values(deps));
  return { run, deps, kept, manager, data, searches, limits, button, store };
}

it("retries a whole-game engine failure using finished positions on the same net", async () => {
  const f = fixture();
  await f.run();
  expect(f.searches).toEqual([["big", positions[0]], ["big", positions[1]], ["big", positions[1]]]);
  expect(f.deps.saveCheckpoint).toHaveBeenCalledWith(expect.objectContaining({ engine: "sf-big", evals: expect.any(Array) }));
  expect(f.deps.postJson).toHaveBeenCalledWith("/api/analyze/save", expect.objectContaining({ engine: "sf-big" }));
  expect(f.deps.notices.completeJob).toHaveBeenCalled();
  expect(f.deps.notices.failJob).not.toHaveBeenCalled();
  expect(f.data.has(CRASH_KEY)).toBe(false);
  expect(f.button.disabled).toBe(false);
});

it("starts from the positions an earlier run of the game kept, and keeps each new one", async () => {
  const f = fixture({ fail: () => false });
  f.kept.reads.set(positions[0], { score_cp: 30, mate_in: null, pv: [], depth: 9, target: 12, engine: "sf-big" });
  await f.run();
  expect(f.deps.keepRun).toHaveBeenCalledWith(expect.objectContaining({ ownerId: "owner", pgn: "1. e4", mode: "single", depth: 12 }));
  expect(f.searches).toEqual([["big", positions[1]]]);
  expect(f.kept.add).toHaveBeenCalledWith(positions[1], expect.objectContaining({ score_cp: 25 }), "sf-big");
  expect(f.kept.end).toHaveBeenCalledExactlyOnceWith("done");
});

it("looks a second time, deeper, at a move that comes out just short of a mistake", async () => {
  // 1.e4 costs 9 points of win chance at first and 14 when the engine looks longer.
  const f = fixture({ fail: () => false, best: "d2d4", score: (fen, depth) => fen === positions[0] ? 25 : depth > 12 ? -130 : -75 });
  f.deps.reviewGame.mockReturnValue({ moves: [], quality: { maia: {} } });
  await f.run();
  expect(f.searches.map(([, fen]) => fen)).toEqual([...positions, ...positions]);
  expect(f.limits.map(([depth]) => depth)).toEqual([12, 12, 15, 15]);
  expect(f.limits[3][1]).toBe(200);
  expect(f.deps.reviewGame.mock.calls[0][1].get(positions[1])).toMatchObject({ score_cp: -130, depth: 15 });
  expect(f.kept.add).toHaveBeenLastCalledWith(positions[1], expect.objectContaining({ depth: 15 }), "sf-big", 15);
});

it("renders before a slow single-game import and uses its id to save", async () => {
  const f = fixture({ fail: () => false });
  let finish;
  f.deps.postJson.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const running = f.run();
  await vi.waitFor(() => expect(f.deps.renderAnalysis).toHaveBeenCalled());
  expect(f.searches).toHaveLength(2);
  expect(f.deps.postJson).toHaveBeenCalledTimes(1);
  finish({ game_id: "late" });
  await running;
  expect(f.deps.postJson).toHaveBeenLastCalledWith("/api/analyze/save", expect.objectContaining({ game_id: "late" }));
  expect(f.deps.renderAnalysis.mock.calls[0][0].game_id).toBe("late");
});

it("keeps the whole-analysis guard after the engine pass until save/render ends", async () => {
  let resolveSave;
  const save = new Promise(resolve => { resolveSave = resolve; });
  const f = fixture({ fail: () => false, save: () => save });
  const running = f.run();
  // A deferred save gives an observable boundary after all engine work completed.
  await vi.waitFor(() => expect(f.deps.saveCheckpoint).toHaveBeenCalledTimes(1));
  expect(JSON.parse(f.data.get(CRASH_KEY))).toMatchObject({ net: "big", workers: 2 });
  expect(f.store.passing).toBe(true);
  expect(f.deps.engineLifecycleMark).toHaveBeenCalledWith("analyze-save-start", expect.any(Number));
  resolveSave({ moves: [] });
  await running;
  expect(f.store.passing).toBe(false);
  expect(f.data.has(CRASH_KEY)).toBe(false);
  expect(f.deps.engineLifecycleMark.mock.calls.map(([phase]) => phase)).toEqual(expect.arrayContaining([
    "analyze-checkpoint-start", "analyze-checkpoint-done", "analyze-save-response", "analyze-render-start",
  ]));
});

it("releases the pass feed and guard when cloud persistence fails", async () => {
  const f = fixture({ fail: () => false, save: () => { throw new Error("offline"); } });
  await f.run();
  expect(f.store.passing).toBe(false);
  expect(f.data.has(CRASH_KEY)).toBe(false);
  expect(f.deps.revealAnalysisResults).toHaveBeenCalled();
  expect(f.deps.showAnalysisRetrySave).toHaveBeenCalledWith(expect.objectContaining({ gameId: "game" }), expect.objectContaining({ message: "offline" }));
});

it("keeps the pass feed through a phone's Maia work and every follow-up", async () => {
  const f = fixture({ fail: () => false, assess: async (options, store) => {
    expect(store.passing).toBe(true);
    await options.analyzeFn({ positions, depth: 12, multipv: 3 });
    expect(store.passing).toBe(true);
    return [];
  } });
  await f.run();
  expect(f.deps.notices.completeJob).toHaveBeenCalled();
  expect(f.deps.notices.failJob).not.toHaveBeenCalled();
  expect(f.store.passing).toBe(false);
  expect(f.data.has(CRASH_KEY)).toBe(false);
});

it.each([false, true])("ends the analysis guard on a second failure or clean cancel (cancel=%s)", async cancel => {
  const f = fixture({ fail: () => true, cancel });
  await f.run();
  expect(f.searches).toHaveLength(cancel ? 0 : 2);
  expect(cancel ? f.deps.notices.cancelJob : f.deps.notices.failJob).toHaveBeenCalled();
  // A reload goes on with a review whose engine died, never with one the reader stopped.
  expect(f.kept.end).toHaveBeenCalledExactlyOnceWith(cancel ? "stopped" : "interrupted");
  if (!cancel) expect(f.deps.setCoachProse).toHaveBeenCalledWith(
    "The analysis failed: The engine stopped twice. Reload the page to go on.", "danger", "error");
  expect(f.deps.saveCheckpoint).not.toHaveBeenCalled();
  expect(f.data.has(CRASH_KEY)).toBe(false);
  expect(f.button.disabled).toBe(false);
});
