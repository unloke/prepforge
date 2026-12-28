// The start screen: every built-in line is legal, a move on the board names the
// position and what can follow it, and Start hands over exactly those moves.
import { beforeEach, expect, it, vi } from "vitest";
import { Chess } from "chess.js";
import { OPENINGS, STARTERS } from "./openings.js";
import { continuations, mountOpeningStart, openingBook } from "./opening-start.js";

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

let host, go, show, start;
const store = new Map();
vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
vi.stubGlobal("localStorage", { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) });
const strip = (cell) => cell.replace(/&#39;/g, "'");
const names = () => [...String(host.innerHTML).matchAll(/start-name">([^<]*)</g)].map((m) => strip(m[1]));
const picked = () => strip(String(host.innerHTML).match(/aria-checked="true"[^>]*><span class="start-name">([^<]*)</)[1]);
const click = (selector, dataset) => host.on.click({ target: { closest: (sel) => (sel === selector ? { dataset } : null) } });
beforeEach(() => {
  store.clear();
  go = vi.fn();
  show = vi.fn();
  host = { on: {}, innerHTML: "", addEventListener(type, fn) { this.on[type] = fn; }, querySelector: () => null };
  start = mountOpeningStart(host, { show, point: vi.fn(), actions: { go }, reducedMotion: () => true });
  start.open();
});

it("starts the picked opening", () => {
  expect(picked()).toBe("Italian Game");
  click("[data-start]", { start: "go" });
  expect(go).toHaveBeenCalledWith({ name: "Italian Game", color: "white", sans: ["e4", "e5", "Nf3", "Nc6", "Bc4"] });
});

it("renames and re-lists as moves are played, and takes them back", () => {
  click("[data-row]", { row: "6" });
  start.play("e2e4");
  start.play("c7c5");
  expect(picked()).toBe("Sicilian Defense");
  expect(names()).toContain("Alapin Sicilian");
  start.play("h2h4"); // no name of its own: the last one stands
  expect(picked()).toBe("Sicilian Defense");
  click("[data-start]", { start: "go" });
  expect(go.mock.lastCall[0]).toEqual({ name: "Sicilian Defense", color: "white", sans: ["e4", "c5", "h4"] });
  click("[data-start]", { start: "back" });
  click("[data-start]", { start: "back" });
  expect(picked()).toBe("King's Pawn");
});

it("carries on from the line the board shows", () => {
  start.play("g8f6"); // the Italian is on the board: this is the Two Knights
  expect(picked()).toBe("Two Knights Defense");
  expect(show.mock.lastCall[0].fen).toContain("2n2n2");
});

it("shows the whole line at once under reduced motion and leaves nothing running", () => {
  vi.useFakeTimers();
  start.open();
  expect(show.mock.calls.at(-1)[0].lastMove).toBe("f1c4");
  expect(vi.getTimerCount()).toBe(0);
  vi.useRealTimers();
});

it("waits for its page, stops with it, and starts the cut line over", () => {
  vi.useFakeTimers();
  let onScreen = false;
  const board = vi.fn();
  const line = mountOpeningStart(host, { show: board, point: vi.fn(), actions: { go }, active: () => onScreen, reducedMotion: () => false });
  line.open();
  vi.advanceTimersByTime(5000);
  expect(board).toHaveBeenCalledTimes(1); // the start position
  onScreen = true;
  line.resume();
  vi.advanceTimersByTime(1000);
  expect(board.mock.lastCall[0].lastMove).toBe("e7e5");
  line.resume(); // already playing: nothing starts over
  onScreen = false;
  line.stop();
  const seen = board.mock.calls.length;
  vi.advanceTimersByTime(5000);
  expect(board).toHaveBeenCalledTimes(seen);
  onScreen = true;
  line.resume();
  expect(board.mock.lastCall[0].fen).toContain(START);
  vi.advanceTimersByTime(5000);
  expect(board.mock.lastCall[0].lastMove).toBe("f1c4");
  expect(board.mock.calls.every(([{ heard }]) => heard === false)).toBe(true);
  const done = board.mock.calls.length;
  line.resume(); // played to its end: it stays
  expect(board).toHaveBeenCalledTimes(done);
  vi.useRealTimers();
});

it("sounds the visitor's own moves and the line they pick", () => {
  start.play("g8f6");
  expect(show.mock.lastCall[0]).toMatchObject({ lastMove: "g8f6", heard: true, back: false });
  click("[data-row]", { row: "1" });
  expect(show.mock.lastCall[0].heard).toBe(true);
});
