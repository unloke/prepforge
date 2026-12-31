// Library intro smoke: opens the Library as a visitor, at desktop and phone
// sizes, and checks
//   - a small or accidental scroll moves the letters and gives them back: only
//     the button or a scroll that is clearly meant leads to the board
//   - the button (also from the keyboard) leads to a board that can be played
//   - Library leads back to the text, unless the visitor has made a move
//   - every page in the navigation opens from the text, also with a finger on the
//     letters just before, and Library leads back to it
//   - deep links, signing in and reduced motion
// Part of `npm run smoke:ui-v2`. Requires `npm run build` first.
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join, extname } from "node:path";
import { chromium, webkit } from "playwright";

const STATIC_DIR = fileURLToPath(new URL("../../../src/prepforge_chess/web/static", import.meta.url));
const PORT = Number(process.env.LIBRARY_INTRO_SMOKE_PORT || 8831);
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

const browser = await (process.env.SMOKE_BROWSER === "webkit" ? webkit : chromium).launch(process.env.SMOKE_CHROMIUM ? { executablePath: process.env.SMOKE_CHROMIUM, args: ["--no-sandbox"] } : {});
const failures = [];
const EMPTY = { games: 0, repertoires: 0, training_sessions: 0, open_mistakes: 0, due_reviews: 0, due_soon: 0, streak: { current: 0, best: 0, trained_today: false }, recap: {}, recommendations: [] };
const answer = (path, signedIn) => {
  if (path === "/api/auth/me") return signedIn ? { id: "u1", display_name: "Smoke Tester", email: "s@x.test" } : {};
  if (path === "/api/auth/providers") return { google: false, password: true };
  if (path === "/api/csrf") return { csrf_token: "x" };
  if (path === "/api/dashboard") return EMPTY;
  if (path === "/api/repertoires") return { repertoires: [], shared: [] };
  if (path === "/api/teams") return { teams: [] };
  return {};
};
const SIZES = { desktop: { width: 1440, height: 900 }, phone: { width: 390, height: 844 } };
async function visit(size, { signedIn = false, reducedMotion = "no-preference", hash = "", side = "" } = {}) {
  const page = await browser.newPage({ viewport: SIZES[size], reducedMotion, hasTouch: size === "phone" });
  page.setDefaultTimeout(20000);
  if (side) await page.addInitScript((value) => localStorage.setItem("prepforge.start_side", value), side);
  await page.route("**/api/**", (route) => route.fulfill({ contentType: "application/json", body: JSON.stringify(answer(new URL(route.request().url()).pathname, signedIn)) }));
  page.on("pageerror", (error) => failures.push(`page error: ${error.message}`));
  await page.goto(`http://127.0.0.1:${PORT}/${hash}`, { waitUntil: "domcontentloaded" });
  return page;
}
const goTo = (page, view) => page.evaluate((name) => document.querySelector(`[data-testid="nav-${name}"]`).click(), view);
const text = (page) => page.locator('#view-dashboard[data-intro="on"] .intro-title[style]').waitFor({ state: "attached" });
const board = (page) => page.locator("#view-dashboard[data-start]:not([data-intro]) .start-stage").waitFor();
const isText = (page) => page.evaluate(() => document.getElementById("view-dashboard").dataset.intro === "on" && !document.querySelector(".intro").classList.contains("is-done"));
// How far the button's words have gone towards the board's title.
const pulled = (page) => page.evaluate(() => new DOMMatrix(getComputedStyle(document.querySelector(".intro-title")).transform).e);
// Clicks of a wheel, or the many small steps of a finger on a trackpad.
const scroll = (page, by, times) => page.evaluate(async ([deltaY, n]) => {
  for (let i = 0; i < n; i++) {
    document.querySelector(".intro").dispatchEvent(new WheelEvent("wheel", { deltaY, bubbles: true, cancelable: true }));
    await new Promise((done) => { setTimeout(done, 30); });
  }
}, [by, times]);
const settled = (page, at) => page.waitForFunction((x) => Math.abs(new DOMMatrix(getComputedStyle(document.querySelector(".intro-title")).transform).e - x) < 0.5, at);

const scenarios = {
  async scroll(size, check) {
    const page = await visit(size);
    await text(page);
    await page.waitForTimeout(5600); // the lines have come in
    const rest = await pulled(page);
    for (const [name, by, times] of [["a click of the wheel", 100, 1], ["three clicks", 100, 3], ["a flick on a trackpad", 28, 24], ["a scroll up", -120, 9]]) {
      await scroll(page, by, times);
      await page.waitForTimeout(400);
      await settled(page, rest).catch(() => check(false, `after ${name} the letters should go home`));
      check(await isText(page), `${name} must not lead to the board`);
    }
    await scroll(page, 120, 14);
    await board(page).catch(() => check(false, "a long scroll should lead to the board"));
    await page.close();
  },
  async button(size, check) {
    const page = await visit(size, size === "phone" ? { side: "black" } : {});
    await text(page);
    check(await page.locator(".start-stage").evaluate((el) => el.inert), "nothing behind the text can be reached");
    await page.locator(".intro-go").focus();
    await page.keyboard.press("Enter");
    await board(page);
    check(await page.evaluate(() => !document.querySelector(".start-stage").inert && document.activeElement.matches('.start-row[aria-checked="true"]')), "on the board, the keyboard should be at the openings");
    check(await page.locator(".tab.is-called").count() === 0, "no page is pointed out any more");
    await goTo(page, "dashboard");
    check(await isText(page), "Library should lead back to the text");
    await goTo(page, "teams");
    await goTo(page, "dashboard");
    await text(page);
    await page.locator(".intro-go").click();
    await board(page);
    const row = page.locator('[data-testid="library-start"] [data-row]:last-child');
    await row.click(); // the visitor's own moves
    for (const square of size === "phone" ? ["e2", "e4"] : ["d2", "d4"]) await page.locator(`#start-board .square[data-square="${square}"]`).click();
    await page.locator('[data-start="back"]:not([disabled])').waitFor();
    await goTo(page, "dashboard");
    check(!(await isText(page)), "a move of the visitor's own must not be thrown away");
    await page.close();
  },
  async pages(size, check) {
    const page = await visit(size), phone = size === "phone", press = (it) => (phone ? it.tap() : it.click());
    const nav = page.locator(phone ? "#app-tabbar" : "#app-rail"), canvas = page.locator(".intro canvas");
    const sheet = (to) => async () => { await press(nav.locator("#more-nav-btn")); await press(page.locator(`#more-sheet [data-nav-mirror="${to}"]`)); };
    const tab = (to) => () => press(nav.locator(`[href="#/${to}"]`));
    const ways = phone
      ? { train: tab("train"), analyze: tab("analyze"), games: tab("games"), build: sheet("build"), scout: sheet("replay:scout"), teams: sheet("teams"), settings: sheet("settings") }
      : Object.fromEntries(["build", "analyze", "train", "games", "scout", "teams", "settings"].map((to) => [to, tab(to)]));
    await text(page);
    for (const [n, [to, go]] of Object.entries(ways).entries()) {
      // The first while the lines come in, one while the letters play, the others with the letters still moving.
      if (n === 1) await page.waitForTimeout(9000);
      else if (n) await (phone ? canvas.tap({ position: { x: 180, y: 90 * n } }) : canvas.click({ position: { x: 500, y: 110 * n } }));
      await go();
      const view = to === "games" || to === "scout" ? "replay" : to;
      await page.locator(`#view-${view}.is-active`).waitFor().catch(() => check(false, `${to} should open`));
      check((await page.evaluate(() => location.hash)).startsWith(`#/${to}`), `the address should be that of ${to}`);
      check(!(await page.locator(".intro").isVisible()), `the text must not lie over ${to}`);
      // Analyze has a bar of its own on a phone; its views button raises this one.
      if (phone && to === "analyze") await press(page.locator("#view-analyze [data-phone-nav]"));
      await tab("")();
      await text(page);
      check(await page.locator("#view-dashboard.is-active").count() === 1 && await isText(page), `Library should lead back to the text from ${to}`);
    }
    await page.close();
  },
  async "deep link"(size, check) {
    const page = await visit(size, { hash: "#/teams" });
    await page.locator("#view-teams.is-active").waitFor();
    await page.waitForTimeout(800);
    check(await page.locator(".intro").count() === 0, "the intro waits until the Library is opened");
    await goTo(page, "dashboard");
    await text(page);
    await page.close();
  },
  async account(size, check) {
    const page = await visit(size, { signedIn: true });
    await board(page);
    await page.waitForTimeout(500);
    check(await page.locator(".intro").count() === 0, "somebody signed in goes straight to the board");
    await page.close();
  },
  async "reduced motion"(size, check) {
    const page = await visit(size, { reducedMotion: "reduce" });
    await text(page);
    check(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "the page must not scroll sideways");
    await page.locator(".intro-go").click();
    await board(page);
    await page.close();
  },
};
await Promise.all(Object.keys(SIZES).map(async (size) => {
  for (const [name, run] of Object.entries(scenarios)) {
    await run(size, (ok, words) => { if (!ok) failures.push(`${size}, ${name}: ${words}`); }).catch((error) => failures.push(`${size}, ${name}: ${error.message.split("\n")[0]}`));
  }
}));
await browser.close();
server.close();
if (failures.length) {
  console.error(`[library-intro-smoke] FAIL\n${failures.map((it) => `  - ${it}`).join("\n")}`);
  process.exit(1);
}
console.log("[library-intro-smoke] ok: a small scroll is given back, the button leads to the board, and Library leads back.");
