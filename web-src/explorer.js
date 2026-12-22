// Lichess opening-explorer client: tiny, cached, rate-limit-respectful.
//
// explorer.lichess.ovh dropped anonymous access in early 2026, so each request
// carries the user's linked-account token. The browser calls the explorer itself:
// PrepForge's server only hands this user their own token (/api/lichess/explorer-token)
// and never requests Lichess data. Staying polite is this module's job:
//
//  - cache first: responses are kept in storage for days (the masters DB barely
//    moves), so revisiting a node costs zero requests;
//  - one request in flight per client, later calls for the same key share it;
//  - a 429 opens a cooldown window during which every fetch fails fast with
//    ExplorerRateLimited instead of hammering the API.
//
// Deps are injected (fetch, storage, clock) so all of it is unit-testable without
// a network or a DOM, matching the csrf.js / engine modules' style.

export const EXPLORER_BASE = "https://explorer.lichess.ovh";
export const EXPLORER_TOKEN_URL = "/api/lichess/explorer-token";
const TOKEN_TTL_MS = 5 * 60 * 1000;

const CACHE_KEY = "prepforge.explorer.cache.v2";
const CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000; // a week: opening stats are slow-moving
// Measured with full masters entries (12 moves, 4 top games): 600 are ~1.2 MB of
// storage and 2.6 ms to serialise in the idle write.
const CACHE_CAP = 600;
const COOLDOWN_MS = 60 * 1000;
const memoryCaches = new WeakMap();

// The player-pool endpoint wants rating buckets, not a number. Map a rating to its
// bucket and one neighbour so the pool is "people about as strong as you".
const RATING_BUCKETS = [1000, 1200, 1400, 1600, 1800, 2000, 2200, 2500];

export function ratingBucketsFor(rating) {
  const r = Number(rating);
  if (!Number.isFinite(r)) return [1600, 1800];
  let nearest = RATING_BUCKETS[0];
  for (const bucket of RATING_BUCKETS) {
    if (Math.abs(bucket - r) < Math.abs(nearest - r)) nearest = bucket;
  }
  const idx = RATING_BUCKETS.indexOf(nearest);
  const neighbour =
    r >= nearest
      ? RATING_BUCKETS[Math.min(idx + 1, RATING_BUCKETS.length - 1)]
      : RATING_BUCKETS[Math.max(idx - 1, 0)];
  return neighbour === nearest ? [nearest] : [nearest, neighbour].sort((a, b) => a - b);
}

export class ExplorerRateLimited extends Error {
  constructor(retryInMs) {
    super("Lichess explorer rate limit hit - cooling down");
    this.name = "ExplorerRateLimited";
    this.retryInMs = retryInMs;
  }
}

// The explorer's stats depend on the position alone, so the move counters are
// neutral: two move orders that reach a position share one cache entry (here and
// upstream).
export function explorerPositionFen(fen) {
  const text = String(fen || "");
  const fields = text.trim().split(/\s+/);
  // Only a well-formed FEN tail (4 fields, or 6 with numeric counters) is rewritten;
  // anything else is left as given rather than guessed at.
  const counters = fields.length === 6 && /^\d+$/.test(fields[4]) && /^\d+$/.test(fields[5]);
  return fields.length === 4 || counters ? `${fields.slice(0, 4).join(" ")} 0 1` : text;
}

// Only fen + ratings (+ masters topGames) vary; every other parameter is pinned.
export function explorerUrl(db, fen, { rating, topGames } = {}) {
  const params = new URLSearchParams({ fen: explorerPositionFen(fen), moves: "12" });
  if (db === "lichess") {
    params.set("variant", "standard");
    params.set("speeds", "blitz,rapid,classical");
    params.set("ratings", ratingBucketsFor(rating).join(","));
    params.set("recentGames", "0");
  } else {
    const games = Math.round(Number(topGames));
    params.set("topGames", String(Number.isFinite(games) ? Math.min(4, Math.max(0, games)) : 0));
  }
  return `${EXPLORER_BASE}/${db === "lichess" ? "lichess" : "masters"}?${params}`;
}

export const EXPLORER_UNLINKED = "link your Lichess account to use the opening explorer";

// This user's own Lichess token, from PrepForge. A 400 says why there is none
// (never linked vs. an expired connection).
export async function readExplorerToken() {
  const resp = await fetch(EXPLORER_TOKEN_URL, { credentials: "same-origin" });
  if (!resp.ok) {
    let detail = "";
    try {
      detail = String((await resp.json())?.detail || "");
    } catch (_) {
      /* non-JSON body */
    }
    throw new Error(detail || EXPLORER_UNLINKED);
  }
  return (await resp.json()).token;
}

// Normalize a raw explorer payload into what the panel renders. Percentages are
// of decided+drawn games for THAT move row. Masters topGames entries follow the
// real upstream shape (ExplorerGameWithUciMove in lila-openingexplorer's
// response.rs): one SINGLE next-move `uci` plus the game reference
// {id, winner, white/black, year, month} — never a full-game movetext.
// The Lucky sampler keeps id+uci; display fields ride along for future use.
export function normalizeExplorer(raw) {
  const totalAll =
    (Number(raw.white) || 0) + (Number(raw.draws) || 0) + (Number(raw.black) || 0);
  const moves = (raw.moves || []).map((m) => {
    const white = Number(m.white) || 0;
    const draws = Number(m.draws) || 0;
    const black = Number(m.black) || 0;
    const total = white + draws + black;
    const pct = (n) => (total > 0 ? Math.round((n / total) * 100) : 0);
    return {
      uci: m.uci,
      san: m.san,
      total,
      share: totalAll > 0 ? total / totalAll : 0,
      whitePct: pct(white),
      drawPct: pct(draws),
      blackPct: pct(black),
    };
  });
  return {
    totalGames: totalAll,
    opening: raw.opening ? `${raw.opening.eco} ${raw.opening.name}` : null,
    moves,
    topGames: Array.isArray(raw.topGames)
      ? raw.topGames
          .map((g) => ({
            id: g && g.id != null ? String(g.id) : null,
            uci:
              g && typeof g.uci === "string" && /^[a-h][1-8][a-h][1-8][qrbn]?$/i.test(g.uci)
                ? g.uci.toLowerCase()
                : null,
            winner: g && typeof g.winner === "string" ? g.winner : null,
            white: g && g.white && typeof g.white.name === "string" ? g.white.name : null,
            black: g && g.black && typeof g.black.name === "string" ? g.black.name : null,
            year: Number.isFinite(Number(g && g.year)) ? Number(g.year) : null,
            month: g && typeof g.month === "string" ? g.month : null,
          }))
          .filter((g) => g.id && g.uci)
      : [],
  };
}

export function formatGames(n) {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 10_000) return `${Math.round(n / 1000)}k`;
  if (n >= 1_000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
}

// Storage writes wait for an idle moment and coalesce: a burst of new positions
// (stepping through a line) re-serialises the cache once, not once per position.
const idle = (fn) => (globalThis.requestIdleCallback ? globalThis.requestIdleCallback(fn) : setTimeout(fn, 0));
const pendingWrites = new WeakSet();

export function createExplorerClient({ fetchImpl, tokenImpl = readExplorerToken, storage, now, events = globalThis, deferWrite = idle } = {}) {
  const doFetch = fetchImpl || ((...args) => fetch(...args));
  const clock = now || (() => Date.now());
  const store =
    storage ||
    (typeof localStorage === "undefined"
      ? { getItem: () => null, setItem: () => {} }
      : localStorage);

  let cooldownUntil = 0;
  const inflight = new Map();
  let token = null; // { read: Promise<string>, at }

  // One token read serves every request for a few minutes; a failed read is
  // not kept, so linking an account works on the next position.
  function explorerToken() {
    if (!token || clock() - token.at >= TOKEN_TTL_MS) {
      const mine = { read: Promise.resolve().then(tokenImpl), at: clock() };
      mine.read.catch(() => { if (token === mine) token = null; });
      token = mine;
    }
    return token;
  }

  const invalidate = (event) => {
    if ((event.key === CACHE_KEY || event.key === null) &&
        (!event.storageArea || event.storageArea === store)) memoryCaches.delete(store);
  };
  events.addEventListener?.("storage", invalidate);

  function readCache() {
    let memoryCache = memoryCaches.get(store);
    if (memoryCache) return memoryCache;
    try {
      const parsed = JSON.parse(store.getItem(CACHE_KEY) || "null");
      memoryCache = parsed && typeof parsed === "object" && parsed.entries ? parsed : { entries: {} };
    } catch (_) {
      memoryCache = { entries: {} };
    }
    memoryCaches.set(store, memoryCache);
    return memoryCache;
  }

  function writeCache(cache) {
    trimCache(cache);
    if (pendingWrites.has(store)) return;
    pendingWrites.add(store);
    deferWrite(() => {
      pendingWrites.delete(store);
      try {
        // The cache as it is now: another tab's write may have replaced it.
        store.setItem(CACHE_KEY, JSON.stringify(readCache()));
      } catch {
        /* storage full — caching is best-effort */
      }
    });
  }

  function trimCache(cache) {
    const keys = Object.keys(cache.entries);
    if (keys.length > CACHE_CAP) {
      keys
        .sort((a, b) => cache.entries[a].used - cache.entries[b].used)
        .slice(0, keys.length - CACHE_CAP)
        .forEach((k) => delete cache.entries[k]);
    }
  }

  // fetchStats(db, fen, {rating, topGames}) → normalized stats (see
  // normalizeExplorer). topGames is masters-only and capped at 4 upstream.
  function cached(db, fen, { rating, topGames } = {}) {
    const cache = readCache();
    const hit = cache.entries[explorerUrl(db, fen, { rating, topGames })];
    // `at` is when the stats were fetched and alone decides expiry: a position
    // looked at every day still refreshes once a week.
    if (!hit || clock() - hit.at >= CACHE_TTL_MS) return null;
    // `used` orders eviction (keeps mainlines hot under deep leaf browsing).
    hit.used = clock();
    return hit.data;
  }

  async function fetchStats(db, fen, { rating, topGames } = {}) {
    const hit = cached(db, fen, { rating, topGames });
    if (hit) return hit;
    const url = explorerUrl(db, fen, { rating, topGames });

    const wait = cooldownUntil - clock();
    if (wait > 0) throw new ExplorerRateLimited(wait);

    if (inflight.has(url)) return inflight.get(url);
    const request = (async () => {
      const credential = explorerToken();
      const bearer = await credential.read;
      if (credential !== token) throw new Error("Lichess account changed");
      const resp = await doFetch(url, { headers: { Authorization: `Bearer ${bearer}` } });
      if (resp.status === 429) {
        const retrySec = Number(resp.headers?.get?.("retry-after"));
        const waitMs = Number.isFinite(retrySec) && retrySec > 0
          ? Math.min(300_000, Math.max(1000, Math.round(retrySec * 1000)))
          : COOLDOWN_MS;
        cooldownUntil = clock() + waitMs;
        throw new ExplorerRateLimited(waitMs);
      }
      if (resp.status === 401) {
        // Lichess no longer accepts this token (revoked on their side).
        if (credential === token) token = null;
        throw new Error("your Lichess connection expired - reconnect it in Settings to use the opening explorer");
      }
      if (!resp.ok) throw new Error(`Explorer responded ${resp.status}`);
      const data = normalizeExplorer(await resp.json());
      const fresh = readCache();
      fresh.entries[url] = { at: clock(), used: clock(), data };
      writeCache(fresh);
      return data;
    })().finally(() => {
      if (inflight.get(url) === request) inflight.delete(url);
    });
    inflight.set(url, request);
    return request;
  }

  function resetAccount() {
    token = null;
    inflight.clear();
  }

  return { cached, fetchStats, resetAccount, dispose: () => events.removeEventListener?.("storage", invalidate) };
}
