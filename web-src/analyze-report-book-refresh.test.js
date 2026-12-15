import { describe, expect, it, vi } from "vitest";

vi.mock("./analyze-book-state.js", () => ({ ensureBookLoaded: vi.fn(async () => {}), getBookReps: () => [] }));

const { createAnalyzeView, refreshReportFromBook } = await import("./views/analyze-loader.js");
const { announceRepertoireChanged } = await import("./repertoire-changes.js");
const { analysisState } = await import("./core/state.js");

// "+ Repertoire" adds the line and goes to Build. Back on Analyze the report's
// "left prep" row must walk the new tree, not keep offering the line just added.
describe("Analyze report after a repertoire change", () => {
  it("repaints once on the next visit, and not without a change", async () => {
    const api = createAnalyzeView({ loadSession: async () => ({}), showPly: vi.fn(), selectNode: vi.fn(), reveal: vi.fn() });
    const view = await api.ensureAnalyzeView();
    const render = vi.spyOn(view, "renderReport").mockImplementation(() => {});
    analysisState.analysis = { moves: [{ ply: 1, uci: "e2e4" }] };

    refreshReportFromBook();
    await Promise.resolve();
    expect(render).not.toHaveBeenCalled();

    announceRepertoireChanged({ repertoireId: "r1" });
    refreshReportFromBook();
    await vi.waitFor(() => expect(render).toHaveBeenCalledWith(analysisState.analysis.moves));

    refreshReportFromBook();
    await Promise.resolve();
    expect(render).toHaveBeenCalledTimes(1);
  });
});
