import { centerOf } from "./position-marks.js";
import { curve, inOut, lerp, out, svgEl } from "./stage.js";

// What the opponent might do in a position, as threads along its moves: more of
// them where a move is likelier. They run out together and draw into the one it
// will play, which the man itself then takes up as it goes.

const OUT = 230, JOIN = 270, RIDE = 430; // ms: running out, drawing together, and when the man sets off
const THREADS = 30;

export function createFan(ground) {
  const group = svgEl("g", { class: "fan" }, ground);
  let threads = [], since = 0;
  const stop = () => { threads = []; group.replaceChildren(); };
  return {
    stop,
    // Takes [{ uci, share }], the move it will play first. Says when its man may go.
    start(likely, now) {
      stop();
      since = now;
      const goal = { a: centerOf(likely[0].uci.slice(0, 2)), b: centerOf(likely[0].uci.slice(2, 4)) };
      threads = likely.flatMap(({ uci, share }) => {
        const a = centerOf(uci.slice(0, 2)), b = centerOf(uci.slice(2, 4)), n = Math.max(1, Math.round(share * THREADS));
        return Array.from({ length: n }, (_, i) => ({ a, b, goal, bow: n > 1 ? 0.36 * (i / (n - 1) - 0.5) * Math.min(1, n / 9) : 0, late: (i * 37) % 60, el: svgEl("path", {}, group) }));
      });
      return RIDE;
    },
    // `man` is where the one that goes is by now: the thread behind it is gone.
    paint(now, man) {
      if (!threads.length) return;
      const ms = now - since;
      if (ms > RIDE && (!man || Math.hypot(man.x - threads[0].goal.b.x, man.y - threads[0].goal.b.y) < 0.12)) return stop();
      for (const { a, b, goal, bow, late, el } of threads) {
        const run = out(Math.max(0, Math.min(1, (ms - late) / OUT))), k = inOut(Math.max(0, Math.min(1, (ms - OUT - late) / JOIN))), mix = (p, q) => ({ x: lerp(p.x, q.x, k), y: lerp(p.y, q.y, k) });
        const from = ms > RIDE && man && k === 1 ? man : mix(a, goal.a);
        el.setAttribute("d", curve(from, mix(b, goal.b), bow * (1 - k), 10, run).map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(3)} ${y.toFixed(3)}`).join(""));
      }
    },
  };
}
