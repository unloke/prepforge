import { describe, expect, it, vi } from "vitest";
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
    const games = createLichessGames({ fetchImpl, now: () => now });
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
    await expect(broken.recentPgn("me", 1)).rejects.toThrow("Lichess responded with HTTP 500");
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
    await expect(games.newest(["main", "alt"])).rejects.toThrow("HTTP 502");
    // An account Lichess does not know (closed, renamed) has no games to offer.
    const gone = createLichessGames({ fetchImpl: async (url) => url.includes("/gone?") ? text("", 404)
      : text(line({ id: "g", lastMoveAt: 5, winner: "black", players: {} })) });
    expect(await gone.newest(["gone", "ok"])).toMatchObject({ lichess_id: "g", result: "0-1", source_account: "ok" });
    expect(await createLichessGames({ fetchImpl: async () => text("") }).newest(["quiet"])).toEqual({ has_game: false });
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
  const pending = record(["me"], 1, () => owner === "a");
  owner = "b";
  await pending;
  expect(postJson).not.toHaveBeenCalled();
});

it("keeps successful exports when a second identity fails", async () => {
  const games = createLichessGames({ fetchImpl: async url => url.includes("/me?") ? text(line({ pgn: "1. e4 *" })) : text("", 502) });
  expect(await games.recentSources(["other", "me"], 10)).toEqual({
    sources: [{ username: "me", pgn: "1. e4 *" }],
    sourceErrors: [{ username: "other", message: "Lichess responded with HTTP 502" }],
  });
});

it("shares only the simultaneous full read for game feedback and Analyze", async () => {
  const fetchImpl = vi.fn(async () => text(line({ pgn: "1. d4 *", lastMoveAt: 1000 })));
  const games = createLichessGames({ fetchImpl });
  const [recent, newest] = await Promise.all([games.recentPgn("a", 1), games.newest(["a"], { moves: true })]);
  expect(recent).toContain(newest.pgn);
  expect(fetchImpl).toHaveBeenCalledTimes(1);
  await games.recentPgn("a", 1);
  expect(fetchImpl).toHaveBeenCalledTimes(2);
});
