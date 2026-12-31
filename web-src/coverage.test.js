import { describe, expect, it } from "vitest";
import { prepareCoverageReply } from "./coverage-plan.js";
import { Chess } from "chess.js";
import { buildWalk, coverageTreeKey, runCoverageScan } from "./coverage.js";

function tree(lines) {
  const start = new Chess();
  const nodes = [{ id: "root", depth: 0, parent_id: null, fen: start.fen(), is_enabled: true }];
  for (const line of lines) {
    const chess = new Chess();
    let parent = nodes[0];
    for (const san of line) {
      const own = chess.turn() === "w";
      const move = chess.move(san);
      const uci = move.from + move.to + (move.promotion || "");
      let node = nodes.find((n) => n.parent_id === parent.id && n.uci === uci);
      if (!node) {
        node = { id: `n${nodes.length}`, parent_id: parent.id, depth: parent.depth + 1,
          uci, san, fen: chess.fen(), is_prepared: own, is_enabled: true,
          is_mainline: !nodes.some((n) => n.parent_id === parent.id) };
        nodes.push(node);
      }
      parent = node;
    }
  }
  return nodes;
}
const provider = (predictions) => ({ predictions: async ({ fen }) => predictions(new Chess(fen)) });
const scan = (nodes, options = {}) => runCoverageScan({ nodes, myColor: "white", rating: 1700,
  maxDepth: 3, provider: provider(() => [{ move_uci: "e7e5", probability: 0.75 },
    { move_uci: "e7e6", probability: 0.25 }]), ...options });
function mass(result) {
  expect(result.coveredMass + result.gapMass + result.unknownMass + result.checkmatedMass).toBeCloseTo(1, 10);
}

describe("coverage walk and snapshot identity", () => {
  it("indexes enabled nodes and leaves disabled descendants unreachable", () => {
    const nodes = tree([["e4", "e5", "Nf3"]]);
    nodes[1].is_enabled = false;
    const walk = buildWalk(nodes);
    expect(walk.byId.has(nodes[1].id)).toBe(false);
    expect(walk.byId.has(nodes[2].id)).toBe(true);
    expect(walk.children.get("root")).toBeUndefined();
  });
  it("includes optimistic changes and preparation flags, excludes mastery and annotations", () => {
    const nodes = tree([["e4"]]);
    const key = coverageTreeKey(nodes);
    expect(coverageTreeKey(nodes.map((n) => ({ ...n, mastery: "due", arrows: ["a1a2"] })))).toBe(key);
    expect(coverageTreeKey([...nodes, ...tree([["d4"]]).slice(1)])).not.toBe(key);
    expect(coverageTreeKey(nodes.map((n) => ({ ...n, is_prepared: false })))).not.toBe(key);
  });
});

describe("first-gap coverage", () => {
  it("only credits a branch with an enabled prepared own answer", async () => {
    const result = await scan(tree([["e4", "e5", "Nf3"]]));
    expect(result.coverage).toBe(0.75);
    expect(result.gapMass).toBe(0.25);
    expect(result.gaps[0]).toMatchObject({ moveSan: "e6", kind: "missing_branch", pathSans: ["e4"] });
    expect(result.status).toBeUndefined();
    mass(result);
  });
  it("detects a stored opponent move without an own reply", async () => {
    const result = await scan(tree([["e4", "e5"]]));
    expect(result.coverage).toBe(0);
    expect(result.gaps.find((g) => g.moveSan === "e5").kind).toBe("missing_reply");
    expect(result.gapMass).toBe(1);
    mass(result);
  });
  it("scans opponent leaves instead of declaring no holes", async () => {
    const result = await scan(tree([["e4"]]));
    expect(result.scannedNodes).toBe(1);
    expect(result.totalGapCount).toBe(2);
    expect(result.coverage).toBe(0);
    mass(result);
  });
  it("does not silently turn a missing own policy into coverage", async () => {
    const result = await scan(tree([]));
    expect(result.scannedNodes).toBe(0);
    expect(result.unknownMass).toBe(1);
    expect(result.stopReasons).toContain("no-own-policy");
  });
  it("treats unprepared or disabled own replies as missing", async () => {
    for (const patch of [{ is_prepared: false }, { is_enabled: false }]) {
      const nodes = tree([["e4", "e5", "Nf3"]]);
      Object.assign(nodes[3], patch);
      const result = await scan(nodes);
      expect(result.coverage).toBe(0);
      expect(result.gaps.some((g) => g.kind === "missing_reply")).toBe(true);
    }
  });
  it("rejects illegal stored replies and legal moves paired with the wrong position", async () => {
    for (const patch of [{ uci: "e2e5" }, { fen: new Chess().fen() }]) {
      const nodes = tree([["e4", "e5", "Nf3"]]);
      Object.assign(nodes[3], patch);
      await expect(scan(nodes)).rejects.toThrow(/illegal move|position disagree/);
    }
    const nodes = tree([["e4", "e5", "Nf3"]]);
    nodes[2].fen = new Chess().fen();
    await expect(scan(nodes)).rejects.toThrow(/position disagree/);
  });

  it("splits reach across prepared alternatives and visits the mainline first", async () => {
    const nodes = tree([["e4", "e5", "Nf3"], ["d4", "d5", "c4"]]);
    const result = await scan(nodes);
    expect(result.scannedNodes).toBe(2);
    expect(result.coverage).toBeCloseTo(0.5);
    expect(result.gaps[0]).toMatchObject({ pathSans: ["d4"], moveSan: "e5", impact: 0.25 });
    mass(result);
    const limited = await scan([...nodes].reverse(), { maxNodes: 1 });
    expect(limited.scannedNodes).toBe(1);
    expect(limited.unknownMass).toBeCloseTo(1 / 3);
    expect(limited.gaps[0].pathSans).toEqual(["e4"]);
    mass(limited);
  });

  it("breaks equal impact ties in favor of an existing branch with no prepared reply", async () => {
    const result = await scan(tree([["e4", "e6"]]), {
      provider: provider(() => [{ move_uci: "e7e5", probability: 0.5 }, { move_uci: "e7e6", probability: 0.5 }]),
    });
    expect(result.gaps.map(g => g.kind)).toEqual(["missing_reply", "missing_branch"]);
    mass(result);
  });
  it("multiplies reach over decisions instead of averaging local coverage", async () => {
    const nodes = tree([["e4", "e5", "Nf3", "Nc6", "Bc4"]]);
    const result = await scan(nodes, { maxDepth: 5,
      provider: provider((c) => c.get("f3") ? [{ move_uci: "b8c6", probability: 0.8 },
        { move_uci: "g8f6", probability: 0.2 }] : [{ move_uci: "e7e5", probability: 0.8 },
        { move_uci: "e7e6", probability: 0.2 }]) });
    expect(result.coverage).toBeCloseTo(0.64);
    expect(result.gapMass).toBeCloseTo(0.36);
    mass(result);
  });
  it("retains small gaps and counts gaps omitted by display limit", async () => {
    const nodes = tree([["e4"]]);
    const result = await scan(nodes, { maxGaps: 1,
      provider: provider(() => [{ move_uci: "e7e5", probability: 0.95 }, { move_uci: "e7e6", probability: 0.05 }]) });
    expect(result.totalGapCount).toBe(2);
    expect(result.omittedGapCount).toBe(1);
    expect(result.gapMass).toBe(1);
    mass(result);
  });
  it("keeps incomplete model probability mass unknown", async () => {
    const result = await scan(tree([["e4", "e5", "Nf3"]]), {
      provider: provider(() => [{ move_uci: "e7e5", probability: 0.6 }]),
    });
    expect(result.coverage).toBe(0.6);
    expect(result.unknownMass).toBe(0.4);
    expect(result.stopReasons).toContain("model-mass");
    mass(result);
  });
  it("reports the positions left when the budget runs out as unknown", async () => {
    const nodes = tree([["e4", "e5", "Nf3", "Nc6", "Bc4"]]);
    const result = await scan(nodes, { maxDepth: 5, maxNodes: 1 });
    expect(result.coverage).toBe(0);
    expect(result.unknownMass).toBe(0.75);
    mass(result);
  });
  it("counts a line that is answered until it gets too rare as prepared, at any range", async () => {
    const nodes = tree([["e4", "e5", "Nf3", "Nc6", "Bc4"]]);
    for (const maxDepth of [2, 5, 16]) {
      const result = await scan(nodes, { maxDepth, minReach: 0.8 });
      expect(result).toMatchObject({ coverage: 0.75, gapMass: 0.25, unknownMass: 0, rareMass: maxDepth > 2 ? 0.75 : 0 });
      mass(result);
    }
  });
  it("finds the prepared position when the opponent reaches it by another order of moves", async () => {
    const nodes = tree([["d4", "Nf6", "c4", "e6", "Nc3"], ["d4", "e6", "c4"]]);
    const result = await scan(nodes, { maxDepth: 4, provider: provider((c) => c.moveNumber() === 1
      ? [{ move_uci: "g8f6", probability: 0.5 }, { move_uci: "e7e6", probability: 0.5 }]
      : [{ move_uci: c.get("e6") ? "g8f6" : "e7e6", probability: 1 }]) });
    expect(result).toMatchObject({ coverage: 1, gaps: [] });
  });
  it("uses the same limited frontier when the mainline prediction is cached", async () => {
    const nodes = tree([["e4", "e5", "Nf3"], ["d4"]]);
    const predictions = new Map();
    const read = () => [{ move_uci: "e7e5", probability: 1 }];
    const model = { predictions: read, batch: async (_, { fens }) => fens.map(() => ({ predictions: read() })) };
    const run = () => scan(nodes, { maxDepth: 5, maxNodes: 2, provider: model, predictions });
    const first = await run();
    expect((await run()).gaps).toEqual(first.gaps);
  });

  it("does not cache invalid model output across retries", async () => {
    const nodes = tree([["e4"]]);
    const predictions = new Map();
    await expect(scan(nodes, { predictions, provider: provider(() => [{ move_uci: "e2e4", probability: 1 }]) }))
      .rejects.toThrow(/probability/);
    expect((await scan(nodes, { predictions })).gapMass).toBe(1);
  });
  it("uses relative depth for a reachable branch scope", async () => {
    const nodes = tree([["e4", "e5", "Nf3", "Nc6", "Bc4"]]);
    const result = await scan(nodes, { rootNodeId: nodes[3].id, maxDepth: 2,
      provider: provider(() => [{ move_uci: "b8c6", probability: 1 }]) });
    expect(result.coverage).toBe(1);
    expect(result.rootNodeId).toBe(nodes[3].id);
    nodes[1].is_enabled = false;
    await expect(scan(nodes, { rootNodeId: nodes[3].id })).rejects.toThrow(/disabled/);
  });
  it("accounts for being checkmated without model inference", async () => {
    const nodes = tree([["f3", "e5", "g4", "Qh4#"]]);
    const result = await scan(nodes, { rootNodeId: nodes[4].id,
      provider: { predictions: () => { throw new Error("should not run"); } } });
    expect(result.coverage).toBe(0);
    expect(result.checkmatedMass).toBe(1);
    expect(result.scannedNodes).toBe(0);
  });
  it("rejects illegal, duplicate, nonfinite and overfull distributions", async () => {
    for (const predictions of [
      [{ move_uci: "e2e4", probability: 1 }],
      [{ move_uci: "e7e5", probability: NaN }],
      [{ move_uci: "e7e5", probability: -0.1 }],
      [{ move_uci: "e7e5", probability: 0.6 }, { move_uci: "e7e6", probability: 0.6 }],
      [{ move_uci: "e7e5", probability: 0.3 }, { move_uci: "e7e5", probability: 0.3 }],
    ]) await expect(scan(tree([["e4"]]), { provider: provider(() => predictions) })).rejects.toThrow(/probabilit/);
  });
  it("cancels immediately even when shared inference has not answered", async () => {
    const controller = new AbortController();
    const result = scan(tree([["e4"]]), { signal: controller.signal,
      provider: { predictions: () => new Promise(() => {}) } });
    controller.abort();
    await expect(result).rejects.toMatchObject({ name: "AbortError" });
  });
  it.each([0.6, 0.4])("follows transpositions without duplicating gaps at direct reach %s", async (direct) => {
    const nodes = tree([
      ["d4", "d5", "c4", "e6", "Nc3", "Nf6", "Bg5"],
      ["d4", "e6", "c4", "d5"],
    ]);
    const result = await scan(nodes, {
      maxDepth: 7,
      provider: provider((chess) => {
        if (chess.get("c3")?.type === "n") {
          return [{ move_uci: "g8f6", probability: 0.7 }, { move_uci: "f8e7", probability: 0.3 }];
        }
        if (chess.get("c4")?.type === "p") {
          return chess.get("d5")
            ? [{ move_uci: "e7e6", probability: 1 }]
            : [{ move_uci: "d7d5", probability: 1 }];
        }
        return [{ move_uci: "d7d5", probability: direct }, { move_uci: "e7e6", probability: 1 - direct }];
      }),
    });
    expect(result.coverage).toBeCloseTo(0.7);
    expect(result.gapMass).toBeCloseTo(0.3);
    expect(result.gaps).toHaveLength(1);
    expect(result.gaps[0]).toMatchObject({ moveSan: "Be7", kind: "missing_branch" });
    expect(result.gaps[0].impact).toBeCloseTo(0.3);
    expect(result.gaps[0].reach).toBeCloseTo(1);
    mass(result);
  });
  it("does not borrow transposed replies from descendants of a disabled branch", async () => {
    const nodes = tree([
      ["d4", "d5", "c4", "e6", "Nc3"],
      ["d4", "e6", "c4", "d5"],
    ]);
    const d5Node = nodes.find((n) => n.parent_id === nodes[1].id && n.uci === "d7d5");
    d5Node.is_enabled = false;
    const result = await scan(nodes, {
      maxDepth: 5,
      provider: provider((chess) => {
        if (chess.get("c4")?.type === "p") return [{ move_uci: "d7d5", probability: 1 }];
        return [{ move_uci: "e7e6", probability: 1 }];
      }),
    });
    expect(result.coverage).toBe(0);
    expect(result.gapMass).toBe(1);
    expect(result.gaps[0]).toMatchObject({ moveSan: "d5", kind: "missing_reply" });
    mass(result);
  });

  it("batches frontier opponent predictions and deduplicates transposed positions", async () => {
    const nodes = tree([
      ["d4", "d5", "c4", "e6", "Nc3"],
      ["d4", "e6", "c4", "d5", "Nc3"],
    ]);
    const batchSizes = [];
    const singleCalls = [];
    const readFor = (fen) => {
      const c = new Chess(fen);
      if (c.get("c3")?.type === "n") {
        return [{ move_uci: "g8f6", probability: 0.7 }, { move_uci: "f8e7", probability: 0.3 }];
      }
      if (c.get("c4")?.type === "p") {
        return c.get("d5")
          ? [{ move_uci: "e7e6", probability: 1 }]
          : [{ move_uci: "d7d5", probability: 1 }];
      }
      return [{ move_uci: "d7d5", probability: 0.6 }, { move_uci: "e7e6", probability: 0.4 }];
    };
    const batchProvider = {
      predictions: async ({ fen }) => {
        singleCalls.push(fen);
        return readFor(fen);
      },
      batch: async (type, { fens }) => {
        expect(type).toBe("positionReadBatch");
        batchSizes.push(fens.length);
        return fens.map((fen) => ({ predictions: readFor(fen) }));
      },
    };
    const result = await scan(nodes, { maxDepth: 7, provider: batchProvider });
    // After 1.d4 (single call), the two 2.c4 branches batch together (size 2), and the two
    // transposed 3.Nc3 nodes deduplicate into 1 unique FEN read and 1 merged gap per missing reply.
    expect(batchSizes).toContain(2);
    expect(result.gaps).toHaveLength(2);
    expect(result.gaps.find((g) => g.moveSan === "Nf6").impact).toBeCloseTo(0.7);
    expect(result.gaps.find((g) => g.moveSan === "Be7").impact).toBeCloseTo(0.3);
    mass(result);
  });
});

it("never borrows own or opponent moves from a sibling of the selected branch", async () => {
  const alt = ["d4", "d5", "Nf3", "Nf6"];
  const nodes = tree([["Nf3", "Nf6", "d4", "d5", "c4", "e6", "Nc3"], alt]);
  const opts = { rootNodeId: nodes.at(-1).id, provider: provider(() => [{ move_uci: "e7e6", probability: 1 }]) };
  expect(await scan(nodes, opts)).toMatchObject({ unknownMass: 1, gaps: [] });
  const extended = tree([["Nf3", "Nf6", "d4", "d5", "c4", "e6", "Nc3"], [...alt, "c4"]]);
  const result = await scan(extended, opts);
  expect(result.gaps).toHaveLength(1);
  const [gap] = result.gaps;
  expect(gap.pathSans.slice(0, 5)).toEqual([...alt, "c4"]);
  const preview = await prepareCoverageReply({ build: { nodes: extended, color: "white" }, gap,
    generate: async ({ rootNodeId, build }) => {
      expect(build.nodes.some((n) => n.id === nodes[1].id)).toBe(false);
      return { changes: [{ action: "planned_add", tempId: "new", parentRef: rootNodeId, moveUci: "b1c3" }] };
    } });
  expect(preview.plan.changes[0].parentRef).toBe(extended.at(-1).id);
  expect(preview.plan.changes[1].parentRef).toBe(preview.plan.changes[0].tempId);
});

it("handles an opposing mate identically with or without its edge and rejects stale previews", async () => {
  const nodes = tree([["f3", "e5", "g4", "Qh4#"]]);
  const parent = nodes[3];
  for (const saved of [nodes, nodes.slice(0, -1)]) {
    const result = await scan(saved, { rootNodeId: parent.id, provider: provider(() => [{ move_uci: "d8h4", probability: 1 }]) });
    expect(result).toMatchObject({ gaps: [], coveredMass: 0, checkmatedMass: 1 });
    mass(result);
    await expect(prepareCoverageReply({ build: { nodes: saved }, gap: { nodeId: parent.id, fen: parent.fen, moveUci: "d8h4" } }))
      .rejects.toThrow(/Game over/);
  }
});

it("does not ask for a reply to stalemate", async () => {
  const fen = "7k/5K2/8/6Q1/8/8/8/8 w - - 0 1";
  const result = await scan([{ id: "r", depth: 0, fen }], { myColor: "black", provider: provider(() => [{ move_uci: "g5g6", probability: 1 }]) });
  expect(result).toMatchObject({ coveredMass: 1, checkmatedMass: 0, gaps: [] });
});
