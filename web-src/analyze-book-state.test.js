import { beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.fn();
vi.mock("./core/api.js", () => ({
  api: (...args) => api(...args), currentOwnerId: () => "owner", postJson: vi.fn(), setStatus: vi.fn(), setStatusError: vi.fn(),
}));

const { ensureBookLoaded, getBookReps } = await import("./analyze-book-state.js");
const { announceRepertoireChanged } = await import("./repertoire-changes.js");
const { appState } = await import("./core/state.js");

const START_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
const tree = (id, moves) => ({
  repertoire_id: id, name: `${id} prep`, color: "white", root_fen: START_FEN,
  nodes: [{ id: `${id}-root`, parent_id: null, fen: START_FEN }, ...moves.map(([nid, uci]) => ({ id: nid, parent_id: `${id}-root`, san: uci, uci }))],
});

// The slim book read: one request for every active tree.
function serve(trees) {
  api.mockImplementation(async (path) => {
    if (path !== "/api/analyze/book") throw new Error(`unexpected ${path}`);
    return { repertoires: Object.values(trees).map((t) => ({ id: t.repertoire_id, name: t.name, color: t.color, root_fen: t.root_fen, nodes: t.nodes })) };
  });
}

describe("Analyze's book after a repertoire change", () => {
  beforeEach(() => {
    appState.signedIn = true;
    appState.pendingRepDeletes = new Set();
    announceRepertoireChanged({ repertoireId: "any" });
    api.mockReset();
  });

  it("swaps in the hydrated repertoire's tree without refetching the others", async () => {
    serve({ a: tree("a", [["a1", "e2e4"]]), b: tree("b", [["b1", "d2d4"]]) });
    await ensureBookLoaded();
    expect(api).toHaveBeenCalledTimes(1);
    const [, before] = getBookReps();
    announceRepertoireChanged({ repertoireId: "a", tree: tree("a", [["a1", "e2e4"], ["a2", "c2c4"]]) });
    await ensureBookLoaded();
    expect(api).toHaveBeenCalledTimes(1);
    const [a, b] = getBookReps();
    expect([...a.children.keys()]).toEqual(["a-root|e2e4", "a-root|c2c4"]);
    expect(a.rootFen).toBe(START_FEN);
    expect(b).toBe(before);
  });

  it("drops the copy for a repertoire the book does not hold, or a change with no tree", async () => {
    serve({ a: tree("a", [["a1", "e2e4"]]) });
    await ensureBookLoaded();
    announceRepertoireChanged({ repertoireId: "new", tree: tree("new", [["n1", "g1f3"]]) });
    expect(getBookReps()).toEqual([]);
    await ensureBookLoaded();
    expect(api).toHaveBeenCalledTimes(2);
    announceRepertoireChanged({ repertoireId: "a" });
    expect(getBookReps()).toEqual([]);
  });

  it("revalidates grants after another account revokes a share", async () => {
    serve({ a: tree("a", [["a1", "e2e4"]]) });
    await ensureBookLoaded();
    expect(getBookReps()).toHaveLength(1);
    serve({});
    await ensureBookLoaded(true);
    expect(getBookReps()).toEqual([]);
  });

  it("leaves a book that was never loaded to load on the next Analyze look", async () => {
    serve({ a: tree("a", [["a1", "e2e4"]]) });
    announceRepertoireChanged({ repertoireId: "a", tree: tree("a", [["a1", "e2e4"]]) });
    expect(getBookReps()).toEqual([]);
    await ensureBookLoaded();
    expect(api).toHaveBeenCalledTimes(1);
    expect(getBookReps()).toHaveLength(1);
  });
});
