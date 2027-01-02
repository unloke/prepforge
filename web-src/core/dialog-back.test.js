// Back puts away what is open over the page and leaves the page where it is.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { backCloses, closeOverlayOnBack, openPopover } from "./dialog.js";

let menus, win, page;
beforeEach(() => {
  menus = [];
  vi.stubGlobal("location", { href: "/#/build" });
  vi.stubGlobal("document", { addEventListener() {}, activeElement: null, body: { append() {} }, querySelectorAll: () => menus.filter((m) => m.open) });
  const entries = ["/#/dashboard", "/#/build"];
  let at = 1;
  page = vi.fn();
  const heard = [];
  const arrive = () => {
    let stopped = false;
    for (const listen of [...heard, page]) if (!stopped) listen({ stopImmediatePropagation() { stopped = true; } });
  };
  const go = (by) => { if (!entries[at + by]) return; at += by; location.href = entries[at]; arrive(); };
  win = { location, go, addEventListener: (_type, fn) => heard.push(fn), setTimeout: (fn) => { win.late = fn; return 1; }, clearTimeout: () => { win.late = null; },
    dispatchEvent: arrive, history: { state: null, go: (by) => win.queue.push(() => go(by)) }, queue: [], get at() { return at; } };
  vi.stubGlobal("PopStateEvent", class {});
  closeOverlayOnBack(win);
});
function menu() {
  const el = { popover: "auto", open: false, isConnected: true, hasAttribute: () => true, closest: () => null, addEventListener() {}, removeEventListener() {}, contains: () => false,
    matches: (selector) => selector === ":popover-open" && el.open, showPopover() { el.open = true; }, hidePopover() { el.open = false; } };
  menus.push(el);
  openPopover(el);
  return el;
}

describe("Back with a menu open", () => {
  it("closes the menu, stays, and the next Back leaves", () => {
    const el = menu();
    win.go(-1);
    win.queue.shift()();
    expect([el.open, win.at, page.mock.calls.length]).toEqual([false, 1, 0]);
    expect(win.late).toBeNull();
    win.go(-1);
    expect([win.at, page.mock.calls.length]).toEqual([0, 1]);
  });

  it("goes on to the page asked for when there is nothing ahead to return to", () => {
    menu();
    win.go(-1); // stands for Forward onto the newest entry: history.go(1) has no answer
    win.queue.length = 0;
    win.late();
    expect(page).toHaveBeenCalledOnce();
  });

  it("closes the phone's Menu bar or sheet the same way", () => {
    const bar = {}, close = vi.fn(() => backCloses(bar, null));
    backCloses(bar, close);
    win.go(-1);
    win.queue.shift()();
    expect([close.mock.calls.length, win.at, page.mock.calls.length]).toEqual([1, 1, 0]);
    win.go(-1);
    expect([win.at, page.mock.calls.length]).toEqual([0, 1]);
  });

  it("leaves Back alone with nothing open", () => {
    win.go(-1);
    expect(page).toHaveBeenCalledOnce();
  });
});
