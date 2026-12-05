import { describe, expect, it } from "vitest";
import { hexSample } from "./board-arrow-colors.js";
import { pickHereTint, pickLastMoveTones } from "./ui-tints.js";

const ratio = (a, b) => {
  const [x, y] = [hexSample(a).y, hexSample(b).y];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
};
const hueOf = (hex) => {
  const [, a, b] = hexSample(hex).lab;
  return ((Math.atan2(b, a) * 180) / Math.PI + 360) % 360;
};

const GROUNDS = [["#f9faf7", false], ["#13161a", true], ["#ffffff", false], ["#18181b", true]];
const ACCENTS = ["#2a3cc2", "#96a3ff", "#b45309", "#047857", "#be123c", "#666666"];

describe("current-move tint", () => {
  it("keeps the move's ink at 7:1 on the tint for every ground and accent", () => {
    for (const [ground, dark] of GROUNDS) for (const accent of ACCENTS) {
      const { bg, ink } = pickHereTint(ground, accent, dark);
      expect(ratio(ink, bg), `${ground} ${accent}`).toBeGreaterThanOrEqual(7);
    }
  });

  it("stands one clear step off the panel", () => {
    for (const [ground, dark] of GROUNDS) for (const accent of ACCENTS) {
      const { bg } = pickHereTint(ground, accent, dark);
      expect(Math.abs(hexSample(bg).lab[0] - hexSample(ground).lab[0]), `${ground} ${accent}`).toBeGreaterThan(0.07);
    }
  });

  it("carries the accent's hue", () => {
    const { bg } = pickHereTint("#f9faf7", "#2a3cc2", false);
    expect(Math.abs(hueOf(bg) - hueOf("#2a3cc2"))).toBeLessThan(15);
  });
});

describe("board last-move wash", () => {
  it("fits both squares of every board, and steers off a warm accent", () => {
    const boards = [["#e8ebe5", "#91a4a3"], ["#f0d9b5", "#b58863"], ["#eeeed2", "#769656"], ["#dee3e6", "#8ca2ad"]];
    for (const [light, dark] of boards) {
      const tones = pickLastMoveTones(light, dark, "#2a3cc2");
      expect(tones?.light, `${light}`).toMatch(/^oklab\(/);
      expect(tones?.dark, `${dark}`).toMatch(/^oklab\(/);
    }
    // A blue accent keeps the classic yellow; an amber accent moves it on.
    expect(pickLastMoveTones("#e8ebe5", "#91a4a3", "#2a3cc2")).not.toEqual(
      pickLastMoveTones("#e8ebe5", "#91a4a3", "#d97706"),
    );
  });
});
