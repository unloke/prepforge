// Concept tour (review tool only, delete before any PR): each concept version of
// the Library, Games and Scout first screens over time, then one press.
import { mkdir, writeFile } from "node:fs/promises";
import { chromium, webkit } from "playwright";

const BASE = (process.env.E2E_BASE_URL || "http://127.0.0.1:9876").replace(/\/$/, "");
const BROWSER = process.env.SMOKE_BROWSER || "chromium";
const OUT = `out/guest-tour/${BROWSER}`;
const VIDEO = BROWSER === "chromium";
await mkdir(`${OUT}/video`, { recursive: true });
const log = [];
const browser = await (BROWSER === "webkit" ? webkit : chromium).launch({ headless: true });
const VIEWPORTS = {
  desktop: { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 },
  phone: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: BROWSER !== "webkit" ? true : undefined, hasTouch: true },
};
const VERSIONS = [
  ["none-teams", "#/teams", [1500, 4000]],
  ["none-games", "#/games", [1500, 6000]],
  ["library-tree", "", [1200, 2600, 6000, 11000, 18000], ".bough >> nth=1"],
  ["library-books", "", [1200, 3500, 6500, 10000], ".book >> nth=2"],
  ["games-threads", "#/games", [1200, 3000, 6000, 10000], ".node.is-most"],
  ["games-sheets", "#/games", [1200, 2800, 5500], ".sheet-col >> nth=6"],
  ["scout-piles", "#/scout", [800, 2200, 4500], ".chip >> nth=1", ".pile >> nth=0"],
  ["scout-heat", "#/scout", [1500, 4000, 8000], ".heat-tag >> nth=2"],
];
const ONLY = (process.env.TOUR_ONLY || "").split(",").filter(Boolean);
for (const kind of ["desktop", "phone"]) for (const [demo, hash, times, press, press2] of VERSIONS) {
  if (ONLY.length && !ONLY.includes(demo)) continue;
  const ctx = await browser.newContext({ ...VIEWPORTS[kind], serviceWorkers: "block", ...(VIDEO ? { recordVideo: { dir: `${OUT}/video/${kind}-${demo}`, size: VIEWPORTS[kind].viewport } } : {}) });
  await ctx.addInitScript((d) => { try { sessionStorage.setItem("pf.demo", d); } catch { /* none */ } }, demo);
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error" && !/401/.test(m.text())) errors.push(`console: ${m.text().slice(0, 200)}`); });
  let n = 0, t = 0;
  const shot = async (label) => {
    await page.screenshot({ path: `${OUT}/${kind}-${demo}-${String(++n).padStart(2, "0")}-${label}.jpg`, type: "jpeg", quality: 60, scale: "css" }).catch((e) => log.push({ kind, demo, label, e: e.message }));
    log.push({ kind, demo, label, title: await page.evaluate(() => document.querySelector(".view.is-active .first-line .start-name, .view.is-active .start-title")?.textContent || "").catch(() => "") });
  };
  try {
    await page.goto(`${BASE}/${hash}`, { waitUntil: "domcontentloaded" });
    await page.waitForSelector("#boot-hold", { state: "detached", timeout: 15000 }).catch(() => {});
    for (const at of times) { await page.waitForTimeout(at - t); t = at; await shot(`${Math.round(at / 100) / 10}s`); }
    for (const [i, target] of [press, press2].filter(Boolean).entries()) {
      const el = page.locator(`.view.is-active ${target}`);
      log.push({ kind, demo, target, found: await el.count() });
      if (await el.count()) {
        await el.first().click({ force: true, timeout: 4000 }).catch((e) => log.push({ kind, demo, clickError: e.message }));
        await page.waitForTimeout(900); await shot(`press${i + 1}`);
        await page.waitForTimeout(2600); await shot(`press${i + 1}-later`);
      }
    }
  } catch (e) { log.push({ kind, demo, error: e.message }); }
  log.push({ kind, demo, errors });
  await ctx.close();
}
await writeFile(`${OUT}/log.json`, JSON.stringify(log, null, 1));
await browser.close();
