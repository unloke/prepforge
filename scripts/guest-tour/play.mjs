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

// What White could win at once on each black man, by its own count of exchanges.
const gain = (c, sq) => { const men = (color) => c.attackers(sq, color).map((at) => WORTH[c.get(at).type]).sort((a, b) => a - b); const take = (w, [m, ...rest], foes) => (!m || (m === 99 && foes.length) ? 0 : Math.max(0, w - take(m, foes, rest))); return take(WORTH[c.get(sq).type], men("w"), men("b")); };
const prey = (c) => c.board().flat().filter((m) => m?.color === "b" && m.type !== "k").map((m) => [m.square, gain(c, m.square)]).filter(([, g]) => g > 0);
// `ignored`: attacked men that the reply leaves to be taken, less what it took itself.
const judge = ({ fen, uci, doubt }) => { const c = new Chess(fen), before = prey(c), m = c.move(uci), left = prey(c).map(([sq, g]) => [sq, g - (m.captured ? WORTH[m.captured] : 0)]).filter(([, g]) => g > 0); return { san: m.san, before, left, shownLeft: !!doubt && left.some(([sq]) => sq === doubt.at) }; };

async function visit(kind, name, page0, script, options = {}) {
  seed = options.seed || 7;
  const ctx = await browser.newContext({ ...VIEW[kind], serviceWorkers: "block", ...options.context, ...(VIDEO && options.video !== false ? { recordVideo: { dir: `${OUT}/video/${kind}-${name}`, size: VIEW[kind].viewport } } : {}) });
  if (page0 === "scout") await ctx.addInitScript(WATCH, options.slow || 1);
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
  // Which black man has stepped out, and to where.
  const shadow = () => page.evaluate((id) => { const root = document.querySelector(id), box = root.getBoundingClientRect(), cell = [...root.querySelectorAll(".square.is-aloft")].find((sq) => /[a-z]/.test(sq.dataset.piece || "")), r = cell?.querySelector(".piece").getBoundingClientRect(); return { kind: "", light: cell ? 1 : 0, slip: !!document.querySelector(".ground .crack"), at: r ? cell.dataset.square + "-" + "abcdefgh"[Math.floor(((r.left + r.width / 2 - box.left) / box.width) * 8)] + (8 - Math.floor(((r.top + r.height / 2 - box.top) / box.height) * 8)) : "none" }; }, id);
  // Carries a man over squares with a mouse, or with a finger where the browser can.
  const cdp = VIEW[kind].hasTouch && VIDEO ? await ctx.newCDPSession(page) : null;
  let spot = null;
  const hand = {
    async down(sq) { spot = await at(sq); if (cdp) await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [spot] }); else { await page.mouse.move(spot.x, spot.y, { steps: 14 }); await page.mouse.down(); } },
    async over(sq, steps = 14) { const to = await at(sq), from = spot; if (cdp) for (let i = 1; i <= steps; i++) { await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: from.x + ((to.x - from.x) * i) / steps, y: from.y + ((to.y - from.y) * i) / steps }] }); await wait(14); } else await page.mouse.move(to.x, to.y, { steps }); spot = to; },
    async up() { if (cdp) await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] }); else await page.mouse.up(); },
  };
  // Until it has answered, or the game is over.
  const settled = async () => {
    const black = () => page.evaluate((id) => { const b = document.querySelector(id); return { men: [...b.querySelectorAll(".square")].map((s) => (/[a-z]/.test(s.dataset.piece || "") ? s.dataset.piece : ".")).join(""), busy: !!b.querySelector(".is-aloft"), over: !!document.querySelector(".view.is-active .first-turns.is-over") }; }, id);
    await wait(60);
    const start = Date.now(), before = (await black()).men;
    while (Date.now() - start < 12000) { const now = await black(); if (now.over || (now.men !== before && !now.busy)) return Date.now() - start; await wait(60); }
    return null;
  };
  try {
    await page.goto(`${BASE}/#/${page0}`, { waitUntil: "domcontentloaded" });
    await page.waitForSelector(`${id} .piece`);
    if (page0 === "scout") await page.evaluate(() => { globalThis.scoutLog = []; });
    await script({ page, shot, wait, read, at, move, press, shadow, settled, say, kind, hand, slow: options.slow || 1 });
  } catch (e) { say({ error: e.message }); }
  const told = await page.evaluate(() => globalThis.scoutLog || []).catch(() => []);
  if (told.length) say({ told: told.map((x) => ({ ...x, ...judge(x) })) });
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
          await v.wait(120); const early = await v.shadow(); lit.push(early.light);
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
const tap = async (v, sq) => { const a = await v.at(sq); await v.press(a.x, a.y); };
const look = async (v) => { await v.wait(1700); await v.shot("1-start"); await tap(v, "e2"); await v.wait(900); await v.shot("2-lift"); await tap(v, "e4"); await v.wait(350); await v.shot("3-drop"); await v.wait(1500); await v.shot("4-answered"); await tap(v, "g1"); await v.wait(1900); await v.shot("5-lift"); await tap(v, "f3"); await v.wait(2500); await v.shot("6-answered"); };
const PLANS = {
  king: [["e2", "e4"], ["g1", "f3"], ["d2", "d4"], ["b1", "c3"], ["f1", "c4"], ["f1", "e2"], ["e1", "g1"], ["c1", "e3"], ["c1", "g5"], ["h2", "h3"], ["f1", "e1"]],
  queen: [["d2", "d4"], ["c1", "f4"], ["e2", "e3"], ["g1", "f3"], ["f1", "d3"], ["b1", "c3"], ["b1", "d2"], ["e1", "g1"], ["h2", "h3"], ["c2", "c3"], ["f1", "e1"]],
};
// A visitor who knows nothing of uneasy squares: takes a natural man, carries it over one or two squares, lets go.
// `stay` lets the last square be one that upset the other side, if it met one.
const casual = ({ stay = false, moves = 7, pace = 620, shots = false, plan = null, taps = 99 } = {}) => async (v) => {
  const t0 = Date.now(), kinds = [], felt = []; let upset = 0, early = 0, over20 = 0, quickest = [];
  await v.wait(1200);
  for (let i = 0; i < moves; i++) {
    const { fen, right, over } = await v.read(); if (over) break;
    const chess = legal(fen, right); if (!chess?.moves().length) break;
    const sane = plan && PLANS[plan].find(([a, b]) => chess.moves({ square: a, verbose: true }).some((m) => m.to === b && safeOf(chess, m)));
    const pick = sane ? { from: sane[0], to: sane[1] } : opening(chess, i) || quiet(chess), n = String(i + 1).padStart(2, "0"), before = (await v.read()).men;
    const vias = chess.moves({ square: pick.from, verbose: true }).filter((m) => m.to !== pick.to && safeOf(chess, m) && !(plan && m.piece === "n" && /[ah]|[de]2/.test(m.to))).map((m) => m.to).slice(0, 2);
    let last = pick.to, seen = [];
    if (i >= taps) { const a = await v.at(pick.from), b = await v.at(pick.to); await v.page.touchscreen.tap(a.x, a.y); await v.wait(600); await v.page.touchscreen.tap(b.x, b.y); await v.wait(900); const now = await v.shadow(); felt.push(now.kind || "calm"); seen.push(`tap ${pick.to}>${now.at}(${now.kind})`); vias.length = 0; }
    else { await v.hand.down(pick.from); await v.wait(180); }
    for (const to of i >= taps ? [] : [...vias, pick.to]) {
      await v.hand.over(to); const t = Date.now(); let ms = null;
      while (Date.now() - t < pace) { const now = await v.shadow(); if (now.light && ms === null) ms = Date.now() - t; await v.wait(40); }
      const now = await v.shadow(); seen.push(`${to}>${now.at}${now.slip ? "!" : ""}(${now.kind})`); felt.push(now.kind || "calm"); if (now.kind && Date.now() - t0 < 20000 && !kinds.includes(now.kind)) kinds.push(now.kind); quickest.push(ms);
      if (shots) await v.shot(`${n}-a-${to}-${now.kind}`);
      if (now.slip || (stay && now.kind && /hit|king|pin|fork|clash|torn/.test(now.kind))) { upset++; if (Date.now() - t0 < 20000) early++; if (stay) { await v.wait(900); if (shots) await v.shot(`${n}-b-worry`); last = to; break; } }
    }
    if (i < taps) await v.hand.up();
    if (shots) for (const ms of [150, 250, 300, 300, 300, 300, 400]) { await v.wait(ms); await v.shot(`${n}-c${String(Date.now() - t0).padStart(6, "0")}`); }
    const start = Date.now(); let now;
    while (Date.now() - start < 9000) { now = await v.read(); if (now.over || Object.keys(before).some((sq) => /[a-z]/.test(before[sq]) && now.men[sq] !== before[sq] && !/[A-Z]/.test(now.men[sq]))) break; await v.wait(40); }
    v.say({ i: i + 1, move: `${pick.from}${last}`, answered: Date.now() - start, line: now.line }); v.say({ seen: seen.join(" ") });
    if (Date.now() - t0 < 20000) over20 = i + 1;
    await v.wait(1100);
  }
  v.say({ end: (await v.read()).line, upset, early, kinds: kinds.join("+"), felt: felt.join(" "), movesIn20: over20, ms: quickest.join(",") });
};
// A club player's White: its plan while that is sound, else the engine's move, and
// recaptures. `line` plays given moves instead, while they are legal.
const club = ({ plan = [], line = null, moves = 9, taps = 99, pace = 2600, intro = 1300, hover = false } = {}) => async (v) => {
  const played = [];
  await v.wait(intro);
  for (let i = 0; i < moves; i++) {
    const { fen, right, over } = await v.read(); if (over) break;
    const chess = legal(fen, right); if (!chess?.moves().length) break;
    const legalAll = chess.moves({ verbose: true }), lines = (await v.page.evaluate((f) => globalThis.scoutWeigh(f), chess.fen())) || [], top = lines[0]?.score ?? 0;
    const near = lines.filter(({ score }) => score > top - 0.45), fits = (uci) => near.some((it) => it.uci === uci);
    const uci = line ? (legalAll.some((m) => m.lan === line[i]) ? line[i] : near[0].uci) : plan.find(fits) || near[0]?.uci || legalAll[0].lan;
    const from = uci.slice(0, 2), to = uci.slice(2, 4), before = (await v.read()).men, others = [...new Set(legalAll.filter((m) => m.from === from && m.to !== to && safeOf(chess, m)).map((m) => m.to))].slice(0, i % 2 ? 2 : 1), via = hover ? others : line ? (i ? [] : ["e3"]) : near.map((it) => it.uci).filter((it) => it.startsWith(from) && it !== uci).map((it) => it.slice(2, 4)).slice(0, i % 2 ? 1 : 0);
    if (i >= taps) { const a = await v.at(from), b = await v.at(to); await v.page.touchscreen.tap(a.x, a.y); await v.wait(500); await v.page.touchscreen.tap(b.x, b.y); }
    else { await v.hand.down(from); await v.wait(200); for (const sq of [...via, to]) { await v.hand.over(sq); await v.wait(pace); } await v.hand.up(); }
    const start = Date.now(); let now;
    while (Date.now() - start < 9000) { now = await v.read(); if (now.over || Object.keys(before).some((sq) => /[a-z]/.test(before[sq]) && now.men[sq] !== before[sq] && !/[A-Z]/.test(now.men[sq]))) break; await v.wait(40); }
    played.push(uci); v.say({ i: i + 1, move: uci, answered: Date.now() - start, line: now.line });
    await v.wait(900);
  }
  v.say({ end: (await v.read()).line, played: played.join(" ") });
};
const again = async (v) => {
  const press = (which) => v.page.locator(`.view.is-active .first-turns [data-turn="${which}"]:visible`).first().click();
  await v.wait(600); await v.move("e2", "e4"); await v.wait(200); await press("undo"); await v.wait(1500); await v.shot("01-undone");
  await v.move("g1", "f3"); await v.wait(2500); await press("undo"); await v.wait(1500); await v.move("d2", "d4"); await v.wait(300); await press("again"); await v.wait(1500); await v.shot("02-again");
  await game(STYLES.natural, { intro: 300, moves: 4, quick: true, sweep: 1 })(v);
};
// Each kind of pressure by itself, at a position made for it.
const KINDS = {
  quiet: ["e4 e5 Nf3 Nc6", "f1", "c4"], trade: ["e4 e5 Nf3 Nc6 Bc4 Nf6 d3 d5", "e4", "d5"], keep: ["e4 e5 Nf3 Nc6 d4 exd4", "f3", "d4"], centre: ["e4 e5 Nf3 Nc6", "d2", "d4"], castle: ["e4 e5 Nf3 Nc6 Bc4 Bc5 d3 Nf6", "e1", "g1"], pin: ["d4 d5 c4 e6 Nc3 Nf6", "c1", "g5"], bishop: ["e4 e5 Nf3 Nc6 d4 d5 Nc3 Bb4 Bd3 Bxc3+", "c1", "d2"], first: ["d4 d5", "g1", "f3"], drift: ["e4 e5 Nc3 Nf6 f3 Nc6", "d2", "d3"],
};
const clip = (kind) => async (v) => {
  const [line, from, to] = KINDS[kind];
  await v.wait(900); await v.page.evaluate((sans) => globalThis.scoutReview(sans), line); await v.wait(700);
  await v.hand.down(from); await v.wait(150); await v.hand.over(to);
  for (let k = 0; k < 24; k++) { await v.wait(110); await v.shot(`h${String(k).padStart(2, "0")}`); }
  v.say({ seen: `${kind}: ${JSON.stringify(await v.shadow())}` });
  await v.wait(900); await v.hand.up();
  for (let i = 0; i < 8; i++) { await v.wait(120); await v.shot(`r${i}`); }
  await v.wait(800);
};
// Changes its mind twice by tap, puts the man down with a second tap, then drops one and takes another.
const retap = async (v) => {
  const tap = async (sq) => { const a = await v.at(sq); await v.page.touchscreen.tap(a.x, a.y); }, state = async (label) => { v.say({ seen: `${label}: ${JSON.stringify(await v.shadow())} e4=${(await v.read()).men.e4} hands=${await v.page.locator(".scout-hand").count()}` }); await v.shot(label); };
  await v.wait(1200); await tap("e2"); await v.wait(300); await tap("e3"); await v.wait(450); await state("1-e3"); await tap("e4"); await v.wait(550); await state("2-e4"); await tap("e3"); await v.wait(550); await state("3-e3again"); await tap("e4"); await v.wait(120); await tap("e4"); await v.wait(60); await state("4-down"); await v.wait(1500);
  await tap("g1"); await v.wait(300); await tap("f3"); await v.wait(250); await tap("d2"); await v.wait(500); await state("5-other"); await tap("d4"); await v.wait(600); await state("6-d4"); await v.wait(2500); await state("7-end");
};
// One move frame by frame: picked up, held over its square, let go.
const frames = async (v) => {
  await v.wait(1500); await v.page.evaluate(() => globalThis.scoutReview("e4 e5 Nf3 Nc6")); await v.wait(1500);
  await v.hand.down("f1"); for (let i = 0; i < 3; i++) await v.shot(`a${i}`);
  await v.hand.over("b5", 5); for (let i = 0; i < 13; i++) { await v.shot(`h${String(i).padStart(2, "0")}`); }
  await v.wait(500); await v.hand.up(); for (let i = 0; i < 14; i++) await v.shot(`r${String(i).padStart(2, "0")}`);
};
// Touches the board in the middle of the invitation: the same tap has to count.
const cutIn = async (v) => {
  await v.page.waitForSelector("#first-board-scout .square.is-lifted"); await v.wait(700); await v.shot("1-shown");
  const a = await v.at("d2"); await v.page.touchscreen.tap(a.x, a.y); await v.wait(60); await v.shot("2-tapped");
  v.say({ seen: `selected ${await v.page.locator("#first-board-scout .square.selected").getAttribute("data-square")}` });
  const b = await v.at("d4"); await v.page.touchscreen.tap(b.x, b.y); await v.wait(2500); await v.shot("3-played"); v.say({ seen: `d4=${(await v.read()).men.d4}` });
};
// Whole games without the screen: how often Black gives something up, and whether a deeper look agrees.
const census = (part) => async (v) => {
  await v.wait(6000);
  const t0 = Date.now(), CAP = 230000;
  for (let g = 0; g < 9 && Date.now() - t0 < CAP; g++) {
    const turns = await v.page.evaluate(async ({ seed, left }) => {
      const rand = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; }, { Chess } = await globalThis.scoutChess(), c = new Chess(), turns = [], t0 = performance.now(); let was = null, firm = 0;
      for (let i = 0; i < 9 && !c.isGameOver() && performance.now() - t0 < left; i++) {
        const t1 = performance.now(), lines = await globalThis.scoutWeigh(c.fen()), weighed = performance.now() - t1; if (!lines) break;
        const near = lines.filter(({ score }) => score > lines[0].score - 0.5).slice(0, 5), would = [];
        for (const { uci } of near) { c.move(uci); const p = c.isGameOver() ? null : await globalThis.scoutDecide(c.fen(), was, firm > 1); c.undo(); would.push(p?.worry || 0); }
        const t2 = performance.now(), k = Math.floor(rand() * near.length); c.move(near[k].uci); if (c.isGameOver()) break;
        const plan = await globalThis.scoutDecide(c.fen(), was, firm > 1), fen = c.fen(), white = c.history().at(-1); was = plan.score; firm = plan.worry ? 0 : firm + 1;
        const deep = plan.worry ? await Promise.race([globalThis.scoutDeep(fen).catch(() => null), new Promise((r) => setTimeout(r, 30000, null))]) : null, best = deep?.[0], mine = deep?.find((l) => l.uci === plan.uci);
        turns.push({ white, black: c.move(plan.uci).san, fen, uci: plan.uci, worry: plan.worry, near: near.length, would: would.filter(Boolean).length, deep: deep ? best.score - (mine || deep.at(-1)).score : null, out: !!deep && !mine, weighed: Math.round(weighed), decided: Math.round((t2 - t1 - weighed) / near.length) });
      }
      return turns;
    }, { seed: 11 + part * 100 + g * 17, left: CAP - (Date.now() - t0) });
    v.say({ game: turns.map((t) => ({ ...t, ...judge({ fen: t.fen, uci: t.uci }) })) });
  }
};
// Every grade of crack: hunts for a held move that gives one, then lets go.
const grades = async (v) => {
  const found = {};
  await v.wait(3000);
  for (const line of ["d4 d5 c4 Nf6", "e4 c5 Nf3 d6 d4 cxd4", "e4 e5 Bc4 Bc5 d3 d6", "d4 Nf6 Bf4 e6 e3 d5", "e4 e6 d4 d5 e5 c5", "e4 d5 exd5 Qxd5 Nc3 Qa5", "e4 c6 d4 d5 Nc3 dxe4 Nxe4", "e4 e5 Nf3 Nc6 d4 exd4"]) {
    if (Object.keys(found).length === 3) break;
    await v.page.evaluate((l) => globalThis.scoutReview(l), line); await v.wait(600);
    const chess = new Chess(); for (const san of line.split(" ")) chess.move(san);
    if (chess.turn() === "b") continue;
    const lines = await v.page.evaluate((f) => globalThis.scoutWeigh(f), chess.fen());
    for (const { uci } of lines) {
      const c = new Chess(chess.fen()); c.move(uci);
      const plan = await v.page.evaluate((f) => globalThis.scoutDecide(f), c.fen()), grade = !plan?.worry ? null : plan.worry < 0.5 ? "a" : plan.worry < 0.75 ? "b" : "c";
      if (!grade || found[grade]) continue;
      found[grade] = `${line} ${uci} ${plan.uci} ${plan.worry.toFixed(2)}`;
      await v.hand.down(uci.slice(0, 2)); await v.wait(150); await v.hand.over(uci.slice(2, 4)); await v.wait(1300); await v.shot(`${grade}1`);
      await v.hand.up(); await v.wait(1500); await v.shot(`${grade}2`); break;
    }
  }
  v.say({ seen: JSON.stringify(found) });
};
// Notes on every frame where each man is drawn, how faint and how dark, and says what jumped.
const WATCH = (slow) => {
  const at = {}; globalThis.jumps = []; globalThis.doing = "start"; let last = null, then = 0, pointer = { x: 0, y: 0 }, before = null;
  addEventListener("pointermove", (e) => { pointer = { x: e.clientX, y: e.clientY }; }, true); addEventListener("pointerdown", (e) => { pointer = { x: e.clientX, y: e.clientY }; }, true);
  const look = (now) => {
    const root = document.querySelector("#first-board-scout"), state = globalThis.scoutState?.();
    if (root && state) {
      const box = root.getBoundingClientRect(), unit = box.width / 8, seen = {}, dt = Math.min(64, (now - then)), hand = before ? Math.hypot(pointer.x - before.x, pointer.y - before.y) / unit : 0;
      for (const man of state.men) {
        const el = man.held ? document.querySelector(".drag-ghost .piece") : root.querySelector(`[data-square="${man.square}"] .piece`);
        if (!el) continue;
        const r = el.getBoundingClientRect(), one = seen[man.id] = { x: (r.left + r.width / 2 - box.left) / unit, y: (r.top + r.height / 2 - box.top) / unit, w: r.width / unit, fade: Number(getComputedStyle(el).opacity), dim: parseFloat(el.style.getPropertyValue("--dim") || 0), held: man.held, sq: man.square, p: man.piece }, was = last?.[man.id];
        if (!was) continue;
        const home = { x: "abcdefgh".indexOf(man.square[0]) + 0.5, y: 8.5 - man.square[1] }, far = Math.hypot(one.x - was.x, one.y - was.y), room = 0.12 + dt * 0.065 + dt * 0.009 * Math.hypot(was.x - home.x, was.y - home.y) + (one.held || was.held ? hand * 1.05 + 0.05 : 0);
        if (far > room) globalThis.jumps.push(`${globalThis.doing}: ${man.piece}${man.square} went ${far.toFixed(2)} of ${room.toFixed(2)} dt ${dt.toFixed(1)} held ${was.held}/${one.held}`);
        if (Math.abs(one.fade - was.fade) > 0.12 + dt / 90) globalThis.jumps.push(`${globalThis.doing}: ${man.piece}${man.square} fade ${was.fade}>${one.fade} dt ${dt.toFixed(1)}`);
        if (Math.abs(one.dim - was.dim) > 8 + dt / 2 && !one.held && !was.held) globalThis.jumps.push(`${globalThis.doing}: ${man.piece}${man.square} dim ${was.dim}>${one.dim} dt ${dt.toFixed(1)}`);
      }
      last = seen; before = { ...pointer };
    }
    then = now;
  };
  const raf0 = globalThis.requestAnimationFrame.bind(globalThis), asleep = [], raf = (fn) => raf0((t) => (globalThis.frozen ? asleep.push(fn) : fn(t))),  clock = performance.now.bind(performance);
  globalThis.wake = () => { globalThis.frozen = false; for (const fn of asleep.splice(0)) raf(fn); };
  globalThis.requestAnimationFrame = raf;
  if (slow !== 1) { performance.now = () => clock() * slow; globalThis.requestAnimationFrame = (fn) => raf((t) => fn(t * slow)); }
  let at_ = 0, flip = 0; const probe = document.createElement("i"); probe.style.cssText = "position:fixed;left:-9px;top:0;height:1px;width:1px"; const eye = new ResizeObserver(() => look(at_ * slow)); const loop = (t) => { raf(loop); if (!probe.isConnected && document.body) { document.body.append(probe); eye.observe(probe); } at_ = t; probe.style.width = `${1 + (flip = 1 - flip)}px`; }; raf(loop);
};
const ended = async (v, slow) => {
  await v.page.mouse.up().catch(() => {});
  const turn = v.page.locator('.view.is-active .first-turns [data-turn="again"]:visible').first();
  await v.wait(2600 / slow); if (await turn.count()) await turn.click().catch(() => {});
  await v.wait(2200 / slow);
  const left = await v.page.evaluate(() => { const root = document.querySelector("#first-board-scout").parentElement, s = globalThis.scoutState(); return { fen: s.fen, off: s.men.filter((m) => !m.rest).length, men: s.men.length, on: root.querySelectorAll(".dusk.is-on").length, crack: root.querySelectorAll(".crack").length, legal: root.querySelectorAll(".legal, .selected, .is-aloft, .dragging, .leaving-men .piece").length, ghost: document.querySelectorAll(".drag-ghost").length, styled: [...root.querySelectorAll(".square .piece")].filter((p) => p.style.transform || p.style.opacity || p.style.getPropertyValue("--dim")).length }; });
  const jumps = await v.page.evaluate(() => globalThis.jumps);
  v.say({ left: JSON.stringify(left), jumps: jumps.length, some: jumps.slice(0, 14) });
};
const doing = (v, what) => v.page.evaluate((what) => { globalThis.doing = what; }, what);
const storm = ({ seed: from, acts, wild = false }) => async (v) => {
  let state = from; const rand = (n) => { state = (state * 1103515245 + 12345) % 2147483648; return Math.floor((state / 2147483648) * n); }, slow = v.slow, mouse = !VIEW[v.kind].hasTouch, tap = async (p) => (mouse ? (await v.page.mouse.move(p.x, p.y), await v.page.mouse.down(), await v.page.mouse.up()) : v.page.touchscreen.tap(p.x, p.y));
  await v.wait(900 + rand(1500));
  for (let i = 0; i < acts; i++) {
    const { fen } = await v.page.evaluate(() => globalThis.scoutState()), chess = new Chess(fen), all = chess.turn() === "w" ? chess.moves({ verbose: true }) : [], m = all[rand(all.length)], kind = rand(8);
    if (wild && !rand(3)) {
      const what = ["turn", "sleep", "leave"][rand(3)], size = v.page.viewportSize();
      await doing(v, `${i} ${what} after ${m?.san}`);
      if (m) { await tap(await v.at(m.from)); await v.wait(rand(200)); await tap(await v.at(m.to)); await v.wait(rand(900)); }
      if (what === "turn") { await v.page.setViewportSize(mouse ? { width: 800 + rand(600), height: 700 + rand(300) } : { width: size.height, height: size.width }); await v.wait(rand(900)); }
      else if (what === "sleep") { await v.page.evaluate(() => { globalThis.frozen = true; }); await v.wait(300 + rand(2500)); await v.page.evaluate(() => globalThis.wake()); }
      else { await v.page.evaluate(() => { location.hash = "#/teams"; }); await v.wait(100 + rand(1200)); await v.page.evaluate(() => { location.hash = "#/scout"; }); await v.wait(400 + rand(500)); }
    } else if (m && kind < 3 && mouse) {
      const a = await v.at(m.from), b = await v.at(m.to), c = await v.at("abcdefgh"[rand(8)] + (1 + rand(8)));
      await doing(v, `${i} carry ${m.san} way ${kind}`);
      await v.page.mouse.move(a.x + rand(16) - 8, a.y + rand(16) - 8); await v.page.mouse.down(); await v.page.mouse.move(c.x, c.y, { steps: 3 + rand(8) }); await v.wait(rand(300) / slow);
      if (kind) { await v.page.mouse.move(b.x + rand(20) - 10, b.y + rand(20) - 10, { steps: 3 + rand(8) }); await v.wait(rand(500) / slow); }
      await v.page.mouse.up();
    } else if (m && kind < 6) {
      await doing(v, `${i} tap ${m.san}`);
      await tap(await v.at(m.from)); await v.wait(rand(200) / slow); await tap(await v.at(m.to)); if (!rand(3)) { await v.wait(rand(400) / slow); await tap(await v.at(rand(2) ? m.to : "abcdefgh"[rand(8)] + (1 + rand(4)))); }
    } else {
      const which = rand(6) ? "undo" : "again", button = v.page.locator(`.view.is-active .first-turns [data-turn="${which}"]:visible`).first();
      await doing(v, `${i} ${which}`);
      if (await button.count()) await button.click({ timeout: 2000 }).catch(() => {});
    }
    await v.wait((rand(4) ? rand(500) : rand(1600)) / slow);
  }
  await doing(v, "ending"); await ended(v, slow);
};
// Takes the man that shows itself where it is seen, at every moment of the show.
const invited = async (v) => {
  const slow = v.slow, mouse = !VIEW[v.kind].hasTouch;
  for (const [i, ms] of [0, 120, 260, 380, 520, 800, 1150, 1330, 1450, 1650, 1900].entries()) {
    if (i) { await v.wait(400); await v.page.reload({ waitUntil: "domcontentloaded" }).catch(() => v.page.reload({ waitUntil: "domcontentloaded" })); }
    await v.page.waitForFunction(() => globalThis.scoutState?.().men.some((m) => m.y % 1 < 0.49 && !/[a-z]/.test(m.piece)), null, { timeout: 20000 / slow, polling: "raf" });
    await v.wait(ms / slow);
    const spot = await v.page.evaluate(() => { const r = document.querySelector("#first-board-scout").getBoundingClientRect(), m = globalThis.scoutState().men.filter((it) => !/[a-z]/.test(it.piece)).map((it) => ({ ...it, off: Math.hypot(it.x - "abcdefgh".indexOf(it.square[0]) - 0.5, it.y - 8.5 + Number(it.square[1])) })).sort((a, b) => b.off - a.off)[0]; return { x: r.left + (m.x * r.width) / 8, y: r.top + (m.y * r.height) / 8, m: m.piece + m.square, rest: m.rest }; });
    await doing(v, `taken at ${ms} ${spot.m}`);
    if (mouse) { await v.page.mouse.move(spot.x, spot.y); await v.page.mouse.down(); await v.wait(300 / slow); const held = await v.page.evaluate(() => globalThis.scoutState().men.find((m) => m.held)?.square); await v.page.mouse.move(spot.x + 60, spot.y - 90, { steps: 6 }); await v.wait(200 / slow); await v.page.mouse.move(2, 2, { steps: 4 }); await v.page.mouse.up(); v.say({ seen: `${ms}: ${spot.m} held ${held}` }); }
    else await v.page.touchscreen.tap(spot.x, spot.y);
    await v.wait(900 / slow);
    const jumps = await v.page.evaluate(() => globalThis.jumps.splice(0)), s = await v.page.evaluate(() => { const t = globalThis.scoutState(); return { still: t.still, off: t.men.filter((m) => !m.rest).length }; });
    v.say({ seen: `${ms} ${JSON.stringify(s)}`, some: jumps.slice(0, 5) });
  }
};
// For people to watch: one interruption after another, at a pace that can be followed.
const cuts = async (v) => {
  const { hand, wait } = v, turn = async (which) => { await v.page.locator(`.view.is-active .first-turns [data-turn="${which}"]:visible`).first().click().catch(() => {}); };
  await v.page.waitForFunction(() => globalThis.scoutState?.().men.some((m) => m.y % 1 < 0.4 && !/[a-z]/.test(m.piece)), null, { timeout: 15000, polling: "raf" });
  await wait(700);
  const shown = await v.page.evaluate(() => globalThis.scoutState().men.filter((m) => !/[a-z]/.test(m.piece)).sort((a, b) => Math.abs((b.y % 1) - 0.5) - Math.abs((a.y % 1) - 0.5))[0].square);
  await hand.down(shown); await wait(250); await hand.over(shown[0] + "4", 10); await wait(260); await hand.over(shown[0] + "3", 8); await wait(160); await hand.over(shown[0] + "4", 8); await wait(500);
  await hand.over("h6", 12); await wait(350); await hand.up(); await wait(900);
  await hand.down("e2"); await wait(200); await hand.over("e4", 10); await wait(180); await hand.up(); await wait(260);
  await hand.down("g1"); await hand.over("f3", 8); await wait(700); await hand.over("h3", 8); await wait(400); await hand.over("f3", 8); await wait(150); await hand.up(); await wait(120);
  await turn("undo"); await wait(220); await turn("undo"); await wait(1200);
  for (const [a, b, c] of [["d2", "d4", "d3"], ["b1", "c3", "a3"], ["g1", "f3", "h3"]]) { await v.press(...Object.values(await v.at(a))); await wait(180); await v.press(...Object.values(await v.at(b))); await wait(420); await v.press(...Object.values(await v.at(c))); await wait(350); await v.press(...Object.values(await v.at(b))); await wait(200); await v.press(...Object.values(await v.at(b))); await wait(900); }
  await hand.down("c1"); await hand.over("f4", 10); await wait(300); await hand.up(); await wait(160); await turn("again"); await wait(200);
  await hand.down("c2"); await hand.over("c4", 8); await wait(900); await hand.up(); await wait(2500);
  await doing(v, "ending"); await ended(v, 1);
};
const RUNS = [
  ["desktop", "cuts", "scout", cuts, {}], ["phone", "cuts", "scout", cuts, {}],
  ["desktop", "wild", "scout", storm({ seed: 31, acts: 60, wild: true }), {}], ["phone", "wild", "scout", storm({ seed: 32, acts: 60, wild: true }), {}],
  ["desktop", "storm9", "scout", storm({ seed: 21, acts: 40 }), {}],
  ["desktop", "demo", "scout", club({ plan: ["e2e4", "g1f3", "f1c4", "d2d3", "e1g1", "c2c3", "b1c3", "h2h3", "f1e1", "c1e3"], moves: 9, pace: 1000, intro: 5200, hover: true })],
  ["phone", "demo", "scout", club({ plan: ["d2d4", "c2c4", "b1c3", "g1f3", "c1g5", "e2e3", "f1d3", "e1g1", "h2h3"], moves: 9, taps: 3, pace: 1000, intro: 5200, hover: true })],
  ["desktop", "demo2", "scout", club({ plan: ["d2d4", "g1f3", "c1f4", "e2e3", "f1d3", "e1g1", "c2c3", "b1d2", "h2h3"], moves: 9, pace: 1000, intro: 5200, hover: true })],
  ["phone", "demo2", "scout", club({ plan: ["e2e4", "g1f3", "b1c3", "f1b5", "e1g1", "d2d3", "c1g5", "h2h3", "f1e1"], moves: 9, taps: 3, pace: 1000, intro: 5200, hover: true })],
  ["desktop", "invite", "scout", async (v) => { for (let i = 0; i < 34; i++) { await v.shot(String(i).padStart(2, "0")); await v.wait(60); } }, { video: false }],
  ["phone", "cut", "scout", cutIn, { video: false }],
  ["desktop", "grades", "scout", grades, { video: false }],
  ["desktop", "still", "scout", frames, { video: false }], ["desktop", "still-dark", "scout", frames, { video: false, context: { colorScheme: "dark" } }],
  ...["desktop", "phone"].flatMap((kind) => [[kind, "storm", "scout", storm({ seed: 3, acts: 46 }), {}], [kind, "slow1", "scout", storm({ seed: 5, acts: 60 }), { video: false, slow: 0.25 }], [kind, "slow2", "scout", storm({ seed: 8, acts: 60 }), { video: false, slow: 0.25 }], [kind, "invited", "scout", invited, { video: false, slow: 0.25 }], [kind, "invited-real", "scout", invited, { video: false }]]),
  ...[21, 22, 23, 24, 25, 26].map((seed) => ["desktop", `casual${seed}`, "scout", casual(), { video: false, seed }]),
  ["desktop", "careless", "scout", game(STYLES.careless, { quick: true, moves: 16, sweep: 3 }), { seed: 11 }],
  ["phone", "taps", "scout", game(STYLES.natural, { shots: [1, 2], moves: 7, quick: true })],
  ["phone", "retap", "scout", retap],
  ["small", "look", "scout", look, { video: false }], ["tablet", "look", "scout", look, { video: false }], ["laptop", "look", "scout", look, { video: false }], ["landscape", "look", "scout", look, { video: false }],
  ["desktop", "idle", "scout", async (v) => { for (let i = 0; i < 9; i++) { await v.wait(i ? 180 : 4100); await v.shot(`${i}`); } }, { video: false }],
  ["desktop", "again", "scout", again, { seed: 3 }],
  ["desktop", "teams", "teams", async (v) => { await v.wait(1500); for (const [a, b] of [["e2", "e4"], ["g1", "f3"], ["d2", "d4"], ["b1", "c3"]]) { await v.move(a, b); await v.wait(3500); } await v.shot("99-end"); }],
  ["desktop", "dark", "scout", look, { video: false, context: { colorScheme: "dark" } }], ["phone", "still", "scout", async (v) => { for (let i = 0; i < 22; i++) { await v.shot(`i${String(i).padStart(2, "0")}`); await v.wait(40); } await v.page.evaluate(() => globalThis.scoutReview("e4 e5 Nf3 Nc6")); await v.wait(900); for (const [n, sq] of ["f1", "c4"].entries()) { const a = await v.at(sq); await v.page.touchscreen.tap(a.x, a.y); for (let i = 0; i < (n ? 16 : 4); i++) await v.shot(`${n ? "t" : "s"}${String(i).padStart(2, "0")}`); } }, { video: false, context: { reducedMotion: "reduce" } }],
];
const only = (process.env.ONLY || "").split(",").filter(Boolean);
const mine = RUNS.filter(([kind, name], i) => !(/census[012]/.test(name) && process.env.SMOKE_BROWSER === "webkit") && i % 6 === Number(process.env.SHARD || 0) && (!only.length || only.includes(`${kind}-${name}`)));
await Promise.all([0, 1].map(async (lane) => { for (const [i, [kind, name, page0, script, options]] of mine.entries()) if (i % 2 === lane) await visit(kind, name, page0, script, options); }));
await writeFile(`${OUT}/log.json`, log.map((x) => JSON.stringify(x)).join("\n"));
await browser.close();
