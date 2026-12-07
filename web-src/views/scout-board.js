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

// Live scrubbing: hovering or clicking a timeline tick or a move in the move
// list previews/locks that ply on the board; ‹/› step one ply at a time; Reset
// returns to the line's end with the reply arrow. Matches Games' .focus-timeline.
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
  const paint = (ply) => {
    const at = Math.max(0, Math.min(Number(ply) || 0, total));
    const pos = scoutPositionAtPly(line.ucis, at, { viewColor, suggestedReplyUci });
    const inner = renderScoutBoardHtml(pos, renderers);
    if (inner) wrap.innerHTML = inner;
    const readout = sideEl.querySelector?.(".focus-scrub-readout") || sideEl.querySelector?.(".scout-board-nav output");
    if (readout) readout.textContent = scoutPlyLabel(at, sans, total);
    const endBtn = sideEl.querySelector?.("[data-focus-reset], [data-board-end]") || sideEl.querySelector?.("[data-board-end]");
    if (endBtn) endBtn.hidden = at >= total;
    markFtCurrent(sideEl, at);
  };
  paint(lockedPly);
  const onOver = (event) => {
    const tick = event.target?.closest?.(".focus-timeline [data-ply]");
    if (tick) {
      paint(Number(tick.dataset.ply));
      return;
    }
    const el = event.target?.closest?.(".line-title-moves [data-p]");
    if (!el) return;
    paint(Number(el.dataset.p) + 1);
  };
  const onClick = (event) => {
    if (event.target?.closest?.("[data-focus-reset]") || event.target?.closest?.("[data-board-end]")) {
      lockedPly = total;
      paint(lockedPly);
      return;
    }
    const step = event.target?.closest?.("[data-ft-step]");
    if (step) {
      lockedPly = Math.max(0, Math.min(total, lockedPly + Number(step.dataset.ftStep)));
      paint(lockedPly);
      return;
    }
    const tick = event.target?.closest?.(".focus-timeline [data-ply]");
    if (tick) {
      lockedPly = Math.max(0, Math.min(total, Number(tick.dataset.ply)));
      paint(lockedPly);
      return;
    }
    const el = event.target?.closest?.(".line-title-moves [data-p]");
    if (!el) return;
    lockedPly = Math.min(total, Number(el.dataset.p) + 1);
    paint(lockedPly);
  };
  const zones = [sideEl.querySelector?.(".focus-timeline"), sideEl.querySelector?.(".line-title-moves")].filter(Boolean);
  const onLeave = () => paint(lockedPly);
  sideEl.addEventListener?.("pointerover", onOver);
  sideEl.addEventListener?.("click", onClick);
  for (const zone of zones) zone.addEventListener?.("pointerleave", onLeave);
  cleanups.set(sideEl, () => {
    sideEl.removeEventListener?.("pointerover", onOver);
    sideEl.removeEventListener?.("click", onClick);
    for (const zone of zones) zone.removeEventListener?.("pointerleave", onLeave);
  });
}

// Unified timeline bar under the board (same grammar as Games' .focus-timeline).
export function scoutBoardNavHtml(lineOrTotal) {
  const isObj = lineOrTotal && typeof lineOrTotal === "object";
  const total = isObj ? (lineOrTotal.ucis?.length || 0) : Number(lineOrTotal) || 0;
  const sans = isObj ? (lineOrTotal.sans || []) : [];
  const covered = isObj ? (Number(lineOrTotal.covered) || 0) : 0;
  const tone = isObj && lineOrTotal.prepared ? "good" : "warn";
  const ticks = [];
  for (let ply = 0; ply <= total; ply += 1) {
    const classes = ["ft-tick"];
    if (ply === total) classes.push("dep", `t-${tone}`, "is-current");
    else if (ply <= covered) classes.push("inprep");
    const label = ply === 0 ? "Start" : scoutPlyLabel(ply, sans, total);
    ticks.push(html`<button type="button" class="${classes.join(" ")}" data-ply="${ply}" title="${label}" aria-label="${label}"><i></i></button>`);
  }
  const initial = scoutPlyLabel(total, sans, total);
  return html`<div class="focus-timeline scout-board-nav" role="group" aria-label="Step through the line">${ftStepHtml(-1)}<div class="ft-track">${ticks}</div>${ftMovesHtml(sans, total, { covered, depPly: total, tone })}${ftStepHtml(1)}<output class="focus-scrub-readout">${initial}</output><button type="button" class="focus-reset" data-focus-reset title="Back to line end" data-board-end hidden>Reset</button></div>`;
}
