// Review tool only (delete before any PR): plays with the Repertoire cards by hand.
import { mkdir, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { chromium, webkit } from "playwright";

const BROWSER = process.env.SMOKE_BROWSER || "chromium", PAGE = process.env.PAGE || "trial", OUT = `out/guest-tour/${BROWSER}-${PAGE}`, OLD = !!process.env.TRIAL, CH = BROWSER === "chromium", log = [];
const URL = PAGE === "trial" ? pathToFileURL(process.env.TRIAL || "out/trial/index.html").href : "http://127.0.0.1:9876/";
await mkdir(OUT, { recursive: true });
const browser = await (CH ? chromium : webkit).launch({ headless: true });
const touchy = { deviceScaleFactor: 2, hasTouch: true, ...(CH ? { isMobile: true } : {}) };
const VIEW = {
  phone: { viewport: { width: 390, height: 664 }, ...touchy }, tall: { viewport: { width: 390, height: 844 }, ...touchy }, small: { viewport: { width: 375, height: 553 }, ...touchy }, android: { viewport: { width: 360, height: 640 }, ...touchy },
  desktop: { viewport: { width: 1280, height: 760 } }, wide: { viewport: { width: 1600, height: 950 } }, laptop: { viewport: { width: 1024, height: 680 } }, tablet: { viewport: { width: 820, height: 1080 }, hasTouch: true }, landscape: { viewport: { width: 750, height: 342 }, hasTouch: true },
};
async function visit(kind, name, script, { video = false, context = {}, watch = false } = {}) {
  const tag = `${kind}-${name}`, ctx = await browser.newContext({ ...VIEW[kind], colorScheme: context.dark ? "dark" : "light", reducedMotion: context.still ? "reduce" : "no-preference", ...(video && CH ? { recordVideo: { dir: `${OUT}/video/${tag}`, size: VIEW[kind].viewport } } : {}) }), page = await ctx.newPage(), errors = [], t0 = Date.now();
  if (context.alone) await page.addInitScript(() => { globalThis.Worker = class { constructor() { throw new Error("no worker here"); } }; });
  if (watch) await page.addInitScript(() => { // what our own code takes, a callback at a time
    const J = (globalThis.JS = { sum: 0, n: 0, most: 0 }), timed = (f) => function (...a) { const t = performance.now(); try { return f.apply(this, a); } finally { const d = performance.now() - t; J.sum += d; J.n++; J.most = Math.max(J.most, d); } };
    const raf = requestAnimationFrame, listen = EventTarget.prototype.addEventListener; globalThis.requestAnimationFrame = (f) => raf(timed(f));
    EventTarget.prototype.addEventListener = function (type, f, o) { return listen.call(this, type, typeof f === "function" && type === "pointermove" ? timed(f) : f, o); };
  });
  const asked = new Set();
  page.on("pageerror", (e) => errors.push(e.stack?.slice(0, 400) || e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text().slice(0, 200)); });
  page.on("request", (r) => { if (PAGE === "trial" && !/^(file|data|blob):/.test(r.url())) errors.push(`asked for ${r.url()}`); if (/\/api\/|stockfish|opening-start/.test(r.url())) asked.add(r.url().replace(/^.*9876/, "").slice(0, 90)); });
  const say = (x) => log.push({ v: tag, t: Date.now() - t0, ...x }), wait = (ms) => page.waitForTimeout(ms), touch = VIEW[kind].hasTouch && CH;
  let n = 0;
  const shot = (label) => page.screenshot({ path: `${OUT}/${tag}-${String(n++).padStart(2, "0")}-${label}.jpg`, type: "jpeg", quality: 72, scale: "css" });
  const cdp = touch ? await ctx.newCDPSession(page) : null;
  const at = async (sq) => { const b = await page.locator("#build-board").boundingBox(); return { x: b.x + ("abcdefgh".indexOf(sq[0]) + 0.5) * b.width / 8, y: b.y + (8.5 - Number(sq[1])) * b.width / 8 }; };
  const send = (type, p) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x: p.x, y: p.y, id: 1 }] });
  const down = async (p) => { if (touch) return send("touchStart", p); await page.mouse.move(p.x, p.y); await page.mouse.down(); };
  const to = async (p) => (touch ? send("touchMove", p) : page.mouse.move(p.x, p.y));
  const up = async (p) => (touch ? send("touchEnd", p) : page.mouse.up());
  const glide = async (a, b, ms) => { await down(a); await wait(60); const n = Math.max(6, Math.round(ms / 22)), t = Date.now(); for (let k = 1; k <= n; k++) { const u = k / n, e = u < 0.5 ? 2 * u * u : 1 - (2 - 2 * u) ** 2 / 2; await to({ x: a.x + (b.x - a.x) * e, y: a.y + (b.y - a.y) * e }); await wait(Math.max(0, t + ms * u - Date.now())); } await up(b); };
  const drag = async (path, ms = 420) => { const [a, b] = await Promise.all(path.split(" ").map(at)); await glide(a, b, ms); };
  const read = () => page.evaluate(() => { const d = globalThis.repertoire.peek(); return { title: document.querySelector("#build-empty .start-title")?.textContent, moves: d.chess.history().join(" "), setup: d.setup ? d.setup.map(({ man, to }) => `${man.piece}${man.square}-${to}`).join(" ") : [...d.shadows].filter(([from, it]) => it.to !== from).map(([from, it]) => it.piece + from + it.to).sort().join(" ") }; });
  try {
    await page.goto(URL + (context.ask || ""));
    if (PAGE === "app") { await page.waitForFunction(() => !document.querySelector(".app-loading"), null, { timeout: 5000 }).catch(() => {}); await page.waitForTimeout(500); await page.evaluate(() => { document.querySelector('.nav-item[data-view="build"], [data-view="build"]').click(); }); }
    await page.waitForFunction(() => document.querySelector(".setup") && globalThis.repertoire, null, { timeout: 12000 });
    if (video) await page.evaluate(() => { // the recording shows where the finger is
      const dot = document.body.appendChild(document.createElement("i")); dot.style.cssText = "position:fixed;left:0;top:0;width:34px;height:34px;margin:-17px;border-radius:50%;background:rgb(43 58 200/.28);border:2px solid rgb(43 58 200/.6);pointer-events:none;opacity:0;z-index:99;transition:opacity .15s";
      const go = (e) => { dot.style.translate = `${e.clientX}px ${e.clientY}px`; }; addEventListener("pointerdown", (e) => { go(e); dot.style.opacity = 1; }, true); addEventListener("pointermove", go, true); for (const t of ["pointerup", "pointercancel"]) addEventListener(t, () => { dot.style.opacity = 0; }, true);
    });
    await script({ page, shot, wait, drag, glide, down, to, up, at, read, say, touch });
  } catch (e) { say({ error: e.message.slice(0, 300) }); await shot("error").catch(() => {}); }
  say({ errors, asked: [...asked] });
  await ctx.close();
}
// Lifts a man, holds it over one square after another, and lets go on the last.
const carry = async (v, path, { rest = 900, label = "", ms = 380, drop = true } = {}) => {
  const [from, ...over] = path.split(" "), a = await v.at(from); let p = a; await v.down(p); await v.wait(120); if (label) { await v.to({ x: p.x + 3, y: p.y - 3 }); await v.wait(420); await v.shot(`${label}-${from}`); }
  for (const sq of over) { const b = await v.at(sq), n = Math.round(ms / 20); for (let k = 1; k <= n; k++) { const e = k / n, u = e * e * (3 - 2 * e); await v.to({ x: p.x + (b.x - p.x) * u, y: p.y + (b.y - p.y) * u }); await v.wait(18); } p = b; await v.wait(rest); if (label) { await v.shot(`${label}-${sq}`); v.say({ over: from + sq, ...(await v.read()) }); } }
  if (!drop) { for (let k = 1; k <= 12; k++) { await v.to({ x: p.x + (a.x - p.x) * k / 12, y: p.y + (a.y - p.y) * k / 12 }); await v.wait(16); } p = a; }
  await v.up(p);
};
const mine = (v) => v.page.waitForFunction(() => globalThis.repertoire.peek().chess.turn() === "w", null, { timeout: 9000 }).catch(() => v.say({ stuck: true }));
const looks = async (v) => {
  await v.wait(500); await v.shot("start");
  await carry(v, "d2 d4", { label: "d", drop: false }); await v.wait(300); await carry(v, "c2 c4", { label: "c", drop: false }); await v.wait(300); await carry(v, "g2 g3", { label: "g", drop: false }); await v.wait(300);
  await carry(v, "e2 e3 e4", { label: "e" }); await v.wait(200); await v.shot("let-go"); await mine(v); await v.wait(700); await v.shot("replied"); v.say(await v.read());
  await carry(v, "g1 h3 f3", { label: "n" }); await mine(v); await v.wait(700); await v.shot("replied"); await v.wait(1800); await v.shot("rest"); v.say(await v.read());
};
const show = async (v) => {
  await v.wait(6400);
  await carry(v, "d2 d4", { rest: 1000, drop: false }); await v.wait(350); await carry(v, "e2 e3 e4", { rest: 800 }); await v.wait(300); await mine(v); await v.wait(1300);
  await carry(v, "g1 h3 f3", { rest: 800 }); await v.wait(300); await mine(v); await v.wait(1300); await carry(v, "f1 e2 d3 c4 b5 c4 d3 e2 d3 c4 b5", { rest: 260, ms: 140 }); await v.wait(300); await mine(v); await v.wait(1300); await carry(v, "b1 c3", { rest: 700 }); await v.wait(300); await mine(v); await v.wait(1800); v.say(await v.read());
};
// Lifts, carries, drops and taps at every sort of moment, and watches every man and shadow.
const cuts = async (v) => v.say(await v.page.evaluate(async () => {
  const D = () => globalThis.repertoire.peek(); let seed = 23; const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647, nap = (ms) => new Promise((done) => { setTimeout(done, ms); });
  const fire = (type, x, y) => { const el = type === "pointerdown" ? document.elementFromPoint(x, y) || document.body : document.body; el.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, isPrimary: true, pointerId: 5, clientX: x, clientY: y, pointerType: "mouse", button: 0 })); };
  const jumps = [], errors = []; let was = new Map(), before = 0, frames = 0, late = 0, slow = 0, on = true, played = 0, most = 0; addEventListener("error", (e) => errors.push(e.message));
  (function look(t) {
    const d = D(), held = d.men.held(), board = document.querySelector("#build-board"), box = board.getBoundingClientRect(), s = box.width / 8, now = new Map(), dt = t - before; let out = 0;
    for (const m of d.men.all()) if (m !== held) { // each man where it is drawn, by itself or by its shadow
      const cell = board.querySelector(`[data-square="${m.square}"]`), it = cell.classList.contains("is-away") && d.shadows.get(m.square);
      if (it) { const r = it.el.getBoundingClientRect(); now.set(m.id, [r.x + r.width / 2 - box.x, r.y + r.height / 2 - box.y, Number(getComputedStyle(it.el).opacity), it.to]); out++; } else { const p = d.men.spotOf(m); now.set(m.id, [p.x * s, p.y * s, m.fade.at, "own"]); }
    }
    for (const [k, p] of now) { const q = was.get(k); if (!q) continue; const far = Math.hypot(p[0] - q[0], p[1] - q[1]), n = Math.max(1, dt / 16.7); if (far > (p[3] === "own" && q[3] === "own" ? 60 : 130) * n || Math.abs(p[2] - q[2]) > 0.32 * n) jumps.push({ k, far: Math.round(far), fade: +(p[2] - q[2]).toFixed(2), dt: Math.round(dt), a: q[3], b: p[3] }); }
    if (frames > 2) { if (dt > 34) late++; slow = Math.max(slow, Math.round(dt)); } was = now; before = t; frames++; most = Math.max(most, out); if (on) requestAnimationFrame(look);
  })(performance.now());
  let games = 0;
  for (let k = 0; k < 90; k++) {
    const d = D(), box = document.querySelector("#build-board").getBoundingClientRect(), s = box.width / 8, own = d.men.all().filter((m) => !m.black), m = own[Math.floor(rand() * own.length)], x = box.x + m.home.x * s, y = box.y + m.home.y * s, ply = d.chess.history().length;
    fire("pointerdown", x, y); await nap(16); let px = x, py = y;
    for (let h = 0; h < 1 + Math.floor(rand() * 3); h++) { const go = d.chess.moves({ verbose: true }).filter((it) => it.from === m.square), q = go[Math.floor(rand() * go.length)], tx = q ? box.x + ("abcdefgh".indexOf(q.to[0]) + 0.5) * s : box.x + rand() * box.width, ty = q ? box.y + (8.5 - q.to[1]) * s : box.y + rand() * box.width, n = 1 + Math.floor(rand() * 9); for (let j = 1; j <= n; j++) { fire("pointermove", px + (tx - px) * j / n, py + (ty - py) * j / n); await nap(16); } px = tx; py = ty; await nap(rand() * 260); }
    fire(rand() < 0.06 ? "pointercancel" : "pointerup", px, py); await nap(rand() * 700); if (D().chess.history().length > ply) played++; if (D().chess.history().length < ply) games++;
  }
  await nap(4000); on = false; const d = D(), off = d.men.all().filter((m) => Math.hypot(m.x.at, m.y.at) > 0.03 || m.fade.at < 0.99).length;
  return { errors, jumps: jumps.slice(0, 6), count: jumps.length, frames, late, slow, off, left: document.querySelectorAll(".is-away, .setup .is-out").length, most, played, games, ghosts: document.querySelectorAll(".drag-ghost").length, moves: d.chess.history().join(" ").slice(0, 200) };
}));
const odd = async (v) => { await v.wait(400); for (const p of ["f2 f3", "e1 f2", "d1 e1", "h2 h4", "h1 h3"]) { await carry(v, p, { label: p.replace(" ", ""), rest: 700 }); await v.wait(300); await mine(v); await v.wait(900); v.say(await v.read()); } await v.shot("end"); };
// How soon the setup answers, and what a frame costs, with the processor slowed down.
const lag = (slow) => async (v) => {
  const cdp = CH ? await v.page.context().newCDPSession(v.page) : null;
  if (cdp && slow > 1) await cdp.send("Emulation.setCPUThrottlingRate", { rate: slow });
  await v.page.evaluate(() => {
    const L = (globalThis.LAG = { on: false, from: 0, first: 0, last: 0, was: "", list: [] });
    const look = () => { let out = ""; for (const el of document.querySelectorAll(".setup span")) { const c = getComputedStyle(el); if (c.visibility === "hidden" || Number(c.opacity) < 0.02 || !el.offsetWidth) continue; const r = el.getBoundingClientRect(); out += `${Math.round(r.x)},${Math.round(r.y)},${Math.round(c.opacity * 20)};`; } return out; };
    L.go = () => { Object.assign(L, { on: true, from: 0, first: 0, last: 0, was: look() }); };
    L.end = () => { L.on = false; return { first: L.first && Math.round(L.first - L.from), settled: L.last && Math.round(L.last - L.from) }; };
    addEventListener("pointermove", () => { if (L.on && !L.from) L.from = performance.now(); }, true);
    const real = globalThis.requestAnimationFrame.bind(globalThis);
    (function frame() { if (L.on && L.from) { const is = look(); if (is !== L.was) { L.was = is; L.last = performance.now(); L.first ||= L.last; } } real(frame); })();
  });
  const res = [];
  for (const path of ["e2 e3 e4", "g1 h3 e2 f3", "f1 e2 d3 c4", "d2 d4 d3", "b1 a3 c3"]) {
    const [from, ...over] = path.split(" "), a = await v.at(from); await v.down(a); await v.to({ x: a.x + 4, y: a.y - 4 }); await v.wait(30);
    for (const sq of over) { const b = await v.at(sq); await v.page.evaluate(() => LAG.go()); await v.to(b); await v.wait(1100); res.push({ at: from + sq, ...(await v.page.evaluate(() => LAG.end())), setup: (await v.read()).setup }); }
    await v.page.evaluate(() => { const L = LAG; L.go(); L.from = performance.now(); }); await v.up(await v.at(over.at(-1))); await v.wait(1500); const gone = await v.page.evaluate(() => LAG.end()); res.push({ at: "let go", gone: gone.settled });
    await v.page.waitForFunction(() => globalThis.repertoire.peek().chess.turn() === "w", null, { timeout: 15000 }).catch(() => {});
  }
  v.say({ res });
};
const cost = (slow, bare) => async (v) => {
  if (bare) await v.page.addStyleTag({ content: ".setup{display:none}.is-away .piece{visibility:visible!important}" });
  const cdp = CH ? await v.page.context().newCDPSession(v.page) : null;
  await v.wait(300);
  for (const p of ["e2 e4", "g1 f3"]) { await v.drag(p); await mine(v); }
  if (cdp) { await cdp.send("Performance.enable"); if (slow > 1) await cdp.send("Emulation.setCPUThrottlingRate", { rate: slow }); }
  const meter = async () => (cdp ? Object.fromEntries((await cdp.send("Performance.getMetrics")).metrics.map(({ name, value }) => [name, value])) : {});
  const box = await v.page.locator("#build-board").boundingBox(), s = box.width / 8;
  await v.page.evaluate(() => { const F = (globalThis.FR = { gaps: [], t: 0 }); (function f(t) { if (F.t) F.gaps.push(t - F.t); F.t = t; if (!F.end) requestAnimationFrame(f); })(performance.now()); });
  const legal = await v.page.evaluate(() => globalThis.repertoire.peek().chess.moves({ verbose: true }).filter((m) => m.from === "f1").map((m) => m.to)), end = legal.at(-1);
  await v.down(await v.at("f1")); await v.wait(20);
  const js0 = await v.page.evaluate(() => ({ js: globalThis.JS.sum, n: globalThis.JS.n })), m0 = await meter(), t0 = Date.now(); let moves = 0;
  while (Date.now() - t0 < 4000) { const u = (Date.now() - t0) / 1000; await v.to({ x: box.x + s * (4 + 3 * Math.cos(u * 5)), y: box.y + s * (4.5 + 2.6 * Math.sin(u * 7)) }); moves++; await v.wait(6); }
  const m1 = await meter(), out = await v.page.evaluate(() => { const g = FR.gaps.slice(2), J = globalThis.JS; return { frames: g.length, over25: g.filter((x) => x > 25).length, over50: g.filter((x) => x > 50).length, worst: Math.round(Math.max(...g)), js: J.sum, n: J.n, most: J.most }; });
  v.say({ slow, moves, frames: out.frames, over25: out.over25, over50: out.over50, worst: out.worst, jsPerFrame: +((out.js - js0.js) / out.frames).toFixed(3), jsMost: +out.most.toFixed(1), script: m1.ScriptDuration && +((m1.ScriptDuration - m0.ScriptDuration) * 1000 / out.frames).toFixed(2), task: m1.TaskDuration && +((m1.TaskDuration - m0.TaskDuration) * 1000 / out.frames).toFixed(2) });
  // A sweep over forty squares in under half a second, to a square it can go to.
  const sq = []; for (let k = 0; k < 40; k++) sq.push({ x: box.x + s * (0.5 + (k * 3) % 8), y: box.y + s * (0.5 + Math.floor(k / 5) % 8) });
  const t1 = Date.now(); for (const p of sq) { await v.to(p); await v.wait(4); } await v.to(await v.at(end)); const swept = Date.now() - t1; await v.wait(1200);
  v.say({ swept, end, shown: (await v.read()).setup, right: await v.page.evaluate((e) => (globalThis.repertoire.peek().plan?.by?.f1?.[e] || []).map((it) => it.piece + it.from + it.to).sort().join(" "), end) }); await v.shot("swept");
  await v.up(await v.at("f1"));
};
// Plays on through the opening, and tells how often another square means another setup.
const deep = async (v) => { for (const p of ["d2 d3 d4", "c1 e3 f4", "e2 e4 e3", "g1 h3 f3", "f1 e2 d3", "b1 c3 d2", "a2 a4 a3"]) { await carry(v, p, { label: p.replaceAll(" ", ""), rest: 500 }); await mine(v); await v.wait(300); } await v.shot("end"); };
const spy = { context: {}, watch: true };
// Goes away and comes back, then starts a repertoire from the game.
const state = (v) => v.page.evaluate(() => { const b = document.querySelector("#build-board"); return { hash: location.hash, army: b.classList.contains("is-army"), away: b.querySelectorAll(".is-away,.is-aloft,.is-lifted").length, bent: [...b.querySelectorAll(".piece")].filter((p) => p.style.transform || p.style.opacity).length, layers: document.querySelectorAll("#view-build .setup, #view-build .rep-tip").length, panels: document.querySelectorAll("#build-empty").length, men: b.querySelectorAll(".piece").length, x: document.documentElement.scrollWidth - innerWidth, y: document.documentElement.scrollHeight - innerHeight, text: document.querySelector("#view-build .panel-body")?.innerText.slice(0, 200) }; });
const trip = async (v) => {
  const go = (name) => v.page.evaluate((n) => { [...document.querySelectorAll(`[data-view="${n}"]`)].find((el) => el.offsetParent)?.click(); }, name);
  await v.wait(1500); await v.shot("open"); v.say(await state(v));
  await go("scout"); await v.wait(1500); await v.shot("scout"); v.say(await state(v)); await go("build"); await v.wait(800); await v.shot("back"); v.say(await state(v));
  await carry(v, "e2 e4", { rest: 300 }); await mine(v); await carry(v, "g1 f3", { rest: 300 }); await mine(v); await v.wait(600); await v.shot("played"); v.say(await v.read());
  await v.page.locator('[data-testid="start-go"]:visible').click(); await v.wait(4500); await v.shot("started"); v.say(await state(v)); v.say({ started: await v.page.evaluate(() => document.body.innerText.slice(0, 400)) });
  await go("build"); await v.wait(1500); await v.shot("its-page"); v.say(await state(v));
};
const RUNS = PAGE === "app"
  ? [["phone", "show", show, { video: true }], ["desktop", "show", show, { video: true }], ["phone", "trip", trip], ["desktop", "trip", trip], ["phone", "all", looks], ["tall", "all", looks], ["small", "all", looks], ["desktop", "all", looks], ["laptop", "all", looks], ["tablet", "all", looks], ["landscape", "all", looks], ["phone", "dark", looks, { context: { dark: true } }], ["phone", "cuts", cuts], ["desktop", "cuts", cuts], ["phone", "cost1", cost(1), spy], ["phone", "cost5", cost(5), spy], ["phone", "lag5", lag(5), spy]]
  : [["phone", "cost1", cost(1), spy]];
for (const [kind, name, script, options] of RUNS) await visit(kind, name, script, options); // one at a time: they are timed
await writeFile(`${OUT}/${OLD ? "old" : "log"}.json`, log.map((x) => JSON.stringify(x)).join("\n"));
await browser.close();
process.exit(0);
