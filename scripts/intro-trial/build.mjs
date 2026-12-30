// Builds the intro's trial page: the app's own nav, opening page and styles, in one file.
//   node scripts/intro-trial/build.mjs <out.html>
import { build } from "vite";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
const here = fileURLToPath(new URL(".", import.meta.url)), src = readFileSync(`${here}../../web-src/index.html`, "utf8");
const part = (from, to) => src.slice(src.indexOf(from), src.indexOf(to, src.indexOf(from)) + to.length);
const result = await build({ configFile: false, define: { "import.meta.url": "document.baseURI" }, root: here, logLevel: "warn", build: { write: false, assetsInlineLimit: 1e8, cssCodeSplit: false, modulePreload: false, lib: { entry: `${here}main.js`, formats: ["iife"], name: "trial" } } });
const out = [result].flat()[0].output, js = out.find((it) => it.type === "chunk").code, css = out.find((it) => it.fileName.endsWith(".css")).source;
const page = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"><title>PrepForge Chess</title>
<style>${css}</style></head><body>
${part('<nav class="rail"', "</nav>")}
<main class="workspace" id="workspace-main" tabindex="-1"><section class="view is-active" id="view-dashboard" data-start><div class="study start-stage"><div class="board-area"><div class="board-stack"><div class="chessboard" id="start-board" role="group" aria-label="Chessboard"></div><svg class="annotations" id="start-annotations"></svg></div></div><section class="opening-start"></section></div></section></main>
${part('<nav class="tabbar"', "</nav>")}
<script>${js.replace(/<\/script/g, "<\\/script")}</script></body></html>`;
writeFileSync(process.argv[2], page);
console.log(process.argv[2], Math.round(page.length / 1024), "KB");
