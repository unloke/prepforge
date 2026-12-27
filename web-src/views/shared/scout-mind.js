import { Chess } from "chess.js";
import { WORTH, centerOf, gainOn, repliesTo, inBook } from "./position-marks.js";
import { weigh } from "./sparring.js";

// What Scout's opponent will answer to a move, decided before the move is made
// and then kept to. It plays the named openings, then what looks right to a club
// player's eye among the engine's moves. Now and then what looks right is wrong,
// as with club players: that is a slip.

const PAWN = 0.6; // what a slip gives away at least
const WORSE = -0.5; // and where it leaves the opponent
const EVEN = 0.5; // a visitor's move that already lost something invites no slip
const WON = 2, MATE = 50;
const TASTE = 1.7; // how much worse a move may look and still be the one it plays
const SAFE = 0.35;
const NEARBY = 8;
const middle = (square) => { const { x, y } = centerOf(square); return 3.5 - Math.max(Math.abs(x - 4), Math.abs(y - 4)); };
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
    else if (piece === "k" || piece === "r") looks -= 1;
    else if (piece === "q" && !move.captured) looks -= 0.8;
    if (piece === "n" && /[ah]/.test(to)) looks -= 2;
    // A bishop in front of its own center pawn looks clumsy to anyone.
    if (piece === "b" && /[de]/.test(to[0]) && chess.get(to[0] + (me === "w" ? "2" : "7"))?.type === "p") looks -= 1.5;
    return { move, looks, wins };
  }).sort((a, b) => b.looks - a.looks).slice(0, NEARBY).map(({ move, looks, wins }) => {
    chess.move(move);
    const lost = loose(chess, me), sight = looks - 2 * lost + 0.6 * Math.min(3, loose(chess, foe)) + (chess.isCheck() ? 0.5 : 0), mate = chess.isCheckmate();
    chess.undo();
    return { uci: move.lan, looks: sight, wins, lost, mate };
  }).sort((a, b) => b.looks - a.looks);
}

// Between moves as good as each other it has its moods, always the same ones for
// the same position.
const whim = (fen, uci) => 0.9 * (([...fen, ...uci].reduce((sum, letter) => (sum * 31 + letter.charCodeAt(0)) % 9973, 7) % 100) / 100);

// Chooses among the engine's `lines` ([{ uci, score }], best first).
export function choose(chess, all) {
  // It never goes for the visitor's king, and lets go of a game that it has won.
  const calm = all.filter(({ score }) => score < MATE), lines = calm.length ? calm : all.slice(-1);
  const [best] = lines, scores = new Map(lines.map(({ uci, score }) => [uci, score])), seen = eye(chess).filter(({ mate }) => !mate);
  const giveaway = ({ uci }) => best.score - (scores.get(uci) ?? lines.at(-1).score - 0.01);
  const clean = seen.filter(({ lost }) => !lost), top = clean[0]?.looks ?? 0;
  const slip = best.score >= -1.2 && (best.score > WON || (best.score <= EVEN && lines.at(-1).score <= WORSE)) && clean.slice(0, clean[0]?.wins ? 1 : 5).find((it) => it.looks >= top - TASTE && giveaway(it) >= PAWN && (best.score > WON || best.score - giveaway(it) <= WORSE));
  const fen = chess.fen(), sound = seen.filter((it) => giveaway(it) <= SAFE).sort((a, b) => b.looks + whim(fen, b.uci) - a.looks - whim(fen, a.uci)), wise = sound[0]?.uci || best.uci;
  const second = [...sound.map(({ uci }) => uci), ...lines.filter(({ score }) => score > best.score - 1).map(({ uci }) => uci)].find((uci) => uci !== wise);
  // How sure it is: one good move, or several much alike.
  const alike = lines.filter(({ score }) => score > best.score - SAFE).length;
  return slip ? { uci: slip.uci, slip: true, fair: best.score <= EVEN, instead: wise, sure: 1 } : { uci: wise, slip: false, instead: second || null, sure: 1 / alike };
}

const plans = new Map(); // by position: the plan, or the promise of one
export const planFor = (fen) => plans.get(fen);

// Decides the answer to a position. Resolves to null where the game is over.
export async function decide(fen) {
  if (plans.has(fen)) return plans.get(fen);
  const work = (async () => {
    const chess = new Chess(fen);
    if (chess.isGameOver()) return null;
    if (inBook(fen)) {
      const [first, second] = repliesTo(fen);
      return { uci: first.uci, slip: false, instead: second?.uci || null, sure: 0.6 };
    }
    const lines = await weigh(fen);
    if (lines?.length) return choose(chess, lines);
    const [{ uci }, other] = repliesTo(fen);
    return { uci, slip: false, instead: other?.uci || null, sure: 0.5 };
  })();
  plans.set(fen, work);
  const plan = await work;
  plans.set(fen, plan);
  return plan;
}

// Thinks ahead about every move the visitor could make, one at a time, those
// asked about first.
export function createForesight() {
  let queue = [], busy = false;
  async function pump() {
    if (busy) return;
    busy = true;
    while (queue.length) await decide(queue.shift());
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
    // The moves of a position, in the order worth thinking about.
    face(chess) { queue = chess.isGameOver() ? [] : chess.moves({ verbose: true }).sort((a, b) => middle(b.to) + WORTH[a.piece] / 9 - middle(a.to) - WORTH[b.piece] / 9).map(({ lan }) => afterOf(chess, lan)).filter((fen) => !plans.has(fen)); void pump(); },
    first(fens) { queue = [...fens.filter((fen) => !plans.has(fen)), ...queue.filter((fen) => !fens.includes(fen))]; void pump(); },
  };
}
