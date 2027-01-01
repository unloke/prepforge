// The Analyze game report (web-src/views/analyze-report.js): accuracy and grade
// counts per side, the key moments, the phases and the opening, all derived on
// the client from the payload the run already saved and the PGN's headers.
import { describe, expect, it } from "vitest";
import { Chess } from "chess.js";

import {
  buildGameReport,
  formatEval,
  gradeCounts,
  reviewMoments,
  openingFromHeaders,
  phaseBreakdown,
  prepDeparture,
  renderReportBlock,
  reportHtml,
  reviewState,
  sideAccuracy,
} from "./analyze-report.js";

// A game where Black throws the game away at move 2: the eval climbs from level
// to +2.40 for White, most of it on 2...Nc6. White plays the odd plies, Black the
// even ones.
const GRAPH = [
  { ply: 1, san: "e4", score_cp: 20, bounded_score_cp: 20 },
  { ply: 2, san: "e5", score_cp: 20, bounded_score_cp: 20 },
  { ply: 3, san: "Nf3", score_cp: 60, bounded_score_cp: 60 },
  { ply: 4, san: "Nc6", score_cp: 240, bounded_score_cp: 240 },
  { ply: 5, san: "Bb5", score_cp: 220, bounded_score_cp: 220 },
];

// The moves with their positions, as the saved payload carries them.
function movesOf(sans, grades = [], best = {}, initialFen) {
  const chess = new Chess(initialFen);
  return sans.map((san, i) => {
    const fenBefore = chess.fen();
    const mv = chess.move(san);
    return {
      ply: i + 1,
      move_number: Number(fenBefore.split(" ")[5]),
      side: mv.color === "b" ? "black" : "white",
      san: mv.san,
      uci: mv.lan,
      fen_before: fenBefore,
      fen_after: chess.fen(),
      classification: grades[i] ?? "best",
      best_move_uci: best[i + 1] || mv.lan,
    };
  });
}
const MOVES = movesOf(["e4", "e5", "Nf3", "Nc6", "Bb5"], ["best", "best", "excellent", "blunder", "good"], { 4: "d7d6" });
const FOUR = ["e2e4", "e7e5", "g1f3", "b8c6"];

describe("accuracy", () => {
  it("averages each side's win-chance fidelity, from its own side", () => {
    const accuracy = sideAccuracy(GRAPH, MOVES);
    expect(accuracy.white).toBeGreaterThanOrEqual(90);
    expect(accuracy.white).toBeGreaterThan(accuracy.black);
    expect(accuracy.black).toBeLessThan(80);
  });

  it("reports nothing for a game with no engine evals", () => {
    expect(sideAccuracy([], MOVES)).toBeNull();
    expect(sideAccuracy([{ ply: 1, san: "e4", score_cp: 20 }], MOVES)).toBeNull();
  });
});

describe("grade counts", () => {
  it("counts each side's grades, excellent with good and book with best", () => {
    const counts = gradeCounts([...MOVES, { ply: 6, side: "black", classification: "book" }, { ply: 7, side: "white", classification: "missed_win" }]);
    expect(counts.white).toEqual({ best: 1, good: 2, missed: 1 });
    expect(counts.black).toEqual({ best: 2, blunder: 1 });
  });
});

describe("key moments", () => {
  const SWINGS = movesOf(["e4", "e5", "Nf3", "Nc6", "Bb5"], ["brilliant", "best", "great", "blunder", "mistake"], { 4: "d7d6" });

  it.each([
    ["w", ["Nf3", "Nc6", "Bc4", "d6", "d3", "Nf6"], "9.Nf3"],
    ["b", ["Nc6", "Nf3", "d6", "Bc4", "Nf6"], "9…Nc6"],
  ])("uses FEN fullmove numbers for Coach moments from a %s-to-move Practice start", (side, sans, firstLabel) => {
    const fen = `rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR ${side} KQkq - 0 9`;
    const moves = movesOf(sans, sans.map(() => "great"), {}, fen);
    const moments = reviewMoments(moves, []);
    expect(moments[0].label).toBe(firstLabel);
    expect(moments.at(-1)).toMatchObject({ label: "11…Nf6", side: "black" });
  });

  it("can label a moment without saved move-number metadata", () => {
    expect(reviewMoments([{ ply: 4, side: "black", san: "Nc6", classification: "great" }], [])[0].label).toBe("2…Nc6");
  });

  it("lists the brilliant, great, mistake and blunder moves in game order, with the better move", () => {
    const moments = reviewMoments(SWINGS, GRAPH);
    expect(moments.map((m) => [m.ply, m.grade])).toEqual([[1, "brilliant"], [3, "great"], [4, "blunder"], [5, "mistake"]]);
    expect(moments[2]).toMatchObject({ label: "2…Nc6", side: "black", before: "+0.6", after: "+2.4", departure: false });
    expect(moments[2].loss).toBeGreaterThan(10);
    expect(moments[2].best).toEqual({ san: "d6", uci: "d7d6" });
    expect(moments[0].loss).toBeNull();
  });

  it("adds the move that left the player's own preparation", () => {
    const moments = reviewMoments(MOVES, GRAPH, [repertoire(FOUR)]);
    expect(moments.map((m) => [m.ply, m.grade, m.departure])).toEqual([[4, "blunder", false], [5, null, true]]);
  });

  it("lists nothing when no move carries a marked grade", () => {
    expect(reviewMoments(movesOf(["e4", "e5"], ["best", "good"]), GRAPH)).toEqual([]);
  });

  it("keeps brilliant and great moves on both sides, and drops inaccuracies", () => {
    const moves = movesOf(["e4", "e5", "Nf3", "Nc6", "Bb5", "a6"], ["great", "brilliant", "inaccuracy", "inaccuracy", "great", "mistake"]);
    expect(reviewMoments(moves, GRAPH).map((m) => [m.ply, m.side, m.grade])).toEqual([
      [1, "white", "great"], [2, "black", "brilliant"], [5, "white", "great"], [6, "black", "mistake"],
    ]);
  });

  it("makes a departure that is also a blunder one stop, labelled by who left the book", () => {
    const moves = movesOf(["e4", "e5", "Nf3", "Nc6", "Bb5"], ["best", "best", "best", "best", "blunder"]);
    const moments = reviewMoments(moves, GRAPH, [repertoire(FOUR)], "white");
    expect(moments).toHaveLength(1);
    expect(moments[0]).toMatchObject({ ply: 5, grade: "blunder", departure: true, by: "you", repName: "Italian" });
  });

  it("says whether the book had a move prepared at the departure", () => {
    expect(prepDeparture(MOVES, [repertoire(FOUR)], "white")).toMatchObject({ ply: 5, prepared: false });
    expect(prepDeparture(MOVES, [repertoire([...FOUR, "f1c4"])], "white")).toMatchObject({ ply: 5, prepared: true });
  });

  it("walks only the user's colour when the side is known, and gives the departure's side", () => {
    const white4 = repertoire(FOUR, "Italian", "white");
    const black4 = repertoire(FOUR, "Black book", "black");
    expect(prepDeparture(MOVES, [black4, white4], "white")).toMatchObject({ ply: 5, repName: "Italian", by: "you" });
    expect(prepDeparture(MOVES, [white4], "black")).toBeNull();
    expect(prepDeparture(MOVES, [white4], null)).toMatchObject({ ply: 5, by: null });
    expect(reviewMoments(MOVES, GRAPH, [black4], "white").map((m) => [m.ply, m.departure])).toEqual([[4, false]]);
  });

  it("reads a departure by the opponent as the opponent's move", () => {
    const moves = movesOf(["e4", "e5", "Bc4", "Nc6"]);
    const black = repertoire(["e2e4", "e7e5", "g1f3", "g8f6"], "Black book", "black");
    expect(prepDeparture(moves, [black], "black")).toMatchObject({ ply: 3, by: "opponent", repName: "Black book" });
  });

  it("states where a ply sits between and on the moments", () => {
    const list = reviewMoments(MOVES, GRAPH, [repertoire(["e2e4", "e7e5", "g1f3", "b8c6"])]);
    expect(reviewState(list, 0)).toMatchObject({ index: 0, count: 2, current: null, focus: list[0], prev: null, next: list[0] });
    expect(reviewState(list, 4)).toMatchObject({ index: 0, current: list[0], focus: list[0], prev: null, next: list[1] });
    expect(reviewState(list, 4).focus.ply).toBe(4);
    expect(reviewState(list, 7)).toMatchObject({ index: 1, current: null, focus: list[1], prev: list[1], next: null });
    expect(reviewState(list, 5).current).toBe(list[1]);
    expect(reviewState([], 3)).toEqual({ index: -1, count: 0, current: null, focus: null, prev: null, next: null });
  });

  it("reads a mate and a finished game as players do", () => {
    expect(formatEval({ mate_in: 3 })).toBe("#3");
    expect(formatEval({ mate_in: -2 })).toBe("#-2");
    expect(formatEval({ score_cp: 100000 })).toBe("1-0");
    expect(formatEval({ score_cp: -45 })).toBe("−0.5");
  });
});

describe("phases", () => {
  it("splits the game by phase, never going back, with each side's accuracy", () => {
    const phases = phaseBreakdown(GRAPH, MOVES);
    expect(phases.map((p) => p.key)).toEqual(["opening"]);
    expect(phases[0]).toMatchObject({ from: 1, to: 5, moves: "1–3" });
    expect(phases[0].white).toBeGreaterThan(phases[0].black);
    expect(phases[0].errors).toEqual({ white: 0, black: 1 });
  });

  it("counts from the game's own first move", () => {
    const later = MOVES.map((move) => ({ ...move, move_number: move.move_number + 40 }));
    expect(phaseBreakdown(GRAPH, later)[0].moves).toBe("41–43");
  });
});

// The shape analyze-book.js caches: one child per (parent node, uci).
const repertoire = (ucis, name = "Italian", color = "white") => {
  const children = new Map();
  const kids = new Map();
  let walk = "n0";
  ucis.forEach((uci, i) => {
    const node = { id: `n${i + 1}`, san: uci, uci };
    children.set(`${walk}|${uci}`, node);
    kids.set(walk, [node]);
    walk = `n${i + 1}`;
  });
  return { rootId: "n0", rootFen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1", children, kids, name, color };
};


// Branched production-shaped book fixture: enabled/disabled UCI records keyed
// exactly as bookRepFromTree prepares them, with the root position carried
// separately because UCIs alone do not identify a position.
function branchedRepertoire(lines, { name = "Book", color = "white", rootFen = new Chess().fen(), disabled = new Set() } = {}) {
  const children = new Map();
  const kids = new Map();
  const ids = new Map();
  const idAt = (path) => path.length ? `n:${path.join(",")}` : "root";
  for (const [lineIndex, line] of lines.entries()) {
    let parent = "root";
    const prefix = [];
    line.forEach((uci, index) => {
      const nodePath = [...prefix, uci];
      const id = idAt(nodePath);
      if (!ids.has(id)) {
        const node = { id, uci, is_enabled: !disabled.has(uci), is_mainline: lineIndex === 0 };
        ids.set(id, node);
        children.set(`${parent}|${uci}`, node);
        if (!kids.has(parent)) kids.set(parent, []);
        kids.get(parent).push(node);
      }
      parent = id;
      prefix.push(uci);
    });
  }
  return { rootId: "root", rootFen, children, kids, name, color };
}

describe("opening and prep", () => {
  it("joins the opening's name and code, and drops what the PGN lacks", () => {
    expect(openingFromHeaders({ Opening: "Ruy Lopez", ECO: "C60" })).toBe("Ruy Lopez · C60");
    expect(openingFromHeaders({ ECO: "C60" })).toBe("C60");
    expect(openingFromHeaders({})).toBe("");
  });

  it("names the first mainline move no repertoire continues, and the repertoire", () => {
    const departure = prepDeparture(MOVES, [repertoire(["e2e4", "e7e5", "g1f3", "b8c6"])]);
    expect(departure).toMatchObject({ label: "3.Bb5", ply: 5, repName: "Italian" });
  });

  it("says nothing while the game is still in the book, or with no book at all", () => {
    expect(prepDeparture(MOVES, [repertoire(MOVES.map((m) => m.uci))])).toBeNull();
    expect(prepDeparture(MOVES, [])).toBeNull();
    expect(prepDeparture(MOVES, [repertoire([])])).toBeNull();
  });

  it("takes a known player's other first move as another opening, not as a miss", () => {
    const d4 = branchedRepertoire([["d2d4"]]);
    expect(prepDeparture(MOVES, [d4], "white")).toBeNull();
    expect(prepDeparture(MOVES, [d4], null)).toBeNull();
    expect(prepDeparture(MOVES, [{ ...d4, color: "black" }], "black")).toMatchObject({ ply: 1, by: "opponent" });
    expect(prepDeparture(MOVES, [{ ...d4, rootFen: MOVES[0].fen_after }], "white")).toBeNull();
  });

  it("does not fabricate a first-move departure for an empty book", () => {
    expect(prepDeparture(MOVES, [branchedRepertoire([])], "white")).toBeNull();
  });

  it("keeps an exhausted book unprepared and does not report a game that stayed in it", () => {
    expect(prepDeparture(MOVES, [branchedRepertoire([FOUR])], "white")).toMatchObject({ ply: 5, prepared: false, preparedMoves: [] });
    expect(prepDeparture(MOVES, [branchedRepertoire([MOVES.map((m) => m.uci)])], "white")).toBeNull();
  });

  it("aggregates unique valid prepared answers across tied books, mainline first", () => {
    const first = branchedRepertoire([[...FOUR, "d2d3"], [...FOUR, "f1c4"]], { name: "Main" });
    const tied = branchedRepertoire([[...FOUR, "f1c4"]], { name: "Tied" });
    const exhausted = branchedRepertoire([FOUR], { name: "Exhausted" });
    const departure = prepDeparture(MOVES, [exhausted, tied, first], "white");
    expect(departure.prepared).toBe(true);
    expect(departure.repName).toBe("Tied");
    expect(departure.preparedMoves).toEqual([
      { uci: "f1c4", san: "Bc4" },
      { uci: "d2d3", san: "d3" },
    ]);
  });

  it("skips disabled and illegal prepared records", () => {
    const disabled = branchedRepertoire([[...FOUR, "f1c4"]], { disabled: new Set(["f1c4"]) });
    expect(prepDeparture(MOVES, [disabled], "white")).toMatchObject({ prepared: false, preparedMoves: [] });
    const illegal = branchedRepertoire([[...FOUR, "a1a2"]]);
    expect(prepDeparture(MOVES, [illegal], "white")).toMatchObject({ prepared: false, preparedMoves: [] });
  });
});

describe("the report", () => {
  it("names each side from the PGN, or from the saved review's names", () => {
    const fromPgn = buildGameReport({ moves: MOVES, evalGraph: GRAPH, headers: { White: "me_user", Black: "opp_one", Result: "1-0" } });
    expect(fromPgn.sides.white.name).toBe("me_user");
    const recalled = buildGameReport({ moves: MOVES, evalGraph: GRAPH, names: { white: "A", black: "B" } });
    expect(recalled.sides.black.name).toBe("B");
    expect(buildGameReport({ moves: [] })).toBeNull();
  });

  it("writes accuracy, counts, moments, phases and opening, every move a link", () => {
    const html = String(reportHtml(buildGameReport({
      moves: MOVES,
      evalGraph: GRAPH,
      headers: { White: "me_user", Black: "opp_one", Result: "0-1", Opening: "Ruy Lopez", ECO: "C60" },
    })));
    const order = ["rp-phases", "rp-errors", "rp-opening", "rp-counts"].map((c) => html.indexOf(c));
    expect(order.every((i) => i > -1)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(html).toMatch(/data-ply="4" data-km-ply="4" aria-label="Black 2…Nc6 · Blunder/);
    expect(html).not.toContain("km-best");
    expect(html).toContain('<details class="rp-detail"><summary>Move grades</summary>');
    // A count is a control only when there is something to go to.
    expect(html).toMatch(/<button type="button" class="rp-n g-blunder" role="cell" data-side="black" data-grade="blunder"/);
    expect(html).toMatch(/<span class="rp-n is-zero" role="cell">0<\/span>/);
    // Every grade is a column, zeros included.
    expect(html.match(/role="columnheader" aria-label="[^"]+" title=/g)).toHaveLength(7);
    expect(html).toContain("Ruy Lopez · C60");
    // No result row and no accuracy row: the summary and the board caption say those.
    expect(html).not.toContain("Result");
    expect(html).not.toContain("rp-acc-row");
    // No standing explanation in the report.
    expect(html).not.toMatch(/how|means|click|tap/i);
  });

  it("leaves positive move details to the coach and keeps the preparation departure as one jump", () => {
    const moves = movesOf(["e4", "e5", "Nf3", "Nc6", "Bb5"], ["great", "best", "best", "best", "best"]);
    const html = String(reportHtml(buildGameReport({ moves, evalGraph: GRAPH, reps: [repertoire(FOUR)], selfSide: "white" })));
    expect(html).not.toContain('data-km-ply="1"');
    expect(html).toMatch(/Line ended<\/span><button[^>]+data-ply="5">3.Bb5<\/button>/);
    expect(html).toContain("+ Repertoire");
    const strayed = String(reportHtml(buildGameReport({ moves, evalGraph: GRAPH, reps: [repertoire([...FOUR, "f1c4"])], selfSide: "white" })));
    expect(strayed).toContain('You left prep</span>');
    expect(strayed).toContain('<span class="rp-own">Yours: <b>Bc4</b></span>');
    expect(strayed).not.toContain("+ Repertoire");
    const opponent = String(reportHtml(buildGameReport({ moves, evalGraph: GRAPH, reps: [repertoire([...FOUR, "f1c4"], "Black", "black")], selfSide: "black" })));
    expect(opponent).toContain("Opponent left prep");
  });

  it("keeps a game whose only moment is the departure in the report", () => {
    const moves = movesOf(["e4", "e5", "Nf3", "Nc6", "Bb5"]);
    const html = String(reportHtml(buildGameReport({ moves, evalGraph: GRAPH, reps: [repertoire(FOUR)], selfSide: "white" })));
    expect(html).toContain("rp-prep-jump");
    expect(html).toContain("Line ended");
  });

  it("has no accuracy or counts for a typed PGN that was never graded", () => {
    const typed = MOVES.map((m) => ({ ...m, classification: null }));
    expect(String(reportHtml(buildGameReport({ moves: typed, evalGraph: [] })))).toBe("");
  });

  it("jumps to a moment's move and to the next move of a counted grade", () => {
    const calls = [];
    const host = { dataset: {}, set innerHTML(v) { this._html = String(v); }, get innerHTML() { return this._html; } };
    renderReportBlock(host, { moves: MOVES, evalGraph: GRAPH, onJump: (ply) => calls.push(["jump", ply]), onGrade: (side, grade) => calls.push(["grade", side, grade]) });
    const target = (attrs) => ({ closest: (sel) => {
      if (sel === ".move-ref" || sel === "[data-toggle-summary]" || sel === "[data-toggle-key]") return null;
      if (sel === "[data-save-prep-ply]") return attrs.savePrepPly ? { dataset: attrs } : null;
      if (sel === "[data-grade]") return attrs.grade ? { dataset: attrs } : null;
      return attrs.ply ? { dataset: attrs } : null;
    } });
    host.onclick({ target: target({ ply: "4" }) });
    host.onclick({ target: target({ side: "black", grade: "blunder" }) });
    expect(calls).toEqual([["jump", 4], ["grade", "black", "blunder"]]);
  });

  it("routes the prep row's save button to onSavePrepLine with ply and repertoire", () => {
    const calls = [];
    const host = { dataset: {}, set innerHTML(v) { this._html = String(v); }, get innerHTML() { return this._html; } };
    const reps = [repertoire(FOUR)];
    renderReportBlock(host, {
      moves: MOVES, evalGraph: GRAPH, reps, selfSide: "white",
      onSavePrepLine: (ply, repId) => calls.push([ply, repId]),
    });
    const html = String(reportHtml(buildGameReport({ moves: MOVES, evalGraph: GRAPH, reps, selfSide: "white" })));
    expect(html).toContain('class="rp-prep-save"');
    expect(html).toMatch(/data-save-prep-ply="\d+"/);
    host.onclick({ target: { closest: (sel) => (sel === "[data-save-prep-ply]" ? { dataset: { savePrepPly: "5", savePrepRep: "r1" } } : null) } });
    host.onclick({ target: { closest: (sel) => (sel === "[data-save-prep-ply]" ? { dataset: { savePrepPly: "5", savePrepRep: "" } } : null) } });
    expect(calls).toEqual([[5, "r1"], [5, null]]);
  });

  it("heads each grade column with its symbol, named, and opens the names as a key", () => {
    const html = String(reportHtml(buildGameReport({ moves: MOVES, evalGraph: GRAPH })));
    // No cut words in the heads: a badge with the grade's name for assistive tech.
    expect(html).not.toContain("rp-col-word");
    expect(html).toMatch(/role="columnheader" aria-label="Inaccuracy" title="Inaccuracy"><i class="rp-badge g-inaccuracy" aria-hidden="true">\?!<\/i>/);
    expect(html).toMatch(/role="columnheader" aria-label="Best"[^>]*><i class="rp-badge g-best" aria-hidden="true">★<\/i>/);
    expect(html).toMatch(/<ul class="rp-key" id="rp-key" hidden>[\s\S]*<span>Blunder<\/span>/);
    const key = { attrs: {}, setAttribute(k, v) { this.attrs[k] = v; } };
    const list = { hidden: true, toggleAttribute(_, on) { this.hidden = on; } };
    const host = { dataset: {}, querySelector: (sel) => (sel === "#rp-key" ? list : null), set innerHTML(v) { this._html = String(v); }, get innerHTML() { return this._html; } };
    renderReportBlock(host, { moves: MOVES, evalGraph: GRAPH });
    host.onclick({ target: { closest: (sel) => (sel === "[data-toggle-key]" ? key : null) } });
    expect(host.dataset.key).toBe("true");
    expect(key.attrs["aria-expanded"]).toBe("true");
    expect(list.hidden).toBe(false);
    // A re-render keeps the key open.
    renderReportBlock(host, { moves: MOVES, evalGraph: GRAPH });
    expect(host.innerHTML).toContain('<ul class="rp-key" id="rp-key">');
  });

  it("clears the block when there is nothing analysed", () => {
    const host = { dataset: {}, set innerHTML(v) { this._html = String(v); }, get innerHTML() { return this._html; } };
    renderReportBlock(host, { moves: [], evalGraph: [] });
    expect(host.innerHTML).toBe("");
  });
});

describe("the report's summary", () => {
  const headers = { White: "me_user", Black: "opp_one" };
  const fakeHost = () => ({ dataset: {}, set innerHTML(v) { this._html = String(v); }, get innerHTML() { return this._html; } });

  it("names both sides and their errors over the body, and toggles the fold the wide panel draws", () => {
    const report = buildGameReport({ moves: MOVES, evalGraph: GRAPH, headers });
    const closed = String(reportHtml(report, false));
    expect(closed).toMatch(/<button type="button" class="rp-summary" data-toggle-summary aria-expanded="false">/);
    expect(closed).toContain("me_user");
    expect(closed).toContain('aria-label="No errors"');
    // The body is always written; CSS folds it only where the report heads the sheet.
    expect(closed).toMatch(/rp-summary[\s\S]*<div class="rp-body">[\s\S]*rp-counts/);

    const host = fakeHost();
    renderReportBlock(host, { moves: MOVES, evalGraph: GRAPH, headers });
    const toggle = { attrs: {}, setAttribute(k, v) { this.attrs[k] = v; } };
    const click = () => host.onclick({ target: { closest: (sel) => (sel === "[data-toggle-summary]" ? toggle : null) } });
    click();
    expect(host.dataset.open).toBe("true");
    expect(toggle.attrs["aria-expanded"]).toBe("true");
    click();
    expect(host.dataset.open).toBe("false");
  });

  it("keeps the open state when the block is written again", () => {
    const host = fakeHost();
    host.dataset.open = "true";
    renderReportBlock(host, { moves: MOVES, evalGraph: GRAPH, headers });
    expect(host.innerHTML).toContain('aria-expanded="true"');
  });
});

it("resumes by position, accepts both books and keeps a stable default", () => {
  const a = ["Nf3", "Nf6", "d4", "d5"], b = ["d4", "d5", "Nf3", "Nf6"];
  const book = (id, sans) => ({ ...branchedRepertoire([movesOf(sans).map((m) => m.uci)]), id });
  const A = book("a", [...a, "c4"]), B = book("b", [...b, "g3"]);
  expect(prepDeparture(movesOf([...b, "c4"]), [A], "white")).toBeNull();
  for (const reps of [[A, B], [B, A]]) {
    expect(prepDeparture(movesOf([...a, "g3"]), reps, "white")).toBeNull();
    const miss = prepDeparture(movesOf([...a, "e3"]), reps, "white");
    expect(miss).toMatchObject({ ply: 5, repId: "a", preparedMoves: [{ san: "c4" }, { san: "g3" }] });
  }
});
