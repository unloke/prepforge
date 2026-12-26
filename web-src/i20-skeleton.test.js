import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { shapePrefix } from "./account-keys.js";
import { paintShape, readShape, rememberShape } from "./shape.js";
import { libraryCss } from "./test-styles-source.js";

// Loading: a page draws the boxes it had when it last settled (shape.js).
// Where the boxes land is checked in a browser: scripts/smoke/ui-v2/library-viewport-smoke.mjs.

const text = (data) => ({ nodeType: 3, data });
const element = (localName, attributes, childNodes = [], extra = {}) => ({
  nodeType: 1, localName, childNodes, classList: (attributes.class || "").split(" "),
  attributes: Object.entries(attributes).map(([name, value]) => ({ name, value })),
  matches: (sel) => sel.split(", ").some((s) => (attributes.class || "").split(" ").includes(s.slice(1))),
  getBoundingClientRect: () => ({ top: 0 }), ...extra,
});
const region = (childNodes, extra = {}) => ({ localName: "div", hidden: false, childNodes, closest: () => null, checkVisibility: () => true, querySelector: () => null, ...extra });

function page(regions, user = "u1") {
  const data = new Map(user ? [["prepforge.session", JSON.stringify({ id: user })]] : []);
  vi.stubGlobal("localStorage", { getItem: (k) => data.get(k) ?? null, setItem: (k, v) => data.set(k, v), removeItem: (k) => data.delete(k) });
  vi.stubGlobal("document", { getElementById: (id) => regions[id] || null });
  vi.stubGlobal("innerHeight", 800);
  vi.stubGlobal("requestIdleCallback", (fn) => fn());
  return data;
}
afterEach(() => vi.unstubAllGlobals());

describe("a page's remembered shape", () => {
  const row = () => element("div", { class: "row is-selected", "data-user-id": "42", "data-kind": "due", title: "Secret line", id: "x" }, [
    element("b", { class: "name" }, [text("Mira Chen 7")]), element("div", { class: "position-thumbnail" }, [element("span", {})]),
  ]);

  it("keeps the structure and none of the words, ids or passing states", () => {
    const data = page({ list: region([text("\n  "), row()]) });
    rememberShape("p", ["list"]);
    const stored = data.get(shapePrefix("u1") + "p");
    expect(JSON.parse(stored).list).toEqual([false, [["div", [["class", "row"], ["data-kind", "due"]], [
      ["b", [["class", "name"]], ["miin nnnn 0"]], ["div", [["class", "position-thumbnail skeleton-board"]], []],
    ]]]]);
    expect(stored).not.toMatch(/Mira|Secret|42/);
  });

  it("keeps the last good shape when the page is loading, failed or left", () => {
    const list = region([row()]);
    page({ list });
    rememberShape("p", ["list"]);
    const good = readShape("p");
    for (const broken of [{ querySelector: () => ({}) }, { checkVisibility: () => false }]) {
      Object.assign(list, { childNodes: [], querySelector: () => null, checkVisibility: () => true }, broken);
      rememberShape("p", ["list"]);
      expect(readShape("p")).toEqual(good);
    }
  });

  it("draws nothing on a device that has not seen the page, or with no account", () => {
    page({});
    expect(paintShape("p", ["list"])).toBe(false);
    const data = page({ list: region([row()]) }, null);
    rememberShape("p", ["list"]);
    expect(data.size).toBe(0);
  });
});

// The Account card's static "Loading account…" line is gone from index.html: the
// identity is already in state once /api/auth/me lands.
describe("Settings → Account loading", () => {
  it("paints the account from state before the /api/settings read lands", () => {
    const html = readFileSync(new URL("./index.html", import.meta.url), "utf8");
    expect(html).not.toContain("Loading account…");
    expect(html).toMatch(/id="settings-account-body"[^>]*><\/div>/);
  });
});

describe("Library cold start", () => {
  it("announces the load once, on the pane", () => {
    const list = readFileSync(new URL("./index.html", import.meta.url), "utf8").match(/<div id="dashboard-repertoires"[^>]*>/)[0];
    expect(list).toContain('role="status"');
    expect(list).toContain('aria-label="Loading your library"');
  });

  it("has one pulse, and its rows are inert", () => {
    expect(libraryCss.match(/@keyframes skeleton-pulse/g)).toHaveLength(1);
    expect(libraryCss).toMatch(/\.is-skeleton \{ pointer-events: none; \}/);
  });
});
