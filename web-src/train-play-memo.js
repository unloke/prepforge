import { wasDeleted } from "./core/account-deletion.js";
// The practice game on the board, for this tab: a reload puts it back. It is the
// start and the moves; the position, the score sheet and the book are replayed.
const KEY = "prepforge.practice-game";
const FIELDS = ["startFen", "book", "twinKey", "twinUsername", "twinElo", "userColor", "startedAt",
  "luckyReason", "luckyPhase", "luckyGameId", "luckyWhite", "luckyBlack", "luckySourceUrl"];

export function savePracticeGame(owner, play) {
  if (!play?.active || !play.history.length || wasDeleted(owner)) return forgetPracticeGame();
  try {
    sessionStorage.setItem(KEY, JSON.stringify({
      owner, moves: play.history.map((ply) => ply.uci), repertoireIds: (play.repertoires || []).map((rep) => rep.id),
      ...Object.fromEntries(FIELDS.map((name) => [name, play[name] ?? null])),
    }));
  } catch { /* private mode: the game stays in memory only */ }
}

export function forgetPracticeGame() {
  try { sessionStorage.removeItem(KEY); } catch { /* private mode */ }
}

export function savedPracticeGame(owner) {
  try {
    const game = JSON.parse(sessionStorage.getItem(KEY) || "null");
    return game?.owner === owner && Array.isArray(game.moves) && game.moves.length ? game : null;
  } catch { return null; }
}
