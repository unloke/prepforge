import { showInputModal } from "../core/modals.js";
import { defaultGenerateMoves, generateBudget, GENERATE_MOVE_STEP, MAX_GENERATE_MOVES } from "../engine/build-generate-settings.js";

export function showBuildGenerateDialog(userToMove) {
  return showInputModal({
    title: "Generate moves from this position",
    okLabel: "Generate",
    fields: [{
      name: "move_limit",
      label: "Maximum new moves (2–2,000)",
      type: "number",
      default: defaultGenerateMoves(userToMove),
      min: GENERATE_MOVE_STEP,
      max: MAX_GENERATE_MOVES,
      step: GENERATE_MOVE_STEP,
    }],
    onSubmit: ({ move_limit }, close) => close(generateBudget(move_limit)),
  });
}
