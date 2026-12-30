// Repertoire's panel head with nothing open.
import { expect, it } from "vitest";
import { readFileSync } from "node:fs";

const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");

it("the head's ⋯ is the app's shared icon button, not a bare button", () => {
  const tag = /<button class="([^"]*)" id="build-menu"[^>]*>/.exec(html);
  expect(tag, "the Build ⋯ button").not.toBeNull();
  const cls = tag[1].split(" ");
  expect(cls).toContain("btn");
  expect(cls).toContain("icon");
  expect(tag[0]).toMatch(/aria-label="More actions"/);
});

it("the board bar adds no second caption to the empty screen", () => {
  // The head says "No repertoire open" and the panel asks for an opening;
  // a third "No repertoire" under the board said nothing new.
  const label = /<span class="board-label" id="build-board-label"[^>]*>([^<]*)<\/span>/.exec(html);
  expect(label, "the Build board label").not.toBeNull();
  expect(label[1]).toBe("");
});
