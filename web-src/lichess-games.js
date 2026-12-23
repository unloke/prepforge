// The public Lichess game export, read by the browser. PrepForge's server never
// calls Lichess for games: a rate limit is this visitor's own, not shared by
// every user behind the server's address.

const EXPORT_BASE = "https://lichess.org/api/games/user";
// Variants cannot match standard openings, so they are skipped here, not by
// the export: perfType (like rated, color and analysed) sends the export through
// Lichess's search index, which lists a game that just ended only minutes later.
// Without them Lichess reads its own game store, newest game first.
// How many games past the ones wanted a read may look through for standard ones.
export const VARIANT_SLACK = 30;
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

// Lichess sends `variant` with every game; a game without one is standard.
const isStandard = (game) => (game.variant ?? "standard") === "standard";

// The export's standard games, newest first, up to `count`. Lichess streams
// NDJSON a line per game, so the read stops at the last game it needs instead
// of waiting out the variant games past it.
async function standardGames(resp, count) {
  const games = [];
  const take = (line) => {
    if (!line.trim()) return;
    const game = JSON.parse(line);
    if (isStandard(game)) games.push(game);
  };
  if (!resp) return games;
  const reader = resp.body?.getReader?.();
  if (!reader) {
    for (const line of (await resp.text()).split("\n")) if (games.length < count) take(line);
    return games;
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
  return games;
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

  function read(url, accept, signal, consume = (resp) => resp.text()) {
    return queue(() => readNow(url, accept, signal, consume));
  }

  // Each read races its own deadline, so the queue never waits on a fetch that
  // does not settle. A phone suspends the page while the user plays in another
  // app: a read still out when the page comes back is dropped at once
  // (`abandon`) instead of holding the next check until its deadline.
  const live = new Set();
  function abandon() {
    for (const drop of [...live]) drop();
  }

  async function readNow(url, accept, signal, consume) {
    const wait = cooldownUntil - now();
    if (wait > 0) throw new LichessRateLimited(wait);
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
      return await Promise.race([exchange(url, accept, controller.signal, signal, consume), dropped]);
    } finally {
      clearTimeout(timer);
      live.delete(drop);
      signal?.removeEventListener("abort", cancel);
    }
  }

  async function exchange(url, accept, own, signal, consume) {
    let resp;
    try {
      // no-store: "the newest game" must come from Lichess on every read. A
      // cached export kept serving an older game until it expired.
      resp = await doFetch(url, { headers: { Accept: accept }, cache: "no-store", signal: own });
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
    // Lichess does not know the account (closed or renamed): it has no games.
    if (resp.status === 404) return consume(null);
    if (!resp.ok) throw new Error(`Lichess responded with HTTP ${resp.status}`);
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
  function readGames(username, count, moves, signal) {
    const extra = moves ? { moves: "true", pgnInJson: "true" } : { moves: "false" };
    const url = gameExportUrl(username, count + VARIANT_SLACK, extra);
    const consume = (resp) => standardGames(resp, count);
    if (signal) return read(url, "application/x-ndjson", signal, consume);
    if (!pending.has(url)) {
      pending.set(url, read(url, "application/x-ndjson", undefined, consume).finally(() => pending.delete(url)));
    }
    return pending.get(url);
  }

  async function recentPgn(username, count, { signal } = {}) {
    const games = await readGames(username, count, true, signal);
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
  async function newest(usernames, { moves = false, signal } = {}) {
    const names = [...new Set((usernames || []).map((name) => String(name || "").trim()).filter(Boolean))];
    const reads = await Promise.allSettled(names.map(name => readGames(name, 1, moves, signal)));
    const failed = reads.find((result) => result.status === "rejected");
    if (failed) throw failed.reason;
    let best = null;
    reads.forEach((result, index) => {
      const game = result.value[0];
      if (!game) return;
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
    return best || { has_game: false };
  }

  async function probe(names, api) {
    const [game, seen] = await Promise.all([newest(names), api("/api/lichess/seen")]);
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
