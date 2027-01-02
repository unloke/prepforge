// Games focus board: the position, the arrows, the opening timeline and the
// scrub interaction. Pure rendering helpers plus one binder — the view owns
// selection state, this module owns everything position-shaped.

import { Chess } from "chess.js";
import { pref } from "../core/prefs.js";
import { boardTransition, moveMotion, MOVE_ANIM_SPEED_MS, playMoveMotion, prefersReducedMotion } from "../board/move-motion.js";
import { html } from "../html.js";
import { buildArrowPath } from "../board-arrows.js";
import "./shared/board-timeline.css";

const MINI_FILES = ["a", "b", "c", "d", "e", "f", "g", "h"];

// Move-number prefix for a half-move: ply 1 → "1.", ply 2 → "1…", ply 5 → "3.".
export function moveNumberLabel(ply) {
  const n = Number(ply) || 0;
  if (n < 1) return "";
  const moveNumber = Math.ceil(n / 2);
  return n % 2 === 1 ? `${moveNumber}.` : `${moveNumber}…`;
}

// "1… c5": the move-number prefix plus the SAN played on that half-move.
export function plyMoveLabel(ply, history) {
  const label = moveNumberLabel(ply);
  if (!label) return "";
  const san = (history || [])[Number(ply) - 1];
  return san ? `${label} ${san}` : label;
}

// The ply the decision happens on: the position BEFORE the departure move,
// or the game end when it never left preparation.
export function replayDecisionPly(game) {
  const history = game?.move_san_history || [];
  const departPly = Number(game?.departure_ply) || 0;
  if (game?.departure_reason === "no_repertoire_for_color") {
    const openingPly = Math.min(history.length, 8);
    const parity = game.user_color === "black" ? 1 : 0;
    return history.length ? Math.max(1, openingPly - Number(openingPly % 2 !== parity)) : 0;
  }
  return departPly > 0 ? departPly - 1 : history.length;
}

function replayTo(game, ply) {
  const history = game.move_san_history || [];
  const chess = new Chess();
  let lastUci = null;
  try {
    for (let i = 0; i < Math.min(ply, history.length); i += 1) {
      const move = chess.move(history[i]);
      lastUci = move.lan;
    }
  } catch {
    return null;
  }
  return { chess, lastUci };
}

export function replayDecisionPositionKey(game) {
  const ply = Number(game.departure_ply) - 1;
  if (!(ply >= 0 && ply < (game.move_san_history?.length || 0))) return null;
  const replayed = replayTo(game, ply);
  return replayed ? replayed.chess.fen().split(" ").slice(0, 4).join(" ") : null;
}

function legalUci(chess, uci) {
  if (!uci) return null;
  try {
    chess.move({
      from: uci.slice(0, 2),
      to: uci.slice(2, 4),
      promotion: uci.length > 4 ? uci.slice(4) : undefined,
    });
    chess.undo();
    return uci;
  } catch {
    return null;
  }
}

// The position at any ply of the game, with the expected/played arrows when
// the ply is the decision point. 0 <= ply <= history.length.
export function replayPositionAtPly(game, ply) {
  const history = game?.move_san_history || [];
  if (!history.length) return null;
  const at = Math.max(0, Math.min(Number(ply) || 0, history.length));
  const replayed = replayTo(game, at);
  if (!replayed) return null;
  const { chess, lastUci } = replayed;
  const arrows = [];
  if (game.departure_reason !== "line_ended" && at === replayDecisionPly(game) && Number(game.departure_ply) > 0) {
    const expected = legalUci(chess, game.expected_move_uci);
    if (expected) arrows.push({ from: expected.slice(0, 2), to: expected.slice(2, 4), tone: "good" });
    const played = game.departure_move_uci || null;
    if (played) arrows.push({ from: played.slice(0, 2), to: played.slice(2, 4), tone: "bad" });
  }
  return {
    fen: chess.fen(),
    lastUci,
    orientation: game.user_color === "black" ? "black" : "white",
    arrows,
  };
}

// The decision-point position with the payload's expected/played UCIs lifted
// onto it — the handoff object the Train/Build/Analyze actions carry.
export function replayFocusPosition(game) {
  const pos = replayPositionAtPly(game, replayDecisionPly(game));
  if (!pos) return null;
  const expected = pos.arrows.find((arrow) => arrow.tone === "good");
  return {
    fen: pos.fen,
    expectedUci: expected ? `${expected.from}${expected.to}` : null,
    playedUci: game.departure_move_uci || null,
    orientation: pos.orientation,
  };
}

// Mini board + arrow overlay. Same grid/piece contract as the Library preview;
// arrows are square-to-square overlays keyed by square name.
export function replayBoardHtml(pos, renderers) {
  if (!pos || !renderers || !renderers.parseFenBoard || !renderers.pieceSvg) return "";
  const pieces = renderers.parseFenBoard(pos.fen);
  const last = pos.lastUci ? new Set([pos.lastUci.slice(0, 2), pos.lastUci.slice(2, 4)]) : null;
  const ranks = pos.orientation === "black" ? [1, 2, 3, 4, 5, 6, 7, 8] : [8, 7, 6, 5, 4, 3, 2, 1];
  const files = pos.orientation === "black" ? [7, 6, 5, 4, 3, 2, 1, 0] : [0, 1, 2, 3, 4, 5, 6, 7];
  const squares = [];
  for (const rank of ranks) {
    for (const fi of files) {
      const sq = `${MINI_FILES[fi]}${rank}`;
      const dark = (rank + fi) % 2 === 1;
      const p = pieces[sq];
      squares.push(html`<div class="scout-minisquare ${dark ? "dark" : "light"}${last?.has(sq) ? " last" : ""}" data-square="${sq}">${p ? renderers.pieceSvg(p) : ""}</div>`);
    }
  }
  const coord = (square) => {
    const fileIndex = MINI_FILES.indexOf(square[0]);
    const rank = Number(square[1]);
    const x = (pos.orientation === "black" ? 7 - fileIndex : fileIndex) * 12.5 + 6.25;
    const y = (pos.orientation === "black" ? rank - 1 : 8 - rank) * 12.5 + 6.25;
    return { x, y };
  };
  const arrows = (pos.replyArrow ? [{ ...pos.replyArrow, tone: "good" }] : pos.arrows || [])
    .slice()
    .reverse()
    .filter((a) => a.from !== a.to)
    .map((a) => html`<path class="t-${a.tone}" d="${buildArrowPath(coord(a.from), coord(a.to))}" />`);
  const svg = arrows.length
    ? html`<svg class="replay-arrows${pos.replyArrow ? " scout-reply-arrow" : ""}" viewBox="0 0 100 100" aria-hidden="true">${arrows}</svg>`
    : "";
  return html`<div class="scout-miniboard" data-ui aria-hidden="true">${squares}${svg}</div>`;
}

// Read the old squares before replacing them. A jump across a line has no
// single legal slide, so only the pieces that changed dissolve in place.
export function miniBoardPainter(board, renderers) {
  let previous;
  const square = (sq) => board.querySelector(`[data-square="${sq}"]`);
  return (pos) => {
    if (pos && previous === pos.fen) return;
    const inner = replayBoardHtml(pos, renderers);
    let motion;
    if (inner && previous && board.querySelector && pref("moveAnim") && !prefersReducedMotion()) {
      let change = boardTransition(previous, pos.fen);
      if (!change) {
        const before = renderers.parseFenBoard(previous), after = renderers.parseFenBoard(pos.fen);
        const changed = (sq) => before[sq] !== after[sq];
        change = { movers: [], gone: Object.keys(before).filter(changed), restored: Object.keys(after).filter(changed) };
      }
      motion = moveMotion(change, square);
    }
    previous = pos?.fen;
    board.innerHTML = inner;
    if (motion) playMoveMotion(motion, square, true, MOVE_ANIM_SPEED_MS[pref("moveAnimSpeed")]);
  };
}

export function replayFocusBoardHtml(game, renderers) {
  const pos = replayPositionAtPly(game, replayDecisionPly(game));
  const inner = replayBoardHtml(pos, renderers);
  return inner ? html`<div class="focus-board" data-testid="replay-focus-board">${inner}</div>` : "";
}

// The opening timeline: one proportional tick per ply up to just past the
// decision, green in preparation, a marked departure, neutral after.
export function replayTimelineHtml(game, tone = "bad") {
  const history = game.move_san_history || [];
  if (!history.length) return "";
  const departurePly = Number(game.departure_ply) || 0;
  const matched = Number(game.matched_plies) || 0;
  const upto = Math.min(history.length, Math.max(16, departurePly + 6));
  const ticks = [];
  for (let ply = 0; ply <= upto; ply += 1) {
    const classes = ["ft-tick"];
    if (ply === departurePly) classes.push("dep", `t-${tone}`);
    else if (ply <= matched) classes.push("inprep");
    const label = ply === 0 ? "Start" : plyMoveLabel(ply, history);
    ticks.push(html`<button type="button" class="${classes.join(" ")}" data-ply="${ply}" title="${label}" aria-label="${label}"><i></i></button>`);
  }
  return html`<div class="focus-timeline" role="group" aria-label="Opening timeline">${ftStepHtml(-1)}<div class="ft-track">${ticks}</div>${ftMovesHtml(history, upto, { covered: matched, depPly: departurePly, tone })}${ftStepHtml(1)}<output class="focus-scrub-readout"></output><button type="button" class="focus-reset" data-focus-reset title="Back to the decision" hidden>Reset</button></div>`;
}

// ‹ / › beside a timeline: one ply per tap, the way to walk a line on a phone,
// where the ticks are too small to hit.
export function ftStepHtml(dir) {
  return dir < 0
    ? html`<button type="button" class="ft-step" data-ft-step="-1" title="Previous move" aria-label="Previous move"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 6l-6 6 6 6"/></svg></button>`
    : html`<button type="button" class="ft-step" data-ft-step="1" title="Next move" aria-label="Next move"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg></button>`;
}

// On a phone the ticks give way to the moves themselves, a strip that scrolls
// sideways: tap one to go there. Moves still in your prep are green and the
// departure carries its tone, as the ticks do.
export function ftMovesHtml(sans, upto, { covered = 0, depPly = -1, tone = "warn" } = {}) {
  const moves = [];
  for (let ply = 1; ply <= Math.min(upto, sans.length); ply += 1) {
    const cls = ply === depPly ? ` dep t-${tone}` : ply <= covered ? " inprep" : "";
    const no = ply % 2 === 1 ? html`<span class="ft-no">${(ply + 1) / 2}.</span>` : "";
    moves.push(html`${no}<button type="button" class="ft-move${cls}" data-ply="${ply}">${sans[ply - 1]}</button>`);
  }
  return html`<div class="ft-moves">${moves}</div>`;
}

// Marks the ply on the board in the ticks and the move strip, and scrolls the
// strip so the current move stays in view.
export function markFtCurrent(root, ply, { scroll: follow = true } = {}) {
  root.querySelectorAll?.(".focus-timeline [data-ply], .moveline [data-ply]").forEach?.((t) => {
    t.classList?.toggle("is-current", Number(t.dataset?.ply) === ply);
  });
  if (!follow) return;
  const strip = root.querySelector?.(".ft-moves");
  if (!strip) return;
  const scroll = () => {
    const cur = strip.querySelector(`.ft-move[data-ply="${ply}"]`);
    strip.scrollLeft = cur ? cur.offsetLeft - strip.offsetLeft - (strip.clientWidth - cur.offsetWidth) / 2 : 0;
  };
  if (strip.clientWidth) return scroll();
  // A closed sheet has no width yet: scroll once it opens.
  if (typeof ResizeObserver === "undefined") return;
  const ro = new ResizeObserver(() => {
    if (!strip.clientWidth) return;
    ro.disconnect();
    scroll();
  });
  ro.observe(strip);
}

function readoutText(game, ply, note) {
  const history = game.move_san_history || [];
  if (ply === 0) return "Start";
  const label = plyMoveLabel(ply, history) || `Ply ${ply}`;
  return ply === Number(game.departure_ply) && note ? `${label} · ${note}` : label;
}

// Hovering a timeline tick or a moveline move previews that position on the
// board; clicking locks it; leaving restores the locked ply. Reset snaps back
// to the decision point with both arrows.
export function bindFocusScrub(focusEl, game, renderers, { note = "" } = {}) {
  const board = focusEl.querySelector?.(".focus-board");
  if (!board) return;
  const maxPly = (game?.move_san_history || []).length;
  const decisionPly = replayDecisionPly(game);
  let lockedPly = decisionPly;
  const paintBoard = miniBoardPainter(board, renderers);
  const paint = (ply, follow = false) => {
    const at = Math.max(0, Math.min(Number(ply) || 0, maxPly));
    paintBoard(replayPositionAtPly(game, at));
    const readout = focusEl.querySelector?.(".focus-scrub-readout");
    if (readout) readout.textContent = readoutText(game, at, note);
    const reset = focusEl.querySelector?.("[data-focus-reset]");
    if (reset) reset.hidden = at === decisionPly;
    markFtCurrent(focusEl, at, { scroll: follow });
  };
  const select = () => {
    focusEl.dataset.selectedPly = String(lockedPly);
    const create = focusEl.querySelector?.('[data-act="create-prep"]');
    if (create) create.disabled = lockedPly === 0;
    paint(lockedPly, true);
  };
  select();
  focusEl.addEventListener?.("pointerover", (event) => {
    if (event.pointerType === "touch") return;
    const tick = event.target?.closest?.("[data-ply]");
    if (!tick?.closest?.(".focus-timeline, .moveline")) return;
    paint(Number(tick.dataset.ply));
  });
  focusEl.addEventListener?.("click", (event) => {
    if (event.target?.closest?.("[data-focus-reset]")) {
      lockedPly = decisionPly;
      select();
      return;
    }
    const step = event.target?.closest?.("[data-ft-step]");
    if (step) {
      lockedPly = Math.max(0, Math.min(maxPly, lockedPly + Number(step.dataset.ftStep)));
      select();
      return;
    }
    const tick = event.target?.closest?.("[data-ply]");
    if (!tick?.closest?.(".focus-timeline, .moveline")) return;
    lockedPly = Number(tick.dataset.ply);
    select();
  });
  focusEl.querySelectorAll?.(".focus-timeline, .moveline").forEach?.((zone) => {
    zone.addEventListener?.("pointerleave", () => paint(lockedPly));
  });
}
