// Guest tour (review tool only, delete before any PR): a signed-out visitor on
// every page, desktop and phone, with frames of each first-board demo over time.
import { mkdir, writeFile } from "node:fs/promises";
import { chromium, webkit } from "playwright";

const BASE = (process.env.E2E_BASE_URL || "http://127.0.0.1:9876").replace(/\/$/, "");
const BROWSER = process.env.SMOKE_BROWSER || "chromium";
const OUT = `out/guest-tour/${BROWSER}`;
await mkdir(OUT, { recursive: true });
const log = [];
const engine = BROWSER === "webkit" ? webkit : chromium;
const browser = await engine.launch({ headless: true });
const VIEWPORTS = {
  desktop: { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 },
  phone: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: BROWSER !== "webkit" ? true : undefined, hasTouch: true },
};

async function shot(page, kind, name) {
  await page.screenshot({ path: `${OUT}/${kind}-${name}.jpg`, type: "jpeg", quality: 55, scale: "css" }).catch((e) => log.push({ kind, name, shotError: e.message }));
}
const text = (page) => page.evaluate(() => (document.querySelector(".view.is-active")?.innerText || "").replace(/\s+\n/g, "\n").slice(0, 1500)).catch(() => "");
const title = (page) => page.evaluate(() => [...document.querySelectorAll(".view.is-active .first-line, .view.is-active .start-title, .view.is-active .first-ask h2")].map((el) => el.innerText.trim()).join(" | ")).catch(() => "");
const fenish = (page, id) => page.evaluate((id) => [...document.querySelectorAll(`#${id} .square`)].map((sq) => sq.dataset.piece ? sq.dataset.square + sq.dataset.piece : "").filter(Boolean).join(" "), id).catch(() => "");

async function go(page, hash) {
  await page.goto(`${BASE}/${hash}`, { waitUntil: "domcontentloaded" });
  await page.waitForSelector("#boot-hold", { state: "detached", timeout: 15000 }).catch(() => {});
  await page.waitForTimeout(300);
}

// Tries candidate moves in order; returns the first one the board took.
async function tryMove(page, boardId, candidates) {
  for (const uci of candidates) {
    const from = uci.slice(0, 2), to = uci.slice(2, 4);
    const has = await page.locator(`#${boardId} .square[data-square="${from}"][data-piece]:not([data-piece=""])`).count();
    if (!has) continue;
    const before = await fenish(page, boardId);
    await page.locator(`#${boardId} .square[data-square="${from}"]`).click({ timeout: 3000 }).catch(() => {});
    await page.locator(`#${boardId} .square[data-square="${to}"]`).click({ timeout: 3000 }).catch(() => {});
    await page.waitForTimeout(120);
    const after = await fenish(page, boardId);
    if (after !== before) return uci;
    await page.keyboard.press("Escape").catch(() => {});
  }
  return null;
}
// Waits until the board changes after the visitor's move (the answer), up to ms.
async function waitAnswer(page, boardId, ms = 12000) {
  const t0 = Date.now(), before = await fenish(page, boardId);
  while (Date.now() - t0 < ms) {
    await page.waitForTimeout(100);
    if ((await fenish(page, boardId)) !== before) return Date.now() - t0;
  }
  return null;
}

for (const kind of ["desktop", "phone"]) {
  const ctx = await browser.newContext({ ...VIEWPORTS[kind], serviceWorkers: "block" });
  const page = await ctx.newPage();
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(`console: ${m.text().slice(0, 200)}`); });
  const entry = (name, extra = {}) => log.push({ kind, name, ...extra });

  // ---- Library (root) -------------------------------------------------------
  try {
    await go(page, "");
    await page.waitForSelector('[data-testid="library-start"]', { timeout: 15000 }).catch(() => {});
    await page.waitForTimeout(800);
    await shot(page, kind, "10-library-arrive");
    entry("library", { title: await title(page), text: await text(page) });
    await page.waitForTimeout(2500);
    await shot(page, kind, "11-library-3s");
    const rows = page.locator(".view.is-active .start-row");
    entry("library-rows", { n: await rows.count(), rows: await rows.allInnerTexts() });
    if (await rows.count() > 1) { await rows.nth(1).click(); await page.waitForTimeout(900); await shot(page, kind, "12-library-row2-1s"); await page.waitForTimeout(2500); await shot(page, kind, "13-library-row2-3s"); }
    const moved = await tryMove(page, "start-board", ["e2e4", "e7e5", "d2d4"]);
    await page.waitForTimeout(1200);
    await shot(page, kind, "14-library-after-move");
    entry("library-move", { moved, rows: await page.locator(".view.is-active .start-row").allInnerTexts() });
    const moved2 = await tryMove(page, "start-board", ["e7e5", "c7c5", "g1f3", "d7d5"]);
    await page.waitForTimeout(1200);
    await shot(page, kind, "15-library-after-move2");
    entry("library-move2", { moved2, rows: await page.locator(".view.is-active .start-row").allInnerTexts() });
  } catch (e) { entry("library-error", { e: e.message }); }

  // ---- Plain pages ----------------------------------------------------------
  for (const [hash, name] of [["#/build", "20-repertoire"], ["#/train", "30-train"], ["#/analyze", "40-analyze"], ["#/settings", "90-settings"]]) {
    try {
      await go(page, hash);
      await page.waitForTimeout(2200);
      await shot(page, kind, name);
      entry(name, { title: await title(page), text: await text(page) });
    } catch (e) { entry(`${name}-error`, { e: e.message }); }
  }

  // ---- Games ----------------------------------------------------------------
  try {
    await go(page, "#/games");
    await page.locator(".reel").waitFor({ timeout: 15000 }).catch(() => {});
    entry("games", { title: await title(page), text: await text(page) });
    for (const t of [1, 4, 8, 14, 22, 30]) {
      await page.waitForTimeout(t === 1 ? 600 : (t - [1, 4, 8, 14, 22, 30][[1, 4, 8, 14, 22, 30].indexOf(t) - 1]) * 1000);
      await shot(page, kind, `50-games-${String(t).padStart(2, "0")}s`);
      entry(`games-${t}s`, { title: await title(page) });
    }
    // Drag back along the board.
    const box = await page.locator("#first-board-games").boundingBox();
    if (box) {
      await page.mouse.move(box.x + box.width * 0.8, box.y + box.height / 2);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width * 0.3, box.y + box.height / 2, { steps: 10 });
      await shot(page, kind, "56-games-dragging");
      await page.mouse.up();
    }
    // A visitor tries to move a piece.
    const tried = await tryMove(page, "first-board-games", ["e2e4", "d2d4"]);
    entry("games-move-attempt", { tried });
    await page.waitForTimeout(300);
    await shot(page, kind, "57-games-tried-move");
  } catch (e) { entry("games-error", { e: e.message }); }

  // ---- Scout ----------------------------------------------------------------
  try {
    await go(page, "#/scout");
    await page.waitForTimeout(1200);
    await shot(page, kind, "60-scout-1s");
    entry("scout", { title: await title(page), text: await text(page) });
    await page.waitForTimeout(1800);
    await shot(page, kind, "61-scout-3s");
    const futures = page.locator(".futures .future");
    entry("scout-futures", { n: await futures.count(), labels: await futures.evaluateAll((els) => els.map((el) => el.getAttribute("aria-label") + "@" + el.style.opacity)) });
    if (kind === "desktop" && await futures.count()) { await futures.first().hover(); await page.waitForTimeout(500); await shot(page, kind, "62-scout-hover"); await page.mouse.move(5, 5); }
    await page.waitForTimeout(4500);
    await shot(page, kind, "63-scout-8s");
    entry("scout-8s", { n: await futures.count(), title: await title(page) });
    if (await futures.count()) { await futures.nth(Math.min(1, (await futures.count()) - 1)).click(); await page.waitForTimeout(1200); }
    await shot(page, kind, "64-scout-chosen");
    const m = await tryMove(page, "first-board-scout", ["g1f3", "d2d4", "b1c3", "f1c4"]);
    await page.waitForTimeout(2500);
    await shot(page, kind, "65-scout-after-move");
    entry("scout-move", { m, n: await futures.count(), labels: await futures.evaluateAll((els) => els.map((el) => el.getAttribute("aria-label"))), title: await title(page) });
    await page.waitForTimeout(4500);
    await shot(page, kind, "66-scout-after-move-settled");
  } catch (e) { entry("scout-error", { e: e.message }); }

  // ---- Teams ----------------------------------------------------------------
  try {
    await go(page, "#/teams");
    await page.waitForTimeout(700);
    await shot(page, kind, "70-teams-arrive");
    entry("teams", { title: await title(page), text: await text(page) });
    await page.waitForTimeout(2500);
    await shot(page, kind, "71-teams-3s");
    await page.waitForTimeout(2500);
    await shot(page, kind, "72-teams-hint");
    const plan = [["e2e4", "d2d4"], ["f1c4", "g1f3", "b1c3"], ["d1h5", "d1f3", "g1f3", "b1c3"], ["h5f7", "f3f7", "c4f7", "b1c3", "d2d3", "e1g1"], ["b1c3", "d2d3", "e1g1", "c1e3"], ["e1g1", "c1e3", "a2a3", "h2h3"]];
    for (let i = 0; i < plan.length; i++) {
      const moved = await tryMove(page, "first-board-teams", plan[i]);
      if (!moved) { entry(`teams-move-${i}`, { moved: null }); break; }
      const answerMs = await waitAnswer(page, "first-board-teams");
      await page.waitForTimeout(400);
      if (i < 3) await shot(page, kind, `7${3 + i}-teams-move${i + 1}-answered`);
      await page.waitForTimeout(2600);
      await shot(page, kind, `7${3 + i}b-teams-move${i + 1}-marks`);
      entry(`teams-move-${i}`, { moved, answerMs, title: await title(page), board: await fenish(page, "first-board-teams") });
    }
  } catch (e) { entry("teams-error", { e: e.message }); }

  entry("errors", { errors: errors.slice(0, 30) });
  await ctx.close();
}
await writeFile(`${OUT}/log.json`, JSON.stringify(log, null, 1));
await browser.close();
