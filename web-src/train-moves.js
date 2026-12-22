// A session's one unit is the move. A new move's demonstration and its recall,
// and a missed move's retry, are cards that ask the same move again: the move
// counts once, and it is done once the last card asking it has been passed.
export function sessionMoves(queue, cardIndex) {
  const last = new Map();
  (queue || []).forEach((card, index) => {
    for (const target of card?.targets || []) if (target?.node_id) last.set(target.node_id, index);
  });
  let done = 0;
  for (const index of last.values()) if (index < cardIndex) done++;
  return { done, total: last.size };
}
