import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { engineFileNames, stockfishBuild, stockfishIdentity, syncStockfish, NETS, REPOSITORY } from "./sync-stockfish.mjs";

const root = resolve(import.meta.dirname, "..");
const engineDir = join(root, "web-src/public/engine");

describe("fast-web-stockfish synchronization", () => {
  it("ships every engine file with its GPL text and exact source in one hashed folder", () => {
    const manifest = syncStockfish();
    const folder = join(engineDir, manifest.dir);
    expect(manifest.dir).toMatch(/^[a-f0-9]{8}$/);
    expect(manifest.commit).toMatch(/^[0-9a-f]{40}$/);
    expect(manifest.source).toBe(`${REPOSITORY}/tree/${manifest.commit}`);
    expect(readdirSync(folder).sort()).toEqual([...engineFileNames(), "LICENSE", "SOURCE.txt"].sort());
    expect(readFileSync(join(folder, "LICENSE"), "utf8")).toContain("GNU GENERAL PUBLIC LICENSE");
    expect(readFileSync(join(folder, "SOURCE.txt"), "utf8")).toContain(manifest.source);
    for (const [net, file] of Object.entries(NETS)) {
      const engine = manifest.engines[net];
      expect(engine).toMatchObject({ dir: manifest.dir, net: file, bytes: statSync(join(folder, file)).size });
      expect(engine.id).toBe(`sf19-fast@${manifest.commit.slice(0, 8)}/${file.replace(".nnue", "")}`);
      expect(stockfishIdentity()[net]).toEqual(engine);
    }
    // A net's file name is the start of its sha256, so the bytes are the ones Stockfish names.
    for (const file of Object.values(NETS)) expect(manifest.files[file].slice(0, 12)).toBe(file.slice(3, 15));
    expect(JSON.parse(readFileSync(join(engineDir, "stockfish.manifest.json"), "utf8"))).toEqual(manifest);
  });

  it("names the folder by every file it holds", () => {
    const build = stockfishBuild();
    expect(Object.keys(build.files)).toContain("SOURCE.txt");
    expect(build.dir).toBe(stockfishIdentity().big.dir);
  });

  // The engine is GPL-3.0 and stays a separate program: the app starts its worker by
  // URL and exchanges UCI text, and no app module imports its code.
  it("keeps the engine's code out of the app's modules", () => {
    const offenders = [];
    const walk = dir => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) {
          if (name !== "public" && name !== "node_modules") walk(path);
        } else if (/\.(m?js|ts)$/.test(name) && /(from\s+|import\(\s*)["'][^"']*(fast-web-stockfish|fast-stockfish|sf19-|st-worker)/.test(readFileSync(path, "utf8"))) {
          offenders.push(path);
        }
      }
    };
    walk(join(root, "web-src"));
    expect(offenders).toEqual([]);
  });
});
