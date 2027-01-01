import { caughtUpPrefix } from "./account-keys.js";
// The public Lichess game export, read by the browser. PrepForge's server never
// calls Lichess for games: a rate limit is this visitor's own, not shared by
// every user behind the server's address.

const EXPORT_BASE = "https://lichess.org/api/games/user";
// Games by other rules are skipped here, not by the export: perfType (like
// rated, color and analysed) sends the export through Lichess's search index,
// which lists a game that just ended only minutes later. Without them Lichess
// reads its own game store, newest game first.
// How many games past the ones wanted a read may look through for usable ones.
export const VARIANT_SLACK = 30;
const TIMEOUT_MS = 15 * 1000;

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

// Lichess sends `variant` with every game; a game without one is standard. Only
// standard games can match an opening; a Chess960 or set start plays by the same
// rules, so Analyze reads those too.
const isStandard = (game) => (game.variant ?? "standard") === "standard";
const isAnalyzable = (game) => isStandard(game) || game.variant === "chess960" || game.variant === "fromPosition";

// The export's games that `wanted` accepts, newest first, up to `count`. Lichess
// streams NDJSON a line per game, so the read stops at the last game it needs
// instead of waiting out the games past it.
async function pickGames(resp, count, wanted) {
  const games = [];
  let seen = 0, last = null;
  const take = (line) => {
    if (!line.trim()) return;
    seen += 1;
    last = JSON.parse(line);
    if (wanted(last)) games.push(last);
  };
  // Lichess may have more games past the last one read. Any wanted game among
  // them started before that one, so its finish time bounds what is unknown.
  const finish = () => {
    if (games.length < count && seen >= count + VARIANT_SLACK) games.unreadBefore = last.lastMoveAt || Infinity;
    return games;
  };
  const reader = resp.body?.getReader?.();
  if (!reader) {
    for (const line of (await resp.text()).split("\n")) if (games.length < count) take(line);
    return finish();
  }
  const decoder = new TextDecoder();
  let buffered = "";
  try {
    while (games.length < count) {
      const { done, value } = await reader.read();
      buffered += decoder.decode(value, { stream: !done });
      const lines = buffered.split("\n");
      buffered = done ? "" : lines.pop();
      for (const line of lines) if (games.length < count) take(line);
      if (done) break;
    }
  } finally {
    if (games.length >= count) void reader.cancel().catch(() => {});
  }
  return finish();
}

export function createLichessGames({ fetchImpl, queue = queueLichess } = {}) {
  const doFetch = fetchImpl || ((...args) => fetch(...args));
  function read(url, accept, signal, consume = (resp) => resp.text()) {
    return queue(check => readNow(url, accept, signal, check, consume), signal);
  }

  // Each read races its own deadline, so the queue never waits on a fetch that
  // does not settle. A phone suspends the page while the user plays in another
  // app: a read still out when the page comes back is dropped at once
  // (`abandon`) instead of holding the next check until its deadline.
  const live = new Set();
  function abandon() {
    for (const drop of [...live]) drop();
  }

  async function readNow(url, accept, signal, check, consume) {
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
      return await Promise.race([exchange(url, accept, controller.signal, signal, check, consume), dropped]);
    } finally {
      clearTimeout(timer);
      live.delete(drop);
      signal?.removeEventListener("abort", cancel);
    }
  }

  async function exchange(url, accept, own, signal, check, consume) {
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
    if (!resp.ok) throw Object.assign(new Error(resp.status === 404 ? "Lichess has no games under this name" : "Lichess is not answering"), { status: resp.status });
    try {
      return await consume(resp);
    } catch (error) {
      if (signal?.aborted) throw error;
      throw new Error(error instanceof SyntaxError ? "Lichess sent an unreadable game list" : "Could not reach Lichess");
    }
  }

  // The training watcher and the Analyze card can ask for the same game
  // on the same tick. Share only outstanding, non-cancellable exports.
  const pending = new Map();
  function readGames(username, count, moves, wanted, { signal, id = "" } = {}) {
    const extra = moves ? { moves: "true", pgnInJson: "true" } : { moves: "false" };
    const url = gameExportUrl(username, count + VARIANT_SLACK, extra);
    const consume = (resp) => pickGames(resp, count, id ? game => game.id === id && wanted(game) : wanted);
    const key = `${wanted === isStandard} ${id} ${url}`;
    if (signal) return read(url, "application/x-ndjson", signal, consume);
    if (!pending.has(key)) {
      pending.set(key, read(url, "application/x-ndjson", undefined, consume).finally(() => pending.delete(key)));
    }
    return pending.get(key);
  }

  // A notice already knows its game and account. A newer result may be
  // ahead of it in the export by the time the queued request runs.
  async function forNotice(game) {
    const [match] = await readGames(game.source_account, 1, true, isAnalyzable, { id: game.lichess_id });
    if (!match?.pgn?.trim()) throw new Error("Could not load this game. Import its PGN to analyze it.");
    return { ...game, pgn: match.pgn };
  }

  async function byId(id) {
    const url = `https://lichess.org/game/export/${id}?clocks=false&evals=false&opening=false&literate=false`;
    try {
      return await read(url, "application/x-chess-pgn");
    } catch (error) {
      throw error.status === 404 ? new Error("No game at this link") : error;
    }
  }

  async function recentPgn(username, count, { signal } = {}) {
    const games = await readGames(username, count, true, isStandard, { signal });
    return games.map((game) => {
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
    const reads = await Promise.allSettled(names.map(name => readGames(name, 1, moves, isAnalyzable, { signal })));
    const failed = reads.find((result) => result.status === "rejected");
    if (failed) throw failed.reason;
    let best = null;
    reads.forEach((result, index) => {
      const game = result.value[0];
      if (!game) return;
      if (typeof game?.id !== "string" || !game.id.trim() || !Number.isFinite(game.lastMoveAt)
        || game.lastMoveAt <= 0) {
        throw new Error("Lichess sent incomplete or unexpected game data");
      }
      if (heads && isStandard(game)) heads[names[index]] = game.id;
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
    // An account whose games read were all by other rules only matters if a
    // usable game past them could still be newer than the one found.
    const newestFound = best ? Date.parse(best.finished_at) : 0;
    const unknown = reads.findIndex(({ value }) => !value.length && value.unreadBefore > newestFound);
    if (unknown >= 0) throw new Error(`The latest Lichess games of ${names[unknown]} are all variants Analyze cannot read`);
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

  return { recentPgn, recentSources, newest, probe, forNotice, byId, status, abandon };
}

export const lichessGames = createLichessGames();

// Acknowledging a nudge and recording training evidence are independent.
// Only advance the accounts whose probed game the comparison actually read.
export function createGameRecorder({ lichessGames, postJson, setStatus }) {
  const pending = new Set(), completed = new Map();
  return async (heads, count, sameAccount, owner) => {
    const entries = Object.entries(heads).flatMap(([name, id]) => {
      const key = `${caughtUpPrefix(owner)}${name.toLowerCase()}`;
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
