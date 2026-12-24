// axe accessibility baseline (node script, run under pytest like scout_smoke).
// Boots the same way test_scout_smoke.py does (uvicorn on throwaway sqlite,
// register via browser) and runs @axe-core/playwright over representative
// screens: Dashboard / Analyze / Build / Train / Games+Scout / Settings /
// command palette / one modal dialog. Prints JSON to stdout; exits nonzero
// on any serious/critical first-party violation.
import { setTimeout as sleep } from "node:timers/promises";

const BASE = (process.env.E2E_BASE_URL || "http://127.0.0.1:9876").replace(/\/$/, "");
const TIMEOUT_MS = Number(process.env.E2E_AXE_TIMEOUT_MS || 60_000);

function fail(msg) {
  console.error(`[axe-baseline] FAIL: ${msg}`);
  process.exit(1);
}

async function registerSession(page) {
  const email = `axe-e2e-${Date.now()}@example.com`;
  const password = "axe-e2e-pass-12";
  await page.request.get(`${BASE}/api/csrf`);
  const csrfCookie = (await page.context().cookies()).find((c) => c.name === "pf_csrf");
  const csrf = csrfCookie?.value || "";
  const reg = await page.request.post(`${BASE}/api/auth/register`, {
    headers: { "Content-Type": "application/json", "X-CSRF-Token": csrf },
    data: { email, password, display_name: "Axe E2E" },
  });
  if (!reg.ok()) fail(`register failed: ${reg.status()} ${await reg.text()}`);
  return email;
}

async function main() {
  let chromium;
  try {
    ({ chromium } = await import("playwright"));
  } catch {
    fail("playwright not installed — run npm ci && npx playwright install chromium");
  }
  let AxeBuilder;
  try {
    ({ AxeBuilder } = await import("@axe-core/playwright"));
  } catch {
    fail("@axe-core/playwright not installed — run npm install --no-save @axe-core/playwright");
  }

  let browser;
  for (const channel of ["msedge", "chrome", undefined]) {
    try {
      browser = await chromium.launch({ headless: true, ...(channel ? { channel } : {}) });
      break;
    } catch { /* try next */ }
  }
  if (!browser) fail("no Chromium browser available");

  const results = {};
  try {
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.goto(`${BASE}/`, { waitUntil: "domcontentloaded" });
    const email = await registerSession(page);
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.locator("#dashboard-repertoires > *").first().waitFor({ timeout: TIMEOUT_MS }).catch(() => {});

    const scan = async (name, run) => {
      console.error(`[axe-baseline] ${name}`);
      await run();
      await sleep(400);
      // Scan settled pixels: a fade still running (the rail's labels on hover, a
      // view transition) reads as low contrast mid-way.
      await page.evaluate(() => Promise.all(document.getAnimations()
        .filter((a) => a.playState === "running" && a.effect?.getComputedTiming().endTime < 5000)
        .map((a) => a.finished.catch(() => {}))));
      const r = await new AxeBuilder({ page })
        .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
        .analyze();
      const serious = (r.violations || []).filter((v) => v.impact === "serious" || v.impact === "critical");
      results[name] = {
        violations: serious.map((v) => ({
          id: v.id,
          impact: v.impact,
          help: v.help,
          nodes: v.nodes.length,
          targets: v.nodes.slice(0, 3).map((n) => n.target),
        })),
        incomplete: (r.incomplete || []).length,
      };
    };

    await scan("dashboard", async () => {
      await page.click('[data-testid="nav-dashboard"]');
      const blank = page.locator('[data-testid="library-start"] [data-row]:last-child:visible');
      if (await blank.count()) await blank.click();
      await page.locator("#view-dashboard.is-active").waitFor({ timeout: 10_000 });
    });
    await scan("analyze", async () => {
      await page.click('[data-testid="nav-analyze"]');
      await page.locator("#view-analyze.is-active").waitFor({ timeout: 10_000 });
    });
    await scan("build", async () => {
      await page.click('[data-testid="nav-build"]');
      await page.locator("#view-build.is-active").waitFor({ timeout: 10_000 });
    });
    await scan("train", async () => {
      await page.click('[data-testid="nav-train"]');
      await page.locator("#view-train.is-active").waitFor({ timeout: 10_000 });
    });
    await scan("games", async () => {
      await page.click('[data-testid="nav-replay"]');
      await page.locator("#view-replay.is-active").waitFor({ timeout: 10_000 });
      // Readiness anchor is the panel selected by the data-replay-panel
      // contract, not a layout CSS class that refactors rename.
      await page.locator('[data-replay-panel="games"]:not([hidden])').waitFor({ timeout: 10_000 });
    });
    await scan("scout", async () => {
      await page.click('[data-testid="nav-scout"]');
      await page.locator("#view-replay.is-active").waitFor({ timeout: 10_000 });
      await page.locator('[data-replay-panel="scout"]:not([hidden])').waitFor({ timeout: 10_000 });
    });
    await scan("settings", async () => {
      await page.click('[data-testid="account-chip"]');
      await page.locator('#account-menu [data-action="settings"]').first().click().catch(() => {});
      await page.locator("#view-settings.is-active").waitFor({ timeout: 10_000 });
    });
    await scan("command-palette", async () => {
      await page.click('[data-testid="open-palette"]');
      await page.locator("#command-palette:not([hidden])").waitFor({ timeout: 10_000 });
    });
    await page.keyboard.press("Escape").catch(() => {});
    await scan("modal-dialog", async () => {
      await page.click('[data-testid="nav-dashboard"]');
      const blank = page.locator('[data-testid="library-start"] [data-row]:last-child:visible');
      if (await blank.count()) await blank.click();
      // An empty library hides the header actions and offers New repertoire in
      // the opening start instead; use whichever entry point is showing.
      await page
        .locator('[data-testid="dashboard-new-rep"]:visible, [data-testid="library-start"] [data-start="go"]:visible')
        .first()
        .click();
      await page.locator("dialog.modal[open]").first().waitFor({ timeout: 10_000 });
    });

    await page.keyboard.press("Escape");
    // Empty pages miss both the color names and the single-key preview.
    const post = async (who, path, data) => {
      const token = (await who.context().cookies()).find(c => c.name === "pf_csrf").value;
      const res = await who.request.post(`${BASE}/api/${path}`, { data, headers: { "X-CSRF-Token": token } });
      if (!res.ok()) fail(`${path}: ${res.status()}`);
      return res.json();
    };
    const peer = await browser.newPage();
    await registerSession(peer);
    const shared = await post(peer, "repertoires/import-pgn", { color: "black", name: "Shared", pgn: "1. d4 d5 *" });
    await post(peer, "repertoires/access", { repertoire_id: shared.repertoire_id, person: email, role: "view" });
    await peer.close();
    await post(page, "repertoires/import-pgn", { name: "Openings", color: "white", pgn: "1. e4 (1. d4 d5) c5 *" });
    await page.setViewportSize({ width: 390, height: 660 });
    await scan("phone-library", async () => {
      await page.goto(`${BASE}/#/dashboard`);
      await page.reload();
      await page.locator("#dashboard-repertoires .color-dot").nth(1).waitFor({ timeout: TIMEOUT_MS });
    });
    await scan("phone-key-move", async () => {
      await page.goto(`${BASE}/#/analyze`);
      await page.locator("#view-analyze.is-active").waitFor();
      await page.locator("#pgn-input").evaluate(el => {
        el.value = "1. e4 e5 *";
        el.dispatchEvent(new Event("input", { bubbles: true }));
        el.dispatchEvent(new Event("paste"));
      });
      await page.locator(".cr-preview:disabled .cr-notation").filter({ hasText: "e5" }).waitFor({ timeout: TIMEOUT_MS });
    });

    console.log(JSON.stringify(results, null, 2));
    const bad = Object.entries(results).filter(([, r]) => r.violations.length > 0);
    if (bad.length) {
      fail(`${bad.length} screen(s) with serious/critical violations: ${bad.map(([k]) => k).join(", ")}`);
    }
    console.log("[axe-baseline] passed — no serious/critical violations.");
  } finally {
    await browser.close();
  }
}

main().catch((err) => fail(err.message || String(err)));
