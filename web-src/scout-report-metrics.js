import { html } from "./html.js";
import { countOf } from "./plural.js";
import { analyzedGames, wilsonScorePct } from "./scout.js";

// 1 or -1 when their score with this move is above or below `baseline` by more than
// luck explains, else 0. The lowest of several moves is always low: singling one out
// needs a wider margin (`z`) than reading one on its own.
export function scoreStandsOut({ w = 0, d = 0, l = 0 } = {}, baseline, z = 1.96) {
  if (baseline == null || !(w + d + l)) return 0;
  if (wilsonScorePct(w, d, l, z) > baseline) return 1;
  return 100 - wilsonScorePct(l, d, w, z) < baseline ? -1 : 0;
}
const SINGLED_OUT_Z = 2.5;

function childOf(trie, uci) {
  for (const [key, node] of trie?.children || []) if (key.startsWith(`${uci}|`)) return node;
  return null;
}

function metricHtml(label, move, target) {
  return html`<span class="sm-item${target ? " is-target" : ""}"><small>${label}</small><b>1… ${move.san} ${move.scorePct}%</b><small>${countOf(move.gameCount, "game")}</small></span>`;
}

// Where they are softest: the reply White really scores worse against, or Black's main defences.
export function scoutMetricsStripHtml(games, oppColor, speedFilter, { trie, moveDistribution, distMoves = [], baseline = null } = {}) {
  const cg = analyzedGames(games || [], oppColor, { speedFilter });
  if (cg.length < 5 || !trie || !moveDistribution) return "";
  const replies = (uci) => {
    const node = uci && childOf(trie, uci);
    return node ? moveDistribution(node).filter((m) => m.gameCount >= 3) : [];
  };
  const isSoft = (m) => scoreStandsOut(m, baseline, SINGLED_OUT_Z) < 0;
  let items;
  if (oppColor === "white") {
    const soft = replies(distMoves[0]?.uci).filter(isSoft).sort((a, b) => a.scorePct - b.scorePct)[0];
    items = soft ? [metricHtml("weakest", soft, true)] : [];
  } else {
    items = [["vs e4", "e2e4"], ["vs d4", "d2d4"]].flatMap(([label, uci]) => {
      const top = replies(uci)[0];
      return top ? [metricHtml(label, top, isSoft(top))] : [];
    });
  }
  return items.length ? html`<div class="scout-metrics">${items}</div>` : "";
}

// Win/draw/loss as one compact proportional bar — fixed width, never wraps, so it
// stays aligned inside a row. The pill version above is for the header where there's room.
export function scoutWdlBar(w, d, l, { counts = true } = {}) {
  const total = w + d + l || 1;
  const pct = (n) => `${(n / total) * 100}%`;
  const title = `W${w} D${d} L${l}`;
  // Counts under the bar: a one-game line is a single solid segment, which read
  // as "a white bar" with no meaning until the numbers sat next to it.
  const nums = !counts
    ? ""
    : html`<span class="scout-wdlbar-nums" aria-hidden="true"><span class="n-w">${w}W</span><span class="n-d">${d}D</span><span class="n-l">${l}L</span></span>`;
  return html`<span class="scout-wdlbar-wrap"><span class="scout-wdlbar" role="img" title="${title}" aria-label="${title}">
    <span class="scout-wdlbar-w" style="width:${pct(w)}"></span>
    <span class="scout-wdlbar-d" style="width:${pct(d)}"></span>
    <span class="scout-wdlbar-l" style="width:${pct(l)}"></span>
  </span>${nums}</span>`;
}

// When they last played a line, in a few characters: "5 days ago", "Sep", "Oct 2024".
export function formatLastSeenShort(lastSeen) {
  if (!lastSeen?.lastDatestamp) return "";
  const days = lastSeen.daysAgo;
  if (days === 0) return "today";
  if (days === 1) return "yesterday";
  if (days != null && days < 14) return `${days} days ago`;
  const date = new Date(lastSeen.lastDatestamp);
  const year = date.getFullYear() === new Date().getFullYear() ? undefined : "numeric";
  return date.toLocaleString("en", { month: "short", year });
}
