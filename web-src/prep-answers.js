// "What do you prepare in this position?" across several repertoires, asked by
// position, so the move order that reached it does not matter. The one answer
// Scout's percentage, plan and suggested replies all read.
// `lookups` is [{ lookup }], repertoires of one colour (views/scout-trees.js).

import { Chess } from "chess.js";
import { positions, prepKey } from "./prep-match.js";

/**
 * The moves your repertoires hold in the position, mainline first; [] where a
 * repertoire reaches it and stops. Null when none of them reaches it.
 */
export function preparedMoves(lookups, fen) {
  const key = prepKey(fen);
  const peers = (lookups || []).flatMap(({ lookup }) => positions(lookup).get(key) || []);
  if (!peers.length) return null;
  const mainline = new Map();
  for (const { child } of peers.flatMap((peer) => peer.moves)) {
    mainline.set(child.uci, mainline.get(child.uci) || Boolean(child.is_mainline));
  }
  return [...mainline].sort(([a, main], [b, other]) => Number(other) - Number(main) || a.localeCompare(b)).map(([uci]) => uci);
}

/** Whether a line from the start can happen while you (`side`) keep to your repertoires. */
export function fitsPreparation(lookups, ucis, side) {
  if (!lookups?.length) return true;
  const chess = new Chess();
  const turn = side === "white" ? "w" : "b";
  for (const uci of ucis || []) {
    if (chess.turn() === turn) {
      const mine = preparedMoves(lookups, chess.fen());
      if (mine?.length && !mine.includes(uci)) return false;
    }
    try { chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] }); } catch { return false; }
  }
  return true;
}
