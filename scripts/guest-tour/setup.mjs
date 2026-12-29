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
const RUNS = [["phone", "show", show, { video: true }], ["desktop", "show", show, { video: true }], ["phone", "all", looks], ["phone", "four", looks, { context: { ask: "?most=4&faint=0.5" } }], ["phone", "six", looks, { context: { ask: "?most=6&faint=0.4" } }], ["desktop", "all", looks], ["phone", "dark", looks, { context: { dark: true } }]];
await Promise.all([0, 1].map(async (lane) => { for (const [i, [kind, name, script, options]] of RUNS.entries()) if (i % 2 === lane) await visit(kind, name, script, options); }));
await writeFile(`${OUT}/log.json`, log.map((x) => JSON.stringify(x)).join("\n"));
await browser.close();
process.exit(0);
