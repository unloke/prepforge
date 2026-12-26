// The Scout board inspector: the line's position at any ply, the suggested
// reply drawn as an arrow on the board at the line's end, and the step bar /
// move-hover scrubbing. Pure helpers plus one binder — the view owns the line,
// this module owns everything position-shaped.

import { Chess } from "chess.js";
import { html } from "../html.js";
import { ftMovesHtml, ftStepHtml, markFtCurrent } from "./replay-board.js";
import { buildArrowPath } from "../board-arrows.js";
import "./shared/board-timeline.css";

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

function scoutPlyLabel(ply, sans = [], total = 0) {
  if (ply <= 0) return sans.length ? "Start" : `0 / ${total}`;
  const san = sans[ply - 1];
  if (!san) return `${ply} / ${total}`;
  const moveNo = Math.floor((ply - 1) / 2) + 1;
  return ply % 2 === 1 ? `${moveNo}. ${san}` : `${moveNo}… ${san}`;
}

// Hover previews a position. Only a click or a step moves the strip.
const cleanups = new WeakMap();

export function bindScoutBoardScrub(sideEl, line, oppColor, renderers) {
  cleanups.get(sideEl)?.();
  cleanups.delete(sideEl);
  const wrap = sideEl.querySelector?.(".scout-miniboard-wrap");
  if (!wrap || !line?.ucis?.length) return;
  const total = line.ucis.length;
  const sans = line.sans || [];
  const viewColor = oppColor === "white" ? "black" : "white";
  const suggestedReplyUci = line.suggestedReply?.uci || null;
  let lockedPly = total;
  const strip = sideEl.querySelector(".ft-moves");
  const nav = sideEl.querySelector(".scout-board-nav");
  if (!strip || !nav) return;
  const readout = sideEl.querySelector(".scout-board-nav output");
  let shown;
  const paint = (at, follow = false) => {
    if (shown !== at) {
      shown = at;
      const pos = scoutPositionAtPly(line.ucis, at, { viewColor, suggestedReplyUci });
      wrap.innerHTML = renderScoutBoardHtml(pos, renderers);
      readout.textContent = scoutPlyLabel(at, sans, total);
    }
    markFtCurrent(sideEl, at, { scroll: follow });
  };
  const select = (ply, follow = true) => {
    lockedPly = Math.max(0, Math.min(total, ply));
    paint(lockedPly, follow);
    for (const step of nav.querySelectorAll("[data-ft-step]")) {
      step.disabled = Number(step.dataset.ftStep) < 0 ? lockedPly === 0 : lockedPly === total;
    }
  };
  select(total, false);
  // Only a change in available width can move a resting strip.
  const resize = new ResizeObserver(() => {
    if (strip.clientWidth) select(lockedPly);
  });
  resize.observe(strip);
  const onOver = (event) => {
    if (event.pointerType === "touch") return;
    const move = event.target.closest(".ft-move");
    paint(move ? Number(move.dataset.ply) : lockedPly);
  };
  const onLeave = () => paint(lockedPly);
  const onClick = (event) => {
    const step = event.target.closest("[data-ft-step]");
    const move = event.target.closest(".ft-move");
    if (step) select(lockedPly + Number(step.dataset.ftStep));
    if (move) select(Number(move.dataset.ply), false);
  };
  const onKey = (event) => {
    const ply = { Home: 0, End: total, ArrowLeft: lockedPly - 1, ArrowRight: lockedPly + 1 }[event.key];
    if (ply == null || event.altKey || event.ctrlKey || event.metaKey) return;
    event.preventDefault();
    event.stopPropagation();
    select(ply);
    const current = strip.querySelector(".is-current") || nav.querySelector('[data-ft-step="1"]');
    current.focus({ preventScroll: true });
  };
  strip.addEventListener("pointerover", onOver);
  strip.addEventListener("pointerleave", onLeave);
  nav.addEventListener("click", onClick);
  nav.addEventListener("keydown", onKey);
  cleanups.set(sideEl, () => {
    resize.disconnect();
    strip.removeEventListener("pointerover", onOver);
    strip.removeEventListener("pointerleave", onLeave);
    nav.removeEventListener("click", onClick);
    nav.removeEventListener("keydown", onKey);
  });
}

export function scoutBoardNavHtml(line) {
  const total = line.ucis.length, sans = line.sans || [];
  const moves = ftMovesHtml(sans, total, { covered: line.covered, depPly: total, tone: line.prepared ? "good" : "warn" });
  return html`<div class="focus-timeline scout-board-nav" role="group" aria-label="Step through the line">
    ${ftStepHtml(-1)}${moves}${ftStepHtml(1)}
    <output class="visually-hidden">${scoutPlyLabel(total, sans, total)}</output>
  </div>`;
}
