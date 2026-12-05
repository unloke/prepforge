import { afterEach, describe, expect, it, vi } from "vitest";
import { settleOverlay, snapshotOverlay } from "./mark-motion.js";

function mark(cls, d) {
  const el = {
    attrs: { class: cls, d },
    classList: { _s: new Set(cls.split(" ")), contains(c) { return this._s.has(c); }, add(c) { this._s.add(c); } },
    getAttribute(k) { return this.attrs[k] ?? null; },
    animate: vi.fn(() => ({})),
    remove: vi.fn(),
  };
  return el;
}

function overlay(children) {
  return {
    children,
    dataset: {},
    firstChild: null,
    querySelectorAll: () => children,
    insertBefore(el) { children.unshift(el); },
  };
}

describe("board marks travel with the position", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("fades out a mark that is gone and draws in a new one after the slide", () => {
    vi.stubGlobal("getComputedStyle", () => ({ opacity: "0.7" }));
    vi.stubGlobal("matchMedia", () => ({ matches: false }));
    const old = mark("annot-arrow annot-better", "M1");
    const kept = mark("annot-arrow annot-engine", "M2");
    const ov = overlay([old, kept]);
    const before = snapshotOverlay(ov);
    const added = mark("annot-arrow annot-engine", "M3");
    ov.children.splice(0, ov.children.length, kept, added);
    ov.dataset.settleAt = String(performance.now() + 140);
    settleOverlay(ov, before);
    expect(kept.animate).not.toHaveBeenCalled();
    expect(added.animate).toHaveBeenCalledTimes(1);
    expect(added.animate.mock.calls[0][1].delay).toBeGreaterThan(0);
    expect(old.classList.contains("is-leaving")).toBe(true);
    expect(old.animate).toHaveBeenCalledTimes(1);
  });
  it("leaves the user's own arrows to the drawing gesture", () => {
    vi.stubGlobal("matchMedia", () => ({ matches: false }));
    const ov = overlay([]);
    const before = snapshotOverlay(ov);
    const user = mark("annot-arrow annot-user brush-g", "M4");
    ov.children.push(user);
    settleOverlay(ov, before);
    expect(user.animate).not.toHaveBeenCalled();
  });
});
