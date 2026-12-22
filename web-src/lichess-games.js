// The public Lichess game export, read by the browser. PrepForge's server never
// calls Lichess for games: a rate limit is this visitor's own, not shared by
// every user behind the server's address.

const EXPORT_BASE = "https://lichess.org/api/games/user";
// Standard chess pools only: variants cannot match standard openings.
const PERF_TYPES = "ultraBullet,bullet,blitz,rapid,classical,correspondence";
const COOLDOWN_MS = 60 * 1000;
const TIMEOUT_MS = 15 * 1000;

export class LichessRateLimited extends Error {
  constructor(retryInMs) {
    super("Lichess game export rate limit - try again shortly");
    this.name = "LichessRateLimited";
    this.retryInMs = retryInMs;
    this.status = 429;
  }
}

export function gameExportUrl(username, count, extra = {}) {
  const params = new URLSearchParams({
    max: String(Math.max(1, Math.round(Number(count) || 1))),
    clocks: "false", evals: "false", opening: "false", literate: "false",
    perfType: PERF_TYPES, ...extra,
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

export function createLichessGames({ fetchImpl, now = () => Date.now() } = {}) {
  const doFetch = fetchImpl || ((...args) => fetch(...args));
  let cooldownUntil = 0;
  // Lichess asks for one request at a time from an address, and this browser
  // shares its address with the player's own games. Overlapping reads drew 429s,
  // whose minute-long pause then failed Last game and the new-game check.
  let turn = Promise.resolve();
  function queue(task) {
    const run = turn.then(task);
    turn = run.catch(() => {});
    return run;
  }

  function read(url, accept, signal) {
    return queue(() => readNow(url, accept, signal));
  }

  async function readNow(url, accept, signal) {
    const wait = cooldownUntil - now();
    if (wait > 0) throw new LichessRateLimited(wait);
    const timeout = AbortSignal.timeout(TIMEOUT_MS);
    let resp;
    try {
      // no-store: "the newest game" must come from Lichess on every read. A
      // cached export kept serving an older game until it expired.
      resp = await doFetch(url, {
        headers: { Accept: accept }, cache: "no-store",
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
    } catch (error) {
      if (signal?.aborted) throw error;
      throw new Error("Could not reach Lichess");
    }
    if (resp.status === 429) {
      const retrySec = Number(resp.headers?.get?.("retry-after"));
      const waitMs = Math.max(COOLDOWN_MS, Number.isFinite(retrySec) ? retrySec * 1000 : 0);
      cooldownUntil = now() + waitMs;
      throw new LichessRateLimited(waitMs);
    }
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
    return data.split("\n").filter((line) => line.trim()).map((line) => {
      const game = JSON.parse(line);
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
  // identity failing never blocks the others; only all failing throws.
  async function newest(usernames, { moves = false, signal } = {}) {
    const names = [...new Set((usernames || []).map((name) => String(name || "").trim()).filter(Boolean))];
    const reads = await Promise.allSettled(names.map(name => readGames(name, 1, moves, signal)));
    let best = null;
    reads.forEach((result, index) => {
      if (result.status !== "fulfilled") return;
      const line = result.value.split("\n").find((text) => text.trim());
      let game;
      try { game = JSON.parse(line); } catch { return; }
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
    if (best) return best;
    const failed = reads.find((result) => result.status === "rejected");
    if (failed) throw failed.reason;
    return { has_game: false };
  }

  async function probe(names, api) {
    const [game, seen] = await Promise.all([newest(names), api("/api/lichess/seen")]);
    if (game.has_game) game.is_new = !!game.lichess_id && game.lichess_id !== seen.lichess_id;
    return game;
  }

  return { recentPgn, recentSources, newest, probe, queue };
}

export const lichessGames = createLichessGames();

// Acknowledging a nudge and recording training evidence are independent.
// Remember only complete catch-ups, scoped to the owner and linked accounts.
export function createGameRecorder({ lichessGames, postJson, setStatus }) {
  const key = "prepforge.lichessCaughtUp";
  return async (names, count, sameAccount, mark) => {
    if (mark) {
      try { if (globalThis.localStorage?.getItem(key) === mark) return; } catch { /* storage disabled */ }
    }
    try {
      const { sources, sourceErrors } = await lichessGames.recentSources(names, count);
      if (!sameAccount()) return;
      const result = await postJson("/api/lichess/compare", { count, sources });
      if (!sameAccount()) return;
      const queued = Number(result.misses_recorded) || 0;
      if (queued > 0) setStatus(`${queued} forgotten move${queued === 1 ? "" : "s"} from your games added to training`);
      if (mark && !sourceErrors.length) globalThis.localStorage?.setItem(key, mark);
    } catch {
      // Background checks are best effort. A manual check can still retry.
    }
  };
}
