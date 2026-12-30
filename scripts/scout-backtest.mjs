#!/usr/bin/env node
// Chronological held-out check of Scout's opponent-history model (HPOS) and game plan.
//
//   node scripts/scout-backtest.mjs <games.pgn> <lichess-username> [--test 0.2] [--ply 24] [--stockfish <binary>]
//
// The games are one player's, as Lichess exports them (any speed). The newest
// `--test` share is held out; HPOS is fitted on the older games once per recency
// half-life and scored on the held-out games' opening moves by that player:
// mean log-loss (lower is better) and how often the top prediction was the move
// played. Maia does not run in Node, so every fit uses a uniform base policy:
// this measures what the history adds, which is what the half-life tunes.
//
// With --stockfish (any UCI build), the plan Scout would have shown after the older
// games is built too, with the page's own code, and read against the newest games:
// how many of them came to one of its rows (the first, the first three, all), and
// whether its percentages hold: of the times the other side played your moves of a
// row, how often they played theirs. The lines they had played most are the plan to
// beat.
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { Chess } from "chess.js";
import { applyUciMove, extractOpponentDataset, posKey } from "../web-src/engine/opponent-model-encoding.js";
import { HPosModel } from "../web-src/engine/opponent-hpos.js";
import { stockfishIdentity } from "./sync-stockfish.mjs";

const HALF_LIVES = [30, 90, 180, Infinity];
const PLAN_ROWS = 8, PLAN_PLIES = 10, REPEATED = 3;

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

function split(games, testShare) {
  const cut = Math.max(1, Math.floor(games.length * (1 - testShare)));
  return { train: games.slice(0, cut), test: games.slice(cut) };
}

export function backtest(games, { testShare = 0.2, openingPly = 24 } = {}) {
  const { train, test } = split(games, testShare);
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

// The page's plan for one colour, on a uniform base policy. `sfClient` is what
// createPrepTreeSfClient gives the page: evalSingle and evalMultiPv, side to move.
export async function planFrom(games, color, sfClient) {
  globalThis.__STOCKFISH__ ??= stockfishIdentity(); // Vite's define
  const [{ buildPersonalizedPlanForColor }, { OpponentModelProvider }] = await Promise.all([
    import("../web-src/scout-personalize.js"), import("../web-src/engine/opponent-model-provider.js")]);
  const provider = Object.assign(new OpponentModelProvider(), {
    init: async () => ({ backend: "none" }),
    predictBatch: async (items) => items.map(({ cols }) => ({ lpBase: uniform(cols), lpFinal: uniform(cols) })),
  });
  const built = await provider.buildHPos(games);
  const plan = await buildPersonalizedPlanForColor({
    oppColor: color, provider, sfClient, medianElo: built.medianElo,
    hposModel: color === "white" ? built.hposWhite : built.hposBlack,
    observedRows: built.dataset.openingRows[color],
  });
  return plan.lines.map(({ ucis, personalModel }) => ({ ucis, chance: personalModel.reachPct / 100 }));
}

// The lines a player has repeated, as deep as three games go together, most played first.
export function mostPlayed(games, color) {
  const counts = new Map(), theirs = color === "white" ? 1 : 0;
  for (const { color: c, ucis } of games) {
    if (c !== color) continue;
    for (let n = 1; n <= Math.min(PLAN_PLIES, ucis.length); n++) {
      if (n % 2 === theirs) counts.set(ucis.slice(0, n).join(" "), (counts.get(ucis.slice(0, n).join(" ")) || 0) + 1);
    }
  }
  const lines = [...counts].filter(([, n]) => n >= REPEATED);
  return lines.filter(([key]) => !lines.some(([other]) => other.startsWith(`${key} `)))
    .sort((a, b) => b[1] - a[1]).slice(0, PLAN_ROWS).map(([key]) => ({ ucis: key.split(" "), chance: null }));
}

function positionsOf(ucis) {
  const chess = new Chess(), keys = [];
  for (const uci of ucis) {
    if (!applyUciMove(chess, uci)) break;
    keys.push(posKey(chess));
  }
  return keys;
}

// How later games fared against a plan's rows.
export function scorePlan(rows, games, color) {
  const theirs = color === "white" ? 0 : 1;
  const later = games.filter((g) => g.color === color)
    .map(({ ucis }) => ({ ucis, met: new Set(positionsOf(ucis.slice(0, PLAN_PLIES + 4))) }));
  // A row is met at the position their last move in it makes, in any move order.
  const ends = rows.map(({ ucis }) => positionsOf(ucis)[ucis.length - 1 - (((ucis.length - 1) % 2) === theirs ? 0 : 1)]);
  const reached = (n) => later.filter(({ met }) => ends.slice(0, n).some((end) => met.has(end))).length / (later.length || 1);
  let asked = 0, played = 0, said = 0;
  for (const { ucis, chance } of rows) {
    if (chance == null) continue;
    for (const game of later) {
      const off = ucis.findIndex((uci, ply) => game.ucis[ply] !== uci);
      if (off >= 0 && off % 2 !== theirs) continue; // the other side did not play your moves
      asked += 1;
      said += chance;
      played += off < 0 ? 1 : 0;
    }
  }
  return {
    games: later.length, rows: rows.length, plies: rows.reduce((n, { ucis }) => n + ucis.length, 0) / (rows.length || 1),
    first: reached(1), three: reached(3), all: reached(rows.length),
    asked, said: asked ? said / asked : null, played: asked ? played / asked : null,
  };
}

export async function backtestPlan(games, sfClient, { testShare = 0.2 } = {}) {
  const { train, test } = split(games, testShare), results = [];
  for (const color of ["white", "black"]) {
    if (![train, test].every((part) => part.some((g) => g.color === color))) continue;
    results.push({ color, label: "plan", ...scorePlan(await planFrom(train, color, sfClient), test, color) });
    results.push({ color, label: "most played", ...scorePlan(mostPlayed(train, color), test, color) });
  }
  return results;
}

// A UCI engine as the plan's engine client.
function uciClient(binary, depth = 10) {
  const engine = spawn(binary, [], { stdio: ["pipe", "pipe", "inherit"] });
  const cache = new Map();
  let text = "", onLine = null, queue = Promise.resolve();
  engine.stdout.on("data", (data) => {
    const lines = (text + data).split("\n");
    text = lines.pop();
    for (const line of lines) onLine?.(line.trim());
  });
  const search = (fen, multipv) => new Promise((resolve) => {
    const pvs = [];
    onLine = (line) => {
      const m = line.match(/ multipv (\d+) score (cp|mate) (-?\d+) (?!lower|upper).* pv (\S+)/);
      if (m) pvs[m[1] - 1] = { uci: m[4], cp: m[2] === "cp" ? Number(m[3]) : null, mate: m[2] === "mate" ? Number(m[3]) : null };
      if (line.startsWith("bestmove")) resolve(pvs.filter(Boolean));
    };
    engine.stdin.write(`setoption name MultiPV value ${multipv}\nposition fen ${fen}\ngo depth ${depth}\n`);
  });
  const evalMultiPv = (fen, multipv = 5) => {
    const key = `${multipv} ${fen}`;
    if (!cache.has(key)) cache.set(key, queue = queue.then(() => search(fen, multipv)));
    return cache.get(key);
  };
  return {
    concurrency: 1, evalMultiPv,
    async evalSingle(fen) {
      const chess = new Chess(fen);
      if (chess.isGameOver()) return { wp: chess.isCheckmate() ? 0 : 0.5 };
      return (await evalMultiPv(fen, 1))[0] || null;
    },
    close: () => engine.kill(),
  };
}

async function main(argv) {
  const [path, username] = argv.filter((a, i) => !a.startsWith("--") && !argv[i - 1]?.startsWith("--"));
  if (!path || !username) {
    console.error("usage: node scripts/scout-backtest.mjs <games.pgn> <lichess-username> [--test 0.2] [--ply 24] [--stockfish <binary>]");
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
  const at = argv.indexOf("--stockfish");
  if (at < 0) return;
  const sfClient = uciClient(argv[at + 1] || "stockfish");
  const pct = (x) => `${Math.round(100 * x)}%`;
  console.log("\nNewest games that came to a row of the plan built from the older ones");
  for (const r of await backtestPlan(games, sfClient, { testShare: option("--test", 0.2) })) {
    console.log(`${r.color.padEnd(5)} ${r.label.padEnd(12)} first row ${pct(r.first)}, first three ${pct(r.three)}, all ${r.rows} ${pct(r.all)}  (${r.games} games, ${r.plies.toFixed(1)} plies a row)`
      + (r.asked ? `; chance said ${pct(r.said)}, they played it ${pct(r.played)} of ${r.asked}` : r.label === "plan" ? "; nobody played your side of a row" : ""));
  }
  sfClient.close();
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main(process.argv.slice(2));
