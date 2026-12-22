// Review tour: real API + production build + large repertoires, a fake Lichess,
// every main flow at desktop and phone widths. Measures time, requests, bytes,
// long tasks and DOM size per step, and screenshots each step. Asserts nothing.
// SMOKE_BROWSER=webkit runs it in WebKit. E2E_BASE_URL points at the API.
import { mkdir, writeFile } from "node:fs/promises";
import { chromium, webkit, request as pwRequest } from "playwright";
import { repertoirePgn, gamesFromTree, opponentGames } from "./seed.mjs";

const BASE = (process.env.E2E_BASE_URL || "http://127.0.0.1:9876").replace(/\/$/, "");
const BROWSER = process.env.SMOKE_BROWSER || "chromium";
const OUT = `${process.env.TOUR_OUT || "out/review-tour"}/${BROWSER}`;
await mkdir(OUT, { recursive: true });
const log = [];
const ONLY = (process.env.TOUR_ONLY || "").split(",").filter(Boolean);
const only = (x) => !ONLY.length || ONLY.includes(x);
const NOW = Date.now();
const PLAYER = "TourPlayer", SCOUT = "ScoutTarget";
const GAMES = [
  ...gamesFromTree({ color: "white", seed: 7, n: 12, player: PLAYER, opponent: "Opp", startMs: NOW - 3_600_000 }),
  ...gamesFromTree({ color: "black", seed: 11, n: 12, player: PLAYER, opponent: "Opp", startMs: NOW - 5_400_000 }),
].sort((a, b) => b.lastMoveAt - a.lastMoveAt);
const SCOUT_GAMES = opponentGames({ name: SCOUT, n: 200, seed: 5, startMs: NOW - 7_200_000 });
const GAME_PGN = GAMES[0].pgn;

const engine = BROWSER === "webkit" ? webkit : chromium;
const browser = await engine.launch({ headless: true });

const VIEWPORTS = {
  desktop: { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 },
  phone: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: BROWSER !== "webkit" ? true : undefined, hasTouch: true },
};

// ---- fake Lichess ------------------------------------------------------------
function lichessRoute(route) {
  const url = new URL(route.request().url());
  const accept = route.request().headers().accept || "";
  const cors = { "access-control-allow-origin": "*" };
  if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers: { ...cors, "access-control-allow-methods": "GET, POST, OPTIONS", "access-control-allow-headers": "Authorization, Content-Type, Accept" } });
  const prof = url.pathname.match(/^\/api\/user\/([^/]+)$/);
  if (prof) { const u = decodeURIComponent(prof[1]); return route.fulfill({ status: 200, headers: { ...cors, "content-type": "application/json" }, body: JSON.stringify({ id: u.toLowerCase(), username: u, perfs: { blitz: { rating: 1850, games: 900 } }, count: { all: 1000 } }) }); }
  if (url.pathname.startsWith("/api/users/status")) return route.fulfill({ status: 200, headers: { ...cors, "content-type": "application/json" }, body: "[]" });
  const g = url.pathname.match(/^\/api\/games\/user\/([^/]+)$/);
  if (g) {
    const user = decodeURIComponent(g[1]).toLowerCase();
    let games = user === SCOUT.toLowerCase() ? SCOUT_GAMES : user === PLAYER.toLowerCase() ? GAMES : [];
    const max = Number(url.searchParams.get("max") || games.length);
    const color = url.searchParams.get("color");
    if (color) games = games.filter((x) => (color === "white" ? x.white : x.black).toLowerCase() === user);
    const until = Number(url.searchParams.get("until") || 0), since = Number(url.searchParams.get("since") || 0);
    if (until) games = games.filter((x) => x.lastMoveAt <= until);
    if (since) games = games.filter((x) => x.lastMoveAt >= since);
    games = games.slice(0, max);
    if (accept.includes("ndjson")) {
      const withMoves = url.searchParams.get("moves") !== "false";
      const body = games.map((x) => JSON.stringify({ id: x.id, rated: true, variant: "standard", speed: "blitz", perf: "blitz", status: x.winner ? "mate" : "draw", winner: x.winner || undefined,
        createdAt: x.lastMoveAt - 600_000, lastMoveAt: x.lastMoveAt,
        players: { white: { user: { name: x.white, id: x.white.toLowerCase() }, rating: 1850 }, black: { user: { name: x.black, id: x.black.toLowerCase() }, rating: 1870 } },
        ...(withMoves ? { pgn: x.pgn } : {}) })).join("\n") + (games.length ? "\n" : "");
      return route.fulfill({ status: 200, headers: { ...cors, "content-type": "application/x-ndjson" }, body });
    }
    return route.fulfill({ status: 200, headers: { ...cors, "content-type": "application/x-chess-pgn" }, body: games.map((x) => x.pgn).join("\n\n\n") + "\n" });
  }
  return route.fulfill({ status: 404, headers: cors, body: "" });
}

// ---- helpers -------------------------------------------------------------------
async function account(label) {
  const api = await pwRequest.newContext({ baseURL: BASE });
  await api.get("/api/csrf");
  const csrf = (await api.storageState()).cookies.find((c) => c.name === "pf_csrf")?.value || "";
  const post = async (path, data) => {
    const res = await api.post(path, { data, headers: { "X-CSRF-Token": csrf } });
    if (!res.ok()) throw new Error(`${path}: ${res.status()} ${await res.text()}`);
    return res.json();
  };
  await post("/api/auth/register", { email: `tour-${label}-${Date.now()}@example.com`, password: "tour-local-pass-123", display_name: "Andrew" });
  return { api, post };
}

async function newPage(kind, state, { welcome = false, sw = "block" } = {}) {
  const ctx = await browser.newContext({ ...VIEWPORTS[kind], serviceWorkers: sw, ...(state ? { storageState: state } : {}) });
  await ctx.route(/^https:\/\/lichess\.org\//, lichessRoute);
  const page = await ctx.newPage();
  page.setDefaultTimeout(15_000);
  page.__errors = [];
  page.__net = [];
  page.__inflight = new Set();
  page.on("pageerror", (e) => page.__errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") page.__errors.push(`console: ${m.text().slice(0, 200)}`); });
  page.on("request", (r) => { page.__inflight.add(r); r.__t0 = Date.now(); });
  const done = async (r, failed) => {
    page.__inflight.delete(r);
    const u = new URL(r.url());
    let bytes = null;
    try { bytes = failed ? null : (await r.sizes()).responseBodySize; } catch { /* webkit */ }
    let status = null;
    try { status = (await r.response())?.status() ?? null; } catch { /* none */ }
    page.__net.push({ host: u.host === new URL(BASE).host ? "" : u.host, path: u.pathname + (u.pathname.startsWith("/api/") ? u.search.slice(0, 80) : ""), method: r.method(), ms: Date.now() - r.__t0, bytes, status, failed: failed || undefined, type: r.resourceType() });
  };
  page.on("requestfinished", (r) => done(r, false));
  page.on("requestfailed", (r) => done(r, r.failure()?.errorText || "failed"));
  await page.addInitScript(() => {
    window.__lt = [];
    try { new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__lt.push(Math.round(e.duration)); }).observe({ type: "longtask", buffered: true }); } catch { /* webkit */ }
  });
  if (welcome) await page.addInitScript(() => Object.defineProperty(Navigator.prototype, "webdriver", { get: () => false }));
  return page;
}

async function settle(page, { quiet = 500, max = 20_000 } = {}) {
  const t0 = Date.now();
  let lastBusy = Date.now();
  while (Date.now() - t0 < max) {
    if (page.__inflight.size) lastBusy = Date.now();
    if (Date.now() - lastBusy >= quiet) break;
    await page.waitForTimeout(50);
  }
  return Date.now() - t0;
}

let shotIndex = 0;
async function shot(page, kind, name, full) {
  const path = `${OUT}/${kind}-${name}.jpg`;
  await page.screenshot({ path, type: "jpeg", quality: 55, fullPage: !!full });
  shotIndex++;
}

async function step(page, kind, name, fn, { full = false, noShot = false } = {}) {
  page.__net.length = 0;
  await page.evaluate(() => { window.__lt = []; }).catch(() => {});
  const t0 = Date.now();
  let error = null, extra;
  try { extra = await fn(); } catch (e) { error = String(e.message || e).split("\n").slice(0, 3).join(" | "); }
  const ms = Date.now() - t0;
  const meta = await page.evaluate(() => ({
    longTasks: (window.__lt || []).length, longTaskMs: (window.__lt || []).reduce((a, b) => a + b, 0), maxLongTask: Math.max(0, ...(window.__lt || [])),
    dom: document.getElementsByTagName("*").length, scrollH: document.scrollingElement?.scrollHeight || 0,
    heapMB: performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1048576) : null,
  })).catch(() => ({}));
  if (!noShot) { try { await page.waitForTimeout(300); await shot(page, kind, name, full); } catch (e) { error ||= `shot: ${e.message}`; } }
  const net = page.__net.splice(0);
  const api = net.filter((n) => n.path.startsWith("/api/") && !n.host);
  const entry = { kind, name, ms, error, ...meta, requests: net.length, bytes: net.reduce((a, n) => a + (n.bytes || 0), 0),
    api: api.map((n) => `${n.method} ${n.path} ${n.status} ${n.ms}ms ${n.bytes ?? "?"}B`),
    lichess: net.filter((n) => n.host === "lichess.org").length,
    slowest: net.sort((a, b) => b.ms - a.ms).slice(0, 4).map((n) => `${n.host}${n.path} ${n.ms}ms`),
    pageErrors: page.__errors.splice(0), ...(extra && typeof extra === "object" ? { extra } : {}) };
  log.push(entry);
  console.log(`[${BROWSER}/${kind}] ${name} ${ms}ms req=${entry.requests} api=${api.length} lt=${meta.longTasks}/${meta.longTaskMs}ms dom=${meta.dom}${error ? ` ERROR ${error}` : ""}${entry.pageErrors.length ? ` (${entry.pageErrors.length} page errors)` : ""}${extra ? ` EXTRA ${JSON.stringify(extra).slice(0, 1500)}` : ""}`);
  return extra;
}

const ready = (page) => page.locator('html[data-app-ready="true"]').waitFor({ timeout: 40_000 });
async function nav(page, kind, view) {
  const id = kind === "phone" ? { dashboard: "#bottom-dashboard", train: "#bottom-train", analyze: "#bottom-analyze", replay: "#bottom-review" }[view] : `#nav-${view}`;
  if (id && await page.locator(id).isVisible().catch(() => false)) await page.locator(id).click();
  else await page.evaluate((h) => { location.hash = h; }, `#/${view}`);
  await page.waitForTimeout(100);
  return settle(page);
}

function placement(fen) {
  const rows = fen.split(" ")[0].split("/"); const out = {};
  rows.forEach((row, r) => { let f = 0; for (const ch of row) { if (/\d/.test(ch)) f += Number(ch); else { out[`${"abcdefgh"[f]}${8 - r}`] = ch; f++; } } });
  return out;
}
async function waitBoard(page, sel, fen, timeout = 15_000) {
  const want = placement(fen);
  await page.waitForFunction(({ sel, want }) => {
    const sq = document.querySelectorAll(`${sel} .square[data-square]`);
    if (!sq.length) return false;
    for (const s of sq) if ((s.dataset.piece || "") !== (want[s.dataset.square] || "")) return false;
    return true;
  }, { sel, want }, { timeout, polling: 30 });
}
async function playMove(page, board, uci) {
  for (const sq of [uci.slice(0, 2), uci.slice(2, 4)]) await page.locator(`${board} .square[data-square="${sq}"]`).click({ force: true });
  if (uci.length > 4) await page.locator(`.promo-choice[data-uci$="${uci[4]}"], [data-uci="${uci}"]`).first().click({ timeout: 2000 }).catch(() => {});
}
async function addSource(page, name) {
  await page.locator(".src-popover [data-src-add]").fill(name);
  await page.locator(".src-popover [data-src-add-btn]").click();
  await page.locator(`.src-popover [data-src-external="${name}"]`).waitFor({ timeout: 30_000 });
  await page.locator(".src-popover [data-src-done]").click();
}
async function smallTargets(page) {
  return page.evaluate(() => [...document.querySelectorAll("button, a[href], [role=button], [role=tab], input, select, summary")].filter((el) => {
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height || r.bottom < 0 || r.top > innerHeight) return false;
    const cs = getComputedStyle(el); if (cs.visibility === "hidden" || cs.display === "none") return false;
    return r.width < 32 || r.height < 32;
  }).slice(0, 30).map((el) => `${el.tagName.toLowerCase()}#${el.id || ""}.${[...el.classList].slice(0, 2).join(".")} ${Math.round(el.getBoundingClientRect().width)}x${Math.round(el.getBoundingClientRect().height)} "${(el.getAttribute("aria-label") || el.textContent || "").trim().slice(0, 24)}"`));
}
async function visibleText(page, sel) { return page.locator(sel).first().innerText({ timeout: 2000 }).then((t) => t.replace(/\s+/g, " ").trim().slice(0, 400)).catch(() => null); }

// ---- tour --------------------------------------------------------------------------
async function tour(kind) {
  if (only("load")) {
  // 1. Cold first visit, signed out, service worker allowed (real first load).
  {
    const page = await newPage(kind, null, { sw: "allow" });
    await step(page, kind, "01-cold-signed-out", async () => {
      await page.goto(BASE); await ready(page);
      const nav = await page.evaluate(() => { const n = performance.getEntriesByType("navigation")[0]; const res = performance.getEntriesByType("resource");
        return { ttfb: Math.round(n.responseStart), dcl: Math.round(n.domContentLoadedEventEnd), load: Math.round(n.loadEventEnd), resources: res.length,
          transferKB: Math.round(res.reduce((a, r) => a + (r.transferSize || 0), 0) / 1024), decodedKB: Math.round(res.reduce((a, r) => a + (r.decodedBodySize || 0), 0) / 1024),
          appReady: Math.round(performance.now()) }; });
      await settle(page);
      return nav;
    });
    await step(page, kind, "02-warm-reload", async () => { const t = Date.now(); await page.reload(); await ready(page); const ms = Date.now() - t; await settle(page); return { appReadyMs: ms }; });
    await page.context().close();
  }

  // 2. Brand-new account: welcome flow.
  {
    const { api } = await account(`${kind}-new`);
    const page = await newPage(kind, await api.storageState(), { welcome: true });
    await step(page, kind, "05-welcome", async () => { await page.goto(BASE); await ready(page); await page.locator('[data-testid="welcome"]').waitFor({ timeout: 15_000 }); return { text: await visibleText(page, '[data-testid="welcome"]') }; });
    let clicks = 0;
    await step(page, kind, "06-welcome-through", async () => {
      // Count the clicks from welcome to a usable empty Library.
      for (let i = 0; i < 8; i++) {
        const btn = page.locator('[data-testid="welcome"] button.primary:visible, [data-testid="welcome-next"]:visible, [data-testid="welcome-finish"]:visible').first();
        if (!(await btn.isVisible().catch(() => false))) break;
        await btn.click(); clicks++; await page.waitForTimeout(400);
      }
      await settle(page);
      return { clicks, url: page.url() };
    });
    await page.keyboard.press("Escape").catch(() => {});
    await step(page, kind, "07-empty-library", () => nav(page, kind, "dashboard"));
    await page.context().close();
    await api.dispose();
  }

  }
  // 3. Account with three large repertoires.
  const { api, post } = await account(`${kind}-full`);
  const reps = [];
  for (const [color, seed, name] of [["white", 7, "1.e4 White"], ["black", 11, "Black main"], ["black", 23, "Black backup"]]) {
    const { pgn, nodes } = repertoirePgn({ color, seed, name });
    const t = Date.now();
    const r = await post("/api/repertoires/import-pgn", { pgn, name, color });
    log.push({ kind, metric: "import-pgn", name, nodes, ms: Date.now() - t });
    reps.push({ id: r.repertoire_id, color, name, nodes });
  }
  const page = await newPage(kind, await api.storageState());
  await step(page, kind, "10-library-cold", async () => { const t = Date.now(); await page.goto(BASE); await ready(page); await page.locator(".lib-row").first().waitFor({ timeout: 20_000 }); const ms = Date.now() - t; await settle(page); return { rowsMs: ms, today: await visibleText(page, "#dashboard-today") }; });
  if (kind === "phone") log.push({ kind, metric: "small-targets-library", value: await smallTargets(page) });

  if (only("build")) {
  // Build
  await step(page, kind, "20-build-open", async () => {
    const t = Date.now();
    await page.locator(`.lib-row[data-repertoire-id="${reps[0].id}"]`).click();
    await page.locator("#builder-tree .mtree-move[data-node-id]").first().waitFor({ timeout: 20_000 });
    const treeMs = Date.now() - t; await settle(page);
    return { treeMs, moves: await page.locator("#builder-tree .mtree-move[data-node-id]").count() };
  });
  await step(page, kind, "21-build-deep-node", async () => {
    const moves = page.locator("#builder-tree .mtree-move[data-node-id]");
    const n = await moves.count();
    const t = Date.now();
    await moves.nth(Math.min(n - 1, 40)).click();
    await settle(page);
    return { clickToSettleMs: Date.now() - t };
  });
  await step(page, kind, "22-build-full", async () => {}, { full: true });
  await step(page, kind, "23-build-add-move", async () => {
    await page.locator("#build-root").click().catch(() => {});
    await page.waitForTimeout(400);
    const before = await page.locator("#builder-tree .mtree-move[data-node-id]").count();
    const t = Date.now();
    await playMove(page, "#build-board", "a2a3");
    await page.waitForFunction((b) => document.querySelectorAll("#builder-tree .mtree-move[data-node-id]").length > b, before, { timeout: 15_000 });
    const shownMs = Date.now() - t; await settle(page);
    return { shownMs, savedMs: Date.now() - t };
  });
  await step(page, kind, "24-build-menu", async () => { await page.locator("#build-menu").click(); await page.waitForTimeout(300); return { text: await visibleText(page, ".menu:visible, [role=menu]:visible") }; });
  await page.keyboard.press("Escape").catch(() => {});
  await step(page, kind, "25-build-coverage", async () => {
    if (kind === "phone") await page.locator('#build-panes [data-pane]').nth(1).click().catch(() => {});
    await page.locator("#build-tool-coverage").click({ timeout: 4000 }).catch(() => {});
    await page.waitForTimeout(800);
    return { text: await visibleText(page, "#coverage-drawer") };
  });
  if (kind === "phone") log.push({ kind, metric: "small-targets-build", value: await smallTargets(page) });

  }
  // Train
  if (only("train")) {
  await step(page, kind, "30-train-home", async () => ({ navMs: await nav(page, kind, "train"), text: await visibleText(page, "#train-home") }));
  await step(page, kind, "30b-train-home-full", async () => {}, { full: true });
  if (kind === "phone") log.push({ kind, metric: "small-targets-train-home", value: await smallTargets(page) });
  let session = null;
  if (process.env.TOUR_SCOPE === "white") {
    await page.locator("#train-due-scope").click();
    await page.locator('[role="option"]:has-text("1.e4 White"), [role="menuitemradio"]:has-text("1.e4 White"), button:has-text("1.e4 White"), label:has-text("1.e4 White")').last().click();
    await page.keyboard.press("Escape").catch(() => {});
    await settle(page);
  }
  await step(page, kind, "31-train-start", async () => {
    const started = page.waitForResponse((r) => r.url().includes("/api/train/smart/start"), { timeout: 30_000 });
    const t = Date.now();
    await page.locator("#start-train").click();
    session = await (await started).json();
    const first = session.cards?.[0]?.targets?.[0];
    if (first) await waitBoard(page, "#train-board", first.fen_before);
    return { firstPromptMs: Date.now() - t, cards: session.cards?.length, targets: session.cards?.reduce((a, c) => a + (c.targets?.length || 0), 0), kinds: session.card_kinds, counts: session.counts, prompt: await visibleText(page, "#train-banner") };
  });
  const waits = [];
  await step(page, kind, "32-train-wrong", async () => {
    const t0 = session.cards[0].targets[0];
    const legal = ["a2a3", "h2h3", "a7a6", "h7h6", "b2b3", "g7g6"].filter((u) => u !== t0.uci && placement(t0.fen_before)[u.slice(0, 2)]);
    const side = t0.fen_before.split(" ")[1];
    const wrong = legal.find((u) => (placement(t0.fen_before)[u.slice(0, 2)] === (side === "w" ? "P" : "p")));
    const t = Date.now();
    await playMove(page, "#train-board", wrong);
    await page.waitForTimeout(150);
    const fb = await visibleText(page, "#train-banner");
    await page.waitForTimeout(1500);
    return { wrong, feedback: fb, after1500: await visibleText(page, "#train-banner"), ms: Date.now() - t };
  });
  await step(page, kind, "33-train-after-wrong", async () => { await waitBoard(page, "#train-board", session.cards[0].targets[0].fen_before, 8000).catch(() => {}); return { banner: await visibleText(page, "#train-banner"), hintVisible: await page.locator("#train-hint").isVisible() }; });
  await step(page, kind, "34-train-run", async () => {
    const all = session.cards.flatMap((c) => (c.targets || []).map((t) => ({ ...t, rep: c.repertoire_name || c.repertoire_id })));
    const boardNow = () => page.evaluate(() => Object.fromEntries([...document.querySelectorAll("#train-board .square[data-square]")].map((s) => [s.dataset.square, s.dataset.piece || ""])));
    const same = (b, fen) => { const w = placement(fen); return Object.keys(b).every((sq) => (b[sq] || "") === (w[sq] || "")); };
    let answered = 0, retries = 0, misses = 0; const gaps = []; let lastDone = Date.now();
    const uniqueMoves = new Set(all.map((x) => x.node_id)).size;
    const progress = new Set(); let alt = null;
    const t = Date.now();
    while (Date.now() - t < 180_000) {
      if (await page.locator("#train-summary:not([hidden])").isVisible().catch(() => false)) break;
      const b = await boardNow();
      const banner = await visibleText(page, "#train-banner") || "";
      let hits = all.filter((x) => same(b, x.fen_before));
      const its = banner.match(/^It's (\S+)/);
      if (its) hits = hits.filter((h) => h.san === its[1]).concat(hits);
      // Two repertoires can share a position: answer the one this card drills.
      const drilled = ((await page.locator("#train-board-label").innerText().catch(() => "")) || "").split(" · ")[0];
      if (drilled) hits = hits.filter((h) => h.rep === drilled).concat(hits.filter((h) => h.rep !== drilled));
      if (!hits.length) { await page.waitForTimeout(40); continue; }
      const label = await page.locator("#train-line-label").innerText().catch(() => "");
      if (label) progress.add(label.split("/")[1]?.trim());
      const peer = !alt && !its && (hits[0].alternatives || []).find((a) => a.repertoire_name);
      if (peer) {
        await playMove(page, "#train-board", peer.uci);
        await page.waitForTimeout(250);
        alt = { played: peer.san, from: peer.repertoire_name, drills: hits[0].rep, banner: await visibleText(page, "#train-banner") };
        await shot(page, kind, "34b-train-peer-move");
        await waitBoard(page, "#train-board", hits[0].fen_before, 8000).catch(() => {});
        continue;
      }
      const uci = hits[0].uci;
      await playMove(page, "#train-board", uci);
      const after = await boardNow();
      if (same(after, hits[0].fen_before)) { retries++; await page.waitForTimeout(80); continue; }
      const nb = await visibleText(page, "#train-banner") || "";
      if (/^Not /.test(nb)) { misses++; continue; }
      gaps.push(Date.now() - lastDone); lastDone = Date.now(); answered++;
      if (answered === 3) await shot(page, kind, "34a-train-mid");
    }
    await page.locator("#train-summary:not([hidden])").waitFor({ timeout: 20_000 }).catch(() => {});
    const g = gaps.slice(1).sort((x, y) => x - y);
    const firstIds = [...new Set(all.map((x) => x.node_id))];
    session.__ids = firstIds;
    return { uniqueMoves, progressTotals: [...progress], alt, summary: await visibleText(page, "#train-summary"), answered, retries, misses, totalMs: Date.now() - t, gapMedianMs: g[Math.floor(g.length / 2)], gapP90Ms: g[Math.floor(g.length * 0.9)], gaps };
  });
  await step(page, kind, "35-train-summary", async () => ({ text: await visibleText(page, "#train-summary") }), { full: true });
  await step(page, kind, "35b-train-again", async () => {
    const started = page.waitForResponse((r) => r.url().includes("/api/train/smart/start"), { timeout: 15_000 });
    started.catch(() => {});
    await page.locator("#train-again, [data-testid='train-again']").first().click({ timeout: 4000 });
    const j = await (await started).json();
    await page.waitForTimeout(1500);
    const ids = [...new Set((j.cards || []).flatMap((c) => (c.targets || []).map((x) => x.node_id)))];
    const fresh = ids.filter((id) => !(session.__ids || []).includes(id)).length;
    return { cards: j.cards?.length, moves: ids.length, notInFirstSession: fresh, counts: j.counts, label: await visibleText(page, "#train-line-label"), banner: await visibleText(page, "#train-banner") };
  });
  await step(page, kind, "36-train-again-home", async () => { await page.locator("#train-summary-home, [data-testid='train-summary-home']").first().click({ timeout: 4000 }).catch(() => {}); await settle(page); return { text: await visibleText(page, "#train-home") }; });

  }
  // Library after training (streak, recall)
  if (only("train")) {
  await step(page, kind, "37-library-after-train", async () => ({ navMs: await nav(page, kind, "dashboard"), today: await visibleText(page, "#dashboard-today") }), { full: true });

  }
  if (only("analyze")) {
  // Analyze
  await step(page, kind, "40-analyze-open", async () => ({ navMs: await nav(page, kind, "analyze") }));
  await step(page, kind, "41-analyze-paste", async () => {
    await page.evaluate(() => { const d = document.getElementById("pgn-drawer"); if (d) d.open = true; });
    const noButton = await page.evaluate(() => !document.getElementById("run-analysis") && !document.querySelector(".pgn-review"));
    const t = Date.now();
    const prepared = page.waitForRequest((r) => r.url().endsWith("/api/analyze/prepare"), { timeout: 15_000 }).then(() => Date.now() - t).catch(() => null);
    await page.locator("#pgn-input").fill(GAME_PGN);
    await page.locator("#pgn-input").dispatchEvent("paste");
    const reviewStartedMs = await prepared;
    await page.waitForTimeout(3000);
    await shot(page, kind, "41a-analyze-running");
    await page.waitForFunction(() => { const s = document.getElementById("analysis-summary"); return s && s.querySelector(".rp-side") && !document.querySelector('#analysis-job-dock .notice[data-state="running"]'); }, null, { timeout: 300_000, polling: 500 }).catch(() => {});
    return { noButton, reviewStartedMs, reviewMs: Date.now() - t, summary: await visibleText(page, "#analysis-summary") };
  });
  await step(page, kind, "43-analyze-full", async () => {}, { full: true });
  if (kind === "phone") log.push({ kind, metric: "small-targets-analyze", value: await smallTargets(page) });

  }
  if (only("games")) {
  // Games
  await step(page, kind, "50-games", async () => ({ navMs: await nav(page, kind, "replay"), text: await visibleText(page, "#view-replay") }));
  await step(page, kind, "51-games-add-source", async () => {
    const setup = page.locator("#games-setup");
    if (await setup.isVisible().catch(() => false)) await setup.click();
    await page.locator('[data-testid="games-source-add"]').click();
    await addSource(page, PLAYER);
    await page.waitForTimeout(300);
  });
  await step(page, kind, "52-games-check", async () => {
    const t = Date.now();
    const btn = page.locator('[data-testid="lichess-compare"]');
    if (await btn.isVisible().catch(() => false)) await btn.click();
    await page.waitForFunction(() => document.querySelectorAll("#replay-results tr, #replay-results li, #replay-results .replay-row").length > 1, null, { timeout: 60_000 }).catch(() => {});
    const ms = Date.now() - t; await settle(page);
    return { resultsMs: ms, summary: await visibleText(page, "#replay-summary"), rows: await page.locator("#replay-results tr, #replay-results li, #replay-results .replay-row").count() };
  });
  await step(page, kind, "53-games-full", async () => {}, { full: true });
  await step(page, kind, "54-games-row-open", async () => {
    const row = page.locator("#replay-results tr:visible, #replay-results li:visible, #replay-results .replay-row:visible").nth(1);
    const t = Date.now(); await row.click({ timeout: 4000 }); await settle(page);
    return { ms: Date.now() - t, url: page.url(), text: await visibleText(page, "#view-replay:visible, #view-analyze:visible") };
  });

  }
  if (only("scout")) {
  // Scout
  await step(page, kind, "60-scout", async () => { await page.evaluate(() => { location.hash = "#/scout"; }); await settle(page); return { text: await visibleText(page, "#view-scout") }; });
  await step(page, kind, "61-scout-run", async () => {
    await page.locator('[data-testid="scout-source-add"]').click();
    await addSource(page, SCOUT);
    const t = Date.now();
    const btn = page.locator('[data-testid="scout-btn"]:visible, #scout-head-action:visible').first();
    await btn.click();
    await page.waitForSelector(".scout-section-head", { timeout: 240_000 }).catch(() => {});
    const firstMs = Date.now() - t;
    const phases = [];
    let last = null;
    while (Date.now() - t < 480_000) {
      const ph = await page.evaluate(() => { const m = document.body.innerText.match(/Reading their habits…|Building your plan|Reading their games…/); return m ? m[0] : null; }).catch(() => null);
      if (ph !== last) { phases.push({ at: Date.now() - t, phase: ph }); last = ph; if (phases.length === 3) await shot(page, kind, "61a-scout-phase"); }
      if (!ph && (await page.locator(".scout-line[data-line-key]").count()) > 0) break;
      await page.waitForTimeout(1000);
    }
    return { firstSectionMs: firstMs, doneMs: Date.now() - t, phases, lines: await page.locator(".scout-line[data-line-key]").count() };
  });
  await step(page, kind, "62-scout-full", async () => {}, { full: true });
  await step(page, kind, "63-scout-line", async () => { await page.locator(".scout-line[data-line-key]").first().click({ timeout: 4000 }); await page.waitForTimeout(800); });
  if (kind === "phone") log.push({ kind, metric: "small-targets-scout", value: await smallTargets(page) });

  }
  if (only("load")) {
  // Settings
  await step(page, kind, "70-settings", async () => { await page.evaluate(() => { location.hash = "#/settings"; }); await settle(page); }, { full: true });
  await step(page, kind, "71-library-final", async () => ({ navMs: await nav(page, kind, "dashboard") }), { full: true });
  }
  await page.context().close();
  await api.dispose();
}

try {
  for (const kind of ["desktop", "phone"]) {
    try { await tour(kind); } catch (e) { log.push({ kind, fatal: String(e.stack || e) }); console.log(`[${kind}] FATAL ${e.message}`); }
  }
} finally {
  await writeFile(`${OUT}/log.json`, JSON.stringify(log, null, 2));
  await browser.close();
}
