import { expect, it, describe, vi } from "vitest";
import { appSource } from "./test-app-source.js";
import { asSlices } from "./state/as-slices.fixture.js";

// The latest-game path is one import (Analyze's "Last game" and the watcher's
// "You just finished a game!" card) and one watch loop. These read the real
// functions out of the app source so a change to either cannot slip past.
const source = appSource();
function body(marker) {
  const start = source.indexOf(marker);
  if (start < 0) throw new Error(`not found: ${marker}`);
  return source.slice(start, source.indexOf("\n}\n", start) + 2);
}

function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

// ---- importLatestGame ------------------------------------------------------
function importHarness({ pgn = '[White "me"]\n[Black "them"]\n\n1. e4 e5 *', white = "me", black = "them", id = "g1", source_account = null, loadFails = false } = {}) {
  const nameField = { focus: vi.fn() };
  const input = { value: "" }, button = { dataset: {}, disabled: false };
  const game = { has_game: true, lichess_id: id, white, black, source_account, pgn };
  const order = [], appState = { accountUserId: 'u1', ownerGeneration: 0, lichessUsername: 'me' };
  const api = vi.fn(async () => ({ ...game, pgn }));
  const deps = {
    ...asSlices(appState),
    currentOwnerId: () => appState.accountUserId,
    holdNewGameNudge: vi.fn(() => vi.fn()),
    lastGameNames: vi.fn(() => ["me"]), switchView: vi.fn(),
    api, latestLichessGame: api,
    setStatus: vi.fn(),
    setStatusError: vi.fn(),
    markLichessSeen: vi.fn(async () => { order.push("seen"); }),
    orientAnalysisForSelf: vi.fn((w, b, extra) => { order.push(`orient:${w}/${b}:${extra[0] || ""}`); }),
    loadPgnIntoAnalyze: vi.fn(async () => { order.push("load"); return !loadFails; }),
    runAnalysis: vi.fn(async () => { order.push("run"); }),
    document: { getElementById: id => id === 'pgn-input' ? input : button, querySelector: () => nameField },
  };
  const actions = new Function(...Object.keys(deps), `let analysisRecallSeq = 0;
    function invalidateAnalysisSource() { return ++analysisRecallSeq; }
    ${body('function latestGameHandoff(')}
    ${body('export async function importLatestGame(').replace('export ', '')}
    ${body('export async function fetchMyLichessGame(').replace('export ', '')}
    return { run: importLatestGame, fetch: fetchMyLichessGame, supersede: invalidateAnalysisSource };`)(...Object.values(deps));
  return { ...actions, nameField, input, button, deps, order, game };
}

describe("importLatestGame", () => {
  it("orients for this game BEFORE the move list loads, and again after", async () => {
    const h = importHarness({ white: "them", black: "me" });
    await h.run(h.game);
    const orients = h.order
      .map((step, index) => ({ step, index }))
      .filter(({ step }) => step.startsWith("orient"));
    expect(orients).toHaveLength(2);
    // The board is flipped before the async Analyze handoff, so the previous
    // game's perspective never shows over this one.
    expect(orients[0].index).toBeLessThan(h.order.indexOf("load"));
    expect(orients[1].index).toBeGreaterThan(h.order.indexOf("load"));
  });

  it("passes the game's source account as an extra Self identity", async () => {
    const h = importHarness({ white: "them", black: "alt_handle", source_account: "alt_handle" });
    await h.run(h.game);
    expect(h.deps.orientAnalysisForSelf).toHaveBeenCalledWith("them", "alt_handle", ["alt_handle"]);
  });

  it("acknowledges the game only after its PGN handoff succeeds", async () => {
    const h = importHarness({ id: "g-new" });
    await h.run(h.game);
    expect(h.deps.markLichessSeen).toHaveBeenCalledTimes(1);
    expect(h.deps.markLichessSeen).toHaveBeenCalledWith("g-new");
    expect(h.order.indexOf("seen")).toBeGreaterThan(h.order.indexOf("load"));
  });

  it("fetches the full game when the watcher's light probe carried no PGN", async () => {
    const h = importHarness({ id: "g-light" });
    h.game.pgn = "";
    await h.run(h.game);
    expect(h.deps.api).toHaveBeenCalledWith();
    expect(h.input.value).toContain("[White");
  });

  it("asks for a name in Games when it knows none, instead of a Lichess sign-in", async () => {
    const h = importHarness();
    h.deps.lastGameNames.mockReturnValue([]);
    await h.fetch();
    expect(h.deps.switchView).toHaveBeenCalledWith("replay");
    expect(h.deps.replayState.replaySection).toBe("games");
    expect(h.nameField.focus).toHaveBeenCalledOnce();
    expect(h.deps.latestLichessGame).not.toHaveBeenCalled();
  });

  it("never acknowledges a game it could not load", async () => {
    const h = importHarness({ id: "g-fail" });
    h.game.pgn = "";
    h.deps.api.mockRejectedValueOnce(Object.assign(new Error("lichess down"), { status: 502 }));
    expect(await h.run(h.game)).toBe(false);
    expect(h.deps.markLichessSeen).not.toHaveBeenCalled();
    expect(h.deps.runAnalysis).not.toHaveBeenCalled();
  });
  it('uses the full response metadata when the latest game changes during the fetch', async () => {
    const h = importHarness();
    const newer = { ...h.game, lichess_id: 'g2', white: 'opponent2', black: 'alt', source_account: 'alt', pgn: '[White "opponent2"]\n[Black "alt"]\n\n1. d4 d5 *' };
    h.game.pgn = '';
    h.deps.api.mockResolvedValueOnce(newer);
    expect(await h.run(h.game)).toBe(true);
    expect(h.input.value).toBe(newer.pgn);
    expect(h.deps.orientAnalysisForSelf).toHaveBeenCalledWith('opponent2', 'alt', ['alt']);
    expect(h.deps.markLichessSeen).toHaveBeenCalledExactlyOnceWith('g2');
  });

  it('does not acknowledge or analyze a rejected PGN', async () => {
    const h = importHarness({ loadFails: true });
    expect(await h.run(h.game)).toBe(false);
    expect(h.deps.markLichessSeen).not.toHaveBeenCalled();
    expect(h.deps.runAnalysis).not.toHaveBeenCalled();
    expect(h.deps.setStatusError).toHaveBeenCalled();
  });

  it.each(['owner', 'source'])('discards a full response after the %s changes', async change => {
    const h = importHarness(), response = deferred(), full = { ...h.game };
    h.game.pgn = '';
    h.deps.api.mockReturnValueOnce(response.promise);
    const importing = h.run(h.game);
    h.input.value = 'the newer choice';
    if (change === 'owner') h.deps.appState.accountUserId = 'u2';
    else h.supersede();
    response.resolve(full);
    expect(await importing).toBe(false);
    expect(h.input.value).toBe('the newer choice');
    expect(h.deps.orientAnalysisForSelf).not.toHaveBeenCalled();
    expect(h.deps.markLichessSeen).not.toHaveBeenCalled();
    expect(h.deps.runAnalysis).not.toHaveBeenCalled();
  });

  it('does not finish a handoff from an earlier login of the same owner', async () => {
    const h = importHarness(), load = deferred();
    h.deps.loadPgnIntoAnalyze.mockReturnValueOnce(load.promise);
    const importing = h.run(h.game);
    h.deps.appState.ownerGeneration++;
    load.resolve(true);
    expect(await importing).toBe(false);
    expect(h.deps.orientAnalysisForSelf).toHaveBeenCalledTimes(1);
    expect(h.deps.markLichessSeen).not.toHaveBeenCalled();
    expect(h.deps.runAnalysis).not.toHaveBeenCalled();
  });

  it('re-enables Last game so a second completed game can be loaded', async () => {
    const h = importHarness();
    await h.fetch();
    expect(h.button.disabled).toBe(false);
    await h.fetch();
    expect(h.deps.runAnalysis).toHaveBeenCalledTimes(2);
    expect(h.button.disabled).toBe(false);
  });

  it('an older button request cannot overwrite or re-enable a newer one', async () => {
    const h = importHarness(), first = deferred(), second = deferred();
    h.deps.api.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const older = h.fetch();
    h.deps.appState.ownerGeneration++;
    const newer = h.fetch();
    first.resolve(h.game);
    await older;
    expect(h.button.disabled).toBe(true);
    expect(h.input.value).toBe('');
    second.resolve({ ...h.game, lichess_id: 'g2' });
    await newer;
    expect(h.button.disabled).toBe(false);
    expect(h.deps.markLichessSeen).toHaveBeenCalledExactlyOnceWith('g2');
  });
});
