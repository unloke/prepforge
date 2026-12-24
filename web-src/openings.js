// The openings the start screen can name, best known first: "moves | name". A
// position is matched, not a move order, so a transposition finds its name too.
const LINES = `
e4 e5 Nf3 Nc6 Bc4 | Italian Game
e4 e5 Nf3 Nc6 Bb5 | Ruy Lopez
e4 e5 Nf3 Nc6 d4 | Scotch Game
d4 d5 c4 | Queen's Gambit
d4 d5 Bf4 | London System
c4 | English Opening
e4 c5 Nf3 d6 d4 cxd4 Nxd4 Nf6 Nc3 a6 | Sicilian Najdorf
e4 c6 d4 d5 | Caro-Kann Defense
e4 e6 d4 d5 | French Defense
d4 Nf6 c4 g6 Nc3 Bg7 | King's Indian Defense
d4 Nf6 c4 e6 Nc3 Bb4 | Nimzo-Indian Defense
d4 d5 c4 c6 | Slav Defense
e4 | King's Pawn
d4 | Queen's Pawn
e4 e5 | Open Game
e4 c5 | Sicilian Defense
d4 d5 | Closed Game
d4 Nf6 | Indian Defense
e4 d5 | Scandinavian Defense
e4 d6 | Pirc Defense
e4 Nf6 | Alekhine's Defense
e4 g6 | Modern Defense
e4 Nc6 | Nimzowitsch Defense
e4 b6 | Owen's Defense
Nf3 | Réti Opening
f4 | Bird's Opening
b3 | Larsen's Opening
g3 | Hungarian Opening
b4 | Polish Opening
Nc3 | Van Geet Opening
g4 | Grob Opening
e3 | Van't Kruijs Opening
d3 | Mieses Opening
c3 | Saragossa Opening
a3 | Anderssen's Opening
e4 e5 f4 | King's Gambit
e4 e5 Nc3 | Vienna Game
e4 e5 Bc4 | Bishop's Opening
e4 e5 d4 exd4 | Center Game
e4 e5 d4 exd4 c3 | Danish Gambit
e4 e5 Qh5 | Wayward Queen Attack
e4 e5 f4 exf4 | King's Gambit Accepted
e4 e5 f4 d5 | Falkbeer Countergambit
e4 e5 f4 Bc5 | King's Gambit Declined
e4 e5 Nc3 Nf6 f4 | Vienna Gambit
e4 e5 Nf3 Nf6 | Petrov's Defense
e4 e5 Nf3 d6 | Philidor Defense
e4 e5 Nf3 f5 | Latvian Gambit
e4 e5 Nf3 d5 | Elephant Gambit
e4 e5 Nf3 f6 | Damiano Defense
e4 e5 Nf3 Nf6 Nxe5 Nc6 | Stafford Gambit
e4 e5 Nf3 Nf6 d4 | Petrov, Steinitz Attack
e4 e5 Nf3 Nc6 Nc3 Nf6 | Four Knights Game
e4 e5 Nf3 Nc6 c3 | Ponziani Opening
e4 e5 Nf3 Nc6 Bc4 Bc5 | Giuoco Piano
e4 e5 Nf3 Nc6 Bc4 Nf6 | Two Knights Defense
e4 e5 Nf3 Nc6 Bc4 Bc5 b4 | Evans Gambit
e4 e5 Nf3 Nc6 Bc4 Bc5 d3 | Giuoco Pianissimo
e4 e5 Nf3 Nc6 Bc4 Nf6 Ng5 | Knight Attack
e4 e5 Nf3 Nc6 Bc4 Nf6 Ng5 d5 exd5 Nxd5 Nxf7 | Fried Liver Attack
e4 e5 Nf3 Nc6 Bc4 Nf6 Ng5 Bc5 | Traxler Counterattack
e4 e5 Nf3 Nc6 Bc4 Nd4 | Blackburne Shilling Gambit
e4 e5 Nf3 Nc6 Bb5 a6 | Morphy Defense
e4 e5 Nf3 Nc6 Bb5 Nf6 | Berlin Defense
e4 e5 Nf3 Nc6 Bb5 d6 | Steinitz Defense
e4 e5 Nf3 Nc6 Bb5 f5 | Schliemann Gambit
e4 e5 Nf3 Nc6 Bb5 Nf6 O-O Nxe4 | Berlin Wall
e4 e5 Nf3 Nc6 Bb5 a6 Bxc6 | Ruy Lopez Exchange
e4 e5 Nf3 Nc6 Bb5 a6 Ba4 Nf6 O-O Nxe4 | Open Ruy Lopez
e4 e5 Nf3 Nc6 Bb5 a6 Ba4 Nf6 O-O Be7 | Closed Ruy Lopez
e4 e5 Nf3 Nc6 Bb5 a6 Ba4 Nf6 O-O Be7 Re1 b5 Bb3 O-O c3 d5 | Marshall Attack
e4 e5 Nf3 Nc6 d4 exd4 Bc4 | Scotch Gambit
e4 e5 Nf3 Nc6 d4 exd4 c3 | Göring Gambit
e4 e5 Nf3 Nc6 d4 exd4 Nxd4 Nf6 | Scotch, Schmidt Variation
e4 e5 Nf3 Nc6 d4 exd4 Nxd4 Bc5 | Scotch, Classical
e4 c5 Nc3 | Closed Sicilian
e4 c5 c3 | Alapin Sicilian
e4 c5 d4 cxd4 c3 | Smith-Morra Gambit
e4 c5 f4 | Grand Prix Attack
e4 c5 b4 | Wing Gambit
e4 c5 Nf3 d6 Bb5+ | Moscow Variation
e4 c5 Nf3 Nc6 Bb5 | Rossolimo Variation
e4 c5 Nf3 d6 d4 cxd4 Nxd4 Nf6 Nc3 g6 | Sicilian Dragon
e4 c5 Nf3 d6 d4 cxd4 Nxd4 Nf6 Nc3 Nc6 | Classical Sicilian
e4 c5 Nf3 d6 d4 cxd4 Nxd4 Nf6 Nc3 e6 | Scheveningen Sicilian
e4 c5 Nf3 d6 d4 cxd4 Nxd4 Nf6 Nc3 g6 Be3 Bg7 f3 | Yugoslav Attack
e4 c5 Nf3 d6 d4 cxd4 Nxd4 Nf6 Nc3 a6 Be3 | Najdorf, English Attack
e4 c5 Nf3 d6 d4 cxd4 Nxd4 Nf6 Nc3 a6 Bg5 | Najdorf, Main Line
e4 c5 Nf3 d6 d4 cxd4 Nxd4 Nf6 Nc3 a6 Bc4 | Najdorf, Fischer Attack
e4 c5 Nf3 d6 d4 cxd4 Nxd4 Nf6 Nc3 a6 Be2 | Najdorf, Opocensky
e4 c5 Nf3 Nc6 d4 cxd4 Nxd4 Nf6 Nc3 e5 | Sveshnikov Sicilian
e4 c5 Nf3 Nc6 d4 cxd4 Nxd4 g6 | Accelerated Dragon
e4 c5 Nf3 e6 d4 cxd4 Nxd4 a6 | Sicilian Kan
e4 c5 Nf3 e6 d4 cxd4 Nxd4 Nc6 | Sicilian Taimanov
e4 c6 | Caro-Kann Defense
e4 c6 d4 d5 e5 | Caro-Kann Advance
e4 c6 d4 d5 exd5 cxd5 | Caro-Kann Exchange
e4 c6 d4 d5 exd5 cxd5 c4 | Panov Attack
e4 c6 d4 d5 f3 | Fantasy Variation
e4 c6 d4 d5 Nc3 dxe4 Nxe4 | Caro-Kann Main Line
e4 c6 d4 d5 Nc3 dxe4 Nxe4 Bf5 | Classical Caro-Kann
e4 c6 d4 d5 Nc3 dxe4 Nxe4 Nd7 | Karpov Variation
e4 c6 Nf3 d5 Nc3 | Caro-Kann Two Knights
e4 e6 | French Defense
e4 e6 d4 d5 e5 | French Advance
e4 e6 d4 d5 exd5 exd5 | French Exchange
e4 e6 d4 d5 Nd2 | Tarrasch Variation
e4 e6 d4 d5 Nc3 Bb4 | Winawer Variation
e4 e6 d4 d5 Nc3 Nf6 | Classical French
e4 e6 d4 d5 Nc3 dxe4 | Rubinstein Variation
e4 e6 d3 | King's Indian Attack
e4 d5 exd5 Qxd5 | Scandinavian Main Line
e4 d5 exd5 Nf6 | Modern Scandinavian
e4 d5 e5 | Scandinavian Advance
e4 d6 d4 Nf6 Nc3 g6 f4 | Austrian Attack
e4 d6 d4 Nf6 Nc3 g6 Nf3 | Classical Pirc
e4 d6 d4 Nf6 Nc3 e5 | Lion Defense
e4 Nf6 e5 Nd5 d4 d6 | Alekhine, Modern
e4 Nf6 e5 Nd5 c4 Nb6 d4 d6 f4 | Four Pawns Attack
d4 d5 c4 e6 | Queen's Gambit Declined
d4 d5 c4 dxc4 | Queen's Gambit Accepted
d4 d5 c4 e5 | Albin Countergambit
d4 d5 c4 Nc6 | Chigorin Defense
d4 d5 c4 c6 Nf3 Nf6 Nc3 e6 | Semi-Slav Defense
d4 d5 c4 c6 Nf3 Nf6 Nc3 dxc4 | Slav Accepted
d4 d5 c4 c6 Nf3 Nf6 Nc3 a6 | Chebanenko Slav
d4 d5 c4 c6 cxd5 cxd5 | Slav Exchange
d4 d5 c4 c6 Nf3 Nf6 Nc3 e6 Bg5 | Botvinnik System
d4 d5 c4 c6 Nf3 Nf6 Nc3 e6 e3 Nbd7 Bd3 dxc4 | Meran Variation
d4 d5 c4 e6 Nc3 c5 | Tarrasch Defense
d4 d5 c4 e6 Nc3 Nf6 cxd5 exd5 | QGD Exchange
d4 d5 c4 e6 Nc3 Nf6 Bg5 Be7 | QGD Orthodox
d4 d5 c4 e6 Nc3 Nf6 Nf3 Bb4 | Ragozin Defense
d4 d5 c4 e6 Nc3 Nf6 Nf3 c5 | Semi-Tarrasch
d4 d5 Nf3 Nf6 Bf4 | London System
d4 d5 e4 | Blackmar-Diemer Gambit
d4 d5 Nc3 Nf6 Bg5 | Veresov Attack
d4 d5 Nc3 Nf6 Bf4 | Jobava London
d4 d5 Nf3 Nf6 e3 | Colle System
d4 d5 e3 Nf6 Bd3 c5 c3 Nc6 f4 | Stonewall Attack
d4 Nf6 c4 e6 g3 | Catalan Opening
d4 Nf6 c4 e6 Nf3 b6 | Queen's Indian Defense
d4 Nf6 c4 e6 Nf3 Bb4+ | Bogo-Indian Defense
d4 Nf6 c4 c5 d5 e6 | Benoni Defense
d4 Nf6 c4 c5 d5 b5 | Benko Gambit
d4 Nf6 c4 e5 | Budapest Gambit
d4 Nf6 c4 d6 | Old Indian Defense
d4 Nf6 c4 g6 Nc3 d5 | Grünfeld Defense
d4 Nf6 c4 g6 Nc3 d5 cxd5 Nxd5 e4 | Grünfeld Exchange
d4 Nf6 Bg5 | Trompowsky Attack
d4 Nf6 Bf4 | London System
d4 Nf6 Nf3 e6 Bg5 | Torre Attack
d4 Nf6 Nf3 g6 Bf4 | London vs King's Indian
d4 Nf6 c4 e6 Nc3 Bb4 e3 | Nimzo, Rubinstein
d4 Nf6 c4 e6 Nc3 Bb4 Qc2 | Nimzo, Classical
d4 Nf6 c4 e6 Nc3 Bb4 a3 | Nimzo, Sämisch
d4 Nf6 c4 e6 Nc3 Bb4 Bg5 | Nimzo, Leningrad
d4 Nf6 c4 g6 Nc3 Bg7 e4 d6 Nf3 O-O Be2 | Classical King's Indian
d4 Nf6 c4 g6 Nc3 Bg7 e4 d6 f3 | Sämisch King's Indian
d4 Nf6 c4 g6 Nc3 Bg7 e4 d6 f4 | KID, Four Pawns Attack
d4 Nf6 c4 g6 Nf3 Bg7 g3 | Fianchetto King's Indian
d4 f5 | Dutch Defense
d4 f5 c4 Nf6 g3 g6 | Leningrad Dutch
d4 f5 c4 Nf6 g3 e6 Bg2 d5 | Stonewall Dutch
d4 f5 c4 Nf6 g3 e6 Bg2 Be7 | Classical Dutch
d4 f5 e4 | Staunton Gambit
d4 e5 | Englund Gambit
d4 c5 | Old Benoni Defense
d4 e6 | Horwitz Defense
d4 g6 | Modern Defense
c4 e5 | Reversed Sicilian
c4 c5 | Symmetrical English
c4 Nf6 | Anglo-Indian Defense
c4 e6 | Agincourt Defense
c4 c6 | English, Caro-Kann
c4 g6 | English, Great Snake
c4 e5 Nc3 Nf6 Nf3 Nc6 | English Four Knights
c4 e5 g3 | English, Bremen System
Nf3 d5 | Réti Opening
Nf3 d5 c4 | Réti Gambit
Nf3 d5 g3 | King's Indian Attack
Nf3 Nf6 | Zukertort Opening
Nf3 c5 | Réti, Sicilian Invitation
f4 e5 | From's Gambit
f4 d5 | Bird's Opening
b3 e5 | Larsen, Modern
b3 d5 | Larsen, Classical
`;

export const OPENINGS = LINES.trim().split("\n").map((row) => {
  const [moves, name] = row.split(" | ");
  return { name, line: moves.split(" ") };
});

// What the start screen offers each side before a move is played.
export const STARTERS = { white: OPENINGS.slice(0, 6), black: OPENINGS.slice(6, 12) };
