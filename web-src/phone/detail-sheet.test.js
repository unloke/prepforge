// The phone's Back lowers a raised detail sheet; the page under it does not move.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { bindDetailSheet, lowerSheetOnBack, openDetailSheet } from "./detail-sheet.js";

const GAMES = "https://app.test/#/games";
let win, panel, entries, routed;

function at(href, state) {
  win.location.href = href;
  if (!lowerSheetOnBack(state)) routed();
}

beforeEach(() => {
  win = {};
  entries = [{ state: null, href: GAMES }];
  win.location = { href: GAMES };
  win.matchMedia = () => ({ matches: true });
  win.history = {
    get state() { return entries.at(-1).state; },
    pushState: (state) => entries.push({ state, href: win.location.href }),
    back: () => { entries.pop(); at(entries.at(-1).href, entries.at(-1).state); },
  };
  panel = Object.assign(new EventTarget(), { dataset: { replayPanel: "games" }, checkVisibility: () => true });
  vi.stubGlobal("history", win.history);
  vi.stubGlobal("location", win.location);
  vi.stubGlobal("matchMedia", win.matchMedia);
  vi.stubGlobal("document", Object.assign(new EventTarget(), { querySelectorAll: () => (panel.dataset.detailOpen ? [panel] : []) }));
  routed = vi.fn();
  bindDetailSheet(panel, ".focus-pane");
  openDetailSheet(panel, win);
});
afterEach(() => vi.unstubAllGlobals());

it("Back lowers the sheet and leaves the page alone", () => {
  expect(panel.dataset.detailOpen).toBeTruthy();
  win.history.back();
  expect(panel.dataset.detailOpen).toBeUndefined();
  expect(entries).toHaveLength(1);
  expect(routed).not.toHaveBeenCalled();
});

it("Done takes the sheet's history entry with it, so the next Back leaves the page", () => {
  const done = Object.assign(new Event("click"), {});
  Object.defineProperty(done, "target", { value: { closest: (sel) => (sel === "[data-detail-close]" ? {} : null) } });
  panel.dispatchEvent(done);
  expect(panel.dataset.detailOpen).toBeUndefined();
  expect(entries).toHaveLength(1);
  expect(routed).not.toHaveBeenCalled();
});

it("Back from the page it sent you to finds the sheet still up", () => {
  entries.push({ state: null, href: "https://app.test/#/analyze" });
  win.history.back();
  expect(panel.dataset.detailOpen).toBeTruthy();
  expect(routed).toHaveBeenCalledOnce();
});
