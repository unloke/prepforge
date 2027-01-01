import "./opening-start.css";
import { Chess } from "chess.js";
import { html } from "./html.js";
import { START_FEN } from "./core/board-constants.js";
import { OPENINGS, STARTERS } from "./openings.js";
import { createOpeningTree } from "./opening-tree.js";

// The first screen of an account with nothing in it: play moves, or pick an
// opening and watch it, then start. The list is always the position's: what it
// is called, and where it can go. The Library shows it beside a board of its
// own; Repertoire shows the same list beside the board it already has.

const STEP_MS = 420;
const CHOICES = 6;
const SIDE_KEY = "prepforge.start_side";
const OWN = "Your own moves";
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

// "3. Nf3" / "3… Nf6": one move, numbered.
const moveLabel = (san, ply) => `${(ply >> 1) + 1}${ply % 2 ? "…" : "."} ${san}`;

export function openingStartHtml({ side, rows, picked, depth = 0, library = false }) {
  const seg = (value, label) => html`<button type="button" class="seg-btn${side === value ? " is-active" : ""}" data-side="${value}" aria-pressed="${side === value}"><span class="color-dot ${value}"></span>${label}</button>`;
  return html`<header class="start-head"><h2 class="start-title" aria-level="1">Play your opening</h2><div class="start-tools"><div class="seg" role="group" aria-label="Your color">${seg("white", "White")}${seg("black", "Black")}</div><button type="button" class="btn icon" data-start="back" aria-label="Take back" title="Take back"${depth ? "" : " disabled"}><svg class="bi" viewBox="0 0 24 24" aria-hidden="true"><path d="M15 6l-6 6 6 6"/></svg></button></div></header><div class="start-list" role="radiogroup" aria-label="Opening">${rows.map((row, i) => html`<button type="button" class="start-row${row.fresh ? " is-new" : ""}" style="--i:${i}" role="radio" aria-checked="${i === picked}" tabindex="${i === picked ? 0 : -1}" data-row="${i}"><span class="start-name">${row.name}</span><span class="start-move">${row.move}</span></button>`)}</div><footer class="start-foot"><button type="button" class="btn primary onward lg" data-start="go" data-testid="start-go">Start</button><button type="button" class="btn lg" data-start="import">Import PGN</button>${library ? html`<button type="button" class="btn lg" data-start="library">Library</button>` : ""}</footer>`;
}

// `show` draws a position on the board beside the list and `point` its arrows
// (all of them, and the one to stress); a move made there comes back through
// play(uci), and stop() holds the playback while a piece is in hand. `actions` holds one function per button: go({ name,
// color, sans }), import, library. The line plays only while `active()` says its
// page is the one on screen; resume() starts a line that was held back or cut
// short over. What plays before the visitor has asked for anything is not
// `heard`: only their own moves and the line they pick sound.
export function mountOpeningStart(host, { show, point, actions, options = () => ({}), active = () => true, reducedMotion = () => globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches || document.documentElement.dataset.motion === "reduce" }) {
  let side = localStorage.getItem(SIDE_KEY) === "black" ? "black" : "white";
  let game = new Chess(); // the moves played on the board
  let title = ""; // the last name those moves passed through
  let rows = [];
  let picked = 0;
  let timer = 0;
  let left = []; // what the board has still to play of the picked line
  let shown = START_FEN; // the position on the board
  const tree = createOpeningTree(host);

  const stop = () => { clearTimeout(timer); timer = 0; };

  function read({ first = false } = {}) {
    const known = new Set(rows.map((row) => row.name));
    const sans = game.history();
    if (sans.length) {
      const replay = new Chess();
      title = "";
      for (const san of sans) {
        replay.move(san);
        title = openingBook().names.get(positionOf(replay.fen())) || title;
      }
      rows = [{ name: title || OWN, sans: [], ucis: [], move: moveLabel(sans.at(-1), sans.length - 1) },
        ...continuations(positionOf(game.fen())).map((row) => ({ ...row, move: moveLabel(row.sans[0], sans.length) }))];
      picked = 0;
    } else {
      title = "";
      const starters = STARTERS[side].map(({ name, line }) => {
        const entry = openingBook().entries.find((it) => it.name === name && it.line === line);
        return { name, sans: line, ucis: entry.ucis, lines: linesFrom(entry.at.at(-1)), move: moveLabel(line[0], 0) };
      }), own = { name: OWN, sans: [], ucis: [], move: "" };
      // A player with repertoires starts from their own moves; a first one from an example.
      rows = options().library ? [own, ...starters] : [...starters, own];
      picked = first ? 0 : rows.indexOf(own);
    }
    for (const row of rows) row.fresh = !known.has(row.name);
  }

  // The board plays the picked line out from the position the player reached;
  // the arrows are the first moves of the others.
  function draw({ heard = true, landed = false } = {}) {
    stop();
    const { sans } = rows[picked];
    left = [...sans];
    const put = (position) => {
      shown = position.fen;
      show({ ...position, side, heard });
    };
    const line = new Chess(game.fen());
    const arrows = rows.filter((row) => row.ucis.length).map((row) => row.ucis[0]);
    const lastPlayed = game.history({ verbose: true }).at(-1);
    put({ fen: game.fen(), lastMove: lastPlayed ? lastPlayed.from + lastPlayed.to : null, back: !landed });
    point(sans.length ? [] : arrows);
    if (!sans.length || !active()) return;
    const step = () => {
      const move = line.move(left.shift());
      put({ fen: line.fen(), lastMove: move.from + move.to });
    };
    if (reducedMotion()) while (left.length) step();
    else (function next() { timer = setTimeout(() => { step(); if (left.length) next(); }, STEP_MS); })();
  }

  function paint({ focus = "" } = {}) {
    host.innerHTML = openingStartHtml({ side, rows, picked, depth: game.history().length, ...options() });
    if (focus) host.querySelector(focus)?.focus();
    tree.paint(rows, picked, rows.some((row) => row.fresh));
    for (const row of rows) row.fresh = false;
  }

  function pick(index) {
    picked = index;
    paint({ focus: '[aria-checked="true"]' });
    draw();
  }

  function play(uci) {
    stop();
    // What the board shows of the picked line, part way or whole, was played too.
    for (const san of rows[picked].sans) {
      if (game.fen() === shown) break;
      game.move(san);
    }
    try {
      game.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
    } catch {
      return;
    }
    read();
    paint();
    draw({ landed: true });
  }

  host.addEventListener("click", (event) => {
    const row = event.target.closest("[data-row]");
    if (row) return pick(Number(row.dataset.row));
    const next = event.target.closest("[data-side]")?.dataset.side;
    if (next) {
      side = next;
      localStorage.setItem(SIDE_KEY, side);
      if (!game.history().length) read({ first: true });
      paint({ focus: `[data-side="${side}"]` });
      return draw();
    }
    const act = event.target.closest("[data-start]")?.dataset.start;
    if (act === "back") {
      game.undo();
      read();
      paint({ focus: game.history().length ? '[data-start="back"]' : '[aria-checked="true"]' });
      return draw();
    }
    if (act === "go") {
      const { name, sans } = rows[picked];
      return actions.go({ name: name === OWN ? "" : name, color: side, sans: [...game.history(), ...sans] });
    }
    if (act) actions[act]?.();
  });
  // Pointing at a row points at its move on the board.
  const hint = (event) => {
    if (rows[picked].sans.length) return;
    const uci = event.type === "pointerover" ? rows[event.target.closest("[data-row]")?.dataset.row]?.ucis[0] : null;
    point(rows.filter((row) => row.ucis.length).map((row) => row.ucis[0]), uci);
  };
  host.addEventListener("pointerover", hint);
  host.addEventListener("pointerleave", hint);
  host.addEventListener("keydown", (event) => {
    const step = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[event.key];
    if (!step || !event.target.closest(".start-list")) return;
    event.preventDefault();
    event.stopPropagation();
    pick((picked + step + rows.length) % rows.length);
  });

  return {
    open() {
      game = new Chess();
      rows = [];
      read({ first: true });
      paint();
      draw({ heard: false });
    },
    play,
    stop,
    get side() { return side; },
    get begun() { return game.history().length > 0; },
    resume() {
      if (left.length && !timer) draw({ heard: false });
    },
  };
}
