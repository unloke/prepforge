import { Chess } from "chess.js";
import "./games-reel.css";
import { html } from "../../html.js";
import { pieceSvg } from "../../board/ui.js";
import { centerOf, nameOf } from "./position-marks.js";
import { inOut, lerp, out } from "./stage.js";

export const MOVE = 0.62; // the part of a step in which a man is on its way

// Positions use the board layer's width. WebKit rounds a piece's own width
// before applying percentage transforms, shifting the last file by up to 4px.
export const boardTranslate = (x, y, { w = 1, h = 1 } = {}) =>
  `translate(${(x - w / 2) * 12.5}cqw, ${(y - h / 2) * 12.5}cqw)`;

// A game as the 32 men in it: where each stood, when it moved, when it fell.
export function menOf(moves) {
  const chess = new Chess(), on = new Map(), men = [], fens = [chess.fen()], lasts = [null];
  for (const man of chess.board().flat()) if (man) {
    men.push({ piece: man.color === "w" ? man.type.toUpperCase() : man.type, start: man.square, stops: [], fell: null });
    on.set(man.square, men.at(-1));
  }
  for (const [ply, san] of moves.split(" ").filter(Boolean).entries()) {
    const move = chess.move(san), rank = move.from[1];
    if (move.captured) {
      const square = move.isEnPassant() ? move.to[0] + rank : move.to;
      on.get(square).fell = ply;
      on.delete(square);
    }
    const went = [[move.from, move.to]];
    if (move.isKingsideCastle()) went.push([`h${rank}`, `f${rank}`]);
    if (move.isQueensideCastle()) went.push([`a${rank}`, `d${rank}`]);
    for (const [from, to] of went) {
      on.get(from).stops.push({ ply, square: to, ...(move.promotion && { piece: move.promotion }) });
      on.set(to, on.get(from));
      on.delete(from);
    }
    fens.push(chess.fen());
    lasts.push(move.from + move.to);
  }
  const king = chess.isCheckmate() ? men.find((man) => man.piece === (chess.turn() === "w" ? "K" : "k")) : null;
  return { men, fens, lasts, king, chess };
}

// Where a man is at a time between two moves; `moving` while it is on its way.
export function spotAt(man, time) {
  let spot = centerOf(man.start), moving = false;
  for (const { ply, square } of man.stops) {
    if (time <= ply) break;
    const raw = Math.min(1, (time - ply) / MOVE), to = centerOf(square), k = inOut(raw);
    moving = raw < 1;
    spot = { x: lerp(spot.x, to.x, k), y: lerp(spot.y, to.y, k) };
  }
  return { ...spot, moving, fallen: man.fell === null ? 0 : Math.max(0, Math.min(1, (time - man.fell - MOVE * 0.7) / 0.9)) };
}

// Takes moves back in front of the visitor: every man walks to where it stood,
// and the captured return, the visitor's prizes from the shelf under the board.
// `turn` puts the board itself in the new position, under the walking men.
export function createWalk({ board, clock }) {
  const stack = board.board.parentElement, layer = document.createElement("div");
  layer.className = "reel-men";
  let work = new AbortController();
  const finish = () => { layer.remove(); stack.classList.remove("is-walking"); };
  board.board.addEventListener("pointerdown", () => work.abort(), true);

  return function walk(chess, plies, turn) {
    work.abort();
    work = new AbortController();
    const { signal } = work, sans = chess.history(), from = sans.length, { men } = menOf(sans.join(" "));
    const box = board.board.getBoundingClientRect(), square = box.width / 8, prizes = [...stack.parentElement.querySelectorAll(".taken .piece")];
    const fallen = men.filter(({ fell, piece }) => fell !== null && piece > "a").sort((a, b) => a.fell - b.fell);
    const walkers = men.filter(({ fell }) => fell === null || fell >= from - plies).map((man) => {
      const back = spotAt(man, from - plies), prize = prizes[fallen.indexOf(man)]?.getBoundingClientRect(), here = spotAt(man, from);
      // One in the air sets off from where it is.
      const shown = man.fell === null ? board.squares.get(nameOf(here.x - 0.5, here.y - 0.5))?.querySelector(".piece") : null, aloft = /translate\((-?[\d.]+)px, (-?[\d.]+)px/.exec(shown?.style.transform);
      return {
        man, to: back, late: from - (man.fell ?? man.stops.at(-1)?.ply ?? 0),
        from: aloft ? { x: here.x + aloft[1] / square, y: here.y + aloft[2] / square } : prize ? { x: (prize.left + prize.width / 2 - box.left) / square, y: (prize.top + prize.height / 2 - box.top) / square } : here,
        size: prize ? prize.width / square : man.fell === null ? 1 : 0,
        tilt: Number(/rotate\((-?[\d.]+)deg/.exec(shown?.style.transform)?.[1] || 0), dim: Number(shown?.style.opacity || 1),
      };
    });
    turn();
    if (!box.width) return Promise.resolve();
    layer.innerHTML = html`${walkers.map(({ man: { piece, stops } }) => { const up = stops.find((stop) => stop.piece)?.piece; return html`<span class="reel-man">${pieceSvg(up ? (piece < "a" ? up.toUpperCase() : up) : piece)}</span>`; })}`;
    stack.append(layer);
    stack.classList.add("is-walking");
    // The last to move is the first to turn round.
    const far = Math.max(...walkers.map(({ from: a, to: b }) => Math.hypot(a.x - b.x, a.y - b.y))), spread = Math.min(0.4, plies * 0.05);
    const pace = (k) => walkers.forEach(({ from: a, to: b, size, tilt, dim, late }, i) => {
      const part = Math.max(0, Math.min(1, (k - spread * Math.min(1, late / plies)) / (1 - spread))), at = (1 - Math.cos(Math.PI * part ** 0.85)) / 2, long = Math.hypot(a.x - b.x, a.y - b.y);
      const el = layer.children[i], x = lerp(a.x, b.x, at), y = lerp(a.y, b.y, at) - Math.sin(Math.PI * at) * Math.min(0.55, long * 0.1);
      el.style.transform = `${boardTranslate(x, y)} scale(${lerp(size, 1, size ? at : out(part)) + 0.08 * Math.sin(Math.PI * at) * Math.min(1, long)}) rotate(${tilt * (1 - out(part))}deg)`;
      el.style.zIndex = long > 0.01 ? 2 : 1;
      el.style.opacity = size ? lerp(dim, 1, at) : out(part);
    });
    pace(0);
    return clock.tween(Math.min(1250, 380 + 55 * far + 45 * plies), pace, { ease: (k) => k, signal }).catch(() => {}).then(() => { if (work.signal === signal) finish(); });
  };
}
