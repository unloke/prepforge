// The Scout board inspector: the line's position at any ply, the suggested
// reply drawn as an arrow on the board at the line's end, and the step bar /
// move-hover scrubbing. Pure helpers plus one binder — the view owns the line,
// this module owns everything position-shaped.

import { Chess } from "chess.js";
import { html } from "../html.js";
import { buildArrowPath } from "../board-arrows.js";

const FILES = ["a", "b", "c", "d", "e", "f", "g", "h"];

function applyUci(chess, uci) {
  return chess.move({
    from: uci.slice(0, 2),
    to: uci.slice(2, 4),
    promotion: uci.length > 4 ? uci.slice(4) : undefined,
  });
}

// The position at `ply` of a UCI line from the standard start. The reply arrow
// only exists at the line's end — the move the user would play next — and only
// when it is legal on that position.
export function scoutPositionAtPly(ucis = [], ply, { viewColor = "white", suggestedReplyUci = null } = {}) {
  const chess = new Chess();
  let lastUci = null;
  const at = Math.max(0, Math.min(Number(ply) || 0, ucis.length));
  try {
    for (let i = 0; i < at; i += 1) {
      const move = applyUci(chess, ucis[i]);
      if (!move) return null;
      lastUci = ucis[i];
    }
  } catch {
    return null;
  }
  let replyArrow = null;
  if (at === ucis.length && suggestedReplyUci) {
    try {
      const check = new Chess(chess.fen());
      if (applyUci(check, suggestedReplyUci)) {
        replyArrow = { from: suggestedReplyUci.slice(0, 2), to: suggestedReplyUci.slice(2, 4) };
      }
    } catch {
      replyArrow = null;
    }
  }
  return { fen: chess.fen(), ply: at, total: ucis.length, lastUci, orientation: viewColor, replyArrow };
}

// Mini board + last-move highlight + the reply arrow overlay. Same grid/piece
// contract as the Library preview and the Games focus board.
export function renderScoutBoardHtml(pos, renderers) {
  if (!pos || !renderers?.parseFenBoard || !renderers?.pieceSvg) return "";
  const pieces = renderers.parseFenBoard(pos.fen);
  const last = pos.lastUci ? new Set([pos.lastUci.slice(0, 2), pos.lastUci.slice(2, 4)]) : null;
  const ranks = pos.orientation === "black" ? [1, 2, 3, 4, 5, 6, 7, 8] : [8, 7, 6, 5, 4, 3, 2, 1];
  const files = pos.orientation === "black" ? [7, 6, 5, 4, 3, 2, 1, 0] : [0, 1, 2, 3, 4, 5, 6, 7];
  const squares = [];
  for (const rank of ranks) {
    for (const fi of files) {
      const sq = `${FILES[fi]}${rank}`;
      const dark = (rank + fi) % 2 === 1;
      const p = pieces[sq];
      squares.push(html`<div class="scout-minisquare ${dark ? "dark" : "light"}${last?.has(sq) ? " last" : ""}" data-square="${sq}">${p ? renderers.pieceSvg(p) : ""}</div>`);
    }
  }
  let arrow = "";
  if (pos.replyArrow && pos.replyArrow.from !== pos.replyArrow.to) {
    const coord = (square) => {
      const fileIndex = FILES.indexOf(square[0]);
      const rank = Number(square[1]);
      const x = (pos.orientation === "black" ? 7 - fileIndex : fileIndex) * 12.5 + 6.25;
      const y = (pos.orientation === "black" ? rank - 1 : 8 - rank) * 12.5 + 6.25;
      return { x, y };
    };
    arrow = html`<svg class="replay-arrows scout-reply-arrow" viewBox="0 0 100 100" aria-hidden="true"><path class="t-good" d="${buildArrowPath(coord(pos.replyArrow.from), coord(pos.replyArrow.to))}" /></svg>`;
  }
  return html`<div class="scout-miniboard" data-ui aria-hidden="true">${squares}${arrow}</div>`;
}

// Live scrubbing: hovering or clicking a move in the line title previews/locks
// that ply on the board; the step bar walks one ply at a time; End returns to
// the line's end with the reply arrow.
const cleanups = new WeakMap();

export function bindScoutBoardScrub(sideEl, line, oppColor, renderers) {
  cleanups.get(sideEl)?.();
  cleanups.delete(sideEl);
  const wrap = sideEl.querySelector?.(".scout-miniboard-wrap");
  if (!wrap || !line?.ucis?.length) return;
  const viewColor = oppColor === "white" ? "black" : "white";
  const suggestedReplyUci = line.suggestedReply?.uci || null;
  let lockedPly = line.ucis.length;
  const paint = (ply) => {
    const pos = scoutPositionAtPly(line.ucis, ply, { viewColor, suggestedReplyUci });
    const inner = renderScoutBoardHtml(pos, renderers);
    if (inner) wrap.innerHTML = inner;
    const stepper = sideEl.querySelector?.(".scout-board-nav output");
    if (stepper) stepper.textContent = `${Math.max(0, Math.min(Number(ply) || 0, line.ucis.length))} / ${line.ucis.length}`;
    const endBtn = sideEl.querySelector?.("[data-board-end]");
    if (endBtn) endBtn.hidden = Number(ply) >= line.ucis.length;
  };
  paint(lockedPly);
  const onOver = (event) => {
    const el = event.target?.closest?.(".line-title-moves [data-p]");
    if (!el) return;
    paint(Number(el.dataset.p) + 1);
  };
  const onClick = (event) => {
    const nav = event.target?.closest?.("[data-board-step]");
    if (nav) {
      lockedPly = Math.max(0, Math.min(line.ucis.length, lockedPly + Number(nav.dataset.boardStep)));
      paint(lockedPly);
      return;
    }
    if (event.target?.closest?.("[data-board-end]")) {
      lockedPly = line.ucis.length;
      paint(lockedPly);
      return;
    }
    const el = event.target?.closest?.(".line-title-moves [data-p]");
    if (!el) return;
    lockedPly = Math.min(line.ucis.length, Number(el.dataset.p) + 1);
    paint(lockedPly);
  };
  const title = sideEl.querySelector?.(".line-title-moves");
  const onLeave = () => paint(lockedPly);
  sideEl.addEventListener?.("pointerover", onOver);
  sideEl.addEventListener?.("click", onClick);
  title?.addEventListener?.("pointerleave", onLeave);
  cleanups.set(sideEl, () => {
    sideEl.removeEventListener?.("pointerover", onOver);
    sideEl.removeEventListener?.("click", onClick);
    title?.removeEventListener?.("pointerleave", onLeave);
  });
}

// The compact step bar under the board.
export function scoutBoardNavHtml(total) {
  return html`<div class="scout-board-nav" role="group" aria-label="Step through the line"><button type="button" class="sbn-btn" data-board-step="-1" aria-label="Previous move">‹</button><output>${total} / ${total}</output><button type="button" class="sbn-btn" data-board-step="1" aria-label="Next move">›</button><button type="button" class="sbn-btn sbn-end" data-board-end hidden>End</button></div>`;
}
