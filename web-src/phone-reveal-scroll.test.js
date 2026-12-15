import { afterEach, describe, expect, it, vi } from "vitest";
import { keepRevealedInView } from "./phone-entry.js";

// Recent analyses fills in after the tap that opens it. The tap's one scroll ran
// on an empty drawer, so the row it then loaded sat under the board bar.
describe("a revealed drawer stays in view while it fills", () => {
  let observers;
  afterEach(() => { vi.useRealTimers(); delete globalThis.ResizeObserver; });
  function install() {
    observers = [];
    globalThis.ResizeObserver = class {
      constructor(cb) { this.cb = cb; this.on = false; observers.push(this); }
      observe() { this.on = true; }
      disconnect() { this.on = false; }
      fire() { if (this.on) this.cb([]); }
    };
  }

  it("scrolls again when the rows land", () => {
    install();
    const target = { open: true, scrollIntoView: vi.fn() };
    keepRevealedInView(target);
    expect(target.scrollIntoView).toHaveBeenCalledTimes(1);
    observers[0].fire();
    expect(target.scrollIntoView).toHaveBeenCalledTimes(2);
    expect(target.scrollIntoView).toHaveBeenLastCalledWith({ block: "nearest" });
  });

  it("stops following once closed or after the window", () => {
    vi.useFakeTimers();
    install();
    const target = { open: true, scrollIntoView: vi.fn() };
    keepRevealedInView(target);
    target.open = false;
    observers[0].fire();
    expect(observers[0].on).toBe(false);
    keepRevealedInView({ open: true, scrollIntoView: vi.fn() });
    vi.advanceTimersByTime(8000);
    expect(observers[1].on).toBe(false);
  });
});
