import { showInputModal } from "../core/modals.js";
import { DEFAULT_GENERATE_DETAIL, GENERATE_DETAIL_STEPS, generateBudget } from "../engine/build-generate-settings.js";

export function showBuildGenerateDialog() {
  return showInputModal({
    title: "Generate moves from this position",
    okLabel: "Generate",
    fields: [
      {
        name: "detail",
        label: "Preparation size",
        type: "range",
        default: DEFAULT_GENERATE_DETAIL,
        min: 0,
        max: GENERATE_DETAIL_STEPS,
        startLabel: "Focused",
        endLabel: "Extended",
      },
      { name: "budget", label: "", type: "stat", unit: "moves for your side" },
    ],
    onInput: ({ detail }, overlay) => {
      const limit = `Up to ${generateBudget(detail)}`;
      overlay.querySelector('[data-note="budget"] b').textContent = limit;
      overlay.querySelector('[name="detail"]').setAttribute("aria-valuetext", `${limit} moves for your side`);
    },
  });
}
