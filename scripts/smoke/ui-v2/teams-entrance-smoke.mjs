// Teams entrance smoke: opens Teams straight from its address, at desktop and
// phone sizes, and checks
//   - the five pointers start outside the window and end at their seats, also
//     when the window is resized, a move is played or the page is left on the way
//   - they never jump: each frame continues from the one before
//   - reduced motion seats them at once
//   - the Library's opening, which loads behind the page, neither plays nor
//     sounds until the Library is on screen, and stops when it is left
// Audio may start without a click here, as it may on a site the visitor uses
// often; that is when a board on a hidden page was heard.
// Part of `npm run smoke:ui-v2`. Requires `npm run build` first.
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join, extname } from "node:path";
import { chromium, webkit } from "playwright";

const STATIC_DIR = fileURLToPath(new URL("../../../src/prepforge_chess/web/static", import.meta.url));
const PORT = Number(process.env.TEAMS_ENTRANCE_SMOKE_PORT || 8815);
const MIME = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".wasm": "application/wasm", ".json": "application/json; charset=utf-8", ".svg": "image/svg+xml", ".mp3": "audio/mpeg" };
const server = createServer(async (req, res) => {
  const { pathname } = new URL(req.url, "http://x");
  if (pathname === "/favicon.ico") return void res.writeHead(204).end();
  const path = pathname === "/" ? "/index.html" : pathname.replace(/^\/static\//, "/");
  try {
    const file = await readFile(join(STATIC_DIR, path));
    res.writeHead(200, { "Content-Type": MIME[extname(path)] || "application/octet-stream" }).end(file);
  } catch { res.writeHead(404).end("nope"); }
});
await new Promise((resolve) => server.listen(PORT, resolve));

const safari = process.env.SMOKE_BROWSER === "webkit";
const browser = await (safari ? webkit.launch() : chromium.launch({ args: ["--autoplay-policy=no-user-gesture-required"] }));
const failures = [];
const EMPTY = { games: 0, repertoires: 0, training_sessions: 0, open_mistakes: 0, due_reviews: 0, due_soon: 0, streak: { current: 0, best: 0, trained_today: false }, recap: {}, recommendations: [] };
const answer = (path, signedIn) => {
  if (path === "/api/auth/me") return signedIn ? { id: "u1", display_name: "Smoke Tester", email: "s@x.test" } : {};
  if (path === "/api/auth/providers") return { google: false, password: true };
  if (path === "/api/csrf") return { csrf_token: "x" };
  if (path === "/api/dashboard") return EMPTY;
  if (path === "/api/repertoires") return { repertoires: [], shared: [] };
  if (path === "/api/teams") return { teams: [] };
  if (path === "/api/lichess/accounts") return { accounts: [] };
  return {};
};

// Every cue that starts, and every frame: where the pointers are, how big the
// board is, and what the Library's board shows.
const WATCH = () => {
  globalThis.heard = [];
  globalThis.frames = [];
  const { start } = AudioBufferSourceNode.prototype;
  AudioBufferSourceNode.prototype.start = function (...args) {
    if (this.buffer?.length > 1) globalThis.heard.push(Math.round(performance.now()));
    return start.apply(this, args);
  };
  const frame = (at) => {
    const board = document.getElementById("first-board-teams")?.getBoundingClientRect();
    const hands = [...document.querySelectorAll(".studio-hand")].map((el) => { const { e, f } = el.getScreenCTM() || {}; return [e, f]; });
    const library = [...document.querySelectorAll("#start-board .square")].filter((el) => el.dataset.piece).map((el) => el.dataset.square + el.dataset.piece).sort().join(" ");
    if (hands.length && board?.width) globalThis.frames.push({ at, hands, board: [board.x, board.y, board.width].map(Math.round).join() });
    if (globalThis.libraryShows?.at(-1) !== library) (globalThis.libraryShows ||= []).push(library);
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
};

const SIZES = { desktop: { width: 1440, height: 900 }, phone: { width: 390, height: 844 } };
async function visit(size, { signedIn = false, reducedMotion = "no-preference", hash = "teams" } = {}) {
  const page = await browser.newPage({ viewport: SIZES[size] || size, reducedMotion });
  page.setDefaultTimeout(15000);
  await page.addInitScript(WATCH);
  await page.route("**/api/**", (route) => route.fulfill({ contentType: "application/json", body: JSON.stringify(answer(new URL(route.request().url()).pathname, signedIn)) }));
  page.on("pageerror", (error) => failures.push(`page error: ${error.message}`));
  await page.goto(`http://127.0.0.1:${PORT}/#/${hash}`, { waitUntil: "domcontentloaded" });
  return page;
}
const heard = (page) => page.evaluate(() => globalThis.heard.length);
const frames = (page) => page.evaluate(() => globalThis.frames);
const libraryMoves = (page) => page.evaluate(() => globalThis.libraryShows.filter(Boolean).length - 1);
const goTo = (page, view) => page.evaluate((name) => document.querySelector(`[data-testid="nav-${name}"]`).click(), view);
// The first pointer is well inside the window, the last has not set out.
const midway = (page) => page.waitForFunction(() => globalThis.frames.at(-1)?.hands[0][0] < innerWidth - 60);
// Start the observation window on the first visible Teams frame. Loading the
// app (or returning from Library) can otherwise use up the animation time.
async function seats(page, first = 0) {
  await page.waitForFunction((i) => {
    const list = globalThis.frames;
    return list[i] && list.at(-1).at - list[i].at >= 2600;
  }, first);
  return (await frames(page)).at(-1).hands;
}
const near = (a, b, by = 2) => a.length === b.length && a.every(([x, y], i) => Math.hypot(x - b[i][0], y - b[i][1]) <= by);
// The farthest a pointer went in one frame beyond what its time allows. A frame
// is read before the page draws it, so it shows the time and the layout of the
// one before; where the board itself changed place or size, that is the page's.
const jump = (list) => list.slice(2).reduce((worst, { at, hands, board }, i) => {
  const [first, before] = [list[i], list[i + 1]];
  if (first.board !== board || before.board !== board) return worst;
  return Math.max(worst, ...hands.map(([x, y], n) => Math.hypot(x - before.hands[n][0], y - before.hands[n][1]) - 4 * Math.min(500, at - first.at)));
}, 0);

const scenarios = {
  async entrance(size, check) {
    const page = await visit(size);
    const home = await seats(page), list = await frames(page), { width } = page.viewportSize();
    check(list[0].hands.length === 5 && list[0].hands.every(([x]) => x > width), `all five should start outside the window: ${JSON.stringify(list[0].hands)}`);
    check(home.every(([x, y]) => x > 0 && x < width && y > 0 && y < page.viewportSize().height), `all five should end inside it: ${JSON.stringify(home)}`);
    check(jump(list) < 30, `a pointer jumped ${Math.round(jump(list))}px`);
    check(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "the page must not scroll sideways");
    check(await heard(page) === 0, `${await heard(page)} cues sounded before the visitor did anything`);
    check(await libraryMoves(page) === 0, "the Library's opening played behind Teams");
    // The Library plays only what the visitor picks, and only while it is on screen.
    await goTo(page, "dashboard");
    await page.locator('[data-testid="intro-go"]').click();
    const italian = page.locator("#view-dashboard .start-row").first();
    await italian.waitFor();
    check(await libraryMoves(page) === 0 && await heard(page) === 0, "the Library's board should wait for the visitor");
    await italian.click();
    await page.waitForFunction(() => globalThis.libraryShows.at(-1).includes("e4P"));
    await goTo(page, "teams");
    const stopped = await libraryMoves(page);
    await page.waitForTimeout(1500);
    check(await libraryMoves(page) === stopped, "leaving the Library should stop its opening");
    await goTo(page, "dashboard");
    await page.waitForFunction(() => globalThis.libraryShows.at(-1).includes("c4B"));
    const played = await heard(page);
    // Repertoire shows by itself that its men can be lifted.
    await goTo(page, "build");
    await page.waitForFunction(() => document.querySelector("#build-board .is-away"));
    await goTo(page, "teams");
    await page.waitForTimeout(1500);
    check(await heard(page) === played, "Repertoire's showing should not be heard, there or on Teams");
    await page.emulateMedia({ reducedMotion: "reduce" });
    await goTo(page, "build");
    await page.locator(".rep-tip").waitFor({ state: "attached" });
    check(await page.locator(".rep-tip").evaluate((el) => getComputedStyle(el).opacity === "0"), "an interrupted demonstration must leave no pointer behind");
    await page.close();
  },
  async "empty account"(size, check) {
    const page = await visit(size, { signedIn: true });
    await page.waitForFunction(() => globalThis.libraryShows?.some(Boolean));
    await page.waitForTimeout(3000);
    check(await heard(page) === 0 && await libraryMoves(page) === 0, "an empty Library should not play behind Teams");
    await page.reload();
    await page.waitForFunction(() => globalThis.libraryShows?.some(Boolean));
    await page.waitForTimeout(3000);
    check(await heard(page) === 0 && await libraryMoves(page) === 0, "nor after a reload");
    await page.close();
  },
  async resize(size, check) {
    const turned = size === "phone" ? { width: 360, height: 700 } : { width: 1180, height: 820 };
    const settled = await visit(turned), home = await seats(settled);
    await settled.close();
    const page = await visit(size);
    await midway(page);
    await page.setViewportSize(turned);
    const end = await seats(page);
    check(near(end, home), `resized on the way, the pointers should end at the new seats: ${JSON.stringify(end)} for ${JSON.stringify(home)}`);
    const list = await frames(page), changed = list.findLastIndex(({ board }, i) => i && board !== list[i - 1].board);
    check(!near(list[changed + 2].hands, home), "a resize must not set the pointers down");
    check(jump(list) < 30, `a resize made a pointer jump ${Math.round(jump(list))}px`);
    await page.close();
  },
  async move(size, check) {
    const page = await visit(size);
    await midway(page);
    for (const square of ["e2", "e4"]) await page.locator(`#first-board-teams .square[data-square="${square}"]`).click();
    await page.waitForFunction(() => document.querySelectorAll('#first-board-teams .square[data-piece^="p"]').length && [...document.querySelectorAll("#first-board-teams .square")].filter(({ dataset: { piece, square } }) => piece && piece === piece.toLowerCase() && !/[78]$/.test(square)).length === 1);
    check(jump(await frames(page)) < 30, `a move made a pointer jump ${Math.round(jump(await frames(page)))}px`);
    if (!safari) check(await heard(page) >= 1, "the visitor's own move should sound");
    await page.close();
  },
  async leave(size, check) {
    const page = await visit(size);
    await midway(page);
    await goTo(page, "dashboard");
    await page.waitForTimeout(1800); // longer than the whole entrance
    const before = (await frames(page)).length;
    await goTo(page, "teams");
    const home = await seats(page, before), list = await frames(page), { width } = page.viewportSize();
    check(!near(list[before].hands, home, 20), "back on Teams, the pointers should still be on their way");
    check(jump(list.slice(before)) < 30, "coming back made a pointer jump");
    check(home.every(([x]) => x > 0 && x < width), "and they should still arrive");
    await page.close();
  },
  async "reduced motion"(size, check) {
    const page = await visit(size, { reducedMotion: "reduce" });
    const home = await seats(page);
    check(near((await frames(page))[0].hands, home), "with reduced motion the pointers should be seated from the first frame");
    await page.close();
  },
};
for (const size of Object.keys(SIZES)) {
  for (const [name, run] of Object.entries(scenarios)) {
    await run(size, (ok, text) => { if (!ok) failures.push(`${size}, ${name}: ${text}`); }).catch((error) => failures.push(`${size}, ${name}: ${error.message.split("\n")[0]}`));
  }
}
await browser.close();
server.close();
if (failures.length) {
  console.error(`[teams-entrance-smoke] FAIL\n${failures.map((text) => `  - ${text}`).join("\n")}`);
  process.exit(1);
}
console.log("[teams-entrance-smoke] ok: the five come in from outside, however interrupted, and hidden boards are silent.");
