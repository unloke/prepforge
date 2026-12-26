import "./scout-futures.css";
import { Chess } from "chess.js";
import { html } from "../../html.js";
import { pieceSvg } from "../../board/ui.js";
import { localBoardInfo } from "../../chess-local.js";
import { createFinale } from "./finale.js";
import { boardTranslate, createWalk } from "./men.js";
import { centerOf, marksFor, pickReply } from "./position-marks.js";
import { answersTo } from "./sparring.js";
import { TAU, back, curve, inOut, lerp, out, ribbon, stillMotion, svgEl } from "./stage.js";
import { createTaken } from "./taken.js";

// Scout's first screen: the visitor moves, and every answer the other side may
// give stands on the board at once, as solid as it is likely. Point at one to
// see what comes after it; choose it, or let chance choose, and the others turn
// to dust that gathers in the piece that moved.

const HOLD_MS = 3400;

// Replies that end on one square share it: each has its own part to stand on.
export function shareSquares(replies) {
  return replies.map((reply) => {
    const square = reply.uci.slice(2, 4), group = replies.filter(({ uci }) => uci.slice(2, 4) === square), n = group.length, i = group.indexOf(reply);
    const across = Math.ceil(Math.sqrt(n)), down = Math.ceil(n / across), row = Math.floor(i / across);
    const inRow = row === down - 1 ? n - row * across : across, { x, y } = centerOf(square);
    return { w: 1 / inRow, h: 1 / down, size: n === 1 ? 1 : 1.24 / across, x: x - 0.5 + ((i % across) + 0.5) / inRow, y: y - 0.5 + (row + 0.5) / down };
  });
}

export function mountShow({ board, clock, stack, line, tell }) {
  const { tween, wait } = clock, finale = createFinale({ board, clock }), showTaken = createTaken({ board, line, clock }), walk = createWalk({ board, clock });
  const paths = svgEl("svg", { class: "futures-paths", viewBox: "0 0 8 8", "aria-hidden": "true" });
  const layer = document.createElement("div");
  layer.className = "futures";
  stack.append(paths, layer);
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
    it.el.style.transform = boardTranslate(x, y, it.at);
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

  async function open({ keep = false } = {}) {
    const mine = ++turn, replies = await answersTo(chess.fen());
    if (mine !== turn) return;
    const most = replies[0].share, parts = shareSquares(replies);
    futures = replies.map((reply, i) => {
      const after = new Chess();
      for (const san of chess.history()) after.move(san);
      const move = after.move({ from: reply.uci.slice(0, 2), to: reply.uci.slice(2, 4), promotion: reply.uci[4] });
      const piece = move.promotion || move.piece;
      return { ...reply, move, chess: after, solid: 0.3 + 0.62 * (reply.share / most), from: centerOf(move.from), to: centerOf(move.to), at: parts[i], piece: move.color === "w" ? piece.toUpperCase() : piece };
    });
    layer.innerHTML = html`${futures.map(({ move, piece }) => html`<button type="button" class="future" aria-label="${move.san}">${pieceSvg(piece)}</button>`)}`;
    futures.forEach((it, i) => {
      it.el = layer.children[i];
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
    await tween(620 + futures.length * 70, (_, raw) => futures.forEach((it, i) => {
      const k = Math.max(0, Math.min(1, raw * (1 + futures.length * 0.1) - i * 0.1));
      put(it, back(k));
      it.el.style.opacity = it.solid * out(k);
      it.path.setAttribute("d", k > 0.05 ? ribbon(curve(it.from, it.at, it.bow, 18, Math.min(1, k)), (n) => (0.03 + 0.26 * it.share) * (0.25 + 0.75 * n)) : "");
    }));
    if (mine !== turn || chosen) return;
    // Nothing is settled yet: each one wavers around its own chance.
    let last;
    if (!stillMotion()) clock.every((now) => {
      if (mine !== turn || chosen || stillMotion()) return false;
      const blend = 1 - Math.exp(-(now - (last ?? now)) / 60);
      last = now;
      futures.forEach((it, i) => {
        const idle = it.solid * (0.9 + 0.1 * Math.sin(now / 520 + i * 1.9));
        it.el.style.opacity = lerp(Number(it.el.style.opacity), looking ? (it === looking ? 1 : 0.16) : idle, blend);
      });
      return true;
    });
    if (keep) return;
    for (let left = HOLD_MS; left > 0; left -= 200) {
      await wait(200);
      if (mine !== turn || chosen) return;
      if (looking) left = HOLD_MS / 2;
    }
    void settle(pickReply(futures));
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
    await tween(820, (_, raw) => {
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
    layer.innerHTML = paths.innerHTML = "";
    board.setBranchArrows([]);
  }

  // Back to the visitor's last choice, or to the start.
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

  // A press on the board while the answers stand is "get on with it".
  board.board.addEventListener("pointerdown", () => { if (futures.length && !chosen) void settle(pickReply(futures)); });
  show();
  void wait(700).then(async () => {
    if (chess.history().length) return;
    chess.move("e4");
    show({ lastMove: "e2e4", cue: false });
    await wait(260);
    void open({ keep: true });
  });
  return { play: (uci) => void play(uci), undo: () => rewind(chess.turn() === "b" ? 1 : 2), again: () => rewind(chess.history().length) };
}
