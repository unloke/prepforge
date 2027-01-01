// The Train save chip speaks only while progress is on the wire or waiting on
// sign-in: its 4s debounce between answers is the normal state, not news.
import { describe, expect, it } from "vitest";

import { syncChipVariant } from "./sync-chip.js";

describe("training save chip", () => {
  it("says nothing while the debounce waits", () => {
    expect(syncChipVariant("dirty", "training").text).toBe("");
  });

  it("is silent while answers save themselves and names a save waiting on sign-in", () => {
    for (const state of ["saved", "dirty", "syncing"]) expect(syncChipVariant(state, "training").text).toBe("");
    expect(syncChipVariant("blocked", "training").text).toContain("Sign in to save");
  });

  it("names automatic saving while repertoire edits wait to be sent", () => {
    expect(syncChipVariant("dirty", "repertoire").text).toBe("Saving…");
    expect(syncChipVariant("dirty", "repertoire")).toEqual(syncChipVariant("syncing", "repertoire"));
  });
});
