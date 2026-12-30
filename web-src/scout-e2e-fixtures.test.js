import { expect, it } from "vitest";
import { buildE2ePrepSection } from "./scout-e2e-fixtures.js";

it("a repeated mistake is the plan's first row; without a scan only the plan shows", () => {
  const { html, sectionData } = buildE2ePrepSection("recurringMistake");
  expect(sectionData.prepTargets.map((t) => t.sans.join(" "))).toEqual(["e4 c5", "e4 e5"]);
  expect(String(html).match(/scout-err-marker/g)).toHaveLength(1);
  const plain = buildE2ePrepSection("noScan");
  expect(plain.sectionData.prepTargets.map((t) => t.sans.join(" "))).toEqual(["e4 e5"]);
  expect(String(plain.html)).not.toContain("scout-err-marker");
});
