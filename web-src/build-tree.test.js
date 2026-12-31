import { expect, it } from "vitest";
import { getBuildTree, indexBuildNodes, indexTree, invalidateBuildTree, mainlineFrom, summarizeBuild } from "./build-tree.js";

it("fills each node's fen and fen_before from the one position the server sends", () => {
  const nodes = [
    { id: "root", fen_after: "root-fen" },
    { id: "child", parent_id: "root", fen_after: "child-fen" },
    { id: "local", parent_id: "child", fen: "local-fen", fen_before: "child-fen", fen_after: "local-fen" },
  ];
  indexBuildNodes(nodes);
  expect(nodes.map((n) => [n.fen, n.fen_before])).toEqual([
    ["root-fen", null], ["child-fen", "root-fen"], ["local-fen", "child-fen"],
  ]);
  expect(nodes[1].fen_before).toBe(nodes[0].fen);
  expect(nodes[1].fen).toBe(nodes[1].fen_after);
});

it("indexes the original nodes and shares only empty lists and equal strings", () => {
  const root = { id: "root", fen: "root-fen", fen_before: null, fen_after: "root-fen", arrows: [], circles: [], tags: [] };
  const tags = ["study"];
  const child = { id: "child", parent_id: "root", fen: "child-fen", fen_before: "root-fen", tags, arrows: [] };
  const custom = { id: "custom", parent_id: "child", fen: "custom-fen", fen_before: "other-fen", fen_after: "also-other-fen" };
  const nodes = [root, child, custom];
  const original = structuredClone(nodes);
  const byId = indexBuildNodes(nodes);
  expect(nodes).toEqual(original);
  expect(byId.get("root")).toBe(root);
  expect(byId.get("child")).toBe(child);
  expect(child.arrows).toBe(root.arrows);
  expect(root.circles).toBe(root.tags);
  expect(Object.isFrozen(root.tags)).toBe(true);
  expect(child.tags).toBe(tags);
  child.arrows = [{ from: "e2", to: "e4" }];
  expect(root.arrows).toEqual([]);
});

it("keeps move metadata, optional fields, and annotations intact while indexing repeated strings", () => {
  const original = [
    { id: "root", depth: 0, san: null, uci: null },
    { id: "a", parent_id: "root", san: "e4", uci: "e2e4", source: "manual",
      move_side: "white", side_to_move: "black", comment: "註解" },
    { id: "b", parent_id: "a", san: "e5", uci: "e7e5", source: "imported_pgn",
      move_side: "black", side_to_move: "white", circles: ["e5"] },
    { id: "c", parent_id: "b", san: "e4", uci: "e2e4", source: "manual",
      move_side: "white", side_to_move: "black", comment: "" },
    ...Array.from({ length: 1024 }, (_, i) => ({
      id: `extra-${i}`, parent_id: "c", san: "c6", uci: "c7c6", source: "manual",
      move_side: "black", side_to_move: "white",
    })),
  ].map((node) => ({
    ...node,
    fen: `fen-${node.id}`,
    fen_before: node.parent_id ? `fen-${node.parent_id}` : null,
    fen_after: `fen-${node.id}`,
  }));
  const nodes = JSON.parse(JSON.stringify(original));
  const indexed = indexBuildNodes(nodes);
  expect(nodes).toStrictEqual(original);
  expect(indexed.size).toBe(nodes.length);
  expect(indexed.get("c")).toBe(nodes[3]);
  nodes[1].source = "imported_pgn";
  expect(nodes[3].source).toBe("manual");
});

it("reuses the ordered child index until the loaded tree changes", () => {
  const root = { id: "root", parent_id: null, depth: 0 };
  const a = { id: "a", parent_id: root.id };
  const b = { id: "b", parent_id: root.id, is_mainline: true };
  const build = { nodes: [root, a, b], revision: 1 };
  const initial = getBuildTree(build);
  expect(initial.root).toBe(root);
  expect(initial.children.get(root.id)).toEqual([b, a]);
  expect(getBuildTree(build)).toBe(initial);

  const c = { id: "c", parent_id: a.id };
  build.nodes.push(c);
  expect(getBuildTree(build).children.get(a.id)).toEqual([c]);
  c.parent_id = b.id;
  invalidateBuildTree(build);
  expect(getBuildTree(build).children.get(b.id)).toEqual([c]);

  build.nodes = [root, a, { ...b, is_mainline: false }, c];
  expect(getBuildTree(build).children.get(root.id).map(({ id }) => id)).toEqual(["a", "b"]);
});

it("puts mainline siblings first without reordering nodes within either group", () => {
  const a = { id: "a", parent_id: "root" };
  const b = { id: "b", parent_id: "root", is_mainline: true };
  const c = { id: "c", parent_id: "root", is_mainline: false };
  const d = { id: "d", parent_id: "root", is_mainline: true };
  const reply = { id: "reply", parent_id: "a", is_mainline: true };
  const nodes = [a, reply, b, c, d];
  const children = indexTree(nodes);
  expect(children.get("root")).toEqual([b, d, a, c]);
  expect(children.get("a")).toEqual([reply]);
  expect(nodes).toEqual([a, reply, b, c, d]);
});

it("counts a deep tree without recursing through its ancestors", () => {
  const nodes = Array.from({ length: 20_001 }, (_, depth) => ({
    id: String(depth), depth, parent_id: depth ? String(depth - 1) : null,
    move_side: depth % 2 === 0 ? "black" : "white",
  })).reverse();
  expect(summarizeBuild({ nodes, color: "white" })).toEqual({ moves: 20_000, lines: 1, train: 10_000 });
  nodes.at(-5).is_enabled = false;
  expect(summarizeBuild({ nodes, color: "white" })).toEqual({ moves: 20_000, lines: 1, train: 2 });
});

it("finds the main line that runs on from a position", () => {
  const build = {
    revision: 1,
    nodes: [
      { id: "r", depth: 0, parent_id: null },
      { id: "a", parent_id: "r", is_mainline: true },
      { id: "side", parent_id: "a", is_mainline: false },
      { id: "b", parent_id: "a", is_mainline: true },
      { id: "c", parent_id: "b", is_mainline: true },
      { id: "off", parent_id: "c", is_mainline: true, is_enabled: false },
      { id: "s1", parent_id: "side", is_mainline: true },
    ],
  };
  const ids = (from) => mainlineFrom(build, from).map((node) => node.id);
  expect(ids("r")).toEqual(["a", "b", "c"]);
  expect(ids("b")).toEqual(["c"]);
  expect(ids("c")).toEqual([]);
  // From a sideline it follows that line, not the trunk.
  expect(ids("side")).toEqual(["s1"]);
});

it("goes on with the next move where the main one is switched off", () => {
  const build = { nodes: [
    { id: "r", parent_id: null }, { id: "main", parent_id: "r", is_mainline: true, is_enabled: false },
    { id: "b", parent_id: "r", order: 1 }, { id: "c", parent_id: "r", order: 2 }, { id: "b1", parent_id: "b", is_mainline: true },
  ] };
  expect(mainlineFrom(build, "r").map((node) => node.id)).toEqual(["b", "b1"]);
});

it("keeps the stored order of replies, the main one first and an unsaved one last", () => {
  const at = (id, extra) => ({ id, parent_id: "root", ...extra });
  const order = (...children) => indexTree([{ id: "root", parent_id: null }, ...children]).get("root").map((n) => n.id);
  // A restored or changed move arrives at the end of the list.
  expect(order(at("tmp-1"), at("c", { order: 2 }), at("b", { order: 1 }), at("a"))).toEqual(["a", "b", "c", "tmp-1"]);
  expect(order(at("a"), at("b", { order: 1 }), at("c", { order: 2, is_mainline: true }))).toEqual(["c", "a", "b"]);
});
