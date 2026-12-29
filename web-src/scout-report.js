function scoutPercent(value) {
  if (!Number.isFinite(value)) return "—";
  if (!value) return "0%";
  return value < 1 ? "<1%" : Math.round(value) + "%";
}

function reachLabel(pm) {
  const estimated = Number.isFinite(pm.reachPct) && !pm.reachUcis;
  return (estimated ? "≈" : "") + scoutPercent(pm.reachPct);
}

import { html } from "./html.js";
import { glyph, toolFace } from "./glyph.js";
import { detailBarHtml } from "./phone/detail-sheet.js";
import { enterOnce, reveal } from "./list-enter.js";
// Scout report rendering + delegated interaction handlers (testable without app.js).

import { Chess } from "chess.js";
import { countOf } from "./plural.js";
import { openingBook, positionOf } from "./opening-start.js";

import { engineScanPatterns } from "./scout-engine.js";
import { buildRefutations } from "./scout-refutation.js";
import {
  GAME_PLAN_MIN_GAMES,
  PREPARED_PLIES,
  SCOUT_BRANCH_HARD_CEILING,
  analyzedGames,
  attachPrepReplies,
  lineUcisToWrite,
  fenAfterLine,
  mergeEngineIntoTargets,
  opponentColorStats,
  PLAN_ROWS,
  scoutLineText,
} from "./scout.js";
import { preparedMoves } from "./prep-answers.js";
import { lineLastSeen } from "./scout-stats.js";
import { formatLastSeenShort, scoutMetricsStripHtml, scoutWdlBar } from "./scout-report-metrics.js";
import { memoRankedOpeningBranches, memoScoutStats } from "./scout-section-memo.js";
import { START_FEN, moveLineHtml, moveTokenHtml } from "./move-text.js";
import { lineGap, prepGapText } from "./scout-prep-divergence.js";
import { matchesOpening, renderOpeningBarHtml } from "./scout-opening-bar.js";
import { renderScoutBoardHtml, scoutBoardNavHtml, scoutPositionAtPly } from "./views/scout-board.js";

/** Empirical `{w,d,l}` of a line for its result bar. */
export function scoutLineKey(ucis) {
  return (ucis || []).join(">");
}

export function captureScoutExpanded(resultsEl) {
  if (!resultsEl) return { expandedKeys: new Set(), scrollTop: 0 };
  const expandedKeys = new Set();
  const expanded = resultsEl.querySelectorAll?.(".scout-line.is-expanded[data-line-key]") || [];
  // Only a row the user opened survives a rebuild. The default-open first row
  // re-defaults, so it follows the ranking as streamed games reorder it.
  for (const el of expanded) {
    if (el.dataset.lineKey && el.dataset.userOpen === "1") expandedKeys.add(el.dataset.lineKey);
  }
  return { expandedKeys, scrollTop: resultsEl.scrollTop };
}

function findLineByKey(sections, color, lineKey) {
  const section = sections?.[color];
  if (!section || !lineKey) return null;
  for (const line of section.prepTargets || section.weaknessTargets || []) {
    if (scoutLineKey(line.ucis) === lineKey) return { line, rowKind: "prep" };
  }
  for (const line of section.gradedLines || []) {
    if (scoutLineKey(line.ucis) === lineKey) return { line, rowKind: "line" };
  }
  return null;
}

export function renderScoutColorTabsHtml(profile, { hidden = false, counts = null } = {}) {
  // A tab's count must be the section's count. profile.colorStats is the raw
  // per-colour total: it ignores the speed filter and counts games the section's
  // trie skips (early resignations), so the tab and the heading below it read as
  // two different numbers of games. `counts` is that per-colour trie gameCount.
  const gamesFor = (c) => (counts?.[c] != null ? counts[c] : profile?.colorStats?.[c]?.games) || 0;
  const colors = ["white", "black"].filter((c) => gamesFor(c) > 0);
  // With a real opponent history both colours almost always have games; single-
  // colour histories render a lone (still-correct) tab. No data → no bar.
  if (!colors.length) return "";
  // WAI-ARIA tabs: exactly one aria-selected="true" and roving tabindex — only
  // the active tab is tabbable, the rest stay focusable via arrow keys.
  const buttons = colors
    .map((c, i) => {
      const games = gamesFor(c);
      const label = c === "white" ? "With White" : "With Black";
      const selected = i === 0 ? "true" : "false";
      const tabindex = i === 0 ? "" : html` tabindex="-1"`;
      const title = `${label}, ${countOf(games, "game")}`;
      return html`<button type="button" class="scout-color-tab${i === 0 ? " is-active" : ""}" role="tab" data-scout-tab="${c}" aria-selected="${selected}"${tabindex} aria-controls="scout-section-${c}" aria-label="${title}"><span class="color-dot ${c}" aria-hidden="true"></span><span class="scout-color-tab-label">${label}</span> <small>${countOf(games, "game")}</small></button>`;
    });
  return html`<div class="scout-color-tabs" role="tablist" aria-label="Colour the opponent plays" data-ui${hidden ? ' hidden' : ''}>${buttons}</div>`;
}

// Tab switch = visibility only: the sections keep their computed line state
// (expansion, drilldown, enrichment). State lives on the results element so a
// re-render keeps the active colour and restored sections re-apply it.
// Also keeps roving tabindex in sync: only the selected tab is tabbable.
export function applyScoutColorTabs(resultsEl, { animate = false } = {}) {
  if (!resultsEl) return;
  const tabs = resultsEl.querySelectorAll(".scout-color-tab");
  if (!tabs.length) return;
  const sections = resultsEl.querySelectorAll(".scout-section[data-scout-color]");
  // A stored colour this report has no tab for (another speed, a one-colour scout)
  // falls back to the first tab: matching nothing hid every section.
  const active = [...tabs].find((tab) => tab.dataset.scoutTab === resultsEl.dataset.scoutTab)?.dataset.scoutTab || tabs[0]?.dataset.scoutTab || "white";
  tabs.forEach((tab) => {
    const on = tab.dataset.scoutTab === active;
    tab.classList.toggle("is-active", on);
    tab.setAttribute("aria-selected", on ? "true" : "false");
    tab.tabIndex = on ? 0 : -1;
  });
  sections.forEach((section) => {
    const entering = animate && section.hidden && section.dataset.scoutColor === active;
    section.hidden = section.dataset.scoutColor !== active;
    if (entering) enterOnce(section);
  });
}

export function handleScoutColorTabClick(event, resultsEl) {
  const tab = event.target.closest?.(".scout-color-tab");
  if (!tab || !resultsEl?.contains(tab)) return false;
  resultsEl.dataset.scoutTab = tab.dataset.scoutTab;
  applyScoutColorTabs(resultsEl, { animate: true });
  return true;
}

// ArrowLeft / ArrowRight cycle between the colour tabs; Home / End jump to the
// first / last (WAI-ARIA tabs pattern, automatic activation): focus follows the
// active tab and the same visibility-only switch runs as a click — section
// state is never rebuilt.
export function handleScoutColorTabKeydown(event, resultsEl) {
  if (
    event.key !== "ArrowLeft" &&
    event.key !== "ArrowRight" &&
    event.key !== "Home" &&
    event.key !== "End"
  ) {
    return false;
  }
  const tab = event.target.closest?.(".scout-color-tab");
  if (!tab || !resultsEl?.contains(tab)) return false;
  const tabs = Array.from(resultsEl.querySelectorAll?.(".scout-color-tab") || []);
  const index = tabs.indexOf(tab);
  if (index < 0) return false;
  let next;
  if (event.key === "Home") next = tabs[0];
  else if (event.key === "End") next = tabs[tabs.length - 1];
  else {
    const step = event.key === "ArrowRight" ? 1 : -1;
    next = tabs[(index + step + tabs.length) % tabs.length];
  }
  if (!next) return false;
  event.preventDefault?.();
  resultsEl.dataset.scoutTab = next.dataset.scoutTab;
  applyScoutColorTabs(resultsEl, { animate: true });
  next.focus?.();
  return true;
}

export function restoreScoutExpanded(resultsEl, sections, captured, ctx) {
  if (!resultsEl || !captured?.expandedKeys?.size) {
    if (resultsEl && captured) resultsEl.scrollTop = captured.scrollTop || 0;
    return;
  }
  const { expandedKeys, scrollTop } = captured;
  const rows = resultsEl.querySelectorAll?.(".scout-line[data-line-key]") || [];
  // One line is open at a time (its detail lives in the side panel), so the
  // first captured key that still exists after the rebuild wins.
  for (const el of rows) {
    if (el.hidden || !expandedKeys.has(el.dataset.lineKey)) continue;
    const match = findLineByKey(sections, el.dataset.color, el.dataset.lineKey);
    if (!match) continue;
    openScoutLine(el, match.line, match.rowKind, ctx);
    el.dataset.userOpen = "1";
    break;
  }
  resultsEl.scrollTop = scrollTop || 0;
}

// The row's moves are its control: the row also holds the Add to prep button,
// and a button may not sit inside another.
function lineToggle(lineEl) {
  return lineEl.querySelector?.(".scout-line-toggle") || lineEl;
}

// Marks `lineEl` as the single open row and paints its detail into the side
// panel (ctx.sideEl).
export function openScoutLine(lineEl, line, rowKind, ctx) {
  const { callbacks, sideEl } = ctx;
  const root = lineEl.closest?.(".scout-results") || lineEl.parentElement?.parentElement;
  for (const el of root?.querySelectorAll?.(".scout-line.is-expanded") || []) {
    if (el === lineEl) continue;
    delete el.dataset.userOpen;
    el.classList.remove("is-expanded");
    lineToggle(el).setAttribute("aria-expanded", "false");
  }
  const key = lineEl.dataset.lineKey;
  const color = lineEl.dataset.color;
  const idx = parseInt(lineEl.dataset.rowIdx, 10);
  lineEl.classList.add("is-expanded");
  lineToggle(lineEl).setAttribute("aria-expanded", "true");
  if (sideEl) {
    // Always repaint from the line we were handed: while games stream in the
    // same row is rebuilt with fresh counts, so skipping the paint when the
    // key/colour matched left the detail on an old snapshot ("4 games" row,
    // "seen in 3 games" detail).
    const changed = sideEl.dataset.lineKey && (sideEl.dataset.lineKey !== key || sideEl.dataset.color !== color);
    sideEl.innerHTML = callbacks.scoutLineDetailHtml(line, idx, color, rowKind);
    Object.assign(sideEl.dataset, { lineKey: key, color, boardSide: color === "white" ? "black" : "white" });
    callbacks.bindScoutBoardDetail?.(sideEl, line, color);
    if (changed && !sideEl.hidden && !sideEl.dataset.skeleton) enterOnce(sideEl);
    else reveal(sideEl);
  }
}

// After a (re)render or a colour-tab switch: make sure the visible colour has
// an open line (its first row by default) and the side panel shows it.
export function ensureScoutLineSelection(resultsEl, sections, ctx, { keepOpen = false } = {}) {
  const { sideEl } = ctx;
  if (!resultsEl) return;
  const section = Array.from(resultsEl.querySelectorAll?.(".scout-section") || []).find(
    (el) => !el.hidden,
  );
  const open = section?.querySelector?.(".scout-line.is-expanded[data-line-key]");
  if (keepOpen && open && !open.hidden) return;
  const target = open && !open.hidden ? open : [...(section?.querySelectorAll?.(".scout-line[data-line-key]") || [])]
    .find((row) => !row.hidden);
  const match = target ? findLineByKey(sections, target.dataset.color, target.dataset.lineKey) : null;
  if (!match) {
    if (open) {
      delete open.dataset.userOpen;
      open.classList.remove("is-expanded");
      lineToggle(open).setAttribute("aria-expanded", "false");
    }
    if (sideEl) {
      sideEl.hidden = true;
      sideEl.innerHTML = "";
      for (const key of ["lineKey", "color", "boardSide"]) delete sideEl.dataset[key];
    }
    return;
  }
  openScoutLine(target, match.line, match.rowKind, ctx);
}

export { scoutLineText };

export function scoutCoverageTone(prepared, total) {
  if (!total) return "bad";
  const pct = prepared / total;
  if (pct >= 0.75) return "good";
  if (pct >= 0.25) return "warn";
  return "bad";
}

// A mini chart with its axes spelled out: the y range on the left, what the
// x axis runs over underneath. Charts without them read as decoration.
function scoutAxisChart(plotHtml, { yTop, yBottom, xStart, xEnd }) {
  return html`<div class="scout-axis-chart">
      <span class="scout-axis-y" aria-hidden="true"><span>${yTop}</span><span>${yBottom}</span></span>
      <span class="scout-axis-plot">${plotHtml}</span>
      <span class="scout-axis-x" aria-hidden="true"><span>${xStart}</span><span>${xEnd}</span></span>
    </div>`;
}

// Games per week as columns, oldest week on the left. Weeks without games stay
// as empty slots so gaps in activity are visible.
function scoutWeeklyColumns(buckets, { weeks = 12, bucketDays = 7 } = {}) {
  if (!buckets?.length) return null;
  const bucketMs = bucketDays * 86400000;
  // A non-finite datestamp collapses every bucket onto one NaN key, which left
  // slots empty and made slots[0] below throw. Skip them.
  const byKey = new Map(
    buckets
      .filter((b) => Number.isFinite(b.datestamp))
      .map((b) => [Math.floor(b.datestamp / bucketMs), b.count]),
  );
  if (!byKey.size) return null;
  const endKey = Math.max(...byKey.keys());
  const slots = [];
  for (let key = endKey - weeks + 1; key <= endKey; key += 1) {
    slots.push({ datestamp: key * bucketMs, count: byKey.get(key) || 0 });
  }
  const max = Math.max(1, ...slots.map((s) => s.count));
  const cols = slots
    .map((s) => {
      const h = s.count ? Math.max(6, Math.round((s.count / max) * 100)) : 0;
      return html`<i style="height:${h}%" title="${countOf(s.count, "game")} · week of ${formatShortDate(s.datestamp)}"></i>`;
    });
  return {
    html: html`<span class="scout-columns">${cols}</span>`,
    max,
    start: slots[0].datestamp,
    end: slots[slots.length - 1].datestamp,
  };
}

// A date outside the current year carries its year: "Oct 30" on a 2014 history
// read as last week.
function formatShortDate(ms) {
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return "";
  const year = d.getFullYear() === new Date().getFullYear() ? undefined : "numeric";
  return d.toLocaleDateString("en", { month: "short", day: "numeric", year });
}

export function scoutSvgBar(
  items,
  {
    valueKey = "scorePct",
    labelKey = "san",
    maxValue = 100,
    valueSuffix = "%",
    tone = "low-good",
    // Optional reference line (e.g. their overall score) drawn on every track.
    reference = null,
    countKey = null,
  } = {},
) {
  if (!items?.length) {
    return html`<div class="scout-bar-chart scout-bar-empty muted hint">No family data yet.</div>`;
  }
  const scale = maxValue > 0 ? maxValue : 100;
  const refPct = reference != null ? Math.max(0, Math.min(100, (reference / scale) * 100)) : null;
  const rows = items.slice(0, 6).map((item) => {
    const val = item[valueKey] ?? 0;
    const pct = Math.max(2, Math.round((val / scale) * 100));
    const high = valueSuffix === "%" ? val >= 55 : val >= scale * 0.55;
    const low = valueSuffix === "%" ? val <= 40 : val <= scale * 0.25;
    const good = tone === "high-good" ? high : low;
    const bad = tone === "high-good" ? low : high;
    const toneCls = good ? " is-good" : bad ? " is-bad" : "";
    const label = String(item[labelKey] || "?");
    const count = countKey && item[countKey] != null ? html`<span class="scout-bar-n">${item[countKey]}</span>` : "";
    const ref = refPct != null ? html`<span class="scout-bar-ref" style="left:${refPct}%"></span>` : "";
    return html`<div class="scout-bar-row${toneCls}${count ? " has-n" : ""}">
      <span class="scout-bar-label">${label}</span>
      <span class="scout-bar-track"><span class="scout-bar-fill" style="width:${pct}%"></span>${ref}</span>
      <span class="scout-bar-val">${val}${valueSuffix}</span>${count}
    </div>`;
  });
  return html`<div class="scout-bar-chart">${rows}</div>`;
}

export function renderScoutEnginePanel(engineAgg) {
  if (!engineAgg.sufficient) {
    return html`<div class="scout-engine-panel muted hint">${engineAgg.analyzedGames ?? 0} of ${engineAgg.eligibleGames ?? 0} games scanned</div>`;
  }
  const families = engineAgg.families?.slice(0, 6) || [];
  const bars = scoutSvgBar(families, {
    valueKey: "acpl",
    maxValue: Math.max(120, ...families.map((f) => f.acpl || 0)),
    valueSuffix: " cp",
    tone: "high-good",
    countKey: "analyzedGames",
  });
  return html`<div class="scout-engine-panel">${bars}</div>`;
}

function formatPlayerSwingFromCpLoss(cpLoss) {
  if (cpLoss == null || !Number.isFinite(cpLoss)) return null;
  const val = cpLoss / 100;
  return `${val > 0 ? "+" : ""}${val.toFixed(1)}`;
}

function formatReplyLabel(reply) {
  if (!reply) return "?";
  if (typeof reply === "string") return reply;
  return reply.san || reply.uci || "?";
}

export function renderInlineRefutationCard(line, oppColor, { renderBoard } = {}) {
  const ref = line.refutation;
  if (!ref?.suggestedUci) return "";
  const playerColor = oppColor === "white" ? "black" : "white";
  const theirMove = ref.playedSan || ref.playedUci || "?";
  const cpSwing = ref.cpLoss != null ? formatPlayerSwingFromCpLoss(ref.cpLoss) : null;
  const replyLabel = ref.suggestedSan || line.suggestedReply?.san || ref.suggestedUci;
  const recurrence = line.enginePattern?.occurrences || line.refutationGames || null;
  const recurrenceNote =
    recurrence != null ? `In ${countOf(recurrence, "game")} here they played …${theirMove}` : `They played …${theirMove}`;
  const swingNote = cpSwing ? html` <span class="scout-refutation-swing">(${cpSwing})</span>` : "";
  const replyFen = fenAfterLine([...(line.ucis || []), ref.suggestedUci].filter(Boolean));
  const boardHtml = renderBoard
    ? html`<div class="scout-refutation-card-board">${renderBoard(replyFen, playerColor)}</div>`
    : "";
  return html`<div class="scout-refutation-card" data-testid="scout-refutation-card">
    <div class="scout-refutation-card-copy">${recurrenceNote}${swingNote}. You answer <strong class="scout-refutation-reply-san">${moveTokenHtml(START_FEN, [...(line.ucis || []), ref.suggestedUci], line.ucis?.length || 0, replyLabel)}</strong>.</div>
    ${boardHtml}
  </div>`;
}

// A masters comparison that failed says so; one with nothing to compare stays quiet.
const LOAD_FAILED = "Couldn't load the masters comparison.";
const EXPLORER_FAILED = { auth: "Link Lichess to compare with masters.", "masters-unavailable": LOAD_FAILED, error: LOAD_FAILED, "rate-limited": "Lichess is busy. Masters data loads next run." };

function renderScoutExplorerReads(explorerReads) {
  const failed = !explorerReads?.available && EXPLORER_FAILED[explorerReads?.reason];
  if (!explorerReads?.available) return failed ? html`<p class="scout-explorer-failed muted hint">${failed}</p>` : "";
  const chips = [];

  const dev = explorerReads.theoryDeviation?.items?.[0];
  if (explorerReads.theoryDeviation?.available && dev) {
    chips.push(
      readChip(
        "Overplayed",
        `${dev.label} ${dev.opponentSharePct}% · masters ${dev.mastersSharePct}%`,
      ),
    );
  }

  const rare = explorerReads.rareWeapons?.items?.[0];
  if (explorerReads.rareWeapons?.available && rare) {
    chips.push(
      readChip("Rare", `${rare.label} ${rare.scorePct}% · masters ${rare.mastersSharePct}%`),
    );
  }

  if (explorerReads.offBook?.available && explorerReads.offBook.sharePct > 0) {
    const top = explorerReads.offBook.items?.[0];
    const move = top ? ` · ${top.label}` : "";
    chips.push(
      readChip("Off-book", `${explorerReads.offBook.sharePct}%${move}`),
    );
  }

  if (!chips.length) return "";
  return html`<div class="scout-repertoire-reads scout-explorer-reads">${chips}</div>`;
}

function readChip(label, value) {
  return html`<span class="scout-read-chip"><small>${label}</small>${value}</span>`;
}

const AGGRESSION_WORD = { aggressive: "attacking", passive: "quiet", balanced: "balanced" };
const CASTLING_WORD = {
  uncastled: "often uncastled",
  late: "castles late",
  kingside: "castles short",
  queenside: "castles long",
};
const TRADE_WORD = { simplifier: "trades queens early", complicator: "keeps queens on", balanced: "trades queens midgame" };

function renderScoutRepertoireReads(stats) {
  const chips = [];
  const main = stats?.mainPath;
  if (main && main.plies >= 2) {
    chips.push(
      readChip(
        "Main line",
        `${main.label} · ${Math.round(main.share * 100)}%`,
      ),
    );
  }
  const fresh = stats?.repertoireFreshness;
  if (fresh?.freshFamilies?.length) {
    const top = fresh.freshFamilies[0];
    const recent = Math.min(fresh.recentWindow || 0, fresh.games || 0);
    chips.push(
      readChip(
        "New lately",
        `${top.label || `1.${top.san}`} · ${top.recentGames} of ${recent}`,
      ),
    );
  }
  const shift = stats?.repertoireChangeTrend;
  if (shift?.points?.length >= 2 && shift.trend !== "flat") {
    // Only worth a chip when it moved; "stable" is the default expectation.
    const label = shift.trend === "up" ? "Narrowing" : "Widening";
    chips.push(readChip("Opening mix", label));
  }
  const persona = stats?.personaTags;
  if (persona?.systemSetup?.detected && persona.systemSetup.label) {
    chips.push(
      readChip(
        "System",
        persona.systemSetup.name || persona.systemSetup.label,
      ),
    );
  } else if (persona?.games >= 5) {
    const parts = [
      AGGRESSION_WORD[persona.aggression?.label] || persona.aggression?.label,
      CASTLING_WORD[persona.castling?.label] || persona.castling?.label,
      TRADE_WORD[persona.tradeSpeed?.label] || persona.tradeSpeed?.label,
    ].filter(Boolean);
    chips.push(readChip("Style", parts.join(" · ")));
  }
  if (!chips.length) return "";
  return html`<div class="scout-repertoire-reads">${chips}</div>`;
}

export function renderScoutIntelSummary(
  stats,
  { explorerReads = null } = {},
) {
  const repertoireReads = renderScoutRepertoireReads(stats);
  const explorerReadsHtml = renderScoutExplorerReads(explorerReads);
  return html`
      ${repertoireReads}
      ${explorerReadsHtml}`;
}

export function renderScoutIntelChartsStrip(stats, { engineAgg = null } = {}) {
  const weekly = scoutWeeklyColumns(stats?.activitySeries?.buckets || [], {
    bucketDays: stats?.activitySeries?.bucketDays || 7,
  });
  if (!weekly && !engineAgg) return "";
  return html`
      <div class="scout-intel-charts charts">
        ${engineAgg ? html`<div class="chart"><h3 class="scout-col-label">Mistakes</h3>${renderScoutEnginePanel(engineAgg)}</div>` : ""}
        ${weekly ? html`<div class="chart"><h3 class="scout-col-label">Games per week</h3>${scoutAxisChart(weekly.html, {
          yTop: `${weekly.max}`,
          yBottom: "0",
          xStart: formatShortDate(weekly.start),
          xEnd: formatShortDate(weekly.end),
        })}</div>` : ""}
      </div>`;
}

export function renderMiniBoardHtml(fen, orientation, { parseFenBoard, pieceSvg }, lastUci = null) {
  const pieces = parseFenBoard(fen);
  // Rows abbreviate long lines; marking the final move ties the board to the line's end.
  const last = lastUci ? new Set([lastUci.slice(0, 2), lastUci.slice(2, 4)]) : null;
  const ranks = orientation === "black" ? [1, 2, 3, 4, 5, 6, 7, 8] : [8, 7, 6, 5, 4, 3, 2, 1];
  const files = orientation === "black" ? [7, 6, 5, 4, 3, 2, 1, 0] : [0, 1, 2, 3, 4, 5, 6, 7];
  const labels = ["a", "b", "c", "d", "e", "f", "g", "h"];
  const squares = [];
  for (const rank of ranks) {
    for (const fi of files) {
      const sq = `${labels[fi]}${rank}`;
      const dark = (rank + fi) % 2 === 1;
      const p = pieces[sq];
      squares.push(html`<div class="scout-minisquare ${dark ? "dark" : "light"}${last?.has(sq) ? " last" : ""}">${p ? pieceSvg(p) : ""}</div>`);
    }
  }
  return html`<div class="scout-miniboard" data-ui aria-hidden="true">${squares}</div>`;
}

// The games the report reads, out of all that were fetched: it leaves out speeds
// outside the filter.
export function scoutAnalyzedLabel(analyzed, skipped = 0, { streaming = false } = {}) {
  const a = Number(analyzed) || 0, s = Number(skipped) || 0;
  if (streaming) return `${countOf(a, "game")}…`;
  return s ? `${a} of ${countOf(a + s, "game")}` : countOf(a, "game");
}

// `practice`: null (no twin on this device or too few games), "ready", or the
// percent of a twin still training.
export function renderScoutProfile(profile, username, activeSpeed, { streaming = false, practice = null } = {}) {
  const speeds = ["bullet", "blitz", "rapid", "classical"];
  const chips = speeds
    .filter((s) => (profile.speedCounts[s] || 0) >= 5)
    .map(
      (s) =>
        html`<button type="button" class="scout-speed-chip speed${activeSpeed === s ? " is-on" : ""}" data-speed="${s}" aria-pressed="${activeSpeed === s}">${s.charAt(0).toUpperCase() + s.slice(1)} <small class="scout-speed-n">${profile.speedCounts[s]}</small></button>`,
    );
  // The chips count the whole analysed history (so the other speeds stay reachable),
  // while the analysed total and the colour tabs follow the active filter.
  const analyzed = activeSpeed === "all" ? profile.total : (profile.speedCounts[activeSpeed] || 0);
  const skipped = profile.total - analyzed;
  const practiceBtn = practice != null && !streaming
    ? html`<button type="button" class="btn tool" id="scout-practice-btn"${practice === "ready" ? "" : " disabled"}>${toolFace("swords", practice === "ready" ? "Play them" : `Learning ${practice}%`)}</button>`
    : "";
  return html`
    <div class="prof-row">
      <span class="scout-profile-games">${scoutAnalyzedLabel(analyzed, skipped, { streaming })}</span>
      <div class="scout-speed-chips speed-chips" role="group" aria-label="Speed">
        <button type="button" class="scout-speed-chip speed${activeSpeed === "all" ? " is-on" : ""}" data-speed="all" aria-pressed="${activeSpeed === "all"}">All</button>
        ${chips}
      </div>
      <span class="spacer"></span>
      ${practiceBtn}
      <button type="button" class="btn tool" id="scout-share-btn">${toolFace("copy", "Copy report")}</button>
      <button type="button" class="btn tool" id="scout-deep-scan-btn"${streaming ? html` disabled` : ""}>${toolFace("scan", "Find mistakes")}</button>
    </div>`;
}

function scoutPrepStatus(line) {
  if (line.covered === undefined) return { cls: "", text: "", tone: "" };
  if (line.prepared) {
    return { cls: "is-prepared", tone: "good", text: "In your prep" };
  }
  if (line.covered > 0) {
    return {
      cls: "is-gap",
      tone: "warn",
      text: prepGapText(line),
    };
  }
  return { cls: "is-new", tone: "bad", text: "Not in your prep" };
}

/** "+0.4", "−1.2", "0.0", "Mate": your position in pawns, from your side. */
export function formatYourEval(cp) {
  if (cp == null) return "";
  if (Math.abs(cp) >= 10000) return cp > 0 ? "Mate" : "Mated";
  const p = Math.round(cp / 10) / 10;
  return `${p > 0 ? "+" : p < 0 ? "−" : ""}${Math.abs(p).toFixed(1)}`;
}

function evalTone(cp) {
  return cp >= 30 ? " is-up" : cp <= -30 ? " is-down" : "";
}

/** Their last move on a line: { idx, san }, or null. */
function lastTheirMove(line, oppColor) {
  const first = oppColor === "white" ? 0 : 1;
  const sans = line.sans || [];
  for (let i = sans.length - 1; i >= first; i--) if ((i - first) % 2 === 0) return { idx: i, san: sans[i] };
  return null;
}

/**
 * A plan row's numbers side by side: where you stand once you have answered, how
 * likely their move is and whether they have played it.
 */
export function scoutPlanStatsHtml(line, oppColor) {
  const pm = line?.personalModel;
  if (!pm) return "";
  const their = lastTheirMove(line, oppColor);
  const moveNo = their ? Math.floor(their.idx / 2) + 1 : 0;
  const theirLabel = their ? (their.idx % 2 === 0 ? `${moveNo}.${their.san}` : `${moveNo}…${their.san}`) : "";
  const seen = line.lastSeen?.games ? countOf(line.lastSeen.games, "game") : "Never";
  return html`<dl class="scout-plan-stats">
    ${pm.endCp != null ? html`<div><dt>Eval</dt><dd class="scout-plan-eval${evalTone(pm.endCp)}">${formatYourEval(pm.endCp)}</dd></div>` : ""}
    ${their && pm.replyProb != null ? html`<div><dt>${theirLabel}</dt><dd>${scoutPercent(pm.replyProb)}</dd></div>` : ""}
    <div><dt>Seen</dt><dd>${seen}</dd></div>
  </dl>`;
}

// The name of the last position on the line that the opening book knows.
function lineOpeningName(line, fenAfterLine) {
  const { names } = openingBook();
  for (let n = line.ucis?.length || 0; n > 0; n -= 1) {
    const name = names.get(positionOf(fenAfterLine(line.ucis.slice(0, n))));
    if (name) return name;
  }
  return "";
}

export function scoutLineDetailHtml(line, idx, oppColor, rowKind, { fenAfterLine, renderBoard, baseline = null, renderers = null }) {
  const fen = fenAfterLine(line.ucis);
  // The board sits on the preparing player's side (opposite the scouted colour).
  const viewColor = oppColor === "white" ? "black" : "white";
  const status = scoutPrepStatus(line);
  const stats = rowKind === "prep" || rowKind === "weakness" ? scoutPlanStatsHtml(line, oppColor) : "";
  // With renderers the board is the interactive inspector: the suggested reply
  // is already an arrow on it, and the step bar walks the line. Without them
  // the static board fallback keeps the pre-inspector rendering.
  const interactive = Boolean(renderers?.parseFenBoard && renderers?.pieceSvg);
  const boardHtml = interactive
    ? renderScoutBoardHtml(
        scoutPositionAtPly(line.ucis || [], (line.ucis || []).length, { viewColor, suggestedReplyUci: line.suggestedReply?.uci || null }),
        renderers,
      )
    : renderBoard(fen, viewColor, line.ucis?.at(-1) || null);
  const navHtml = interactive && (line.ucis || []).length ? scoutBoardNavHtml(line) : "";
  const meta = [];
  const opening = lineOpeningName(line, fenAfterLine) || "Opening line";
  if (status.text) {
    const prep = line.gap?.yourLabel || (line.prepared ? "Covered" : !line.covered ? "Not covered" : status.text);
    meta.push(html`<div class="scout-line-status ${status.tone}" title="${status.text}"><span>Your prep</span><strong>${prep}</strong></div>`);
  }
  if (line.suggestedReply?.uci) {
    const ply = line.ucis.length;
    const reply = `${Math.floor(ply / 2) + 1}${ply % 2 ? "…" : "."}${formatReplyLabel(line.suggestedReply)}`;
    meta.push(html`<div class="scout-line-reply"><span>Suggested reply</span><strong>${moveTokenHtml(fen, [line.suggestedReply.uci], 0, reply)}</strong></div>`);
  } else if (line.needsPrep && !status.text) {
    meta.push(html`<div class="scout-line-status warn"><span>Your prep</span><strong>No reply</strong></div>`);
  }
  if (line.enginePattern && line.hasEngineMistake) {
    meta.push(html`<span class="scout-engine-note">Often errs: ${moveTokenHtml(START_FEN, [...String(line.enginePattern.pathKey || "").split(">").filter(Boolean), line.enginePattern.playedUci], String(line.enginePattern.pathKey || "").split(">").filter(Boolean).length, `…${line.enginePattern.playedSan}`)} (−${(line.enginePattern.avgCpLoss / 100).toFixed(1)}) in ${countOf(line.enginePattern.occurrences, "game")}</span>`);
  } else if (line.hasEngineMistake || line.refutation) {
    meta.push(html`<span class="scout-engine-note">Refutation found</span>`);
  }
  const metaHtml = meta.length ? html`<div class="scout-side-meta">${meta}</div>` : "";
  const subLines =
    line.subLines && line.subLines.length
      ? html`<div class="subvars"><small class="scout-sublines-label faint">Sub-variations</small>
         <div class="scout-sublines">${line.subLines
           .map((sub) => {
             const grey = sub.share < 0.03 ? " muted" : "";
             const pct = Math.round((sub.share || 0) * 100);
             return html`<div class="scout-subline sv${grey}"><span>${moveLineHtml(fenAfterLine((line.ucis || []).slice(0, 1)), sub.sans, sub.ucis)}</span><i style="width:${Math.max(pct, 2)}%"></i><b>${pct}%</b></div>`;
           })}</div></div>`
      : "";
  return html`
      ${detailBarHtml(opening)}
      <h3 class="scout-line-name">${opening}</h3>
      <div class="scout-miniboard-wrap focus-board">${boardHtml}</div>
      ${navHtml}
      ${stats}
      ${metaHtml}
      <div class="scout-line-action-row">
        <button type="button" class="scout-action-add-prep" data-row-kind="${rowKind}" data-row-idx="${idx}" data-color="${oppColor}">${glyph("branch")}Add to prep</button>
        <button type="button" class="scout-action-analyze" data-row-kind="${rowKind}" data-row-idx="${idx}" data-color="${oppColor}">${glyph("analyze")}Analyze</button>
      </div>
      ${subLines}`;
}

export function buildScoutAnalyzePgn(line, oppColor, username) {
  const [white, black] = oppColor === "white" ? [username, "?"] : ["?", username];
  const headers = `[Event "Scout: ${username}"]\n[PrepForgeSide "${oppColor === "white" ? "black" : "white"}"]\n[White "${white}"]\n[Black "${black}"]\n[Result "*"]`;
  return `${headers}\n\n${scoutLineText(legalScoutLineSans(line))} *`;
}

export function legalScoutLineSans(line) {
  if (!line?.ucis?.length) return line?.sans || [];
  const chess = new Chess();
  const sans = [];
  for (const uci of line.ucis) {
    try {
      const move = chess.move({
        from: uci.slice(0, 2),
        to: uci.slice(2, 4),
        promotion: uci[4] || undefined,
      });
      if (!move) return line.sans || [];
      sans.push(move.san);
    } catch (_) {
      return line.sans || [];
    }
  }
  return sans;
}

// Rows for a move-distribution node, using REAL game counts for the share. The
// trie's `count` is recency-weighted (it ranks lines), so a single recent game
// could otherwise read as "100%" next to a 49% favourite.
export function scoutDisplayDistribution(node, moveDistribution, { limit = 4 } = {}) {
  if (!node) return [];
  const total = node.gameCount || 0;
  return moveDistribution(node)
    .map((m) => ({ ...m, share: total ? (m.gameCount || 0) / total : m.share }))
    .sort((a, b) => (b.gameCount || 0) - (a.gameCount || 0))
    .slice(0, limit);
}

// A row is its line on one line. Several lines share a long opening, so the end,
// where they differ, always shows and the start gives way.
const ROW_TAIL_PLIES = 3;
function scoutRowMovesHtml(line, oppColor) {
  const cut = Math.max(0, line.sans.length - ROW_TAIL_PLIES);
  const part = (from, to) => moveLineHtml(START_FEN, line.sans.slice(0, to), line.ucis, { focusable: false, from, yours: oppColor === "white" ? 1 : 0 });
  return html`${cut ? html`<span class="scout-line-head">${part(0, cut)}</span>` : ""}<span class="scout-line-tail">${part(cut, line.sans.length)}</span>`;
}

function scoutLineRowHtml(line, i, oppColor, { renderBoard = null } = {}) {
  const status = scoutPrepStatus(line);
  const engineFlag = line.hasEngineMistake || line.refutation
    ? html`<i class="scout-err-marker eng" title="They go wrong here"><svg class="bi" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4 2.6 20h18.8L12 4Z"/><path d="M12 10v4.2"/><path d="M12 17.4v.01"/></svg></i>`
    : "";
  const habit = line.prepCategory === "habit";
  const pm = line.personalModel || {};
  return html`
      <div class="scout-line scout-line-row line-row ${status.cls}" role="listitem" data-line-key="${scoutLineKey(line.ucis)}" data-row-kind="prep" data-row-idx="${i}" data-color="${oppColor}" style="--p:${Math.min(100, Math.max(0, pm.reachPct || 0)).toFixed(1)}%">
        <div class="scout-lr-main lr-main">
          <span class="scout-line-moves scout-line-toggle" role="button" tabindex="0" aria-expanded="false">${scoutRowMovesHtml(line, oppColor)}</span>
          ${line.refutation ? renderInlineRefutationCard(line, oppColor, { renderBoard }) : ""}
        </div>
        <span class="lr-meta${habit ? " is-habit" : ""}">${habit ? "Habit" : formatLastSeenShort(line.lastSeen) || "New"}</span>
        <span class="lr-chance" title="${pm.reachUcis ? "Share of games reaching this position" : "Model estimate of reaching this line"}">${reachLabel(pm)}</span>
        <span class="lr-score${evalTone(pm.endCp)}">${formatYourEval(pm.endCp)}</span>
        <span class="scout-lr-action lr-flags">${engineFlag}<button type="button" class="scout-add-icon scout-action-add-prep add" title="Add to prep" aria-label="Add to prep" data-row-kind="prep" data-row-idx="${i}" data-color="${oppColor}">+</button></span>
      </div>`;
}

/**
 * Whether you have an answer to what they play: of their games that reach a position
 * of your repertoires with them to move, how many got no reply you have nothing
 * against in your first moves (PREPARED_PLIES). By position, so another move order into
 * your book counts, and a game their rival opened another way says nothing about you.
 */
export function scoutGameCoverage(games, oppColor, myLookups, { speedFilter = "all" } = {}) {
  let reached = 0;
  let answered = 0;
  if (!myLookups?.length) return { reached, answered };
  for (const { ucis } of analyzedGames(games, oppColor, { speedFilter })) {
    let met = false, missed = false;
    for (let ply = oppColor === "white" ? 0 : 1; ply + 1 < PREPARED_PLIES && ply < (ucis?.length || 0) && !missed; ply += 2) {
      if (!preparedMoves(myLookups, fenAfterLine(ucis.slice(0, ply)))) continue;
      met = true;
      missed = !preparedMoves(myLookups, fenAfterLine(ucis.slice(0, ply + 1)))?.length;
    }
    if (met) reached += 1;
    if (met && !missed) answered += 1;
  }
  return { reached, answered };
}

export function buildScoutSectionReport(
  scoutModule,
  { games, profile, username },
  oppColor,
  myLookups,
  {
    speedFilter = "all",
    enginePatterns = null,
    explorerReads = null,
    engineAgg = null,
    engineScan = null,
    personalizedPlan = null,
    planState = "idle",
    trie: prebuiltTrie = null,
  },
) {
  // The streaming view keeps a persistent per-colour trie (inserted once per game) and
  // passes it in so we don't rebuild it from every game on each batch — the O(N²) that
  // made Scout heavy mid-stream. Fall back to a one-shot build when none is supplied.
  const trie = prebuiltTrie || scoutModule.buildOpeningTrie(games, oppColor, { speedFilter, maxPlies: Infinity });
  if (!trie.gameCount) return { html: "", sectionData: null };

  const stats = memoScoutStats(games, { color: oppColor, speedFilter });
  const colorWdl = opponentColorStats(games, oppColor, { speedFilter });
  // Speed-filtered WDL/score must match the filtered trie. When the filter is
  // "all", an explicit profile.colorStats override is kept (tests + header).
  const profileBaseline = profile.colorStats?.[oppColor]?.scorePct;
  const baseline =
    speedFilter !== "all"
      ? colorWdl.scorePct
      : (profileBaseline ?? (trie.count ? Math.round((trie.score / trie.count) * 100) : colorWdl.scorePct));

  const lines = scoutModule.topLines(trie);
  function gradeTarget(line) {
    let best = null;
    for (const { rep, lookup } of myLookups) {
      const g = scoutModule.gradeLines(lookup, [line])[0];
      if (!best || g.covered > best.covered) {
        const gap = lineGap(lookup, lineUcisToWrite(line), oppColor === "white" ? "black" : "white");
        best = { ...g, repId: rep.id, repName: rep.name, gap };
      }
    }
    return best || { ...line, covered: 0, prepared: false, repId: null, repName: null };
  }
  let graded = lines.map(gradeTarget);

  const { branches: openingLines } = memoRankedOpeningBranches(
    scoutModule, games,
    oppColor,
    { speedFilter, trie, baselineScorePct: baseline, limit: SCOUT_BRANCH_HARD_CEILING },
  );
  let weaknessTargets = (planState === "ready" || personalizedPlan?.lines?.length) && personalizedPlan?.lines?.length
    ? personalizedPlan.lines.map(gradeTarget)
    : [];
  if (enginePatterns instanceof Map) {
    weaknessTargets = mergeEngineIntoTargets(weaknessTargets, enginePatterns);
    graded = mergeEngineIntoTargets(graded, enginePatterns);
  }

  const refutations = buildRefutations({
    weaknessTargets,
    color: oppColor,
    speedFilter,
    baselineScorePct: baseline,
    explorerReads,
    mastersByFen: explorerReads?.mastersByFen,
    engineAgg,
    engineScan,
  });

  const lookups = myLookups.map(({ lookup }) => ({ lookup }));
  for (const target of weaknessTargets) {
    target.lastSeen = lineLastSeen(games, target.ucis, { color: oppColor, speedFilter });
    const pm = target.personalModel;
    if (pm?.reachUcis && trie.gameCount) {
      const reached = lineLastSeen(games, pm.reachUcis, { color: oppColor, speedFilter }).games;
      pm.reachPct = (reached / trie.gameCount) * 100;
    }
  }
  const prepTargets = attachPrepReplies(weaknessTargets, {
    lookups,
    refutations,
    oppColor,
  }).map(gradeTarget);

  const intelSummary = renderScoutIntelSummary(stats, { explorerReads });
  const intelCharts = renderScoutIntelChartsStrip(stats, { engineAgg });

  const sectionData = {
    // The total the section itself states, so the colour tab can quote the same
    // number instead of the raw per-colour total.
    gameCount: trie.gameCount,
    // The section's own W/D/L, so anything quoting a colour (share text) reads the
    // same set as the header instead of the all-speed profile stats.
    colorWdl,
    // Lines they have played, ranked: the plan reads them to tell played lines from novelties.
    openingLines,
    gradedLines: graded,
    weaknessTargets: prepTargets,
    prepTargets,
    trie,
    oppColor,
    baselineScorePct: baseline,
    enginePatterns,
    stats,
    explorerReads,
    engineAgg,
    refutations,
  };

  const coverage = scoutGameCoverage(games, oppColor, myLookups, { speedFilter });
  const covPct = coverage.reached ? Math.round((coverage.answered / coverage.reached) * 100) : 0;
  // Under three games that reach your repertoire there is nothing to claim.
  const showCoverage = !myLookups.length || coverage.reached >= GAME_PLAN_MIN_GAMES;
  const coverageLabel = myLookups.length ? `${covPct}% prepped` : "No repertoire";
  // Nothing to add when the plan has no rows: the button would open an empty prep.
  const prepareAll = prepTargets.some((line) => !line.prepared)
    ? html`<button type="button" class="btn tool scout-prepare-all" data-color="${oppColor}">${toolFace("branch", "Add all gaps")}</button>`
    : "";

  const distMoves = scoutDisplayDistribution(trie, scoutModule.moveDistribution);

  const prepRows = prepTargets.map((t, i) => scoutLineRowHtml(t, i, oppColor));
  // With Black the distribution is White's (your) first moves, not theirs.
  // When one first move dominates (>= 85%), drill one ply deeper so the bar
  // shows a real, player-specific breakdown (e.g. 1. e4 → c5 / c6 / e5 / e6).
  let barMoves = distMoves;
  let barLabel = "First moves";
  let barPrefixUci = null;
  let barPrefixLabel = "";
  if (distMoves.length && (distMoves[0].share || 0) >= 0.85 && trie?.children?.size) {
    const dom = distMoves[0];
    let childNode = null;
    for (const [key, node] of trie.children) {
      if (key.startsWith(`${dom.uci}|`)) {
        childNode = node;
        break;
      }
    }
    const subMoves = childNode ? scoutDisplayDistribution(childNode, scoutModule.moveDistribution, { limit: 6 }) : [];
    if (subMoves.length >= 2) {
      barMoves = subMoves;
      barLabel = `After 1. ${dom.san} (${Math.round(dom.share * 100)}%)`;
      barPrefixUci = dom.uci;
      barPrefixLabel = `1. ${dom.san}`;
    }
  }
  const firstMovesHtml = barMoves.length
    ? renderOpeningBarHtml(barMoves, { label: barLabel, baseline, prefixUci: barPrefixUci, prefixLabel: barPrefixLabel })
    : "";
  const metricsHtml = scoutMetricsStripHtml(games, oppColor, speedFilter, { trie, moveDistribution: scoutModule.moveDistribution, distMoves });
  const planBody = scoutPlanBodyHtml(planState, prepRows);
  const prepPanel = html`<div class="scout-game-plan plan">
          ${firstMovesHtml}
          ${planBody}
        </div>`;

  const heading = oppColor === "white" ? "With White" : "With Black";
  const markup = html`
    <div class="scout-section" id="scout-section-${oppColor}" data-scout-color="${oppColor}" data-board-side="${oppColor === "white" ? "black" : "white"}">
      <h3 class="visually-hidden">${heading} · <span class="scout-games-count">${countOf(trie.gameCount, "game")}</span></h3>
      <section class="color-sec card">
        <div class="scout-section-head cs-head">
          <b class="scout-section-score">${baseline}<small>%</small></b>
          ${scoutWdlBar(colorWdl.w, colorWdl.d, colorWdl.l)}
          ${metricsHtml}
          <span class="spacer"></span>
          <div class="scout-coverage-bar-row cov"${showCoverage ? "" : " hidden"}${myLookups.length ? html` title="You have an answer in ${coverage.answered} of the ${coverage.reached} games that reach your repertoire"` : ""}>
            ${myLookups.length ? html`<div class="scout-coverage-bar hbar">
              <div class="scout-coverage-fill ${scoutCoverageTone(coverage.answered, coverage.reached)}" style="width:${covPct}%"></div>
            </div>` : ""}
            <span class="scout-coverage-label">${coverageLabel}</span>
          </div>
          ${prepareAll}
        </div>
        ${prepPanel}
      </section>
      <details class="scout-more-stats"><summary>More stats</summary><div class="scout-intel scout-intel-summary-only intel">${intelSummary}</div>${intelCharts}</details>
    </div>
  `;
  return { html: markup, sectionData };
}

// The plan has one shape from start to end: eight rows. Placeholders hold the space while it
// is built. A browser that cannot run the opponent model says so; a run that broke is retried.
export function scoutPlanBodyHtml(planState, prepRows) {
  const listHead = html`<div class="col-head scout-lines-head" aria-hidden="true"><span>Line</span><span>Seen</span><span>Chance</span><span>Eval</span><span></span></div>`;
  if (planState === "unavailable") {
    return html`<div class="scout-plan-blocked" role="status">The game plan needs Chrome or Edge</div>`;
  }
  if (planState === "failed") {
    return html`<div class="scout-plan-blocked" role="alert">The game plan didn’t load<button type="button" class="btn" data-plan-retry>Try again</button></div>`;
  }
  if (planState === "ready") {
    return prepRows.length
      ? html`${listHead}<div class="scout-lines scout-ranked-list lines" role="list" data-ui>${prepRows}</div>`
      : html`<div class="muted hint">Too few games for a plan</div>`;
  }
  const placeholders = Array.from({ length: PLAN_ROWS }, () => html`<div class="scout-line line-row scout-plan-placeholder" aria-hidden="true"><span class="scout-plan-bar"></span></div>`);
  return html`${listHead}<div class="scout-lines lines scout-plan-pending" aria-busy="true">${placeholders}</div>`;
}

export function mergeEnginePatternsIntoSections(sections, engineByColor, { speedFilter = "all" } = {}) {
  for (const color of ["white", "black"]) {
    const section = sections[color];
    const scan = engineByColor?.[color];
    const patterns = engineScanPatterns(scan);
    if (!section || !patterns) continue;
    if (scan?.speedFilter && scan.speedFilter !== speedFilter) continue;
    section.enginePatterns = patterns;
    section.weaknessTargets = mergeEngineIntoTargets(section.weaknessTargets, patterns);
    section.gradedLines = mergeEngineIntoTargets(section.gradedLines, patterns);
  }
}

export function buildScoutShareText({ username, profile, sections, activeSpeed }) {
  const analyzed = Object.values(sections || {}).reduce((n, s) => n + (s?.gameCount || 0), 0);
  const lines = [`# Scout: ${username}`, "", `${countOf(analyzed, "game")} · filter: ${activeSpeed}`, ""];
  for (const color of ["white", "black"]) {
    const section = sections[color];
    if (!section) continue;
    const heading = color === "white" ? "With White" : "With Black";
    const stats = section.colorWdl;
    lines.push(`## ${heading}`);
    if (stats) {
      lines.push(`Overall: ${stats.scorePct}% (W${stats.w}/D${stats.d}/L${stats.l}, n=${stats.games})`);
    }
    const prep = section.prepTargets || section.weaknessTargets;
    if (prep?.length) {
      lines.push("", "**Your game plan:**");
      for (const t of prep) {
        const their = scoutLineText(t.sans);
        const reply = t.suggestedReply?.uci ? ` → your move ${t.suggestedReply.uci}` : t.needsPrep ? " → no answer in your prep" : "";
        const pm = t.personalModel || {};
        let row = `- ${their}${reply}: your position ${formatYourEval(pm.endCp) || "?"}, ${reachLabel(pm)}${t.prepCategory === "novelty" ? " (novelty)" : t.prepCategory === "habit" ? " (their habit)" : ""}`;
        if (t.enginePattern) {
          row += `; often …${t.enginePattern.playedSan}`;
        }
        lines.push(row);
      }
    }
    lines.push("");
  }
  return lines.join("\n");
}

export function handleScoutProfileClick(event, { getState, onSpeedChange, callbacks }) {
  const practiceBtn = event.target.closest?.("#scout-practice-btn");
  if (practiceBtn) {
    callbacks?.practiceVsOpponent?.();
    return true;
  }
  const shareBtn = event.target.closest?.("#scout-share-btn");
  if (shareBtn) {
    callbacks?.copyScoutReport?.();
    return true;
  }
  const deepBtn = event.target.closest?.("#scout-deep-scan-btn");
  if (deepBtn) {
    callbacks?.runDeepScan?.();
    return true;
  }
  const chip = event.target.closest?.(".scout-speed-chip");
  if (!chip) return false;
  const state = getState();
  if (!state) return false;
  const speed = chip.dataset.speed;
  if (!speed || speed === state.activeSpeed) return false;
  state.activeSpeed = speed;
  onSpeedChange();
  return true;
}

function resolveRow(state, rowKind, color, idx) {
  const sectionData = state.sections[color];
  if (!sectionData) return null;
  if (rowKind === "weakness" || rowKind === "prep") {
    return sectionData.prepTargets?.[idx] || sectionData.weaknessTargets?.[idx] || null;
  }
  return sectionData.gradedLines?.[idx] || null;
}

export async function handleScoutResultsClick(event, ctx) {
  const { getState, callbacks } = ctx;
  const state = getState();
  if (!state) return;

  const prepAllBtn = event.target.closest?.(".scout-prepare-all");
  if (prepAllBtn) {
    const color = prepAllBtn.dataset.color;
    const sectionData = state.sections[color];
    if (sectionData) {
      const prefix = prepAllBtn.closest(".scout-section")?.querySelector(".sob-seg.is-active")?.dataset.firstFilter;
      const lines = (sectionData.prepTargets || sectionData.weaknessTargets || []).filter((line) =>
        !line.prepared && matchesOpening(scoutLineKey(line.ucis), prefix));
      if (lines.length) await callbacks.scoutPrepareAll(lines, color);
    }
    return;
  }

  const addPrepBtn = event.target.closest?.(".scout-action-add-prep");
  if (addPrepBtn) {
    const color = addPrepBtn.dataset.color;
    const rowKind = addPrepBtn.dataset.rowKind || "line";
    const idx = parseInt(addPrepBtn.dataset.rowIdx, 10);
    const line = resolveRow(state, rowKind, color, idx);
    if (line) await callbacks.scoutAddToPrep(line, color);
    return;
  }

  const analyzeBtn = event.target.closest?.(".scout-action-analyze");
  if (analyzeBtn) {
    const color = analyzeBtn.dataset.color;
    const rowKind = analyzeBtn.dataset.rowKind || "line";
    const idx = parseInt(analyzeBtn.dataset.rowIdx, 10);
    const line = resolveRow(state, rowKind, color, idx);
    if (line) callbacks.scoutAnalyzeLine(line, color, state.username);
    return;
  }

  const lineEl = event.target.closest?.(".scout-line");
  if (
    lineEl &&
    !event.target.closest?.(".scout-add-icon, .scout-action-add-prep, .scout-action-analyze")
  ) {
    const color = lineEl.dataset.color;
    const rowKind = lineEl.dataset.rowKind || "line";
    const idx = parseInt(lineEl.dataset.rowIdx, 10);
    if (!state.sections[color]) return;
    const line = resolveRow(state, rowKind, color, idx);
    if (!line) return;
    openScoutLine(lineEl, line, rowKind, { ...ctx, sideEl: ctx.getSideEl?.() || null });
    lineEl.dataset.userOpen = "1";
    ctx.callbacks.revealScoutDetail?.();
  }
}
