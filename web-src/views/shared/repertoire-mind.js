import { Chess } from "chess.js";
import { openingBook, positionOf } from "../../opening-start.js";
import { WORTH, centerOf, gainOn } from "./position-marks.js";
import { decide, eye } from "./scout-mind.js";
import { weigh } from "./sparring.js";

// What happens once a visitor leaves the prepared lines: Stockfish answers as a
// club player would, and finds White's good moves, which become cards named for
// what they are after.

const CLOSE = 0.5, NEXT = 0.9; // pawns that a card may be worse than the best, and the second card where there is only one so good
const MOST = 3;

export const answer = async (fen) => (await decide(fen))?.uci || null;

const TRADE = { p: "Trade Pawns", n: "Trade Pieces", b: "Trade Pieces", r: "Trade Rooks", q: "Trade Queens" };
const WIN = { p: "Win a Pawn", n: "Win a Piece", b: "Win a Piece", r: "Win a Rook", q: "Win the Queen" };
const HUNT = { n: "Chase the Knight", b: "Chase the Bishop", r: "Chase the Rook", q: "Chase the Queen" };
const open = (chess, file) => ![1, 2, 3, 4, 5, 6, 7, 8].some((rank) => { const man = chess.get(file + rank); return man?.type === "p" && man.color === "w"; });

// The idea of a move, in a few words.
export function ideaOf(fen, san) {
  const chess = new Chess(fen), before = new Chess(fen), move = chess.move(san), { to, piece, captured } = move, { x, y } = centerOf(to);
  const book = openingBook().names.get(positionOf(chess.fen()));
  if (book && !/Defen[cs]e|Game|Pawn|Opening|System/.test(book)) return book;
  if (chess.isCheckmate()) return "Checkmate";
  if (move.isKingsideCastle()) return "King to Safety";
  if (move.isQueensideCastle()) return "Castle and Attack";
  if (move.promotion) return "New Queen";
  if (captured) return gainOn(before, to, "w") >= (captured === "p" ? 1 : 2) ? WIN[captured] : TRADE[captured];
  if (chess.isCheck()) return "Check First";
  const prey = chess.board().flat().filter((man) => man?.color === "b" && man.type !== "k" && man.type !== "p" && chess.attackers(man.square, "w").includes(to) && (WORTH[man.type] > WORTH[piece] || !chess.attackers(man.square, "b").length));
  if (prey.length) return HUNT[prey.sort((a, b) => WORTH[b.type] - WORTH[a.type])[0].type];
  if (piece !== "p" && chess.attackers("f7", "w").includes(to) && ["p", "k"].includes(chess.get("f7")?.type)) return "Eye on f7";
  if (piece === "p") return /[de]/.test(to[0]) ? (y < 4 ? "Break Through" : "Big Center") : /[cf]/.test(to[0]) ? (y < 5 ? "Hit the Center" : "Hold the Center") : /[ah]/.test(to[0]) && y < 5 ? "Flank Attack" : "Make Room";
  if (piece === "n") return y < 4.5 ? "Knight Outpost" : /[cdef]/.test(to[0]) ? "Guard the Center" : "Knight Tour";
  if (piece === "b") return /[bg]2/.test(to) ? "Long Diagonal" : "Open Diagonal";
  if (piece === "r") return open(chess, to[0]) ? "Open File" : "Rook Lift";
  if (piece === "q") return Math.abs(x - 4) < 2 ? "Queen in the Middle" : "Queen Joins In";
  return "Step Aside";
}

// White's good moves in a position, unlike one another, as cards.
export async function ideas(fen) {
  const lines = await weigh(fen, 8, 11), chess = new Chess(fen), sanOf = new Map(chess.moves({ verbose: true }).map((move) => [move.lan, move.san]));
  const looks = new Map(eye(chess, new Set((lines || []).map(({ uci }) => uci))).map(({ uci, looks: value }) => [uci, value]));
  const all = lines?.length ? lines : [...looks].map(([uci, value]) => ({ uci, score: value / 4 })), top = all[0].score;
  const good = all.filter(({ score }) => score > top - CLOSE), pool = good.length > 1 ? good : all.filter(({ score }) => score > top - NEXT);
  const cards = [];
  for (const { uci } of [pool[0], ...pool.slice(1).sort((a, b) => (looks.get(b.uci) ?? -9) - (looks.get(a.uci) ?? -9))]) {
    const san = sanOf.get(uci), name = san && ideaOf(fen, san);
    if (!san || cards.some((card) => card.name === name)) continue;
    cards.push({ name, sans: [san] });
    if (cards.length === MOST) break;
  }
  return cards;
}
