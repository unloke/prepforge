// Review tool only (delete before any PR): how often each pressure turns up.
import { Chess } from "chess.js";
import { it } from "vitest";
import { inBook, repliesTo } from "./position-marks.js";
import { eye } from "./scout-mind.js";
import { mannerOf, pickPressure, pressuresOf } from "./scout-pressure.js";
let seed = 5; const rand = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
const LINES = ["e4 e5 Nf3 Nc6 Bc4 Bc5 c3 Nf6 d3 d6 O-O O-O", "e4 e5 Nf3 Nc6 Bb5 a6 Ba4 Nf6 O-O Be7 Re1 b5 Bb3 d6", "d4 d5 c4 e6 Nc3 Nf6 Bg5 Be7 e3 O-O Nf3 h6", "d4 d5 Bf4 Nf6 e3 e6 Nf3 Bd6 Bg3 O-O Bd3 c5", "e4 c5 Nf3 d6 d4 cxd4 Nxd4 Nf6 Nc3 a6 Be2 e5", "e4 e6 d4 d5 e5 c5 c3 Nc6 Nf3 Qb6", "Nf3 d5 g3 Nf6 Bg2 e6 O-O Be7 d3 O-O", "e4 c6 d4 d5 exd5 cxd5 Bd3 Nc6 c3 Nf6"];
it("census", () => {
  const say = (name, games) => {
    const all = {}, top = {}, how = {}; let squares = 0, repeats = 0, turns = 0; const early = [];
    for (const game of games) {
      const chess = new Chess(); let recent = []; const kinds = new Set();
      for (let i = 0; i < 12 && !chess.isGameOver(); i++) {
        const san = game(chess, i); if (!san) break;
        for (const move of chess.moves({ verbose: true })) { const first = pickPressure(pressuresOf(chess, move.lan), recent); squares++; const kind = first ? first.kind : "calm"; all[kind] = (all[kind] || 0) + 1; }
        const uci = chess.move(san).lan; chess.undo(); const mine = pickPressure(pressuresOf(chess, uci), recent), kind = mine ? mine.kind : "calm"; top[kind] = (top[kind] || 0) + 1; turns++; if (kind === recent[0]) repeats++; recent = [kind, ...recent].slice(0, 2); if (i < 5) kinds.add(kind);
        if (game.show) console.log(`${i + 1}. ${san}`, pressuresOf(chess, uci).slice(0, 4).map((p) => `${p.kind} ${p.weight.toFixed(2)} ${p.by}>${p.on} ${p.ties} ${p.square || ""}`).join(" | "));
        chess.move(uci);
        const reply = game.reply ? game.reply(chess, i) : (inBook(chess.fen()) ? repliesTo(chess.fen())[0].uci : eye(chess)[0]?.uci); if (!reply) break; const did = chess.move(reply).lan; chess.undo(); const m = mannerOf(chess, did, mine).manner; how[m] = (how[m] || 0) + 1; if (!mine && m === "firm") how.PLAIN = (how.PLAIN || 0) + 1; chess.move(reply);
      }
      early.push([...kinds].filter((k) => k !== "calm").length);
    }
    const pct = (o, n) => Object.entries(o).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${Math.round((100 * v) / n)}%`).join(", ");
    console.log(`CENSUS ${name}: every square (${squares}): ${pct(all, squares)}\n  moves played (${turns}): ${pct(top, turns)}; answers ${pct(how, turns)}; same twice in a row ${repeats}; kinds in first 5 moves ${early.join(",")}`);
  };
  const book = LINES.map((line, n) => { const s = line.split(" "); const g = (_, i) => s[i * 2]; g.reply = (_, i) => s[i * 2 + 1]; g.show = n < 6; return g; });
  const casual = Array.from({ length: 14 }, () => (chess) => { const good = eye(chess).slice(0, 6); return good[Math.floor(rand() * good.length)]?.uci; });
  const careless = Array.from({ length: 6 }, () => (chess) => { const m = chess.moves(); return m[Math.floor(rand() * m.length)]; });
  say("by the book", book); say("casual", casual); say("careless", careless);
}, 150000);
