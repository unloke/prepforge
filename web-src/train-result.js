import { html } from "./html.js";
import { countOf, nounOf } from "./plural.js";
import { sessionMoves } from "./train-moves.js";
// What the shared Result card shows for each mode: a title, at most four
// cells, an optional what-changed line and one line of outlook.

const pct = (correct, missed) => (correct + missed ? `${Math.round((correct / (correct + missed)) * 100)}%` : "—");

function tailMoves(line, plies = 2) {
  const tokens = String(line || "").split(" ").filter(Boolean);
  return tokens.slice(Math.max(0, tokens.length - plies)).join(" ");
}

export function missedRecapHtml(items = []) {
  if (!Array.isArray(items) || !items.length) return "";
  return html`<span class="faint">Missed in this run</span>${items.map((item, idx) => {
    const context = item.line ? tailMoves(item.line) : item.repertoireName || "";
    return html`<button type="button" class="train-missed-row" data-missed-index="${idx}">${context ? html`<span class="train-missed-ctx">${context}</span><span class="train-missed-arrow" aria-hidden="true">→</span>` : ""}<b class="train-missed-san">${item.san}</b>${item.line && item.repertoireName ? html`<span class="train-missed-rep">${item.repertoireName}</span>` : ""}</button>`;
  })}`;
}

// The day streak once today counts, before the server has said so.
export function streakAfterToday(streak) {
  return streak && { ...streak, current: streak.current + (streak.trained_today ? 0 : 1), trained_today: true };
}

// The reviews still to come today, and tomorrow's.
function outlookLine({ now = 0, today = 0, tomorrow = 0 } = {}) {
  const later = today - now;
  if (!later) return tomorrow ? `${countOf(tomorrow, "review")} due tomorrow` : "Nothing due tomorrow";
  return `${countOf(later, "review")} due later today${tomorrow ? ` · ${tomorrow} tomorrow` : ""}`;
}

export function smartResult(smart, stats, after = null, dayStreak = null) {
  // Moves reached, skipped ones included: the same unit as Train home and the header.
  const served = sessionMoves(smart.queue, smart.cardIndex).done;
  const firstTries = (stats.correct || 0) + (stats.mistakes || 0);
  // A run of only new moves has nothing scored: its one figure is what was
  // learned.
  const onlyNew = !firstTries && stats.learned > 0;
  const cells = onlyNew ? [] : [[served, nounOf(served, "move")]];
  if (firstTries) cells.push([pct(stats.correct || 0, stats.mistakes || 0), "first try"]);
  if (stats.learned) cells.push([stats.learned, onlyNew ? `new ${nounOf(stats.learned, "move")} learned` : "learned"]);
  if (dayStreak?.current) cells.push([dayStreak.current, "day streak"]);
  if (stats.skipped) cells.push([stats.skipped, "skipped"]);
  const missedTargets = (smart.mixed || smart.repertoireId) && smart.missedNodeIds?.length
    ? { repertoireId: smart.mixed ? null : smart.repertoireId, targets: [...smart.missedNodeIds] }
    : null;
  const missedItems = Array.isArray(smart.missedItems) ? [...smart.missedItems] : [];
  return {
    mode: smart.rehearse ? "all_lines" : "smart",
    title: smart.rehearse ? "Rehearsal complete" : smart.blitz ? "Blitz complete" : "Queue complete",
    cells: cells.slice(0, 4),
    delta: after?.health && smart.healthBefore && !onlyLearnedMoved(smart.healthBefore, after.health, stats.learned)
      ? healthDelta(smart.healthBefore, after.health) : null,
    foot: after ? outlookLine(after.outlook) : "",
    missedDrill: missedTargets,
    missedItems,
    recapHtml: missedRecapHtml(missedItems),
  };
}

// New moves going from New to Learning is what "learned" already says; that
// delta line would repeat it as two signed numbers.
function onlyLearnedMoved(before, now, learned) {
  const diff = (key) => (now[key] || 0) - (before[key] || 0);
  return learned > 0 && ["mastered", "due", "weak"].every((key) => !diff(key))
    && diff("learning") === learned && diff("untrained") === -learned;
}

// One line of what the session moved: only the buckets that changed.
export function healthDelta(before, now) {
  const rows = [["mastered", "Mastered", 1], ["learning", "Learning", 0], ["due", "Due", -1], ["weak", "Weak", -1], ["untrained", "New", -1]]
    .map(([key, label, good]) => {
      const diff = (now[key] || 0) - (before[key] || 0);
      return diff ? { key, label, value: now[key] || 0, diff, tone: diff * good > 0 ? "up" : diff * good < 0 ? "down" : "" } : null;
    })
    .filter(Boolean);
  if (!rows.length) return null;
  return html`${rows.map((r) => html`<span class="tsum-item"><i class="k-${r.key === "untrained" ? "new" : r.key}"></i>${r.label} ${r.value} <b class="${r.tone}">${r.diff > 0 ? "+" : "−"}${Math.abs(r.diff)}</b></span>`)}`;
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
  const score = play.result && play.result !== "*" ? [[play.result, "result"]] : [];
  return {
    mode: "play",
    title: play.ended || "Game over",
    cells: [...score, [moves, nounOf(moves, "move")], [play.userColor === "black" ? "Black" : "White", "you played"]],
    delta: null,
    foot: [play.failure, leftPrep(play.history || [])].filter(Boolean).join(" · "),
  };
}
