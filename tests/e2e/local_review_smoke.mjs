import assert from "node:assert/strict";
import { chromium } from "playwright";

const base = process.env.E2E_BASE_URL || "http://127.0.0.1:9876";
const browser = await chromium.launch({ channel: process.env.E2E_CHANNEL || "msedge" });
try {
  const page = await browser.newPage();
  const errors = [], posts = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("request", req => {
    if (req.method() === "POST" && req.url().includes("/api/analyze/")) posts.push(req.url());
  });
  await page.goto(base + "/#/analyze");
  const ready = () => page.waitForSelector('html[data-app-ready="true"]');
  await ready();
  await page.waitForFunction(() => navigator.serviceWorker.controller && crossOriginIsolated);
  const review = async (pgn = "1. e4 e5 *") => {
    await page.evaluate(text => {
      const box = document.querySelector("#pgn-input");
      box.value = text;
      box.dispatchEvent(new Event("input", { bubbles: true }));
      box.dispatchEvent(new Event("paste"));
    }, pgn);
    await page.waitForFunction(() => document.querySelector("#analysis-summary .rp-side") &&
      !document.querySelector('#analysis-job-dock .notice[data-state="running"]'), null, { timeout: 60000 });
  };
  // Without a session the engine can still review locally.
  await page.route("**/api/auth/guest", route => route.abort("internetdisconnected"), { times: 1 });
  await review();
  assert.deepEqual(posts, []);
  const cached = await page.evaluate(async () => {
    const name = (await caches.keys()).find(key => key.startsWith("prepforge-shell-"));
    return (await (await caches.open(name)).keys()).map(req => new URL(req.url).pathname);
  });
  assert(cached.includes("/") && cached.every(path => path === "/" || path.startsWith("/static/assets/")));
  await page.context().setOffline(true);
  await page.reload();
  await ready();
  assert(await page.evaluate(() => crossOriginIsolated && typeof SharedArrayBuffer === "function"));
  await page.context().setOffline(false);
  // A working guest session saves the review on the server and registration
  // keeps that session's owner ID and archive.
  const guestSave = page.waitForResponse(r => r.url().endsWith("/api/analyze/save"), { timeout: 60000 });
  await review("1. d4 d5 *");
  const guestResponse = await guestSave;
  assert(guestResponse.ok(), await guestResponse.text());
  const guestGame = (await guestResponse.json()).game_id;
  const guest = await (await page.request.get(base + "/api/auth/me")).json();
  assert(guest.id && !guest.email);
  await page.goto(base + "/");
  await page.request.get(base + "/api/csrf");
  const csrf = (await page.context().cookies()).find(c => c.name === "pf_csrf").value;
  const registered = await page.request.post(base + "/api/auth/register", {
    data: { email: "local-review-" + Date.now() + "@example.com", password: "local-review-test-123", display_name: "Review" },
    headers: { "X-CSRF-Token": csrf },
  });
  assert(registered.ok(), await registered.text());
  assert.equal((await registered.json()).id, guest.id);
  assert((await page.request.get(base + "/api/analyses/" + guestGame)).ok());
  await page.goto(base + "/#/analyze");
  await page.reload();
  await ready();
  const saved = page.waitForResponse(r => r.url().endsWith("/api/analyze/save"), { timeout: 60000 });
  await review();
  const response = await saved;
  assert(response.ok(), await response.text());
  const snapshot = await response.json();
  const recalled = await (await page.request.get(base + "/api/analyses/" + snapshot.game_id)).json();
  assert.deepEqual(recalled.moves.map(m => m.classification), response.request().postDataJSON().grades.map(g => g.classification));
  assert.equal(recalled.moves.length, 2);
  // A failed save leaves the local report on screen. Retry stores the game and
  // its review from the checkpoint without a second engine pass.
  await page.route("**/api/analyze/save", route => route.abort("internetdisconnected"), { times: 1 });
  await review();
  await page.locator("#analysis-retry-save-btn").waitFor();
  const retried = page.waitForResponse(r => r.url().endsWith("/api/analyze/save"));
  await page.locator("#analysis-retry-save-btn").click();
  const retry = await retried;
  assert(retry.ok(), await retry.text());
  await page.locator("#analysis-retry-save-btn").waitFor({ state: "hidden" });
  assert.deepEqual(errors, []);
  console.log("Guest review, isolated offline shell and signed archive passed");
} finally {
  await browser.close();
}
