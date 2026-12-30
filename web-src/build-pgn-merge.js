// Add a PGN's moves (every game or study chapter, variations included) to the
// open repertoire. This is the pure half: given the tree's nodes and the PGN text
// it works out which moves are new, in the order the Build outbox must queue them
// (a parent before its children). Nothing here touches the DOM, the outbox or the
// network.
import { parsePgn, splitPgnGames } from "./analyze-pgn.js";
import { localBoardAfterMove } from "./chess-local.js";
import { normalizeUci, sameFenPosition } from "./build-entry.js";
import { START_FEN } from "./core/board-constants.js";
import { countOf, leftOutNote } from "./plural.js";
import { MAX_PLAN_CHANGES, MAX_PLAN_DEPTH } from "./generated/shared-constants.js";

// A tree may keep castling as king-takes-rook. Only castling: a rook's own e8h8
// is not one.
const treeUci = (node) => (String(node.san).startsWith("O-O") ? normalizeUci(node.uci) : node.uci);

const isLocalOnly = (node) => String(node.id).startsWith("tmp-");

// The node a game's first move hangs from: the root when the game starts from
// the start of the repertoire, else the shallowest node in the same position.
function findAnchor(nodes, startFen) {
  const root = nodes.find((node) => node.depth === 0) || nodes[0];
  if (root && sameFenPosition(root.fen, startFen)) return root;
  let best = null;
  for (const node of nodes) {
    if (sameFenPosition(node.fen, startFen) && (!best || (node.depth || 0) < (best.depth || 0))) best = node;
  }
  return best;
}

function countMoves(pgnNode) {
  let count = 0;
  const stack = [pgnNode];
  while (stack.length) {
    const node = stack.pop();
    count += 1;
    stack.push(...(node.children || []));
  }
  return count;
}

// The server refuses a batch whose new moves run more than MAX_PLAN_DEPTH plies
// below a node it already has. Moves still waiting in the outbox are new to it
// too, so they count toward the run.
function pendingRun(node, byId) {
  let run = 0;
  for (let at = node; at && isLocalOnly(at); at = byId.get(at.parent_id)) run += 1;
  return run;
}

// → { ok: true, moves: [{ parentId, parentIndex, uci, after }], existing, skipped, leftOut }
//   or { ok: false, error }. A move's parent is an existing node (parentId) or an
//   earlier entry of `moves` (parentIndex). `existing` counts the PGN's moves the
//   tree already has; `skipped` the new moves left out for running too deep;
//   `leftOut` names the chapters that could not be read or placed, and the
//   variations that break off at a move that could not be read.
export function planPgnMerge(nodes, pgnText, { maxMoves = MAX_PLAN_CHANGES, maxDepth = MAX_PLAN_DEPTH } = {}) {
  const games = splitPgnGames(pgnText).map((text) => {
    const parsed = parsePgn(text);
    const { headers } = parsed;
    return { name: headers.ChapterName || headers.Event || "Untitled", startFen: headers.FEN || START_FEN, parsed };
  });
  const broken = games.filter((game) => !game.parsed.ok);
  // A chapter of text alone has no moves to add.
  let waiting = games.filter((game) => game.parsed.ok && game.parsed.root.children.length);
  if (!waiting.length) {
    return { ok: false, error: broken.length ? `Couldn't read this PGN: ${broken[0].parsed.error}` : "This PGN has no moves" };
  }

  const byId = new Map(nodes.map((node) => [node.id, node]));
  const existingKids = new Map();
  for (const node of nodes) {
    if (!node.parent_id) continue;
    if (!existingKids.has(node.parent_id)) existingKids.set(node.parent_id, []);
    existingKids.get(node.parent_id).push(node);
  }
  // Moves already planned under a parent, so a line the PGN repeats in two
  // variations is added once.
  const plannedKids = new Map();
  const moves = [];
  const targets = []; // the same moves as parents for what follows them
  const existing = new Set();
  let skipped = 0;

  // Depth-first, pre-order: every parent is queued before its children.
  const stack = [];
  const pushChildren = (pgnNode, parent) => {
    const kids = pgnNode.children || [];
    for (let i = kids.length - 1; i >= 0; i -= 1) stack.push({ pgn: kids[i], parent });
  };
  const drain = () => {
    while (stack.length) {
      const { pgn, parent } = stack.pop();
      const { uci } = pgn;
      const key = parent.node ? `n:${parent.node.id}` : `p:${parent.index}`;
      const known = parent.node
        && (existingKids.get(parent.node.id) || []).find((child) => treeUci(child) === uci);
      if (known) {
        existing.add(known.id);
        pushChildren(pgn, { node: known, fen: known.fen, run: isLocalOnly(known) ? parent.run + 1 : 0 });
        continue;
      }
      const planned = plannedKids.get(key)?.get(uci);
      if (planned) {
        pushChildren(pgn, planned);
        continue;
      }
      const run = parent.run + 1;
      if (run > maxDepth) {
        skipped += countMoves(pgn);
        continue;
      }
      let after;
      try {
        after = localBoardAfterMove(parent.fen, uci);
      } catch {
        return `Couldn't play ${pgn.san} from the repertoire's position`;
      }
      if (moves.length >= maxMoves) {
        return `This PGN would add more than ${maxMoves} moves. Split it.`;
      }
      moves.push({
        parentId: parent.node ? parent.node.id : null,
        parentIndex: parent.node ? null : parent.index,
        uci: after.move.uci,
        after,
      });
      const target = { index: moves.length - 1, fen: after.board.fen, run };
      if (!plannedKids.has(key)) plannedKids.set(key, new Map());
      plannedKids.get(key).set(uci, target);
      targets.push(target);
      pushChildren(pgn, target);
    }
    return null;
  };
  const parentIn = (startFen) => {
    const anchor = findAnchor(nodes, startFen);
    if (anchor) return { node: anchor, fen: anchor.fen, run: pendingRun(anchor, byId) };
    return targets.find((target) => sameFenPosition(target.fen, startFen));
  };
  // A chapter may start from a position another one adds, so keep going round
  // while any of them finds its place.
  let placed = 0;
  for (let before = -1; waiting.length && placed > before;) {
    before = placed;
    const rest = [];
    for (const game of waiting) {
      const parent = parentIn(game.startFen);
      if (!parent) {
        rest.push(game);
        continue;
      }
      placed += 1;
      pushChildren(game.parsed.root, parent);
      const error = drain();
      if (error) return { ok: false, error };
    }
    waiting = rest;
  }
  if (!placed) return { ok: false, error: "This PGN starts outside the repertoire" };
  const lost = new Set([...broken, ...waiting]);
  return { ok: true, moves, existing: existing.size, skipped, leftOut: games.flatMap((game) => (lost.has(game) ? [game.name]
    : game.parsed.cut.map((line) => (games.length > 1 ? `${game.name} ${line}` : line)))) };
}

// One line for the status bar once the plan is queued.
export function pgnMergeSummary({ moves, existing, skipped, leftOut }) {
  const tooDeep = skipped
    ? ` · ${countOf(skipped, "move")} skipped: more than ${MAX_PLAN_DEPTH} new moves in a row`
    : "";
  const tail = tooDeep + leftOutNote(leftOut);
  if (!moves.length) {
    return tail
      ? `Nothing added${tail}`
      : "Already in the repertoire";
  }
  const already = existing ? ` (${existing} already in the repertoire)` : "";
  return `Added ${countOf(moves.length, "move")} from PGN${already}${tail}`;
}
