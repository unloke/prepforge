// Review tool only: plays many games against the carrot's policy, without a browser.
import { Chess } from "chess.js";
import { it } from "vitest";
import { gainOn, marksFor, pickReply, repliesTo } from "../../web-src/views/shared/position-marks.js";
import { cocky, horsesOf, jumpsOf, leadOf, patience, rattledReply, scares, spares, storyOf } from "../../web-src/views/shared/scout-nerves.js";

const rnd = (list) => list[Math.floor(Math.random() * list.length)];
const safe = (chess, m) => { chess.move(m); const bad = gainOn(chess, m.to, "b"); chess.undo(); return bad <= 0; };
const STYLES = {
  // Follows the horses' noses whenever a horse has something.
  horses: (c) => { const j = jumpsOf(c)[0], ms = c.moves({ verbose: true }); return j ? ms.find((m) => m.from === j.from && m.to === j.to) : rnd(ms.filter((m) => m.piece === "n" && m.to[1] > m.from[1] && safe(c, m))) || rnd(ms.filter((m) => safe(c, m))) || rnd(ms); },
  // A casual player: sees a horse's prize half of the time, moves horses now and then, sometimes hangs things.
  casual: (c) => { const ms = c.moves({ verbose: true }), j = jumpsOf(c)[0], ok = ms.filter((m) => safe(c, m)); if (j && Math.random() < 0.6) return ms.find((m) => m.from === j.from && m.to === j.to); const n = ok.filter((m) => m.piece === "n" && m.to[1] > m.from[1]); if (n.length && Math.random() < 0.4) return rnd(n); return Math.random() < 0.2 ? rnd(ms) : rnd(ok.length ? ok : ms); },
  // Plays the first sound move a teammate would draw.
  sound: (c) => { const g = marksFor(c.fen()).find((m) => m.ink === "g" && m.from); return c.moves({ verbose: true }).find((m) => m.from === g?.from && m.to === g?.to) || rnd(c.moves({ verbose: true })); },
  random: (c) => rnd(c.moves({ verbose: true })),
  noHorses: (c) => { const ms = c.moves({ verbose: true }).filter((m) => m.piece !== "n"), ok = ms.filter((m) => safe(c, m)); return rnd(ok) || rnd(ms) || rnd(c.moves({ verbose: true })); },
};
it("plays", { timeout: 600000 }, () => {
  const only = process.env.SIM_N ? Number(process.env.SIM_N) : 40;
  for (const [name, style] of Object.entries(STYLES)) {
    let took = 0; const ends = {}, lengths = [], first = [], forks = [], slow = [], samples = [];
    for (let g = 0; g < only; g++) {
      const c = new Chess(); let shaken = false, end = "40 moves", bite = null, fork = 0; const passes = new Set();
      while (c.history().length < 70) {
        const jumpsOfBefore = jumpsOf(c)[0], move = c.move(style(c));
        if (jumpsOfBefore?.fork > 1 && move.piece === "n") took++;
        if (move.captured && move.piece === "n" && bite === null) bite = Math.ceil(c.history().length / 2);
        if (c.isGameOver()) { end = c.isCheckmate() ? "win mate" : "draw"; break; }
        if (leadOf(c) >= patience(c)) { end = "win resign"; break; }
        let uci;
        const wasScared = scares(c, move);
        if (wasScared) {
          const home = storyOf(c.history({ verbose: true })).homeOf(move.to), t = performance.now(), r = rattledReply(c, { passed: /[nbrq]/.test(move.captured || '') || passes.has(home), dry: storyOf(c.history({ verbose: true })).dry });
          slow.push(performance.now() - t);
          if (r.shied) passes.add(home);
          uci = r.uci;
        } else uci = shaken || cocky(c) ? rattledReply(c).uci : pickReply(spares(c, repliesTo(c.fen()))).uci;
        shaken = wasScared;
        c.move(uci);
        if (c.isGameOver()) { end = c.isCheckmate() ? "LOSS" : "draw"; break; }
        const j = jumpsOf(c)[0]; if (j?.fork > 1) fork++;
      }
      ends[end] = (ends[end] || 0) + 1; forks.push(fork); if (bite) first.push(bite);
      if (end.startsWith("win")) lengths.push(Math.ceil(c.history().length / 2));
      if (g < 6) samples.push(`${end}: ${c.pgn().split("\n").at(-1).slice(0, 330)}`);
    }
    const q = (a, k) => [...a].sort((x, y) => x - y)[Math.floor(a.length * k)];
    console.log(`SIM ${name} ${JSON.stringify(ends)} win move median ${q(lengths, 0.5)} p90 ${q(lengths, 0.9)} | first bite median ${q(first, 0.5)} p90 ${q(first, 0.9)} (${first.length}/${only}) | forks offered ${(forks.reduce((a, b) => a + b, 0) / only).toFixed(1)} | fork jumps played ${(took / only).toFixed(1)} | think ms p50 ${q(slow, 0.5)?.toFixed(0)} max ${Math.max(0, ...slow).toFixed(0)}\n  ${samples.join("\n  ")}`);
  }
});
