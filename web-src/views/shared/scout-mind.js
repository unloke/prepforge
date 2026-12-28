import { Chess } from "chess.js";
import { WORTH, centerOf, gainOn, repliesTo, inBook } from "./position-marks.js";
import { weigh } from "./sparring.js";

// What Scout's opponent will answer to a move, decided before the move is made
// and then kept to. It answers as a club player would: with the usual moves, and
// among those not always the best. What it gives up that way is its worry, from 0
// to 1. It leaves nothing to be taken.

const LEAST = 0.35, FULL = 1.1; // pawns given up: the first worry, and the greatest
const DEPTH = 11, SURE = 13; // how deep it looks for a move, and before it shows a worry
const TRUE = 0.25; // what it must still give up at the second look
const TIDY = 1; // what it gives up rather than leave a man to be taken, or all but a pawn's lead
const LAX = 0.6; // how often it is content with a move that is only usual, but where it has played well for a while
const TASTE = 2.4; // how much worse a move may look and still be one that it plays
const SOUND = 1; // a visitor's move that gives away more than this is punished
const LOST = -3, MATE = 50, LINES = 8;
const NEARBY = 8;
const AWAY = 500; // ms without a look before it stops to think
const middle = (square) => { const { x, y } = centerOf(square); return 3.5 - Math.max(Math.abs(x - 4), Math.abs(y - 4)); };
const menOf = (chess, color) => chess.board().flat().filter((man) => man?.color === color && man.type !== "k");
const loose = (chess, color) => Math.max(0, ...menOf(chess, color).map(({ square }) => gainOn(chess, square, color === "w" ? "b" : "w")));
// What White could win at once from the men that Black leaves standing: `took` is
// what Black has just taken on `to`, which pays for a man lost there.
export const leftHanging = (chess, to = null, took = null) => Math.max(0, ...menOf(chess, "b").map(({ square }) => gainOn(chess, square, "w") - (square === to && took ? WORTH[took] : 0)));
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
    else if (piece === "k" || piece === "r") looks -= 3;
    else if (piece === "q" && !move.captured) looks -= chess.moveNumber() < 9 ? 2.5 : 0.8;
    if (piece === "n" && /[ah]/.test(to)) looks -= 2;
    // What nobody does early: loosen the king's side, crowd the back ranks, or
    // move the same man again for nothing.
    if (piece === "p" && !move.captured && chess.moveNumber() < 12 && (from[0] === "f" || (/[agh]/.test(from[0]) && /[45]/.test(to)))) looks -= 2;
    if (/[nb]/.test(piece) && to[1] === home) looks -= 4;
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
const whim = (...words) => ([...words.join("")].reduce((sum, letter) => (sum * 31 + letter.charCodeAt(0)) % 9973, 7) % 100) / 100;

// Chooses among the engine's `lines` ([{ uci, score }], best first). `was` is what
// the opponent's position was worth before the visitor's move, and `usual` what the
// named openings play here, most usual first. `due`: it has long made no mistake.
export function choose(chess, all, was = null, usual = [], due = false) {
  // It never goes for the visitor's king, and lets go of a game that it has won.
  const calm = all.filter(({ score }) => score < MATE), lines = calm.length ? calm : all.slice(-1), fen = chess.fen();
  const [best] = lines, given = new Map(lines.map(({ uci, score }) => [uci, best.score - score])), gave = (uci) => given.get(uci) ?? Infinity;
  const tidy = Math.max(TIDY, best.score - 1), seen = eye(chess, new Set(given.keys())).filter(({ mate }) => !mate), least = Math.min(...seen.filter(({ uci }) => gave(uci) <= tidy).map(({ lost }) => lost));
  const clean = seen.filter(({ lost }) => lost <= least), taste = ({ uci, looks }) => looks + 0.9 * whim(fen, uci);
  // What looks right, or is known to be played, best first.
  const sound = clean.filter(({ uci }) => gave(uci) <= tidy + LEAST), natural = sound.filter(({ looks }) => looks >= sound[0].looks - TASTE).sort((a, b) => taste(b) - taste(a)).map(({ uci }) => uci);
  const known = usual.filter((uci) => gave(uci) <= FULL), fit = known.length ? known : natural, tame = [...known.filter((uci) => clean.some((it) => it.uci === uci)), ...natural];
  const firm = fit.find((uci) => gave(uci) < LEAST) || clean.filter(({ uci }) => gave(uci) < LEAST).sort((a, b) => taste(b) - taste(a))[0]?.uci;
  const lax = (due || whim(fen) < LAX) && best.score > LOST && !clean[0]?.wins && (was === null || best.score - was < SOUND) && tame.find((uci) => gave(uci) >= LEAST);
  const uci = lax || firm || fit[0] || best.uci, off = gave(uci);
  return { uci, worry: off < LEAST || off === Infinity ? 0 : Math.min(1, 0.25 + 0.75 * (off - LEAST) / (FULL - LEAST)), score: best.score - (given.get(uci) ?? 0) };
}

const plans = new Map(); // by position: the plan, or the promise of one

// Decides the answer to a position. Resolves to null where the game is over.
export async function decide(fen, was = null, due = false) {
  if (plans.has(fen)) return plans.get(fen);
  const work = (async () => {
    const chess = new Chess(fen);
    if (chess.isGameOver()) return null;
    const usual = inBook(fen) ? repliesTo(fen).map(({ uci }) => uci) : [], lines = await weigh(fen, LINES, DEPTH);
    if (!lines?.length) return { uci: repliesTo(fen)[0].uci, worry: 0, score: null };
    const plan = choose(chess, lines, was, usual, due), closer = plan.worry && await weigh(fen, LINES, SURE);
    if (closer?.length && closer[0].score - (closer.find(({ uci }) => uci === plan.uci) || closer.at(-1)).score < TRUE) plan.worry = 0;
    return plan;
  })();
  plans.set(fen, work);
  const plan = await work;
  plans.set(fen, plan);
  return plan;
}

// Thinks ahead about every move the visitor could make in a position, one at a
// time, those asked about first.
export function createForesight() {
  let queue = [], calls = [], busy = false, looked = -Infinity, was = null, due = false, chess = null;
  const fenOf = (uci) => {
    chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
    const fen = chess.fen();
    chess.undo();
    return fen;
  };
  // What is asked about comes before all that is only thought about, and the last asked first.
  const ask = (uci) => {
    const fen = fenOf(uci), plan = plans.get(fen);
    if (plan !== undefined) return Promise.resolve(plan);
    first([uci]);
    return new Promise((resolve) => { calls.push([fen, resolve]); });
  };
  const first = (ucis) => { queue = [...ucis, ...queue.filter((uci) => !ucis.includes(uci))]; void pump(); };
  async function pump() {
    if (busy) return;
    busy = true;
    while (queue.length && performance.now() - looked < AWAY) {
      const fen = fenOf(queue.shift()), plan = await decide(fen, was, due);
      calls = calls.filter(([asked, resolve]) => asked !== fen || resolve(plan));
    }
    busy = false;
  }
  return {
    ask,
    first,
    // Called while somebody looks: else nothing is thought about, and no engine fetched.
    look() { looked = performance.now(); if (queue.length) void pump(); },
    known: (uci) => { const plan = plans.get(fenOf(uci)); return plan instanceof Promise ? undefined : plan; },
    // Takes up a position that the opponent finds worth `score`, `late` with a mistake or not.
    face(fen, score, late) {
      chess = new Chess(fen);
      was = score;
      due = late;
      calls = [];
      const value = (move) => middle(move.to) - middle(move.from) - WORTH[move.piece] / 9;
      queue = chess.isGameOver() ? [] : chess.moves({ verbose: true }).sort((a, b) => value(b) - value(a)).map(({ lan }) => lan);
      void pump();
    },
  };
}
