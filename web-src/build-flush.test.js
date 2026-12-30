// A Build autosave asks for the changes after its tree's revision and patches
// them in, instead of downloading and re-rendering the whole tree.
import { beforeEach, describe, expect, it, vi } from "vitest";

const reloads = [];
vi.mock("./build-entry.js", () => ({ reloadOpenBuildTree: vi.fn(async () => { reloads.push(1); return true; }) }));
vi.mock("./build-write.js", () => ({ postBuildWrite: vi.fn() }));

import { NO_TREE_SINCE, applyFlushReply, flushSince } from "./build-flush.js";
import { buildState } from "./core/state.js";

const tree = () => ({
  repertoire_id: "rep", revision: 7, role: "owner", name: "KP", nodes_total: 3,
  nodes: [
    { id: "root", parent_id: null },
    { id: "e4", parent_id: "root", uci: "e2e4" },
    { id: "tmp-1", parent_id: "e4", uci: "e7e5" },
  ],
});

beforeEach(() => {
  reloads.length = 0;
  buildState.build = tree();
  buildState.buildCurrentNodeId = "tmp-1";
});

describe("flushSince", () => {
  it("is the open tree's revision", () => {
    expect(flushSince("rep")).toBe(7);
  });

  it("asks for no tree for a repertoire this tab is not showing", () => {
    expect(flushSince("other")).toBe(NO_TREE_SINCE);
    buildState.build = { ...tree(), optimistic: true };
    expect(flushSince("rep")).toBe(NO_TREE_SINCE);
    buildState.build = null;
    expect(flushSince("rep")).toBe(NO_TREE_SINCE);
  });
});

describe("applyFlushReply", () => {
  it("patches a delta in and keeps an unsynced selection for hydrate to resolve", async () => {
    const hydrate = vi.fn();
    await applyFlushReply({ revision: 8, role: "owner", nodes: [{ id: "e5", parent_id: "e4", uci: "e7e5" }],
      removed: [], id_map: { "tmp-1": "e5" } }, hydrate);
    const [payload, selection] = hydrate.mock.calls[0];
    expect(payload.revision).toBe(8);
    expect(payload.repertoire_id).toBe("rep");
    expect(payload.nodes.map((node) => node.id)).toEqual(["root", "e4", "e5"]);
    expect(selection).toBe("tmp-1");
  });

  it("re-hydrates a whole payload as before", async () => {
    const hydrate = vi.fn();
    const full = { ...tree(), revision: 8 };
    await applyFlushReply(full, hydrate);
    expect(hydrate).toHaveBeenCalledWith(full, "tmp-1");
  });

  it("re-reads the tree when the log no longer reaches back or the role changed", async () => {
    const hydrate = vi.fn();
    await applyFlushReply({ revision: 120, role: "owner", reset: true }, hydrate);
    await applyFlushReply({ revision: 8, role: "view", nodes: [], removed: [] }, hydrate);
    expect(hydrate).not.toHaveBeenCalled();
    expect(reloads).toHaveLength(2);
  });
});
