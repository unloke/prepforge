import { modalDialog, openModal } from "../core/dialog.js";
import { html } from "../html.js";
import { defaultGenerateMoves, generateBudget, GENERATE_MOVE_STEP, MAX_GENERATE_MOVES } from "../engine/build-generate-settings.js";

const formatMoves = new Intl.NumberFormat("en-US");
const fineStep = GENERATE_MOVE_STEP;
const coarseStep = 100;

export function showBuildGenerateDialog(userToMove) {
  let moves = defaultGenerateMoves(userToMove);
  const choices = [
    { label: "Focused", moves: 40 },
    { label: "Standard", moves },
    { label: "Deep", moves: 1000 },
  ];
  const dialog = modalDialog("generate-modal");
  dialog.innerHTML = html`
    <h2 class="modal-title">Generate moves from this position</h2>
    <div class="modal-body">
      <fieldset class="generate-options">
        <legend>Maximum new moves</legend>
        ${choices.map(choice => html`
          <label class="generate-option">
            <input type="radio" name="generate-size" value="${choice.moves}" ${choice.moves === moves ? "checked" : ""}>
            <span>${choice.label}</span>
            <strong>${formatMoves.format(choice.moves)}</strong>
          </label>
        `)}
      </fieldset>
      <details class="generate-fine">
        <summary>Fine-tune <span data-custom-moves hidden></span></summary>
        <div class="generate-stepper">
          <button class="btn ghost" type="button" data-change="${-coarseStep}" aria-label="Subtract 100 moves">−100</button>
          <button class="btn ghost" type="button" data-change="${-fineStep}" aria-label="Subtract 2 moves">−2</button>
          <output aria-label="Maximum new moves">${formatMoves.format(moves)}</output>
          <button class="btn ghost" type="button" data-change="${fineStep}" aria-label="Add 2 moves">+2</button>
          <button class="btn ghost" type="button" data-change="${coarseStep}" aria-label="Add 100 moves">+100</button>
        </div>
        <div class="generate-endpoints">
          <button class="btn ghost" type="button" data-limit="${fineStep}">Min ${fineStep}</button>
          <button class="btn ghost" type="button" data-limit="${MAX_GENERATE_MOVES}">Max ${formatMoves.format(MAX_GENERATE_MOVES)}</button>
        </div>
      </details>
    </div>
    <div class="modal-footer">
      <button class="btn ghost" type="button" data-action="cancel">Cancel</button>
      <button class="btn primary" type="button" data-action="ok">Generate</button>
    </div>
  `;
  const radios = [...dialog.querySelectorAll('input[type="radio"]')];
  const output = dialog.querySelector("output");
  const custom = dialog.querySelector("[data-custom-moves]");

  function select(next) {
    moves = Math.min(MAX_GENERATE_MOVES, Math.max(fineStep, next));
    let matchesPreset = false;
    for (const radio of radios) {
      radio.checked = Number(radio.value) === moves;
      matchesPreset ||= radio.checked;
    }
    const display = formatMoves.format(moves);
    output.value = display;
    custom.hidden = matchesPreset;
    custom.textContent = display;
  }

  return new Promise(resolve => {
    const close = openModal(dialog, {
      initialFocus: dialog.querySelector(":checked"),
      onDismiss: () => finish(null),
    });
    function finish(value) {
      close();
      resolve(value);
    }
    dialog.addEventListener("change", event => select(Number(event.target.value)));
    dialog.addEventListener("click", event => {
      const button = event.target.closest("button");
      if (!button) return;
      if (button.dataset.action === "cancel") finish(null);
      if (button.dataset.action === "ok") finish(generateBudget(moves));
      if (button.dataset.change) select(moves + Number(button.dataset.change));
      if (button.dataset.limit) select(Number(button.dataset.limit));
    });
  });
}
