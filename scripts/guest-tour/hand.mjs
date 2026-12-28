// Review tool only (delete before any PR): plays with the trial page by hand.
import { mkdir, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { chromium, webkit } from "playwright";

const BROWSER = process.env.SMOKE_BROWSER || "chromium", OUT = `out/guest-tour/${BROWSER}`, CH = BROWSER === "chromium", log = [];
const URL = pathToFileURL("scripts/guest-tour/hand/index.html").href;
await mkdir(OUT, { recursive: true });
const browser = await (CH ? chromium : webkit).launch({ headless: true });
const VIEW = {
  phone: { viewport: { width: 390, height: 664 }, deviceScaleFactor: 2, hasTouch: true, ...(CH ? { isMobile: true } : {}) },
  tall: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true, ...(CH ? { isMobile: true } : {}) },
  small: { viewport: { width: 375, height: 553 }, deviceScaleFactor: 2, hasTouch: true, ...(CH ? { isMobile: true } : {}) },
  desktop: { viewport: { width: 1280, height: 760 } }, tablet: { viewport: { width: 820, height: 1080 }, hasTouch: true }, landscape: { viewport: { width: 750, height: 342 }, hasTouch: true },
};
async function visit(kind, name, script, { video = false, context = {} } = {}) {
  const tag = `${kind}-${name}`, ctx = await browser.newContext({ ...VIEW[kind], ...context, ...(video && CH ? { recordVideo: { dir: `${OUT}/video/${tag}`, size: VIEW[kind].viewport } } : {}) }), page = await ctx.newPage(), errors = [], t0 = Date.now();
  page.on("pageerror", (e) => errors.push(e.stack?.slice(0, 300) || e.message));
  page.on("request", (r) => { if (!/^(file|data|blob):/.test(r.url())) errors.push(`asked for ${r.url()}`); });
  const say = (x) => log.push({ v: tag, t: Date.now() - t0, ...x }), wait = (ms) => page.waitForTimeout(ms), touch = VIEW[kind].hasTouch && CH;
  let n = 0;
  const shot = (label) => page.screenshot({ path: `${OUT}/${tag}-${String(n++).padStart(2, "0")}-${label}.jpg`, type: "jpeg", quality: 72, scale: "css" });
  const cdp = touch ? await ctx.newCDPSession(page) : null;
  const at = async (sq) => { const b = await page.locator("#board").boundingBox(), s = b.width / 8; return { x: b.x + ("abcdefgh".indexOf(sq[0]) + 0.5) * s, y: b.y + (8.5 - Number(sq[1])) * s }; };
  const send = (type, p) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x: p.x, y: p.y, id: 1 }] });
  const down = async (p) => { if (touch) return send("touchStart", p); await page.mouse.move(p.x, p.y); await page.mouse.down(); };
  const to = async (p) => (touch ? send("touchMove", p) : page.mouse.move(p.x, p.y));
  const up = async (p) => (touch ? send("touchEnd", p) : page.mouse.up());
  // Draws a man over squares, `ms` for each leg, letting go at the end.
  const drag = async (path, { ms = 900, hold = 150, frames = 0, let_go = true } = {}) => {
    const points = await Promise.all(path.split(" ").map((sq) => (sq.includes(",") ? { x: Number(sq.split(",")[0]), y: Number(sq.split(",")[1]) } : at(sq))));
    await down(points[0]); await wait(90);
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1], b = points[i], count = frames || Math.max(6, Math.round(ms / 22)), start = Date.now();
      for (let k = 1; k <= count; k++) { const u = k / count, e = u < 0.5 ? 2 * u * u : 1 - (2 - 2 * u) ** 2 / 2; await to({ x: a.x + (b.x - a.x) * e, y: a.y + (b.y - a.y) * e }); if (frames) await shot(`${path.replace(/[ ,.]/g, "")}`); else await wait(Math.max(0, start + ms * u - Date.now())); }
      await wait(hold);
    }
    if (let_go) await up(points.at(-1));
  };
  const read = () => page.evaluate(() => { const h = globalThis.hand; return { n: h.now.n, k: h.now.k, goal: h.goal.n, line: ((n) => { const l = []; for (; n > 0; n = h.nodes[n].up) l.unshift(h.nodes[n].san); return l.join(" "); })(h.whole(h.goal)), name: document.querySelector("#name").textContent }; });
  try { await page.goto(URL); await page.waitForFunction(() => globalThis.hand); if (video) await page.evaluate(() => { // the recording shows where the finger is
    const dot = document.body.appendChild(document.createElement("i")); dot.style.cssText = "position:fixed;left:0;top:0;width:34px;height:34px;margin:-17px;border-radius:50%;background:rgb(43 58 200/.28);border:2px solid rgb(43 58 200/.6);pointer-events:none;opacity:0;z-index:99;transition:opacity .15s";
    const go = (e) => { dot.style.translate = `${e.clientX}px ${e.clientY}px`; }; addEventListener("pointerdown", (e) => { go(e); dot.style.opacity = 1; }, true); addEventListener("pointermove", go, true); for (const t of ["pointerup", "pointercancel"]) addEventListener(t, () => { dot.style.opacity = 0; }, true);
  }); await script({ page, shot, wait, drag, down, to, up, at, read, say, touch }); } catch (e) { say({ error: e.message.slice(0, 300) }); await shot("error").catch(() => {}); }
  say({ errors });
  await ctx.close();
}
const film = (every, count) => async (v) => { for (let i = 0; i < count; i++) { await v.shot("f"); await v.wait(every); } };
const tell = async (v, what) => { await v.wait(900); v.say({ after: what, ...(await v.read()) }); };
const show = async (v) => {
  await v.wait(4200);
  for (const [path, ms] of [["g1 f3", 1500], ["f1 b5", 1500], ["b5 e2 b5 a4", 900], ["c7 c5", 1200], ["d2 d4", 1200], ["g7 g6", 1100], ["h2 h4", 1700], ["h4 h2", 1700], ["d1 d2", 1200], ["e7 e6", 1400], ["d1 h5 g4", 1000]]) { await v.drag(path, { ms, hold: 260 }); await tell(v, path); await v.shot(path.replace(/ /g, "")); }
};
const slow = async (v) => { await v.drag("f1 b5", { frames: 14 }); await v.wait(500); await v.shot("let-go"); await v.drag("c7 c5", { frames: 10 }); await v.wait(700); await v.shot("let-go"); };
// Every man to every square it may be drawn to, from many positions: does it get there?
const routes = async (v) => v.say(await v.page.evaluate(async () => {
  const h = globalThis.hand, board = document.querySelector("#board"), b = board.getBoundingClientRect(), px = (x) => b.left + x * b.width / 8, py = (y) => b.top + y * b.height / 8;
  let seed = 7; const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647, fire = (type, x, y) => board.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 5, clientX: px(x), clientY: py(y), pointerType: "mouse" }));
  const calm = () => new Promise((done) => { const look = () => { const g = h.goal; if (g.n === h.now.n && Math.abs(g.k - h.now.k) < 1e-6 && h.men.every((m) => !m.dx && !m.dy && m.lift < 0.02)) done(); else requestAnimationFrame(look); }; look(); });
  let tried = 0, idle = 0; const wrong = [], t0 = performance.now(), stuck = [], long = [];
  while (performance.now() - t0 < 55000) {
    await calm();
    const here = h.whole(h.now), alive = h.men.map((_, i) => i).filter((i) => h.nodes[here].pos[i] >= 0), man = alive[Math.floor(rand() * alive.length)], spots = h.reach(man, here);
    if (!spots.length) { idle++; stuck.push(`${here}:${man}`); h.goal.n = 0; continue; }
    const spot = spots[Math.floor(rand() * spots.length)], from = h.nodes[here].pos[man], a = { x: from % 8 + 0.5, y: 7.5 - (from >> 3) };
    fire("pointerdown", a.x, a.y);
    for (let i = 1; i <= 10; i++) { fire("pointermove", a.x + (spot.x - a.x) * i / 10, a.y + (spot.y - a.y) * i / 10); if (i % 3 === 0) await new Promise(requestAnimationFrame); }
    const t = performance.now(); fire("pointerup", spot.x, spot.y); await calm(); long.push(performance.now() - t); tried++;
    const end = h.nodes[h.whole(h.now)].pos[man];
    if (end !== spot.square && end !== -1 - spot.square) wrong.push({ here, man, want: spot.square, got: end });
  }
  long.sort((x, y) => x - y);
  return { tried, wrong: wrong.length, some: wrong.slice(0, 8), idle, stuck: stuck.slice(0, 8), settleMedian: Math.round(long[long.length >> 1]), settleWorst: Math.round(long.at(-1)) };
}));
// Grabs, throws and lets go at every sort of moment, looking for a man that jumps.
const cuts = (start) => async (v) => v.say(await v.page.evaluate(async (start) => {
  const h = globalThis.hand, board = document.querySelector("#board"), b = board.getBoundingClientRect(); let seed = start; const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const fire = (type, x, y) => board.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 5, clientX: b.left + x * b.width / 8, clientY: b.top + y * b.height / 8, pointerType: "mouse" })), nap = (ms) => new Promise((done) => { setTimeout(done, ms); });
  const jumps = []; let was = null, before = 0, frames = 0, on = true;
  (function look(t) { const spots = h.men.map(({ x, y, gone }) => ({ x, y, gone })), dt = t - before; if (was) spots.forEach((p, i) => { const q = was[i], d = Math.hypot(p.x - q.x, p.y - q.y); if (h.held?.man !== i && !p.gone && !q.gone && d > 1.6 * Math.max(1, dt / 16.7)) jumps.push({ i, d: +d.toFixed(2), dt: Math.round(dt) }); }); was = spots; before = t; frames++; if (on) requestAnimationFrame(look); })(performance.now());
  for (let i = 0; i < 90; i++) {
    const alive = h.men.filter(({ gone }) => !gone), man = alive[Math.floor(rand() * alive.length)]; let { x, y } = man;
    fire("pointerdown", x, y);
    for (let j = 0; j < 1 + rand() * 3; j++) { const tx = rand() * 8, ty = rand() * 8, n = 2 + Math.floor(rand() * 8); for (let k = 1; k <= n; k++) { fire("pointermove", x + (tx - x) * k / n, y + (ty - y) * k / n); await nap(16); } x = tx; y = ty; }
    fire(rand() < 0.1 ? "pointercancel" : "pointerup", x, y);
    await nap(rand() * 500);
  }
  await nap(3000); on = false;
  const end = h.whole(h.now), off = h.men.filter((m, i) => { const s = h.nodes[end].pos[i]; return s >= 0 && Math.hypot(m.x - (s % 8 + 0.5), m.y - (7.5 - (s >> 3))) > 0.02; }).length;
  return { jumps: jumps.slice(0, 8), count: jumps.length, frames, off };
}, start));
// Taps instead of drags, and draws the tree itself.
const taps = async (v) => {
  const tap = async (sq) => { const p = await v.at(sq); await v.down(p); await v.wait(60); await v.up(p); await v.wait(1300); v.say({ tap: sq, ...(await v.read()) }); };
  await v.wait(300);
  for (const sq of ["e2", "e4", "g1", "g1", "c7", "c5", "b8", "e5"]) await tap(sq);
  await v.shot("tapped");
  const t = await v.page.locator("#tree").boundingBox();
  await v.drag(`${t.x + t.width * 0.5},${t.y + 20} ${t.x + t.width * 0.8},${t.y + t.height * 0.7} ${t.x + t.width * 0.15},${t.y + t.height * 0.6}`, { ms: 1200, let_go: false }); await v.shot("tree"); await v.up({ x: 0, y: 0 }); await tell(v, "tree");
};
// Taken at any moment of the showing, does a man go where it is drawn?
const early = async (v) => {
  for (let ms = 300; ms < 5200; ms += 350) {
    await v.page.reload(); await v.page.waitForFunction(() => globalThis.hand); await v.wait(ms);
    const p = await v.at("g1"); await v.down(p); const took = await v.page.evaluate(() => globalThis.hand.held?.man ?? null), f = await v.at("f3");
    for (let i = 1; i <= 12; i++) { await v.to({ x: p.x + (f.x - p.x) * i / 12, y: p.y + (f.y - p.y) * i / 12 }); await v.wait(20); }
    await v.up(f); await v.wait(1300); const { line } = await v.read(); v.say({ early: ms, took, line, good: took === null || line.endsWith("Nf3") });
  }
};
const RUNS = [["phone", "early", early], ["desktop", "early", early], ["phone", "taps", taps], ["desktop", "taps", taps], ["phone", "show", show, { video: true }], ["desktop", "show", show, { video: true }], ["phone", "slow", slow], ["desktop", "slow", slow], ["phone", "invite", film(170, 20)], ["desktop", "routes", routes], ["phone", "cuts1", cuts(11)], ["desktop", "cuts2", cuts(5)],
  ...["tall", "small", "tablet", "landscape"].map((kind) => [kind, "look", async (v) => { await v.shot("start"); await v.drag("d2 d4", { ms: 500, let_go: false }); await v.shot("held"); }]), ["desktop", "dark", async (v) => { await v.drag("b1 c3", { ms: 500, let_go: false }); await v.shot("held"); }, { context: { colorScheme: "dark" } }]];
const half = RUNS.filter((_, i) => i % 2 === Number(process.env.SHARD || 0));
for (const [kind, name, script, options] of half) await visit(kind, name, script, options);
await writeFile(`${OUT}/log.json`, log.map((x) => JSON.stringify(x)).join("\n"));
await browser.close();
process.exit(0);
