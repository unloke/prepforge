import { describe, expect, it } from "vitest";
import { opponentModelsHtml } from "./settings-opponent.js";

describe("Settings opponent models", () => {
  it("shows an empty state when nothing is kept", () => {
    expect(String(opponentModelsHtml())).toContain("Nothing downloaded yet");
  });

  it("lists the base model and each opponent with a delete each", () => {
    const markup = String(opponentModelsHtml({
      weights: [{ key: "opponent-policy-fp16-abc.bin", bytes: 10_193_920 }],
      twins: [
        { key: "maia3-5m|alice|all", username: "alice", speed: "all", gameCount: 120, bytes: 2_700_000, createdAt: 0 },
        { key: "maia3-5m|bob|blitz", username: "bob", speed: "blitz", gameCount: 90, bytes: 2_700_000, createdAt: 0 },
      ],
    }));
    expect(markup).toContain("Base model");
    expect(markup).toContain("10 MB");
    expect(markup).toContain('data-opp-weights="opponent-policy-fp16-abc.bin"');
    expect(markup).toContain('data-opp-twin="maia3-5m|alice|all"');
    expect(markup).toContain("blitz · 90 games");
    expect(markup).toContain("Delete all 2");
  });
});
