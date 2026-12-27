import { Chess } from "chess.js";
import { WORTH, centerOf, gainOn, repliesTo, inBook } from "./position-marks.js";
import { openingBook, positionOf } from "../../opening-start.js";
import { pressuresOf } from "./scout-pressure.js";
import { weigh } from "./sparring.js";

// What Scout's opponent will answer to a move, decided before the move is made
// and then kept to: what looks right to a club player's eye, among the moves that
// are. The harder a move presses it, the less exact it is, and now and then what
// looks right is a mistake.

const WRONG = 1.1, BLUNDER = 3.5; // pawns given away by a mistake
const HARD = 0.24; // the pressure that a mistake takes
const TASTE = 2.6; // how much worse a move may look and still be the one it plays
const SOUND = 1; // a visitor's move that gives away more than this misleads nobody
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

// Chooses among the engine's `lines` ([{ uci, score }], best first). `was` is what
// the opponent's position was worth before the visitor's move, and `pressure` how
// hard that move presses, from 0 to 1.
export function choose(chess, all, was = null, pressure = 0) {
  // It never goes for the visitor's king, and lets go of a game that it has won.
  const calm = all.filter(({ score }) => score < MATE), lines = calm.length ? calm : all.slice(-1);
  const [best] = lines, given = new Map(lines.map(({ uci, score }) => [uci, best.score - score])), seen = eye(chess).filter(({ mate }) => !mate);
  const clean = seen.filter(({ lost }) => !lost), me = chess.turn(), foe = me === "w" ? "b" : "w", most = Math.max(BLUNDER, 0.8 * best.score);
  const after = (uci, look) => { chess.move(uci); const found = look(); chess.undo(); return found; };
  // What it may play in error: a move that looks good, or one that overlooks what
  // is attacked already. Nobody overlooks a man that is there to be taken.
  const hanging = () => menOf(chess, me).filter(({ square }) => gainOn(chess, square, foe)).map(({ square }) => square), hit = chess.isCheck() ? [] : hanging();
  const blind = seen.filter(({ uci, lost }) => lost && hit.length && !hit.includes(uci.slice(0, 2)) && after(uci, hanging).every((at) => hit.includes(at)));
  const natural = [...clean.slice(0, clean[0]?.wins ? 1 : NEARBY).filter(({ looks }) => looks >= clean[0].looks - TASTE), ...(clean[0]?.wins ? [] : blind)];
  const misled = pressure >= HARD && best.score > LOST && (was === null || best.score - was < SOUND);
  const wrong = misled && natural.find(({ uci }) => given.get(uci) >= WRONG && given.get(uci) <= most && !after(uci, () => isNamed(chess.fen())));
  const fen = chess.fen(), sound = seen.filter(({ uci }) => given.get(uci) <= SAFE + 0.4 * pressure).sort((a, b) => b.looks + whim(fen, b.uci) - a.looks - whim(fen, a.uci)), wise = sound[0]?.uci || best.uci;
  const { uci } = wrong || { uci: wise };
  const instead = wrong ? wise : lines.find((line) => line.uci.slice(0, 2) !== uci.slice(0, 2))?.uci || null;
  return { uci, wrong: !!wrong, instead, score: best.score - (given.get(uci) ?? 0) };
}

const plans = new Map(); // by position: the plan, or the promise of one

// Decides the answer to a position. Resolves to null where the game is over.
async function decide(fen, was, pressure) {
  if (plans.has(fen)) return plans.get(fen);
  const work = (async () => {
    const chess = new Chess(fen);
    if (chess.isGameOver()) return null;
    // An opening it knows gets the usual reply, however hard it is pressed.
    const lines = inBook(fen) ? null : await weigh(fen, LINES);
    if (lines?.length) return choose(chess, lines, was, isNamed(fen) ? 0 : pressure);
    const [{ uci }, other] = repliesTo(fen);
    return { uci, wrong: false, instead: other?.uci || null, score: null };
  })();
  plans.set(fen, work);
  const plan = await work;
  plans.set(fen, plan);
  return plan;
}

// Thinks ahead about every move the visitor could make in a position, one at a
// time, those asked about first.
export function createForesight() {
  let queue = [], busy = false, was = null, chess = null, felt = new Map();
  const fenOf = (uci) => {
    chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
    const fen = chess.fen();
    chess.undo();
    return fen;
  };
  const pressures = (uci) => { if (!felt.has(uci)) felt.set(uci, pressuresOf(chess, uci)); return felt.get(uci); };
  const ask = (uci) => decide(fenOf(uci), was, pressures(uci)[0]?.weight || 0);
  async function pump() {
    if (busy) return;
    busy = true;
    while (queue.length) await ask(queue.shift());
    busy = false;
  }
  return {
    pressures, ask, fenOf,
    known: (uci) => { const plan = plans.get(fenOf(uci)); return plan instanceof Promise ? undefined : plan; },
    // Takes up a position that the opponent finds worth `score`.
    face(fen, score) {
      chess = new Chess(fen);
      was = score;
      felt = new Map();
      const value = (move) => middle(move.to) - middle(move.from) - WORTH[move.piece] / 9;
      queue = chess.isGameOver() ? [] : chess.moves({ verbose: true }).sort((a, b) => value(b) - value(a)).map(({ lan }) => lan);
      void pump();
    },
    first(ucis) { queue = [...ucis, ...queue.filter((uci) => !ucis.includes(uci))]; void pump(); },
  };
}
