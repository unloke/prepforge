import { expect, it } from "vitest";
import { buildNodeAt, buildNodePath } from "./build-path.js";

const nodes = [
  { id: "r", parent_id: null, uci: null },
  { id: "a", parent_id: "r", uci: "e2e4" },
  { id: "b", parent_id: "a", uci: "e7e5" },
  { id: "c", parent_id: "a", uci: "c7c5" },
  { id: "tmp-1", parent_id: "c", uci: "g1f3" },
];
const byId = new Map(nodes.map((node) => [node.id, node]));

it("names a position by its moves and finds it again, unsaved moves included", () => {
  expect(buildNodePath(byId, "r")).toBeNull();
  for (const [id, path] of [["b", "e2e4-e7e5"], ["tmp-1", "e2e4-c7c5-g1f3"]]) {
    expect(buildNodePath(byId, id)).toBe(path);
    expect(buildNodeAt(nodes, path)).toBe(id);
  }
});

it("a line that was cut short opens where it was cut", () => {
  expect(buildNodeAt(nodes, "e2e4-c7c5-g1f3-d7d6")).toBe("tmp-1");
  expect(buildNodeAt(nodes, "d2d4-d7d5")).toBeNull();
  expect(buildNodeAt(nodes, null)).toBeNull();
});
