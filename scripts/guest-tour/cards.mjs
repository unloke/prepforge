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
  const read = () => page.evaluate(() => { const all = [...document.querySelectorAll(".rep-card")], nameOf = (el) => el.querySelector("b").textContent, live = all.filter((el) => Number(el.style.opacity) > 0.5); return { title: document.querySelector("#build-empty .start-title")?.textContent, up: live.filter((el) => el.classList.contains("is-ready")).map(nameOf), low: live.filter((el) => el.disabled).map(nameOf), rest: live.filter((el) => !el.disabled && !el.classList.contains("is-ready")).map(nameOf) }; });
  // Throws the card with this name, or the nth of those that may be played.
  const toss = async (which, { ms = 520, tap = false } = {}) => {
    const c = await page.evaluate((w) => { const all = [...document.querySelectorAll(".rep-card")].filter((el) => !el.disabled && Number(el.style.opacity) > 0.5), ups = all.filter((el) => el.classList.contains("is-ready")), pick = typeof w === "string" ? all.find((el) => el.querySelector("b").textContent === w) : ups[Math.min(w, ups.length - 1)]; if (!pick) return null; const r = pick.getBoundingClientRect(), b = document.querySelector("#build-board").getBoundingClientRect(); return { name: pick.querySelector("b").textContent, x: r.x + r.width / 2, y: r.y + r.height * 0.6, to: { x: b.x + b.width / 2, y: b.y + b.width * 0.6 } }; }, which);
    if (!c) { say({ missing: which, ...(await read()) }); return null; }
    if (tap) { await down(c); await wait(50); await up(c); } else await glide(c, c.to, ms);
    return c.name;
  };
  try {
    await page.goto(URL);
    if (PAGE === "app") { await page.waitForFunction(() => !document.querySelector(".app-loading"), null, { timeout: 5000 }).catch(() => {}); await page.waitForTimeout(500); await page.evaluate(() => { document.querySelector('.nav-item[data-view="build"], [data-view="build"]').click(); }); }
    await page.waitForFunction(() => document.querySelectorAll(".rep-card").length >= 5, null, { timeout: 12000 });
    if (video) await page.evaluate(() => { // the recording shows where the finger is
      const dot = document.body.appendChild(document.createElement("i")); dot.style.cssText = "position:fixed;left:0;top:0;width:34px;height:34px;margin:-17px;border-radius:50%;background:rgb(43 58 200/.28);border:2px solid rgb(43 58 200/.6);pointer-events:none;opacity:0;z-index:99;transition:opacity .15s";
      const go = (e) => { dot.style.translate = `${e.clientX}px ${e.clientY}px`; }; addEventListener("pointerdown", (e) => { go(e); dot.style.opacity = 1; }, true); addEventListener("pointermove", go, true); for (const t of ["pointerup", "pointercancel"]) addEventListener(t, () => { dot.style.opacity = 0; }, true);
    });
    await script({ toss, page, shot, wait, drag, glide, down, to, up, at, read, say, touch });
  } catch (e) { say({ error: e.message.slice(0, 300) }); await shot("error").catch(() => {}); }
  say({ errors, asked: [...asked] });
  await ctx.close();
}
const cardsUp = (v, k = 1) => v.page.waitForFunction((n) => document.querySelectorAll(".rep-card.is-ready").length >= n || (document.querySelectorAll(".rep-card").length === 5 && [...document.querySelectorAll(".rep-card")].every((el) => !el.disabled)), k, { timeout: 12000 }).catch(async () => v.say({ stuck: true, ...(await v.read()) }));
const film = (every, count) => async (v) => { for (let i = 0; i < count; i++) { await v.shot("f"); await v.wait(every); } };
const whole = (v) => v.page.waitForFunction(() => { const all = [...document.querySelectorAll(".rep-card")]; return all.length === 5 && all.every((el) => !el.disabled); }, null, { timeout: 12000 });
const OPEN = ["Italian Game", "King's Gambit", "London System", "Queen's Gambit", "Vienna Game"];
// One opening from its card to its end; pick says which of the cards that spring up.
const playOut = async (v, name, pick, { slow = 0, ...how } = {}) => {
  const threw = [await v.toss(name, how)], choices = [];
  for (let i = 0; i < 5; i++) {
    await v.wait(420); await cardsUp(v); await v.wait(500 + slow); const r = await v.read();
    if (r.up.some((it) => OPEN.includes(it)) || !r.up.length) break;
    if (slow) await v.shot("up"); choices.push(r.up.length); threw.push(await v.toss(pick(i), how));
    if (slow) { await v.wait(500); await v.shot("run"); }
  }
  await whole(v).catch(async () => v.say({ late: name, ...(await v.read()) }));
  return { threw, choices };
};
const show = async (v) => {
  await v.wait(5600); await whole(v); await v.wait(250);
  v.say(await playOut(v, "Italian Game", (i) => (i === 1 ? 1 : 0), { ms: 520, slow: 500 }));
  await v.shot("won"); await v.wait(700); await v.toss("Vienna Game", { ms: 520 }); await v.wait(700); await cardsUp(v); await v.wait(1100); await v.shot("next");
};
const steps = async (v) => { await v.wait(300); await v.shot("start"); const t0 = Date.now(); void v.toss("King's Gambit", { ms: 450 }); for (let i = 0; i < 22; i++) { await v.shot(`t${Date.now() - t0}`); await v.wait(90); } };
const looks = async (v) => { await v.wait(700); await v.shot("start"); await v.toss("Queen's Gambit", { tap: true }); await v.wait(500); await cardsUp(v); await v.wait(800); await v.shot("up"); v.say(await v.read()); await v.toss(0, { tap: true }); await v.wait(600); await cardsUp(v); await v.wait(700); await v.toss(0, { tap: true }); await v.wait(5200); await v.shot("won"); v.say(await v.read()); };
const byhand = async (v) => {
  for (const p of ["e2 e4", "g1 f3"]) { await v.drag(p); await v.wait(260); await v.shot(p.replace(" ", "")); await v.wait(1100); v.say({ moved: p, ...(await v.read()) }); }
  await v.wait(900); await cardsUp(v); await v.wait(600); await v.shot("italian"); v.say(await v.read());
  await v.drag("a2 a3"); await v.wait(900); await cardsUp(v); await v.wait(700); await v.shot("off"); v.say({ moved: "a3", ...(await v.read()) });
  for (let i = 0; i < 4; i++) { const threw = await v.toss(i % 2, { tap: true }); const t0 = Date.now(); await v.wait(420); await cardsUp(v); v.say({ threw, ms: Date.now() - t0, ...(await v.read()) }); await v.wait(500); }
  await v.shot("later");
  await v.toss("Vienna Game", { tap: true }); await v.wait(1400); await v.shot("back"); v.say(await v.read());
};
// Every opening to its end, by the nth card each time.
const deep = (nth) => async (v) => {
  await v.wait(500);
  for (const n of OPEN) { v.say(await playOut(v, n, nth, { tap: true })); await v.shot("won"); await v.wait(300); }
};
// Grabs, throws, taps and lets go at every sort of moment.
const cuts = async (v) => v.say(await v.page.evaluate(async () => {
  const D = () => globalThis.repertoire.peek(); let seed = 17; const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647, nap = (ms) => new Promise((done) => { setTimeout(done, ms); });
  const fire = (type, x, y) => { const el = type === "pointerdown" ? document.elementFromPoint(x, y) || document.body : document.body; el.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, isPrimary: true, pointerId: 5, clientX: x, clientY: y, pointerType: "mouse", button: 0 })); };
  const errors = [], jumps = []; let was = new Map(), before = 0, frames = 0, late = 0, slow = 0, on = true, threw = 0, most = 0, won = 0, stage = "";
  addEventListener("error", (e) => errors.push(e.message));
  (function look(t) {
    const dt = t - before, now = new Map(), d = D(), s = d.lie.s / 8, held = d.men.held();
    for (const c of d.hand) if (c.state !== "held") now.set(`c${c.id}`, [c.x.at, c.y.at]);
    for (const m of d.men.all()) if (m !== held) { const p = d.men.spotOf(m); now.set(`m${m.id}`, [p.x * s, p.y * s]); }
    for (const [k, p] of now) { const q = was.get(k), far = q ? Math.hypot(p[0] - q[0], p[1] - q[1]) : 0; if (far > 190 * Math.max(1, dt / 16.7)) jumps.push({ k, far: Math.round(far), dt: Math.round(dt), stage: d.stage }); }
    if (frames > 2) { if (dt > 34) late++; slow = Math.max(slow, Math.round(dt)); }
    if (d.stage === "won" && stage !== "won") won++; stage = d.stage;
    was = now; before = t; frames++; most = Math.max(most, d.hand.length); if (on) requestAnimationFrame(look);
  })(performance.now());
  for (let k = 0; k < 110; k++) {
    const d = D(), all = document.querySelector("#view-build .study").getBoundingClientRect(), bx = d.lie.x + all.x, by = d.lie.y + all.y, s = d.lie.s, r = rand(); let x, y, tx, ty;
    if (r < 0.7) { const ups = d.hand.filter((c) => c.state === "hand" && c.up), list = rand() < 0.8 && ups.length ? ups : d.hand.filter((c) => c.state === "hand"), c = list[Math.floor(rand() * list.length)]; if (!c) { await nap(100); continue; } x = c.x.at + all.x; y = Math.min(c.y.at + all.y, innerHeight - 6); if (rand() < 0.75) { tx = bx + rand() * s; ty = by + rand() * s; threw++; } else { tx = x; ty = y; } }
    else { const own = d.men.all().filter((m) => !m.black), m = own[Math.floor(rand() * own.length)]; x = bx + m.home.x * s / 8; y = by + m.home.y * s / 8; const go = d.chess.moves({ verbose: true }).filter((it) => it.from === m.square), q = go[Math.floor(rand() * go.length)]; tx = q ? bx + ("abcdefgh".indexOf(q.to[0]) + 0.5) * s / 8 : bx + rand() * s; ty = q ? by + (8.5 - q.to[1]) * s / 8 : by + rand() * s; }
    fire("pointerdown", x, y); await nap(16);
    const n = 1 + Math.floor(rand() * 9); if (tx !== x) for (let j = 1; j <= n; j++) { fire("pointermove", x + (tx - x) * j / n, y + (ty - y) * j / n); await nap(16); }
    fire(rand() < 0.06 ? "pointercancel" : "pointerup", tx, ty); await nap(rand() * 900);
  }
  await nap(6000); on = false; const d = D(); let off = 0, wrong = 0;
  for (const m of d.men.all()) { if (d.stage !== "won" && (Math.hypot(m.x.at, m.y.at) > 0.03 || m.fade.at < 0.99)) off++; if (!d.chess.get(m.square)) wrong++; }
  const drawn = [...document.querySelectorAll("#build-board .square")].filter((el) => el.dataset.piece).length;
  return { errors, jumps: jumps.slice(0, 6), count: jumps.length, frames, late, slow, off, wrong, men: d.men.all().length, drawn, ghosts: document.querySelectorAll(".drag-ghost").length, leaving: document.querySelectorAll(".leaving-men span").length, most, threw, won, stage: d.stage, side: d.chess.turn(), cards: d.hand.map((c) => `${c.name}${c.up ? "+" : ""}`) };
}));
// The page beside the others: the way there and back, its buttons, and what it leaves running.
const around = async (v) => {
  await v.wait(900); await v.shot("start"); await v.toss("London System", { tap: true }); await v.wait(1400); await cardsUp(v); await v.wait(600); v.say(await v.read()); await v.shot("up");
  await v.page.evaluate(() => { document.querySelector('[data-view="dashboard"]').click(); }); await v.wait(900); v.say({ left: await v.page.evaluate(() => ({ cards: document.querySelectorAll(".rep-card").length, dealt: !!document.querySelector(".is-dealt") })) });
  await v.page.evaluate(() => { document.querySelector('[data-view="build"]').click(); }); await v.wait(1300); await v.shot("again"); v.say(await v.read());
  await v.toss("Italian Game", { tap: true }); await v.wait(1600); await cardsUp(v); await v.drag("a2 a3"); await v.wait(600); await cardsUp(v); await v.wait(600); v.say({ off: true, ...(await v.read()) }); await v.shot("off");
  await v.page.locator('[data-start="go"]:visible').click(); await v.wait(1500); await v.shot("go"); v.say({ go: await v.page.evaluate(() => [...document.querySelectorAll("dialog[open], [role=dialog]:not([hidden]), .modal")].filter((el) => el.offsetParent !== null || el.open).map((el) => el.textContent.trim().slice(0, 120))) });
};
const RUNS = PAGE === "trial" ? [["phone", "show", show, { video: true }], ["desktop", "show", show, { video: true }], ["phone", "steps", steps], ["phone", "deep", deep(() => 0)], ["desktop", "deep", deep((i) => 1 + (i % 2))], ["phone", "cuts", cuts], ["desktop", "cuts", cuts], ["phone", "byhand", byhand], ["phone", "alone", cuts, { context: { alone: true } }], ["phone", "still", looks, { context: { still: true } }],
  ...["small", "tall", "android", "tablet", "landscape"].map((kind) => [kind, "look", looks]), ["phone", "dark", looks, { context: { dark: true } }]]
  : [["phone", "around", around], ["desktop", "around", around], ["phone", "byhand", byhand], ...["small", "tall", "laptop", "wide", "tablet", "landscape", "desktop"].map((kind) => [kind, "look", looks]), ["phone", "dark", looks, { context: { dark: true } }], ["desktop", "dark", looks, { context: { dark: true } }]];
await Promise.all([0, 1].map(async (lane) => { for (const [i, [kind, name, script, options]] of RUNS.entries()) if (i % 2 === lane) await visit(kind, name, script, options); }));
await writeFile(`${OUT}/log.json`, log.map((x) => JSON.stringify(x)).join("\n"));
await browser.close();
process.exit(0);
