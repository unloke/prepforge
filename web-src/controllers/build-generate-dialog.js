import { showInputModal } from "../core/modals.js";

import { STOCKFISH_MIN_DEPTH, STOCKFISH_MAX_DEPTH } from "../core/prefs.js";
import { DEFAULT_MIN_BRANCH_REACH } from "../engine/build-generate-settings.js";

export const GEN_MAX_PLY_DEPTH = 20;
const GEN_MAX_OWN_MOVES = GEN_MAX_PLY_DEPTH / 2;
const GEN_DEFAULT_OWN_MOVES = 6;

export function generateDialogFields(rating, depth) {
  return [
    {
      name: "own_moves",
      label: `Full moves deep (1-${GEN_MAX_OWN_MOVES})`,
      type: "number",
      hint: "Number of your moves to prepare along each included line, from this position.",
      default: GEN_DEFAULT_OWN_MOVES,
      min: 1,
      max: GEN_MAX_OWN_MOVES,
      group: "Coverage",
    },
    {
      name: "min_branch_reach",
      label: "Minimum branch reach (%)",
      hint: "Minimum estimated chance of reaching a new fork from this position.",
      type: "number",
      default: DEFAULT_MIN_BRANCH_REACH * 100,
      min: 0.1,
      max: 100,
      step: 0.1,
      group: "Coverage",
    },
    // Defaults to the player's own strength (Settings → Playing strength), so the
    // tree leans toward replies THEIR opponents actually play.
    {
      name: "maia_rating",
      label: "Opponent rating (600-2600)",
      type: "number",
      default: rating,
      min: 600,
      max: 2600,
      group: "Engines",
    },
    // Per-position Stockfish search depth for this run; Settings holds the default.
    {
      name: "engine_depth",
      label: `Engine depth (${STOCKFISH_MIN_DEPTH}-${STOCKFISH_MAX_DEPTH})`,
      type: "number",
      default: depth,
      min: STOCKFISH_MIN_DEPTH,
      max: STOCKFISH_MAX_DEPTH,
      group: "Engines",
    },
    // Last in the body, above the buttons: the estimate of what this run adds.
    // The label is the range the knobs produce; `unit` names it.
    { name: "estimate", label: "", type: "stat", unit: "estimated new moves" },
  ];
}

// `userToMove`: whose turn it is at the anchor. Your first move starts the tree
// there, so N moves of yours take 2N-1 plies; otherwise the opponent's reply
// comes first and they take 2N. Either way the tree ends on your answer.
export function readGenerateOptions(values, { userToMove = true } = {}) {
  const ownMoves = readGenerateInt(values.own_moves, 1, GEN_MAX_OWN_MOVES);
  const plyDepth = Math.min(GEN_MAX_PLY_DEPTH, userToMove ? 2 * ownMoves - 1 : 2 * ownMoves);
  return {
    plyDepth,
    userToMove,
    minBranchReach: readBranchReach(values.min_branch_reach),
    maiaRating: readGenerateInt(values.maia_rating, 600, 2600),
    engineDepth: readGenerateInt(
      values.engine_depth,
      STOCKFISH_MIN_DEPTH,
      STOCKFISH_MAX_DEPTH,
    ),
  };
}

function readBranchReach(raw) {
  const percent = Number(raw);
  if (!Number.isFinite(percent) || percent < 0.1 || percent > 100
    || Math.abs(percent * 10 - Math.round(percent * 10)) > 1e-9) {
    throw new Error("Invalid Generate value");
  }
  return percent / 100;
}

let dialogSequence = 0;

export function readGenerateInt(raw, min, max) {
  const n = Number(String(raw ?? "").trim() || NaN);
  if (!Number.isInteger(n) || n < min || n > max) throw new Error("Invalid Generate value");
  return n;
}

export function generateFieldError(input) {
  if (input.validity.valueMissing || input.validity.badInput) return "Enter a number.";
  if (input.validity.rangeUnderflow || input.validity.rangeOverflow) return `Use ${input.min}–${input.max}.`;
  if (input.validity.stepMismatch) return input.step === "1" ? "Use a whole number." : `Use steps of ${input.step}.`;
  return "";
}

export function showBuildGenerateDialog(options) {
  const errorPrefix = `generate-error-${++dialogSequence}`;
  let bound = false;
  let submitted = false;
  return showInputModal({ ...options, onInput: (values, overlay) => {
    const inputs = [...overlay.querySelectorAll('input[type="number"]')];
    const validate = () => {
      let firstInvalid;
      for (const input of inputs) {
        const error = generateFieldError(input);
        let message = overlay.querySelector(`#${errorPrefix}-${input.name}`);
        if (!message) {
          message = document.createElement("span");
          message.id = `${errorPrefix}-${input.name}`;
          message.className = "auth-error";
          message.setAttribute("role", "alert");
          input.after(message);
          input.setAttribute("aria-describedby", message.id);
        }
        message.textContent = error;
        message.hidden = !error;
        input.setAttribute("aria-invalid", String(!!error));
        if (error) firstInvalid ||= input;
      }
      return firstInvalid;
    };
    if (!bound) {
      bound = true;
      for (const input of inputs) input.required = true;
      const submit = (event) => {
        if (event.type === "click" ? !event.target.closest('[data-action="ok"]')
          : event.key !== "Enter" || !event.target.matches('input[type="number"]')) return;
        submitted = true;
        const invalid = validate();
        if (!invalid) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        invalid.focus();
      };
      overlay.addEventListener("click", submit, true);
      overlay.addEventListener("keydown", submit, true);
    }
    if (submitted) validate();
    if (inputs.every((input) => input.validity.valid)) options.onInput?.(values, overlay);
    else {
      const estimate = overlay.querySelector('[data-note="estimate"] b');
      if (estimate) estimate.textContent = "—";
    }
  } });
}
