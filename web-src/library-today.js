// The strip answers one question, what to study next: the queue's first fact is
// its headline and the rest is one quieter line under it. `waits` is what the
// Train button turns on; with nothing to ask, the day is done.
export function todayQueue(due, soon, newMoves, weak) {
  const waits = due || weak || newMoves;
  const primary = due ? `${due} due now${weak ? `, ${weak} weak` : ""}`
    : weak ? `${weak} weak spot${weak === 1 ? "" : "s"} to review`
      : newMoves ? `${newMoves} new move${newMoves === 1 ? "" : "s"} to learn` : "All caught up";
  const more = [];
  if ((due || weak) && newMoves) more.push(`then ${newMoves} new move${newMoves === 1 ? "" : "s"}`);
  if (!waits && soon) more.push(`${soon} coming up in 24h`);
  return { primary, more, waits };
}

// A deleted repertoire has left the Library's list, but the server counts it until the
// undo runs out: what it had waiting comes off the Today strip's figures at once.
export function createLeaving(appState) {
  const leaving = new Map();
  const pending = (id) => Boolean(appState.pendingRepDeletes?.has(String(id)));
  return {
    // `shown` is the list on screen: one brought back by Undo counts again.
    without(payload, shown) {
      for (const rep of [...(appState.repertoireList || []), ...(appState.sharedRepertoireList || [])]) {
        if (pending(rep.id) && rep.is_active !== false && rep.health) leaving.set(String(rep.id), rep.health);
      }
      const gone = [...leaving].filter(([id]) => !shown.some((rep) => String(rep.id) === id)).map(([, health]) => health);
      if (!gone.length) return payload;
      const less = (figure, key) => Math.max(0, (figure || 0) - gone.reduce((sum, health) => sum + (health[key] || 0), 0));
      const untrained = shown.reduce((sum, rep) => sum + (rep.is_active !== false && rep.health?.untrained || 0), 0);
      return { ...payload, due_reviews: less(payload.due_reviews, "due"), weak: less(payload.weak, "weak"), new_moves: Math.min(payload.new_moves || 0, untrained) };
    },
    // Figures just read no longer count what the server has already deleted.
    settle() { for (const id of leaving.keys()) if (!pending(id)) leaving.delete(id); },
  };
}
