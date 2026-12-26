// Prototype tour (review tool only, delete before any PR): each version of the
// Library, Games and Scout first screens, step by step, desktop and phone.
import { mkdir, writeFile } from "node:fs/promises";
import { chromium, webkit } from "playwright";

const BASE = (process.env.E2E_BASE_URL || "http://127.0.0.1:9876").replace(/\/$/, "");
const BROWSER = process.env.SMOKE_BROWSER || "chromium";
const OUT = `out/guest-tour/${BROWSER}`;
const VIDEO = BROWSER === "chromium";
await mkdir(`${OUT}/video`, { recursive: true });
const log = [];
const browser = await (BROWSER === "webkit" ? webkit : chromium).launch({ headless: true });
const VIEWPORTS = {
  desktop: { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 },
  phone: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: BROWSER !== "webkit" ? true : undefined, hasTouch: true },
};
const fenish = (page, id) => page.evaluate((id) => [...document.querySelectorAll(`#${id} .square`)].map((sq) => sq.dataset.piece ? sq.dataset.square + sq.dataset.piece : "").filter(Boolean).join(" "), id).catch(() => "");
const line = (page) => page.evaluate(() => [...document.querySelectorAll(".view.is-active .first-line, .view.is-active .start-shelf, .view.is-active .start-list")].map((el) => el.innerText.replace(/\s+/g, " ").trim()).join(" | ")).catch(() => "");

async function run(kind, demo, page0, steps) {
  const ctx = await browser.newContext({ ...VIEWPORTS[kind], serviceWorkers: "block", ...(VIDEO ? { recordVideo: { dir: `${OUT}/video/${kind}-${demo || page0}`, size: VIEWPORTS[kind].viewport } } : {}) });
  await ctx.addInitScript((d) => { try { if (d) sessionStorage.setItem("pf.demo", d); else sessionStorage.removeItem("pf.demo"); } catch { /* none */ } }, demo);
  const page = await ctx.newPage();
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error" && !/401/.test(m.text())) errors.push(`console: ${m.text().slice(0, 200)}`); });
  const name = demo || `${page0}-current`;
  let n = 0;
  const shot = async (label) => {
    const file = `${OUT}/${kind}-${name}-${String(++n).padStart(2, "0")}-${label}.jpg`;
    await page.screenshot({ path: file, type: "jpeg", quality: 60, scale: "css" }).catch((e) => log.push({ kind, name, label, shotError: e.message }));
    log.push({ kind, name, label, line: await line(page) });
  };
  const boardId = { library: "start-board", games: "first-board-games", scout: "first-board-scout", teams: "first-board-teams" }[page0];
  const tryMove = async (cands) => {
    for (const uci of cands) {
      const from = uci.slice(0, 2), to = uci.slice(2, 4);
      if (!(await page.locator(`#${boardId} .square[data-square="${from}"][data-piece]:not([data-piece=""])`).count())) continue;
      const before = await fenish(page, boardId);
      await page.locator(`#${boardId} .square[data-square="${from}"]`).click({ timeout: 3000 }).catch(() => {});
      await page.locator(`#${boardId} .square[data-square="${to}"]`).click({ timeout: 3000 }).catch(() => {});
      await page.waitForTimeout(150);
      if ((await fenish(page, boardId)) !== before) return uci;
    }
    return null;
  };
  const answer = async (ms = 12000) => {
    const t0 = Date.now(), before = await fenish(page, boardId);
    while (Date.now() - t0 < ms) { await page.waitForTimeout(100); if ((await fenish(page, boardId)) !== before) return Date.now() - t0; }
    return null;
  };
  const wait = (ms) => page.waitForTimeout(ms);
  try {
    await page.goto(`${BASE}/${page0 === "library" ? "" : `#/${page0}`}`, { waitUntil: "domcontentloaded" });
    await page.waitForSelector("#boot-hold", { state: "detached", timeout: 15000 }).catch(() => {});
    await steps({ page, shot, tryMove, answer, wait, log: (x) => log.push({ kind, name, ...x }) });
  } catch (e) { log.push({ kind, name, error: e.message }); }
  log.push({ kind, name, errors });
  await ctx.close();
}

const library = async ({ shot, tryMove, answer, wait, page, log: note }) => {
  await wait(1600); await shot("arrive");
  for (const [i, cands] of [["e2e4", "d2d4"], ["g1f3", "b1c3"], ["f1c4", "f1b5", "d2d4"]].entries()) {
    const moved = await tryMove(cands); const ms = await answer(6000); await wait(500);
    note({ step: `move${i + 1}`, moved, answerMs: ms }); await shot(`move${i + 1}`);
  }
  await page.locator('.view.is-active [data-start="back"]').click().catch(() => {}); await wait(900); await shot("back1");
  await page.locator('.view.is-active [data-start="back"]').click().catch(() => {}); await wait(900); await shot("back2");
  const again = await tryMove(["g1f3", "b1c3"]); await answer(6000); await wait(600); note({ again }); await shot("again");
  const other = await tryMove(["d2d4", "f1b5", "b1c3", "c2c3"]); await answer(6000); await wait(600); note({ other }); await shot("other");
};
const games = async ({ shot, tryMove, answer, wait, page, log: note }) => {
  await wait(1200); await shot("arrive");
  if (await page.locator(".own-reel").count()) {
    for (const [i, cands] of [["e2e4"], ["g1f3"], ["f1c4", "f1b5", "d2d4"], ["h2h4", "a2a4", "a2a3"], ["d2d3", "b1c3", "c2c3"]].entries()) {
      const m = await tryMove(cands); const t = await answer(8000); await wait(i === 3 ? 300 : 700); note({ step: `own${i + 1}`, m, answerMs: t }); await shot(`own${i + 1}`);
    }
    const ply = page.locator(".own-reel .own-ply").nth(3);
    if (await ply.count()) { await ply.hover().catch(() => {}); await wait(500); await shot("reel-hover"); await page.mouse.move(5, 5); }
    return;
  }
  await wait(3500); await shot("playing");
  // Take over: touch a white piece, then play something of our own.
  await page.locator('#first-board-games .square[data-square="b1"]').dispatchEvent("pointerdown").catch(() => {});
  await wait(400); await shot("held");
  const moved = await tryMove(["h2h3", "a2a3", "h2h4", "a2a4", "g2g3"]); const ms = await answer(8000); await wait(700);
  note({ step: "own1", moved, answerMs: ms }); await shot("own1");
  for (const [i, cands] of [["d2d3", "c2c3", "b2b3"], ["c1e3", "c1d2", "g2g3", "b1c3"], ["e1g1", "f2f3", "a2a3"]].entries()) {
    const m = await tryMove(cands); const t = await answer(8000); await wait(600); note({ step: `own${i + 2}`, m, answerMs: t }); await shot(`own${i + 2}`);
  }
  const reel = page.locator(".own-reel .own-ply").nth(2);
  if (await reel.count()) { await reel.hover().catch(() => {}); await wait(500); await shot("reel-hover"); await page.mouse.move(5, 5); }
};
const scout = async ({ shot, tryMove, answer, wait, page, log: note }) => {
  await wait(1300); await shot("fan");
  await wait(1100); await shot("weighing");
  await wait(2600); await shot("chosen");
  await wait(3000); await shot("settled");
  const moved = await tryMove(["g1f3", "d2d4", "b1c3"]); note({ moved }); await wait(900); await shot("fan2");
  await wait(1500); await shot("weighing2");
  await wait(3500); await shot("chosen2");
  const tag = page.locator('.cast-tag[data-who="Mia"]');
  if (await tag.count()) {
    await tag.click(); await wait(1400); await shot("mia-fan"); await wait(3500); await shot("mia-chosen");
    await page.locator('.cast-tag[data-who="Leo"]').click(); await wait(1400); await shot("leo-fan"); await wait(3500); await shot("leo-chosen");
  }
};

const ONLY = (process.env.TOUR_ONLY || "").split(",").filter(Boolean);
for (const kind of ["desktop", "phone"]) {
  for (const [demo, page0, steps] of [
    ["", "library", library], ["library-shelf", "library", library], ["library-memory", "library", library], ["library-book", "library", library],
    ["games-takeover", "games", games], ["games-own", "games", games],
    ["", "scout", scout], ["scout-persona", "scout", scout], ["scout-cast", "scout", scout],
  ]) {
    if (ONLY.length && !ONLY.includes(demo || `${page0}-current`)) continue;
    await run(kind, demo, page0, steps);
  }
}
await writeFile(`${OUT}/log.json`, JSON.stringify(log, null, 1));
await browser.close();
