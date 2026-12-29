// Cross-game hotspots: the same departure point, hit again and again across
// the sample. Pure aggregation over the compare payload's games — one group
// per source account, repertoire, position and prepared (own) or played (opponent) move.

import { replayDecisionPositionKey } from "./views/replay-board.js";

const KINDS = {
  user_left_preparation: "user-error",
  opponent_unprepared_branch: "left-prep",
};

// One game is a game, not a pattern.
const HOTSPOT_MIN_GAMES = 2;

export function replayOutcome(result, color) {
  if (result === "1/2-1/2") return "draw";
  if (result === "1-0") return color === "white" ? "win" : "loss";
  if (result === "0-1") return color === "black" ? "win" : "loss";
  return "unknown";
}

export function aggregateReplayHotspots(games = []) {
  const groups = new Map();
  games.forEach((game, index) => {
    const kind = KINDS[game?.departure_reason];
    if (!kind) return;
    const position = replayDecisionPositionKey(game) ?? (game.last_matched_node_id || game.departure_ply || 0);
    const move = kind === "user-error" ? game.expected_move_uci : game.departure_move_uci;
    const source = String(game.source_account || "").trim();
    const key = `${source.toLowerCase()}|${game.repertoire_id || ""}|${game.user_color}|${kind}|${position}|${move || ""}`;
    if (!groups.has(key)) {
      const ply = Number(game.departure_ply) || 0;
      groups.set(key, {
        key,
        source,
        kind,
        repertoire_id: game.repertoire_id || null,
        repertoire_name: game.repertoire_name || "",
        user_color: game.user_color === "black" ? "black" : "white",
        departure_ply: ply,
        departure_move_uci: game.departure_move_uci || null,
        departure_san: (game.move_san_history || [])[ply - 1] || "",
        expected_move_uci: game.expected_move_uci || null,
        expected_move_san: game.expected_move_san || null,
        expected_node_id: game.expected_node_id || null,
        last_matched_node_id: game.last_matched_node_id || null,
        count: 0,
        wins: 0,
        draws: 0,
        losses: 0,
        sampleGame: game,
        sampleIndex: index,
        entries: [],
      });
    }
    const group = groups.get(key);
    group.count += 1;
    const result = replayOutcome(String(game.result || ""), group.user_color);
    if (result === "win") group.wins += 1;
    else if (result === "loss") group.losses += 1;
    else if (result === "draw") group.draws += 1;
    group.entries.push({ game, index });
  });
  const hotspots = [...groups.values()].filter((group) => group.count >= HOTSPOT_MIN_GAMES);
  for (const group of hotspots) {
    group.finished = group.wins + group.draws + group.losses;
    group.scorePct = group.finished ? Math.round(((group.wins + group.draws * 0.5) / group.finished) * 100) : null;
  }
  hotspots.sort((a, b) =>
    b.count - a.count
    || (a.kind === "user-error" ? 0 : 1) - (b.kind === "user-error" ? 0 : 1)
    || (a.scorePct ?? 101) - (b.scorePct ?? 101));
  return hotspots;
}
