import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { showAnalysisRetrySave } from "./analyze-recovery.js";

let elements;
beforeEach(() => {
  elements = Object.fromEntries(["", "-text", "-btn"].map((part) => [`analysis-retry-save${part}`, { hidden: false, textContent: "" }]));
  vi.stubGlobal("document", { getElementById: (id) => elements[id] || null });
});
afterEach(() => vi.unstubAllGlobals());
const checkpoint = { gameId: "g", pgn: '[White "Ann"]\n[Black "Bo"]\n\n1. e4 *' };
const text = () => elements["analysis-retry-save-text"].textContent;
const button = () => elements["analysis-retry-save-btn"];

it("offers another try when the save may go through later", () => {
  showAnalysisRetrySave(checkpoint, Object.assign(new Error("Server unavailable"), { status: 503 }));
  expect(button().hidden).toBe(false);
  expect(text()).toBe("Ann vs Bo · Server unavailable · Kept on this device");
});

it("does not offer to repeat a save the server has refused", () => {
  showAnalysisRetrySave(checkpoint, Object.assign(new Error("Null moves are not supported: 2. --"), { status: 400 }));
  expect(button().hidden).toBe(true);
  expect(text()).toBe("Ann vs Bo · Null moves are not supported: 2. --");
  showAnalysisRetrySave(checkpoint, new Error("Failed to fetch"));
  expect(button().hidden).toBe(false);
});
