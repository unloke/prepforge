export const DEFAULT_MIN_BRANCH_REACH = 0.05;

export function reachesMinimum(reach, minimum) {
  return reach + Number.EPSILON >= minimum;
}
