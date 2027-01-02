import { html } from "./html.js";
import { countOf, nounOf } from "./plural.js";
import { sessionMoves } from "./train-moves.js";
import { roundWaits } from "./controllers/train-due.js";
// What the shared Result card shows for each mode: a title, at most four
// cells, one line of outlook and the next step.

const pct = (correct, missed) => (correct + missed ? `${Math.round((correct / (correct + missed)) * 100)}%` : "—");

function tailMoves(line, plies = 2) {
  const tokens = String(line || "").split(" ").filter(Boolean);
  return tokens.slice(Math.max(0, tokens.length - plies)).join(" ");
}

export function missedRecapHtml(items = []) {
  if (!Array.isArray(items) || !items.length) return "";
  return html`${items.map((item, idx) => {
    const context = item.line ? tailMoves(item.line) : item.repertoireName || "";
    return html`<button type="button" class="train-missed-row" data-missed-index="${idx}">${context ? html`<span class="train-missed-ctx">${context}</span><span class="train-missed-arrow" aria-hidden="true">→</span>` : ""}<b class="train-missed-san">${item.san}</b>${item.line && item.repertoireName ? html`<span class="train-missed-rep">${item.repertoireName}</span>` : ""}</button>`;
  })}`;
}

// The day streak once today counts, before the server has said so.
export function streakAfterToday(streak) {
  return streak && { ...streak, current: streak.current + (streak.trained_today ? 0 : 1), trained_today: true };
}

// The reviews this round left, those still to come today, and tomorrow's.
function outlookLine({ now = 0, today = 0, tomorrow = 0 } = {}) {
  const later = today - now;
  if (now) return `${countOf(now, "review")} still due${later ? ` · ${later} more later today` : ""}`;
  if (!later) return tomorrow ? `${countOf(tomorrow, "review")} due tomorrow` : "Nothing due tomorrow";
  return `${countOf(later, "review")} due later today${tomorrow ? ` · ${tomorrow} tomorrow` : ""}`;
}

// What the run leads to: its own misses, and another round when that would ask
// more than those; with neither, Done is the one thing left.
function nextSteps(smart, after) {
  const repertoireId = smart.mixed ? null : smart.repertoireId, steps = [], round = after?.next_session;
  const missed = (smart.mixed || smart.repertoireId) && smart.missedNodeIds?.length || 0;
  if (missed) {
    steps.push({ action: "missed", label: `Drill missed (${missed})`, repertoireId, targets: [...smart.missedNodeIds] });
  }
  if (roundWaits(round) && round.targets > missed) steps.push({ action: "round", label: "Next round", title: countOf(round.targets, "move"), repertoireId });
  return steps;
}

// `pending`: the server's summary is on its way, and its line and its button have
// their place already, so nothing moves under a thumb when they land.
export function smartResult(smart, stats, after = null, dayStreak = null, pending = false) {
  // Moves reached, skipped ones included: the same unit as Train home and the header.
  const served = sessionMoves(smart.queue, smart.cardIndex).done;
  const firstTries = (stats.correct || 0) + (stats.mistakes || 0);
  // A run of only new moves has nothing scored: its one figure is what was
  // learned.
  const onlyNew = !firstTries && stats.learned > 0;
  const mastered = after?.health && smart.healthBefore ? after.health.mastered - smart.healthBefore.mastered : 0;
  const cells = onlyNew ? [] : [[served, nounOf(served, "move")]];
  if (firstTries) cells.push([pct(stats.correct || 0, stats.mistakes || 0), "first try"]);
  if (stats.learned) cells.push([stats.learned, onlyNew ? `new ${nounOf(stats.learned, "move")} learned` : "learned"]);
  if (mastered > 0) cells.push([mastered, "newly mastered"]);
  const missedItems = Array.isArray(smart.missedItems) ? [...smart.missedItems] : [];
  return {
    mode: smart.rehearse ? "all_lines" : "smart",
    title: smart.rehearse ? "Rehearsal done" : smart.blitz ? "Blitz done" : "Round done",
    streak: dayStreak?.current ? { days: dayStreak.current, grew: !!smart.streakWaits } : null,
    cells,
    foot: after ? outlookLine(after.outlook) : pending ? "\u00a0" : "",
    pending,
    next: nextSteps(smart, after),
    missedItems,
    recapHtml: missedRecapHtml(missedItems),
  };
}

// Where you left your own preparation: "2.d4, your prep is Nf3".
function leftPrep(history) {
  const ply = history.find(({ prep }) => prep?.length);
  if (!ply) return "";
  const [, side, , , , number] = ply.fenBefore.split(" ");
  return `${number}${side === "w" ? "." : "..."}${ply.san}, your prep is ${ply.prep.join(" or ")}`;
}

// A finished game: how it ended, how far it went, which side you had.
export function playResult(play) {
  const moves = (play.history || []).filter((ply) => ply.by === "user").length;
  const score = play.result && play.result !== "*" ? [[play.result, ""]] : [];
  return {
    mode: "play",
    title: play.ended || "Game over",
    cells: [...score, [moves, nounOf(moves, "move")], [play.userColor === "black" ? "Black" : "White", "pieces"]],
    foot: [play.failure, leftPrep(play.history || [])].filter(Boolean).join(" · "),
  };
}
