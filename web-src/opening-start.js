import "./opening-start.css";
import "./views/shared/first-state.css";
import { html } from "./html.js";
import { createDraft, written } from "./opening-draft.js";
import { createOpeningTree } from "./opening-tree.js";
import { keepStartDraft, startDraft } from "./build-layout-prefs.js";

// Where a repertoire begins: a side, an opening picked or moves of one's own, and a
// name. The openings are the boughs of a tree that grows from the board: pick one
// and its line goes in, then what can be played after it grows in its place. The
// Library shows it beside a board of its own; Repertoire beside the board it has.

const STEP_MS = 420;
const SIDE_KEY = "prepforge.start_side";
export const UNNAMED = "New repertoire";

const sideButton = (value, label) => html`<button type="button" class="seg-btn" data-side="${value}"><span class="color-dot ${value}"></span>${label}</button>`;
export const openingStartHtml = () => html`<header class="start-head"><h2 class="start-title" aria-level="1">Play your opening</h2><div class="start-tools"><div class="seg" role="group" aria-label="Your color">${sideButton("white", "White")}${sideButton("black", "Black")}</div></div></header><div class="start-list" role="group" aria-label="Opening"></div><div class="start-moves"></div><form class="written-line start-name-line" novalidate><input type="text" name="name" aria-label="Name" placeholder="${UNNAMED}" maxlength="80" autocomplete="off" enterkeyhint="done" /><button type="submit" class="btn primary onward" data-testid="start-go">Create</button></form>`;
const rowsHtml = ({ rows, picked, base }, known) => html`${rows.map((row, i) => html`<button type="button" class="start-row${known.has(row.name) ? "" : " is-new"}" style="--i:${i}" aria-pressed="${i === picked}" data-row="${i}"><span class="start-name">${row.name}</span><span class="start-move">${written(row.sans, base)}</span></button>`)}`;
const movesHtml = (sans) => (sans.length
  ? html`<button type="button" class="btn icon" data-start="back" aria-label="Take back" title="Take back"><svg class="bi" viewBox="0 0 24 24" aria-hidden="true"><path d="M15 6l-6 6 6 6"/></svg></button><span class="start-written"><bdi>${written(sans)}</bdi></span>`
  : html`<button type="button" class="btn" data-start="import">Import PGN</button>`);

// `show` draws a position on the board beside the list and `point` its arrows
// (all of them, and the one to stress); a move made there comes back through
// play(uci), and stop() holds the playback while a piece is in hand. `actions` are
// go({ name, color, sans }) and import({ name, color }). A line plays only while
// `active()` says its page is the one on screen; resume() starts one that was held
// back or cut short over, and grows the tree the first time it is seen.
export function mountOpeningStart(host, { show, point, actions, active = () => true, reducedMotion = () => globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches || document.documentElement.dataset.motion === "reduce" }) {
  let draft = null, timer = 0, at = 0; // at: how many of the moves the board shows
  let named = false; // the player wrote the name
  let known = new Set(), seen = false;
  const tree = createOpeningTree(host), $ = (selector) => host.querySelector(selector);

  // What is on this screen survives a look at another page, and a refresh.
  const keep = () => keepStartDraft(draft.begun || named ? { side: draft.side, sans: draft.step.sans, name: named ? $("input").value : "" } : null);
  const stop = () => { clearTimeout(timer); timer = 0; };
  const put = (ply, more) => {
    const { fen, uci } = draft.step.path[at = ply];
    show({ fen, lastMove: uci, side: draft.side, heard: true, ...more });
  };
  const firsts = () => { const { rows, base, sans } = draft.step; return base === sans.length && at === base ? rows.map((row) => row.ucis[0]) : []; };

  function paint({ focus = "" } = {}) {
    const { step, side } = draft, grow = step.rows.some((row) => !known.has(row.name));
    for (const button of host.querySelectorAll("[data-side]")) {
      button.classList.toggle("is-active", button.dataset.side === side);
      button.setAttribute("aria-pressed", String(button.dataset.side === side));
    }
    $(".start-list").innerHTML = rowsHtml(step, known);
    $(".start-moves").innerHTML = movesHtml(step.sans);
    if (!named) $("input").value = draft.name;
    if (focus) ($(focus) || $('.start-row')).focus();
    tree.paint(step.rows, step.picked, grow && seen);
    known = new Set(step.rows.map((row) => row.name));
    point(firsts());
    keep();
  }

  // Plays the picked line from where its row starts, then grows what follows it.
  function run() {
    stop();
    const end = draft.step.sans.length;
    put(draft.step.base, { back: true });
    if (!active()) return;
    const step = () => {
      put(at + 1);
      if (at < end) return false;
      timer = 0;
      const kept = host.contains(document.activeElement) && document.activeElement.matches?.(".start-row");
      if (draft.grow()) paint({ focus: kept ? '.start-row' : "" });
      return true;
    };
    if (reducedMotion()) while (!step());
    else (function next() { timer = setTimeout(() => { if (!step()) next(); }, STEP_MS); })();
  }
  function pick(index) {
    draft.pick(index);
    at = draft.step.base;
    paint({ focus: '.start-row[aria-pressed="true"]' });
    run();
  }

  function takeBack(options) {
    stop();
    draft.back();
    put(draft.step.sans.length, { back: true });
    paint(options);
  }
  // ← and → look along the line; a move played from there takes its place.
  function look(ply, more) {
    stop();
    if (ply < 0 || ply > draft.step.sans.length) return;
    put(ply, more);
    point(firsts());
  }

  host.addEventListener("click", (event) => {
    const row = event.target.closest("[data-row]");
    if (row) return pick(Number(row.dataset.row));
    const side = event.target.closest("[data-side]")?.dataset.side;
    if (side) {
      stop();
      localStorage.setItem(SIDE_KEY, side);
      draft.turn(side);
      paint();
      return put(draft.step.sans.length, { back: true });
    }
    const act = event.target.closest("[data-start]")?.dataset.start;
    if (act === "back") {
      return takeBack({ focus: '[data-start="back"]' });
    }
    if (act) actions[act]({ name: named ? $("input").value.trim() : "", color: draft.side });
  });
  host.addEventListener("submit", (event) => {
    event.preventDefault();
    stop();
    void actions.go({ name: $("input").value.trim(), color: draft.side, sans: draft.step.sans });
  });
  // The name follows the moves until the player writes one; an emptied one follows again.
  host.addEventListener("input", (event) => { named = event.target.value.trim() !== ""; keep(); });
  host.addEventListener("focusout", (event) => { if (!named && event.target.name === "name") event.target.value = draft.name; });
  // Pointing at a row points at its move on the board.
  const hint = (event) => {
    if (event.pointerType === "touch") return;
    const ucis = firsts();
    if (ucis.length) point(ucis, event.type === "pointerover" ? draft.step.rows[event.target.closest("[data-row]")?.dataset.row]?.ucis[0] : null);
  };
  host.addEventListener("pointerover", hint);
  host.addEventListener("pointerleave", hint);

  return {
    open() {
      stop();
      const left = startDraft();
      draft = createDraft((left?.side || localStorage.getItem(SIDE_KEY)) === "black" ? "black" : "white");
      if (left) draft.load(left.sans);
      named = !!left?.name;
      known = new Set();
      seen = active();
      host.innerHTML = openingStartHtml();
      if (named) $("input").value = left.name;
      put(draft.step.sans.length, { back: true, heard: false });
      paint();
    },
    play(uci) {
      stop();
      if (!draft.play(uci, at)) return;
      put(draft.step.sans.length, { back: false });
      paint();
    },
    stop,
    takeBack,
    stepBack() { look(at - 1, { back: true }); },
    stepForward() { look(at + 1); },
    get side() { return draft.side; },
    get begun() { return draft.begun || named; },
    resume() {
      if (!seen) { seen = true; tree.paint(draft.step.rows, draft.step.picked, true); }
      if (at < draft.step.sans.length && !timer) run();
    },
  };
}
