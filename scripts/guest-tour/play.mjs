// Review tool only (delete before any PR): plays Repertoire's guest screen as a visitor.
import { mkdir, writeFile } from "node:fs/promises";
import { chromium, webkit } from "playwright";
import { Chess } from "chess.js";

const BROWSER = process.env.SMOKE_BROWSER || "chromium", OUT = `out/guest-tour/${BROWSER}`, BASE = "http://127.0.0.1:9876", VIDEO = BROWSER === "chromium", log = [];
await mkdir(OUT, { recursive: true });
const browser = await (BROWSER === "webkit" ? webkit : chromium).launch({ headless: true });
const VIEW = {
  desktop: { viewport: { width: 1440, height: 900 } }, laptop: { viewport: { width: 1280, height: 680 } }, wide: { viewport: { width: 1920, height: 1080 } },
  phone: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true, ...(VIDEO ? { isMobile: true } : {}) },
  small: { viewport: { width: 375, height: 667 }, deviceScaleFactor: 2, hasTouch: true, ...(VIDEO ? { isMobile: true } : {}) },
  tablet: { viewport: { width: 820, height: 1180 }, hasTouch: true }, landscape: { viewport: { width: 844, height: 390 }, hasTouch: true },
};
async function visit(kind, look, name, script, { video = true, context = {}, seed = 77 } = {}) {
  const tag = `${kind}-${look}-${name}`, ctx = await browser.newContext({ ...VIEW[kind], serviceWorkers: "block", ...context, ...(VIDEO && video ? { recordVideo: { dir: `${OUT}/video/${tag}`, size: VIEW[kind].viewport } } : {}) });
  // The same visit every time: which trial, and what the other side feels like.
  await ctx.addInitScript(([look, seed]) => { try { localStorage.setItem("rep-look", look); } catch { /* none */ } let n = seed; Math.random = () => (n = (n * 16807) % 2147483647) / 2147483647; }, [look, seed]);
  const page = await ctx.newPage(), errors = [], t0 = Date.now(), touch = VIEW[kind].hasTouch;
  page.setDefaultTimeout(12000);
  page.on("pageerror", (e) => errors.push(e.stack?.slice(0, 300) || e.message));
  page.on("console", (m) => { if (m.type() === "error" && !/401|Failed to load/.test(m.text())) errors.push(m.text().slice(0, 200)); });
  const id = "#build-board", say = (x) => log.push({ v: tag, t: Date.now() - t0, ...x }), wait = (ms) => page.waitForTimeout(ms);
  let n = 0;
  const shot = (label) => page.screenshot({ path: `${OUT}/${tag}-${String(n++).padStart(2, "0")}-${label}.jpg`, type: "jpeg", quality: 70, scale: "css" });
  const men = () => page.evaluate((id) => Object.fromEntries([...document.querySelectorAll(`${id} .square`)].map((s) => [s.dataset.square, s.dataset.piece || ""])), id);
  const read = async () => {
    const got = await men(); let fen = "";
    for (let r = 8; r > 0; r--) { let e = 0; for (const f of "abcdefgh") { const p = got[f + r]; if (!p) e++; else { fen += (e || "") + p; e = 0; } } fen += (e || "") + (r > 1 ? "/" : ""); }
    const black = `${got.e8 === "k" && got.h8 === "r" ? "k" : ""}${got.e8 === "k" && got.a8 === "r" ? "q" : ""}`;
    for (const right of [`${got.e1 === "K" && got.h1 === "R" ? "K" : ""}${got.e1 === "K" && got.a1 === "R" ? "Q" : ""}${black}` || "-", "-"]) try { return { fen, chess: new Chess(`${fen} ${look === "stump" ? "b" : "w"} ${right} - 0 1`) }; } catch { /* next */ }
    return { fen };
  };
  const at = async (sq) => { const b = await page.locator(`${id} .square[data-square="${sq}"]`).boundingBox(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; };
  const move = async (uci, { hold = 250 } = {}) => {
    const a = await at(uci.slice(0, 2)), b = await at(uci.slice(2, 4));
    if (touch) { await page.touchscreen.tap(a.x, a.y); await wait(hold); await page.touchscreen.tap(b.x, b.y); return; }
    await page.mouse.move(a.x, a.y, { steps: 6 }); await page.mouse.down(); await wait(hold / 2); await page.mouse.move(b.x, b.y, { steps: 14 }); await wait(hold / 2); await page.mouse.up();
  };
  const pick = (chess, r = 0.5) => { const legal = chess.moves({ verbose: true }).filter((m) => { const c = new Chess(chess.fen()); c.move(m.lan); return m.captured || !c.isAttacked(m.to, m.color === "w" ? "b" : "w"); }); return (legal.length ? legal : chess.moves({ verbose: true }))[Math.floor(r * (legal.length || 1))].lan; };
  // The visitor's turn, with nothing on its way: how long it took, and what waits.
  const turn = async (waits = look === "mine") => { const s = Date.now(); while (Date.now() - s < 9000) { const got = await page.evaluate(() => ({ mine: !!document.querySelector(".rep-clock.is-me.is-on"), air: !!document.querySelector(".rep-flyer"), up: document.querySelector(".rep-mark.is-on") && (() => { const b = document.querySelector(".rep-mark").getBoundingClientRect(); return document.elementsFromPoint(b.left + b.width / 2, b.top + b.height / 2).find((e) => e.dataset?.square)?.dataset.square; })() })); if ((got.mine || got.up) && !got.air && (got.up || !waits)) return { ms: Date.now() - s, up: got.up }; await wait(30); if (waits && Date.now() - s > 5000 && got.mine) return { ms: null, up: null }; } return { ms: null, up: null }; };
  const press = async (sq) => { const b = await at(sq); if (touch) return page.touchscreen.tap(b.x, b.y); await page.mouse.move(b.x, b.y, { steps: 8 }); await page.mouse.down(); await wait(70); await page.mouse.up(); };
  const clocks = () => page.evaluate(() => [...document.querySelectorAll(".rep-clock")].map((c) => c.textContent).join(" / "));
  try {
    await page.goto(`${BASE}/#/build`, { waitUntil: "domcontentloaded" });
    await page.waitForSelector(".rep-men .rep-man");
    await Promise.race([script({ page, shot, wait, read, at, move, pick, turn, press, clocks, say, touch, look }), new Promise((_, no) => { setTimeout(() => no(new Error("took too long")), 100000); })]);
  } catch (e) { say({ error: e.message.slice(0, 400) }); await shot("error").catch(() => {}); }
  say({ errors });
  await ctx.close();
}

const played = []; // every move of both sides, looked at again, deeper, once the recordings are made
const weighed = (v, chess) => v.page.evaluate((fen) => globalThis.repWeigh(fen), chess.fen());
// Every branch that shows, name and all, inside the tree's own room and clear of the others.
const whole = (v) => v.page.evaluate(() => {
  const room = document.querySelector(".rep-tree").getBoundingClientRect(), pairs = [...document.querySelectorAll(".rep-pair")].filter((p) => p.style.visibility !== "hidden" && Number(p.style.opacity) > 0.5);
  const boxes = pairs.map((p) => { const a = p.getBoundingClientRect(), b = p.classList.contains("is-small") ? null : p.querySelector("b")?.getBoundingClientRect(); return { l: a.left, r: a.right, t: a.top, b: Math.max(a.bottom, b?.bottom || 0), name: p.textContent, tile: a.height }; });
  const cut = boxes.filter((b) => b.l < room.left - 1 || b.r > Math.min(room.right, innerWidth) + 1 || b.t < room.top - 1 || b.b > room.bottom + 1).map((b) => b.name), over = [];
  boxes.forEach((a, i) => boxes.slice(i + 1).forEach((b) => { if (a.l < b.r - 1 && b.l < a.r - 1 && a.t < b.b - 1 && b.t < a.b - 1) over.push(`${a.name}|${b.name}`); }));
  return { shown: boxes.length, cut, over, tiles: [...new Set(boxes.map((b) => Math.round(b.tile)))].join("/"), room: `${Math.round(room.width)}x${Math.round(room.height)}` };
});
// Takes what waits, at a person's pace. `astray`: at that move it plays something else, sound or poor.
const visitor = ({ idle = 3400, moves = 9, think = 420, shots = true, astray = {}, after = 0, burst = -1 } = {}) => async (v) => {
  let last = null; const jot = (chess) => { if (last) played.push({ fen: last, then: chess.fen() }); };
  await v.wait(idle);
  for (let i = 0; i < moves + after; i++) {
    const got = await v.turn(i < moves && !astray[i - 1]?.poor);
    const { chess } = await v.read(); if (!chess || !chess.moves().length) { v.say({ stopped: i }); break; }
    jot(chess);
    const way = astray[i], lines = !got.up || way ? await weighed(v, chess) : null, natural = lines && lines.filter((l) => lines[0].score - l.score < 0.4);
    v.say({ i, waited: got.ms, up: got.up, clocks: await v.clocks(), tree: (await v.wait(250), await whole(v)) });
    if (shots) await v.shot(`${i}-ready`);
    if (got.up && !way) { await v.wait(think); if (burst === i) { void v.press(got.up); for (let k = 0; k < 14; k++) await v.shot("burst"); } else await v.press(got.up); v.say({ took: got.up, fen: chess.fen() }); played.push({ fen: chess.fen(), to: got.up }); }
    else {
      const other = way?.uci || (way?.poor ? v.pick(chess, 0.3) : natural.find((l) => l.uci.slice(2, 4) !== got.up)?.uci || lines[0].uci);
      await v.wait(think * 1.6); await v.move(other); v.say({ plays: other, instead: got.up, fen: chess.fen() }); if (!way?.poor) played.push({ fen: chess.fen(), uci: other });
    }
    { await v.wait(60); const { fen } = await v.read(); last = `${fen} b ${/^r...k/.test(fen) || /^r.*k/.test(fen) ? "kq" : "-"} - 0 1`; }
    if (shots) { await v.wait(420); await v.shot(`${i}-they-think`); }
  }
  await v.wait(3600); await v.shot("last"); const { fen } = await v.read(); v.say({ end: fen, clocks: await v.clocks(), leaf: await v.page.evaluate(() => document.querySelector(".rep-leaf")?.textContent) });
};
// A club player's Black, by what is still to do.
const BLACK = ["c5d4", "e7e5", "b8c6", "g8f6", "d7d6", "a7a6", "f8e7", "e8g8", "c8g4", "c8e6", "e7e6", "c8b7", "f8e8", "a8c8", "d8c7"];
// Plays the other side: usual moves first, then whatever comes to mind.
const stumper = ({ idle = 5200, moves = 9, think = 700, shots = true, wild = false, first = null } = {}) => async (v) => {
  let seed = 9; const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  await v.wait(idle);
  for (let i = 0; i < moves; i++) {
    const got = await v.turn(false); const { chess } = await v.read(); if (!chess || !chess.moves().length) { v.say({ stopped: i }); break; }
    const lines = await weighed(v, chess), good = lines.filter((l) => l.score - lines[0].score < 0.35), uci = (!i && first) || (wild ? v.pick(chess, rand()) : BLACK.find((m) => good.some((l) => l.uci === m)) || good[0].uci);
    v.say({ i, waited: got.ms, uci, listed: await v.page.evaluate(() => [...document.querySelectorAll(".rep-pair:not(.is-small)")].map((p) => p.textContent).join(" ")), clocks: await v.clocks(), tree: (await v.wait(350), await whole(v)) });
    if (!wild) played.push({ fen: chess.fen(), uci });
    await v.wait(think); const t = Date.now(); await v.move(uci);
    if (shots) { await v.shot(`${i}-moved`); await v.shot(`${i}-rises`); }
    const s = await v.turn(false); v.say({ answered: Date.now() - t, s: s.ms });
    const c = new Chess(chess.fen()); c.move(uci); const { chess: now } = await v.read(); if (now) played.push({ fen: c.fen(), then: now.fen() });
    await v.wait(350); if (shots) await v.shot(`${i}-after`);
  }
  await v.wait(900); await v.shot("last"); v.say({ clocks: await v.clocks(), end: (await v.read()).fen });
};
const film = (every, count, before = 0) => async (v) => { await v.wait(before); for (let i = 0; i < count; i++) { await v.shot("f"); await v.wait(every); } };
// Cuts in at every sort of moment, and looks for a man that jumps between two frames.
const cuts = (start = 5) => async (v) => {
  await v.page.evaluate(() => {
    const last = new Map(), seen = (globalThis.jumps = []); let before = globalThis.repNow || 0, frames = 0; const t0 = performance.now();
    const spot = (el) => { const m = new DOMMatrix(getComputedStyle(el).transform), w = document.querySelector("#build-board").clientWidth / 8; return { x: m.e / w, y: m.f / w, o: Number(el.style.opacity || 1) }; };
    (function look() {
      const now = performance.now(), app = globalThis.repNow || now, dt = app - before; before = app; frames++;
      const held = document.querySelector("#build-board .dragging") || document.querySelector(".drag-ghost");
      const board = document.querySelector("#build-board").getBoundingClientRect(), air = [...document.querySelectorAll(".rep-flyer")].map((f) => { const b = f.getBoundingClientRect(); return { x: (b.left + b.width / 2 - board.left) / board.width * 8, y: (b.top + b.height / 2 - board.top) / board.width * 8 }; });
      [...document.querySelectorAll(".rep-man")].forEach((el, i) => { const p = spot(el), q = last.get(i); if (q && !held && !globalThis.letGo && q.o > 0.3 && p.o > 0.3) { const d = Math.hypot(p.x - q.x, p.y - q.y); const quick = d / Math.max(1, dt / 16.7), was = q.quick || 0; p.quick = quick; if (now - t0 > 900 && quick > 0.9 && quick - was > 0.55) seen.push({ i, d: +d.toFixed(2), dt: Math.round(dt) }); } if (q && !held && !globalThis.letGo && now - t0 > 900 && Math.abs(q.o - p.o) > 0.6 && dt < 60) { const s = q.o > p.o ? q : p; if (!air.concat(globalThis.air || []).some((f) => Math.hypot(f.x - s.x - 0.5, f.y - s.y - 0.5) < 1.1 * Math.max(1, dt / 16.7))) seen.push({ i, gone: +q.o.toFixed(2), now: +p.o.toFixed(2), dt: Math.round(dt) }); } last.set(i, p); });
      globalThis.air = air;
      globalThis.frames = frames;
      requestAnimationFrame(look);
    })();
  });
  let seed = start; const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  await v.wait(1500);
  const done = [], letGo = (on) => v.page.evaluate((on) => { globalThis.letGo = on; }, on);
  for (let i = 0; i < 30; i++) {
    const { chess } = await v.read(), up = await v.page.evaluate(() => { const m = document.querySelector(".rep-mark.is-on")?.getBoundingClientRect(); return m && document.elementsFromPoint(m.left + m.width / 2, m.top + m.height / 2).find((e) => e.dataset?.square)?.dataset.square; });
    if (up && rand() < 0.6) { await v.press(up); done.push(`!${up}`); }
    else if (chess && chess.moves().length) {
      const uci = v.pick(chess, rand()), a = await v.at(up && rand() < 0.5 ? up : uci.slice(0, 2)), b = await v.at(uci.slice(2, 4));
      if (v.touch) { await v.page.touchscreen.tap(a.x, a.y); await v.wait(30); await v.page.touchscreen.tap(b.x, b.y); }
      else { await v.page.mouse.move(a.x, a.y); await v.page.mouse.down(); await v.page.mouse.move(b.x, b.y, { steps: 3 }); await letGo(true); await v.page.mouse.up(); await v.wait(110); await letGo(false); }
      done.push(uci);
    }
    await v.wait(rand() * 1300);
    const back = '.rep-turns.is-on [data-start="undo"]';
    if (i % 9 === 8 && await v.page.locator(back).count()) { await v.page.locator(back).click(); await v.wait(rand() * 300); if (await v.page.locator(back).count()) await v.page.locator(back).click(); }
    if (i === 22 && await v.page.locator('.rep-turns.is-on [data-start="again"]').count()) await v.page.locator('.rep-turns [data-start="again"]').click();
  }
  const got = await v.turn(false); await v.wait(500); await v.shot("end");
  v.say({ jumps: (await v.page.evaluate(() => globalThis.jumps)).slice(0, 12), frames: await v.page.evaluate(() => globalThis.frames), settled: got.ms, clocks: await v.clocks(), men: await v.page.locator(".rep-man").count(), tree: await whole(v), done: done.join(" ") });
};
const keep = async (v) => { for (let i = 0; i < 4; i++) { const { up } = await v.turn(); await v.press(up || "e4"); } await v.turn(); await v.page.locator('#view-build [data-start="go"]').click(); await v.wait(3500); await v.shot("kept"); };
const RUNS = [], still = { video: false };
RUNS.push(["desktop", "mine", "visit", visitor({ after: 2 }), { seed: 200003 }], ["phone", "mine", "visit", visitor({ after: 2 }), { seed: 1300021 }], ["desktop", "stump", "visit", stumper({ first: "c7c5" })], ["phone", "stump", "visit", stumper({ first: "e7e5" })]);
RUNS.push(["desktop", "mine", "visit2", visitor({ idle: 1800, astray: { 0: { uci: "d2d4" }, 3: {}, 5: { poor: true } } }), { seed: 911 }], ["phone", "mine", "visit2", visitor({ idle: 1800, astray: { 2: {}, 4: { poor: true } } }), { seed: 31337 }]);
RUNS.push(["desktop", "mine", "film", film(110, 24, 200), still], ["desktop", "stump", "film", film(140, 24, 800), still], ["phone", "mine", "burst", visitor({ idle: 300, moves: 3, shots: false, burst: 1 }), still], ["desktop", "mine", "burst", visitor({ idle: 300, moves: 3, shots: false, burst: 1 }), still]);
for (const seed of [5, 11, 23]) RUNS.push(["desktop", "mine", `cuts${seed}`, cuts(seed), { ...still, seed }], ["phone", "mine", `cuts${seed}`, cuts(seed), { ...still, seed }]);
RUNS.push(["desktop", "stump", "cuts7", cuts(7), still], ["phone", "stump", "cuts8", cuts(8), still], ["desktop", "stump", "wild", stumper({ wild: true, idle: 400, think: 100, moves: 12, shots: false }), still], ["desktop", "mine", "keep", keep, still]);
for (const kind of ["small", "tablet", "laptop", "wide", "landscape"]) RUNS.push([kind, "mine", "look", visitor({ idle: 300, moves: 6, think: 60 }), still]);
RUNS.push(["desktop", "mine", "dark", visitor({ idle: 300, moves: 4 }), { ...still, context: { colorScheme: "dark" } }], ["phone", "mine", "still", visitor({ idle: 300, moves: 4 }), { ...still, context: { reducedMotion: "reduce" } }], ["small", "stump", "look", stumper({ idle: 300, moves: 4, think: 60 }), still]);
for (const seed of [2, 3, 4, 6, 8]) RUNS.push(["laptop", "mine", `game${seed}`, visitor({ idle: 300, think: 40, shots: false }), { ...still, seed: seed * 7919 }]);
const probe = async (v) => { await v.wait(800); for (const fen of [
  "r1bqkb1r/pppp1pp1/3n3p/8/B2Q4/2N5/PPP2PPP/R1B2RK1 b kq - 0 9", "r1b1kb1r/pppp1pp1/3n1q1p/8/B2Q4/2N5/PPP2PPP/R1B2RK1 w kq - 1 10",
  "r1b1kb1r/pppp1pp1/3n1q1p/8/B2Q4/2N5/PPP2PPP/R1B1R1K1 b kq - 2 10", "r1bk1b1r/pppp1pp1/3n1q1p/8/B2Q4/2N5/PPP2PPP/R1B1R1K1 w - - 3 11",
  "r1b1k2r/ppppbpp1/3n1q1p/8/B2Q4/2N5/PPP2PPP/R1B1R1K1 w kq - 3 11"]) {
  const c = new Chess(fen); v.say({ probe: fen, lines: (await v.page.evaluate((f) => globalThis.repWeigh(f, 15, 8), fen)).map(({ uci, score }) => `${c.moves({ verbose: true }).find((m) => m.lan === uci)?.san} ${score}`) }); } };
RUNS.unshift(["laptop", "mine", "probe", probe, still]);
const only = (process.env.ONLY || "laptop-mine-probe").split(",").filter(Boolean), mine = RUNS.filter((_, i) => i % 6 === Number(process.env.SHARD || 0)).filter(([kind, look, name]) => !only.length || only.includes(`${kind}-${look}-${name}`));
for (const [kind, look, name, script, options] of mine) await visit(kind, look, name, script, options);
const recorded = [...new Map(played.map((it) => [it.fen + (it.uci || it.to || it.then), it])).values()].slice(0, 70);
if (recorded.length && recorded.length > 1e9) await visit("laptop", "mine", "audit", async (v) => {
  await v.wait(1500);
  for (const { fen, uci, to, then } of recorded) {
    const c = new Chess(fen), moves = c.moves({ verbose: true }), move = moves.find((m) => (uci ? m.lan === uci : to ? m.to === to && v.legal !== m.lan : (() => { const d = new Chess(fen); d.move(m); return d.fen().split(" ")[0] === then.split(" ")[0]; })()));
    if (!move) continue;
    const [best] = await v.page.evaluate((f) => globalThis.repWeigh(f, 14, 1), fen); c.move(move);
    const [reply] = c.isGameOver() ? [] : await v.page.evaluate((f) => globalThis.repWeigh(f, 14, 1), c.fen());
    if (to && moves.filter((m) => m.to === to).length > 1) { v.say({ unsure: to, fen }); continue; }
    v.say({ audit: move.san, by: move.color, fen, before: best.score, after: reply?.score, best: best.uci });
  }
}, { video: false });
await writeFile(`${OUT}/log.json`, log.map((x) => JSON.stringify(x)).join("\n"));
await browser.close();
process.exit(0);
