// Real-browser WebGPU parity + timing smoke test for OpponentModelWorker (TB_M2_FINAL / TB_M1_FINAL).
// Usage: node scripts/opponent-webgpu-smoke.mjs [ref_logits.json]
import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PORT = 5189;
const REF_PATH = process.argv[2] || null;

async function waitForServer(url, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(url);
      if (r.ok) return;
    } catch { /* retry */ }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Vite server did not start within ${timeoutMs}ms`);
}

async function main() {
  const refData = REF_PATH ? JSON.parse(await readFile(REF_PATH, "utf8")) : null;

  const vite = spawn(
    process.platform === "win32" ? "npx.cmd" : "npx",
    ["vite", "--port", String(PORT), "--strictPort"],
    { cwd: ROOT, stdio: ["ignore", "pipe", "pipe"], shell: process.platform === "win32" },
  );
  vite.stderr.on("data", (d) => {
    const s = String(d);
    if (s.toLowerCase().includes("error")) process.stderr.write(`[vite] ${s}`);
  });

  try {
    const baseUrl = `http://localhost:${PORT}`;
    await waitForServer(`${baseUrl}/static/maia3/opponent-model.manifest.json`);
    console.log(`[smoke] Vite ready at ${baseUrl}`);

    const { chromium } = await import("playwright");
    const browser = await chromium.launch({
      channel: "chromium",
      headless: true,
      args: [
        "--enable-unsafe-webgpu",
        "--force-high-performance-gpu",
        "--disable-background-timer-throttling",
      ],
    });
    const context = await browser.newContext();
    const page = await context.newPage();
    page.on("console", (msg) => {
      if (msg.type() === "error" || msg.text().startsWith("[bench]")) {
        console.log(`[page:${msg.type()}] ${msg.text()}`);
      }
    });
    page.on("pageerror", (err) => console.error(`[pageerror] ${err.message}`));

    // Load a lightweight blank page on the Vite origin so dynamic ESM imports & module Workers resolve natively
    await page.goto(`${baseUrl}/static/maia3/opponent-model.manifest.json`);

    const report = await page.evaluate(async ({ refData }) => {
      const { OpponentModelProvider } = await import("/static/engine/opponent-model-provider.js");
      const { historyBoardsForLine, legalColsAndUcis, posKey } = await import("/static/engine/opponent-model-encoding.js");

      const provider = new OpponentModelProvider();
      const tInit0 = performance.now();
      const initInfo = await provider.init();
      const initMs = Math.round(performance.now() - tInit0);
      console.log("[bench] init:", JSON.stringify({ initMs, ...initInfo }));

      // 1) Base forward parity against PyTorch reference
      const parity = [];
      if (refData) {
        const items = refData.map((row) => {
          const { chess, boards } = historyBoardsForLine(row.ucis);
          const { cols } = legalColsAndUcis(chess);
          return { boards, cols, key: posKey(chess), oppoElo: 1750 };
        });
        const preds = await provider.predictBatch(items, { useBaseOnly: true, selfElo: 1800, oppoElo: 1750 });
        for (let i = 0; i < refData.length; i++) {
          const expected = refData[i];
          const gotCols = items[i].cols;
          const gotLp = preds[i].lpBase;
          const byCol = new Map();
          for (let j = 0; j < gotCols.length; j++) byCol.set(gotCols[j], gotLp[j]);
          let maxLpErr = 0;
          let maxProbErr = 0;
          for (let j = 0; j < expected.cols.length; j++) {
            const c = expected.cols[j];
            const lpG = byCol.get(c);
            const lpE = expected.lpBase[j];
            maxLpErr = Math.max(maxLpErr, Math.abs(lpG - lpE));
            maxProbErr = Math.max(maxProbErr, Math.abs(Math.exp(lpG) - Math.exp(lpE)));
          }
          parity.push({
            ucis: expected.ucis,
            maxLpErr: Number(maxLpErr.toFixed(6)),
            maxProbErr: Number(maxProbErr.toFixed(6)),
          });
        }
      }

      // 2) Build realistic synthetic 3200-move opponent (plays 1.d4 as White & 1...c5 Sicilian as Black)
      const whiteLine = [
        "d2d4", "d7d5", "c2c4", "e7e6", "b1c3", "g8f6", "c1g5", "f8e7",
        "e2e3", "e8g8", "g1f3", "h7h6", "g5h4", "b7b6", "f1d3", "c8b7",
        "e1g1", "b8d7", "d1e2", "c7c5", "f1d1", "a8c8", "a1c1", "d5c4",
        "d3c4", "f6d5", "h4g3", "d5c3", "b2c3", "c5d4", "c3d4", "d7f6",
        "c4a6", "b7a6", "e2a6", "c8c1", "d1c1", "d8d7", "f3e5", "d7d5",
      ]; // 20 White moves per game
      const blackLine = [
        "e2e4", "c7c5", "g1f3", "d7d6", "d2d4", "c5d4", "f3d4", "g8f6",
        "b1c3", "a7a6", "f1e2", "e7e5", "d4b3", "f8e7", "e1g1", "e8g8",
        "c1e3", "c8e6", "d1d2", "b8d7", "a2a4", "a8c8", "a4a5", "d8c7",
        "f1d1", "f8d8", "f2f3", "d7c5", "b3c5", "d6c5", "d2e1", "d8d1",
        "e1d1", "c8d8", "d1e1", "c5c4", "e3b6", "e7c5", "b6c5", "c7c5",
      ]; // 20 Black moves per game
      const games = [];
      for (let i = 0; i < 80; i++) {
        games.push({ id: `w${i}`, color: "white", speed: "blitz", rating: 1800, oppRating: 1780, datestamp: 1000 + i * 2, ucis: whiteLine });
        games.push({ id: `b${i}`, color: "black", speed: "blitz", rating: 1800, oppRating: 1810, datestamp: 1001 + i * 2, ucis: blackLine });
      }
      // 160 games * 20 moves = 3200 moves exact!

      const built = provider.buildInstantHPos(games, { speedFilter: "blitz" });

      // Clear any leftover twin first
      const tM1 = performance.now();
      const m1Info = await provider.prepareTwin({
        username: "bench_m1_user",
        speed: "blitz",
        games,
        tier: "TB_M1_FINAL",
        preExtracted: built,
      });
      const m1TotalMs = Math.round(performance.now() - tM1);
      console.log("[bench] TB_M1_FINAL:", JSON.stringify({ m1TotalMs, ...m1Info }));

      const tM2 = performance.now();
      const m2Info = await provider.prepareTwin({
        username: "bench_m2_user",
        speed: "blitz",
        games,
        tier: "TB_M2_FINAL",
        preExtracted: built,
      });
      const m2TotalMs = Math.round(performance.now() - tM2);
      console.log("[bench] TB_M2_FINAL:", JSON.stringify({ m2TotalMs, ...m2Info }));

      // Check learned repertoire shift on startpos (White: d2d4) & after 1.e4 (Black: c7c5)
      const predStart = await provider.predictForLine([], { oppoElo: 1800 });
      const predE4 = await provider.predictForLine(["e2e4"], { oppoElo: 1800 });
      const probOf = (p, uci) => {
        const idx = p.ucis.indexOf(uci);
        return idx >= 0 ? { base: Number(p.baseProbs[idx].toFixed(4)), twin: Number(p.probs[idx].toFixed(4)) } : null;
      };

      // Check IndexedDB cache reload produces identical logits
      provider.dispose();
      const provider2 = new OpponentModelProvider();
      await provider2.init();
      const reloadInfo = await provider2.loadCachedTwin(m2Info.key);
      const predStartReloaded = await provider2.predictForLine([], { oppoElo: 1800 });
      let maxReloadDiff = 0;
      for (let i = 0; i < predStart.probs.length; i++) {
        maxReloadDiff = Math.max(maxReloadDiff, Math.abs(predStart.probs[i] - predStartReloaded.probs[i]));
      }
      const statusAfter = await provider2.status();
      provider2.dispose();

      return {
        initMs,
        adapter: initInfo.adapter,
        parity,
        datasetMoves: built.dataset.n,
        m1: { trainMs: m1Info.trainMs, totalMs: m1TotalMs, bytes: m1Info.bytes },
        m2: { trainMs: m2Info.trainMs, totalMs: m2TotalMs, bytes: m2Info.bytes },
        learned: {
          start_d2d4: probOf(predStart, "d2d4"),
          start_e2e4: probOf(predStart, "e2e4"),
          after_e4_c7c5: probOf(predE4, "c7c5"),
          after_e4_e7e5: probOf(predE4, "e7e5"),
        },
        reloadMs: reloadInfo.loadMs,
        maxReloadDiff,
        memoryAfter: statusAfter.memory,
      };
    }, { refData });

    console.log("\n=== WEBGPU OPPONENT MODEL SMOKE REPORT ===");
    console.log(JSON.stringify(report, null, 2));

    await browser.close();

    // Assert strict pass gates
    for (const p of report.parity || []) {
      if (p.maxProbErr > 0.005) throw new Error(`Parity failed on ${p.ucis}: maxProbErr=${p.maxProbErr}`);
    }
    if (report.maxReloadDiff > 1e-5) throw new Error(`Reload mismatch: ${report.maxReloadDiff}`);
    if ((report.learned.start_d2d4?.twin || 0) < 0.8) throw new Error("Twin failed to learn 1.d4");
    if ((report.learned.after_e4_c7c5?.twin || 0) < 0.7) throw new Error("Twin failed to learn 1...c5");
    console.log("[smoke] ALL WEBGPU PARITY, TRAINING & CACHE GATES PASSED!");
  } finally {
    if (process.platform === "win32" && vite.pid) {
      spawn("taskkill", ["/pid", String(vite.pid), "/T", "/F"], { stdio: "ignore" });
    } else {
      vite.kill();
    }
  }
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
