import "./games-reel.css";
import "./games-takeover.css";
import { Chess } from "chess.js";
import { html } from "../../html.js";
import { pieceSvg } from "../../board/ui.js";
import { playSound } from "../../core/sound.js";
import { localBoardInfo } from "../../chess-local.js";
import { createFinale } from "./finale.js";
import { createWalk, menOf, spotAt } from "./men.js";
import { centerOf, pickReply } from "./position-marks.js";
import { answersTo } from "./sparring.js";
import { createTaken } from "./taken.js";
import { inOut, lerp, out, stillMotion, svgEl } from "./stage.js";

// Prototype (?demo=games-takeover): Games' first screen as a famous game you
// can take over. It plays by itself; pick up any white piece and the game waits
// for you. Play the master's move and it goes on; play your own and the game
// is yours from there: the reel forks, the other side answers, and the line
// under the board says where you left the master.

const GAMES = [
  ["Opera Game", "Morphy", "1858", "e4 e5 Nf3 d6 d4 Bg4 dxe5 Bxf3 Qxf3 dxe5 Bc4 Nf6 Qb3 Qe7 Nc3 c6 Bg5 b5 Nxb5 cxb5 Bxb5+ Nbd7 O-O-O Rd8 Rxd7 Rxd7 Rd1 Qe6 Bxd7+ Nxd7 Qb8+ Nxb8 Rd8#"],
  ["Immortal Game", "Anderssen", "1851", "e4 e5 f4 exf4 Bc4 Qh4+ Kf1 b5 Bxb5 Nf6 Nf3 Qh6 d3 Nh5 Nh4 Qg5 Nf5 c6 g4 Nf6 Rg1 cxb5 h4 Qg6 h5 Qg5 Qf3 Ng8 Bxf4 Qf6 Nc3 Bc5 Nd5 Qxb2 Bd6 Bxg1 e5 Qxa1+ Ke2 Na6 Nxg7+ Kd8 Qf6+ Nxf6 Be7#"],
  ["Evergreen Game", "Anderssen", "1852", "e4 e5 Nf3 Nc6 Bc4 Bc5 b4 Bxb4 c3 Ba5 d4 exd4 O-O d3 Qb3 Qf6 e5 Qg6 Re1 Nge7 Ba3 b5 Qxb5 Rb8 Qa4 Bb6 Nbd2 Bb7 Ne4 Qf5 Bxd3 Qh5 Nf6+ gxf6 exf6 Rg8 Rad1 Qxf3 Rxe7+ Nxe7 Qxd7+ Kxd7 Bf5+ Ke8 Bd7+ Kf8 Bxe7#"],
];
const STEP_MS = 760;
const FALL = 4;
const HOME_MS = 1500;
const WAIT_MS = 2600; // a piece picked up and put back: the game waits this long

export function mountShow({ board, clock, stack, line, title, tell }) {
  const paths = svgEl("svg", { class: "reel-path", viewBox: "0 0 8 8", "aria-hidden": "true" });
  const layer = document.createElement("div");
  layer.className = "reel-men";
  stack.classList.add("is-reel");
  stack.append(paths, layer);
  line.insertAdjacentHTML("beforebegin", html`<div class="reel"><input type="range" min="0" step="0.01" aria-label="Move" /><span class="reel-fork" hidden></span><span class="reel-own" hidden></span></div>`);
  line.insertAdjacentHTML("beforeend", html`<span class="reel-by"></span>`);
  const reel = line.previousElementSibling, slider = reel.querySelector("input"), by = line.querySelector(".reel-by");
  const forkMark = reel.querySelector(".reel-fork"), ownBar = reel.querySelector(".reel-own");
  const finale = createFinale({ board, clock }), showTaken = createTaken({ board, line, clock }), walk = createWalk({ board, clock });
  let at = 0, game, sans, length, time = 0, shown = -1, held = 900, home = 0, focus = null, slots = null, net = null;
  let paused = 0; // ms left before a picked-up game starts again; Infinity while a piece is in hand
  let own = null; // the visitor's game once it has left the master's: { chess, fork }
  let ticket = 0;

  function load() {
    const [name, who, year, moves] = GAMES[at];
    game = menOf(moves);
    sans = moves.split(" ");
    length = game.fens.length - 1;
    title(name);
    by.textContent = `${who}, ${year}`;
    slider.max = String(length);
    layer.innerHTML = html`${game.men.map(({ piece }) => html`<span class="reel-man">${pieceSvg(piece)}</span>`)}`;
    game.men.forEach((man, i) => { man.el = layer.children[i]; });
    finale.clear();
    net = game.king && finale.netFor(game.chess);
    time = home = 0;
    shown = -1;
  }

  function measure() {
    const box = stack.getBoundingClientRect(), strip = reel.getBoundingClientRect(), square = box.width / 8;
    if (!square) return;
    slots = { x: (strip.left - box.left) / square, y: (strip.top - box.top) / square, w: strip.width / square, h: strip.height / square };
    if (!own) paint();
  }

  // The ply the visitor may take over at: White to move, at or just after now.
  const whiteAt = (t) => { const ply = Math.min(length, Math.round(t)); return ply % 2 ? Math.min(length - 1, ply + 1) : ply; };

  function paint() {
    const ply = Math.min(length, Math.ceil(time)), playing = Math.min(length, time), still = paused > 0;
    if (ply !== shown || still !== stack.classList.contains("is-held")) {
      const free = still && ply % 2 === 0 && ply < length;
      board.setPosition({ fen: game.fens[ply], lastMove: home ? null : game.lasts[ply], back: true, legalMoves: free ? localBoardInfo(game.fens[ply]).legal_moves : [] });
      shown = ply;
      stack.classList.toggle("is-held", still);
    }
    game.men.forEach((man, i) => {
      const spot = spotAt(man, time), white = man.piece < "a";
      let { x, y } = spot, size = 1, turn = 0;
      if (spot.fallen && slots) {
        const k = inOut(spot.fallen), lift = Math.sin(Math.PI * k) * 0.5;
        const slot = { x: slots.x + slots.w * Math.min(0.985, (man.fell + 1) / length), y: slots.y + slots.h * (white ? 0.29 : 0.71) };
        x = lerp(x, slot.x, k);
        y = lerp(y, slot.y, k) - lift;
        size = lerp(1, slots.h * 0.68, k);
        turn = (white ? -1 : 1) * 24 * Math.sin(Math.PI * k);
      }
      if (man === game.king) turn = 82 * out(Math.max(0, Math.min(1, (time - length - 1.5) / 0.7)));
      if (home) {
        const to = centerOf(man.start), k = inOut(Math.max(0, Math.min(1, home * 1.35 - (i % 8) * 0.05)));
        x = lerp(x, to.x, k);
        y = lerp(y, to.y, k);
        size = lerp(size, 1, k);
        turn *= 1 - k;
      }
      man.el.style.transform = `translate(${(x - 0.5) * 100}%, ${(y - 0.5) * 100}%) scale(${size}) rotate(${turn}deg)`;
      man.el.style.zIndex = spot.moving || (spot.fallen && spot.fallen < 1) ? 2 : 1;
      man.el.style.opacity = focus && focus !== man ? 0.3 : 1;
    });
    net?.(home ? 0 : (time - length) / 1.5);
    slider.value = String(playing);
    reel.style.setProperty("--at", home ? 1 - inOut(home) : playing / length);
  }

  function trace(man) {
    if (man === focus) return;
    focus = man;
    paths.innerHTML = "";
    if (man) {
      const spots = [man.start, ...man.stops.map(({ square }) => square)].map(centerOf);
      svgEl("polyline", { points: spots.map(({ x, y }) => `${x},${y}`).join(" ") }, paths);
      for (const { x, y } of spots) svgEl("circle", { cx: x, cy: y, r: 0.08 }, paths);
    }
    paint();
  }

  // ----- The master's game ----------------------------------------------------

  const seek = (next) => {
    if (own) rejoin();
    const before = Math.floor(Math.min(length, time) + 0.4);
    time = Math.max(0, Math.min(length, next));
    home = 0;
    paused = 0;
    held = time === length ? 200 : 1500;
    const ply = Math.floor(time + 0.4);
    if (ply !== before && ply) playSound(game.men.some(({ fell }) => fell === ply - 1) ? "capture" : "move");
    trace(null);
    paint();
  };
  slider.addEventListener("input", () => seek(Number(slider.value)));

  // A hand on the board stops the game at White's turn, with the real pieces.
  board.board.addEventListener("pointerdown", () => {
    if (own || home) return;
    if (!paused) {
      time = whiteAt(time);
      trace(null);
    }
    paused = Infinity;
    paint();
  }, true);
  for (const name of ["pointerup", "pointercancel"]) addEventListener(name, () => { if (!own && paused === Infinity) paused = WAIT_MS; });
  board.board.addEventListener("pointermove", (event) => {
    const square = event.target.closest?.("[data-square]")?.dataset.square;
    if (event.pointerType === "touch" || home || own || paused || !square) return;
    const spot = centerOf(square);
    trace(game.men.find((man) => {
      const now = spotAt(man, time);
      return !now.fallen && Math.hypot(now.x - spot.x, now.y - spot.y) < 0.5;
    }) || null);
  });
  board.board.addEventListener("pointerleave", () => trace(null));

  // ----- Taking over ------------------------------------------------------------

  function play(uci) {
    if (own) return void move(uci);
    const ply = Math.min(length, Math.round(time)), master = game.lasts[ply + 1];
    if (uci === master || uci.slice(0, 4) === master) {
      // The master's move: the game goes on from it.
      paused = 0;
      held = 500;
      time = ply + 1;
      shown = -1;
      paint();
      return;
    }
    fork(ply, uci);
  }

  function fork(ply, uci) {
    const chess = new Chess();
    for (const san of sans.slice(0, ply)) chess.move(san);
    own = { chess, fork: ply, master: game.lasts[ply + 1] };
    paused = 0;
    stack.classList.remove("is-reel", "is-held");
    layer.hidden = paths.hidden = true;
    const [, who] = GAMES[at];
    by.textContent = `Left ${who} at move ${(ply >> 1) + 1}`;
    by.classList.add("is-yours");
    reel.classList.add("is-forked");
    reel.style.setProperty("--fork", ply / length);
    reel.style.setProperty("--at", ply / length);
    forkMark.hidden = ownBar.hidden = false;
    move(uci);
  }

  function show(lastMove = null, { carried = false, back = false } = {}) {
    const { chess } = own, fen = chess.fen();
    board.setPosition({ fen, lastMove, carried, back, legalMoves: chess.turn() === "w" && !chess.isGameOver() ? localBoardInfo(fen).legal_moves : [] });
    tell(chess);
    showTaken(chess);
    const yours = chess.history().length - own.fork;
    ownBar.style.setProperty("--own", Math.min(1 - own.fork / length, yours / length));
    if (chess.isCheckmate()) void finale.mate(chess, { won: chess.turn() === "b" }).catch(() => {});
    else if (chess.isCheck()) void finale.check(chess.board().flat().find((man) => man?.type === "k" && man.color === chess.turn()).square);
  }

  async function move(uci) {
    const { chess } = own, mine = ++ticket;
    chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
    show(uci);
    // The master's move, faint, where yours went instead.
    if (chess.history().length === own.fork + 1) {
      board.setBranchArrows([own.master]);
      void clock.wait(2200).then(() => { if (own && mine === ticket) board.setBranchArrows([]); });
    }
    if (chess.isGameOver()) return;
    await clock.wait(360);
    const replies = await answersTo(chess.fen());
    if (mine !== ticket || !own || chess.turn() !== "b") return;
    const reply = pickReply(replies).uci;
    chess.move({ from: reply.slice(0, 2), to: reply.slice(2, 4), promotion: reply[4] });
    show(reply, { carried: true });
  }

  // Back to the master's game, at the move where the visitor left it.
  function rejoin(ply = own?.fork ?? 0) {
    ticket += 1;
    own = null;
    finale.clear();
    board.setBranchArrows([]);
    stack.classList.add("is-reel");
    layer.hidden = paths.hidden = false;
    reel.classList.remove("is-forked");
    forkMark.hidden = ownBar.hidden = true;
    by.classList.remove("is-yours");
    const [name, who, year] = GAMES[at];
    title(name);
    by.textContent = `${who}, ${year}`;
    line.querySelector(".first-turns").hidden = true;
    line.querySelector(".taken")?.replaceChildren();
    time = ply;
    shown = -1;
    paused = WAIT_MS;
    paint();
  }

  function undo() {
    if (!own) return;
    const { chess } = own, plies = chess.turn() === "w" ? 2 : 1, left = chess.history().length - plies;
    if (left <= own.fork) return rejoin();
    ticket += 1;
    void walk(chess, plies, () => {
      finale.clear();
      for (let i = 0; i < plies; i++) chess.undo();
      const last = chess.history({ verbose: true }).at(-1);
      show(last ? last.from + last.to : null, { back: true });
    });
  }

  load();
  if (stillMotion()) time = length + FALL;
  const sized = new ResizeObserver(measure);
  sized.observe(stack);
  sized.observe(reel);
  measure();
  let last = null;
  clock.every((now) => {
    const passed = now - (last ?? now);
    last = now;
    if (own || focus || stillMotion()) return true;
    if (paused) {
      if (paused !== Infinity) paused = Math.max(0, paused - passed);
      if (!paused) paint();
      return true;
    }
    if (held > 0) { held -= passed; return true; }
    if (home) {
      home += passed / HOME_MS;
      if (home >= 1) {
        at = (at + 1) % GAMES.length;
        load();
        held = 900;
      }
    } else {
      time = Math.min(length + FALL, time + passed / STEP_MS);
      if (time === length + FALL) { home = 0.001; shown = -1; held = 1200; }
    }
    paint();
    return true;
  });
  return { play, undo, again: () => rejoin(0) };
}
