const MIN_GENERATE_BUDGET = 4;
export const MAX_GENERATE_BUDGET = 32;
export const GENERATE_DETAIL_STEPS = 6;
export const DEFAULT_GENERATE_DETAIL = 3;

export function generateBudget(detail) {
  const level = Number(String(detail ?? "").trim() || NaN);
  if (!Number.isInteger(level) || level < 0 || level > GENERATE_DETAIL_STEPS) {
    throw new Error("Invalid preparation size");
  }
  return Math.ceil(MIN_GENERATE_BUDGET * (MAX_GENERATE_BUDGET / MIN_GENERATE_BUDGET) ** (level / GENERATE_DETAIL_STEPS));
}
