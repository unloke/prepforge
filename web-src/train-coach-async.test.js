import { describe, expect, it, vi } from "vitest";
import { coachTipMayReplace, wrongMoveBanner, wrongMoveTip } from "./train-hint.js";
import { prefetchTrainCoach } from "./controllers/train-coach.js";
import { appSource } from "./test-app-source.js";
import { asSlices } from "./state/as-slices.fixture.js";

const source = appSource();
function compile(marker, deps) {
  const start = source.indexOf(marker);
  const end = source.indexOf("\n}\n", start) + 2;
  return new Function(...Object.keys(deps), `return (${source.slice(start, end)});`)(...Object.values(deps));
}
function deferred() {
  let resolve;
  const promise = new Promise((yes) => { resolve = yes; });
  return { promise, resolve };
}
function harness() {
  const prompt = {
    kind: "new", fen_before: "position", expected_uci: "e2e4", expected_san: "e4",
    expected_node_id: "node", hint: { strategy: "Take space", piece: "Move the pawn" },
    target: { fen_after: "after", san: "e4" }, legal_moves: ["e2e4", "d2d4"],
  };
  const smart = { prompt, attempt: 1, retriesFixed: 0, queue: [], cardIndex: 0 };
  const appState = { smart, trainHintLevel: 0, trainBusy: false,
    trainStats: { mistakes: 0, correct: 0, history: [], streak: 0, best: 0 } };
  const banner = { dataset: { state: "move" }, title: "Your move", sub: "Review" };
  const coach = deferred();
  const sleepGate = deferred();
  const deps = {
    ...asSlices(appState), document: { getElementById: (id) => id === "train-banner" ? banner : { textContent: banner.title } },
    boards: { train: { setPosition: vi.fn(), setEngineArrow: vi.fn() } },
    setTrainBanner: (state, title, sub) => { banner.dataset.state = state; banner.title = title; banner.sub = sub; },
    maiaPhaseCoach: () => coach.promise, trainTeachLine: (_prompt, model) => model.tip, coachTipMayReplace, wrongMoveTip, wrongMoveBanner,
    trackPreparationPractice: vi.fn(),
    clearBlitzTimer: vi.fn(), optimisticBoardMove: async () => {}, queueTrainAttempt: vi.fn(),
    renderTrainStats: async () => {}, boardAfterMove: async () => ({ board: { fen: "preview" } }),
    playSound: vi.fn(), sleep: () => sleepGate.promise, rememberSmartSession: vi.fn(),
    requeueMissedTarget: () => ({ added: false, pending: false }), markTrainPositionDirty: vi.fn(), tallyAnswer: vi.fn(), pace: async () => {},
  };
  return { ...asSlices(appState), appState, banner, coach, sleepGate, deps, prompt };
}

describe("Smart coach response ownership", () => {
  it("keeps a hint requested while the initial coach inference is pending", async () => {
    const h = harness();
    const document = globalThis.document;
    globalThis.document = h.deps.document;
    const pending = prefetchTrainCoach(h.prompt, h.deps);
    expect(pending).toBeInstanceOf(Promise);
    h.trainState.trainHintLevel = 2;
    h.banner.title = "Hint";
    h.banner.sub = "Move the pawn";
    h.coach.resolve({ promptTip: "Generic idea" });
    await pending;
    globalThis.document = document;
    expect(h.banner.title).toBe("Hint");
    expect(h.banner.sub).toBe("Move the pawn");
    expect(h.prompt.phaseCoach).toEqual({ promptTip: "Generic idea" });
  });

  it.each(["correct", "reveal"])("does not replace the %s banner with an earlier miss", async (state) => {
    const h = harness();
    h.prompt.kind = "due";
    const submit = compile("async function submitSmartMove(", h.deps);
    const miss = submit("d2d4");
    await vi.waitFor(() => expect(h.banner.dataset.state).toBe("wrong"));
    h.sleepGate.resolve();
    await miss;
    h.banner.dataset.state = state;
    h.banner.title = state === "correct" ? "Got it this time" : "It's e4";
    h.banner.sub = "Current feedback";
    h.coach.resolve({ tip: "Earlier miss explanation" });
    await Promise.resolve();
    expect(h.banner.dataset.state).toBe(state);
    expect(h.banner.sub).toBe("Current feedback");
    expect(h.deps.rememberSmartSession).toHaveBeenCalledWith({ attempt: 2 });
  });

  it("shows a new move again after a slip, with its arrow", async () => {
    const h = harness();
    const submit = compile("async function submitSmartMove(", { ...h.deps, trainTeachLine: () => "Takes the center." });
    h.sleepGate.resolve();
    await submit("d2d4");
    expect(h.banner).toMatchObject({ dataset: { state: "reveal" }, title: "It's e4", sub: "Takes the center. Play it to continue." });
    expect(h.deps.boards.train.setEngineArrow).toHaveBeenLastCalledWith("e2e4");
  });

  it("does not ask the model about a due review card the player is still solving", () => {
    const h = harness();
    h.prompt.kind = "due";
    expect(prefetchTrainCoach(h.prompt, h.deps)).toBeUndefined();
  });

  it("puts the phase tip under a rebuilt New move banner", async () => {
    const h = harness();
    const document = globalThis.document;
    globalThis.document = h.deps.document;
    const pending = prefetchTrainCoach(h.prompt, h.deps);
    // The teach banner renders after the coach was asked for; when the answer
    // lands its line must replace the generic one.
    h.banner.title = "New move: e4";
    h.banner.dataset.state = "teach";
    h.coach.resolve({ tip: "Claims space." });
    await pending;
    globalThis.document = document;
    expect(h.banner.sub).toContain("Claims space.");
  });
});
