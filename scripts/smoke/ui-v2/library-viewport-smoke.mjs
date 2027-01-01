// Library viewport smoke (ui-v2 page internals, 2026-09-27 integration round).
// Serves the built static/ tree, intercepts /api/* with real-shape
// fixtures, and at 1440x900 / 1180x900 / 390x844 / 320x568 checks:
//   - no horizontal overflow, no console/page errors
//   - Library table + preview render from the fixture data
//   - click-to-preview shows the clicked repertoire; preview actions work
//   - keyboard: rows are reachable, Enter on the selected row opens the rep
// Tracked UI-v2 smoke: run the whole eight-view suite with
// `npm run smoke:ui-v2` (scripts/smoke/ui-v2/run-all.mjs).
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join, extname } from "node:path";

const ROOT = fileURLToPath(new URL("../../..", import.meta.url));
const STATIC_DIR = join(ROOT, "src", "prepforge_chess", "web", "static");
const PORT = Number(process.env.LIB_SMOKE_PORT || 8793);

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".wasm": "application/wasm",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
};

const FIXTURE_REPS = {
  repertoires: [
    {
      id: "rep-1",
      name: "Caro-Kann: Advance",
      color: "black",
      root_fen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
      notes: "", tags: [], is_active: true, team_id: null, visibility: "private",
      recall_pct: 74, health: { trainable: 40, mastered: 20, weak: 6, due: 9, learning: 3, untrained: 2 },
    },
    {
      id: "rep-2",
      name: "London System",
      color: "white",
      root_fen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
      notes: "", tags: [], is_active: true, team_id: null, visibility: "private",
      recall_pct: 93, health: { trainable: 30, mastered: 28, weak: 0, due: 0, learning: 2, untrained: 0 },
    },
    {
      id: "rep-3",
      name: "QGD vs 1.d4",
      color: "black",
      root_fen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
      notes: "", tags: [], is_active: false, team_id: null, visibility: "private",
      health: null,
    },
    // Six or more is when the list can be narrowed.
    ...["Alapin", "Scotch", "Slav"].map((name, i) => ({
      id: `rep-${i + 4}`, name, color: i < 2 ? "white" : "black",
      root_fen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
      notes: "", tags: [], is_active: true, team_id: null, visibility: "private",
      recall_pct: 90, health: { trainable: 12, mastered: 10, weak: 0, due: 0, learning: 2, untrained: 0 },
    })),
  ],
  shared: [],
};

const EXPORT_PGN = { filename: "caro-kann.pgn", mime: "application/x-chess-pgn", content: "1. e4 c6 (1... c5) 2. d4 d5 *" };

const api = (path, url) => {
  if (path.startsWith("/api/build/activity")) return { revision: 1, entries: [], unread_nodes: [], truncated: false };
  if (path.startsWith("/api/build/discussions")) return { threads: [] };
  if (path.startsWith("/api/auth/me")) return { id: "u1", display_name: "Smoke Tester", email: "s@x.test" };
  if (path.startsWith("/api/auth/providers")) return { google: false };
  if (path.startsWith("/api/csrf")) return { csrf_token: "x" };
  if (path === "/api/build/load") {
    const rep = FIXTURE_REPS.repertoires.find((r) => r.id === url.searchParams.get("repertoire_id"));
    return {
      repertoire_id: rep.id, name: rep.name, color: rep.color, root_fen: rep.root_fen,
      writable: true, selected_node_id: "root",
      nodes: [{ id: "root", parent_id: null, depth: 0, fen: rep.root_fen, san: null, uci: null, arrows: [], circles: [] }],
    };
  }
  if (path.startsWith("/api/dashboard")) {
    return {
      games: 12, repertoires: 3, training_sessions: 7, open_mistakes: 6,
      due_reviews: 9, due_soon: 4,
      streak: { current: 5, best: 13, trained_today: false },
      recap: { moves_reviewed_7d: 61, mastered_now: 24, mastered_delta: 2, weak_now: 6, weak_delta: -1 },
      recommendations: [
        { id: "due-review", title: "9 reviews due", detail: "Clear the spaced-repetition queue", cta: { label: "Train now", view: "train" } },
      ],
    };
  }
  // The share dialog's access read (one grant, link off); before the listing's prefix match.
  if (path.startsWith("/api/repertoires/access")) return { grants: [{ user_id: "u9", name: "Sam", lichess_username: "samqueen", role: "view" }], link: { share_enabled: false, share_role: "view" } };
  if (path === "/api/repertoires/export-pgn") return EXPORT_PGN;
  if (path.startsWith("/api/repertoires")) return FIXTURE_REPS;
  if (path.startsWith("/api/teams")) return { teams: [] };
  if (path.startsWith("/api/lichess")) return { accounts: [] };
  if (path.startsWith("/api/settings")) return {};
  return {};
};

const server = createServer(async (req, res) => {
  const url = new URL(req.url, "http://x");
  if (url.pathname === "/favicon.ico") {
    res.writeHead(204); res.end(); return;
  }
  if (url.pathname.startsWith("/api/")) {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify(api(url.pathname, url)));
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
await new Promise((r) => server.listen(PORT, r));

const { chromium } = await import("playwright");
let browser;
for (const channel of ["msedge", "chrome", undefined]) {
  try {
    browser = await chromium.launch({ headless: true, ...(channel ? { channel } : {}) });
    break;
  } catch { /* next */ }
}
if (!browser) { console.error("[lib-smoke] no chromium-based browser available"); process.exit(2); }

const base = `http://127.0.0.1:${PORT}`;
const VIEWPORTS = [
  { name: "desktop-1440", width: 1440, height: 900 },
  { name: "laptop-1180", width: 1180, height: 900 },
  { name: "mobile-390", width: 390, height: 844 },
  { name: "mobile-320", width: 320, height: 568 },
];

const failures = [];
// A request the smoke holds open must arrive; if it never does, fail by name
// instead of waiting forever (closing the browser would not end this process).
const arrives = (promise, label, ms = 20000) => Promise.race([
  promise,
  new Promise((_, reject) => setTimeout(() => reject(new Error(`timed out after ${ms / 1000}s waiting for ${label}`)), ms).unref()),
]);

async function runViewport(vp) {
  const page = await browser.newPage({ viewport: { width: vp.width, height: vp.height }, hasTouch: vp.width <= 760 });
  const consoleErrors = [];
  page.on("console", (msg) => { if (msg.type() === "error") consoleErrors.push(msg.text()); });
  page.on("pageerror", (err) => consoleErrors.push(`pageerror: ${err.message}`));
  const loadRequests = [];
  page.on("request", (req) => {
    if (req.url().includes("/api/build/load")) loadRequests.push(req.url());
  });

  await page.goto(base, { waitUntil: "domcontentloaded" });
  // The lazy dashboard chunk renders skeleton rows first; wait for the real ones.
  await page.waitForFunction(() => document.querySelector("#dashboard-repertoires .lib-row[data-repertoire-id]") && !document.querySelector("#dashboard-repertoires .lib-row.is-skeleton"), null, { timeout: 30_000 });

  const check = (ok, label) => { if (!ok) failures.push(`${vp.name}: ${label}`); };

  // Optional review screenshot (UI_V2_SHOTS=<dir> UI_V2_TAG=before|after).
  if (process.env.UI_V2_SHOTS) {
    await page.mouse.move(vp.width - 4, vp.height - 4); // park the pointer so the hover-expand rail is collapsed
    await page.waitForTimeout(250);
    await page.screenshot({ path: join(process.env.UI_V2_SHOTS, `library-${process.env.UI_V2_TAG || "after"}-${vp.name}.png`) });
  }

  // The next load draws the boxes this one settled in, so nothing moves when it lands.
  const boxes = () => page.evaluate(() => ["#dashboard-today", ".lib-list", "#dashboard-repertoires .lib-row", "#library-next"].flatMap((sel) =>
    [...document.querySelectorAll(sel)].map((el) => el.getBoundingClientRect()).map((r) => `${sel} ${Math.round(r.top)}+${Math.round(r.height)}`)));
  await page.waitForFunction(() => Object.keys(localStorage).some((key) => key.startsWith("prepforge.shape.") && key.endsWith(".library")));
  await page.waitForTimeout(600); // the rows' entrance
  const settled = await boxes();
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  await page.route("**/api/{dashboard,repertoires,train}**", async (route) => { await held; await route.continue().catch(() => {}); });
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForSelector("#dashboard-repertoires .lib-row.is-skeleton");
  await page.evaluate(() => document.fonts.ready);
  const loading = await boxes();
  check(loading.join() === settled.join(), `the loading Library should sit where the loaded one does: ${loading} | ${settled}`);
  release();
  await page.waitForFunction(() => document.querySelector("#dashboard-repertoires .lib-row[data-repertoire-id]"));

  // Table renders the real fixture rows.
  const rowCount = await page.locator("#dashboard-repertoires .lib-row").count();
  check(rowCount === 6, `expected 6 lib rows, got ${rowCount}`);

  // Today card shows the real streak/queue from the fixture.
  const todayVisible = await page.locator("#dashboard-today:not([hidden])").count();
  check(todayVisible === 1, "today card should be visible");
  const todayText = await page.locator("#dashboard-today").textContent().catch(() => "");
  check(todayText.includes("5"), "today card should show streak 5");
  check(todayText.includes("9"), "today card should show 9 due");

  // Prototype composition: one Today strip, the table with its column header,
  // and none of the legacy list-item rows / metric cards.
  check((await page.locator("#dashboard-today .today-streak").count()) === 1, "today strip should carry the streak");
  check((await page.locator("#dashboard-today #dashboard-train-now").count()) === 1, "Train button should live in the today strip");
  check((await page.locator("#dashboard-repertoires .list-item").count()) === 0, "rows must not use the legacy list-item card");
  const colsShown = await page.locator("#lib-cols").isVisible();
  check(colsShown === (vp.width > 760), `column header visible=${colsShown} at ${vp.width}px`);

  // The Today strip is one band: the queue leads at the strip's reading size,
  // the rest of the queue is one quieter line under it, and the week's history
  // has its own cell at the right. Read as four equal 13px lines, the queue was
  // the third thing the eye found.
  const queueFirst = await page.evaluate(() => {
    const body = document.querySelector("#dashboard-today .today-body");
    if (!body) return false;
    const kids = [...body.children];
    return kids.length > 0 && kids[0].classList.contains("today-queue");
  });
  check(queueFirst, "the queue must be the first line of the Today body");
  const queueSize = await page.evaluate(() => {
    const q = document.querySelector("#dashboard-today .today-queue");
    // The streak warning takes the second line in the evening.
    const more = document.querySelector("#dashboard-today :is(.today-more, .today-warning)");
    const streak = document.querySelector("#dashboard-today .today-count");
    if (!q || !more) return null;
    return { q: parseFloat(getComputedStyle(q).fontSize), more: parseFloat(getComputedStyle(more).fontSize), streak: streak ? parseFloat(getComputedStyle(streak).fontSize) : 0 };
  });
  // Round 5: the phone type scale is Lichess-measured (14px body, 15px lead),
  // so on a phone the lead is 15px and must not grow back past 16px; wider
  // viewports keep the 16px lead. Either way it outranks the line under it.
  const phone = vp.width <= 760;
  const disabledFilter = page.locator('[data-lib-filter="disabled"]');
  check(await disabledFilter.isVisible(), "Disabled must be available without opening search");
  const filterFit = await page.locator('#view-dashboard .lib-list .seg').evaluate((el) => {
    const box = el.getBoundingClientRect();
    return el.scrollWidth <= el.clientWidth && [...el.children].every((tab) => {
      const r = tab.getBoundingClientRect();
      return r.left >= box.left - 1 && r.right <= box.right + 1 && tab.scrollWidth <= tab.clientWidth;
    });
  });
  check(filterFit, "all five filter tabs and labels must fit without overflow");
  await disabledFilter.click();
  check(await page.locator('#dashboard-repertoires .lib-row').count() === 1, "Disabled filters to the inactive repertoire");
  await page.locator('[data-lib-filter="all"]').click();
  // On a phone a running streak leads the strip in large type, and the queue
  // joins the quieter line under it.
  if (phone) {
    check(queueSize && queueSize.streak >= 18 && queueSize.q < queueSize.streak && queueSize.q === queueSize.more,
      `the streak must be the phone strip's loudest line, got ${JSON.stringify(queueSize)}`);
    // With one fact in the queue there is no second line, and the first stays under the streak.
    const gap = await page.evaluate(() => {
      const more = document.querySelector("#dashboard-today .today-more"), was = more?.innerHTML;
      if (!more) return 0;
      more.innerHTML = "";
      const box = (sel) => document.querySelector(`#dashboard-today ${sel}`).getBoundingClientRect();
      const px = box(".today-queue").top - box(".today-streak").bottom;
      more.innerHTML = was;
      return px;
    });
    check(gap >= -2, `a lone queue line must stay under the streak, overlaps by ${-gap}px`);
  } else {
    check(queueSize && queueSize.q >= 16 && queueSize.more < queueSize.q,
      `the queue must be the strip's loudest line, got ${JSON.stringify(queueSize)}`);
  }
  // Phone: the card head's actions are hidden and the page head carries them.
  // Its + opens a sheet with New repertoire and Import PGN (a phone once had no
  // route to import at all); its magnifier opens the search field, so the list
  // starts under one row of filters.
  if (vp.width <= 760) {
    check(!(await page.locator("#dashboard-import-pgn").isVisible()), "the card head's Import PGN is folded into the + sheet on a phone");
    check(!(await page.locator("#lib-filter-search").isVisible()), "search waits behind the page head's magnifier on a phone");
    await page.locator("#library-add").click();
    await page.waitForTimeout(250);
    const sheet = await page.locator("#library-add-menu [role=menuitem]").allTextContents();
    check(sheet.join("|") === "New repertoire|Import PGN", `the + sheet should offer New repertoire and Import PGN, got ${JSON.stringify(sheet)}`);
    await page.keyboard.press("Escape");
    await page.waitForTimeout(250);
    await page.locator("#library-search-toggle").click();
    await page.waitForTimeout(250);
    check(await page.locator("#lib-filter-search").isVisible(), "the magnifier opens the search field");
    check(await page.evaluate(() => document.activeElement?.id === "lib-filter-search"), "the opened search field takes focus");
    const filterWidth = await page.locator('#view-dashboard .lib-list .seg').evaluate((el) => ({ width: el.clientWidth, box: el.getBoundingClientRect().width }));
    check(Math.abs(filterWidth.width - filterWidth.box) <= 1, "the filter strip must not lose width to a vertical scrollbar");
    await page.locator("#lib-search-cancel").click();
    await page.waitForTimeout(250);
    check(!(await page.locator("#lib-filter-search").isVisible()), "Cancel folds the search field away");
    // The mastery figure is the row's trailing value on a phone: the desktop
    // has a Recall column header, a phone has none, so the number is named.
    const phoneMastery = page.locator('#dashboard-repertoires .lib-row[data-repertoire-id="rep-1"] .lib-cell-mastery');
    check(await phoneMastery.isVisible(), "the mastery figure must be visible on a phone");
    const phoneMasteryText = (await phoneMastery.textContent()) || "";
    check(/74%/.test(phoneMasteryText) && /recall/.test(phoneMasteryText),
      `the phone mastery figure should read "74% recall", got "${phoneMasteryText}"`);
    const firstRow = page.locator('#dashboard-repertoires .lib-row[data-repertoire-id="rep-1"]');
    await firstRow.focus();
    for (let tabs = 0; tabs < 6; tabs += 1) {
      await page.keyboard.press("Tab");
      if (await page.evaluate(() => document.activeElement?.matches('[data-row-menu="rep-1"]'))) break;
    }
    const actionsFocus = await firstRow.evaluate((row) => {
      const button = row.querySelector(".row-menu-btn");
      const box = button.getBoundingClientRect();
      const list = row.parentElement;
      const listBox = list.getBoundingClientRect();
      const rowBox = row.getBoundingClientRect();
      const name = row.querySelector(".lib-name-line").getBoundingClientRect();
      return {
        visible: document.activeElement === button && button.matches(":focus-visible") &&
          getComputedStyle(button).clipPath === "none" &&
          button.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)),
        contained: box.top >= rowBox.top && box.bottom <= rowBox.bottom &&
          row.querySelector(".lib-cell-mastery").getBoundingClientRect().right <= box.left - 4,
        intact: list.scrollTop === 0 && name.top >= listBox.top && name.bottom <= listBox.bottom,
      };
    });
    check(actionsFocus.visible, "tabbing to Actions must reveal its button and focus ring");
    check(actionsFocus.contained, "focused Actions must stay inside its row without covering its content");
    check(actionsFocus.intact, "focusing Actions must not scroll the clipped list or hide the repertoire title");
    await page.keyboard.press("Enter");
    check(await page.locator("#repertoire-context-menu").isVisible(), "Enter on Actions must open its menu");
    await page.keyboard.press("Escape");
    await page.locator("#repertoire-context-menu").waitFor({ state: "hidden" });
    check(!(await page.locator("#repertoire-context-menu").isVisible()), "Escape must close Actions");
    check(await page.evaluate(() => document.activeElement?.matches('[data-row-menu="rep-1"]')),
      "closing Actions must restore focus to its button");
  }

  const menu = page.locator('#repertoire-context-menu');
  const openRowMenu = async () => {
    const row = page.locator('[data-repertoire-id="rep-1"].lib-row');
    if (phone) {
      const box = await row.boundingBox();
      const cdp = await page.context().newCDPSession(page);
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: box.x + 30, y: box.y + box.height / 2 }] });
      await page.waitForTimeout(550);
      check(await menu.isVisible(), "holding a row opens its action sheet");
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      await cdp.detach();
      await page.waitForTimeout(150);
    } else await row.locator('[data-row-menu]').click();
    check(await menu.isVisible(), "the row menu stays open after releasing its opener");
  };
  await openRowMenu();
  const exportDownload = page.waitForEvent("download");
  await menu.getByRole("menuitem", { name: "Export PGN", exact: true }).click();
  const downloaded = await exportDownload;
  check(downloaded.suggestedFilename() === EXPORT_PGN.filename, "Library export uses the server filename");
  check(await readFile(await downloaded.path(), "utf8") === EXPORT_PGN.content, "Library export preserves the complete PGN and variations");
  check(await page.locator('#view-dashboard').isVisible(), "Library export does not navigate away");
  await page.route("**/api/repertoires/export-pgn?*", (route) => route.fulfill({ status: 500, json: { detail: "Export unavailable" } }));
  await openRowMenu();
  await menu.getByRole("menuitem", { name: "Export PGN", exact: true }).click();
  await page.getByRole("alert").filter({ hasText: "Export unavailable" }).waitFor();
  check(await page.locator('#view-dashboard').isVisible(), "a failed export shows its error without leaving Library");
  await page.unroute("**/api/repertoires/export-pgn?*");
  if (phone) {
    for (const label of ["Rename...", "Share..."]) {
      await openRowMenu();
      await menu.getByRole("menuitem", { name: label, exact: true }).tap();
      await page.locator('dialog[open]').waitFor();
      check(await page.locator('dialog[open]').isVisible(), `${label} works after lifting the held finger`);
      await page.keyboard.press("Escape");
    }
    await openRowMenu();
    await page.touchscreen.tap(vp.width - 12, 30);
    await menu.waitFor({ state: "hidden" });
    check(!(await menu.isVisible()), "a later outside tap still dismisses the sheet");
    let disabled = false;
    await page.route("**/api/repertoires/set-active", (route) => {
      disabled = route.request().postDataJSON().active === false;
      return route.fulfill({ json: {} });
    });
    await openRowMenu();
    await menu.getByRole("menuitem", { name: "Disable", exact: true }).tap();
    await page.waitForTimeout(150);
    check(disabled, "Disable works after lifting the held finger");
  }

  // No preview pane: the table takes the full width and a row click opens.
  check((await page.locator("#lib-preview").count()) === 0, "the library should not render a preview pane");
  // The list must actually fill its column. A two-column track leaking into the
  // phone breakpoint squeezed this to ~70px, and `overflow: hidden` on the list
  // hid the clipped text from the document-level overflow check below - only a
  // measured width catches it. The Library is one column at every width now, so
  // every viewport must fill.
  if (vp.width <= 1020) {
    const listWidth = await page.locator("#dashboard-repertoires").evaluate((el) => el.getBoundingClientRect().width);
    check(listWidth >= vp.width - 60, `library list should fill the single column, got ${Math.round(listWidth)}px at ${vp.width}px`);
  }

  // The Library card ends at its last row. It used to be told to take the
  // height it was given, so three repertoires sat in a card running to the
  // bottom of the window with about 70% of it empty white.
  if (vp.width >= 1021) {
    const listBox = await page.locator("#view-dashboard .lib-list").evaluate((el) => {
      const r = el.getBoundingClientRect();
      const rows = el.querySelector("#dashboard-repertoires");
      const lastRow = rows && rows.lastElementChild;
      return { top: r.top, bottom: r.bottom, width: r.width, height: r.height, lastRowBottom: lastRow ? lastRow.getBoundingClientRect().bottom : null };
    });
    // The card hugs the table: no more than the card's own padding under the
    // last row (the list's bottom padding is 0; the card's is 0 here).
    check(listBox.bottom - listBox.lastRowBottom <= 4,
      `the Library card should end at its last row, ${Math.round(listBox.bottom - listBox.lastRowBottom)}px of card under it`);
    check(vp.height - listBox.bottom > 120,
      `the Library card should not stretch to the bottom of the window, ${Math.round(vp.height - listBox.bottom)}px short`);
  }

  let importRequests = 0;
  await page.route("**/api/repertoires/import-pgn", (route) => {
    importRequests++;
    return route.fulfill({ status: 400, json: { detail: "PGN must contain at least one legal move." } });
  });
  if (vp.width <= 760) {
    await page.locator("#library-add").click();
    await page.locator('[data-action="dashboard-import-pgn"]').click();
  } else await page.locator("#dashboard-import-pgn").click();
  const importDialog = page.locator("dialog[open]");
  await importDialog.getByRole("button", { name: "Import", exact: true }).click();
  await page.waitForFunction(() => !document.querySelector('[data-form-error]').hidden);
  check(importRequests === 0, "empty PGN does not send a request");
  check(/Paste a PGN/.test(await importDialog.locator("[data-form-error]").textContent()), "empty PGN stays open with an inline error");
  await importDialog.locator("textarea").fill("this is not chess PGN 123");
  await importDialog.getByRole("button", { name: "Import", exact: true }).click();
  await page.waitForFunction(() => document.querySelector('[data-form-error]')?.textContent.includes("legal move"));
  check(importRequests === 1, "junk PGN is submitted only once");
  check(await importDialog.isVisible(), "rejected PGN stays editable in the open import dialog");
  check(await importDialog.locator("textarea").inputValue() === "this is not chess PGN 123", "rejected PGN text is preserved");
  await page.keyboard.press("Escape");

  // The bar carries the recall percentage.
  const barWidth = await page.locator("#dashboard-repertoires .lib-row:first-child .lib-mbar i.is-mastered").getAttribute("style");
  check(/width:\s*74%/.test(barWidth || ""), `first row recall bar should be 74%, got "${barWidth}"`);

  const row2 = page.locator('#dashboard-repertoires .lib-row[data-repertoire-id="rep-2"]');
  // A click (or tap) on a row opens the workspace directly.
  await row2.click();
  await page.waitForFunction(() => document.getElementById("view-build").classList.contains("is-active") &&
    document.getElementById("view-build").getAttribute("aria-busy") === "false");
  check(loadRequests.some((u) => u.includes("rep-2")), "clicking a row should open the workspace (/api/build/load)");
  check(/London System/.test(await page.locator("#build-rep-name").textContent().catch(() => "")), "the clicked repertoire must be hydrated");

  // Hold the refresh so keyboard focus is acquired before the fresh listing
  // lands. Waiting for a quiet list hid the real focus-loss regression.
  let releaseRefresh, markRefreshStarted;
  const refreshGate = new Promise((resolve) => { releaseRefresh = resolve; });
  const refreshStarted = new Promise((resolve) => { markRefreshStarted = resolve; });
  await page.route("**/api/repertoires", async (route) => {
    markRefreshStarted();
    await refreshGate;
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(FIXTURE_REPS) });
  });
  // Return to the visible Library before exercising its keyboard path.
  await page.evaluate(() => document.querySelector('[data-testid="nav-dashboard"]').click());
  await arrives(refreshStarted, "the Library refresh (/api/repertoires)");
  const loadsBeforeKeyboard = loadRequests.length;
  // Watch the row the refresh paints over: the same repertoire arriving again
  // must not replace it (a replaced node is what replayed the row entrance and
  // dropped focus, the "fades in twice" report).
  await page.evaluate(() => {
    window.__focusedLibraryRow = document.activeElement;
    window.__entrancesBefore = 0;
    document.addEventListener("animationstart", (event) => {
      if (event.animationName !== "row-enter") return;
      if (event.target.closest("#dashboard-repertoires")) window.__entrancesBefore += 1;
    }, true);
  });
  // The route swap lands inside a View Transition, a frame after the click: a
  // row in a still-hidden view cannot take focus.
  await page.locator('#dashboard-repertoires .lib-row[data-repertoire-id="rep-2"]').waitFor({ state: "visible" });
  await page.locator('#dashboard-repertoires .lib-row[data-repertoire-id="rep-2"]').focus();
  await page.evaluate(() => {
    window.__focusedLibraryRow = document.activeElement;
    window.__nodeOfRep2 = document.activeElement;
  });
  releaseRefresh();
  // The refresh has landed when the list stops being the one it started as; the
  // rows themselves may (correctly) survive it, so wait on the node we hold
  // plus a settled frame rather than on it being disconnected.
  await page.waitForFunction(() => {
    const row = document.querySelector('#dashboard-repertoires .lib-row[data-repertoire-id="rep-2"]');
    return !!row && row === window.__nodeOfRep2;
  }, null, { timeout: 5000 }).catch(() => {});
  await page.waitForTimeout(500);
  const keptNode = await page.evaluate(() => {
    const row = document.querySelector('#dashboard-repertoires .lib-row[data-repertoire-id="rep-2"]');
    return { same: row === window.__nodeOfRep2, entrances: window.__entrancesBefore };
  });
  check(keptNode.same, "an identical Library refresh must keep the row's DOM node (no re-render)");
  check(keptNode.entrances === 0, `an identical Library refresh must not replay the row entrance, saw ${keptNode.entrances}`);
  const focusRetained = await page.evaluate(() => document.activeElement?.dataset?.repertoireId === "rep-2");
  check(focusRetained, "a background Library refresh must retain keyboard focus on the repertoire row");
  // Continue the other checks even if focus retention failed.
  if (!focusRetained) await page.locator('#dashboard-repertoires .lib-row[data-repertoire-id="rep-2"]').focus();
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => document.getElementById("view-build").getAttribute("aria-busy") === "false" &&
    document.getElementById("view-build").classList.contains("is-active"));
  check(loadRequests.length === loadsBeforeKeyboard + 1, "Enter on the visible row must load its repertoire once");

  // Overflow check.
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  check(overflow <= 0, `horizontal overflow of ${overflow}px`);

  // Console errors (filter network 4xx noise the fixture stack intentionally lacks).
  const realErrors = consoleErrors.filter((t) => !/Failed to load resource/.test(t));
  check(realErrors.length === 0, `console errors: ${realErrors.join(" | ")}`);

  await page.close();
}

// 1024x768 zoomed to 200%: every name is readable and the head's controls do not
// lie on one another.
async function runZoomed() {
  const page = await browser.newPage({ viewport: { width: 512, height: 384 } });
  await page.goto(base, { waitUntil: "domcontentloaded" });
  await page.locator('#dashboard-repertoires .lib-row[data-repertoire-id="rep-1"]').waitFor({ timeout: 30_000 });
  const seen = await page.evaluate(() => {
    const box = (sel) => document.querySelector(sel).getBoundingClientRect();
    const filter = box(".lib-list .search-field"), actions = box(".lib-list .lib-actions");
    return { name: box("#dashboard-repertoires .lib-row .name").width,
      apart: actions.right <= filter.left || actions.left >= filter.right || actions.bottom <= filter.top || actions.top >= filter.bottom };
  });
  if (seen.name < 60) failures.push(`zoomed-512: a repertoire name is ${Math.round(seen.name)}px wide`);
  if (!seen.apart) failures.push("zoomed-512: Import and New lie on the filter field");
  await page.close();
}

// A repertoire shared with the player is theirs to train or remove, from the row's menu.
async function runShared() {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const lent = { ...FIXTURE_REPS.repertoires[1], id: "lent-1", name: "Lent Catalan", role: "view", owner_display_name: "Sam", is_active: false, removable: true, health: null };
  const sent = [];
  await page.route(/\/api\/repertoires(\?.*)?$/, (route) => route.fulfill({ json: { ...FIXTURE_REPS, shared: [lent] } }));
  await page.route("**/api/repertoires/set-active", (route) => {
    const body = route.request().postDataJSON();
    sent.push(["set-active", body.repertoire_id, body.active]);
    lent.is_active = body.active;
    return route.fulfill({ json: { ok: true } });
  });
  await page.goto(base, { waitUntil: "domcontentloaded" });
  const row = page.locator('.lib-row[data-repertoire-id="lent-1"]');
  await row.waitFor({ timeout: 30_000 });
  if (await row.getByText("in training").count()) failures.push("shared: a new share is in training before the player adds it");
  const pick = async (name) => {
    await row.locator("[data-row-menu]").click();
    await page.locator("#repertoire-context-menu").getByRole("menuitem", { name, exact: true }).click();
  };
  await pick("Add to training");
  await row.getByText("in training").waitFor({ timeout: 5000 }).catch(() => failures.push("shared: the row does not say it is in training"));
  if (JSON.stringify(sent) !== '[["set-active","lent-1",true]]') failures.push(`shared: adding to training sent ${JSON.stringify(sent)}`);
  await pick("Remove");
  await row.waitFor({ state: "detached", timeout: 5000 }).catch(() => failures.push("shared: Remove leaves the row in the Library"));
  await page.close();
}

// New repertoire is the opening start on Repertoire's board, whatever was open there
// before: an opening goes in with one press, the answers to it take its place, the
// name follows, and Create opens exactly that on Repertoire.
async function runNewRepertoire({ name, width, height }) {
  const page = await browser.newPage({ viewport: { width, height }, hasTouch: width <= 760 });
  const check = (ok, message) => { if (!ok) failures.push(`new, ${name}: ${message}`); };
  const sent = [];
  await page.route("**/api/repertoires/{import-pgn,create}", (route) => {
    const body = route.request().postDataJSON();
    sent.push(body);
    const root = { id: "root", parent_id: null, depth: 0, fen: FIXTURE_REPS.repertoires[0].root_fen, san: null, uci: null, arrows: [], circles: [] };
    return route.fulfill({ json: { repertoire_id: "new-1", name: body.name, color: body.color, root_fen: root.fen, writable: true, selected_node_id: "root", nodes: [root] } });
  });
  await page.goto(base, { waitUntil: "domcontentloaded" });
  await page.locator('.lib-row[data-repertoire-id="rep-1"]').click();
  await page.waitForFunction(() => document.getElementById("build-rep-name").textContent.includes("Caro-Kann: Advance"));
  const nav = (view) => page.evaluate((to) => document.querySelector(`[data-testid="nav-${to}"]`).click(), view);
  const add = async () => {
    await nav("dashboard");
    await page.locator(width <= 760 ? "#library-add" : "#dashboard-new-rep").click();
    if (width <= 760) await page.getByRole("menuitem", { name: "New repertoire" }).click();
    await page.locator("#view-build .start-row").first().waitFor({ timeout: 10_000 }).catch(() => check(false, "New does not open the opening start"));
  };
  const rows = () => page.locator("#view-build .start-name").allTextContents();
  const field = page.locator('#view-build .written-line input');
  await add();
  check(!await page.locator("#build-rep-name").getByText("Caro-Kann: Advance").count(), "the last repertoire is still named over the opening start");
  await nav("dashboard");
  await nav("build");
  await page.waitForFunction(() => document.getElementById("build-rep-name").textContent.includes("Caro-Kann: Advance")).catch(() => check(false, "Repertoire does not go back to the last one"));

  await add();
  const openings = await rows();
  check(openings.length === 6 && openings[0] === "Italian Game", `six openings to begin with, got ${openings}`);
  const seen = await page.evaluate(() => {
    const bar = document.getElementById("app-tabbar").getBoundingClientRect(), floor = bar.height ? bar.top : innerHeight;
    return [...document.querySelectorAll("#view-build .start-row, #view-build .start-moves > *, #view-build .written-line > *")].filter((el) => {
      const box = el.getBoundingClientRect();
      return box.left < -12 || box.right > innerWidth || box.bottom > floor;
    }).map((el) => el.textContent || el.name);
  });
  check(!seen.length || height < 700, `every opening, the name and Create are in view at once, cut off: ${seen}`);
  await page.getByRole("button", { name: "Italian Game" }).click();
  await page.locator("#view-build .start-name").getByText("Two Knights Defense").waitFor({ timeout: 10_000 }).catch(() => check(false, "the answers to the Italian should take its place"));
  check(await field.inputValue() === "Italian Game", "the name follows the opening");
  await page.locator("#view-build .start-name").getByText("Two Knights Defense").click();
  await page.locator("#view-build .start-name").getByText("Knight Attack").waitFor({ timeout: 10_000 });
  check(await field.inputValue() === "Italian Game", "the other side's answer does not rename it");
  await page.locator('#view-build [data-start="back"]').click();
  check((await rows()).includes("Giuoco Piano"), "Take back leads to the answers again");
  await field.fill("Saturday league");
  await page.locator('#view-build [data-start="back"]').click();
  check((await rows())[0] === "Italian Game" && await field.inputValue() === "Saturday league", "a name the player wrote stays");
  await field.fill("");
  await page.getByRole("button", { name: "London System" }).click();
  await page.waitForFunction(() => document.querySelector('#build-board .square[data-square="f4"]')?.dataset.piece);
  check((await rows()).length === 6, "an opening with nothing after it leaves the others there");
  check(await field.inputValue() === "London System", "an emptied name follows again");
  await page.locator('#view-build [data-testid="start-go"]').click();
  await page.waitForFunction(() => document.getElementById("build-rep-name").textContent.includes("London System")).catch(() => check(false, "Create opens the new repertoire on Repertoire"));
  check(JSON.stringify(sent[0]) === JSON.stringify({ pgn: "d4 d5 Bf4 *", name: "London System", color: "white" }), `Create sends what was on screen, got ${JSON.stringify(sent)}`);
  check(await page.locator("#view-build.is-active").count() === 1, "Create stays on Repertoire");

  await add();
  await page.locator('#view-build [data-side="black"]').click();
  await page.locator('#view-build [data-testid="start-go"]').click();
  await page.waitForFunction(() => document.getElementById("build-rep-name").textContent.includes("New repertoire"));
  check(JSON.stringify(sent[1]) === JSON.stringify({ name: "New repertoire", color: "black" }), `with nothing in, Create makes an empty one, got ${JSON.stringify(sent[1])}`);

  await add();
  await field.fill("Club prep");
  await page.locator('#view-build [data-start="import"]').click();
  const dialog = page.locator("dialog[open]");
  check(await dialog.locator('[name="name"]').inputValue() === "Club prep" && await dialog.locator('[name="color"]').inputValue() === "black", "Import PGN takes the name and the side along");
  await page.close();
}

try {
  for (const vp of VIEWPORTS) await runViewport(vp);
  await runZoomed();
  for (const vp of [VIEWPORTS[0], { name: "phone", width: 390, height: 844 }, { name: "short phone", width: 390, height: 660 }]) await runNewRepertoire(vp);
  await runShared();
} finally {
  await browser.close();
  server.close();
}

if (failures.length) {
  console.error("[lib-smoke] FAIL");
  for (const f of failures) console.error(`  - ${f}`);
  process.exit(1);
}
console.log(`[lib-smoke] ok — all ${VIEWPORTS.length} viewports render the Library from real fixture state with no overflow and no console errors.`);
