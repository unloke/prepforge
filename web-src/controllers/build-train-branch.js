// Build → Train: preview branch eligibility locally. Train resolves the
// selected branch from the stored repertoire when it builds the queue.

import { branchTrainableNodeIds } from "../build-tree.js";
import { handoffs } from "../core/app-context.js";
import { setStatus } from "../core/api.js";
import { buildState } from "../core/state.js";

export function trainBranchMenuItem(nodes, nodeId, color) {
  return branchTrainableNodeIds(nodes || [], nodeId, color).length ? [["train_branch", "Train this branch"]] : [];
}

export async function trainBranchFromNode(nodeId) {
  if (!trainBranchMenuItem(buildState.build?.nodes, nodeId, buildState.build?.color).length) {
    setStatus("No trainable moves in this branch");
    return;
  }
  await handoffs.openTrain({ mode: "smart", repertoireId: buildState.build.repertoire_id, branchNodeId: nodeId, fresh: true });
}
