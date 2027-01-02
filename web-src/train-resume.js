// Map a /api/train/smart/start payload onto the Train UI
// session. `fresh` is the flag the client sent: a fresh start always begins
// at queue position 0; a resume keeps the server's session id + card index.

function asInt(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.max(0, Math.floor(n)) : fallback;
}

function emptyStats() {
  return { correct: 0, mistakes: 0, skipped: 0, streak: 0, best: 0, history: [], lastStreak: 0 };
}

/**
 * Unfinished session continues at the server's queue position. An explicit
 * fresh start always presents a new in-memory session at index 0.
 */
export function mapTrainUiSession(payload, { fresh = false, gone = new Set() } = {}) {
  if (!payload || typeof payload !== "object") {
    throw new Error("train payload required");
  }
  // `gone`: repertoires just deleted here, still on the server while Undo is open.
  const asked = (card) => card && Array.isArray(card.targets) && card.targets.length && !gone.has(String(card.repertoire_id));
  const queue = (payload.cards || []).filter(asked);
  const total = asInt(payload.total_cards, queue.length);
  const at = asInt(payload.card_index), played = (payload.cards || []).slice(0, at).filter((card) => gone.has(String(card?.repertoire_id))).length;
  const serverIndex = at - played;
  const lastIndex = Math.max(0, (queue.length || total) - 1);
  const cardIndex = fresh ? 0 : Math.min(serverIndex, lastIndex);
  const resumed = !fresh && (payload.resumed === true || serverIndex > 0);
  return {
    sessionId: payload.session_id,
    generation: payload.session_generation,
    stateVersion: payload.state_version,
    repertoireId: payload.repertoire_id,
    repertoireName: payload.repertoire_name,
    color: payload.color === "black" ? "black" : "white",
    mixed: !!payload.mixed,
    queue,
    cardIndex: queue.length ? Math.min(cardIndex, queue.length - 1) : 0,
    targetIndex: resumed && payload.prompt?.card_index === at && asked(payload.cards?.[at])
      ? Math.min(asInt(payload.prompt.target_index), (queue[cardIndex]?.targets.length || 1) - 1) : 0,
    totalCards: queue.length || total,
    counts: payload.counts ? { ...payload.counts } : null,
    healthBefore: payload.health || null,
    resumed,
    stats: emptyStats(),
    seed: payload.seed,
  };
}
