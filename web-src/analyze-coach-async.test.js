import { afterEach, describe, expect, it, vi } from "vitest";
const source = appSource();
import { BETTER_ARROW_GRADES } from "./analyze-saved-coach.js";
import * as phaseCoach from "./coach/phase-coach.js";
import { appSource } from "./test-app-source.js";
import { localBoardAfterMove, pvSan } from "./chess-local.js";
import { sliceArgs } from "./state/as-slices.fixture.js";
function deferred() { let resolve; const promise = new Promise((yes) => { resolve = yes; }); return { promise, resolve }; }

// A fake position store: each acquire returns a lease whose until() resolves when the
// test answers it (or null once released), mirroring position-analysis-store.js.
function fakeStore() {
  const leases = [];
  return {
    leases,
    acquire: vi.fn((fen, opts) => {
      const gate = deferred();
      const lease = {
        fen, opts, released: false,
        answer: (snap) => gate.resolve(snap),
        until: () => gate.promise,
        snapshot: () => null,
        release: vi.fn(() => { lease.released = true; gate.resolve(null); }),
      };
      leases.push(lease);
      return lease;
    }),
    maiaRead: vi.fn(),
  };
}
// A read whose top move is NOT the one the harness plays (e2e4): the alternative line
// is only fetched when the played move is the engine's first choice.
const read = (fen, depth = 16, lines = 2, topUci = "d2d4") => ({
  fen, current_depth: depth, running: false,
  pvs: Array.from({ length: lines }, (_, i) => ({ score_cp: 20 - i, pv_uci: [i ? "g1f3" : topUci], pv_san: [i ? "Nf3" : "d4"] })),
});

function harness({ reviewed = true, saved = { classification: "good" }, settled = null, book = [] } = {}) {
  let view = "analyze";
  let gameOver = null;
  const moduleGate = deferred();
  const render = vi.fn();
  const store = fakeStore();
  const noteTriedGrade = vi.fn();
  const noteUngraded = vi.fn();
  const deps = {
    ENGINE_ID: "sf-test",
    window: globalThis, effectiveStockfishDepth: () => 16, analysisStore: async () => store,
    setEngineBestArrow: vi.fn(), setAnalysisBetterArrow: vi.fn(), savedBetterMove: () => null,
    offerLiveBetterArrow: vi.fn(), activeViewName: () => view, isBrowserEngineAvailable: () => true,
    isReviewedMove: () => reviewed, analysisSelfSide: () => (reviewed ? null : "black"),
    _coachReady: moduleGate.promise, preloadCoach: () => moduleGate.promise,
    savedPositionEvalRead: () => null, savedMainlineMove: () => saved,
    previousAnalysisMove: () => null, localBoardInfo: () => ({ status: {}, legal_moves: ["a2a3", "e2e4"] }),
    localGameOver: () => gameOver, pvSan,
    renderCoachProse: render, maiaAnalysisEnabled: () => false,
    COACH_MIN_REUSE_DEPTH: 10, BETTER_ARROW_GRADES,
    localBoardAfterMove,
    COACH_RAPID_STEP_MS: 120, COACH_RAPID_SETTLE_MS: 160, noteTriedGrade, noteUngraded, gradedBefore: () => settled, playedNext: () => null,
    renderInstantCoach: vi.fn(), preparedReply: () => book[0] || null, onBookArrival: (say) => { book.arrive = say; },
  };
  const start = source.indexOf("class PositionCoach {");
  const end = source.indexOf("\n// Created by createAnalyzeSession", start);
  const Coach = new Function(...Object.keys(deps), `return (${source.slice(start, end)});`)(...Object.values(deps));
  const coach = new Coach();
  coach.fen = "after b - - 0 1";
  coach.ctx = { prevFen: "before w - - 0 1", lastUci: "e2e4", lastSan: "e4", ply: 1 };
  const mod = {
    // Just the two facts _run gates the alternative read on (see features.js).
    buildMoveFeatures: (x) => ({
      ...x,
      isBest: !!(x.beforeEval.lines[0] && x.beforeEval.lines[0].uci === x.uci),
      forced: false,
      classification: { code: x.beforeEval.lines[0]?.uci === x.uci ? "best" : "mistake" },
    }),
    applySavedGrade: (f, code) => { f.classification = { code }; },
    buildCommentary: (f, { selfSide }) =>
      ({ prose: f.opponentRead ? `Read for ${selfSide} on ${f.fenAfter}` : `Engine verdict on ${f.fenAfter}` }),
  };
  const answerAll = (depth) => store.leases.filter((l) => !l.released).forEach((l) => l.answer(read(l.fen, depth)));
  return { coach, store, moduleGate, mod, render, answerAll, noteTriedGrade, noteUngraded, terminal: (over) => { gameOver = over; }, leave: () => { view = "build"; coach.cancel(); } };
}
afterEach(() => vi.useRealTimers());

describe("PositionCoach async continuation ownership", () => {
  it("does not restore an old Maia tip when its lazy module resolves after navigation", async () => {
    const gate = deferred();
    const paint = vi.fn();
    const fen = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
    const appState = { explainContext: { prevFen: fen, lastUci: "e2e4" } };
    const start = source.indexOf("function paintMaiaCoachFromRead(");
    const end = source.indexOf("function refreshAnalysisExplain(", start);
    const run = new Function("monotonicPhaseForCurrentNode", "loadPhaseCoach", "effectiveMaiaRating", "paintMaiaCoachLine", "appState", "analysisState", "buildState", "trainState", "replayState", "teamsState", "settingsState",
      `${source.slice(start, end)}; return paintMaiaCoachFromRead;`)(() => null, () => gate.promise, () => 1500, paint, ...sliceArgs(appState));
    const read = { predictions: [{ move_uci: "e2e4", probability: 0.6 }] };
    run(fen, read, { playedUci: "e2e4" });
    // A sibling variation has the same before-FEN but a different played move.
    appState.explainContext = { prevFen: fen, lastUci: "d2d4" };
    gate.resolve(phaseCoach);
    await gate.promise;
    await Promise.resolve();
    expect(paint).not.toHaveBeenCalled();
    run(fen, read, { playedUci: "d2d4" });
    await Promise.resolve();
    expect(paint).toHaveBeenCalledOnce();
  });
  it("keeps the grade a variation move was first given", async () => {
    const h = harness({ saved: null, settled: "mistake" });
    h.moduleGate.resolve({ ...h.mod, buildMoveFeatures: (x) => ({ ...h.mod.buildMoveFeatures(x), classification: { code: "inaccuracy" } }), buildCommentary: (f) => ({ prose: f.classification.code }) });
    const pending = h.coach._run(h.coach.fen);
    await vi.waitFor(() => expect(h.store.acquire).toHaveBeenCalled());
    h.answerAll();
    await pending;
    expect(h.render).toHaveBeenCalledWith({ prose: "mistake" });
  });

  it("produces commentary for a terminal draw without waiting on a nonexistent after PV", async () => {
    const h = harness();
    h.terminal({ kind: "draw", winner: null });
    h.moduleGate.resolve(h.mod);
    const pending = h.coach._run(h.coach.fen);
    await vi.waitFor(() => expect(h.store.acquire).toHaveBeenCalled());
    h.answerAll();
    await pending;
    expect(h.store.acquire).toHaveBeenCalledTimes(1);
    expect(h.render).toHaveBeenCalledOnce();
  });

  it("does not acquire a search after review was disabled while its module loaded", async () => {
    const h = harness();
    const pending = h.coach._run(h.coach.fen);
    h.coach.enabled = false;
    h.coach.cancel();
    h.moduleGate.resolve(h.mod);
    await pending;
    expect(h.store.acquire).not.toHaveBeenCalled();
    expect(h.render).not.toHaveBeenCalled();
  });

  it("reads both positions with one line, and widens only a move that needs its alternative", async () => {
    const h = harness();
    h.moduleGate.resolve(h.mod);
    const pending = h.coach._run(h.coach.fen);
    await vi.waitFor(() => expect(h.store.acquire).toHaveBeenCalledTimes(2));
    // Neither position needs a second line on its own; the before-position's best
    // alternative is asked for afterwards, and only when the played move is the top
    // choice (the "only move"/Brilliant questions, see features.js onlyMove).
    expect(h.store.leases.map((l) => [l.fen, l.opts])).toEqual([
      ["before w - - 0 1", { depth: 16, multipv: 1 }],
      ["after b - - 0 1", { depth: 16, multipv: 1 }],
    ]);
    h.answerAll();
    await pending;
    expect(h.render).toHaveBeenCalledWith({ prose: "Engine verdict on after b - - 0 1" });
    expect(h.store.leases.every((l) => l.release.mock.calls.length === 1)).toBe(true);
  });

  it("widens the position before the move when the played move is the engine's best", async () => {
    // Unanalysed (a variation): no saved verdict, so the alternative can still re-word it.
    const h = harness({ saved: null });
    h.moduleGate.resolve(h.mod);
    // The played move IS the top line, so the verdict may turn on the best alternative.
    const best = read("before w - - 0 1", 16, 1, "e2e4");
    const pending = h.coach._run(h.coach.fen);
    await vi.waitFor(() => expect(h.store.acquire).toHaveBeenCalledTimes(2));
    h.store.leases[0].answer(best);
    h.store.leases[1].answer(read("after b - - 0 1", 16, 1));
    await vi.waitFor(() => expect(h.store.acquire).toHaveBeenCalledTimes(3));
    expect(h.store.leases.map((l) => [l.fen, l.opts])).toEqual([
      ["before w - - 0 1", { depth: 16, multipv: 1 }],
      ["after b - - 0 1", { depth: 16, multipv: 1 }],
      ["before w - - 0 1", { depth: 16, multipv: 2 }],
    ]);
    h.answerAll();
    await pending;
    expect(h.render).toHaveBeenCalledOnce();
  });

  it("does not widen a saved move's position: its verdict is settled", async () => {
    const h = harness();
    h.moduleGate.resolve(h.mod);
    const best = read("before w - - 0 1", 16, 1, "e2e4");
    const pending = h.coach._run(h.coach.fen);
    await vi.waitFor(() => expect(h.store.acquire).toHaveBeenCalledTimes(2));
    h.answerAll();
    await pending;
    expect(h.store.acquire).toHaveBeenCalledTimes(2);
    expect(h.store.leases.some((l) => l.opts.multipv === 2)).toBe(false);
    expect(h.render).toHaveBeenCalledOnce();
    void best;
  });

  it("leads a saved error with the saved best move, not the live read's", async () => {
    const start = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
    const h = harness({ saved: { classification: "blunder", best_move_uci: "g1f3", fen_before: start } });
    const build = vi.spyOn(h.mod, "buildMoveFeatures");
    h.moduleGate.resolve(h.mod);
    const pending = h.coach._run(h.coach.fen);
    await vi.waitFor(() => expect(h.store.acquire).toHaveBeenCalledTimes(2));
    h.answerAll();
    await vi.waitFor(() => expect(h.store.acquire).toHaveBeenCalledTimes(3));
    h.answerAll();
    await pending;
    const line = build.mock.calls[0][0].beforeEval.lines[0];
    expect(line.uci).toBe("g1f3");
    expect(line.pvUci.slice(0, 2)).toEqual(["g1f3", "d2d4"]);
  });

  it("does not widen when the played move is not the engine's best", async () => {
    const h = harness({ saved: null });
    h.moduleGate.resolve(h.mod);
    const pending = h.coach._run(h.coach.fen);
    await vi.waitFor(() => expect(h.store.acquire).toHaveBeenCalledTimes(2));
    h.answerAll();
    await pending;
    expect(h.store.acquire).toHaveBeenCalledTimes(2);
    expect(h.render).toHaveBeenCalledOnce();
    // A move with no saved grade hands its live grade to the review bar's Retry.
    expect(h.noteTriedGrade).toHaveBeenCalledExactlyOnceWith("before w - - 0 1", "e2e4", expect.any(String));
  });

  it("tells the review bar's Retry it will not grade while Grade moves is off", () => {
    const h = harness({ saved: null });
    h.coach.enabled = false;
    h.coach.update(h.coach.fen, h.coach.ctx);
    expect(h.noteUngraded).toHaveBeenCalledExactlyOnceWith(h.coach.ctx);
    expect(h.store.acquire).not.toHaveBeenCalled();
  });

  it("tells the review bar's Retry it could not grade when the engine read comes back empty", async () => {
    const h = harness({ saved: null });
    h.moduleGate.resolve(h.mod);
    const pending = h.coach._run(h.coach.fen);
    await vi.waitFor(() => expect(h.store.acquire).toHaveBeenCalledTimes(2));
    h.store.leases.forEach((l) => l.answer({ fen: l.fen, current_depth: 16, running: false, pvs: [] }));
    await pending;
    expect(h.noteTriedGrade).not.toHaveBeenCalled();
    expect(h.noteUngraded).toHaveBeenCalledExactlyOnceWith(h.coach.ctx);
  });

  it("reads the opponent's move for the user instead of leaving it blank", async () => {
    const h = harness({ reviewed: false });
    h.moduleGate.resolve(h.mod);
    const pending = h.coach._run(h.coach.fen);
    await vi.waitFor(() => expect(h.store.acquire).toHaveBeenCalledTimes(2));
    h.answerAll();
    await pending;
    expect(h.render).toHaveBeenCalledWith({ prose: "Read for black on after b - - 0 1" });
  });

  it("says the reader's prepared answer once their repertoires arrive", async () => {
    const book = [], h = harness({ reviewed: false, book });
    h.mod.buildCommentary = (_, { prepared }) => ({ prose: prepared ? `Your prep answers ${prepared.san}` : "Answer with e5" });
    h.moduleGate.resolve(h.mod);
    const pending = h.coach._run(h.coach.fen);
    await vi.waitFor(() => expect(h.store.acquire).toHaveBeenCalledTimes(2));
    h.answerAll();
    await pending;
    expect(h.render).toHaveBeenLastCalledWith({ prose: "Answer with e5" });
    book.push({ san: "c6" });
    book.arrive();
    expect(h.render).toHaveBeenLastCalledWith({ prose: "Your prep answers c6" });
  });

  it("never paints a departed view and releases its leases", async () => {
    const h = harness();
    h.moduleGate.resolve(h.mod);
    const pending = h.coach._run(h.coach.fen);
    await vi.waitFor(() => expect(h.store.acquire).toHaveBeenCalledTimes(2));
    h.leave();
    expect(h.store.leases.every((l) => l.released)).toBe(true);
    h.answerAll();
    await pending;
    expect(h.render).not.toHaveBeenCalled();
  });

  it("still produces commentary when the engine answers long after the old 5 s deadline", async () => {
    vi.useFakeTimers();
    const h = harness();
    h.moduleGate.resolve(h.mod);
    const pending = h.coach._run(h.coach.fen);
    await vi.waitFor(() => expect(h.store.acquire).toHaveBeenCalledTimes(2));
    await vi.advanceTimersByTimeAsync(30000);
    h.answerAll();
    await pending;
    expect(h.render).toHaveBeenCalledOnce();
  });

  it("retries once on a fresh lane when the engine fails, then paints", async () => {
    const h = harness();
    h.moduleGate.resolve(h.mod);
    const pending = h.coach._run(h.coach.fen);
    await vi.waitFor(() => expect(h.store.acquire).toHaveBeenCalledTimes(2));
    h.store.leases[0].answer({ fen: "before w - - 0 1", error: "worker died", pvs: [] });
    await vi.waitFor(() => expect(h.store.acquire).toHaveBeenCalledTimes(3));
    h.answerAll();
    await pending;
    expect(h.render).toHaveBeenCalledOnce();
  });

  it("a superseded move's late answer never paints over the move the user stopped on", async () => {
    vi.useFakeTimers();
    const h = harness();
    h.moduleGate.resolve(h.mod);
    const first = h.coach._run(h.coach.fen);
    await vi.waitFor(() => expect(h.store.acquire).toHaveBeenCalledTimes(2));
    // The user steps on: the first move's leases are released mid-search.
    h.coach.update("final w - - 0 2", { prevFen: "after b - - 0 1", lastUci: "e7e5", lastSan: "e5", ply: 2 });
    await vi.advanceTimersByTimeAsync(300);
    await vi.waitFor(() => expect(h.store.acquire).toHaveBeenCalledTimes(4));
    h.answerAll();
    await first;
    await vi.waitFor(() => expect(h.render).toHaveBeenCalledOnce());
    expect(h.render).toHaveBeenCalledWith({ prose: "Engine verdict on final w - - 0 2" });
  });

  it("invalidates immediately on navigation, including the debounce interval", () => {
    vi.useFakeTimers();
    const h = harness();
    const token = h.coach.token;
    h.coach.update("new b - - 0 1", h.coach.ctx);
    expect(h.coach.token).toBeGreaterThan(token);
    h.coach.update(null, {});
    expect(vi.getTimerCount()).toBe(0);
  });
});

 it("does not restore a phase chip after returning to the root or leaving Analyze", async () => {
  const gate = deferred();
  const paint = vi.fn();
  const ctx = { fen: "after", prevFen: "before", lastUci: "e2e4" };
  const appState = { explainContext: ctx };
  let view = "analyze";
  const start = source.indexOf("function paintPhaseFromFen(");
  const end = source.indexOf("\nfunction paintMaiaCoachFromRead", start);
  const run = new Function("loadPhaseCoach", "paintPhaseChip", "appState", "analysisState", "buildState", "trainState", "replayState", "teamsState", "settingsState", "activeViewName",
    `${source.slice(start, end)}; return paintPhaseFromFen;`)(() => gate.promise, paint, ...sliceArgs(appState), () => view);
  run("before");
  appState.explainContext = { fen: "root" };
  gate.resolve({ buildPhaseCoach: () => ({ phase: "middlegame", title: "Middlegame" }) });
  await gate.promise;
  await Promise.resolve();
  expect(paint).not.toHaveBeenCalled();
  appState.explainContext = ctx;
  run("before");
  view = "build";
  await Promise.resolve();
  expect(paint).not.toHaveBeenCalled();
 });

 it("uses cached before/after reads without the navigation debounce", async () => {
  vi.useFakeTimers();
  const h = harness();
  h.moduleGate.resolve(h.mod);
  h.coach._ensureEngine();
  h.coach._remember(h.coach.ctx.prevFen, read(h.coach.ctx.prevFen), 0);
  h.coach._remember(h.coach.fen, read(h.coach.fen, 16, 1), 0);
  expect(h.coach.update(h.coach.fen, h.coach.ctx)).toBe(true);
  await vi.waitFor(() => expect(h.render).toHaveBeenCalledOnce());
  expect(vi.getTimerCount()).toBe(0);
  expect(h.store.acquire).not.toHaveBeenCalled();
 });

 it("holds the cached read back while steps arrive faster than the coach reads", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  const h = harness();
  h.moduleGate.resolve(h.mod);
  h.coach._ensureEngine();
  h.coach._remember(h.coach.ctx.prevFen, read(h.coach.ctx.prevFen), 0);
  h.coach._remember(h.coach.fen, read(h.coach.fen, 16, 1), 0);
  expect(h.coach.update(h.coach.fen, h.coach.ctx)).toBe(true);
  await vi.advanceTimersByTimeAsync(0); // waitFor would advance the faked clock past the window
  expect(h.render).toHaveBeenCalledOnce();
  // A held key: the next step 33ms later keeps the instant line instead.
  vi.advanceTimersByTime(33);
  expect(h.coach.update(h.coach.fen, h.coach.ctx)).toBe(false);
  expect(h.render).toHaveBeenCalledOnce();
  // Once the stepping pauses, the full read lands without touching the engine.
  await vi.advanceTimersByTimeAsync(160);
  await vi.waitFor(() => expect(h.render).toHaveBeenCalledTimes(2));
  expect(h.store.acquire).not.toHaveBeenCalled();
 });

 it("only shows instant prose when a verdict needs computation", () => {
  const appState = {};
  const instant = vi.fn();
  const phase = vi.fn();
  const maia = vi.fn();
  const positionCoach = { update: vi.fn(() => true) };
  const start = source.indexOf("function refreshAnalysisExplain(");
  const end = source.indexOf("\n// Instant, engine-free", start);
  const run = new Function("appState", "analysisState", "buildState", "trainState", "replayState", "teamsState", "settingsState", "positionCoach", "renderInstantCoach", "paintPhaseFromFen", "paintMaiaCoachLine", "updateBookline",
    `${source.slice(start, end)}; return refreshAnalysisExplain;`)(...sliceArgs(appState), positionCoach, instant, phase, maia, async () => {});
  run({ fen: "after", prevFen: "before" });
  expect(instant).not.toHaveBeenCalled();
  expect(phase).toHaveBeenCalledWith("before");
  positionCoach.update.mockReturnValue(false);
  run({ fen: "uncached" });
  expect(instant).toHaveBeenCalledOnce();
 });

it("does not invite a move while a loaded game's review is still running", () => {
  // A whole game on the board has no "just played" move to grade yet, and the user
  // did not play it: the empty-board invitation is wrong until the review lands.
  const prose = { textContent: "", dataset: {}, classList: { toggle() {} }, append() {} };
  const document = { getElementById: (id) => (id === "coach-prose" ? prose : null), createElement: () => ({ addEventListener() {} }) };
  const start = source.indexOf("function renderInstantCoach(");
  const end = source.indexOf("\nasync function runAnalysis(", start);
  const running = { analysis: { moves: [{ ply: 1, san: "e4" }] }, analysisBusy: true, explainContext: {} };
  const run = new Function("analysisState", "document", "hasClassifiedMoves", "buildGameSummary", "analysisSelfSide",
    "START_FEN", "paintPhaseChip", "paintMaiaCoachLine", "setCoachProse", "describeMove", "showAnalysisPly", "savedCoachQuality", "classGroup",
    "COACH_TONES",
    `${source.slice(start, end)}; return renderInstantCoach;`)(running,
      document, () => false, () => null, () => "white", "startfen", () => {}, () => {},
      (text) => { prose.textContent = text; }, () => "", () => {}, () => null, {}, []);

  run();
  expect(prose.textContent).toBe("Reading the game…");

  // A game nothing is reading (stopped, or typed in) must not claim that something is.
  running.analysisBusy = false;
  run();
  expect(prose.textContent).toBe("Your move.");

  // Nothing loaded: the invitation is the right empty state.
  const empty = { analysis: null, explainContext: {} };
  const runEmpty = new Function("appState", "analysisState", "buildState", "trainState", "replayState", "teamsState", "settingsState", "document", "hasClassifiedMoves", "buildGameSummary", "analysisSelfSide",
    "START_FEN", "paintPhaseChip", "paintMaiaCoachLine", "setCoachProse", "describeMove", "showAnalysisPly", "savedCoachQuality", "classGroup",
    "COACH_TONES",
    `${source.slice(start, end)}; return renderInstantCoach;`)(...sliceArgs(empty),
      document, () => false, () => null, () => "white", "startfen", () => {}, () => {},
      (text) => { prose.textContent = text; }, () => "", () => {}, () => null, {}, []);
  runEmpty();
  expect(prose.textContent).toBe("Your move.");
});
