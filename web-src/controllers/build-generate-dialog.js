import { showInputModal } from "../core/modals.js";
import { DEFAULT_GENERATE_MOVES, GENERATE_MOVE_STEP, MAX_GENERATE_MOVES } from "../engine/build-generate-settings.js";

export function showBuildGenerateDialog() {
  return showInputModal({
    title: "Generate moves from this position",
    okLabel: "Generate",
    fields: [
      {
        name: "move_limit",
        label: "Preparation size",
        type: "range",
        default: DEFAULT_GENERATE_MOVES,
        min: GENERATE_MOVE_STEP,
        max: MAX_GENERATE_MOVES,
        step: GENERATE_MOVE_STEP,
        startLabel: "Focused",
        endLabel: "Extended",
      },
      { name: "budget", label: "", type: "stat", unit: "new moves" },
    ],
    onInput: ({ move_limit }, overlay) => {
      const limit = `Up to ${move_limit}`;
      overlay.querySelector('[data-note="budget"] b').textContent = limit;
      overlay.querySelector('[name="move_limit"]').setAttribute("aria-valuetext", `${limit} new moves`);
    },
  });
}
