// Temporary repro (branch only): real API + production build. Deletes a move in
// Repertoire and a repertoire in Library, and records where the Undo card is
// and whether it can be seen and clicked. Then runs Generate twice from the same
// position and reports how deep the main line got.
import { mkdir, writeFile } from "node:fs/promises";
import { chromium, webkit, request as pwRequest } from "playwright";

const BASE = (process.env.E2E_BASE_URL || "http://127.0.0.1:9876").replace(/\/$/, "");
const BROWSER = process.env.SMOKE_BROWSER || "chromium";
const OUT = `out/repro/${BROWSER}`;
await mkdir(OUT, { recursive: true });
const engine = BROWSER === "webkit" ? webkit : chromium;
const browser = await engine.launch({ headless: true });
const log = [];
const say = (...a) => { const line = a.map((x) => (typeof x === "string" ? x : JSON.stringify(x))).join(" "); console.log(`[${BROWSER}] ${line}`); log.push(line); };

const VIEWPORTS = {
  desktop: { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 },
  tablet: { viewport: { width: 1180, height: 820 }, deviceScaleFactor: 1 },
  phone: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: BROWSER !== "webkit" ? true : undefined, hasTouch: true },
};
const PGN = '[Event "Repro"]\n\n1. e4 c6 2. d4 d5 3. e5 Bf5 (3... Na6 4. Nf3) 4. Nf3 e6 5. Be2 c5 *';

async function account(label) {
  const api = await pwRequest.newContext({ baseURL: BASE });
  await api.get("/api/csrf");
  const csrf = (await api.storageState()).cookies.find((c) => c.name === "pf_csrf")?.value || "";
  const post = async (path, data) => {
    const res = await api.post(path, { data, headers: { "X-CSRF-Token": csrf } });
    if (!res.ok()) throw new Error(`${path}: ${res.status()} ${await res.text()}`);
    return res.json();
  };
  await post("/api/auth/register", { email: `repro-${label}-${Date.now()}@example.com`, password: "repro-local-pass-123", display_name: "Andrew" });
  return { api, post };
}

async function newPage(kind, state) {
  const ctx = await browser.newContext({ ...VIEWPORTS[kind], serviceWorkers: "block", storageState: state });
  const page = await ctx.newPage();
  page.setDefaultTimeout(20_000);
  page.on("pageerror", (e) => say(kind, "PAGEERROR", e.message));
  page.on("console", (m) => { if (m.type() === "error" || m.text().includes("[repro]")) say(kind, "console", m.type(), m.text().slice(0, 300)); });
  return page;
}
const ready = (page) => page.locator('html[data-app-ready="true"]').waitFor({ timeout: 40_000 });

// Everything that decides whether a person can see and press the card.
async function cardState(page, sel) {
  return page.evaluate((sel) => {
    const host = document.querySelector(sel);
    if (!host) return { exists: false };
    const r = host.getBoundingClientRect();
    const cs = getComputedStyle(host);
    const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    const top = r.width && r.height ? document.elementFromPoint(cx, cy) : null;
    const chain = [];
    for (let el = host.parentElement; el && chain.length < 8; el = el.parentElement) {
      const s = getComputedStyle(el);
      chain.push(`${el.tagName.toLowerCase()}${el.id ? "#" + el.id : ""}.${[...el.classList].slice(0, 2).join(".")} pos=${s.position} z=${s.zIndex} ov=${s.overflow} tf=${s.transform !== "none" ? s.transform : ""} disp=${s.display} h=${Math.round(el.getBoundingClientRect().height)} top=${Math.round(el.getBoundingClientRect().top)}`);
    }
    return {
      exists: true, hidden: host.hidden, text: host.textContent.trim().slice(0, 120),
      rect: [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)],
      inViewport: r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth && r.width > 0,
      display: cs.display, visibility: cs.visibility, opacity: cs.opacity, position: cs.position, zIndex: cs.zIndex,
      topElement: top ? `${top.tagName.toLowerCase()}${top.id ? "#" + top.id : ""}.${[...top.classList].slice(0, 3).join(".")}` : null,
      onTop: !!top && host.contains(top),
      chain,
    };
  }, sel);
}

async function deleteMoveScenario(kind) {
  const { api, post } = await account(`${kind}-del`);
  const rep = await post("/api/repertoires/import-pgn", { pgn: PGN, name: "Repro", color: "white" });
  const page = await newPage(kind, await api.storageState());
  await page.goto(BASE); await ready(page);
  await page.locator(`.lib-row[data-repertoire-id="${rep.repertoire_id}"]`).click();
  const moves = page.locator("#builder-tree .mtree-move[data-node-id]");
  await moves.first().waitFor();
  await page.waitForTimeout(1500);
  say(kind, "moves before", await moves.count(), await page.locator("#builder-tree").innerText().then((t) => t.replace(/\s+/g, " ").slice(0, 200)));
  // Delete "Be2" (the last own move on the main line) from its menu.
  const target = page.locator("#builder-tree .mtree-move[data-node-id]", { hasText: "Be2" }).first();
  await target.click({ button: "right" });
  await page.locator('#node-context-menu [data-action="delete"]').click();
  for (const wait of [50, 400, 1500, 3000]) {
    await page.waitForTimeout(wait);
    say(kind, `move-delete undo after +${wait}ms`, await cardState(page, "#build-undo"));
  }
  await page.screenshot({ path: `${OUT}/${kind}-move-delete.jpg`, type: "jpeg", quality: 60 });
  say(kind, "moves after", await moves.count());

  // Delete the move that is selected: the selection moves to its parent first.
  await page.waitForTimeout(5500);
  await page.locator("#builder-tree .mtree-move[data-node-id]", { hasText: "e6" }).first().click();
  await page.waitForTimeout(600);
  await page.locator("#builder-tree .mtree-move[data-node-id]", { hasText: "e6" }).first().click({ button: "right" });
  await page.locator('#node-context-menu [data-action="delete"]').click();
  for (const wait of [50, 600, 2000]) {
    await page.waitForTimeout(wait);
    say(kind, `selected-delete undo after +${wait}ms`, await cardState(page, "#build-undo"));
  }
  await page.screenshot({ path: `${OUT}/${kind}-selected-delete.jpg`, type: "jpeg", quality: 60 });
  // Ctrl+Z path: play a move, take it back with the keyboard.
  await page.waitForTimeout(5500);
  await page.locator("#builder-tree .mtree-move[data-node-id]", { hasText: "Nf3" }).last().click();
  await page.waitForTimeout(500);
  for (const sq of ["c2", "c4"]) await page.locator(`#build-board .square[data-square="${sq}"]`).click({ force: true });
  await page.waitForTimeout(1200);
  await page.keyboard.press("Control+z");
  for (const wait of [50, 600]) {
    await page.waitForTimeout(wait);
    say(kind, `ctrl-z undo after +${wait}ms`, await cardState(page, "#build-undo"));
  }
  await page.screenshot({ path: `${OUT}/${kind}-ctrlz.jpg`, type: "jpeg", quality: 60 });
  await page.context().close();
}

async function deleteRepertoireScenario(kind) {
  const { api, post } = await account(`${kind}-rep`);
  const rep = await post("/api/repertoires/import-pgn", { pgn: PGN, name: "Doomed", color: "white" });
  await post("/api/repertoires/import-pgn", { pgn: PGN, name: "Kept", color: "black" });
  const page = await newPage(kind, await api.storageState());
  await page.goto(BASE); await ready(page);
  const row = page.locator(`.lib-row[data-repertoire-id="${rep.repertoire_id}"]`);
  await row.waitFor();
  await page.waitForTimeout(1000);
  await row.locator(".row-menu-btn").click();
  await page.locator('#repertoire-context-menu [data-action="delete"]').click();
  for (const wait of [50, 400, 1500, 3000]) {
    await page.waitForTimeout(wait);
    const card = await page.evaluate(() => [...document.querySelectorAll("#notices .notice")].map((el) => ({ text: el.textContent.trim().slice(0, 100), rect: (({ left, top, width, height }) => [left, top, width, height].map(Math.round))(el.getBoundingClientRect()) })));
    say(kind, `rep-delete notices after +${wait}ms`, card, await cardState(page, "#notices"));
  }
  await page.screenshot({ path: `${OUT}/${kind}-rep-delete.jpg`, type: "jpeg", quality: 60 });
  await page.context().close();
}

async function deleteOpenRepertoireScenario(kind) {
  const { api, post } = await account(`${kind}-open`);
  const rep = await post("/api/repertoires/import-pgn", { pgn: PGN, name: "Open doomed", color: "white" });
  const page = await newPage(kind, await api.storageState());
  await page.goto(BASE); await ready(page);
  await page.locator(`.lib-row[data-repertoire-id="${rep.repertoire_id}"]`).click();
  await page.locator("#builder-tree .mtree-move[data-node-id]").first().waitFor();
  await page.waitForTimeout(1000);
  await page.locator("#build-menu").click();
  await page.locator('#repertoire-context-menu [data-action="manage"]').click().catch(() => {});
  await page.locator('#repertoire-context-menu [data-action="delete"]').click();
  for (const wait of [50, 400, 1500, 3000]) {
    await page.waitForTimeout(wait);
    const card = await page.evaluate(() => [...document.querySelectorAll("#notices .notice")].map((el) => el.textContent.trim().slice(0, 100)));
    say(kind, `open-rep-delete notices after +${wait}ms`, card, await cardState(page, "#notices"));
  }
  await page.screenshot({ path: `${OUT}/${kind}-open-rep-delete.jpg`, type: "jpeg", quality: 60 });
  await page.context().close();
}

function mainline(nodes) {
  const kids = new Map();
  let root = null;
  for (const n of nodes) { if (n.parent_id == null) root = n; else (kids.get(n.parent_id) || kids.set(n.parent_id, []).get(n.parent_id)).push(n); }
  const line = [];
  for (let at = root; at;) { const next = (kids.get(at.id) || []).find((c) => c.is_mainline && c.is_enabled !== false); if (!next) break; line.push(next.san); at = next; }
  return line;
}

async function generateScenario(kind) {
  const { api, post } = await account(`${kind}-gen`);
  const rep = await post("/api/repertoires/import-pgn", { pgn: '[Event "Gen"]\n\n1. e4 e5 2. Nf3 *', name: "Gen", color: "white" });
  const load = async () => (await (await api.get(`/api/build/load?repertoire_id=${rep.repertoire_id}`)).json()).nodes;
  say(kind, "generate: start mainline", mainline(await load()).join(" "), "nodes", (await load()).length);
  const page = await newPage(kind, await api.storageState());
  await page.goto(BASE); await ready(page);
  await page.locator(`.lib-row[data-repertoire-id="${rep.repertoire_id}"]`).click();
  await page.locator("#builder-tree .mtree-move[data-node-id]").first().waitFor();
  await page.waitForTimeout(1500);
  for (let run = 1; run <= 3; run++) {
    // Select the root, so every run asks to generate from the same position.
    await page.locator("#builder-tree .mtree-move[data-node-id]", { hasText: "Nf3" }).first().click();
    await page.waitForTimeout(400);
    await page.locator("#build-menu").click();
    await page.locator('#repertoire-context-menu [data-action="explore"]').click().catch(() => {});
    await page.locator('#repertoire-context-menu [data-action="build-generate"]').click();
    const dialog = page.getByRole("dialog", { name: /^Generate moves/, exact: false });
    await dialog.getByRole("button", { name: "Generate", exact: true }).click();
    const t0 = Date.now();
    await page.waitForTimeout(1500);
    const outcome = await page.waitForFunction(() => {
      const card = document.querySelector("#build-job-dock .notice");
      const state = card?.dataset.state;
      return card && state && state !== "running" ? `${state}: ${card.textContent}` : false;
    }, null, { timeout: 420_000, polling: 500 }).then((h) => h.jsonValue()).catch((e) => `TIMEOUT ${e.message.slice(0, 80)}`);
    const nodes = await load();
    say(kind, `generate run ${run} (${Math.round((Date.now() - t0) / 1000)}s):`, String(outcome).replace(/\s+/g, " ").slice(0, 200));
    say(kind, `  after run ${run}: nodes=${nodes.length} mainline(${mainline(nodes).length})=${mainline(nodes).join(" ")}`);
    await page.waitForTimeout(1500);
  }
  await page.screenshot({ path: `${OUT}/${kind}-generate.jpg`, type: "jpeg", quality: 60 });
  // Delete a generated move, with the Coverage tab open and Maia warm.
  await page.locator("#build-tool-coverage, [data-dock-tab=coverage], #build-inspector [role=tab]:has-text('Coverage')").first().click().catch(() => {});
  await page.waitForTimeout(800);
  const last = page.locator("#builder-tree .mtree-move[data-node-id]").last();
  say(kind, "deleting generated", await last.textContent());
  await last.click();
  await page.waitForTimeout(800);
  await last.click({ button: "right" });
  await page.locator('#node-context-menu [data-action="delete"]').click();
  for (const wait of [50, 600, 2000, 3500]) {
    await page.waitForTimeout(wait);
    say(kind, `generated-delete undo after +${wait}ms`, await cardState(page, "#build-undo"));
  }
  await page.screenshot({ path: `${OUT}/${kind}-generated-delete.jpg`, type: "jpeg", quality: 60 });
  await page.context().close();
}

const only = process.env.REPRO_ONLY || "";
for (const kind of ["desktop", "tablet", "phone"]) {
  for (const [name, fn] of [["move", deleteMoveScenario], ["rep", deleteRepertoireScenario], ["open", deleteOpenRepertoireScenario]]) {
    if (only && only !== name) continue;
    try { await fn(kind); } catch (e) { say(kind, name, "SCENARIO ERROR", String(e.message).split("\n").slice(0, 4).join(" | ")); }
  }
}
if ((!only || only === "generate") && BROWSER === "chromium") {
  try { await generateScenario("desktop"); } catch (e) { say("desktop generate SCENARIO ERROR", String(e.message).split("\n").slice(0, 4).join(" | ")); }
}
await writeFile(`${OUT}/log.txt`, log.join("\n"));
await browser.close();
