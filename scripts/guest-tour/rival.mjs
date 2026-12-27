// Round-5 tour (review tool only, delete before any PR): play each new version
// of the Library, Games and Scout first screens move by move, desktop and phone.
import { mkdir, writeFile } from "node:fs/promises";
import { chromium, webkit } from "playwright";
import { Chess } from "chess.js";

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
  await ctx.addInitScript((d) => { try { if (d) sessionStorage.setItem("pf.demo", d); else sessionStorage.removeItem("pf.demo"); } catch { /* none */ } }, demo.replace(/-(off|late|mixed)$/, ""));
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


const step = async (ctx, label, cands, { mid = 0, after = 700, ms = 9000 } = {}) => {
  const moved = await ctx.tryMove(cands);
  if (mid) { await ctx.wait(mid); await ctx.shot(`${label}-thinking`); }
  const t = await ctx.answer(ms); await ctx.wait(after);
  ctx.log({ step: label, moved, answerMs: t }); await ctx.shot(label);
};
const scoutPlan = async (ctx) => {
  await ctx.wait(1500); await ctx.shot("card1");
  await ctx.wait(2000); await ctx.shot("card2");
  await ctx.wait(2300); await ctx.shot("card3");
  await ctx.wait(1300); await ctx.shot("same");
  await ctx.wait(1800); await ctx.shot("plan");
  await ctx.wait(3800); await ctx.shot("ready");
  await step(ctx, "1-e4", ["e2e4"]);
  await step(ctx, "2-Nf3", ["g1f3"]);
  await step(ctx, "3-Bc4", ["f1c4"], { mid: 300 });
  await step(ctx, "4-Nc3", ["b1c3"], { mid: 300 });
  await step(ctx, "5-Nxe5", ["f3e5"], { mid: 900, after: 300 });
  await ctx.wait(1200); await ctx.shot("5-Nxe5-later");
  await step(ctx, "6-Bxf7", ["c4f7"], { mid: 600 });
  const mate = await ctx.tryMove(["c3d5"]); ctx.log({ step: "7-Nd5#", moved: mate, answerMs: 1 });
  await ctx.wait(700); await ctx.shot("7-mate");
  await ctx.wait(2200); await ctx.shot("7-mate-later");
};
const scoutOff = async (ctx) => {
  await ctx.wait(2000); await ctx.shot("early");
  await step(ctx, "1-e4-cuts", ["e2e4"], { after: 400 });
  await step(ctx, "2-off-d4", ["d2d4"], { mid: 300, after: 400 });
  await ctx.wait(1200); await ctx.shot("2-off-later");
  await step(ctx, "3-off", ["b1c3", "g1f3", "d4e5"], { after: 900 });
};
const ghost = async (ctx) => {
  await ctx.wait(1200); await ctx.shot("arrive");
  await ctx.wait(1800); await ctx.shot("arrive-later");
  for (const [i, cands] of [["e2e4"], ["g1f3"], ["f1c4"], ["c2c3"]].entries()) await step(ctx, `keep${i + 1}`, cands, { mid: 250, ms: 8000 });
  await step(ctx, "leave", ["h2h3", "a2a3", "b2b4", "h2h4"], { mid: 350, after: 900, ms: 8000 });
  await ctx.wait(1800); await ctx.shot("leave-later");
};
const tome = async (ctx) => {
  const { page } = ctx;
  await ctx.wait(1500); await ctx.shot("arrive");
  for (const [i, cands] of [["e2e4"], ["g1f3"], ["f1c4", "f1b5"], ["d2d3", "b1c3", "c2c3"]].entries()) await step(ctx, `g1-${i + 1}`, cands, { mid: 300, ms: 8000, after: 900 });
  await page.locator('.view.is-active [data-start="again"]').click().catch(() => {}); await ctx.wait(1200); await ctx.shot("again");
  for (const [i, cands] of [["e2e4"], ["g1f3"], ["f1c4", "f1b5", "d2d4"], ["d2d3", "b1c3", "c2c3", "e1g1"]].entries()) await step(ctx, `g2-${i + 1}`, cands, { mid: 300, ms: 8000, after: 900 });
};
const free = (introShots, moves) => async (ctx) => {
  let t = 0;
  for (const at of introShots) { await ctx.wait(at - t); t = at; await ctx.shot(`intro-${Math.round(at / 100) / 10}s`); }
  for (const [i, cands] of moves.entries()) await step(ctx, `m${i + 1}-${cands[0]}`, cands, { mid: 1100, after: 500, ms: 9000 });
  await ctx.wait(1500); await ctx.shot("end");
};
const ATTACK = [["e2e4"], ["g1f3"], ["f1c4"], ["f3g5", "b1c3"], ["d1f3", "d1h5", "e1g1"], ["c4f7", "g5f7", "b1c3"], ["d2d3", "b1c3", "h2h3"], ["e1g1", "a2a3", "h2h3"]];
// A visitor playing for real: reads the position from the page, and either
// aims at Moss's marked square or plays an ordinary developing move.
const QUIET = ["d2d4", "e2e4", "g1f3", "b1c3", "c2c4", "f1e2", "c1f4", "e1g1", "h2h3", "a2a3"];
function choose(fen, target, aim) {
  const chess = new Chess(fen), moves = chess.moves({ verbose: true });
  const after = (m) => { const c = new Chess(fen); c.move(m); return c; };
  const safe = (m) => { const c = after(m); return c.isCheckmate() || c.attackers(m.to, "b").length <= c.attackers(m.to, "w").length || (m.captured && "qr".includes(m.captured)); };
  const mate = moves.find((m) => after(m).isCheckmate());
  if (mate) return mate.lan;
  const grab = moves.filter((m) => m.captured && ["q", "r", "b", "n"].includes(m.captured) && safe(m));
  if (aim && target && chess.get(target)?.type === "k" && grab.length) return grab[0].lan;
  if (aim && target) {
    const base = chess.attackers(target, "w").length, isKing = chess.get(target)?.type === "k";
    const hits = moves.filter((m) => { const c = after(m); return isKing ? c.isCheck() : c.attackers(target, "w").length > base || c.isCheck(); });
    const pick = hits.find(safe) || (isKing ? null : hits[0]);
    if (pick) return pick.lan;
  }
  const captures = moves.filter((m) => m.captured && ["q", "r", "b", "n"].includes(m.captured) && safe(m));
  if (captures.length) return captures[0].lan;
  return QUIET.find((uci) => moves.some((m) => m.lan === uci && safe(m))) || (moves.find(safe) || moves[0])?.lan;
}
const real = (style) => async (ctx) => {
  const { page } = ctx;
  await ctx.wait(900); await ctx.shot("sweep");
  await ctx.wait(1500); await ctx.shot("lock");
  await ctx.wait(1500); await ctx.shot("ready");
  for (let i = 0; i < 26; i++) {
    const { fen, target } = await page.evaluate(() => { const h = document.querySelector(".view.is-active [data-fen]"); return { fen: h?.dataset.fen, target: h?.dataset.target }; });
    if (!fen || await page.locator(".view.is-active .target-end").count()) break;
    const chess = new Chess(fen);
    if (chess.isGameOver()) break;
    if (chess.turn() !== "w") { await ctx.wait(500); continue; }
    const aim = style === "aim" || (style === "late" && i >= 4) || (style === "mixed" && i % 2 === 1);
    const uci = choose(fen, target, aim);
    if (!uci) break;
    await step(ctx, `m${String(i + 1).padStart(2, "0")}-${uci}${aim ? "-aim" : ""}`, [uci], { mid: aim ? 650 : 0, after: 500, ms: 9000 });
    ctx.log({ target });
  }
  await ctx.wait(1500); await ctx.shot("end");
};
const ONLY = (process.env.TOUR_ONLY || "").split(",").filter(Boolean);
const RUNS = [
  ["scout-target", "scout", real("aim"), ["desktop", "phone"]],
  ["scout-target-late", "scout", real("late"), ["desktop"]],
  ["scout-target-mixed", "scout", real("mixed"), ["desktop"]],
];
for (const [name, page0, steps, kinds] of RUNS) for (const kind of kinds) {
  if (ONLY.length && !ONLY.includes(name)) continue;
  await run(kind, name, page0, steps);
}
await writeFile(`${OUT}/log.json`, JSON.stringify(log, null, 1));
await browser.close();
