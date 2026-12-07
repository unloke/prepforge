// Vendor fast-web-stockfish (Stockfish 19, GPL-3.0) as a separate program. Its worker,
// engine builds and nets are copied as static files into one content-hashed folder,
// beside the GPL text and a note naming the exact source. The app never imports them:
// it starts the worker by URL and speaks UCI text over postMessage.
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { resolve, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const packageRoot = join(repoRoot, "node_modules", "fast-web-stockfish");
const dstDir = join(repoRoot, "web-src", "public", "engine");
export const REPOSITORY = "https://github.com/unloke/fast-web-stockfish";

// Single-threaded builds: one engine per worker, which is how the app pools them,
// and no SharedArrayBuffer. Relaxed SIMD where the browser has it, SIMD128 otherwise.
export const VARIANTS = ["st-relaxed", "st-simd"];
export const NETS = { big: "nn-1a298aa575a0.nnue", lite: "nn-61e7af4bb97d.nnue" };
const PREFIX = { big: "sf19-", lite: "sf19-lite-" };
// Heap one engine holds with its net loaded and Hash 16 (Chrome, 2026-12-07: big 157 MiB,
// lite 49 MiB), in WASM pages. Detect reserves the big one to learn whether it fits.
export const HEAP_PAGES = { big: 2512, lite: 784 };

function fail(message) {
  throw new Error(`[sync-stockfish] ${message}`);
}

const sha256 = data => createHash("sha256").update(data).digest("hex");

// The commit npm installed, from the lockfile's resolved git URL.
function installedCommit() {
  const lock = JSON.parse(readFileSync(join(repoRoot, "package-lock.json"), "utf8"));
  const commit = lock.packages?.["node_modules/fast-web-stockfish"]?.resolved?.match(/#([0-9a-f]{40})$/)?.[1];
  if (!commit) fail("package-lock.json does not pin fast-web-stockfish to a commit");
  return commit;
}

export function engineFileNames() {
  const names = ["st-worker.js", ...Object.values(NETS)];
  for (const net of Object.keys(NETS)) {
    for (const variant of VARIANTS) names.push(`${PREFIX[net]}${variant}.mjs`, `${PREFIX[net]}${variant}.wasm`);
  }
  return names;
}

function sourceNote(commit) {
  return [
    "Stockfish 19, built by fast-web-stockfish. Licensed under the GNU GPL v3; see LICENSE.",
    "These files are a separate program. PrepForge runs them in a Web Worker and talks to",
    "them only through UCI text messages.",
    "",
    `Source for exactly these files: ${REPOSITORY}/tree/${commit}`,
    "Stockfish upstream: https://github.com/official-stockfish/Stockfish",
    "",
  ].join("\n");
}

// Every served file, its bytes, and the folder named by their joint hash.
export function stockfishBuild() {
  const dist = join(packageRoot, "dist");
  if (!existsSync(dist)) fail("fast-web-stockfish is not installed; run `npm ci` first");
  const commit = installedCommit();
  const files = {};
  for (const name of engineFileNames()) {
    const path = join(dist, name);
    if (!existsSync(path)) fail(`missing ${name} in fast-web-stockfish/dist`);
    files[name] = readFileSync(path);
  }
  files.LICENSE = readFileSync(join(packageRoot, "LICENSE"));
  files["SOURCE.txt"] = Buffer.from(sourceNote(commit));
  const hash = createHash("sha256");
  for (const name of Object.keys(files).sort()) hash.update(name).update(files[name]);
  return { commit, dir: hash.digest("hex").slice(0, 8), files };
}

// What the browser bundle needs per net: the folder, the net's file and size, and the
// engine identity "sf19-fast@<commit8>/<net>" that saved evals are matched against.
function identityOf({ commit, dir, files }) {
  return Object.fromEntries(Object.entries(NETS).map(([net, file]) => [net, {
    id: `sf19-fast@${commit.slice(0, 8)}/${file.replace(/\.nnue$/, "")}`,
    dir, net: file, prefix: PREFIX[net], bytes: files[file].byteLength, heapPages: HEAP_PAGES[net],
  }]));
}

export function stockfishIdentity() {
  return identityOf(stockfishBuild());
}

export function syncStockfish() {
  const build = stockfishBuild();
  mkdirSync(dstDir, { recursive: true });
  for (const name of readdirSync(dstDir)) {
    if (/^[0-9a-f]{8}$/.test(name) && name !== build.dir) rmSync(join(dstDir, name), { recursive: true });
  }
  const folder = join(dstDir, build.dir);
  mkdirSync(folder, { recursive: true });
  for (const name of readdirSync(folder)) if (!(name in build.files)) rmSync(join(folder, name));
  const files = {};
  for (const [name, data] of Object.entries(build.files)) {
    const destination = join(folder, name);
    writeFileSync(destination, data);
    chmodSync(destination, 0o644);
    files[name] = sha256(data);
  }
  const manifest = {
    package: "fast-web-stockfish",
    source: `${REPOSITORY}/tree/${build.commit}`,
    commit: build.commit,
    dir: build.dir,
    variants: VARIANTS,
    engines: identityOf(build),
    files,
  };
  writeFileSync(join(dstDir, "stockfish.manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  console.log(`[sync-stockfish] bundled fast-web-stockfish@${build.commit.slice(0, 8)} in engine/${build.dir}/`);
  return manifest;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    syncStockfish();
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
