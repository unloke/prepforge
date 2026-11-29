import { describe, expect, it, vi } from "vitest";

// The Atlas scope toggle re-runs paint() with scopeMode "branch". A variable
// shadowing bug (the paint-scope `scoped` nodes list vs the identity block's
// scope availability) threw a TDZ ReferenceError only on that second paint —
// the first paint short-circuits before reading it. This drives both paints.

vi.mock("../atlas-preparation-client.js", () => ({
  startAtlasPreparation: (_input, callbacks) => {
    callbacks.onResult?.({ score: 40, facets: ["Replies", "Reach", "Depth", "Consistency", "Ease"].map((label) => ({ label, value: 40, definition: "" })) });
    return () => {};
  },
}));

function element() {
  const el = { innerHTML: "", attrs: {}, children: {}, listeners: {}, classList: { toggle: () => {} } };
  el.setAttribute = (name, value) => { el.attrs[name] = value; };
  el.addEventListener = (type, fn) => { el.listeners[type] = fn; };
  el.querySelector = (selector) => {
    el.children[selector] ||= element();
    return el.children[selector];
  };
  el.querySelectorAll = (selector) => {
    if (selector !== "[data-atlas-scope]" || !String(el.innerHTML).includes("data-atlas-scope")) return [];
    el.scopeButtons ||= ["all", "branch"].map((mode) => {
      const button = element();
      button.dataset = { atlasScope: mode };
      return button;
    });
    return el.scopeButtons;
  };
  return el;
}

let dialog;
vi.mock("../core/dialog.js", () => ({
  modalDialog: () => { dialog = element(); dialog.open = true; return dialog; },
  openModal: () => () => {},
}));

const { openBuildAtlas } = await import("./build-atlas.js");

const nodes = [
  { id: "r", parent_id: null, ply: 0 },
  { id: "a", parent_id: "r", move_side: "white", ply: 1, move_number: 1, san: "e4" },
  { id: "b", parent_id: "a", move_side: "black", ply: 2, move_number: 1, san: "e5" },
];

describe("Atlas branch scope", () => {
  it("repaints in branch mode without throwing, scoped to the current node", () => {
    const build = { repertoire_id: "r1", revision: 1, name: "KP", color: "white", nodes };
    const buildState = {
      build,
      buildMastery: null,
      buildCurrentNodeId: "a",
      buildNodeById: new Map(nodes.map((n) => [n.id, n])),
    };
    const appState = { sharedToken: null };
    const onTrain = vi.fn();
    expect(() => openBuildAtlas({ appState, buildState, onTrain })).not.toThrow();
    // The scope control offered two choices; simulate the branch paint directly.
    const body = dialog.querySelector(".lineage-body");
    expect(String(body.innerHTML)).toContain('data-atlas-scope="branch"');
    expect(String(body.innerHTML)).toContain("Whole repertoire");
    expect(String(body.innerHTML)).toContain("Current position");
    body.querySelector("[data-atlas-content]").querySelector("[data-atlas-train]").listeners.click();
    expect(onTrain).toHaveBeenLastCalledWith({ branchNodeId: null });
    // Clicking "Current position" re-paints scoped to the branch: the paint that
    // used to die on the shadowed `scoped` binding.
    for (const button of body.querySelectorAll("[data-atlas-scope]")) {
      if (button.dataset.atlasScope === "branch") {
        expect(() => button.listeners.click()).not.toThrow();
      }
    }
    body.querySelector("[data-atlas-content]").querySelector("[data-atlas-train]").listeners.click();
    expect(onTrain).toHaveBeenLastCalledWith({ branchNodeId: "a" });
  });

  it("does not offer the scope control at the root position", () => {
    const build = { repertoire_id: "r1", revision: 1, name: "KP", color: "white", nodes };
    const buildState = { build, buildMastery: null, buildCurrentNodeId: "r", buildNodeById: new Map(nodes.map((n) => [n.id, n])) };
    openBuildAtlas({ appState: { sharedToken: null }, buildState });
    const body = dialog.querySelector(".lineage-body");
    expect(String(body.innerHTML)).not.toContain("data-atlas-scope");
  });
});
