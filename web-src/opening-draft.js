import { Chess } from "chess.js";
import { START_FEN } from "./core/board-constants.js";
import { OPENINGS, STARTERS } from "./openings.js";

// A repertoire before it exists: the moves put in so far, the openings they can
// still become, and what it is called. opening-start.js draws it.

const CHOICES = 6;
// White's first move: a name until there is a better one, and none for Black.
const PASSING = new Set(["King's Pawn", "Queen's Pawn"]);
export const positionOf = (fen) => fen.split(" ").slice(0, 3).join(" ");

// Every named line played out once: the positions it passes through, and the
// name each position carries.
let book = null;
export function openingBook() {
  if (book) return book;
  const names = new Map();
  const entries = OPENINGS.map((opening) => {
    const chess = new Chess();
    const at = [positionOf(START_FEN)];
    const ucis = [];
    for (const san of opening.line) {
      const move = chess.move(san);
      at.push(positionOf(chess.fen()));
      ucis.push(move.from + move.to + (move.promotion || ""));
    }
    if (!names.has(at.at(-1))) names.set(at.at(-1), opening.name);
    return { ...opening, at, ucis };
  });
  book = { entries, names };
  return book;
}

// How many of the named openings a position leads to, its own included.
const linesFrom = (position) => openingBook().entries.filter(({ at }) => at.includes(position)).length;

// The openings within reach of a position: the nearest named ones, at most one
// per next move until every next move has had its turn.
export function continuations(position) {
  const { entries, names } = openingBook();
  const here = names.get(position);
  const seen = new Set([here]);
  const reach = [];
  for (const entry of entries) {
    const from = entry.at.indexOf(position);
    if (from < 0 || from === entry.at.length - 1 || seen.has(entry.name)) continue;
    // Something named on the way is offered first; this one comes after it.
    if (entry.at.slice(from + 1, -1).some((p) => names.has(p) && names.get(p) !== here && names.get(p) !== entry.name)) continue;
    seen.add(entry.name);
    reach.push({ name: entry.name, sans: entry.line.slice(from), ucis: entry.ucis.slice(from), lines: linesFrom(entry.at.at(-1)) });
  }
  const first = new Set();
  const lead = reach.filter(({ ucis: [uci] }) => !first.has(uci) && first.add(uci));
  return [...lead, ...reach.filter((entry) => !lead.includes(entry))].slice(0, CHOICES);
}

const starters = (side) => STARTERS[side].map(({ name, line }) => {
  const { at, ucis } = openingBook().entries.find((it) => it.name === name && it.line === line);
  return { name, sans: line, ucis, lines: linesFrom(at.at(-1)) };
});

// "3… Nf6 4. d3": moves as they are written, the first of them at `ply`.
export const written = (sans, ply = 0) => sans.map((san, i) => ((ply + i) % 2 ? (i ? san : `${((ply + i) >> 1) + 1}… ${san}`) : `${((ply + i) >> 1) + 1}. ${san}`)).join(" ");

// The position after each move, the start first: { fen, uci }.
function walk(sans) {
  const chess = new Chess();
  return [{ fen: chess.fen(), uci: null }, ...sans.map((san) => {
    const move = chess.move(san);
    return { fen: chess.fen(), uci: move.from + move.to };
  })];
}

// Each step is what was on screen: the moves, the openings offered at `base`, and
// the one of them the moves are. Taking back is the step before.
export function createDraft(side) {
  let steps = [];
  const now = () => steps.at(-1);
  const fill = (sans) => ({ sans, path: walk(sans) });

  // What the moves lead to. Where the book has nothing further, the openings they
  // came from stay, so the list is never empty and never names another position.
  function offer(sans) {
    const step = fill(sans), rows = sans.length ? continuations(positionOf(step.path.at(-1).fen)) : starters(side);
    if (rows.length) return { ...step, base: sans.length, rows, picked: -1 };
    const { base, rows: kept } = now(), run = sans.slice(base).join(" ");
    return { ...step, base, rows: kept, picked: kept.findIndex((row) => row.sans.join(" ") === run) };
  }
  const draft = {
    get side() { return side; },
    get step() { return now(); },
    get begun() { return steps.length > 1; },
    // Named after the last opening the player went into themselves; the other side's
    // choices only name it until then.
    get name() {
      let own = "", any = "";
      now().path.forEach(({ fen }, ply) => {
        const name = openingBook().names.get(positionOf(fen));
        if (!name || (side === "black" && PASSING.has(name))) return;
        any = name;
        if ((ply % 2 === 1) === (side === "white") && !PASSING.has(name)) own = name;
      });
      return own || any;
    },
    turn(next) {
      side = next;
      if (!draft.begun) steps = [offer([])];
    },
    // The row's whole line goes in; grow() then asks what comes after it.
    pick(i) {
      const { sans, base, rows, picked } = now();
      if (picked >= 0) steps.pop();
      steps.push({ ...fill([...sans.slice(0, base), ...rows[i].sans]), base, rows, picked: i });
    },
    grow() {
      const step = offer(now().sans), grown = step.base > now().base;
      if (grown) steps[steps.length - 1] = step;
      return grown;
    },
    // A move on the board, which shows the first `at` moves.
    play(uci, at = now().sans.length) {
      const chess = new Chess(now().path[at].fen);
      let move;
      try { move = chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] }); } catch { return false; }
      steps.push(offer([...now().sans.slice(0, at), move.san]));
      return true;
    },
    back() { if (draft.begun) steps.pop(); },
    // The moves of a draft left earlier, a step each.
    load(sans) { sans.forEach((_, i) => steps.push(offer(sans.slice(0, i + 1)))); },
  };
  steps = [offer([])];
  return draft;
}
