import "./scout-rival.css";
import "./scout-trait.css";
import { Chess } from "chess.js";
import { html, raw } from "../../html.js";
import { pieceSvg } from "../../board/ui.js";
import { localBoardInfo } from "../../chess-local.js";
import { createFinale } from "./finale.js";
import { createWalk } from "./men.js";
import { centerOf, pickReply, repliesTo } from "./position-marks.js";
import { createRival } from "./rival-figure.js";
import { soon, weigh } from "./sparring.js";
import { inOut, lerp, out, stillMotion, svgEl } from "./stage.js";
import { createTaken } from "./taken.js";

// Prototype (?demo=scout-zone / scout-map / scout-nerve): Scout's idea as a
// free game against Moss, someone Scout has read. Each version gives Moss one
// weakness, found in its games and shown before the game: a part of the board
// it cannot defend (zone), the openings it knows by heart and nothing past
// them (map), or how it goes to pieces when threatened (nerve). The visitor
// plays whatever they like. A move that finds the weakness and Moss struggles:
// it sweats, turns down move after move, and settles on a worse one. Any other
// move and it is at home, quick and sure, and plays its best.

const WORTH = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };
const FILES = "abcdefgh";

// ----- Small boards, for the games Scout turns up ------------------------------
function boardOf(sans) {
  const chess = new Chess();
  for (const san of sans.split(" ")) chess.move(san);
  return chess;
}
function miniBoard(chess, over = "") {
  const cells = chess.board().flat().map((man, k) => {
    const dark = ((k >> 3) + (k & 7)) % 2 === 1;
    // eslint-disable-next-line local/trusted-raw -- the piece art is our own pieceSvg output
    return html`<i class="${dark ? "is-dark" : ""}">${man ? raw(pieceSvg(man.color === "w" ? man.type.toUpperCase() : man.type)) : ""}</i>`;
  });
  // eslint-disable-next-line local/trusted-raw -- the overlay is drawn here from fixed shapes
  return html`<div class="mini-board">${cells}<svg class="mini-over" viewBox="0 0 8 8" aria-hidden="true">${raw(over)}</svg></div>`;
}
// eslint-disable-next-line local/trusted-raw -- the body is a small board or chart drawn in this file
const card = (i, head, body, stamp) => html`<div class="trait-card" style="--i:${i}"><span class="trait-card-head">${head}</span>${raw(String(body))}<span class="trait-card-stamp">${stamp}</span></div>`;

// The squares in front of and beside a king: where it is hit.
function kingZone(chess, color = "b") {
  const king = chess.board().flat().find((man) => man?.type === "k" && man.color === color)?.square;
  if (!king) return [];
  const f = FILES.indexOf(king[0]), r = Number(king[1]), ahead = color === "b" ? -1 : 1, out = [];
  for (let df = -1; df <= 1; df++) for (const dr of [0, ahead, ahead * 2]) {
    const ff = f + df, rr = r + dr;
    if (ff < 0 || ff > 7 || rr < 1 || rr > 8 || (df === 0 && dr === 0)) continue;
    out.push(FILES[ff] + rr);
  }
  return out;
}
const hits = (chess, squares, by = "w") => new Map(squares.map((sq) => [sq, chess.attackers(sq, by).length]));

// ===== Version A: the weak zone ================================================
// Its games end the same way: an attack on the squares in front of its king.
const ZONE_GAMES = [
  { sans: "e4 e5 Nf3 Nc6 Bc4 Nf6 Ng5", lost: 9 },
  { sans: "e4 e6 d4 d5 Nc3 Nf6 Bg5 Be7 e5 Nfd7 h4 O-O Bd3", lost: 18 },
  { sans: "e4 e6 d4 d5 Nc3 Nf6 e5 Nfd7 f4 c5 Nf3 Nc6 Be3 Be7 Qd2 O-O Bd3", lost: 21 },
];
function zoneTrait(ctx) {
  const { fx, wait, tween, rival } = ctx;
  let layer = null;
  function paint(chess, fresh = new Set()) {
    layer?.remove();
    layer = svgEl("g", { class: "zone-layer" }, fx);
    const zone = kingZone(chess), count = hits(chess, zone);
    for (const sq of zone) {
      const { x, y } = centerOf(sq), n = count.get(sq);
      const g = svgEl("g", { class: `zone-sq${n ? " is-hit" : ""}${fresh.has(sq) ? " is-fresh" : ""}`, style: `--n:${Math.min(3, n)}` }, layer);
      svgEl("rect", { x: x - 0.5, y: y - 0.5, width: 1, height: 1 }, g);
      if (n) svgEl("path", { d: `M${x - 0.32} ${y - 0.36} l0.2 0.26 -0.14 0.14 0.22 0.22 -0.1 0.22${n > 1 ? ` M${x + 0.3} ${y - 0.3} l-0.18 0.2 0.12 0.16 -0.2 0.16` : ""}` }, g);
    }
  }
  return {
    name: "zone",
    async intro(alive) {
      const cards = ZONE_GAMES.map(({ sans, lost }, i) => {
        const chess = boardOf(sans), zone = kingZone(chess), hot = zone.filter((sq) => chess.attackers(sq, "w").length);
        const dots = hot.map((sq) => { const { x, y } = centerOf(sq); return `<circle class="heat" cx="${x}" cy="${y}" r="0.42"/>`; }).join("");
        return card(i, `Game ${i + 1}`, miniBoard(chess, dots), `Lost in ${lost} · king attacked`);
      });
      const deck = await ctx.deal(cards, alive);
      if (!deck) return;
      // The heat leaves the games and settles on the same squares of this board.
      const target = kingZone(ctx.chess()), sq = ctx.square();
      const flying = [];
      for (const el of deck.querySelectorAll(".heat")) {
        const r = el.getBoundingClientRect(), to = centerOf(target[flying.length % target.length]);
        const dot = document.createElement("span");
        dot.className = "trait-fly";
        Object.assign(dot.style, { left: `${r.left - ctx.origin().left + r.width / 2}px`, top: `${r.top - ctx.origin().top + r.height / 2}px` });
        ctx.stack.append(dot);
        flying.push({ dot, from: { x: r.left - ctx.origin().left + r.width / 2, y: r.top - ctx.origin().top + r.height / 2 }, to: { x: to.x * sq, y: to.y * sq } });
      }
      deck.classList.add("is-leaving");
      rival.mood("worried");
      await tween(800, (k) => flying.forEach(({ dot, from, to }, i) => {
        const t = Math.max(0, Math.min(1, k * 1.4 - (i % 6) * 0.06)), e = inOut(t);
        dot.style.transform = `translate(${lerp(0, to.x - from.x, e)}px, ${lerp(0, to.y - from.y, e) - Math.sin(Math.PI * e) * 40}px)`;
      }));
      deck.remove();
      for (const { dot } of flying) dot.remove();
      if (!alive()) return;
      paint(ctx.chess());
      layer?.classList.add("is-born");
      ctx.lookAt("e8");
      await wait(1400);
    },
    ready(chess) { paint(chess); },
    judge(before, move, after) {
      const zone = kingZone(after), was = hits(before, zone), now = hits(after, zone);
      const fresh = new Set(zone.filter((sq) => now.get(sq) > was.get(sq)));
      const power = after.isCheck() ? 3 : Math.min(3, fresh.size + (fresh.size && [...now.values()].some((n) => n > 1) ? 1 : 0));
      return { hit: power > 0, power, fresh };
    },
    onHit(verdict, chess) { paint(chess, verdict.fresh); ctx.lookAt(kingZone(chess)[0] || "e8"); },
    after(chess) { paint(chess); },
    clear() { layer?.remove(); layer = null; },
  };
}

// ===== Version B: the map ======================================================
// It plays its openings by heart and is lost one step past them.
const MAP_LINES = [
  "e4 e5 Nf3 Nc6 Bb5 a6", "e4 e5 Nf3 Nc6 Bc4 Bc5", "e4 c5 Nf3 d6 d4 cxd4",
  "d4 d5 c4 e6 Nc3 Nf6", "d4 Nf6 c4 e6 Nf3 d5", "c4 e5 Nc3 Nf6", "Nf3 d5 g3 Nf6",
];
// Its own map: each position its openings reach, and the moves it knows there.
let known = null;
function mapOf() {
  if (known) return known;
  known = new Map();
  for (const line of MAP_LINES) {
    const chess = new Chess();
    for (const san of line.split(" ")) {
      const at = chess.fen().split(" ").slice(0, 3).join(" "), uci = chess.move(san).lan, here = known.get(at) || new Map();
      here.set(uci, (here.get(uci) || 0) + 1);
      known.set(at, here);
    }
  }
  return known;
}
const onMap = (fen) => mapOf().has(fen.split(" ").slice(0, 3).join(" "));
const mapMoves = (fen) => {
  const here = [...(mapOf().get(fen.split(" ").slice(0, 3).join(" ")) || [])], sum = here.reduce((t, [, n]) => t + n, 0);
  return here.map(([uci, n]) => ({ uci, share: n / sum }));
};
function mapTrait(ctx) {
  const { fx, wait, rival } = ctx;
  let trail = null, mist = null, fog = 0;
  const ribbonOf = (uci, cls, parent) => {
    const a = centerOf(uci.slice(0, 2)), b = centerOf(uci.slice(2, 4));
    return svgEl("path", { class: cls, d: `M${a.x} ${a.y} Q${(a.x + b.x) / 2 + (b.y - a.y) * 0.12} ${(a.y + b.y) / 2 - (b.x - a.x) * 0.12} ${b.x} ${b.y}` }, parent);
  };
  // What it knows from here: faint paths for each move its openings go on with.
  function paintKnown(chess) {
    trail?.remove();
    trail = svgEl("g", { class: "map-known" }, fx);
    if (fog || !onMap(chess.fen())) return;
    for (const { uci, share } of mapMoves(chess.fen())) ribbonOf(uci, "map-path", trail).style.setProperty("--w", (0.06 + share * 0.2).toFixed(3));
  }
  function setFog(level) {
    fog = level;
    if (!mist) {
      mist = document.createElement("div");
      mist.className = "map-mist";
      mist.innerHTML = "<i></i><i></i><i></i>";
      ctx.stack.append(mist);
    }
    mist.style.setProperty("--fog", String(level / 3));
    mist.classList.toggle("is-on", level > 0);
  }
  return {
    name: "map",
    async intro(alive) {
      // Its games run out along the openings it knows: the map grows, line by line.
      const tree = svgEl("g", { class: "map-tree" }, fx), runners = [];
      for (const [i, line] of MAP_LINES.entries()) {
        const chess = new Chess(), ucis = line.split(" ").map((san) => chess.move(san).lan);
        const g = svgEl("g", { class: "map-line", style: `--i:${i}` }, tree);
        ucis.slice(0, 4).forEach((uci, k) => ribbonOf(uci, `map-path is-${k % 2 ? "theirs" : "yours"}`, g).style.setProperty("--k", String(k)));
        runners.push(ucis);
      }
      rival.mood("confident");
      rival.speak("I know all of these.", 2200);
      await wait(2400);
      if (!alive()) return tree.remove();
      // Off the map, nothing: mist at the edge of what it knows.
      setFog(1);
      await wait(1200);
      tree.classList.add("is-going");
      await wait(500);
      tree.remove();
      setFog(0);
    },
    ready(chess) { paintKnown(chess); },
    async judge(before, move, after) {
      if (fog) return { hit: true, power: fog };
      if (!onMap(before.fen()) || onMap(after.fen())) return { hit: false, book: onMap(after.fen()) };
      // It left the map. Only a sound move counts: a bad one is just punished.
      const moves = await soon(weigh(before.fen()), 1200), mine = moves?.find(({ uci }) => uci === move.lan);
      const hangs = after.attackers(move.to, "b").length > after.attackers(move.to, "w").length;
      if ((mine && mine.score < moves[0].score - 1.5) || (!mine && hangs)) return { hit: false, bad: true };
      return { hit: true, power: 3, left: true };
    },
    onHit(verdict) {
      setFog(verdict.left ? 3 : Math.max(0, fog));
      trail?.remove();
      if (verdict.left) { rival.speak("Where… is this?", 1800); ctx.lookAt("a8"); }
    },
    after(chess, verdict) {
      if (verdict?.hit) setFog(Math.max(0, fog - 1));
      paintKnown(chess);
    },
    clear() { trail?.remove(); setFog(0); },
    reply(chess, verdict) { return verdict.book ? pickReply(mapMoves(chess.fen())).uci : null; },
  };
}

// ===== Version C: nerves ========================================================
// A threat and it panics: in its games, the move after a threat is its worst.
const NERVE_GAMES = [
  { beats: [62, 64, 63, 66, 65, 64, 118, 70, 68, 66], spike: 6, lost: 14 },
  { beats: [60, 61, 63, 62, 64, 63, 62, 64, 124, 72], spike: 8, lost: 19 },
  { beats: [63, 62, 112, 70, 64, 63, 65, 64, 63, 66], spike: 2, lost: 11 },
];
function heartPath(beats, w = 100, h = 40) {
  const step = w / (beats.length - 1), lo = 55, hi = 130;
  return beats.map((b, i) => `${i ? "L" : "M"}${(i * step).toFixed(1)} ${(h - ((b - lo) / (hi - lo)) * h).toFixed(1)}`).join(" ");
}
function nerveTrait(ctx) {
  const { fx, wait, rival } = ctx;
  let alarms = null;
  const beats = [64, 63, 65, 64, 63, 64, 65, 63, 64, 64];
  const monitor = document.createElement("div");
  monitor.className = "nerve-monitor";
  monitor.innerHTML = '<svg viewBox="0 0 100 40" preserveAspectRatio="none" aria-hidden="true"><path/></svg><span>64</span>';
  const beat = (bpm) => {
    beats.push(bpm);
    beats.shift();
    monitor.querySelector("path").setAttribute("d", heartPath(beats));
    monitor.querySelector("span").textContent = String(Math.round(bpm));
    monitor.classList.toggle("is-racing", bpm > 95);
  };
  function threats(chess) {
    const out = [];
    for (const man of chess.board().flat()) {
      if (!man || man.color !== "b") continue;
      const by = chess.attackers(man.square, "w");
      if (!by.length) continue;
      if (man.type === "k") { out.push(man.square); continue; }
      const cheapest = Math.min(...by.map((sq) => WORTH[chess.get(sq).type] || 99)), guards = chess.attackers(man.square, "b").length;
      if (!guards || cheapest < WORTH[man.type] || by.length >= guards) out.push(man.square);
    }
    return out;
  }
  // What it worries about before you touch it: its pieces with too few guards.
  function loose(chess) {
    return chess.board().flat().filter((man) => {
      if (!man || man.color !== "b" || man.type === "k") return false;
      const guards = chess.attackers(man.square, "b").length, by = chess.attackers(man.square, "w").length;
      return !by && !guards && man.square[1] !== "8";
    }).map((man) => man.square);
  }
  function paint(squares, chess) {
    alarms?.remove();
    alarms = svgEl("g", { class: "nerve-alarms" }, fx);
    for (const sq of chess ? loose(chess).filter((it) => !squares.includes(it)) : []) {
      const { x, y } = centerOf(sq);
      svgEl("circle", { class: "nerve-loose", cx: x, cy: y, r: 0.42 }, alarms);
    }
    for (const sq of squares) {
      const { x, y } = centerOf(sq), g = svgEl("g", { class: "nerve-alarm" }, alarms);
      svgEl("circle", { cx: x, cy: y, r: 0.44 }, g);
      svgEl("circle", { class: "badge", cx: x + 0.32, cy: y - 0.32, r: 0.17 }, g);
      const t = svgEl("text", { x: x + 0.32, y: y - 0.26 }, g);
      t.textContent = "!";
    }
  }
  return {
    name: "nerve",
    async intro(alive) {
      const cards = NERVE_GAMES.map(({ beats: line, spike, lost }, i) => {
        const x = (spike / (line.length - 1)) * 100, path = heartPath(line);
        const body = `<svg class="heart-card" viewBox="-4 -8 108 56" aria-hidden="true"><path class="heart-line" d="${path}"/><line class="heart-mark" x1="${x}" y1="-6" x2="${x}" y2="44"/><text class="heart-q" x="${x + 3}" y="2">??</text></svg>`;
        return card(i, `Game ${i + 1}`, body, `Threatened, then blundered · lost in ${lost}`);
      });
      const deck = await ctx.deal(cards, alive);
      if (!deck) return;
      deck.classList.add("is-leaving");
      await wait(500);
      deck.remove();
      rival.el.append(monitor);
      monitor.classList.add("is-born");
      for (let i = 0; i < 6; i++) { beat(62 + (i % 3)); await wait(120); }
    },
    ready(chess) { if (!monitor.isConnected) rival.el.append(monitor); paint(threats(chess), chess); },
    judge(before, move, after) {
      const was = new Set(threats(before)), now = threats(after), fresh = now.filter((sq) => !was.has(sq));
      const power = after.isCheck() ? 3 : Math.min(3, fresh.length + (fresh.some((sq) => WORTH[after.get(sq).type] >= 5) ? 1 : 0));
      return { hit: power > 0, power, squares: now };
    },
    onHit(verdict, chess) { paint(verdict.squares, chess); for (let i = 0; i < 3; i++) void wait(i * 200).then(() => beat(80 + verdict.power * 16 + i * 6)); },
    after(chess) { paint(threats(chess), chess); beat(63 + Math.random() * 3); },
    calm() { beat(62 + Math.random() * 3); },
    clear() { alarms?.remove(); },
  };
}

const TRAITS = { "scout-zone": zoneTrait, "scout-map": mapTrait, "scout-nerve": nerveTrait };

export function mountShow({ host, board, clock, stack, line, tell, variant }) {
  const { tween, wait } = clock, finale = createFinale({ board, clock }), showTaken = createTaken({ board, line, clock }), walk = createWalk({ board, clock });
  const fx = svgEl("svg", { class: "scout-fx trait-fx", viewBox: "0 0 8 8", "aria-hidden": "true" });
  stack.append(fx);
  const rival = createRival(host, { skin: "moss", name: "Moss" });
  host.classList.add("has-rival");
  let chess = new Chess(), ticket = 0, busy = false, intro = false, sure = 0.85, said = false;

  const place = () => {
    const box = host.getBoundingClientRect(), b = board.board.getBoundingClientRect();
    if (!b.width) return;
    const wide = box.right - b.right > 260;
    rival.el.classList.toggle("is-row", !wide);
    rival.el.style.setProperty("--rival-w", wide ? "180px" : "76px");
    if (wide) Object.assign(rival.el.style, { left: `${b.right - box.left + 44}px`, top: `${b.top - box.top + b.height * 0.72}px`, right: "", bottom: "" });
    else Object.assign(rival.el.style, { left: "14px", right: "", top: `${b.bottom - box.top + 46}px`, bottom: "" });
  };
  new ResizeObserver(place).observe(board.board);
  const lookAt = (square) => { const { x, y } = centerOf(square); rival.look((x - 4) / 4, (y - 4) / 4); };

  // Cards dealt out of Moss and onto the board, one at a time; null if cut short.
  async function deal(cards, alive) {
    const deck = document.createElement("div");
    deck.className = "trait-deck";
    deck.innerHTML = cards.join("");
    stack.append(deck);
    const from = rival.el.getBoundingClientRect();
    for (const [i, el] of [...deck.children].entries()) {
      if (!alive()) { deck.remove(); return null; }
      const box = el.getBoundingClientRect(), dx = from.left + from.width / 2 - (box.left + box.width / 2), dy = from.top + from.height / 2 - (box.top + box.height / 2);
      rival.mood("thinking");
      el.classList.add("is-in");
      await tween(520, (k) => { el.style.transform = `translate(${lerp(dx, 0, out(k))}px, ${lerp(dy, 0, out(k))}px) scale(${lerp(0.2, 1, out(k))}) rotate(${lerp(-14, (i - 1) * 3, out(k))}deg)`; });
      el.classList.add("is-read");
      lookAt(["c5", "e5", "g5"][i]);
      await wait(1050);
      rival.mood("worried");
    }
    if (!alive()) { deck.remove(); return null; }
    deck.classList.add("is-same");
    await wait(1100);
    if (!alive()) { deck.remove(); return null; }
    return deck;
  }
  const ctx = { fx, stack, rival, wait, tween, lookAt, deal, chess: () => chess, square: () => stack.getBoundingClientRect().width / 8, origin: () => stack.getBoundingClientRect() };
  const trait = (TRAITS[variant] || zoneTrait)(ctx);
  host.dataset.trait = trait.name;

  function show(lastMove = null, { carried = false, back = false } = {}) {
    const fen = chess.fen();
    board.setPosition({ fen, lastMove, carried, back, legalMoves: chess.turn() === "w" && !chess.isGameOver() && !busy ? localBoardInfo(fen).legal_moves : [] });
    tell(chess);
    showTaken(chess);
    if (chess.isCheckmate()) {
      const won = chess.turn() === "b";
      rival.mood(won ? "beaten" : "confident");
      rival.confidence(won ? 0 : 1);
      void finale.mate(chess, { won }).catch(() => {});
    } else if (chess.isCheck()) void finale.check(chess.board().flat().find((man) => man?.type === "k" && man.color === chess.turn()).square);
  }

  // ----- Thinking, drawn ------------------------------------------------------
  const arrowTo = (uci, cls) => {
    const a = centerOf(uci.slice(0, 2)), b = centerOf(uci.slice(2, 4)), g = svgEl("g", { class: cls }, fx);
    const len = Math.hypot(b.x - a.x, b.y - a.y), ux = (b.x - a.x) / len, uy = (b.y - a.y) / len;
    svgEl("path", { d: `M${a.x + ux * 0.25} ${a.y + uy * 0.25} L${b.x - ux * 0.18} ${b.y - uy * 0.18}` }, g);
    svgEl("circle", { cx: b.x, cy: b.y, r: 0.13 }, g);
    return { g, end: b };
  };
  // Struggling: it looks at its moves, best first, turns each down, and settles late.
  async function struggle(moves, pick, power, mine) {
    if (stillMotion()) return;
    const looks = (moves || []).map(({ uci }) => uci).filter((uci) => uci !== pick).slice(0, 1 + power);
    const each = 520 - power * 40;
    for (const uci of looks) {
      const { g, end } = arrowTo(uci, "rival-cand");
      lookAt(uci.slice(2, 4));
      await wait(each * 0.65);
      if (mine !== ticket) return g.remove();
      const x = svgEl("g", { class: "rival-no" }, g);
      svgEl("path", { d: `M${end.x - 0.17} ${end.y - 0.17} L${end.x + 0.17} ${end.y + 0.17} M${end.x + 0.17} ${end.y - 0.17} L${end.x - 0.17} ${end.y + 0.17}` }, x);
      g.classList.add("is-no");
      void wait(450).then(() => g.remove());
      await wait(each * 0.35);
    }
    const last = arrowTo(pick, "rival-cand is-settle");
    await wait(480);
    last.g.remove();
  }
  async function glance(uci) {
    if (stillMotion()) return;
    await wait(260);
    const { g } = arrowTo(uci, "rival-cand is-sure");
    await wait(300);
    g.remove();
  }
  // A worse move, but one a person could play: a pawn to two below its best.
  function worse(moves, fen) {
    if (!moves?.length) return pickReply(repliesTo(fen)).uci;
    const [best] = moves, aim = best.score - 1;
    const near = moves.filter(({ score }) => score <= best.score - 0.35 && score >= best.score - 2.5);
    return (near.sort((a, b) => Math.abs(a.score - aim) - Math.abs(b.score - aim))[0] || moves[1] || best).uci;
  }

  // ----- The reading, before the game -----------------------------------------
  async function scout() {
    intro = true;
    show();
    rival.mood("idle");
    rival.confidence(sure);
    const alive = () => intro;
    if (!stillMotion()) {
      await wait(500);
      if (intro) await trait.intro(alive);
    }
    if (!intro) return;
    intro = false;
    rival.mood("idle");
    rival.look(0, 0);
    trait.ready(chess);
    show();
  }
  function cutIntro() {
    if (!intro) return;
    intro = false;
    stack.querySelectorAll(".trait-deck, .trait-fly").forEach((el) => el.remove());
    fx.querySelectorAll(".map-tree").forEach((el) => el.remove());
    rival.look(0, 0);
    trait.ready(chess);
  }

  // ----- The game -------------------------------------------------------------
  async function play(uci) {
    if (busy || chess.turn() !== "w") return;
    cutIntro();
    const mine = ++ticket, before = new Chess(chess.fen());
    let move;
    try { move = chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] }); } catch { return; }
    busy = true;
    show(uci);
    if (chess.isGameOver()) { busy = false; trait.after?.(chess); return; }
    const thinking = weigh(chess.fen());
    const verdict = await trait.judge(before, move, chess);
    if (mine !== ticket) return;
    let reply;
    if (verdict.hit) {
      // Its weakness, found.
      trait.onHit(verdict, chess);
      sure = Math.max(0.04, sure - 0.12 * verdict.power);
      rival.confidence(sure);
      rival.mood(verdict.power >= 3 ? "panic" : "worried");
      const moves = await soon(thinking, 2600);
      if (mine !== ticket) return;
      reply = worse(moves, chess.fen());
      await struggle(moves, reply, verdict.power, mine);
    } else {
      // At home: quick, sure, its best.
      trait.calm?.();
      sure = Math.min(1, sure + 0.12);
      rival.confidence(sure);
      rival.mood("thinking");
      reply = trait.reply?.(chess, verdict) || null;
      if (!reply) {
        const moves = await soon(thinking, 1600);
        reply = moves?.[0]?.uci || pickReply(repliesTo(chess.fen())).uci;
      }
      if (mine !== ticket) return;
      await glance(reply);
      rival.mood("confident");
      if (verdict.bad && !said) { said = true; rival.speak("That's just a bad move.", 1600); }
    }
    if (mine !== ticket) return;
    chess.move({ from: reply.slice(0, 2), to: reply.slice(2, 4), promotion: reply[4] });
    busy = false;
    lookAt(reply.slice(2, 4));
    show(reply, { carried: true });
    trait.after?.(chess, verdict);
    if (!chess.isGameOver()) void wait(700).then(() => { if (mine === ticket) rival.mood(sure < 0.35 ? "worried" : sure > 0.8 ? "confident" : "idle"); });
    void weigh(chess.fen()); // ready for the next judgement
  }

  function rewind(plies) {
    ticket += 1;
    busy = false;
    void walk(chess, plies, () => {
      finale.clear();
      for (let i = 0; i < plies; i++) chess.undo();
      trait.clear?.();
      trait.ready(chess);
      rival.mood("idle");
      const last = chess.history({ verbose: true }).at(-1);
      show(last ? last.from + last.to : null, { back: true });
    });
  }

  place();
  void scout();
  return { play: (uci) => void play(uci), undo: () => rewind(chess.turn() === "b" ? 1 : 2), again: () => { sure = 0.85; rival.confidence(sure); rewind(chess.history().length); } };
}
