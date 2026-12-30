import { describe, expect, it, vi } from "vitest";
import { LICHESS_LINK_CHANNEL, lichessLinkResult, reportLichessLink } from "./lichess-link.js";

function fakeWindow(href, { closes = true } = {}) {
  const posted = [];
  class Channel {
    constructor(name) { this.name = name; }
    postMessage(data) { posted.push({ name: this.name, data }); }
    close() {}
  }
  const win = {
    location: { href },
    BroadcastChannel: Channel,
    closed: false,
    close: vi.fn(() => { if (closes) win.closed = true; }),
    history: { state: null, replaceState: vi.fn() },
  };
  return { win, posted };
}

describe("Lichess link handoff", () => {
  it("reads the landing result", () => {
    expect(lichessLinkResult("http://x/?lichess=linked#/dashboard")).toEqual({ ok: true });
    expect(lichessLinkResult("http://x/?lichess=cancelled")).toEqual({ ok: false, cancelled: true });
    expect(lichessLinkResult("http://x/?oauth_error=lichess_account_taken")).toEqual({ ok: false, code: "lichess_account_taken" });
    expect(lichessLinkResult("http://x/?oauth_error=google_flow_expired")).toBeNull();
    expect(lichessLinkResult("http://x/#/analyze")).toBeNull();
  });

  it("the popup reports on the channel and closes", () => {
    const { win, posted } = fakeWindow("http://x/?lichess=linked");
    expect(reportLichessLink(win)).toBe(true);
    expect(posted).toEqual([{ name: LICHESS_LINK_CHANNEL, data: { ok: true } }]);
  });

  it("a tab that cannot close boots on, without the marker", () => {
    const { win } = fakeWindow("http://x/?lichess=linked#/settings", { closes: false });
    expect(reportLichessLink(win)).toBe(false);
    expect(win.history.replaceState).toHaveBeenCalledWith(null, "", "/#/settings");
  });

  it("an ordinary page reports nothing", () => {
    const { win, posted } = fakeWindow("http://x/#/build");
    expect(reportLichessLink(win)).toBe(false);
    expect(posted).toEqual([]);
    expect(win.close).not.toHaveBeenCalled();
  });
});
