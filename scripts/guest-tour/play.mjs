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
// A club player's White, by what Black has just played or what is still to do.
// What a prepared club player answers, by position.
const BOOK = new Map();
for (const line of ["e4 e5 Nf3 Nc6 Bb5 a6 Ba4 Nf6 O-O", "e4 e5 Nf3 Nc6 Bb5 Nf6 O-O Nxe4 d4", "e4 e5 Nf3 Nf6 Nxe5 d6 Nf3 Nxe4 d4", "e4 e5 Nf3 Nf6 Nxe5 Nxe4 Qe2", "e4 c5 Nf3 d6 d4 cxd4 Nxd4 Nf6 Nc3", "e4 c5 Nf3 Nc6 d4 cxd4 Nxd4 Nf6 Nc3", "e4 c5 Nf3 e6 d4", "e4 e6 d4 d5 Nc3 Nf6 Bg5", "e4 e6 d4 d5 Nc3 Bb4 e5", "e4 c6 d4 d5 Nc3", "d4 d5 c4 e6 Nc3 Nf6 Nf3", "d4 d5 c4 c6 Nf3 Nf6 Nc3", "d4 d5 c4 dxc4 Nf3 Nf6 e3", "d4 Nf6 c4 e6 Nc3 Bb4 e3", "d4 Nf6 c4 g6 Nc3 Bg7 e4", "d4 e6 c4 d5 Nc3", "d4 Nf6 c4 c5 d5"]) {
  const c = new Chess(); line.split(" ").forEach((san, i) => { const at = c.fen().split(" ")[0], m = c.move(san); if (i % 2 === 0) BOOK.set(at, m.lan); });
}
const PLAN = ["e2e4", "g1f3", "d2d4", "f3d4", "f1b5", "f1c4", "b1c3", "e1g1", "f1e2", "c1e3", "d2d3", "c2c3", "c1g5", "f1d3", "e4e5", "e4d5", "f1e1", "h2h3", "a2a4"];

async function visit(kind, look, name, script, { video = true, context = {} } = {}) {
  const tag = `${kind}-${look}-${name}`, ctx = await browser.newContext({ ...VIEW[kind], serviceWorkers: "block", ...context, ...(VIDEO && video ? { recordVideo: { dir: `${OUT}/video/${tag}`, size: VIEW[kind].viewport } } : {}) });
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
    for (const right of [`${got.e1 === "K" && got.h1 === "R" ? "K" : ""}${got.e1 === "K" && got.a1 === "R" ? "Q" : ""}` || "-", "-"]) try { return { fen, chess: new Chess(`${fen} w ${right} - 0 1`) }; } catch { /* next */ }
    return { fen };
  };
  const at = async (sq) => { const b = await page.locator(`${id} .square[data-square="${sq}"]`).boundingBox(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; };
  const move = async (uci, { hold = 250 } = {}) => {
    const a = await at(uci.slice(0, 2)), b = await at(uci.slice(2, 4));
    if (touch) { await page.touchscreen.tap(a.x, a.y); await wait(hold); await page.touchscreen.tap(b.x, b.y); return; }
    await page.mouse.move(a.x, a.y, { steps: 6 }); await page.mouse.down(); await wait(hold / 2); await page.mouse.move(b.x, b.y, { steps: 14 }); await wait(hold / 2); await page.mouse.up();
  };
  const pick = (chess) => { const legal = chess.moves({ verbose: true }).map((m) => m.lan); return PLAN.find((uci) => legal.includes(uci) && (() => { const c = new Chess(chess.fen()), m = c.move(uci); const foes = c.attackers(m.to, "b"); return !foes.length || m.captured || c.attackers(m.to, "w").length; })()) || legal[0]; };
  // Until a branch waits for the visitor and nothing is on its way.
  const settled = async () => { const s = Date.now(); while (Date.now() - s < 8000) { if (await page.evaluate(() => !!document.querySelector(".rep-pair.is-here .is-open") && !document.querySelector(".rep-flyer"))) return Date.now() - s; await wait(40); } return null; };
  try {
    await page.goto(`${BASE}/#/build`, { waitUntil: "domcontentloaded" });
    await page.waitForSelector(".rep-men .rep-man");
    await Promise.race([script({ page, shot, wait, read, at, move, pick, settled, say, touch, look }), new Promise((_, no) => { setTimeout(() => no(new Error("took too long")), 100000); })]);
  } catch (e) { say({ error: e.message.slice(0, 400) }); await shot("error").catch(() => {}); }
  say({ errors });
  await ctx.close();
}

// The move: the prepared one where Stockfish has nothing against it, else its own.
const played = []; // looked at again, deeper, once the recordings are made
const sound = async (v, chess, first) => {
  const lines = await v.page.evaluate((fen) => globalThis.repWeigh(fen), chess.fen()), top = lines[0].score, gave = (uci) => { const it = lines.find((l) => l.uci === uci); return it ? +(top - it.score).toFixed(2) : null; };
  const want = first || BOOK.get(chess.fen().split(" ")[0]), uci = want && (first || gave(want) !== null && gave(want) < 0.35) ? want : lines[0].uci;
  played.push({ fen: chess.fen(), uci });
  v.say({ plays: chess.moves({ verbose: true }).find((m) => m.lan === uci).san, gave: gave(uci), wanted: want || "", best: lines[0] });
  return uci;
};
// Every branch that shows, name and all, inside the tree's own room and clear of the others.
const whole = (v) => v.page.evaluate(() => {
  const room = document.querySelector(".rep-tree").getBoundingClientRect(), pairs = [...document.querySelectorAll(".rep-pair")].filter((p) => p.style.visibility !== "hidden" && Number(p.style.opacity) > 0.5);
  const boxes = pairs.map((p) => { const a = p.getBoundingClientRect(), b = p.classList.contains("is-small") ? null : p.querySelector("b")?.getBoundingClientRect(); return { l: a.left, r: a.right, t: a.top, b: Math.max(a.bottom, b?.bottom || 0), name: p.textContent, tile: a.height }; });
  const cut = boxes.filter((b) => b.l < room.left - 1 || b.r > Math.min(room.right, innerWidth) + 1 || b.t < room.top - 1 || b.b > room.bottom + 1).map((b) => b.name), over = [];
  boxes.forEach((a, i) => boxes.slice(i + 1).forEach((b) => { if (a.l < b.r - 1 && b.l < a.r - 1 && a.t < b.b - 1 && b.t < a.b - 1) over.push(`${a.name}|${b.name}`); }));
  return { shown: boxes.length, cut, over, tiles: [...new Set(boxes.map((b) => Math.round(b.tile)))].join("/"), room: `${Math.round(room.width)}x${Math.round(room.height)}` };
});
const visitor = ({ idle = 5600, moves = 10, think = 700, shots = true, first = "e2e4" } = {}) => async (v) => {
  await v.wait(idle);
  for (let i = 0; i < moves; i++) {
    const { chess } = await v.read(); if (!chess) { v.say({ lost: i }); break; }
    const uci = await sound(v, chess, i ? null : first);
    await v.move(uci);
    if (shots) { await v.wait(330); await v.shot(`${uci}-a`); }
    const ms = await v.settled();
    v.say({ i, uci, ms, fen: chess.fen().split(" ")[0] });
    await v.wait(450);
    const seen = await whole(v); v.say({ tree: seen });
    if (shots) await v.shot(`${uci}-b`);
    await v.wait(think);
  }
};
const film = (every, count, before = 0) => async (v) => { await v.wait(before); for (let i = 0; i < count; i++) { await v.shot("f"); await v.wait(every); } };
const slow = async (v) => { await v.wait(300); await v.move("e2e4"); for (let i = 0; i < 9; i++) await v.shot("a"); await v.settled(); await v.move("g1f3"); for (let i = 0; i < 9; i++) await v.shot("b"); };
// Cuts in at every sort of moment, and looks for a man that jumps between two frames.
const cuts = (start = 5) => async (v) => {
  await v.page.evaluate(() => {
    const last = new Map(), seen = (globalThis.jumps = []); let before = globalThis.repNow || 0, frames = 0; const t0 = performance.now();
    const spot = (el) => { const m = new DOMMatrix(getComputedStyle(el).transform), w = document.querySelector("#build-board").clientWidth / 8; return { x: m.e / w, y: m.f / w, o: Number(el.style.opacity || 1) }; };
    (function look() {
      const now = performance.now(), app = globalThis.repNow || now, dt = app - before; before = app; frames++;
      const held = document.querySelector("#build-board .dragging") || document.querySelector(".drag-ghost");
      const board = document.querySelector("#build-board").getBoundingClientRect(), air = [...document.querySelectorAll(".rep-flyer")].map((f) => { const b = f.getBoundingClientRect(); return { x: (b.left + b.width / 2 - board.left) / board.width * 8, y: (b.top + b.height / 2 - board.top) / board.width * 8 }; });
      [...document.querySelectorAll(".rep-man")].forEach((el, i) => { const p = spot(el), q = last.get(i); if (q && !held && !globalThis.letGo && q.o > 0.3 && p.o > 0.3) { const d = Math.hypot(p.x - q.x, p.y - q.y); if (now - t0 > 900 && d > 0.9 * Math.max(1, dt / 16.7)) seen.push({ i, d: +d.toFixed(2), dt: Math.round(dt) }); } if (q && !held && !globalThis.letGo && now - t0 > 900 && Math.abs(q.o - p.o) > 0.6 && dt < 60) { const s = q.o > p.o ? q : p; if (!air.concat(globalThis.air || []).some((f) => Math.hypot(f.x - s.x - 0.5, f.y - s.y - 0.5) < 1.1)) seen.push({ i, gone: +q.o.toFixed(2), now: +p.o.toFixed(2), dt: Math.round(dt) }); } last.set(i, p); });
      globalThis.air = air;
      globalThis.frames = frames;
      requestAnimationFrame(look);
    })();
  });
  let seed = start; const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  await v.wait(1500);
  const done = [];
  for (let i = 0; i < 26; i++) {
    const { chess } = await v.read();
    if (chess && chess.moves().length) {
      const uci = v.pick(chess), a = await v.at(uci.slice(0, 2)), b = await v.at(uci.slice(2, 4));
      if (v.touch) { await v.page.touchscreen.tap(a.x, a.y); await v.wait(30); await v.page.touchscreen.tap(b.x, b.y); }
      else { await v.page.mouse.move(a.x, a.y); await v.page.mouse.down(); await v.page.mouse.move(b.x, b.y, { steps: 3 }); await v.page.evaluate(() => { globalThis.letGo = true; }); await v.page.mouse.up(); await v.wait(110); await v.page.evaluate(() => { globalThis.letGo = false; }); }
      done.push(uci);
    }
    await v.wait(rand() * 1100);
    if (i === 12) { await v.page.locator('.rep-turns [data-start="undo"]').click(); await v.wait(rand() * 300); await v.page.locator('.rep-turns [data-start="undo"]').click(); }
    if (i === 20) await v.page.locator('.rep-turns [data-start="again"]').click();
  }
  const ms = await v.settled(); await v.wait(300); await v.shot("end");
  v.say({ jumps: (await v.page.evaluate(() => globalThis.jumps)).slice(0, 12), frames: await v.page.evaluate(() => globalThis.frames), settled: ms, men: await v.page.locator(".rep-man").count(), done: done.join(" ") });
};
const keep = async (v) => { await v.wait(400); for (const uci of ["e2e4"]) { await v.move(uci); await v.settled(); } for (let i = 0; i < 4; i++) { const { chess } = await v.read(); await v.move(v.pick(chess)); await v.settled(); } await v.page.locator('#view-build [data-start="go"]').click(); await v.wait(3500); await v.shot("kept"); };

// Unusual visitors: what the other side answers them, read off the branches.
const odd = async (v) => {
  for (const line of [["h2h4", "a2a3"], ["g2g4", "f2f3"], ["f2f3", "e2e4"], ["a2a4", "b1a3"], ["e2e4", "d1h5"], ["d2d4", "g1f3"], ["c2c4", "b1c3"], ["b2b3", "c1b2"]]) {
    await v.move(line[0]); await v.settled();
    for (let i = 0; i < 3; i++) { const { chess } = await v.read(); await v.move(chess.moves({ verbose: true }).some((m) => m.lan === line[1]) ? line[1] : v.pick(chess)); await v.settled(); }
    v.say({ line: line.join(" "), tree: await v.page.evaluate(() => [...document.querySelectorAll(".rep-pair")].map((p) => [...p.querySelectorAll("b")].map((b) => b.textContent).join("/")).join("  ")) });
    await v.page.locator('.rep-turns [data-start="again"]').click(); await v.wait(300);
  }
};
const RUNS = [];
RUNS.push(["desktop", "all", "odd", odd, { video: false }]);
RUNS.push(["desktop", "all", "visit", visitor()], ["phone", "all", "visit", visitor({ first: "d2d4" })], ["phone", "all", "visit2", visitor({ idle: 900 })], ["desktop", "all", "visit2", visitor({ idle: 900, first: "d2d4" })]);
for (const kind of ["desktop", "phone"]) {
  RUNS.push([kind, "all", "invite", film(130, 26, 900), { video: false }], [kind, "all", "slow", slow, { video: false }]);
  for (const seed of [5, 11, 23]) RUNS.push([kind, "all", `cuts${seed}`, cuts(seed), { video: false }]);
}
RUNS.push(["desktop", "all", "keep", keep, { video: false }]);
for (const kind of ["small", "tablet", "laptop", "wide", "landscape"]) RUNS.push([kind, "all", "look", visitor({ idle: 500, moves: 7, think: 100 }), { video: false }]);
RUNS.push(["desktop", "all", "dark", visitor({ idle: 500, moves: 4 }), { video: false, context: { colorScheme: "dark" } }], ["phone", "all", "still", visitor({ idle: 500, moves: 4 }), { video: false, context: { reducedMotion: "reduce" } }]);
const only = (process.env.ONLY || "").split(",").filter(Boolean), mine = RUNS.filter((_, i) => i % 6 === Number(process.env.SHARD || 0)).filter(([kind, look, name]) => !only.length || only.includes(`${kind}-${look}-${name}`));
for (const [kind, look, name, script, options] of mine) await visit(kind, look, name, script, options);
const recorded = mine.some(([, , name]) => name.startsWith("visit")) && [...new Map(played.map((it) => [it.fen + it.uci, it])).values()];
if (recorded.length) await visit("laptop", "all", "audit", async (v) => {
  await v.wait(1500);
  for (const { fen, uci } of recorded) {
    const c = new Chess(fen), [best] = await v.page.evaluate((f) => globalThis.repWeigh(f, 16, 1), fen), { san } = c.move(uci), [reply] = c.isGameOver() ? [] : await v.page.evaluate((f) => globalThis.repWeigh(f, 16, 1), c.fen());
    v.say({ audit: san, fen, before: best.score, after: reply?.score, best: best.uci, answer: reply?.uci });
  }
}, { video: false });
await writeFile(`${OUT}/log.json`, log.map((x) => JSON.stringify(x)).join("\n"));
await browser.close();
process.exit(0);
