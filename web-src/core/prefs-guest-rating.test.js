import { afterEach, describe, expect, it, vi } from "vitest";
import { appState, settingsState } from "./state.js";
import { claimEnginePrefs, effectiveMaiaRating, effectiveStockfishDepth, pref, saveDeviceStrength } from "./prefs.js";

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

describe("settings kept on a shared device", () => {
  afterEach(() => { appState.prefs = null; vi.unstubAllGlobals(); });
  const on = (extra) => {
    vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {} });
    appState.prefs = { engineBuild: true, engineAnalyze: true, maiaAnalysis: true, ...extra };
  };
  const engines = () => ["engineBuild", "engineAnalyze", "maiaAnalysis"].map(pref);

  it("the engine switches stay with the account that set them", () => {
    on();
    claimEnginePrefs("ann");
    claimEnginePrefs("ann");
    expect(engines()).toEqual([true, true, true]);
    claimEnginePrefs("bob");
    expect(engines()).toEqual([false, false, false]);
  });

  it("a visitor's strength goes to one account, not to every later one", async () => {
    on({ stockfishDepth: 24, maiaRating: 1900 });
    const postJson = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValue({});
    await saveDeviceStrength(postJson);
    await saveDeviceStrength(postJson);
    expect(postJson).toHaveBeenLastCalledWith("/api/settings", { stockfish_depth: 24, maia_rating: 1900 });
    await saveDeviceStrength(postJson);
    expect(postJson).toHaveBeenCalledTimes(2);
  });
});
