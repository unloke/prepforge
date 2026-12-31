import { Chess } from "chess.js";
import { describe, expect, it } from "vitest";
import { BLACK, WHITE } from "./library-intro.js";
import { CREW } from "./library-intro-acts.js";
import { movesOf, shortOpenings } from "./library-intro-rest.js";
import { ADVANCE, COORDS, GLYPHS, LINES } from "./library-intro-shapes.js";

const lettersOf = ({ text }) => [...text].filter((ch) => ch !== " ");

describe("the Library's intro", () => {
  it("has exactly the letters a board is made of", () => {
    expect(LINES).toHaveLength(5);
    for (const line of LINES) {
      expect(lettersOf(line)).toHaveLength(16);
      expect(line.x).toHaveLength(16);
    }
    for (const army of [WHITE, BLACK]) expect([...army].sort().join("")).toBe("BBKNNPPPPPPPPQRR");
  });

  it("knows the outline of every letter and coordinate", () => {
    for (const ch of new Set(LINES.flatMap(lettersOf))) {
      expect(GLYPHS[ch], ch).toMatch(/^M/);
      expect(ADVANCE[ch], ch).toBeGreaterThan(0);
    }
    for (const ch of "abcdefgh12345678") expect(COORDS[ch], ch).toMatch(/^M/);
  });

  it("plays the app's own openings, short ones without captures", () => {
    const openings = shortOpenings();
    expect(openings.length).toBeGreaterThan(50);
    expect(new Set(openings.map(({ line }) => line[0])).size).toBeGreaterThan(4);
    for (const { name, line } of openings) {
      const chess = new Chess();
      for (const [n, { from, to, kind }] of movesOf(line).entries()) {
        expect(kind < "a", name).toBe(n % 2 === 0);
        expect(chess.move({ from, to }).captured, name).toBeUndefined();
      }
    }
  });

  it("shares the last line out between the five, every letter once", () => {
    expect(CREW.flatMap(([a, b]) => Array.from({ length: b - a + 1 }, (_, i) => a + i))).toEqual(Array.from({ length: 16 }, (_, i) => i));
  });
});
