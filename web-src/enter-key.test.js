import { describe, expect, it } from "vitest";
import { isSubmitEnter } from "./enter-key.js";

describe("Enter in a text field", () => {
  it("submits, but never while it picks characters in an input method", () => {
    expect(isSubmitEnter({ key: "Enter", isComposing: false, keyCode: 13 })).toBe(true);
    expect(isSubmitEnter({ key: "Enter", isComposing: true, keyCode: 13 })).toBe(false); // Chrome on macOS
    expect(isSubmitEnter({ key: "Enter", isComposing: false, keyCode: 229 })).toBe(false); // Safari
    expect(isSubmitEnter({ key: "a", isComposing: false, keyCode: 65 })).toBe(false);
  });
});
