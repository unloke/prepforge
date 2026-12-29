import { html } from "../html.js";
import { Chess } from "../chess.js";
import { typedSquare } from "../board-navigation.js";
import {
  MOVE_ANIM_SPEED_MS,
  boardTransition, moveMotion, playMoveMotion, positionKey,
} from "./move-motion.js";
import { classGroup } from "../move-grades.js";
import { eventBrushCode, toggleArrowList, toggleCircleSet } from "../board-arrows.js";
import { follow, withoutMenu } from "./follow.js";
import { holdToClear } from "./hold-clear.js";
import { createInkMarks } from "./ink-marks.js";

let pref, renderAnnotations, files, isPromotionMove, resolveBoardMove, legalMoveFor,
  pieceSvg, parseFenBoard, playSound, pieceLabel, legalTargetsFrom;

export function createBoardController(deps) {
  ({
    pref, renderAnnotations, files, isPromotionMove, resolveBoardMove, legalMoveFor,
    pieceSvg, parseFenBoard, playSound, pieceLabel, legalTargetsFrom,
  } = deps);
  return BoardController;
}

class BoardController {
  constructor(config) {
    this.board = document.getElementById(config.boardId);
    this.overlay = document.getElementById(config.overlayId);
    this.onMove = config.onMove;
    this.onAnnotate = config.onAnnotate || null;
    this.onCancel = config.onCancel || null;
    this.onOrientationChange = config.onOrientationChange || null;
    this.premove = this.fen = this.selected = this.lastMove = this.dragFrom = this.ghost = null;
    this.legalMoves = [];
    this._dragRect = this._dragOverSquare = this._dragPendingEvent = this._peekReal = this._peekClass = this._draggedMove = null;
    this._dragRaf = 0;
    this.engineArrow = this.betterArrow = this.branchPick = this.moveBadge = this.annotationDraft = null;
    this.engineArrows = [];
    this.branchArrows = [];
    this._hadPosition = false;
    this._isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent || "");
    this.highlights = new Set();
    this.arrows = [];
    this.squares = new Map();
    this._badgeEl = this._lastMoveSqs = this._rovingSquare = this._typedFile = null;
    this._badgeKey = "";
    this.orientation = "white";
    this._typedAt = 0;
    this._buildGrid();
    this._bindBoardEvents();
  }

  setOrientation(orientation) {
    const next = orientation === "black" ? "black" : "white";
    if (this.orientation === next) return;
    this.orientation = next;
    const focusedSquare = document.activeElement?.dataset?.square;
    this._buildGrid();
    if (focusedSquare && this.squares.has(focusedSquare) && document.activeElement !== this.squares.get(focusedSquare)) {
      this.squares.get(focusedSquare).focus();
    }
    this._updateClasses();
    this._renderArrows();
    this.onOrientationChange?.(this.orientation);
    if (pref("flipAnim")) {
      this.board.classList.remove("is-flipping");
      requestAnimationFrame(() => {
        this.board.classList.add("is-flipping");
        window.setTimeout(() => this.board.classList.remove("is-flipping"), 420);
      });
    }
  }

  // The layer that moves the player's marks, while they are drawn with a brush.
  _inkMarks() {
    if (pref("markStyle") !== "ink" || !this.overlay?.after) return null;
    return (this.ink ||= createInkMarks(this));
  }

  _marks() {
    return [...this.arrows, ...this.highlights];
  }

  // Changes the player's own marks and plays it.
  _changeMarks(change, { wiped = false } = {}) {
    const before = this._marks(), ink = this._inkMarks();
    change();
    ink?.changed(before, this._marks());
    this._renderArrows();
    this.onAnnotate?.(this.arrows.slice(), [...this.highlights], { wiped });
  }

  _renderArrows(leaves = false) {
    const ink = this._inkMarks();
    ink?.keep(this._marks());
    const branches = pref("branchArrows") === false ? [] : this.branchArrows, lanes = this.userLanes;
    this.userLanes = renderAnnotations(this.overlay, this.arrows, this.orientation, this.engineArrow,
      branches, this.branchPick, this.betterArrow,
      { circles: [...this.highlights], draft: this.annotationDraft, engineArrows: this.engineArrows, ink: ink && { moving: ink.moving, leaves } });
    if (ink?.reflow(lanes)) this._renderArrows();
  }

  // A hint: pick up the piece that moves, as if the player had clicked it; null clears.
  selectSquare(squareName) {
    if (!squareName || this.hasLegalFrom(squareName)) this._setSelected(squareName || null);
  }

  // Takes the piece of a square in hand, wherever the press fell.
  pickUp(squareName, event) { this._setSelected(squareName); this._beginDrag(squareName, event); }

  setEngineArrow(uci) {
    this.setEngineArrows(uci ? [{ uci, scale: 1, rank: 1 }] : []);
  }

  setEngineArrows(list) {
    const next = Array.isArray(list) ? list.filter((i) => i && typeof i.uci === "string" && i.uci.length >= 4) : [];
    const top = next[0]?.uci || null;
    if (top === this.engineArrow && next.length === this.engineArrows.length &&
      next.every((it, i) => it.uci === this.engineArrows[i].uci && it.scale === this.engineArrows[i].scale)) return;
    this.engineArrow = top;
    this.engineArrows = next;
    this._renderArrows();
  }

  // The move the side that just moved should have played instead (Analyze, on a graded
  // error), drawn in its own colour so it never reads as the engine's next move.
  setBetterArrow(uci) {
    const next = typeof uci === "string" && uci.length >= 4 ? uci : null;
    if (this.betterArrow === next) return;
    this.betterArrow = next;
    this._renderArrows();
  }

  // Faint arrows for the fork's next-move options at the current position, so a
  // branch point is visible on the board itself (the fork picker's on-board echo).
  // ``pickUci`` is the currently picked option, drawn stronger than its siblings.
  setBranchArrows(list, pickUci = null) {
    const next = Array.isArray(list) ? list.filter((u) => typeof u === "string" && u.length >= 4) : [];
    const pick = typeof pickUci === "string" && pickUci.length >= 4 ? pickUci : null;
    const same =
      pick === this.branchPick &&
      next.length === this.branchArrows.length &&
      next.every((u, i) => u === this.branchArrows[i]);
    if (same) return;
    this.branchArrows = next;
    this.branchPick = pick;
    this._renderArrows();
  }

  // --- Peek ----------------------------------------------------------------
  // The position a move beside the board names (a coach sentence's move, a move
  // of an engine line), shown on the board itself while the reader points at it:
  // its pieces and last move on a tinted board, the marks of the real position
  // hidden. The real position is kept and comes back on peek(null); the game,
  // the tree and the engine never see a peek. A real position ends it.
  peek(pos) {
    if (pos?.fen) {
      this._peekReal ||= { fen: this.fen, lastMove: this.lastMove };
      this.fen = pos.fen;
      this.lastMove = pos.lastMove || null;
      this._peekClass = pos.classification || null;
    } else if (this._peekReal) {
      ({ fen: this.fen, lastMove: this.lastMove } = this._peekReal);
      this._peekReal = null;
      this._peekClass = null;
    } else {
      return;
    }
    const on = Boolean(this._peekReal);
    this.board.classList.toggle("is-peeking", on);
    this.overlay?.classList.toggle("is-peeking", on);
    this._renderPieces();
    this._updateClasses();
  }

  flip() {
    this.setOrientation(this.orientation === "white" ? "black" : "white");
  }

  _buildGrid() {
    const ranks = this.orientation === "white" ? [8, 7, 6, 5, 4, 3, 2, 1] : [1, 2, 3, 4, 5, 6, 7, 8];
    const fileIndices = this.orientation === "white" ? [0, 1, 2, 3, 4, 5, 6, 7] : [7, 6, 5, 4, 3, 2, 1, 0];
    const bottomRank = ranks[7], leftFile = fileIndices[0];
    const reuse = this.squares.size === 64;
    if (!reuse) { this.board.innerHTML = ""; this.squares.clear(); }
    const target = typeof document.createDocumentFragment === "function" ? document.createDocumentFragment() : this.board;
    for (const rank of ranks) {
      for (const fileIndex of fileIndices) {
        const squareName = `${files[fileIndex]}${rank}`;
        let square = reuse ? this.squares.get(squareName) : null;
        if (!square) {
          square = document.createElement("button");
          square.type = "button";
          square.className = `square ${(rank + fileIndex) % 2 === 1 ? "dark" : "light"}`;
          square.dataset.square = squareName;
          square.setAttribute("aria-label", squareName);
          square.setAttribute("aria-pressed", "false");
          square.tabIndex = -1;
          this.squares.set(squareName, square);
        } else {
          square.querySelectorAll?.(".coord").forEach((c) => c.remove());
        }
        if (rank === bottomRank) square.insertAdjacentHTML("beforeend", html`<span class="coord coord-file" data-coord="${files[fileIndex]}"></span>`);
        if (fileIndex === leftFile) square.insertAdjacentHTML("beforeend", html`<span class="coord coord-rank" data-coord="${rank}"></span>`);
        target.appendChild(square);
      }
    }
    if (target !== this.board) this.board.appendChild(target);
    this.applyCoordinates();
    this._applyRovingTabindex();
  }

  applyCoordinates() {
    this.board.classList.toggle("show-coords", pref("coordinates"));
  }

  _bindBoardEvents() {
    this.board.addEventListener("contextmenu", (event) => event.preventDefault());

    // A mouse or touch press never focuses a square: a focused square shows the
    // keyboard focus ring, and the ring would then follow later key presses.
    // The press still blurs whatever had focus (as a normal click would), so ←/→
    // step the game right after clicking the board.
    this.board.addEventListener("mousedown", (event) => {
      if (!event.target.closest(".square")) return;
      event.preventDefault();
      const active = document.activeElement;
      if (active && active !== document.body && typeof active.blur === "function") active.blur();
    });

    this.board.addEventListener("pointerdown", (event) => {
      const square = event.target.closest(".square");
      if (!square) return;
      const squareName = square.dataset.square;
      if (event.button === 2) { this._beginAnnotation(squareName, event); return; }
      if (event.button !== 0) return;
      if (this.annotationDraft) { this._cancelAnnotation(true); return; }
      if (event.shiftKey) {
        this._toggleHighlight(squareName, eventBrushCode(event, { shiftIsTrigger: true, isMac: this._isMac }));
        return;
      }
      this._pressed();
      // Clicking a legal target while a piece is selected plays the move.
      if (this.selected && this.selected !== squareName) {
        const from = this.selected;
        if (isPromotionMove(from, squareName, this.legalMoves)) {
          this._setSelected(null);
          const board = this;
          const fen = this.fen;
          const moves = this.legalMoves;
          this._promotionOnRelease = () => {
            if (board.fen !== fen) return;
            resolveBoardMove({ from, to: squareName, moves, board, play: (uci) => board.play(uci) });
          };
          return;
        }
        const move = legalMoveFor(from, squareName, this.legalMoves);
        if (move) {
          this._setSelected(null);
          this.play(move);
          return;
        }
      }
      if (this.hasLegalFrom(squareName)) {
        // Pressing the already-selected piece again arms a deselect: a plain
        // click (release on the same square) clears the legal-move dots, while
        // dragging it away still plays the move.
        const wasSelected = this.selected === squareName;
        this.pickUp(squareName, event);
        this._deselectOnRelease = wasSelected;
      } else {
        this._setSelected(null);
        if (this._marks().length) holdToClear(event, this.overlay, () => this.clearMarks());
      }
    });

    this.board.addEventListener("pointerup", (event) => {
      if (event.button === 2 && this.annotationDraft) this._finishAnnotation(event);
      if (event.button === 0 && this._promotionOnRelease) {
        const choose = this._promotionOnRelease;
        this._promotionOnRelease = null;
        window.setTimeout(choose, 0);
      }
    });
    this.board.addEventListener("pointercancel", () => {
      this._promotionOnRelease = null;
      this._cancelAnnotation(true);
    });

    // Keyboard parity for the click-to-move model. The board is one Tab stop
    // (see _applyRovingTabindex):
    //   • Arrow keys are not board-local — they bubble to the app's move
    //     navigation (← → step the game) like anywhere else on the page;
    //   • typing a square name ("e4") moves focus to that square;
    //   • Enter/Space on a square selects a movable piece, then selects a legal
    //     target to play — the pointer path minus the drag.
    this.board.addEventListener("keydown", (event) => {
      const square = event.target.closest(".square");
      if (!square) return;
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      if (event.key === "Enter" || event.key === " " || event.key === "Spacebar") {
        // Swallow the default button activation so Space doesn't also scroll and
        // Enter doesn't fire a redundant synthetic click.
        event.preventDefault();
        this._typedFile = null;
        this._keyActivatedAt = Date.now();
        this._handleSquareActivation(square.dataset.square);
        return;
      }
      const pending = this._typedFile && Date.now() - this._typedAt < 1500 ? this._typedFile : null;
      const typed = typedSquare(pending, event.key);
      this._typedFile = typed.pending;
      this._typedAt = Date.now();
      if (!typed.handled) return;
      // A file letter here is part of a square name, not a page shortcut (F flips).
      event.preventDefault();
      event.stopPropagation();
      if (typed.square && this.squares.has(typed.square)) {
        this.squares.get(typed.square).focus();
        this._applyRovingTabindex(typed.square);
      }
    });

    // Assistive tech activates a square with a click and no pointer press
    // (event.detail === 0): route it through the same select/play flow.
    this.board.addEventListener("click", (event) => {
      if (event.detail !== 0 || Date.now() - (this._keyActivatedAt || 0) < 400) return;
      const square = event.target.closest(".square");
      if (square) this._handleSquareActivation(square.dataset.square);
    });
  }

  // Shared by the keyboard handler above: activate a square — play into a legal
  // target when a piece is selected, else select/deselect the square. Split out
  // so the Enter/Space flow has one home (the pointer path intentionally keeps
  // its own drag-aware flow).
  _handleSquareActivation(squareName) {
    this._pressed();
    if (this.selected && this.selected !== squareName) {
      const from = this.selected;
      if (isPromotionMove(from, squareName, this.legalMoves)) {
        this._setSelected(null);
        const board = this;
        resolveBoardMove({
          from,
          to: squareName,
          moves: this.legalMoves,
          board,
          play: (uci) => board.play(uci),
        });
        return;
      }
      const move = legalMoveFor(from, squareName, this.legalMoves);
      if (move) {
        this._setSelected(null);
        this.play(move);
        return;
      }
    }
    if (this.hasLegalFrom(squareName) && this.selected !== squareName) {
      this._setSelected(squareName);
    } else {
      this._setSelected(null);
    }
  }

  // Roving tabindex over the 64 square buttons: exactly ONE square stays in the
  // Tab order, so keyboard users don't Tab through 64 stops — typing a square
  // name moves focus inside the board instead. The tabbable square is the
  // remembered cursor (last typed square) when it still exists,
  // else the anchor on the player's home rank (e2 for White, e7 for Black —
  // the closest thing to a natural starting point on either orientation).
  // Called from _buildGrid (constructor + every orientation flip) and after
  // typed focus moves, keeping DOM focus and the tabbable square in sync.
  _applyRovingTabindex(anchor = null) {
    let tabbable = anchor || this._rovingSquare;
    if (!tabbable || !this.squares.has(tabbable)) {
      tabbable = this.orientation === "black" ? "e7" : "e2";
    }
    for (const [name, square] of this.squares) {
      square.tabIndex = name === tabbable ? 0 : -1;
    }
    this._rovingSquare = tabbable;
  }

  _beginDrag(squareName, event) {
    this._cancelDrag();
    const squareEl = this.squares.get(squareName);
    if (!squareEl || !squareEl.dataset.piece) return;
    this.dragFrom = squareName;
    const rect = this.board.getBoundingClientRect();
    this._dragRect = rect.width > 0 && rect.height > 0 ? rect : null;
    const size = rect.width / 8;
    const ghost = document.createElement("div");
    ghost.className = "drag-ghost";
    ghost.style.width = ghost.style.height = `${size}px`;
    ghost.innerHTML = pieceSvg(squareEl.dataset.piece);
    document.body.appendChild(ghost);
    this.ghost = ghost;
    squareEl.classList.add("dragging");
    this._moveGhost(event);
    const flushDrag = (e) => { if (!this.dragFrom) return; this._moveGhost(e); this._hoverTarget(e); };
    const move = (e) => {
      if (e.pointerId !== event.pointerId) return; // another finger
      if (typeof requestAnimationFrame !== "function") return flushDrag(e);
      this._dragPendingEvent = e;
      if (!this._dragRaf) this._dragRaf = requestAnimationFrame(() => { this._dragRaf = 0; const ev = this._dragPendingEvent; this._dragPendingEvent = null; if (ev) flushDrag(ev); });
    };
    const cancel = () => this._cancelDrag();
    this._dragOff = follow({ pointermove: move, pointerup: (e) => { if (e.pointerId === event.pointerId) this._endDrag(e); }, pointercancel: cancel, blur: cancel });
  }

  _moveGhost(event) {
    if (!this.ghost) return;
    const yOffset = event.pointerType === "touch" ? 40 : 0;
    this.ghost.style.transform = `translate3d(${event.clientX}px, ${event.clientY - yOffset}px, 0) translate(-50%, -50%)`;
  }

  _squareAt(event) {
    const rect = this._dragRect;
    if (rect && rect.width > 0 && rect.height > 0) {
      const col = Math.floor(((event.clientX - rect.left) / rect.width) * 8);
      const row = Math.floor(((event.clientY - rect.top) / rect.height) * 8);
      if (col < 0 || col > 7 || row < 0 || row > 7) return null;
      return `${files[this.orientation === "white" ? col : 7 - col]}${this.orientation === "white" ? 8 - row : row + 1}`;
    }
    const el = document.elementFromPoint(event.clientX, event.clientY);
    const square = el ? el.closest(".square") : null;
    return square && this.board.contains(square) ? square.dataset.square : null;
  }

  _hoverTarget(event) {
    const name = this._squareAt(event);
    const next = name && name !== this.dragFrom ? name : null;
    if (next === this._dragOverSquare) return;
    if (this._dragOverSquare) this.squares.get(this._dragOverSquare)?.classList.remove("drag-over");
    if (next) this.squares.get(next)?.classList.add("drag-over");
    this._dragOverSquare = next;
  }

  _endDrag(event) {
    const from = this.dragFrom;
    const deselect = this._deselectOnRelease;
    this._deselectOnRelease = false;
    this._cancelDrag();
    if (!from) return;
    const target = this._squareAt(event);
    // Same-square release is treated as a click: the piece stays selected so a
    // follow-up click on a target square plays the move — unless it was already
    // selected, in which case the second click toggles the selection off.
    if (target === from && deselect) {
      this._setSelected(null);
      return;
    }
    if (!target || target === from) return;
    if (isPromotionMove(from, target, this.legalMoves)) {
      this._draggedMove = `${from}${target}`;
      this._setSelected(null);
      const board = this;
      const moves = this.legalMoves;
      const fen = this.fen;
      // Opening an auto popover during pointerup lets the drag's following
      // click light-dismiss it immediately. Finish the gesture first.
      window.setTimeout(() => {
        if (board.fen !== fen) return;
        resolveBoardMove({ from, to: target, moves, board, play: (uci) => board.play(uci) });
      }, 0);
      return;
    }
    const move = legalMoveFor(from, target, this.legalMoves);
    if (move) {
      this._draggedMove = move;
      this._setSelected(null);
      this.play(move);
    } else this._setSelected(null);
  }

  _cancelDrag() {
    if (this._dragRaf) { cancelAnimationFrame(this._dragRaf); this._dragRaf = 0; }
    this._dragPendingEvent = null;
    this._dragOff = this._dragOff?.();
    if (this.dragFrom) this.squares.get(this.dragFrom)?.classList.remove("dragging");
    if (this._dragOverSquare) this.squares.get(this._dragOverSquare)?.classList.remove("drag-over");
    this.dragFrom = this._dragRect = this._dragOverSquare = null;
    if (this.ghost) { this.ghost.remove(); this.ghost = null; }
  }

  _beginAnnotation(squareName, event) {
    this._cancelAnnotation();
    withoutMenu();
    this.annotationDraft = { orig: squareName, dest: squareName, brush: this._inkMarks()?.brush(event) ?? eventBrushCode(event, { isMac: this._isMac }) };
    this._renderArrows();
    this._inkMarks()?.begin(event);
    const cancel = () => this._cancelAnnotation(true);
    this._annotOff = follow({
      pointermove: (e) => this._redraft(this._draftAt(e)),
      pointerup: (e) => { if (e.button === 2) this._finishAnnotation(e); },
      pointercancel: cancel, blur: cancel,
      keydown: (e) => { if (e.key === "Escape" && this.annotationDraft) { e.preventDefault(); cancel(); } },
    });
  }

  // Where a press would end now, and in which color.
  _draftAt(event) {
    const ink = this._inkMarks();
    return { dest: ink?.dest(event) ?? this._squareAt(event), brush: ink?.brush(event) ?? eventBrushCode(event, { isMac: this._isMac }) };
  }

  _redraft(change) {
    const draft = this.annotationDraft;
    if (!draft || Object.entries(change).every(([key, value]) => draft[key] === value)) return;
    this.annotationDraft = { ...draft, ...change };
    this._renderArrows();
  }

  _cancelAnnotation(repaint = false) {
    const had = Boolean(this.annotationDraft);
    this._annotOff?.();
    this._annotOff = null;
    this.annotationDraft = null;
    if (repaint && had) this._renderArrows();
  }

  _finishAnnotation(event) {
    if (!this.annotationDraft) return;
    const { orig } = this.annotationDraft, { dest, brush } = this._draftAt(event);
    this._cancelAnnotation();
    if (!dest) this._renderArrows();
    else if (dest === orig) this._toggleHighlight(orig, brush);
    else this._changeMarks(() => { this.arrows = toggleArrowList(this.arrows, orig, dest, brush); });
  }

  setAnnotations(arrows, circles) {
    this.arrows = Array.isArray(arrows) ? arrows.slice() : [];
    this.highlights = new Set(Array.isArray(circles) ? circles : []);
    this._updateClasses();
    this._renderArrows();
  }

  // A press gives up a premove. The marks stay: only holding on clears them all.
  _pressed() {
    if (this.premove) this.setPremove(null);
    this.onCancel?.();
  }

  clearMarks() {
    if (this._marks().length) this._changeMarks(() => { this.arrows = []; this.highlights = new Set(); }, { wiped: true });
  }

  setPremove(move) {
    this.premove = move || null;
    this._updateClasses();
  }

  // `back` says this render steps back through existing history rather than
  // landing a new move: it stays quiet (the undone move's cue already played)
  // and keeps no pulse. Which way the pieces travel, and which of them move, is
  // read from the two positions (`boardTransition`), so every board — a
  // repertoire step, a takeback, an analysis branch — gets the same motion
  // without its caller having to say which direction the user went.
  setPosition({ fen, legalMoves = [], lastMove = null, cue, back = false, carried = false }) {
    this.peek(null);
    const fenChanged = this.fen !== fen;
    // The position itself, without the clocks: a confirmed render that differs
    // only in halfmove/fullmove is the same position arriving twice, not a move.
    const positionChanged = positionKey(this.fen) !== positionKey(fen);
    const prevFen = this.fen;
    if (fenChanged) {
      this._cancelPromotion?.();
      this._promotionOnRelease = null;
    }
    // A same-position refresh (an autosave, a re-render) must not yank a piece
    // out of the user's hand: keep the drag and selection while they stay legal.
    const held = this.dragFrom || this.selected;
    const keepInteraction = held && legalMoves.some((move) => move.startsWith(held)) &&
      (!fenChanged || parseFenBoard(prevFen)[held] === parseFenBoard(fen)[held]);
    if (!keepInteraction) this._cancelDrag();

    // What this change moved, and the travel it needs, read NOW — before any DOM
    // write (no forced reflow) and off the positions rather than off `lastMove`.
    // A position change is read as a transition; anything wider than one move
    // comes back null and is drawn as a cut rather than a slide from a square no
    // piece ever stood on.
    const transition = fenChanged && this._hadPosition ? boardTransition(prevFen, fen) : null;
    const motion = transition ? moveMotion(transition, (square) => this.squares.get(square)) : null;

    this.fen = fen;
    this.legalMoves = legalMoves;
    if (!keepInteraction) {
      this.selected = null;
      this.dragFrom = null;
    }
    // A same-position refresh keeps the badge, so it doesn't pop in again.
    if (fenChanged || this.lastMove !== lastMove) this.moveBadge = null;
    this.lastMove = lastMove;
    this._cancelAnnotation();
    // The arrows and circles belong to the position they were drawn on. A
    // position change drops them; a same-position refresh (an autosave, a
    // re-render) keeps them. Nothing is notified: they were saved already.
    if (positionChanged) {
      this.premove = null;
      this.arrows = [];
      this.highlights = new Set();
      // Engine and better-move arrows describe the position they were computed
      // on; the caller draws the new position's once it knows them.
      this.engineArrow = this.betterArrow = null;
      this.engineArrows = [];
    }
    if (fenChanged) {
      this.squares.forEach((square) => square.classList.remove("is-fallen"));
      this._renderPieces();
      // A drag (or a caller that `carried` it) left the piece on its target: the slide would
      // replay the drop backwards. The mark covers one position change only.
      const dragged = carried || Boolean(this._draggedMove && lastMove && lastMove.startsWith(this._draggedMove));
      this._draggedMove = null;
      const slideMs = MOVE_ANIM_SPEED_MS[pref("moveAnimSpeed")] || MOVE_ANIM_SPEED_MS.normal;
      const slides = Boolean(motion) && pref("moveAnim") && !dragged;
      if (motion) playMoveMotion(motion, (sq) => this.squares.get(sq), slides, slideMs);
      if (this.overlay) this.overlay.dataset.settleAt = String((globalThis.performance?.now?.() ?? 0) + (slides ? slideMs : 0));
      // A step back is quiet: the undone move's cue played when it was made.
      if (positionChanged && transition && lastMove && !back) this._feedbackForMove(prevFen, fen, lastMove, cue);
    }
    this._hadPosition = true;
    this._updateClasses();
    this._renderArrows(positionChanged);
  }

  setMoveBadge(squareName, classification, label) {
    this.moveBadge = !squareName ? null : {
      square: squareName,
      classification: String(classification || "unknown").toLowerCase(),
      label: label || classification || "",
    };
    this._syncMoveBadge();
  }

  // Chirp a sound for the move and pulse its destination, off the final rendered
  // position (the slide is played by `playMoveMotion`, which also disposes of any
  // held victim when the animation is off).
  // `cue` is the caller's own sound for this move (a drill's right/wrong, or false
  // to stay quiet); without it the change itself picks the cue. One move is one
  // sound: a caller may render the same move twice (an optimistic landing, then
  // the confirmed position), and the second render of it stays quiet.
  _feedbackForMove(prevFen, fen, lastMove, cue) {
    let mv = null, inCheck = false;
    try {
      const chess = new Chess(prevFen);
      mv = chess.move({ from: lastMove.slice(0, 2), to: lastMove.slice(2, 4), promotion: lastMove[4] });
      if (!mv) return;
      const movedKey = positionKey(chess.fen());
      if (movedKey !== positionKey(fen) && movedKey !== positionKey(new Chess(fen).fen())) return;
      inCheck = chess.isCheck();
      if (chess.isCheckmate()) this.squares.get(chess.findPiece({ type: "k", color: chess.turn() })[0])?.classList.add("is-fallen");
    } catch { return; }
    if (cue === undefined) {
      cue = inCheck ? "check" : mv.flags.includes("p") ? "promotion" : (mv.flags.includes("k") || mv.flags.includes("q")) ? "castle" : (mv.flags.includes("c") || mv.flags.includes("e")) ? "capture" : "move";
    }
    // A board on a page nobody is looking at makes no sound.
    if (cue && !this.board.closest?.(".view:not(.is-active)")) playSound(cue);
    if (pref("lastMovePulse")) this._pulseSquare(lastMove.slice(2, 4));
  }

  _pulseSquare(square) {
    const el = this.squares.get(square);
    if (!el) return;
    el.classList.remove("move-pulse");
    // rAF lets the removal commit to a frame before re-adding, avoiding forced reflow.
    requestAnimationFrame(() => {
      el.classList.add("move-pulse");
      window.setTimeout(() => el.classList.remove("move-pulse"), 500);
    });
  }

  // The FEN is the DOM's only authority: every square is reconciled against the
  // position, never against what an earlier render happened to leave behind.
  //
  // A capture mounts a detached copy of the victim (.piece-caught) into the
  // square the mover lands on, so that square briefly holds TWO .piece elements.
  // Keying the no-op check on `data-piece` alone, and removing at most one
  // element, meant the next render took away one of the two and left the other:
  // once the FEN empties that square, `data-piece` already reads "" and matches
  // the FEN, so no later render revisited it and a captured piece stayed on the
  // board for good. A held ←/→ is exactly the overlap — the next position
  // arrives while the previous capture's clone is still fading.
  _renderPieces() {
    const pieces = parseFenBoard(this.fen);
    this.squares.forEach((square, squareName) => {
      const piece = pieces[squareName];
      const desired = piece || "";
      const nodes = square.querySelectorAll(".piece");
      const own = nodes.length - square.querySelectorAll(".piece-caught").length;
      // Settled means: the cached letter is this square's letter, and it draws
      // exactly one own piece when the FEN has one and none when it has none.
      if (square.dataset.piece === desired && nodes.length === own && own === (piece ? 1 : 0)) return;
      square.dataset.piece = desired;
      // Keep the accessible name in lockstep with the rendered piece so
      // keyboard users hear what is on the square, not just its coordinates.
      square.setAttribute("aria-label", piece ? `${pieceLabel(piece)} ${squareName}` : squareName);
      // Swap every piece element (clones and leftovers included) so coordinate
      // labels survive; a superseded capture clone goes with the position it was
      // drawn for.
      nodes.forEach((node) => node.remove());
      if (piece) square.insertAdjacentHTML("beforeend", pieceSvg(piece));
    });
  }

  // Force every piece to re-render with the current style (dataset cache busts
  // the no-op check in _renderPieces).
  redrawPieces() {
    this.squares.forEach((square) => {
      square.dataset.piece = "";
      square.querySelectorAll(".piece").forEach((node) => node.remove());
    });
    if (this.fen) this._renderPieces();
  }

  _updateClasses() {
    const legalTargets = new Set(pref("legalMoves") !== false && this.selected ? legalTargetsFrom(this.selected, this.legalMoves) : []);
    this.squares.forEach((square, squareName) => {
      square.classList.toggle("selected", this.selected === squareName);
      square.classList.toggle("legal", legalTargets.has(squareName));
      square.classList.toggle("premove", Boolean(this.premove &&
        (this.premove.slice(0, 2) === squareName || this.premove.slice(2, 4) === squareName)));
      // Keyboard selection state must be visible to assistive tech too: the
      // Enter/Space pick-and-move flow toggles .selected, so mirror it as
      // aria-pressed on the square button.
      square.setAttribute("aria-pressed", String(this.selected === squareName));
    });
    // Update last-move only on the squares that actually changed (prev vs next).
    const next = pref("lastMoveHighlight") !== false && this.lastMove ? [this.lastMove.slice(0, 2), this.lastMove.slice(2, 4)] : [];
    const prev = this._lastMoveSqs || [];
    const toUpdate = new Set([...prev, ...next]);
    const nextSet = new Set(next);
    toUpdate.forEach((sq) => this.squares.get(sq)?.classList.toggle("last-move", nextSet.has(sq)));
    this._lastMoveSqs = next;
    this._syncMoveBadge();
  }

  _syncMoveBadge() {
    // A preview owns its last-move tint, even while the real move is regraded.
    const showBadges = pref("moveBadges") !== false;
    const classification = showBadges ? (this._peekReal ? this._peekClass : this.moveBadge?.classification) : null;
    const group = classGroup(classification);
    if (group) this.board.dataset.moveClass = group;
    else delete this.board.dataset.moveClass;
    if (this._peekReal) return;
    // Selecting a piece re-syncs classes: an unchanged badge stays put rather than being
    // re-inserted, which would replay its entrance animation.
    const activeBadge = showBadges ? this.moveBadge : null;
    const key = activeBadge ? `${activeBadge.square}|${activeBadge.classification}|${activeBadge.label}` : "";
    if (
      key && key === this._badgeKey &&
      this._badgeEl === this.squares.get(activeBadge.square) &&
      this._badgeEl.querySelector(".square-badge")
    ) return;
    this._badgeKey = key;
    // Clear previous badge from exactly the one tracked square (not a 64-square scan).
    this._badgeEl?.querySelector(".square-badge")?.remove();
    this._badgeEl = null;
    // The last-move squares take the grade's colour (styles.css), so the tint and the
    // badge read as one mark.
    if (!activeBadge) return;
    const square = this.squares.get(activeBadge.square);
    if (!square) return;
    this._badgeEl = square;
    const cls = activeBadge.classification.replace(/[^a-z0-9_-]/g, "");
    const label = activeBadge.label;
    square.insertAdjacentHTML(
      "beforeend",
      html`<span class="square-badge class-${cls}">${label}</span>`
    );
  }

  _setSelected(squareName) {
    if (this.selected === squareName) return;
    this.selected = squareName;
    this._updateClasses();
  }

  _toggleHighlight(squareName, brush = "G") {
    this._changeMarks(() => { this.highlights = toggleCircleSet(this.highlights, squareName, brush); });
  }

  hasLegalFrom(squareName) {
    return this.legalMoves.some((move) => move.startsWith(squareName));
  }

  play(moveUci) {
    if (this.onMove) this.onMove(moveUci, this.fen);
  }
}
