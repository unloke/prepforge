import { modalDialog, openModal } from "../core/dialog.js";
import { html } from "../html.js";
import { DEFAULT_COVERAGE_PERCENT, GENERATE_PLIES } from "../engine/build-generate-settings.js";

export function showBuildGenerateDialog() {
  const dialog = modalDialog("generate-modal");
  dialog.innerHTML = html`
    <h2 class="modal-title">Generate moves from this position</h2>
    <div class="modal-body">
      <div class="generate-range-heading">
        <label for="generate-coverage">Coverage over ${GENERATE_PLIES / 2} moves</label>
        <output for="generate-coverage" aria-live="off"></output>
      </div>
      <input class="generate-range" id="generate-coverage" type="range"
        min="5" max="100" step="5"
        value="${DEFAULT_COVERAGE_PERCENT}">
      <div class="generate-range-endpoints" aria-hidden="true">
        <span>5%</span>
        <span>100%</span>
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
    output.value = `${slider.valueAsNumber}%`;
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
    dialog.querySelector('[data-action="ok"]').onclick = () => finish(slider.valueAsNumber / 100);
  });
}
