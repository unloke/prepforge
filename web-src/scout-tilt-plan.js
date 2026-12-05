// The Track B weak spots as one opening tree: targets in path order, each row
// carrying only what it adds to the row above (indented by the moves it shares),
// your moves in pen, their habit last. Rank, reach and gain sit on the right.

import { html } from "./html.js";
import { START_FEN, moveTokenHtml } from "./move-text.js";

/** Tilt targets as Scout lines (the shape rows, side panel and Add to prep read). */
export function tiltLines(targets, oppColor) {
  return (targets || []).map((t, i) => ({
    ucis: t.ucis,
    sans: t.sans,
    oppColor,
    gameCount: t.visits,
    routeSupportGames: t.visits,
    tilt: { rank: i + 1, reach: t.reach, loss: t.loss, habit: t.habit, visits: t.visits },
  }));
}

const pct = (x) => `${Math.round(x * 100)}%`;

export function tiltReasonText(line) {
  const { habit, visits, loss } = line.tilt;
  const san = line.sans.at(-1);
  return `${san} in ${habit.played} of ${visits} games, ${pct(habit.p0)} at their rating · +${(loss * 100).toFixed(1)}% for you`;
}

function sharedPlies(a, b) {
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i += 1;
  return i;
}

function rowMovesHtml(line, from, oppColor) {
  const theirs = oppColor === "white" ? 0 : 1;
  const out = [];
  for (let i = from; i < line.ucis.length; i += 1) {
    const num = i % 2 === 0 ? `${i / 2 + 1}.` : i === from ? `${(i + 1) / 2}…` : "";
    const who = i === line.ucis.length - 1 ? "habit" : i % 2 === theirs ? "theirs" : "own";
    if (out.length) out.push(" ");
    out.push(html`<span class="tm ${who}">${num ? html`<span class="tm-num">${num}</span>` : ""}${moveTokenHtml(START_FEN, line.ucis, i, line.sans[i], { focusable: false })}</span>`);
  }
  return html`${out}`;
}

/** `lines` are the section's prep targets (tiltLines + replies), in rank order. */
export function tiltPlanHtml(lines, oppColor) {
  const order = lines.map((line, idx) => ({ line, idx }))
    .sort((a, b) => a.line.ucis.join(" ").localeCompare(b.line.ucis.join(" ")));
  let prev = [];
  const rows = order.map(({ line, idx }) => {
    const shared = Math.min(sharedPlies(prev, line.ucis), line.ucis.length - 1);
    prev = line.ucis;
    const { habit, visits, reach, loss, rank } = line.tilt;
    const habitTitle = `They play ${line.sans.at(-1)} in ${habit.played} of ${visits} games; players at their rating, ${pct(habit.p0)}`;
    return html`
      <div class="scout-line scout-line-row line-row tilt-row" style="--shared:${Math.ceil(shared / 2)}" data-line-key="${line.ucis.join(">")}" data-row-kind="prep" data-row-idx="${idx}" data-color="${oppColor}">
        <span class="tilt-rank" title="Rank by reach × gain">${rank}</span>
        <span class="tilt-moves scout-line-toggle" role="button" tabindex="0" aria-expanded="false">${shared ? html`<span class="tm-shared" aria-hidden="true">…</span> ` : ""}${rowMovesHtml(line, shared, oppColor)}</span>
        <span class="tilt-habit" title="${habitTitle}"><b>${pct(habit.played / visits)}</b> <span class="faint">${pct(habit.p0)}</span></span>
        <span class="tilt-reach" title="Chance a game reaches this position">${pct(reach)}</span>
        <span class="tilt-gain" title="Your expected score gain each time it happens">+${(loss * 100).toFixed(1)}</span>
        <span class="lr-flags"><button type="button" class="scout-add-icon scout-action-add-prep add" title="Add this line to a repertoire" aria-label="Add to prep" data-row-kind="prep" data-row-idx="${idx}" data-color="${oppColor}">+</button></span>
      </div>`;
  });
  return html`<div class="col-head tilt-head" aria-hidden="true"><span></span><span>Line</span><span>Habit</span><span>Reach</span><span>Gain</span><span></span></div>
    <div class="scout-lines tilt-plan lines" role="list" data-ui>${rows}</div>`;
}
