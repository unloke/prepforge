import "./scout-futures.css";
import "./teams-studio.css";
import "./scout-persona.css";
import { Chess } from "chess.js";
import { html } from "../../html.js";
import { pieceSvg } from "../../board/ui.js";
import { localBoardInfo } from "../../chess-local.js";
import { openingBook, positionOf } from "../../opening-start.js";
import { createFinale } from "./finale.js";
import { createWalk } from "./men.js";
import { centerOf, marksFor, pickReply } from "./position-marks.js";
import { answersTo } from "./sparring.js";
import { TAU, back, curve, inOut, lerp, out, ribbon, stillMotion, svgEl } from "./stage.js";
import { createTaken } from "./taken.js";
import { TEAM, createTeam } from "./teams-hands.js";
import { shareSquares } from "./scout-futures.js";

// Prototype (?demo=scout-persona, ?demo=scout-cast): Scout's first screen with
// someone to scout. One of the five from Teams plays the other side, with
// habits of their own: after each of the visitor's moves, the three moves they
// are likeliest to play stand on the board with their chances, their pointer
// weighs them, and picks one. "cast" lets the visitor switch between three of
// them; the same position then fans out differently.

const TASTES = {
  Kai: { open: /Sicilian|Gambit|Alekhine|Scandinavian|Najdorf|Dragon|Benoni|Dutch|King's Indian|Pirc|Modern|Grünfeld/, move: (move) => (move.captured ? 2.2 : 1) * (move.san.includes("+") ? 2 : 1) },
  Mia: { open: /French|Caro|Slav|Declined|London|Petrov|Berlin|Semi|Nimzo|Catalan|Queen's Indian|Philidor/, move: (move) => (move.captured || move.san.includes("+") ? 0.7 : 1.4) },
  Leo: { open: /Italian|Ruy|Spanish|Open Game|Scotch|Four Knights|Giuoco|Two Knights|Queen's Gambit|English|Vienna/, move: (move) => (/[NB]/.test(move.piece.toUpperCase()) && /[18]/.test(move.from[1]) ? 1.8 : 1) },
};
const SHOWN = 3;

// A player's chances: the book's or Stockfish's, leaned toward what they like.
export function leanedReplies(fen, replies, who) {
  const taste = TASTES[who], { entries } = openingBook();
  const leaned = replies.map((reply) => {
    const chess = new Chess(fen), move = chess.move({ from: reply.uci.slice(0, 2), to: reply.uci.slice(2, 4), promotion: reply.uci[4] }), at = positionOf(chess.fen());
    const liked = entries.some((entry) => entry.at.includes(at) && taste.open.test(entry.name));
    return { ...reply, share: reply.share * (liked ? 5 : 1) * taste.move(move) };
  });
  const sum = leaned.reduce((total, { share }) => total + share, 0);
  return leaned.map((reply) => ({ ...reply, share: reply.share / sum })).sort((a, b) => b.share - a.share);
}

export function mountShow({ host, board, clock, stack, line, tell, variant }) {
  const { tween, wait } = clock, finale = createFinale({ board, clock }), showTaken = createTaken({ board, line, clock }), walk = createWalk({ board, clock });
  const cast = variant === "scout-cast" ? ["Kai", "Mia", "Leo"] : ["Kai"];
  let who = cast[0];
  const paths = svgEl("svg", { class: "futures-paths", viewBox: "0 0 8 8", "aria-hidden": "true" });
  const layer = document.createElement("div"), tags = document.createElement("div");
  layer.className = "futures";
  tags.className = "future-tags";
  stack.append(paths, layer, tags);
  host.classList.add("is-persona");
  // The pointer of whoever is playing, as on Teams.
  const hands = svgEl("svg", { class: "studio", "aria-hidden": "true" });
  host.append(hands);
  const scene = svgEl("g", {}, hands), defs = svgEl("defs", {}, hands);
  let square = 80, seat = { x: 8.9, y: 1.2 };
  const { team, paintHand, go, press } = createTeam({ scene, defs, clock, scale: () => square });
  const handOf = (name) => team[TEAM.indexOf(name)];
  for (const hand of team) hand.el.style.display = hand === handOf(who) ? "" : "none";
  // The cast, by name: whose habits the board shows.
  if (cast.length > 1) {
    line.querySelector(".first-turns").insertAdjacentHTML("beforebegin", html`<span class="cast" role="group" aria-label="Who plays Black">${cast.map((name) => html`<button type="button" class="cast-tag who-${TEAM.indexOf(name)}" data-who="${name}" aria-pressed="${name === who}">${name}</button>`)}</span>`);
    line.querySelector(".cast").addEventListener("click", (event) => { const name = event.target.closest("[data-who]")?.dataset.who; if (name) void switchTo(name); });
  }
  let chess = new Chess(), futures = [], chosen = null, looking = null, turn = 0;

  function show(options = {}) {
    const fen = chess.fen();
    board.setPosition({ fen, legalMoves: futures.length || chess.turn() !== "w" ? [] : localBoardInfo(fen).legal_moves, ...options });
    tell(chess);
    showTaken(chess);
    if (chess.isCheckmate()) void finale.mate(chess, { won: chess.turn() === "b" }).catch(() => {});
    else if (chess.isCheck()) void finale.check(chess.board().flat().find((man) => man?.type === "k" && man.color === chess.turn()).square);
  }
  const stand = (it, { x, y, size }) => {
    it.el.style.translate = `${(x / it.at.w - 0.5) * 100}% ${(y / it.at.h - 0.5) * 100}%`;
    it.el.style.setProperty("--size", size);
  };
  const put = (it, k) => {
    const lift = Math.sin(Math.PI * Math.min(1, k)) * Math.min(0.5, 0.12 * Math.hypot(it.to.x - it.from.x, it.to.y - it.from.y));
    stand(it, { x: lerp(it.from.x, it.at.x, k), y: lerp(it.from.y, it.at.y, k) - lift, size: lerp(1, it.at.size, Math.min(1, k)) });
  };
  const fade = (square, to) => { const man = board.squares.get(square)?.querySelector(".piece"); if (man) man.style.opacity = to; };

  function look(future) {
    if (looking === future || chosen) return;
    looking = future;
    layer.classList.toggle("is-looking", !!future);
    for (const it of futures) it.el.classList.toggle("is-seen", it === future);
    const next = future && !future.chess.isGameOver() ? marksFor(future.chess.fen()).find((mark) => mark.ink === "g" && mark.from) : null;
    board.setBranchArrows(next ? [next.from + next.to] : []);
    tell(future?.chess || chess);
  }

  // The hand over a future, a little above its middle.
  const over = (it) => ({ x: it.at.x + 0.12, y: it.at.y + 0.1 });

  async function open() {
    const mine = ++turn, fen = chess.fen(), replies = leanedReplies(fen, await answersTo(fen), who);
    if (mine !== turn) return;
    const top = replies.slice(0, SHOWN), most = top[0].share, parts = shareSquares(top);
    futures = top.map((reply, i) => {
      const after = new Chess();
      for (const san of chess.history()) after.move(san);
      const move = after.move({ from: reply.uci.slice(0, 2), to: reply.uci.slice(2, 4), promotion: reply.uci[4] });
      const piece = move.promotion || move.piece;
      return { ...reply, move, chess: after, solid: 0.42 + 0.53 * (reply.share / most), from: centerOf(move.from), to: centerOf(move.to), at: parts[i], piece: move.color === "w" ? piece.toUpperCase() : piece };
    });
    layer.innerHTML = html`${futures.map(({ move, piece, share }) => html`<button type="button" class="future" aria-label="${move.san}, ${Math.round(share * 100)}%">${pieceSvg(piece)}</button>`)}`;
    tags.innerHTML = html`${futures.map(({ share }, i) => html`<span class="future-share who-${TEAM.indexOf(who)}${i ? "" : " is-top"}">${Math.max(1, Math.round(share * 100))}%</span>`)}`;
    futures.forEach((it, i) => {
      it.el = layer.children[i];
      it.tag = tags.children[i];
      it.tag.style.left = `${(it.at.x + 0.5 * it.at.w - 0.04) * 12.5}%`;
      it.tag.style.top = `${(it.at.y + 0.5 * it.at.h - 0.02) * 12.5}%`;
      it.el.style.setProperty("--w", it.at.w);
      it.el.style.setProperty("--h", it.at.h);
      it.path = svgEl("path", { d: "" }, paths);
      it.bow = (i % 2 ? 1 : -1) * (it.move.piece === "n" ? 0.22 : 0.13);
      it.el.addEventListener("pointerenter", () => look(it));
      it.el.addEventListener("pointerleave", () => look(null));
      it.el.addEventListener("focus", () => look(it));
      it.el.addEventListener("blur", () => look(null));
      it.el.addEventListener("click", () => void settle(it));
      put(it, 0);
    });
    for (const it of futures) {
      fade(it.move.from, 0.32);
      if (it.move.captured) fade(it.move.to, 0.35);
    }
    await tween(560 + futures.length * 70, (_, raw) => futures.forEach((it, i) => {
      const k = Math.max(0, Math.min(1, raw * (1 + futures.length * 0.1) - i * 0.1));
      put(it, back(k));
      it.el.style.opacity = it.solid * out(k);
      it.tag.style.opacity = Math.max(0, k * 2 - 1);
      it.path.setAttribute("d", k > 0.05 ? ribbon(curve(it.from, it.at, it.bow, 18, Math.min(1, k)), (n) => (0.03 + 0.3 * it.share) * (0.25 + 0.75 * n)) : "");
    }));
    if (mine !== turn || chosen) return;
    if (!stillMotion()) clock.every((now) => {
      if (mine !== turn || chosen) return false;
      futures.forEach((it, i) => { it.el.style.opacity = it === looking ? 1 : (looking ? 0.16 : it.solid * (0.9 + 0.1 * Math.sin(now / 520 + i * 1.9))); });
      return true;
    });
    // They weigh their likeliest moves, then choose.
    const hand = handOf(who), pick = pickReply(futures);
    try {
      for (const it of futures.slice(0, 2)) {
        await go(hand, over(it), { ms: 420 });
        await wait(it === futures[0] ? 520 : 360);
        if (mine !== turn || chosen) return;
      }
      await go(hand, over(pick), { ms: 360 });
      await wait(200);
      if (mine !== turn || chosen) return;
      await press(hand, true);
      await press(hand, false);
      if (mine === turn && !chosen) void settle(pick);
    } catch (error) {
      if (error?.name !== "AbortError") throw error;
    }
  }

  async function settle(future) {
    if (chosen || !futures.includes(future)) return;
    looking = null;
    chosen = future;
    const mine = ++turn;
    board.setBranchArrows([]);
    layer.classList.remove("is-looking");
    const gone = futures.filter((it) => it !== future);
    const dust = gone.flatMap((it, n) => Array.from({ length: Math.round(6 + it.share * 26) }, (_, i) => {
      const a = i * 2.4 + n, r = 0.32 * Math.sqrt((i % 9) / 9), from = { x: it.at.x + Math.cos(a) * r * it.at.size, y: it.at.y + Math.sin(a) * r * 1.2 * it.at.size };
      return { el: svgEl("circle", { r: 0.025 + 0.02 * ((i * 7) % 3), class: "dust" }, paths), from, drift: { x: from.x + Math.cos(a) * 0.35, y: from.y + Math.sin(a) * 0.35 - 0.12 }, late: ((i * 5) % 11) / 11 * 0.35 };
    }));
    const was = gone.map((it) => Number(it.el.style.opacity) || it.solid), solid = Number(future.el.style.opacity) || future.solid;
    for (const it of futures) it.tag.classList.add("is-gone");
    void go(handOf(who), seat, { ms: 520 }).catch(() => {});
    await tween(760, (_, raw) => {
      gone.forEach((it, i) => { it.el.style.opacity = was[i] * Math.max(0, 1 - raw * 4); it.path.style.opacity = 1 - Math.min(1, raw * 2); });
      future.path.style.opacity = 1 - raw;
      future.el.style.opacity = lerp(solid, 1, Math.min(1, raw * 1.6));
      const grown = out(Math.min(1, raw * 2));
      stand(future, { x: lerp(future.at.x, future.to.x, grown), y: lerp(future.at.y, future.to.y, grown), size: lerp(future.at.size, 1, grown) + 0.1 * Math.sin(Math.PI * raw) });
      for (const { el, from, drift, late } of dust) {
        const k = Math.max(0, Math.min(1, (raw - late) / 0.65)), pull = inOut(k), out1 = Math.min(1, k * 2.5);
        const x = lerp(lerp(from.x, drift.x, out1), future.to.x, pull), y = lerp(lerp(from.y, drift.y, out1), future.to.y, pull);
        const swirl = Math.sin(pull * Math.PI) * 0.35, a = pull * TAU * 0.6;
        el.setAttribute("cx", x + Math.cos(a) * swirl);
        el.setAttribute("cy", y + Math.sin(a) * swirl);
        el.style.opacity = Math.min(1, raw * 6) * (1 - pull ** 6);
      }
    });
    if (mine !== turn) return;
    clear();
    chess = future.chess;
    show({ lastMove: future.uci, carried: true });
  }

  function clear() {
    turn += 1;
    for (const it of futures) {
      fade(it.move.from, "");
      if (it.move.captured) fade(it.move.to, "");
    }
    futures = [];
    chosen = looking = null;
    layer.classList.remove("is-looking");
    layer.innerHTML = paths.innerHTML = tags.innerHTML = "";
    board.setBranchArrows([]);
  }

  // Someone else at the board: their move here, instead of the last one's.
  async function switchTo(name) {
    if (name === who) return;
    const before = handOf(who);
    who = name;
    for (const tag of line.querySelectorAll(".cast-tag")) tag.setAttribute("aria-pressed", String(tag.dataset.who === name));
    const hand = handOf(name);
    Object.assign(hand, { x: before.x, y: before.y });
    before.el.style.display = "none";
    hand.el.style.display = "";
    paintHand(hand);
    const fanned = futures.length && !chosen;
    clear();
    if (!fanned && chess.turn() === "w" && chess.history().length) chess.undo();
    show({ back: true, lastMove: chess.history({ verbose: true }).at(-1) ? chess.history({ verbose: true }).at(-1).lan : null });
    if (chess.turn() === "b" && !chess.isGameOver()) void open();
  }

  function rewind(plies) {
    clear();
    void walk(chess, plies, () => {
      finale.clear();
      for (let i = 0; i < plies; i++) chess.undo();
      const last = chess.history({ verbose: true }).at(-1);
      show({ back: true, lastMove: last ? last.from + last.to : null });
    });
  }

  async function play(uci) {
    chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
    show({ lastMove: uci });
    const mine = turn;
    await wait(200);
    if (mine === turn && !chess.isGameOver()) void open();
  }

  // ----- Where the pointer waits ------------------------------------------------
  const place = () => {
    const box = host.getBoundingClientRect(), board_ = board.board.getBoundingClientRect();
    if (!board_.width) return;
    square = board_.width / 8;
    scene.setAttribute("transform", `translate(${board_.left - box.left} ${board_.top - box.top}) scale(${square})`);
    const wide = box.right - board_.right > 200;
    seat = wide ? { x: 8.8, y: 1.3 } : { x: 6.9, y: 8.75 };
    const hand = handOf(who);
    if (!hand.busy) paintHand(Object.assign(hand, seat));
  };
  new ResizeObserver(place).observe(board.board);
  place();

  board.board.addEventListener("pointerdown", () => { if (futures.length && !chosen) void settle(pickReply(futures)); });
  show();
  void wait(700).then(async () => {
    if (chess.history().length) return;
    chess.move("e4");
    show({ lastMove: "e2e4", cue: false });
    await wait(260);
    void open();
  });
  return { play: (uci) => void play(uci), undo: () => rewind(chess.turn() === "b" ? 1 : 2), again: () => rewind(chess.history().length) };
}
