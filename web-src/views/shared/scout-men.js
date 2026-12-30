import "./scout-men.css";
import { html } from "../../html.js";
import { pieceSvg } from "../../board/ui.js";
import { menOf } from "./men.js";
import { centerOf } from "./position-marks.js";
import { TAU, createSpring } from "./stage.js";

// The 32 men of a game as bodies on springs. Whatever happens to a man, be it
// moved, taken in the hand, let go, taken or given back, its body goes on from
// where it is drawn at that instant. Distances are in squares, from the middle
// of the man's own square or, in the hand, from the pointer.

const SIZE = 0.86; // of a man to its square; in the hand it is as large as the square
const SPRINGS = { x: [0, 480, 38], y: [0, 480, 38], lift: [0, 420, 38], turn: [0, 420, 34], squash: [0, 700, 22], duck: [0, 260, 30], fear: [0, 200, 24], size: [1, 380, 38], fade: [1, 420, 40], dim: [0, 320, 36] };
const REST = Object.fromEntries(Object.entries(SPRINGS).map(([name, [at]]) => [name, at]));
const RAISED = ["is-aloft", "is-lifted"];
const HOP = 620;
const hopAt = (ms) => (ms < 0 || ms > HOP ? 0 : ms < HOP / 2 ? 0.14 * Math.sin((TAU * ms) / HOP) : 0.07 * Math.sin((TAU * (ms - HOP / 2)) / HOP));

// Black men that are taken lie under the board, or fade where `shelf` is false.
export function createMen({ board, stack, shelf = true }) {
  const men = new Map(); // by their place in the starting line-up
  const lost = []; // the black men taken, in order, as they lie under the board
  const layer = document.createElement("div");
  layer.className = "leaving-men";
  stack.append(layer);
  let hand = null; // the man in the visitor's hand: { ghost, man, x, y }

  const on = (square) => [...men.values()].find((man) => !man.gone && man.square === square);
  const elementOf = (man) => (hand?.man === man ? hand.ghost.querySelector(".piece") : man.gone ? man.el : board.squares.get(man.square).querySelector(".piece:not(.piece-caught)"));
  const make = (id, piece, square) => ({ id, piece, black: piece > "a", square, home: centerOf(square), gone: false, el: null, act: null, soft: false, hop: -Infinity, still: true, ...Object.fromEntries(Object.entries(SPRINGS).map(([name, spring]) => [name, createSpring(...spring)])) });

  // Keeps up with what is in the visitor's hand: a man changes hands where it is.
  function grasp() {
    const { ghost } = board;
    if (hand && hand.ghost !== ghost) {
      const { man, x, y } = follow();
      man.x.at += x - man.home.x;
      man.y.at += y - man.home.y;
      man.size.at /= SIZE;
      man.still = false;
      hand = null;
    }
    const man = ghost && !hand && on(board.dragFrom);
    if (man) {
      const cell = board.squares.get(man.square);
      cell.classList.remove(...RAISED);
      Object.assign(elementOf(man).style, { transform: "", opacity: "" });
      hand = { ghost, man, x: man.home.x, y: man.home.y };
      const { x, y } = follow();
      man.x.at += man.home.x - x;
      man.y.at += man.home.y - y;
      man.size.at *= SIZE;
      man.hop = -Infinity;
    }
    if (hand) follow();
  }
  function follow() {
    const box = board.board.getBoundingClientRect(), [, x, y] = /translate3d\((-?[\d.]+)px, (-?[\d.]+)px/.exec(hand.ghost.style.transform) || [];
    if (x !== undefined && box.width) Object.assign(hand, { x: ((x - box.left) / box.width) * 8, y: ((y - box.top) / box.height) * 8 });
    return hand;
  }

  // Takes up a position of the game, however far from the last.
  function place(chess) {
    grasp();
    const prizes = [...stack.parentElement.querySelectorAll(".taken .piece")], box = board.board.getBoundingClientRect(), taken = [];
    for (const [id, { piece, start, stops, fell }] of menOf(chess.history().join(" ")).men.entries()) {
      const square = stops.at(-1)?.square || start, crown = stops.find((stop) => stop.piece)?.piece, letter = crown ? (piece > "a" ? crown : crown.toUpperCase()) : piece;
      const man = men.get(id) || men.set(id, make(id, letter, square)).get(id);
      if (fell !== null) {
        if (!man.gone) taken.push([fell, man]);
        continue;
      }
      if (man.gone) giveBack(man, prizes, box);
      const home = centerOf(square);
      if (hand?.man !== man) {
        man.x.at += man.home.x - home.x;
        man.y.at += man.home.y - home.y;
      }
      Object.assign(man, { piece: letter, square, home, act: chess.turn() === "b" && square === man.square ? man.act : null, still: false });
    }
    for (const cell of board.squares.values()) cell.classList.remove(...RAISED);
    for (const [, man] of taken.sort(([a], [b]) => a - b)) take(man);
  }
  // A white man fades where it fell; a black one goes under the board.
  function take(man) {
    man.gone = true;
    man.act = null;
    if (man.black && shelf) return void lost.push(man.id);
    layer.insertAdjacentHTML("beforeend", html`<span>${pieceSvg(man.piece)}</span>`);
    const cell = layer.lastChild;
    cell.style.translate = `${(man.home.x - 0.5) * 100}% ${(man.home.y - 0.5) * 100}%`;
    man.el = cell.firstChild;
  }
  function giveBack(man, prizes, box) {
    man.gone = false;
    man.el?.parentElement.remove();
    man.el = null;
    if (!man.black || !shelf) return;
    const prize = prizes[lost.indexOf(man.id)]?.getBoundingClientRect();
    lost.splice(lost.indexOf(man.id), 1);
    for (const name of Object.keys(SPRINGS)) Object.assign(man[name], { at: REST[name], speed: 0 });
    if (!prize || !box.width) return;
    man.x.at = ((prize.left + prize.width / 2 - box.left) / box.width) * 8 - man.home.x;
    man.y.at = ((prize.top + prize.height / 2 - box.top) / box.height) * 8 - man.home.y;
    man.size.at = (prize.width / box.width) * 8 / SIZE;
  }

  // Where a man is drawn, on the board.
  const spotOf = (man) => { const { x, y } = hand?.man === man ? hand : man.home; return { x: x + man.x.at, y: y + man.y.at - man.lift.at }; };
  // The white man drawn at a point though its own square is elsewhere.
  const strayAt = ({ x, y }) => [...men.values()].find((man) => {
    const spot = spotOf(man);
    return !man.gone && !man.black && Math.hypot(spot.x - man.home.x, spot.y - man.home.y) > 0.4 && Math.max(Math.abs(spot.x - x), Math.abs(spot.y - y)) < 0.5;
  });
  // A man that the end of a game has laid down goes on from there.
  function rouse() {
    for (const man of men.values()) if (!man.gone) {
      const el = elementOf(man), turn = Number(/^rotate\((-?[\d.]+)deg/.exec(el.style.transform)?.[1] || 0); // which this file never writes alone
      man.fade.at = Number(getComputedStyle(el).opacity);
      man.still = false;
      if (!turn) continue;
      man.turn.at = turn;
      man.x.at -= SIZE * 0.4 * Math.sin((turn * Math.PI) / 180);
      man.y.at -= SIZE * 0.4 * (1 - Math.cos((turn * Math.PI) / 180));
    }
  }

  // One frame. `direct(man)` says where each man is to be, how it stands and
  // what makes it tremble; what it leaves out is as at rest.
  function paint(now, ms, direct) {
    const square = board.board.clientWidth / 8;
    if (!square) return; // on a page that is not shown, whose men are to be found as they were left
    grasp();
    for (const man of men.values()) {
      if (man.gone && !man.el) continue;
      const goal = man.gone ? { fade: 0, size: 0.7 } : direct(man), held = hand?.man === man;
      if (!Object.keys(goal).length && man.still && !held && now - man.hop > HOP) continue;
      const wants = { ...REST, ...goal };
      [man.x.pull, man.x.drag] = [man.y.pull, man.y.drag] = goal.slow ? [170, 21] : man.soft ? [150, 23] : [480, 38];
      let calm = true;
      for (const name of Object.keys(SPRINGS)) {
        man[name].to = wants[name];
        calm = man[name].step(ms) && calm;
      }
      const hop = hopAt(now - man.hop), el = elementOf(man);
      man.still = calm && !hop && !Object.keys(goal).length;
      if (man.still) man.soft = false;
      if (man.gone && calm) { man.el.parentElement.remove(); man.el = null; continue; }
      const { x, y, lift, turn, squash, duck, size, fade, dim } = man, tall = Math.max(0.3, 1 + squash.at - duck.at), shake = goal.shake || 0;
      const aloft = Math.hypot(x.at, y.at) > 0.05 || lift.at > 0.05;
      if (!man.gone && !held) {
        board.squares.get(man.square).classList.toggle("is-aloft", aloft);
        board.squares.get(man.square).classList.toggle("is-lifted", lift.at > 0.05 && !man.black);
      }
      el.style.transform = man.still && !held ? "" : `translate(${((x.at + shake * 0.03) * square).toFixed(2)}px, ${((y.at - lift.at - hop) * square).toFixed(2)}px) translateY(40%) rotate(${(turn.at + shake * 4.5).toFixed(2)}deg) scale(${(size.at / Math.sqrt(tall)).toFixed(3)}, ${(size.at * tall).toFixed(3)}) translateY(-40%)`;
      const faint = fade.at < 0.999;
      if (faint || man.faint) el.style.opacity = faint ? Math.max(0, fade.at).toFixed(3) : "";
      man.faint = faint;
      const dark = Math.max(0, Math.min(1, held ? 0 : dim.at)) * 40;
      if (dark > 0.2 || el.style.getPropertyValue("--dim")) el.style.setProperty("--dim", dark > 0.2 ? `${dark.toFixed(1)}%` : "");
    }
  }

  return { all: () => [...men.values()].filter((man) => !man.gone), on, place, paint, rouse, spotOf, strayAt, prize: (i) => men.get(lost[i]), held: () => hand?.man || null };
}
