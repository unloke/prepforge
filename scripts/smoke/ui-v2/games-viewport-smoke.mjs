// Games viewport smoke — fixture-backed (same stack as train/build smokes).
// Checks at 1440x900 / 1180x900 / 390x844:
//   - no horizontal overflow, no console errors
//   - source tray chip + Sample + Check render; Check runs a real-shaped
//     /api/lichess/compare payload (page.route stub, no backend)
//   - outcome chips show real counts; ledger lists games with tone'd results
//   - focus detail: derived board + expected(good)/played(bad) arrows for the
//     user-error game; arrows react to the selected game without a standing legend
//   - outcome filter chip narrows the ledger
import { createServer } from "node:http";
import { hitAreaSource } from "./hit-area.mjs";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join, extname } from "node:path";
import { routeLichessAccount } from "./lichess-profile-route.mjs";
import { checkGamesAnalyze } from './games-analyze.mjs';
import { checkSourcePicker } from "./source-picker.mjs";
import { Chess } from "chess.js";

const ROOT = fileURLToPath(new URL("../../..", import.meta.url));
const STATIC_DIR = join(ROOT, "src", "prepforge_chess", "web", "static");
const PORT = Number(process.env.GAMES_SMOKE_PORT || 8801);
const MIME = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".wasm": "application/wasm", ".json": "application/json; charset=utf-8", ".svg": "image/svg+xml" };

const GAMES = [
  {
    lichess_id: "g1", white: "opp_one", black: "me_user", result: "0-1", user_color: "black",
    in_repertoire: true, matched_plies: 3, departure_ply: 4, departure_move_uci: "d7d5",
    departure_reason: "user_left_preparation", repertoire_id: "rep-1", repertoire_name: "Caro-Kann: Advance",
    move_san_history: ["e4", "c6", "Nf3", "d5"], expected_move_uci: "e7e6", expected_move_san: "e6",
    training_recorded: true, training_queued: true, source_account: "me_user",
  },
  {
    lichess_id: "g2", white: "me_user", black: "opp_two", result: "1-0", user_color: "white",
    in_repertoire: true, matched_plies: 3, departure_ply: 4, departure_move_uci: "g8f6",
    departure_reason: "opponent_unprepared_branch", repertoire_id: "rep-1", repertoire_name: "Caro-Kann: Advance",
    last_matched_node_id: "n2",
    move_san_history: ["e4", "c6", "d4", "Nf6"], expected_move_uci: null, expected_move_san: null,
    training_recorded: false, source_account: "me_user",
  },
  {
    lichess_id: "g3", white: "me_user", black: "opp_three", result: "1-0", user_color: "white",
    in_repertoire: true, matched_plies: 4, departure_ply: null, departure_move_uci: null,
    departure_reason: "game_stayed_in_preparation", repertoire_id: "rep-1", repertoire_name: "Caro-Kann: Advance",
    move_san_history: ["e4", "c6", "d4", "d5"], expected_move_uci: null, expected_move_san: null,
    training_recorded: false, source_account: "me_user",
  },
];

const api = (path) => {
  if (path.startsWith("/api/build/activity")) return { revision: 1, entries: [], unread_nodes: [], truncated: false };
  if (path.startsWith("/api/build/discussions")) return { threads: [] };
  if (path.startsWith("/api/auth/me")) return { id: "u1", display_name: "T", email: "t@x" };
  if (path.startsWith("/api/auth/providers")) return { google: false };
  if (path.startsWith("/api/csrf")) return { csrf_token: "x" };
  if (path.startsWith("/api/repertoires")) {
    return { repertoires: [
      { id: "rep-1", name: "Caro-Kann: Advance", color: "black", is_active: true, health: { trainable: 10, mastered: 3, weak: 2, due: 4, learning: 1, untrained: 0 } },
    ], shared: [] };
  }
  if (path.startsWith("/api/dashboard")) return { games: 0, repertoires: 1, training_sessions: 0, open_mistakes: 0, due_reviews: 5, due_soon: 1, streak: { current: 3, best: 9, trained_today: false }, recap: {}, recommendations: [] };
  // linked:true + a primary account drives appState.lichessUsername, which
  // syncReplayControls() requires before the Check button enables.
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
if (!browser) { console.error("[games-smoke] no browser"); server.close(); process.exit(2); }

const base = `http://127.0.0.1:${PORT}`;
const failures = [];

async function runViewport(vp) {
  const page = await browser.newPage({ viewport: { width: vp.width, height: vp.height } });
  await routeLichessAccount(page);
  const consoleErrors = [];
  page.on("console", (m) => { if (m.type() === "error") consoleErrors.push(m.text()); });
  page.on("pageerror", (e) => consoleErrors.push(`pageerror: ${e.message}`));
  const check = (ok, label) => { if (!ok) failures.push(`${vp.name}: ${label}`); };

  // Real-shaped compare payload on the production endpoint; no fake UI state.
  await page.route("**/api/lichess/compare", (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({ username: "self", count: GAMES.length, misses_recorded: 1, sources: ["self"], games: GAMES }),
    }));

  await page.goto(base, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(1000);
  if (vp.width > 760) {
    // Click the Games row by its real position.
    await page.mouse.move(30, 300);
    await page.waitForTimeout(400);
    const box = await page.locator('[data-testid="nav-replay"]').boundingBox();
    check(!!box, "nav-replay should expose a bounding box on the expanded rail");
    if (box) {
      await page.mouse.move(box.x + 20, box.y + box.height / 2);
      await page.waitForTimeout(120);
      await page.mouse.down();
      await page.mouse.up();
    }
  } else {
    // Mobile: bottom tab bar.
    await page.evaluate(() => document.querySelector('[data-testid="bottom-review"]').click());
  }
  await page.waitForTimeout(700);

  // Optional review screenshots (UI_V2_SHOTS=<dir> UI_V2_TAG=before|after).
  const shot = async (state) => {
    if (!process.env.UI_V2_SHOTS) return;
    await page.mouse.move(vp.width - 4, vp.height - 4); // park the pointer so the hover-expand rail is collapsed
    await page.waitForTimeout(250);
    await page.screenshot({ path: join(process.env.UI_V2_SHOTS, `games-${state}-${process.env.UI_V2_TAG || "after"}-${vp.name}.png`) });
  };
  await shot("setup");

  // Games checks by itself on entry; the ledger spans the triage column (start alignment once collapsed it to 0px).
  const ledgerWidth = await page.locator("#replay-results .ledger").first().evaluate((el) => el.getBoundingClientRect().width).catch(() => 0);
  check(ledgerWidth > vp.width * 0.4, `Games ledger should span the column, got ${Math.round(ledgerWidth)}px`);

  if (vp.width <= 760) await page.locator("#games-setup").click();
  await checkSourcePicker(page, "#games-source-add", check);
  if (vp.width <= 760) await page.locator("#games-setup").click();

  // Setup: source tray, sample select, Check button.
  const chip = await page.locator('[data-testid="games-source-chips"] .src-chip').count();
  check(chip >= 1, `source tray should show at least one chip, got ${chip}`);
  const chipText = await page.locator('[data-testid="games-source-chips"] .src-chip').first().textContent().catch(() => "");
  check(/Self|me_user/.test(chipText || ""), `source tray should show the self/account chip, got "${chipText}"`);
  const sampleOptions = await page.locator("#replay-count option").count();
  check(sampleOptions === 4, `sample select should have 4 options, got ${sampleOptions}`);
  const checkDisabled = await page.locator("#lichess-compare-btn").isDisabled().catch(() => true);
  check(!checkDisabled, "Check button should be enabled with a source selected");

  // Run the check — renders the triage from the real payload shape.
  await page.evaluate(() => document.getElementById("lichess-compare-btn").click());
  await page.waitForTimeout(900);

  // Outcome chips: real counts from the payload kinds.
  const summaryText = await page.locator("#replay-summary").textContent().catch(() => "");
  check(/1 stayed in prep/.test(summaryText || ""), `summary should count 1 stayed in prep, got "${summaryText}"`);
  check(/1 you left prep/.test(summaryText || ""), `summary should count 1 you left prep`);
  check(/1 opponent left prep/.test(summaryText || ""), `summary should count 1 opponent departure`);
  check(!/queued/.test(summaryText || ""), `queued moves belong to the notice and the game detail, not the filter strip: "${summaryText}"`);

  // The ledger header counts games, not a bare "3 shown".
  const ledgerHead = await page.locator("#replay-results .ledger .faint").textContent().catch(() => "");
  check(/^3 games/.test((ledgerHead || "").trim()), `ledger header should count games, got "${ledgerHead}"`);

  // Phone: the outcome chips are the only way to narrow the ledger.
  if (vp.width <= 760) {
    // Round 5: drawn at the 36px control height, with a 44px target round it.
    const chipHit = await page.locator("#replay-summary .sum-chip").first().evaluate((el, src) => {
      el.scrollIntoView({ block: "center" });
      return eval(src)(el);
    }, hitAreaSource);
    check(chipHit.h >= 44 && chipHit.drawnH <= 40, `outcome chips need a 44px touch target and a compact 36px chip on a phone, got ${JSON.stringify(chipHit)}`);
  }

  // Ledger: 3 rows; focused row (first, user-error) is open.
  const rows = await page.locator("#replay-results .lr[data-index]").count();
  check(rows === 3, `ledger should list 3 games, got ${rows}`);
  const openRows = await page.locator("#replay-results .lr.is-open").count();
  check(openRows === 1, `exactly one focused row, got ${openRows}`);

  // One badge word per outcome: the row badge matches the chip it is counted by.
  const badges = await page.locator("#replay-results .lr .kind-badge").allTextContents();
  check(badges.length === 3, `each ledger row should carry a badge, got ${badges.length}`);
  check(new Set(badges).size === 3, `badges should name the outcome, got ${JSON.stringify(badges)}`);
  check(badges.includes("You left prep"), `first row is the user's own departure, got ${JSON.stringify(badges)}`);
  check(badges.includes("Opponent left prep"),
    `the opponent's early departure is badged by who left, got ${JSON.stringify(badges)}`);
  check(badges.includes("Stayed in prep"), `stayed-in-prep row badge, got ${JSON.stringify(badges)}`);

  // A phone shows the ledger alone; tapping a row raises its detail as a sheet.
  const phone = vp.width < 760;
  if (phone) {
    check(!(await page.locator("#replay-results .focus-pane").isVisible()), "phone detail should wait for a tap");
    await page.locator('#replay-results .lr[aria-pressed="true"] .players').click();
    check(await page.locator(".games-panel[data-detail-open]").count() === 1, "a phone tap should raise the detail sheet");
  }
  // Focus detail: derived board + expected/played arrows for the user-error game.
  const board = await page.locator('[data-testid="replay-focus-board"] .scout-minisquare').count();
  check(board === 64, `focus board should render 64 squares, got ${board}`);
  const arrowGood = await page.locator("#replay-results .replay-arrows path.t-good").count();
  const arrowBad = await page.locator("#replay-results .replay-arrows path.t-bad").count();
  check(arrowGood === 1 && arrowBad === 1, `user-error focus should draw expected(good)+played(bad), got ${arrowGood}/${arrowBad}`);
  const focusText = await page.locator("#replay-results .focus").textContent().catch(() => "");
  check(/prep/.test(focusText || "") && /e6/.test(focusText || "") && /d5/.test(focusText || ""), "focus detail should name the expected and actual moves");
  check((await page.locator("#replay-results .focus .legend").count()) === 0, "focus should not show a standing arrow legend");
  const geometry = await page.evaluate(() => {
    const rect = (selector) => document.querySelector(selector)?.getBoundingClientRect();
    const ledger = rect("#replay-results .ledger");
    const pane = rect("#replay-results .focus-pane");
    const board = rect("#replay-results .focus-board");
    const info = rect("#replay-results .focus-info");
    return ledger && pane && board && info && {
      sideBySide: pane.left >= ledger.right,
      stacked: pane.top >= ledger.bottom - 1,
      infoBelowBoard: info.top >= board.bottom - 1,
    };
  });
  check(phone || (geometry && (vp.width >= 960 ? geometry.sideBySide : geometry.stacked)),
    "selected detail should sit alongside the ledger on desktop and below it at tablet width");
  check(geometry?.infoBelowBoard, "game info should sit below the board in the detail pane");

  const overlaysPieces = await page.evaluate(() => {
    const board = document.querySelector("#replay-results .focus-pane .scout-miniboard");
    const arrows = board?.querySelector(".replay-arrows");
    const pieces = [...(board?.querySelectorAll(".piece") || [])];
    return !!arrows && pieces.length > 0 && getComputedStyle(board).isolation === "isolate" &&
      pieces.every((piece) => Number(getComputedStyle(arrows).zIndex) > Number(getComputedStyle(piece).zIndex));
  });
  check(overlaysPieces, "Games arrows should layer above the mini-board pieces");

  const focus = page.locator("#replay-results .focus");
  if (phone) {
    // A phone swaps the ticks, readout and Reset for a strip of the moves themselves.
    const decisionPly = await focus.evaluate((el) => el.dataset.selectedPly);
    await focus.locator('.ft-move[data-ply="1"]').press("Enter");
    check(await focus.locator('.ft-move.is-current[data-ply="1"]').count() === 1,
      "tapping a move in the strip should lock the board to it");
    check(await focus.locator(".replay-arrows").count() === 0, "earlier positions should hide departure arrows");
    await focus.locator(`.ft-move[data-ply="${decisionPly}"]`).press("Enter");
    check(await focus.locator(".replay-arrows path").count() === 2, "back at the decision both arrows return");
  } else {
    await focus.locator('.ft-tick[data-ply="1"]').press("Enter");
    check((await focus.locator(".focus-scrub-readout").textContent()) === "1. e4",
      "timeline keyboard selection should lock the board to the chosen move");
    check(await focus.locator(".replay-arrows").count() === 0, "earlier positions should hide departure arrows");
    await focus.getByRole("button", { name: "Reset" }).press("Enter");
    check(await focus.locator(".replay-arrows path").count() === 2, "Reset should restore both decision arrows");
  }
  await shot("triage");

  const firstRow = page.locator('#replay-results .lr[data-index="0"]');
  if (phone) {
    await page.locator("#replay-results .focus-pane [data-detail-close]").click();
    check(await page.locator(".games-panel[data-detail-open]").count() === 0, "Done should lower the detail sheet");
    check(await page.locator("#replay-results .focus-pane").evaluate((pane) => getComputedStyle(pane).pointerEvents === "none"),
      "a closing sheet should immediately release the ledger");
  }
  await firstRow.locator(".players").click();
  if (phone) {
    // A phone tap on the open row raises it again; it never clears the selection.
    check(await firstRow.getAttribute("aria-pressed") === "true", "a phone tap should keep the row open");
    await page.keyboard.press("Escape");
    check(await page.locator(".games-panel[data-detail-open]").count() === 0, "Escape should lower the detail sheet");
    await page.locator("#replay-results .focus-pane").waitFor({ state: "hidden", timeout: 1500 });
  } else {
    await page.waitForFunction(() => !document.querySelector("#replay-results .focus"));
    check(await firstRow.getAttribute("aria-pressed") === "false", "clicking an open row should close it");
    check(await firstRow.evaluate((el) => el === document.activeElement), "the closed row should retain focus");
    await firstRow.press("Enter");
    await page.waitForSelector("#replay-results .focus");
    check(await firstRow.getAttribute("aria-pressed") === "true", "Enter should reopen the same row");
  }

  // The ledger header names the count and source; only moves added to training earn a toast.
  const sourceNotices = await page.locator(".notice").filter({ hasText: / for \S+$/ }).count();
  check(sourceNotices === 0, `Check should raise no "Fetched N games for …" notice over the results, got ${sourceNotices}`);

  // Add reply acts on the row it sits in: the opponent's departure move is
  // played into the matched repertoire (POST /api/build/edits), not just
  // opened. The fixture has no build tree, so answer the load and the write.
  await page.route("**/api/build/load**", (route) => {
    return route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({
      repertoire_id: "rep-1", name: "Caro-Kann: Advance", color: "white", revision: 1, writable: true,
      selected_node_id: "n2",
      nodes: [
        { id: "n1", parent_id: null, san: null, uci: null, fen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1", children: ["n2"] },
        { id: "n2", parent_id: "n1", san: "e4", uci: "e2e4", fen: "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1", children: [] },
      ],
      }),
    });
  });
  page.on("request", (request) => {
  });
  await page.route("**/api/build/edits", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({ revision: 2, removed: [], id_map: {}, revisions: {}, dropped: [], rejected: [], nodes: [{ id: "n1", parent_id: null, san: null, uci: null, fen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1", children: ["n2"] },
      { id: "n2", parent_id: "n1", san: "e4", uci: "e2e4", fen: "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1", children: ["n3"] },
      { id: "n3", parent_id: "n2", san: "Nf6", uci: "g8f6", fen: "rnbqkb1r/pppppppp/5n2/8/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 1 2", children: [] }] }),
  }));
  await page.locator('#replay-results .lr[data-index="1"]').evaluate((el) => el.click());
  await page.waitForTimeout(300);
  const addReply = page.locator('#replay-results .focus [data-act="build"]');
  const addReplyLog = [];
  page.on("request", (request) => {
    if (request.url().includes("/api/build/edits")) addReplyLog.push(request.postData() || "");
  });
  check((await addReply.count()) === 1, "the opponent-departure row should offer Add reply");
  if (await addReply.count()) {
    await addReply.evaluate((el) => el.click());
    // Build's sync queue flushes 2s after an edit; the write only lands then.
    await page.waitForTimeout(2600);
    check(addReplyLog.length === 1, `Add reply should write the reply into the repertoire, got ${addReplyLog.length} writes`);
    const written = addReplyLog[0] || "";
    check(written.includes("g8f6"), `Add reply should play the departure move g8f6, wrote ${written.slice(0, 160)}`);
    // Back to the games ledger for the remaining checks, with the same
    // payload on screen (the check button re-fetches it).
    await page.evaluate(() => document.querySelector('[data-testid="nav-replay"]').click());
    await page.waitForTimeout(500);
    await page.evaluate(() => document.getElementById("lichess-compare-btn").click());
    await page.waitForTimeout(900);
    check((await page.locator("#replay-results .lr[data-index]").count()) === 3, "the ledger should be back after Add reply");
  }

  // Selecting the stayed-in-prep game drops the arrows.
  await page.locator("#replay-results .lr[data-index]").nth(2).evaluate((el) => el.click());
  await page.waitForTimeout(400);
  const arrowsAfter = await page.locator("#replay-results .replay-arrows").count();
  check(arrowsAfter === 0, `stayed-in-prep focus should have no arrow overlay, got ${arrowsAfter}`);
  check((await page.locator("#replay-results .focus .legend").count()) === 0, "stayed-in-prep focus should not show a standing legend");

  // Outcome filter chip narrows the ledger to its kind.
  if (phone) await page.keyboard.press("Escape");
  await page.locator("#replay-summary [data-filter=\"user-error\"]").click();
  await page.waitForTimeout(400);
  const filtered = await page.locator("#replay-results .lr[data-index]").count();
  check(filtered === 1, `user-error filter should leave 1 row, got ${filtered}`);

  // A page change starts at the top: a page left mid-scroll used to hand its
  // offset to the next one (Settings is shorter than Games, so the browser
  // clamped instead of resetting and the next header sat off-screen).
  if (vp.width <= 760) {
    await page.evaluate(() => window.scrollTo(0, 600));
    const scrolled = await page.evaluate(() => window.scrollY);
    if (scrolled > 0) {
      await page.evaluate(() => document.querySelector('[data-view="settings"]').click());
      await page.waitForTimeout(350);
      await page.evaluate(() => document.querySelector('[data-testid="bottom-review"]').click());
      await page.waitForTimeout(500);
      const after = await page.evaluate(() => window.scrollY);
      check(after === 0, `switching views should start at the page top, got scrollY=${after}`);
      await page.evaluate(() => document.getElementById("lichess-compare-btn").click());
      await page.waitForTimeout(900);
    }
  }

  await checkGamesAnalyze(page, GAMES, check, shot);

  if (vp.width === 1440) {
    const game = { ...GAMES[0], repertoire_id: null, repertoire_name: null, departure_ply: null,
      departure_reason: "no_repertoire_for_color", in_repertoire: false, matched_plies: 0 };
    await page.route("**/api/lichess/compare", route => route.fulfill({ json: { count: 1, games: [game] } }));
    await page.locator('[data-testid="nav-replay"]').evaluate(el => el.click());
    await page.locator(vp.width <= 760 ? ".games-refresh-btn" : "#lichess-compare-btn").click();
    await page.locator('[data-act="create-prep"]').waitFor();
    await page.locator('.focus-timeline .ft-tick[data-ply="1"]').click();
    await page.locator('[data-act="create-prep"]').click();
    const dialog = page.getByRole("dialog", { name: "Create repertoire from game" });
    const chess = new Chess();
    const startingFen = chess.fen();
    chess.move("e4");
    let request;
    await page.route("**/api/repertoires/import-pgn", route => {
      request = route.request().postDataJSON();
      return route.fulfill({ json: {
        repertoire_id: "new-1", name: request.name, color: request.color, selected_node_id: "root", revision: 1,
        nodes: [
          { id: "root", parent_id: null, fen: startingFen, depth: 0 },
          { id: "reply", parent_id: "root", fen: chess.fen(), depth: 1, uci: "e2e4", san: "e4", move_number: 1, move_side: "white" },
        ],
      } });
    });
    await dialog.getByRole("button", { name: "Create", exact: true }).click();
    await page.waitForFunction(() => document.querySelector('#builder-tree [data-node-id="reply"].is-current'));
    check(request?.color === "black" && request?.pgn === "1. e4 *", "create from game must import only the selected prefix for the player's side");
  }

  // Overflow + console errors.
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
  ]) await runViewport(vp);
} finally {
  await browser.close();
  server.close();
}
if (failures.length) {
  console.error("[games-smoke] FAIL");
  for (const f of failures) console.error(`  - ${f}`);
  process.exit(1);
}
console.log("[games-smoke] ok — all three viewports render Games (tray, chips, ledger, focus board + arrows) from a real-shaped compare payload with no overflow and no console errors.");
