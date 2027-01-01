import { expect, it } from "vitest";
import * as scoutModule from "./scout.js";
import { buildScoutSectionReport, scoutGameCoverage } from "./scout-report.js";
import { scoutGameRecord } from "./scout-report-fixtures.js";
import { book, uciLine } from "./prep-book.fixture.js";

const games = (n, line, color = "black") => Array.from({ length: n }, () =>
  scoutGameRecord({ color, score: 0.5, speed: "blitz", sans: line.split(" "), ucis: uciLine(line) }));
// Your White book answers everything this opponent plays against 1.d4.
const D4 = [book("d4 Nf6 c4 e6 Nc3 Bb4 e3 O-O Bd3", "d4 d5 c4 e6 Nc3 Nf6 Bg5", "d4 Nf6 c4 e6 Nf3 Bb4+ Bd2")];

it("asks only the games that reach your repertoire: rivals who opened 1.e4 say nothing about it", () => {
  const met = [...games(80, "e4 c5 Nf3 d6"), ...games(12, "d4 Nf6 c4 e6 Nc3 Bb4 e3 O-O"),
    ...games(4, "d4 d5 c4 e6 Nc3 Nf6 Bg5 Be7"), ...games(4, "d4 Nf6 Nf3 e6 c4 Bb4+ Bd2 O-O")];
  expect(scoutGameCoverage(met, "black", D4)).toEqual({ reached: 20, answered: 20 });
  const { html } = buildScoutSectionReport(scoutModule, { games: met, profile: {} }, "black", D4, {});
  expect(String(html)).toContain("100% covered to move 4");
});

it("follows positions, so your book reached by 1.c4 counts", () => {
  expect(scoutGameCoverage(games(5, "c4 Nf6 Nc3 e6 d4 Bb4 e3 O-O"), "black", D4)).toEqual({ reached: 5, answered: 5 });
});

it("counts a reply you have nothing against, on their first move too", () => {
  expect(scoutGameCoverage([...games(3, "d4 f5 g3"), ...games(1, "d4 d5 c4 c6")], "black", D4)).toEqual({ reached: 4, answered: 0 });
  const black = [book("e4 c5 Nf3 d6")];
  expect(scoutGameCoverage([...games(3, "e4 c5 Nf3 Nc6 d4", "white"), ...games(1, "d4 d5", "white")], "white", black))
    .toEqual({ reached: 4, answered: 3 });
});

it("says nothing about a repertoire fewer than three of their games reached", () => {
  const section = (list, lookups) => String(buildScoutSectionReport(scoutModule, { games: list, profile: {} }, "black", lookups, {}).html);
  expect(section([...games(40, "e4 c5"), ...games(2, "d4 f5")], D4)).toMatch(/scout-coverage-bar-row cov" hidden/);
  expect(section(games(40, "e4 c5"), [])).toContain("No repertoire");
});
