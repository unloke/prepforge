import "./opening-start.css";
import { Chess } from "chess.js";
import { html } from "./html.js";
import { START_FEN } from "./core/board-constants.js";
import { OPENINGS, STARTERS } from "./openings.js";
import { createOpeningTree } from "./opening-tree.js";
import { demoVariant } from "./views/shared/demo-variant.js";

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

const shelfHtml = (shelf) => html`<div class="start-shelf" aria-label="Openings you reached"><span class="start-shelf-head">${shelf.length === 1 ? "1 opening" : `${shelf.length} openings`}</span>${shelf.map(({ name, fresh }) => html`<span class="shelf-book${fresh ? " is-new" : ""}">${name}</span>`)}</div>`;

// Prototype (?demo=library-book): the lines the visitor has played, as a book.
const numbered = (sans) => sans.map((san, i) => (i % 2 ? san : `${(i >> 1) + 1}.${san}`)).join(" ");
const linesHtml = (lines) => html`<div class="start-lines" aria-label="Your lines"><span class="start-lines-head">${lines.length === 1 ? "Your line" : `Your ${lines.length} lines`}</span>${lines.map(({ name, sans, shared, current, fresh }) => html`<div class="book-line${current ? " is-current" : ""}${fresh ? " is-new" : ""}"><span class="book-name">${name || OWN}</span><span class="book-moves"><span class="is-shared">${numbered(sans.slice(0, shared))}</span> ${sans.slice(shared).map((san, i) => { const ply = shared + i; return ply % 2 ? san : `${(ply >> 1) + 1}.${san}`; }).join(" ")}</span></div>`)}</div>`;

export function openingStartHtml({ side, rows, picked, depth = 0, library = false, shelf = null, lines = null }) {
  if (lines?.length) return html`<header class="start-head"><h2 class="start-title">Play your opening</h2><div class="start-tools"><div class="seg" role="group" aria-label="Your color">${["white", "black"].map((value) => html`<button type="button" class="seg-btn${side === value ? " is-active" : ""}" data-side="${value}" aria-pressed="${side === value}"><span class="color-dot ${value}"></span>${value === "white" ? "White" : "Black"}</button>`)}</div><button type="button" class="btn icon" data-start="back" aria-label="Take back" title="Take back"${depth ? "" : " disabled"}><svg class="bi" viewBox="0 0 24 24" aria-hidden="true"><path d="M15 6l-6 6 6 6"/></svg></button></div></header>${linesHtml(lines)}<footer class="start-foot"><button type="button" class="btn primary onward lg" data-start="go" data-testid="start-go">Start</button><button type="button" class="btn lg" data-start="import">Import PGN</button>${library ? html`<button type="button" class="btn lg" data-start="library">Library</button>` : ""}</footer>`;
  const seg = (value, label) => html`<button type="button" class="seg-btn${side === value ? " is-active" : ""}" data-side="${value}" aria-pressed="${side === value}"><span class="color-dot ${value}"></span>${label}</button>`;
  return html`<header class="start-head"><h2 class="start-title">Play your opening</h2><div class="start-tools"><div class="seg" role="group" aria-label="Your color">${seg("white", "White")}${seg("black", "Black")}</div><button type="button" class="btn icon" data-start="back" aria-label="Take back" title="Take back"${depth ? "" : " disabled"}><svg class="bi" viewBox="0 0 24 24" aria-hidden="true"><path d="M15 6l-6 6 6 6"/></svg></button></div></header><div class="start-list" role="radiogroup" aria-label="Opening">${rows.map((row, i) => html`<button type="button" class="start-row${row.fresh ? " is-new" : ""}" style="--i:${i}" role="radio" aria-checked="${i === picked}" tabindex="${i === picked ? 0 : -1}" data-row="${i}"><span class="start-name">${row.name}</span><span class="start-move">${row.move}</span></button>`)}</div>${shelf?.length ? shelfHtml(shelf) : ""}<footer class="start-foot"><button type="button" class="btn primary onward lg" data-start="go" data-testid="start-go">Start</button><button type="button" class="btn lg" data-start="import">Import PGN</button>${library ? html`<button type="button" class="btn lg" data-start="library">Library</button>` : ""}</footer>`;
}

// `show` draws a position on the board beside the list and `point` its arrows
// (all of them, and the one to stress); a move made there comes back through
// play(uci), and stop() holds the playback while a piece is in hand. `actions` holds one function per button: go({ name,
// color, sans }), import, library.
export function mountOpeningStart(host, { show, point, actions, options = () => ({}), reducedMotion = () => globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches || document.documentElement.dataset.motion === "reduce" }) {
  let side = localStorage.getItem(SIDE_KEY) === "black" ? "black" : "white";
  let game = new Chess(); // the moves played on the board
  let title = ""; // the last name those moves passed through
  let rows = [];
  let picked = 0;
  let timer = 0;
  let shown = START_FEN; // the position on the board
  const tree = createOpeningTree(host);
  // Prototype (?demo=library-shelf / library-memory): the other side answers,
  // from the book and then Stockfish, as on Teams. "shelf" keeps every opening
  // the game reached; "memory" points at the move played before in a position.
  const mode = { "library-shelf": "shelf", "library-memory": "memory", "library-book": "book", "library-tome": "tome" }[demoVariant()] || "";
  const versus = !!mode, shelf = [], remembered = new Map(), kept = []; // kept: lines given up by a takeback
  let shownLines = new Set();
  // Prototype (?demo=library-tome): the games written into the book so far.
  const tomeLines = [], contents = [];
  let tome = null, games = 1, inked = 0, chapterShown = "", strayed = false;
  const sanToUci = (fen, san) => { try { return new Chess(fen).move(san).lan; } catch { return null; } };
  // Every line played, the current one last; a line another one continues is
  // not shown on its own.
  function bookLines() {
    const now = game.history(), all = [...kept, now].filter((line) => line.length);
    const longest = all.filter((line, i) => !all.some((other, j) => j !== i && other.length > line.length && line.every((san, k) => other[k] === san)) && all.findIndex((other) => other.join() === line.join()) === i);
    const nameOf = (sans) => { const replay = new Chess(); let name = ""; for (const san of sans) { replay.move(san); name = openingBook().names.get(positionOf(replay.fen())) || name; } return name; };
    const sorted = longest.sort((a, b) => a.join(" ").localeCompare(b.join(" ")));
    return sorted.slice(-5).map((sans, i, list) => {
      const above = list[i - 1] || [];
      let shared = 0;
      while (shared < Math.min(above.length, sans.length) && above[shared] === sans[shared]) shared++;
      const current = sans.length >= now.length && now.every((san, k) => sans[k] === san), key = sans.join(" ");
      return { name: nameOf(sans), sans, shared: shared - (shared % 2 && shared === sans.length ? 0 : 0), current, fresh: !shownLines.has(key.split(" ").slice(0, -1).join(" ")) && !shownLines.has(key) && !current };
    });
  }
  let thinking = 0;
  const mine = () => side[0];
  const lockedAt = (fen) => versus && fen.split(" ")[1] !== mine();
  // Prototype (?demo=library-tree / library-books): the Library's idea drawn
  // over its board until the visitor reaches for a list row or the idea itself.
  const conceptKind = { "library-tree": "tree", "library-books": "books" }[demoVariant()] || "";
  let concept = null;
  const starters = () => STARTERS[side].map(({ name, line }) => {
    const entry = openingBook().entries.find((it) => it.name === name && it.line === line);
    return { name, sans: line, lines: linesFrom(entry.at.at(-1)) };
  });
  async function mountConcept() {
    const stack = host.closest(".start-stage")?.querySelector(".board-stack");
    if (!conceptKind || !stack) return;
    if (concept) return concept.setOpenings(starters());
    const mod = conceptKind === "tree" ? await import("./views/shared/library-tree.js") : await import("./views/shared/library-books.js");
    concept = (mod.mountTree || mod.mountBooks)({ stack, openings: starters(), onPick: (i) => { concept.stage.away(); if (game.history().length) { game = new Chess(); read({ first: true }); } pick(i); } });
  }
  if (conceptKind) host.addEventListener("click", (event) => { if (concept && !event.target.closest("[data-side]")) concept.stage.away(); });

  const put = (position) => {
    shown = position.fen;
    show({ ...position, side, locked: lockedAt(position.fen) });
  };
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
      rows = [...STARTERS[side].map(({ name, line }) => {
        const entry = openingBook().entries.find((it) => it.name === name && it.line === line);
        return { name, sans: line, ucis: entry.ucis, lines: linesFrom(entry.at.at(-1)), move: moveLabel(line[0], 0) };
      }), { name: OWN, sans: [], ucis: [], move: "" }];
      picked = first ? 0 : rows.length - 1;
    }
    for (const row of rows) row.fresh = !known.has(row.name);
    if (mode === "shelf" && title && !shelf.some((book) => book.name === title)) shelf.push({ name: title, fresh: true });
  }

  // The other side's turn: a moment, then its move.
  async function answer() {
    const ticket = ++thinking;
    const [{ answersTo }, { pickReply }] = await Promise.all([import("./views/shared/sparring.js"), import("./views/shared/position-marks.js")]);
    await new Promise((resolve) => { setTimeout(resolve, 420); });
    if (ticket !== thinking || game.turn() === mine() || game.isGameOver()) return;
    const answers = await answersTo(game.fen());
    if (ticket !== thinking || game.turn() === mine() || !answers?.length) return;
    let { uci } = pickReply(answers);
    if (mode === "tome" && tome) {
      // The other side keeps to what the book has written, until, once a game,
      // from its second move on, it tries what the book has not met.
      const was = tome.bookMove(tomeLines, game.history());
      const wasUci = was && sanToUci(game.fen(), was);
      const fresh = answers.filter((it) => it.uci !== wasUci);
      if (wasUci && !strayed && game.history().length >= 2 && fresh.length) { strayed = true; uci = pickReply(fresh).uci; }
      else if (wasUci) uci = wasUci;
    }
    game.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
    read();
    paint();
    draw();
  }
  const answerIfDue = () => { if (versus && game.turn() !== mine() && !game.isGameOver()) void answer(); };

  // The board plays the picked line out from the position the player reached;
  // the arrows are the first moves of the others.
  function draw() {
    stop();
    const { sans } = rows[picked];
    const line = new Chess(game.fen());
    const arrows = rows.filter((row) => row.ucis.length).map((row) => row.ucis[0]);
    const lastPlayed = game.history({ verbose: true }).at(-1);
    put({ fen: game.fen(), lastMove: lastPlayed ? lastPlayed.from + lastPlayed.to : null, back: true });
    const written = mode === "tome" && tome && game.turn() === mine() ? tome.bookMove(tomeLines, game.history()) : null;
    const before = mode === "memory" && !sans.length ? remembered.get(positionOf(game.fen())) : written ? sanToUci(game.fen(), written) : null;
    point(sans.length ? [] : before ? [before] : versus && game.history().length ? [] : arrows, before);
    if (!sans.length) return;
    const left = [...sans];
    // Versus, a picked line is played, not only shown: it joins the game and
    // the other side answers from its end.
    const commit = () => {
      if (!versus) return;
      for (const san of sans) game.move(san);
      read();
      paint();
      draw();
      answerIfDue();
    };
    const step = () => {
      const move = line.move(left.shift());
      put({ fen: line.fen(), lastMove: move.from + move.to });
    };
    if (reducedMotion()) { while (left.length) step(); commit(); }
    else (function next() { timer = setTimeout(() => { step(); if (left.length) next(); else commit(); }, STEP_MS); })();
  }

  function paintTome(focus) {
    const sans = game.history(), read = tome.readBook(tomeLines, sans);
    if (title && !contents.some((it) => it.name === title)) contents.push({ name: title, fresh: true });
    const turning = !!title && title !== chapterShown;
    const fresh = sans.length > inked;
    const forked = fresh && !!read.at(-1)?.others.length;
    const at = contents.findIndex((it) => it.name === title);
    host.innerHTML = tome.tomeHtml({ side, depth: sans.length, chapter: title, chapterNo: at < 0 ? contents.length + 1 : at + 1, contents: contents.map((it) => ({ ...it, now: it.name === title })), read, fresh, turning, games, forked });
    for (const it of contents) it.fresh = false;
    chapterShown = title || chapterShown;
    inked = sans.length;
    if (focus) host.querySelector(focus)?.focus();
  }

  function paint({ focus = "" } = {}) {
    if (mode === "tome" && tome) return paintTome(focus);
    const lines = mode === "book" && game.history().length ? bookLines() : null;
    host.innerHTML = openingStartHtml({ side, rows, picked, depth: game.history().length, shelf: mode === "shelf" ? shelf : null, lines, ...options() });
    if (lines) shownLines = new Set(lines.map(({ sans }) => sans.join(" ")));
    for (const book of shelf) book.fresh = false;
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
    const at = positionOf(game.fen());
    try {
      game.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
    } catch {
      return;
    }
    if (mode === "memory") remembered.set(at, uci);
    thinking += 1;
    read();
    paint();
    draw();
    answerIfDue();
  }

  host.addEventListener("click", (event) => {
    const row = event.target.closest("[data-row]");
    if (row) return pick(Number(row.dataset.row));
    const next = event.target.closest("[data-side]")?.dataset.side;
    if (next) {
      side = next;
      localStorage.setItem(SIDE_KEY, side);
      if (!game.history().length) read({ first: !versus });
      if (concept) void mountConcept();
      paint({ focus: `[data-side="${side}"]` });
      draw();
      return answerIfDue();
    }
    const act = event.target.closest("[data-start]")?.dataset.start;
    if (act === "back") {
      thinking += 1;
      if (mode === "book" && game.history().length) kept.push(game.history());
      if (mode === "tome" && game.history().length) tomeLines.push(game.history());
      game.undo();
      if (versus && game.turn() !== mine() && game.history().length) game.undo();
      read();
      inked = game.history().length;
      paint({ focus: game.history().length ? '[data-start="back"]' : '[aria-checked="true"]' });
      draw();
      return answerIfDue();
    }
    if (act === "again" && mode === "tome") {
      // The same book, a new game: what was played is now written.
      if (game.history().length) tomeLines.push(game.history());
      game = new Chess();
      games += 1;
      inked = 0;
      strayed = false;
      chapterShown = "";
      thinking += 1;
      read();
      paint({ focus: '[data-start="again"]' });
      draw();
      return answerIfDue();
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
    if (versus && game.history().length) return point(uci ? [uci] : [], uci);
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
      if (mode === "tome" && !tome) {
        void import("./views/shared/library-tome.js").then((mod) => { tome = mod; this.open(); });
        return;
      }
      game = new Chess();
      rows = [];
      thinking += 1;
      read({ first: !versus && !options().library });
      paint();
      draw();
      answerIfDue();
      void mountConcept();
    },
    play,
    stop,
  };
}
