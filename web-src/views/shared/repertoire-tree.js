import { Chess } from "chess.js";
import { START_FEN } from "../../core/board-constants.js";
import { inBook, repliesTo } from "./position-marks.js";
import { eye } from "./scout-mind.js";
import { soon, weigh } from "./sparring.js";

// A repertoire as Repertoire's first screen plays with it: each branch is one
// move of the other side and the visitor's answer to it. Every position knows
// where each of the 32 men stands, so a board can go from any one to any other.

const TRUST = 0.3, CLOSE = 0.2; // pawns below the best: a named opening's move, and one that only looks natural
const SLIP = 0.7, NEAR = 0.45; // pawns below the best: a usual move that still counts, and an unnamed one

export function startPosition() {
  const men = new Chess().board().flat().filter(Boolean);
  return { fen: START_FEN, uci: null, san: "", men: men.map(({ square, color, type }) => ({ square, piece: color === "w" ? type.toUpperCase() : type, gone: false })) };
}

// The position after a move. A captured man stays on its square, gone.
export function playOn(position, uci) {
  const chess = new Chess(position.fen);
  const move = chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] }), rank = move.from[1];
  const fell = move.isEnPassant() ? move.to[0] + rank : move.captured ? move.to : null;
  const went = { [move.from]: move.to, ...(move.isKingsideCastle() && { [`h${rank}`]: `f${rank}` }), ...(move.isQueensideCastle() && { [`a${rank}`]: `d${rank}` }) };
  return {
    fen: chess.fen(), uci: move.lan, san: move.san, over: chess.isGameOver(),
    men: position.men.map((man) => {
      if (man.gone) return man;
      if (man.square === fell) return { ...man, gone: true };
      const square = went[man.square];
      return square ? { ...man, square, piece: move.promotion && man.square === move.from ? (move.color === "w" ? move.promotion.toUpperCase() : move.promotion) : man.piece } : man;
    }),
  };
}

export const createBranch = (up, reply) => ({ up, reply, answer: null, kids: [], depth: up ? up.depth + 1 : 0 });
export const pathTo = (branch) => (branch ? [...pathTo(branch.up), branch] : []);
export const everyBranch = (branch) => [branch, ...branch.kids.flatMap(everyBranch)];

// What the other side usually plays here, most usual first: the named openings'
// moves that Stockfish can live with, then its own.
export async function usualReplies(fen) {
  const book = inBook(fen) ? repliesTo(fen, 8).map(({ uci }) => uci) : [], lines = await soon(weigh(fen, 8, 11), 4000); // as decide() looks
  if (!lines?.length) return book.length ? book : repliesTo(fen).map(({ uci }) => uci);
  const [best] = lines, gave = (uci) => best.score - (lines.find((line) => line.uci === uci)?.score ?? -Infinity);
  const known = book.filter((uci) => gave(uci) < SLIP), more = lines.filter(({ uci, score }) => !known.includes(uci) && best.score - score < NEAR).map(({ uci }) => uci);
  return [...known, ...more];
}

// The answer a repertoire would hold: the named openings' move if it is good, else
// the most natural of the best.
export async function prepared(fen) {
  const lines = await soon(weigh(fen, 8), 4000), usual = inBook(fen) ? repliesTo(fen, 3).map(({ uci }) => uci) : [];
  if (!lines?.length) return usual[0] || repliesTo(fen)[0].uci;
  const near = (most) => lines.filter(({ score }) => lines[0].score - score <= most).map(({ uci }) => uci), known = usual.find((uci) => near(TRUST).includes(uci));
  if (known) return known;
  const good = near(CLOSE);
  return eye(new Chess(fen), new Set(good)).find(({ uci }) => good.includes(uci))?.uci || lines[0].uci;
}

// The tree as movetext, a variation for every branch but the first.
export function movetext(root) {
  const label = (ply) => `${(ply >> 1) + 1}${ply % 2 ? "..." : "."}`;
  const line = (branch, ply) => {
    const own = [branch.reply, branch.answer].filter(Boolean).map(({ san }, i) => `${label(ply + i)} ${san}`), next = ply + own.length, [first, ...rest] = branch.kids.filter(({ reply }) => reply);
    if (!first) return own;
    const [head, ...tail] = line(first, next);
    return [...own, head, ...rest.flatMap((kid) => ["(", ...line(kid, next), ")"]), ...tail];
  };
  return line(root, 0);
}
