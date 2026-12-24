import { afterEach, describe, expect, it } from "vitest";
import { appState, settingsState } from "./state.js";
import { effectiveMaiaRating, effectiveStockfishDepth } from "./prefs.js";

describe("a guest's own strength settings", () => {
  afterEach(() => { appState.prefs = null; appState.signedIn = false; appState.maiaRatingPinned = null; appState.maiaAutoRating = null; settingsState.settings = null; });

  it("the rating stays on this device for a guest and gives way to an account's pin", () => {
    appState.prefs = { maiaRating: 1200 };
    appState.maiaAutoRating = 1800;
    expect(effectiveMaiaRating()).toBe(1200);
    appState.signedIn = true;
    expect(effectiveMaiaRating()).toBe(1800);
    appState.maiaRatingPinned = 2000;
    expect(effectiveMaiaRating()).toBe(2000);
  });

  it("the depth does too", () => {
    appState.prefs = {};
    expect(effectiveStockfishDepth()).toBe(16);
    appState.prefs = { stockfishDepth: 9 };
    expect(effectiveStockfishDepth()).toBe(9);
    appState.signedIn = true;
    expect(effectiveStockfishDepth()).toBe(16);
    settingsState.settings = { stockfish_depth: 20 };
    expect(effectiveStockfishDepth()).toBe(20);
  });
});
