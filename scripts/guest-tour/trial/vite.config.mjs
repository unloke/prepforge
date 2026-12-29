// Review tool only (delete before any PR): the signed-out Repertoire page alone, in one file.
import { defineConfig } from "vite";
import { fileURLToPath } from "node:url";
import { readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const here = fileURLToPath(new URL(".", import.meta.url)), OUT = join(here, "../../../out/trial");
const engine = readFileSync(join(here, "engine.js"), "utf8");
const oneFile = { name: "one-file", closeBundle() {
  let page = readFileSync(join(OUT, "index.html"), "utf8"); const dir = join(OUT, "assets");
  for (const file of readdirSync(dir)) {
    const text = readFileSync(join(dir, file), "utf8");
    if (file.endsWith(".css")) page = page.replace(/<link rel="stylesheet"[^>]*>/, () => `<style>${text}</style>`);
    if (file.endsWith(".js")) { page = page.replace(/<script type="module"[^>]*><\/script>/, ""); page = page.replace("</body>", () => `<script type="module">${text.replaceAll("</script", "<\\/script")}</script></body>`); }
  }
  writeFileSync(join(OUT, "index.html"), page); rmSync(dir, { recursive: true });
} };
export default defineConfig({
  root: here, base: "./",
  define: { ENGINE_TEXT: JSON.stringify(engine), "globalThis.__STOCKFISH__": "null", "globalThis.__ORT_DIR__": '""' },
  plugins: [{ name: "small-engine", enforce: "pre", resolveId(id, from) { if (id === "./sparring.js" && from?.includes("views/shared")) return join(here, "sparring.js"); } }, oneFile],
  build: { outDir: OUT, emptyOutDir: true, assetsInlineLimit: 1e8, cssCodeSplit: false, modulePreload: false, rollupOptions: { output: { codeSplitting: false } } },
});
