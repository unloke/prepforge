// A Repertoire position by the moves that lead to it, as Analyze's address names
// one (analyze-node-path.js). Node ids change when a tree is copied or replaced
// and a new move has none yet; its moves say the same to everyone.
export function buildNodePath(nodeById, nodeId) {
  const moves = [];
  for (let node = nodeById.get(nodeId); node?.uci; node = nodeById.get(node.parent_id)) moves.push(node.uci);
  return moves.reverse().join("-") || null;
}

// The node those moves reach, or the last one still there: a link to a line that
// was cut short opens where it was cut. Null when not even its first move is.
export function buildNodeAt(nodes, path) {
  let at = nodes.find((node) => !node.parent_id), found = null;
  for (const uci of path ? path.split("-") : []) {
    at = nodes.find((node) => node.uci === uci && node.parent_id === at?.id);
    if (!at) break;
    found = at.id;
  }
  return found;
}
