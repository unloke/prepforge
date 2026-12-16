// Second-review regression probe for PR #355. Records facts (no asserts) for
// the same flows on main and on the PR head; the workflow diffs the two logs.
import { mkdir, writeFile } from "node:fs/promises";
import { chromium, request as pwRequest } from "playwright";

const BASE = (process.env.E2E_BASE_URL || "http://127.0.0.1:9876").replace(/\/$/, "");
const OUT = process.env.OUT || "out/regress";
await mkdir(OUT, { recursive: true });
const log = [];
const REP_BLACK = `[Event "Caro"]
1. e4 c6 2. d4 (2. Nc3 d5 3. Nf3 Bg4) 2... d5 3. e5 (3. Nc3 dxe4 4. Nxe4 Bf5) 3... Bf5 4. Nf3 e6 5. Be2 c5 *`;
const REP_WHITE = `[Event "Italian"]
1. e4 e5 (1... c5 2. Nf3 d6 3. d4 cxd4 4. Nxd4 Nf6) 2. Nf3 Nc6 3. Bc4 Bc5 (3... Nf6 4. d3 Be7) 4. c3 Nf6 5. d3 d6 *`;

const browser = await chromium.launch({ headless: true });
const VP = {
  desktop: { viewport: { width: 1440, height: 900 } },
  laptop: { viewport: { width: 900, height: 700 } },
  phone: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true },
};
const rec = (kind, name, data) => { log.push({ kind, name, ...data }); console.log(`[${kind}] ${name} ${JSON.stringify(data).slice(0, 600)}`); };

async function account(label) {
  const api = await pwRequest.newContext({ baseURL: BASE });
  await api.get("/api/csrf");
  const csrf = (await api.storageState()).cookies.find((c) => c.name === "pf_csrf")?.value || "";
  const post = async (path, data) => {
    const res = await api.post(path, { data, headers: { "X-CSRF-Token": csrf } });
    if (!res.ok()) throw new Error(`${path}: ${res.status()} ${await res.text()}`);
    return res.json();
  };
  await post("/api/auth/register", { email: `rg-${label}-${Date.now()}@example.com`, password: "regress-local-pass-123", display_name: "Andrew" });
  return { api, post };
}
async function newPage(kind, state, { welcome = false, colorScheme } = {}) {
  const ctx = await browser.newContext({ ...VP[kind], ...(state ? { storageState: state } : {}), ...(colorScheme ? { colorScheme } : {}) });
  const page = await ctx.newPage();
  page.setDefaultTimeout(10_000);
  page.__errors = [];
  page.__assets = [];
  page.on("pageerror", (e) => page.__errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") page.__errors.push(`console: ${m.text().slice(0, 200)}`); });
  page.on("request", (r) => { const u = new URL(r.url()); if (u.pathname.includes("/assets/") && u.pathname.endsWith(".js")) page.__assets.push(u.pathname.split("/").pop().replace(/-[A-Za-z0-9_-]{8}\.js$/, "")); });
  if (welcome) await page.addInitScript(() => Object.defineProperty(Navigator.prototype, "webdriver", { get: () => false }));
  return page;
}
const errs = (page) => page.__errors.splice(0);
const ready = (page) => page.locator('html[data-app-ready="true"]').waitFor({ timeout: 30_000 });
async function go(page, hash) { await page.evaluate((h) => { location.hash = h; }, hash); await page.waitForTimeout(1200); }
async function shot(page, kind, name, full = false) { await page.waitForTimeout(300); await page.screenshot({ path: `${OUT}/${kind}-${name}.jpg`, type: "jpeg", quality: 60, fullPage: full }).catch(() => {}); }
async function safe(kind, name, fn) { try { await fn(); } catch (e) { rec(kind, name, { fatal: String(e.message || e).split("\n")[0] }); } }
const vis = (page, sel) => page.locator(sel).first().isVisible().catch(() => false);
const txt = (page, sel) => page.locator(sel).first().innerText({ timeout: 2000 }).catch(() => null);
async function playMove(page, board, uci) {
  for (const sq of [uci.slice(0, 2), uci.slice(2, 4)]) { await page.locator(`${board} .square[data-square="${sq}"]`).click({ force: true }); await page.waitForTimeout(150); }
}

async function run(kind) {
  // 1. signed out
  await safe(kind, "signed-out", async () => {
    const page = await newPage(kind);
    await page.goto(BASE); await ready(page);
    const lib = { today: await txt(page, "#dashboard-today"), steps: await vis(page, "#dashboard-steps") };
    await go(page, "#/train");
    const train = { rehearseRow: await vis(page, '#train-home .train-row[data-row="all_lines"]'), rows: await page.locator("#train-home .train-row:visible").count() };
    await shot(page, kind, "so-train");
    await go(page, "#/games");
    const games = { hint: await page.locator("#games-idle-hint").first().innerHTML().catch(() => null), addBtn: await vis(page, "[data-testid=games-empty-add]") };
    await shot(page, kind, "so-games");
    rec(kind, "signed-out", { lib, train, games, errors: errs(page) });
    await page.context().close();
  });

  // 2. new account with welcome
  await safe(kind, "new-account", async () => {
    const { api } = await account(`${kind}-new`);
    const page = await newPage(kind, await api.storageState(), { welcome: true });
    await page.goto(BASE); await ready(page);
    await page.locator('[data-testid="welcome"]').waitFor({ timeout: 15_000 });
    await page.locator('[data-testid="welcome-goal-build"]').click();
    await page.locator('[data-testid="welcome-next"]').click();
    await page.locator('[data-testid="welcome-finish"]').click();
    await page.waitForTimeout(1500);
    const dlg = page.locator("dialog[open]");
    const welcomeEnd = { hash: await page.evaluate(() => location.hash), dialogs: await dlg.count(), dialogText: (await txt(page, "dialog[open]"))?.slice(0, 120), focused: await page.evaluate(() => document.activeElement?.outerHTML?.slice(0, 120)) };
    await shot(page, kind, "nw-after-welcome");
    // create via dialog to confirm it works
    if (welcomeEnd.dialogs) {
      await page.keyboard.press("Escape"); await page.waitForTimeout(400);
      welcomeEnd.afterEscape = { dialogs: await dlg.count(), hash: await page.evaluate(() => location.hash) };
    }
    rec(kind, "welcome-build", { ...welcomeEnd, errors: errs(page) });
    await go(page, "#/dashboard");
    const today = page.locator("#dashboard-today");
    const lib = { todayVisible: await today.isVisible().catch(() => false), todayText: await txt(page, "#dashboard-today"), streakVisible: await vis(page, ".today-streak"), steps: await vis(page, "#dashboard-steps"), empty: await vis(page, "#view-dashboard .empty-state"), cards: await page.locator("#view-dashboard section.card:visible, #view-dashboard .card:visible").count() };
    await shot(page, kind, "nw-library");
    rec(kind, "empty-library", { ...lib, errors: errs(page) });
    await go(page, "#/train");
    rec(kind, "empty-train", { rehearseRow: await vis(page, '#train-home .train-row[data-row="all_lines"]'), rows: await page.locator("#train-home .train-row:visible").count(), text: (await txt(page, "#train-home"))?.slice(0, 400), errors: errs(page) });
    await shot(page, kind, "nw-train");
    await go(page, "#/games");
    const g = { addBtn: await vis(page, "[data-testid=games-empty-add]"), hint: await page.locator("#games-idle-hint").first().innerHTML().catch(() => null) };
    await shot(page, kind, "nw-games");
    if (g.addBtn) {
      await page.locator("[data-testid=games-empty-add]").click(); await page.waitForTimeout(600);
      g.popover = await vis(page, ".src-popover");
      g.popoverText = (await txt(page, ".src-popover"))?.slice(0, 200);
      await shot(page, kind, "nw-games-add");
      await page.keyboard.press("Escape"); await page.waitForTimeout(300);
      g.afterEsc = { popover: await vis(page, ".src-popover"), addBtn: await vis(page, "[data-testid=games-empty-add]") };
    }
    rec(kind, "empty-games", { ...g, errors: errs(page) });
    await page.context().close();
    // dark mode empty library
    const dark = await newPage(kind, await api.storageState(), { colorScheme: "dark" });
    await dark.goto(BASE + "/#/dashboard"); await ready(dark); await dark.waitForTimeout(1500);
    await shot(dark, kind, "nw-library-dark");
    rec(kind, "empty-library-dark", { theme: await dark.evaluate(() => document.documentElement.dataset.theme || getComputedStyle(document.body).backgroundColor), errors: errs(dark) });
    await dark.context().close();
  });

  // 3. account with repertoires
  await safe(kind, "full", async () => {
    const { api, post } = await account(`${kind}-full`);
    const black = await post("/api/repertoires/import-pgn", { pgn: REP_BLACK, name: "Caro-Kann", color: "black" });
    const white = await post("/api/repertoires/import-pgn", { pgn: REP_WHITE, name: "Italian Game", color: "white" });
    const state = await api.storageState();
    let page = await newPage(kind, state);
    await page.goto(BASE); await ready(page);
    await page.locator(".lib-row").first().waitFor({ timeout: 20_000 });
    rec(kind, "library", { steps: await vis(page, "#dashboard-steps"), stepsText: (await txt(page, "#dashboard-steps"))?.slice(0, 200), today: (await txt(page, "#dashboard-today"))?.slice(0, 200), errors: errs(page) });
    await shot(page, kind, "full-library");

    // Train due queue
    await safe(kind, "train", async () => {
      await go(page, "#/train"); await page.waitForTimeout(1200);
      rec(kind, "train-home", { rows: await page.locator("#train-home .train-row:visible").count(), due: (await txt(page, "#train-home"))?.slice(0, 500), errors: errs(page) });
      await shot(page, kind, "train-home");
      const started = page.waitForResponse((r) => r.url().includes("/api/train/smart/start"), { timeout: 30_000 });
      await page.locator("#start-train").click();
      const cards = (await (await started).json()).cards || [];
      await page.waitForTimeout(2500);
      const hint = page.locator("#train-hint"); const skip = page.locator("#train-skip");
      const box = async (l) => { const b = await l.boundingBox().catch(() => null); return b && { w: Math.round(b.width), h: Math.round(b.height) }; };
      rec(kind, "train-prompt", {
        lineStep: await page.locator("#train-line-step").count(), lineStepVisible: await vis(page, "#train-line-step"),
        hint: { visible: await hint.isVisible(), text: (await hint.innerText().catch(() => "")).trim(), box: await box(hint) },
        skip: { visible: await skip.isVisible(), text: (await skip.innerText().catch(() => "")).trim(), box: await box(skip) },
        actionsOverflow: await page.evaluate(() => { const a = document.querySelector("#view-train .train-actions"); return a ? a.scrollWidth > a.clientWidth + 1 : null; }),
        panel: (await txt(page, "#train-progress-panel"))?.slice(0, 300), errors: errs(page),
      });
      await shot(page, kind, "train-prompt");
      for (const card of cards) for (const t of card.targets || []) { await playMove(page, "#train-board", t.uci); await page.waitForTimeout(1300); }
      await page.locator("#train-summary:not([hidden])").waitFor({ timeout: 30_000 });
      await page.waitForTimeout(1200);
      rec(kind, "train-summary", { text: (await txt(page, "#train-summary"))?.slice(0, 400), errors: errs(page) });
      await shot(page, kind, "train-summary");
    });

    // Build: set prefs through the UI
    await safe(kind, "build-set", async () => {
      await go(page, "#/dashboard");
      await page.locator(`.lib-row[data-repertoire-id="${white.repertoire_id}"]`).click();
      await page.locator("#builder-tree .mtree-move").first().waitFor({ timeout: 20_000 });
      await page.waitForTimeout(1500);
      if (kind === "phone") {
        await page.locator('#build-panes [data-pane="explorer"]').click(); await page.waitForTimeout(800);
        await page.locator('#build-panes [data-pane="explorer"]').click(); await page.waitForTimeout(800);
        await page.locator('#inspector-dbs .explorer-db[data-db="lichess"]').click({ timeout: 4000 }).catch((e) => rec(kind, "db-click", { err: e.message.split("\n")[0] }));
        await page.keyboard.press("Escape"); await page.waitForTimeout(300);
        await page.locator('#build-panes [data-pane="coverage"]').click(); await page.waitForTimeout(1500);
      } else {
        await page.locator("#build-dock-opts").click({ timeout: 4000 }).catch((e) => rec(kind, "opts-click", { err: e.message.split("\n")[0] }));
        await page.waitForTimeout(400);
        await page.locator('#inspector-dbs .explorer-db[data-db="lichess"]').click({ timeout: 4000 }).catch((e) => rec(kind, "db-click", { err: e.message.split("\n")[0] }));
        await page.keyboard.press("Escape"); await page.waitForTimeout(300);
        await page.locator("#build-tool-coverage").click({ timeout: 4000 }).catch((e) => rec(kind, "cov-click", { err: e.message.split("\n")[0] }));
        await page.waitForTimeout(1500);
      }
      rec(kind, "build-set", { ls: await page.evaluate(() => ({ db: localStorage.getItem("pf.explorer.db"), tab: localStorage.getItem("pf.buildDock.tab"), pane: localStorage.getItem("pf.buildPane") })), errors: errs(page) });
      await shot(page, kind, "build-set");
    });
    await page.context().close();

    // Reload at Library: which Build chunks load at boot, and errors
    const state2 = await (async () => { const p = await newPage(kind, state); await p.goto(BASE); await ready(p); await p.evaluate(() => { localStorage.setItem("pf.explorer.db", "lichess"); localStorage.setItem("pf.buildDock.tab", "coverage"); localStorage.setItem("pf.buildPane", "coverage"); }); const s = await p.context().storageState(); await p.context().close(); return s; })();
    page = await newPage(kind, state2);
    await page.goto(BASE + "/#/dashboard"); await ready(page); await page.waitForTimeout(3000);
    rec(kind, "boot-with-prefs", { buildChunks: page.__assets.filter((a) => /build|coverage|explorer|dock/i.test(a)), allChunks: page.__assets.length, errors: errs(page) });
    await page.locator(`.lib-row[data-repertoire-id="${white.repertoire_id}"]`).click();
    await page.locator("#builder-tree .mtree-move").first().waitFor({ state: "attached", timeout: 20_000 });
    await page.waitForTimeout(3000);
    const restored = await page.evaluate(() => ({
      dockLabel: document.getElementById("build-dock-opts-label")?.textContent,
      paneDb: document.getElementById("build-pane-db")?.textContent,
      coverageHidden: document.getElementById("coverage-drawer")?.hidden,
      explorerHidden: document.getElementById("explorer-drawer")?.hidden,
      dbActive: [...document.querySelectorAll("#inspector-dbs .explorer-db.is-active")].map((b) => b.dataset.db),
      viewPane: document.getElementById("view-build")?.dataset.pane,
      paneSel: [...document.querySelectorAll("#build-panes [data-pane][aria-selected=true]")].map((b) => b.dataset.pane),
      coverageText: document.getElementById("coverage-drawer")?.innerText?.slice(0, 200),
      dockFolded: document.getElementById("build-inspector")?.className,
    }));
    rec(kind, "build-restored", { ...restored, errors: errs(page) });
    await shot(page, kind, "build-restored");
    // switch to explorer and verify the remembered db feeds the explorer
    if (kind === "phone") await page.locator('#build-panes [data-pane="explorer"]').click(); else await page.locator("#build-tool-explorer").click();
    await page.waitForTimeout(3000);
    rec(kind, "build-explorer", { label: await txt(page, "#build-dock-opts-label"), scope: await txt(page, "#inspector-scope"), rows: await page.locator("#explorer-rows > *").count(), explorerText: (await txt(page, "#explorer-drawer"))?.slice(0, 200), errors: errs(page) });
    await shot(page, kind, "build-explorer");
    await page.context().close();

    // Broken stored values
    const state3 = await (async () => { const p = await newPage(kind, state); await p.goto(BASE); await ready(p); await p.evaluate(() => { localStorage.setItem("pf.explorer.db", "bogus"); localStorage.setItem("pf.buildDock.tab", "bogus"); localStorage.setItem("pf.buildPane", 'x"]'); }); const s = await p.context().storageState(); await p.context().close(); return s; })();
    page = await newPage(kind, state3);
    let readyOk = true;
    await page.goto(BASE + "/#/dashboard"); await ready(page).catch(() => { readyOk = false; });
    await page.waitForTimeout(2000);
    rec(kind, "boot-bad-prefs", { readyOk, errors: errs(page) });
    await page.context().close();
    await api.dispose();
  });
}

try { for (const kind of (process.env.KINDS || "desktop,laptop,phone").split(",")) await run(kind); }
finally { await writeFile(`${OUT}/log.json`, JSON.stringify(log, null, 2)); await browser.close(); }
