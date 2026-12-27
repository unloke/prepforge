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
  // The jumps with a carrot on them, as a visitor would find them: lift each horse and look.
  const treats = async (from) => page.evaluate(({ id }) => { const b = document.querySelector(id).getBoundingClientRect(); return [...document.querySelectorAll(".is-treat")].map((el) => { const r = el.getBoundingClientRect(); return "abcdefgh"[Math.floor(((r.left + r.width / 2 - b.left) / b.width) * 8)] + (8 - Math.floor(((r.top + r.height / 2 - b.top) / b.height) * 8)); }); }, { id, from });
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
    await script({ page, shot, wait, read, at, move, treats, settled, say, kind });
  } catch (e) { say({ error: e.message }); }
  say({ errors });
  await ctx.close();
}

const legal = (fen, right) => { for (const r of [right, "-"]) try { return new Chess(`${fen} w ${r} - 0 1`); } catch { /* next */ } return null; };
// `style(chess, i)` answers { from, to } or "horse" to follow a horse's nose.
const game = (style, { moves = 22, intro = 3400, shots = [] } = {}) => async (v) => {
  const t0 = Date.now();
  await v.wait(intro);
  await v.shot("00-ready");
  for (let i = 0; i < moves; i++) {
    let { fen, right, over, line } = await v.read();
    if (over) break;
    const chess = legal(fen, right);
    if (!chess || !chess.moves().length) break;
    let pick = style(chess, i);
    if (pick === "horse") {
      pick = null;
      for (const horse of chess.findPiece({ type: "n", color: "w" })) {
        const a = await v.at(horse);
        if (VIEW[v.kind].hasTouch) await v.page.touchscreen.tap(a.x, a.y); else { await v.page.mouse.move(a.x, a.y, { steps: 4 }); await v.page.mouse.down(); await v.page.mouse.up(); }
        await v.wait(420);
        const [to] = await v.treats(horse);
        if (shots.includes(i)) await v.shot(`${String(i + 1).padStart(2, "0")}-smell-${horse}`);
        // A second tap puts it down again.
        if (VIEW[v.kind].hasTouch) await v.page.touchscreen.tap(a.x, a.y); else { await v.page.mouse.down(); await v.page.mouse.up(); }
        await v.wait(120);
        if (to) { pick = { from: horse, to }; break; }
      }
      pick ||= quiet(chess, i, true);
    }
    await v.move(pick.from, pick.to, pick);
    if (shots.includes(i)) { await v.wait(420); await v.shot(`${String(i + 1).padStart(2, "0")}-${pick.from}${pick.to}`); await v.wait(700); await v.shot(`${String(i + 1).padStart(2, "0")}-think`); }
    const ms = await v.settled();
    ({ line } = await v.read());
    v.say({ i: i + 1, move: `${chess.get(pick.from)?.type}${pick.from}${pick.to}`, answered: ms, line });
    await v.wait(500);
  }
  const { line, over } = await v.read();
  v.say({ end: line, over, sec: Math.round((Date.now() - t0) / 1000) });
  await v.wait(5200);
  await v.shot("99-end");
  await v.wait(1200);
};
const safeOf = (chess, m) => { const c = new Chess(chess.fen()); c.move(m); const foes = c.attackers(m.to, "b"), least = Math.min(...foes.map((at) => WORTH[c.get(at).type])); return !foes.length || (c.attackers(m.to, "w").length && least >= WORTH[m.piece]) || (m.captured && WORTH[m.captured] >= WORTH[m.piece]); };
const quiet = (chess, i, horses) => { const ms = chess.moves({ verbose: true }), ok = ms.filter((m) => safeOf(chess, m)), pool = ok.length ? ok : ms; const n = pool.filter((m) => m.piece === "n" && m.to[1] > m.from[1] && !/[ah]/.test(m.to[0])); return horses && n.length ? rnd(n) : rnd(pool.filter((m) => /[pnb]/.test(m.piece) && !/[ah]/.test(m.to[0]))) || rnd(pool); };
const OPEN = [["e2", "e4"], ["d2", "d3"], ["f1", "e2"], ["c2", "c3"]];
const STYLES = {
  horses: () => "horse",
  // Plays familiar pawn moves first, then notices the horses.
  beginner: (chess, i) => { const o = OPEN[i]; if (i < 2 && o && chess.moves({ square: o[0], verbose: true }).some((m) => m.to === o[1])) return { from: o[0], to: o[1] }; return rand() < 0.65 ? "horse" : quiet(chess, i, rand() < 0.4); },
  careless: (chess, i) => (rand() < 0.35 ? "horse" : rnd(chess.moves({ verbose: true }).filter((m) => m.piece !== "k")) || rnd(chess.moves({ verbose: true }))),
  pawns: (chess, i) => { const o = OPEN[i]; if (o && chess.moves({ square: o[0], verbose: true }).some((m) => m.to === o[1])) return { from: o[0], to: o[1] }; const ms = chess.moves({ verbose: true }).filter((m) => m.piece !== "n"); return rnd(ms.filter((m) => safeOf(chess, m))) || rnd(ms) || rnd(chess.moves({ verbose: true })); },
};
const intro = async (v) => { for (const ms of [250, 500, 900, 700, 500, 700, 900, 1500]) { await v.wait(ms); await v.shot(`intro-${Math.round((v.t = (v.t || 0) + ms))}`); } };
const look = async (v) => { await v.wait(3200); await v.shot("ready"); const a = await v.at("g1"); await (VIEW[v.kind].hasTouch ? v.page.touchscreen.tap(a.x, a.y) : v.page.mouse.click(a.x, a.y)); await v.wait(400); await v.shot("lifted"); const b = await v.at("f3"); await (VIEW[v.kind].hasTouch ? v.page.touchscreen.tap(b.x, b.y) : v.page.mouse.click(b.x, b.y)); await v.wait(450); await v.shot("landed"); await v.settled(); await v.wait(700); await v.shot("answered"); };
// Takes moves back at awkward moments, then wins and plays again.
const again = async (v) => {
  const press = (which) => v.page.locator(`.view.is-active .first-turns [data-turn="${which}"]:visible`).first().click();
  await v.wait(900); await v.move("g1", "f3"); await v.wait(500); await press("undo"); await v.wait(1500); await v.shot("01-undone");
  await v.move("b1", "c3"); await v.wait(1100); await press("again"); await v.wait(1600); await v.shot("02-restarted");
  await game(STYLES.horses, { intro: 300, moves: 30 })(v);
  await press("again"); await v.wait(2200); await v.shot("99-again"); await v.move("e2", "e4"); await v.settled(); await v.wait(900); await v.shot("99-again-e4");
  v.say({ again: (await v.read()).line });
};
const RUNS = [
  ["desktop", "intro", "scout", intro, { video: false }],
  ["desktop", "horses", "scout", game(STYLES.horses, { shots: [0, 1, 2, 3, 4, 5] })],
  ["desktop", "beginner", "scout", game(STYLES.beginner, { shots: [1, 3, 5] })],
  ["desktop", "careless", "scout", game(STYLES.careless, { moves: 30 }), { seed: 11 }],
  ["desktop", "pawns", "scout", game(STYLES.pawns, { moves: 9 })],
  ["phone", "horses", "scout", game(STYLES.horses, { shots: [0, 1, 2, 3, 4, 5] })],
  ["phone", "beginner", "scout", game(STYLES.beginner, { shots: [2, 4] }), { seed: 23 }],
  ["phone", "careless", "scout", game(STYLES.careless), { seed: 5 }],
  ["small", "look", "scout", look, { video: false }], ["tablet", "look", "scout", look, { video: false }], ["laptop", "look", "scout", look, { video: false }], ["wide", "look", "scout", look, { video: false }], ["landscape", "look", "scout", look, { video: false }],
  ["desktop", "again", "scout", again, { seed: 3 }], ["small", "beginner", "scout", game(STYLES.beginner, { shots: [2, 5] }), { seed: 40 }],
  ["desktop", "teams", "teams", game((c, i) => quiet(c, i, true), { moves: 5 })], ["phone", "teams", "teams", game((c, i) => quiet(c, i, true), { moves: 5 })],
  ["desktop", "dark", "scout", look, { video: false, context: { colorScheme: "dark" } }], ["phone", "still", "scout", look, { video: false, context: { reducedMotion: "reduce" } }],
];
const only = (process.env.ONLY || "").split(",").filter(Boolean);
const mine = RUNS.filter(([kind, name], i) => i % 6 === Number(process.env.SHARD || 0) && (!only.length || only.includes(`${kind}-${name}`)));
await Promise.all([0, 1].map(async (lane) => { for (const [i, [kind, name, page0, script, options]] of mine.entries()) if (i % 2 === lane) await visit(kind, name, page0, script, options); }));
await writeFile(`${OUT}/log.json`, log.map((x) => JSON.stringify(x)).join("\n"));
await browser.close();
