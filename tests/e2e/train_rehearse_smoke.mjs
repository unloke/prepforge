// Real API + production UI: Rehearse runs every own move of one repertoire
// through the local-first queue (no request per answer) and resumes after a reload.
// Run against an isolated local database: E2E_BASE_URL=http://127.0.0.1:9876.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { chromium } from "playwright";

const BASE = process.env.E2E_BASE_URL || "http://127.0.0.1:9876";
const OUT = "out/train-rehearse";
await mkdir(OUT, { recursive: true });
let browser;
for (const channel of ["msedge", "chrome", undefined]) {
  try { browser = await chromium.launch({ headless: true, ...(channel ? { channel } : {}) }); break; }
  catch { /* use the next installed browser */ }
}
assert(browser, "Chromium is required");
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errors = [];
page.on("pageerror", error => errors.push(error.message));
try {
  await page.goto(BASE);
  await page.request.get(`${BASE}/api/csrf`);
  const csrf = (await page.context().cookies()).find(cookie => cookie.name === "pf_csrf").value;
  const post = async (path, data) => {
    const response = await page.request.post(`${BASE}${path}`, { data, headers: { "X-CSRF-Token": csrf } });
    assert(response.ok(), `${path}: ${response.status()} ${await response.text()}`);
    return response.json();
  };
  await post("/api/auth/register", {
    email: `rehearse-${Date.now()}@example.com`, password: "rehearse-local-test-123", display_name: "Rehearsal",
  });
  const created = await post("/api/repertoires/create", { name: "Open games · White", color: "white" });
  const ops = [
    ["e4", created.selected_node_id, "e2e4"], ["e5", "tmp-e4", "e7e5"],
    ["nf3", "tmp-e5", "g1f3"], ["nc6", "tmp-nf3", "b8c6"], ["bb5", "tmp-nc6", "f1b5"],
    // Long enough that one round does not already ask every move.
    ...["a7a6", "b5a4", "g8f6", "e1g1", "f8e7", "f1e1", "b7b5", "a4b3", "d7d6", "c2c3", "c6a5", "b3c2", "c7c5", "d2d4"]
      .map((uci, i, line) => [`r${i}`, i ? `tmp-r${i - 1}` : "tmp-bb5", uci]),
    ["d6", "tmp-nf3", "d7d6"], ["d4b", "tmp-d6", "d2d4"],
    ["d4", created.selected_node_id, "d2d4"], ["d5", "tmp-d4", "d7d5"], ["c4", "tmp-d5", "c2c4"],
  ].map(([id, parent, uci]) => ({ id: `tmp-${id}`, do: "add", parent, uci }));
  await post("/api/build/edits", { repertoire_id: created.repertoire_id, since: 0, ops });

  let perMoveRequests = 0;
  page.on("request", request => {
    if (/\/api\/train\/(start|move|hint|skip|session.*)$/.test(new URL(request.url()).pathname)) perMoveRequests++;
  });
  const openTrain = async () => {
    await page.goto(`${BASE}/#/train`);
    await page.reload();
    await page.locator('html[data-app-ready="true"]').waitFor();
    await page.locator('[data-testid="start-rehearse"]:not([inert])').waitFor();
  };
  const startRehearsal = async () => {
    const request = page.waitForRequest(req => req.url().endsWith("/api/train/smart/start"));
    const response = page.waitForResponse(res => res.url().endsWith("/api/train/smart/start"));
    await page.locator('[data-testid="start-rehearse"]').click();
    return { body: (await request).postDataJSON(), payload: await (await response).json() };
  };
  const answer = async (target) => {
    await page.waitForFunction(() => ["move", "teach"].includes(document.getElementById("train-banner")?.dataset.state));
    for (const square of [target.uci.slice(0, 2), target.uci.slice(2, 4)]) {
      await page.locator(`#train-board .square[data-square="${square}"]`).click();
    }
    await page.waitForFunction(() => ["correct", "runin", "done"].includes(document.getElementById("train-banner")?.dataset.state)
      || !document.getElementById("train-summary")?.hidden);
  };

  await openTrain();
  assert.equal((await page.locator('[data-testid="start-rehearse"]').textContent()).trim(), "Rehearse all 13 moves");
  const first = await startRehearsal();
  assert.equal(first.body.rehearse, true);
  assert.equal(first.payload.scope, "rehearse");
  const targets = first.payload.cards.flatMap(card => card.targets.map(target => target.uci));
  // Every own move once, in tree order.
  assert.deepEqual(targets, ["e2e4", "g1f3", "f1b5", "b5a4", "e1g1", "f1e1", "a4b3", "c2c3", "b3c2", "d2d4", "d2d4", "d2d4", "c2c4"]);
  assert(/mode=all_lines/.test(page.url()), `Rehearse names itself in the address, got ${page.url()}`);
  for (const target of first.payload.cards[0].targets) await answer(target);
  await page.waitForFunction(() => ["move", "teach"].includes(document.getElementById("train-banner")?.dataset.state));
  await page.screenshot({ path: `${OUT}/session.png` });

  // Leave mid-run: Home offers Resume, and the run picks up past its first card.
  await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 1500)));
  await openTrain();
  await page.waitForFunction(() => document.querySelector('[data-testid="start-rehearse"]')?.textContent.trim().startsWith("Resume rehearsal")
    || !!document.getElementById("train-banner")?.dataset.state);
  await page.screenshot({ path: `${OUT}/resume.png` });
  if (await page.locator('[data-testid="start-rehearse"]').isVisible()) {
    const again = await startRehearsal();
    assert.equal(again.payload.resumed, true, "an unfinished rehearsal resumes");
    assert.equal(again.payload.session_id, first.payload.session_id);
    assert(again.payload.card_index >= 1, `resumed at card ${again.payload.card_index}`);
  }
  assert.equal(perMoveRequests, 0, "Rehearse sends no request per answer");
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ cards: first.payload.cards.length, targets, perMoveRequests, screenshots: OUT }, null, 2));
} catch (error) {
  await page.screenshot({ path: `${OUT}/failure.png`, fullPage: true });
  throw error;
} finally {
  await browser.close();
}
