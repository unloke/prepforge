import { Chess } from "chess.js";
import { prepKey } from "./prep-match.js";
import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { localBoardAfterMove, localBoardInfo } from "./chess-local.js";
import { pickOpponentReply, playPositionAfterReply, replyReasonNote } from "./train-opponent.js";
import { appSource } from "./test-app-source.js";
import { maiaErrorText } from "./maia-init-notice.js";
import { takebackToUserMove } from "./train-play.js";
import { asSlices } from "./state/as-slices.fixture.js";

const source = appSource();
function compile(marker, deps) {
  const start = source.indexOf(marker);
  const end = source.indexOf("\n}\n", start) + 2;
  return new Function(...Object.keys(deps), `return (${source.slice(start, end)});`)(...Object.values(deps));
}
function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
const FEN = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1";
const STATS = { totalGames: 100, moves: [{ uci: "e7e5", total: 100, share: 1 }] };
function harness() {
  const play = { active: true, book: "explorer", fen: FEN, ply: 0, history: [] };
  const appState = { play };
  const board = { fen: FEN, setPosition(next) { Object.assign(this, next); }, setPremove: vi.fn() };
  const banner = { title: "Opponent thinking…" };
  const explorer = deferred();
  const deps = {
    ...asSlices(appState), boards: { train: board }, boardInfo: async (fen) => localBoardInfo(fen),
    boardAfterMove: async (fen, uci) => localBoardAfterMove(fen, uci),
    fetchPlayExplorer: vi.fn(() => explorer.promise), fetchPlayMaia: vi.fn(async () => []),
    pickOpponentReply, playPositionAfterReply, replyReasonNote,
    playThinkingSub: () => "Explorer → Maia",
    playRepertoireReplies: () => [], playChildren: () => [], playBookLabel: () => "Explorer",
    playAdvanceNode: () => ({}), playCursorSnapshot: () => ({}),
    recordPlayPly: (ply) => appState.play.history.push(ply),
    setTrainBanner: (state, title, sub) => { banner.title = title; banner.sub = sub; },
    paintPlayPosition: (next) => { board.setPosition(next); banner.title = next.banner; },
    updateTrainTurnBadge: vi.fn(), syncTrainSessionControls: vi.fn(),
    maiaErrorText: (error) => String(error?.message || "Maia could not start."),
    endPlayGame: vi.fn((title, failure) => { play.active = false; play.ended = title; play.failure = failure; }),
    submitPlayMove: vi.fn(),
  };
  const reply = compile("async function playOpponentReply(", deps);
  return { play, ...asSlices(appState), appState, board, banner, explorer, deps, reply };
}

describe("Play opponent response ownership", () => {
  it("names the real reason on the board, and says to retry", () => {
    const reason = maiaErrorText;
    expect(reason(new Error("weight size mismatch: download truncated"))).toContain("download failed");
    // The stall case is its own message: a download that stopped part-way is not
    // the same problem as a download that failed.
    expect(reason(new Error("weight download stalled: no bytes from /m.onnx for 20s"))).toContain("stopped part-way");
    expect(reason(new Error("Maia3 predict timed out after 20000ms"))).toContain("in time");
    expect(reason(new Error("Failed to fetch"))).toContain("download failed");
    // A server status names the status, never the raw URL.
    expect(reason(new Error("weight fetch 503 for https://cdn/x.onnx"))).toBe("The Maia download failed (HTTP 503). Retry.");
    expect(reason(new Error("weight fetch 404 for https://cdn/x.onnx"))).not.toContain("https://");
    expect(reason(new Error("sha256 mismatch for x.onnx: got ab != manifest cd"))).toContain("Retry");
    expect(reason(new Error("Maia3 worker request failed"))).toBe("Maia3 worker request failed");
    // A runtime that would not start is not shown as its raw WebAssembly trap.
    expect(reason(new Error("no available backend found. ERR: [wasm] RuntimeError: call_indirect to a signature that does not match"))).toBe("Maia could not start. Reload the page.");
    expect(reason(undefined)).toContain("could not start");
  });

  it("an opponent that cannot play ends the game with its reason, and is not saved as a run", () => {
    const end = source.slice(source.indexOf("function endPlayGame("), source.indexOf("\n}\n", source.indexOf("function endPlayGame(")));
    expect(end).toContain("if (play.history?.length && !failure) {");
    expect(end).toContain("showTrainResult({ ...playResult(play), runId: `play:${play.startedAt}` });");
  });

  it("the palette's practice and Lucky actions open Train the way its Home rows do", async () => {
    const openTrain = vi.fn(async () => true);
    const onFeelingLucky = vi.fn();
    const palette = readFileSync(new URL("./palette.js", import.meta.url), "utf8");
    const at = palette.indexOf("async function runPaletteItem(");
    const run = new Function("closePalette", "switchView", "openTrain", "onFeelingLucky", "appState", "ensureSession", "setReplaySection", "dismissTransientOverlays",
      `return (${palette.slice(at, palette.indexOf("\n}\n", at) + 2)});`)(vi.fn(), vi.fn(), openTrain, onFeelingLucky, { signedIn: true }, vi.fn(), vi.fn(), vi.fn());
    await run({ action: "play-human" });
    expect(openTrain).toHaveBeenLastCalledWith({ mode: "play" });
    await run({ action: "feeling-lucky" });
    expect(openTrain).toHaveBeenLastCalledWith({ mode: "play", autostart: false });
    expect(onFeelingLucky).toHaveBeenCalled();
    await run({ action: "start-training" });
    expect(openTrain).toHaveBeenLastCalledWith({ mode: "smart" });
  });

  it("the palette's Lucky action stops when Train entry is not confirmed", async () => {
    const openTrain = vi.fn(async () => false);
    const onFeelingLucky = vi.fn();
    const palette = readFileSync(new URL("./palette.js", import.meta.url), "utf8");
    const at = palette.indexOf("async function runPaletteItem(");
    const run = new Function("closePalette", "switchView", "openTrain", "onFeelingLucky", "appState", "ensureSession", "setReplaySection", "dismissTransientOverlays",
      `return (${palette.slice(at, palette.indexOf("\n}\n", at) + 2)});`)(vi.fn(), vi.fn(), openTrain, onFeelingLucky, { signedIn: true }, vi.fn(), vi.fn(), vi.fn());
    await run({ action: "feeling-lucky" });
    expect(openTrain).toHaveBeenCalledWith({ mode: "play", autostart: false });
    expect(onFeelingLucky).not.toHaveBeenCalled();
  });
  function startHarness() {
    const info = deferred();
    const appState = { trainMode: "play", signedIn: true };
    const paint = vi.fn();
    const deps = {
      playPositionAfterReply,
      ...asSlices(appState), START_FEN: FEN, playBook: () => "maia", playPickerColor: () => "white",
      resolvePlayColor: () => "white", effectiveMaiaRating: () => 1500, boardInfo: () => info.promise,
      document: { getElementById: () => ({ hidden: false }) }, boards: { train: { setOrientation: vi.fn() } },
      paintPlayPosition: paint, playBookLabel: () => "Maia", isStartFen: () => true,
      sideToMoveFromFen: () => "white", setStatus: vi.fn(), setStatusError: vi.fn(),
      syncTrainPickerVisibility: vi.fn(), syncTrainSessionControls: vi.fn(), syncWorkspaceUrl: vi.fn(),
      updateTrainTurnBadge: vi.fn(), playOpponentReply: vi.fn(), renderPlayTrail: vi.fn(),
      getSharedMaia3Provider: vi.fn(() => ({ warmup: vi.fn(() => new Promise(() => {})) })),
    };
    return { ...asSlices(appState), appState, info, paint, deps, start: compile("async function startPlaySession(", deps) };
  }

  it("starts loading Maia while the player considers their first move without blocking the board", async () => {
    const h = startHarness();
    const pending = h.start();
    h.info.resolve(localBoardInfo(FEN));
    expect(await pending).toBe(true);
    expect(h.deps.getSharedMaia3Provider).toHaveBeenCalledOnce();
    expect(h.paint).toHaveBeenCalledOnce();
    expect(h.deps.playOpponentReply).not.toHaveBeenCalled();
  });

  it("does not download Maia for a selected Explorer opponent", async () => {
    const h = startHarness();
    h.deps.playBook = () => "explorer";
    h.start = compile("async function startPlaySession(", h.deps);
    const pending = h.start();
    h.info.resolve(localBoardInfo(FEN));
    expect(await pending).toBe(true);
    expect(h.deps.getSharedMaia3Provider).not.toHaveBeenCalled();
  });

  it("does not install a practice session after switching modes during Start", async () => {
    const h = startHarness();
    const pending = h.start();
    h.trainState.trainMode = "smart";
    h.info.resolve(localBoardInfo(FEN));
    await pending;
    expect(h.trainState.play).toBeUndefined();
    expect(h.paint).not.toHaveBeenCalled();
  });

  it("only installs the latest overlapping practice Start", async () => {
    const h = startHarness();
    const first = h.start();
    const second = h.start();
    h.info.resolve(localBoardInfo(FEN));
    await Promise.all([first, second]);
    expect(h.paint).toHaveBeenCalledTimes(1);
  });
  it("does not report a stale Start failure over the newly selected mode", async () => {
    const h = startHarness();
    const pending = h.start();
    h.trainState.trainMode = "smart";
    h.info.reject(new Error("old board load failed"));
    await pending;
    expect(h.deps.setStatusError).not.toHaveBeenCalled();
  });
  it("ignores a delayed start confirmation after leaving Practice game", async () => {
    const h = startHarness();
    const smart = { cardIndex: 2 };
    h.trainState.trainMode = "smart";
    h.trainState.smart = smart;
    expect(await h.start()).toBe(false);
    expect(h.trainState.smart).toBe(smart);
    expect(h.paint).not.toHaveBeenCalled();
  });
  it("only applies the latest of overlapping replies for the same position", async () => {
    const h = harness();
    const newerExplorer = deferred();
    h.deps.fetchPlayExplorer.mockImplementationOnce(() => h.explorer.promise)
      .mockImplementationOnce(() => newerExplorer.promise);
    const first = h.reply();
    await vi.waitFor(() => expect(h.deps.fetchPlayExplorer).toHaveBeenCalledTimes(1));
    const second = h.reply();
    await vi.waitFor(() => expect(h.deps.fetchPlayExplorer).toHaveBeenCalledTimes(2));
    h.explorer.resolve(STATS);
    await first;
    expect(h.play.history).toEqual([]);
    expect(h.board.fen).toBe(FEN);
    newerExplorer.resolve(STATS);
    await second;
    expect(h.play.history).toHaveLength(1);
    expect(h.play.ply).toBe(1);
    expect(h.board.fen).toBe(localBoardAfterMove(FEN, "e7e5").board.fen);
  });

  it.each([["g1f3", true], ["e4d5", false], [null, false]])("revalidates queued %s after the opponent lands", async (premove, valid) => {
    const h = harness();
    h.play.premove = premove;
    const pending = h.reply();
    h.explorer.resolve(STATS);
    await pending;
    expect(h.play.premove).toBeNull();
    expect(h.board.setPremove).toHaveBeenCalledWith(null);
    expect(h.deps.submitPlayMove).toHaveBeenCalledTimes(valid ? 1 : 0);
    if (valid) expect(h.deps.submitPlayMove).toHaveBeenCalledWith(premove);
  });

  it.each(["restart", "resign", "takeback"])("drops an Explorer reply after %s", async (action) => {
    const h = harness();
    const pending = h.reply();
    await vi.waitFor(() => expect(h.deps.fetchPlayExplorer).toHaveBeenCalled());
    if (action === "restart") h.trainState.play = { ...h.play, history: [] };
    else if (action === "resign") h.play.active = false;
    else h.play.fen = localBoardAfterMove(FEN, "d7d5").board.fen;
    h.board.fen = "Current board";
    h.banner.title = "Current banner";
    h.explorer.resolve(STATS);
    await pending;
    expect(h.board.fen).toBe("Current board");
    expect(h.banner.title).toBe("Current banner");
    expect(h.trainState.play.history).toEqual([]);
    expect(h.play.ply).toBe(0);
  });

  it("names the Maia failure instead of blaming the book", async () => {
    const h = harness();
    h.deps.fetchPlayMaia.mockImplementation(async () => ({ error: new Error("Maia3 worker request failed") }));
    const pending = h.reply();
    h.explorer.resolve({ totalGames: 0, moves: [] });
    await pending;
    expect(h.play.active).toBe(false);
    expect(h.deps.endPlayGame).toHaveBeenCalledWith("Opponent unavailable", "Maia3 worker request failed");
    // The one reason that means "the move generator returned nothing" is NOT given.
    expect(h.play.failure).not.toContain("no legal move");
  });

  it("stops serial Explorer reads once the game leaves the database", async () => {
    const h = harness();
    h.deps.fetchPlayExplorer.mockResolvedValue({ totalGames: 0, moves: [] });
    h.deps.fetchPlayMaia.mockResolvedValue([{ move_uci: "e7e5", probability: 1 }]);
    await h.reply();
    const firstHistory = h.play.history.length;
    h.play.fen = localBoardAfterMove(h.play.fen, "g1f3").board.fen;
    h.deps.fetchPlayMaia.mockResolvedValue([{ move_uci: "b8c6", probability: 1 }]);
    await h.reply();
    expect(h.deps.fetchPlayExplorer).toHaveBeenCalledTimes(1);
    expect(h.deps.fetchPlayMaia).toHaveBeenCalledTimes(2);
    expect(h.play.history).toHaveLength(firstHistory + 1);
  });

  it("keeps querying Explorer while the book still has a reply", async () => {
    const h = harness();
    h.deps.fetchPlayExplorer.mockResolvedValue(STATS);
    await h.reply();
    h.play.fen = localBoardAfterMove(h.play.fen, "g1f3").board.fen;
    h.deps.fetchPlayExplorer.mockResolvedValue({ totalGames: 100, moves: [{ uci: "b8c6", share: 1 }] });
    await h.reply();
    expect(h.deps.fetchPlayExplorer).toHaveBeenCalledTimes(2);
    expect(h.deps.fetchPlayMaia).not.toHaveBeenCalled();
  });

  it("rechecks the book after taking back into an earlier position", async () => {
    const h = harness();
    h.play.startFen = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
    h.play.userColor = "white";
    h.deps.fetchPlayExplorer.mockResolvedValue({ totalGames: 0, moves: [] });
    h.deps.fetchPlayMaia.mockResolvedValue([{ move_uci: "e7e5", probability: 1 }]);
    await h.reply();
    const takeback = compile("async function takebackPlaySession(", { ...h.deps,
      takebackToUserMove, renderPlayTrail: vi.fn(), savePracticeGame: vi.fn(), currentOwnerId: () => "owner", playOpponentReply: h.reply,
      sideToMoveFromFen: (fen) => fen.split(" ")[1] === "w" ? "white" : "black",
    });
    await takeback();
    expect(h.play.fen).toBe(h.play.startFen);
    h.play.fen = localBoardAfterMove(h.play.fen, "e2e4").board.fen;
    h.deps.fetchPlayExplorer.mockResolvedValue(STATS);
    await h.reply();
    expect(h.deps.fetchPlayExplorer).toHaveBeenCalledTimes(2);
    expect(h.deps.fetchPlayMaia).toHaveBeenCalledTimes(1);
  });

  it("keeps the no-legal-move message for an empty move generator", async () => {
    const h = harness();
    h.deps.fetchPlayMaia.mockImplementation(async () => []);
    const pending = h.reply();
    h.explorer.resolve({ totalGames: 0, moves: [] });
    await pending;
    expect(h.deps.endPlayGame).toHaveBeenCalledWith("No reply from the opponent", "The opponent has no legal move from this book.");
  });

  it("drops a Maia reply when the session ends during inference", async () => {
    const h = harness();
    const maia = deferred();
    h.deps.fetchPlayMaia.mockImplementation(() => maia.promise);
    const pending = h.reply();
    h.explorer.resolve({ totalGames: 0, moves: [] });
    await vi.waitFor(() => expect(h.deps.fetchPlayMaia).toHaveBeenCalled());
    h.play.active = false;
    h.banner.title = "Resigned";
    maia.resolve([{ move_uci: "e7e5", probability: 1 }]);
    await pending;
    expect(h.banner.title).toBe("Resigned");
    expect(h.board.fen).toBe(FEN);
    expect(h.play.history).toEqual([]);
  });
});

it("ends Practice on dead material, fifty moves or a third occurrence, respecting takeback", () => {
  for (const piece of ["8", "3B4", "3N4"]) {
    const info = localBoardInfo("7k/8/8/8/8/" + piece + "/8/4K3 w - - 0 1");
    expect(playPositionAfterReply(info).result).toBe("1/2-1/2");
  }
  const rook = "7k/8/8/8/8/3R4/8/4K3 w - - ";
  expect(playPositionAfterReply(localBoardInfo(rook + "99 51")).active).toBe(true);
  expect(playPositionAfterReply(localBoardInfo(rook + "100 51")).result).toBe("1/2-1/2");
  const c = new Chess(), play = { startFen: c.fen(), history: [] };
  for (const san of "Nf3 Nf6 Ng1 Ng8 Nf3 Nf6 Ng1 Ng8".split(" ")) {
    c.move(san);
    play.history.push({ fenAfter: c.fen() });
  }
  expect(playPositionAfterReply(localBoardInfo(c.fen()), play).result).toBe("1/2-1/2");
  play.history.pop();
  c.undo();
  expect(playPositionAfterReply(localBoardInfo(c.fen()), play).active).toBe(true);
});

it("rejoins an enabled Practice line through a different move order", () => {
  const c = new Chess(), nodes = [{ id: "r", fen_after: c.fen() }];
  for (const san of "Nf3 d5 g3 c5 Bg2".split(" ")) {
    const move = c.move(san);
    nodes.push({ id: "n" + nodes.length, fen_after: c.fen(), uci: move.lan, parent_id: nodes.at(-1).id });
  }
  const normalize = compile("function normalizePlayRepertoire(", { prepKey });
  const cursors = compile("function playCursorsAtFen(", { prepKey });
  const alt = new Chess();
  for (const san of "g3 d5 Nf3 c5".split(" ")) alt.move(san);
  const load = () => normalize({ repertoire_id: "rep", nodes });
  const play = { fen: alt.fen(), repertoires: [load()], repertoireCursors: { rep: [] } };
  const advance = compile("function playAdvanceNode(", { trainState: { play }, playCursorSnapshot: () => ({}), playCursorsAtFen: cursors });
  advance("c7c5");
  expect(play.repertoireCursors.rep).toEqual(["n4"]);
  nodes[1].is_enabled = false;
  expect(cursors([load()], alt.fen()).rep).toEqual([]);
});
