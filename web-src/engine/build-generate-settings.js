export const GENERATE_MOVE_STEP = 8;
export const MAX_GENERATE_MOVES = 160;
export const DEFAULT_GENERATE_MOVES = 88;
export const MAX_GENERATE_BUDGET = MAX_GENERATE_MOVES / 2;

export function generateBudget(value) {
  const moves = Number(value);
  if (!Number.isInteger(moves) || moves < GENERATE_MOVE_STEP || moves > MAX_GENERATE_MOVES
    || moves % GENERATE_MOVE_STEP !== 0) {
    throw new Error("Invalid preparation size");
  }
  // A preparation unit adds at most one opponent move and one answer.
  return moves / 2;
}
