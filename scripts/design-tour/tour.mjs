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


const film = process.env.TOUR_LOOK !== "dark";
async function filmed(state) {
  const { width, height } = LOOKS[LOOK].viewport;
  const context = await browser.newContext({ ...LOOKS[LOOK], storageState: state, ...(film && { recordVideo: { dir: "/tmp/film", size: { width, height } } }) });
  const page = await context.newPage();
  page.on("pageerror", (e) => log.push(`PAGEERROR ${e.message}`));
  page.on("console", (m) => { if (m.type() === "error") log.push(`console ${m.text().slice(0, 300)}`); });
  return page;
}
const end = async (page, name) => { const video = page.video(); await page.context().close(); if (video) await video.saveAs(`/tmp/film/${name}.webm`); };
const move = async (page, board, from, to) => { for (const sq of [from, to]) await page.locator(`${board} .square[data-square="${sq}"]`).click(T); await page.waitForTimeout(450); };
const openNew = async (page) => { await go(page, "#/"); if (phone) { await click(page, "#library-add"); await page.locator('[role="menuitem"]:has-text("New repertoire") >> visible=true').first().click(T); } else await click(page, "#dashboard-new-rep"); await page.waitForTimeout(900); };
const row = (page, name) => page.locator(`.start-row:has-text("${name}") >> visible=true`).first().click(T);
{ // a visitor, from the home text to the first repertoire
  const page = await filmed();
  await go(page, "");
  await page.waitForTimeout(3000);
  await step(page, "guest-start", async () => { await click(page, ".intro-go"); await page.waitForTimeout(2600); });
  await step(page, "guest-picking", async () => { await row(page, "Italian Game"); await page.waitForTimeout(100); });
  await page.waitForTimeout(2200);
  await step(page, "guest-answers");
  await step(page, "guest-two-knights", async () => { await row(page, "Two Knights"); await page.waitForTimeout(1500); });
  await step(page, "guest-created", async () => { await click(page, '[data-testid="start-go"]'); await page.waitForTimeout(2500); });
  await step(page, "guest-then-train", async () => { await click(page, "#build-train, [data-testid='build-train'], .build-head :text('Train')"); await page.waitForTimeout(1500); });
  await end(page, `guest-${LOOK}`);
}
{ // a visitor on Repertoire
  const page = await filmed();
  await step(page, "guest-build", () => go(page, "#/build"));
  await end(page, "x");
}
{ // a new account
  const state = JSON.parse(execFileSync("node", ["scripts/design-tour/seed.mjs"], { env: { ...process.env, SEED_EMPTY: "1" }, stdio: ["ignore", "pipe", "ignore"] }));
  const page = await filmed(state);
  await step(page, "empty-start", () => go(page, "#/"));
  await step(page, "empty-created", async () => { await click(page, '[data-testid="start-go"]'); await page.waitForTimeout(1500); });
  await end(page, "x");
}
{ // a player with repertoires adds one
  const state = JSON.parse(execFileSync("node", ["scripts/design-tour/seed.mjs"], { env: { ...process.env, SEED_DAYS: "1" }, stdio: ["ignore", "pipe", "ignore"] }));
  const page = await filmed(state);
  await step(page, "add-start", () => openNew(page));
  await step(page, "add-black", async () => { await click(page, '[data-side="black"]'); });
  await step(page, "add-own-e4", () => move(page, "#build-board", "e2", "e4"));
  await step(page, "add-own-sicilian", () => move(page, "#build-board", "c7", "c5"));
  await step(page, "add-najdorf", async () => { await row(page, "Sicilian Najdorf"); await page.waitForTimeout(4800); });
  await step(page, "add-named", async () => { await page.locator('.written-line input >> visible=true').first().fill("Saturday league"); });
  await step(page, "add-created", async () => { await click(page, '[data-testid="start-go"]'); await page.waitForTimeout(2200); });
  await step(page, "leaf-london", async () => { await openNew(page); await click(page, '[data-side="white"]'); await row(page, "London System"); await page.waitForTimeout(1800); });
  await step(page, "off-book", async () => { await openNew(page); await move(page, "#build-board", "e2", "e4"); await move(page, "#build-board", "c7", "c5"); await move(page, "#build-board", "h2", "h4"); });
  await step(page, "import-open", async () => { await openNew(page); await click(page, '[data-side="black"]'); await page.locator('.written-line input >> visible=true').first().fill("Club prep"); await click(page, '[data-start="import"]'); });
  await step(page, "import-done", async () => { await page.locator("dialog[open] textarea").fill("1. e4 c6 2. d4 d5 3. e5 Bf5 4. Nf3 e6 *"); await page.locator('dialog[open] button:has-text("Import")').last().click(T); await page.waitForTimeout(2200); });
  await end(page, `player-${LOOK}`);
}
if (phone) for (const [w, h] of [[390, 660], [320, 568], [430, 932], [768, 1024]]) {
  const context = await browser.newContext({ viewport: { width: w, height: h }, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  await step(page, `size-${w}x${h}`, async () => { await go(page, ""); await page.waitForTimeout(2000); await click(page, ".intro-go"); await page.waitForTimeout(2600); await row(page, "Ruy Lopez"); await page.waitForTimeout(3200); });
  await context.close();
}
writeFileSync(`${OUT}/log.txt`, log.join("\n"));
await browser.close();
