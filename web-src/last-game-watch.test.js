import { expect, it, describe, vi } from "vitest";
import { watchHarness, deferred, gamePayload, seenWrites, compares } from "./last-game-watch.fixture.js";

describe("latest-game watch", () => {
  it("records forgotten prep from new games without a trip to Games", async () => {
    const h = watchHarness({ latestSequence: [gamePayload("base"), gamePayload("fresh", { minutesAgo: 0.2 })] });
    h.deps.postJson.mockImplementation(async (path) => (path === "/api/lichess/compare" ? { misses_recorded: 2 } : { ok: true }));
    h.startLichessGameWatch();
    await h.checkLatestLichessGame();
    expect(compares(h)).toEqual([10]); // seen status only controls the notice
    await h.checkLatestLichessGame();
    await Promise.resolve();
    expect(h.deps.postJson).toHaveBeenCalledWith("/api/lichess/compare", {
      count: 10, purpose: "catch_up", sources: [{ username: "me", pgn: "1. e4 *" }],
    });
    expect(h.deps.setStatus).toHaveBeenCalledWith("2 forgotten moves from your games added to training");
  });

  it("catches up on games played while away once per newest game, without acknowledging it", async () => {
    const stored = new Map();
    vi.stubGlobal("localStorage", { getItem: (k) => stored.get(k) ?? null, setItem: (k, v) => stored.set(k, String(v)) });
    const visit = async () => {
      const h = watchHarness({ latestSequence: [gamePayload("old", { minutesAgo: 300 })] });
      h.deps.postJson.mockImplementation(async (path) => (path === "/api/lichess/compare" ? { misses_recorded: 0, games: [gamePayload("old")] } : { ok: true }));
      h.startLichessGameWatch();
      await h.checkLatestLichessGame();
      await new Promise((resolve) => setTimeout(resolve, 0));
      return h;
    };
    const first = await visit();
    expect(compares(first)).toEqual([10]);
    expect(first.shown).toHaveLength(0);
    expect(seenWrites(first)).toEqual([]);
    expect(first.deps.setStatus).not.toHaveBeenCalled();
    expect(compares(await visit())).toEqual([]);
    vi.unstubAllGlobals();
  });

  it("retries a failed comparison after acknowledgement without showing a notice again", async () => {
    const h = watchHarness({ latestSequence: [gamePayload("G"), gamePayload("G", { isNew: false })] });
    h.deps.postJson.mockRejectedValueOnce(new Error("offline")).mockResolvedValue({ games: [gamePayload("G")] });
    h.startLichessGameWatch();
    for (let i = 0; i < 3; i++) {
      await h.checkLatestLichessGame();
      await new Promise(resolve => setTimeout(resolve, 0));
    }
    expect(compares(h)).toEqual([10, 10]);
    expect(h.shown).toHaveLength(1);
  });

  it("the first sighting is the silent baseline: an old game is never 'just finished'", async () => {
    const h = watchHarness({ latestSequence: [gamePayload("old", { minutesAgo: 300 })] });
    h.startLichessGameWatch();
    await h.checkLatestLichessGame();
    expect(h.shown).toHaveLength(0);
    expect(h.appState.lichessBaselineId).toBe("old");
  });

  it("opening the app right after a game offers that game on the first sighting", async () => {
    const h = watchHarness({ latestSequence: [gamePayload("just", { minutesAgo: 2 }), gamePayload("just", { minutesAgo: 2 })] });
    h.startLichessGameWatch();
    await h.checkLatestLichessGame();
    expect(h.shown).toHaveLength(1);
    expect(h.shown[0].opts.key).toBe("newgame-just");
    expect(h.appState.lichessBaselineId).toBe("just");
    await h.checkLatestLichessGame();
    expect(h.shown).toHaveLength(1);
  });

  it("the first sighting stays silent for a reviewed game or one finished a while ago", async () => {
    for (const payload of [gamePayload("seen", { minutesAgo: 2, isNew: false }), gamePayload("older", { minutesAgo: 45 })]) {
      const h = watchHarness({ latestSequence: [payload] });
      h.startLichessGameWatch();
      await h.checkLatestLichessGame();
      expect(h.shown).toHaveLength(0);
    }
  });

  it("switching views probes at once, at most every 10 s", async () => {
    const h = watchHarness({ latestSequence: [gamePayload("base"), gamePayload("fresh", { minutesAgo: 0.2 })] });
    h.startLichessGameWatch();
    await h.checkLatestLichessGame();
    h.noteLichessActivity(); // the baseline probe was just now: throttled
    expect(h.probeCount).toBe(1);
    h.appState.lichessLastProbeAt = Date.now() - 11_000;
    const before = h.probeCount;
    h.noteLichessActivity();
    await Promise.resolve();
    await Promise.resolve();
    expect(h.probeCount - before).toBe(1);
    expect(h.shown[0].opts.key).toBe("newgame-fresh");
    h.noteLichessActivity();
    expect(h.probeCount - before).toBe(1);
  });

  it("a status change from in a game to not probes once; an unchanged status costs nothing", async () => {
    const h = watchHarness({ latestSequence: [gamePayload("base"), gamePayload("fresh", { minutesAgo: 0.1 })] });
    h.startLichessGameWatch();
    await h.checkLatestLichessGame();
    const answer = (playing) => ({ ok: true, status: 200, json: async () => [{ id: "me", ...(playing ? { playing: true } : {}) }] });
    for (const playing of [false, true, true]) {
      h.slots.status.mockResolvedValueOnce(answer(playing));
      expect(await h.readLichessStatus()).toBe(10_000);
    }
    expect(h.probeCount).toBe(1);
    expect(h.slots.status).toHaveBeenLastCalledWith("https://lichess.org/api/users/status?ids=me", { cache: "no-store" });
    h.slots.status.mockResolvedValueOnce(answer(false));
    await h.readLichessStatus();
    await h.checkLatestLichessGame();
    expect(h.probeCount).toBe(2);
    expect(h.shown[0].opts.key).toBe("newgame-fresh");
  });

  it("backs off a minute after a 429 and never probes on a failed read", async () => {
    const h = watchHarness({ latestSequence: [gamePayload("base")] });
    h.startLichessGameWatch();
    await h.checkLatestLichessGame();
    h.slots.status.mockResolvedValueOnce({ ok: false, status: 429 });
    expect(await h.readLichessStatus()).toBe(60_000);
    h.slots.status.mockRejectedValueOnce(new Error("offline"));
    expect(await h.readLichessStatus()).toBe(10_000);
    expect(h.probeCount).toBe(1);
  });

  it("a game finished while away is offered once, and a repeat probe stays quiet", async () => {
    const h = watchHarness({
      latestSequence: [gamePayload("base"), gamePayload("fresh", { minutesAgo: 0.2 }), gamePayload("fresh", { minutesAgo: 0.2 })],
    });
    h.startLichessGameWatch();
    await h.checkLatestLichessGame();
    await h.checkLatestLichessGame();
    expect(h.shown).toHaveLength(1);
    expect(h.shown[0].opts.title).toBe("You just finished a game!");
    await h.checkLatestLichessGame();
    expect(h.shown).toHaveLength(1);
  });

  it("a burst of focus/visibility signals shares one probe", async () => {
    const h = watchHarness({ latestSequence: [gamePayload("base")] });
    h.startLichessGameWatch();
    await h.checkLatestLichessGame();
    h.appState.lichessLastProbeAt = 0;
    const before = h.probeCount;
    h.listeners.get("win:focus")();
    h.listeners.get("doc:visibilitychange")();
    h.listeners.get("win:focus")();
    await Promise.resolve();
    await Promise.resolve();
    expect(h.probeCount - before).toBe(1);
  });

  it("an immediate second burst is throttled; a later one probes again", async () => {
    const h = watchHarness({ latestSequence: [gamePayload("base")] });
    h.startLichessGameWatch();
    await h.checkLatestLichessGame();
    h.appState.lichessLastProbeAt = 0;
    const before = h.probeCount;
    h.listeners.get("win:focus")();
    h.listeners.get("win:focus")();
    expect(h.probeCount - before).toBe(1);
    // The in-flight probe settles, then the throttle window is pretended past.
    await h.checkLatestLichessGame();
    h.appState.lichessLastProbeAt = 0;
    h.listeners.get("win:focus")();
    expect(h.probeCount - before).toBe(2);
  });

  it("a probe that was in flight when the game was acknowledged cannot re-show it", async () => {
    // The probe answers with the SAME game the user just loaded through Last game.
    const h = watchHarness({
      latestSequence: [gamePayload("base"), gamePayload("handled", { minutesAgo: 0.2 })],
    });
    h.startLichessGameWatch();
    await h.checkLatestLichessGame();
    await h.markLichessSeen("handled");
    await h.checkLatestLichessGame();
    expect(h.shown).toHaveLength(0);
  });

  it("dismissing the card is not an acknowledgement of a different game", async () => {
    const h = watchHarness({
      latestSequence: [gamePayload("base"), gamePayload("shown", { minutesAgo: 0.2 })],
    });
    h.startLichessGameWatch();
    await h.checkLatestLichessGame();
    await h.checkLatestLichessGame();
    expect(h.shown).toHaveLength(1);
    h.dismissNewGameNudge();
    expect(h.shown[0].card.dismiss).toHaveBeenCalled();
    expect(seenWrites(h)).toEqual([]);
  });

  it("a newer game still gets its own card after the previous one was dismissed", async () => {
    const h = watchHarness({
      latestSequence: [gamePayload("base"), gamePayload("one", { minutesAgo: 0.2 }), gamePayload("two", { minutesAgo: 0.1 })],
    });
    h.startLichessGameWatch();
    await h.checkLatestLichessGame();
    await h.checkLatestLichessGame();
    h.dismissNewGameNudge();
    await h.checkLatestLichessGame();
    expect(h.shown).toHaveLength(2);
    expect(h.shown[1].opts.key).toBe("newgame-two");
  });

  it("the seen writes stay ordered so the newest game is the server's last-seen", async () => {
    const h = watchHarness({ latestSequence: [gamePayload("base")] });
    h.startLichessGameWatch();
    const order = [];
    h.deps.postJson.mockImplementation(async (path, body) => { if (path === "/api/lichess/seen") order.push(body.lichess_id); return { ok: true }; });
    await Promise.all([h.markLichessSeen("older"), h.markLichessSeen("newer")]);
    expect(order).toEqual(["older", "newer"]);
  });

  it("a probe issued before an account switch is discarded", async () => {
    let owner = "u1";
    const h = watchHarness({ latestSequence: [gamePayload("base"), gamePayload("other", { minutesAgo: 0.2 })], owner: "u1" });
    h.slots.owner = () => owner;
    const original = h.slots.api;
    h.slots.api = vi.fn(async () => {
      const payload = await original();
      owner = "u2"; // the account changed while the request was out
      return payload;
    });
    h.startLichessGameWatch();
    await h.checkLatestLichessGame();
    // Its game set no baseline for the owner that sent it, nor the one after.
    expect(h.appState.lichessBaselineId).toBe(null);
    expect(h.shown).toHaveLength(0);
  });

  it("switching accounts drops the baseline and the card", async () => {
    const h = watchHarness({ latestSequence: [gamePayload("base"), gamePayload("mine", { minutesAgo: 0.2 })] });
    h.startLichessGameWatch();
    await h.checkLatestLichessGame();
    await h.checkLatestLichessGame();
    expect(h.shown).toHaveLength(1);
    h.resetLichessGameWatch();
    expect(h.appState.lichessBaselineId).toBeNull();
    expect(h.shown[0].card.dismiss).toHaveBeenCalled();
  });

  it("restarting the watch for the same identity keeps its baseline", async () => {
    const h = watchHarness({ latestSequence: [gamePayload("base"), gamePayload("later", { minutesAgo: 0.2 })] });
    h.startLichessGameWatch();
    await h.checkLatestLichessGame();
    // A settings refresh re-reads the same links and restarts the watch.
    h.startLichessGameWatch();
    await h.checkLatestLichessGame();
    expect(h.shown).toHaveLength(1);
    expect(h.shown[0].opts.key).toBe("newgame-later");
  });

  it("a failed probe clears the focus throttle so the next return retries", async () => {
    const h = watchHarness({ latestSequence: [gamePayload("base"), new Error("502"), gamePayload("fresh", { minutesAgo: 0.2 })] });
    h.startLichessGameWatch();
    await h.checkLatestLichessGame();
    h.appState.lichessLastProbeAt = Date.now();
    await h.checkLatestLichessGame();
    expect(h.appState.lichessLastProbeAt).toBe(0);
    h.listeners.get("win:focus")();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(h.shown).toHaveLength(1);
  });

  it("coming back to the page drops Lichess reads left from before", async () => {
    const h = watchHarness({ latestSequence: [gamePayload("base")] });
    h.startLichessGameWatch();
    await h.checkLatestLichessGame();
    const { abandon } = h.deps.lichessGames, focus = h.listeners.get("win:focus");
    focus(); expect(abandon).not.toHaveBeenCalled();
    h.listeners.get("win:blur")(); focus(); expect(abandon).toHaveBeenCalledTimes(1);
  });

  it("a probe Lichess asked to pause looks again once the pause ends", async () => {
    const paused = Object.assign(new Error("429"), { retryInMs: 60_000 });
    const h = watchHarness({ latestSequence: [gamePayload("base"), paused, gamePayload("fresh", { minutesAgo: 0.2 })] });
    const timers = [];
    h.deps.window.setTimeout = (fn, ms) => { timers.push({ fn, ms }); return timers.length; };
    h.startLichessGameWatch();
    await h.checkLatestLichessGame();
    timers.length = 0;
    await h.checkLatestLichessGame();
    expect(timers.map((t) => t.ms)).toEqual([60_000]);
    timers[0].fn(); await new Promise((resolve) => setTimeout(resolve, 0));
    expect(h.shown.map((s) => s.opts.key)).toEqual(["newgame-fresh"]);
  });

  it('a real return inside the duplicate-event window still checks for a new game', async () => {
    const h = watchHarness({ latestSequence: [gamePayload('base'), gamePayload('returned')] });
    h.startLichessGameWatch();
    await h.checkLatestLichessGame();
    h.listeners.get('win:blur')();
    h.listeners.get('win:focus')();
    h.listeners.get('doc:visibilitychange')();
    await h.checkLatestLichessGame();
    expect(h.probeCount).toBe(2);
    expect(h.shown[0].opts.key).toBe('newgame-returned');
  });

  it('refreshes after a return during an older probe without showing its stale game', async () => {
    const h = watchHarness({ latestSequence: [gamePayload('base')] }), old = deferred(), fresh = deferred();
    h.startLichessGameWatch();
    await h.checkLatestLichessGame();
    h.slots.api.mockReturnValueOnce(old.promise).mockReturnValueOnce(fresh.promise);
    const probing = h.checkLatestLichessGame();
    h.listeners.get('win:blur')();
    h.listeners.get('win:focus')();
    old.resolve(gamePayload('stale'));
    await probing;
    expect(h.shown).toHaveLength(0);
    const refreshed = h.checkLatestLichessGame();
    fresh.resolve(gamePayload('fresh'));
    await refreshed;
    expect(h.shown.map(entry => entry.opts.key)).toEqual(['newgame-fresh']);
    expect(h.slots.api).toHaveBeenCalledTimes(3);
  });

  it('an old login failure cannot clear a newer probe or its freshness timestamp', async () => {
    const h = watchHarness(), old = deferred(), current = deferred();
    h.appState.ownerGeneration = 0;
    h.slots.api.mockReturnValueOnce(old.promise).mockReturnValueOnce(current.promise);
    h.startLichessGameWatch();
    const older = h.checkLatestLichessGame();
    h.appState.ownerGeneration++;
    h.resetLichessGameWatch();
    h.startLichessGameWatch();
    const newer = h.checkLatestLichessGame(), freshAt = h.appState.lichessLastProbeAt;
    old.reject(new Error('old request failed'));
    await older;
    expect(h.checkLatestLichessGame()).toBe(newer);
    expect(h.appState.lichessLastProbeAt).toBe(freshAt);
    expect(h.slots.api).toHaveBeenCalledTimes(2);
    current.resolve(gamePayload('current-owner-baseline', { isNew: false }));
    await newer;
    expect(h.appState.lichessBaselineId).toBe('current-owner-baseline');
    expect(h.shown).toHaveLength(0);
  });

  it('a queued seen write from an earlier login cannot run as the next owner', async () => {
    const h = watchHarness(), firstPost = deferred(), written = [];
    h.appState.ownerGeneration = 0;
    h.deps.postJson.mockImplementation((_path, data) => {
      written.push([h.slots.owner(), data.lichess_id]);
      return data.lichess_id === 'old-first' ? firstPost.promise : Promise.resolve({ ok: true });
    });
    const first = h.markLichessSeen('old-first'), queued = h.markLichessSeen('old-queued');
    await Promise.resolve();
    h.slots.owner = () => 'u2';
    h.appState.ownerGeneration++;
    h.resetLichessGameWatch();
    const next = h.markLichessSeen('new-owner');
    await Promise.resolve();
    const beforeRelease = [...written];
    firstPost.resolve({ ok: true });
    await Promise.all([first, queued, next]);
    expect(beforeRelease).toEqual([['u1', 'old-first'], ['u2', 'new-owner']]);
    expect(written).toEqual([['u1', 'old-first'], ['u2', 'new-owner']]);
  });

  it('acknowledging an older game preserves the newer visible card', async () => {
    const h = watchHarness({ latestSequence: [gamePayload('base'), gamePayload('fresh')] });
    h.startLichessGameWatch();
    await h.checkLatestLichessGame();
    await h.checkLatestLichessGame();
    await h.markLichessSeen('older');
    expect(h.shown[0].card.removed).toBe(false);
    expect(h.appState.newGameWidgetId).toBe('fresh');
  });

  it.each(['release', 'supersede'])('a pending import keeps the baseline available for recovery on %s', async action => {
    const h = watchHarness({ latestSequence: [gamePayload('base'), gamePayload('fresh')] });
    h.startLichessGameWatch();
    await h.checkLatestLichessGame();
    let valid = true;
    const release = h.holdNewGameNudge(() => valid);
    await h.checkLatestLichessGame();
    expect(h.shown).toHaveLength(0);
    expect(h.appState.lichessBaselineId).toBe('base');
    if (action === 'release') release(); else valid = false;
    await h.checkLatestLichessGame();
    expect(h.shown[0].opts.key).toBe('newgame-fresh');
  });

  it.each(['before', 'during'])('a probe issued %s the import cannot offer an older game after success', async phase => {
    const h = watchHarness({ latestSequence: [gamePayload('base'), gamePayload('truly-newer')] }), old = deferred();
    h.startLichessGameWatch();
    await h.checkLatestLichessGame();
    h.slots.api.mockReturnValueOnce(old.promise);
    let probing;
    if (phase === 'before') probing = h.checkLatestLichessGame();
    const release = h.holdNewGameNudge(() => true);
    if (phase === 'during') probing = h.checkLatestLichessGame();
    await h.markLichessSeen('loaded');
    release();
    old.resolve(gamePayload('older-than-loaded'));
    await probing;
    expect(h.shown).toHaveLength(0);
    await h.checkLatestLichessGame();
    expect(h.shown[0].opts.key).toBe('newgame-truly-newer');
  });

  it('replaces an older prompt without acknowledging it or keeping two cards', async () => {
    const h = watchHarness({ latestSequence: [gamePayload('base'), gamePayload('one'), gamePayload('two')] });
    h.startLichessGameWatch();
    await h.checkLatestLichessGame();
    await h.checkLatestLichessGame();
    await h.checkLatestLichessGame();
    expect(h.shown.filter(entry => !entry.card.removed).map(entry => entry.opts.key)).toEqual(['newgame-two']);
    expect(seenWrites(h)).toEqual([]);
    expect(h.shown[1].opts.actions[0].closeOnClick).toBe(false);
  });

  it("finishedRecently keeps the tri-state gate", () => {
    const h = watchHarness({ latestSequence: [{ has_game: false }] });
    expect(h.finishedRecently(new Date().toISOString())).toBe(true);
    expect(h.finishedRecently(new Date(Date.now() - 7 * 60 * 60 * 1000).toISOString())).toBe(false);
    expect(h.finishedRecently(null)).toBeNull();
    expect(h.finishedRecently("not a date")).toBeNull();
  });
});
