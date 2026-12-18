import { describe, expect, it, vi } from "vitest";

import {
  ExplorerRateLimited,
  createExplorerClient,
  explorerUrl,
  formatGames,
  normalizeExplorer,
  ratingBucketsFor,
} from "./explorer.js";

const FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

function memoryStorage() {
  const data = new Map();
  return {
    getItem: (k) => (data.has(k) ? data.get(k) : null),
    setItem: (k, v) => data.set(k, v),
  };
}

const tokenImpl = async () => "tok";

function okResponse(payload) {
  return { ok: true, status: 200, json: async () => payload };
}

const RAW = {
  white: 60,
  draws: 20,
  black: 20,
  opening: { eco: "B10", name: "Caro-Kann Defence" },
  moves: [
    { uci: "e2e4", san: "e4", white: 30, draws: 10, black: 10 },
    { uci: "d2d4", san: "d4", white: 30, draws: 10, black: 10 },
  ],
};

describe("ratingBucketsFor", () => {
  it("picks the nearest bucket plus a neighbour toward the rating", () => {
    expect(ratingBucketsFor(1740)).toEqual([1600, 1800]); // below 1800 -> span down
    expect(ratingBucketsFor(1850)).toEqual([1800, 2000]); // above 1800 -> span up
    expect(ratingBucketsFor(900)).toEqual([1000]); // low edge: single bucket
  });
  it("clamps at the ends and tolerates junk", () => {
    expect(ratingBucketsFor(3200)).toEqual([2500]);
    expect(ratingBucketsFor(undefined)).toEqual([1600, 1800]);
  });
});

describe("explorerUrl", () => {
  it("targets the Lichess explorer, masters with no pool params", () => {
    const url = explorerUrl("masters", FEN);
    expect(url).toMatch(/^https:\/\/explorer\.lichess\.ovh\/masters\?/);
    expect(url).toContain("moves=12");
    expect(url).not.toContain("ratings=");
  });
  it("builds a player-pool URL with rating buckets and pinned pools", () => {
    const url = explorerUrl("lichess", FEN, { rating: 1740 });
    expect(url).toMatch(/^https:\/\/explorer\.lichess\.ovh\/lichess\?/);
    expect(url).toContain("ratings=1600%2C1800");
    expect(url).toContain("variant=standard");
    expect(url).toContain("speeds=blitz%2Crapid%2Cclassical");
    expect(url).toContain("recentGames=0");
  });
  it("changes the Players URL with rating but leaves Masters rating-independent", () => {
    const playersLow = explorerUrl("lichess", FEN, { rating: 1100 });
    const playersHigh = explorerUrl("lichess", FEN, { rating: 2300 });
    expect(playersLow).not.toBe(playersHigh); // pool tracks strength

    const mastersLow = explorerUrl("masters", FEN, { rating: 1100 });
    const mastersHigh = explorerUrl("masters", FEN, { rating: 2300 });
    expect(mastersLow).toBe(mastersHigh); // rating never enters the masters query
    expect(mastersLow).not.toContain("ratings=");
  });
  it("passes topGames for masters only, clamped to 0..4", () => {
    expect(explorerUrl("masters", FEN, { topGames: 4 })).toContain("topGames=4");
    expect(explorerUrl("masters", FEN, { topGames: 99 })).toContain("topGames=4");
    expect(explorerUrl("masters", FEN)).toContain("topGames=0");
    const players = explorerUrl("lichess", FEN, { rating: 1740, topGames: 4 });
    expect(players).toContain("ratings=");
    expect(players).not.toContain("topGames=");
  });
});

describe("normalizeExplorer", () => {
  it("computes per-move percentages and overall share", () => {
    const stats = normalizeExplorer(RAW);
    expect(stats.totalGames).toBe(100);
    expect(stats.opening).toBe("B10 Caro-Kann Defence");
    expect(stats.moves[0]).toMatchObject({
      san: "e4",
      total: 50,
      share: 0.5,
      whitePct: 60,
      drawPct: 20,
      blackPct: 20,
    });
    expect(stats.topGames).toEqual([]);
  });
  it("passes masters topGames through for the Lucky sampler", () => {
    const stats = normalizeExplorer({
      ...RAW,
      topGames: [
        {
          uci: "c6d5",
          id: "kN6d9l2i",
          winner: "black",
          white: { name: "Carlsen, M.", rating: 2881 },
          black: { name: "Anand, V.", rating: 2785 },
          year: 2014,
          month: "2014-06",
        },
        { uci: "junk", id: "nope" },
        { uci: "e2e4", id: null },
      ],
    });
    expect(stats.topGames).toEqual([
      {
        id: "kN6d9l2i",
        uci: "c6d5",
        winner: "black",
        white: "Carlsen, M.",
        black: "Anand, V.",
        year: 2014,
        month: "2014-06",
      },
    ]);
  });
  it("handles an empty position (no games)", () => {
    const stats = normalizeExplorer({ white: 0, draws: 0, black: 0, moves: [] });
    expect(stats.totalGames).toBe(0);
    expect(stats.moves).toEqual([]);
    expect(stats.opening).toBeNull();
  });
});

describe("formatGames", () => {
  it("abbreviates large counts", () => {
    expect(formatGames(532)).toBe("532");
    expect(formatGames(1532)).toBe("1.5k");
    expect(formatGames(15320)).toBe("15k");
    expect(formatGames(2_400_000)).toBe("2.4M");
  });
});

describe("createExplorerClient", () => {
  it("fetches once, then serves the cache", async () => {
    const fetchImpl = vi.fn(async () => okResponse(RAW));
    const client = createExplorerClient({ tokenImpl, fetchImpl, storage: memoryStorage() });
    const first = await client.fetchStats("masters", FEN);
    const second = await client.fetchStats("masters", FEN);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(second).toEqual(first);
  });

  it("answers cached() synchronously, null before the first fetch", async () => {
    const client = createExplorerClient({ tokenImpl, fetchImpl: async () => okResponse(RAW), storage: memoryStorage() });
    expect(client.cached("masters", FEN)).toBeNull();
    const stats = await client.fetchStats("masters", FEN);
    expect(client.cached("masters", FEN)).toEqual(stats);
    expect(client.cached("lichess", FEN)).toBeNull();
  });

  it("expires cache entries after the TTL", async () => {
    const fetchImpl = vi.fn(async () => okResponse(RAW));
    let t = 1_000;
    const client = createExplorerClient({ tokenImpl,
      fetchImpl,
      storage: memoryStorage(),
      now: () => t,
    });
    await client.fetchStats("masters", FEN);
    t += 8 * 24 * 60 * 60 * 1000; // > 7 day TTL
    await client.fetchStats("masters", FEN);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("refreshes a position a week after its fetch however often it is read", async () => {
    const fetchImpl = vi.fn(async () => okResponse(RAW));
    let t = 1_000;
    const client = createExplorerClient({ tokenImpl, fetchImpl, storage: memoryStorage(), now: () => t });
    await client.fetchStats("masters", FEN);
    for (let day = 0; day < 6; day += 1) {
      t += 24 * 60 * 60 * 1000;
      await client.fetchStats("masters", FEN);
    }
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    t += 2 * 24 * 60 * 60 * 1000; // eight days after the fetch, two after the last read
    await client.fetchStats("masters", FEN);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("keeps a position read recently over ones fetched later and never read", async () => {
    const storage = memoryStorage();
    let t = 0;
    const client = createExplorerClient({ tokenImpl, fetchImpl: async () => okResponse(RAW), storage, now: () => t, deferWrite: (fn) => fn() });
    await client.fetchStats("masters", `${FEN}-hot`);
    for (let i = 0; i < 610; i += 1) {
      t += 1;
      client.cached("masters", `${FEN}-hot`);
      await client.fetchStats("masters", `${FEN}-${i}`);
    }
    const keys = Object.keys(JSON.parse(storage.getItem("prepforge.explorer.cache.v2")).entries);
    expect(keys).toContain(explorerUrl("masters", `${FEN}-hot`));
    expect(keys).not.toContain(explorerUrl("masters", `${FEN}-0`));
  });

  it("shares one in-flight request for the same key", async () => {
    let resolve;
    const gate = new Promise((r) => (resolve = r));
    const fetchImpl = vi.fn(async () => {
      await gate;
      return okResponse(RAW);
    });
    const client = createExplorerClient({ tokenImpl, fetchImpl, storage: memoryStorage() });
    const a = client.fetchStats("masters", FEN);
    const b = client.fetchStats("masters", FEN);
    resolve();
    await Promise.all([a, b]);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("cools down after a 429 and fails fast meanwhile", async () => {
    let status = 429;
    const fetchImpl = vi.fn(async () => ({
      ok: status === 200,
      status,
      json: async () => RAW,
    }));
    let t = 0;
    const client = createExplorerClient({ tokenImpl,
      fetchImpl,
      storage: memoryStorage(),
      now: () => t,
    });
    await expect(client.fetchStats("masters", FEN)).rejects.toBeInstanceOf(
      ExplorerRateLimited,
    );
    // Within the cooldown no request is even attempted.
    status = 200;
    t = 30_000;
    await expect(client.fetchStats("masters", FEN)).rejects.toBeInstanceOf(
      ExplorerRateLimited,
    );
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    // After the window it recovers.
    t = 61_000;
    const stats = await client.fetchStats("masters", FEN);
    expect(stats.totalGames).toBe(100);
  });

  it("retries immediately after the user links their Lichess account", async () => {
    const fetchImpl = vi.fn(async () => okResponse(RAW));
    const token = vi.fn()
      .mockRejectedValueOnce(new Error("link your Lichess account to use the opening explorer"))
      .mockResolvedValue("tok");
    const client = createExplorerClient({ fetchImpl, tokenImpl: token, storage: memoryStorage(), now: () => 1_000 });

    await expect(client.fetchStats("masters", FEN)).rejects.toThrow("link your Lichess account");
    expect(fetchImpl).not.toHaveBeenCalled();
    await expect(client.fetchStats("masters", FEN)).resolves.toMatchObject({ totalGames: 100 });
    expect(fetchImpl.mock.calls[0][1]).toEqual({ headers: { Authorization: "Bearer tok" } });
  });

  it("drops pending token reads on account change, even for the same position", async () => {
    const fetchImpl = vi.fn(async () => okResponse(RAW));
    const token = vi.fn().mockResolvedValueOnce("old").mockResolvedValueOnce("new");
    const client = createExplorerClient({ fetchImpl, tokenImpl: token, storage: memoryStorage() });
    const previous = client.fetchStats("masters", FEN);
    client.resetAccount();
    const current = client.fetchStats("masters", FEN);
    await expect(previous).rejects.toThrow("account changed");
    await current;
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(fetchImpl.mock.calls[0][1].headers.Authorization).toBe("Bearer new");
  });

  it("reads the token once for many positions and again after Lichess rejects it", async () => {
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(okResponse(RAW))
      .mockResolvedValueOnce(okResponse(RAW))
      .mockResolvedValueOnce({ ok: false, status: 401 })
      .mockResolvedValueOnce(okResponse(RAW));
    const token = vi.fn(async () => "tok");
    const client = createExplorerClient({ fetchImpl, tokenImpl: token, storage: memoryStorage(), now: () => 1_000 });

    await client.fetchStats("masters", `${FEN}-a`);
    await client.fetchStats("masters", `${FEN}-b`);
    expect(token).toHaveBeenCalledTimes(1);
    await expect(client.fetchStats("masters", `${FEN}-c`)).rejects.toThrow("connection expired");
    await client.fetchStats("masters", `${FEN}-c`);
    expect(token).toHaveBeenCalledTimes(2);
  });

  it("evicts the oldest entries beyond the cap", async () => {
    const storage = memoryStorage();
    const fetchImpl = vi.fn(async () => okResponse(RAW));
    let t = 0;
    const client = createExplorerClient({ tokenImpl, fetchImpl, storage, now: () => t, deferWrite: (fn) => fn() });
    for (let i = 0; i < 610; i += 1) {
      t += 1;
      await client.fetchStats("masters", `${FEN}-${i}`);
    }
    const cache = JSON.parse(storage.getItem("prepforge.explorer.cache.v2"));
    const keys = Object.keys(cache.entries);
    expect(keys.length).toBeLessThanOrEqual(600);
    // The very first key fell off; the most recent stayed.
    expect(keys).not.toContain(explorerUrl("masters", `${FEN}-0`));
    expect(keys).toContain(explorerUrl("masters", `${FEN}-609`));
  });
});
it("memory hits do not reread disk and storage events invalidate them", async () => {
  const storage = memoryStorage();
  const get = vi.spyOn(storage, "getItem");
  let invalidate;
  const events = { addEventListener: (_, fn) => { invalidate = fn; }, removeEventListener: vi.fn() };
  const fetchImpl = vi.fn(async () => okResponse(RAW));
  const client = createExplorerClient({ tokenImpl, storage, fetchImpl, events });
  await client.fetchStats("masters", FEN);
  await client.fetchStats("masters", FEN);
  expect(get).toHaveBeenCalledTimes(1);
  storage.setItem("prepforge.explorer.cache.v2", JSON.stringify({ entries: {} }));
  invalidate({ key: "prepforge.explorer.cache.v2", storageArea: storage });
  await client.fetchStats("masters", FEN);
  expect(fetchImpl).toHaveBeenCalledTimes(2);
  client.dispose();
  expect(events.removeEventListener).toHaveBeenCalled();
});
it("two clients in one tab share memory without overwriting each other's entries", async () => {
  const storage = memoryStorage(), events = {};
  const fetchImpl = vi.fn(async () => okResponse(RAW));
  const a = createExplorerClient({ tokenImpl, storage, events, fetchImpl, deferWrite: (fn) => fn() });
  const b = createExplorerClient({ tokenImpl, storage, events, fetchImpl, deferWrite: (fn) => fn() });
  await a.fetchStats("masters", FEN);
  await b.fetchStats("lichess", FEN);
  await a.fetchStats("lichess", FEN);
  expect(fetchImpl).toHaveBeenCalledTimes(2);
  expect(Object.keys(JSON.parse(storage.getItem("prepforge.explorer.cache.v2")).entries)).toHaveLength(2);
});

it("a burst of new positions writes storage once, after it", async () => {
  const storage = memoryStorage();
  const set = vi.spyOn(storage, "setItem");
  const deferred = [];
  const client = createExplorerClient({ tokenImpl, storage, events: {}, fetchImpl: async () => okResponse(RAW), deferWrite: (fn) => deferred.push(fn) });
  for (let i = 0; i < 5; i += 1) await client.fetchStats("masters", `${FEN}-${i}`);
  expect(set).not.toHaveBeenCalled();
  expect(deferred).toHaveLength(1);
  deferred[0]();
  expect(Object.keys(JSON.parse(storage.getItem("prepforge.explorer.cache.v2")).entries)).toHaveLength(5);
});
