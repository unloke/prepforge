// Repertoire workspace (Build) viewport smoke — fixture-backed.
// Serves the built static/ tree, intercepts /api/* with real-shape fixtures
// (signed-in account + one repertoire with a real e5/Bf5/Nc6-style fork), and at
// 1440x900 / 1180x900 / 390x844 checks:
//   - no horizontal overflow, no console/page errors
//   - rep header + board label render; sync chip reads Saved
//   - the current move is the one marked token; fork bar appears at the fork with chips + count
//   - a rendered practical share (maia_probability) shows on a chip
//   - trained moves carry mastery classes without a standing legend
//   - the dock tabs (Explorer/Coverage/Engine) are a single-select tablist and
//     the Explorer tab is open by default with real W/D/L rows
// Tracked UI-v2 smoke: run the whole eight-view suite with
// `npm run smoke:ui-v2` (scripts/smoke/ui-v2/run-all.mjs).
import { createServer } from "node:http";
import { checkPhoneBoard } from "./phone-board.mjs";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join, extname } from "node:path";
import { routeLichessAccount, routeLichessExplorer } from "./lichess-profile-route.mjs";

const ROOT = fileURLToPath(new URL("../../..", import.meta.url));
const STATIC_DIR = join(ROOT, "src", "prepforge_chess", "web", "static");
const PORT = Number(process.env.BUILD_SMOKE_PORT || 8794);
// Use a running local build while retaining fixture-backed API responses.
const BASE_URL = process.env.BUILD_SMOKE_URL || "";

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".wasm": "application/wasm",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
};

// One repertoire, one real fork at e5: mainline 3...Bf5 (generated — carries a
// real-shaped maia_probability), alternative 3...Na6 (manual — no probability).
// Own-side nodes carry mastery so the tree colours have real training data:
// the tree is served without it, and /api/train/mastery serves it, as the
// server does.
// FENs are chess.js-verified (1.e4 c6 2.d4 d5 3.e5 with Bf5/Na6 branches).
const BUILD_NODES = [
  { id: "n0", parent_id: null, depth: 0, san: null, uci: null, fen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1", fen_before: null, fen_after: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1", move_number: 1, ply: 0, move_side: "white", is_mainline: false, is_enabled: true, is_prepared: false, mastery: null, maia_probability: null },
  { id: "n1", parent_id: "n0", depth: 1, san: "e4", uci: "e2e4", fen: "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1", fen_before: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1", fen_after: "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1", move_number: 1, ply: 1, move_side: "white", side_to_move: "black", source: "manual", is_mainline: true, is_enabled: true, is_prepared: false, mastery: null, maia_probability: null, arrows: [], circles: [] },
  { id: "n2", parent_id: "n1", depth: 2, san: "c6", uci: "c7c6", fen: "rnbqkbnr/pp1ppppp/2p5/8/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2", fen_before: "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1", fen_after: "rnbqkbnr/pp1ppppp/2p5/8/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2", move_number: 1, ply: 2, move_side: "black", side_to_move: "white", source: "manual", is_mainline: true, is_enabled: true, is_prepared: true, mastery: "mastered", maia_probability: null, arrows: [], circles: [] },
  { id: "n3", parent_id: "n2", depth: 3, san: "d4", uci: "d2d4", fen: "rnbqkbnr/pp1ppppp/2p5/8/3PP3/8/PPP2PPP/RNBQKBNR b KQkq - 0 2", fen_before: "rnbqkbnr/pp1ppppp/2p5/8/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2", fen_after: "rnbqkbnr/pp1ppppp/2p5/8/3PP3/8/PPP2PPP/RNBQKBNR b KQkq - 0 2", move_number: 2, ply: 3, move_side: "white", side_to_move: "black", source: "manual", is_mainline: true, is_enabled: true, is_prepared: false, mastery: null, maia_probability: null, arrows: [], circles: [] },
  { id: "n4", parent_id: "n3", depth: 4, san: "d5", uci: "d7d5", fen: "rnbqkbnr/pp2pppp/2p5/3p4/3PP3/8/PPP2PPP/RNBQKBNR w KQkq - 0 3", fen_before: "rnbqkbnr/pp1ppppp/2p5/8/3PP3/8/PPP2PPP/RNBQKBNR b KQkq - 0 2", fen_after: "rnbqkbnr/pp2pppp/2p5/3p4/3PP3/8/PPP2PPP/RNBQKBNR w KQkq - 0 3", move_number: 2, ply: 4, move_side: "black", side_to_move: "white", source: "manual", is_mainline: true, is_enabled: true, is_prepared: true, mastery: "learning", maia_probability: null, arrows: [], circles: [] },
  { id: "n5", parent_id: "n4", depth: 5, san: "e5", uci: "e4e5", fen: "rnbqkbnr/pp2pppp/2p5/3pP3/3P4/8/PPP2PPP/RNBQKBNR b KQkq - 0 3", fen_before: "rnbqkbnr/pp2pppp/2p5/3p4/3PP3/8/PPP2PPP/RNBQKBNR w KQkq - 0 3", fen_after: "rnbqkbnr/pp2pppp/2p5/3pP3/3P4/8/PPP2PPP/RNBQKBNR b KQkq - 0 3", move_number: 3, ply: 5, move_side: "white", side_to_move: "black", source: "manual", is_mainline: true, is_enabled: true, is_prepared: false, mastery: null, maia_probability: null, arrows: [], circles: [] },
  { id: "n6", parent_id: "n5", depth: 6, san: "Bf5", uci: "c8f5", fen: "rn1qkbnr/pp2pppp/2p5/3pPb2/3P4/8/PPP2PPP/RNBQKBNR w KQkq - 1 4", fen_before: "rnbqkbnr/pp2pppp/2p5/3pP3/3P4/8/PPP2PPP/RNBQKBNR b KQkq - 0 3", fen_after: "rn1qkbnr/pp2pppp/2p5/3pPb2/3P4/8/PPP2PPP/RNBQKBNR w KQkq - 1 4", move_number: 3, ply: 6, move_side: "black", side_to_move: "white", source: "generated_maia3", is_mainline: true, is_enabled: true, is_prepared: true, mastery: "due", maia_probability: 0.481, arrows: [], circles: [] },
  { id: "n7", parent_id: "n5", depth: 6, san: "Na6", uci: "b8a6", fen: "r1bqkbnr/pp2pppp/n1p5/3pP3/3P4/8/PPP2PPP/RNBQKBNR w KQkq - 1 4", fen_before: "rnbqkbnr/pp2pppp/2p5/3pP3/3P4/8/PPP2PPP/RNBQKBNR b KQkq - 0 3", fen_after: "r1bqkbnr/pp2pppp/n1p5/3pP3/3P4/8/PPP2PPP/RNBQKBNR w KQkq - 1 4", move_number: 3, ply: 6, move_side: "black", side_to_move: "white", source: "manual", is_mainline: false, is_enabled: true, is_prepared: false, mastery: "weak", maia_probability: null, arrows: [], circles: [] },
];

// A large repertoire: 30 lines from the root, each running to move 9 (511
// nodes). This is the tree that used to run out of the right-hand panel: the
// .tree-wrap is a flex item with shrink 0, so it kept its content height,
// pushed the panel's card to the top of the screen and scrolled the page under
// the board. FENs are placeholders - nothing moves on them.
const BIG_TREE_FENS = [
  "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
  "rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2",
  "rnbqkbnr/pppp1ppp/8/4p3/2N1P3/8/PPPP1PPP/R1BQKBNR b KQkq - 1 2",
  "r1bqkbnr/pppp1ppp/2n5/4p3/2N1P3/8/PPPP1PPP/R1BQKBNR w KQkq - 2 3",
  "r1bqkbnr/pppp1ppp/2n5/4p3/2N1P3/5N2/PPPP1PPP/R1BQKB1R b KQkq - 3 3",
  "r1bqkbnr/pppp1ppp/2n5/4p3/2N1P3/5N2/PPPP1PPP/R1BQKB1R w KQkq - 4 4",
];
const BIG_TREE_SAN = ["c5", "c3", "g3", "a3", "h3", "f4", "b3", "e3", "a6", "h6", "Bb4", "Be7", "Nc6", "Nf6", "Qc7", "Qe7", "O-O", "d6", "d5", "e6"];
function bigBuildNodes() {
  const nodes = [];
  let next = 0;
  const push = (parentId, depth, san) => {
    const id = "b" + next++;
    nodes.push({
      id, parent_id: parentId, depth, san: depth % 2 === 1 ? san : "x" + san, uci: "a7a6",
      move_number: Math.ceil(depth / 2), ply: depth, move_side: depth % 2 === 1 ? "white" : "black",
      fen: BIG_TREE_FENS[depth % BIG_TREE_FENS.length],
      fen_before: BIG_TREE_FENS[(depth - 1) % BIG_TREE_FENS.length],
      fen_after: BIG_TREE_FENS[depth % BIG_TREE_FENS.length],
      source: "manual", is_mainline: true, is_enabled: true, is_prepared: false,
      mastery: null, maia_probability: null, arrows: [], circles: [],
    });
    return id;
  };
  const root = push(null, 0, null);
  for (let line = 0; line < 30; line += 1) {
    let parent = root;
    for (let d = 1; d <= 17; d += 1) parent = push(parent, d, BIG_TREE_SAN[(line + d) % BIG_TREE_SAN.length]);
  }
  return nodes;
}

const treeOnly = (nodes) => nodes.map(({ mastery: _mastery, ...node }) => node);
const MASTERY = Object.fromEntries(BUILD_NODES.filter((node) => node.mastery).map((node) => [node.id, node.mastery]));

const api = (path) => {
  // Only rep-1's colour: an answer for another tree is dropped by the client.
  if (path.startsWith("/api/train/mastery")) return { repertoire_id: "rep-1", mastery: MASTERY };
  if (path.startsWith("/api/build/activity")) return { revision: 1, entries: [], unread_nodes: [], truncated: false };
  if (path.startsWith("/api/build/discussions")) return { threads: [] };
  if (path.startsWith("/api/auth/me")) return { id: "u1", display_name: "Smoke Tester", email: "s@x.test" };
  if (path.startsWith("/api/auth/providers")) return { google: false };
  if (path.startsWith("/api/csrf")) return { csrf_token: "x" };
  // Shared-link payload (writable:false) — the read-only state the static
  // Opus host must render without any runtime banner injection.
  if (path.startsWith("/api/shared/")) {
    return {
      repertoire_id: "rep-shared", name: "Sicilian Najdorf (shared)", color: "black",
      role: "copy", shared: true, writable: false, selected_node_id: "n5", root_fen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
      nodes: treeOnly(BUILD_NODES),
    };
  }
  if (path.startsWith("/api/build/load") && decodeURIComponent(path).includes("rep-big")) {
    return {
      repertoire_id: "rep-big", name: "Wide Repertoire", color: "black",
      writable: true, selected_node_id: "b0", root_fen: BIG_TREE_FENS[0], nodes: treeOnly(bigBuildNodes()),
    };
  }
  if (path.startsWith("/api/build/load")) {
    return {
      repertoire_id: "rep-1", name: "Caro-Kann: Advance", color: "black",
      writable: true, selected_node_id: "n5", root_fen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
      nodes: treeOnly(BUILD_NODES),
    };
  }
  if (path.startsWith("/api/repertoires")) {
    return {
      repertoires: [
        { id: "rep-1", name: "Caro-Kann: Advance", color: "black", root_fen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1", notes: "", tags: [], is_active: true, team_id: null, visibility: "private", health: { trainable: 3, mastered: 1, weak: 1, due: 1, learning: 1, untrained: 0 } },
        { id: "rep-big", name: "Wide Repertoire", color: "black", root_fen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1", notes: "", tags: [], is_active: false, team_id: null, visibility: "private", health: { trainable: 3, mastered: 1, weak: 1, due: 1, learning: 1, untrained: 0 } },
      ],
      shared: [],
    };
}
  if (path.startsWith("/api/dashboard")) {
    return { games: 0, repertoires: 1, training_sessions: 0, open_mistakes: 0, due_reviews: 0, due_soon: 0, streak: { current: 0, best: 0, trained_today: false }, recap: { moves_reviewed_7d: 0, mastered_now: 0, mastered_delta: 0, weak_now: 0, weak_delta: 0 }, recommendations: [] };
  }
  if (path.startsWith("/api/lichess/explorer")) {
    return {
      opening: { eco: "B12", name: "Caro-Kann: Advance Variation" },
      moves: [
        { uci: "c8f5", san: "Bf5", white: 6100, draws: 5600, black: 6540 },
        { uci: "c8g4", san: "Bg4", white: 1120, draws: 900, black: 1080 },
        { uci: "e7e6", san: "e6", white: 610, draws: 800, black: 700 },
      ],
    };
  }
  if (path.startsWith("/api/teams")) return { teams: [] };
  // The Explorer's token is the linked account's: without one there is no Explorer.
  if (path.startsWith("/api/lichess")) return { linked: true, accounts: [{ id: "a1", username: "me_user", is_primary: true }] };
  if (path.startsWith("/api/settings")) return {};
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
  } catch {
    res.writeHead(404);
    res.end("nope");
  }
});
if (!BASE_URL) await new Promise((r) => server.listen(PORT, r));

const { chromium } = await import("playwright");
let browser;
for (const channel of ["msedge", "chrome", undefined]) {
  try { browser = await chromium.launch({ headless: true, ...(channel ? { channel } : {}) }); break; }
  catch { /* next */ }
}
if (!browser) { console.error("[build-smoke] no chromium-based browser available"); server.close(); process.exit(2); }

const base = BASE_URL || `http://127.0.0.1:${PORT}`;
const failures = [];

async function fixturePage(options) {
  const page = await browser.newPage(options);
  await routeLichessAccount(page);
  await routeLichessExplorer(page, (url) => api(`/api/lichess/explorer${url.search}`));
  if (BASE_URL) await page.route("**/api/**", (route) => {
    const url = new URL(route.request().url());
    return route.fulfill({ json: api(url.pathname + url.search) });
  });
  return page;
}

async function checkAtlas(atlas, check, { empty = false, shared = false } = {}) {
  const checkProfile = async () => {
    await atlas.locator('[data-atlas-content][aria-busy="false"]').waitFor();
    check(await atlas.locator('.atlas-index [role="alert"]').count() === 0, "Atlas calculation completes");
    check(await atlas.locator(".atlas-fingerprint").count() === 1, "Atlas draws its pentagon");
    const labels = await atlas.locator(".atlas-facet text:last-child").allTextContents();
    check(JSON.stringify(labels) === JSON.stringify(["Replies", "Reach", "Depth", "Consistency", "Ease"]),
      `five move-graph facets render: ${labels.join(", ")}`);
    const score = (await atlas.locator(".atlas-index strong").textContent()).trim();
    const inRange = (value) => /^\d+$/.test(value) && Number(value) >= 0 && Number(value) <= 100;
    check(empty ? score === "—" : inRange(score), `Atlas total is ${empty ? "unknown" : "within 0–100"}, got ${score}`);
    const facets = await atlas.locator(".atlas-facet-value").allTextContents();
    check(facets.length === 5 && facets.every((value) => empty ? value === "—" : value === "—" || inRange(value)),
      "facets expose bounded diagnostics or an inapplicable dash");
    const known = facets.filter((value) => value !== "—").length;
    check(await atlas.locator(".atlas-envelope").count() === (known >= 3 ? 1 : 0),
      "radar draws a polygon only with at least three known facets");
    check(await atlas.locator(".atlas-vertex").count() === known,
      "radar has exactly one measured vertex per known facet");
  };
  const checkTree = async (moves, routes, depth) => {
    await checkProfile();
    const foot = atlas.locator(".atlas-foot");
    for (const text of [`${routes} ${routes === 1 ? "route" : "routes"}`, `${moves} ${moves === 1 ? "move" : "moves"}`, `${depth} deep`]) {
      check(await foot.locator("span").filter({ hasText: new RegExp(`^${text}$`) }).count() === 1, `Atlas shows ${text}`);
    }
    const lines = await atlas.locator(".atlas-branches button").count();
    check(lines <= 5 && (empty || lines > 0), `Atlas names a few main lines, got ${lines}`);
  };
  check(await atlas.locator("[data-assess], [data-depth]").count() === 0, "Atlas has no engine assessment or horizon controls");
  check(await atlas.getByRole("button", { name: "Close", exact: true }).isVisible(), "Atlas close is available");
  check(await atlas.locator("[data-atlas-coverage]").count() === (shared ? 0 : 1),
    "Atlas should offer coverage only in a signed-in workspace");
  check(await atlas.locator("[data-atlas-train]").count() === (empty || shared ? 0 : 1),
    "Atlas should offer training when the workspace has practice targets");
  await checkTree(empty ? 0 : 7, empty ? 0 : 2, empty ? 0 : 3);
  const branchScope = atlas.getByRole("button", { name: "Current position", exact: true });
  if (empty) {
    check(await branchScope.count() === 0, "Atlas at the root has no branch scope");
  } else if (!shared) {
    await branchScope.click();
    await checkTree(2, 2, 3);
    check(await branchScope.getAttribute("aria-pressed") === "true", "Atlas marks the selected branch scope");
    await atlas.getByRole("button", { name: "Whole repertoire", exact: true }).click();
    await checkTree(7, 2, 3);
  }
}

async function runViewport(vp) {
  const page = await fixturePage({ viewport: { width: vp.width, height: vp.height } });
  const consoleErrors = [];
  page.on("console", (m) => { if (m.type() === "error") consoleErrors.push(m.text()); });
  page.on("pageerror", (e) => consoleErrors.push(`pageerror: ${e.message}`));
  const check = (ok, label) => { if (!ok) failures.push(`${vp.name}: ${label}`); };

  await page.goto(base, { waitUntil: "domcontentloaded" });
  // Wait for the real hydrated row, not a fixed sleep. This smoke has no
  // Playwright auto-wait on this path, so a slow CI runner (the Library
  // smoke took 47s there vs 4.5s locally) could click before the delegated
  // dashboard handler was bound - which surfaced as
  // 'rep header should show Caro-Kann, got "No repertoire open"'.
  await page.locator('#dashboard-repertoires .lib-row[data-repertoire-id="rep-1"]')
    .waitFor({ state: "visible", timeout: 15000 });

  // Open the workspace the way users do: double-click the repertoire row in the
  // Library (selects + previews on first click, opens Build on the second).
  await page.locator('#dashboard-repertoires .lib-row[data-repertoire-id="rep-1"]').dblclick();
  // Same reasoning for the build load: wait until the header actually carries
  // the repertoire instead of hoping 1s was enough.
  await page.locator("#build-rep-name")
    .filter({ hasText: "Caro-Kann" })
    .waitFor({ state: "attached", timeout: 15000 });

  // Rep header shows the real repertoire from /api/build/load.
  const repName = await page.locator("#build-rep-name").textContent().catch(() => "");
  check(repName.includes("Caro-Kann"), `rep header should show Caro-Kann, got "${repName}"`);
  // Round 5: one full-width board under every pane tab; plain 36px tabs.
  if (vp.width <= 760) {
    for (const pane of ["moves", "explorer", "coverage", "moves"]) {
      const tab = page.locator(`#build-panes [data-pane="${pane}"]`);
      if (!(await tab.isVisible())) continue;
      await tab.click();
      await page.waitForTimeout(150);
      const held = await checkPhoneBoard(page, { view: "view-build", board: "build-board", tabs: "#build-panes [role=tab]", label: `Build ${pane}` });
      for (const f of held.fails) check(false, f);
    }
    const bannerProbe = await page.evaluate(async () => {
      const settle = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const banner = document.getElementById("build-engine-banner");
      const rect = () => {
        const r = document.getElementById("build-board").getBoundingClientRect();
        return { x: r.x, y: r.y, width: r.width, height: r.height };
      };
      const original = { hidden: banner.hidden, html: banner.innerHTML };
      banner.hidden = true;
      await settle();
      const hiddenRect = rect();
      banner.innerHTML = '<b class="engine-banner-title">Engine unavailable</b><p class="engine-banner-action">Use browser analysis.</p>';
      banner.hidden = false;
      await settle();
      const shownRect = rect();
      banner.hidden = original.hidden;
      banner.innerHTML = original.html;
      await settle();
      const delta = Object.fromEntries(Object.keys(hiddenRect).map((key) => [key, Math.abs(hiddenRect[key] - shownRect[key])]));
      return { hiddenRect, shownRect, delta };
    });
    check(Object.values(bannerProbe.delta).every((value) => value <= 1),
      `Build's engine banner must not move the phone board: ${JSON.stringify(bannerProbe)}`);
    // 2026-11-11: the bar is flip and ‹ › at the thumb (a held arrow jumps to
    // the end); the shown move is the title's subline.
    const nav = await page.evaluate(() => {
      const box = (el) => { const r = el?.getBoundingClientRect(); return r && r.width ? { l: Math.round(r.left), r: Math.round(r.right), t: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) } : null; };
      const ply = document.getElementById("build-head-ply");
      return { arrows: ["build-parent", "build-next"].map((id) => box(document.getElementById(id))), ply: box(ply) && ply.textContent.trim() };
    });
    const [parent, next] = nav.arrows;
    check(nav.arrows.every(Boolean) && parent.t === next.t && parent.h >= 32 && parent.r <= next.l,
      `Repertoire's phone bar must show prev/next in one row: ${JSON.stringify(nav)}`);
    check(!!nav.ply, `the title's subline must name the shown move: ${JSON.stringify(nav)}`);
  }

  // Writable state: the shared host stays in the DOM but hidden — the writable
  // panel must not carry a leftover read-only banner from a previous state.
  const bannerWritable = await page.locator('[data-testid="shared-banner"]').evaluate((el) => ({
    hidden: el.hidden,
    connected: el.isConnected,
    inPanel: !!el.closest("#view-build .sidebar"),
    parentIsSidebar: el.parentElement.matches("#view-build .sidebar, #view-build .sidebar > .panel-body"),
  })).catch(() => null);
  check(!!bannerWritable, "shared banner host should exist in the writable state");
  check(bannerWritable?.hidden === true, `writable state should hide the shared banner, got hidden=${bannerWritable?.hidden}`);
  check(bannerWritable?.inPanel === true, "shared banner host should live inside the Build Opus panel");
  check(bannerWritable?.parentIsSidebar === true, "shared banner host should be a direct child of the Build sidebar (no injected wrapper)");

  // Board bar: label + sync chip (writable rep, nothing pending -> Saved).
  const label = await page.locator("#build-board-label").textContent().catch(() => "");
  check(label.length > 0, "board label should be non-empty");
  const sync = await page.locator("#build-sync").textContent().catch(() => "");
  check(/Saved/.test(sync), `sync chip should read Saved, got "${sync}"`);

  // The tree is the position: we load at n5 = e5, and that move is the one
  // current token (there is no separate trail).
  const current = await page.locator("#builder-tree .mtree-move.is-current").allTextContents();
  check(current.length === 1 && /e5/.test(current[0]), `expected 3.e5 as the one current move, got ${JSON.stringify(current)}`);
  check((await page.locator(".crumbs, #build-tree-meta").count()) === 0, "the panel should carry no position trail");

  // Build header: the size summary is a caption on the repertoire's name (its
  // tooltip), and the head holds no Generate button: the ⋯ menu reaches it at
  // every position, so the head never changes shape as the position does.
  const repStats = await page.locator("#build-rep-name").getAttribute("title").catch(() => "");
  check(/2 lines · 7 moves/.test(repStats || ""), `the repertoire's name should carry "2 lines · 7 moves", got "${repStats}"`);
  check((await page.locator("#build-generate-node").count()) === 0, "the head should carry no Generate button");
  await page.locator('[data-testid="build-menu"]').click();
  await page.waitForTimeout(150);
  const moreItems = await page.locator("#repertoire-context-menu button").allTextContents();
  check(moreItems.some((t) => /^Options for 3./.test(t)), `the More menu should carry the current move's entry, got ${moreItems.join(" | ")}`);
  check(moreItems.some((t) => /^Explore/.test(t)), `the More menu should carry Explore, got ${moreItems.join(" | ")}`);
  check(!moreItems.some((t) => /^Generate moves/.test(t)), "Generate should be inside Explore");
  await page.locator('#repertoire-context-menu [data-action="explore"]').focus();
  await page.keyboard.press("ArrowRight");
  check(await page.locator('#repertoire-context-menu [data-action="build-generate"]').isVisible(), "Explore should offer Generate moves");
  await page.keyboard.press("ArrowLeft");
  check(await page.locator('#repertoire-context-menu [data-action="explore"]').evaluate((el) => el === document.activeElement), "back should restore focus to Explore");
  await page.keyboard.press("Escape");
  await page.evaluate(() => { const m = document.getElementById("repertoire-context-menu"); if (m) m.hidden = true; });
  await page.waitForTimeout(100);

  // Fork bar at e5: two chips, count, and the real practical share on Bf5.
  const barVisible = await page.locator("#build-branchbar:not([hidden])").count();
  check(barVisible === 1, "fork bar should be visible at the e5 fork");
  const chips = await page.locator("#build-branchbar .fork-chip").count();
  check(chips === 2, `fork bar should have 2 chips, got ${chips}`);
  const count = await page.locator("#build-branchbar .count").textContent().catch(() => "");
  check(count === "2 options", `fork count should read "2 options", got "${count}"`);
  if (vp.width <= 760) {
    for (const [width, height] of [[375, 550], [375, 620], [375, 550], [360, 600], [667, 310], [844, 390], [768, 910], [412, 685], [vp.width, vp.height]]) {
      await page.setViewportSize({ width, height });
      await page.waitForFunction(h => document.documentElement.style.getPropertyValue("--viewport-height") === h + "px", height);
      const hits = await page.locator("#build-branchbar").evaluate(el => {
        const bar = document.querySelector("#view-build .board-bar").getBoundingClientRect();
        const rect = el.getBoundingClientRect();
        const tree = document.querySelector("#view-build .tree-wrap");
        const separate = rect.top >= bar.bottom || rect.left >= bar.right || rect.bottom <= bar.top;
        return separate && bar.bottom <= visualViewport.height + 1 &&
          tree.clientHeight >= 28 &&
          [document.getElementById("build-flip"), ...el.querySelectorAll(".fork-chip, .fork-close")].every(button => {
            const r = button.getBoundingClientRect();
            return button.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
          });
      });
      check(hits, `branch controls must be reachable at ${width}x${height} without scrolling`);
    }
  }
  const bf5Chip = page.locator('#build-branchbar .fork-chip', { hasText: "Bf5" });
  const share = await bf5Chip.locator("small").textContent().catch(() => "");
  check(share === "48%", `Bf5 chip should show the real 48% practical share, got "${share}"`);
  const nc6Chip = page.locator('#build-branchbar .fork-chip', { hasText: "Na6" });
  check((await nc6Chip.locator("small").count()) === 0, "Na6 (manual) chip must not fake a share");

  // Mastery stays on the moves; the panel has no standing colour legend.
  const legend = await page.locator("#build-sidebar .legend").count();
  check(legend === 0, "the panel should not have a standing mastery legend");

  // Tree rows carry mastery classes on own-side moves.
  const trained = await page.locator("#builder-tree .mtree-move.m-mastered, #builder-tree .mtree-move.m-learning, #builder-tree .mtree-move.m-due, #builder-tree .mtree-move.m-weak").count();
  check(trained >= 4, `own-side moves should carry mastery classes, got ${trained}`);

  await page.locator("#explorer-rows .explorer-row").first().waitFor({ timeout: 4000 }).catch(() => {});

  // Optional review screenshot (UI_V2_SHOTS=<dir> UI_V2_TAG=before|after).
  if (process.env.UI_V2_SHOTS) {
    await page.screenshot({ path: join(process.env.UI_V2_SHOTS, `repertoire-${process.env.UI_V2_TAG || "after"}-${vp.name}.png`) });
  }

  // Direct Atlas entry, actual routes, scope and keyboard dismissal.
  const atlasEntry = page.getByRole("button", { name: "Open repertoire atlas", exact: true });
  await atlasEntry.click();
  const atlas = page.locator(".atlas-modal[open]");
  await atlas.waitFor();
  check(await atlas.locator(".atlas-learned b").textContent() === "25%", "learned must be 1 / 4 = 25");
  await checkAtlas(atlas, check);
  check(await atlas.locator(".position-thumbnail").count() === 0, "Atlas should analyze routes rather than repeat boards");
  await page.waitForTimeout(750);
  // A long name is cut with an ellipsis; it used to widen the whole dialog.
  await atlas.locator(".modal-title").evaluate((el) => { el.textContent = "Sicilian Najdorf English Attack against 6...e5 and 6...Ng4"; });
  check(await atlas.evaluate((el) => el.scrollWidth <= el.clientWidth + 1), "Atlas must fit the viewport");
  if (process.env.UI_V2_SHOTS) await page.screenshot({ path: join(process.env.UI_V2_SHOTS, `atlas-${vp.name}.png`) });
  await page.keyboard.press("Escape");
  await page.locator(".atlas-modal").waitFor({ state: "detached" });
  check(await atlas.count() === 0, "Escape dismisses Atlas");
  check(await atlasEntry.evaluate((el) => el === document.activeElement), "Atlas should restore keyboard focus");

  // Dock: the inspector starts open and its Explorer fills the column under
  // the tree; on a phone the Explorer is a pane of its own.
  console.log(`[${vp.name}] at dock step; tree trained=${trained}`);
  if (vp.width >= 1100) check((await page.locator("#build-inspector.is-folded").count()) === 0, "the inspector should start open");
  else await page.locator('#build-panes [data-pane="explorer"]').click();
  await page.locator("#explorer-rows .explorer-row").first().waitFor({ timeout: 4000 }).catch(() => {});
  check((await page.locator("#explorer-drawer:not([hidden])").count()) === 1, "explorer panel should be open");
  const exRows = await page.locator("#explorer-rows .explorer-row").count();
  check(exRows === 3, `explorer should list 3 fixture moves, got ${exRows}`);
  check((await page.locator("#build-tool-explorer[aria-selected='true']").count()) === 1, "Explorer tab should be selected");

  // The seam between the move tree and the inspector drags. Regression guard:
  // phone.css once set `.sidebar > .panel-body { display: contents }` outside
  // its media query, so the Build panel body had no box at any width —
  // `panel.clientHeight` read 0, buildDockMaxHeight() clamped to the minimum
  // and every drag snapped the dock back down to 150px.
  // Only checked above the phone breakpoint: the handle is hidden below 760.
  if (vp.width > 760) {
    const resizer = page.locator('[data-testid="build-dock-resizer"]');
    // Start above the fitted content height so a 120px shrink stays above
    // the fold threshold; then test folding separately below.
    await resizer.focus();
    for (let i = 0; i < 5; i++) await page.keyboard.press("ArrowUp");
    const seam = await resizer.evaluate((el) => ({ x: el.getBoundingClientRect().x, y: el.getBoundingClientRect().y }));
    const dockH = () => page.evaluate(() => document.getElementById("build-inspector").getBoundingClientRect().height);
    const growBy = 120;
    const startDock = await dockH();
    const startTree = await page.evaluate(() => document.getElementById("builder-tree").getBoundingClientRect().height);
    // Drag in the right half of the seam, well clear of the tree's left gutter.
    const atX = seam.x + 200;
    await page.mouse.move(atX, seam.y);
    await page.mouse.down();
    for (let i = 1; i <= 4; i++) await page.mouse.move(atX, seam.y + (growBy * i) / 4);
    await page.waitForTimeout(120);
    const midDock = await dockH();
    // Release where the drag ended: moving the pointer back first would let the
    // drag's own track-back resize the dock before pointerup lands.
    await page.mouse.up();
    await page.waitForTimeout(120);
    const endDock = await dockH();
    const endLabel = await page.locator("#build-board-label").textContent().catch(() => "");
    check(endLabel.includes("e5"), `dragging must not change position, board reads "${endLabel}"`);
    check(startDock - midDock > growBy * 0.7, `dragging the seam down should shrink the inspector, got ${startDock} → ${midDock}`);
    check(startDock - endDock > growBy * 0.7, `the dragged height should stick after pointerup, got ${startDock} → ${endDock}`);
    const endTreeNow = await page.evaluate(() => document.getElementById("builder-tree").getBoundingClientRect().height);
    check(endTreeNow - startTree > growBy * 0.7, `the tree should take the height the inspector gave up, got ${startTree} → ${endTreeNow}`);
    // The dock may not grow out of the panel or push the page: the panel
    // itself never overflows and the page never scrolls.
    const panelFit = await page.evaluate(() => {
      const panel = document.querySelector("#build-sidebar > .panel-body");
      return {
        overflow: panel.scrollHeight - panel.clientHeight,
        page: document.documentElement.scrollHeight - innerHeight,
      };
    });
    check(panelFit.overflow <= 1, `the dragged dock overflowed the panel by ${panelFit.overflow}px`);
    check(panelFit.page <= 0, `the dragged dock scrolled the page by ${panelFit.page}px`);
    const cursorOnHandle = await resizer.evaluate((el) => getComputedStyle(el).cursor);
    check(cursorOnHandle === "row-resize", `the handle should carry a resize cursor, got "${cursorOnHandle}"`);

    // Double-click still folds the dock (it never depended on the panel's box).
    // The seam moves with the dock height, so re-read it before every click:
    // a stale y lands inside the panel instead of on the handle.
    const seamAt = async () => resizer.evaluate((el) => el.getBoundingClientRect());
    let box = await seamAt();
    await page.mouse.dblclick(box.x + 200, box.y);
    await page.waitForTimeout(150);
    check((await page.locator("#build-inspector.is-folded").count()) === 1, "double-click on the seam should fold the inspector");
    box = await seamAt();
    await page.mouse.dblclick(box.x + 200, box.y);
    await page.waitForTimeout(150);
    check((await page.locator("#build-inspector.is-folded").count()) === 0, "double-click again should unfold the inspector");
  }

  // Phones switch panes with the segmented control above the tree.
  const tool = (name) => page.locator(vp.width <= 760 ? `#build-panes [data-pane="${name}"]` : `[data-testid="build-tool-${name}"]`);
  await tool("coverage").click();
  await page.waitForTimeout(300);
  check((await page.locator("#coverage-drawer:not([hidden])").count()) === 1 && (await page.locator("#explorer-drawer[hidden]").count()) === 1, "coverage should replace explorer");
  check((await page.locator('[data-testid="coverage-start"]:visible').count()) === 1, "an unscanned repertoire asks to find its gaps");
  await tool("explorer").click();
  await page.waitForTimeout(300);
  check((await page.locator("#explorer-drawer:not([hidden])").count()) === 1, "explorer should return");
  if (vp.width <= 760) await tool("moves").click();

  // Keyboard: ↓ moves the fork pick onto the next chip.
  await page.locator("#build-branchbar .fork-chip.is-active").focus();
  await page.keyboard.press("ArrowDown");
  await page.waitForTimeout(300);
  const activeSan = await page.locator("#build-branchbar .fork-chip.is-active").textContent().catch(() => "");
  check(activeSan.includes("Na6"), `ArrowDown should move the pick to Na6, got "${activeSan}"`);

  // Overflow + console errors.
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  check(overflow <= 0, `horizontal overflow of ${overflow}px`);
  const realErrors = consoleErrors.filter((t) => !/Failed to load resource|favicon/.test(t));
  check(realErrors.length === 0, `console errors: ${realErrors.join(" | ")}`);

  // A large tree (the fixture's rows repeated 40 times) scrolls inside its
  // panel on desktop; it used to grow past the card and scroll the whole page.
  if (vp.width >= 1100) {
    const big = await page.evaluate(() => {
      const tree = document.getElementById("builder-tree");
      tree.innerHTML = tree.innerHTML.repeat(40);
      const wrap = document.querySelector(".tree-wrap");
      return { pageScroll: document.documentElement.scrollHeight - innerHeight, treeScroll: wrap.scrollHeight - wrap.clientHeight };
    });
    check(big.pageScroll <= 0, `a large tree scrolled the page by ${big.pageScroll}px`);
    check(big.treeScroll > 0, "a large tree should scroll inside its panel");
  }

  // A root-only repertoire is a real first-run state (a new one is always
  // this). Its Explorer shows the start position's stats and raises no error:
  // the load payload's root carries its fen, as the server sends it.
  const rootOnly = await fixturePage({ viewport: { width: vp.width, height: vp.height } });
  const rootErrors = [];
  rootOnly.on("pageerror", (e) => rootErrors.push(e.message));
  await rootOnly.route("**/api/build/load**", async (route) => {
    const json = api(new URL(route.request().url()).pathname);
    json.nodes = json.nodes.filter((node) => node.depth === 0);
    json.selected_node_id = "n0";
    await route.fulfill({ json });
  });
  await rootOnly.goto(base, { waitUntil: "domcontentloaded" });
  await rootOnly.locator('#dashboard-repertoires .lib-row[data-repertoire-id="rep-1"]').waitFor({ state: "visible", timeout: 15000 });
  await rootOnly.locator('#dashboard-repertoires .lib-row[data-repertoire-id="rep-1"]').dblclick();
  await rootOnly.locator("#build-rep-name").filter({ hasText: "Caro-Kann" }).waitFor({ state: "attached", timeout: 15000 });
  if (vp.width >= 1100) {
    await rootOnly.locator("#explorer-rows .explorer-row").first().waitFor({ state: "attached", timeout: 8000 }).catch(() => {});
    const rootRows = await rootOnly.locator("#explorer-rows .explorer-row").count();
    check(rootRows > 0, `a root-only repertoire's Explorer should show the start position's stats, got ${rootRows} rows`);
  }
  const rootText = await rootOnly.evaluate(() => document.body.innerText);
  check(!/Cannot read properties/.test(rootText), "a root-only repertoire should raise no error toast");
  check(rootErrors.length === 0, `a root-only repertoire threw: ${rootErrors.join(" | ")}`);
  const rootAtlasEntry = rootOnly.getByRole("button", { name: "Open repertoire atlas", exact: true });
  await rootAtlasEntry.click();
  const rootAtlas = rootOnly.locator(".atlas-modal[open]");
  await rootAtlas.waitFor();
  await checkAtlas(rootAtlas, check, { empty: true });
  await rootOnly.keyboard.press("Escape");
  check(await rootAtlas.count() === 0, "Escape dismisses empty Atlas");
  check(await rootAtlasEntry.evaluate((el) => el === document.activeElement), "empty Atlas restores keyboard focus");
  await rootOnly.close();

  await page.close();

  // ----- Shared / read-only state -------------------------------------------
  // Opened via the share link (?shared=...), the path that returns
  // writable:false. The banner must be the static Opus host: still a direct
  // child of the Build sidebar, revealed by flipping `hidden`, with its text
  // swapped in place. No element creation, no prepend, no re-render.
  const sharedPage = await fixturePage({ viewport: { width: vp.width, height: vp.height } });
  const sharedErrors = [];
  sharedPage.on("console", (m) => { if (m.type() === "error") sharedErrors.push(m.text()); });
  sharedPage.on("pageerror", (e) => sharedErrors.push(`pageerror: ${e.message}`));
  const sharedCheck = (ok, label) => { if (!ok) failures.push(`${vp.name} shared: ${label}`); };

  await sharedPage.goto(`${base}/?shared=smoke-token`, { waitUntil: "domcontentloaded" });
  await sharedPage.waitForTimeout(1200); // boot + /api/shared/<token> hydrate

  const host = await sharedPage.locator('[data-testid="shared-banner"]').evaluate((el) => ({
    exists: true,
    hidden: el.hidden,
    parentIsSidebar: el.parentElement.matches("#view-build .sidebar, #view-build .sidebar > .panel-body"),
    isFirstChildOfSidebar: el.parentElement?.firstElementChild === el
      || !!el.parentElement?.previousElementSibling?.classList.contains("panel-head"),
    title: document.getElementById("shared-banner-title")?.textContent || "",
    forkInStaticHost: !!el.querySelector('[data-testid="shared-fork-btn"]'),
  })).catch(() => null);

  sharedCheck(!!host, "shared banner host should render for a shared repertoire");
  sharedCheck(host?.hidden === false, `shared banner should be visible, got hidden=${host?.hidden}`);
  sharedCheck(
    host?.parentIsSidebar === true,
    "shared banner must stay a direct child of the Build sidebar (runtime prepend path removed)",
  );
  sharedCheck(
    !!host?.title.includes("Sicilian Najdorf"),
    `shared banner title should name the shared repertoire, got "${host?.title}"`,
  );
  sharedCheck(
    host?.forkInStaticHost === true,
    "Copy button should live inside the static host",
  );

  await sharedPage.getByRole("button", { name: "Open repertoire atlas", exact: true }).click();
  sharedCheck(await sharedPage.locator(".atlas-learned").count() === 0, "public Atlas hides what is learned");
  await checkAtlas(sharedPage.locator(".atlas-modal[open]"), sharedCheck, { shared: true });
  await sharedPage.keyboard.press("Escape");
  sharedCheck(await sharedPage.locator(".atlas-modal[open]").count() === 0, "Escape dismisses public Atlas");

  // Exactly one banner in the document — a leftover from the legacy
  // create/prepend path would show up as a second node.
  const bannerCount = await sharedPage.locator("#shared-banner").count();
  sharedCheck(bannerCount === 1, `expected exactly 1 shared banner, got ${bannerCount}`);

  // Coverage is analysis, so a read-only repertoire can still be scanned; its
  // gaps render without the edit controls.
  const scanEnabled = await sharedPage.evaluate(() => { document.getElementById("build-tool-coverage").click(); return new Promise((done) => setTimeout(() => done(!!document.querySelector('[data-testid="coverage-start"]:not([disabled])')), 1500)); }).catch(() => false);
  sharedCheck(scanEnabled, "Coverage should be available for a read-only repertoire");

  // Toggling back to writable hides the host rather than removing it.
  const hostStillThere = await sharedPage.locator('[data-testid="shared-banner"]').count();
  sharedCheck(hostStillThere === 1, "shared banner host should persist in the DOM, not be removed");

  const sharedOverflow = await sharedPage.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  sharedCheck(sharedOverflow <= 0, `shared state horizontal overflow of ${sharedOverflow}px`);
  const realSharedErrors = sharedErrors.filter((t) => !/Failed to load resource|favicon/.test(t));
  sharedCheck(realSharedErrors.length === 0, `shared state console errors: ${realSharedErrors.join(" | ")}`);

  await sharedPage.close();
}

try {
  for (const vp of [
    { name: "desktop-1440", width: 1440, height: 900 },
    { name: "laptop-1180", width: 1180, height: 900 },
    { name: "mobile-390", width: 390, height: 844 },
  ]) {
    await runViewport(vp);
  }
} finally {
  await browser.close();
  server.close();
}

if (failures.length) {
  console.error("[build-smoke] FAIL");
  for (const f of failures) console.error(`  - ${f}`);
  process.exit(1);
}
console.log("[build-smoke] ok — all three viewports render the Repertoire workspace (writable + shared/read-only) from fixture state with no overflow and no console errors.");
