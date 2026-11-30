export const GENERATE_MOVE_STEP = 2;
export const MAX_GENERATE_MOVES = 2000;
export const MAX_GENERATE_BUDGET = MAX_GENERATE_MOVES / 2;

export function defaultGenerateMoves(userToMove) {
  // Upper end of the former production estimate for an empty subtree at the
  // 6-full-move, 10% mainline and 30% sideline defaults.
  return userToMove ? 190 : 340;
}

export function generateBudget(value) {
  const moves = Number(value);
  if (!Number.isInteger(moves) || moves < GENERATE_MOVE_STEP || moves > MAX_GENERATE_MOVES
    || moves % GENERATE_MOVE_STEP !== 0) {
    throw new Error("Enter an even number from 2 to 2,000.");
  }
  // A preparation unit adds at most one opponent move and one answer.
  return moves / 2;
}
