// The public Lichess game export, read by the browser. PrepForge's server never
// calls Lichess for games: a rate limit is this visitor's own, not shared by
// every user behind the server's address.

const EXPORT_BASE = "https://lichess.org/api/games/user";
const TIMEOUT_MS = 15 * 1000;
// How many of an account's newest games "newest" reads to find its newest
// standard one past games from a set position or in a variant.
export const NEWEST_SCAN = 5;

import { queueLichess } from "./lichess-queue.js";
export { LichessRateLimited } from "./lichess-queue.js";

export function gameExportUrl(username, count, extra = {}) {
  const params = new URLSearchParams({
    max: String(Math.max(1, Math.round(Number(count) || 1))),
    clocks: "false", evals: "false", opening: "false", literate: "false", ...extra,
  });
  return `${EXPORT_BASE}/${encodeURIComponent(String(username || "").trim())}?${params}`;
}

const isoFromMs = (ms) => (Number.isFinite(ms) ? new Date(ms).toISOString() : null);

// Only standard games from the starting position can match standard openings.
// The export is not filtered by perfType: with that filter Lichess answers from
// its search index for any account that ever played a variant, and that index
// can lag behind or miss the newest games. Variants and games from a set
// position are dropped here instead.
const isStandard = (game) => !game.variant || game.variant === "standard";

// Lichess nests the account under players.<color>.user.name; AI and anonymous
// opponents have no user object.
function playerName(side) {
  if (side?.user) return side.user.name || side.user.id || null;
  return side?.aiLevel ? `Stockfish level ${side.aiLevel}` : null;
}

function resultOf(game) {
  if (game.winner === "white") return "1-0";
  if (game.winner === "black") return "0-1";
  // Finished games without a winner are draws; anything still running is unknown.
  return [undefined, null, "started", "created"].includes(game.status) ? "*" : "1/2-1/2";
}

export function createLichessGames({ fetchImpl, queue = queueLichess } = {}) {
  const doFetch = fetchImpl || ((...args) => fetch(...args));
  function read(url, accept, signal) {
    return queue(check => readNow(url, accept, signal, check), signal);
  }

  // Each read races its own deadline, so the queue never waits on a fetch that
  // does not settle. A phone suspends the page while the user plays in another
  // app: a read still out when the page comes back is dropped at once
  // (`abandon`) instead of holding the next check until its deadline.
  const live = new Set();
  function abandon() {
    for (const drop of [...live]) drop();
  }

  async function readNow(url, accept, signal, check) {
    const controller = new AbortController();
    const cancel = () => controller.abort();
    signal?.addEventListener("abort", cancel, { once: true });
    let drop;
    const dropped = new Promise((_, reject) => {
      drop = () => { controller.abort(); reject(new Error("Could not reach Lichess")); };
    });
    const timer = setTimeout(drop, TIMEOUT_MS);
    live.add(drop);
    try {
      return await Promise.race([exchange(url, accept, controller.signal, signal, check), dropped]);
    } finally {
      clearTimeout(timer);
      live.delete(drop);
      signal?.removeEventListener("abort", cancel);
    }
  }

  async function exchange(url, accept, own, signal, check) {
    let resp;
    try {
      // no-store: "the newest game" must come from Lichess on every read. A
      // cached export kept serving an older game until it expired.
      resp = await doFetch(url, { headers: { Accept: accept }, cache: "no-store", signal: own });
    } catch (error) {
      if (signal?.aborted) throw error;
      throw new Error("Could not reach Lichess");
    }
    check(resp);
    if (!resp.ok) throw new Error(`Lichess responded with HTTP ${resp.status}`);
    return resp.text();
  }

  // The training watcher and the Analyze card can ask for the same game
  // on the same tick. Share only outstanding, non-cancellable exports.
  const pending = new Map();
  function readGames(username, count, moves, signal) {
    const extra = moves ? { moves: "true", pgnInJson: "true" } : { moves: "false" };
    const url = gameExportUrl(username, count, extra);
    if (signal) return read(url, "application/x-ndjson", signal);
    if (!pending.has(url)) {
      pending.set(url, read(url, "application/x-ndjson").finally(() => pending.delete(url)));
    }
    return pending.get(url);
  }

  async function recentPgn(username, count, { signal } = {}) {
    const data = await readGames(username, count, true, signal);
    return data.split("\n").filter((line) => line.trim()).map((line) => JSON.parse(line)).filter(isStandard).map((game) => {
      if (!game.pgn) throw new Error("Missing Lichess game PGN");
      const end = isoFromMs(game.lastMoveAt);
      return end ? `[LastMoveAt "${end}"]\n${game.pgn.trim()}` : game.pgn.trim();
    }).join("\n\n");
  }

  async function recentSources(usernames, count) {
    const reads = await Promise.allSettled(usernames.map((name) => recentPgn(name, count)));
    const sources = [], sourceErrors = [];
    reads.forEach((read, index) => {
      if (read.status === "fulfilled") sources.push({ username: usernames[index], pgn: read.value });
      else sourceErrors.push({ username: usernames[index], message: read.reason.message });
    });
    if (!sources.length) throw reads[0].reason;
    return { sources, sourceErrors };
  }

  // The newest game across several identities, or { has_game: false }. NDJSON
  // carries lastMoveAt, the game's true finish time; `moves` adds its PGN. One
  // identity failing makes the newest game unknown: answering with another
  // account's older game would open the wrong game, so it throws instead.
  async function newest(usernames, { moves = false, signal, heads } = {}) {
    const names = [...new Set((usernames || []).map((name) => String(name || "").trim()).filter(Boolean))];
    const reads = await Promise.allSettled(names.map(name => readGames(name, NEWEST_SCAN, moves, signal)));
    const failed = reads.find((result) => result.status === "rejected");
    if (failed) throw failed.reason;
    let best = null;
    reads.forEach((result, index) => {
      let games;
      try {
        games = result.value.split("\n").filter((line) => line.trim()).map((line) => JSON.parse(line));
      } catch { throw new Error("Lichess sent an unreadable game list"); }
      const game = games.find((item) => item && isStandard(item));
      if (!game) return;
      if (typeof game.id !== "string" || !game.id.trim() || !Number.isFinite(game.lastMoveAt) || game.lastMoveAt <= 0) {
        throw new Error("Lichess sent incomplete or unexpected game data");
      }
      if (heads) heads[names[index]] = game.id;
      const found = {
        has_game: true, lichess_id: game.id || null,
        white: playerName(game.players?.white), black: playerName(game.players?.black),
        result: resultOf(game), finished_at: isoFromMs(game.lastMoveAt),
        source_account: names[index], ...(moves && { pgn: game.pgn || "" }),
      };
      // Strictly newer wins, so an exact tie keeps the first identity.
      const key = (g) => `${g.finished_at || ""}|${g.lichess_id || ""}`;
      if (!best || key(found) > key(best)) best = found;
    });
    if (moves && best && !best.pgn?.trim()) throw new Error("Missing Lichess game PGN");
    return best || { has_game: false };
  }

  async function probe(names, api) {
    const heads = Object.create(null);
    const [game, seen] = await Promise.all([newest(names, { heads }), api("/api/lichess/seen")]);
    game.heads = heads;
    if (game.has_game) game.is_new = !!game.lichess_id && game.lichess_id !== seen.lichess_id;
    return game;
  }

  // Who of these accounts is in a game now, as Lichess's JSON text.
  function status(ids) {
    return read(`https://lichess.org/api/users/status?ids=${ids}`, "application/json");
  }

  return { recentPgn, recentSources, newest, probe, status, abandon };
}

export const lichessGames = createLichessGames();

// Acknowledging a nudge and recording training evidence are independent.
// Only advance the accounts whose probed game the comparison actually read.
export function createGameRecorder({ lichessGames, postJson, setStatus }) {
  const pending = new Set(), completed = new Map();
  return async (heads, count, sameAccount, owner) => {
    const entries = Object.entries(heads).flatMap(([name, id]) => {
      const key = `prepforge.lichessCaughtUp:${owner}:${name.toLowerCase()}`;
      const token = `${key}:${id}`;
      if (pending.has(token) || completed.get(key) === id) return [];
      try { if (globalThis.localStorage?.getItem(key) === id) return []; } catch { /* storage disabled */ }
      pending.add(token);
      return [{ name, id, key, token }];
    });
    if (!entries.length) return;
    try {
      const { sources } = await lichessGames.recentSources(entries.map(e => e.name), count);
      if (!sameAccount()) return;
      const result = await postJson("/api/lichess/compare", { count, sources, purpose: "catch_up" });
      if (!sameAccount()) return;
      const queued = Number(result.misses_recorded) || 0;
      if (queued > 0) setStatus(`${queued} forgotten move${queued === 1 ? "" : "s"} from your games added to training`);
      for (const { name, id, key } of entries) {
        if (!sources.some(s => s.username === name) || !result.games.some(g => g.lichess_id === id && g.finished_at)) continue;
        completed.set(key, id);
        try { globalThis.localStorage?.setItem(key, id); } catch { /* tab only */ }
      }
    } catch {
      // Leave these heads pending for the next successful probe.
    } finally {
      for (const { token } of entries) pending.delete(token);
    }
  };
}
