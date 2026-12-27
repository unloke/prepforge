import { Chess } from "chess.js";
import { WORTH, centerOf, gainOn, repliesTo, inBook } from "./position-marks.js";
import { openingBook, positionOf } from "../../opening-start.js";
import { weigh } from "./sparring.js";

// What Scout's opponent will answer to a move, decided before the move is made
// and then kept to. It plays what looks right to a club player's eye. Where that
// drops something it goes there all the same, badly shaken: `loses` names the man
// it costs. Where it is only a little loose, it hesitates.

const WRONG = 0.8, BLUNDER = 3.5; // pawns given away by a mistake
const LOOSE = 0.5, WAVER = 0.3; // and by a move that is only doubtful, and the worry over it
const TASTE = 2.6; // how much worse a move may look and still be the one it plays
const SOUND = 1; // a visitor's move that gives away more than this shakes nobody
const LOST = -3, MATE = 50, SAFE = 0.35, LINES = 10;
const NEARBY = 8;
const middle = (square) => { const { x, y } = centerOf(square); return 3.5 - Math.max(Math.abs(x - 4), Math.abs(y - 4)); };
const isNamed = (fen) => openingBook().names.has(positionOf(fen)) || inBook(fen);
const menOf = (chess, color) => chess.board().flat().filter((man) => man?.color === color && man.type !== "k");
const loose = (chess, color) => Math.max(0, ...menOf(chess, color).map(({ square }) => gainOn(chess, square, color === "w" ? "b" : "w")));

// The moves that catch the eye, best looking first: develop, take, castle, hold
// the middle, attack something, and hang nothing.
export function eye(chess) {
  const me = chess.turn(), foe = me === "w" ? "b" : "w", home = me === "w" ? "1" : "8";
  return chess.moves({ verbose: true }).map((move) => {
    const { piece, from, to } = move, heavy = piece === "k" || piece === "q";
    let looks = (middle(to) - middle(from)) * (heavy ? -0.2 : 0.4);
    const wins = move.isEnPassant() ? 1 : move.captured ? gainOn(chess, to, me) : 0;
    looks += 2 * wins;
    if (/[nb]/.test(piece) && from[1] === home) looks += 1.2;
    if (move.isKingsideCastle() || move.isQueensideCastle()) looks += 2.5;
    else if (piece === "k" || piece === "r") looks -= piece === "k" ? 3 : 1;
    else if (piece === "q" && !move.captured) looks -= chess.moveNumber() < 9 ? 2.5 : 0.8;
    if (piece === "n" && /[ah]/.test(to)) looks -= 2;
    // What nobody does early: loosen the king's side, crowd the back ranks, or
    // move the same man again for nothing.
    if (piece === "p" && !move.captured && chess.moveNumber() < 12 && (from[0] === "f" || (/[agh]/.test(from[0]) && /[45]/.test(to)))) looks -= 2;
    if (/[nb]/.test(piece) && to[1] === home) looks -= 1.5;
    if (piece === "n" && from[1] === home && to[1] === (me === "w" ? "2" : "7")) looks -= 1.2;
    // A bishop in front of its own center pawn looks clumsy to anyone.
    if (piece === "b" && /[de]/.test(to[0]) && chess.get(to[0] + (me === "w" ? "2" : "7"))?.type === "p") looks -= 3;
    return { move, looks, wins };
  }).sort((a, b) => b.looks - a.looks).slice(0, NEARBY).map(({ move, looks, wins }) => {
    const { piece, from } = move;
    chess.move(move);
    const lost = loose(chess, me), hits = Math.min(3, loose(chess, foe));
    if (/[nb]/.test(piece) && from[1] !== home && !wins && !hits) looks -= 0.8;
    const sight = looks - 2 * lost + 0.6 * hits + (chess.isCheck() ? 0.5 : 0), mate = chess.isCheckmate();
    chess.undo();
    return { uci: move.lan, looks: sight, wins, lost, mate };
  }).sort((a, b) => b.looks - a.looks);
}

// Between moves as good as each other it has its moods, always the same ones for
// the same position.
const whim = (fen, uci) => 0.9 * (([...fen, ...uci].reduce((sum, letter) => (sum * 31 + letter.charCodeAt(0)) % 9973, 7) % 100) / 100);

// The man that a line costs the side that starts it, by the square it stands on
// after its first move; null where it gives up nothing, or a pawn that it had won.
function costOf(chess, line) {
  const { color } = chess.get(line[0].slice(0, 2)), play = new Chess(chess.fen()), stood = new Map(), balance = [];
  let taken = null, sum = 0;
  for (const [i, uci] of line.slice(0, 9).entries()) {
    const move = play.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
    const worth = move.captured ? WORTH[move.captured] : 0, was = stood.get(move.from) || move.from;
    if (i && move.color !== color && move.captured) taken ||= stood.get(move.to) || move.to;
    stood.delete(move.from);
    if (i) { sum += move.color === color ? -worth : worth; stood.set(move.to, was); }
    if (i && i % 2 === 0) balance.push(sum);
  }
  const cost = balance.length ? Math.min(...balance.slice(-2)) : 0;
  const ahead = chess.board().flat().reduce((total, man) => total + (man && man.type !== "k" ? WORTH[man.type] * (man.color === color ? 1 : -1) : 0), 0);
  return cost >= 3 || (cost >= 1 && cost > ahead) ? taken : null;
}

// Chooses among the engine's `lines` ([{ uci, line, score }], best first). `was` is
// what the opponent's position was worth before the visitor's move.
export function choose(chess, all, was = null) {
  // It never goes for the visitor's king, and lets go of a game that it has won.
  const calm = all.filter(({ score }) => score < MATE), lines = calm.length ? calm : all.slice(-1);
  const [best] = lines, given = new Map(lines.map(({ uci, score }) => [uci, best.score - score])), seen = eye(chess).filter(({ mate }) => !mate);
  const clean = seen.filter(({ lost }) => !lost), me = chess.turn(), foe = me === "w" ? "b" : "w", most = Math.max(BLUNDER, 0.8 * best.score);
  const after = (uci, look) => { chess.move(uci); const found = look(); chess.undo(); return found; };
  const strange = ({ uci }) => !after(uci, () => isNamed(chess.fen()));
  // What it may play in error: a move that looks good, or one that overlooks what
  // is attacked already. Nobody overlooks a man that is there to be taken.
  const hanging = () => menOf(chess, me).filter(({ square }) => gainOn(chess, square, foe)).map(({ square }) => square), hit = chess.isCheck() ? [] : hanging();
  const blind = seen.filter(({ uci, lost }) => lost && hit.length && !hit.includes(uci.slice(0, 2)) && after(uci, hanging).every((at) => hit.includes(at)));
  const natural = [...clean.slice(0, clean[0]?.wins ? 1 : NEARBY).filter(({ looks }) => looks >= clean[0].looks - TASTE), ...(clean[0]?.wins ? [] : blind)];
  const open = best.score > LOST && (was === null || best.score - was < SOUND);
  const fits = (from, to) => ({ uci }) => given.get(uci) >= from && given.get(uci) <= to;
  let loses = null;
  const wrong = open && natural.filter(fits(WRONG, most)).filter(strange).find(({ uci }) => { loses = costOf(chess, lines.find((it) => it.uci === uci).line); return loses; });
  const plain = ({ uci }) => { const { type } = chess.get(uci.slice(0, 2)); return type === "k" || (/[nb]/.test(type) && uci[1] === (me === "w" ? "1" : "8")) || (type === "p" && /[de]/.test(uci[0])); };
  const doubtful = !wrong && open && clean.slice(0, clean[0]?.wins ? 1 : 4).filter(fits(LOOSE, WRONG)).filter(strange).find((it) => !plain(it));
  const fen = chess.fen(), sound = seen.filter(({ uci }) => given.get(uci) <= SAFE).sort((a, b) => b.looks + whim(fen, b.uci) - a.looks - whim(fen, a.uci)), wise = sound[0]?.uci || best.uci;
  const { uci } = wrong || doubtful || { uci: wise }, gave = given.get(uci) ?? 0;
  const instead = uci !== wise ? wise : lines.find((line) => line.uci.slice(0, 2) !== uci.slice(0, 2))?.uci || null;
  return { uci, worry: wrong ? Math.min(1, 0.6 + 0.2 * gave) : doubtful ? WAVER : 0, loses: wrong ? loses : null, instead, score: best.score - gave };
}

const plans = new Map(); // by position: the plan, or the promise of one
export const planFor = (fen) => { const plan = plans.get(fen); return plan instanceof Promise ? undefined : plan; };

// Decides the answer to a position. Resolves to null where the game is over.
export async function decide(fen, was) {
  if (plans.has(fen)) return plans.get(fen);
  const work = (async () => {
    const chess = new Chess(fen);
    if (chess.isGameOver()) return null;
    const lines = chess.moveNumber() <= 2 && inBook(fen) ? null : await weigh(fen, LINES);
    if (lines?.length) return choose(chess, lines, was);
    const [{ uci }, other] = repliesTo(fen);
    return { uci, worry: 0, loses: null, instead: other?.uci || null, score: null };
  })();
  plans.set(fen, work);
  const plan = await work;
  plans.set(fen, plan);
  return plan;
}

// Thinks ahead about every move the visitor could make, one at a time, those
// asked about first.
export function createForesight() {
  let queue = [], busy = false, was = null;
  async function pump() {
    if (busy) return;
    busy = true;
    while (queue.length) await decide(queue.shift(), was);
    busy = false;
  }
  const afterOf = (chess, uci) => {
    chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
    const fen = chess.fen();
    chess.undo();
    return fen;
  };
  return {
    afterOf,
    // The moves of a position that the opponent finds worth `score`, in the order
    // worth thinking about.
    face(chess, score) { was = score; queue = chess.isGameOver() ? [] : chess.moves({ verbose: true }).sort((a, b) => middle(b.to) + WORTH[a.piece] / 9 - middle(a.to) - WORTH[b.piece] / 9).map(({ lan }) => afterOf(chess, lan)).filter((fen) => !plans.has(fen)); void pump(); },
    decide: (fen) => decide(fen, was),
    first(fens) { queue = [...fens.filter((fen) => !plans.has(fen)), ...queue.filter((fen) => !fens.includes(fen))]; void pump(); },
  };
}
