// Review tool only (delete before any PR): plays with the trial page by hand.
import { mkdir, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { chromium, webkit } from "playwright";

const BROWSER = process.env.SMOKE_BROWSER || "chromium", OUT = `out/guest-tour/${BROWSER}`, CH = BROWSER === "chromium", log = [];
const URL = pathToFileURL("scripts/guest-tour/simul/index.html").href;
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
  const at = async (sq) => { const b = await page.evaluate(() => { const { x, y, s } = globalThis.simul.main; return { x, y, s: s / 8 }; }); return { x: b.x + ("abcdefgh".indexOf(sq[0]) + 0.5) * b.s, y: b.y + (8.5 - Number(sq[1])) * b.s }; };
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
  const read = () => page.evaluate(() => { const { tables, main, thinker } = globalThis.simul; return { fresh: globalThis.simul.fresh, brain: thinker.kind(), main: main.i, boards: tables.map((t) => `${t.name || "-"} ${t.ply} ${t.how || ""}`) }; });
  try { await page.goto(URL + (context.query || "")); await page.waitForFunction(() => globalThis.simul); if (video) await page.evaluate(() => { // the recording shows where the finger is
    const dot = document.body.appendChild(document.createElement("i")); dot.style.cssText = "position:fixed;left:0;top:0;width:34px;height:34px;margin:-17px;border-radius:50%;background:rgb(43 58 200/.28);border:2px solid rgb(43 58 200/.6);pointer-events:none;opacity:0;z-index:99;transition:opacity .15s";
    const go = (e) => { dot.style.translate = `${e.clientX}px ${e.clientY}px`; }; addEventListener("pointerdown", (e) => { go(e); dot.style.opacity = 1; }, true); addEventListener("pointermove", go, true); for (const t of ["pointerup", "pointercancel"]) addEventListener(t, () => { dot.style.opacity = 0; }, true);
  }); await script({ page, shot, wait, drag, down, to, up, at, read, say, touch }); } catch (e) { say({ error: e.message.slice(0, 300) }); await shot("error").catch(() => {}); }
  say({ errors });
  await ctx.close();
}
const film = (every, count) => async (v) => { for (let i = 0; i < count; i++) { await v.shot("f"); await v.wait(every); } };
const tell = async (v, what) => { await v.wait(1500); v.say({ after: what, ...(await v.read()) }); };
// A man that may go there now, by square: the first of the wishes that the board in hand allows.
const can = (v, wishes) => v.page.evaluate((list) => { const { main } = globalThis.simul; if (main.side || main.over) return null; Chess.load(main.fen); const all = Chess.legal(), sq = (s) => "abcdefgh"[s & 7] + ((s >> 3) + 1); Chess.weigh({ nodes: 9000 }); const ok = Chess.weigh({ nodes: 9000, margin: 60 }).sound; for (const w of list) if (ok.some((m) => `${sq(m.from)} ${sq(m.to)}` === w)) return w; const best = ok.map((m) => [Chess.natural(m), `${sq(m.from)} ${sq(m.to)}`]).sort((a, b) => b[0] - a[0])[0]; return best ? best[1] : null; }, wishes);
const other = async (v, k) => { const p = await v.page.evaluate((n) => { const { tables, main } = globalThis.simul, t = tables.filter((o) => o !== main).at(n % (tables.length - 1)); return { x: t.x + t.s / 2, y: t.y + t.s / 2 }; }, k); await v.down(p); await v.wait(60); await v.up(p); };
const WANT = ["g1 f3", "f1 c4", "f1 b5", "e1 g1", "d2 d4", "b1 c3", "c1 g5", "c1 f4", "f1 e1", "a1 c1", "d1 e2"];
const show = async (v) => {
  await v.wait(4300); await v.drag("e2 e4", { ms: 1100, hold: 300 }); await v.shot("split"); await v.wait(2300); await v.shot("answers");
  for (let i = 0; i < 9; i++) {
    const path = await can(v, WANT); if (!path) break;
    await v.drag(path, { ms: 1100, hold: 250, let_go: false }); await v.shot(`hold-${path.replace(" ", "")}`); await v.up(await v.at(path.split(" ")[1])); await tell(v, path); await v.shot("after");
    if (i === 2 || i === 5) { await other(v, i === 2 ? 1 : 3); await v.wait(900); await v.shot("swapped"); }
  }
};
const steps = async (v) => { await v.drag("e2 e4", { frames: 8 }); for (let i = 0; i < 6; i++) { await v.shot("go"); await v.wait(110); } await v.wait(1800); await v.drag("g1 f3", { frames: 8 }); for (let i = 0; i < 5; i++) { await v.shot("go"); await v.wait(130); } };
const look = async (v) => { await v.shot("start"); await v.drag("d2 d4", { ms: 500 }); await v.wait(2600); const path = await can(v, WANT); await v.drag(path, { ms: 600, let_go: false }); await v.shot("held"); };
// Plays on by hand, as a visitor would, and counts what goes with the hand and what each step costs.
const count = async (v) => {
  await v.drag("e2 e4", { ms: 300 }); await v.wait(2500); const rows = [];
  for (let i = 0; i < 12; i++) { const path = await can(v, WANT); if (!path) break; const t0 = Date.now(); await v.drag(path, { ms: 420, hold: 60 }); const how = await v.page.evaluate(async () => { const { tables, main } = globalThis.simul, t0 = performance.now(); await new Promise((done) => { const look = () => (tables.some((t) => t.wish) && performance.now() - t0 < 4000 ? requestAnimationFrame(look) : done()); look(); }); const sum = { same: 0, man: 0, own: 0 }; for (const t of tables) if (t !== main && t.how) sum[t.how]++; return { ...sum, waited: Math.round(performance.now() - t0) }; }); rows.push({ path, ...how, ms: Date.now() - t0 }); await v.wait(1500); }
  v.say({ rows });
};
// Grabs, throws, lets go and swaps at every sort of moment: do men jump, do boards and squares end right?
const cuts = async (v) => v.say(await v.page.evaluate(async () => {
  const S = globalThis.simul; let seed = 11; const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647, fire = (type, x, y) => document.body.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 5, clientX: x, clientY: y, pointerType: "mouse" })), nap = (ms) => new Promise((done) => { setTimeout(done, ms); });
  const jumps = []; let was = null, before = 0, frames = 0, late = 0, slow = 0, on = true;
  (function look(t) { const dt = t - before, at = S.tables.flatMap((b) => b.men.map(({ x, y }, i) => ({ x: b.x + x * b.s / 8, y: b.y + y * b.s / 8, i, b }))); if (was) at.forEach((p, k) => { const q = was[k], d = Math.hypot(p.x - q.x, p.y - q.y) / 45; if (!(p.b === S.main && S.held?.man === p.i) && d > 1.8 * Math.max(1, dt / 16.7)) jumps.push({ i: p.i, d: +d.toFixed(2), dt: Math.round(dt) }); }); if (dt > 34) late++; if (frames > 2) slow = Math.max(slow, Math.round(dt)); was = at; before = t; frames++; if (on) requestAnimationFrame(look); })(performance.now());
  for (let k = 0; k < 110; k++) {
    const m = S.main, u = m.s / 8;
    if (S.stage && rand() < 0.2) { const t = S.tables[Math.floor(rand() * S.tables.length)]; fire("pointerdown", t.x + t.s / 2, t.y + t.s / 2); await nap(rand() * 60); fire("pointerup", t.x + t.s / 2, t.y + t.s / 2); await nap(rand() * 400); continue; }
    const alive = m.men.filter((_, i) => i < 16 && m.at[i] >= 0), man = alive[Math.floor(rand() * alive.length)]; let x = m.x + man.x * u, y = m.y + man.y * u; fire("pointerdown", x, y); await nap(20);
    const to = S.held?.to || []; const s = to.length && rand() < 0.8 ? to[Math.floor(rand() * to.length)] : Math.floor(rand() * 64), tx = m.x + ((s & 7) + 0.5) * u, ty = m.y + (7.5 - (s >> 3)) * u, n = 2 + Math.floor(rand() * 9);
    for (let j = 1; j <= n; j++) { fire("pointermove", x + (tx - x) * j / n, y + (ty - y) * j / n); await nap(16); }
    fire(rand() < 0.07 ? "pointercancel" : "pointerup", tx, ty); await nap(rand() * 700);
  }
  await nap(5000); on = false; let off = 0, wrong = 0;
  for (const t of S.tables) { t.men.forEach((man, i) => { const q = t.at[i]; if (q >= 0 && Math.hypot(man.x - (q & 7) - 0.5, man.y - 7.5 + (q >> 3)) > 0.02) off++; }); Chess.load(t.fen); t.at.forEach((q, i) => { if (q >= 0 && !Chess.piece(q)) wrong++; }); }
  return { jumps: jumps.slice(0, 8), count: jumps.length, frames, late, slow, brain: S.thinker.kind(), off, wrong, fresh: S.fresh, plies: S.tables.map((t) => t.ply), waits: S.tables.filter((t) => t.wish || t.due).length, over: S.tables.filter((t) => t.over).length };
}));
const q = (n) => ({ context: { query: `?n=${n}` } });
const alone = { context: { query: "", alone: true } };
const RUNS = [["phone", "alone", cuts, alone], ["phone", "show", show, { video: true }], ["desktop", "show", show, { video: true }], ["phone", "steps", steps], ["desktop", "steps", steps], ["phone", "invite", film(200, 18)], ["phone", "count", count], ["desktop", "count", count], ["phone", "cuts", cuts], ["desktop", "cuts", cuts],
  ...[6, 4].flatMap((n) => [["phone", `n${n}`, look, q(n)], ["phone", `steps${n}`, steps, q(n)]]), ...["tall", "tablet", "landscape"].map((kind) => [kind, "look", look]), ["desktop", "dark", look, { context: { colorScheme: "dark" } }]];
const half = RUNS.filter((_, i) => i % 2 === Number(process.env.SHARD || 0));
for (const [kind, name, script, options] of half) await visit(kind, name, script, options);
await writeFile(`${OUT}/log.json`, log.map((x) => JSON.stringify(x)).join("\n"));
await browser.close();
process.exit(0);
