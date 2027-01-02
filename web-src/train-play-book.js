// The player's repertoires as the book of a practice game: where each one stands,
// the replies it holds there, and the walk along the moves played.
import { prepKey } from "./prep-match.js";
import { localBoardAfterMove, localBoardInfo } from "./chess-local.js";
import { buildState, trainState } from "./core/state.js";
import { sideToMove } from "./train-play.js";

export function playChildren(nodeId) {
  if (!buildState.build || !nodeId) return [];
  return (buildState.build.nodes || []).filter(
    (node) => node.parent_id === nodeId && node.is_enabled !== false && node.uci,
  );
}

export function normalizePlayRepertoire(payload, meta = {}) {
  const nodes = Array.isArray(payload && payload.nodes) ? payload.nodes : [];
  const kids = new Map();
  for (const node of nodes) {
    if (!node || !node.parent_id || node.is_enabled === false || !node.uci) continue;
    if (!kids.has(node.parent_id)) kids.set(node.parent_id, []);
    kids.get(node.parent_id).push(node);
  }
  const root = nodes.find((node) => node && !node.parent_id);
  // Only nodes reachable through enabled ancestors can supply book replies.
  const byPosition = new Map(), seen = new Set();
  const pending = root && root.is_enabled !== false ? [root] : [];
  while (pending.length) {
    const node = pending.pop();
    if (seen.has(node.id)) continue;
    seen.add(node.id);
    const key = prepKey(node.fen_after);
    if (!key) continue;
    if (!byPosition.has(key)) byPosition.set(key, []);
    byPosition.get(key).push(node.id);
    for (const child of kids.get(node.id) || []) pending.push(child);
  }
  return {
    id: String(payload?.repertoire_id || meta.id || ""),
    name: payload?.name || meta.name || "Untitled repertoire",
    color: payload?.color === "black" || meta.color === "black" ? "black" : "white",
    rootId: root ? root.id : null,
    byPosition,
    kids,
  };
}

export function playCursorSnapshot(play) {
  const out = {};
  for (const rep of play?.repertoires || []) {
    out[rep.id] = [...(play.repertoireCursors?.[rep.id] || [])];
  }
  return out;
}

export function playCursorsAtFen(repertoires, fen) {
  const target = prepKey(fen);
  return Object.fromEntries(repertoires.map(rep => [rep.id, rep.byPosition.get(target) || []]));
}

export function playRepertoireReplies(play, legalUcis) {
  const out = [];
  const userColor = play?.userColor === "black" ? "black" : "white";
  const legal = new Set((legalUcis || []).map((uci) => String(uci).toLowerCase()));
  for (const rep of play?.repertoires || []) {
    // A repertoire is authored for the side the user plays. With mixed-color
    // selections, only the books matching the chosen side answer this game.
    if (rep.color !== userColor) continue;
    const cursors = play.repertoireCursors?.[rep.id] || [];
    for (const nodeId of cursors) {
      for (const child of rep.kids.get(nodeId) || []) {
        if (!legal.has(String(child.uci || "").toLowerCase())) continue;
        out.push({
          ...child,
          repertoireId: rep.id,
          repertoireName: rep.name,
          color: rep.color,
        });
      }
    }
  }
  return out;
}

export function playAdvanceNode(uci) {
  const play = trainState.play;
  if (!play) return {};
  const before = playCursorSnapshot(play);
  if (play.repertoires?.length) {
    const next = playCursorsAtFen(play.repertoires, play.fen);
    play.repertoireCursors = next;
    play.nodeId = Object.values(next).find((ids) => ids.length)?.[0] || null;
    return before;
  }
  if (play.nodeId) {
    const child = playChildren(play.nodeId).find((node) => node.uci === uci);
    play.nodeId = child ? child.id : null;
  }
  return before;
}

// The moves a reload cut off, made again: the position they lead to.
export function replayPracticeGame(play, moves) {
  let after = null;
  try {
    for (const uci of moves) {
      const fenBefore = play.fen, nodeIdBefore = play.nodeId, by = sideToMove(fenBefore) === play.userColor ? "user" : "opp";
      const prepared = by === "user" ? playRepertoireReplies(play, localBoardInfo(fenBefore).legal_moves) : [];
      after = localBoardAfterMove(fenBefore, uci);
      play.fen = after.board.fen;
      play.ply += 1;
      const repertoireCursorsBefore = playAdvanceNode(uci);
      play.history.push({ uci, san: after.move.san, fenBefore, fenAfter: play.fen,
        by, prep: prepared.some((node) => node.uci === uci) ? [] : [...new Set(prepared.map((node) => node.san))],
        nodeIdBefore, nodeIdAfter: play.nodeId, repertoireCursorsBefore, repertoireCursorsAfter: playCursorSnapshot(play) });
    }
  } catch { /* an unreadable tail: the game goes on from the last good move */ }
  play.lastOppSan = play.history.filter((ply) => ply.by === "opp").at(-1)?.san || null;
  return after?.board;
}
