import "./finale.css";
import { squareCenter } from "../../board-arrows.js";
import { playSound } from "../../core/sound.js";
import { inkArrow, inkRing, isHop } from "../../board/ink.js";
import { centerOf, nameOf } from "./position-marks.js";
import { TAU, lerp, out, svgEl } from "./stage.js";

// How a game on a first screen ends. The check is drawn, then every square the
// king could have fled to is closed, and the king falls.

const INKS = ["g", "r", "b", "y"];

// The mated king, who gives check, and the squares it cannot go to.
export function netOf(chess) {
  const color = chess.turn(), king = chess.board().flat().find((man) => man?.type === "k" && man.color === color).square;
  const { x, y } = centerOf(king), around = [[0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1]];
  return {
    king, checks: chess.attackers(king, color === "w" ? "b" : "w"),
    shut: around.map(([dx, dy]) => [x + dx - 0.5, y + dy - 0.5]).filter(([a, b]) => a >= 0 && a < 8 && b >= 0 && b < 8)
      .map(([a, b]) => nameOf(a, b)).filter((square) => chess.get(square)?.color !== color),
  };
}

export function endingOf(chess) {
  if (!chess.isGameOver()) return "";
  const moves = Math.ceil(chess.history().length / 2);
  if (chess.isCheckmate()) return chess.turn() === "b" ? `Checkmate in ${moves}` : `Mated in ${moves}`;
  if (chess.isStalemate()) return "Stalemate";
  return chess.isThreefoldRepetition() ? "Draw by repetition" : "Draw";
}

export function createFinale({ board, clock }) {
  const { tween, wait } = clock, layer = svgEl("svg", { class: "annotations finale", viewBox: "0 0 100 100", "aria-hidden": "true" });
  board.overlay.after(layer);
  // The check and the king's closed squares, drawn as far as `k`.
  function netFor(chess) {
    const { king, checks, shut } = netOf(chess), at = (square) => squareCenter(square, board.orientation), n = shut.length;
    const arrows = checks.map((from) => ({ el: draw("r"), from: at(from), to: at(king) })), rings = shut.map((square) => ({ el: draw("r"), at: at(square) }));
    return (k) => {
      const part = (start, end) => Math.max(0, Math.min(1, (k - start) / (end - start)));
      for (const { el, from, to } of arrows) el.setAttribute("d", k > 0.02 ? inkArrow({ from, to, elbow: isHop({ from, to }) ? 1 : 0, short: 3.6, upto: out(part(0, 0.35)) }) : "");
      rings.forEach(({ el, at: center }, i) => el.setAttribute("d", inkRing(center, part(0.35 + (0.4 * i) / n, 0.6 + (0.4 * (i + 1)) / n))));
    };
  }
  const draw = (ink) => svgEl("path", { class: `annot-ink annot-user brush-${ink}` }, layer);
  const men = () => [...board.squares.values()].flatMap((square) => [...square.querySelectorAll(".piece")]);
  let work = new AbortController();

  function clear() {
    work.abort();
    work = new AbortController();
    layer.innerHTML = "";
    board.board.classList.remove("is-over");
    for (const square of board.squares.values()) square.classList.remove("is-falling");
    for (const man of men()) man.style.opacity = man.style.transform = "";
  }

  // A check: one red ring closes on the king and lets go.
  async function check(square) {
    const el = draw("r"), center = squareCenter(square, board.orientation), { signal } = work;
    try {
      await tween(260, (k) => el.setAttribute("d", inkRing(center, k)), { signal });
      await tween(420, (k) => { el.style.opacity = 1 - k; }, { signal });
    } catch { /* the position moved on */ } finally { el.remove(); }
  }

  async function mate(chess, { won }) {
    clear();
    const { signal } = work, { king, checks, shut } = netOf(chess), at = (square) => squareCenter(square, board.orientation), home = at(king);
    board.squares.get(king).classList.remove("is-fallen"); // here it waits for the net
    board.board.classList.add("is-over");
    const cast = new Set([king, ...checks, ...shut, ...shut.flatMap((square) => chess.attackers(square, chess.turn() === "b" ? "w" : "b"))]);
    for (const [name, square] of board.squares) if (!cast.has(name)) for (const man of square.querySelectorAll(".piece")) man.style.opacity = 0.28;
    await wait(220, signal);
    await tween(700 + 60 * shut.length, netFor(chess), { signal, ease: (k) => k });
    // It falls away from the piece that gives check, bounces once and lies.
    const cell = board.squares.get(king), man = cell.querySelector(".piece"), way = at(checks[0]).x > home.x ? -1 : 1;
    cell.classList.add("is-falling");
    let hit = false;
    await tween(640, (_, raw) => {
      const k = raw < 0.55 ? (raw / 0.55) ** 2 : 1 - 0.16 * Math.sin(Math.PI * Math.min(1, (raw - 0.55) / 0.45));
      man.style.transform = `rotate(${way * 84 * k}deg)`;
      if (raw >= 0.55 && !hit) {
        hit = true;
        playSound("capture");
        if (won) void splash(home, signal);
      }
    }, { signal });
    playSound(won ? "complete" : "wrong");
  }

  function splash({ x, y }, signal) {
    const drops = Array.from({ length: 36 }, (_, i) => {
      const a = i * 2.39996, far = 9 + ((i * 37) % 23);
      return { el: svgEl("circle", { class: `splash brush-${INKS[i % 4]}`, r: 0.5 + ((i * 7) % 5) * 0.32 }, layer), dx: Math.cos(a) * far, dy: Math.sin(a) * far, a };
    });
    return tween(1100, (_, raw) => {
      const k = out(Math.min(1, raw * 1.8));
      for (const { el, dx, dy, a } of drops) {
        el.setAttribute("transform", `translate(${x + dx * k} ${y + dy * k + 5 * raw * raw}) rotate(${(a * 360) / TAU}) scale(${lerp(2.1, 1, k)} ${lerp(0.6, 1, k)})`);
        el.style.opacity = Math.min(1, (1 - raw) * 2.2);
      }
    }, { signal }).catch(() => {}).then(() => { for (const { el } of drops) el.remove(); });
  }

  return { check, clear, mate, netFor };
}
