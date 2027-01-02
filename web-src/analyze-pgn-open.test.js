import { expect, it, vi } from "vitest";
import { bindPgnInput, openPgnInput } from "./analyze-pgn-open.js";
function harness(text = "1. e4 e5 *", loaded = true) {
  const close = vi.fn(), listeners = {};
  const input = { value: text, blur: vi.fn(), setAttribute: vi.fn(), removeAttribute: vi.fn(), addEventListener: (type, fn) => { listeners[type] = fn; } };
  const error = { hidden: true, textContent: "" };
  const deps = { document: { getElementById: id => id === "pgn-input" ? input : error, querySelector: () => ({ click: close }) },
    invalidateAnalysisSource: () => 7, sourceIsCurrent: () => true, currentOwnerId: vi.fn(() => "u"),
    loadPgnIntoAnalyze: vi.fn(async (_text, { onInvalid }) => {
      if (loaded === "multiple") onInvalid("Multiple games found.", { ok: false, multiple: true });
      else if (!loaded) onInvalid("Invalid move: nonsense");
      return loaded === true;
    }),
    orientAnalysisFromPgn: vi.fn(), runAnalysis: vi.fn(async () => {}), gameById: vi.fn(async () => "1. d4 d5 *"), hasMoves: vi.fn(() => true), setStatusError: vi.fn() };
  return { ...deps, close, input, error, listeners, open: () => openPgnInput(deps) };
}
it("opens the pasted game, dismisses its source sheet and reviews it", async () => {
  const h = harness(); await h.open();
  expect(h.loadPgnIntoAnalyze).toHaveBeenCalledWith("1. e4 e5 *", { goToEnd: false, sourceSeq: 7, onInvalid: expect.any(Function) });
  expect(h.orientAnalysisFromPgn).toHaveBeenCalledWith("1. e4 e5 *", { opened: true });
  expect(h.input.blur).toHaveBeenCalled();
  expect(h.close).toHaveBeenCalledOnce();
  expect(h.runAnalysis).toHaveBeenCalledWith({});
});
it("reviews a paste of several games as a batch, with no error to correct", async () => {
  const h = harness("1. e4 *\n\n1. d4 *", "multiple"); await h.open();
  expect(h.error.hidden).toBe(true);
  expect(h.orientAnalysisFromPgn).not.toHaveBeenCalled();
  expect(h.runAnalysis).toHaveBeenCalledWith({ mode: "multi" });
});
it("reviews a paste or a game typed to its result, and leaves moves still being typed to the live sync", async () => {
  vi.useFakeTimers();
  try {
    const h = harness("1. e4 e5 *");
    bindPgnInput(h);
    const type = async (text, at = text.length) => {
      h.input.value = text; h.input.selectionStart = at;
      h.listeners.input({ inputType: "insertText" }); await vi.runAllTimersAsync();
    };
    await type("1. e4 e5");
    await type("1. e4 e5 1-0", 5);
    expect(h.loadPgnIntoAnalyze).not.toHaveBeenCalled();
    const paste = { clipboardData: { getData: () => "[Event \"B\"]\n\n1. d4 d5 1-0" }, preventDefault: vi.fn() };
    h.listeners.paste(paste); h.listeners.input({ inputType: "insertFromPaste" }); await vi.runAllTimersAsync();
    expect(h.loadPgnIntoAnalyze).toHaveBeenCalledTimes(1);
    expect(paste.preventDefault).toHaveBeenCalled();
    expect(h.loadPgnIntoAnalyze.mock.calls[0][0]).toBe("[Event \"B\"]\n\n1. d4 d5 1-0");
    await type("1. e4 e5 1-0");
    expect(h.loadPgnIntoAnalyze).toHaveBeenCalledTimes(2);
    expect(h.runAnalysis).toHaveBeenCalledWith({});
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
it("puts a link or a position in the place of the game in the box", async () => {
  vi.useFakeTimers();
  try {
    for (const text of ["https://lichess.org/abcdEFGH", " 8/8/8/8/8/4k3/4p3/4K3 b - - 0 1\n"]) {
      const h = harness("[Event \"A\"]\n\n1. e4 e5 *"); bindPgnInput(h);
      const paste = { clipboardData: { getData: () => text }, preventDefault: vi.fn() };
      h.listeners.paste(paste);
      expect(paste.preventDefault).toHaveBeenCalled();
      expect(h.input.value).toBe(text.trim());
      await vi.runAllTimersAsync();
    }
  } finally { vi.useRealTimers(); }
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
it("opens the game behind a Lichess link", async () => {
  for (const link of ["https://lichess.org/abcdEFGH", "lichess.org/abcdEFGH1234", "https://lichess.org/abcdEFGH/black#23"]) {
    const h = harness(link); await h.open();
    expect(h.gameById).toHaveBeenCalledWith("abcdEFGH");
    expect(h.input.value).toBe("1. d4 d5 *");
    expect(h.runAnalysis).toHaveBeenCalledWith({});
  }
  const missing = harness("https://lichess.org/abcdEFGH");
  missing.gameById.mockRejectedValue(new Error("No game at this link")); await missing.open();
  expect(missing.error).toMatchObject({ hidden: false, textContent: "No game at this link" });
  expect(missing.loadPgnIntoAnalyze).not.toHaveBeenCalled();
});
it("puts a pasted position on the board, with nothing to review", async () => {
  const h = harness("r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq -");
  h.hasMoves.mockReturnValue(false); await h.open();
  expect(h.loadPgnIntoAnalyze.mock.calls[0][0]).toBe('[FEN "r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq -"]\n\n*');
  expect(h.close).toHaveBeenCalledOnce();
  expect(h.runAnalysis).not.toHaveBeenCalled();
});
