// Run with node scripts/measure-opening-analysis.mjs [game.pgn ...].
// One warm worker keeps adjacent completion intervals attributable to each position.
import { readFile } from "node:fs/promises";
import { Chess } from "chess.js";
import { chromium } from "playwright";
import { createServer } from "vite";

const files = process.argv.slice(2);
const games = files.length
  ? await Promise.all(files.map((file) => readFile(file, "utf8")))
  : [
      "1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 5. O-O Be7 6. Re1 b5 7. Bb3 d6 8. c3 O-O 9. h3 Nb8 10. d4 Nbd7 11. Nbd2 Bb7 12. Bc2 Re8 13. Nf1 Bf8 14. Ng3 g6 15. a4 c5 16. d5 c4 17. Be3 Nc5 18. Qd2",
      "1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 5. O-O Be7 6. Re1 b5 7. Bb3 O-O 8. c3 d5 9. exd5 Nxd5 10. Nxe5 Nxe5 11. Rxe5 c6 12. d4 Bd6 13. Re1 Qh4 14. g3 Qh3 15. Be3 Bg4 16. Qd3 Rae8 17. Nd2 Re6",
    ];
const positions = games.map((pgn) => {
  const chess = new Chess();
  chess.loadPgn(pgn);
  return [...chess.history({ verbose: true }).map((m) => m.before), chess.fen()];
});
const server = await createServer({ server: { host: "127.0.0.1", port: 5197, open: false } });
let browser;
try {
  await server.listen();
  browser = await chromium.launch();
  const page = await browser.newPage();
  await page.route("**/static/", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: "<!doctype html>",
      headers: { "Cross-Origin-Opener-Policy": "same-origin", "Cross-Origin-Embedder-Policy": "require-corp" },
    }),
  );
  await page.addInitScript((builds) => {
    globalThis.__STOCKFISH__ = builds;
  }, JSON.parse(server.config.define["globalThis.__STOCKFISH__"]));
  await page.goto(server.resolvedUrls.local[0]);
  const results = await page.evaluate(async (positions) => {
    const { analyzeGamePositions } = await import("/static/engine/game-analyzer.js");
    const { createEngineAnalysisRun } = await import("/static/engine/engine-profile.js");
    const { positionKey, createPositionAnalysisStore } = await import("/static/engine/position-analysis-store.js");
    const engineRun = createEngineAnalysisRun();
    const options = { engineRun, concurrency: 1, depth: 14 };
    const seen = new Set(),
      rows = [];
    try {
      await analyzeGamePositions({ ...options, positions: [positions[0][0]] });
      const store = createPositionAnalysisStore();
      for (const mode of ["engine", "shared store"]) {
        for (const game of positions) {
          const opening = new Set(game.slice(0, 12).map(positionKey));
          let total = 0,
            early = 0,
            repeated = 0,
            last = performance.now();
          const analyze = mode === "engine" ? analyzeGamePositions : store.analyzeGame;
          await analyze({
            ...options,
            positions: game,
            onResult(fen) {
              const now = performance.now(),
                ms = now - last;
              last = now;
              total += ms;
              const key = positionKey(fen);
              if (opening.has(key)) {
                early += ms;
                if (seen.has(key)) repeated += ms;
              }
            },
          });
          game.forEach((fen) => seen.add(positionKey(fen)));
          rows.push({
            mode,
            positions: game.length,
            totalMs: Math.round(total),
            openingMs: Math.round(early),
            repeatedOpeningMs: Math.round(repeated),
            openingPercent: Math.round((100 * early) / total),
          });
        }
        seen.clear();
      }
    } finally {
      engineRun.done();
    }
    return rows;
  }, positions);
  console.table(results);
} finally {
  await browser?.close();
  await server.close();
}
