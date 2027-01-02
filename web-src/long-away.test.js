import { afterEach, expect, it, vi } from "vitest";
import { onLongAway } from "./long-away.js";

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

it("refreshes what was open once the tab is back after a long while, not after a glance away", () => {
  vi.useFakeTimers();
  let listen;
  const doc = { visibilityState: "visible", addEventListener: (_name, fn) => { listen = fn; } };
  vi.stubGlobal("document", doc);
  const refresh = vi.fn();
  onLongAway(refresh);
  const away = (minutes) => {
    doc.visibilityState = "hidden"; listen();
    vi.advanceTimersByTime(minutes * 60000);
    doc.visibilityState = "visible"; listen();
  };
  away(5);
  expect(refresh).not.toHaveBeenCalled();
  away(60);
  expect(refresh).toHaveBeenCalledOnce();
});
