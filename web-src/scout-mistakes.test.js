import { describe, expect, it } from "vitest";
import * as scoutModule from "./scout.js";
import { markMistakes, planWithMistakes, recurringMistakes } from "./scout-mistakes.js";
import { buildScoutSectionReport } from "./scout-report.js";
import { scoutGameRecord } from "./scout-report-fixtures.js";
import { book, uciLine } from "./prep-book.fixture.js";

const { branchPathKey, fenAfterLine, PLAN_ROWS } = scoutModule;
// One scanned game: the opponent's last move in `line`, and what it cost them.
const scanned = (line, cpLoss, { mistake = cpLoss >= 50, reply = null } = {}) => {
  const ucis = uciLine(line), sans = line.split(" ");
  return { moves: [{ fenBefore: fenAfterLine(ucis.slice(0, -1)), pathKey: branchPathKey(ucis.slice(0, -1)), pathUcis: ucis.slice(0, -1),
    pathSans: sans.slice(0, -1), playedUci: ucis.at(-1), playedSan: sans.at(-1), cpLoss, isInaccuracy: mistake, ourReplyUci: reply, yourCp: cpLoss }] };
};
const times = (n, ...args) => Array.from({ length: n }, () => scanned(...args));

describe("recurring mistakes", () => {
  it("measures the repeated move alone, with how often they had the choice", () => {
    const [pattern] = recurringMistakes([...times(4, "e4 g5", 70), scanned("e4 f6", 900), ...times(3, "e4 e5", 0)]).values();
    expect(pattern).toMatchObject({ playedSan: "g5", occurrences: 4, visits: 8, avgCpLoss: 70 });
  });

  it("needs three games, one in ten, and a move the engine calls a mistake", () => {
    expect(recurringMistakes(times(2, "e4 g5", 300)).size).toBe(0);
    expect(recurringMistakes([...times(3, "e4 g5", 300), ...times(37, "e4 e5", 0)]).size).toBe(0);
    expect(recurringMistakes(times(30, "e4 c5", 4)).size).toBe(0);
  });

  it("adds up move orders into the same position, named by the usual one", () => {
    const patterns = recurringMistakes([...times(2, "d4 Nf6 c4 g5", 200), scanned("c4 Nf6 d4 g5", 200)]);
    expect([...patterns.keys()]).toEqual([branchPathKey(uciLine("d4 Nf6 c4"))]);
    expect([...patterns.values()][0].occurrences).toBe(3);
  });

  it("marks only lines that contain the mistake", () => {
    const patterns = recurringMistakes(times(3, "e4 g5", 200));
    const [with_, without] = markMistakes([{ ucis: uciLine("e4 g5 d4") }, { ucis: uciLine("e4 e5") }], patterns);
    expect(with_.enginePattern.playedSan).toBe("g5");
    expect(without.enginePattern).toBeUndefined();
  });
});

describe("the plan after Find mistakes", () => {
  const TRAP = "e4 e5 Nf3 d6 Bc4 Bg4 Nc3 h6 Nxe5 Bxd1";
  const patterns = recurringMistakes(times(12, TRAP, 810, { reply: "c4f7" }));
  const games = [TRAP, "e4 e5 Nf3 d6 d4 exd4"].flatMap((line, i) => Array.from({ length: i ? 18 : 12 }, () =>
    scoutGameRecord({ color: "black", score: i, speed: "blitz", sans: line.split(" "), ucis: uciLine(line) })));
  const planRow = (line) => ({ ucis: uciLine(line), sans: line.split(" "), prepCategory: "main", personalModel: { reachPct: 10, endCp: 20 } });
  const plan = ["e4 e5", "e4 c5", "e4 e6", "e4 c6", "d4 d5", "d4 f5", "c4 e5", "c4 c5"].map(planRow);

  it("opens with the repeated blunder, its answer, its worth and how likely it is", () => {
    const rows = planWithMistakes(plan, patterns, { games, lookups: [], oppColor: "black" });
    expect(rows).toHaveLength(PLAN_ROWS);
    expect(rows[0]).toMatchObject({ ucis: uciLine(TRAP), prepCategory: "mistake", engineAnswer: { san: "Bxf7+" }, personalModel: { endCp: 810 } });
    // Every one of the twelve who let them have 3.Bc4 got there.
    expect(rows[0].personalModel.reachPct).toBeCloseTo(100);
    const { html } = buildScoutSectionReport(scoutModule, { games, profile: {} }, "black", [], { enginePatterns: patterns, planState: "ready", personalizedPlan: { lines: plan } });
    expect(String(html)).toMatch(/scout-lines[^]*?data-line-key="[^"]*c8g4[^"]*g4d1"/);
  });

  it("gives a chain of mistakes one row, the costliest", () => {
    const chain = recurringMistakes([...times(12, TRAP, 810, { reply: "c4f7" }), ...times(12, "e4 e5 Nf3 d6 Bc4 Bg4", 60, { reply: "h2h3" })]);
    expect(planWithMistakes([], chain, { games, lookups: [], oppColor: "black" }).map((row) => row.ucis)).toEqual([uciLine(TRAP)]);
  });

  it("puts one that needs a move you do not play after those you reach, and only if it is a blunder", () => {
    const lookups = [book("e4 e5 Nf3 d6 d4")];
    const all = recurringMistakes([...times(12, TRAP, 810, { reply: "c4f7" }), ...times(5, "e4 e5 Nf3 d6 d4 f6", 90, { reply: "f1c4" }), ...times(9, "d4 g5", 90, { reply: "c1g5" })]);
    const rows = planWithMistakes(plan, all, { games, lookups, oppColor: "black" }).filter((row) => row.prepCategory === "mistake");
    expect(rows.map((row) => row.sans.at(-1))).toEqual(["f6", "Bxd1"]);
  });
});
