// Review tool only (delete before any PR): plays with the Repertoire cards by hand.
import { mkdir, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { chromium, webkit } from "playwright";

const BROWSER = process.env.SMOKE_BROWSER || "chromium", PAGE = process.env.PAGE || "trial", OUT = `out/guest-tour/${BROWSER}-${PAGE}`, CH = BROWSER === "chromium", log = [];
const URL = PAGE === "trial" ? pathToFileURL("out/trial/index.html").href : "http://127.0.0.1:9876/";
await mkdir(OUT, { recursive: true });
const browser = await (CH ? chromium : webkit).launch({ headless: true });
const touchy = { deviceScaleFactor: 2, hasTouch: true, ...(CH ? { isMobile: true } : {}) };
const VIEW = {
  phone: { viewport: { width: 390, height: 664 }, ...touchy }, tall: { viewport: { width: 390, height: 844 }, ...touchy }, small: { viewport: { width: 375, height: 553 }, ...touchy }, android: { viewport: { width: 360, height: 640 }, ...touchy },
  desktop: { viewport: { width: 1280, height: 760 } }, wide: { viewport: { width: 1600, height: 950 } }, laptop: { viewport: { width: 1024, height: 680 } }, tablet: { viewport: { width: 820, height: 1080 }, hasTouch: true }, landscape: { viewport: { width: 750, height: 342 }, hasTouch: true },
};
async function visit(kind, name, script, { video = false, context = {} } = {}) {
  const tag = `${kind}-${name}`, ctx = await browser.newContext({ ...VIEW[kind], colorScheme: context.dark ? "dark" : "light", reducedMotion: context.still ? "reduce" : "no-preference", ...(video && CH ? { recordVideo: { dir: `${OUT}/video/${tag}`, size: VIEW[kind].viewport } } : {}) }), page = await ctx.newPage(), errors = [], t0 = Date.now();
  if (context.alone) await page.addInitScript(() => { globalThis.Worker = class { constructor() { throw new Error("no worker here"); } }; });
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
  const read = () => page.evaluate(() => { const d = globalThis.repertoire.peek(); return { title: document.querySelector("#build-empty .start-title")?.textContent, moves: d.chess.history().join(" "), setup: d.setup.map(({ man, to }) => `${man.piece}${man.square}-${to}`).join(" ") }; });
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
  await carry(v, "d2 d4", { rest: 1000, drop: false }); await v.wait(350); await carry(v, "e2 e4", { rest: 1000 }); await v.wait(300); await mine(v); await v.wait(1300);
  await carry(v, "g1 h3 f3", { rest: 800 }); await v.wait(300); await mine(v); await v.wait(1300); await carry(v, "f1 e2 c4 b5", { rest: 800 }); await v.wait(300); await mine(v); await v.wait(1300); await carry(v, "b1 c3", { rest: 700 }); await v.wait(300); await mine(v); await v.wait(1800); v.say(await v.read());
};
// Lifts, carries, drops and taps at every sort of moment, and watches every man and shadow.
const cuts = async (v) => v.say(await v.page.evaluate(async () => {
  const D = () => globalThis.repertoire.peek(); let seed = 23; const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647, nap = (ms) => new Promise((done) => { setTimeout(done, ms); });
  const fire = (type, x, y) => { const el = type === "pointerdown" ? document.elementFromPoint(x, y) || document.body : document.body; el.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, isPrimary: true, pointerId: 5, clientX: x, clientY: y, pointerType: "mouse", button: 0 })); };
  const jumps = [], errors = []; let was = new Map(), before = 0, frames = 0, late = 0, slow = 0, on = true, played = 0, most = 0; addEventListener("error", (e) => errors.push(e.message));
  (function look(t) {
    const d = D(), held = d.men.held(), s = document.querySelector("#build-board").clientWidth / 8, now = new Map(), dt = t - before;
    for (const m of d.men.all()) if (m !== held) { const p = d.men.spotOf(m); now.set(`m${m.id}`, [p.x * s, p.y * s, m.fade.at]); }
    for (const [m, g] of d.shadows) if (g.el) now.set(`g${m.id}`, [g.x.at * s, g.y.at * s, g.show.at]);
    for (const [k, p] of now) { const q = was.get(k); if (!q) continue; const far = Math.hypot(p[0] - q[0], p[1] - q[1]) * Math.min(1, Math.max(p[2], q[2])), n = Math.max(1, dt / 16.7); if (far > 60 * n || Math.abs(p[2] - q[2]) > 0.32 * n) jumps.push({ k, far: Math.round(far), fade: +(p[2] - q[2]).toFixed(2), dt: Math.round(dt) }); }
    if (frames > 2) { if (dt > 34) late++; slow = Math.max(slow, Math.round(dt)); } was = now; before = t; frames++; most = Math.max(most, d.setup.length); if (on) requestAnimationFrame(look);
  })(performance.now());
  let games = 0;
  for (let k = 0; k < 90; k++) {
    const d = D(), box = document.querySelector("#build-board").getBoundingClientRect(), s = box.width / 8, own = d.men.all().filter((m) => !m.black), m = own[Math.floor(rand() * own.length)], x = box.x + m.home.x * s, y = box.y + m.home.y * s, ply = d.chess.history().length;
    fire("pointerdown", x, y); await nap(16); let px = x, py = y;
    for (let h = 0; h < 1 + Math.floor(rand() * 3); h++) { const go = d.chess.moves({ verbose: true }).filter((it) => it.from === m.square), q = go[Math.floor(rand() * go.length)], tx = q ? box.x + ("abcdefgh".indexOf(q.to[0]) + 0.5) * s : box.x + rand() * box.width, ty = q ? box.y + (8.5 - q.to[1]) * s : box.y + rand() * box.width, n = 1 + Math.floor(rand() * 9); for (let j = 1; j <= n; j++) { fire("pointermove", px + (tx - px) * j / n, py + (ty - py) * j / n); await nap(16); } px = tx; py = ty; await nap(rand() * 260); }
    fire(rand() < 0.06 ? "pointercancel" : "pointerup", px, py); await nap(rand() * 700); if (D().chess.history().length > ply) played++; if (D().chess.history().length < ply) games++;
  }
  await nap(4000); on = false; const d = D(), off = d.men.all().filter((m) => Math.hypot(m.x.at, m.y.at) > 0.03 || m.fade.at < 0.99).length;
  return { errors, jumps: jumps.slice(0, 6), count: jumps.length, frames, late, slow, off, left: document.querySelectorAll(".setup span").length, most, played, games, ghosts: document.querySelectorAll(".drag-ghost").length, moves: d.chess.history().join(" ").slice(0, 200) };
}));
const odd = async (v) => { await v.wait(400); for (const p of ["f2 f3", "e1 f2", "d1 e1", "h2 h4", "h1 h3"]) { await carry(v, p, { label: p.replace(" ", ""), rest: 700 }); await v.wait(300); await mine(v); await v.wait(900); v.say(await v.read()); } await v.shot("end"); };
const RUNS = [["phone", "show", show, { video: true }], ["desktop", "show", show, { video: true }], ["phone", "all", looks], ["phone", "five", looks, { context: { ask: "?most=5" } }], ["phone", "full", looks, { context: { ask: "?pale=1&faint=0.5" } }], ["desktop", "all", looks], ["phone", "dark", looks, { context: { dark: true } }], ["phone", "odd", odd], ["phone", "cuts", cuts], ["desktop", "cuts", cuts]];
await Promise.all([0, 1].map(async (lane) => { for (const [i, [kind, name, script, options]] of RUNS.entries()) if (i % 2 === lane) await visit(kind, name, script, options); }));
await writeFile(`${OUT}/log.json`, log.map((x) => JSON.stringify(x)).join("\n"));
await browser.close();
process.exit(0);
