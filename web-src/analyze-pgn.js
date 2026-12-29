import { Chess } from "./chess.js";
import { uciOf } from "./chess-local.js";

const START_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

function isFenLegal(fen) {
  if (!fen || typeof fen !== "string") return false;
  const parts = fen.split(" ");
  if (parts.length !== 6) return false;
  const [placement, side, castling, enPassant, halfmove, fullmove] = parts;
  if (!/^[pnbrqkPNBRQK1-8/]+$/.test(placement)) return false;
  if (!/^[wb]$/.test(side)) return false;
  if (!/^([A-HKQa-hkq]+|-)?$/.test(castling)) return false;
  if (!/^([a-h][36]|-)?$/.test(enPassant)) return false;
  if (!/^\d+$/.test(halfmove) || !/^\d+$/.test(fullmove)) return false;
  try {
    new Chess(fen);
    return true;
  } catch {
    return false;
  }
}

function sideOf(color) {
  return color === "w" ? "white" : "black";
}

export const escapePgnValue = (name) => String(name).replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/[\r\n]+/g, " ");

// The rules below are the server's too (src/prepforge_chess/core/pgn.py):
// tests/fixtures/pgn_cases.json holds both readers to them.
//
// Each annotation as people type it, and its NAG.
const SYMBOLS = {
  "!": 1, "?": 2, "!!": 3, "??": 4, "!?": 5, "?!": 6, "\u25a1": 7, "=": 10, "\u221e": 13,
  "\u2a72": 14, "+=": 14, "+/=": 14, "\u2a71": 15, "=+": 15, "=/+": 15,
  "\u00b1": 16, "+/-": 16, "\u2213": 17, "-/+": 17, "+-": 18, "-+": 19,
  "\u2a00": 22, "\u27f3": 32, "\u2192": 36, "\u2191": 40, "\u21c6": 132, N: 146,
};
const SAN = "[NBRQK]?[a-h]?[1-8]?x?-?[a-h][1-8](?:=?[nbrqNBRQ])?|[O0]-[O0](?:-[O0])?";
const SYMBOL = Object.keys(SYMBOLS).filter((text) => text !== "N").sort((a, b) => b.length - a.length)
  .map((text) => text.replace(/[+?/]/g, "\\$&")).join("|");
const MOVE = new RegExp(`^(${SAN})(?:\\+\\+?|#|mate|ch|e\\.?p\\.?)*?((?:${SYMBOL})*)$`);
const ANNOTATION = new RegExp(SYMBOL, "g");
const ANNOTATIONS = new RegExp(`^(?:N|(?:${SYMBOL})+)$`);
const ASIDE = /^(?:e\.?p\.?|mate|ch|[^\p{L}\p{N}_]*)$/u; // said about a move already read
const NULL_MOVE = /^(?:--|Z0)[+#!?]*$/;
const RESULT = /^(.*?)(1-0|0-1|1\/2(?:-1\/2)?|\*)$/;
const NUMBER = /^\d*\.+|^\d+$/;
const FIGURINES = "\u2654\u2655\u2656\u2657\u2658\u2659\u265a\u265b\u265c\u265d\u265e\u265f";
const spell = (word) => word
  .replace(/[\u2010-\u2014\u2212]/g, "-").replaceAll("\u00bd", "1/2").replaceAll("\u2026", "...")
  .replace(/[\u2654-\u265f]/g, (piece) => ["K", "Q", "R", "B", "N", ""][FIGURINES.indexOf(piece) % 6]);
const VARIANTS = ["", "standard", "chess", "from position",
  "chess960", "chess 960", "fischerandom", "fischer random", "chess960 (fischerandom)"];
const TOKEN = new RegExp([
  String.raw`\[(?<tag>[A-Za-z0-9][\w+#=:-]*)[ \t]+"(?<value>(?:[^"\\\r\n]|\\.)*)"[ \t]*\]`,
  String.raw`^[ \t]*\[(?<tag2>[A-Za-z0-9][\w+#=:-]*)[ \t]+"(?<value2>[^\r\n]*)"\][ \t]*$`,
  String.raw`(?<escape>^%[^\r\n]*|^[ \t]*\[[^\r\n]*\][ \t]*$)`,
  String.raw`(?<comment>\{[^}]*\}|;[^\r\n]*)`,
  String.raw`(?<nag>\$\d+)`,
  String.raw`(?<open>\()|(?<close>\))|(?<unclosed>\{)`,
  String.raw`(?<word>[^\s(){};$]+)`,
].join("|"), "gm");

// The text of each game or study chapter in a PGN, with its headers: a tag after
// movetext, or a tag the game already has, starts the next one, and so does
// anything but a comment after a result.
function readGames(text) {
  const games = [];
  let game = null;
  for (const match of String(text).matchAll(TOKEN)) {
    const { tag = null, tag2, value, value2, escape, comment, open, close, word } = match.groups;
    if (escape) continue;
    const name = tag ?? tag2;
    const next = name ? game && (game.moves || name in game.headers) : game?.done && !comment;
    if (!game || next) {
      if (game) game.end = match.index;
      games.push(game = { start: match.index, end: text.length, headers: {}, tokens: [], depth: 0 });
    }
    if (name) {
      game.headers[name] = (value ?? value2).replace(/\\(["\\])/g, "$1");
      continue;
    }
    game.tokens.push(match.groups);
    if (comment) continue;
    game.moves = true;
    if (open) game.depth++;
    else if (close) game.depth--;
    else if (word && !game.depth && RESULT.test(spell(word))) game.done = true;
  }
  return games;
}

export const splitPgnGames = (text) => readGames(text).map((game) => text.slice(game.start, game.end).trim());

// The first game's header block as a plain object ("[White \"X\"]" -> White: "X").
export const pgnHeaderTags = (text) => readGames(text || "")[0]?.headers || {};

// chess.js reads more spellings than the shared rules allow and a few less.
function playSan(chess, san) {
  const uci = /^[O0]/.test(san) ? san : san.replace("-", "");
  for (const spelling of [uci, uci.replace("x", "")]) {
    try {
      const move = chess.move(spelling);
      if (!move.promotion || /[nbrq]$/i.test(uci)) return move;
      chess.undo(); // it queens when no piece is named
    } catch { /* not a legal move in this spelling */ }
  }
  const [, piece = "", from = "", to] = /^([NBRQK]?)([a-h]?[1-8]?)x?([a-h][1-8])/.exec(uci) || [];
  const rivals = to ? chess.moves({ verbose: true }).filter((move) => move.to === to
    && move.piece === (piece || "p").toLowerCase() && [...from].every((part) => move.from.includes(part))) : [];
  throw new Error(new Set(rivals.map((move) => move.from)).size > 1 ? "Ambiguous move" : "Illegal move");
}

function makeMoveNode(move, parent) {
  const fenBefore = move.before;
  return {
    san: move.san,
    uci: uciOf(move),
    fenBefore,
    fenAfter: move.after,
    moveNumber: Number(fenBefore.split(" ")[5]),
    side: sideOf(move.color),
    children: [],
    _parent: parent,
  };
}

function cleanTree(node) {
  delete node._parent;
  for (const child of node.children || []) {
    cleanTree(child);
  }
}

// A bad move or an unreadable word cuts the variation it stands in, named in
// `cut`; in the main line it makes the game unreadable.
function parseMovetext(tokens, initialFen) {
  const root = { san: null, children: [], _parent: null };
  const cut = [];
  const stack = [{ parentNode: root, lastNode: null, chess: new Chess(initialFen) }];
  let skip = 0; // >0 while dropping the rest of a cut variation: its open-paren depth + 1
  let error = null;
  const fail = (problem, word = "") => {
    const [, turn, , , , number] = stack.at(-1).chess.fen().split(" ");
    const at = `${number}.${turn === "w" ? "" : ".."} ${word}`;
    if (stack.length === 1) error = word ? `${problem} ${at}` : problem;
    else {
      cut.push(word ? at : problem);
      skip = 1;
    }
  };
  const annotate = (frame, annotation) => {
    const target = frame.lastNode || (stack.length === 1 ? root : frame);
    (target.annotations ||= []).push(annotation);
  };
  const symbols = (frame, text) => {
    for (const symbol of text === "N" ? [text] : text.match(ANNOTATION) || []) {
      annotate(frame, /^[!?]+$/.test(symbol) ? symbol : `$${SYMBOLS[symbol]}`);
    }
  };
  const read = (frame, word) => {
    const text = spell(word).replace(RESULT, "$1").replace(NUMBER, "");
    if (ANNOTATIONS.test(text)) return symbols(frame, text);
    if (NULL_MOVE.test(text)) return fail("Null moves are not supported:", text);
    const [, san, marks] = MOVE.exec(text) || [];
    if (!san) return ASIDE.test(text) ? null : fail("Unreadable move", word);
    let move;
    try {
      move = playSan(frame.chess, san);
    } catch (err) {
      return fail(err.message, san);
    }
    const node = makeMoveNode(move, frame.lastNode || frame.parentNode);
    if (!frame.lastNode && frame.annotations) node.startingAnnotations = frame.annotations;
    (frame.lastNode || frame.parentNode).children.push(node);
    frame.lastNode = node;
    return symbols(frame, marks);
  };

  for (const { comment, nag, open, close, unclosed, word } of tokens) {
    const frame = stack.at(-1);
    if (skip) {
      if (open) skip++;
      else if (close && !--skip) stack.pop();
    } else if (unclosed) error = "Unclosed comment";
    else if (comment) annotate(frame, comment.startsWith(";") ? comment + "\n" : comment);
    else if (nag) annotate(frame, nag);
    else if (open) {
      const { lastNode } = frame;
      stack.push({ parentNode: lastNode?._parent, lastNode: null, chess: lastNode ? new Chess(lastNode.fenBefore) : frame.chess });
      if (!lastNode) fail("a line with no move before it");
    } else if (close) {
      if (stack.length > 1) stack.pop();
      else fail("Unmatched closing parenthesis");
    } else read(frame, word);
    if (error) return { ok: false, error };
  }
  if (stack.length > 1) return { ok: false, error: "Unmatched opening parenthesis" };
  cleanTree(root);
  return { ok: true, root, cut };
}

export function parsePgn(pgnText) {
  const games = readGames(pgnText ?? "");
  if (games.length > 1) return { ok: false, multiple: true, error: "Multiple games found." };
  const { headers = {}, tokens = [] } = games[0] || {};
  if (!VARIANTS.includes((headers.Variant || "").toLowerCase())) {
    return { ok: false, headers, error: `unsupported variant: ${headers.Variant}` };
  }
  let initialFen = START_FEN;
  if (Object.hasOwn(headers, "FEN")) {
    // The clocks may be left out.
    const fields = headers.FEN.trim().split(/\s+/);
    initialFen = [...fields, ...["w", "-", "-", "0", "1"].slice(fields.length - 1)].join(" ");
    if (!isFenLegal(initialFen)) return { ok: false, headers, error: "Invalid FEN header." };
  }
  return { ...parseMovetext(tokens, initialFen), headers };
}

function token(node, forceNumber) {
  if (node.side === "white") {
    return `${node.moveNumber}. ${node.san}`;
  }
  return forceNumber ? `${node.moveNumber}... ${node.san}` : node.san;
}

function emit(node, siblings, forceNumber) {
  let s = [...(node.startingAnnotations || []), token(node, forceNumber), ...(node.annotations || [])].join(" ");
  for (const v of siblings) {
    s += " (" + emit(v, [], true) + ")";
  }
  const kids = node.children || [];
  if (kids.length) {
    const main = kids[0];
    const vars = kids.slice(1);
    s += " " + emit(main, vars, siblings.length > 0);
  }
  return s;
}

function copyAnnotations(node, source) {
  for (const key of ["annotations", "startingAnnotations"]) {
    if (source[key]) node[key] = source[key];
  }
  for (const child of node.children || []) {
    const original = source.children?.find(n => n.uci === child.uci);
    if (original) copyAnnotations(child, original);
  }
}

// The last source PGN treeToMovetext copied annotations from, parsed. Analyze
// serializes its tree against the same source on every board step, and re-parsing
// a long game (each move replayed to validate it) was nearly all of that step's
// cost. copyAnnotations only reads the source tree, so one parse serves every call.
let lastSource = null;
function parsedSource(sourcePgn) {
  if (lastSource?.text !== sourcePgn) lastSource = { text: sourcePgn, parsed: parsePgn(sourcePgn) };
  return lastSource.parsed;
}

export function treeToMovetext(root, sourcePgn) {
  if (sourcePgn) {
    const source = parsedSource(sourcePgn);
    if (source.ok) copyAnnotations(root, source.root);
  }
  const top = root.children || [];
  if (top.length === 0) return "";
  return [...(root.annotations || []), emit(top[0], top.slice(1), true)].join(" ");
}
