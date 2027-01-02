import { sameLines } from "./analyze-node-path.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { parsePgn } from "./analyze-pgn.js";
import { createAnalyzeView } from "./views/analyze.js";
import { parseWorkspaceLocation } from "./workspace-url.js";
import { appSource } from "./test-app-source.js";
import { createAnalysisSelection } from "./controllers/analyze-selection.js";
import { asSlices } from "./state/as-slices.fixture.js";

const source = appSource();
const START_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
function body(marker) {
  const start = source.indexOf(marker);
  return source.slice(start, source.indexOf("\n}\n", start) + 2);
}
function deferred() {
  let resolve;
  const promise = new Promise((yes) => { resolve = yes; });
  return { promise, resolve };
}
function harness(realBoard = false) {
  const pending = deferred();
  const chunk = deferred();
  const view = { renderAnalysis: vi.fn(), renderAnalysisTree: vi.fn(), renderEvalChart: vi.fn(),
    renderReport: vi.fn(), buildAnalysisTree: () => ({ root: parsePgn("1. e4").root }) };
  const input = { setAttribute() {}, value: "1. d4", addEventListener: vi.fn() };
  const appState = { analysis: null, analysisVarNodes: new Map() };
  const realView = createAnalyzeView({ ...asSlices(appState), START_FEN });
  view.serializeAnalysisPgn = realView.serializeAnalysisPgn;
  view.adaptParsedTree = realView.adaptParsedTree;
  const doc = { getElementById: () => input, querySelector: () => null, activeElement: null };
  const deps = {
    ...asSlices(appState), analyzeView: null, document: doc, START_FEN, parsePgn, sameLines, renderInstantCoach: vi.fn(),
    analysisStudy: { flush: async () => {} },
    api: () => pending.promise, ensureAnalyzeView: vi.fn(async () => view),
    hideAnalysisHandoff: vi.fn(), showAnalysisPly: vi.fn(async () => {}),
    revealAnalysisResults: vi.fn(), syncViewHeads: vi.fn(), setStatus: vi.fn(), setStatusError: vi.fn(),
    orientAnalysisForSelf: vi.fn(), orientAnalysisFromPgn: vi.fn(),
    isBrowserEngineAvailable: () => true, notices: { isBusy: () => false, queueJob: () => false }, ensureSession: async () => true,
    postJson: vi.fn(async () => { throw new Error("stop before engine"); }), engineLifecycleMark: vi.fn(),
    isAuthError: () => false, hideAnalysisResults: vi.fn(), loadCheckpoint: () => null, currentOwnerId: () => "owner",
    setCoachProse: vi.fn(),
    evalMapFrom: () => new Map(), clearCheckpoint: vi.fn(async () => true), markCheckpointSaved: vi.fn(), refreshAnalyzeRecovery: vi.fn(), hideAnalysisRetrySave: vi.fn(),
    refreshAnalysisHistoryIfOpen: vi.fn(), updateAnalysisHandoff: vi.fn(async () => {}), showAnalysisRetrySave: vi.fn(),
    boardInfo: vi.fn(async () => ({ legal_moves: [] })), boards: { analysis: { setPosition: vi.fn(), setMoveBadge: vi.fn() } },
    selectedNodePath: () => null, selectAnalysisNodePath: vi.fn(), highlightCurrentMove: vi.fn(), classBadgeSymbol: () => "", engineWidget: null, syncWorkspaceUrl: vi.fn(),
  };
  deps.notices.failJob = vi.fn();
  const helper = body("function invalidateAnalysisSource(");
  const inputStart = source.indexOf('pgnInput.addEventListener("input",');
  const inputBinding = source.slice(inputStart, source.indexOf("\n  });", inputStart) + 6);
  // The selection rule lives in its own module; the FEN-only paste path needs the
  // REAL one so its board read is the slow one this test holds open.
  if (realBoard) {
    deps.showAnalysisPly = createAnalysisSelection({
      ...deps,
      persistAnalysisSession: vi.fn(), refreshAnalysisExplain: vi.fn(),
      setPositionCaption: vi.fn(), syncPgnFromTree: vi.fn(), boardAfterMove: vi.fn(),
      analysisVariationLabel: () => "",
    }).showAnalysisPly;
  }
  const functions = ["function resetAnalysisVariations(", "function classifyPositions(", "async function recallAnalysis(", "async function renderAnalysis(",
    "async function syncPgnFromTree(",
    "async function finishAnalyzeCheckpoint(", "async function loadPgnIntoAnalyze(", "async function runAnalysis(", "async function retryAnalyzeSave("].map(body).join("\n");
  const actions = new Function(...Object.keys(deps), "pgnInput", `
    let analysisRecallSeq = 0, analyzePgnInputTimer = null, analyzePgnWriting = false;
    let lastOrientedPgnPlayers = "";
    ${helper}\n${functions}\n${inputBinding}
    return { recallAnalysis, loadPgnIntoAnalyze, runAnalysis, renderAnalysis, syncPgnFromTree, retryAnalyzeSave };
  `)(...Object.values(deps), input);
  return { ...actions, pending, chunk, view, input, ...asSlices(appState), appState, deps, doc,
    edit: () => input.addEventListener.mock.calls[0][1]() };
}
const saved = (id) => ({ game_id: id, moves: [{ ply: 1, san: "e4", uci: "e2e4", move_number: 1, side: "white", fen_before: START_FEN }], eval_graph: [] });
afterEach(() => vi.useRealTimers());

describe("Recall source ownership", () => {
  it.each(["paste", "analyze"])("a new %s supersedes a pending recall", async (action) => {
    vi.useFakeTimers();
    const h = harness();
    const recall = h.recallAnalysis("old");
    h.input.value = "1. e4";
    if (action === "paste") h.edit();
    else await h.runAnalysis();
    const current = h.analysisState.analysis;
    h.pending.resolve(saved("old"));
    await recall;
    expect(h.analysisState.analysis).toBe(current);
    expect(h.input.value).toBe("1. e4");
  });

  it("recall cancels the previous PGN edit's debounce instead of dropping classifications", async () => {
    vi.useFakeTimers();
    const h = harness();
    h.edit();
    const payload = saved("recalled");
    h.pending.resolve(payload);
    await h.recallAnalysis("recalled");
    await vi.advanceTimersByTimeAsync(300);
    expect(h.analysisState.analysis).toBe(payload);
  });

  it("does not commit a recall after a new paste while its view chunk loads", async () => {
    const h = harness();
    h.deps.ensureAnalyzeView.mockReturnValue(h.chunk.promise);
    h.pending.resolve(saved("old"));
    const recall = h.recallAnalysis("old");
    await vi.waitFor(() => expect(h.deps.ensureAnalyzeView).toHaveBeenCalled());
    h.input.value = "1. d4";
    const pasted = h.loadPgnIntoAnalyze(h.input.value);
    h.chunk.resolve(h.view);
    await Promise.all([recall, pasted]);
    expect(h.analysisState.analysis.game_id).toBeUndefined();
    expect(h.view.renderAnalysis).not.toHaveBeenCalled();
    expect(h.deps.setStatus).not.toHaveBeenCalledWith(expect.stringContaining("Recalled"));
    expect(h.input.value).toBe("1. d4");
  });

  it("a slow FEN-only paste cannot repaint a later recalled game's board", async () => {
    const h = harness(true);
    const info = deferred();
    h.deps.boardInfo.mockReturnValueOnce(info.promise);
    const loaded = h.loadPgnIntoAnalyze('[FEN "8/8/8/8/8/8/4K3/7k w - - 0 25"]');
    await vi.waitFor(() => expect(h.deps.boardInfo).toHaveBeenCalled());
    h.pending.resolve(saved("recalled"));
    await h.recallAnalysis("recalled");
    info.resolve({ legal_moves: [] });
    await loaded;
    expect(h.deps.boards.analysis.setPosition).toHaveBeenCalledTimes(1);
    expect(h.analysisState.analysisBoardFen).toBe(START_FEN);
  });

  it("orients a recalled game using the history row's players", async () => {
    const h = harness();
    h.pending.resolve(saved("black-self"));
    await h.recallAnalysis("black-self", { white: "Opponent", black: "Self" });
    expect(h.deps.orientAnalysisForSelf).toHaveBeenCalledWith("Opponent", "Self", [], undefined);
  });

  it("retrying the displayed review preserves the current variation and batch", async () => {
    const h = harness();
    const review = { ...saved("retry"), reviewRequestId: "request" };
    h.analysisState.analysis = review;
    h.analysisState.analysisMultiPgn = "batch";
    h.analysisState.analysisUnsavedCheckpoint = {
      ownerId: "owner", gameId: "retry", requestId: "request", pgn: "1. e4", positions: [],
    };
    h.deps.postJson.mockResolvedValue(saved("retry"));
    h.input.value = "1. e4 (1. d4)";
    await h.retryAnalyzeSave();
    expect(h.input.value).toBe("1. e4 (1. d4)");
    expect(h.analysisState.analysis).toBe(review);
    expect(h.analysisState.analysisMultiPgn).toBe("batch");
  });

  it.each(["recall-before-retry", "paste-during-retry"])("Retry save leaves the game being opened alone (%s)", async (order) => {
    const h = harness();
    const save = deferred();
    h.deps.postJson.mockReturnValue(save.promise);
    h.analysisState.analysisUnsavedCheckpoint = { ownerId: "owner", gameId: "retry", pgn: "1. e4", positions: [] };
    const recall = order === "recall-before-retry" ? h.recallAnalysis("old") : null;
    const retry = h.retryAnalyzeSave();
    if (order === "paste-during-retry") {
      h.input.value = "1. d4";
      await h.loadPgnIntoAnalyze(h.input.value);
    }
    save.resolve(saved("retry"));
    await retry;
    if (recall) {
      h.pending.resolve(saved("old"));
      await recall;
      expect(h.analysisState.analysis.game_id).toBe("old");
    } else {
      expect(h.analysisState.analysis.game_id).toBeUndefined();
      expect(h.input.value).toBe("1. d4");
    }
    expect(h.deps.clearCheckpoint).toHaveBeenCalledWith("retry", "owner", undefined);
  });

  it("recalled PGN retains names, result and its nonstandard starting position", async () => {
    const h = harness();
    const pgn = '[SetUp "1"]\n[FEN "8/8/8/8/8/8/4K3/7k w - - 0 25"]\n\n25. Kf3';
    const parsed = parsePgn(pgn);
    expect(parsed.ok).toBe(true);
    const move = parsed.root.children[0];
    h.pending.resolve({ game_id: "fen", moves: [{ ply: 1, san: move.san, move_number: move.moveNumber, side: move.side,
      fen_before: move.fenBefore, fen_after: move.fenAfter }], eval_graph: [] });
    await h.recallAnalysis("fen", { white: "Me", black: "Other", result: "1/2-1/2", lichess_id: "A1b2C3d4" });
    const recalled = parsePgn(h.input.value);
    expect(recalled.ok).toBe(true);
    expect(recalled.headers).toMatchObject({ White: "Me", Black: "Other", Result: "1/2-1/2", Site: "https://lichess.org/A1b2C3d4", SetUp: "1", FEN: move.fenBefore });
    expect(recalled.root.children[0].fenBefore).toBe(move.fenBefore);
  });
});

describe("Boot route lifecycle", () => {
  const opens = { buildPlace: () => null, hasPendingBuildOpsFor: () => false, settleBuildOutbox: async () => {}, START_FEN: "start", showBuildNodeLabel: () => {} };

  it("a repertoire command picked during boot counts as navigation despite deferred URL sync", async () => {
    const appState = { currentView: "dashboard", signedIn: true };
    const deps = { ...asSlices(appState), invalidateTrainEntries: vi.fn(), cancelActiveTrainStart: vi.fn(), paintBuildSkeleton: vi.fn(), loadingSide: () => null, rememberBuildShape: vi.fn(), document: { getElementById: () => null }, boards: {}, takeBuildPreview: vi.fn(),
      ...opens, api: async () => ({ repertoire_id: "picked", nodes: [] }), hydrateBuild: vi.fn(),
      ensureMoveTreeRenderer: async () => {},
      loadReturnState: () => null, syncWorkspaceUrl: vi.fn(), updateBuildReadOnlyUi: vi.fn(), setStatusError: vi.fn(),
      window: { location: { href: "http://x/#/dashboard" } }, parseWorkspaceLocation, buildNodeAt: () => null,
      paintBuildEmpty: vi.fn(), renderBuildRepHeader: vi.fn(), renderBuilderTree: vi.fn(),
      syncViewHeads: vi.fn(), keepViewScroll: vi.fn(), switchView: vi.fn(), localBoardInfo: () => ({ legal_moves: [] }) };
    const start = source.indexOf("function switchView(");
    const navigation = source.slice(start, source.indexOf("  if (appState.currentView", start));
    const actions = new Function(...Object.keys(deps), `
      let navigatedDuringBoot = false, workspaceUrlReady = false, workspaceNavigationSeq = 0, buildLoadSeq = 0;
      ${navigation}\nappState.currentView = name; }
      ${body("function setBuildLoading(")}
      ${body("async function editRepertoire(")}
      ${body("async function restoreWorkspaceLocation(")}
      return { restoreWorkspaceLocation, editRepertoire };
    `)(...Object.values(deps));
    await Promise.all([actions.editRepertoire("picked"), actions.restoreWorkspaceLocation()]);
    expect(appState.currentView).toBe("build");
  });

  it("a page picked while the URL's repertoire loads stays: the tree lands behind it", async () => {
    const rep = deferred();
    const appState = { currentView: "dashboard", signedIn: true };
    const deps = { ...asSlices(appState), ...opens, ensureMoveTreeRenderer: async () => {}, rememberBuildShape: vi.fn(),
      setBuildLoading: vi.fn(() => { if (deps.buildState.buildLoading !== true) appState.currentView = "build"; deps.buildState.buildLoading = true; }),
      api: () => rep.promise, hydrateBuild: vi.fn(), setStatusError: vi.fn(), syncWorkspaceUrl: vi.fn(),
      window: { location: { href: "http://x/#/build?rep=old" } }, parseWorkspaceLocation, buildNodeAt: () => null };
    const { editRepertoire } = new Function(...Object.keys(deps), `
      let navigatedDuringBoot = false, workspaceUrlReady = true, workspaceNavigationSeq = 0, buildLoadSeq = 0;
      ${body("async function editRepertoire(")}
      return { editRepertoire };
    `)(...Object.values(deps));
    const opening = editRepertoire("old", null, { fromUrl: true });
    appState.currentView = "teams";
    rep.resolve({ repertoire_id: "old", nodes: [] });
    await opening;
    expect(appState.currentView).toBe("teams");
    expect(deps.hydrateBuild).toHaveBeenCalled();
  });

  it.each([[404, false], [403, false], [500, true], [undefined, true]])("a repertoire that answers %s offers another try: %s", async (status, again) => {
    const deps = { ...asSlices({ currentView: "build", signedIn: true }), ...opens, ensureMoveTreeRenderer: async () => {},
      setBuildLoading: vi.fn(), api: async () => { throw Object.assign(new Error("no"), { status }); }, libraryEntry: { showBuildError: vi.fn() },
      setStatusError: vi.fn(), syncWorkspaceUrl: vi.fn(), window: { location: { href: "http://x/#/build?rep=gone" } }, parseWorkspaceLocation };
    const { editRepertoire } = new Function(...Object.keys(deps), `
      let navigatedDuringBoot = false, workspaceUrlReady = true, workspaceNavigationSeq = 0, buildLoadSeq = 0;
      ${body("async function editRepertoire(")}
      return { editRepertoire };
    `)(...Object.values(deps));
    await editRepertoire("gone", null, { fromUrl: true });
    expect(deps.libraryEntry.showBuildError).toHaveBeenCalledWith(again ? expect.any(Function) : null);
    expect(deps.setStatusError).not.toHaveBeenCalled(); // the page says it
  });

  it.each([true, false])("Train picked during boot lands on Train Home and starts nothing (%s)", async (signedIn) => {
    const appState = { currentView: "train", signedIn, trainMode: "smart" };
    const deps = { ...asSlices(appState), switchView: vi.fn(), syncWorkspaceUrl: vi.fn(), openTrain: vi.fn(),
      window: { location: { href: "http://x/#/dashboard" } }, parseWorkspaceLocation };
    const restore = new Function(...Object.keys(deps), `let navigatedDuringBoot = true;
      return (${body("async function restoreWorkspaceLocation(")});`)(...Object.values(deps));
    await restore();
    expect(deps.switchView).toHaveBeenCalledWith("train");
    expect(deps.openTrain).not.toHaveBeenCalled();
  });
});
