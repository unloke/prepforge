import { centerOf } from "./position-marks.js";
import { curve, inOut, lerp, out, ribbon, svgEl } from "./stage.js";

// What the opponent might do in a position, as lines along its moves, broader
// where a move is likelier. All run out at once. Then the others draw back, what
// they had goes to the one it will play, and its man follows that line.

const OUT = 210, STAY = 90, BACK = 230; // ms: running out, there to be seen, drawing back
const RIDE = OUT + STAY + 120; // when the man sets off
const LEAST = 0.05, MOST = 0.3; // breadth, in squares

export function createFan(ground) {
  const group = svgEl("g", { class: "fan" }, ground);
  let lines = [], since = 0;
  const stop = () => { lines = []; group.replaceChildren(); };
  return {
    stop,
    // Takes [{ uci, share }], the move it will play first. Says when its man may go.
    start(likely, now) {
      stop();
      since = now;
      lines = likely.map(({ uci, share }, i) => ({ a: centerOf(uci.slice(0, 2)), b: centerOf(uci.slice(2, 4)), wins: !i, broad: lerp(LEAST, MOST, share), el: svgEl("path", {}, group) }));
      return RIDE;
    },
    // `man` is where the one that goes is by now: the line behind it is gone.
    paint(now, man) {
      if (!lines.length) return;
      const ms = now - since, goal = lines[0].b;
      if (ms > RIDE && (!man || Math.hypot(man.x - goal.x, man.y - goal.y) < 0.12)) return stop();
      const run = out(Math.min(1, ms / OUT)), turn = inOut(Math.max(0, Math.min(1, (ms - OUT - STAY) / BACK)));
      for (const { a, b, wins, broad, el } of lines) {
        const wide = wins ? lerp(broad, MOST, turn) : broad;
        el.setAttribute("d", ribbon(curve(wins && ms > RIDE && man ? man : a, b, 0, 12, wins ? run : run * (1 - turn)), (k) => wide * (0.35 + 0.65 * k)));
      }
    },
  };
}
