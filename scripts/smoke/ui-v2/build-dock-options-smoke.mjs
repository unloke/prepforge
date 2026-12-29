// Build dock options across the phone breakpoint — fixture-backed.
// The options popover is placed with inline left/top on a desktop and is the
// phone sheet (phone/study.css) below the breakpoint. With the phone Explorer
// pane picked, opened at 1440x900 and left open while the window narrows to
// 390x844, it must become the sheet
// (left 8px, full width less 16px), not keep its desktop left and fall off the
// screen; widened again, it hangs inside the window.
// Tracked UI-v2 smoke: `npm run smoke:ui-v2` (scripts/smoke/ui-v2/run-all.mjs).
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join, extname } from "node:path";
import { routeLichessExplorer } from "./lichess-profile-route.mjs";
import { checkGenerateValidation } from "./build-generate-validation.mjs";

const ROOT = fileURLToPath(new URL("../../..", import.meta.url));
const STATIC_DIR = process.env.BUILD_SMOKE_STATIC_DIR || join(ROOT, "src", "prepforge_chess", "web", "static");
const PORT = Number(process.env.BUILD_DOCK_OPTIONS_SMOKE_PORT || 8814);
const MIME = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".wasm": "application/wasm", ".json": "application/json; charset=utf-8", ".svg": "image/svg+xml" };

const START = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
const E4 = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1";
const NODES = [
  { id: "n0", parent_id: null, depth: 0, san: null, uci: null, fen: START, fen_before: null, fen_after: START, move_number: 1, ply: 0, move_side: "white", is_mainline: false, is_enabled: true, is_prepared: false, mastery: null, maia_probability: null },
  { id: "n1", parent_id: "n0", depth: 1, san: "e4", uci: "e2e4", fen: E4, fen_before: START, fen_after: E4, move_number: 1, ply: 1, move_side: "white", side_to_move: "black", source: "manual", is_mainline: true, is_enabled: true, is_prepared: false, mastery: null, maia_probability: null, arrows: [], circles: [] },
];
const REP = { id: "rep-1", name: "Caro-Kann: Advance", color: "black", root_fen: START, notes: "", tags: [], is_active: true, team_id: null, visibility: "private", health: { trainable: 1, mastered: 0, weak: 0, due: 0, learning: 0, untrained: 1 } };
const api = (path) => {
  if (path.startsWith("/api/build/activity")) return { revision: 1, entries: [], unread_nodes: [], truncated: false };
  if (path.startsWith("/api/build/discussions")) return { threads: [] };
  if (path.startsWith("/api/auth/me")) return { id: "u1", display_name: "Smoke Tester", email: "s@x.test" };
  if (path.startsWith("/api/auth/providers")) return { google: false };
  if (path.startsWith("/api/csrf")) return { csrf_token: "x" };
  if (path.startsWith("/api/build/load")) return { repertoire_id: "rep-1", name: REP.name, color: "black", writable: true, selected_node_id: "n1", root_fen: START, nodes: NODES };
  if (path.startsWith("/api/repertoires")) return { repertoires: [REP], shared: [] };
  if (path.startsWith("/api/lichess/explorer")) return { opening: { eco: "B10", name: "Caro-Kann Defense" }, moves: [{ uci: "c7c6", san: "c6", white: 6100, draws: 5600, black: 6540 }] };
  if (path.startsWith("/api/teams")) return { teams: [] };
  if (path.startsWith("/api/lichess")) return { accounts: [] };
  return {};
};

const server = createServer(async (req, res) => {
  res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
  res.setHeader("Cross-Origin-Embedder-Policy", "require-corp");
  const url = new URL(req.url, "http://x");
  if (url.pathname.startsWith("/api/")) {
    if (url.pathname === "/api/build/edits") {
      let body = "";
      for await (const chunk of req) body += chunk;
      for (const { node, arrows, circles } of JSON.parse(body).ops) {
        annotationWrites.push({ arrows, circles });
        Object.assign(NODES.find((stored) => stored.id === node), { arrows, circles });
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ revision: 1, role: "owner", nodes: [], removed: [], id_map: {}, revisions: {}, dropped: [], rejected: [] }));
      return;
    }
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
  } catch {
    res.writeHead(404);
    res.end();
  }
});
await new Promise((r) => server.listen(PORT, r));

const { chromium } = await import("playwright");
let browser;
for (const channel of ["msedge", "chrome", undefined]) {
  try { browser = await chromium.launch({ headless: true, ...(channel ? { channel } : {}) }); break; }
  catch { /* next */ }
}
if (!browser) { console.error("[dock-options-smoke] no chromium-based browser available"); server.close(); process.exit(2); }

const failures = [];
const annotationWrites = [];
const check = (ok, label) => { if (!ok) failures.push(label); };
try {
  NODES[1].arrows = ["c4f7"];
  NODES[1].notes = "Keep this note";
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  await routeLichessExplorer(page, () => api("/api/lichess/explorer"));
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(`http://127.0.0.1:${PORT}`, { waitUntil: "domcontentloaded" });
  const row = page.locator('#dashboard-repertoires .lib-row[data-repertoire-id="rep-1"]');
  await row.waitFor({ state: "visible", timeout: 15000 });
  await row.dblclick();
  await page.locator("#build-rep-name").filter({ hasText: "Caro-Kann" }).waitFor({ state: "attached", timeout: 15000 });
  if (process.env.BUILD_GENERATE_ONLY) {
    await checkGenerateValidation(page, check);
  } else {
  const arrow = page.locator("#build-annotations .annot-user");
  await arrow.first().waitFor();
  await page.evaluate(() => {
    window.boardDismissEvents = [];
    for (const type of ["pointerdown", "pointerup", "mousedown", "mouseup", "click", "touchstart", "touchend"]) {
      document.getElementById("build-board").addEventListener(type, () => window.boardDismissEvents.push(type));
    }
  });
  await page.locator("#build-menu").tap();
  await page.locator("#repertoire-context-menu:popover-open").waitFor();
  const square = await page.locator('#build-board [data-square="d3"]').boundingBox();
  await page.touchscreen.tap(square.x + square.width / 2, square.y + square.height / 2);
  await page.locator("#repertoire-context-menu:popover-open").waitFor({ state: "hidden" });
  await page.waitForTimeout(300);
  if (process.env.BUILD_MENU_SCREENSHOT) await page.screenshot({ path: process.env.BUILD_MENU_SCREENSHOT, animations: "disabled" });
  check(await arrow.count() > 0, "menu dismissal must preserve the saved arrow");
  check((await page.evaluate(() => window.boardDismissEvents)).length === 0, "menu dismissal must not deliver any gesture events to the board");
  check(annotationWrites.length === 0, "menu dismissal must not write annotations");
  await page.reload();
  await page.locator("#build-board .square").first().waitFor();
  await page.waitForTimeout(300);
  check(await arrow.count() > 0, "saved arrow must survive reload after dismissal");
  check(NODES[1].notes === "Keep this note", "menu dismissal must preserve text notes");
  // A tap keeps the saved marks, and so does letting go early; a full hold clears them.
  await page.locator('#build-board [data-square="d3"]').tap();
  await page.mouse.move(square.x + square.width / 2, square.y + square.height / 2);
  await page.mouse.down();
  await page.waitForTimeout(350);
  await page.mouse.up();
  await page.waitForTimeout(400);
  check(await arrow.count() > 0 && annotationWrites.length === 0, "a tap or a short hold must keep the marks");
  const write = page.waitForResponse((response) => response.url().endsWith("/api/build/edits"));
  await page.mouse.down();
  await write;
  await page.mouse.up();
  check(annotationWrites.at(-1)?.arrows.length === 0, "a full hold must clear the marks");
  const writesAfterClear = annotationWrites.length;
  await page.locator("#build-menu").tap();
  await page.touchscreen.tap(square.x + square.width / 2, square.y + square.height / 2);
  check(await page.locator("#repertoire-context-menu:popover-open").count() === 0, "dismissal must work on an unmarked board");
  await page.locator("#build-menu").focus();
  await page.keyboard.press("Enter");
  await page.locator("#repertoire-context-menu:popover-open").waitFor();
  await page.keyboard.press("Escape");
  await page.locator("#repertoire-context-menu:popover-open").waitFor({ state: "hidden" });
  check(annotationWrites.length === writesAfterClear, "empty-board and keyboard dismissal must not write annotations");
  console.log(`[build-menu-dismiss] ${failures.length ? "FAIL" : "ok"} — touch dismissal, no board events/writes, reload persistence, hold to clear`);
  const longPressFailures = failures.length;
  const move = page.locator('#builder-tree .mtree-move[data-node-id="n1"]');
  const moveMenu = page.locator("#node-context-menu:popover-open");
  await page.locator("#build-board").click({ position: { x: 1, y: 1 } });
  await page.keyboard.press("ArrowLeft");
  await move.tap();
  check(await move.evaluate((el) => el.classList.contains("is-current")), "short tap must select the move");
  check(await moveMenu.count() === 0, "short tap must not open the move menu");
  const touch = await page.context().newCDPSession(page);
  const moveBox = await move.boundingBox();
  await touch.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: moveBox.x + moveBox.width / 2, y: moveBox.y + moveBox.height / 2 }] });
  await page.waitForTimeout(700);
  check(await moveMenu.count() === 1, "long press must open the move menu while held");
  await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await page.waitForTimeout(50);
  check(await moveMenu.count() === 1, "move menu must stay open after long-press release");
  if (process.env.BUILD_LONG_PRESS_SCREENSHOT) await page.screenshot({ path: process.env.BUILD_LONG_PRESS_SCREENSHOT, scale: "css", animations: "disabled" });
  if (await moveMenu.count()) {
    await moveMenu.locator('[data-action="add_comment"]').tap();
    await page.getByRole("dialog", { name: "Note on 1. e4", exact: true }).waitFor();
    await page.getByRole("button", { name: "Cancel", exact: true }).tap();
  }
  await page.locator("#build-menu").tap();
  await page.locator('#repertoire-context-menu [data-action="build-node-menu"]').tap();
  check(await moveMenu.count() === 1, "More → Options must still open the move menu");
  await page.keyboard.press("Escape");
  console.log(`[build-long-press] ${failures.length > longPressFailures ? "FAIL" : "ok"} — short tap selects; hold/release keeps menu open; note action and More → Options work`);
  // The phone pane the user picked is kept when the window widens.
  await page.locator('#build-panes [data-pane="explorer"]').click();
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.waitForTimeout(300);
  await page.locator("#build-dock-opts").click();
  await page.locator("#build-dock-tools:popover-open").waitFor({ timeout: 4000 });

  const box = () => page.evaluate(() => {
    const el = document.getElementById("build-dock-tools");
    const r = el.getBoundingClientRect();
    return { open: el.matches(":popover-open"), left: Math.round(r.left), right: Math.round(r.right), top: Math.round(r.top), bottom: Math.round(r.bottom), width: Math.round(r.width), vw: innerWidth, vh: innerHeight };
  });
  const inside = (b) => b.left >= 0 && b.right <= b.vw && b.top >= 0 && b.bottom <= b.vh;
  const desk = await box();
  check(desk.open && inside(desk), `desktop: options should open inside the window: ${JSON.stringify(desk)}`);

  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(300);
  const phone = await box();
  check(phone.open, "phone: options should stay open across the resize");
  check(Math.abs(phone.left - 8) <= 1 && Math.abs(phone.width - 374) <= 1 && inside(phone), `phone: options should be the sheet (left 8, width 374) inside the window: ${JSON.stringify(phone)}`);

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.waitForTimeout(300);
  const back = await box();
  check(!back.open || inside(back), `desktop again: open options should hang inside the window: ${JSON.stringify(back)}`);
  check(errors.length === 0, `page errors: ${errors.join(" | ")}`);
  await page.keyboard.press("Escape");
  await checkGenerateValidation(page, check);
  }
} finally {
  await browser.close();
  server.close();
}

if (failures.length) {
  console.error("[dock-options-smoke] FAIL");
  for (const f of failures) console.error(`  - ${f}`);
  process.exit(1);
}
console.log("[dock-options-smoke] ok — the Build dock options follow the window across the phone breakpoint.");
