// Deterministic Scout report scenarios for browser E2E (fixture-backed, no live Lichess).
import { recurringMistakes } from "./scout-mistakes.js";
import * as scoutModule from "./scout.js";
import { buildScoutSectionReport } from "./scout-report.js";

export const SCOUT_E2E_SCENARIOS = ["recurringMistake", "noScan"];

/** Seven lost Sicilians and three won 1…e5 games. */
export function scoutE2eSeedGames() {
  const games = [];
  for (let i = 0; i < 7; i += 1) {
    games.push({
      color: "black",
      score: 0,
      sans: ["e4", "c5"],
      ucis: ["e2e4", "c7c5"],
      rating: 1800,
      datestamp: 1000 + i * 1000,
      speed: "blitz",
      gameId: `e2e-c5-${i}`,
    });
  }
  for (let i = 0; i < 3; i += 1) {
    games.push({
      color: "black",
      score: 1,
      sans: ["e4", "e5"],
      ucis: ["e2e4", "e7e5"],
      rating: 1800,
      datestamp: 8000 + i * 1000,
      speed: "blitz",
      gameId: `e2e-e5-${i}`,
    });
  }
  return games;
}

/** The plan row the opponent model would give for the fixture's 1…e5. */
const PLAN_LINE = {
  ucis: ["e2e4", "e7e5"], sans: ["e4", "e5"], prepCategory: "main", engineAnswer: { uci: "g1f3", san: "Nf3" },
  personalModel: { endCp: 35, reachPct: 30, replyProb: 30, played: true },
};

/** One scanned game whose 1…c5 the engine calls a mistake worth 0.9 to you. */
const scanRecord = (gameId) => ({ gameId, moves: [{
  fenBefore: "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1", pathKey: "e2e4", pathUcis: ["e2e4"], pathSans: ["e4"],
  playedUci: "c7c5", playedSan: "c5", cpLoss: 60, isInaccuracy: true, ourReplyUci: "g1f3", yourCp: 90,
}] });

/** Full Scout section HTML through buildScoutSectionReport. */
export function buildE2ePrepSection(scenarioId) {
  const games = scoutE2eSeedGames();
  const scanned = scenarioId === "recurringMistake";
  return buildScoutSectionReport(scoutModule, { games, profile: scoutModule.opponentProfile(games), username: "e2e-fixture" }, "black", [], {
    explorerReads: { available: false, reason: "auth" },
    planState: "ready",
    personalizedPlan: { oppColor: "black", lines: [PLAN_LINE] },
    enginePatterns: scanned ? recurringMistakes(["a", "b", "c"].map(scanRecord)) : null,
    engineAgg: scanned ? { sufficient: true, analyzedGames: 10, eligibleGames: 10, coveragePct: 100, families: [] } : null,
  });
}
