import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { forgetPracticeGame, savedPracticeGame, savePracticeGame } from "./train-play-memo.js";

beforeEach(() => {
  const data = new Map();
  vi.stubGlobal("sessionStorage", { getItem: (k) => data.get(k) ?? null, setItem: (k, v) => data.set(k, v), removeItem: (k) => data.delete(k) });
});
afterEach(() => vi.unstubAllGlobals());

const play = { active: true, startFen: "start", book: "repertoire", userColor: "black", repertoires: [{ id: "r1" }], history: [{ uci: "e2e4" }, { uci: "e7e5" }] };

it("keeps the running practice game for its own player", () => {
  savePracticeGame("alice", play);
  expect(savedPracticeGame("alice")).toMatchObject({ moves: ["e2e4", "e7e5"], book: "repertoire", userColor: "black", repertoireIds: ["r1"] });
  expect(savedPracticeGame("bob")).toBeNull();
});

it.each([["finished", { ...play, active: false }], ["without a move", { ...play, history: [] }]])("forgets a game that is %s", (_kind, game) => {
  savePracticeGame("alice", play);
  savePracticeGame("alice", game);
  expect(savedPracticeGame("alice")).toBeNull();
});

it("forgets a game that was left", () => {
  savePracticeGame("alice", play);
  forgetPracticeGame();
  expect(savedPracticeGame("alice")).toBeNull();
});
