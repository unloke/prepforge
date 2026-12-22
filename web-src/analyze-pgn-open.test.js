import { expect, it, vi } from "vitest";
import { bindPgnInput, openPgnInput } from "./analyze-pgn-open.js";
function harness(text = "1. e4 e5 *", loaded = true) {
  const close = vi.fn(), listeners = {};
  const input = { value: text, setAttribute: vi.fn(), removeAttribute: vi.fn(), addEventListener: (type, fn) => { listeners[type] = fn; } };
  const error = { hidden: true, textContent: "" };
  const deps = { document: { getElementById: id => id === "pgn-input" ? input : error, querySelector: () => ({ click: close }) },
    invalidateAnalysisSource: () => 7, sourceIsCurrent: () => true, currentOwnerId: vi.fn(() => "u"),
    loadPgnIntoAnalyze: vi.fn(async (_text, { onInvalid }) => {
      if (loaded === "multiple") onInvalid("Multiple games found.", { ok: false, multiple: true });
      else if (!loaded) onInvalid("Invalid move: nonsense");
      return loaded === true;
    }),
    orientAnalysisFromPgn: vi.fn(), runAnalysis: vi.fn(async () => {}), setStatusError: vi.fn() };
  return { ...deps, close, input, error, listeners, open: () => openPgnInput(deps) };
}
it("opens the pasted game, dismisses its source sheet and reviews it", async () => {
  const h = harness(); await h.open();
  expect(h.loadPgnIntoAnalyze).toHaveBeenCalledWith("1. e4 e5 *", { goToEnd: false, sourceSeq: 7, onInvalid: expect.any(Function) });
  expect(h.orientAnalysisFromPgn).toHaveBeenCalledWith("1. e4 e5 *");
  expect(h.close).toHaveBeenCalledOnce();
  expect(h.runAnalysis).toHaveBeenCalledWith({});
});
it("reviews a paste of several games as a batch, with no error to correct", async () => {
  const h = harness("1. e4 *\n\n1. d4 *", "multiple"); await h.open();
  expect(h.error.hidden).toBe(true);
  expect(h.orientAnalysisFromPgn).not.toHaveBeenCalled();
  expect(h.runAnalysis).toHaveBeenCalledWith({ mode: "multi" });
});
it("reviews a typed game when the box is left, and a pasted one only once", async () => {
  vi.useFakeTimers();
  try {
    const h = harness("1. e4 e5 *");
    bindPgnInput(h);
    // A paste fires input before its own handler runs.
    h.listeners.paste(); h.listeners.input(); await vi.runAllTimersAsync();
    h.listeners.change(); await vi.runAllTimersAsync();
    expect(h.loadPgnIntoAnalyze).toHaveBeenCalledTimes(1);
    // The app rewrites the box as its tree changes: leaving it then is no edit.
    h.input.value = '[Event "?"]\n\n1. e4 e5 *';
    h.listeners.change(); await vi.runAllTimersAsync();
    expect(h.loadPgnIntoAnalyze).toHaveBeenCalledTimes(1);
    h.input.value = "1. d4 d5 *";
    h.listeners.input(); h.listeners.change(); await vi.runAllTimersAsync();
    expect(h.loadPgnIntoAnalyze).toHaveBeenCalledTimes(2);
    expect(h.runAnalysis).toHaveBeenCalledTimes(2);
  } finally { vi.useRealTimers(); }
});
it("keeps invalid or empty input open for correction", async () => {
  const invalid = harness("1. e4 nonsense", false); await invalid.open();
  expect(invalid.error).toMatchObject({ hidden: false, textContent: "Invalid move: nonsense" });
  expect(invalid.input.setAttribute).toHaveBeenCalledWith("aria-invalid", "true");
  expect(invalid.close).not.toHaveBeenCalled(); expect(invalid.orientAnalysisFromPgn).not.toHaveBeenCalled();
  expect(invalid.runAnalysis).not.toHaveBeenCalled();
  const empty = harness("   "); await empty.open();
  expect(empty.error).toMatchObject({ hidden: false, textContent: "Paste a PGN first." });
  expect(empty.loadPgnIntoAnalyze).not.toHaveBeenCalled(); expect(empty.close).not.toHaveBeenCalled();
});
it("clears an old validation error before a corrected import", async () => {
  const h = harness(); h.error.hidden = false; h.error.textContent = "Invalid move";
  await h.open(); expect(h.error.hidden).toBe(true);
  expect(h.input.removeAttribute).toHaveBeenCalledWith("aria-invalid");
});
it("does not dismiss another account's sheet when an old import finishes", async () => {
  const h = harness();
  h.loadPgnIntoAnalyze.mockImplementation(async () => { h.currentOwnerId.mockReturnValue("other"); return true; });
  await h.open(); expect(h.close).not.toHaveBeenCalled();
});
