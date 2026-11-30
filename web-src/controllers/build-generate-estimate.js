import { reachesMinimum } from "../engine/build-generate-settings.js";

// Two illustrative reply distributions for positions without a Maia search.
const REPLY_PROFILES = [
  [0.55, 0.25, 0.12, 0.05, 0.02, 0.01],
  [0.35, 0.24, 0.16, 0.11, 0.07, 0.04, 0.02, 0.01],
];

function isAuthored(node) {
  return node.source === "manual" || node.source === "imported_pgn";
}

export function createGenerateEstimator(nodes, rootId) {
  const childrenByParent = new Map();
  for (const node of nodes) {
    if (node.parent_id == null || node.is_enabled === false) continue;
    if (!childrenByParent.has(node.parent_id)) childrenByParent.set(node.parent_id, []);
    childrenByParent.get(node.parent_id).push(node);
  }

  return ({ plyDepth, userToMove, minBranchReach }) => {
    let hasUncertainBranches = false;
    function count(profile) {
      function visit(parent, remaining, ownTurn, mainPath, reach) {
        if (!remaining) return 0;
        const children = childrenByParent.get(parent) ?? [];
        const main = children.find((child) => child.is_mainline);
        if (ownTurn) {
          const prepared = children.filter((child) => child === main || child.is_prepared);
          const preferred = main ?? prepared[0];
          return prepared.length
            ? prepared.reduce((sum, child) => sum + visit(child.id, remaining - 1, false, mainPath && child === preferred, reach), 0)
            : 1 + visit(undefined, remaining - 1, false, mainPath, reach);
        }

        // Use saved probability estimates where available. The profile supplies
        // the unobserved replies, taking account of the space left in the distribution.
        const replies = [...children].sort((a, b) => (b.maia_probability ?? -1) - (a.maia_probability ?? -1));
        const preferred = main ?? children.find(isAuthored) ?? replies[0];
        const assigned = replies.reduce((sum, child) => sum + (child.maia_probability ?? 0), 0);
        const profileScale = Math.max(0, 1 - assigned);
        if (minBranchReach < 1 && reach * profileScale > minBranchReach) hasUncertainBranches = true;
        const unknownShares = profile.values();
        let total = 0;
        for (const child of replies) {
          const share = child.maia_probability ?? (unknownShares.next().value ?? 0) * profileScale;
          const branchReach = reach * share;
          const followsMain = mainPath && child === preferred;
          if (followsMain || child === main || isAuthored(child) || reachesMinimum(branchReach, minBranchReach)) {
            total += visit(child.id, remaining - 1, true, followsMain, branchReach);
          }
        }
        let needsMain = mainPath && !preferred;
        for (const probability of unknownShares) {
          const branchReach = reach * probability * profileScale;
          if (!needsMain && !reachesMinimum(branchReach, minBranchReach)) break;
          total += 1 + visit(undefined, remaining - 1, true, needsMain, branchReach);
          needsMain = false;
        }
        return total;
      }
      return visit(rootId, plyDepth, userToMove, true, 1);
    }
    const totals = REPLY_PROFILES.map(count);
    const low = Math.min(...totals);
    const high = Math.max(...totals);
    // Reply distributions vary along a line, so widen the modeled range where
    // there is enough unresolved probability to add another reply and answer.
    return hasUncertainBranches
      ? { low: Math.floor(low * 0.75), high: Math.max(2, high * 2) }
      : { low, high };
  };
}

export function generateEstimateText({ low, high }) {
  return low === high ? String(high) : `${low}–${high}`;
}
