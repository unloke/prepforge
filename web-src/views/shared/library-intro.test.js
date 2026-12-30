import { Chess } from "chess.js";
import { describe, expect, it } from "vitest";
import { BLACK, WHITE } from "./library-intro.js";
import { CREW } from "./library-intro-acts.js";
import { OPENINGS } from "./library-intro-rest.js";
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

  it("plays legal openings, every move of them", () => {
    for (const [name, line] of OPENINGS) {
      const chess = new Chess();
      for (const move of line.split(" ")) {
        const [, kind, from, hit, to] = /^(\w)([a-h][1-8])?(x)?([a-h][1-8])$/.exec(move);
        const fits = chess.moves({ verbose: true }).filter((it) => it.piece === kind.toLowerCase() && it.color === (kind < "a" ? "w" : "b") && it.to === to && (!from || it.from === from));
        expect(fits, `${name}: ${move}`).toHaveLength(1);
        expect(Boolean(fits[0].captured), `${name}: ${move}`).toBe(Boolean(hit));
        chess.move(fits[0]);
      }
    }
  });

  it("shares the last line out between the five, every letter once", () => {
    expect(CREW.flatMap(([a, b]) => Array.from({ length: b - a + 1 }, (_, i) => a + i))).toEqual(Array.from({ length: 16 }, (_, i) => i));
  });
});
