// Helper glue connecting cached Opponent Twins to Train -> Practice (keeps train-home/session compact).
import { listCachedOpponentTwins } from "./engine/opponent-twin-cache.js";

export async function refreshCachedOpponentTwins() {
  try { return (await listCachedOpponentTwins()) || []; } catch { return []; }
}

export const PLAY_BOOK_KEY = "prepforge.play_book";

export function applyPlayBookPick(id, twins, trainState) {
  if (String(id || "").startsWith("twin:")) {
    const twinKey = id.slice(5);
    const found = (twins || []).find((t) => t.key === twinKey) || null;
    trainState.playBook = "twin";
    trainState.playTwin = found ? { key: found.key, username: found.username, elo: found.elo, speed: found.speed } : null;
  } else {
    trainState.playBook = id;
    try { localStorage.setItem(PLAY_BOOK_KEY, id); } catch { /* private mode */ }
  }
}

export async function fetchPlayTwinPredictions(play, oppoElo, isCurrent) {
  if (play?.book !== "twin" || !play?.twinKey) return [];
  try {
    const { getOpponentModelProvider } = await import("./engine/opponent-model-provider.js");
    if (!isCurrent()) return [];
    const provider = getOpponentModelProvider();
    await provider.loadCachedTwin(play.twinKey);
    if (!isCurrent()) return [];
    const ucis = (play.history || []).map((h) => h.uci).filter(Boolean);
    const pred = await provider.predictForLine(ucis, { oppoElo });
    if (!isCurrent()) return [];
    return pred.ucis.map((uci, idx) => ({ move_uci: uci, probability: pred.probs[idx] }));
  } catch (err) {
    console.warn("[play-twin] fallback to Maia:", err?.message || err);
    return [];
  }
}
