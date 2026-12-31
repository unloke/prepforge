// UI v2 state smoke — the non-happy-path states the per-view viewport smokes
// don't reach (signed out, load failures, lazy-chunk hygiene, mobile account
// focus). Serves the built static/ tree; every /api/* call is answered per
// scenario through page.route, so each scenario controls its own session.
//
//   1. signed-out Library: onboarding card, empty layout, no owner-scoped API
//   2. signed-out Train / Settings: no authenticated API call, no error status
//   3. Library errors stay scoped: failed statistics retain usable rows;
//      first-list failure keeps available statistics. Retry reloads the failed
//      resource and returns to a usable table and non-error status.
//   4. a window resize outside Analyze never loads the Analyze chunk / CSS
//   5. mobile More → account: the More sheet is a native modal dialog that
//      keeps Tab inside; focus moves into the account menu, Escape returns it
//      to #sheet-account (aria-haspopup / aria-expanded), a second trigger
//      press closes the menu, next Escape closes the sheet to the More button
//   6. unlinked account → "Link Lichess" lands on Settings → Connections
//   7. desktop rail account menu re-anchors to the collapsed rail trigger
//
// Tracked UI-v2 smoke: part of `npm run smoke:ui-v2`
// (scripts/smoke/ui-v2/run-all.mjs). Requires `npm run build` first.
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join, extname } from "node:path";

const ROOT = fileURLToPath(new URL("../../..", import.meta.url));
const STATIC_DIR = join(ROOT, "src", "prepforge_chess", "web", "static");
const PORT = Number(process.env.STATES_SMOKE_PORT || 8811);

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".wasm": "application/wasm",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
};

const server = createServer(async (req, res) => {
  const url = new URL(req.url, "http://x");
  if (url.pathname === "/favicon.ico") {
    res.writeHead(204); res.end(); return;
  }
  let path = url.pathname === "/" ? "/index.html" : url.pathname;
  if (path.startsWith("/static/")) path = path.slice("/static".length);
  try {
    const file = await readFile(join(STATIC_DIR, path));
    res.writeHead(200, { "Content-Type": MIME[extname(path)] || "application/octet-stream" });
    res.end(file);
  } catch {
    res.writeHead(404);
    res.end("nope");
  }
});
await new Promise((r) => server.listen(PORT, r));

const { chromium } = await import("playwright");
let browser;
for (const channel of ["msedge", "chrome", undefined]) {
  try {
    browser = await chromium.launch({ headless: true, ...(channel ? { channel } : {}) });
    break;
  } catch { /* next */ }
}
if (!browser) { console.error("[states-smoke] no chromium-based browser available"); process.exit(2); }

const base = `http://127.0.0.1:${PORT}`;
const failures = [];
const check = (scenario, ok, label) => { if (!ok) failures.push(`${scenario}: ${label}`); };
// A request the smoke holds open must arrive; if it never does, fail by name
// instead of waiting forever (closing the browser would not end this process).
const arrives = (promise, label, ms = 20000) => Promise.race([
  promise,
  new Promise((_, reject) => setTimeout(() => reject(new Error(`timed out after ${ms / 1000}s waiting for ${label}`)), ms).unref()),
]);

// Endpoints a guest session may call. Anything else while signed out is an
// owner-scoped call that would 401 on the real backend.
const PUBLIC_API = [/^\/api\/auth\//, /^\/api\/csrf/, /^\/api\/health/, /^\/api\/engine/, /^\/api\/lichess\/explorer/, /^\/api\/opening/];

const SIGNED_IN = { id: "u1", display_name: "Smoke Tester", email: "s@x.test" };
const DASHBOARD = {
  games: 0, repertoires: 1, training_sessions: 0, open_mistakes: 0,
  due_reviews: 2, due_soon: 0,
  streak: { current: 1, best: 2, trained_today: false },
  recap: {}, recommendations: [],
};
const EMPTY_DASHBOARD = { ...DASHBOARD, repertoires: 0, due_reviews: 0 };
const REPS = {
  repertoires: [{
    id: "rep-1", name: "Caro-Kann: Advance", color: "black",
    root_fen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
    notes: "", tags: [], is_active: true, team_id: null, visibility: "private",
    health: { trainable: 10, mastered: 5, weak: 1, due: 2, learning: 1, untrained: 1 },
  }],
  shared: [],
};
const BUILD = (() => {
  const { id, name, color, root_fen } = REPS.repertoires[0];
  return { repertoire_id: id, name, color, writable: true, selected_node_id: "n0", root_fen,
    nodes: [{ id: "n0", parent_id: null, depth: 0, san: null, uci: null, fen: root_fen, fen_before: null, fen_after: root_fen, move_number: 1, ply: 0, move_side: "white", is_mainline: false, is_enabled: true, is_prepared: false, mastery: null, maia_probability: null }] };
})();

// handler(path) -> { status, body } | body
async function openPage({ width = 1440, height = 900, handler }) {
  const page = await browser.newPage({ viewport: { width, height } });
  const apiCalls = [];
  const assetCalls = [];
  const errors = [];
  page.on("console", (msg) => { if (msg.type() === "error") errors.push(msg.text()); });
  page.on("pageerror", (err) => errors.push(`pageerror: ${err.message}`));
  page.on("request", (req) => {
    const u = new URL(req.url());
    if (u.pathname.includes("/assets/")) assetCalls.push(u.pathname);
  });
  await page.route("**/api/**", async (route) => {
    const u = new URL(route.request().url());
    apiCalls.push(u.pathname);
    let out = await handler(u.pathname, route.request());
    if (!out || !("status" in out && "body" in out)) out = { status: 200, body: out ?? {} };
    await route.fulfill({
      status: out.status,
      contentType: "application/json",
      body: JSON.stringify(out.body),
    });
  });
  return { page, apiCalls, assetCalls, errors };
}

const guestHandler = (path) => {
  if (path.startsWith("/api/auth/me")) return {};
  if (path.startsWith("/api/auth/providers")) return { google: false, password: true };
  if (path.startsWith("/api/csrf")) return { csrf_token: "x" };
  if (PUBLIC_API.some((re) => re.test(path))) return {};
  return { status: 401, body: { detail: "Not authenticated" } };
};

const ownerCalls = (calls) => calls.filter((p) => !PUBLIC_API.some((re) => re.test(p)));

// Short-timeout, non-throwing locator reads so one missing element reports a
// failure instead of aborting the whole run.
const T = { timeout: 2000 };
const attr = (loc, name) => loc.getAttribute(name, T).catch(() => null);
const text = async (loc) => (await loc.textContent(T).catch(() => null)) || "";
const tap = (loc) => loc.click(T).then(() => true, () => false);

async function statusOf(page) {
  return page.evaluate(() => {
    const el = document.querySelector("#notices .notice:last-child");
    return { text: (el?.querySelector(".notice-text")?.textContent || "").trim(), severity: el?.dataset.tone || "" };
  });
}

async function clickTab(page, view) {
  await page.locator(`.tab[data-view="${view}"]`).first().click();
  await page.waitForTimeout(700);
}

// 1 + 2: signed out ---------------------------------------------------------
{
  const S = "signed-out";
  const { page, apiCalls, errors } = await openPage({ handler: guestHandler });
  await page.goto(base, { waitUntil: "domcontentloaded" });
  // Wait for the start itself: a fixed sleep raced the boot on slow runners.
  await page.locator('[data-testid="intro-go"]').click({ timeout: 15000 }).catch(() => {});
  await page.waitForSelector('#view-dashboard:not([data-intro]) [data-testid="library-start"] [data-start="go"]', { timeout: 15000 }).catch(() => {});
  check(S, (await page.locator('[data-testid="library-start"] .btn.primary:visible').count()) === 1, "signed-out Library should offer one primary: start the picked opening");
  check(S, !(await page.locator("#view-dashboard .lib-list").isVisible()), "signed-out Library should show no empty table");
  check(S, !(await page.locator("#dashboard-today").isVisible()), "signed-out Library should show no Today strip");
  check(S, ownerCalls(apiCalls).length === 0, `signed-out Library made owner-scoped calls: ${ownerCalls(apiCalls).join(", ")}`);

  for (const view of ["train", "settings"]) {
    const before = apiCalls.length;
    await clickTab(page, view);
    const calls = ownerCalls(apiCalls.slice(before));
    check(S, calls.length === 0, `signed-out ${view} made owner-scoped calls: ${calls.join(", ")}`);
    const st = await statusOf(page);
    check(S, st.severity !== "error", `signed-out ${view} should not raise an error status, got "${st.text}"`);
  }
  // Repertoire: a man held over a square shows where others would go next, and
  // letting go sends them home.
  {
    const before = apiCalls.length;
    await page.goto(`${base}#/build`);
    await page.locator("#view-build .rep-start [data-start='go']").waitFor({ timeout: 15000 });
    const at = async (square) => { const { x, y, width, height } = await page.locator(`#build-board [data-square="${square}"]`).boundingBox(); return [x + width / 2, y + height / 2]; };
    const shown = () => page.locator("#build-board .is-away").count();
    await page.mouse.move(...(await at("e2")));
    await page.mouse.down();
    await page.mouse.move(...(await at("e4")), { steps: 4 });
    await page.waitForFunction(() => document.querySelectorAll("#build-board .is-away").length > 1, null, { timeout: 3000 }).catch(() => {});
    check(S, (await shown()) > 1, "a man over a square should show where others would go");
    await page.mouse.up();
    await page.waitForFunction(() => !document.querySelector("#build-board .is-away"), null, { timeout: 3000 }).catch(() => {});
    check(S, (await shown()) === 0, "letting go should send every man home");
    check(S, (await page.locator('#build-board [data-square="e4"] .piece').count()) === 1, "the move should be played");
    check(S, ownerCalls(apiCalls.slice(before)).length === 0, "signed-out Repertoire should make no owner-scoped calls");
  }
  // A phone's browser keeps its own bars: what is left of the screen holds the
  // whole first page, down to the last control, above the tab bar.
  await page.emulateMedia({ reducedMotion: "reduce" });
  for (const [width, height] of [[390, 664], [375, 550], [360, 640], [412, 729], [667, 310], [820, 1040]]) {
    await page.setViewportSize({ width, height });
    for (const view of ["teams", "games", "scout"]) {
      await page.goto(`${base}#/${view}`);
      await page.locator({ teams: ".studio-hand", games: ".reel", scout: ".ground" }[view]).first().waitFor();
      await page.evaluate(() => document.fonts.ready);
      const issues = await page.locator(".view.is-active .first-state.study:visible").evaluate((root) => {
        const box = (el) => el.getBoundingClientRect();
        const phone = innerHeight > innerWidth && innerWidth <= 760;
        const floor = phone ? box(document.querySelector(".tabbar")).top : innerHeight;
        const board = box(root.querySelector(".chessboard")), issues = [];
        if (board.width < 180 || Math.abs(board.width - board.height) > 1) issues.push("collapsed board");
        if (document.documentElement.scrollWidth > innerWidth) issues.push("horizontal overflow");
        if (root.querySelector(".reel")) {
          const h8 = box(root.querySelector('[data-square="h8"]'));
          const rook = box(root.querySelector(".reel-man:nth-child(8)"));
          if (Math.abs(rook.right - h8.right) > 1) issues.push("rook off h8");
        }
        if (phone) {
          const title = box(document.querySelector(".view.is-active :not([hidden]) > .page-head h1, .view.is-active > .page-head h1"));
          if (title.left !== 12 || title.top !== 8) issues.push(`title at ${title.left},${title.top}`);
        } else if (innerHeight <= 520 && board.top > 10) issues.push("extra header above board");
        for (const el of root.querySelectorAll("button, input, h2, .first-line, .board-stack, .studio-hand")) {
          if (el.checkVisibility() && box(el).bottom > floor) issues.push(el.id || el.getAttribute("class") || el.localName);
        }
        const action = root.querySelector(".first-ask > button:not([hidden])");
        for (const hand of root.querySelectorAll(".studio-hand")) {
          if (box(hand).top < box(action).bottom || box(hand).right > innerWidth) issues.push(hand.textContent);
        }
        return issues;
      });
      check(S, !issues.length, `${view} at ${width}x${height}: ${issues.join(", ")}`);
    }
  }
  await page.emulateMedia({ reducedMotion: "no-preference" });
  // One board: the same place and size on every page, however low the window,
  // and nothing under it that would let the page scroll it away.
  for (const [width, height] of [[1280, 620], [390, 844]]) {
    await page.setViewportSize({ width, height });
    const seen = {};
    for (const view of ["analyze", "games", "teams"]) {
      await page.goto(`${base}#/${view}`);
      await page.waitForFunction(() => document.querySelector(".view.is-active .chessboard .piece")?.getBoundingClientRect().width > 0);
      if (view === "games") await page.locator(".reel").waitFor();
      await page.waitForTimeout(250);
      seen[view] = await page.evaluate(() => {
        const { x, y, width: wide } = document.querySelector(".view.is-active .chessboard").getBoundingClientRect(), page = document.documentElement;
        return [x, y, wide, page.scrollHeight - page.clientHeight].map(Math.round).join();
      });
    }
    check(S, new Set(Object.values(seen)).size === 1, `${width}x${height}: boards should share one place, got ${JSON.stringify(seen)}`);
  }
  // Teams, interrupted: a move made while the five still draw clears what they
  // had not finished.
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto(`${base}#/teams`);
  await page.waitForTimeout(400);
  const move = async (...squares) => { for (const square of squares) await page.locator(`#first-board-teams .square[data-square="${square}"]`).click(); };
  const drawing = () => page.locator(".studio-marks path").count();
  await move("e2", "e4");
  await page.waitForFunction(() => document.querySelector(".studio-marks path"), null, { timeout: 15000 });
  await move("d2", "d4");
  await page.waitForTimeout(350);
  check(S, (await drawing()) === 0, "a move on Teams should clear the marks still being drawn");
  await page.waitForFunction(() => document.querySelector(".studio-marks path"), null, { timeout: 15000 }).catch(() => failures.push(`${S}: Teams should draw again after an interruption`));
  // Follow one pointer home and through the drain, including a tilted surface
  // and a translucent tail. A second pointer must not satisfy its checks.
  const wet = await page.waitForFunction(() => {
    const row = document.querySelector("#team-empty-signin").getBoundingClientRect();
    return [...document.querySelectorAll(".hand-ink")].find((ink) => {
      const box = ink.getBoundingClientRect();
      return ink.getBBox().height >= 19 && box.left >= row.left - 24 && box.top > row.bottom;
    });
  }, null, { timeout: 15000 }).catch(() => null);
  check(S, !!wet, "the pointer lost its ink before arriving home");
  if (wet) {
    await page.waitForFunction((ink) => {
      const alpha = Number(getComputedStyle(ink).opacity);
      const tilted = Math.abs(ink.getPointAtLength(1).y - ink.getPointAtLength(15).y) > 0.4;
      return alpha > 0.1 && alpha < 0.95 && ink.getBBox().height < 15 && tilted;
    }, wet, { timeout: 5000 }).catch(() => failures.push(`${S}: ink should recede and fade before clearing`));
    await page.waitForFunction((ink) => getComputedStyle(ink).opacity === "0", wet, { timeout: 3000 })
      .catch(() => failures.push(`${S}: the ink never finished draining`));
  }
  check(S, errors.filter((t) => !/Failed to load resource/.test(t)).length === 0, `console errors: ${errors.join(" | ")}`);
  await page.close();
}

// Cross-view study geometry: Analyze, Build and Train share one board frame at
// every non-phone shape. Measure the rendered boards and sidebar origins after
// each lazy view has actually installed itself.
{
  const S = "study-geometry";
  const signedInHandler = (path) => {
    if (path.startsWith("/api/auth/me")) return SIGNED_IN;
    if (path.startsWith("/api/auth/providers")) return { google: false };
    if (path.startsWith("/api/csrf")) return { csrf_token: "x" };
    if (path.startsWith("/api/dashboard")) return DASHBOARD;
    if (path.startsWith("/api/repertoires")) return REPS;
    if (path.startsWith("/api/build/load")) return BUILD;
    if (path.startsWith("/api/teams")) return { teams: [] };
    if (path.startsWith("/api/lichess")) return { accounts: [] };
    if (path.startsWith("/api/train/smart/summary")) return { next_session: { cards: 0, weak: 0, due: 0, new: 0, polish: 0, resumed: 0, left: 0 }, outlook: { now: 0, today: 0, week: 0, next: null } };
    return {};
  };
  const viewports = [
    ["desktop-1440", 1440, 900], ["desktop-1180", 1180, 900], ["split-982", 982, 614],
    ["stacked-860", 860, 900], ["landscape-844", 844, 390],
  ];
  for (const [name, width, height] of viewports) {
    const { page, errors } = await openPage({ width, height, handler: signedInHandler });
    await page.goto(base, { waitUntil: "domcontentloaded" });
    await page.waitForSelector("#boot-hold", { state: "detached", timeout: 10000 });
    await page.waitForSelector("#view-dashboard.is-active", { timeout: 10000 });
    const measurements = {};
    for (const view of ["analyze", "build", "train"]) {
      await page.evaluate(view => document.querySelector(`.tab[data-view="${view}"]`)?.click(), view);
      // Analyze installs its pane behavior on first real use; boundary navigation
      // is already a no-op at the initial position and forces that lazy install.
      if (view === "analyze") await page.locator("#analysis-next").click();
      await page.waitForFunction(view => {
        const el = document.getElementById(`view-${view}`);
        if (!el?.classList.contains("is-active") || el.classList.contains("is-arriving")) return false;
        if (!el.querySelector(".chessboard .square")) return false;
        return view !== "analyze" || el.hasAttribute("data-pane");
      }, view, { timeout: 10000 });
      await page.evaluate(async () => {
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        // A black repertoire turns the board: measure it once it has turned.
        await Promise.allSettled(document.getAnimations().filter((a) => Number.isFinite(a.effect.getComputedTiming().endTime)).map((a) => a.finished));
      });
      measurements[view] = await page.evaluate(view => {
        const boardId = view === "analyze" ? "analysis-board" : `${view}-board`;
        const board = document.getElementById(boardId)?.getBoundingClientRect();
        const sidebar = (view === "analyze" ? document.getElementById("analyze-sidebar")
          : view === "build" ? document.getElementById("build-sidebar")
          : document.querySelector("#view-train .train-sidebar"))?.getBoundingClientRect();
        const pack = (r) => r && { x: r.x, y: r.y, width: r.width, height: r.height };
        return { board: pack(board), sidebar: pack(sidebar) };
      }, view);
    }
    for (const part of ["board", "sidebar"]) {
      const baseRect = measurements.analyze[part];
      const keys = part === "sidebar" ? ["x", "y", "width"] : ["x", "y", "width", "height"];
      for (const view of ["build", "train"]) {
        const other = measurements[view][part];
        const delta = baseRect && other ? Object.fromEntries(keys.map((key) => [key, Math.abs(baseRect[key] - other[key])])) : null;
        const visible = [baseRect, other].every((rect) => rect && rect.width > 0 && rect.height > 0);
        check(S, visible && !!delta && Object.values(delta).every((value) => value <= 1),
          `${name}: Analyze and ${view} ${part} geometry must match: ${JSON.stringify({ analyze: baseRect, [view]: other, delta })}`);
      }
    }
    check(S, errors.filter((t) => !/Failed to load resource/.test(t)).length === 0, `${name}: console errors: ${errors.join(" | ")}`);
    await page.close();
  }
}

// A repertoire that fails to open says so: its owner never sees the first screen.
{
  const S = "repertoire-error";
  let down = true;
  const { page } = await openPage({
    handler: (path) => {
      if (path.startsWith("/api/auth/me")) return SIGNED_IN;
      if (path.startsWith("/api/csrf")) return { csrf_token: "x" };
      if (path.startsWith("/api/dashboard")) return DASHBOARD;
      if (path.startsWith("/api/repertoires")) return REPS;
      if (path.startsWith("/api/build/load")) return down ? { status: 500, body: { detail: "load exploded" } } : BUILD;
      return {};
    },
  });
  await page.goto(`${base}#/build`, { waitUntil: "domcontentloaded" });
  const retry = page.locator('#build-empty [role="alert"] button');
  await retry.waitFor({ timeout: 10000 });
  check(S, (await page.locator("#build-empty .start-list").count()) === 0, "a failed load must not show the opening list");
  down = false;
  await tap(retry);
  await page.waitForFunction(() => document.getElementById("build-rep-name")?.textContent.includes("Caro-Kann"), null, { timeout: 10000 }).catch(() => {});
  check(S, (await text(page.locator("#build-rep-name"))).includes("Caro-Kann") && !(await page.locator("#build-empty").isVisible()), "Try again should open the repertoire");
  await page.close();
}

// 3: Library error state ------------------------------------------------------
for (const failing of ["/api/dashboard", "/api/repertoires"]) {
  const S = `library-error ${failing}`;
  let down = true;
  const { page, apiCalls } = await openPage({
    handler: (path) => {
      if (path.startsWith("/api/auth/me")) return SIGNED_IN;
      if (path.startsWith("/api/auth/providers")) return { google: false };
      if (path.startsWith("/api/csrf")) return { csrf_token: "x" };
      if (down && path.startsWith(failing)) return { status: 500, body: { detail: `${failing} exploded` } };
      if (path.startsWith("/api/dashboard")) return DASHBOARD;
      if (path.startsWith("/api/repertoires")) return REPS;
      if (path.startsWith("/api/teams")) return { teams: [] };
      if (path.startsWith("/api/lichess")) return { accounts: [] };
      return {};
    },
  });
  await page.goto(base, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(1200);
  const statisticsFailed = failing === "/api/dashboard";
  const card = statisticsFailed
    ? page.locator('#dashboard-today [role="alert"]')
    : page.locator('#dashboard-repertoires [data-testid="library-list-error"]');
  check(S, (await card.count()) === 1, "scoped error card should render");
  check(S, (await attr(card, "role")) === "alert", "error card should be role=alert");
  check(S, (await text(card)).includes("exploded"), "error card should carry the server message");
  const cls = await attr(page.locator("#view-dashboard .lib-list"), "class");
  check(S, statisticsFailed
    ? !/\bis-error\b/.test(cls || "") && !/\bis-empty\b/.test(cls || "")
    : /\bis-empty\b/.test(cls || "") && /\bis-error\b/.test(cls || ""), `list error state should match the failing endpoint, got "${cls}"`);
  for (const [sel, label] of [
    ["#lib-cols", "column header"],
    [".lib-list .card-head .seg", "filter chips"],
    [".lib-list .card-head .search-field", "search"],
    ["#dashboard-rep-count", "count badge"],
  ]) {
    check(S, (await page.locator(sel).isVisible()) === statisticsFailed, `${label} visibility should follow usable rows`);
  }
  check(S, await page.locator("#dashboard-today").isVisible(), "statistics or its error should stay independent of the list");
  check(S, (await page.locator("#dashboard-repertoires .lib-row").count()) === (statisticsFailed ? 1 : 0), "statistics failure should retain usable rows");
  // The page says it once: no toast repeats what the card already names.
  await page.waitForTimeout(500);
  const st = await statusOf(page);
  check(S, !st.text.includes("exploded"), `the failure should be told once, got a toast too: "${st.text}"`);
  check(S, (await text(card)).includes("exploded"), "the card should still carry the server message");

  down = false;
  const before = apiCalls.length;
  await tap(card.locator(statisticsFailed ? "button" : '[data-lib-action="retry-list"]'));
  await page.waitForTimeout(800);
  check(S, apiCalls.slice(before).some((p) => p.startsWith(failing)), "Retry should reload the failed resource");
  check(S, (await page.locator("#dashboard-repertoires .lib-row").count()) === 1, "Retry should recover to the real table");
  const cls2 = await attr(page.locator("#view-dashboard .lib-list"), "class");
  check(S, !/\bis-error\b/.test(cls2 || "") && !/\bis-empty\b/.test(cls2 || ""), `recovered lib-list should drop is-empty/is-error, got "${cls2}"`);
  check(S, await page.locator("#lib-cols").isVisible(), "recovered table should show the column header");
  check(S, (await text(page.locator("#dashboard-repertoires .lib-row"))).includes("Caro-Kann"), "recovered table should list the repertoire");
  const st2 = await statusOf(page);
  check(S, st2.severity !== "error", `status should leave the error after recovery, got "${st2.text}"`);
  await page.close();
}

// 4: resize never pulls the Analyze chunk -------------------------------------
{
  const S = "resize";
  const { page, assetCalls } = await openPage({
    handler: (path) => {
      if (path.startsWith("/api/auth/me")) return SIGNED_IN;
      if (path.startsWith("/api/dashboard")) return DASHBOARD;
      if (path.startsWith("/api/repertoires")) return REPS;
      if (path.startsWith("/api/teams")) return { teams: [] };
      return {};
    },
  });
  // Save-Data turns off the idle warm-up of every view's chunks
  // (view-prefetch.js), so an Analyze chunk here can only come from a resize.
  await page.addInitScript(() => Object.defineProperty(navigator, "connection", { configurable: true, value: { saveData: true, effectiveType: "4g" } }));
  await page.goto(base, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(1000);
  const isAnalyze = (p) => /\/assets\/analyze-[^/]+\.(js|css)$/.test(p);
  check(S, !assetCalls.some(isAnalyze), "Library boot should not load the Analyze chunk");
  for (const [w, h] of [[1180, 900], [900, 800], [1440, 900]]) {
    await page.setViewportSize({ width: w, height: h });
    await page.waitForTimeout(250);
  }
  await clickTab(page, "train");
  await page.setViewportSize({ width: 1200, height: 850 });
  await page.waitForTimeout(400);
  const loaded = assetCalls.filter(isAnalyze);
  check(S, loaded.length === 0, `resizing outside Analyze loaded ${loaded.join(", ")}`);
  await page.close();
}

// 5: mobile More → account menu focus -----------------------------------------
{
  const S = "mobile-account";
  const { page } = await openPage({
    width: 390, height: 844,
    handler: (path) => {
      if (path.startsWith("/api/auth/me")) return SIGNED_IN;
      if (path.startsWith("/api/dashboard")) return DASHBOARD;
      if (path.startsWith("/api/repertoires")) return REPS;
      if (path.startsWith("/api/teams")) return { teams: [] };
      if (path.startsWith("/api/lichess")) return { accounts: [] };
      return {};
    },
  });
  await page.goto(base, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(1000);
  const item = page.locator("#sheet-account");
  await tap(page.locator("#more-nav-btn"));
  await page.waitForTimeout(150);
  // A modal <dialog>: the browser makes everything behind it inert.
  check(S, await page.evaluate(() => document.getElementById("more-sheet")?.matches("dialog:modal") === true), "More should open as a modal dialog");
  const visibleItems = page.locator("#more-sheet button:visible");
  const isActive = (locator) => locator.evaluate((node) => node === document.activeElement);
  // Tab stays in the sheet. A native modal may hand focus to the browser's own
  // UI once on the way round, so allow one extra press before it wraps.
  const wraps = async (key, to) => {
    await page.keyboard.press(key);
    if (!(await isActive(to))) await page.keyboard.press(key);
    return isActive(to);
  };
  await visibleItems.last().focus();
  check(S, await wraps("Tab", visibleItems.first()), "Tab wraps to the first sheet control");
  check(S, await wraps("Shift+Tab", visibleItems.last()), "Shift+Tab wraps to the last sheet control");
  check(S, await page.evaluate(() => !document.activeElement?.closest("main")), "Tab never reaches the workspace behind the sheet");
  check(S, (await attr(item, "aria-haspopup")) === "menu", "signed-in #sheet-account should have aria-haspopup=menu");
  check(S, (await attr(item, "aria-expanded")) === "false", "#sheet-account should start aria-expanded=false");
  await tap(item);
  await page.waitForTimeout(150);
  check(S, await page.locator("#account-menu").isVisible(), "account menu should open");
  check(S, (await attr(item, "aria-expanded")) === "true", "#sheet-account should be aria-expanded=true while open");
  const focusedInMenu = await page.evaluate(() => !!document.activeElement?.closest("#account-menu"));
  check(S, focusedInMenu, "focus should move into the account menu");
  // The menu must be the topmost layer (above the sheet scrim).
  const onTop = await page.evaluate(() => {
    const btn = document.querySelector('#account-menu [role="menuitem"]');
    if (!btn) return false;
    const r = btn.getBoundingClientRect();
    return btn.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
  });
  check(S, onTop, "account menu should render above the More sheet");

  await page.keyboard.press("Escape");
  check(S, await page.evaluate(() => !document.getElementById("account-menu").matches(":popover-open")), "Escape should close the account menu");
  check(S, await page.locator("#account-menu").waitFor({ state: "hidden", timeout: 2000 }).then(() => true, () => false), "the escaped account menu should leave the screen");
  check(S, await page.locator("#more-sheet").isVisible(), "the first Escape should leave the More sheet open");
  check(S, await page.evaluate(() => document.activeElement?.id === "sheet-account"), "focus should return to #sheet-account");
  check(S, (await attr(item, "aria-expanded")) === "false", "#sheet-account should be aria-expanded=false after close");

  // A second press of the trigger closes the menu (the press light-dismisses
  // it and the click must not reopen it) and leaves focus on the trigger.
  await tap(item);
  await page.waitForTimeout(100);
  await tap(item);
  await page.waitForTimeout(100);
  check(S, await page.evaluate(() => !document.getElementById("account-menu").matches(":popover-open")), "second trigger click should close the menu");
  check(S, await page.locator("#account-menu").waitFor({ state: "hidden", timeout: 2000 }).then(() => true, () => false), "the closed account menu should leave the screen");
  check(S, await page.evaluate(() => document.activeElement?.id === "sheet-account"), "toggle-close should keep focus on #sheet-account");

  await page.keyboard.press("Escape");
  await page.waitForTimeout(150);
  // The sheet closes at once and stays painted through its exit transition.
  check(S, await page.evaluate(() => !document.getElementById("more-sheet").open), "the next Escape should close the More sheet");
  check(S, await page.locator("#more-sheet").waitFor({ state: "hidden", timeout: 2000 }).then(() => true, () => false), "the closed More sheet should leave the screen");
  check(S, await page.evaluate(() => document.activeElement?.id === "more-nav-btn"), "focus should return to the More button");

  // A menu action closes both layers.
  await tap(page.locator("#more-nav-btn"));
  await page.waitForTimeout(100);
  await tap(item);
  await page.waitForTimeout(100);
  await tap(page.locator('#account-menu [data-action="settings"]'));
  await page.waitForTimeout(400);
  check(S, !(await page.locator("#more-sheet").isVisible()), "a menu action should close the More sheet");
  check(S, !(await page.locator("#account-menu").isVisible()), "a menu action should close the account menu");
  await page.close();
}

// 6: Link Lichess lands on Settings → Connections -----------------------------
{
  const S = "link-lichess";
  const { page } = await openPage({
    handler: (path) => {
      if (path.startsWith("/api/auth/me")) return SIGNED_IN;
      if (path.startsWith("/api/dashboard")) return { ...EMPTY_DASHBOARD, repertoires: 1 };
      if (path.startsWith("/api/repertoires")) return REPS;
      if (path.startsWith("/api/teams")) return { teams: [] };
      if (path.startsWith("/api/lichess")) return { accounts: [] };
      return {};
    },
  });
  // Slow both readiness inputs well past the old fixed 300ms — the Settings
  // chunk (section nav binds on load) and the settings fetch Settings entry
  // triggers (boot's own fetch passes) — so only a real readiness wait lands
  // on Connections.
  await page.route(/\/assets\/settings-[^/]+\.js$/, async (route) => {
    await new Promise((r) => setTimeout(r, 1500));
    await route.continue();
  });
  let settingsHits = 0;
  await page.route("**/api/settings", async (route) => {
    settingsHits += 1;
    if (settingsHits > 1) await new Promise((r) => setTimeout(r, 800));
    await route.fulfill({ status: 200, contentType: "application/json", body: "{}" });
  });
  await page.goto(base, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(1000);
  await clickTab(page, "replay");
  await tap(page.locator('[data-testid="games-first"]').getByRole("button", { name: "Link Lichess" }));
  await page.waitForTimeout(3500);
  check(S, await page.locator("#view-settings").isVisible(), "Settings view should be active");
  const active = await attr(page.locator(".settings-nav-link.is-active"), "href");
  check(S, active === "#/settings/account", `Account (with Chess accounts) should be the active section, got ${active}`);
  const inView = await page.evaluate(() => {
    const el = document.getElementById("set-connections");
    if (!el) return false;
    const r = el.getBoundingClientRect();
    return r.top < window.innerHeight && r.bottom > 0;
  });
  check(S, inView, "Connections section should be scrolled into view");
  await page.close();
}

// 7: desktop rail account menu ------------------------------------------------
{
  const S = "rail-account";
  const { page } = await openPage({
    width: 1440, height: 900,
    handler: (path) => {
      if (path.startsWith("/api/auth/me")) return SIGNED_IN;
      if (path.startsWith("/api/dashboard")) return DASHBOARD;
      if (path.startsWith("/api/repertoires")) return REPS;
      if (path.startsWith("/api/teams")) return { teams: [] };
      if (path.startsWith("/api/lichess")) return { accounts: [] };
      return {};
    },
  });
  await page.goto(base, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(1000);
  const chip = page.locator("#account-chip");
  await chip.click();
  await page.waitForTimeout(200);
  const menu = page.locator("#account-menu");
  check(S, await menu.isVisible(), "rail account menu should open");
  const openLeft = (await menu.boundingBox())?.x ?? 0;
  const railRight = await page.locator(".rail").evaluate((el) => el.getBoundingClientRect().right);
  check(S, openLeft >= railRight - 1, `menu should open beside the rail (right=${railRight}), got left=${openLeft}`);
  // Moving into the menu leaves the rail and the menu where they are.
  const box = await menu.boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.waitForTimeout(500);
  const geom = await page.evaluate(() => ({
    railRight: document.querySelector(".rail").getBoundingClientRect().right,
    chipRight: document.getElementById("account-chip").getBoundingClientRect().right,
    menuLeft: document.getElementById("account-menu").getBoundingClientRect().left,
    focusInMenu: !!document.activeElement?.closest("#account-menu"),
    expanded: document.getElementById("account-chip").getAttribute("aria-expanded"),
  }));
  check(S, geom.railRight === railRight, `the rail should keep its width, ${railRight} → ${geom.railRight}`);
  check(S, Math.abs(geom.menuLeft - (geom.chipRight + 8)) <= 2,
    `menu should stay beside its trigger (chip right ${geom.chipRight} + 8), got ${geom.menuLeft}`);
  check(S, geom.focusInMenu, "focus should stay inside the account menu");
  check(S, geom.expanded === "true", "#account-chip should stay aria-expanded=true while open");
  await page.keyboard.press("Escape");
  check(S, await menu.evaluate((el) => !el.matches(":popover-open")), "Escape should close the rail account menu");
  check(S, await menu.waitFor({ state: "hidden", timeout: 2000 }).then(() => true, () => false), "the rail account menu should leave the screen");
  check(S, await page.evaluate(() => document.activeElement?.id === "account-chip"), "focus should return to #account-chip");
  await page.close();
}

// A Train navigation while auth is pending lands on Train Home once the real
// session is in: Home is where a run starts, so nothing starts on its own.
for (const width of [1440, 390]) {
  const S = `boot-train-${width}`;
  let releaseAuth, sawAuth;
  const authGate = new Promise((r) => { releaseAuth = r; });
  const authRequested = new Promise((r) => { sawAuth = r; });
  const { page, apiCalls } = await openPage({ width, handler: async (path) => {
    if (path === "/api/auth/me") { sawAuth(); await authGate; return SIGNED_IN; }
    if (path === "/api/dashboard") return EMPTY_DASHBOARD;
    if (path === "/api/repertoires") return { repertoires: [], shared: [] };
    if (path === "/api/lichess/accounts") return { accounts: [] };
    if (path === "/api/train/smart/start") return { status: 400, body: { detail: "no active repertoires to train" } };
    return {};
  } });
  await page.goto(base, { waitUntil: "domcontentloaded" });
  await arrives(authRequested, `${S}: the boot auth request (/api/auth/me)`);
  await page.locator('.tab[data-view="train"]:visible').first().click();
  releaseAuth();
  const home = await page.locator("#train-home:visible").waitFor({ timeout: 5000 }).then(() => true, () => false);
  check(S, home, "Train selected during boot should land on Train Home after auth");
  check(S, !apiCalls.includes("/api/train/smart/start"), "Train Home must not start a session on its own");
  check(S, await page.locator("#view-train.is-active").count() === 1, "boot must keep Train selected");
  await page.close();
}

await browser.close();
server.close();

if (failures.length) {
  console.error("[states-smoke] FAIL");
  for (const f of failures) console.error(`  - ${f}`);
  process.exit(1);
}
console.log("[states-smoke] ok — signed-out, Library error, resize, mobile account focus, Link Lichess and rail account menu states hold.");
