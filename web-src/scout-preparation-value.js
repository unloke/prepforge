// Bounded, engine-independent selection math. No browser or chess dependencies.
import { opponentMoveProbability } from "./scout-probability.js";

export const routeKey = (r) => (r.ucis || []).join(">");

/** Observed decisions under the user's chosen moves; not a calibrated forecast.
 * Raw decision coverage is diagnostic only in v10. Neither user-move
 * frequency nor unobserved plies earn value.
 */
export function preparationDecisionWeights(route) {
  let reach = 1;
  let previousSupport = null;
  let repeatedEvidence = 0;
  return (route.preparationDecisions || []).map(({ ply, moveGames, parentGames }) => {
    reach *= parentGames > 0 ? Math.min(1, Math.max(0, moveGames / parentGames)) : 0;
    // Along a prefix path equal counts mean the same nested game set. More
    // moves from that set add content, not independent samples. Its total
    // decision credit is bounded by twice its reliability, even for a long game.
    repeatedEvidence = moveGames === previousSupport ? repeatedEvidence + 1 : 0;
    previousSupport = moveGames;
    return { ply, reach, weight: reach * moveGames / (moveGames + 2) * 0.5 ** repeatedEvidence };
  });
}

/** Empirical opponent-only product; user choices never lower reach. */
export function opponentOnlyReach(route) {
  if (!route.preparationDecisions?.length) return route.conditionalReach ?? 0;
  return route.preparationDecisions.reduce((reach, d) => reach *
    ((d.parentWeight ?? d.parentGames) > 0
      ? Math.min(1, (d.moveWeight ?? d.moveGames) / (d.parentWeight ?? d.parentGames)) : 0), 1);
}

/**
 * One line's preparation value. Reach and engine safety are the only evidence
 * about the opponent; the weakness it exploits is Maia's leaf score for how they
 * play from there, never their whole-game results.
 *
 * A candidate with no Maia read has no weakness signal, so it is not eligible
 * (it can still fill a slot through `softValue`). Maia's probability is used as a
 * probability: it is never added to the W/D/L counts as a pseudo-game.
 */
export function preparationValue(route, baseline = 50) {
  const support = Math.max(0, route.routeSupportGames ?? route.games ?? 0);
  const total = Math.max(support, route.evidenceGames ?? support);
  const coverage = opponentMoveProbability(support, total, "wilson");
  const b = route.selectionBaseline?.score ?? baseline / 100;
  const maiaScore = Number.isFinite(route.maiaScorePct) ? route.maiaScorePct / 100 : null;
  const cp = route.prefilterScore;
  const engine = route.mateIn > 0 ? 1 : Number.isFinite(cp)
    ? Math.max(0, cp) / (100 + Math.max(0, cp)) : 0.1;
  const decisions = preparationDecisionWeights(route);
  const reach = opponentOnlyReach(route);
  const decisionCoverage = decisions.reduce((sum, d) => sum + d.weight, 0);
  // Evidence comes from the route's anchor (deepest supported prefix); the
  // rest of the line is its observed continuation and is not charged as depth.
  const cost = 1 + 0.03 * Math.max(0, Math.ceil((route.evidencePlies ?? route.ucis?.length ?? 0) / 2) - 4);
  const opportunity = 1 + 0.2 * engine;
  const engineOk = !(route.userMate < 0) && !(Number.isFinite(cp) && cp < -75);
  const supported = support >= 3 && reach >= 0.1 &&
    (route.routeReach == null || route.routeReach >= 0.1) && engineOk;
  const weakness = maiaScore == null ? 0 : Math.max(0, b - maiaScore);
  const value = supported && maiaScore != null ? reach * weakness * opportunity / cost : 0;
  // Fills the remaining slots once weak spots run out: the lines they reach
  // most often first, tilted toward the ones Maia rates below their usual level.
  const softValue = reach * Math.max(0, 1 + (b - (maiaScore ?? b)) / (b || 1)) * opportunity / cost;
  return { support, total, coverage, maiaScore, baseline: b, weakness, engine, engineOk, cost,
    conditionalReach: reach, rawReach: decisions.at(-1)?.reach ?? null, decisionCoverage, opportunity,
    terminalValue: value, value, softValue };
}
