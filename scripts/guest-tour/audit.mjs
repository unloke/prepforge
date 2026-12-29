// Review tool only (delete before any PR): Stockfish on every position of the trial's lines.
import { readFile } from "node:fs/promises";
import { chromium } from "playwright";
const list = JSON.parse(await readFile("scripts/guest-tour/cards/fens.json", "utf8")), part = Number(process.env.SHARD || 0), browser = await chromium.launch(), page = await browser.newPage();
await page.goto("http://127.0.0.1:9876/#/build"); await page.waitForFunction(() => globalThis.repWeigh);
const out = [];
for (const [i, { fen }] of list.entries()) if (i % 3 === part) { const [best] = await page.evaluate((f) => globalThis.repWeigh(f, 14, 1), fen).catch(() => []) || []; out.push([i, best?.score ?? null, best?.uci]); }
console.log(`=====AUDIT ${JSON.stringify(out)}`);
await browser.close(); process.exit(0);
