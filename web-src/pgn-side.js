// The side a PGN was written for. This app's own export and a Lichess study say so in a
// tag. Any other file says it by its shape: a repertoire holds one move of its owner in
// a position and several of the other side's, so the side with fewer choices owns it.

const READ_AT_MOST = 200_000; // characters; enough to see the shape, and quick after every paste

const tag = (pgn, name) => new RegExp(`^\\[${name}\\s+"(white|black)"\\]`, "im").exec(pgn)?.[1].toLowerCase() || null;

export const exportedSide = (pgn) => tag(pgn, "PrepForgeColor");

// Null when neither side has fewer: a single line belongs to either.
export function pgnSide(pgn) {
  const text = String(pgn || "");
  return exportedSide(text) || tag(text, "Orientation") || sideByShape(text.slice(0, READ_AT_MOST));
}

function sideByShape(text) {
  const roots = new Map(); // by the position its games start from
  const choices = { white: 0, black: 0 };
  const position = (side) => ({ side, next: new Map() });
  const start = (fen) => {
    if (!roots.has(fen)) roots.set(fen, position(fen.split(" ")[1] === "b" ? "black" : "white"));
    return roots.get(fen);
  };
  let fen = "", before = null, now = start(""), open = [];
  for (const [token] of text.matchAll(/\{[^}]*\}|;[^\n]*|^\[[^\n]*|[()]|(?:O-O(?:-O)?|0-0(?:-0)?|[KQRBNa-h][a-h1-8x]*[1-8](?:=?[QRBN])?)(?![\w/-])|1-0|0-1|1\/2-1\/2|\*/gm)) {
    const first = token[0];
    if (first === "{" || first === ";") continue;
    if (first === "[") {
      if (/^\[FEN\s/i.test(token)) fen = token.split('"')[1] || "";
      now = start(fen);
      before = null;
      open = [];
    } else if (token === "(") {
      open.push([before, now]);
      now = before || now;
    } else if (token === ")") {
      if (open.length) [before, now] = open.pop();
    } else if (/^(?:1-0|0-1|1\/2|\*)/.test(token)) {
      fen = "";
      now = start("");
      before = null;
      open = [];
    } else {
      const san = token.replaceAll("0", "O");
      if (!now.next.has(san)) {
        if (now.next.size) choices[now.side]++;
        now.next.set(san, position(now.side === "white" ? "black" : "white"));
      }
      before = now;
      now = now.next.get(san);
    }
  }
  if (choices.white === choices.black) return null;
  return choices.white < choices.black ? "white" : "black";
}
