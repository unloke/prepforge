import { Chess } from "chess.js";
import { WORTH, centerOf, gainOn, repliesTo, inBook } from "./position-marks.js";
import { openingBook, positionOf } from "../../opening-start.js";
import { leftHanging, pressureOf, seesTo } from "./scout-pressure.js";
import { weigh } from "./sparring.js";

// What Scout's opponent will answer to a move, decided before the move is made
// and then kept to: what looks right to a club player's eye, among the moves that
// are. It leaves nothing to be taken. The harder a move presses it, the less exact
// it is, and now and then what looks right gives something away.

const WRONG = 0.8, BLUNDER = 1.5; // pawns given away by a mistake
const TIDY = 1; // what it gives up rather than leave a man to be taken, or all but a pawn's lead
const TRAP = 0.6; // how much worse a tempting move is that it tries and thinks better of
const HARD = 0.24; // the pressure that a mistake takes
const TASTE = 2.6; // how much worse a move may look and still be the one it plays
const SOUND = 1; // a visitor's move that gives away more than this misleads nobody
const LOST = -3, MATE = 50, SAFE = 0.35, LINES = 10;
const NEARBY = 8;
const CLOSE = 0.4; // how much worse than the best a move that presses may be and still be the one to expect
const middle = (square) => { const { x, y } = centerOf(square); return 3.5 - Math.max(Math.abs(x - 4), Math.abs(y - 4)); };
const isNamed = (fen) => openingBook().names.has(positionOf(fen)) || inBook(fen);
const menOf = (chess, color) => chess.board().flat().filter((man) => man?.color === color && man.type !== "k");
const loose = (chess, color) => Math.max(0, ...menOf(chess, color).map(({ square }) => gainOn(chess, square, color === "w" ? "b" : "w")));
const leaves = (chess, me, { to, captured }) => (me === "b" ? leftHanging(chess, to, captured) : loose(chess, me));

// The moves that catch the eye, best looking first: develop, take, castle, hold
// the middle, attack something, and hang nothing.
export function eye(chess, also = new Set()) {
  const me = chess.turn(), foe = me === "w" ? "b" : "w", home = me === "w" ? "1" : "8";
  return chess.moves({ verbose: true }).map((move) => {
    const { piece, from, to } = move, heavy = piece === "k" || piece === "q";
    let looks = (middle(to) - middle(from)) * (heavy ? (piece === "q" && chess.moveNumber() < 10 ? -0.6 : -0.2) : 0.4);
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
  }).sort((a, b) => b.looks - a.looks).filter(({ move }, i) => i < NEARBY || also.has(move.lan)).map(({ move, looks, wins }) => {
    const { piece, from } = move;
    chess.move(move);
    const lost = leaves(chess, me, move), hits = Math.min(3, loose(chess, foe));
    if (/[nb]/.test(piece) && from[1] !== home && !wins && !hits) looks -= 0.8;
    const sight = looks - 2 * lost + 0.6 * hits + (chess.isCheck() && chess.moveNumber() > 9 ? 0.5 : 0), mate = chess.isCheckmate();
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
  const [best] = lines, given = new Map(lines.map(({ uci, score }) => [uci, best.score - score])), tidy = Math.max(TIDY, best.score - 1), seen = eye(chess, new Set(given.keys())).filter(({ mate }) => !mate);
  const least = Math.min(...seen.filter(({ uci }) => given.get(uci) <= tidy).map(({ lost }) => lost)), clean = seen.filter(({ lost }) => lost <= least), fen = chess.fen(), most = Math.max(BLUNDER, 0.8 * best.score);
  const named = (uci) => { chess.move(uci); const is = isNamed(chess.fen()); chess.undo(); return is; };
  // What it may play in error looks as good as anything, and hangs nothing.
  const misled = pressure >= HARD && best.score > LOST && (was === null || best.score - was < SOUND);
  const wrong = misled && !clean[0]?.wins && clean.slice(0, 3).find(({ uci, looks }) => looks >= clean[0].looks - TASTE && given.get(uci) >= WRONG && given.get(uci) <= most && !named(uci));
  const taste = ({ uci, looks }) => looks + whim(fen, uci), pick = (men, slack) => men.filter(({ uci }) => given.get(uci) <= slack).sort((a, b) => taste(b) - taste(a))[0];
  const { uci } = wrong || pick(clean, SAFE + 0.4 * pressure) || pick(clean, tidy) || best;
  // What it would have played, had it not looked twice.
  const [first] = clean, tempted = !wrong && first.looks > 1 && first.uci !== uci && !chess.get(first.uci.slice(2, 4)) && !((given.get(first.uci) ?? BLUNDER) < TRAP) ? first.uci : null;
  return { uci, wrong: !!wrong, score: best.score - given.get(uci), tempted };
}

const gainsBy = (chess, uci) => chess.get(uci.slice(2, 4)) && gainOn(chess, uci.slice(2, 4), "b") > 0;

// How it comes to an answer: the man under pressure tries an empty square or two
// first, where the answer then sees to that man; or a move that looks right is
// tried, and is wrong. Nobody hesitates to win something.
export function doubts(chess, pressure, { uci, tempted = null }) {
  if (gainsBy(chess, uci)) return null;
  if (!pressure || !seesTo(chess, pressure, uci)) return tempted && tempted.slice(2, 4) !== uci.slice(2, 4) ? { at: tempted.slice(0, 2), tries: [tempted.slice(2, 4)] } : null;
  const { at, weight } = pressure, own = chess.moves({ square: at, verbose: true }).filter(({ captured, piece, to }) => !captured && !(piece === "p" && /[agh]/.test(to))).map(({ lan }) => lan);
  const tries = eye(chess, new Set(own)).filter((it) => own.includes(it.uci) && !it.mate && it.uci.slice(2, 4) !== uci.slice(2, 4)).slice(0, weight >= 0.45 ? 2 : 1);
  return { at, tries: tries.map((it) => it.uci.slice(2, 4)) };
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
    const plan = lines?.length ? choose(chess, lines, was, isNamed(fen) ? 0 : pressure?.weight) : { uci: repliesTo(fen)[0].uci, wrong: false, score: null };
    return { ...plan, doubt: doubts(chess, pressure, plan) };
  })();
  plans.set(fen, work);
  const plan = await work;
  plans.set(fen, plan);
  return plan;
}

// What the visitor is likely to do next, on their move: what the opening does, or
// a good move that takes something, checks or presses. Null where the game goes
// quiet. The man on `held` is in their hand already.
async function nextOf(chess, held) {
  const fen = chess.fen(), free = ({ uci }) => uci.slice(0, 2) !== held && uci.length === 4;
  if (chess.isGameOver()) return null;
  if (inBook(fen)) return repliesTo(fen).find(free)?.uci || null;
  const lines = (await weigh(fen, 6)) || [], sharp = ({ uci }) => { if (chess.get(uci.slice(2, 4))) return true; chess.move(uci); const check = chess.isCheck(); chess.undo(); return check || (pressureOf(chess, uci)?.weight || 0) >= HARD; };
  return lines.find((line) => line.score > lines[0].score - CLOSE && free(line) && sharp(line))?.uci || null;
}

// Thinks ahead about every move the visitor could make in a position, one at a
// time, those asked about first.
export function createForesight() {
  let queue = [], busy = false, was = null, chess = null;
  const fenOf = (uci) => {
    chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
    const fen = chess.fen();
    chess.undo();
    return fen;
  };
  const ask = (uci) => decide(fenOf(uci), was, pressureOf(chess, uci));
  async function pump() {
    if (busy) return;
    busy = true;
    while (queue.length) await ask(queue.shift());
    busy = false;
  }
  return {
    ask,
    // The future after an answer: `line` is a game that has got as far as that.
    next: nextOf,
    async reply(line) {
      const last = line.undo().lan, pressure = pressureOf(line, last);
      line.move(last);
      return (await decide(line.fen(), null, pressure))?.uci || null;
    },
    // Takes up a position that the opponent finds worth `score`.
    face(fen, score) {
      chess = new Chess(fen);
      was = score;
      const value = (move) => middle(move.to) - middle(move.from) - WORTH[move.piece] / 9;
      queue = chess.isGameOver() ? [] : chess.moves({ verbose: true }).sort((a, b) => value(b) - value(a)).map(({ lan }) => lan);
      void pump();
    },
    first(ucis) { queue = [...ucis, ...queue.filter((uci) => !ucis.includes(uci))]; void pump(); },
  };
}
