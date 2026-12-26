import "../generate-dialog.css";
import { modalDialog, openModal } from "../core/dialog.js";
import { html } from "../html.js";
import { createClock, out } from "../views/shared/stage.js";
import { createGenerateTree } from "../views/generate-tree.js";
import { DEFAULT_REPLY_COVERAGE, DEFAULT_TRUNK_MOVES, MAX_TRUNK_MOVES } from "../engine/build-generate-settings.js";

// The player's own moves from `node` on: how many its main line already has, and
// the number the next one carries.
function lineSoFar({ node, color, line }) {
  const [, turn, , , , number] = node.fen.split(" ");
  const own = color === "black" ? "b" : "w";
  return {
    saved: line.filter((move) => move.fen.split(" ")[1] !== own).length,
    first: Number(number) + (turn === "b" && own === "w" ? 1 : 0),
  };
}

// Resolves to { moves, coverage }, or null when it was closed.
export function showBuildGenerateDialog({ node, color, line }) {
  const { saved, first } = lineSoFar({ node, color, line });
  const max = Math.max(MAX_TRUNK_MOVES, saved + 10), min = Math.max(1, saved);
  const start = { moves: Math.max(DEFAULT_TRUNK_MOVES, saved + 4), coverage: DEFAULT_REPLY_COVERAGE };
  const dialog = modalDialog("generate-modal");
  dialog.innerHTML = html`
    <h2 class="modal-title">Generate moves</h2>
    <div class="modal-body">
      <div class="generate-field">
        <label for="generate-trunk">Main line</label>
        <output for="generate-trunk"></output>
      </div>
      <div class="generate-tree">
        <input id="generate-trunk" type="range" min="0" max="${max}" step="1" value="${start.moves}">
        <svg aria-hidden="true"></svg>
      </div>
      <div class="generate-field">
        <label for="generate-replies" title="Weighted by playing strength, game history and engine analysis">Reply target</label>
        <output for="generate-replies"></output>
      </div>
      <input class="generate-replies" id="generate-replies" type="range" min="0" max="90" step="10" value="${start.coverage * 100}">
    </div>
    <div class="modal-footer">
      <button class="btn" type="button" data-action="cancel">Cancel</button>
      <button class="btn primary" type="button" data-action="ok">Generate</button>
    </div>
  `;
  const trunk = dialog.querySelector("#generate-trunk"), replies = dialog.querySelector("#generate-replies");
  const [depth, share] = dialog.querySelectorAll("output");
  const tree = createGenerateTree(dialog.querySelector("svg"), { max, saved, first, from: node.uci ? node.san : "" });
  const clock = createClock(dialog);
  let shown = { moves: min, coverage: 0 }, glide = 0;

  function update({ slow = false } = {}) {
    if (trunk.valueAsNumber < min) trunk.value = min;
    const to = { moves: trunk.valueAsNumber, coverage: replies.valueAsNumber / 100 }, from = shown, mine = ++glide;
    depth.value = `to move ${first + to.moves - 1}`;
    trunk.setAttribute("aria-valuetext", depth.value);
    share.value = to.coverage ? `${replies.value}%` : "main line only";
    replies.setAttribute("aria-valuetext", share.value);
    void clock.tween(slow ? 900 : 180, (k) => {
      if (mine !== glide) return;
      shown = { moves: from.moves + (to.moves - from.moves) * k, coverage: from.coverage + (to.coverage - from.coverage) * k };
      tree.draw(shown);
    }, { ease: out });
  }
  dialog.addEventListener("input", () => update());
  update({ slow: true });

  return new Promise((resolve) => {
    const close = openModal(dialog, { initialFocus: trunk, onDismiss: () => finish(null) });
    function finish(value) {
      close();
      resolve(value);
    }
    dialog.querySelector('[data-action="cancel"]').onclick = () => finish(null);
    dialog.querySelector('[data-action="ok"]').onclick = () =>
      finish({ moves: trunk.valueAsNumber, coverage: replies.valueAsNumber / 100 });
  });
}
