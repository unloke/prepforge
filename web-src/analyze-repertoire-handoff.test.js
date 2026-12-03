import { describe, expect, it, vi } from "vitest";
import { extractAnalysisLine, formatLineLabel, saveAnalysisLineToRepertoire } from "./analyze-repertoire-handoff.js";

const START = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

// root — e4 — e5 — Nf3 (mainline), plus a variation c5 off e4.
function tree() {
  const root = { id: "root", ply: 0, parent: null, children: [], fenAfter: START, isMainline: true };
  const e4 = { id: "m1", ply: 1, parent: root, children: [], uci: "e2e4", san: "e4", isMainline: true };
  const e5 = { id: "m2", ply: 2, parent: e4, children: [], uci: "e7e5", san: "e5", isMainline: true };
  const nf3 = { id: "m3", ply: 3, parent: e5, children: [], uci: "g1f3", san: "Nf3", isMainline: true };
  const c5 = { id: "v1", ply: -1, parent: e4, children: [], uci: "c7c5", san: "c5", isMainline: false };
  root.children.push(e4); e4.children.push(e5, c5); e5.children.push(nf3);
  const byId = new Map([["root", root], ["m1", e4], ["m2", e5], ["m3", nf3], ["v1", c5]]);
  return { root, byId };
}

const stateAt = (tree, id) => ({ analysisTree: tree, analysisCurrentNodeId: id });

describe("extractAnalysisLine", () => {
  it("walks the root-to-current path, ucis and formatted label", () => {
    const line = extractAnalysisLine(stateAt(tree(), "m3"));
    expect(line.ucis).toEqual(["e2e4", "e7e5", "g1f3"]);
    expect(line.sans).toEqual(["e4", "e5", "Nf3"]);
    expect(line.label).toBe("1. e4 e5 2. Nf3");
  });

  it("takes the mainline's opening at the root, capped by fallbackPlies", () => {
    const line = extractAnalysisLine(stateAt(tree(), "root"));
    expect(line.ucis).toEqual(["e2e4", "e7e5", "g1f3"]);
    const capped = extractAnalysisLine(stateAt(tree(), "root"), { fallbackPlies: 2 });
    expect(capped.ucis).toEqual(["e2e4", "e7e5"]);
  });

  it("takes the mainline to targetPly when one is given", () => {
    const line = extractAnalysisLine(stateAt(tree(), "root"), { targetPly: 2 });
    expect(line.ucis).toEqual(["e2e4", "e7e5"]);
    expect(extractAnalysisLine(stateAt(tree(), "m1"), { targetPly: 3 }).ucis).toEqual(["e2e4", "e7e5", "g1f3"]);
  });

  it("refuses a custom start position and an empty tree", () => {
    const custom = tree();
    custom.root.fenAfter = "r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3";
    expect(extractAnalysisLine(stateAt(custom, "m1"))).toBeNull();
    const bare = { root: { id: "root", ply: 0, parent: null, children: [], fenAfter: START }, byId: new Map() };
    bare.byId.set("root", bare.root);
    expect(extractAnalysisLine(stateAt(bare, "root"))).toBeNull();
    expect(extractAnalysisLine({ analysisTree: null })).toBeNull();
  });

  it("formats pairs with numbered white moves", () => {
    expect(formatLineLabel(["e4", "c5", "Nf3", "d6"])).toBe("1. e4 c5 2. Nf3 d6");
  });
});

function saveDeps(overrides = {}) {
  const nodes = [
    { id: "root", parent_id: null, depth: 0, uci: null, fen: START },
    { id: "n1", parent_id: "root", depth: 1, uci: "e2e4", fen: "fen-after-e4", is_enabled: true },
  ];
  const build = { repertoire_id: "r1", name: "Sicilian", color: "black", nodes };
  const calls = { queued: [], statuses: [] };
  const deps = {
    api: vi.fn(async (url) => {
      if (url === "/api/repertoires") return { repertoires: [{ id: "r1", name: "Sicilian", color: "black", is_active: true }] };
      if (url === "/api/scout/trees") return { repertoires: [{ id: "r1", color: "black", nodes }] };
      throw new Error(url);
    }),
    showInputModal: vi.fn(async () => ({ repertoire: "r1" })),
    createRepertoirePrompt: vi.fn(async () => ({ repertoire_id: "r-new" })),
    editRepertoire: vi.fn(async () => {}),
    defaultRepertoireNameFromPgn: () => "Game name",
    boardAfterMove: vi.fn(async (fen, uci) => ({ move: { san: uci, side_to_move: "white" }, board: { fen: `fen-${uci}` } })),
    buildProvisionalNode: vi.fn((parent, uci, after) => ({
      id: `tmp-${uci}`, parent_id: parent.id, uci, fen: after.board.fen, depth: (parent.depth || 0) + 1,
    })),
    hardFlushBuild: vi.fn(async () => {}),
    selectBuildNode: vi.fn(async () => {}),
    resolveBuildId: (id) => id,
    queueBuildAdd: vi.fn((node) => { calls.queued.push(node.uci); }),
    getBuildState: () => build,
    switchView: vi.fn(),
    setStatus: vi.fn((msg) => calls.statuses.push(msg)),
    setStatusError: vi.fn(),
    ...overrides,
  };
  return { deps, build, nodes, calls };
}

const LINE = { ucis: ["e2e4", "c7c5", "g1f3"], sans: ["e4", "c5", "Nf3"], label: "1. e4 c5 2. Nf3" };

describe("saveAnalysisLineToRepertoire", () => {
  it("appends only the missing suffix and opens Build at its end", async () => {
    const { deps, calls } = saveDeps();
    const result = await saveAnalysisLineToRepertoire({ line: LINE, deps });
    expect(result).toBe(true);
    // e2e4 is already in the tree; only c5 and Nf3 are queued.
    expect(calls.queued).toEqual(["c7c5", "g1f3"]);
    expect(deps.hardFlushBuild).toHaveBeenCalledOnce();
    expect(deps.selectBuildNode).toHaveBeenCalledWith("tmp-g1f3");
    expect(deps.switchView).toHaveBeenCalledWith("build");
    expect(calls.statuses.at(-1)).toBe("Added line to “Sicilian”");
  });

  it("reports a line the tree already has without writing", async () => {
    const { deps, nodes, calls } = saveDeps();
    nodes.push({ id: "n2", parent_id: "n1", depth: 2, uci: "c7c5", fen: "f", is_enabled: true });
    nodes.push({ id: "n3", parent_id: "n2", depth: 3, uci: "g1f3", fen: "f", is_enabled: true });
    const result = await saveAnalysisLineToRepertoire({ line: LINE, deps });
    expect(result).toBe(true);
    expect(calls.queued).toEqual([]);
    expect(deps.selectBuildNode).toHaveBeenCalledWith("n3");
    expect(calls.statuses.at(-1)).toBe("Already in “Sicilian”");
  });

  it("asks before branching from a move of yours, and writes nothing when declined", async () => {
    // The tree answers e4 with e5 already; the line's c5 is a second black move.
    const { deps, nodes, calls } = saveDeps({ showInputModal: vi.fn()
      .mockResolvedValueOnce({ repertoire: "r1" })
      .mockResolvedValueOnce(null) });
    nodes.push({ id: "n2", parent_id: "n1", depth: 2, uci: "e7e5", fen: "f", is_enabled: true });
    const result = await saveAnalysisLineToRepertoire({ line: LINE, deps });
    expect(result).toBeNull();
    expect(calls.queued).toEqual([]);
    expect(deps.showInputModal).toHaveBeenCalledTimes(2);
    expect(deps.showInputModal.mock.calls[1][0].title).toBe("Add as an alternative move?");
  });

  it("writes the alternative when confirmed", async () => {
    const { deps, nodes, calls } = saveDeps({ showInputModal: vi.fn()
      .mockResolvedValueOnce({ repertoire: "r1" })
      .mockResolvedValueOnce({ confirmed: true }) });
    nodes.push({ id: "n2", parent_id: "n1", depth: 2, uci: "e7e5", fen: "f", is_enabled: true });
    const result = await saveAnalysisLineToRepertoire({ line: LINE, deps });
    expect(result).toBe(true);
    expect(calls.queued).toEqual(["c7c5", "g1f3"]);
    expect(deps.showInputModal).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["appears after the picker opens", null],
    ["changes after the first confirmation", "e7e6"],
  ])("checks the loaded repertoire when the existing reply %s", async (_, oldReply) => {
    const showInputModal = vi.fn()
      .mockResolvedValueOnce({ repertoire: "r1" })
      .mockResolvedValue(null);
    if (oldReply) showInputModal.mockResolvedValueOnce({ confirmed: true });
    const { deps, build, nodes, calls } = saveDeps({ showInputModal });
    const reply = (uci) => ({ id: "n2", parent_id: "n1", depth: 2, uci, fen: "f", is_enabled: true });
    if (oldReply) nodes.push(reply(oldReply));
    deps.editRepertoire.mockImplementation(async () => {
      build.nodes = [...nodes.slice(0, 2), reply("e7e5")];
    });

    expect(await saveAnalysisLineToRepertoire({ line: LINE, deps })).toBeNull();
    expect(showInputModal).toHaveBeenCalledTimes(oldReply ? 3 : 2);
    expect(showInputModal.mock.lastCall[0]).toMatchObject({
      title: "Add as an alternative move?",
      fields: [expect.objectContaining({ label: expect.stringContaining("e5") })],
    });
    expect(calls.queued).toEqual([]);
    expect(deps.hardFlushBuild).not.toHaveBeenCalled();
  });

  it("creates a new repertoire when the picker says so", async () => {
    const { deps } = saveDeps({ showInputModal: vi.fn(async () => ({ repertoire: "__new__" })) });
    deps.getBuildState = () => ({ repertoire_id: "r-new", name: "Game name", color: "white", nodes: [{ id: "root", parent_id: null, depth: 0, uci: null, fen: START }] });
    const result = await saveAnalysisLineToRepertoire({ line: LINE, pgn: "[White \"a\"]", deps });
    expect(result).toBe(true);
    expect(deps.createRepertoirePrompt).toHaveBeenCalledWith(expect.objectContaining({ title: "New repertoire", openAfter: false }));
    expect(deps.editRepertoire).toHaveBeenCalledWith("r-new");
  });

  it("pre-selects the preferred repertoire when it is in the list", async () => {
    const { deps } = saveDeps();
    await saveAnalysisLineToRepertoire({ line: LINE, preferredRepId: "r1", deps });
    const picker = deps.showInputModal.mock.calls[0][0];
    expect(picker.title).toBe("Add line to repertoire");
    const field = picker.fields.find((f) => f.name === "repertoire");
    expect(field.default).toBe("r1");
    expect(field.options.at(-1)).toEqual({ value: "__new__", label: "Create new repertoire…" });
  });

  it("does nothing when the picker is cancelled", async () => {
    const { deps } = saveDeps({ showInputModal: vi.fn(async () => null) });
    expect(await saveAnalysisLineToRepertoire({ line: LINE, deps })).toBeNull();
    expect(deps.editRepertoire).not.toHaveBeenCalled();
  });
});
