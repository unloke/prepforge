import { modalDialog, openModal } from "../core/dialog.js";
import { html } from "../html.js";
import { defaultGenerateMoves, generateBudget, GENERATE_MOVE_STEP, MAX_GENERATE_MOVES } from "../engine/build-generate-settings.js";

const formatMoves = new Intl.NumberFormat("en-US");

export function showBuildGenerateDialog(userToMove) {
  const dialog = modalDialog("generate-modal");
  dialog.innerHTML = html`
    <h2 class="modal-title">Generate moves from this position</h2>
    <div class="modal-body">
      <div class="generate-range-heading">
        <label for="generate-move-limit">Maximum new moves</label>
        <output for="generate-move-limit" aria-live="off"></output>
      </div>
      <input class="generate-range" id="generate-move-limit" type="range"
        min="${GENERATE_MOVE_STEP}" max="${MAX_GENERATE_MOVES}" step="${GENERATE_MOVE_STEP}"
        value="${defaultGenerateMoves(userToMove)}">
      <div class="generate-range-endpoints" aria-hidden="true">
        <span>${GENERATE_MOVE_STEP}</span>
        <span>${formatMoves.format(MAX_GENERATE_MOVES)}</span>
      </div>
    </div>
    <div class="modal-footer">
      <button class="btn ghost" type="button" data-action="cancel">Cancel</button>
      <button class="btn primary" type="button" data-action="ok">Generate</button>
    </div>
  `;
  const slider = dialog.querySelector(".generate-range");
  const output = dialog.querySelector("output");
  function updateValue() {
    output.value = formatMoves.format(slider.valueAsNumber);
  }
  slider.addEventListener("input", updateValue);
  updateValue();

  return new Promise(resolve => {
    const close = openModal(dialog, { initialFocus: slider, onDismiss: () => finish(null) });
    function finish(value) {
      close();
      resolve(value);
    }
    dialog.querySelector('[data-action="cancel"]').onclick = () => finish(null);
    dialog.querySelector('[data-action="ok"]').onclick = () => finish(generateBudget(slider.valueAsNumber));
  });
}
