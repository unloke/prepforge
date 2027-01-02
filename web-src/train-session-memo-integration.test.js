import { afterEach, describe, expect, it, vi } from "vitest";
import { mapTrainUiSession } from "./train-resume.js";
import { clearSessionMemo, loadSessionMemo, saveSessionMemo } from "./train-session-memo.js";
import * as trainSessionMemo from "./train-session-memo.js";
import { readTrainingHistory } from './train-history.js';
import { smartResult, streakAfterToday } from "./train-result.js";
import { appSource } from "./test-app-source.js";
import { asSlices } from "./state/as-slices.fixture.js";

const source = appSource();
function cancelStaleTrainStartSource() {
  const start = source.indexOf("function cancelStaleTrainStart(");
  return source.slice(start, source.indexOf("\n", start) + 1);
}
function compile(marker, deps) {
  const start = source.indexOf(marker);
  if (start < 0) throw new Error(`not found: ${marker}`);
  const end = source.indexOf("\n}\n", start) + 2;
  return new Function(...Object.keys(deps), `let smartStartSeq = 0; ${cancelStaleTrainStartSource()}; return (${source.slice(start, end)});`)(...Object.values(deps));
}
function deferred() {
  let resolve;
  const promise = new Promise((yes) => { resolve = yes; });
  return { promise, resolve };
}
const stats = { skipped: 0, correct: 3, mistakes: 1, streak: 2, best: 2, history: [true, false, true, true], lastStreak: 0 };
const queue = [0, 1, 2].map((i) => ({ encoded: `card-${i}`, targets: [{ uci: "e2e4" }, { uci: "d2d4" }] }));
const memo = { stats, seed: 7, generation: "start-1", healthBefore: { new: 20 }, queue, cardIndex: 1, targetIndex: 1, attempt: 2,
  cardsDone: 1, retriesFixed: 1, timeouts: 1 };

function harness(overrides = {}) {
  const data = new Map();
  globalThis.localStorage = { get length() { return data.size; }, key: index => [...data.keys()][index] ?? null,
    getItem: (k) => data.get(k) || null,
    setItem: (k, v) => data.set(k, v), removeItem: (k) => data.delete(k) };
  const appState = { accountUserId: "alice", trainStats: { ...stats }, trainMode: "smart" };
  const payload = { mode: "smart", session_id: "session", seed: 7, session_generation: "start-1", card_index: 1, resumed: true, cards: queue,
    requeue_gap: 4, card_kinds: [{ key: "due", label: "Server label", title: "Server title" }],
    health: { new: 18 }, ...overrides };
  const present = vi.fn(async () => {});
  const deps = {
    countOf: (n, one) => `${n} ${n === 1 ? one : `${one}s`}`,
    ...asSlices(appState), mapTrainUiSession, saveSessionMemo, loadSessionMemo, clearSessionMemo, trainSessionMemo,
    loadTrainResume: async () => ({ mapTrainUiSession }),
    currentOwnerId: () => appState.accountUserId,
    trainStatsReset: () => { appState.trainStats = mapTrainUiSession(payload).stats; },
    invalidateTrainPreview: vi.fn(), trainRowError: vi.fn(), smartResult,
    showTrainResult: vi.fn((result) => { appState.trainResult = result; }),
    setStatus: vi.fn(), setTrainBanner: vi.fn(), hardFlushBuild: async () => {}, flushTrainSync: async () => true,
    postJson: vi.fn(async () => payload), clearBlitzTimer: vi.fn(), blitzEnabled: () => true,
    pendingHandoffs: () => [], setBlitzBarVisible: vi.fn(), boards: {},
    document: { getElementById: () => ({ hidden: false, scrollIntoView() {}, replaceChildren() {} }) },
    renderSmartQueueStrip: async () => {}, renderTrainStats: async () => {}, setTrainSyncState: vi.fn(),
    syncWorkspaceUrl: vi.fn(),
    smartLocalPrompt: (smart) => smart.cardIndex < smart.queue.length
      ? { cardIndex: smart.cardIndex, targetIndex: smart.targetIndex } : null,
    presentSmartPrompt: present, finishSmartSession: vi.fn(async () => {}),
    repertoiresChanged: vi.fn(async () => {}),
    refreshTrainSessionPreview: vi.fn(async () => {}),
    playSound: vi.fn(),
    reveal: (el) => { el.hidden = false; },
  };
  deps.syncTrainSessionControls = vi.fn();
  deps.celebrate = compile("function celebrate(", deps);
  deps.rememberSmartSession = compile("function rememberSmartSession(", deps);
  return { ...asSlices(appState), appState, deps, start: compile("async function startSmartTraining(", deps), present, payload };
}
afterEach(() => { delete globalThis.localStorage; });

describe("Smart memo integration at Start", () => {
  it("a resumed session without a memo cannot inherit another session's counters", async () => {
    const h = harness();
    await h.start();
    expect(h.trainState.trainStats.correct).toBe(0);
    expect(h.trainState.trainStats.history).toEqual([]);
    expect(h.trainState.smart.requeueGap).toBe(4);
    expect(h.trainState.smart.cardKinds.due).toEqual(h.payload.card_kinds[0]);
  });
  it("restores the current target and retry with the saved counts and starting health", async () => {
    const h = harness();
    saveSessionMemo("alice", "session", memo);
    await h.start();
    expect(h.trainState.trainStats).toEqual(stats);
    expect(h.trainState.smart.healthBefore).toEqual({ new: 20 });
    expect(h.present).toHaveBeenCalledWith({ cardIndex: 1, targetIndex: 1 }, { attempt: 2 });
    expect(h.trainState.smart.timeouts).toBe(1);
  });
  it("prepares independent saves together and starts only after both finish", async () => {
    const h = harness();
    const build = deferred(), train = deferred();
    h.deps.hardFlushBuild = vi.fn(() => build.promise);
    h.deps.flushTrainSync = vi.fn(() => train.promise);
    const starting = compile("async function startSmartTraining(", h.deps)();
    expect(h.deps.flushTrainSync).toHaveBeenCalledOnce();
    expect(h.deps.postJson).not.toHaveBeenCalled();
    build.resolve(true);
    await Promise.resolve();
    expect(h.deps.postJson).not.toHaveBeenCalled();
    train.resolve(true);
    await starting;
    expect(h.deps.postJson).toHaveBeenCalledOnce();
    expect(h.deps.setTrainBanner.mock.calls).toEqual([["runin", "Preparing session…", ""]]);
  });
  it("posts the repertoire Start was given, and keeps it as the Train link's repertoire", async () => {
    const h = harness({ mixed: false, repertoire_id: "r2" });
    await h.start({ repertoireId: "r2" });
    expect(h.deps.postJson).toHaveBeenCalledWith("/api/train/smart/start", {
      mixed: false, fresh: false, repertoire_id: "r2",
    });
    expect(h.trainState.trainingRepertoireId).toBe("r2");
  });
  it("a mixed queue drills every active repertoire, so the Train link names none", async () => {
    const h = harness({ mixed: true, repertoire_id: "r1" });
    h.trainState.trainingRepertoireId = "r1"; // left by a previous single-repertoire start
    await h.start();
    expect(h.deps.postJson).toHaveBeenCalledWith("/api/train/smart/start", { mixed: true, fresh: false });
    expect(h.trainState.trainingRepertoireId).toBeNull();
  });
  it.each([{ resumed: false, card_index: 0 }, { resumed: true, fresh: true }])
  ("never restores for a non-resumed/fresh start ($resumed/$fresh)", async ({ fresh, ...payload }) => {
    const h = harness(payload);
    saveSessionMemo("alice", "session", memo);
    await h.start({ fresh });
    expect(h.trainState.trainStats.correct).toBe(0);
    expect(h.trainState.smart.targetIndex).toBe(0);
  });
  it("does not restore another account's memo even for the same session id", async () => {
    const h = harness();
    saveSessionMemo("bob", "session", memo);
    await h.start();
    expect(h.trainState.trainStats.correct).toBe(0);
  });
  it("rejects a memo behind the server cursor (another tab advanced)", async () => {
    const h = harness({ card_index: 2 });
    saveSessionMemo("alice", "session", memo);
    await h.start();
    expect(h.trainState.trainStats.correct).toBe(0);
    expect(h.trainState.smart.cardIndex).toBe(2);
  });
  it("rejects an old queue generation even when the backend reused its id and cards", async () => {
    const h = harness({ session_generation: "start-2" });
    saveSessionMemo("alice", "session", memo);
    await h.start();
    expect(h.trainState.trainStats.correct).toBe(0);
  });
  it("restores a genuine resume still inside the first card", async () => {
    const h = harness({ card_index: 0 });
    saveSessionMemo("alice", "session", { ...memo, cardIndex: 0 });
    await h.start();
    expect(h.present).toHaveBeenCalledWith({ cardIndex: 0, targetIndex: 1 }, { attempt: 2 });
    expect(h.trainState.trainStats).toEqual(stats);
  });
  it("keeps the saved answers and the half-done card when the server adds a recorded miss", async () => {
    const miss = { encoded: "miss", targets: [{ uci: "g1f3" }] };
    const h = harness({ cards: [queue[0], queue[1], miss, queue[2]] });
    saveSessionMemo("alice", "session", memo);
    await h.start();
    expect(h.trainState.trainStats).toEqual(stats);
    expect(h.trainState.smart.queue.map((card) => card.encoded)).toEqual(["card-0", "card-1", "miss", "card-2"]);
    expect(h.present).toHaveBeenCalledWith({ cardIndex: 1, targetIndex: 1 }, { attempt: 2 });
  });
  it("leaves out what was deleted or answered elsewhere, and keeps the answers given", async () => {
    const h = harness({ cards: [queue[0], queue[2]] });
    saveSessionMemo("alice", "session", memo); // stopped half-way through card-1
    await h.start();
    expect(h.trainState.trainStats).toEqual(stats);
    expect(h.trainState.smart.queue.map((card) => card.encoded)).toEqual(["card-0", "card-2"]);
    expect(h.present).toHaveBeenCalledWith({ cardIndex: 1, targetIndex: 0 }, { attempt: 1 });
  });
  it("waits for a repertoire delete that is on its way before it asks for the queue", async () => {
    const h = harness(), sent = deferred();
    h.appState.repDeleteSent = sent.promise;
    const started = h.start();
    await new Promise((done) => setTimeout(done, 5));
    expect(h.deps.postJson).not.toHaveBeenCalled();
    sent.resolve();
    await started;
    expect(h.deps.postJson).toHaveBeenCalledOnce();
  });
  it("brings a recorded miss queued further on to the next card", async () => {
    const four = [...queue, { encoded: "card-3", targets: [{ uci: "g1f3" }] }];
    const h = harness({ cards: [four[0], four[3], four[1], four[2]] });
    saveSessionMemo("alice", "session", { ...memo, queue: four, targetIndex: 0, attempt: 1 });
    await h.start();
    expect(h.trainState.trainStats).toEqual(stats);
    expect(h.trainState.smart.queue.map((card) => card.encoded)).toEqual(["card-0", "card-3", "card-1", "card-2"]);
    expect(h.present).toHaveBeenCalledWith({ cardIndex: 1, targetIndex: 0 }, { attempt: 1 });
  });
  it("keeps the server's order when a lost Start already moved a miss up", async () => {
    const four = [...queue, { encoded: "card-3", targets: [{ uci: "g1f3" }] }];
    const h = harness({ cards: [four[0], four[3], four[1], four[2]] });
    saveSessionMemo("alice", "session", { ...memo, queue: four, targetIndex: 0, attempt: 1 });
    await h.start();
    expect(h.trainState.trainStats).toEqual(stats);
    expect(h.trainState.smart.queue.map((card) => card.encoded)).toEqual(["card-0", "card-3", "card-1", "card-2"]);
  });
  it("uses the fresh server target data while restoring the memo's cursor", async () => {
    const updated = queue.map((card) => ({ ...card, targets: [{ uci: "g1f3" }, { uci: "f1c4" }] }));
    const h = harness({ cards: updated });
    saveSessionMemo("alice", "session", memo);
    await h.start();
    expect(h.trainState.smart.queue[1].targets[1].uci).toBe("f1c4");
  });
  it("an older Start response cannot replace a newer queue or its memo", async () => {
    const h = harness();
    const old = deferred();
    const fresh = deferred();
    h.deps.postJson.mockReturnValueOnce(old.promise).mockReturnValueOnce(fresh.promise);
    const first = h.start();
    await vi.waitFor(() => expect(h.deps.postJson).toHaveBeenCalledTimes(1));
    const second = h.start({ fresh: true });
    await vi.waitFor(() => expect(h.deps.postJson).toHaveBeenCalledTimes(2));
    fresh.resolve({ ...h.payload, session_generation: "start-2", resumed: false, card_index: 0 });
    await second;
    old.resolve(h.payload);
    await first;
    expect(h.trainState.smart.generation).toBe("start-2");
    expect(loadSessionMemo("alice", "session", "start-2").generation).toBe("start-2");
  });
  it.each(["owner", "mode"])("ignores Start if the %s changed while the request was pending", async (change) => {
    const h = harness();
    const pending = deferred();
    h.deps.postJson.mockReturnValueOnce(pending.promise);
    const start = h.start();
    await vi.waitFor(() => expect(h.deps.postJson).toHaveBeenCalled());
    if (change === "owner") h.appState.accountUserId = "bob";
    else h.trainState.trainMode = "all_lines";
    pending.resolve(h.payload);
    await start;
    expect(h.present).not.toHaveBeenCalled();
    expect(loadSessionMemo("alice", "session", "start-1")).toBeNull();
  });
  it("a new queue drops the last run's Result", async () => {
    const h = harness();
    h.trainState.trainResult = { mode: "smart", title: "Round done" };
    await h.start();
    expect(h.trainState.trainResult).toBeNull();
    expect(h.deps.invalidateTrainPreview).toHaveBeenCalled();
  });

  it("Finish shows the Result at once, then fills in what changed, without exclamation marks", async () => {
    const h = harness();
    const node = { style: {}, innerHTML: "", textContent: "", setAttribute: vi.fn(), hidden: false, className: "", appendChild() {}, remove() {}, scrollIntoView() {} };
    const fakeDoc = { getElementById: () => node, createElement: () => node };
    h.deps.celebrate = compile("function celebrate(", { ...h.deps, document: fakeDoc, window: { setTimeout: () => {} } });
    const after = { health: { new: 16, learning: 2 }, outlook: { now: 0, today: 0, tomorrow: 2 } };
    const finish = compile("async function finishSmartSession(", {
      streakAfterToday,
      ...h.deps, document: fakeDoc,
      boards: { train: { setEngineArrow: vi.fn(), setPosition: vi.fn() } },
      updateTrainTurnBadge: vi.fn(), playerDayQuery: () => "local_date=2026-10-01&utc_offset=0", api: async () => after,
    });
    await h.start();
    h.trainState.smart.blitz = false;
    await finish();
    const shown = h.deps.showTrainResult.mock.calls.map((call) => call[0]);
    expect(shown).toHaveLength(2);
    expect(shown[0].foot).toBe("\u00a0"); // its line keeps its place
    expect(shown[1].foot).toBe("2 reviews due tomorrow");
    for (const result of shown) expect(result.title).toBe("Round done");
    for (const result of shown) expect(JSON.stringify(result)).not.toContain("!");
    // The live session is released once the report owns the screen, and every
    // cached count of what is left to train is refreshed.
    expect(h.trainState.smart).toBeNull();
    expect(h.deps.repertoiresChanged).toHaveBeenCalledWith({ trained: true });
  });

  it("a Result the player already left is not repainted when the summary lands", async () => {
    const h = harness();
    const late = deferred();
    const finish = compile("async function finishSmartSession(", {
      streakAfterToday,
      ...h.deps, document: { getElementById: () => ({ style: {}, textContent: "" }) },
      boards: { train: { setEngineArrow: vi.fn(), setPosition: vi.fn() } }, celebrate: vi.fn(),
      updateTrainTurnBadge: vi.fn(), playerDayQuery: () => "local_date=2026-10-01&utc_offset=0", api: () => late.promise,
    });
    await h.start();
    const done = finish();
    await vi.waitFor(() => expect(h.deps.showTrainResult).toHaveBeenCalledTimes(1));
    h.trainState.trainResult = null; // ‹ Train
    late.resolve({ outlook: { tomorrow: 1 } });
    await done;
    expect(h.deps.showTrainResult).toHaveBeenCalledTimes(1);
    // The counts this session changed still refresh after the player has left.
    expect(h.deps.repertoiresChanged).toHaveBeenCalledWith({ trained: true });
  });

  it("Finish clears only this owner/session's memo", async () => {
    const h = harness();
    await h.start();
    saveSessionMemo("bob", "session", memo);
    const finish = compile("async function finishSmartSession(", {
      streakAfterToday,
      ...h.deps, document: { getElementById: () => ({ style: {}, innerHTML: "", scrollIntoView() {} }) },
      boards: { train: { setEngineArrow: vi.fn(), setPosition: vi.fn() } },
      celebrate: vi.fn(), updateTrainTurnBadge: vi.fn(), playerDayQuery: () => "local_date=2026-10-01&utc_offset=0", api: async () => null,
    });
    h.trainState.smart.cardIndex = h.trainState.smart.queue.length;
    h.trainState.smart.cardsDone = 3;
    await finish();
    expect(readTrainingHistory('alice')).toHaveLength(1);
    expect(readTrainingHistory('bob')).toHaveLength(0);
    expect(loadSessionMemo("alice", "session", "start-1")).toBeNull();
    expect(loadSessionMemo("bob", "session", "start-1")).not.toBeNull();
  });
});
