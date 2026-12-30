import { expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { opensElsewhere, parseWorkspaceHash } from "./workspace-url.js";

// A destination is a link, so ctrl-click, middle-click and "Open in new tab" work.
it("every navigation item links to the page it names", () => {
  const html = readFileSync(new URL("./index.html", import.meta.url), "utf8");
  const items = [...html.matchAll(/<(\w+) class="tab [^>]*?data-view="(\w+)"[^>]*>/g)];
  expect(items).toHaveLength(12);
  for (const [tag, name, view] of items) {
    expect(name).toBe("a");
    const at = parseWorkspaceHash(tag.match(/href="([^"]*)"/)[1]);
    expect([at.view, at.replaySection]).toEqual([view, tag.match(/data-replay-section="(\w+)"/)?.[1] ?? null]);
  }
});

it("leaves a modified click to the browser", () => {
  expect(opensElsewhere({ ctrlKey: true })).toBe(true);
  expect(opensElsewhere({ metaKey: true })).toBe(true);
  expect(opensElsewhere({ ctrlKey: false, metaKey: false, shiftKey: false, altKey: false })).toBe(false);
  expect(opensElsewhere()).toBe(false);
});
