import { afterEach, describe, expect, it, vi } from "vitest";
import { createSettingsView } from "./settings.js";
import { asSlices } from "../state/as-slices.fixture.js";

function el(extra = {}) {
  return {
    textContent: "",
    get innerHTML() { return this._html ?? ""; }, set innerHTML(value) { this._html = String(value); },
    hidden: false,
    disabled: false,
    title: "",
    dataset: {},
    classList: { toggle: vi.fn(), contains: () => false },
    setAttribute: vi.fn(),
    getAttribute: () => null,
    addEventListener: vi.fn(),
    querySelectorAll: () => [],
    querySelector: () => null,
    ...extra,
  };
}

// A range input that snaps to step=50 like the real <input type="range" step="50">.
function rangeEl() {
  let v = "1500";
  const input = el();
  Object.defineProperty(input, "value", {
    get: () => v,
    set: (next) => {
      v = String(Math.round((Number(next) - 600) / 50) * 50 + 600);
    },
  });
  return input;
}

function setup({ appState = {}, api, pref = () => false, effective = 2377 } = {}) {
  const elements = {
    "settings-depth": el({ value: "16" }),
    "settings-depth-readout": el(),
    "settings-maia-auto": el(),
    "settings-maia-auto-label": el({ textContent: "Auto" }),
    "settings-maia-rating": rangeEl(),
    "settings-maia-rating-readout": el(),
    "settings-lichess-accounts": el(),
    "settings-link-lichess": el(),
    "settings-maia-analysis": el(),
    "settings-maia-analysis-hint": el(),
    "settings-maia-usage": el(),
  };
  globalThis.document = {
    getElementById: (id) => elements[id] ?? null,
    querySelector: (sel) => (sel === ".settings-nav" ? el() : null),
    querySelectorAll: () => [],
    addEventListener: vi.fn(),
  };
  globalThis.window = { addEventListener: vi.fn() };
  globalThis.location = { hash: "" };
  const state = { lichessUsername: "me", maiaAutoRating: 2377, maiaRatingPinned: null, signedIn: true, ...appState };
  const saveSettings = vi.fn(async () => {});
  const setPref = vi.fn();
  const view = createSettingsView({
    ...asSlices(state), 
    setStatus: vi.fn(),
    saveSettings,
    loadSettings: vi.fn(),
    pref,
    setPref,
    effectiveMaiaRating: () => effective,
    effectiveStockfishDepth: () => 16,
    maiaFallbackRating: 1500,
    getSharedMaia3Provider: () => ({ state: "ready", info: {} }),
    disposeSharedMaia3Provider: vi.fn(),
    showConfirmModal: vi.fn(),
    startFen: "startpos",
    api: api || (async () => ({ linked: false, accounts: [] })),
    postJson: async () => ({}),
    startLichessOAuth: vi.fn(),
    onAccountsChanged: vi.fn(),
  });
  return { view, elements, state, saveSettings, setPref };
}

afterEach(() => {
  delete globalThis.document;
});

describe("settings strength controls", () => {
  it("Auto on: slider usable and the readout shows the real auto rating", () => {
    const { view, elements } = setup();
    view.renderStrengthControls();
    expect(elements["settings-maia-rating"].disabled).toBe(false);
    expect(elements["settings-maia-rating"].value).toBe("2400"); // thumb snaps…
    expect(elements["settings-maia-rating-readout"].textContent).toBe("2377"); // …readout doesn't
    expect(elements["settings-maia-auto-label"].textContent).toBe("Auto");
  });

  it("Auto off: slider enabled and the readout follows the slider", () => {
    const { view, elements } = setup({ ...asSlices({ maiaRatingPinned: 1800 }), effective: 1800 });
    view.renderStrengthControls();
    expect(elements["settings-maia-rating"].disabled).toBe(false);
    expect(elements["settings-maia-rating-readout"].textContent).toBe("1800");
  });
  it("moving the slider selects manual strength and saves it", () => {
    const { view, elements, state, saveSettings } = setup();
    view.bind();
    const slider = elements["settings-maia-rating"];
    slider.value = "1850";
    const handler = (type) => slider.addEventListener.mock.calls.find(([name]) => name === type)[1];
    handler("input")();
    expect(elements["settings-maia-auto"].setAttribute).toHaveBeenLastCalledWith("aria-checked", "false");
    expect(elements["settings-maia-rating-readout"].textContent).toBe("1850");
    handler("change")();
    expect(state.maiaRatingPinned).toBe(1850);
    expect(saveSettings).toHaveBeenCalledWith({ maia_rating: 1850 });
  });

  it("keeps a guest's strength on this device instead of asking the server", () => {
    const { view, elements, saveSettings, setPref } = setup({ appState: { signedIn: false } });
    view.bind();
    const slider = elements["settings-maia-rating"];
    slider.value = "1200";
    slider.addEventListener.mock.calls.find(([name]) => name === "change")[1]();
    expect(setPref).toHaveBeenCalledWith("maiaRating", 1200);
    expect(saveSettings).not.toHaveBeenCalled();
  });

});

describe("settings chess accounts loading state", () => {
  it("shows a loading line (no Link button) until /api/lichess answers", async () => {
    let resolve;
    const api = vi.fn(() => new Promise((r) => (resolve = r)));
    const { view, elements } = setup({
      ...asSlices({ signedIn: true, lichessUsername: null, lichessAccounts: undefined }), 
      api,
    });
    const pending = view.renderConnections();
    expect(String(elements["settings-lichess-accounts"].innerHTML)).toContain("Checking linked accounts");
    expect(elements["settings-link-lichess"].hidden).toBe(true);
    resolve({ linked: true, accounts: [{ id: "a", username: "me_on_lichess", is_primary: true }] });
    await pending;
    expect(String(elements["settings-lichess-accounts"].innerHTML)).toContain("me_on_lichess");
    expect(elements["settings-link-lichess"].hidden).toBe(false);
  });

  it("known state renders immediately without a fetch", async () => {
    const api = vi.fn();
    const { view, elements } = setup({
      ...asSlices({ signedIn: true, lichessUsername: null, lichessAccounts: [] }), 
      api,
    });
    await view.renderConnections();
    expect(api).not.toHaveBeenCalled();
    expect(String(elements["settings-lichess-accounts"].innerHTML)).toContain("No Lichess account linked yet");
  });
});

describe("Maia analysis vs Maia3 Ready", () => {
  it("hides Maia usage copy when Maia analysis is off", () => {
    const { view, elements } = setup({ pref: () => false });
    view.renderSettings(null);
    expect(elements["settings-maia-usage"].textContent).toBe("");
  });
});
