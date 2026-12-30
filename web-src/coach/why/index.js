// The reason sentence for an inaccuracy, mistake or blunder: the candidate that decides the game (RANK) when explain
// speaks it, else the best-scored one over the selector's threshold that explain speaks, or else the bare sentence
// (research/coach-relations/why/final.py, plus the mate rule: the frozen selector passed over 40 of 47 mates; sol
// preferred the mate on 38 of those 40).
import { Board } from "./board.js";
import { explain } from "./explain.js";
import { cardFacts } from "./facts.js";
import { THRESHOLD, features, score } from "./select.js";

// What decides a game goes first, whatever the selector prefers: mate, then men that
// change hands for good. explain() stays silent on a count that does not settle, so the
// rest still speaks when these don't hold.
const RANK = { mate: 2, material: 1, promotion: 1 };
const PAWN_LOSS_CP = 250;
// True, but not why a mistake loses: a check or a piece moved twice says nothing about
// what follows, and pieces still at home do not cost two pawns at once.
const EMPTY = new Set(["check", "twice"]);
const SLOW_LOSS_CP = 200;

/**
 * card: {fen, grade ("inaccuracy" | "mistake" | "blunder"), played: [uci of the move, ...its engine line],
 * best: [uci...], before / after: White-view {cp, mate} around the move}.
 */
function evalCp(ev) {
  if (!ev) return null;
  if (ev.mate != null) return ev.mate > 0 ? 1000 : -1000;
  return ev.cp ?? null;
}

export function why(card) {
  if (!card?.played?.length || !card?.best?.length) return "";
  const white = new Board(card.fen).turn;
  const bCp = evalCp(card.before), aCp = evalCp(card.after);
  const loss = bCp == null || aCp == null ? null : (bCp - aCp) * (white ? 1 : -1);
  const c = { ...card, after: card.after || {}, loss };
  const { facts: cands, pawns } = cardFacts(c.fen, c.played, c.best);
  const speak = (fact) => {
    const e = explain(c, [fact]);
    return e.chosen.length ? e.text : "";
  };
  const s = cands.length ? features(c, cands).map(score) : [];
  const rank = (i) => RANK[cands[i].type] || 0;
  const order = s.map((_, i) => i).sort((x, y) => rank(y) - rank(x) || s[y] - s[x]);
  const deciding = order.filter(rank).map((i) => cands[i]);
  // A pawn is the point of an error that costs about that much.
  if (loss != null && loss <= PAWN_LOSS_CP) deciding.push(...pawns);
  const says = ({ type }) => (c.grade === "inaccuracy" || !EMPTY.has(type)) && !(type === "undeveloped" && loss >= SLOW_LOSS_CP);
  const rest = order.filter((i) => !rank(i) && s[i] >= THRESHOLD).map((i) => cands[i]).filter(says);
  for (const fact of [...deciding, ...rest]) {
    const text = speak(fact);
    if (text) return text;
  }
  return explain(c, []).text;
}
