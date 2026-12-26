import { html } from "./html.js";
import { analyzedGames } from "./scout.js";

function topReplyFromTrie(trie, firstUci, moveDistribution) {
  if (!trie?.children?.size) return null;
  for (const [key, node] of trie.children) {
    if (key.startsWith(`${firstUci}|`) && (node.gameCount || 0) >= 3) {
      const replies = moveDistribution(node);
      if (replies.length) return { reply: replies[0], total: node.gameCount };
    }
  }
  return null;
}

// Where they are softest: the reply White scores worst against, or Black's main defences.
export function scoutMetricsStripHtml(games, oppColor, speedFilter, { trie, moveDistribution, distMoves = [] } = {}) {
  const cg = analyzedGames(games || [], oppColor, { speedFilter });
  if (cg.length < 5) return "";
  const items = [];

  if (oppColor === "white") {
    if (distMoves[0]?.uci && trie && moveDistribution) {
      for (const [key, node] of trie.children) {
        if (!key.startsWith(`${distMoves[0].uci}|`)) continue;
        const replies = moveDistribution(node).filter((m) => (m.gameCount ?? m.count ?? 0) >= 3);
        if (replies.length >= 2) {
          const shrunk = (m) => { const n = m.gameCount ?? m.count ?? 0; return (m.scorePct * n + 3 * 50) / (n + 3); };
          const soft = replies.reduce((best, m) => (shrunk(m) < shrunk(best) ? m : best), replies[0]);
          items.push(html`<span class="sm-item is-target"><small>weakest</small><b>1… ${soft.san} ${soft.scorePct}%</b></span>`);
        }
        break;
      }
    }
  } else {
    const e4 = trie && moveDistribution ? topReplyFromTrie(trie, "e2e4", moveDistribution) : null;
    const d4 = trie && moveDistribution ? topReplyFromTrie(trie, "d2d4", moveDistribution) : null;
    const e4Softer = e4 && d4 && e4.reply.scorePct + 5 <= d4.reply.scorePct;
    const d4Softer = e4 && d4 && d4.reply.scorePct + 5 <= e4.reply.scorePct;
    if (e4) {
      items.push(html`<span class="sm-item${e4Softer ? " is-target" : ""}"><small>vs e4</small><b>1… ${e4.reply.san} ${e4.reply.scorePct}%</b></span>`);
    }
    if (d4) {
      items.push(html`<span class="sm-item${d4Softer ? " is-target" : ""}"><small>vs d4</small><b>1… ${d4.reply.san} ${d4.reply.scorePct}%</b></span>`);
    }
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
