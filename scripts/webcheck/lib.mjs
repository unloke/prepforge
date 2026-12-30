import * as pw from "playwright";
import { mkdirSync, writeFileSync } from "node:fs";
export const NAME = process.env.BROWSER || "chromium";
export const BASE = process.env.BASE || "http://127.0.0.1:9876";
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const launch = () => pw[NAME].launch({ headless: true });
export function log(label, value) { console.log(`## ${label}: ${typeof value === "string" ? value : JSON.stringify(value)}`); }
export async function step(label, fn) {
  const t = Date.now();
  try { const v = await fn(); log(label, v === undefined ? "done" : v); return v; }
  catch (e) { log(label, `ERR ${String(e.message).split("\n").slice(0, 6).join(" | ")}`); }
  finally { if (Date.now() - t > 15000) log(label + " time", Date.now() - t); }
}
export function shots(dir) { mkdirSync(`out/${dir}`, { recursive: true }); return (page, name, o = {}) => page.screenshot({ path: `out/${dir}/${name}.png`, ...o }).catch((e) => log("shot " + name, e.message.slice(0, 120))); }
export const save = (name, value) => writeFileSync(`out/${name}.json`, JSON.stringify(value, null, 1));
export const VP = {
  desk: { viewport: { width: 1440, height: 900 } },
  small: { viewport: { width: 1024, height: 700 } },
  tab: { viewport: { width: 820, height: 1180 }, hasTouch: true },
  phone: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 },
  tiny: { viewport: { width: 320, height: 568 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 },
  land: { viewport: { width: 844, height: 390 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 },
};
export async function api(ctx, method, path, data) {
  let csrf = (await ctx.cookies(BASE)).find((c) => c.name === "pf_csrf")?.value;
  if (!csrf) { await ctx.request.get(`${BASE}/api/csrf`); csrf = (await ctx.cookies(BASE)).find((c) => c.name === "pf_csrf")?.value; }
  const r = await ctx.request.fetch(`${BASE}${path}`, { method, data, headers: { "X-CSRF-Token": csrf } });
  let body = null; try { body = await r.json(); } catch {}
  return { status: r.status(), body };
}
let n = 0;
export async function register(ctx, name = "Sample player") {
  const email = `web-${Date.now()}-${++n}@example.com`;
  const r = await api(ctx, "POST", "/api/auth/register", { email, password: "sample-pass-123", display_name: name });
  if (r.status !== 201) throw new Error(`register ${r.status}`);
  return { ...r.body, email };
}
export const PGN_W = `1. e4 e5 (1... c5 2. Nf3 d6 (2... Nc6 3. d4 cxd4 4. Nxd4 Nf6 5. Nc3 e5) 3. d4 cxd4 4. Nxd4 Nf6 5. Nc3 a6 6. Be2) (1... e6 2. d4 d5 3. Nc3 Nf6 4. Bg5) (1... c6 2. d4 d5 3. e5 Bf5 4. Nf3 e6 5. Be2) 2. Nf3 Nc6 (2... Nf6 3. Nxe5 d6 4. Nf3 Nxe4 5. Nc3) 3. Bb5 a6 (3... Nf6 4. O-O Nxe4 5. d4) 4. Ba4 Nf6 5. O-O Be7 6. Re1 b5 7. Bb3 d6 8. c3 O-O *`;
export const PGN_B = `1. e4 c5 2. Nf3 (2. c3 Nf6 3. e5 Nd5) 2... d6 3. d4 cxd4 4. Nxd4 Nf6 5. Nc3 a6 *`;
export async function seed(ctx) {
  const w = (await api(ctx, "POST", "/api/repertoires/import-pgn", { pgn: PGN_W, name: "Open games for White", color: "white" })).body;
  const b = (await api(ctx, "POST", "/api/repertoires/import-pgn", { pgn: PGN_B, name: "Najdorf Sicilian", color: "black" })).body;
  return { w, b };
}
export function watch(page) {
  const errs = [];
  page.on("pageerror", (e) => errs.push("pageerror " + e.message.slice(0, 200)));
  page.on("console", (m) => { if (m.type() === "error") errs.push("console " + m.text().slice(0, 200)); });
  page.on("response", (r) => { if (r.status() >= 400) errs.push(`http ${r.status()} ${r.url().slice(0, 140)}`); });
  return errs;
}
export async function open(page, hash = "#/") {
  await page.goto(`${BASE}/${hash}`, { waitUntil: "domcontentloaded" });
  await page.locator('html[data-app-ready="true"]').waitFor({ timeout: 30000 });
}
export async function go(page, hash) { await page.evaluate((h) => { location.hash = h; }, hash); await sleep(900); }
export async function move(page, board, from, to) {
  await page.locator(`#${board} [data-square="${from}"]`).click({ force: true });
  await page.locator(`#${board} [data-square="${to}"]`).click({ force: true });
  await sleep(350);
}
export const load = async (ctx, id) => (await api(ctx, "GET", `/api/build/load?repertoire_id=${id}`)).body;
export const sans = (b) => (b?.nodes || []).filter((x) => x.san).length;
export function has(b, ...line) {
  let cur = b.nodes.find((x) => !x.parent_id);
  for (const s of line) { cur = b.nodes.find((x) => x.parent_id === cur?.id && x.san === s); if (!cur) return null; }
  return cur;
}
export const status = (page) => page.evaluate(() => [...document.querySelectorAll("#notices *, #status, [role=status], [role=alert]")].filter((e) => e.children.length === 0 && e.textContent.trim() && e.getClientRects().length).map((e) => e.textContent.trim()).slice(0, 12));
