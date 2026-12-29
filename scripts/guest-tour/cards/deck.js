// The hand to begin with, and what is held ready for each of Black's usual answers.
const DECK = [
  { name: "Italian Game", line: "e4 e5 Nf3 Nc6 Bc4", ready: { Bc5: { c3: "Giuoco Piano", b4: "Evans Gambit", d3: "Quiet Italian" }, Nf6: { Ng5: "Knight Attack", d4: "Open Italian", d3: "Quiet Italian" } } },
  { name: "King's Gambit", line: "e4 e5 f4", ready: { exf4: { Nf3: "Knight's Gambit", Bc4: "Bishop's Gambit" }, d5: { exd5: "Take the pawn", Nf3: "Knight's Gambit" }, Bc5: { Nf3: "Knight's Gambit", Nc3: "Vienna style" } } },
  { name: "London System", line: "d4 d5 Bf4", ready: { Nf6: { e3: "Classic London", Nc3: "Jobava London", Nf3: "Easy London" }, c5: { e3: "Classic London", Nf3: "Easy London" }, Bf5: { c4: "Strike the centre", e3: "Classic London" } } },
  { name: "Queen's Gambit", line: "d4 d5 c4", ready: { e6: { Nc3: "Full pressure", Nf3: "Solid setup", cxd5: "Exchange line" }, c6: { Nf3: "Solid setup", cxd5: "Exchange line", Nc3: "Full pressure" }, dxc4: { e4: "Big centre", e3: "Win it back" } } },
  { name: "Vienna Game", line: "e4 e5 Nc3", ready: { Nf6: { f4: "Vienna Gambit", Bc4: "Bishop first", g3: "Fianchetto" }, Nc6: { f4: "Vienna Gambit", Bc4: "Bishop first", Nf3: "Four Knights" } } },
];
if (typeof module !== "undefined") module.exports = DECK;
