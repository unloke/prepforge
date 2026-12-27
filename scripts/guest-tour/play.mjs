// Review tool only (delete before any PR): plays Scout's guest screen as different visitors.
import { mkdir, writeFile } from "node:fs/promises";
import { chromium, webkit } from "playwright";
import { Chess } from "chess.js";

const BROWSER = process.env.SMOKE_BROWSER || "chromium", OUT = `out/guest-tour/${BROWSER}`, BASE = "http://127.0.0.1:9876";
const VIDEO = BROWSER === "chromium", log = [];
await mkdir(OUT, { recursive: true });
const browser = await (BROWSER === "webkit" ? webkit : chromium).launch({ headless: true });
const VIEW = {
  desktop: { viewport: { width: 1440, height: 900 } },
  phone: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true, ...(VIDEO ? { isMobile: true } : {}) },
  small: { viewport: { width: 375, height: 667 }, deviceScaleFactor: 2, hasTouch: true, ...(VIDEO ? { isMobile: true } : {}) },
  tablet: { viewport: { width: 820, height: 1180 }, hasTouch: true }, laptop: { viewport: { width: 1280, height: 680 } }, wide: { viewport: { width: 1920, height: 1080 } },
  landscape: { viewport: { width: 844, height: 390 }, hasTouch: true },
};
let seed = 7;
const rand = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
const rnd = (list) => list[Math.floor(rand() * list.length)];
const WORTH = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 99 };

async function visit(kind, name, page0, script, options = {}) {
  seed = options.seed || 7;
  const ctx = await browser.newContext({ ...VIEW[kind], serviceWorkers: "block", ...options.context, ...(VIDEO && options.video !== false ? { recordVideo: { dir: `${OUT}/video/${kind}-${name}`, size: VIEW[kind].viewport } } : {}) });
  const page = await ctx.newPage(), errors = [], t0 = Date.now();
  page.setDefaultTimeout(12000);
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error" && !/401|Failed to load/.test(m.text())) errors.push(m.text().slice(0, 200)); });
  const id = `#first-board-${page0}`, say = (x) => log.push({ v: `${kind}-${name}`, t: Date.now() - t0, ...x });
  const shot = (label) => page.screenshot({ path: `${OUT}/${kind}-${name}-${label}.jpg`, type: "jpeg", quality: 72, scale: "css" });
  const wait = (ms) => page.waitForTimeout(ms);
  const read = async () => {
    const got = await page.evaluate((id) => ({ men: Object.fromEntries([...document.querySelectorAll(`${id} .square`)].map((s) => [s.dataset.square, s.dataset.piece || ""])), line: document.querySelector(id).closest(".first-board").querySelector(".first-line")?.innerText.replace(/\s+/g, " ").trim(), over: !!document.querySelector(".view.is-active .first-turns.is-over") }), id);
    let fen = "";
    for (let r = 8; r > 0; r--) { let n = 0; for (const f of "abcdefgh") { const p = got.men[f + r]; if (!p) n++; else { fen += (n || "") + p; n = 0; } } fen += (n || "") + (r > 1 ? "/" : ""); }
    const right = `${got.men.e1 === "K" && got.men.h1 === "R" ? "K" : ""}${got.men.e1 === "K" && got.men.a1 === "R" ? "Q" : ""}` || "-";
    return { ...got, fen, right };
  };
  const at = async (sq) => { const b = await page.locator(`${id} .square[data-square="${sq}"]`).boundingBox(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; };
  // Moves by hand: a drag with a mouse, two taps on a phone. `slow` lets the video show the hover.
  const move = async (from, to, { slow = 260, via = [] } = {}) => {
    const a = await at(from), b = await at(to);
    if (VIEW[kind].hasTouch) { await page.touchscreen.tap(a.x, a.y); await wait(slow * 1.6); await page.touchscreen.tap(b.x, b.y); return; }
    await page.mouse.move(a.x, a.y, { steps: 6 }); await page.mouse.down(); await wait(slow);
    for (const sq of [...via, to]) { const p = await at(sq); await page.mouse.move(p.x, p.y, { steps: 14 }); await wait(slow); }
    await page.mouse.up();
  };
  const press = async (x, y) => { if (VIEW[kind].hasTouch) await page.touchscreen.tap(x, y); else { await page.mouse.move(x, y, { steps: 8 }); await page.mouse.down(); await page.mouse.up(); } };
  // What the shadows show now: how clearly, whether they fall, and where the answer stands.
  const shadow = () => page.evaluate((id) => { const box = document.querySelector(id).getBoundingClientRect(), layer = document.querySelector(".shades"), el = layer.children[11], r = el.getBoundingClientRect(); const g = layer.children[12].getBoundingClientRect(); const same = [...document.querySelectorAll(`${id} .square`)].filter((sq) => sq.querySelector('.piece')?.innerHTML === layer.children[12].querySelector('.piece')?.innerHTML).map((sq) => sq.dataset.square); return { same, ghost: Number(layer.children[12].style.opacity) > 0.4 ? "abcdefgh"[Math.floor(((g.left + g.width / 2 - box.left) / box.width) * 8)] + (8 - Math.floor(((g.top + g.height / 2 - box.top) / box.height) * 8)) : null, light: Number(el.style.opacity), slip: layer.classList.contains("is-slip"), at: "abcdefgh"[Math.floor(((r.left + r.width / 2 - box.left) / box.width) * 8)] + (8 - Math.floor(((r.top + r.height / 2 - box.top) / box.height) * 8)) }; }, id);
  // Until it has answered, or the game is over.
  const settled = async () => {
    const black = () => page.evaluate((id) => { const b = document.querySelector(id); return { men: [...b.querySelectorAll(".square")].map((s) => (/[a-z]/.test(s.dataset.piece || "") ? s.dataset.piece : ".")).join(""), busy: !!b.querySelector(".is-carried"), over: !!document.querySelector(".view.is-active .first-turns.is-over") }; }, id);
    await wait(60);
    const start = Date.now(), before = (await black()).men;
    while (Date.now() - start < 12000) { const now = await black(); if (now.over || (now.men !== before && !now.busy)) return Date.now() - start; await wait(60); }
    return null;
  };
  try {
    await page.goto(`${BASE}/#/${page0}`, { waitUntil: "domcontentloaded" });
    await page.waitForSelector(`${id} .piece`);
    await script({ page, shot, wait, read, at, move, press, shadow, settled, say, kind });
  } catch (e) { say({ error: e.message }); }
  say({ errors });
  await ctx.close();
}

const legal = (fen, right) => { for (const r of [right, "-"]) try { return new Chess(`${fen} w ${r} - 0 1`); } catch { /* next */ } return null; };
// `style(chess, i)` answers { from, to }. With a mouse the man is carried over its other squares first (`sweep` of them); `hunt` drops it where the answer falls over, if it finds such a square.
const lit = [];
const game = (style, { moves = 10, sweep = 2, hunt = false, shots = [], intro = 2600, quick = false, idle = [] } = {}) => async (v) => {
  const t0 = Date.now();
  await v.wait(intro);
  await v.shot("00-ready");
  let slips = 0;
  for (let i = 0; i < moves; i++) {
    const { fen, right, over } = await v.read();
    if (over) break;
    const chess = legal(fen, right);
    if (!chess || !chess.moves().length) break;
    if (idle.includes(i)) for (let k = 0; k < 5; k++) { await v.wait(1250); await v.shot(`${String(i + 1).padStart(2, "0")}-0-idle${k}`); const now = await v.shadow(); if (now.slip) slips++; }
    let pick = style(chess, i); const n = String(i + 1).padStart(2, "0"), touch = VIEW[v.kind].hasTouch, seen = [];
    const before = (await v.read()).men;
    if (touch) {
      const a = await v.at(pick.from), b = await v.at(pick.to);
      await v.page.touchscreen.tap(a.x, a.y); await v.wait(quick ? 150 : 1700);
      if (shots.includes(i)) await v.shot(`${n}-a-lift`);
      if (hunt) for (let k = 0; k < 6; k++) { if ((await v.shadow()).slip) { await v.wait(700); await v.shot(`${n}-b-slip`); break; } await v.wait(700); }
      await v.page.touchscreen.tap(b.x, b.y);
    } else {
      const men = hunt ? [pick.from, ...new Set(chess.moves({ verbose: true }).map((m) => m.from))].slice(0, 7) : [pick.from];
      let done = false;
      for (const from of men) {
        const a = await v.at(from), tos = [...new Set(chess.moves({ square: from, verbose: true }).filter((m) => safeOf(chess, m)).map((m) => m.to))].filter((to) => hunt || to !== pick.to).slice(0, hunt ? 5 : sweep);
        await v.page.mouse.move(a.x, a.y, { steps: 5 }); await v.page.mouse.down();
        for (const to of [...tos, ...(from === pick.from && !hunt ? [pick.to] : [])]) {
          const b = await v.at(to); await v.page.mouse.move(b.x, b.y, { steps: 8 });
          await v.wait(120); const early = await v.shadow(); lit.push(early.light > 0.35 ? 1 : 0);
          await v.wait(quick ? 0 : hunt ? 180 : 650); const now = await v.shadow(); seen.push(`${from}${to}>${now.at}${now.slip ? "!" : ""}`);
          if (shots.includes(i)) await v.shot(`${n}-a-${from}${to}`);
          if (hunt && now.slip) { await v.wait(900); await v.shot(`${n}-b-slip`); await v.wait(500); await v.page.mouse.up(); pick = { from, to }; slips++; done = true; break; }
        }
        if (done) break;
        if (!hunt) { await v.page.mouse.up(); done = true; break; }
        await v.page.mouse.move(a.x, a.y); await v.page.mouse.up(); await v.page.mouse.down(); await v.page.mouse.up(); await v.wait(120);
      }
      if (!done) await v.move(pick.from, pick.to);
    }
    if (shots.includes(i) || hunt) for (const ms of [200, 500, 500, 500, 600]) { await v.wait(ms); if (shots.includes(i)) await v.shot(`${n}-c-${ms}${Date.now() % 10000}`); }
    const start = Date.now(); let now;
    while (Date.now() - start < 9000) { now = await v.read(); if (now.over || Object.keys(before).some((sq) => /[a-z]/.test(before[sq]) && now.men[sq] !== before[sq] && !/[A-Z]/.test(now.men[sq]))) break; await v.wait(50); }
    v.say({ i: i + 1, move: `${pick.from}${pick.to}`, answered: Date.now() - start, seen: seen.join(" "), line: now.line });
    await v.wait(quick ? 100 : 700);
  }
  const { line, over } = await v.read();
  v.say({ end: line, over, slips, sec: Math.round((Date.now() - t0) / 1000), lit: `${lit.reduce((a, b) => a + b, 0)}/${lit.length}` });
  await v.wait(900); await v.shot("99-end");
};
const safeOf = (chess, m) => { const c = new Chess(chess.fen()); c.move(m); const foes = c.attackers(m.to, "b"), least = Math.min(...foes.map((at) => WORTH[c.get(at).type])); return !foes.length || (c.attackers(m.to, "w").length && least >= WORTH[m.piece]) || (m.captured && WORTH[m.captured] >= WORTH[m.piece]); };
const quiet = (chess) => { const ms = chess.moves({ verbose: true }), ok = ms.filter((m) => safeOf(chess, m)), pool = ok.length ? ok : ms; return rnd(pool.filter((m) => /[pnb]/.test(m.piece) && !/[ah]/.test(m.to[0]) && /[12]/.test(m.from[1]))) || rnd(pool.filter((m) => m.piece !== "k")) || rnd(pool); };
const OPEN = [["e2", "e4"], ["b1", "c3"], ["g1", "f3"], ["d2", "d3"]];
const opening = (chess, i) => { const o = OPEN[i]; return i < 2 && chess.moves({ square: o[0], verbose: true }).some((m) => m.to === o[1]) ? { from: o[0], to: o[1] } : null; };
const STYLES = {
  natural: (chess, i) => opening(chess, i) || quiet(chess),
  careless: (chess) => rnd(chess.moves({ verbose: true })),
};
const intro = async (v) => { for (let i = 0; i < 12; i++) { await v.wait(200); await v.shot(`intro-${String(i * 200).padStart(4, "0")}`); } };
const tap = async (v, sq) => { const a = await v.at(sq); await v.press(a.x, a.y); };
const look = async (v) => { await v.wait(1700); await v.shot("1-start"); await tap(v, "e2"); await v.wait(900); await v.shot("2-lift"); await tap(v, "e4"); await v.wait(350); await v.shot("3-drop"); await v.wait(1500); await v.shot("4-answered"); await tap(v, "g1"); await v.wait(1900); await v.shot("5-lift"); await tap(v, "f3"); await v.wait(2500); await v.shot("6-answered"); };
// An unhurried visitor: carries a man about before letting go, watches what the board tries, and plays the move whose answer fell over.
const demo = async (v) => {
  const touch = VIEW[v.kind].hasTouch, PLAN = [["g1", "f3"], ["b1", "c3"], ["d2", "d4"], ["f1", "e2"], ["c1", "f4"], ["a2", "a3"]];
  let slips = 0;
  const hold = async (from, vias, to) => {
    const a = await v.at(from), b = await v.at(to);
    if (touch) { await v.page.touchscreen.tap(a.x, a.y); await v.wait(1900); await v.page.touchscreen.tap(b.x, b.y); return; }
    await v.page.mouse.move(a.x, a.y, { steps: 20 }); await v.page.mouse.down(); await v.wait(150);
    for (const sq of [...vias, to]) { const p = await v.at(sq); await v.page.mouse.move(p.x, p.y, { steps: 22 }); await v.wait(1000); }
    await v.page.mouse.up(); await v.wait(300); await v.page.mouse.move(1300, 700, { steps: 25 });
  };
  await v.wait(4200);
  await hold("e2", ["e3"], "e4"); await v.wait(2200);
  for (let i = 0; i < 9; i++) {
    const { fen, right, over } = await v.read(); if (over) break;
    const chess = legal(fen, right); let pick = null;
    for (let k = 0; k < 50 && i > 0 && slips < 3; k++) {
      const s = await v.shadow();
      if (s.slip && s.ghost && s.light > 0.4) { await v.wait(500); const again = await v.shadow(); const m = chess.moves({ verbose: true }).filter((it) => it.to === again.ghost && again.same.includes(it.from)); if (again.slip && m.length) { pick = [m[0].from, m[0].to]; slips++; await v.shot(`slip${slips}-a`); break; } }
      await v.wait(130);
    }
    const all = chess.moves({ verbose: true }), planned = PLAN.find(([a, b]) => all.some((m) => m.from === a && m.to === b && safeOf(chess, m)));
    const safe = quiet(chess), [from, to] = pick || planned || [safe.from, safe.to], other = all.filter((m) => m.from === from && m.to !== to && safeOf(chess, m)).slice(0, 2).map((m) => m.to);
    await hold(from, pick ? [] : other, to);
    if (pick) for (const [n, ms] of [["b", 250], ["c", 500], ["d", 500], ["e", 500], ["f", 400], ["g", 400], ["h", 500]]) { await v.wait(ms); await v.shot(`slip${slips}-${n}`); }
    v.say({ i, move: from + to, answered: pick ? "slip" : 0, line: (await v.read()).line });
    await v.wait(2300);
  }
  v.say({ end: (await v.read()).line, slips });
};
const again = async (v) => {
  const press = (which) => v.page.locator(`.view.is-active .first-turns [data-turn="${which}"]:visible`).first().click();
  await v.wait(600); await v.move("e2", "e4"); await v.wait(200); await press("undo"); await v.wait(1500); await v.shot("01-undone");
  await v.move("g1", "f3"); await v.wait(2500); await press("undo"); await v.wait(1500); await v.move("d2", "d4"); await v.wait(300); await press("again"); await v.wait(1500); await v.shot("02-again");
  await game(STYLES.natural, { intro: 300, moves: 4, quick: true, sweep: 1 })(v);
};
const RUNS = [
  ["desktop", "intro", "scout", intro, { video: false }],
  ["desktop", "natural", "scout", game(STYLES.natural, { shots: [0, 1, 3], moves: 9, idle: [2, 4] })],
  ["desktop", "demo", "scout", demo], ["phone", "demo", "scout", demo],
  ["desktop", "hunt", "scout", game(STYLES.natural, { hunt: true, shots: [2, 3, 4], moves: 9 }), { seed: 12 }],
  ["desktop", "careless", "scout", game(STYLES.careless, { quick: true, moves: 16, sweep: 3 }), { seed: 11 }],
  ["phone", "natural", "scout", game(STYLES.natural, { shots: [0, 1, 3], moves: 9, idle: [2, 4] })],
  ["phone", "careless", "scout", game(STYLES.careless, { quick: true, moves: 14 }), { seed: 5 }],
  ["small", "look", "scout", look, { video: false }], ["tablet", "look", "scout", look, { video: false }], ["laptop", "look", "scout", look, { video: false }], ["landscape", "look", "scout", look, { video: false }],
  ["desktop", "again", "scout", again, { seed: 3 }],
  ["desktop", "teams", "teams", async (v) => { await v.wait(1500); for (const [a, b] of [["e2", "e4"], ["g1", "f3"], ["d2", "d4"], ["b1", "c3"]]) { await v.move(a, b); await v.wait(3500); } await v.shot("99-end"); }],
  ["desktop", "dark", "scout", look, { video: false, context: { colorScheme: "dark" } }], ["phone", "still", "scout", look, { video: false, context: { reducedMotion: "reduce" } }],
];
const only = (process.env.ONLY || "").split(",").filter(Boolean);
const mine = RUNS.filter(([kind, name], i) => i % 6 === Number(process.env.SHARD || 0) && (!only.length || only.includes(`${kind}-${name}`)));
await Promise.all([0, 1].map(async (lane) => { for (const [i, [kind, name, page0, script, options]] of mine.entries()) if (i % 2 === lane) await visit(kind, name, page0, script, options); }));
await writeFile(`${OUT}/log.json`, log.map((x) => JSON.stringify(x)).join("\n"));
await browser.close();
