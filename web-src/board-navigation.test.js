import { describe, it, expect, vi } from "vitest";
import { stepSmallBoard, typedSquare } from "./board-navigation.js";

describe("typedSquare (keyboard square selection)", () => {
  it("completes a square from a file letter then a rank digit", () => {
    const first = typedSquare(null, "e");
    expect(first).toEqual({ pending: "e", square: null, handled: true });
    expect(typedSquare(first.pending, "4")).toEqual({ pending: null, square: "e4", handled: true });
  });

  it("restarts on a new file letter and leaves Shift+letters (F flips) to the app", () => {
    expect(typedSquare("g", "c")).toEqual({ pending: "c", square: null, handled: true });
    expect(typedSquare(null, "F").handled).toBe(false);
  });

  it("leaves arrow keys and other keys to the app (move navigation)", () => {
    for (const key of ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Enter", " ", "9", "x"]) {
      expect(typedSquare("e", key).handled).toBe(false);
      expect(typedSquare("e", key).square).toBe(null);
    }
  });

  it("ignores a rank digit with no pending file", () => {
    expect(typedSquare(null, "4")).toEqual({ pending: null, square: null, handled: false });
  });
});

describe("stepSmallBoard (Games and Scout)", () => {
  it("presses the step button on screen, and leaves a used key alone", () => {
    const hidden = { offsetParent: null, click: vi.fn() }, shown = { offsetParent: {}, click: vi.fn() };
    const root = { querySelectorAll: vi.fn(() => [hidden, shown]) };
    const key = (over) => ({ key: "ArrowLeft", defaultPrevented: false, preventDefault: vi.fn(), ...over });
    expect(stepSmallBoard(key(), root, false)).toBe(true);
    expect(root.querySelectorAll).toHaveBeenCalledWith('[data-ft-step="-1"]');
    expect(shown.click).toHaveBeenCalledOnce();
    expect(hidden.click).not.toHaveBeenCalled();
    expect(stepSmallBoard(key({ defaultPrevented: true }), root, false)).toBe(false);
    expect(stepSmallBoard(key({ key: "a" }), root, false)).toBe(false);
  });
});
