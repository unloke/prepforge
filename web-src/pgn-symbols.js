// Each annotation as people type it, and its NAG: the server's own list
// (src/prepforge_chess/core/pgn.py).
export const SYMBOLS = {
  "!": 1, "?": 2, "!!": 3, "??": 4, "!?": 5, "?!": 6, "\u25a1": 7, "=": 10, "\u221e": 13,
  "\u2a72": 14, "+=": 14, "+/=": 14, "\u2a71": 15, "=+": 15, "=/+": 15,
  "\u00b1": 16, "+/-": 16, "\u2213": 17, "-/+": 17, "+-": 18, "-+": 19,
  "\u2a00": 22, "\u27f3": 32, "\u2192": 36, "\u2191": 40, "\u21c6": 132, N: 146,
};
// A letter is not read as an annotation where a word could stand.
export const SYMBOL = Object.keys(SYMBOLS).filter((text) => text !== "N").sort((a, b) => b.length - a.length)
  .map((text) => text.replace(/[+?/]/g, "\\$&")).join("|");

const MARKS = new RegExp(`^(?:(?:${SYMBOL}|\\$\\d+)(?:\\s+|$))*`);

/** A note opens with its move's annotations ("!? \u00b1 The point"): the marks a
 *  move wears, and the note's own words. A bare NAG number ($138) has no sign. */
export function splitMarks(note) {
  const text = note || "";
  const marks = MARKS.exec(text)[0];
  return { marks: marks.split(/\s+/).filter((mark) => mark && mark[0] !== "$"), body: text.slice(marks.length) };
}
