import { countOf } from "../plural.js";

// Whether a round has a reason to start now. Moves that are not due only fill
// one that would otherwise be empty.
export const roundWaits = (next) => ["weak", "due", "new"].some((kind) => Number(next?.[kind]) > 0);

export function dueStartState(next, { expired, hasRepertoire }) {
  if (expired) return { label: "Sign in to train", action: "signin" };
  if (!hasRepertoire) return { label: "Choose an opening", action: "library" };
  if (next && Number(next.cards) === 0) return { label: "Open Repertoire", action: "build" };
  if (next?.resumed) return { label: "Resume", action: "start" };
  if (next && !roundWaits(next)) return { label: "", action: "clear" };
  return { label: "Start", action: "start" };
}

// The ring round Start: a tick for each card the round holds, in its kind's colour.
const KIND_COLORS = { weak: "--k-weak", due: "--k-due", new: "--k-new", polish: "--k-learning" };
export function roundRing(next) {
  const cards = Number(next?.cards) || 0;
  if (!cards) return "";
  const gap = Math.min(0.3, cards / 120);
  let at = 0;
  const ticks = Object.entries(KIND_COLORS).flatMap(([kind, color]) =>
    Array.from({ length: Number(next[kind]) || 0 }, () => {
      const [from, to] = [at, (at += 1)].map((n) => (n / cards) * 100);
      const end = to - (gap * 100) / cards;
      return `var(${color}) ${from.toFixed(2)}% ${end.toFixed(2)}%, transparent ${end.toFixed(2)}% ${to.toFixed(2)}%`;
    }));
  return `conic-gradient(${ticks.join(", ")})`;
}

// A round is started from the disc and wears its ring; every other way on is a word.
export function paintDisc(button, { label, action = "start" }, ring = "") {
  button.textContent = button.title = label;
  button.dataset.action = action;
  button.classList.toggle("disc", action === "start");
  button.classList.toggle("onward", action !== "start");
  button.hidden = action === "clear";
  button.setAttribute("style", ring && `--ring:${ring}`);
}

// Every move the queue could still ask of these repertoires.
export const waitingMoves = (reps) => reps.reduce((sum, { health }) =>
  sum + ["weak", "due", "untrained"].reduce((n, key) => n + (Number(health?.[key]) || 0), 0), 0);

// `waiting`: every move a round could take, when that is known to be more than it holds.
export function dueMeta(next, waiting = 0) {
  if (!next) return "";
  if (Number(next.cards) === 0) return "Nothing due";
  if (next.resumed) return `${countOf(next.targets, "move")} left`;
  if (!roundWaits(next)) return "All caught up";
  return waiting > next.targets ? `${next.targets} of ${countOf(waiting, "move")}` : countOf(next.targets, "move");
}

// "in 40 min", "in 5 h", "tomorrow", "in 3 days".
export function dueIn(iso, now = Date.now()) {
  const minutes = Math.max(1, Math.round((Date.parse(iso) - now) / 60000));
  if (minutes < 60) return `in ${minutes} min`;
  if (minutes < 24 * 60) return `in ${Math.round(minutes / 60)} h`;
  const days = Math.round(minutes / (24 * 60));
  return days === 1 ? "tomorrow" : `in ${days} days`;
}

// With nothing to ask now, when there will be.
export const nextReview = (outlook) => outlook?.next ? `Next review ${dueIn(outlook.next)}` : "";
