// The Analyze game report: how each side played, the moves the game turned on,
// how each phase went and where the opening left the player's preparation.
//
// Everything is derived on the client from the payload the run already saved
// (moves with their grades and best moves, the eval graph) and the PGN's own
// headers. Accuracy is the same Lichess win-chance model the coach grades single
// moves with (explain.js), aggregated by volatility and harmonic mean.
// buildGameReport is pure; the rendered report links its error chart to the board.
import { Chess } from "chess.js";
import { sanOf } from "../chess-local.js";
import { positionKey } from "../board/move-motion.js";
import { html } from "../html.js";
import { evaluationToWin } from "../explain.js";
import { averageAccuracy } from "./analyze-accuracy.js";
import { bindErrorChart, errorChartHtml } from "./analyze-error-chart.js";
import { gamePhase } from "../coach/material.js";
import { setPref } from "../core/prefs.js";
import { downloadState, formatMB, startDownload } from "../engine/engine-downloads.js";
import { setStatusError } from "../core/api.js";

const SIDES = ["white", "black"];
const START_FEN = new Chess().fen();

// The grades the report counts, in the order a player reads them. Book and
// forced moves count with the best ones: neither cost anything.
export const REPORT_GRADES = [
  { key: "brilliant", label: "Brilliant", members: ["brilliant"] },
  { key: "great", label: "Great", members: ["great"] },
  { key: "best", label: "Best", members: ["best", "book", "forced"] },
  { key: "good", label: "Good", members: ["excellent", "good"] },
  { key: "inaccuracy", label: "Inaccuracy", members: ["inaccuracy"] },
  { key: "mistake", label: "Mistake", members: ["mistake"] },
  { key: "blunder", label: "Blunder", members: ["blunder"] },
  { key: "missed", label: "Missed win", members: ["missed_win", "missed_tactic"] },
];
const GRADE_OF = Object.fromEntries(REPORT_GRADES.flatMap((g) => g.members.map((m) => [m, g.key])));
export const reportGradeOf = (classification) => GRADE_OF[String(classification || "").toLowerCase()] || null;
// The move list names a move by the grade the report counts it under.
export const reportGradeLabel = (classification) => REPORT_GRADES.find((g) => g.key === reportGradeOf(classification))?.label || "";
const ERRORS = new Set(["inaccuracy", "mistake", "blunder", "missed"]);

const PHASES = [
  { key: "opening", label: "Opening" },
  { key: "middlegame", label: "Middlegame" },
  { key: "endgame", label: "Endgame" },
];

// The evaluation of a point in the graph is White's, so the mover's is its
// complement when Black played. Missing engine scores stay unknown.
function whiteWin(point) {
  if (!point || (point.score_cp == null && point.mate_in == null)) return null;
  return evaluationToWin({ cp: point.score_cp, mate: point.mate_in });
}

function sideOfMove(move, ply) {
  if (move?.side === "black" || move?.side === "white") return move.side;
  return ply % 2 ? "white" : "black";
}

// "3.Bb5" / "2…Nc6", respecting custom starting positions.
function moveRef(move, ply) {
  const side = sideOfMove(move, ply);
  const number = move?.move_number ?? Math.ceil(ply / 2);
  return `${number}${side === "black" ? "…" : "."}${move?.san || ""}`;
}

// "+1.3" / "−0.4" / "#3" / "1-0": a graph point as players read it (White's view).
export function formatEval(point) {
  if (!point) return "0.0";
  if (point.mate_in != null && point.mate_in !== 0) return point.mate_in > 0 ? `#${point.mate_in}` : `#-${Math.abs(point.mate_in)}`;
  const cp = point.score_cp ?? point.bounded_score_cp ?? 0;
  if (Math.abs(cp) >= 10000) return cp > 0 ? "1-0" : "0-1";
  const pawns = cp / 100;
  return `${pawns > 0 ? "+" : pawns < 0 ? "−" : ""}${Math.abs(pawns).toFixed(1)}`;
}

// One row per graded ply: who moved, the win chance before and after (mover's
// point of view), what the move cost and the points either side of it.
function plies(evalGraph, moves = [], positionEvals = {}) {
  const points = (evalGraph || [])
    .filter((point) => point && Number(point.ply) >= 1)
    .sort((a, b) => Number(a.ply) - Number(b.ply));
  if (!points.length) return [];
  const pointsByPly = new Map(points.map((point) => [Number(point.ply), point]));
  const movesByPly = new Map((moves || []).map((move) => [Number(move.ply), move]));
  return points.map((point) => {
    const ply = Number(point.ply);
    const move = movesByPly.get(ply);
    const side = sideOfMove(move, ply);
    const initial = move?.fen_before === START_FEN ? { score_cp: 0 } : null;
    const prev = positionEvals[move?.fen_before] || pointsByPly.get(ply - 1) || initial;
    const flip = (w) => (w == null ? null : side === "black" ? 100 - w : w);
    const winBefore = flip(whiteWin(prev));
    const winAfter = flip(whiteWin(point));
    return { san: move?.san || point.san, ply, move, side, prev, point, winBefore, winAfter, loss: winBefore == null || winAfter == null ? null : Math.max(0, winBefore - winAfter), whiteBefore: whiteWin(prev), whiteAfter: whiteWin(point) };
  });
}

// A percentage per side, or null when the run graded too few plies for an
// average to mean anything (a typed PGN has no evals at all).
export function sideAccuracy(evalGraph, moves = [], positionEvals = {}) {
  const rows = plies(evalGraph, moves, positionEvals);
  if (rows.length < 2) return null;
  const { white, black } = accuracyOf(rows);
  return white == null || black == null ? null : { white, black };
}

const accuracyOf = (rows) => averageAccuracy(rows.map((r) => ({ ...r, winAfter: r.whiteAfter, winBefore: r.whiteBefore }))) || {};

// The grades a review lists, and the move that left the player's preparation.
const REVIEW_GRADES = new Set(["brilliant", "great", "mistake", "blunder", "missed"]);

/**
 * The moves a review lists, in game order: every brilliant, great, mistake and
 * blunder, and the move that left preparation (the user's or the opponent's).
 * Each carries its eval before and after, the win chance it cost (mistakes and
 * blunders), the better move the run found, and `by` ("you" | "opponent", or null
 * when the user's side is unknown). The report's list and the review bar both
 * read this one function, so they name the same moves.
 */
export function reviewMoments(moves = [], evalGraph = [], reps = [], selfSide = null, positionEvals = {}) {
  const byPly = new Map(plies(evalGraph, moves, positionEvals).map((row) => [row.ply, row]));
  const departure = prepDeparture(moves, reps, selfSide);
  return moves
    .filter((move) => REVIEW_GRADES.has(reportGradeOf(move.classification)) || Number(move.ply) === departure?.ply)
    .map((move) => {
      const ply = Number(move.ply);
      const row = byPly.get(ply);
      const grade = reportGradeOf(move.classification);
      const marked = REVIEW_GRADES.has(grade) ? grade : null;
      const rawBest = move.best_move_uci || positionEvals?.[move.fen_before]?.best_move_uci || positionEvals?.[move.fen_before]?.pv?.[0] || null;
      const bestUci = rawBest && rawBest !== move.uci ? rawBest : null;
      const bestSan = bestUci ? sanOf(move.fen_before, bestUci) : null;
      return {
        ply,
        side: sideOfMove(move, ply),
        label: moveRef(move, ply),
        move,
        grade: marked,
        departure: ply === departure?.ply,
        by: ply === departure?.ply ? departure.by : null,
        prepared: ply === departure?.ply ? departure.prepared : false,
        preparedMoves: ply === departure?.ply ? departure.preparedMoves || [] : [],
        repName: ply === departure?.ply ? departure.repName : "",
        repId: ply === departure?.ply ? departure.repId || null : null,
        prescribedNodeId: ply === departure?.ply ? departure.prescribedNodeId || null : null,
        before: formatEval(row?.prev),
        after: formatEval(row?.point),
        loss: row && (grade === "mistake" || grade === "blunder" || grade === "missed") ? Math.round(row.loss) : null,
        best: bestSan ? { san: bestSan, uci: bestUci } : null,
      };
    });
}

// Grade counts per side.
export function gradeCounts(moves = []) {
  const counts = { white: {}, black: {} };
  for (const move of moves) {
    const grade = reportGradeOf(move.classification);
    if (!grade) continue;
    const side = sideOfMove(move, Number(move.ply));
    counts[side][grade] = (counts[side][grade] || 0) + 1;
  }
  return counts;
}

// The game split by phase (the coach's material rule, never going back: a game
// that reached the endgame stays there), with each side's accuracy in it.
export function phaseBreakdown(evalGraph, moves = [], positionEvals = {}) {
  const rows = plies(evalGraph, moves, positionEvals);
  if (!rows.length) return [];
  let at = 0;
  const byPhase = PHASES.map((p) => ({ ...p, rows: [] }));
  for (const row of rows) {
    const phase = row.move?.fen_before ? PHASES.findIndex((p) => p.key === gamePhase(row.move.fen_before)) : at;
    at = Math.max(at, phase);
    byPhase[at].rows.push(row);
  }
  return byPhase
    .filter((p) => p.rows.length)
    .map(({ key, label, rows: inPhase }) => ({
      key,
      label,
      from: inPhase[0].ply,
      to: inPhase[inPhase.length - 1].ply,
      moves: `${Math.ceil(inPhase[0].ply / 2)}–${Math.ceil(inPhase[inPhase.length - 1].ply / 2)}`,
      ...accuracyOf(inPhase),
      errors: Object.fromEntries(SIDES.map((side) => [side, inPhase.filter((r) => r.side === side && ERRORS.has(reportGradeOf(r.move?.classification))).length])),
    }));
}

// The opening's name and code, as the PGN records them.
export function openingFromHeaders(headers = {}) {
  const name = String(headers.Opening || "").trim();
  const eco = String(headers.ECO || "").trim();
  return [name, eco].filter(Boolean).join(" · ");
}

const known = (value) => (value && !/^[?*.\s]+$/.test(String(value)) ? String(value).trim() : "");

// The ply where the game left the player's own preparation, walked against the
// repertoire trees the Analyze coach already loads (analyze-book-state.js). The
// first mainline move no repertoire continues is the departure; a game still
// inside the book, or a player with no repertoire for that colour, reports
// nothing. A book that never enters the line is not a departure at move 1.
// With the user's side known, only that colour's repertoires are walked; `by`
// says whose move left the book, and is null when the side is unknown.
export function prepDeparture(moves = [], reps = [], selfSide = null) {
  const gameRoot = positionKey(moves[0]?.fen_before);
  const pool = (selfSide ? reps.filter((rep) => rep.color === selfSide) : reps)
    .filter((rep) => gameRoot && positionKey(rep.rootFen) === gameRoot);
  if (!moves.length || !pool.length) return null;
  let deepest = -1;
  let deepestWalks = [];
  for (const rep of pool) {
    let walk = rep.rootId;
    let matched = 0;
    for (const move of moves) {
      const child = rep.children.get(`${walk}|${move.uci}`);
      if (!child || child.is_enabled === false) break;
      walk = child.id;
      matched += 1;
    }
    if (matched > deepest) {
      deepest = matched;
      deepestWalks = [{ rep, walk }];
    } else if (matched === deepest) {
      deepestWalks.push({ rep, walk });
    }
  }
  if (deepest < 0 || deepest >= moves.length) return null;
  const move = moves[deepest];
  const ply = Number(move.ply) || deepest + 1;
  const side = sideOfMove(move, ply);
  // A first-move miss is meaningful only for a known player whose root really
  // is the game's root. With the side unknown, or when the opponent moves first
  // from it, depth zero still proves nothing about preparation.
  if (deepest === 0 && (!selfSide || side !== selfSide)) return null;
  const by = selfSide ? (side === selfSide ? "you" : "opponent") : null;
  const seen = new Set();
  const preparedMoves = [];
  const candidates = deepestWalks.flatMap(({ rep, walk }) => (rep.kids?.get(walk) || []).map((child) => ({ rep, child })));
  candidates.sort((a, b) => Number(b.child.is_mainline) - Number(a.child.is_mainline));
  for (const { rep, child } of candidates) {
    if (!child.uci || child.is_enabled === false || seen.has(child.uci)) continue;
    const san = sanOf(move.fen_before, child.uci);
    if (!san) continue;
    seen.add(child.uci);
    preparedMoves.push({ uci: child.uci, san, repName: rep.name || "", repId: rep.id || null, nodeId: child.id || null });
  }
  if (!deepest && !preparedMoves.length) return null;
  const repName = preparedMoves[0]?.repName || deepestWalks[0]?.rep.name || "";
  return {
    ply,
    label: moveRef(move, ply),
    move,
    repName,
    repId: preparedMoves[0]?.repId || deepestWalks[0]?.rep.id || null,
    prescribedNodeId: preparedMoves[0]?.nodeId || null,
    by,
    prepared: preparedMoves.length > 0,
    preparedMoves: by === "you" ? preparedMoves.map(({ uci, san }) => ({ uci, san })) : [],
  };
}

/**
 * Where a ply sits in the review: the moment on it (`current`), the ones either
 * side (`prev`, `next`), and the one the bar's label shows (`focus`: the current
 * moment, else the next, else the last one passed). `index` is focus's position
 * in the list, -1 when there is none.
 */
export function reviewState(moments = [], ply = 0) {
  const current = moments.find((m) => m.ply === ply) || null;
  const next = moments.find((m) => m.ply > ply) || null;
  const prev = [...moments].reverse().find((m) => m.ply < ply) || null;
  const focus = current ?? next ?? prev;
  return { index: focus ? moments.indexOf(focus) : -1, count: moments.length, current, focus, prev, next };
}

/**
 * The whole report as data: per side (name, accuracy, grade counts), key
 * moments, phases, the opening and the prep departure. Null when nothing was
 * analysed.
 */
export function buildGameReport({ moves = [], evalGraph = [], positionEvals = {}, headers = {}, reps = [], names = {}, selfSide = null } = {}) {
  if (!moves.length) return null;
  const accuracy = sideAccuracy(evalGraph, moves, positionEvals);
  const counts = gradeCounts(moves);
  return {
    from: Number(moves[0].ply),
    to: Number(moves.at(-1).ply),
    errors: plies(evalGraph, moves, positionEvals).filter((r) => ERRORS.has(reportGradeOf(r.move?.classification))).map((r) => ({ ply: r.ply, side: r.side, grade: reportGradeOf(r.move.classification), label: moveRef(r.move, r.ply), loss: r.loss })),
    sides: Object.fromEntries(
      SIDES.map((side) => [side, {
        name: known(side === "white" ? headers.White || names.white : headers.Black || names.black),
        accuracy: accuracy ? accuracy[side] : null,
        counts: counts[side],
      }]),
    ),
    moments: reviewMoments(moves, evalGraph, reps, selfSide, positionEvals),
    phases: phaseBreakdown(evalGraph, moves, positionEvals),
    opening: openingFromHeaders(headers),
    selfSide,
    graded: moves.some((m) => reportGradeOf(m.classification)),
  };
}

const SIDE_WORD = { white: "White", black: "Black" };

// Each grade's head in the counts table: the board badge's symbol on the
// grade's colour, so seven columns fit a phone without cutting the words
// ("Inacc…", "Brilli…"). Best and good share a badge on the board; here they
// are two columns, so best takes a star.
const GRADE_MARK = { brilliant: "!!", great: "!", best: "★", good: "✓", inaccuracy: "?!", mistake: "?", blunder: "??", missed: "×" }; // taste-skill-ignore: chess move annotation symbols, named in accessible column headers
const gradeBadge = (g) => html`<i class="rp-badge g-${g.key}" aria-hidden="true">${GRADE_MARK[g.key]}</i>`;

// Grade counts as a symmetrical 3-column table: White (left) | Grade (center) | Black (right).
// Every grade stays a row with accessible columnheader semantics and a Key legend.
function countsHtml(report, keyOpen = false) {
  const grades = REPORT_GRADES.filter((g) => g.key !== "missed" || SIDES.some((s) => report.sides[s].counts.missed));
  const cell = (side, g) => {
    const n = report.sides[side].counts[g.key] || 0;
    return n
      ? html`<button type="button" class="rp-n g-${g.key}" role="cell" data-side="${side}" data-grade="${g.key}" aria-label="${`${SIDE_WORD[side]} ${g.label}: ${n}, go to the next one`}">${n}</button>`
      : html`<span class="rp-n is-zero" role="cell">0</span>`;
  };
  return html`<section class="rp-sec rp-grades"><div class="rp-sec-head"><h3 class="rp-h">Move grades</h3><button type="button" class="rp-key-btn" data-toggle-key aria-expanded="${keyOpen ? "true" : "false"}" aria-controls="rp-key">Key</button></div><div class="rp-counts rp-grid rp-sym" role="table" aria-label="Move grades">${grades.map(
    (g) => {
      const emptyTier = (g.key === "brilliant" || g.key === "great") && !(report.sides.white.counts[g.key] || report.sides.black.counts[g.key]);
      return html`<span role="row" class="rp-tr rp-sym-row${emptyTier ? " is-empty-tier" : ""}">${cell("white", g)}<span class="rp-col g-${g.key}" role="columnheader" aria-label="${g.label}" title="${g.label}">${gradeBadge(g)}<span class="rp-grade-name" aria-hidden="true">${g.label}</span></span>${cell("black", g)}</span>`;
    },
  )}</div><ul class="rp-key" id="rp-key"${keyOpen ? "" : " hidden"}>${grades.map((g) => html`<li>${gradeBadge(g)}<span>${g.label}</span></li>`)}</ul></section>`;
}

const LEFT_PREP = { you: "You left prep", opponent: "Opponent left prep" };

function prepHtml(report) {
  const departure = report.moments.find((m) => m.departure);
  return departure ? html`<p class="rp-sec rp-prep"><span>${LEFT_PREP[departure.by] || "Left prep"}</span><button type="button" class="rp-prep-jump" data-ply="${departure.ply}">${departure.label}</button><span class="rp-rep">${departure.repName}</span><button type="button" class="rp-prep-save" data-save-prep-ply="${departure.ply}" data-save-prep-rep="${departure.repId || ""}" title="Add this line to a repertoire">+ Repertoire</button></p>` : "";
}

// Each side's accuracy by phase as a symmetrical Left (White) | Center (Phase) | Right (Black) table.
function phasesHtml(report) {
  if (!report.phases.length || report.sides.white.accuracy == null) return "";
  const acc = (v) => (v == null ? "–" : `${v}%`);
  return html`<section class="rp-sec rp-phases"><h3 class="rp-h">Accuracy by phase</h3><div class="rp-ph rp-grid rp-sym" role="table" aria-label="Accuracy by phase">${report.phases.map(
    (p) => html`<span role="row" class="rp-tr rp-sym-row"><span class="rp-n rp-n-white" role="cell">${acc(p.white)}</span><button type="button" class="rp-phase rp-col" role="rowheader" data-ply="${p.from}" title="${`Go to move ${p.moves.split("–")[0]}`}">${p.label}<span class="rp-span">${p.moves}</span></button><span class="rp-n rp-n-black" role="cell">${acc(p.black)}</span></span>`,
  )}</div></section>`;
}

function openingHtml(report) {
  return report.opening ? html`<p class="rp-sec rp-opening"><span class="rp-h">Opening</span> <span class="rp-opening-name">${report.opening}</span></p>` : "";
}

export function compactErrors(counts) {
  const errors = REPORT_GRADES.filter((g) => ERRORS.has(g.key) && counts[g.key]);
  if (!errors.length) return html`<span class="rp-clean" title="No errors" aria-label="No errors"><span class="rp-error-total">0</span><span class="rp-error-word">No errors</span></span>`;
  const total = errors.reduce((sum, g) => sum + counts[g.key], 0);
  const worst = ["blunder", "mistake", "missed", "inaccuracy"].find((key) => counts[key]);
  const detail = errors.map((g) => `${counts[g.key]} ${g.label}`).join(", ");
  return html`<span class="rp-error-count g-${worst}" title="${detail}" aria-label="${`${total} errors: ${detail}`}"><i class="rp-glyph" aria-hidden="true">${GRADE_MARK[worst]}</i>${total}<span class="rp-error-word">${total === 1 ? "error" : "errors"}</span></span>`;
}

// The one line that says how each side played. Where the report heads the
// score sheet (the wide panel) it is the toggle that opens the rest, collapsed
// by default; where the report has a tab of its own the rest always shows.
function summaryHtml(report, open) {
  const side = (key) => {
    const s = report.sides[key];
    const name = s.name || (key === "white" ? "White" : "Black");
    return html`<span class="rp-side rp-${key}"><i class="rp-disc" aria-hidden="true"></i><span class="rp-name" title="${name}">${name}</span><b class="rp-acc" title="${`${SIDE_WORD[key]} accuracy`}">${s.accuracy == null ? "–" : `${s.accuracy}%`}</b><span class="rp-errs">${compactErrors(s.counts)}</span></span>`;
  };
  return html`<button type="button" class="rp-summary" data-toggle-summary aria-expanded="${open ? "true" : "false"}">${side("white")}<span class="rp-acc-label" aria-hidden="true">Accuracy</span>${side("black")}<i class="rp-chev" aria-hidden="true"></i></button>`;
}

/** The report as markup (no listeners). `open` marks the summary's toggle; the body is always written. */
export function reportHtml(report, open = true, keyOpen = false) {
  if (!report) return "";
  if (!report.graded) return html`${prepHtml(report)}${openingHtml(report)}`;
  return html`${summaryHtml(report, open)}<div class="rp-body">${phasesHtml(report)}${errorChartHtml(report)}${openingHtml(report)}${prepHtml(report)}<details class="rp-detail"><summary>Move grades</summary>${countsHtml(report, keyOpen)}</details></div>`;
}

// Write the report into `host`. `onJump(ply)` goes to a move of the game;
// `onGrade(side, grade)` to the next move of that side by that side. The
// summary toggles the full report where CSS folds it; the host's `data-open`
// keeps that state across re-renders, and the report starts collapsed.
// Returns the built report (null when nothing was analysed), so the caller can
// read the same moments the block lists.
export function renderReportBlock(host, { moves, evalGraph = [], positionEvals = {}, headers = {}, reps = [], names = {}, selfSide = null, onJump = () => {}, onGrade = () => {}, onPeek = () => {}, onSavePrepLine = null } = {}) {
  const report = buildGameReport({ moves: moves || [], evalGraph, positionEvals, headers, reps, names, selfSide });
  if (!host) return report;
  host.clearErrorPreview?.();
  host.innerHTML = reportHtml(report, host.dataset.open === "true", host.dataset.key === "true");
  const detail = host.querySelector?.(".rp-detail");
  if (detail) detail.open = true;
  host.clearErrorPreview = report?.graded ? bindErrorChart(host, report, onJump, (ply) => {
    const move = ply == null ? null : moves.find((m) => Number(m.ply) === ply);
    onPeek(move?.fen_after ? { fen: move.fen_after, lastMove: move.uci, classification: move.classification } : null);
  }) : null;
  host.onclick = (event) => {
    if (event.target.closest?.(".move-ref")) return;
    const toggle = event.target.closest?.("[data-toggle-summary]");
    if (toggle) {
      host.dataset.open = host.dataset.open === "true" ? "false" : "true";
      toggle.setAttribute("aria-expanded", host.dataset.open);
      return;
    }
    const key = event.target.closest?.("[data-toggle-key]");
    if (key) {
      host.dataset.key = host.dataset.key === "true" ? "false" : "true";
      key.setAttribute("aria-expanded", host.dataset.key);
      host.querySelector("#rp-key")?.toggleAttribute("hidden", host.dataset.key !== "true");
      return;
    }
    const savePrep = event.target.closest?.("[data-save-prep-ply]");
    if (savePrep) {
      onSavePrepLine?.(Number(savePrep.dataset.savePrepPly), savePrep.dataset.savePrepRep || null);
      return;
    }
    const grade = event.target.closest?.("[data-grade]");
    if (grade) {
      onGrade(grade.dataset.side, grade.dataset.grade);
      return;
    }
    const jump = event.target.closest?.("[data-ply]");
    if (jump) onJump(Number(jump.dataset.ply));
  };
  return report;
}

// A review that ran without Maia offers to run the game again with it. That
// runs the PGN box again, so it needs a game in the box.
let findGreatAnalysis = null;
export function paintFindGreat(analysis) {
  findGreatAnalysis = analysis;
  const btn = document.getElementById("analysis-find-great");
  if (!btn) return;
  btn.hidden = !(analysis?.quality?.maia?.available === false && document.getElementById("pgn-input")?.value.trim());
  // The download it starts is on the button, not only in its tooltip.
  const maia = downloadState("maia");
  btn.textContent = maia.phase === "ready" || !maia.bytes ? "Find great moves" : `Find great moves · ${formatMB(maia.bytes)}`;
  if (btn.dataset.bound) return;
  btn.dataset.bound = "1";
  // Maia loads before the game runs again: a model that cannot load would only
  // run the same review once more, grades blanked meanwhile, without Maia.
  btn.addEventListener("click", async () => {
    btn.disabled = true;
    btn.textContent = "Loading Maia…";
    const maia = await startDownload("maia");
    btn.disabled = false;
    if (maia.phase !== "ready") {
      paintFindGreat(findGreatAnalysis);
      setStatusError(maia.error || "Maia could not start. Retry.");
      return;
    }
    setPref("maiaAnalysis", true);
    const runBtn = document.getElementById("run-analysis");
    if (runBtn) {
      if (runBtn.dataset) runBtn.dataset.forceReview = "1";
      runBtn.click();
    }
  });
}
