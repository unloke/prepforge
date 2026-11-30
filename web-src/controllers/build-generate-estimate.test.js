import { describe, expect, it } from "vitest";
import { createGenerateEstimator, generateEstimateText } from "./build-generate-estimate.js";

const options = { plyDepth: 3, userToMove: true, minBranchReach: 0.05 };

describe("Generate new-move estimate", () => {
  it("counts the forced mainline when the reach cutoff excludes additional branches", () => {
    const estimate = createGenerateEstimator([], "root");
    expect(estimate({ ...options, plyDepth: 11, minBranchReach: 1 })).toEqual({ low: 11, high: 11 });
  });

  it("returns zero when the only requested move is already prepared", () => {
    const estimate = createGenerateEstimator([{ id: "e4", parent_id: "root", is_prepared: true }], "root");
    expect(generateEstimateText(estimate({ ...options, plyDepth: 1 }))).toBe("0");
  });

  it("counts the full continuation of each prepared line even at the highest cutoff", () => {
    const nodes = [
      { id: "d4", parent_id: "root", is_prepared: true, is_mainline: true },
      { id: "c4", parent_id: "root", is_prepared: true },
    ];
    const estimate = createGenerateEstimator(nodes, "root");
    expect(estimate({ ...options, minBranchReach: 1 })).toEqual({ low: 4, high: 4 });
    expect(estimate({ ...options, plyDepth: 11, minBranchReach: 1 })).toEqual({ low: 20, high: 20 });
  });

  it("leaves room for an unobserved reply even when neither profile predicts it", () => {
    const nodes = [
      { id: "nf6", parent_id: "root", is_mainline: true, maia_probability: 0.4 },
      { id: "c4", parent_id: "nf6", is_prepared: true },
    ];
    const estimate = createGenerateEstimator(nodes, "root");
    expect(estimate({ plyDepth: 2, userToMove: false, minBranchReach: 0.59 })).toEqual({ low: 0, high: 2 });
  });

  it("counts missing mainline moves even if another branch is fully prepared", () => {
    const nodes = [
      { id: "d4", parent_id: "root", is_mainline: true, is_prepared: true },
      { id: "nf6", parent_id: "d4", is_mainline: true, source: "imported_pgn", maia_probability: 1 },
      { id: "c4", parent_id: "root", is_prepared: true },
    ];
    for (let i = 0; i < 6; i++) {
      nodes.push({ id: `reply-${i}`, parent_id: "c4", source: "manual", maia_probability: 1 / 6 });
      nodes.push({ id: `answer-${i}`, parent_id: `reply-${i}`, is_prepared: true });
    }
    expect(createGenerateEstimator(nodes, "root")(options)).toEqual({ low: 1, high: 1 });
  });

  it("skips disabled and unrelated branches", () => {
    const nodes = [
      { id: "root" },
      { id: "disabled", parent_id: "root", is_prepared: true, is_enabled: false },
      { id: "child", parent_id: "disabled", is_mainline: true },
      { id: "sibling", parent_id: "other", is_prepared: true },
    ];
    const estimate = createGenerateEstimator(nodes, "root");
    expect(estimate(options)).toEqual(createGenerateEstimator([], "root")(options));
  });

  it("responds to depth and cumulative reach", () => {
    const estimate = createGenerateEstimator([], "root");
    const broad = { plyDepth: 20, userToMove: false, minBranchReach: 0.001 };
    expect(estimate(broad).high).toBeGreaterThan(2000);
    expect(estimate({ ...broad, minBranchReach: 0.05 }).high).toBeLessThan(estimate(broad).high);
    expect(estimate({ ...broad, plyDepth: 6 }).high).toBeLessThan(estimate(broad).high);
  });
});
