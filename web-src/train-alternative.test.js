// Another repertoire move at the drilled position (1.d4 d5 when the card drills
// 1...Nf6) is prep, not a miss: Due and Rehearse both play it, slide it back and
// reopen the same prompt with nothing graded.
import { describe, expect, it, vi } from "vitest";
import { appSource } from "./test-app-source.js";
import { asSlices } from "./state/as-slices.fixture.js";

const source = appSource();
function compile(marker, deps) {
  const start = source.indexOf(marker);
  if (start < 0) throw new Error(`not found: ${marker}`);
  const end = source.indexOf("\n}\n", start) + 2;
  return new Function(...Object.keys(deps), `return (${source.slice(start, end)});`)(...Object.values(deps));
}

const FEN = "rnbqkbnr/pppppppp/8/8/3P4/8/PPP1PPPP/RNBQKBNR b KQkq - 0 1";

function shared() {
  const board = { setPosition: vi.fn(), setEngineArrow: vi.fn() };
  const deps = {
    ...asSlices({ trainHintLevel: 0 }), 
    boards: { train: board },
    optimisticBoardMove: vi.fn(async (target, fen, move, cue) => {
      target.setPosition({ fen: "after", legalMoves: [], lastMove: move, cue });
    }),
    setTrainBanner: vi.fn(),
    sleep: async () => {},
    syncTrainSessionControls: vi.fn(),
  };
  deps.answerAlternative = compile("async function answerAlternative(", deps);
  return { deps, board };
}

describe("another repertoire move", () => {
  it("in the Due queue is not graded and the same card stays", async () => {
    const { deps, board } = shared();
    const prompt = {
      kind: "due", fen_before: FEN, expected_uci: "g8f6", expected_san: "Nf6", expected_node_id: "nf6", legal_moves: ["d7d5", "g8f6"],
      target: { alternatives: [{ uci: "d7d5", san: "d5" }] },
    };
    const smart = { prompt, attempt: 1, queue: [], cardIndex: 0 };
    deps.trainState.smart = smart;
    const queueTrainAttempt = vi.fn();
    const submit = compile("async function submitSmartMove(", {
      ...deps, clearBlitzTimer: vi.fn(), optimisticBoardMove: vi.fn(async () => {}), startBlitzTimer: vi.fn(), queueTrainAttempt,
    });
    await submit("d7d5");
    expect(queueTrainAttempt).not.toHaveBeenCalled();
    expect(deps.setTrainBanner).toHaveBeenCalledWith("review", "Also in your repertoire", expect.stringContaining("d5"));
    expect(smart.attempt).toBe(1);
    expect(smart.prompt).toBe(prompt);
    expect(board.setPosition).toHaveBeenLastCalledWith(expect.objectContaining({ fen: FEN, legalMoves: prompt.legal_moves }));
    expect(deps.trainState.trainBusy).toBe(false);
  });

  it("from another repertoire names both repertoires", async () => {
    const { deps } = shared();
    const prompt = {
      kind: "due", fen_before: FEN, expected_uci: "g8f6", expected_san: "Nf6", expected_node_id: "nf6", legal_moves: ["d7d5", "g8f6"],
      target: { alternatives: [{ uci: "d7d5", san: "d5", repertoire_name: "Black backup" }] },
    };
    const smart = { prompt, attempt: 1, queue: [{ repertoire_name: "Black main" }], cardIndex: 0 };
    deps.trainState.smart = smart;
    const queueTrainAttempt = vi.fn();
    const submit = compile("async function submitSmartMove(", {
      ...deps, clearBlitzTimer: vi.fn(), optimisticBoardMove: vi.fn(async () => {}), startBlitzTimer: vi.fn(), queueTrainAttempt,
    });
    await submit("d7d5");
    expect(queueTrainAttempt).not.toHaveBeenCalled();
    expect(deps.setTrainBanner).toHaveBeenCalledWith("review", "Also in your repertoire", "d5 is your prep in Black backup. This card drills Black main.");
  });

  it("re-enables Hint and Skip after the card repaints while busy", async () => {
    const { deps } = shared();
    const elements = Object.fromEntries(["train-banner", "train-hint", "train-skip", "play-takeback", "play-resign"].map(id =>
      [id, { dataset: { state: "review" }, disabled: true }]));
    deps.syncTrainSessionControls = compile("function syncTrainSessionControls(", {
      ...asSlices(deps.appState), document: { getElementById: id => elements[id] }, syncTrainScreen: vi.fn(), syncViewHeads: vi.fn(),
    });
    const answer = compile("async function answerAlternative(", deps);
    await answer({ fen: FEN, playedUci: "d7d5", san: "d5", still: () => true, reopen: async () => {
      deps.syncTrainSessionControls();
      expect(elements["train-hint"].disabled).toBe(true);
      expect(elements["train-skip"].disabled).toBe(true);
    } });
    expect(elements["train-hint"].disabled).toBe(false);
    expect(elements["train-skip"].disabled).toBe(false);
  });

  it("releases busy controls when reopening fails, but never changes a replacement run", async () => {
    const { deps } = shared();
    const reopen = vi.fn(async () => { throw new Error("render failed"); });
    await expect(deps.answerAlternative({ fen: FEN, playedUci: "d7d5", san: "d5", still: () => true, reopen })).rejects.toThrow("render failed");
    expect(deps.trainState.trainBusy).toBe(false);
    expect(deps.syncTrainSessionControls).toHaveBeenCalledOnce();
    deps.syncTrainSessionControls.mockClear();
    reopen.mockClear();
    await deps.answerAlternative({ fen: FEN, playedUci: "d7d5", san: "d5", still: () => false, reopen });
    expect(reopen).not.toHaveBeenCalled();
    expect(deps.syncTrainSessionControls).not.toHaveBeenCalled();
    expect(deps.trainState.trainBusy).toBe(true);
  });
});
