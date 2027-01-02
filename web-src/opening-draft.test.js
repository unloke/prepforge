import { bookMoves } from "./views/explorer-book.js";
// A repertoire before it exists: every built-in line is legal, what is offered follows
// the moves and never runs dry, and the name is the player's own opening.
import { expect, it } from "vitest";
import { Chess } from "chess.js";
import { OPENINGS, STARTERS } from "./openings.js";
import { continuations, createDraft, openingBook, written } from "./opening-draft.js";

const START = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq";

it("holds only legal lines, and a move of its own for each starter's side", () => {
  expect(openingBook().entries).toHaveLength(OPENINGS.length);
  for (const [color, list] of Object.entries(STARTERS)) {
    expect(list).toHaveLength(6);
    for (const { line } of list) expect(line.length).toBeGreaterThan(color === "black" ? 1 : 0);
  }
});

it("offers the nearest named openings, a different move first", () => {
  const after = (...sans) => {
    const chess = new Chess();
    sans.forEach((san) => chess.move(san));
    return continuations(chess.fen().split(" ").slice(0, 3).join(" "));
  };
  const e4 = after("e4");
  expect(e4.map((row) => row.name)).toContain("Sicilian Defense");
  expect(new Set(e4.map((row) => row.ucis[0])).size).toBe(6);
  expect(after("e4", "e5").map((row) => row.name)).toContain("Italian Game");
  // The Queen's Gambit by another move order.
  expect(after("c4", "d5", "d4").map((row) => row.name)).toContain("Slav Defense");
  expect(continuations(START)).toHaveLength(6);
});

const names = (draft) => draft.step.rows.map((row) => row.name);
const pick = (draft, name) => { draft.pick(names(draft).indexOf(name)); return draft.grow(); };
const play = (draft, ...ucis) => ucis.every((uci) => draft.play(uci));

it("puts a picked opening in, then offers what can be played against it", () => {
  const draft = createDraft("white");
  expect([draft.name, draft.step.picked, draft.begun]).toEqual(["", -1, false]);
  expect(pick(draft, "Italian Game")).toBe(true);
  expect(draft.step.sans).toEqual(["e4", "e5", "Nf3", "Nc6", "Bc4"]);
  expect(names(draft)).toEqual(["Giuoco Piano", "Two Knights Defense", "Blackburne Shilling Gambit"]);
  draft.back();
  expect([draft.step.sans, names(draft)[0], draft.begun]).toEqual([[], "Italian Game", false]);
});

it("keeps the openings on screen where the book ends, and marks the one that is in", () => {
  const draft = createDraft("white");
  expect(pick(draft, "London System")).toBe(false);
  expect([names(draft).length, names(draft)[draft.step.picked]]).toEqual([6, "London System"]);
  draft.pick(0); // another one instead
  expect(draft.step.sans).toEqual(["e4", "e5", "Nf3", "Nc6", "Bc4"]);
  draft.back();
  expect(draft.begun).toBe(false);
  expect(play(draft, "e2e4", "c7c5", "h2h4")).toBe(true); // in nobody's book
  expect([names(draft)[0], draft.step.picked]).toEqual(["Sicilian Najdorf", -1]);
  draft.pick(names(draft).indexOf("Closed Sicilian"));
  expect(draft.step.sans).toEqual(["e4", "c5", "Nc3"]);
});

it("is named after the opening the player chose, not the other side's answer", () => {
  const white = createDraft("white");
  pick(white, "Italian Game");
  pick(white, "Two Knights Defense");
  expect(white.name).toBe("Italian Game");
  const open = createDraft("white");
  play(open, "e2e4");
  expect(open.name).toBe("King's Pawn");
  play(open, "c7c5", "h2h4");
  expect(open.name).toBe("Sicilian Defense");
  const black = createDraft("black");
  play(black, "e2e4");
  expect(black.name).toBe("");
  black.back();
  pick(black, "Nimzo-Indian Defense");
  pick(black, "Nimzo, Rubinstein");
  expect(black.name).toBe("Nimzo-Indian Defense");
});

it("carries on from the move the board shows when a line is cut short", () => {
  const draft = createDraft("white");
  draft.pick(0);
  expect(draft.play("g1f3", 2)).toBe(true);
  expect(draft.step.sans).toEqual(["e4", "e5", "Nf3"]);
  expect(draft.play("a1a8")).toBe(false);
});

it("starts from the other side's openings only while nothing is in", () => {
  const draft = createDraft("white");
  draft.turn("black");
  expect(names(draft)[0]).toBe("Sicilian Najdorf");
  play(draft, "e2e4");
  draft.turn("white");
  expect(draft.step.sans).toEqual(["e4"]);
});

it("writes moves with their numbers", () => {
  expect(written(["e4", "e5", "Nf3"])).toBe("1. e4 e5 2. Nf3");
  expect(written(["Nf6", "Ng5"], 5)).toBe("3… Nf6 4. Ng5");
});

it("the built-in book names a move by where it is, never by a line further on", () => {
  const chess = new Chess();
  chess.move("e4");
  chess.move("c5");
  const row = bookMoves(chess.fen()).find(({ san }) => san === "Nf3");
  expect(row.name).toMatch(/Sicilian/);
  expect(row.name).not.toMatch(/Najdorf/);
});

it("takes up a draft left earlier, a step back at a time", () => {
  const draft = createDraft("white");
  draft.load(["d4", "d5", "c4"]);
  expect(draft.name).toBe("Queen's Gambit");
  draft.back();
  expect(draft.step.sans).toEqual(["d4", "d5"]);
});
