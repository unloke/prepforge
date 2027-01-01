// Review tool only (delete before the PR): walk the built app the way a visitor
// and a returning player do, and keep a picture and the visible words of every stop.
import { chromium } from "playwright";
import { mkdirSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";

const BASE = process.env.E2E_BASE_URL, OUT = process.env.TOUR_OUT, LOOK = process.env.TOUR_LOOK || "desktop";
mkdirSync(OUT, { recursive: true });
const LOOKS = {
  desktop: { viewport: { width: 1280, height: 800 } },
  dark: { viewport: { width: 1280, height: 800 }, colorScheme: "dark" },
  phone: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 },
};
const phone = LOOK === "phone";
const log = [];
const browser = await chromium.launch();
let n = 0;
async function shot(page, name) {
  await page.waitForTimeout(700);
  await page.screenshot({ path: `${OUT}/${String(++n).padStart(2, "0")}-${name}.jpg`, type: "jpeg", quality: 62, scale: "css" });
}
async function step(page, name, fn) {
  const t = Date.now();
  try { await fn?.(); await shot(page, name); log.push(`ok   ${name} ${Date.now() - t}ms`); }
  catch (e) { log.push(`FAIL ${name}: ${String(e.message).split("\n")[0]}`); await shot(page, `${name}-FAIL`).catch(() => {}); }
}
const T = { timeout: 6000 };
async function open(state) {
  const context = await browser.newContext({ ...LOOKS[LOOK], storageState: state });
  const page = await context.newPage();
  await page.addInitScript(() => {
    const seen = new Set();
    const look = () => {
      requestAnimationFrame(look);
      const root = document.documentElement;
      if (!root || innerWidth <= root.clientWidth + 1) return;
      const wide = [...document.querySelectorAll("body *")].filter((el) => {
        const r = el.getBoundingClientRect();
        if (!r.width || r.right <= root.clientWidth + 1) return false;
        for (let up = el.parentElement; up && up !== document.body; up = up.parentElement) if (getComputedStyle(up).overflowX !== "visible") return false;
        return true;
      }).slice(0, 8).map((el) => `${el.tagName}#${el.id}.${el.getAttribute("class") || ""}@${Math.round(el.getBoundingClientRect().right)}`);
      const line = `WIDE ${location.hash} ${innerWidth}x${innerHeight} vb=${root.style.getPropertyValue("--viewport-bottom")} ${wide.join(" | ")}`;
      if (seen.has(line)) return;
      seen.add(line);
      console.error(line);
    };
    look();
  });
  page.on("pageerror", (e) => log.push(`PAGEERROR ${e.message}`));
  page.on("console", (m) => { if (m.type() === "error") log.push(`console ${m.text().slice(0, 900)}`); });
  return page;
}
const go = async (page, hash) => {
  await page.goto(`${BASE}/${hash}`, { waitUntil: "domcontentloaded" });
  await page.locator('html[data-app-ready="true"]').waitFor({ timeout: 20000 }).catch(() => {});
  await page.waitForTimeout(900);
};
const reload = async (page, hash) => { await page.goto("about:blank"); await go(page, hash); };
const click = (page, sel) => page.locator(`${sel} >> visible=true`).first().click(T);
const GAME = `[Event "Club night"]\n[White "Mika"]\n[Black "Ravi"]\n[Result "0-1"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bc4 Nd4 4. Nxe5 Qg5 5. Nxf7 Qxg2 6. Rf1 Qxe4+ 7. Be2 Nf3# 0-1`;

async function analyze(page, prefix) {
  await step(page, `${prefix}-analyze-empty`, () => reload(page, "#/analyze"));
  await step(page, `${prefix}-analyze-review`, async () => {
    if (phone) { await click(page, '[data-sheet-open="analyze-open"]').catch(() => {}); await click(page, '[data-reveal="#pgn-drawer"]').catch(() => {}); }
    await page.locator("#pgn-input").evaluate((el, pgn) => { el.value = pgn; el.dispatchEvent(new Event("paste")); }, GAME);
    await page.locator("#analysis-results:not([hidden])").waitFor({ timeout: 20000 });
  });
  await page.waitForTimeout(20000);
  await step(page, `${prefix}-analyze-done`);
  if (!phone) await step(page, `${prefix}-analyze-open-another`, () => click(page, '[data-sheet-open="analyze-open"]'));
}

async function playRound(page, prefix, start) {
  const wants = new Map();
  const key = (fen) => { const m = {}; fen.split(" ")[0].split("/").forEach((row, r) => { let f = 0; for (const c of row) { if (/\d/.test(c)) f += +c; else m["abcdefgh"[f++] + (8 - r)] = c; } }); return JSON.stringify(Object.entries(m).sort()); };
  const res = page.waitForResponse((r) => r.url().includes("/api/train/smart/start") && r.ok(), { timeout: 15000 });
  await start();
  const body = await (await res).json();
  for (const t of (body.cards || []).flatMap((c) => c.targets)) wants.set(key(t.fen_before), t.uci);
  log.push(`round cards ${body.cards?.length} moves ${wants.size}`);
  const seen = new Set();
  let moves = 0;
  const until = Date.now() + 150000;
  while (Date.now() < until && !(await page.locator("#train-summary:not([hidden])").count())) {
    const at = await page.evaluate(() => ({ state: document.getElementById("train-banner")?.dataset.state, board: [...document.querySelectorAll("#train-board .square")].filter((s) => s.dataset.piece).map((s) => [s.dataset.square, s.dataset.piece]) }));
    const norm = at.board.map(([s, p]) => [s, p.length === 2 ? (p[0] === "w" ? p[1].toUpperCase() : p[1].toLowerCase()) : p]).sort();
    const uci = wants.get(JSON.stringify(norm));
    if (uci && /teach|move/.test(at.state || "")) {
      if (!seen.has(at.state)) { seen.add(at.state); await shot(page, `${prefix}-round-${at.state}`); }
      for (const s of [uci.slice(0, 2), uci.slice(2, 4)]) await page.evaluate((q) => document.querySelector(`#train-board .square[data-square="${q}"]`)?.click(), s);
      moves++;
      if (moves === 2) { await page.waitForTimeout(120); await shot(page, `${prefix}-round-after-move`); }
    }
    await page.waitForTimeout(160);
  }
  log.push(`played ${moves}`);
}

// ---- A visitor ----
{
  const page = await open();
  await step(page, "guest-library", () => go(page, ""));
  for (const v of ["train", "build", "games", "scout", "teams", "settings"]) await step(page, `guest-${v}`, () => reload(page, `#/${v}`));
  await step(page, "guest-signin", async () => { await reload(page, "#/settings/account"); await click(page, '[data-acct="register"], [data-acct="signin"]'); });
  if (LOOK !== "dark") await analyze(page, "guest");
  await page.context().close();
}
// ---- A new account with nothing in it ----
if (LOOK === "desktop") {
  const state = JSON.parse(execFileSync("node", ["scripts/design-tour/seed.mjs"], { env: { ...process.env, SEED_EMPTY: "1" }, stdio: ["ignore", "pipe", "ignore"] }));
  const page = await open(state);
  for (const v of ["", "train", "build", "teams"]) await step(page, `new-${v || "library"}`, () => reload(page, v && `#/${v}`));
  await page.context().close();
}
// ---- A returning player ----
{
  const state = JSON.parse(execFileSync("node", ["scripts/design-tour/seed.mjs"], { env: process.env, stdio: ["ignore", "pipe", "ignore"] }));
  const page = await open(state);
  await step(page, "player-library", () => go(page, ""));
  await step(page, "player-train", () => reload(page, "#/train"));
  await step(page, "player-round-hint", async () => {
    await click(page, "#start-train"); await page.waitForTimeout(3500); await click(page, "#train-hint"); await page.waitForTimeout(300);
  });
  await step(page, "player-round-miss", async () => {
    const own = await page.evaluate(() => [...document.querySelectorAll("#train-board .square")].filter((s) => s.dataset.piece === "P" && /2$/.test(s.dataset.square)).map((s) => s.dataset.square));
    for (const s of [own[0], own[0].replace("2", "3")]) await page.evaluate((q) => document.querySelector(`#train-board .square[data-square="${q}"]`)?.click(), s);
    await page.waitForTimeout(700);
  });
  await reload(page, "#/train");
  await step(page, "player-round-done", () => playRound(page, "player", () => click(page, "#start-train")));
  await step(page, "player-library-after", () => go(page, "#/"));
  await step(page, "player-train-after", () => reload(page, "#/train"));
  await step(page, "player-build", () => reload(page, `#/build?rep=${state.reps[0]}`));
  await step(page, "player-build-move", async () => { await page.locator("#builder-tree .mtree-move").nth(4).click(T); });
  await step(page, "player-coverage", async () => { await click(page, '#build-tool-coverage, [data-pane="coverage"]'); });
  await step(page, "player-build-menu", async () => { await click(page, "#build-menu"); });
  await step(page, "player-share", async () => { await page.keyboard.press("Escape"); await click(page, "#build-menu"); await page.locator('[role="menuitem"]:has-text("Collaborate") >> visible=true').first().click(T); await page.waitForTimeout(300); await page.locator('[role="menuitem"]:has-text("Share") >> visible=true').first().click(T); });
  await step(page, "player-new-rep", async () => {
    await reload(page, "#/");
    if (!phone) return click(page, "#dashboard-new-rep");
    await click(page, "#library-add"); await page.locator('[role="menuitem"]:has-text("New repertoire") >> visible=true').first().click(T);
  });
  if (phone) for (const k of [1, 2, 3, 4]) await step(page, `player-new-rep-${k}`, async () => {
    await reload(page, "#/");
    await click(page, "#library-add"); await page.locator('[role="menuitem"]:has-text("New repertoire") >> visible=true').first().click(T);
  });
  await step(page, "player-library-menu", async () => { await reload(page, "#/"); await click(page, ".lib-row .row-menu-btn"); });
  await step(page, "player-rehearse", async () => { await reload(page, "#/train"); await click(page, "#start-rehearse"); });
  await step(page, "player-practice", async () => { await reload(page, "#/train"); await click(page, '[data-pane="play"]'); });
  await step(page, "phone-game", async () => { await page.getByText("Repertoire", { exact: true }).locator("visible=true").last().click(T); await click(page, "#start-play"); await page.waitForTimeout(1500); });
  await step(page, "phone-rehearse", async () => { await reload(page, "#/train"); await click(page, "#start-rehearse"); await page.getByText("Caro-Kann").locator("visible=true").last().click(T); await page.waitForTimeout(1500); });
  await step(page, "phone-game-done", async () => { await reload(page, "#/train"); await click(page, '[data-pane="play"]'); await page.getByText("Repertoire", { exact: true }).locator("visible=true").last().click(T); await click(page, "#start-play"); await page.waitForTimeout(2500); await click(page, "#play-resign"); await page.waitForTimeout(500); await page.locator('[role="dialog"] button:has-text("Resign"), dialog[open] button:has-text("Resign")').last().click({ timeout: 2000 }).catch(() => {}); await page.waitForTimeout(800); });
  await reload(page, "#/train");
  await step(page, "player-history", async () => { await click(page, '[aria-label*="istory"]'); });
  await step(page, "player-games", () => reload(page, "#/games"));
  await step(page, "player-scout", () => reload(page, "#/scout"));
  await step(page, "player-teams", () => reload(page, "#/teams"));
  await step(page, "player-team-invite", async () => { if (phone) await click(page, ".team-row"); await click(page, "#team-detail-invite, [aria-label='Add member'], :text('Add member')"); });
  for (const a of ["account", "appearance", "board", "engine"]) await step(page, `player-settings-${a}`, () => reload(page, `#/settings/${a}`));
  if (!phone) await step(page, "player-palette", async () => { await go(page, "#/"); await page.keyboard.press("Control+k"); });
  else await step(page, "player-more", () => click(page, "#more-nav-btn"));
  await page.context().close();
}
writeFileSync(`${OUT}/log.txt`, log.join("\n"));
await browser.close();
