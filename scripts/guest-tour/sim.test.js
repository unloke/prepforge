// Review tool only: plays many games against the habit, and prints games it lost for its record.
import { Chess } from "chess.js";
import { it } from "vitest";
import { gainOn, marksFor, pickReply, repliesTo } from "../../web-src/views/shared/position-marks.js";
import { beaten, chased, chasesOf, habitReply, queenOf, soundOnes } from "../../web-src/views/shared/scout-habit.js";

const rnd = (list) => list[Math.floor(Math.random() * list.length)];
const safe = (chess, m) => { chess.move(m); const bad = Math.max(0, ...chess.board().flat().filter((x) => x?.color === "w" && x.type !== "k").map(({ square }) => gainOn(chess, square, "b"))); chess.undo(); return bad <= 0; };
const takeQueen = (c) => c.moves({ verbose: true }).find((m) => m.captured === "q" && gainOn(c, m.to, "w") > 0);
const sound = (c) => { const g = marksFor(c.fen()).find((m) => m.ink === "g" && m.from); return c.moves({ verbose: true }).find((m) => m.from === g?.from && m.to === g?.to); };
const hunt = (c) => { const good = chasesOf(c).filter((m) => safe(c, m)); return good.sort((a, b) => /[nb]/.test(b.piece) - /[nb]/.test(a.piece))[0]; };
const quiet = (c) => { const ms = c.moves({ verbose: true }).filter((m) => m.piece !== "k" && safe(c, m)), dev = ms.filter((m) => (/[nb]/.test(m.piece) && m.from[1] === "1") || (m.piece === "p" && /[cdef]/.test(m.from[0]) && m.from[1] === "2")); return rnd(dev) || rnd(ms) || rnd(c.moves({ verbose: true })); };
const FIRST = ["e4 Nf3", "e4 Nc3", "d4 Nf3", "d4 c4", "d4 Bf4", "c4 Nc3", "e4 Bc4", "Nf3 g3", "e4 d4", "b3 Bb2", "f4 Nf3", "d4 e4"];
let record = null;
const STYLES = {
  record: (c) => { const n = c.history().length / 2; if (!n) record = FIRST[Math.floor(Math.random() * FIRST.length)].split(" "); if (n < 2) { try { new Chess(c.fen()).move(record[n]); return record[n]; } catch { /* next */ } } return takeQueen(c) || (Math.random() < 0.8 && hunt(c)) || (Math.random() < 0.6 && sound(c)) || quiet(c); },
  hunter: (c) => takeQueen(c) || hunt(c) || quiet(c),
  casual: (c) => takeQueen(c) || (Math.random() < 0.55 && hunt(c)) || (Math.random() < 0.15 ? rnd(c.moves({ verbose: true })) : quiet(c)),
  sound: (c) => takeQueen(c) || sound(c) || quiet(c),
  passive: (c) => { const no = new Set(chasesOf(c).map((m) => m.lan)); return takeQueen(c) || rnd(c.moves({ verbose: true }).filter((m) => !no.has(m.lan) && m.piece !== "k" && safe(c, m))) || quiet(c); },
  random: (c) => rnd(c.moves({ verbose: true })),
};
const trailOf = (history) => { const stops = ["d8"]; let fell = null; for (const m of history) { if (m.color === "b" && m.piece === "q" && m.from === stops.at(-1)) stops.push(m.to); else if (m.captured === "q" && m.color === "w") fell = m.to; } return { stops, fell }; };
const only = process.env.STYLE;
it("plays", { timeout: 100000 }, () => {
  const kept = [];
  for (const [name, style] of Object.entries(STYLES).filter(([name]) => !only || name === only)) {
    const ends = {}, len = [], out = [], hits = [], ms = [], sample = [], first = {};
    for (let g = 0; g < (name === 'record' ? 60 : 24); g++) {
      const c = new Chess(); let end = "22 moves", times = 0, outAt = null;
      while (c.history().length < 44) {
        c.move(style(c));
        if (c.isGameOver()) { end = c.isCheckmate() ? "win" : "draw"; break; }
        if (beaten(c, times)) { end = "win"; break; }
        if (chased(c)) times++;
        const t = performance.now(), plan = habitReply(c, times); ms.push(performance.now() - t);
        const uci = plan?.uci || pickReply(soundOnes(c, repliesTo(c.fen()))).uci;
        c.move(uci);
        if (outAt === null && queenOf(c) !== "d8") { outAt = c.history().length / 2; first[queenOf(c)] = (first[queenOf(c)] || 0) + 1; }
        if (c.isGameOver()) { end = c.isCheckmate() ? "LOSS" : "draw"; break; }
        if (beaten(c, times)) { end = "win"; break; }
      }
      const trail = trailOf(c.history({ verbose: true }));
      ends[end] = (ends[end] || 0) + 1; hits.push(times); if (outAt) out.push(outAt); if (end === "win") len.push(Math.ceil(c.history().length / 2));
      const text = `${end} ${trail.stops.join("-")}${trail.fell ? "x" : ""} | ${c.history().join(" ")}`;
      if (g < 3) sample.push(text.slice(0, 300));
      if (/record/.test(name) && trail.fell && c.history().length <= 23 && trail.stops.length >= 3) kept.push(text);
    }
    const q = (a, k) => [...a].sort((x, y) => x - y)[Math.floor(a.length * k)];
    console.log(`SIM ${name} ${JSON.stringify(ends)} win move ${q(len, 0.5)} / ${q(len, 0.9)} | queen out at ${q(out, 0.5)} / ${q(out, 0.95)} ${JSON.stringify(first)} (${out.length}) | chased ${q(hits, 0.5)} | ms ${q(ms, 0.5)?.toFixed(0)} / ${q(ms, 0.98)?.toFixed(0)}\n  ${sample.join("\n  ")}`);
  }
  console.log(`KEPT\n${kept.slice(0, 40).map((x) => `  K ${x}`).join("\n")}`);
});
