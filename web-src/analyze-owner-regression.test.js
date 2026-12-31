import { parsePgn } from "./analyze-pgn.js";
import { sameLines } from "./analyze-node-path.js";
import { doubtfulPositions } from "./analyze-live-grades.js";
import { startReviewArchive } from "./analyze-saved-run.js";
import { prepareReview } from "./local-review.js";
import { leftOutNote } from "./plural.js";
import { expect, it, vi } from "vitest";
import { appSource } from "./test-app-source.js";
import { asSlices } from "./state/as-slices.fixture.js";

const source = appSource();

it("the live chart enters Maia loading while warmup is still pending", async () => {
  let resolve;
  const maiaReady = new Promise((done) => { resolve = done; });
  const live = { phase: vi.fn() };
  const start = source.indexOf('    engineLifecycleMark("analyze-stockfish-done"');
  const end = source.indexOf("    // Browser Maia pass", start);
  const run = new Function("live", "maiaReady", "wantsMaia", "overlapMaia", "engineLifecycleMark", "tAnalyze",
    `return (async () => { ${source.slice(start, end)} })();`);
  const pending = run(live, maiaReady, true, true, vi.fn(), 0);
  expect(live.phase).toHaveBeenCalledWith("maia-load");
  resolve();
  await pending;
});

// A phone runs Maia's init only once the Stockfish pass has closed its workers:
// both at once is what the OS killed the tab for after a Detect.
it("a phone starts Maia only after the Stockfish pass", async () => {
  expect(source).toMatch(/const handheld = wantsMaia && isHandheld\(/);
  expect(source).toMatch(/const overlapMaia = wantsMaia && !handheld;/);
  // Its trap and gap searches run beside Maia, on one heap.
  expect(source).toMatch(/analyzeFn: \(o\) => store\.analyzeGame\(\{ \.\.\.o, engineRun, \.\.\.\(handheld \? \{ concurrency: 1 \} : \{\}\) \}\)/);
  expect(source).toMatch(/let maiaReady = overlapMaia \? getSharedMaia3Provider\(\)\.warmup\(\) : null;/);
  expect(source).toMatch(/let assessorReady = overlapMaia \? startAssessor\(\) : null;/);
  const start = source.indexOf('    engineLifecycleMark("analyze-stockfish-done"');
  const end = source.indexOf("    // Browser Maia pass", start);
  const warmup = vi.fn(() => Promise.resolve());
  const startAssessor = vi.fn(() => Promise.resolve(null));
  const run = new Function("live", "maiaReady", "assessorReady", "wantsMaia", "overlapMaia", "engineLifecycleMark", "tAnalyze",
    "getSharedMaia3Provider", "startAssessor",
    `return (async () => { ${source.slice(start, end)} })();`);
  await run({ phase: vi.fn() }, null, null, true, false, vi.fn(), 0, () => ({ warmup }), startAssessor);
  expect(warmup).toHaveBeenCalledTimes(1);
  expect(startAssessor).toHaveBeenCalledTimes(1);
});
function attachFinish(deps) {
  const start = source.indexOf("async function finishAnalyzeCheckpoint(");
  const finish = source.slice(start, source.indexOf("\n}\n", start) + 2);
  const helpers = { ...deps, markCheckpointSaved: vi.fn(), refreshAnalyzeRecovery: vi.fn() };
  deps.finishAnalyzeCheckpoint = new Function(...Object.keys(helpers), `return (${finish});`)(...Object.values(helpers));
}
const fnText = (marker) => { const start = source.indexOf(marker); return source.slice(start, source.indexOf("\n}\n", start) + 2); };
const code = `${fnText("function classifyPositions(")}\n${source.slice(source.indexOf("async function retryAnalyzeSave()"), source.indexOf("\nfunction hideAnalysisResults("))}`;

it("Retry save cannot replay a previous owner's in-memory checkpoint", async () => {
  const deps = {
    ...asSlices({ analysisUnsavedCheckpoint: { ownerId: "alice", gameId: "private-game" } }), 
    currentOwnerId: () => "bob", loadCheckpoint: () => null,
    hideAnalysisRetrySave: vi.fn(), invalidateAnalysisSource: () => 0,
    document: { getElementById: () => null }, evalMapFrom: () => new Map(),
    postJson: vi.fn(async () => ({})), clearCheckpoint: vi.fn(),
    refreshAnalysisHistoryIfOpen: vi.fn(), persistAnalysisSession: vi.fn(async () => {}), syncWorkspaceUrl: vi.fn(), analysisRecallSeq: 1,
    isAuthError: () => false, showAnalysisRetrySave: vi.fn(),
  };
  attachFinish(deps);
  const run = new Function(...Object.keys(deps), `${code}\nreturn retryAnalyzeSave;`)(...Object.values(deps));
  await run();
  expect(deps.postJson).not.toHaveBeenCalled();
});

it("a save response after switching accounts cannot paint or clear the new owner's work", async () => {
  let owner = "alice";
  let resolve;
  const response = new Promise((done) => { resolve = done; });
  const checkpoint = { ownerId: "alice", gameId: "alice-game", positions: [] };
  const deps = {
    ...asSlices({ analysisUnsavedCheckpoint: checkpoint }), currentOwnerId: () => owner,
    loadCheckpoint: () => null, hideAnalysisRetrySave: vi.fn(), invalidateAnalysisSource: () => 1,
    document: { getElementById: () => null }, evalMapFrom: () => new Map(),
    postJson: vi.fn(() => response), clearCheckpoint: vi.fn(),
    refreshAnalysisHistoryIfOpen: vi.fn(), persistAnalysisSession: vi.fn(async () => {}), syncWorkspaceUrl: vi.fn(), analysisRecallSeq: 1,
    isAuthError: () => false, showAnalysisRetrySave: vi.fn(),
  };
  attachFinish(deps);
  const run = new Function(...Object.keys(deps), `${code}\nreturn retryAnalyzeSave;`)(...Object.values(deps));
  const pending = run();
  owner = "bob";
  const bobCheckpoint = { ownerId: "bob", gameId: "bob-game" };
  deps.analysisState.analysisUnsavedCheckpoint = bobCheckpoint;
  resolve({ game_id: "alice-game" });
  await pending;
  expect(deps.clearCheckpoint).toHaveBeenCalledWith("alice-game", "alice", undefined);
  expect(deps.analysisState.analysisUnsavedCheckpoint).toBe(bobCheckpoint);
  expect(deps.analysisState.analysis).toBeUndefined();
  expect(deps.hideAnalysisRetrySave).not.toHaveBeenCalled();
});

it.each(["owner", "game"])("drops a queued review after changing the %s", async (change) => {
  let owner = "alice";
  const input = { value: "1. e4" };
  const queueJob = vi.fn(() => true);
  const deps = {
    appState: { signedIn: true }, notices: { queueJob }, currentOwnerId: () => owner,
    isBrowserEngineAvailable: () => true, document: { getElementById: () => input },
  };
  const start = source.indexOf("async function runAnalysis(");
  const code = source.slice(start, source.indexOf("function renderImportPicker(", start));
  const run = new Function(...Object.keys(deps), `${code}\nreturn runAnalysis;`)(...Object.values(deps));
  await run();
  if (change === "owner") owner = "bob";
  else input.value = "1. d4";
  await queueJob.mock.calls[0][1]();
  expect(queueJob).toHaveBeenCalledTimes(1);
});

it("switching accounts during save releases the analysis job without repainting", async () => {
  let owner = "alice";
  let busy = false;
  const bobAnalysis = { game_id: "bob-game" };
  const appState = {};
  const notices = {
    isBusy: () => busy, queueJob: () => false, startJob: vi.fn(() => { busy = true; }),
    updateJob: vi.fn(), lockJob: vi.fn(),
    cancelJob: vi.fn(() => { busy = false; }), failJob: vi.fn(), completeJob: vi.fn(),
  };
  const deps = {
    ...asSlices(appState), ensureSession: async () => true, notices, currentOwnerId: () => owner,
    isBrowserEngineAvailable: () => true, ENGINE_ID: "sf-test", reviewGame: () => ({ moves: [], quality: { maia: {} } }),
    document: { getElementById: (id) => id === "pgn-input" ? { value: "1. e4" } : null },
    invalidateAnalysisSource: () => 1, analysisRecallSeq: 1,
    hideAnalysisHandoff: vi.fn(), loadPgnIntoAnalyze: async () => true,
    engineLifecycleMark: vi.fn(), renderImportPicker: vi.fn(), maiaAnalysisEnabled: () => false,
    analysisStore: async () => ({ passStart: () => () => {}, analyzeGame: async () => new Map([["fen", { score_cp: 0 }]]) }),
    prepareReview, leftOutNote, effectiveStockfishDepth: () => 12,
    createEngineAnalysisRun: () => ({ profile: () => ({ net: "big" }), done: vi.fn() }),
    readyForRun: async () => {}, parsePgn, sameLines, doubtfulPositions, ANALYSIS_MAX_NODES: 100, renderInstantCoach: vi.fn(), keepRun: async () => ({ reads: new Map(), add: vi.fn(), end: vi.fn(async () => {}) }),
    engineIdentity: () => "sf-test", startReviewArchive, api: vi.fn(),
    ensureAnalyzeView: async () => ({ liveEvalChart: () => () => {} }),
    engineModule: { analyzeGamePositions: async () => new Map([["fen", { score_cp: 0 }]]) },
    postJson: vi.fn(async (path) => {
      if (path === "/api/analyze/prepare") return { game_id: "alice-game", pgn: "1. e4", positions: ["fen"], depth: 12 };
      owner = "bob";
      appState.analysis = bobAnalysis;
      return { moves: [] };
    }),
    saveCheckpoint: vi.fn(() => true), clearCheckpoint: vi.fn(),
    isAuthError: () => false, showAnalysisRetrySave: vi.fn(), setStatus: vi.fn(),
  };
  const start = source.indexOf("async function runAnalysis(");
  const runCode = source.slice(start, source.indexOf("function renderImportPicker(", start))
    .replace('import("./engine/game-analyzer.js")', "Promise.resolve(engineModule)");
  attachFinish(deps);
  const run = new Function(...Object.keys(deps), `${runCode}\nreturn runAnalysis;`)(...Object.values(deps));
  await run();
  expect(deps.postJson).toHaveBeenCalledWith("/api/analyze/save", expect.any(Object));
  expect(deps.clearCheckpoint).toHaveBeenCalledWith("alice-game", "alice", expect.any(String));
  expect(appState.analysis).toBe(bobAnalysis);
  expect(notices.failJob).not.toHaveBeenCalled();
  expect(busy).toBe(false);
  expect(appState.analysisBusy).toBe(false);
});
