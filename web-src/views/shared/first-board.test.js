import { beforeEach, expect, it, vi } from "vitest";
import { bookMoves, createFirstGame } from "./first-board.js";

vi.mock("../../opening-start.css", () => ({}));
let shown, game;
beforeEach(() => {
  vi.useFakeTimers();
  shown = [];
  game = createFirstGame({ line: ["e4", "e5", "h3"], draw: (state) => shown.push(state), random: () => 0 });
});
const now = () => shown.at(-1);

it("waits until it is seen, plays its line, and takes the move off book back", () => {
  vi.advanceTimersByTime(5000);
  expect(shown).toHaveLength(1);
  game.run(true);
  vi.advanceTimersByTime(3 * 520);
  expect(now()).toMatchObject({ name: "Open Game", off: { san: "h3" }, legalMoves: [] });
  vi.advanceTimersByTime(1500);
  expect(now()).toMatchObject({ back: true, lastMove: "e7e5" });
  expect(now().off).toBeUndefined();
  expect(now().arrows).toContain("g1f3");
});

it("answers the visitor's move from the book", () => {
  game.run(true);
  vi.advanceTimersByTime(4000);
  game.play("g1f3");
  expect(now().lastMove).toBe("g1f3");
  vi.advanceTimersByTime(520);
  const reply = now().lastMove;
  expect(bookMoves(shown.at(-2).fen.split(" ").slice(0, 3).join(" "))).toContain(reply);
  expect(now().legalMoves.length).toBeGreaterThan(0);
});

it("stops while nobody sees it and goes on afterwards", () => {
  game.run(true);
  vi.advanceTimersByTime(520);
  const count = shown.length;
  game.run(false);
  vi.advanceTimersByTime(5000);
  expect(shown).toHaveLength(count);
  game.run(true);
  vi.advanceTimersByTime(520);
  expect(shown).toHaveLength(count + 1);
});
