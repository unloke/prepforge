import { html } from "./html.js";
import { scoutLineText } from "./scout.js";

// Opening-system game count for a line: avoids both extremes of the raw anchor
// (collapsing every row to 3 games at the leaf threshold, or collapsing every
// 1.e4 row to move 1 = 56 games). Uses the player's actual system ply (ply 3
// for White, ply 4 for Black) falling back to ply 2, capped at ply 2.
export function lineOpeningFrequency(line, oppColor) {
  const path = line?.pathGames;
  const fallback = line?.routeSupportGames ?? line?.gameCount ?? line?.games ?? Math.round(line?.count ?? 0);
  if (!Array.isArray(path) || path.length < 2) {
    return { games: fallback, sharePct: null, stemLabel: "" };
  }
  const ply2 = path[1] || 0;
  const sysIdx = oppColor === "white" ? 2 : 3;
  const sys = path[sysIdx] >= 2 ? path[sysIdx] : ply2;
  const games = Math.max(1, Math.min(ply2 || fallback, sys || fallback));
  const total = line?.evidenceGames || 0;
  const sharePct = total >= 10 ? Math.max(1, Math.round((games / total) * 100)) : null;
  const stemPlies = path[sysIdx] >= 2 ? sysIdx + 1 : 2;
  const stemLabel = line?.sans?.length ? scoutLineText(line.sans.slice(0, stemPlies)) : "";
  return { games, sharePct, stemLabel };
}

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

// General, universally useful 3-stat player summary (OpeningTree / ChessMonitor
// essentials — record, pace, and color-accurate opening target; zero trivia).
export function scoutMetricsStripHtml(games, oppColor, speedFilter, { trie, moveDistribution, distMoves = [] } = {}) {
  const cg = (games || []).filter((g) => g.color === oppColor && (speedFilter === "all" || g.speed === speedFilter));
  if (cg.length < 5) return "";
  const w = cg.filter((g) => g.score === 1).length;
  const d = cg.filter((g) => g.score === 0.5).length;
  const l = cg.filter((g) => g.score === 0).length;
  const avg = Math.round(cg.reduce((s, g) => s + (g.ucis?.length || 0) / 2, 0) / cg.length);

  const items = [
    html`<span class="sm-item" title="Wins, draws, and losses in ${cg.length} games"><b>${w}W ${d}D ${l}L</b></span>`,
    html`<span class="sm-item" title="Average game length in moves"><b>${avg}m</b><small>avg</small></span>`,
  ];

  if (oppColor === "white") {
    if (distMoves[0]?.uci && trie && moveDistribution) {
      for (const [key, node] of trie.children) {
        if (!key.startsWith(`${distMoves[0].uci}|`)) continue;
        const replies = moveDistribution(node).filter((m) => (m.gameCount ?? m.count ?? 0) >= 3);
        if (replies.length >= 2) {
          const soft = replies.reduce((best, m) => (m.scorePct < best.scorePct ? m : best), replies[0]);
          items.push(html`<span class="sm-item is-target" title="Lowest White score vs 1. ${distMoves[0].san} 1… ${soft.san} (${soft.gameCount ?? soft.count} games)"><small>weakest</small><b>1… ${soft.san} ${soft.scorePct}%</b></span>`);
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
      items.push(html`<span class="sm-item${e4Softer ? " is-target" : ""}" title="Main Black defense to 1. e4 (${Math.round((e4.reply.share || 0) * 100)}% of ${e4.total} games)"><small>vs e4</small><b>1… ${e4.reply.san} ${e4.reply.scorePct}%</b></span>`);
    }
    if (d4) {
      items.push(html`<span class="sm-item${d4Softer ? " is-target" : ""}" title="Main Black defense to 1. d4 (${Math.round((d4.reply.share || 0) * 100)}% of ${d4.total} games)"><small>vs d4</small><b>1… ${d4.reply.san} ${d4.reply.scorePct}%</b></span>`);
    }
  }
  return items.length ? html`<div class="scout-metrics">${items}</div>` : "";
}

// Stacked score cell: the opponent's score% on top, the sample size below, plus
// (for game-plan rows) their usual score to compare against. Fixed width, no wrap.
export function scoutScoreCell(scorePct, games, { baseline, showGap = false, maiaEstimate = false, showN = true, subLabel = null, title = "" } = {}) {
  const gap =
    showGap && baseline != null && baseline > scorePct
      ? html`<span class="scout-gap" title="They usually score ${baseline}%">usually ${baseline}%</span>`
      : "";
  const titleText = title || (maiaEstimate ? "Maia strength estimate" : "");
  const estTitle = titleText ? html` title="${titleText}"` : "";
  const estCls = maiaEstimate ? " scout-maia-estimate" : "";
  const n = subLabel || (games === 1 ? "1 game" : `${games} games`);
  const nHtml = showN ? html`<span class="scout-n">${n}</span>` : "";
  const sub = showN || gap ? html`<span class="scout-score-sub">${nHtml}${gap}</span>` : "";
  return html`<span class="scout-score-cell${estCls}"${estTitle}>
      <span class="scout-score-pct">${scorePct}%</span>
      ${sub}
    </span>`;
}

// Win/draw/loss as three small pills. Used in the roomy section header.
export function scoutWdlHtml(w, d, l, { compact = false } = {}) {
  const cls = compact ? "scout-wdl scout-wdl-compact" : "scout-wdl";
  return html`<span class="${cls}" aria-label="${w} wins, ${d} draws, ${l} losses">
    <span class="scout-wdl-pill scout-wdl-w" title="Wins">W${w}</span>
    <span class="scout-wdl-pill scout-wdl-d" title="Draws">D${d}</span>
    <span class="scout-wdl-pill scout-wdl-l" title="Losses">L${l}</span>
  </span>`;
}

// Win/draw/loss as one compact proportional bar — fixed width, never wraps, so it
// stays aligned inside a row. The pill version above is for the header where there's room.
export function scoutWdlBar(w, d, l, { maiaEstimate = false, counts = true } = {}) {
  const total = w + d + l || 1;
  const pct = (n) => `${(n / total) * 100}%`;
  const title = maiaEstimate
    ? "Maia W/D/L estimate (not from their games)"
    : `W${w} D${d} L${l}`;
  const cls = maiaEstimate ? " scout-maia-estimate" : "";
  // Counts under the bar: a one-game line is a single solid segment, which read
  // as "a white bar" with no meaning until the numbers sat next to it.
  const nums = maiaEstimate || !counts
    ? ""
    : html`<span class="scout-wdlbar-nums" aria-hidden="true"><span class="n-w">${w}W</span><span class="n-d">${d}D</span><span class="n-l">${l}L</span></span>`;
  return html`<span class="scout-wdlbar-wrap"><span class="scout-wdlbar${cls}" title="${title}" aria-label="${title}">
    <span class="scout-wdlbar-w" style="width:${pct(w)}"></span>
    <span class="scout-wdlbar-d" style="width:${pct(d)}"></span>
    <span class="scout-wdlbar-l" style="width:${pct(l)}"></span>
  </span>${nums}</span>`;
}

export function formatLastSeenLabel(lastSeen) {
  if (!lastSeen?.lastDatestamp) return "no recent games";
  const days = lastSeen.daysAgo;
  if (days === 0) return "last played today";
  if (days === 1) return "last played yesterday";
  if (days != null && days < 14) return `last played ${days} days ago`;
  const date = new Date(lastSeen.lastDatestamp);
  const now = new Date();
  if (days != null && days < 31 && date.getFullYear() === now.getFullYear() && date.getMonth() === now.getMonth()) {
    return `${Math.max(2, Math.round(days / 7))} weeks ago`;
  }
  // "not since October" for a game from 2014 read as this autumn.
  const year = date.getFullYear() === now.getFullYear() ? undefined : "numeric";
  return `not since ${date.toLocaleString("en", { month: "long", year })}`;
}

// The row's Last seen cell: the same date in a few characters ("5 days ago",
// "Sep", "Oct 2024"); the sentence above stays the cell's tooltip.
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
