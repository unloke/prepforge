// Scout viewport smoke — fixture-backed (same stack as games/train smokes).
// Checks at 1440x900 / 1180x900 / 390x844:
//   - no horizontal overflow, no console errors
//   - Start streams a real-shaped lichess PGN payload (page.route stub)
//   - profile renders with the scouted username; live counter counts games
//   - "With White / With Black" tabs show real per-colour counts
//   - tab switch is visibility-only (sections toggle, counts stay)
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join, extname } from "node:path";

const ROOT = fileURLToPath(new URL("../../..", import.meta.url));
const STATIC_DIR = join(ROOT, "src", "prepforge_chess", "web", "static");
const PORT = Number(process.env.SCOUT_SMOKE_PORT || 8802);
const MIME = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".wasm": "application/wasm", ".json": "application/json; charset=utf-8", ".svg": "image/svg+xml" };

// Real-shaped PGN blocks: scouttarget as White (40 games) and as Black (32), across
// a spread of openings and results so the report has a plan, first moves and coverage.
// Unique Site ids — the client dedupes games by id (seenIds).
const AS_WHITE = [
  "1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6",
  "1. e4 c5 2. Nf3 d6 3. d4 cxd4 4. Nxd4 Nf6",
  "1. e4 e6 2. d4 d5 3. Nc3 Bb4 4. e5 c5",
  "1. d4 d5 2. c4 e6 3. Nc3 Nf6 4. Bg5 Be7",
  "1. d4 Nf6 2. c4 g6 3. Nc3 Bg7 4. e4 d6",
  "1. e4 c6 2. d4 d5 3. Nc3 dxe4 4. Nxe4 Bf5",
  "1. Nf3 d5 2. g3 Nf6 3. Bg2 e6 4. O-O Be7",
];
const AS_BLACK = [
  "1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5 4. c3 Nf6",
  "1. e4 c5 2. Nf3 Nc6 3. Bb5 g6 4. Bxc6 dxc6",
  "1. d4 d5 2. c4 c6 3. Nf3 Nf6 4. Nc3 dxc4",
  "1. d4 Nf6 2. Bg5 Ne4 3. Bf4 c5 4. e3 Qb6",
  "1. c4 e5 2. Nc3 Nf6 3. g3 d5 4. cxd5 Nxd5",
  "1. e4 e6 2. d4 d5 3. Nd2 Nf6 4. e5 Nfd7",
];
const RESULTS = ["1-0", "1/2-1/2", "0-1", "1-0", "0-1", "1/2-1/2", "0-1"];
const GAME_TOTAL = 72;
const PGN = Array.from({ length: GAME_TOTAL }, (_, i) => {
  const asWhite = i % 9 < 5; // 40 white / 32 black
  const pool = asWhite ? AS_WHITE : AS_BLACK;
  const moves = pool[(i * 3 + (i >> 2)) % pool.length];
  const res = RESULTS[(i * 5 + (i >> 1)) % RESULTS.length];
  const day = String(1 + (i % 28)).padStart(2, "0");
  const d = `2026.09.${day}`;
  const t = `${String(8 + (i % 14)).padStart(2, "0")}:${String((i * 7) % 60).padStart(2, "0")}:00`;
  const [w, b] = asWhite ? ["scouttarget", `opp_${i}`] : [`opp_${i}`, "scouttarget"];
  const speed = i % 3 === 0 ? "rapid" : "blitz";
  return `[Event "Rated ${speed} game"]\n[Site "https://lichess.org/g${String(i).padStart(7, "0")}"]\n[Date "${d}"]\n[White "${w}"]\n[Black "${b}"]\n[Result "${res}"]\n[UTCDate "${d}"]\n[UTCTime "${t}"]\n[WhiteElo "${1800 + (i % 90)}"]\n[BlackElo "${1790 + ((i * 3) % 90)}"]\n[TimeControl "${speed === "rapid" ? "600+0" : "300+3"}"]\n[Variant "Standard"]\n\n${moves} ${res}`;
}).join("\n\n");

const api = (path) => {
  if (path.startsWith("/api/auth/me")) return { id: "u1", display_name: "T", email: "t@x" };
  if (path.startsWith("/api/auth/providers")) return { google: false };
  if (path.startsWith("/api/csrf")) return { csrf_token: "x" };
  // Scout source: external-only selection, matching the "Add a Lichess username" flow.
  if (path.startsWith("/api/settings")) return { scout_source: { linkedMode: "none", accountIds: [], external: ["scouttarget"] }, games_source: null };
  // Scout reads every repertoire tree in one request at Start.
  if (path.startsWith("/api/scout/trees")) {
    return { repertoires: [
      { id: "rep-1", name: "Caro-Kann: Advance", color: "black", is_active: true, nodes: [] },
    ] };
  }
  if (path.startsWith("/api/repertoires")) {
    return { repertoires: [
      { id: "rep-1", name: "Caro-Kann: Advance", color: "black", is_active: true, health: { trainable: 10, mastered: 3, weak: 2, due: 4, learning: 1, untrained: 0, mastery_pct: 30 } },
    ], shared: [] };
  }
  if (path.startsWith("/api/dashboard")) return { games: 0, repertoires: 1, training_sessions: 0, open_mistakes: 0, due_reviews: 5, due_soon: 1, streak: { current: 3, best: 9, trained_today: false }, recap: {}, recommendations: [] };
  if (path.startsWith("/api/lichess")) return { linked: true, accounts: [{ id: "a1", username: "me_user", is_primary: true }] };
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
    res.writeHead(200, {
      "Content-Type": MIME[extname(path)] || "application/octet-stream",
      // Cross-origin isolation so the plan's browser Stockfish can run.
      "Cross-Origin-Opener-Policy": "same-origin",
      "Cross-Origin-Embedder-Policy": "require-corp",
    });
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
if (!browser) { console.error("[scout-smoke] no browser"); server.close(); process.exit(2); }

const base = `http://127.0.0.1:${PORT}`;
const failures = [];

// Plan rows, the line-detail card and colour tabs at one width. The plan is built once
// (the opponent model is slow on a CPU-only runner), so later widths resize the same page.
async function checkPlan(page, vp, consoleErrors) {
  const check = (ok, label) => { if (!ok) failures.push(`${vp.name}: ${label}`); };
  const shot = async (state) => {
    if (!process.env.UI_V2_SHOTS) return;
    await page.mouse.move(vp.width - 4, vp.height - 4);
    await page.waitForTimeout(250);
    await page.screenshot({ path: join(process.env.UI_V2_SHOTS, `scout-${state}-${process.env.UI_V2_TAG || "after"}-${vp.name}.png`) });
  };
  await page.locator('#scout-results .scout-color-tab[data-scout-tab="white"]').click();
  await page.waitForTimeout(300);
  const rows = await page.locator('#scout-results .scout-section[data-scout-color="white"] .line-row[data-line-key]').count();
  check(rows >= 1, `game plan should list line rows, got ${rows}`);
  // A phone shows the plan alone; tapping a row raises its detail as a sheet.
  const phone = vp.width < 760;
  if (phone) {
    check(!(await page.locator("#scout-side").isVisible()), "phone line detail should wait for a tap");
    await page.locator('#scout-results .scout-section[data-scout-color="white"] .line-row .scout-line-toggle').first().click();
    check(await page.locator(".scout-panel[data-detail-open]").count() === 1, "a phone tap should raise the line sheet");
  }
  const card = page.locator("#scout-side");
  const nav = card.locator(".scout-board-nav");
  await nav.waitFor({ state: "visible" });
  check(await nav.locator("[data-ft-step]").count() === 2 && !(await nav.locator(".ft-track, .focus-reset").count()),
    "the line should have only the move strip and two fixed arrows");
  const strip = nav.locator(".ft-moves");
  const geometry = () => strip.evaluate((el) => {
    const r = el.getBoundingClientRect(), board = el.closest("aside").querySelector(".scout-miniboard").getBoundingClientRect();
    const current = el.querySelector(".is-current")?.getBoundingClientRect();
    return {
      belowBoard: board.bottom <= r.top + 1 && board.width > 160,
      visible: current && current.left >= r.left - 1 && current.right <= r.right + 1,
      track: [r.left, r.top, r.width, el.scrollLeft].join(),
    };
  });
  await page.waitForTimeout(250);
  const end = await geometry();
  check(end.belowBoard && end.visible, `show the final move below its board: ${JSON.stringify(end)}`);
  if (!phone) {
    const preview = await strip.evaluate((el) => {
      const r = el.getBoundingClientRect();
      const move = [...el.querySelectorAll(".ft-move:not(.is-current)")].reverse()
        .find((item) => item.getBoundingClientRect().left >= r.left && item.getBoundingClientRect().right <= r.right);
      const rect = move?.getBoundingClientRect();
      return move && { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2, ply: move.dataset.ply };
    });
    if (preview) {
      await page.mouse.move(preview.x, preview.y);
      const steady = await strip.evaluate(async (el) => {
        const frames = new Set();
        for (let n = 0; n < 16; n++) {
          await new Promise(requestAnimationFrame);
          const r = el.getBoundingClientRect();
          frames.add([r.left, r.top, r.width, el.scrollLeft, el.querySelector(".is-current")?.dataset.ply].join());
        }
        return [...frames];
      });
      check(steady.length === 1 && steady[0] === `${end.track},${preview.ply}`, `stationary pointer moved the strip: ${steady}`);
      await page.mouse.move(vp.width - 4, vp.height - 4);
    }
  }
  await nav.locator('[data-ft-step="-1"]').click();
  check(await nav.locator('[data-ft-step="1"]').isEnabled(), "stepping back enables Next");
  await nav.locator('[data-ft-step="1"]').click();
  check(await nav.locator('[data-ft-step="1"]').isDisabled(), "Next stops at the last move");
  // Inspect the live piece in the same task as the step, even on slow CI.
  const slide = () => nav.evaluate((bar) => {
    bar.querySelector('[data-ft-step="-1"]').click();
    const moving = [...bar.closest("aside").querySelectorAll(".piece")].some((piece) =>
      piece.getAnimations().some((a) => a.effect.getKeyframes().some((f) => f.transform?.includes("translate"))));
    bar.querySelector('[data-ft-step="1"]').click();
    return moving;
  });
  check(await slide(), "a step back should move the piece on the mini board");
  await page.emulateMedia({ reducedMotion: "reduce" });
  check(!(await slide()), "reduced motion should skip the mini board slide");
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.locator("#scout-side .scout-action-analyze").waitFor({ state: "visible", timeout: 3000 }).catch(() => {});
  const sideActions = await page.locator("#scout-side .scout-action-analyze").boundingBox().catch(() => null);
  check(!!sideActions && sideActions.height > 10, `line-detail card should show its Analyze action, got ${JSON.stringify(sideActions)} :: ${(await page.locator("#scout-side").innerHTML()).replace(/s+/g, " ").slice(0, 600)}`);
  // The card spans the column: sized to its content, an inline-size container has no width.
  const sideWidth = await page.locator("#scout-side").evaluate((el) => el.getBoundingClientRect().width / el.parentElement.getBoundingClientRect().width);
  check(sideWidth > 0.9 || vp.width > 1020, `line-detail card should span the stacked column, got ${Math.round(sideWidth * 100)}%`);
  if (rows >= 2) {
    const titleBefore = await page.locator("#scout-side .ft-moves").textContent();
    await page.locator('#scout-results .scout-section[data-scout-color="white"] .line-row').nth(1).evaluate((el) => el.click());
    await page.waitForTimeout(200);
    const titleAfter = await page.locator("#scout-side .ft-moves").textContent();
    const openRows = await page.locator("#scout-results .scout-line.is-expanded").count();
    check(titleAfter !== titleBefore, `selecting another row should swap the line-detail card (${titleBefore} -> ${titleAfter})`);
    check(openRows === 1, `exactly one row should be open, got ${openRows}`);
  }

  if (phone) {
    await page.locator("#scout-side [data-detail-close]").click();
    check(await card.evaluate((el) => getComputedStyle(el).pointerEvents === "none"), "Done releases the sheet immediately");
    await card.waitFor({ state: "hidden", timeout: 1500 });
  }
  const whiteSection = page.locator('.scout-section[data-scout-color="white"]');
  const openKey = await page.locator("#scout-side").getAttribute("data-line-key");
  const differentOpening = await whiteSection.evaluate((section, key) => {
    const keys = [...section.querySelectorAll(".scout-line[data-line-key]")]
      .map((row) => row.dataset.lineKey.split(">")[0]);
    return [...section.querySelectorAll(".sob-seg")].map((button) => button.dataset.firstFilter)
      .find((uci) => uci !== key?.split(">")[0] && keys.includes(uci));
  }, openKey);
  check(Boolean(differentOpening), "fixture should offer a different opening with visible rows");
  if (differentOpening) {
    await whiteSection.locator(`.sob-seg[data-first-filter="${differentOpening}"]`).click();
    const filtered = await whiteSection.evaluate((section) => ({
      visible: [...section.querySelectorAll(".scout-line:not([hidden])")].map((row) => row.dataset.lineKey),
      selected: section.querySelector(".scout-line.is-expanded")?.dataset.lineKey,
    }));
    const filteredSide = await page.locator("#scout-side").getAttribute("data-line-key");
    check(filtered.visible.length > 0 && filtered.visible.every((key) => key.split(">")[0] === differentOpening),
      "opening filter should hide other openings");
    check(filteredSide === filtered.selected && filtered.visible.includes(filteredSide),
      "opening filter should move the side board and actions to the selected visible line");
    await whiteSection.locator("[data-opening-clear]").click();
  }
  await shot("report-white");
  await page.evaluate(() => { const m = document.querySelector(".scout-main"); if (m && m.scrollHeight > m.clientHeight) m.scrollTop = m.scrollHeight; else window.scrollTo(0, document.body.scrollHeight); });
  await page.waitForTimeout(200);
  await shot("report-white-bottom");
  await page.evaluate(() => { const m = document.querySelector(".scout-main"); if (m) m.scrollTop = 0; window.scrollTo(0, 0); });

  // Switch to Black — visibility-only (no re-render, sections keep counts).
  await page.locator('#scout-results .scout-color-tab[data-scout-tab="black"]').click();
  await page.waitForTimeout(300);
  const whiteAfter = await page.locator('#scout-results .scout-section[data-scout-color="white"]').evaluate((el) => !el.hidden);
  const blackAfter = await page.locator('#scout-results .scout-section[data-scout-color="black"]').evaluate((el) => !el.hidden);
  check(!whiteAfter && blackAfter, `black tab should swap visibility (white=${whiteAfter}, black=${blackAfter})`);
  const blackHead = await page.locator('#scout-results .scout-section[data-scout-color="black"] > h3').textContent().catch(() => "");
  check(/With Black/.test(blackHead || ""), `black section head should render, got "${blackHead.slice(0, 60)}"`);
  const sideColor = await page.locator("#scout-side").evaluate((el) => el.dataset.color);
  check(sideColor === "black", `switching tab should move the detail card to Black, got "${sideColor}"`);

  await shot("report-black");

  // Overflow + console errors.
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  if (overflow > 0) {
    const sources = await page.evaluate(() => {
      const html = document.documentElement;
      const label = (el) => `${el.tagName.toLowerCase()}#${el.id}.${String(el.className).split(" ").slice(0, 2).join(".")}`;
      const scrollers = [...document.querySelectorAll("body *")]
        .filter((el) => el.scrollWidth > el.clientWidth + 1)
        .slice(0, 6)
        .map((el) => `${label(el)} scroll=${el.scrollWidth}/${el.clientWidth}`);
      const wide = [...document.querySelectorAll("body *")]
        .filter((el) => el.getBoundingClientRect().right > html.clientWidth + 0.5)
        .slice(0, 6)
        .map((el) => `${label(el)} right=${Math.round(el.getBoundingClientRect().right)}`);
      const chips = [...document.querySelectorAll(".src-chip")].slice(0, 3).map((c) => {
        const cs = getComputedStyle(c);
        return { white: cs.whiteSpace, display: cs.display, maxWidth: cs.maxWidth, box: [c.clientWidth, c.scrollWidth],
          kids: [...c.children].map((k) => `${k.tagName.toLowerCase()}.${String(k.className.baseVal ?? k.className)} w=${Math.round(k.getBoundingClientRect().width)} ws=${getComputedStyle(k).whiteSpace}`) };
      });
      return { inner: innerWidth, html: [html.scrollWidth, html.clientWidth], body: [document.body.scrollWidth, document.body.clientWidth], scrollers, wide, chips };
    });
    console.log(`[scout-smoke] overflow sources: ${JSON.stringify(sources)}`);
  }
  check(overflow <= 0, `horizontal overflow of ${overflow}px`);
  const realErrors = consoleErrors.filter((t) => !/Failed to load resource|favicon/.test(t));
  check(realErrors.length === 0, `console errors: ${realErrors.join(" | ")}`);

}

async function runViewport(vp, { plan = false } = {}) {
  const page = await browser.newPage({ viewport: { width: vp.width, height: vp.height } });
  const consoleErrors = [];
  page.on("console", (m) => { if (m.type() === "error") consoleErrors.push(m.text()); });
  page.on("pageerror", (e) => consoleErrors.push(`pageerror: ${e.message}`));
  const check = (ok, label) => { if (!ok) failures.push(`${vp.name}: ${label}`); };

  // Lichess PGN stream (production scout endpoint shape) + explorer pool.
  // Playwright checks routes latest-first: register the catch-all FIRST so the
  // specific handlers below take precedence.
  await page.route("**/lichess.org/**", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", headers: { "access-control-allow-origin": "*" }, body: "{}" }));
  await page.route("**/lichess.org/api/explorer/**", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      headers: { "access-control-allow-origin": "*" },
      body: JSON.stringify({ total: 0, white: 0, draws: 0, black: 0, moves: [] }),
    }));
  await page.route("**/lichess.org/api/games/user/**", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/x-chess-pgn",
      headers: { "access-control-allow-origin": "*" },
      body: PGN,
    }));

  // Hold the demo module until the form is visible. Its board must already
  // have a column, even on a cold navigation over a slow connection.
  let releaseBoard;
  const boardGate = new Promise((resolve) => { releaseBoard = resolve; });
  await page.route(/first-board-[^/]+\.js$/, async (route) => { await boardGate; await route.continue(); });
  await page.goto(base, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(1000);
  if (vp.width > 760) {
    // Click the Scout row by its real position.
    await page.mouse.move(30, 300);
    await page.waitForTimeout(400);
    const box = await page.locator('[data-testid="nav-scout"]').boundingBox();
    check(!!box, "nav-scout should expose a bounding box on the expanded rail");
    if (box) {
      await page.mouse.move(box.x + 20, box.y + box.height / 2);
      await page.waitForTimeout(120);
      await page.mouse.down();
      await page.mouse.up();
    }
  } else {
    // Mobile: bottom bar → More sheet → Scout.
    await page.evaluate(() => document.querySelector('[data-testid="bottom-more"]').click());
    await page.waitForTimeout(300);
    await page.evaluate(() => document.querySelector('[data-nav-mirror="replay\\:scout"]').click());
  }
  await page.waitForTimeout(700);

  // Optional review screenshots (UI_V2_SHOTS=<dir> UI_V2_TAG=before|after).
  const shot = async (state) => {
    if (!process.env.UI_V2_SHOTS) return;
    await page.mouse.move(vp.width - 4, vp.height - 4); // park the pointer so the hover-expand rail is collapsed
    await page.waitForTimeout(250);
    await page.screenshot({ path: join(process.env.UI_V2_SHOTS, `scout-${state}-${process.env.UI_V2_TAG || "after"}-${vp.name}.png`) });
  };
  const go = page.locator(".scout-list .go");
  await go.waitFor();
  const beforeBoard = await go.boundingBox();
  releaseBoard();
  await page.locator("#first-board-scout").waitFor();
  const afterBoard = await go.boundingBox();
  check(Math.abs(afterBoard.x - beforeBoard.x) < 1 && Math.abs(afterBoard.y - beforeBoard.y) < 1,
    `Scout moved when the board arrived: ${JSON.stringify({ beforeBoard, afterBoard })}`);
  await shot("setup");

  // The remembered player is written on the list.
  const names = await page.locator(".scout-list .scout-name").allTextContents();
  check(names.join() === "scouttarget", `the list should hold the remembered player, got "${names}"`);

  // Pre-Start: the Scout view chunk must already be loaded, because it carries
  // views/scout.css. Assert both halves directly — the stylesheet is applied AND
  // the view has bound its controls — since "Start" must only drive the data flow.
  // Without the entry preload, both are still pending at this point.
  const preStart = await page.evaluate(() => {
    const btn = document.getElementById("scout-btn");
    const sheets = Array.from(document.styleSheets).map((s) => s.href || "").filter(Boolean);
    return {
      lazySheet: sheets.some((href) => /scout-[^/]*\.css$/.test(href)),
      bound: btn?.dataset?.scoutBound === "1",
      panelPresent: !!document.querySelector(".scout-panel"),
      panelVisible: (() => {
        const p = document.querySelector(".scout-panel");
        return !!p && !p.hidden && getComputedStyle(p).display !== "none";
      })(),
      reportEmpty: (document.getElementById("scout-results")?.textContent || "").trim() === "",
    };
  });
  check(preStart.panelPresent, "scout panel should be present before Start");
  check(preStart.panelVisible, "scout panel should be visible before Start");
  check(
    preStart.lazySheet,
    "pre-Start: views/scout.css should already be applied when the Scout section is shown",
  );
  check(
    preStart.bound,
    "pre-Start: the Scout view should already have bound its controls (Start is data-only)",
  );
  check(preStart.reportEmpty, "pre-Start: report should still be empty");

  // The server answers a saved setting with what it now holds.
  let settings = api("/api/settings");
  await page.route("**/api/settings**", (route) => {
    if (route.request().method() !== "GET") settings = { ...settings, ...route.request().postDataJSON() };
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(settings) });
  });
  // Names are added with Enter and struck off one by one; one that is no account stays in the field.
  await page.route("**/lichess.org/api/user/**", (route) => {
    const name = route.request().url().split("/").pop();
    return route.fulfill({ status: name === "nobody" ? 404 : 200, contentType: "application/json",
      headers: { "access-control-allow-origin": "*" }, body: JSON.stringify({ id: name, username: name }) });
  });
  const field = page.locator(".scout-list input");
  await field.fill("second_player");
  await field.press("Enter");
  await page.locator(".scout-list .scout-name", { hasText: "second_player" }).waitFor();
  await field.fill("nobody");
  await field.press("Enter");
  await page.locator(".scout-ask .field-error", { hasText: "nobody" }).waitFor();
  check(await field.inputValue() === "nobody", "a name that is no account stays in the field");
  await field.fill("");
  await page.locator('[data-list-remove="second_player"]').click();
  check((await page.locator(".scout-list .scout-name").allTextContents()).join() === "scouttarget", "a struck name leaves the list");

  // Run the scout — streams the stubbed PGN and builds the report.
  let releaseTrees;
  const treeGate = new Promise((resolve) => { releaseTrees = resolve; });
  await page.route("**/api/scout/trees", async (route) => { await treeGate; await route.continue(); });
  await go.click();
  const positions = (root) => page.locator(root).evaluate((el) =>
    [".scout-color-tabs", ".scout-lines-head"].map((selector) => el.querySelector(selector).getBoundingClientRect().top));
  await page.locator(".scout-skeleton .scout-lines-head").waitFor();
  const pending = await positions(".scout-skeleton");
  releaseTrees();
  await page.locator("#scout-results .scout-lines-head").first().waitFor();
  const loaded = await positions("#scout-results");
  check(pending.every((y, i) => Math.abs(loaded[i] - y) <= 1),
    `Scout report moved from ${pending} to ${loaded}`);
  await page.waitForFunction((total) => Number(document.querySelector("#scout-live-count").textContent) === total, GAME_TOTAL);

  const title = await page.locator("#scout-source").textContent().catch(() => "");
  check(/scouttarget/.test(title || ""), `the toolbar should name the scouted player, got "${title}"`);
  const liveCount = await page.locator('[data-testid="scout-live-count"]').textContent().catch(() => "0");
  check(new RegExp(String(GAME_TOTAL)).test(liveCount || "0"), `live counter should show ${GAME_TOTAL} games, got "${liveCount}"`);

  // The live engine line sits above the colour tabs, never over them.
  const progressOverlap = await page.evaluate(() => {
    const progress = document.getElementById("scout-engine-progress");
    const tabs = document.querySelector("#scout-results .scout-color-tabs");
    if (!progress || !tabs) return "missing";
    progress.classList.remove("is-idle");
    progress.innerHTML = '<span class="scout-progress-label">Checking lines… 3/12</span><progress max="100" value="25"></progress>';
    const gap = tabs.getBoundingClientRect().top - progress.getBoundingClientRect().bottom;
    progress.classList.add("is-idle");
    progress.innerHTML = "";
    return gap;
  });
  check(typeof progressOverlap === "number" && progressOverlap >= 0, `Scout progress line should clear the colour tabs, got gap ${progressOverlap}`);

  // Colour tabs with real per-colour counts (40 as White, 32 as Black).
  const tabs = await page.locator("#scout-results .scout-color-tab").count();
  check(tabs === 2, `expected 2 colour tabs, got ${tabs}`);
  const tabsText = await page.locator("#scout-results .scout-color-tabs").textContent().catch(() => "");
  check(/With White/.test(tabsText || "") && /With Black/.test(tabsText || ""), `tabs should read With White / With Black, got "${tabsText}"`);
  check(/40 games/.test(tabsText || "") && /32 games/.test(tabsText || ""), `tabs should show real counts (40 / 32), got "${tabsText}"`);

  // Default tab: White visible, Black hidden.
  const whiteVisible = await page.locator('#scout-results .scout-section[data-scout-color="white"]').evaluate((el) => !el.hidden);
  const blackVisible = await page.locator('#scout-results .scout-section[data-scout-color="black"]').evaluate((el) => !el.hidden);
  check(whiteVisible && !blackVisible, `default tab should show White only (white=${whiteVisible}, black=${blackVisible})`);

  // Prototype composition: profile card → colour card (plan rows) with the
  // line-detail card holding the first row's board; one open row at a time.
  if (!plan) {
    // Before the plan lands: no overflow and no console errors at this width either.
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    check(overflow <= 0, `horizontal overflow of ${overflow}px while the plan builds`);
    const realErrors = consoleErrors.filter((t) => !/Failed to load resource|favicon/.test(t));
    check(realErrors.length === 0, `console errors: ${realErrors.join(" | ")}`);
    await page.close();
    return;
  }
  // The plan holds placeholder rows while the opponent model builds it.
  await page.locator("#scout-results .scout-plan-pending").first().waitFor({ state: "detached", timeout: 180_000 });
  check(await page.locator("#scout-results .scout-plan-blocked").count() === 0, "the opponent model should build a plan here");
  let last = vp;
  for (const v of PLAN_VIEWPORTS) {
    if (v !== vp) await page.setViewportSize({ width: v.width, height: v.height });
    await checkPlan(page, v, consoleErrors);
    last = v;
  }
  const phone = last.width < 760;

  // The report tabs name the opponent's color. Analyze uses the player's side.
  const oppColor = last.width === 1180 ? "black" : "white";
  await page.locator(`#scout-results .scout-color-tab[data-scout-tab="${oppColor}"]`).click();
  if (phone) await page.locator(`#scout-results .scout-section[data-scout-color="${oppColor}"] .line-row.is-expanded .scout-line-toggle`).click();
  await page.locator("#scout-side .scout-action-analyze").click();
  await page.waitForFunction(() => document.querySelector("#view-analyze.is-active #analysis-moves .mtree-move.is-current"));
  const firstSquare = await page.locator("#analysis-board button[data-square]").first().getAttribute("data-square");
  const orientation = oppColor === "white" ? "h1" : "a8";
  check(firstSquare === orientation, `Analyze should orient for the player against ${oppColor}, got ${firstSquare}`);

  await page.close();
}

const PHONE = { name: "mobile-390", width: 390, height: 844 };
const PLAN_VIEWPORTS = [PHONE, { name: "desktop-1440", width: 1440, height: 900 }, { name: "laptop-1180", width: 1180, height: 900 }];

try {
  // Navigation and Start at each width; the plan is built once, on the phone page.
  for (const vp of PLAN_VIEWPORTS.slice(1)) await runViewport(vp);
  await runViewport(PHONE, { plan: true });
} finally {
  await browser.close();
  server.close();
}
if (failures.length) {
  console.error("[scout-smoke] FAIL");
  for (const f of failures) console.error(`  - ${f}`);
  process.exit(1);
}
console.log("[scout-smoke] ok — all three viewports render Scout (profile, tabs, per-colour sections) from a real-shaped PGN stream with no overflow and no console errors.");
