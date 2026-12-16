// Mockup shots for two proposals: the Games list's result column and the
// phone Library's Today strip. Review tool only; asserts nothing.
import { mkdir, writeFile } from "node:fs/promises";
import { chromium, request as pwRequest } from "playwright";

const BASE = (process.env.E2E_BASE_URL || "http://127.0.0.1:9876").replace(/\/$/, "");
const OUT = process.env.UX_TOUR_OUT || "out/ux-mock";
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

async function playMove(page, board, uci) {
  for (const sq of [uci.slice(0, 2), uci.slice(2, 4)]) {
    await page.locator(`${board} .square[data-square="${sq}"]`).click({ force: true });
    await page.waitForTimeout(150);
  }
}

async function mock(kind) {
  const { api, post } = await account(`${kind}-mock`);
  await post("/api/repertoires/import-pgn", { pgn: REP_BLACK, name: "Caro-Kann", color: "black" });
  await post("/api/repertoires/import-pgn", { pgn: REP_WHITE, name: "Italian Game", color: "white" });
  const page = await newPage(kind, await api.storageState());
  await page.goto(BASE); await ready(page);
  await page.locator(".lib-row").first().waitFor({ timeout: 20_000 });
  if (kind === "phone") await step(page, kind, "home-no-streak", async () => {});
  // One finished session makes a 1-day streak.
  await step(page, kind, "train-done", async () => {
    await go(page, "#/train"); await page.waitForTimeout(1500);
    const started = page.waitForResponse((r) => r.url().includes("/api/train/smart/start"), { timeout: 30_000 });
    await page.locator("#start-train").click();
    const cards = (await (await started).json()).cards || [];
    await page.waitForTimeout(2500);
    for (const card of cards) for (const t of card.targets || []) { await playMove(page, "#train-board", t.uci); await page.waitForTimeout(1600); }
    await page.locator("#train-summary:not([hidden])").waitFor({ timeout: 30_000 });
  });
  if (kind === "phone") await step(page, kind, "home-streak", async () => { await page.goto(BASE); await ready(page); await page.waitForTimeout(1500); });
  await step(page, kind, "games", async () => {
    await go(page, "#/games");
    const setup = page.locator("#games-setup");
    if (await setup.isVisible()) await setup.click();
    await page.locator('[data-testid="games-source-add"]').click();
    await page.locator(".src-popover [data-src-add]").fill(SCOUT_USER);
    await page.locator(".src-popover [data-src-add-btn]").click();
    await page.locator(`.src-popover [data-src-external="${SCOUT_USER}"]`).waitFor({ timeout: 30_000 });
    await page.locator(".src-popover [data-src-done]").click();
    await page.waitForTimeout(500);
    const btn = page.locator('[data-testid="lichess-compare"]');
    if (await btn.isVisible()) await btn.click(); else await page.locator(".games-refresh-btn").first().click();
    await page.waitForTimeout(25_000);
  });
}

for (const kind of ["desktop", "phone"]) {
  try { await mock(kind); } catch (e) { log.push({ kind, fatal: String(e.message || e) }); console.log(`[${kind}] FATAL ${e.message}`); }
}
await writeFile(`${OUT}/log.json`, JSON.stringify(log, null, 1));
await browser.close();
