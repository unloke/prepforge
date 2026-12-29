import { Chess } from "chess.js";
import { positionOf } from "../../opening-start.js";

// The prepared openings. A card is a plan: its moves are both sides', the other
// side's between them being those it can hardly do without. Under a card stand
// the replies it is ready for (>), under each reply the cards that answer it. A
// card with a star ends the opening in a won position. Every card was weighed
// with Stockfish.
const LINES = `
Italian Game: e4 e5 Nf3 Nc6 Bc4
 > Bc5
  Evans Gambit: b4 Bxb4 c3
   > Ba5
    Open center: d4 exd4 O-O
     > Nf6
      * Clear the way: cxd4 d5 exd5 Nxd5 Ba3 Nce7 Nbd2 Bxd2 Qxd2 a5 Rfe1 Be6 Bxe7
      * Rook check: e5 d5 exf6 dxc4 Re1+ Kf8 Ba3+ Kg8 Nxd4 gxf6 Qh5 Bb6 Nxc6
    Castle first: O-O Nf6 d4
     > d6
      * Double attack: Qa4 exd4 cxd4 Bd7 Qa3 b6 e5 Ng8 Qb3 Kf8 Bxf7 a6 Bxg8
      * Open files: dxe5
  Giuoco Piano: c3
   > Nf6
    Big center: d4 exd4 cxd4
     > Bb6
      * Steamroller: d5 Ne7 e5 Ne4 d6 Nxf2 Qb3 Kf8 dxe7+ Qxe7 O-O c6 Rxf2
      * Center break: e5 Ne4 Bd5 f5 Nc3 a5 Bxe4 fxe4 Bg5 O-O Bxd8
 > Nf6
  Knight Attack: Ng5 d5 exd5
   > Nxd5
    Fried Liver: Nxf7 Kxf7 Qf3+ Ke6 Nc3
     > Nb4
      * King hunt: O-O Bc5 a3 b5 Bb3 c6 axb4
      * Pin and win: Bb3 Be7 a3 Kd7 axb4
    Lolli Attack: d4
     > Be6
      * Open file: O-O Qe7 Nxe6 Qxe6 dxe5 Rd8 Re1 Qd7 Nd2 Be7 Nf3 Ndb4 Bxf7+
      * Break the shield: Nxe6 fxe6 dxe5 Bb4+ c3 O-O Bxd5 Qxd5 Qxd5 exd5 cxb4 Nxe5 O-O
King's Gambit: e4 e5 f4
 > exf4
  Knight's Gambit: Nf3
   > d6
    Broad center: d4
     > Bg4
      * Quick strike: Bxf4 g6 h3 Be6 Nc3 Ne7 d5 g5 dxe6
      * Queen raid: h3 Bxf3 Qxf3 Qf6 Qb3 Qxd4 Qxb7 Be7 Bb5+ c6 Bxc6+ Kd8 Qxa8
  Bishop's Gambit: Bc4
London System: d4 d5 Bf4
 > c5
  London Triangle: e3
  Jobava Attack: Nc3
Queen's Gambit: d4 d5 c4
 > dxc4
  Central Gambit: e4
  Win it back: e3
Vienna Game: e4 e5 Nc3
 > Nf6
  Vienna Gambit: f4 exf4 e5
  Bishop first: Bc4
`;

const byReply = new Map(), byLine = new Map(); // by position: the replies to a card, and the cards that answer a reply
const fenAfter = (fen, sans) => { const chess = new Chess(fen); for (const san of sans) chess.move(san); return chess.fen(); };

// Lines, by how far they are set in.
function read() {
  const top = [], open = [{ depth: -1, cards: top }];
  for (const line of LINES.split("\n").filter(Boolean)) {
    const depth = line.search(/\S/), text = line.trim();
    while (open.at(-1).depth >= depth) open.pop();
    const over = open.at(-1);
    if (text[0] === ">") {
      const plan = { depth, san: text.slice(2), cards: [] };
      over.plans.push(plan);
      open.push(plan);
    } else {
      const [name, moves] = text.replace("*", "").split(": "), card = { depth, name, sans: moves.split(" "), end: text[0] === "*", plans: [] };
      over.cards.push(card);
      open.push(card);
    }
  }
  return top;
}
export const OPENINGS = read();

// Worked out as far as a game has come.
let known = false;
function index() {
  if (known) return;
  known = true;
  const walk = (fen, card) => {
    const after = fenAfter(fen, card.sans);
    if (card.end) return void byReply.set(positionOf(after), []);
    byReply.set(positionOf(after), card.plans);
    for (const plan of card.plans) {
      const next = fenAfter(after, [plan.san]);
      byLine.set(positionOf(next), plan.cards);
      for (const it of plan.cards) walk(next, it);
    }
  };
  const start = new Chess().fen();
  for (const card of OPENINGS) walk(start, card);
}
export const cardsAfter = (fen) => { index(); const plans = byReply.get(positionOf(fen)); return plans?.length ? plans : null; };
export const lineAfter = (fen) => { index(); return byLine.get(positionOf(fen)) || null; };
