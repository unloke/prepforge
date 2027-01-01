import { html } from "./html.js";

// The day streak's flame: the Library's Today strip and a finished run carry it.
export const FLAME = html`<svg class="streak-flame" viewBox="0 0 24 24" aria-hidden="true"><path d="M12.5 3.5c.6 3.2-1.8 5-1.8 7.5 0 1.4 1 2.4 2.2 2.4 1.5 0 2.5-1.3 2.5-3.1 2.1 1.7 3.1 4 3.1 6.2A6.5 6.5 0 0 1 12 22a6.5 6.5 0 0 1-6.5-6.5c0-4 2.9-7.1 7-12Z"/></svg>`;

// On Train the streak stands over the round that keeps it: lit once today counts.
export function paintDayStreak(streak) {
  const el = document.getElementById("train-day-streak");
  el.hidden = !streak?.current;
  el.dataset.lit = streak?.trained_today ? "1" : "0";
  el.innerHTML = el.hidden ? "" : html`${FLAME}<b>${streak.current}</b><span> day streak</span>`;
}
