// Lichess opening-explorer client: tiny, cached, rate-limit-respectful.
//
// explorer.lichess.ovh dropped anonymous access in early 2026, so the requests go
// through PrepForge's thin authenticated proxy (/api/lichess/explorer/{db}), which
// attaches the user's linked-account token server-side and memoises responses
// across users. Keeping THIS side polite still matters — every avoided request is
// upstream traffic the proxy never has to make:
//
//  - cache first: responses are kept in storage for days (the masters DB barely
//    moves), so revisiting a node costs zero requests;
//  - one request in flight per client, later calls for the same key share it;
//  - a 429 (passed through from Lichess) opens a cooldown window during which every
//    fetch fails fast with ExplorerRateLimited instead of hammering the API.
//
// Deps are injected (fetch, storage, clock) so all of it is unit-testable without
// a network or a DOM, matching the csrf.js / engine modules' style.

export const EXPLORER_BASE = "/api/lichess/explorer";

const CACHE_KEY = "prepforge.explorer.cache.v1";
const CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000; // a week: opening stats are slow-moving
const CACHE_CAP = 150; // ~a long Build session of distinct positions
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
// in the proxy, which normalises the same way).
export function explorerPositionFen(fen) {
  const text = String(fen || "");
  const fields = text.trim().split(/\s+/);
  // Only a well-formed FEN tail (4 fields, or 6 with numeric counters) is rewritten;
  // anything else is left as given rather than guessed at.
  const counters = fields.length === 6 && /^\d+$/.test(fields[4]) && /^\d+$/.test(fields[5]);
  return fields.length === 4 || counters ? `${fields.slice(0, 4).join(" ")} 0 1` : text;
}

// Only fen + ratings (+ masters topGames) travel; the proxy pins every other
// upstream parameter.
export function explorerUrl(db, fen, { rating, topGames } = {}) {
  const params = new URLSearchParams();
  params.set("fen", explorerPositionFen(fen));
  if (db === "lichess") {
    params.set("ratings", ratingBucketsFor(rating).join(","));
  } else if (Number.isFinite(Number(topGames)) && Number(topGames) > 0) {
    params.set("top_games", String(Math.min(4, Math.max(1, Math.round(Number(topGames))))));
  }
  return `${EXPLORER_BASE}/${db === "lichess" ? "lichess" : "masters"}?${params}`;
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

export function createExplorerClient({ fetchImpl, storage, now, events = globalThis, deferWrite = idle } = {}) {
  const doFetch = fetchImpl || ((...args) => fetch(...args));
  const clock = now || (() => Date.now());
  const store =
    storage ||
    (typeof localStorage === "undefined"
      ? { getItem: () => null, setItem: () => {} }
      : localStorage);

  let cooldownUntil = 0;
  const inflight = new Map();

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
        .sort((a, b) => cache.entries[a].at - cache.entries[b].at)
        .slice(0, keys.length - CACHE_CAP)
        .forEach((k) => delete cache.entries[k]);
    }
  }

  // fetchStats(db, fen, {rating, topGames}) → normalized stats (see
  // normalizeExplorer). topGames is masters-only and capped at 4 upstream.
  function cached(db, fen, { rating, topGames } = {}) {
    const cache = readCache();
    const hit = cache.entries[explorerUrl(db, fen, { rating, topGames })];
    if (!hit || clock() - hit.at >= CACHE_TTL_MS) return null;
    // Touch timestamp for true LRU eviction (keeps mainlines hot under deep leaf browsing).
    hit.at = clock();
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
      const resp = await doFetch(url, { credentials: "same-origin" });
      if (resp.status === 429) {
        const retrySec = Number(resp.headers?.get?.("retry-after"));
        const waitMs = Number.isFinite(retrySec) && retrySec > 0
          ? Math.min(300_000, Math.max(1000, Math.round(retrySec * 1000)))
          : COOLDOWN_MS;
        cooldownUntil = clock() + waitMs;
        throw new ExplorerRateLimited(waitMs);
      }
      if (resp.status === 400) {
        // The proxy says why (never linked vs. an expired connection).
        let detail = "";
        try {
          detail = String((await resp.json())?.detail || "");
        } catch (_) {
          /* non-JSON body */
        }
        throw new Error(detail || "link your Lichess account to use the opening explorer");
      }
      if (!resp.ok) throw new Error(`Explorer responded ${resp.status}`);
      const data = normalizeExplorer(await resp.json());
      const fresh = readCache();
      fresh.entries[url] = { at: clock(), data };
      writeCache(fresh);
      return data;
    })().finally(() => inflight.delete(url));
    inflight.set(url, request);
    return request;
  }

  return { cached, fetchStats, dispose: () => events.removeEventListener?.("storage", invalidate) };
}
