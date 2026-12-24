import { html } from "../html.js";
import { countOf } from "../plural.js";

export function dueStartState(next, { expired, hasRepertoire }) {
  if (expired) return { label: "Sign in to train", action: "signin" };
  if (!hasRepertoire) return { label: "Choose an opening", action: "library" };
  if (next && Number(next.cards) === 0) return { label: "Open Repertoire", action: "build" };
  if (next?.resumed) return { label: "Resume", action: "start" };
  return { label: "Start", action: "start" };
}

export function dueMeta(next) {
  if (!next) return "";
  if (Number(next.cards) === 0) return "Nothing due";
  return countOf(next.targets, "move") + (next.resumed ? " left" : "");
}

// "in 40 min", "in 5 h", "tomorrow", "in 3 days".
export function dueIn(iso, now = Date.now()) {
  const minutes = Math.max(1, Math.round((Date.parse(iso) - now) / 60000));
  if (minutes < 60) return `in ${minutes} min`;
  if (minutes < 24 * 60) return `in ${Math.round(minutes / 60)} h`;
  const days = Math.round(minutes / (24 * 60));
  return days === 1 ? "tomorrow" : `in ${days} days`;
}

export function outlookShape(outlook) {
  if (!outlook) return "none";
  if (!outlook.now && !outlook.today && !outlook.week) return outlook.next ? "quiet" : "none";
  const rest = Number(outlook.today) > Number(outlook.now) || Number(outlook.week) > Number(outlook.today);
  return rest ? "lead-rest" : "lead";
}

// The Due row's one figure and the two that follow it. "Due now" is what the
// row is about, so it is the figure in ink and the only one at full size; the
// two horizons behind it are a quieter line, not two more tiles beside it.
export function outlookHtml(outlook, now = Date.now()) {
  const shape = outlookShape(outlook);
  if (shape === "none") return "";
  if (shape === "quiet") return html`<span class="train-outlook-quiet">Nothing due · next ${dueIn(outlook.next, now)}</span>`;
  const rest = [];
  if (Number(outlook.today) > Number(outlook.now)) rest.push(`${outlook.today} by tonight`);
  if (Number(outlook.week) > Number(outlook.today)) rest.push(`${outlook.week} this week`);
  const figure = Number(outlook.now) ? html`<b>${outlook.now}</b>` : html`<b class="is-zero">0</b>`;
  return html`<span class="train-outlook-lead">${figure} due now</span>${rest.length
    ? html`<span class="train-outlook-rest">${rest.join(" · ")}</span>`
    : ""}`;
}
