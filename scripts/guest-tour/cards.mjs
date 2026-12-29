// Review tool only (delete before any PR): plays with the trial page by hand.
import { mkdir, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { chromium, webkit } from "playwright";

const BROWSER = process.env.SMOKE_BROWSER || "chromium", OUT = `out/guest-tour/${BROWSER}`, CH = BROWSER === "chromium", log = [];
const URL = pathToFileURL("scripts/guest-tour/cards/index.html").href;
await mkdir(OUT, { recursive: true });
const browser = await (CH ? chromium : webkit).launch({ headless: true });
const VIEW = {
  phone: { viewport: { width: 390, height: 664 }, deviceScaleFactor: 2, hasTouch: true, ...(CH ? { isMobile: true } : {}) },
  tall: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true, ...(CH ? { isMobile: true } : {}) },
  small: { viewport: { width: 375, height: 553 }, deviceScaleFactor: 2, hasTouch: true, ...(CH ? { isMobile: true } : {}) },
  desktop: { viewport: { width: 1280, height: 760 } }, tablet: { viewport: { width: 820, height: 1080 }, hasTouch: true }, landscape: { viewport: { width: 750, height: 342 }, hasTouch: true },
};
async function visit(kind, name, script, { video = false, context = {} } = {}) {
  const tag = `${kind}-${name}`, ctx = await browser.newContext({ ...VIEW[kind], colorScheme: context.colorScheme, ...(video && CH ? { recordVideo: { dir: `${OUT}/video/${tag}`, size: VIEW[kind].viewport } } : {}) }), page = await ctx.newPage(), errors = [], t0 = Date.now();
  if (context.alone) await page.addInitScript(() => { globalThis.Worker = class { constructor() { throw new Error("no worker here"); } }; });
  page.on("pageerror", (e) => errors.push(e.stack?.slice(0, 300) || e.message));
  page.on("request", (r) => { if (!/^(file|data|blob):/.test(r.url())) errors.push(`asked for ${r.url()}`); });
  const say = (x) => log.push({ v: tag, t: Date.now() - t0, ...x }), wait = (ms) => page.waitForTimeout(ms), touch = VIEW[kind].hasTouch && CH;
  let n = 0;
  const shot = (label) => page.screenshot({ path: `${OUT}/${tag}-${String(n++).padStart(2, "0")}-${label}.jpg`, type: "jpeg", quality: 72, scale: "css" });
  const cdp = touch ? await ctx.newCDPSession(page) : null;
  const at = async (sq) => { const b = await page.evaluate(() => { const { x, y, s } = globalThis.deck.main; return { x, y, s: s / 8 }; }); return { x: b.x + ("abcdefgh".indexOf(sq[0]) + 0.5) * b.s, y: b.y + (8.5 - Number(sq[1])) * b.s }; };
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
  const read = () => page.evaluate(() => { const { pos, hand, stage, thinker } = globalThis.deck; return { name: document.querySelector("#name").textContent, ply: pos.ply, side: pos.side, stage, brain: thinker.kind(), up: hand.filter((c) => c.kind === "move" && c.up).map((c) => c.name), low: hand.filter((c) => c.kind === "move" && !c.up).map((c) => c.name) }; });
  // Throws the card with this name, or the nth that is up; answers with what it was.
  const toss = async (which, { ms = 520, tap = false } = {}) => {
    const c = await page.evaluate((w) => { const D = globalThis.deck, up = D.hand.filter((x) => D.ready(x) && x.state === "hand"), x = typeof w === "string" ? up.find((o) => o.name === w) : up[Math.min(w, up.length - 1)]; return x ? { name: x.name, x: x.x, y: x.y + D.size[1] * 0.15, to: { x: D.main.x + D.main.s / 2, y: D.main.y + D.main.s * 0.6 } } : null; }, which); if (!c) return null;
    await down(c); if (tap) { await wait(50); await up(c); return c.name; }
    const n = Math.max(6, Math.round(ms / 22)), t0 = Date.now(); for (let k = 1; k <= n; k++) { const u = k / n, e = u < 0.5 ? 2 * u * u : 1 - (2 - 2 * u) ** 2 / 2; await to({ x: c.x + (c.to.x - c.x) * e, y: c.y + (c.to.y - c.y) * e }); await wait(Math.max(0, t0 + ms * u - Date.now())); }
    await up(c.to); return c.name;
  };
  try { await page.goto(URL + (context.query || "")); await page.waitForFunction(() => globalThis.deck?.hand.length); if (video) await page.evaluate(() => { // the recording shows where the finger is
    const dot = document.body.appendChild(document.createElement("i")); dot.style.cssText = "position:fixed;left:0;top:0;width:34px;height:34px;margin:-17px;border-radius:50%;background:rgb(43 58 200/.28);border:2px solid rgb(43 58 200/.6);pointer-events:none;opacity:0;z-index:99;transition:opacity .15s";
    const go = (e) => { dot.style.translate = `${e.clientX}px ${e.clientY}px`; }; addEventListener("pointerdown", (e) => { go(e); dot.style.opacity = 1; }, true); addEventListener("pointermove", go, true); for (const t of ["pointerup", "pointercancel"]) addEventListener(t, () => { dot.style.opacity = 0; }, true);
  }); await script({ toss, page, shot, wait, drag, down, to, up, at, read, say, touch }); } catch (e) { say({ error: e.message.slice(0, 300) }); await shot("error").catch(() => {}); }
  say({ errors });
  await ctx.close();
}
const film = (every, count) => async (v) => { for (let i = 0; i < count; i++) { await v.shot("f"); await v.wait(every); } };
const risen = (v) => v.page.waitForFunction(() => { const D = globalThis.deck; return !D.pos.side && !D.run.length && D.stage === "play" && D.hand.some((c) => c.kind === "move" && c.up); }, null, { timeout: 9000 }).catch(() => v.say({ stuck: true }));
const show = async (v) => {
  await v.wait(6000); await v.page.waitForFunction(() => { const D = globalThis.deck; return D.stage === "start" && !D.pos.ply && D.hand.length === 5; }, null, { timeout: 6000 }); await v.wait(300); const names = [await v.toss("Italian Game", { ms: 620 })]; await v.wait(500); await v.shot("runs"); await risen(v); await v.wait(1100); await v.shot("up"); v.say(await v.read());
  for (let i = 0; i < 4; i++) { names.push(await v.toss(i % 2, { ms: 560 })); await risen(v); await v.wait(1200); await v.shot("up"); v.say({ threw: names.at(-1), ...(await v.read()) }); }
};
const steps = async (v) => { await v.shot("start"); const t0 = Date.now(); void v.toss("King's Gambit", { ms: 500 }); for (let i = 0; i < 26; i++) { await v.shot(`t${Date.now() - t0}`); await v.wait(90); } };
const looks = async (v) => { await v.shot("start"); await v.wait(800); await v.toss("Queen's Gambit", { tap: true }); await risen(v); await v.wait(700); await v.shot("up"); v.say(await v.read()); };
const byhand = async (v) => { for (const p of ["e2 e4", "g1 f3", "f1 c4"]) { await v.drag(p, { ms: 420 }); await v.wait(250); await v.shot(p.replace(" ", "")); await v.wait(1100); v.say({ moved: p, ...(await v.read()) }); await v.shot("then"); } await risen(v); const m = await v.page.evaluate(() => { const c = globalThis.deck.hand.find((x) => x.up && x.kind === "move"), q = (s) => "abcdefgh"[s & 7] + ((s >> 3) + 1); return `${q(c.m.from)} ${q(c.m.to)}`; }); await v.drag(m, { ms: 420 }); await v.wait(120); await v.shot("card-flies"); await risen(v); v.say({ moved: m, ...(await v.read()) }); };
// Every opening, a few cards deep: how many real choices, how long a wait, what the cards are called.
const deep = async (v) => { await v.wait(800); const rows = []; for (const n of ["Italian Game", "King's Gambit", "London System", "Queen's Gambit", "Vienna Game"]) { await v.toss(n, { tap: true }); const row = [n]; for (let i = 0; i < 4; i++) { const t0 = Date.now(); await risen(v); await v.wait(350); const r = await v.read(); row.push(`${Date.now() - t0 - 350}ms ${r.up.join(" / ")} (${r.low.join(" / ")})`); await v.toss(i % 3, { tap: true }); } await risen(v); rows.push(row); const p = await v.page.evaluate(() => { const c = globalThis.deck.hand.find((x) => x.kind === "opening" && x.state === "hand"); return { x: c.x, y: Math.min(c.y, innerHeight - 8) }; }); await v.down(p); await v.wait(50); await v.up(p); await v.wait(900); } v.say({ rows }); await v.shot("back"); };
// Grabs, throws, taps and lets go at every sort of moment.
const cuts = async (v) => v.say(await v.page.evaluate(async () => {
  const D = globalThis.deck; let seed = 17; const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647, fire = (type, x, y) => document.body.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 5, clientX: x, clientY: y, pointerType: "mouse" })), nap = (ms) => new Promise((done) => { setTimeout(done, ms); });
  const jumps = []; let was = new Map(), before = 0, frames = 0, late = 0, slow = 0, on = true, threw = 0, most = 0;
  (function look(t) { const dt = t - before, now = new Map(); for (const c of D.hand) now.set(c.id, [c.x, c.y, "card"]); D.men.forEach((m, i) => { if (m.alpha > 0.9) now.set(`m${i}`, [m.x * D.main.s / 8, m.y * D.main.s / 8, "man"]); }); for (const [k, p] of now) { const q = was.get(k); if (!q || k === `m${D.held?.man}` || D.hand.some((c) => c.id === k && c.state === "held")) continue; const d = Math.hypot(p[0] - q[0], p[1] - q[1]); if (d > 95 * Math.max(1, dt / 16.7)) jumps.push({ k, d: Math.round(d) }); } if (frames > 2) { if (dt > 34) late++; slow = Math.max(slow, Math.round(dt)); } was = now; before = t; frames++; most = Math.max(most, D.hand.length); if (on) requestAnimationFrame(look); })(performance.now());
  for (let k = 0; k < 130; k++) {
    const { x: bx, y: by, s } = D.main, r = rand(); let x, y, tx, ty;
    if (r < 0.62) { const list = D.hand.filter((c) => c.state === "hand"), c = list[Math.floor(rand() * list.length)]; if (!c) { await nap(100); continue; } x = c.x; y = Math.min(c.y, innerHeight - 6); if (rand() < 0.75) { tx = bx + rand() * s; ty = by + rand() * s; threw++; } else { tx = x; ty = y; } }
    else { const alive = D.men.filter((_, i) => i < 16 && D.pos.at[i] >= 0), m = alive[Math.floor(rand() * alive.length)]; x = bx + m.x * s / 8; y = by + m.y * s / 8; tx = bx + rand() * s; ty = by + rand() * s; }
    fire("pointerdown", x, y); await nap(16); const to = D.held?.to; if (to?.length && rand() < 0.8) { const q = to[Math.floor(rand() * to.length)]; tx = bx + ((q & 7) + 0.5) * s / 8; ty = by + (7.5 - (q >> 3)) * s / 8; }
    const n = 1 + Math.floor(rand() * 9); if (tx !== x) for (let j = 1; j <= n; j++) { fire("pointermove", x + (tx - x) * j / n, y + (ty - y) * j / n); await nap(16); }
    fire(rand() < 0.06 ? "pointercancel" : "pointerup", tx, ty); await nap(rand() * 800);
  }
  await nap(5000); on = false; let off = 0, wrong = 0; Chess.load(D.pos.fen); D.pos.at.forEach((q, i) => { if (q < 0) return; const m = D.men[i]; if (Math.hypot(m.x - (q & 7) - 0.5, m.y - 7.5 + (q >> 3)) > 0.02 || m.alpha < 0.99) off++; if (!Chess.piece(q)) wrong++; });
  return { jumps: jumps.slice(0, 6), count: jumps.length, frames, late, slow, off, wrong, most, threw, brain: D.thinker.kind(), stage: D.stage, side: D.pos.side, cards: D.hand.map((c) => `${c.name}${c.up ? "+" : ""}`) };
}));
const alone = { context: { query: "", alone: true } };
const RUNS = [["phone", "show", show, { video: true }], ["desktop", "show", show, { video: true }], ["phone", "steps", steps], ["desktop", "steps", steps], ["phone", "invite", film(210, 26)], ["phone", "deep", deep], ["phone", "cuts", cuts], ["desktop", "cuts", cuts], ["phone", "byhand", byhand], ["phone", "alone", cuts, alone],
  ...["small", "tall", "tablet", "landscape", "desktop"].map((kind) => [kind, "look", looks]), ["phone", "dark", looks, { context: { colorScheme: "dark" } }]];
const half = RUNS.filter((_, i) => i % 2 === Number(process.env.SHARD || 0));
for (const [kind, name, script, options] of half) await visit(kind, name, script, options);
await writeFile(`${OUT}/log.json`, log.map((x) => JSON.stringify(x)).join("\n"));
await browser.close();
process.exit(0);
