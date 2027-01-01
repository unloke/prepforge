// Train viewport smoke — fixture-backed (same stack as build smoke).
// Train is Home → Session → Result (#view-train[data-train-screen]). Checks at
// 1440x900 / 1180x900 / 390x844 and two short phones:
//   - Home: the outlook, then one row per job (Due queue, Rehearse, Practice),
//     each Start on screen; nothing due is one quiet line; an empty queue
//     offers its fix and keeps History
//   - Session: Back, the card counter, up next, from a live queue fixture
//   - Result: history, Again keeps the scope, Back returns Home
//   - no horizontal overflow, no page scroll on Home, no console errors
import { checkTrainingHistory } from './training-history.mjs';
import { createServer } from "node:http";
import { checkPhoneBoard } from "./phone-board.mjs";
import { hitAreaSource } from "./hit-area.mjs";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join, extname } from "node:path";

const ROOT = fileURLToPath(new URL("../../..", import.meta.url));
const STATIC_DIR = join(ROOT, "src", "prepforge_chess", "web", "static");
const PORT = Number(process.env.TRAIN_SMOKE_PORT || 8798);
const MIME = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".wasm": "application/wasm", ".json": "application/json; charset=utf-8", ".svg": "image/svg+xml" };

const CARDS = [
  { kind: "due", repertoire_name: "Caro-Kann: Advance", color: "black", targets: [{ node_id: "t1", uci: "c7c6", san: "c6", fen_before: "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1", start_fen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1", run_in: [], hint: {} }] },
  { kind: "weak", repertoire_name: "London System", color: "white", targets: [{ node_id: "t2", uci: "g1f3", san: "Nf3", fen_before: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1", start_fen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1", run_in: [], hint: {} }] },
  { kind: "new", repertoire_name: "Najdorf prep", color: "black", targets: [{ node_id: "t3", uci: "e7e6", san: "e6", fen_before: "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1", start_fen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1", run_in: [], hint: {} }] },
  { kind: "polish", repertoire_name: "Ruy Lopez", color: "white", targets: [{ node_id: "t4", uci: "f1b5", san: "Bb5", fen_before: "rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2", start_fen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1", run_in: [], hint: {} }] },
];

const api = (path) => {
  if (path.startsWith("/api/auth/me")) return { id: "u1", display_name: "T", email: "t@x" };
  if (path.startsWith("/api/auth/providers")) return { google: false };
  if (path.startsWith("/api/csrf")) return { csrf_token: "x" };
  if (path.startsWith("/api/repertoires")) {
    return { repertoires: [
      { id: "rep-1", name: "Caro-Kann: Advance", color: "black", is_active: true, health: { trainable: 10, mastered: 3, weak: 2, due: 4, learning: 1, untrained: 0 } },
      { id: "rep-2", name: "London System", color: "white", is_active: true, health: { trainable: 8, mastered: 5, weak: 1, due: 1, learning: 1, untrained: 0 } },
      { id: "rep-empty", name: "Just started", color: "black", is_active: true, health: { trainable: 0, mastered: 0, weak: 0, due: 0, learning: 0, untrained: 0 } },
    ], shared: [] };
  }
  if (path.startsWith("/api/train/smart/summary")) {
    return { next_session: { cards: 4, weak: 1, due: 1, new: 1, polish: 1, resumed: 0, targets: 6, upcoming: [
      { kind: "weak", repertoire_id: "rep-1", repertoire_name: "Caro-Kann: Advance", color: "black", line: "1.e4 c6 2.d4 d5 3.e5" },
      { kind: "due", repertoire_id: "rep-2", repertoire_name: "London System", color: "white", line: "1.d4 d5 2.Nf3 Nf6" },
      { kind: "new", repertoire_id: "rep-1", repertoire_name: "Caro-Kann: Advance", color: "black", line: "1.e4 c6 2.d4 d5 3.e5 Bf5 4.Nf3" },
    ] }, outlook: { now: 2, today: 3, week: 6, next: null } };
  }
  if (path.startsWith("/api/dashboard")) return { games: 0, repertoires: 2, training_sessions: 0, open_mistakes: 0, due_reviews: 5, due_soon: 1, streak: { current: 3, best: 9, trained_today: false }, recap: {}, recommendations: [] };
  if (path.startsWith("/api/lichess")) return { accounts: [] };
  return {};
};

const server = createServer(async (req, res) => {
  const url = new URL(req.url, "http://x");
  if (url.pathname === "/favicon.ico") { res.writeHead(204); res.end(); return; }
  if (url.pathname.startsWith("/api/")) {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify(api(url.pathname)));
    return;
  }
  let path = url.pathname === "/" ? "/index.html" : url.pathname;
  if (path.startsWith("/static/")) path = path.slice("/static".length);
  try {
    const file = await readFile(join(STATIC_DIR, path));
    res.writeHead(200, { "Content-Type": MIME[extname(path)] || "application/octet-stream" });
    res.end(file);
  } catch { res.writeHead(404); res.end("nope"); }
});
await new Promise((r) => server.listen(PORT, r));

const { chromium } = await import("playwright");
let browser;
for (const channel of ["msedge", "chrome", undefined]) {
  try { browser = await chromium.launch({ headless: true, ...(channel ? { channel } : {}) }); break; }
  catch { /* next */ }
}
if (!browser) { console.error("[train-smoke] no browser"); server.close(); process.exit(2); }

const base = `http://127.0.0.1:${PORT}`;
const failures = [];

async function runViewport(vp) {
  const page = await browser.newPage({ viewport: { width: vp.width, height: vp.height } });
  const consoleErrors = [];
  page.on("console", (m) => { if (m.type() === "error") consoleErrors.push(m.text()); });
  page.on("pageerror", (e) => consoleErrors.push(`pageerror: ${e.message}`));
  const check = (ok, label) => { if (!ok) failures.push(`${vp.name}: ${label}`); };
  const screenOf = (target) => target.evaluate(() => document.getElementById("view-train")?.dataset.trainScreen);

  async function openTrain(target) {
    await target.goto(base, { waitUntil: "domcontentloaded" });
    const nav = target.locator(vp.width > 760 ? '[data-testid="nav-train"]' : '[data-testid="bottom-train"]');
    await nav.click();
    await target.locator('#train-home').waitFor({ state: 'visible' });
    // Home becomes visible before its entry/phone-pane animations finish.
    await target.evaluate(async () => {
      await Promise.all(document.getAnimations().filter((a) => a.effect?.getComputedTiming().iterations !== Infinity)
        .map((a) => a.finished.catch(() => {})));
    });
  }

  // Empty queue: Due's Start becomes the fix, History stays reachable, and a
  // scope with nothing scheduled shows no outlook at all.
  const emptyPage = await browser.newPage({ viewport: { width: vp.width, height: vp.height } });
  try {
    await emptyPage.route("**/api/train/smart/summary**", (route) => route.fulfill({
      status: 200, contentType: "application/json",
      body: JSON.stringify({ next_session: { cards: 0, weak: 0, due: 0, new: 0, polish: 0, resumed: 0, targets: 0 }, outlook: { now: 0, today: 0, week: 0, next: null } }),
    }));
    await openTrain(emptyPage);
    await emptyPage.waitForFunction(() => document.getElementById("start-train")?.dataset.action === "build", null, { timeout: 2500 }).catch(() => {});
    const empty = await emptyPage.evaluate(() => ({
      screen: document.getElementById("view-train").dataset.trainScreen,
      start: document.getElementById("start-train").textContent.trim(),
      meta: document.getElementById("train-due-meta").textContent.trim(),
      outlook: document.getElementById("train-outlook").textContent,
      history: (() => { const el = document.getElementById("train-history-open"); return !!el && el.getClientRects().length > 0; })(),
    }));
    check(empty.screen === "home", `Train opens on Home, got ${empty.screen}`);
    check(empty.start === "Open Repertoire", `an empty queue offers its fix, got ${JSON.stringify(empty.start)}`);
    check(empty.meta === "Nothing due", `an empty queue says so once, got ${JSON.stringify(empty.meta)}`);
    check(empty.outlook === "", "nothing scheduled names no next review");
    check(empty.history, "History stays reachable with nothing to train");
  } finally {
    await emptyPage.close();
  }

  // Nothing to ask now: the day is done, no Start, and when the next review comes.
  const quietPage = await browser.newPage({ viewport: { width: vp.width, height: vp.height } });
  try {
    await quietPage.route("**/api/train/smart/summary**", (route) => route.fulfill({
      status: 200, contentType: "application/json",
      body: JSON.stringify({ next_session: { cards: 1, weak: 0, due: 0, new: 0, polish: 1, resumed: 0, targets: 1, upcoming: [] }, outlook: { now: 0, today: 0, week: 0, next: new Date(Date.now() + 3 * 86400000).toISOString() } }),
    }));
    await openTrain(quietPage);
    await quietPage.waitForFunction(() => document.getElementById("train-outlook").textContent);
    const quiet = await quietPage.evaluate(() => ({
      start: document.getElementById("start-train").getClientRects().length,
      rehearse: document.getElementById("start-rehearse").getClientRects().length,
      text: `${document.getElementById("train-due-meta").textContent} · ${document.getElementById("train-outlook").textContent}`,
    }));
    check(!quiet.start && quiet.rehearse === 1 && quiet.text === "All caught up · Next review in 3 days", `a finished day says so and offers the rehearsal, got ${JSON.stringify(quiet)}`);
    if (process.env.UI_V2_SHOTS) await quietPage.screenshot({ path: join(process.env.UI_V2_SHOTS, `train-clear-${process.env.UI_V2_TAG || "after"}-${vp.name}.png`) });
  } finally {
    await quietPage.close();
  }

  await openTrain(page);
  await page.waitForFunction(() => document.getElementById("train-due-meta").textContent.trim().startsWith("6 "));
  const checkLeftEdge = async (selectors) => {
    const left = await page.evaluate((all) => all.map((sel) => document.querySelector(sel)).filter((el) => el.getClientRects().length)
      .map((el) => Math.round(el.getBoundingClientRect().left + parseFloat(getComputedStyle(el).paddingLeft))), selectors);
    check(left.length && left.every((x) => x === 12), `${selectors.join(" and ")} stand on the phone's 12px gutter, got ${left}`);
  };
  const shot = async (state) => {
    if (process.env.UI_V2_SHOTS) {
      await page.mouse.move(vp.width - 4, vp.height - 4); // park the pointer so the hover-expand rail is collapsed
      await page.waitForTimeout(250);
      await page.screenshot({ path: join(process.env.UI_V2_SHOTS, `train-${state}-${process.env.UI_V2_TAG || "after"}-${vp.name}.png`) });
    }
  };
  const home = await page.evaluate((src) => {
    const box = (el) => (el && el.getClientRects().length ? el.getBoundingClientRect().toJSON() : null);
    const hit = (el) => (el && el.getClientRects().length ? eval(src)(el) : null);
    const bar = box(document.querySelector("#view-train .board-bar"));
    return {
      screen: document.getElementById("view-train").dataset.trainScreen,
      homeHidden: document.getElementById("train-home").hidden,
      meta: document.getElementById("train-due-meta").textContent.trim(),
      starts: ["start-train", "start-rehearse", "start-play"].map((id) => ({ id, text: document.getElementById(id).textContent.trim(), box: box(document.getElementById(id)), hit: hit(document.getElementById(id)) })),
      hint: !!box(document.getElementById("train-hint")),
      back: !!box(document.getElementById("train-back")),
      bar, vh: innerHeight,
      overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      pageScroll: document.documentElement.scrollHeight - innerHeight,
    };
  }, hitAreaSource);
  check(home.screen === "home" && !home.homeHidden, `Train opens on Home, got ${home.screen}`);
  check(home.meta === "6 moves", `the row's line is the session's size, got ${JSON.stringify(home.meta)}`);
  check(home.starts[1].text === "Rehearse", `with two repertoires in scope Rehearse asks which, got ${JSON.stringify(home.starts[1].text)}`);
  check(!home.hint, "Hint exists only in a drill");
  check(!home.back, "Home has no Back");
  // A phone splits Home into two panes, Drill (Due queue, Rehearse) and
  // Practice, so each shows one primary; Practice's Play is checked on its pane.
  const phone = vp.width <= 760;
  const startOnScreen = (start, bar, vh) => {
    const limit = bar && phone ? Math.min(bar.top, vh) : vh;
    check(!!start.box && start.box.bottom <= limit + 1, `${start.id} must be on screen: ${JSON.stringify({ box: start.box, bar, vh })}`);
    // Round 5: a phone draws Start at the 36px control height; its target is
    // the 44px band round it (measured by elementFromPoint in start.hit).
    check(!!start.box && (phone ? start.hit && start.hit.h >= 44 : start.box.height >= 28),
      `${start.id} must be a real target, got ${JSON.stringify({ drawn: start.box?.height, hit: start.hit })}`);
  };
  for (const start of home.starts) {
    if (start.id === "start-play") check(!start.box, "the Drill pane must not show Practice's Play");
    else startOnScreen(start, home.bar, home.vh);
  }
  check(home.overflow <= 0, `no horizontal overflow on Home, got ${home.overflow}px`);
  await shot("home");

  if (phone) {
    // Practice: its tab opens the pane; the opponent is a row of cards, one
    // ringed, and a tap on another card picks it.
    await page.locator('[data-testid="train-tab-play"]').click();
    await page.waitForTimeout(250);
    const practice = await page.evaluate((src) => {
      const box = (el) => (el && el.getClientRects().length ? el.getBoundingClientRect().toJSON() : null);
      const hit = (el) => (el && el.getClientRects().length ? eval(src)(el) : null);
      return {
        pane: document.getElementById("view-train").dataset.trainPane,
        play: { id: "start-play", box: box(document.getElementById("start-play")), hit: hit(document.getElementById("start-play")) },
        drill: !!box(document.getElementById("start-train")),
        cards: [...document.querySelectorAll("#train-bots .train-bot")].map((b) => ({
          book: b.dataset.book, pressed: b.getAttribute("aria-pressed") === "true", disabled: b.disabled, box: box(b),
        })),
        bar: box(document.querySelector("#view-train .board-bar")), vh: innerHeight,
      };
    }, hitAreaSource);
    check(practice.pane === "play" && !practice.drill, `the Practice tab shows only its pane, got ${JSON.stringify({ pane: practice.pane, drill: practice.drill })}`);
    startOnScreen(practice.play, practice.bar, practice.vh);
    check(practice.cards.length === 3 && practice.cards.filter((c) => c.pressed).length === 1,
      `Practice shows the opponents as cards with one picked: ${JSON.stringify(practice.cards)}`);
    check(practice.cards.every((c) => c.box && c.box.height >= 44), `each opponent card is a real target: ${JSON.stringify(practice.cards)}`);
    const other = practice.cards.find((c) => !c.pressed && !c.disabled);
    check(!!other, `another opponent can be picked: ${JSON.stringify(practice.cards)}`);
    if (other) {
      await page.locator(`#train-bots .train-bot[data-book="${other.book}"]`).click();
      await page.waitForTimeout(250);
      const picked = await page.locator('#train-bots .train-bot[aria-pressed="true"]').evaluateAll((els) => els.map((e) => e.dataset.book));
      check(picked.length === 1 && picked[0] === other.book, `a tap on a card picks that opponent, got ${JSON.stringify(picked)}`);
    }
    await shot("practice");
    await page.locator('[data-testid="train-tab-drill"]').click();
    await page.waitForTimeout(250);
  } else {
    // Practice: opponents are native tabs directly in the Practice row.
    await page.locator('[data-testid="train-tab-play"]').click();
    check(!await page.locator("#start-train").isVisible(), "desktop Practice hides Drill");
    check(await page.locator("#start-play").isVisible(), "desktop Practice shows Play");
    const bots = await page.locator("#train-bots .train-bot").evaluateAll((els) =>
      els.map((b) => ({ book: b.dataset.book, pressed: b.getAttribute("aria-pressed") === "true", disabled: b.disabled })));
    check(bots.length === 3 && bots.filter((b) => b.pressed).length === 1,
      `desktop Practice shows all 3 opponent tabs with one picked: ${JSON.stringify(bots)}`);
    const other = bots.find((b) => !b.pressed && !b.disabled);
    check(!!other, `another desktop opponent can be picked: ${JSON.stringify(bots)}`);
    if (other) {
      await page.locator(`#train-bots .train-bot[data-book="${other.book}"]`).click();
      await page.waitForTimeout(200);
      check(await page.locator(`#train-bots .train-bot[data-book="${other.book}"]`).getAttribute("aria-pressed") === "true",
        "clicking a desktop opponent tab picks that opponent");
      await shot("play-picker");
      await page.locator('#train-bots .train-bot[data-book="maia"]').click();
      await page.waitForTimeout(150);
    }
    await page.locator('[data-testid="train-tab-drill"]').click();
  }

  // Session: the Due queue from the fixture, started from Home.
  const startBodies = [];
  const startPayload = (generation) => ({
    session_generation: generation, state_version: 1,
    session_id: "s1", mode: "smart", mixed: true, scope: "all", fresh: true, resumed: false,
    repertoire_id: "rep-1", repertoire_name: "All repertoires", color: "black",
    card_index: 0, total_cards: 4, requeue_gap: 3,
    card_kinds: [
      { key: "weak", label: "Weak spot", title: "Missed more than answered" },
      { key: "due", label: "Due review", title: "Spaced repetition says now" },
      { key: "new", label: "New move", title: "Shown once, then tested" },
      { key: "polish", label: "Extra", title: "Not due yet" },
    ],
    counts: { weak: 1, due: 1, new: 1, polish: 1 },
    health: { trainable: 4, mastered: 0, weak: 1, due: 1, learning: 0, untrained: 2 },
    cards: CARDS,
  });
  await page.route("**/api/train/smart/start", (route) => {
    startBodies.push(route.request().postDataJSON());
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(startPayload(`2026-10-21T07:0${startBodies.length}:00+00:00`)) });
  });
  await page.locator("#start-train").click();
  await page.waitForFunction(() => document.getElementById("train-line-label").textContent.trim() === "0 / 4"
    && !document.getElementById("train-skip").disabled);
  const session = await page.evaluate(() => ({
    screen: document.getElementById("view-train").dataset.trainScreen,
    panel: !document.getElementById("train-progress-panel").hidden,
    count: document.getElementById("train-line-label").textContent.trim(),
    back: document.getElementById("train-back").getClientRects().length > 0,
    homeHidden: document.getElementById("train-home").hidden,
  }));
  check(session.screen === "session" && session.panel && session.homeHidden, `Start opens the Session, got ${JSON.stringify(session)}`);
  check(session.count === "0 / 4", `the counter reads 0 / 4, got ${JSON.stringify(session.count)}`);
  check(session.back, "a Session offers Back");
  await shot("session");
  let sessionBoard = null;
  if (phone) {
    const live = await checkPhoneBoard(page, { view: "view-train", board: "train-board", label: "Train session" });
    sessionBoard = live.got.board;
    await checkLeftEdge(["#train-banner-icon", "#train-line-path"]);
    for (const f of live.fails) check(false, f);
  }
  const startToasts = await page.locator(".notices .notice").allTextContents();
  check(!startToasts.some((t) => /Queue ready|Resumed queue/.test(t)), `starting a queue should not toast its size, got ${JSON.stringify(startToasts)}`);

  // Result: play the whole queue. The new move's demonstration is not graded;
  // its line comes back once as a fifth card, the move's first real answer. The
  // count is in moves that are done with: the new one only after that recall.
  const plays = [["c7", "c6", "0 / 4"], ["g1", "f3", "1 / 4"], ["e7", "e6", "2 / 4"], ["f1", "b5", "2 / 4"], ["e7", "e6", "3 / 4"]];
  for (const [index, [from, to, label]] of plays.entries()) {
    await page.waitForFunction(([label, from]) => document.getElementById("train-line-label").textContent.trim() === label
      && !document.getElementById("train-skip").disabled
      && ["move", "teach"].includes(document.getElementById("train-banner").dataset.state)
      && document.querySelector(`#train-board .square[data-square="${from}"]`)?.dataset.piece, [label, from]);
    await page.evaluate(([from, to]) => {
      document.querySelector(`#train-board .square[data-square="${from}"]`).click();
      document.querySelector(`#train-board .square[data-square="${to}"]`).click();
    }, [from, to]);
    // The next card is up when it asks; the last one ends the run.
    if (index === plays.length - 1) {
      await page.waitForFunction(() => document.getElementById("view-train").dataset.trainScreen === "result");
    }
  }
  check(await screenOf(page) === "result", "finishing the last card shows the Result");
  check(await page.locator("#train-recent").evaluate((el) => el.hidden), "Recent never lists the run on the card (a first run has none before it)");
  await shot("result");
  if (phone) {
    const done = await checkPhoneBoard(page, { view: "view-train", board: "train-board", label: "Train result" });
    check(JSON.stringify(done.got.board) === JSON.stringify(sessionBoard),
      `Train Session → Result must keep the exact phone board rect: ${JSON.stringify({ sessionBoard, result: done.got.board })}`);
    for (const f of done.fails) check(false, f);
    await checkLeftEdge(["#train-head-mode", "#train-summary .train-summary-title"]);
  }
  await checkTrainingHistory(page, check, shot);
  const restarted = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/train/smart/start" && r.request().method() === "POST");
  await page.locator("#train-summary-next").click();
  await restarted;
  await page.waitForFunction(() => document.getElementById("train-line-label").textContent.trim() === "0 / 4"
    && !document.getElementById("train-skip").disabled);
  const first = startBodies[0] || {};
  const restart = startBodies[startBodies.length - 1] || {};
  check(startBodies.length >= 2, `Next round should post a start, got ${JSON.stringify(startBodies)}`);
  check(restart.mixed === first.mixed && restart.repertoire_id === first.repertoire_id,
    `Next round keeps the finished queue's scope, got ${JSON.stringify({ first, restart })}`);
  check(await screenOf(page) === "session", "Next round opens the next Session");
  await page.locator("#train-back").click();
  await page.waitForFunction(() => document.getElementById("view-train").dataset.trainScreen === "home");
  check(await screenOf(page) === "home", "Back returns Home");
  check(await page.locator("#train-summary").evaluate((el) => el.hidden), "Home clears the Result");
  const homeAgain = await page.evaluate(() => document.documentElement.scrollHeight - innerHeight);
  check(homeAgain <= 0 || vp.width <= 760, `Home must not scroll the page, got ${homeAgain}px over`);

  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  check(overflow <= 0, `horizontal overflow of ${overflow}px`);
  const realErrors = consoleErrors.filter((t) => !/Failed to load resource|favicon/.test(t));
  check(realErrors.length === 0, `console errors: ${realErrors.join(" | ")}`);
  await page.close();
}

try {
  for (const vp of [
    { name: "desktop-1440", width: 1440, height: 900 },
    { name: "laptop-1180", width: 1180, height: 900 },
    { name: "mobile-390", width: 390, height: 844 },
    // The short phone is where Start's geometry broke: the full-width board left
    // the setup panel 146px and put Start under the bar. It needs its own run.
    { name: "phone-430x740", width: 430, height: 740 },
    { name: "phone-390x660", width: 390, height: 660 },
  ].filter((vp) => !process.env.UI_V2_VIEWPORTS || process.env.UI_V2_VIEWPORTS.split(",").includes(vp.name))) await runViewport(vp);
} finally {
  await browser.close();
  server.close();
}
if (failures.length) {
  console.error("[train-smoke] FAIL");
  for (const f of failures) console.error(`  - ${f}`);
  process.exit(1);
}
console.log("[train-smoke] ok — every viewport renders Train Home, a live Session and its Result from fixture state, with every Start on screen, no overflow and no console errors.");
