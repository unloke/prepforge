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
    Open Center: d4 exd4 O-O
     > Nf6
      * Clear the Way: cxd4 d5 exd5 Nxd5 Ba3 Nce7 Nbd2 Bxd2 Qxd2 a5 Rfe1 Be6 Bxe7
      * King Hunt: e5 d5 exf6 dxc4 Re1+ Kf8 Ba3+ Kg8 Nxd4 Qxd4 Re8#
      * Gift Pawns: Ba3 dxc3 Qb3 Nxe4 Bxf7#
    Castle First: O-O Nf6 d4
     > d6
      * Double Attack: Qa4 a6 Bd5 Nxd5 exd5 O-O dxc6
      * Queen Trap: dxe5 dxe5 Qb3 Qe7 Ba3 b5 Bxe7 bxc4 Qxc4
  Giuoco Piano: c3 Nf6 d4 exd4 cxd4
   > Bb6
    * Pawn Roller: d5 Ne7 e5 Ne4 d6 Nxf2 Qb3 Kf8 dxe7+ Kg8 Bxf7#
    * Center Break: e5 Ne4 Bd5 f5 Nc3 a5 Bxe4 fxe4 Bg5 O-O Bxd8
 > Nf6
  Knight Attack: Ng5 d5 exd5
   > Nxd5
    Fried Liver: Nxf7 Kxf7 Qf3+ Ke6 Nc3
     > Nb4
      * King Hunt: O-O Bc5 a3 b5 Bb3 c6 axb4
      * Pin and Win: Bb3 Be7 a3 Kd7 axb4
    Lolli Attack: d4
     > Be6
      * Open File: O-O Qe7 Nxe6 Qxe6 dxe5 Rd8 Re1 Qd7 Nd2 Be7 Nf3 Ndb4 Bxf7+ Kxf7 Qxd7
      * Break In: Nxe6 fxe6 dxe5 Bb4+ c3 O-O Bxd5 Qxd5 Qxd5 exd5 cxb4 Nxe5 O-O
  Scotch Gambit: d4 exd4 e5
   > Ng8
    * Castle First: O-O Bc5 Ng5 Nh6 Re1 O-O Qd3 Qxg5 Bxg5
    * Knight Leap: Nxd4 Nge7 Nc3 h6 Qh5 Nxd4 Qxf7#
King's Gambit: e4 e5 f4
 > exf4
  Knight's Gambit: Nf3
   > d6
    Big Center: d4
     > Bg4
      * Fork Trick: Bxf4 g6 h3 Be6 Nc3 Ne7 d5 g5 dxe6
      * Queen Raid: h3 Bxf3 Qxf3 Qf6 Qb3 Qxd4 Qxb7 Be7 Bb5+ c6 Bxc6+ Kd8 Qxa8 Nf6 Qxb8#
    Eye on f7: Bc4
     > Nf6
      * Knight Hunt: Nc3 Nh5 d4 c6 O-O a5 Ne2 Na6 Nxf4 Nf6 Ng5 Qb6 Bxf7+
      * Open File: O-O h6 d4 Nxe4 Re1 Qe7 Nfd2 f5 Nc3 Qh4 Ndxe4 Nc6 Nf6+ Kd8 Re8#
  Bishop's Gambit: Bc4 Nf6 Nc3
   > Bc5
    * Slow Squeeze: Nf3 d6 d4 Bb6 Bxf4 c6 e5 Nh5 Bg5 Qd7 exd6
    * Pawn Roller: d4 Bb6 e5 Nc6 exf6 Qxf6 Nd5
 > Bc5
  Knight First: Nf3
   > Nc6
    * Center Fork: fxe5 Nh6 Nc3 d5 Nxd5 Nxe5 d4 O-O dxc5
    * Pawn Roller: c3 Bb6 fxe5 f6 d4 d6 exd6 Be6 d5
  Vienna Style: Nc3 d6 Nf3
   > Bg4
    * Open File: fxe5 Bxf3 Qxf3 Qd7 exd6 Nc6 dxc7 Nge7 Qh5 Bb4 b3 g6 Qg5
    * Chase Away: h3 Bd7 Bc4 a6 fxe5 Nc6 exd6 Na5 Bxf7+ Kxf7 Ne5+ Ke8 Qh5+ g6 Nxg6
London System: d4 d5 Bf4
 > c5
  Poisoned Pawn: e3 Qb6 Nc3
   > cxd4
    * Corner Raid: Nb5 e5 Bxe5 Nf6 Nc7+ Kd8 Nxa8
    * Open File: exd4 e6 Nb5 Qa5+ c3 Kd7 b4 Qb6 Nc7 Bd6 Bxd6
  Jobava Attack: Nc3 Nf6 e3
   > Qb6
    * Knight Raid: Nb5 g5 Nc7+ Kd7 Bb5+ Kd8 Be5 a6 Nxa8
    * Queen Trap: dxc5 Qxb2 Nb5 Nc6 Rb1 Qxa2 Nf3 Qa5+ c3 a6 Nc7+ Kd8 Nxa8
 > Nf6
  Classic London: e3 e6 Nf3 Bd6 Bg3 O-O Bd3
   > Bxg3
    * Greek Gift: hxg3 Nbd7 Ne5 c5 Bxh7+ Nxh7 Nxd7 Bxd7 Qh5 cxd4 Qxh7#
    * Pawn Storm: hxg3 Nbd7 g4 g6 Ne5 a6 Qf3 b5 Qh3 c5 Qh6 cxd4 g5 Re8 gxf6 Bb7 Qg7#
  Jobava Raid: Nc3 c5 e3 Nc6 Nb5
   > e5
    * Pawn Grab: dxe5 Ne4 Qxd5 Qa5+ c3 g5 Qxe4 gxf4 Qxf4
    * Fork on c7: Bxe5 cxd4 Nc7+ Ke7 Bxf6+ Kxf6 Qf3+ Ke5 Qf4#
Queen's Gambit: d4 d5 c4
 > dxc4
  Central Gambit: e4 b5 a4
   > bxa4
    * Quick Strike: Bxc4 Bd7 Nf3 e6 O-O a5 d5 h6 Ne5 Qf6 dxe6
    * Queen Raid: Qxa4+ Nd7 Bxc4 e6 Nf3 Nf6 Qc6 a6 Qxa8
  Win It Back: e3 b5 a4
   > a6
    * Long Diagonal: Qf3 Ra7 axb5 e5 Bxc4 Nc6 Qxf7#
    * Pawn Runner: axb5 Bb7 bxa6 Nf6 a7 Nc6 Bxc4 Nxa7 Qb3 Bxg2 Bxf7+ Kd7 Qe6#
 > e6
  Catalan: Nf3 Nf6 g3
   > b6
    * Long Diagonal: cxd5 Bb4+ Nbd2 Nxd5 e4 Nc6 exd5 Qxd5 a3 Bxd2+ Bxd2 O-O Bg2
    * Outpost: Ne5 Bb7 Qa4+ Nfd7 Bg2 Bd6 cxd5 a6 Nxf7
  Classic Pin: Nc3 Nf6 Bg5
   > dxc4
    * Big Center: e4 Be7 Nf3 O-O Bxc4 Nc6 a3 Nd5 exd5
    * Quiet Trap: Nf3 Bd7 e4 Bb4 Bh4 c5 e5 cxd4 Qxd4 Bxc3+ bxc3 Qa5 exf6
Vienna Game: e4 e5 Nc3
 > Nf6
  Vienna Gambit: f4 exf4 e5 Ng8 Nf3
   > g5
    * Big Center: d4 g4 Bxf4 d5 exd6 cxd6 Qe2+ Be7 Nd2 d5 Bxb8
    * Knight Storm: h4 g4 Ng5 d6 Bc4 Bd7 Bxf7+ Ke7 Nd5#
    * Eye on f7: Bc4 d5 exd6 Bxd6 Qe2+ Be7 Nxg5 Bg4 Bxf7+
  Bishop First: Bc4
   > Nxe4
    * Mate Threat: Qh5 d5 Bxd5 Nd6 Qxe5+ Be7 Qxg7 Rf8 Nf3 Nf5 Qxh7
    * Win It Back: Qe2 Nc5 d4 Ne6 dxe5 d5 Bxd5 Nc6 Be3 Ncd4 Bxd4 Nxd4 Qc4 Be7 Bxf7+ Kd7 e6+ Kd6 Qd5#
 > Nc6
  Queen Raid: Bc4 Bc5 Qg4
   > g6
    * Eye on f7: Qf3 Nf6 Nge2 Nb4 d4 Nxe4 Qxf7#
    * Pawn Storm: Qg3 h5 h4 Nh6 Nd5 b5 d4 Bxd4 Bg5 bxc4 Bxd8
  Hamppe Gambit: f4 exf4 Nf3
   > Nf6
    * Big Center: d4 Bb4 Bd3 Bxc3+ bxc3 O-O O-O b6 Bxf4 Qe8 e5 Nxe5 dxe5
    * Knight Snare: Bc4 Nb4 e5 Qe7 a3 d6 axb4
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
      const [name, moves] = text.replace("* ", "").split(": "), card = { depth, name, sans: moves.split(" "), end: text[0] === "*", plans: [] };
      over.cards.push(card);
      open.push(card);
    }
  }
  return top;
}
export const OPENINGS = read();

// Every position is worked out a card at a time, while nothing else goes on, so a
// visitor who comes back to a prepared line by another way finds it.
const START = new Chess().fen(), left = OPENINGS.map((card) => [START, card]);
export function learn() {
  const next = left.shift();
  if (!next) return;
  const [fen, card] = next, after = fenAfter(fen, card.sans);
  if (!card.plans.length) return;
  byReply.set(positionOf(after), card.plans);
  for (const plan of card.plans) {
    const then = fenAfter(after, [plan.san]);
    byLine.set(positionOf(then), plan.cards);
    left.push(...plan.cards.map((it) => [then, it]));
  }
}
export const cardsAfter = (fen) => byReply.get(positionOf(fen)) || null;
export const lineAfter = (fen) => byLine.get(positionOf(fen)) || null;
