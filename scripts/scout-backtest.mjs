#!/usr/bin/env node
// Chronological held-out check of Scout's opponent-history model (HPOS).
//
//   node scripts/scout-backtest.mjs <games.pgn> <lichess-username> [--test 0.2] [--ply 24]
//
// The games are one player's, as Lichess exports them (any speed). The newest
// `--test` share is held out; HPOS is fitted on the older games once per recency
// half-life and scored on the held-out games' opening moves by that player:
// mean log-loss (lower is better) and how often the top prediction was the move
// played. Maia does not run in Node, so every fit uses a uniform base policy:
// this measures what the history adds, which is what the half-life tunes.
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { Chess } from "chess.js";
import { extractOpponentDataset } from "../web-src/engine/opponent-model-encoding.js";
import { HPosModel } from "../web-src/engine/opponent-hpos.js";

const HALF_LIVES = [30, 90, 180, Infinity];

export function parseGames(pgnText, username) {
  const name = username.toLowerCase();
  const games = [];
  for (const block of pgnText.split(/\n\s*\n(?=\[Event )/)) {
    const tag = (key) => block.match(new RegExp(`\\[${key} "([^"]*)"\\]`))?.[1] || "";
    const color = tag("White").toLowerCase() === name ? "white" : tag("Black").toLowerCase() === name ? "black" : null;
    if (!color) continue;
    const chess = new Chess();
    try {
      chess.loadPgn(block);
    } catch {
      continue;
    }
    const ucis = chess.history({ verbose: true }).map((m) => m.from + m.to + (m.promotion || ""));
    const when = Date.parse(`${tag("UTCDate").replaceAll(".", "-")}T${tag("UTCTime") || "00:00:00"}Z`);
    const elo = (side) => Number(tag(side === "white" ? "WhiteElo" : "BlackElo")) || null;
    if (ucis.length) {
      games.push({
        color, ucis, datestamp: Number.isFinite(when) ? when : 0,
        rating: elo(color), opponentRating: elo(color === "white" ? "black" : "white"),
      });
    }
  }
  return games.sort((a, b) => a.datestamp - b.datestamp);
}

function uniform(cols) {
  return new Float64Array(cols.length).fill(-Math.log(cols.length));
}

// Mean log-loss and top-1 rate of `predict(row)` (log-probs over row.cols) on the rows.
function score(rows, predict) {
  let loss = 0, hits = 0;
  for (const row of rows) {
    const lp = predict(row);
    const at = row.cols.indexOf(row.played);
    loss -= lp[at];
    let best = 0;
    for (let i = 1; i < lp.length; i++) if (lp[i] > lp[best]) best = i;
    if (best === at) hits++;
  }
  return { loss: loss / rows.length, top1: hits / rows.length };
}

export function backtest(games, { testShare = 0.2, openingPly = 24 } = {}) {
  const cut = Math.max(1, Math.floor(games.length * (1 - testShare)));
  const train = games.slice(0, cut), test = games.slice(cut);
  const held = extractOpponentDataset(test, { openingOnly: true, openingPly }).openingRows;
  const results = [];
  for (const color of ["white", "black"]) {
    const rows = held[color];
    if (!rows.length) continue;
    results.push({ color, label: "uniform", rows: rows.length, ...score(rows, (r) => uniform(r.cols)) });
    for (const halfLifeDays of HALF_LIVES) {
      const fitRows = extractOpponentDataset(train, { openingOnly: true, openingPly, halfLifeDays }).openingRows[color];
      const model = new HPosModel(8.0);
      model.fit(fitRows);
      const label = Number.isFinite(halfLifeDays) ? `half-life ${halfLifeDays}d` : "no recency";
      results.push({
        color, label, rows: rows.length,
        ...score(rows, (r) => model.predict(r, r.cols, uniform(r.cols)).lpHyb),
      });
    }
  }
  return { train: train.length, test: test.length, results };
}

function main(argv) {
  const [path, username] = argv.filter((a, i) => !a.startsWith("--") && !argv[i - 1]?.startsWith("--"));
  if (!path || !username) {
    console.error("usage: node scripts/scout-backtest.mjs <games.pgn> <lichess-username> [--test 0.2] [--ply 24]");
    process.exit(2);
  }
  const option = (key, fallback) => {
    const at = argv.indexOf(key);
    return at >= 0 ? Number(argv[at + 1]) : fallback;
  };
  const games = parseGames(readFileSync(path, "utf8"), username);
  const { train, test, results } = backtest(games, { testShare: option("--test", 0.2), openingPly: option("--ply", 24) });
  console.log(`${games.length} games of ${username}: fitted on the oldest ${train}, scored on the newest ${test}`);
  for (const r of results) {
    console.log(`${r.color.padEnd(5)} ${r.label.padEnd(16)} log-loss ${r.loss.toFixed(3)}  top-1 ${(100 * r.top1).toFixed(1)}%  (${r.rows} moves)`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main(process.argv.slice(2));
