// Lichess at the network level: the app's real reads, in a real browser, with
// its service worker running, against a fake lichess.org.
//
// Every request to lichess.org goes through a local proxy into a fake Lichess
// over TLS (a throwaway certificate), so preflights, service-worker fallbacks
// and cache behaviour are the browser's own: nothing is intercepted in the
// page. PrepForge's own API is answered by the same local server that serves
// the built app. Two linked accounts: the user plays on "main_acct", and
// "alt_acct" has an older game.
//
// The fake answers the game export as Lichess does: plainly it reads the game
// store, newest game first; with perfType, rated, color or analysed it reads the
// search index instead, which lists a game only once indexed, minutes after it
// ends. Games finished during the run are not indexed yet.
//
// Checks, with the page never reloaded:
//   N1-N2 a game finished while the page is open brings the card, and Last game
//         opens it; N3-N4 the same again for a second game
//   N6-N7 a read that never answers does not hold back the next check
//   N8    a failed read of the main account never opens the other account's game
//   N9-N10 a newer variant game does not hide the newest standard game
//
// SMOKE_BROWSER=webkit runs it in WebKit, the engine of every iPhone browser.
// Requires `npm run build` and openssl.
import { createServer } from "node:http";
import { createServer as createTlsServer } from "node:https";
import { connect } from "node:net";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { join, extname } from "node:path";
import { Chess } from "chess.js";

const ROOT = fileURLToPath(new URL("../../..", import.meta.url));
const STATIC_DIR = join(ROOT, "src", "prepforge_chess", "web", "static");
const PORT = Number(process.env.LICHESS_NETWORK_SMOKE_PORT || 9761);
const MIME = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".wasm": "application/wasm", ".json": "application/json; charset=utf-8", ".svg": "image/svg+xml" };
const browserName = process.env.SMOKE_BROWSER || "chromium";
const log = (line) => console.log(`[lichess-network-smoke] ${line}`);

// ---- fixtures ---------------------------------------------------------------
const MOVETEXT = "1. e4 e5 2. Nf3 Nc6";
const MOVES = (() => {
  const chess = new Chess();
  return MOVETEXT.split(" ").filter((t) => !/^\d+\.$/.test(t)).map((san, i) => {
    const fenBefore = chess.fen();
    const mv = chess.move(san);
    return { ply: i + 1, move_number: Math.ceil((i + 1) / 2), side: mv.color === "w" ? "white" : "black",
      san: mv.san, uci: `${mv.from}${mv.to}${mv.promotion || ""}`, fen_before: fenBefore, fen_after: chess.fen() };
  });
})();
const game = (id, white, black, minutesAgo, { indexed = true, variant = "standard" } = {}) => {
  const lastMoveAt = Date.now() - minutesAgo * 60_000;
  return { id, white, black, lastMoveAt, createdAt: lastMoveAt - 3 * 60_000, indexed, variant };
};
// A game that has just ended: in Lichess's game store, not yet in its search index.
const justFinished = (id, white, black, extra = {}) => game(id, white, black, 0.5, { indexed: false, ...extra });
const pgnOf = (g) => `[Event "Rated blitz"]\n[Site "https://lichess.org/${g.id}"]\n[White "${g.white}"]\n[Black "${g.black}"]\n[Result "1-0"]\n\n${MOVETEXT} 1-0`;

const state = {
  accounts: {},
  fail: {},          // username -> { count, status, light }
  hang: null,        // { name, light }: the next such read never gets an answer
  requests: [],      // every request fake Lichess saw
  seen: null,
};

// ---- fake Lichess (behind the proxy) ----------------------------------------
const certDir = mkdtempSync(join(tmpdir(), "lichess-cert-"));
execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
  "-keyout", join(certDir, "key.pem"), "-out", join(certDir, "cert.pem"),
  "-subj", "/CN=lichess.org", "-addext", "subjectAltName=DNS:lichess.org"], { stdio: "ignore" });
const cors = { "access-control-allow-origin": "*" };
const lichess = createTlsServer({ key: readFileSync(join(certDir, "key.pem")), cert: readFileSync(join(certDir, "cert.pem")) }, (req, res) => {
  const url = new URL(req.url, "https://lichess.org");
  state.requests.push({ method: req.method, path: url.pathname, query: url.search,
    cacheControl: req.headers["cache-control"] || null, pragma: req.headers.pragma || null,
    preflightHeaders: req.headers["access-control-request-headers"] || null });
  // Lichess allows any origin; a preflight asking for request headers it does
  // not list is refused, as a strict server would.
  if (req.method === "OPTIONS") {
    res.writeHead(204, { ...cors, "access-control-allow-methods": "GET, POST, OPTIONS",
      "access-control-allow-headers": "Authorization, Content-Type, Accept" });
    return res.end();
  }
  if (url.pathname.startsWith("/api/users/status")) {
    res.writeHead(200, { ...cors, "content-type": "application/json" });
    return res.end("[]");
  }
  if (url.pathname.startsWith("/api/user/")) {
    res.writeHead(200, { ...cors, "content-type": "application/json" });
    return res.end(JSON.stringify({ id: "main_acct", username: "main_acct", perfs: {} }));
  }
  if (url.pathname.startsWith("/api/games/user/")) {
    const name = decodeURIComponent(url.pathname.split("/").pop());
    const light = url.searchParams.get("moves") === "false";
    if (state.hang && state.hang.name === name && state.hang.light === light) {
      state.hang = null;
      return; // the phone went to sleep mid-read: no answer ever comes
    }
    const fail = state.fail[name];
    if (fail?.count > 0 && (fail.light === undefined || fail.light === light)) {
      fail.count -= 1;
      res.writeHead(fail.status, cors);
      return res.end();
    }
    const max = Number(url.searchParams.get("max")) || 1;
    const perfs = url.searchParams.get("perfType");
    const viaSearch = ["perfType", "rated", "color", "analysed"].some((key) => url.searchParams.has(key));
    const games = viaSearch
      ? (state.accounts[name] || []).filter((g) => g.indexed && (!perfs || g.variant === "standard"))
        .sort((a, b) => b.lastMoveAt - a.lastMoveAt)
      : [...(state.accounts[name] || [])].sort((a, b) => b.createdAt - a.createdAt);
    const body = games.slice(0, max)
      .map((g) => `${JSON.stringify({ id: g.id, variant: g.variant, status: "mate", winner: "white", lastMoveAt: g.lastMoveAt,
        players: { white: { user: { name: g.white } }, black: { user: { name: g.black } } },
        ...(light ? {} : { pgn: pgnOf(g) }) })}\n`).join("");
    // Lichess sends no caching headers on the export, so a browser may cache it.
    res.writeHead(200, { ...cors, "content-type": "application/x-ndjson" });
    return res.end(body);
  }
  res.writeHead(404, cors);
  res.end();
});
await new Promise((r) => lichess.listen(0, "127.0.0.1", r));

// The proxy: lichess.org goes to the fake, nothing else leaves this machine.
const proxy = createServer((req, res) => { res.writeHead(403); res.end(); });
proxy.on("connect", (req, socket, head) => {
  if (!req.url.startsWith("lichess.org:")) { socket.end("HTTP/1.1 403 Forbidden\r\n\r\n"); return; }
  const upstream = connect(lichess.address().port, "127.0.0.1", () => {
    socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
    upstream.write(head);
    upstream.pipe(socket);
    socket.pipe(upstream);
  });
  upstream.on("error", () => socket.destroy());
  socket.on("error", () => upstream.destroy());
});
await new Promise((r) => proxy.listen(0, "127.0.0.1", r));

// ---- the app and PrepForge's API ---------------------------------------------
const app = createServer(async (req, res) => {
  const url = new URL(req.url, "http://x");
  const json = (body, status = 200) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };
  const body = () => new Promise((resolve) => { let data = ""; req.on("data", (c) => { data += c; }); req.on("end", () => resolve(data ? JSON.parse(data) : {})); });
  const path = url.pathname;
  if (path.startsWith("/api/")) {
    if (path.startsWith("/api/auth/me")) return json({ id: "u1", display_name: "Tester", email: "t@x.test" });
    if (path.startsWith("/api/auth/providers")) return json({ google: false, password: true });
    if (path.startsWith("/api/csrf")) return json({ csrf_token: "x" });
    if (path === "/api/lichess") {
      return json({ linked: true, username: "main_acct", accounts: [
        { id: "a1", username: "main_acct", is_primary: true }, { id: "a2", username: "alt_acct", is_primary: false }] });
    }
    if (path === "/api/lichess/seen" && req.method === "GET") return json({ lichess_id: state.seen });
    if (path === "/api/lichess/seen") { state.seen = (await body()).lichess_id || state.seen; return json({ ok: true }); }
    if (path === "/api/lichess/compare") return json({ misses_recorded: 0 });
    if (path === "/api/analyze/prepare") {
      const posted = (await body()).pgn;
      return json({ game_id: "smoke-game", pgn: posted, depth: 4, engine: "stockfish (browser)",
        positions: [...new Set(MOVES.flatMap((m) => [m.fen_before, m.fen_after]))], moves: MOVES,
        import_summary: { mode: "single", total_games: 1, imported_count: 1, existing_count: 0, failed_count: 0, selected_index: 0, selected_game_id: "smoke-game", games: [] },
        brilliant: { enabled: false, rating: null } });
    }
    if (path === "/api/analyze/save") {
      const moves = MOVES.map((m) => ({ ...m, classification: "good", best_move_uci: null, score_cp: null, comment: "" }));
      return json({ game_id: "smoke-game", engine: "stockfish (browser)", depth: 4, summary: {}, position_evals: {}, moves,
        eval_graph: moves.map((m) => ({ ply: m.ply, san: m.san, score_cp: null, bounded_score_cp: 0, classification: m.classification })) });
    }
    if (path.startsWith("/api/repertoires")) return json({ repertoires: [], shared: [] });
    if (path.startsWith("/api/analyses")) return json({ analyses: [], next_cursor: null });
    if (path.startsWith("/api/dashboard")) {
      return json({ games: 0, repertoires: 0, training_sessions: 0, open_mistakes: 0, due_reviews: 0, due_soon: 0, streak: { current: 0, best: 0, trained_today: false }, recap: {}, recommendations: [] });
    }
    if (path.startsWith("/api/settings")) return json({ settings: {} });
    return json({});
  }
  let file = path === "/" ? "/index.html" : path;
  if (file.startsWith("/static/")) file = file.slice("/static".length);
  try {
    const data = await readFile(join(STATIC_DIR, file));
    res.writeHead(200, { "Content-Type": MIME[extname(file)] || "application/octet-stream",
      "Cross-Origin-Opener-Policy": "same-origin", "Cross-Origin-Embedder-Policy": "require-corp" });
    res.end(data);
  } catch { res.writeHead(404); res.end("nope"); }
});
await new Promise((r) => app.listen(PORT, "127.0.0.1", r));

// ---- the browser --------------------------------------------------------------
const { [browserName]: engine } = await import("playwright");
const browser = await engine.launch({ headless: true,
  proxy: { server: `http://127.0.0.1:${proxy.address().port}`, bypass: "127.0.0.1,localhost" } });
log(`browser: ${browserName}`);
const context = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1440, height: 900 } });
const page = await context.newPage();
const consoleErrors = [];
page.on("console", (m) => { if (m.type() === "error") consoleErrors.push(m.text()); });
page.on("pageerror", (e) => consoleErrors.push(`pageerror: ${e.message}`));

const failures = [];
let passed = 0;
const check = (label, ok, detail) => {
  log(`${ok ? "ok  " : "FAIL"} ${label}${detail === undefined ? "" : ` — ${JSON.stringify(detail)}`}`);
  if (ok) passed += 1;
  else failures.push(label);
};
const until = async (fn, timeout = 20_000) => {
  const started = Date.now();
  while (Date.now() - started < timeout) { if (await fn()) return true; await new Promise((r) => setTimeout(r, 100)); }
  return false;
};
const gameReads = () => state.requests.filter((r) => r.method === "GET" && r.path.startsWith("/api/games/user/"));
const loaded = () => page.evaluate(() => (document.getElementById("pgn-input").value.match(/lichess\.org\/(\w+)/) || [])[1] || null);
const nudged = () => page.evaluate(() => [...document.querySelectorAll("#notices .notice:not(.is-leaving):not(.is-docked) .notice-title")]
  .some((el) => el.textContent.includes("You just finished a game!")));
// Leaving for the Lichess app and coming back, as the page sees it.
const leaveAndReturn = () => page.evaluate(() => {
  window.dispatchEvent(new Event("blur"));
  window.dispatchEvent(new Event("focus"));
  document.dispatchEvent(new Event("visibilitychange"));
});
async function lastGame() {
  await page.locator("#fetch-my-game").click();
  await page.waitForFunction(() => document.getElementById("fetch-my-game").disabled === false, null, { timeout: 60_000 });
  await page.waitForTimeout(300);
}

try {
  state.accounts = {
    main_acct: [game("old00001", "main_acct", "opp_a", 22 * 60)],
    alt_acct: [game("alt00001", "alt_acct", "opp_b", 10 * 60)],
  };
  await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(1500);
  await page.locator('[data-testid="nav-analyze"]').click();
  // The watcher's first look is the silent baseline.
  await until(() => gameReads().length > 0);
  await page.waitForTimeout(800);
  const controlled = await page.evaluate(() => Boolean(navigator.serviceWorker?.controller));
  log(`service worker controls the page: ${controlled}`);

  for (const [n, id] of [[1, "new00001"], [3, "new00002"]]) {
    state.accounts.main_acct.push(justFinished(id, "main_acct", `opp_${n}`));
    await leaveAndReturn();
    check(`N${n} a game finished while the page is open brings the card`, await until(nudged), id);
    await lastGame();
    check(`N${n + 1} Last game opens that game`, await loaded() === id, await loaded());
    await page.evaluate(() => document.querySelectorAll("#notices .notice-close, #notices [data-dismiss]").forEach((b) => b.click()));
  }

  // A check that never gets its answer (the page was put to sleep mid-read):
  // coming back must not wait on it.
  state.hang = { name: "main_acct", light: true };
  await leaveAndReturn();
  await until(() => state.hang === null, 5_000);
  state.accounts.main_acct.push(justFinished("new00003", "main_acct", "opp_5"));
  await leaveAndReturn();
  check("N6 coming back after a read that never answered brings the card at once", await until(nudged, 5_000), "new00003");
  await lastGame();
  check("N7 Last game opens that game", await loaded() === "new00003", await loaded());

  state.fail.main_acct = { count: 1, status: 502, light: false };
  await lastGame();
  check("N8 a failed read of the main account never opens the other account's game", await loaded() !== "alt00001", await loaded());

  // A standard game, then a crazyhouse game a moment later: the card and Last
  // game are about the standard one.
  state.accounts.main_acct.push(justFinished("new00004", "main_acct", "opp_9"));
  const zh = justFinished("zh000001", "main_acct", "opp_zh", { variant: "crazyhouse" });
  zh.createdAt += 60_000;
  state.accounts.main_acct.push(zh);
  await leaveAndReturn();
  check("N9 a newer variant game does not hide the newest standard game's card", await until(nudged), "new00004");
  await lastGame();
  check("N10 Last game opens the standard game", await loaded() === "new00004", await loaded());
} catch (error) {
  failures.push(`threw: ${error.message}`);
  log(`FAIL threw: ${error.message}`);
}

// What fake Lichess saw: preflights or cache headers here come from the browser.
const preflights = state.requests.filter((r) => r.method === "OPTIONS");
log(`fake Lichess saw ${state.requests.length} requests, ${preflights.length} preflights`);
for (const r of state.requests.slice(0, 40)) log(`  ${r.method} ${r.path} cache-control=${r.cacheControl} pragma=${r.pragma} preflight=${r.preflightHeaders}`);
if (consoleErrors.length) log(`console errors: ${JSON.stringify(consoleErrors.slice(0, 5))}`);

await browser.close();
for (const server of [app, proxy, lichess]) server.close();
log(`${passed}/${passed + failures.length} checks passed`);
if (failures.length) {
  for (const f of failures) log(`  failed: ${f}`);
  process.exit(1);
}
process.exit(0);
