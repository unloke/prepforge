import { describe, expect, it, vi } from "vitest";
import { createLichessQueue } from "./lichess-queue.js";
import { createGameRecorder, LichessRateLimited, createLichessGames, gameExportUrl } from "./lichess-games.js";

const text = (body, status = 200, headers = {}) => ({
  ok: status < 400, status, text: async () => body, headers: { get: (name) => headers[name] ?? null },
});
const line = (game) => `${JSON.stringify(game)}\n`;

describe("gameExportUrl", () => {
  it("asks Lichess's own game store, without clocks or evals", () => {
    // perfType, rated, color and analysed send the export through Lichess's
    // search index, which takes minutes to list a game that just ended: the
    // newest game came back as the one before it, and no card appeared.
    const url = new URL(gameExportUrl("Some Name", 25, { moves: "true" }));
    expect(url.origin + url.pathname).toBe("https://lichess.org/api/games/user/Some%20Name");
    expect(Object.fromEntries(url.searchParams)).toMatchObject({ max: "25", moves: "true", clocks: "false", evals: "false" });
    for (const searchOnly of ["perfType", "rated", "color", "analysed"]) expect(url.searchParams.has(searchOnly)).toBe(false);
  });
});

describe("createLichessGames", () => {
  it("keeps a notice separate from a concurrent Last game read of the same account", async () => {
    const fetchImpl = vi.fn(async () => text(
      line({ id: "new", lastMoveAt: 2000, pgn: "1. d4 *" }) +
      line({ id: "shown", lastMoveAt: 1000, pgn: "1. e4 *" })));
    const games = createLichessGames({ fetchImpl });
    const hint = { source_account: "me", lichess_id: "shown" };
    const [notice, latest] = await Promise.all([games.forNotice(hint), games.newest(["me"], { moves: true })]);
    expect(notice).toEqual({ ...hint, pgn: "1. e4 *" });
    expect(latest.lichess_id).toBe("new");
    expect(fetchImpl.mock.calls.every(([url]) => new URL(url).pathname.endsWith("/me"))).toBe(true);
    await expect(games.forNotice({ ...hint, lichess_id: "missing" })).rejects.toThrow("Import its PGN");
  });

  it("reads one identity's games as PGN", async () => {
    const fetchImpl = vi.fn(async () => text(line({ pgn: "1. e4 *", lastMoveAt: 1000 })));
    const games = createLichessGames({ fetchImpl });
    expect(await games.recentPgn("me", 10)).toBe('[LastMoveAt "1970-01-01T00:00:01.000Z"]\n1. e4 *');
    expect(fetchImpl.mock.calls[0][1].headers).toEqual({ Accept: "application/x-ndjson" });
    expect(fetchImpl.mock.calls[0][1].cache).toBe("no-store");
  });

  it("cools down after a 429 without asking Lichess again", async () => {
    let now = 0;
    const fetchImpl = vi.fn(async () => text("", 429, { "retry-after": "120" }));
    const games = createLichessGames({ fetchImpl, queue: createLichessQueue(() => now) });
    await expect(games.recentPgn("me", 10)).rejects.toBeInstanceOf(LichessRateLimited);
    now = 119_000;
    await expect(games.recentPgn("me", 10)).rejects.toBeInstanceOf(LichessRateLimited);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    now = 121_000;
    fetchImpl.mockResolvedValueOnce(text(line({ pgn: "pgn" })));
    expect(await games.recentPgn("me", 10)).toBe("pgn");
  });

  it("sends Lichess one request at a time", async () => {
    let release;
    const first = new Promise((resolve) => { release = resolve; });
    const fetchImpl = vi.fn()
      .mockImplementationOnce(() => first)
      .mockImplementation(async () => text(line({ pgn: "b" })));
    const games = createLichessGames({ fetchImpl });
    const a = games.recentPgn("a", 1), b = games.recentPgn("b", 1);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    release(text(line({ pgn: "a" })));
    expect(await Promise.all([a, b])).toEqual(["a", "b"]);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("names a network failure and an upstream error", async () => {
    const down = createLichessGames({ fetchImpl: async () => { throw new TypeError("Failed to fetch"); } });
    await expect(down.recentPgn("me", 1)).rejects.toThrow("Could not reach Lichess");
    const broken = createLichessGames({ fetchImpl: async () => text("", 500) });
    await expect(broken.recentPgn("me", 1)).rejects.toThrow("Lichess is not answering");
  });

  it("picks the newest game across identities by finish time", async () => {
    const byName = {
      a: line({ id: "old", lastMoveAt: 1_000, winner: "white", status: "mate",
        players: { white: { user: { name: "a" } }, black: { aiLevel: 3 } } }),
      b: line({ id: "new", lastMoveAt: 2_000, status: "draw", pgn: "1. d4 *",
        players: { white: { user: { name: "x" } }, black: { user: { name: "b" } } } }),
    };
    const fetchImpl = vi.fn(async (url) => text(byName[new URL(url).pathname.split("/").pop()]));
    const games = createLichessGames({ fetchImpl });
    expect(await games.newest(["a", "b", "a"], { moves: true })).toEqual({
      has_game: true, lichess_id: "new", white: "x", black: "b", result: "1/2-1/2",
      finished_at: "1970-01-01T00:00:02.000Z", source_account: "b", pgn: "1. d4 *",
    });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(new URL(fetchImpl.mock.calls[0][0]).searchParams.get("pgnInJson")).toBe("true");
  });

  it("never names another account's older game when one account's read fails", async () => {
    // The user plays on "main"; "alt" has an older game. A failed read of
    // "main" leaves the newest game unknown, so nothing is offered as it.
    const fetchImpl = vi.fn(async (url) => url.includes("/main?") ? text("", 502)
      : text(line({ id: "alt-old", lastMoveAt: 5, winner: "black", players: {} })));
    const games = createLichessGames({ fetchImpl });
    await expect(games.newest(["main", "alt"])).rejects.toThrow("Lichess is not answering");
    // A closed account and an unavailable export both return 404.
    const gone = createLichessGames({ fetchImpl: async (url) => url.includes("/gone?") ? text("", 404)
      : text(line({ id: "g", lastMoveAt: 5, winner: "black", players: {} })) });
    await expect(gone.newest(["gone", "ok"])).rejects.toThrow("Lichess has no games under this name");
    for (const broken of ['{"id":', "{}", '{"id":"no-time"}', Array.from({ length: 31 }, (_, i) => line({ id: `v${i}`, variant: "atomic", lastMoveAt: 10 })).join("")]) {
      const partial = createLichessGames({ fetchImpl: async url => text(url.includes("/main?") ? broken :
        line({ id: "old", lastMoveAt: 2 })) });
      await expect(partial.newest(["main", "alt"])).rejects.toThrow(/Lichess/);
    }
    const noPgn = line({ id: "a", lastMoveAt: 100 });
    const incomplete = createLichessGames({ fetchImpl: async () => text(noPgn) });
    await expect(incomplete.newest(["a"], { moves: true })).rejects.toThrow("Missing Lichess game PGN");
    const truncated = createLichessGames({ fetchImpl: async () => text('{"id":"a","lastMo') });
    await expect(truncated.newest(["a"])).rejects.toThrow("unreadable");
    expect(await createLichessGames({ fetchImpl: async () => text("") }).newest(["quiet"])).toEqual({ has_game: false });
    // Variant games alone, with nothing after them, mean no standard game.
    const onlyVariant = createLichessGames({ fetchImpl: async url => text(url.includes("/main?")
      ? line({ id: "zh", variant: "atomic", lastMoveAt: 10 }) : line({ id: "old", lastMoveAt: 2 })) });
    expect(await onlyVariant.newest(["main", "alt"])).toMatchObject({ lichess_id: "old", source_account: "alt" });
  });

  it("never opens an older game past an account's run of variants, nor lets an old run block a newer game", async () => {
    const variants = Array.from({ length: 40 }, (_, i) => line({ id: `v${i}`, variant: "atomic", lastMoveAt: 1000 - i }));
    const other = (lastMoveAt) => createLichessGames({ fetchImpl: async url => text(url.includes("/zh?")
      ? variants.slice(0, Number(new URL(url).searchParams.get("max"))).join("") : line({ id: "std", lastMoveAt })) });
    expect(await other(2000).newest(["zh", "main"])).toMatchObject({ lichess_id: "std", source_account: "main" });
    await expect(other(500).newest(["zh", "main"])).rejects.toThrow("games of zh are all variants");
    await expect(other(500).newest(["zh"])).rejects.toThrow("games of zh are all variants");
  });

  it("opens a newer game from a Chess960 or set start, but keeps it from opening checks", async () => {
    for (const variant of ["chess960", "fromPosition"]) {
      const body = line({ id: "own", variant, lastMoveAt: 20, pgn: "own" }) + line({ id: "std", lastMoveAt: 10, pgn: "std" });
      const games = createLichessGames({ fetchImpl: async () => text(body) }), heads = {};
      expect(await games.newest(["me"], { moves: true, heads })).toMatchObject({ lichess_id: "own", pgn: "own" });
      expect(heads).toEqual({});
      expect(await games.recentPgn("me", 1)).toContain("std");
    }
  });

  it("skips variant games itself, past the newest one, and stops reading once it has enough", async () => {
    const body = [
      { id: "zh", variant: "crazyhouse", lastMoveAt: 30, pgn: "zh" },
      { id: "std", variant: "standard", lastMoveAt: 20, pgn: "1. e4 *", players: {} },
      { id: "fp", variant: "fromPosition", lastMoveAt: 15, pgn: "fp" },
      { id: "std2", variant: "standard", lastMoveAt: 10, pgn: "1. d4 *", players: {} },
    ].map(line);
    let cancelled = false;
    const stream = () => ({ ok: true, status: 200, headers: { get: () => null }, body: new ReadableStream({
      pull(controller) { const next = body.shift(); if (next) controller.enqueue(new TextEncoder().encode(next)); else controller.close(); },
      cancel() { cancelled = true; },
    }, { highWaterMark: 0 }) });
    const games = createLichessGames({ fetchImpl: vi.fn(async () => stream()) });
    expect(await games.newest(["me"], { moves: true })).toMatchObject({ lichess_id: "std", pgn: "1. e4 *" });
    expect(cancelled).toBe(true);
    expect(body).toHaveLength(2);
    const all = createLichessGames({ fetchImpl: async () => text(body.join("") + line({ id: "c9", variant: "chess960", pgn: "x" })) });
    expect(await all.recentPgn("me", 5)).toBe('[LastMoveAt "1970-01-01T00:00:00.010Z"]\n1. d4 *');
  });

  it("does not let a read the network never answers hold back the next ones", async () => {
    // A phone can suspend a page mid-request; the request may then never settle,
    // even past its abort signal.
    vi.useFakeTimers();
    try {
      const fetchImpl = vi.fn()
        .mockImplementationOnce(() => new Promise(() => {}))
        .mockImplementation(async () => text(line({ id: "fresh", lastMoveAt: 9 })));
      const games = createLichessGames({ fetchImpl });
      const stuck = games.newest(["me"]);
      stuck.catch(() => {});
      await vi.advanceTimersByTimeAsync(16_000);
      await expect(stuck).rejects.toThrow("Could not reach Lichess");
      await expect(games.newest(["me"])).resolves.toMatchObject({ lichess_id: "fresh" });
    } finally {
      vi.useRealTimers();
    }
  });
});

it("never posts a previous owner's games after switching accounts mid-export", async () => {
  const postJson = vi.fn();
  const lichessGames = createLichessGames({ fetchImpl: async () => text(line({ pgn: "1. e4 *" })) });
  const record = createGameRecorder({ lichessGames, postJson, setStatus: vi.fn() });
  let owner = "a";
  const pending = record({ me: "G" }, 1, () => owner === "a", owner);
  owner = "b";
  await pending;
  expect(postJson).not.toHaveBeenCalled();
});

it("keeps successful exports when a second identity fails", async () => {
  const games = createLichessGames({ fetchImpl: async url => url.includes("/me?") ? text(line({ pgn: "1. e4 *" })) : text("", 502) });
  expect(await games.recentSources(["other", "me"], 10)).toEqual({
    sources: [{ username: "me", pgn: "1. e4 *" }],
    sourceErrors: [{ username: "other", message: "Lichess is not answering" }],
  });
});

it("shares only simultaneous reads of the newest game", async () => {
  const fetchImpl = vi.fn(async () => text(line({ id: "shared", pgn: "1. d4 *", lastMoveAt: 1000 })));
  const games = createLichessGames({ fetchImpl });
  const [card, newest] = await Promise.all([games.newest(["a"], { moves: true }), games.newest(["a"], { moves: true })]);
  expect(card).toEqual(newest);
  expect(fetchImpl).toHaveBeenCalledTimes(1);
  await games.newest(["a"], { moves: true });
  expect(fetchImpl).toHaveBeenCalledTimes(2);
});

it("holds the export slot across Scout streaming, Games and aborted requests", async () => {
  const { createScoutClient } = await import("./scout.js");
  let finish;
  const stream = new ReadableStream({ start(controller) { finish = () => controller.close(); } });
  const fetchImpl = vi.fn(async () => new Response(stream));
  const scout = createScoutClient({ fetchImpl });
  const waiting = scout.streamGames("other", { bullet: true });
  const read = vi.fn(async () => text(""));
  const client = createLichessGames({ fetchImpl: read });
  const stop = new AbortController();
  const cancelled = client.newest(["alt"], { signal: stop.signal });
  const latest = client.newest(["me"]);
  await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledOnce());
  expect(read).not.toHaveBeenCalled();
  stop.abort();
  finish();
  await waiting;
  await expect(cancelled).rejects.toMatchObject({ name: "AbortError" });
  expect(await latest).toEqual({ has_game: false });
  expect(read).toHaveBeenCalledOnce();
});

it("retries partial exports independently and catches up a quieter account", async () => {
  const recentSources = vi.fn(async names => ({ sources: names.map(username => ({ username, pgn: "sample" })) }));
  const postJson = vi.fn(async () => ({ games: ["A", "B", "C"].map(lichess_id => ({ lichess_id, finished_at: "2026-12-01" })) }));
  recentSources.mockResolvedValueOnce({ sources: [{ username: "a", pgn: "sample" }] });
  const record = createGameRecorder({ lichessGames: { recentSources }, postJson });
  for (const b of ["B", "B", "C", "C"]) await record({ a: "A", b }, 10, () => true, "owner");
  expect(recentSources.mock.calls.map(([names]) => names)).toEqual([["a", "b"], ["b"], ["b"]]);
  expect(postJson.mock.calls[0][1].purpose).toBe("catch_up");
});

it("honors a Scout rate limit across Games through the full retry window", async () => {
  const { createScoutClient } = await import("./scout.js");
  let now = 0;
  const queue = createLichessQueue(() => now);
  const scout = createScoutClient({ queue, fetchImpl: async () => text("", 429, { "retry-after": "90" }) });
  const fetchImpl = vi.fn(async () => text(""));
  const games = createLichessGames({ fetchImpl, queue });
  await expect(scout.streamGames("a")).rejects.toMatchObject({ status: 429 });
  now = 89_000;
  await expect(games.newest(["b"])).rejects.toMatchObject({ retryInMs: 1000 });
  expect(fetchImpl).not.toHaveBeenCalled();
  now = 90_000;
  await expect(games.newest(["b"])).resolves.toEqual({ has_game: false });
});
