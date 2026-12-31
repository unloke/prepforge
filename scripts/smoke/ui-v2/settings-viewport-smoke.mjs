// Settings viewport smoke — fixture-backed (same stack as the teams smokes).
// Serves the built static/ tree, intercepts /api/*, and at
// 1440x900 / 1180x900 / 390x844 / 320x660 checks:
//   - no horizontal overflow, no console errors
//   - section nav (prototype 180px): lists all sections, marks the active one,
//     and scroll-spies as the user clicks through sections
//   - theme segment renders with System active and switches to Dark (real pref)
//   - engine card shows the real browser-Stockfish availability + version
//   - Maia3 card shows a real state line (no fake "Ready")
//   - switches (pf-switch) toggle with aria-checked kept in sync
// Tracked UI-v2 smoke: run the whole eight-view suite with
// `npm run smoke:ui-v2` (scripts/smoke/ui-v2/run-all.mjs).
import { createServer } from "node:http";
import { hitAreaSource } from "./hit-area.mjs";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join, extname } from "node:path";
import { routeLichessAccount } from "./lichess-profile-route.mjs";

const ROOT = fileURLToPath(new URL("../../..", import.meta.url));
const STATIC_DIR = join(ROOT, "src", "prepforge_chess", "web", "static");
const PORT = Number(process.env.SETTINGS_SMOKE_PORT || 8808);
const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".wasm": "application/wasm",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
};

const api = (path) => {
  if (path.startsWith("/api/auth/me")) return { id: "u1", display_name: "Smoke Tester", email: "s@x.test" };
  if (path.startsWith("/api/auth/providers")) return { google: false };
  if (path.startsWith("/api/csrf")) return { csrf_token: "x" };
  if (path.startsWith("/api/repertoires")) return { repertoires: [], shared: [] };
  if (path.startsWith("/api/dashboard")) return { games: 0, repertoires: 0, training_sessions: 0, open_mistakes: 0, due_reviews: 0, due_soon: 0, streak: { current: 0, best: 0, trained_today: false }, recap: {}, recommendations: [] };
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
if (!browser) { console.error("[settings-smoke] no browser"); server.close(); process.exit(2); }

const base = `http://127.0.0.1:${PORT}`;
const failures = [];

async function runViewport(vp) {
  const page = await browser.newPage({ viewport: { width: vp.width, height: vp.height } });
  await routeLichessAccount(page);
  const consoleErrors = [];
  page.on("console", (m) => { if (m.type() === "error") consoleErrors.push(m.text()); });
  page.on("pageerror", (e) => consoleErrors.push(`pageerror: ${e.message}`));
  const check = (ok, label) => { if (!ok) failures.push(`${vp.name}: ${label}`); };
  // Optional review screenshots (UI_V2_SHOTS=<dir> UI_V2_TAG=before|after); the
  // pointer is parked bottom-right so the hover rail stays collapsed.
  const shot = async (state) => {
    if (!process.env.UI_V2_SHOTS) return;
    await page.mouse.move(vp.width - 4, vp.height - 4);
    await page.waitForTimeout(250);
    await page.screenshot({ path: join(process.env.UI_V2_SHOTS, `settings-${state}-${process.env.UI_V2_TAG || "after"}-${vp.name}.png`) });
  };

  await page.goto(base, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(1000); // boot + signed-in hydration

  // Navigate the way users do: desktop rail (Settings sits in the rail foot),
  // mobile More sheet.
  if (vp.width > 760) {
    await page.mouse.move(30, 300);
    await page.waitForTimeout(400);
    const box = await page.locator('[data-testid="rail-settings"]').boundingBox();
    check(!!box, "rail-settings should expose a bounding box on the expanded rail");
    if (box) {
      await page.mouse.move(box.x + 20, box.y + box.height / 2);
      await page.waitForTimeout(120);
      await page.mouse.down();
      await page.mouse.up();
    }
  } else {
    await page.evaluate(() => document.querySelector('[data-testid="bottom-more"]').click());
    await page.waitForTimeout(300);
    await page.evaluate(() => document.querySelector('[data-nav-mirror="settings"]').click());
  }
  await page.waitForFunction(() => document.getElementById("view-settings")?.classList.contains("is-active"), null, { timeout: 8000 });
  await page.waitForFunction(
    () => {
      const v = document.getElementById("settings-stockfish-version");
      const m = document.querySelector('[data-testid="settings-dl-status-maia"]');
      return v && v.textContent !== "checking…" && m && m.dataset.state && m.dataset.state !== "checking";
    },
    null,
    { timeout: 10000 },
  );

  // Exercise wider font metrics as well as the platform default.
  if (vp.font) await page.addStyleTag({ content: `:root { --font: ${vp.font}; }` });

  await shot("top");

  // Section nav (prototype 180px column): all prototype sections present, first active.
  const navLabels = await page.locator(".settings-nav .settings-nav-link").allTextContents();
  for (const expected of ["Account", "Appearance", "Board", "Engine"]) {
    check(navLabels.some((l) => l.trim() === expected), `section nav should list "${expected}", got [${navLabels.map((l) => l.trim()).join(", ")}]`);
  }
  const firstActive = await page.locator('.settings-nav .settings-nav-link.is-active').textContent().catch(() => "");
  // Account is deliberately the first Settings section (sign-in, plan, export, delete).
  check(firstActive.trim() === "Account", `first section should start active, got "${firstActive}"`);

  // Opening Settings is one step: one Back leaves it, one Forward returns.
  await page.goBack();
  await page.waitForFunction(() => document.getElementById("view-dashboard")?.classList.contains("is-active"), null, { timeout: 4000 })
    .catch(() => check(false, "one Back from Settings should return to the Library"));
  await page.goForward();
  await page.waitForFunction(() => document.getElementById("view-settings")?.classList.contains("is-active"), null, { timeout: 4000 })
    .catch(() => check(false, "Forward should return to Settings"));

  // Each area is its own view: the theme control lives in Appearance.
  await page.locator(".settings-nav .settings-nav-link", { hasText: "Appearance" }).click();
  await page.waitForTimeout(300);
  // Theme segment: System starts active; clicking Dark flips the real pref
  // (documentElement data-theme follows).
  const systemActive = await page.locator('#settings-theme-seg .seg-btn[data-theme-value="system"]').getAttribute("aria-pressed");
  check(systemActive === "true", "System theme should start active");
  await page.locator('#settings-theme-seg .seg-btn[data-theme-value="dark"]').click();
  await page.waitForTimeout(300);
  const themeAttr = await page.evaluate(() => document.documentElement.dataset.theme);
  check(themeAttr === "dark", `clicking Dark should apply the dark theme, got "${themeAttr}"`);
  const darkPressed = await page.locator('#settings-theme-seg .seg-btn[data-theme-value="dark"]').getAttribute("aria-pressed");
  check(darkPressed === "true", "Dark seg button should be pressed after the click");
  // The pick is persisted where the rail toggle keeps it, and it survives a load.
  const storedTheme = await page.evaluate(() => JSON.parse(localStorage.getItem("prepforge.prefs") || "{}").theme);
  check(storedTheme === "dark", `Settings → Appearance must store the theme, got "${storedTheme}"`);

  // Board look lives in Board, the interface accent in Appearance.
  const area = async (name) => {
    await page.locator(".settings-nav .settings-nav-link", { hasText: name }).click();
    await page.waitForTimeout(200);
  };
  await area("Board");
  const blueAccent = page.getByRole("button", { name: "Blue", exact: true });
  const greenBoard = page.getByRole("button", { name: "Green", exact: true });
  const woodPreview = page.getByRole("button", { name: "Wood", exact: true }).locator(".board-square");
  const woodColors = () => woodPreview.evaluateAll((squares) => squares.map((el) => getComputedStyle(el).backgroundColor));
  const originalWood = await woodColors();
  check(originalWood.length === 4 && new Set(originalWood).size === 2, "Wood should preview two square colors");
  const arrowFills = () => page.evaluate(() => {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    document.body.append(svg);
    const fills = ["user", "engine", "better", "branch"].map((kind) => {
      const path = document.createElementNS(svg.namespaceURI, "path");
      path.setAttribute("class", `annot-arrow annot-${kind}`);
      svg.append(path);
      return getComputedStyle(path).fill;
    });
    svg.remove();
    return fills;
  });
  const slateArrows = await arrowFills();
  const markStyles = page.locator("#settings-mark-style-seg .seg-btn");
  check(await markStyles.evaluateAll((all) => all.map((el) => el.getAttribute("aria-pressed")).join()) === "true,false", "brush marks should be the default");
  check(await markStyles.locator(".mark-sample path").count() === 2, "each mark style should show its own arrow");
  await area("Appearance");
  await blueAccent.click();
  await area("Board");
  await greenBoard.click();
  check(JSON.stringify(await woodColors()) === JSON.stringify(originalWood),
    "the Wood preview must keep its colors when Green is selected");
  const greenArrows = await arrowFills();
  check(greenArrows.some((fill, i) => fill !== slateArrows[i])
    && new Set(greenArrows).size === 4 && new Set(slateArrows).size === 4,
    "Slate and Green must distinguish all four arrow roles and adapt the palette to the board");
  await area("Appearance");
  await page.getByRole("button", { name: "Orange", exact: true }).click();
  check(JSON.stringify(await arrowFills()) === JSON.stringify(greenArrows),
    "changing the interface accent must not recolor the board arrows");
  await blueAccent.click();
  await area("Board");

  const classic = page.getByRole("group", { name: "Piece set" }).getByRole("button", { name: "Classic" });
  const staunton = page.getByRole("button", { name: "Staunton Pro" });
  const background = (tile) => tile.evaluate((el) => getComputedStyle(el).backgroundColor);
  await classic.click();
  await page.mouse.move(vp.width - 4, vp.height - 4);
  check(await classic.getAttribute("aria-pressed") === "true" && await background(classic) !== await background(staunton),
    "the selected piece set must have a different background from the unselected tile");

  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForTimeout(1200);
  const reloadedTheme = await page.evaluate(() => document.documentElement.dataset.theme);
  check(reloadedTheme === "dark", `the stored theme should apply after a reload, got "${reloadedTheme}"`);
  await page.evaluate(() => [...document.querySelectorAll(".tab[data-view=\"settings\"]")].pop()?.click());
  await page.waitForTimeout(600);
  const reloadedPressed = await page.locator('#settings-theme-seg .seg-btn[data-theme-value="dark"]').getAttribute("aria-pressed");
  check(reloadedPressed === "true", "the Appearance control should show the stored pick after a reload");
  await area("Appearance");
  const bluePressed = await blueAccent.getAttribute("aria-pressed");
  await area("Board");
  check(bluePressed === "true" && await greenBoard.getAttribute("aria-pressed") === "true",
    "changing the board color after picking an accent must persist both choices");
  check(await classic.getAttribute("aria-pressed") === "true" && await background(classic) !== await background(staunton),
    "the saved piece set must stay highlighted after reload");
  // The rail toggle and the card are one value: the toggle flips it, the card follows.
  const toggle = page.locator('[data-testid="theme-toggle"]');
  if (await toggle.isVisible()) {
    await toggle.click();
    // Leave the hover overlay before targeting the Settings links under it.
    await page.mouse.move(vp.width / 2, vp.height / 2);
  } else {
    await page.evaluate(() => document.getElementById("theme-toggle").click());
  }
  await page.locator('#settings-theme-seg [data-theme-value="light"][aria-pressed="true"]').waitFor({ state: "attached" });
  const afterToggle = await page.evaluate(() => ({
    stored: JSON.parse(localStorage.getItem("prepforge.prefs") || "{}").theme,
    light: document.querySelector('#settings-theme-seg .seg-btn[data-theme-value="light"]').getAttribute("aria-pressed"),
  }));
  check(afterToggle.stored === "light" && afterToggle.light === "true",
    `the rail toggle must move the Appearance control with it, got ${JSON.stringify(afterToggle)}`);
  // Back to system so later viewports start clean (localStorage persists).
  await area("Appearance");
  await page.locator('#settings-theme-seg .seg-btn[data-theme-value="system"]').click();

  await page.locator(".settings-nav .settings-nav-link", { hasText: "Engine" }).click();
  await page.waitForTimeout(300);
  // Engine card: real availability (COOP/COEP are set) + real version text.
  const engineStatus = await page.locator("#settings-browser-engine-status").textContent().catch(() => "");
  check(engineStatus === "available", `browser Stockfish should read available, got "${engineStatus}"`);
  const sfVersion = await page.locator("#settings-stockfish-version").textContent().catch(() => "");
  // The card reports the net this device measured for itself, which the fresh
  // fixture device sets up on its own; both builds are valid.
  check(/Stockfish .+ (lite|full) \(WASM\)/.test(sfVersion || ""), `engine version should render from the manifest, got "${sfVersion}"`);
  const isolated = await page.evaluate(() => self.crossOriginIsolated === true);
  check(isolated, "page should be cross-origin isolated (COOP/COEP)");
  // One status line names the setup (net · workers [· speed]); the manual net and
  // worker choice wait under Advanced, closed.
  const setupLine = (await page.locator("#settings-engine-line").textContent().catch(() => "")) || "";
  check(/^(Full|Lite) · \d workers?( · [\d.]+ [kM]n\/s)?$|^(Measuring|Loading|Checking|Waiting|Downloading|Compiling)/.test(setupLine.trim()),
    `the engine card should lead with its setup line, got "${setupLine}"`);
  check(await page.locator("#settings-detect").isVisible(), "Detect should sit beside the setup line");
  check(!(await page.locator("#settings-net-seg").isVisible()), "the manual net choice should start folded under Advanced");
  await page.locator("#settings-engine-manual > summary").click();
  await page.waitForTimeout(200);
  check(await page.locator("#settings-workers-seg").isVisible(), "Advanced should open the manual worker choice");

  // Phone: every Settings control is a thumb target. Switches were 38x26 and
  // the ⓘ buttons 24x24; row buttons 36px and the segmented choices 32px.
  if (vp.width <= 760) {
    // Round 5 draws the controls at 36px (Lichess-measured) and gives each a
    // transparent band to a 44px target; measure the target the thumb meets,
    // probing elementFromPoint outwards, not the drawn box.
    const small = await page.evaluate((src) => {
      const hitArea = eval(src);
      const out = [];
      for (const el of document.querySelectorAll('#view-settings .pf-switch, #view-settings .pf-info, #view-settings .set .seg-btn, #view-settings .set .btn')) {
        if (!el.getClientRects().length) continue;
        el.scrollIntoView({ block: "center" });
        const hit = hitArea(el);
        // A control may be narrow (a 38px switch track, a "1" worker chip): the
        // touch target is its height, which must reach 44px.
        if (hit.h < 44) out.push(`${el.id || el.className} ${Math.round(hit.w)}x${Math.round(hit.h)}${hit.covered ? " (covered)" : ""}`);
      }
      window.scrollTo(0, 0);
      return out;
    }, hitAreaSource);
    check(small.length === 0, `Settings controls need a 44px touch target, got ${small.join(", ")}`);
  }

  // Engine Refresh re-checks the browser engine beside it, not only /api/settings.
  await page.evaluate(() => {
    Object.defineProperty(self, "crossOriginIsolated", { value: false, configurable: true });
    document.getElementById("settings-browser-engine-status").textContent = "checking…";
  });
  await page.locator("#settings-refresh").click();
  await page.waitForTimeout(900);
  const refreshedStatus = await page.locator("#settings-browser-engine-status").textContent();
  check(refreshedStatus === "unavailable", `Refresh should re-check browser Stockfish, got "${refreshedStatus}"`);
  await page.evaluate(() => { Object.defineProperty(self, "crossOriginIsolated", { value: true, configurable: true }); });
  await page.locator("#settings-refresh").click();
  await page.waitForTimeout(900);
  const backAvailable = await page.locator("#settings-browser-engine-status").textContent();
  check(backAvailable === "available", `Refresh should see the engine available again, got "${backAvailable}"`);

  // Maia3 card: a REAL download state (the manifest is served, so it settles past "checking").
  const maiaState = await page.locator('[data-testid="settings-dl-status-maia"]').getAttribute("data-state", { timeout: 5000 }).catch(() => "");
  check(Boolean(maiaState) && maiaState !== "checking", `Maia3 state should settle past checking, got "${maiaState}"`);

  // Switches: the Maia-analysis pf-switch toggles and keeps aria-checked in sync.
  const maiaSwitch = page.locator("#settings-maia-analysis");
  const before = await maiaSwitch.getAttribute("aria-checked");
  await maiaSwitch.click();
  await page.waitForTimeout(200);
  const after = await maiaSwitch.getAttribute("aria-checked");
  check(before !== after, `switch click should flip aria-checked (${before} → ${after})`);
  const isOn = await maiaSwitch.evaluate((el) => el.classList.contains("is-on"));
  check((after === "true") === isOn, "aria-checked and the is-on class must agree");

  // Phones: the sticky section strip paints above the cards that scroll under
  // it (a segmented control's positioned buttons drew over it, round 6).
  if (vp.width <= 760) {
    await page.locator(".settings-nav .settings-nav-link", { hasText: "Engine" }).click();
    await page.waitForTimeout(300);
    const covered = await page.evaluate(() => {
      const nav = document.querySelector("#view-settings .settings-nav");
      const out = [];
      for (const y of [80, 160, 240, 320, 400, 480]) {
        window.scrollTo(0, y);
        for (const s of document.querySelectorAll("*")) if (s.scrollHeight > s.clientHeight + 40 && /auto|scroll/.test(getComputedStyle(s).overflowY)) s.scrollTop = y;
        const r = nav.getBoundingClientRect();
        for (const x of [0.15, 0.5, 0.85]) {
          const hit = document.elementFromPoint(r.left + r.width * x, r.top + r.height / 2);
          if (hit && !nav.contains(hit)) out.push({ y, x, hit: hit.className || hit.tagName });
        }
      }
      window.scrollTo(0, 0);
      for (const s of document.querySelectorAll("*")) s.scrollTop = 0;
      return out;
    });
    check(covered.length === 0, `nothing may paint over the phone Settings strip while the cards scroll: ${JSON.stringify(covered.slice(0, 4))}`);
  }

  // Phones hide the section nav and stack the cards as one grouped list.
  if (vp.width > 760) {
    // Section nav click: the target section must actually scroll into view and
    // the nav must stay operable. The active marker follows the visible section
    // (scrollspy) — we don't assert the animation path or that the marker equals
    // the clicked label at every instant.
    // (Connections merged into the Account card — "Chess accounts" is a block
    // inside it now, navigated via its own deep link, see states-smoke.)
    await page.locator('.settings-nav .settings-nav-link', { hasText: "Board" }).click();
    await page.waitForTimeout(300);
    const boardActive = await page.locator('.settings-nav .settings-nav-link.is-active').textContent().catch(() => "");
    check(boardActive.trim() === "Board", `the Board link should open the Board area, got "${boardActive}"`);
    check(await page.locator("#set-board").isVisible(), "the Board area should show its card");
    check(!(await page.locator("#set-engine").isVisible()), "other areas' cards should be hidden");
    if (vp.name === "desktop-1440") {
      // The narrowest phone and a tablet, in the page's own font.
      for (const width of [320, 768]) {
        await page.setViewportSize({ width, height: 900 });
        const fit = await page.evaluate(() => {
          const colors = document.querySelector("#settings-board-colors").getBoundingClientRect();
          const label = document.querySelector("#settings-board-colors-label").getBoundingClientRect();
          return { over: colors.right - document.querySelector("#set-board").getBoundingClientRect().right, covered: label.bottom > colors.top && label.right > colors.left };
        });
        check(fit.over <= 0 && !fit.covered, `the board colors at ${width}px should fit beside or under their label: ${JSON.stringify(fit)}`);
      }
      await page.setViewportSize({ width: vp.width, height: vp.height });
    }
    await page.locator(".settings-nav .settings-nav-link", { hasText: "Account" }).click();
  await page.waitForTimeout(300);
    await shot("connections");
    const connVis = await page.locator('[data-testid="settings-connections"]').evaluate((el) => {
      const r = el.getBoundingClientRect();
      return { intersects: r.top < window.innerHeight && r.bottom > 0, fullyVisible: r.top >= 0 && r.bottom <= window.innerHeight };
    });
    check(connVis.intersects, "Connections card should intersect the viewport after the Account link");
    if (connVis.fullyVisible === false && (await page.evaluate(() => document.documentElement.scrollHeight)) <= window.innerHeight) {
      check(false, "Connections card should be fully visible when scroll room allows");
    }
    // Grid sanity (single-column via grid-template-columns computed style, not a
    // media-query guess): on desktop every card sits right of the nav column; in
    // the stacked single-column layout every card starts BELOW the chip row.
    // Measured in document coordinates so page scroll doesn't skew them.
    const columnBug = await page.evaluate(() => {
      const nav = document.querySelector(".settings-nav").getBoundingClientRect();
      const navDocBottom = nav.bottom + window.scrollY;
      const singleColumn = getComputedStyle(document.querySelector("#view-settings .settings")).gridTemplateColumns.split(" ").length === 1;
      return [...document.querySelectorAll("#view-settings .settings-content .card[id]")]
        .filter((c) => c.offsetParent !== null) // the open area only
        .map((c) => {
          const r = c.getBoundingClientRect();
          return { id: c.id, left: Math.round(r.left), docTop: Math.round(r.top + window.scrollY) };
        })
        .filter((c) => (singleColumn ? c.docTop < navDocBottom : c.left < nav.right));
    });
    check(columnBug.length === 0, `all cards should sit in the content column, offending: ${JSON.stringify(columnBug)}`);
  }
  await page.locator(".settings-nav .settings-nav-link", { hasText: "Account" }).click();
  await page.waitForTimeout(300);
  const account = page.locator('#settings-lichess-accounts[aria-busy="false"] .conn-row .conn-user').first();
  const connRow = await account.textContent().catch(() => "");
  check(/me_user/.test(connRow || ""), `connections should list the real linked account, got "${connRow}"`);

  // A failed connection read is not an empty account. Retry stays in this
  // block, shows the pending read and restores the account without navigation.
  await page.route("**/api/lichess", (route) => route.fulfill({
    status: 503, contentType: "application/json", body: '{"detail":"Service unavailable"}',
  }));
  await page.reload({ waitUntil: "domcontentloaded" });
  const retry = page.locator('[data-conn-action="retry"]');
  await retry.waitFor();
  check(!(await page.locator("#settings-link-lichess").isVisible()), "failed reads must not offer linking as if the account were empty");
  check(!(await page.locator("#settings-lichess-accounts").innerText()).includes("No Lichess account"), "failed reads must not claim no account is linked");
  await shot("connection-error");
  await page.unroute("**/api/lichess");
  let releaseRead;
  const retryRead = new Promise((resolve) => { releaseRead = resolve; });
  await page.route("**/api/lichess", async (route) => {
    await retryRead;
    await route.continue();
  });
  await retry.click();
  await page.locator('#settings-lichess-accounts[aria-busy="true"]').waitFor();
  await shot("connection-loading");
  // A warm skeleton also contains .conn-row. Wait for the resolved account.
  check(!(await account.isVisible()), "a pending read must not expose a settled account");
  releaseRead();
  await account.waitFor();
  check((await account.textContent()).trim() === "me_user", "retry should restore the linked account");
  check(!(await retry.isVisible()), "successful retry should clear the error");
  check(await page.locator("#settings-link-lichess").isVisible(), "successful retry should restore account actions");

  // Overflow + console errors.
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  check(overflow <= 0, `horizontal overflow of ${overflow}px`);
  const realErrors = consoleErrors.filter((t) => !/Failed to load resource|favicon|net::|wasm|AbortError/i.test(t));
  check(realErrors.length === 0, `console errors: ${realErrors.join(" | ")}`);

  await page.close();
}

try {
  for (const vp of [
    { name: "desktop-1440", width: 1440, height: 900 },
    { name: "laptop-1180", width: 1180, height: 900 },
    { name: "mobile-390", width: 390, height: 844 },
    { name: "mobile-320-wide-font", width: 320, height: 660, font: "Arial, sans-serif" },
  ]) await runViewport(vp);
} finally {
  await browser.close();
  server.close();
}
if (failures.length) {
  console.error("[settings-smoke] FAIL");
  for (const f of failures) console.error(`  - ${f}`);
  process.exit(1);
}
console.log("[settings-smoke] ok — all four viewports render Settings (section nav, theme segment, engine/Maia3 real status, switches) with no overflow and no console errors.");
