import { html } from "../html.js";
import { bindDetailSheet, detailBarHtml, onPhone, openDetailSheet } from "../phone/detail-sheet.js";
// Replay tab rendering (lazy-loaded from app.js).

import { enterOnce, enterRows } from "../list-enter.js";
import { nounOf } from "../plural.js";
import { START_FEN, encodeLine, moveTokenHtml } from "../move-text.js";
import { aggregateReplayHotspots } from "../replay-hotspots.js";
import {
  bindFocusScrub,
  moveNumberLabel,
  plyMoveLabel,
  replayFocusBoardHtml,
  replayFocusPosition,
  replayTimelineHtml,
} from "./replay-board.js";
import "./replay.css";

export { moveNumberLabel, plyMoveLabel } from "./replay-board.js";

const MOVELINE_PHONE_MIN_PAIRS = 8;
const MOVELINE_PHONE_TAIL_PAIRS = 3;

// `label` reads after a count of games ("5 not covered"): a phrase, never pluralised.
const REPLAY_KINDS = {
  "in-prep": { badge: "Stayed in prep", label: "stayed in prep", tone: "good" },
  "user-error": { badge: "You left prep", label: "you left prep", tone: "bad" },
  // One bucket (filter, Add reply) for both a late novelty and an early
  // "different opening": the badge says what they share — the OPPONENT was the
  // one who stepped out. Who left, not which opening, is the useful signal.
  "left-prep": { badge: "Opponent left prep", label: "opponent left prep", tone: "warn" },
  "line-ended": { badge: "Line ended", label: "reached the end of prep", tone: "none" },
  "no-prep": { badge: "No repertoire", label: "not covered", tone: "none", departure: "–" },
};

// An external player's games are not the user's own: their misses read "Player".
function replayKindMeta(kind, own) {
  const meta = REPLAY_KINDS[kind];
  return kind === "user-error" && !own ? { ...meta, badge: "Player left prep", label: "player left prep" } : meta;
}

// One ledger, one header row: the loading rows and the result rows draw the
// same columns, so the page keeps its shape whether or not a Check has run.
const LEDGER_HEAD = html`<div class="lr head col-head" aria-hidden="true"><span>Preparation</span><span>Game</span><span>Result</span><span title="The move where the game left your repertoire">Left at</span></div>`;

// The ledger with nothing in it: the card and one message in it.
function replayEmptyLedger(body, { headHtml = "" } = {}) {
  return html`${headHtml}<div class="triage"><section class="ledger card" aria-label="Games to review"><header class="card-head"><h2>Games to review</h2></header><div class="ledger-table" data-ui><div class="ledger-empty empty-state big">${body}</div></div></section></div>`;
}

// An opponent who leaves the repertoire within the first couple of moves didn't play a
// "novelty" — they simply chose a different opening. Same bucket (filter, Add reply),
// but the detail copy says what actually happened.
const EARLY_DEPARTURE_PLY = 4;

export function isDifferentOpening(game) {
  const ply = Number(game && game.departure_ply) || 0;
  return (
    !!game &&
    game.departure_reason === "opponent_unprepared_branch" &&
    ply > 0 &&
    ply <= EARLY_DEPARTURE_PLY
  );
}

function replayGameKind(game) {
  if (game.in_repertoire && game.departure_reason === "game_stayed_in_preparation")
    return "in-prep";
  if (game.departure_reason === "user_left_preparation") return "user-error";
  if (game.departure_reason === "opponent_unprepared_branch") return "left-prep";
  if (game.departure_reason === "line_ended") return "line-ended";
  return "no-prep";
}

// Result colour is real: win/loss is resolved against the user's own colour.
function replayResultClass(game) {
  const result = String(game.result || "");
  if (result === "1-0") return game.user_color === "white" ? "r-win" : "r-loss";
  if (result === "0-1") return game.user_color === "black" ? "r-win" : "r-loss";
  return "r-draw";
}

// Display-only result text: "1/2-1/2" wraps onto two lines in the narrow
// Result column, the half glyph keeps a draw on one line.
export function displayReplayResult(result) {
  const text = String(result || "*");
  return text === "1/2-1/2" ? "½–½" : text;
}

// Half-move `ply` of the game as a move link (move-text.js): the game's own SAN
// history is the line, so nothing is replayed until someone looks at it.
function gamePlyHtml(game, ply, text) {
  const history = game.move_san_history || [];
  return Number(ply) >= 1 && Number(ply) <= history.length ? moveTokenHtml(START_FEN, history, Number(ply) - 1, text) : text;
}

// Short local date for a game's ISO finish time ("Sep 28"; the year only when
// it is not the current one). Empty when the payload has no usable date.
export function formatReplayDate(iso, now = new Date()) {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const options = { month: "short", day: "numeric" };
  if (date.getFullYear() !== now.getFullYear()) options.year = "numeric";
  return date.toLocaleDateString("en-US", options);
}

// Bring an element into view when less than half of it (or of the viewport,
// for tall elements) is on screen. Honours prefers-reduced-motion.
export function revealIfOffscreen(el, win = globalThis.window) {
  if (!el || typeof el.getBoundingClientRect !== "function" || typeof el.scrollIntoView !== "function") {
    return false;
  }
  const viewH = Number(win?.innerHeight) || 0;
  if (!viewH) return false;
  const rect = el.getBoundingClientRect();
  const visible = Math.min(rect.bottom, viewH) - Math.max(rect.top, 0);
  if (visible >= Math.min(rect.height, viewH) * 0.5) return false;
  const motionPref = win?.document?.documentElement?.dataset?.motion;
  const reduce = motionPref === "reduce" || (motionPref !== "normal" && Boolean(win?.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches));
  el.scrollIntoView({ block: "nearest", behavior: reduce ? "auto" : "smooth" });
  return true;
}

export function createReplayView({
  boardRenderers = null,
  getReplayFilter,
  getOpenGameIndex,
  onToggleFilter,
  onToggleGame,
  onTrainMiss,
  onBuildReply,
  onCreatePrep,
  onAnalyze,
  onRetry,
  isOwnAccount = () => false,
  onError = (error) => console.error(error),
}) {
  // The focus board renders through app.js's FEN/piece-SVG helpers so it keeps
  // the product's active piece style; without them the card falls back to
  // text-only detail (the pre-prototype rendering).
  const renderers = boardRenderers && boardRenderers.parseFenBoard && boardRenderers.pieceSvg ? boardRenderers : null;
  // Index of the row the user just clicked; the next render reveals its detail.
  let pendingRevealIndex = null;
  if (typeof document !== "undefined") bindDetailSheet(document.querySelector?.(".games-panel"), ".focus-pane");
  // The last payload painted. A row click re-renders the same payload, so the
  // entrance runs once per Check result and never on selection.
  let lastPayload = null;
  let hotspots = [];
  let lastFocusIndex = null;
  // Ledger mode ("games" | "hotspots") and the selected hotspot persist across
  // the re-renders a click causes; a fresh payload with no hotspots resets both.
  let mode = "games";
  let selectedHotspotKey = null;

  function renderReplaySummary(payload) {
    const el = document.getElementById("replay-summary");
    if (!el) return;
    const games = (payload && payload.games) || [];
    if (!games.length) {
      el.hidden = true;
      return;
    }
    const counts = Object.fromEntries(Object.keys(REPLAY_KINDS).map(kind => [kind, 0]));
    games.forEach((game) => {
      counts[replayGameKind(game)] += 1;
    });
    const activeFilter = getReplayFilter();
    const chips = Object.entries(REPLAY_KINDS)
      .filter(([kind]) => counts[kind] > 0)
      .map(
        ([kind, meta]) =>
          html`<button type="button" class="sum-chip t-${meta.tone}${activeFilter === kind ? " is-on" : ""}" data-filter="${kind}" aria-pressed="${activeFilter === kind}"><i class="sum-dot" aria-hidden="true"></i>${counts[kind]} ${bucketMeta(kind, games).label}</button>`
      );
    // The queued misses are said once, by the Check's notice and each game's detail.
    el.innerHTML = html`${chips}`;
    el.hidden = false;
    el.querySelectorAll("[data-filter]").forEach((btn) => {
      btn.addEventListener("click", () => onToggleFilter(btn.dataset.filter));
    });
  }

  function replayDepartureSan(game) {
    const history = game.move_san_history || [];
    const index = Number(game.departure_ply || 0) - 1;
    return index >= 0 && index < history.length ? history[index] : "";
  }

  function replayPlyClass(ply, game, tone) {
    const classes = [];
    if (ply <= (Number(game.matched_plies) || 0)) classes.push("inprep");
    // Departure tone mirrors its outcome (✗ left prep, ⚡ novelty).
    if (ply === Number(game.departure_ply)) classes.push("dep", `t-${tone}`);
    if (ply === game.reentry_ply) classes.push("inprep");
    return classes.join(" ");
  }

  function renderReplayMoveLine(game) {
    const history = game.move_san_history || [];
    if (!history.length) return html`<span class="muted">No moves recorded.</span>`;
    const departurePly = Number(game.departure_ply) || 0;
    const kind = gameMeta(game);
    const tone = kind.tone;
    const rows = [];
    const pairs = Math.ceil(history.length / 2);
    // A phone folds the game past a few moves after the decision; the rest is one tap away.
    const anchorPly = departurePly || Number(game.matched_plies) || 0;
    const keepPairs = Math.max(MOVELINE_PHONE_MIN_PAIRS, Math.ceil(anchorPly / 2) + MOVELINE_PHONE_TAIL_PAIRS);
    for (let index = 0; index < history.length; index += 2) {
      const whitePly = index + 1;
      const blackPly = index + 2;
      const moveNumber = Math.ceil(whitePly / 2);
      const isDeparture = departurePly === whitePly || departurePly === blackPly;
      const rowClass = ["move-pair"];
      if (isDeparture) rowClass.push("is-departure", `t-${tone}`);
      if (moveNumber > keepPairs) rowClass.push("is-far");
      const whiteClass = replayPlyClass(whitePly, game, tone);
      const blackSan = history[index + 1];
      rows.push(
        html`<div class="${rowClass.join(" ")}" data-move="${moveNumber}"><span class="move-no">${moveNumber}.</span><span class="ply ${whiteClass}" data-ply="${whitePly}" data-p="${whitePly - 1}">${history[index]}</span>${blackSan === undefined ? html`<span class="ply is-empty" aria-hidden="true"></span>` : html`<span class="ply ${replayPlyClass(blackPly, game, tone)}" data-ply="${blackPly}" data-p="${blackPly - 1}">${blackSan}</span>`}${isDeparture ? html`<span class="dep-note t-${tone}">${kind.badge}</span>` : ""}</div>`,
      );
    }
    const more = pairs > keepPairs
      ? html`<button type="button" class="btn ghost sm moveline-more" data-moveline-more>All ${pairs} moves</button>`
      : "";
    return html`${rows}${more}`;
  }

  function renderReplayDetail(game) {
    const lines = [];
    if (game.repertoire_name) {
      lines.push(
        // A game that left on its first move says where on the next line; a
        // "left prep on the first move" here only said it twice.
        html`Repertoire: <strong>${game.repertoire_name}</strong>${Number(game.matched_plies) > 0
            ? html` · in prep through ${gamePlyHtml(game, game.matched_plies, plyMoveLabel(game.matched_plies, game.move_san_history))}`
            : ""}`
      );
    } else {
      lines.push(html`Played as ${game.user_color}, but no active repertoire matched.`);
    }
    if (game.departure_reason === "user_left_preparation") {
      const dep = Number(game.departure_ply);
      const prefix = (game.move_san_history || []).slice(0, dep - 1);
      const expectedSan = game.expected_move_san;
      const expectedRef = expectedSan && game.expected_move_uci && dep >= 1
        ? moveTokenHtml(START_FEN, [...prefix, game.expected_move_uci], prefix.length, expectedSan)
        : expectedSan;
      const expected = expectedSan ? html` (expected <strong>${expectedRef}</strong>)` : "";
      const playedSan = replayDepartureSan(game);
      const played = playedSan ? html` <strong>${gamePlyHtml(game, dep, playedSan)}</strong>` : "";
      // An external player's miss is not the user's: no claim about their queue.
      const queued = !isOwnAccount(game.source_account)
        ? ""
        : game.reviewed_since
        ? " You have reviewed it since."
        : game.training_queued
        ? (game.training_recorded ? " Added to your training queue." : " Already in your training queue.")
        : "";
      lines.push(html`${subjectName(game)} diverged at ${moveNumberLabel(game.departure_ply)}${played}${expected}.${queued}`);
    } else if (game.departure_reason === "line_ended") {
      lines.push("End of the prepared line.");
    } else if (game.departure_reason === "opponent_unprepared_branch") {
      const playedSan = replayDepartureSan(game);
      const played = playedSan ? html` <strong>${gamePlyHtml(game, game.departure_ply, playedSan)}</strong>` : "";
      if (isDifferentOpening(game)) {
        lines.push(
          html`Opponent chose a different opening at ${moveNumberLabel(game.departure_ply)}${played}.`
        );
      } else {
        lines.push(html`Opponent left your prep at ${moveNumberLabel(game.departure_ply)}${played}.`);
      }
    } else if (game.departure_reason === "game_stayed_in_preparation") {
      lines.push("Stayed in your prep all game.");
    }
    // Another move order reached a prepared position: the game was in prep
    // from there, so this comes before whatever left it later.
    if (Number(game.reentry_ply) > 0) {
      lines.unshift(
        html`Transposed into your prep at ${gamePlyHtml(game, game.reentry_ply, plyMoveLabel(game.reentry_ply, game.move_san_history))}.`
      );
    }
    return html`${lines.map((line) => html`<li>${line}</li>`)}`;
  }

  // The score with Chess.com's archive mark before it: a square that says win,
  // loss or draw from the user's side, so "0-1" reads as a win when they had Black.
  function resultCellHtml(game) {
    const cls = replayResultClass(game);
    const word = { "r-win": "Won", "r-loss": "Lost", "r-draw": "Drawn" }[cls];
    return html`<span class="res ${cls}" title="${word}">${displayReplayResult(game.result)}</span>`;
  }

  // "You" only for games fetched from one of the user's own linked accounts;
  // an external player's games name that player.
  function subjectName(game) {
    return isOwnAccount(game.source_account) ? "You" : game[game.user_color] || "?";
  }

  function gameMeta(game) {
    return replayKindMeta(replayGameKind(game), isOwnAccount(game.source_account));
  }

  // A bucket says "you" only when every game in it came from the user's own accounts.
  function bucketMeta(kind, games) {
    return replayKindMeta(kind, games.filter((game) => replayGameKind(game) === kind).every((game) => isOwnAccount(game.source_account)));
  }

  function playerName(game, side) {
    return game.user_color === side ? subjectName(game) : game[side] || "?";
  }

  function accountTitle(account) {
    return isOwnAccount(account) ? "Fetched from this linked account" : "Fetched from this Lichess player";
  }

  function renderReplayRow(game, index, selectedIndex, { showAccount = true } = {}) {
    const meta = gameMeta(game);
    const open = index === selectedIndex;
    // Second line: the finish date, plus the source account only when the
    // list mixes several accounts (one account repeated on every row is noise;
    // the ledger header names it once instead).
    const date = formatReplayDate(game.finished_at);
    const subParts = [];
    if (date) subParts.push(html`<time class="lr-date" datetime="${game.finished_at}">${date}</time>`);
    if (showAccount && game.source_account) {
      subParts.push(html`<i class="acct" title="${accountTitle(game.source_account)}">${game.source_account}</i>`);
    }
    const source = subParts.length ? html`<small>${subParts.map((part, i) => html`${i ? " · " : ""}${part}`)}</small>` : "";
    const history = game.move_san_history || [];
    const departure = game.departure_ply
      ? html`<span data-p="${Number(game.departure_ply) - 1}">${plyMoveLabel(game.departure_ply, history)}</span>`
      : meta.departure || "–";
    const line = encodeLine(START_FEN, history);
    return (
      html`<button type="button" class="lr${open ? " is-open" : ""}" data-index="${index}" aria-pressed="${open}"><span><i class="kind-badge t-${meta.tone}">${meta.badge}</i></span><span class="players"><span class="pl"><b>${playerName(game, "white")}</b> vs <b>${playerName(game, "black")}</b></span>${source}</span>${resultCellHtml(game)}<span class="num" data-mt="${line}">${departure}</span></button>`
    );
  }

  // A hotspot row: the departure move and its prepared answer, the repertoire,
  // the count and score, and a compact win/draw/loss bar.
  function hotspotMoveLabel(hotspot) {
    if (hotspot.kind === "user-error" && hotspot.expected_move_san) {
      return `${moveNumberLabel(hotspot.departure_ply)} ${hotspot.expected_move_san}`;
    }
    return plyMoveLabel(hotspot.departure_ply, hotspot.sampleGame.move_san_history);
  }

  function renderHotspotRow(hotspot, selectedKey) {
    const tone = hotspot.kind === "user-error" ? "bad" : "warn";
    const open = hotspot.key === selectedKey;
    const move = hotspotMoveLabel(hotspot) || "–";
    const wdl = hotspot.count
      ? html`<span class="wdl" title="${hotspot.wins}W · ${hotspot.draws}D · ${hotspot.losses}L"><i class="wdl-w" style="width:${(hotspot.wins / hotspot.count) * 100}%"></i><i class="wdl-d" style="width:${(hotspot.draws / hotspot.count) * 100}%"></i><i class="wdl-l" style="width:${(hotspot.losses / hotspot.count) * 100}%"></i></span>`
      : "";
    return html`<button type="button" class="lr lr-hotspot${open ? " is-open" : ""}" data-hotspot-key="${hotspot.key}" aria-pressed="${open}"><span class="hs-move"><i class="hs-dot t-${tone}" aria-hidden="true"></i><span class="num">${move}</span></span><span class="hs-rep">${hotspot.source ? `${hotspot.source} · ` : ""}${hotspot.repertoire_name || "No repertoire"}</span><span class="hs-count num">×${hotspot.count} · ${hotspot.scorePct}%</span>${wdl}</button>`;
  }

  function focusActionsHtml(game, index) {
    const kind = replayGameKind(game);
    const actions = [];
    // Train drills the prepared move the user skipped. A game that left prep
    // where the repertoire has no move has nothing to drill, so the button
    // would only fail.
    if (kind === "user-error" && game.expected_node_id && game.repertoire_id) {
      // On an external player's game the drill is still the user's own prepared move.
      actions.push(isOwnAccount(game.source_account)
        ? html`<button class="btn primary" data-act="train" data-index="${index}">Train</button>`
        : html`<button class="btn primary" data-act="train" data-index="${index}" title="Drill your prepared move at this position">Drill my move</button>`);
    }
    if ((kind === "line-ended" || kind === "left-prep") && game.repertoire_id) {
      const label = game.shared ? "Open in Build" : kind === "line-ended" ? "Extend line" : "Add reply";
      actions.push(html`<button class="btn primary" data-act="build" data-index="${index}">${label}</button>`);
    }
    if (kind === "no-prep" && onCreatePrep && game.move_san_history?.length) {
      actions.push(html`<button class="btn primary" data-act="create-prep" data-index="${index}">Create repertoire</button>`);
    }
    if ((game.move_san_history || []).length) {
      actions.push(html`<button class="btn" data-act="analyze" data-index="${index}">Analyze</button>`);
    }
    return actions;
  }

  function lichessLinkHtml(game) {
    return game.lichess_id
      ? html`<a class="btn ghost" target="_blank" rel="noopener noreferrer" href="https://lichess.org/${game.lichess_id}" title="Open on Lichess">lichess ↗</a>`
      : "";
  }

  function renderReplayFocus(game, index) {
    const boardHtml = replayFocusBoardHtml(game, renderers);
    const timeline = renderers ? replayTimelineHtml(game, gameMeta(game).tone) : "";
    return (
      html`<section class="focus" aria-label="Preparation detail" data-tone="${gameMeta(game).tone}" data-board-side="${game.user_color === "black" ? "black" : "white"}"><div class="focus-top">${boardHtml}${timeline}<div class="focus-info"><ul class="reasons">${renderReplayDetail(game)}</ul><div class="actions">${focusActionsHtml(game, index)}${lichessLinkHtml(game)}</div></div></div><div class="moveline" data-ui data-mt="${encodeLine(START_FEN, game.move_san_history || [])}">${renderReplayMoveLine(game)}</div></section>`
    );
  }

  // The hotspot focus: the shared decision point on the board, the count and
  // score, the actions the latest game carries, and the games behind the count.
  function renderHotspotFocus(hotspot) {
    const game = hotspot.sampleGame;
    const boardHtml = replayFocusBoardHtml(game, renderers);
    const timeline = renderers ? replayTimelineHtml(game, hotspot.kind === "user-error" ? "bad" : "warn") : "";
    const move = hotspotMoveLabel(hotspot);
    const wdl = `${hotspot.wins}W · ${hotspot.draws}D · ${hotspot.losses}L`;
    const entries = hotspot.entries.map(({ game: entry, index }) => {
      const date = formatReplayDate(entry.finished_at);
      const played = plyMoveLabel(entry.departure_ply, entry.move_san_history);
      return html`<button type="button" class="hs-game" data-index="${index}"><span class="pl"><b>${playerName(entry, "white")}</b> vs <b>${playerName(entry, "black")}</b>${played ? html` · ${played}` : ""}</span><span class="res ${replayResultClass(entry)}">${displayReplayResult(entry.result)}</span>${date ? html`<time class="lr-date" datetime="${entry.finished_at}">${date}</time>` : ""}</button>`;
    });
    return html`<section class="focus" aria-label="Preparation detail" data-tone="${hotspot.kind === "user-error" ? "bad" : "warn"}" data-board-side="${hotspot.user_color}"><div class="focus-top">${boardHtml}${timeline}<div class="focus-info"><ul class="reasons">${hotspot.source ? html`<li>${hotspot.source}</li>` : ""}<li>Repertoire: <strong>${hotspot.repertoire_name || "No repertoire"}</strong></li><li><strong>${move}</strong> in ${hotspot.count} ${nounOf(hotspot.count, "game")} · ${wdl} (${hotspot.scorePct}%)</li></ul><div class="actions">${focusActionsHtml(game, hotspot.sampleIndex)}${lichessLinkHtml(game)}</div><div class="hs-games">${entries}</div></div></div><div class="moveline" data-ui data-mt="${encodeLine(START_FEN, game.move_san_history || [])}">${renderReplayMoveLine(game)}</div></section>`;
  }

  // Ledger loading rows: the `.lr` row's own grid with the unknown values as
  // bars, plus the skeleton focus pane — the same two-column split the loaded
  // results draw, so nothing jumps when they land. aria-hidden; the Check
  // button carries the busy state.
  function replayLedgerSkeleton() {
    const summary = document.getElementById("replay-summary");
    if (summary) {
      summary.innerHTML = html`${Object.values(REPLAY_KINDS).map((meta) => html`<span class="sum-chip skeleton-text" aria-hidden="true">0 ${meta.label}</span>`)}`;
      summary.hidden = false;
    }
    const rows = Array.from({ length: 4 }, () => html`
      <div class="lr is-skeleton" aria-hidden="true">
        <span><i class="kind-badge skeleton-text">You left prep</i></span>
        <span class="players"><span class="pl skeleton-text">You vs Opponent</span><small class="skeleton-text">Nov 2</small></span>
        <span class="res skeleton-text">1-0</span>
        <span class="num skeleton-text">4. d3</span>
      </div>`);
    const focus = html`<aside class="focus-pane card detail-pane" aria-hidden="true"><section class="focus is-skeleton"><div class="focus-top"><div class="focus-board"><div class="scout-miniboard skeleton-board"></div></div><div class="focus-info"><ul class="reasons"><li><span class="skeleton-text">Opening repertoire · in prep through this move</span></li><li><span class="skeleton-text">Your departure and the prepared reply</span></li></ul><div class="actions"><span class="btn skeleton-text">Analyze</span><span class="btn skeleton-text">Open game</span></div></div></div><div class="moveline">${[1, 2, 3, 4].map(() => html`<div class="move-pair"><span class="move-no skeleton-text">0.</span><span class="ply skeleton-text">Nf3</span><span class="ply skeleton-text">Nc6</span></div>`)}</div></section></aside>`;
    return html`<div class="triage has-focus"><section class="ledger card" aria-label="Games to review"><header class="card-head"><h2>Games to review</h2></header><div class="ledger-table" data-ui>${LEDGER_HEAD}${rows}</div></section>${focus}</div>`;
  }

  // The Check failed: the ledger could not be filled, so the page says what
  // failed and offers the same action again.
  function renderReplayError(message) {
    const container = document.getElementById("replay-results");
    if (!container) return;
    const summary = document.getElementById("replay-summary");
    if (summary) {
      summary.hidden = true;
      summary.innerHTML = "";
    }
    container.innerHTML = replayEmptyLedger(
      html`<div class="ledger-error" role="alert" data-testid="replay-error"><h3>Could not check your games</h3><p>${String(message || "Lichess did not respond.")}</p><div class="row"><button type="button" class="btn primary" data-retry-check>Try again</button></div></div>`
    );
    container.querySelector?.("[data-retry-check]")?.addEventListener?.("click", () => onRetry());
  }

  function renderReplayResults(payload) {
    const container = document.getElementById("replay-results");
    renderReplaySummary(payload);
    const sourceErrors = (payload?.source_errors || []).map((error) =>
      `${error.username}: ${error.message}`).join(" · ");
    const warning = sourceErrors ? html`<div class="empty-state" role="alert">${sourceErrors}</div>` : "";
    if (!payload || !payload.games || !payload.games.length) {
      container.innerHTML = replayEmptyLedger(
        html`<h3>No recent games found</h3><p>Nothing came back from the selected sources. Try a larger sample.</p>`,
        { headHtml: warning }
      );
      return;
    }
    const filter = getReplayFilter();
    const rows = payload.games
      .map((game, index) => ({ game, index }))
      .filter(({ game }) => !filter || replayGameKind(game) === filter);
    if (!rows.length) {
      // A filter with no games must not be a dead end: the chip that set it is
      // not drawn (its count is zero), so the card carries the way back.
      const showAll = filter
        ? html`<div class="row"><button type="button" class="btn" data-show-all>Show all</button></div>`
        : "";
      container.innerHTML = replayEmptyLedger(
        html`<h3>No games in this bucket</h3><p>Nothing in this sample ${filter ? bucketMeta(filter, payload.games).label : "matched"}.</p>${showAll}`,
        { headHtml: warning }
      );
      container.querySelector?.("[data-show-all]")?.addEventListener?.("click", () => onToggleFilter(filter));
      return;
    }
    const openIndex = getOpenGameIndex();
    const selectedIndex = openIndex === null ? null : rows.find(({ index }) => index === openIndex)?.index ?? rows[0].index;
    const accounts = new Set(payload.games.map((game) => game.source_account).filter(Boolean));
    // Several selected accounts whose games all came from one of them must not
    // read as if that account were the whole selection: name it on each row.
    const sourceCount = Number(payload.requested_sources) || accounts.size;
    const showAccount = accounts.size > 1 || sourceCount > 1;
    const singleAccount = !showAccount && accounts.size === 1 ? [...accounts][0] : "";
    // Hotspots aggregate the unfiltered sample: a filter narrows the games
    // list, never the leaks across it.
    const fresh = payload !== lastPayload;
    if (fresh) hotspots = aggregateReplayHotspots(payload.games);
    if (fresh && !hotspots.length) {
      mode = "games";
      selectedHotspotKey = null;
    }
    if (mode === "hotspots" && !hotspots.length) mode = "games";
    const hotspot = mode === "hotspots"
      ? hotspots.find((spot) => spot.key === selectedHotspotKey) || hotspots[0] || null
      : null;
    if (hotspot) selectedHotspotKey = hotspot.key;
    const selectedGame = selectedIndex !== null ? rows.find(({ index }) => index === selectedIndex)?.game || null : null;
    const focusHtml = mode === "hotspots"
      ? hotspot ? renderHotspotFocus(hotspot) : ""
      : selectedGame ? renderReplayFocus(selectedGame, selectedIndex) : "";
    const hasFocus = Boolean(focusHtml);
    // A row click re-renders the list: keep the ledger's scroll position and
    // the keyboard focus on the clicked row, then reveal the detail card.
    const revealIndex = pendingRevealIndex;
    pendingRevealIndex = null;
    const entered = fresh;
    lastPayload = payload;
    const ledgerScroll = revealIndex != null ? container.querySelector?.(".ledger-table")?.scrollTop || 0 : 0;
    const seg = hotspots.length
      ? html`<span class="seg replay-mode-seg" role="group" aria-label="Review mode"><button type="button" data-replay-mode="games" aria-pressed="${mode === "games"}">Games ${rows.length}</button><button type="button" data-replay-mode="hotspots" aria-pressed="${mode === "hotspots"}">Hotspots ${hotspots.length}</button></span>`
      : "";
    const checked = payload.checked_at ? new Date(payload.checked_at) : null;
    const countPrefix = html`<span class="ledger-count"${checked ? html` title="Checked ${checked.toLocaleString()}"` : ""}>${rows.length} ${nounOf(rows.length, "game")}${filter ? ` · ${bucketMeta(filter, payload.games).label}` : ""}${singleAccount ? " · " : ""}</span>`;
    const accountChip = singleAccount
      ? html`<i class="acct" title="${accountTitle(singleAccount)}">${singleAccount}</i>`
      : "";
    const head = html`<header class="card-head"><h2>Games to review</h2>${seg}<span class="faint">${countPrefix}${accountChip}</span></header>`;
    const rowsHtml = mode === "hotspots"
      ? hotspots.map((spot) => renderHotspotRow(spot, selectedHotspotKey))
      : html`${LEDGER_HEAD}${rows.map(({ game, index }) => renderReplayRow(game, index, selectedIndex, { showAccount }))}`;
    const pane = hasFocus ? html`<aside class="focus-pane card detail-pane" aria-label="Preparation detail">${detailBarHtml(mode === "hotspots" || !selectedGame ? "Hotspot" : `${playerName(selectedGame, "white")} vs ${playerName(selectedGame, "black")}`)}${focusHtml}</aside>` : "";
    container.innerHTML = html`${warning}<div class="triage${hasFocus ? " has-focus" : ""}"><section class="ledger card" aria-label="Games to review">${head}<div class="ledger-table${entered ? " list-enter" : ""}" data-ui>${rowsHtml}</div></section>${pane}</div>`;
    // A fresh Check enters row by row; a row click only swaps the detail card.
    if (entered) enterRows(container.querySelector?.(".ledger-table"));
    else if (selectedIndex !== null && selectedIndex !== lastFocusIndex) enterOnce(container.querySelector?.(".focus"));
    lastFocusIndex = selectedIndex;
    container.querySelectorAll("[data-replay-mode]").forEach((btn) => {
      btn.addEventListener("click", () => {
        mode = btn.dataset.replayMode;
        renderReplayResults(payload);
      });
    });
    container.querySelectorAll(".lr[data-index]").forEach((row) => {
      row.addEventListener("click", () => {
        const index = Number(row.dataset.index);
        // A phone tap opens the game in the sheet; it never clears the selection.
        const phone = onPhone();
        pendingRevealIndex = index;
        if (phone) openDetailSheet(container.closest?.(".games-panel"));
        onToggleGame(index, !phone && index === selectedIndex);
      });
    });
    container.querySelectorAll("[data-hotspot-key]").forEach((row) => {
      row.addEventListener("click", () => {
        openDetailSheet(container.closest?.(".games-panel"));
        selectedHotspotKey = row.dataset.hotspotKey;
        renderReplayResults(payload);
      });
    });
    container.querySelectorAll(".hs-game[data-index]").forEach((btn) => {
      btn.addEventListener("click", (event) => {
        event.stopPropagation();
        const index = Number(btn.dataset.index);
        mode = "games";
        pendingRevealIndex = index;
        onToggleGame(index, false);
      });
    });
    if (revealIndex != null) {
      const table = container.querySelector?.(".ledger-table");
      if (table && ledgerScroll) table.scrollTop = ledgerScroll;
      container.querySelector?.(`.lr[data-index="${revealIndex}"]`)?.focus?.({ preventScroll: true });
      if (revealIndex === selectedIndex) revealIfOffscreen(container.querySelector?.(".focus-pane"));
    }
    container.querySelectorAll("[data-moveline-more]").forEach((btn) => {
      btn.addEventListener("click", (event) => {
        event.stopPropagation();
        btn.remove();
      });
    });
    container.querySelectorAll("[data-act]").forEach((btn) => {
      btn.addEventListener("click", (event) => {
        event.stopPropagation();
        const game = payload.games[Number(btn.dataset.index)];
        if (!game) return;
        const act = btn.dataset.act;
        if (act === "create-prep") {
          const ply = Number(btn.closest(".focus")?.dataset.selectedPly);
          btn.disabled = true;
          void Promise.resolve().then(() => onCreatePrep(game, ply)).catch(onError)
            .finally(() => { btn.disabled = btn.closest(".focus")?.dataset.selectedPly === "0"; });
          return;
        }
        // Hand the destination the decision position too (F-06): the app-side
        // handoff stores it as the anchor FEN.
        const focus = replayFocusPosition(game);
        const action = act === "train" ? onTrainMiss : act === "build" ? onBuildReply : onAnalyze;
        void Promise.resolve().then(() => action(game, focus)).catch(onError);
      });
    });
    // Live board scrubbing: the timeline ticks and the moveline moves repaint
    // the focus board at the hovered ply, a click locks it, Reset returns to
    // the decision point.
    container.querySelectorAll(".focus").forEach((el) => {
      const game = mode === "hotspots" && hotspot ? hotspot.sampleGame : selectedGame;
      if (!game) return;
      bindFocusScrub(el, game, renderers, { note: gameMeta(game).badge });
    });
  }

  return {
    renderReplayResults,
    renderReplayError,
    renderLedgerSkeleton: replayLedgerSkeleton,
  };
}
