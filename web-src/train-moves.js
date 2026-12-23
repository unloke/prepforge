// A move has been reached at its first visit and finished after its last
// test. Spacers are ungraded interruptions and do not reopen completed moves.
export function sessionMoves(queue, cardIndex, targetIndex = 0) {
  const all = new Set(), reached = new Set(), pending = new Set();
  (queue || []).forEach((card, i) => {
    if (card.spacer) return;
    (card.targets || []).forEach(({ node_id: id }, j) => {
      if (!id) return;
      all.add(id);
      if (i < cardIndex || (i === cardIndex && j <= targetIndex)) reached.add(id);
      // The recall is inserted only when the demonstration ends. Until
      // then every move in the demonstration still awaits its first test.
      if (i > cardIndex || (i === cardIndex && (card.kind === "new" || j >= targetIndex))) pending.add(id);
    });
  });
  return { done: all.size - pending.size, at: reached.size, total: all.size };
}
