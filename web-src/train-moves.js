// A session's one unit is the move. A new move's demonstration and its recall,
// and a missed move's retry, are cards that ask the same move again: the move
// counts once, and it is done once the last card asking it has been passed.
// `at` is how many moves the session has reached by the current card, so a
// recall reads as a move already met and the next new move as the next number.
export function sessionMoves(queue, cardIndex) {
  const first = new Map(), last = new Map();
  (queue || []).forEach((card, index) => {
    for (const target of card?.targets || []) {
      if (!target?.node_id) continue;
      if (!first.has(target.node_id)) first.set(target.node_id, index);
      last.set(target.node_id, index);
    }
  });
  let done = 0, at = 0;
  for (const index of last.values()) if (index < cardIndex) done++;
  for (const index of first.values()) if (index <= cardIndex) at++;
  return { done, at, total: last.size };
}
