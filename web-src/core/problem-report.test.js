import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { reportGivenUp } from "./problem-report.js";

let sent;
beforeEach(() => {
  sent = [];
  vi.stubGlobal("navigator", { userAgent: "Test", sendBeacon: (url, blob) => sent.push([url, blob]) });
  vi.stubGlobal("self", { crossOriginIsolated: true });
  vi.stubGlobal("document", { querySelector: () => ({ src: "https://x.test/static/assets/index-Ab12.js" }) });
});
afterEach(() => vi.unstubAllGlobals());

const body = async (i) => JSON.parse(await sent[i][1].text());

it("names what was given up, why, and the build the page runs", async () => {
  reportGivenUp("edit-refused", Object.assign(new Error("Illegal move."), { status: 422 }), { count: 2 });
  expect(sent[0][0]).toBe("/api/clientlog");
  expect(await body(0)).toMatchObject({ kind: "edit-refused", message: "Illegal move.", status: 422, count: 2, build: "index-Ab12.js" });
});

it("says the same thing once, and never throws into the app", () => {
  for (let i = 0; i < 3; i++) reportGivenUp("engine-failed", new Error("no worker"));
  reportGivenUp("engine-failed", new Error("out of memory"));
  expect(sent).toHaveLength(2);
  vi.stubGlobal("navigator", { sendBeacon: () => { throw new Error("blocked"); } });
  expect(() => reportGivenUp("engine-failed", "other")).not.toThrow();
});
