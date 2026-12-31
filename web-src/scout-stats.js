// Scout v2 — pure PGN-derived statistics (no engine, no explorer).
// Games are newest-first from Lichess export; chronological helpers reverse for trends.

import { analyzedGames, scoutLineText } from "./scout.js";
import { decisionGroups, decisionSpread, prefixCounts } from "./scout-decisions.js";

const MS_PER_DAY = 86_400_000;

export const ACTIVITY_RECENT_BUCKETS = 3;
export const PET_LINE_DEPTH = 4;
// Freshness compares their newest games with everything older. The windows
// scale with the sample (a fixed 20-vs-20 split flagged two-game coincidences
// as "new" in a 600-game history): recent = ~20% of the games, clamped.
export const FRESHNESS_RECENT_WINDOW = 20;
export const FRESHNESS_RECENT_MAX = 80;
export const FRESHNESS_RECENT_SHARE = 0.2;
export const FRESHNESS_PREVIOUS_WINDOW = 20;
export const FRESHNESS_PREVIOUS_MAX = 320;
export const FRESHNESS_MIN_RECENT = 3;
export const FRESHNESS_MIN_RECENT_SHARE = 0.1;
export const FRESHNESS_LINE_MIN_RECENT_SHARE = 0.08;
// "New" means (almost) absent before: at most this share of the older games.
export const FRESHNESS_MAX_PREVIOUS_SHARE = 0.02;
// Opening branches: a prefix of up to BRANCH_MAX_PLIES plies seen in enough
// games to say something. Deep full-game lines are nearly always unique (n=1),
// so "does a line repeat" is asked about opening prefixes, never whole games.
export const BRANCH_MAX_PLIES = 8;
export const MAIN_PATH_MIN_SHARE = 0.1;
export const MAIN_PATH_MIN_GAMES = 5;

export function confidence(n) {
  if (!n || n <= 0) return { level: "none", label: "no data", n: 0 };
  if (n < 5) return { level: "low", label: "low confidence", n };
  if (n < 15) return { level: "medium", label: "moderate confidence", n };
  return { level: "high", label: "high confidence", n };
}

function filterGames(games, { color = null, speedFilter = "all" } = {}) {
  let out = games || [];
  if (color) out = out.filter((g) => g.color === color);
  if (speedFilter !== "all") out = out.filter((g) => g.speed === speedFilter);
  return out;
}

function chronological(games) {
  return [...games].sort((a, b) => {
    const da = a.datestamp || 0;
    const db = b.datestamp || 0;
    if (da !== db) return da - db;
    return String(a.gameId || "").localeCompare(String(b.gameId || ""));
  });
}

function trendDirection(points) {
  if (!points || points.length < 2) return "flat";
  const mid = Math.floor(points.length / 2);
  const older = points.slice(0, mid);
  const recent = points.slice(mid);
  if (!older.length || !recent.length) return "flat";
  const olderAvg = older.reduce((a, b) => a + b, 0) / older.length;
  const recentAvg = recent.reduce((a, b) => a + b, 0) / recent.length;
  const delta = recentAvg - olderAvg;
  if (delta <= -5) return "down";
  if (delta >= 5) return "up";
  return "flat";
}

function linePathKey(game, depth = PET_LINE_DEPTH) {
  const plies = Math.min(depth, game.ucis?.length || 0);
  if (!plies) return "";
  return game.ucis.slice(0, plies).join(">");
}

export function activitySeries(
  games,
  { color = null, speedFilter = "all", bucketDays = 7, recentBuckets = ACTIVITY_RECENT_BUCKETS } = {},
) {
  const filtered = filterGames(games, { color, speedFilter }).filter((g) => g.datestamp > 0);
  const bucketMs = Math.max(1, bucketDays) * MS_PER_DAY;
  const counts = new Map();
  for (const game of filtered) {
    const key = Math.floor(game.datestamp / bucketMs);
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  const buckets = [...counts.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([key, count]) => ({
      datestamp: key * bucketMs,
      count,
    }));

  const windowSize = Math.max(1, recentBuckets);
  let recentWindow = [];
  if (filtered.length) {
    const newest = Math.max(...filtered.map((g) => g.datestamp));
    const endKey = Math.floor(newest / bucketMs);
    for (let i = windowSize - 1; i >= 0; i -= 1) {
      const key = endKey - i;
      recentWindow.push({
        datestamp: key * bucketMs,
        count: counts.get(key) || 0,
      });
    }
  }
  const recentGames = recentWindow.reduce((n, b) => n + b.count, 0);
  const sparkBuckets = recentWindow.length ? recentWindow : buckets;
  const max = sparkBuckets.length ? Math.max(...sparkBuckets.map((b) => b.count), 1) : 0;

  return {
    buckets,
    recentWindow,
    recentGames,
    recentBuckets: windowSize,
    bucketDays: Math.max(1, bucketDays),
    games: filtered.length,
    max,
    confidence: confidence(filtered.length),
  };
}

// ---- The scouted player's own decisions ------------------------------------
// With Black, every game "starts" with the other player's first move, which says
// nothing about the person being scouted. Their first real choice is the reply.
export function decisionOf(game, color = game?.color) {
  const plies = color === "black" ? 2 : 1;
  if (!game || (game.ucis?.length || 0) < plies) return null;
  const ucis = game.ucis.slice(0, plies);
  const sans = (game.sans || []).slice(0, plies);
  return { key: ucis.join(">"), ucis, sans, label: scoutLineText(sans) };
}

// The opening most of their games follow, for as long as it holds a real share of them.
export function mainPath(games) {
  const total = games.length;
  const floor = Math.max(MAIN_PATH_MIN_GAMES, Math.ceil(total * MAIN_PATH_MIN_SHARE));
  let path = null, list = games;
  for (let ply = 0; ply < BRANCH_MAX_PLIES; ply += 1) {
    const next = new Map();
    for (const game of list) {
      const uci = game.ucis?.[ply];
      if (uci) next.set(uci, [...(next.get(uci) || []), game]);
    }
    const best = [...next.values()].sort((a, b) => b.length - a.length)[0];
    if (!best || best.length < floor) break;
    list = best;
    path = { plies: ply + 1, label: scoutLineText(best[0].sans.slice(0, ply + 1)), games: best.length, share: best.length / total };
  }
  return path;
}

// Adaptive windows: newest ~20% of the games (20..80) against up to four times
// as many older ones.
export function freshnessWindows(total) {
  const recentWindow = Math.min(
    FRESHNESS_RECENT_MAX,
    Math.max(FRESHNESS_RECENT_WINDOW, Math.round(total * FRESHNESS_RECENT_SHARE)),
  );
  const previousWindow = Math.min(
    FRESHNESS_PREVIOUS_MAX,
    Math.max(FRESHNESS_PREVIOUS_WINDOW, recentWindow * 4),
  );
  return { recentWindow, previousWindow };
}

// Openings that show up in their recent games but (almost) never before: their
// first decision (see decisionOf) and 4-ply lines. "New" needs a real older
// sample to be new against — with no older games nothing is flagged.
export function repertoireFreshness(
  games,
  color,
  {
    speedFilter = "all",
    recentWindow = null,
    previousWindow = null,
    minRecent = null,
    maxPreviousShare = FRESHNESS_MAX_PREVIOUS_SHARE,
  } = {},
) {
  const filtered = filterGames(games, { color, speedFilter }).filter(
    (g) => (g.ucis?.length || 0) >= (color === "black" ? 2 : 1),
  );
  const windows = freshnessWindows(filtered.length);
  recentWindow = recentWindow ?? windows.recentWindow;
  previousWindow = previousWindow ?? windows.previousWindow;
  const recent = filtered.slice(0, recentWindow);
  const previous = filtered.slice(recentWindow, recentWindow + previousWindow);
  const familyFloor =
    minRecent ?? Math.max(FRESHNESS_MIN_RECENT, Math.ceil(recent.length * FRESHNESS_MIN_RECENT_SHARE));
  const lineFloor =
    minRecent ?? Math.max(FRESHNESS_MIN_RECENT, Math.ceil(recent.length * FRESHNESS_LINE_MIN_RECENT_SHARE));
  // With Black, "new" is measured against the older games that reached the same
  // position before their move: a reply to a first move they never faced is untested,
  // not new, and facing 1.e4 more often is their opponents' change, not theirs.
  const previousPrefix = color === "black" ? prefixCounts(previous, PET_LINE_DEPTH) : null;
  const isNew = (key, previousGames, floor) => {
    if (color !== "black") return previousGames <= Math.floor(previous.length * maxPreviousShare);
    const faced = previousPrefix.get(key.slice(0, key.lastIndexOf(">"))) || 0;
    return faced >= floor && previousGames <= Math.floor(faced * maxPreviousShare);
  };

  if (!recent.length || !previous.length) {
    return {
      recentWindow,
      previousWindow,
      freshFamilies: [],
      freshLines: [],
      games: filtered.length,
      confidence: confidence(0),
    };
  }

  const countFamilies = (slice) => {
    const counts = new Map();
    for (const game of slice) {
      const decision = decisionOf(game, color);
      if (!decision) continue;
      if (!counts.has(decision.key)) counts.set(decision.key, { ...decision, games: 0 });
      counts.get(decision.key).games += 1;
    }
    return counts;
  };

  const recentCounts = countFamilies(recent);
  const previousCounts = countFamilies(previous);
  const freshFamilies = [];

  for (const [key, entry] of recentCounts) {
    const previousGames = previousCounts.get(key)?.games || 0;
    if (entry.games >= familyFloor && isNew(key, previousGames, familyFloor)) {
      freshFamilies.push({
        uci: entry.ucis[entry.ucis.length - 1],
        san: entry.sans[entry.sans.length - 1],
        ucis: entry.ucis,
        sans: entry.sans,
        label: entry.label,
        recentGames: entry.games,
        previousGames,
        recentShare: entry.games / recent.length,
      });
    }
  }

  freshFamilies.sort((a, b) => b.recentGames - a.recentGames || b.recentShare - a.recentShare);

  const recentLineCounts = new Map();
  const previousLineCounts = new Map();
  for (const game of recent) {
    const key = linePathKey(game, PET_LINE_DEPTH);
    if (!key) continue;
    if (!recentLineCounts.has(key)) {
      recentLineCounts.set(key, {
        pathKey: key,
        sans: game.sans.slice(0, PET_LINE_DEPTH),
        ucis: game.ucis.slice(0, PET_LINE_DEPTH),
        games: 0,
        newestDatestamp: 0,
      });
    }
    const row = recentLineCounts.get(key);
    row.games += 1;
    if (game.datestamp > row.newestDatestamp) row.newestDatestamp = game.datestamp;
  }
  for (const game of previous) {
    const key = linePathKey(game, PET_LINE_DEPTH);
    if (!key) continue;
    previousLineCounts.set(key, (previousLineCounts.get(key) || 0) + 1);
  }

  const freshLines = [];
  for (const [key, entry] of recentLineCounts) {
    const previousGames = previousLineCounts.get(key) || 0;
    // A fresh line inside an already-fresh family repeats the family's story.
    const insideFreshFamily = freshFamilies.some((f) => key.startsWith(`${f.ucis.join(">")}>`));
    if (entry.games >= lineFloor && isNew(key, previousGames, lineFloor) && !insideFreshFamily) {
      freshLines.push({
        ...entry,
        previousGames,
        recentShare: entry.games / recent.length,
      });
    }
  }
  freshLines.sort((a, b) => b.games - a.games || b.newestDatestamp - a.newestDatestamp);

  return {
    recentWindow,
    previousWindow,
    freshFamilies,
    freshLines: freshLines.slice(0, 6),
    games: filtered.length,
    confidence: confidence(recent.length),
  };
}

export function lineLastSeen(games, pathUcis, { color = null, speedFilter = "all" } = {}) {
  const filtered = analyzedGames(games, color, { speedFilter });
  let newest = 0;
  let count = 0;
  for (const game of filtered) {
    if (!game.ucis?.length || game.ucis.length < pathUcis.length) continue;
    if (!pathUcis.every((uci, i) => game.ucis[i] === uci)) continue;
    count += 1;
    if (game.datestamp > newest) newest = game.datestamp;
  }
  if (!count) return { games: 0, lastDatestamp: null, daysAgo: null };
  const daysAgo =
    newest > 0 ? Math.max(0, Math.round((Date.now() - newest) / MS_PER_DAY)) : null;
  return { games: count, lastDatestamp: newest || null, daysAgo };
}

// How concentrated vs experimental their first-decision mix is over chronological chunks.
export function repertoireChangeTrend(
  games,
  color,
  { speedFilter = "all", buckets = 6 } = {},
) {
  const filtered = filterGames(games, { color, speedFilter }).filter(
    (g) => decisionOf(g, color) && g.datestamp > 0,
  );
  if (filtered.length < buckets) {
    return { points: [], trend: "flat", games: filtered.length, confidence: confidence(0) };
  }
  const ordered = chronological(filtered);
  const points = [];
  for (let i = 0; i < buckets; i += 1) {
    // Sizes differ by one at most, so every game counts, the newest included.
    const slice = ordered.slice(Math.floor(i * ordered.length / buckets), Math.floor((i + 1) * ordered.length / buckets));
    // Black: concentration of their reply given the first move they faced.
    const concentration = 1 - decisionSpread(decisionGroups(slice, color)).normalized;
    points.push(Math.round(concentration * 100));
  }
  return {
    points,
    trend: trendDirection(points),
    games: filtered.length,
    confidence: confidence(filtered.length),
  };
}

export function buildScoutStats(games, { color, speedFilter = "all" } = {}) {
  // Same analysed set as the section header and the colour tab.
  const analyzed = analyzedGames(games, color, { speedFilter });
  return {
    oppColor: color,
    activitySeries: activitySeries(analyzed, { color, speedFilter }),
    repertoireFreshness: repertoireFreshness(analyzed, color, { speedFilter }),
    repertoireChangeTrend: repertoireChangeTrend(analyzed, color, { speedFilter }),
    mainPath: mainPath(analyzed),
  };
}
