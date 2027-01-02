// The one Result card every Train mode ends on: at most four cells that fill
// their row, an optional what-changed line, one line of outlook, plain copy.
import { expect, it } from "vitest";
import { readFileSync } from "node:fs";

import { playResult, smartResult, streakAfterToday } from "../train-result.js";

const shell = readFileSync(new URL("../train-shell.css", import.meta.url), "utf8");
const markup = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const source = readFileSync(new URL("../train-result.js", import.meta.url), "utf8");

// A queue of cards: each card asks its targets' moves.
const queue = (...cards) => cards.map((ids) => ({ targets: ids.map((node_id) => ({ node_id })) }));

it("a queue counts the moves it reached, skipped ones included", () => {
  const result = smartResult({ queue: queue(["a"], ["b"], ["c", "d"], ["e"]), cardIndex: 4, healthBefore: null },
    { correct: 2, mistakes: 1, skipped: 2 }, null, { current: 31 });
  expect(result.cells).toEqual([[5, "moves"], ["67%", "first try"]]);
  expect(result.streak).toEqual({ days: 31, grew: false });
  expect(result.title).toBe("Round done");
});

it("counts a move once however many cards asked it: a demonstration and its recall are one move", () => {
  const result = smartResult({ queue: queue(["a", "b"], ["c"], ["a", "b"], ["c"]), cardIndex: 4 }, { correct: 3, mistakes: 0, skipped: 0 });
  expect(result.cells[0]).toEqual([3, "moves"]);
});

it("a session of only new moves counts what it taught instead of an empty score", () => {
  const result = smartResult({ queue: queue(["n0"]), cardIndex: 1 }, { correct: 0, mistakes: 0, skipped: 0, learned: 4 });
  // "1 card" beside "4 learned" read as two different counts of one session.
  expect(result.cells).toEqual([[4, "new moves learned"]]);
});

it("says what the run mastered, once there is a before and an after to compare", () => {
  const run = { queue: queue(["n0"], ["n1"]), cardIndex: 2, healthBefore: { mastered: 3 } };
  expect(smartResult(run, { correct: 2 }).cells).toEqual([[2, "moves"], ["100%", "first try"]]);
  expect(smartResult(run, { correct: 2 }, { health: { mastered: 5 } }).cells.at(-1)).toEqual([2, "newly mastered"]);
  expect(smartResult(run, { correct: 2 }, { health: { mastered: 3 } }).cells).toHaveLength(2);
});

it("leads to the misses and to a next round that asks more than those, else to nothing", () => {
  const run = { queue: queue(["n0"]), cardIndex: 1, repertoireId: "r1" }, missed = { ...run, missedNodeIds: ["n0"] };
  const waiting = { next_session: { targets: 8, new: 2 } }, clear = { next_session: { targets: 8, polish: 2 } };
  const drill = { action: "missed", label: "Drill missed (1)", repertoireId: "r1", targets: ["n0"] };
  const round = { action: "round", label: "Next round", title: "8 moves", repertoireId: "r1" };
  expect(smartResult(missed, { mistakes: 1 }, waiting).next).toEqual([drill, round]);
  expect(smartResult(missed, { mistakes: 1 }, { next_session: { targets: 1, weak: 1 } }).next).toEqual([drill]);
  expect(smartResult(run, { correct: 1 }, waiting).next).toEqual([round]);
  expect(smartResult({ ...run, mixed: true }, { correct: 1 }, waiting).next[0].repertoireId).toBeNull();
  expect(smartResult(run, { correct: 1 }, clear).next).toEqual([]);
});

it("today counts toward the day streak before the server has answered", () => {
  expect(streakAfterToday({ current: 30, trained_today: false }).current).toBe(31);
  expect(streakAfterToday({ current: 31, trained_today: true }).current).toBe(31);
  expect(streakAfterToday(undefined)).toBeUndefined();
});

it("the foot says what is still due now, later today and tomorrow, without an exclamation", () => {
  const foot = (outlook) => smartResult({ queue: queue(["n0"]), cardIndex: 1 }, { correct: 1 }, { outlook }).foot;
  // Reviews due in ten minutes, or tonight, were called tomorrow's.
  expect(foot({ now: 0, today: 1, tomorrow: 0 })).toBe("1 review due later today");
  expect(foot({ now: 2, today: 5, tomorrow: 8 })).toBe("2 reviews still due · 3 more later today");
  expect(foot({ now: 0, today: 3, tomorrow: 8 })).toBe("3 reviews due later today · 8 tomorrow");
  expect(foot({ now: 2, today: 2, tomorrow: 3 })).toBe("2 reviews still due");
  expect(foot({ now: 0, today: 0, tomorrow: 3 })).toBe("3 reviews due tomorrow");
  expect(foot({ now: 0, today: 0, tomorrow: 0 })).toBe("Nothing due tomorrow");
  expect(smartResult({ queue: queue(["n0"]), cardIndex: 1 }, { correct: 1 }).foot).toBe("");
  expect(source).not.toMatch(/!["`]/);
});

it("a game reports how it ended and how far it went, and names why when it could not go on", () => {
  const play = { ended: "Resigned", userColor: "black", history: [{ by: "user" }, { by: "opponent" }, { by: "user" }], result: "1-0" };
  expect(playResult(play)).toMatchObject({ title: "Resigned", cells: [["1-0", ""], [2, "moves"], ["Black", "pieces"]], foot: "" });
  expect(playResult({ ...play, ended: "Opponent unavailable", failure: "Maia could not start." }).foot).toBe("Maia could not start.");
});

it("the cells fill the row they are in", () => {
  expect(shell).toMatch(/\.sum-line \{/);
  expect(shell).not.toMatch(/\.sum-cells/);
});

it("no emoji in the Train markup", () => {
  const train = markup.slice(markup.indexOf('id="view-train"'), markup.indexOf('id="view-replay"'));
  expect(train).not.toMatch(/[\u{1F300}-\u{1FAFF}]/u);
});
