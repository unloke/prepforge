// UX review tour: real API + production build, real content, screenshots of
// every main screen at desktop and phone widths. Review tool only; it asserts
// nothing. Each step logs its time and any page errors to out/ux-tour/log.json.
// Run against an isolated local database: E2E_BASE_URL=http://127.0.0.1:9876.
import { mkdir, writeFile } from "node:fs/promises";
import { chromium, request as pwRequest } from "playwright";

const BASE = (process.env.E2E_BASE_URL || "http://127.0.0.1:9876").replace(/\/$/, "");
const OUT = process.env.UX_TOUR_OUT || "out/ux-tour";
const SCOUT_USER = process.env.UX_TOUR_SCOUT_USER || "DrNykterstein";
await mkdir(OUT, { recursive: true });
const log = [];

const REP_BLACK = `[Event "Caro"]
1. e4 c6 2. d4 (2. Nc3 d5 3. Nf3 Bg4 4. h3 Bxf3 5. Qxf3 e6) (2. c4 d5 3. exd5 cxd5 4. cxd5 Nf6) 2... d5 3. e5 (3. Nc3 dxe4 4. Nxe4 Bf5 5. Ng3 Bg6 6. h4 h6 7. Nf3 Nd7 8. h5 Bh7) (3. exd5 cxd5 4. Bd3 Nc6 5. c3 Nf6 6. Bf4 Bg4) 3... Bf5 4. Nf3 (4. Nc3 e6 5. g4 Bg6 6. Nge2 c5) (4. h4 h5 5. c4 e6 6. Nc3 Ne7) 4... e6 5. Be2 c5 6. Be3 Nd7 7. O-O Ne7 *`;
const REP_WHITE = `[Event "Italian"]
1. e4 e5 (1... c5 2. Nf3 d6 3. d4 cxd4 4. Nxd4 Nf6 5. Nc3 a6 6. Be3 e5 7. Nb3) (1... e6 2. d4 d5 3. Nd2 c5 4. exd5 exd5 5. Ngf3 Nc6) 2. Nf3 Nc6 (2... d6 3. d4 exd4 4. Nxd4 Nf6 5. Nc3 Be7) (2... Nf6 3. Nxe5 d6 4. Nf3 Nxe4 5. d4) 3. Bc4 Bc5 (3... Nf6 4. d3 Be7 5. O-O O-O 6. Re1 d6 7. a4) (3... Be7 4. d4 d6 5. d5 Nb8) 4. c3 Nf6 5. d3 d6 6. O-O a6 7. a4 O-O 8. Re1 Ba7 *`;
const GAME = `[Event "Club game"]
[White "Tour Player"]
[Black "Opponent"]
[Result "1-0"]
1. e4 e5 2. Nf3 d6 3. d4 Bg4 4. dxe5 Bxf3 5. Qxf3 dxe5 6. Bc4 Nf6 7. Qb3 Qe7 8. Nc3 c6 9. Bg5 b5 10. Nxb5 cxb5 11. Bxb5+ Nbd7 12. O-O-O Rd8 13. Rxd7 Rxd7 14. Rd1 Qe6 15. Bxd7+ Nxd7 16. Qb8+ Nxb8 17. Rd8# 1-0`;

let browser;
for (const channel of ["chrome", undefined]) {
  try { browser = await chromium.launch({ headless: true, ...(channel ? { channel } : {}) }); break; }
  catch { /* next */ }
}
if (!browser) throw new Error("Chromium is required");

const VIEWPORTS = {
  desktop: { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 },
  phone: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, isMobile: true, hasTouch: true },
};

async function account(label) {
  const api = await pwRequest.newContext({ baseURL: BASE });
  await api.get("/api/csrf");
  const csrf = (await api.storageState()).cookies.find((c) => c.name === "pf_csrf")?.value || "";
  const post = async (path, data) => {
    const res = await api.post(path, { data, headers: { "X-CSRF-Token": csrf } });
    if (!res.ok()) throw new Error(`${path}: ${res.status()} ${await res.text()}`);
    return res.json();
  };
  await post("/api/auth/register", {
    email: `ux-tour-${label}-${Date.now()}@example.com`, password: "ux-tour-local-pass-123", display_name: "Andrew",
  });
  return { api, post };
}

async function newPage(kind, state, { welcome = false } = {}) {
  const ctx = await browser.newContext({ ...VIEWPORTS[kind], ...(state ? { storageState: state } : {}) });
  const page = await ctx.newPage();
  page.setDefaultTimeout(10_000);
  page.__errors = [];
  page.on("pageerror", (e) => page.__errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") page.__errors.push(`console: ${m.text()}`); });
  if (welcome) await page.addInitScript(() => Object.defineProperty(Navigator.prototype, "webdriver", { get: () => false }));
  return page;
}

async function shot(page, kind, name, { full = false } = {}) {
  await page.waitForTimeout(400);
  await page.screenshot({ path: `${OUT}/${kind}-${name}.jpg`, type: "jpeg", quality: 60, fullPage: full });
}

async function step(page, kind, name, fn, opts) {
  const t0 = Date.now();
  let error = null;
  try { await fn(); } catch (e) { error = String(e.message || e).split("\n").slice(0, 3).join(" | "); }
  const ms = Date.now() - t0;
  try { await shot(page, kind, name, opts); } catch (e) { error ||= `shot: ${e.message}`; }
  const errors = page.__errors.splice(0);
  log.push({ kind, name, ms, error, pageErrors: errors });
  console.log(`[${kind}] ${name} ${ms}ms${error ? ` ERROR ${error}` : ""}${errors.length ? ` (${errors.length} page errors)` : ""}`);
}

async function ready(page) {
  await page.locator('html[data-app-ready="true"]').waitFor({ timeout: 30_000 });
}

async function go(page, hash) {
  await page.evaluate((h) => { location.hash = h; }, hash);
  await page.waitForTimeout(1200);
}

// Small hit areas on phone: visible clickable things under 36 px either side.
async function smallTargets(page) {
  return page.evaluate(() => {
    const els = [...document.querySelectorAll("button, a[href], [role=button], [role=tab], input, select, .mtree-move")];
    return els.filter((el) => {
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height || r.bottom < 0 || r.top > innerHeight) return false;
      const cs = getComputedStyle(el);
      if (cs.visibility === "hidden" || cs.display === "none") return false;
      return r.width < 36 || r.height < 36;
    }).slice(0, 40).map((el) => `${el.tagName.toLowerCase()}#${el.id || ""}.${[...el.classList].slice(0, 2).join(".")} ${Math.round(el.getBoundingClientRect().width)}x${Math.round(el.getBoundingClientRect().height)} "${(el.getAttribute("aria-label") || el.textContent || "").trim().slice(0, 24)}"`);
  });
}

async function addSource(page, name) {
  await page.locator(".src-popover [data-src-add]").fill(name);
  await page.locator(".src-popover [data-src-add-btn]").click();
  await page.locator(`.src-popover [data-src-external="${name}"]`).waitFor({ timeout: 30_000 });
  await page.locator(".src-popover [data-src-done]").click();
  await page.waitForTimeout(500);
}

async function playMove(page, board, uci) {
  for (const sq of [uci.slice(0, 2), uci.slice(2, 4)]) {
    await page.locator(`${board} .square[data-square="${sq}"]`).click({ force: true });
    await page.waitForTimeout(150);
  }
}

async function tour(kind) {
  // 1. Signed out first visit.
  {
    const page = await newPage(kind);
    await step(page, kind, "01-signed-out", async () => { const t = Date.now(); await page.goto(BASE); await ready(page); log.push({ kind, metric: "app-ready-ms", value: Date.now() - t }); });
    await step(page, kind, "02-sign-in-form", async () => {
      await page.locator('[data-lib-action="signin"]').first().click();
      await page.waitForTimeout(600);
    });
    for (const [hash, name] of [["#/analyze", "03-signed-out-analyze"], ["#/train", "04-signed-out-train"]]) {
      await step(page, kind, name, () => go(page, hash));
    }
    await page.context().close();
  }

  // 2. Brand-new account: welcome and empty states.
  {
    const { api } = await account(`${kind}-new`);
    const page = await newPage(kind, await api.storageState(), { welcome: true });
    await step(page, kind, "05-welcome-goal", async () => { await page.goto(BASE); await ready(page); await page.locator('[data-testid="welcome"]').waitFor({ timeout: 15_000 }); });
    await step(page, kind, "06-welcome-level", async () => { await page.locator('[data-testid="welcome-goal-build"]').click(); });
    await step(page, kind, "07-welcome-engines", async () => { await page.locator('[data-testid="welcome-next"]').click(); });
    await step(page, kind, "08-after-welcome", async () => {
      await page.locator('[data-testid="welcome-finish"]').click();
      await page.waitForTimeout(1500);
    });
    // Choosing Build now opens New repertoire; close it so the empty pages show.
    await page.keyboard.press("Escape").catch(() => {});
    await page.waitForTimeout(300);
    for (const [hash, name] of [["#/dashboard", "09-empty-library"], ["#/train", "10-empty-train"], ["#/games", "11-empty-games"], ["#/scout", "12-empty-scout"], ["#/analyze", "13-empty-analyze"], ["#/settings", "14-settings"], ["#/teams", "15-empty-teams"]]) {
      await step(page, kind, name, () => go(page, hash));
    }
    await step(page, kind, "16-new-repertoire-dialog", async () => {
      await go(page, "#/dashboard");
      await page.locator('[data-lib-action="new"]').first().click();
    });
    await page.context().close();
  }

  // 3. Account with real content.
  const { api, post } = await account(`${kind}-full`);
  const black = await post("/api/repertoires/import-pgn", { pgn: REP_BLACK, name: "Caro-Kann", color: "black" });
  const white = await post("/api/repertoires/import-pgn", { pgn: REP_WHITE, name: "Italian Game", color: "white" });
  const page = await newPage(kind, await api.storageState());
  await step(page, kind, "20-library", async () => { await page.goto(BASE); await ready(page); await page.locator(".lib-row").first().waitFor({ timeout: 20_000 }); });
  if (kind === "desktop") await step(page, kind, "20b-library-dark", async () => { await page.locator("#theme-toggle").click(); }, {});
  if (kind === "desktop") await page.locator("#theme-toggle").click().catch(() => {});

  await step(page, kind, "21-build-open", async () => {
    await page.locator(`.lib-row[data-repertoire-id="${white.repertoire_id}"]`).click();
    await page.locator("#builder-tree .mtree-move").first().waitFor({ timeout: 20_000 });
  });
  await step(page, kind, "22-build-deep-node", async () => {
    const moves = page.locator("#builder-tree .mtree-move");
    const n = await moves.count();
    await moves.nth(Math.min(n - 1, 9)).click();
  });
  await step(page, kind, "22b-build-full", async () => {}, { full: true });
  await step(page, kind, "23-build-node-menu", async () => {
    await page.locator("#builder-tree .mtree-move.is-current, #builder-tree .mtree-move").first().click({ button: "right" });
  });
  await page.keyboard.press("Escape");
  if (kind === "phone") {
    log.push({ kind, metric: "small-targets-build", value: await smallTargets(page) });
    await step(page, kind, "24-build-explorer-pane", async () => { await page.locator('#build-panes [data-pane="explorer"]').click(); await page.waitForTimeout(2500); });
  } else {
    await step(page, kind, "24-build-explorer", async () => { await page.waitForTimeout(2500); });
  }
  await step(page, kind, "25-build-more-menu", async () => {
    const more = page.locator('#build-more, [data-testid="build-more"], button:has-text("More")').first();
    await more.click();
  });
  await page.keyboard.press("Escape");

  // Train: Due queue on the black repertoire.
  await step(page, kind, "30-train-home", async () => { await go(page, "#/train"); await page.waitForTimeout(1500); });
  if (kind === "phone") log.push({ kind, metric: "small-targets-train-home", value: await smallTargets(page) });
  let cards = [];
  await step(page, kind, "31-train-first-prompt", async () => {
    const started = page.waitForResponse((r) => r.url().includes("/api/train/smart/start"), { timeout: 30_000 });
    await page.locator("#start-train").click();
    cards = (await (await started).json()).cards || [];
    await page.waitForTimeout(2500);
  });
  await step(page, kind, "32-train-wrong-answer", async () => {
    // A legal move that is not the prepared answer.
    const target = cards[0]?.targets?.[0]?.uci;
    const wrong = target === "a7a6" ? "h7h6" : "a7a6";
    const wrongW = target === "a2a3" ? "h2h3" : "a2a3";
    const orient = await page.locator("#train-board").getAttribute("data-orientation").catch(() => null);
    await playMove(page, "#train-board", orient === "white" ? wrongW : wrong);
    await page.waitForTimeout(700);
  });
  await step(page, kind, "33-train-after-wrong", async () => { await page.waitForTimeout(2000); });
  await step(page, kind, "34-train-hint", async () => {
    await page.locator("#train-hint:not([hidden])").click({ timeout: 4000 });
  });
  await step(page, kind, "35-train-correct-run", async () => {
    for (const card of cards.slice(0, 3)) for (const t of card.targets || []) { await playMove(page, "#train-board", t.uci); await page.waitForTimeout(1800); }
  });
  await step(page, kind, "36-train-finish", async () => {
    for (const card of cards.slice(3)) for (const t of card.targets || []) { await playMove(page, "#train-board", t.uci); await page.waitForTimeout(1600); }
    await page.locator("#train-summary:not([hidden])").waitFor({ timeout: 30_000 });
  });
  await step(page, kind, "37-train-summary-full", async () => {}, { full: true });

  // Analyze a pasted game with full review.
  await step(page, kind, "40-analyze-paste", async () => {
    await go(page, "#/analyze");
    await page.evaluate(() => { const d = document.getElementById("pgn-drawer"); if (d) d.open = true; });
    await page.waitForTimeout(400);
    await page.locator("#pgn-input").fill(GAME);
  });
  await step(page, kind, "41-analyze-opened", async () => { await page.locator("#open-pgn").click(); await page.waitForTimeout(2000); });
  await step(page, kind, "42-analyze-review-running", async () => {
    await page.locator("#run-analysis").click().catch(async () => { await page.locator('[data-testid="run-analysis"]').click(); });
    await page.waitForTimeout(4000);
  });
  await step(page, kind, "43-analyze-review-done", async () => {
    const t = Date.now();
    await page.waitForFunction(() => !document.querySelector(".notice.is-running, [data-state='running']"), null, { timeout: 240_000 }).catch(() => {});
    log.push({ kind, metric: "review-ms", value: Date.now() - t });
    await page.waitForTimeout(2000);
  });
  await step(page, kind, "44-analyze-full", async () => {}, { full: true });
  if (kind === "phone") log.push({ kind, metric: "small-targets-analyze", value: await smallTargets(page) });

  // Games with an external source.
  await step(page, kind, "50-games", async () => { await go(page, "#/games"); });
  await step(page, kind, "51-games-source", async () => {
    const setup = page.locator("#games-setup");
    if (await setup.isVisible()) await setup.click();
    await page.locator('[data-testid="games-source-add"]').click();
    await page.locator(".src-popover [data-src-add]").fill(SCOUT_USER);
    await page.waitForTimeout(300);
  });
  await step(page, kind, "52-games-checked", async () => {
    await page.locator(".src-popover [data-src-add-btn]").click();
    await page.locator(`.src-popover [data-src-external="${SCOUT_USER}"]`).waitFor({ timeout: 30_000 });
    await page.locator(".src-popover [data-src-done]").click();
    await page.waitForTimeout(500);
    const btn = page.locator('[data-testid="lichess-compare"]');
    if (await btn.isVisible()) await btn.click(); else await page.locator(".games-refresh-btn").first().click();
    await page.waitForTimeout(25_000);
  });
  await step(page, kind, "53-games-full", async () => {}, { full: true });

  // Scout a public player.
  await step(page, kind, "60-scout", async () => { await go(page, "#/scout"); });
  await step(page, kind, "61-scout-running", async () => {
    await page.locator('[data-testid="scout-source-add"]').click();
    await addSource(page, SCOUT_USER);
    await page.click('[data-testid="scout-btn"]');
    await page.waitForTimeout(8000);
  });
  await step(page, kind, "62-scout-report", async () => {
    const t = Date.now();
    await page.waitForSelector(".scout-section-head", { timeout: 180_000 });
    await page.waitForTimeout(30_000);
    log.push({ kind, metric: "scout-report-ms", value: Date.now() - t });
  });
  await step(page, kind, "63-scout-full", async () => {}, { full: true });
  await step(page, kind, "64-scout-line", async () => {
    await page.locator(".scout-line[data-line-key]").first().click();
    await page.waitForTimeout(1500);
  });

  await step(page, kind, "70-library-after", async () => { await go(page, "#/dashboard"); await page.waitForTimeout(1500); }, { full: true });
  if (kind === "phone") {
    log.push({ kind, metric: "small-targets-library", value: await smallTargets(page) });
    await step(page, kind, "71-phone-views-sheet", async () => {
      await page.locator('[data-testid="phone-views"], button:has-text("Views"), .tabbar-item:has-text("More")').first().click();
    });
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
