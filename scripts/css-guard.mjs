// CSS guard: no stylesheet over MAX_LINES lines, and no !important outside the
// allowlist. Each allowed rule beats something a cascade cannot: an inline style
// set by JS, or every other rule by design ([hidden], reduced motion).
// Run by `npm run lint:js` (CI) and on its own as `npm run lint:css`.
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const MAX_LINES = 1500;
const root = join(dirname(fileURLToPath(import.meta.url)), "..");

// "file|selector" (selector with whitespace collapsed).
const ALLOWED = new Set([
  "web-src/styles/base.css|[hidden]",
  "web-src/styles/reduced-motion.css|*, *::before, *::after, *::backdrop",
  "web-src/styles/reduced-motion.css|:root[data-motion=\"reduce\"] *, :root[data-motion=\"reduce\"] *::before, :root[data-motion=\"reduce\"] *::after, :root[data-motion=\"reduce\"] *::backdrop",
  "web-src/engine-unlock.css|.unlock-bar.is-busy i", // inline width from engine-unlock.js
  "web-src/views/settings.css|.dl-bar.is-busy i", // inline width from settings-downloads.js
  "web-src/views/build.css|.dock.is-folded", // inline flex-basis / min-height from the dock fit and drag
  "web-src/views/build.css|.dock", // stacked layout, same inline flex-basis
  "web-src/views/settings.css|#view-settings .conn-menu", // inline top/left from account.js
  "web-src/phone/study.css|.context-menu:not(.account-menu)", // inline top/left from menu openers
]);

function filesWithExt(dir, ext) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const path = join(dir, e.name);
    if (e.isDirectory()) return e.name === "node_modules" ? [] : filesWithExt(path, ext);
    return e.name.endsWith(ext) ? [path] : [];
  });
}

function stripComments(css) {
  return css.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, " "));
}

// The selector of every declaration block holding an !important declaration.
function importantRules(css) {
  const text = stripComments(css);
  const found = [];
  const stack = [];
  let start = 0;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === "{") {
      stack.push(text.slice(start, i).trim().replace(/\s+/g, " "));
      start = i + 1;
    } else if (ch === "}" || ch === ";") {
      const chunk = text.slice(start, i);
      if (/!\s*important/i.test(chunk) && stack.length) {
        found.push({ selector: stack.at(-1), line: text.slice(0, i).split("\n").length });
      }
      if (ch === "}") stack.pop();
      start = i + 1;
    }
  }
  return found;
}

const cssList = filesWithExt(join(root, "web-src"), ".css");
const definedVars = new Set();
for (const file of cssList) {
  const text = stripComments(readFileSync(file, "utf8"));
  for (const m of text.matchAll(/(?:^|[;{]\s*)(--[a-zA-Z0-9_-]+)\s*:/gm)) {
    definedVars.add(m[1]);
  }
}
for (const file of filesWithExt(join(root, "web-src"), ".js")) {
  if (file.endsWith(".test.js")) continue;
  const js = readFileSync(file, "utf8");
  for (const m of js.matchAll(/--[a-zA-Z0-9_-]+/g)) {
    definedVars.add(m[0]);
  }
}

// Dynamic custom properties set via template literals in theme.js (`--arrow-${k}`, `--grade-${k}-${side}`).
const DYNAMIC_VAR_RE = /^--(arrow|grade)-/;

const errors = [];
let kept = 0;
for (const file of cssList) {
  const rel = relative(root, file).split("\\").join("/");
  const css = readFileSync(file, "utf8");
  const lines = css.split("\n").length;
  if (lines > MAX_LINES) errors.push(`${rel}: ${lines} lines (max ${MAX_LINES}); split it by view or component`);
  for (const { selector, line } of importantRules(css)) {
    if (ALLOWED.has(`${rel}|${selector}`)) kept += 1;
    else errors.push(`${rel}:${line}: !important in "${selector}" is not allowlisted; raise the selector's specificity instead`);
  }
  const clean = stripComments(css);
  for (const m of clean.matchAll(/var\(\s*(--[a-zA-Z0-9_-]+)/g)) {
    if (!definedVars.has(m[1]) && !DYNAMIC_VAR_RE.test(m[1])) {
      const line = clean.slice(0, m.index).split("\n").length;
      errors.push(`${rel}:${line}: undefined CSS custom property "${m[1]}"`);
    }
  }
}

if (errors.length) {
  console.error(`css-guard: ${errors.length} problem(s)\n  ${errors.join("\n  ")}`);
  process.exit(1);
}
console.log(`css-guard: ok (${kept} allowlisted !important, max ${MAX_LINES} lines)`);
