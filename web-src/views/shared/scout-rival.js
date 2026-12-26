import "./scout-rival.css";
import { Chess } from "chess.js";
import { html } from "../../html.js";
import { localBoardInfo } from "../../chess-local.js";
import { createFinale } from "./finale.js";
import { createWalk } from "./men.js";
import { centerOf, pickReply, repliesTo } from "./position-marks.js";
import { createRival } from "./rival-figure.js";
import { answersTo, soon, weigh } from "./sparring.js";
import { lerp, inOut, stillMotion, svgEl } from "./stage.js";
import { createTaken } from "./taken.js";

// Prototype (?demo=scout-rival / scout-bot): Scout's idea as a game against
// someone you have scouted. First Scout reads its games: they fly past, a lens
// goes over the board and stops on the habit it never shakes. Play into that
// habit and it squirms, thinks too long and plays the move it always plays;
// play anything else and it relaxes and plays its best.

// Its habit, from its games: the Philidor, the pin, and lost after dxe5.
const SCRIPT = [
  { you: "e2e4", it: "e7e5", nerves: 0 },
  { you: "g1f3", it: "d7d6", nerves: 0 },
  { you: "d2d4", it: "c8g4", nerves: 1, say: "The pin. Always the pin." },
  { you: "d4e5", it: "g4f3", nerves: 2 },
  { you: "d1f3", it: "d6e5", nerves: 2 },
  { you: "f1c4", it: "g8f6", nerves: 3 },
  { you: "f3b3", it: "d8e7", nerves: 3, threats: ["b7", "f7"] },
];
const PLAN = ["e2e4", "g1f3", "d2d4", "d4e5"];
const THINK = [520, 1000, 1500, 2100];
const MOODS = ["thinking", "thinking", "worried", "panic"];

export function mountShow({ host, board, clock, stack, line, tell, variant }) {
  const { tween, wait } = clock, finale = createFinale({ board, clock }), showTaken = createTaken({ board, line, clock }), walk = createWalk({ board, clock });
  const bot = variant === "scout-bot", name = bot ? "Bolt-7" : "Moss";
  const fx = svgEl("svg", { class: "scout-fx", viewBox: "0 0 8 8", "aria-hidden": "true" });
  stack.append(fx);
  stack.insertAdjacentHTML("beforeend", html`<div class="scout-note" hidden></div>`);
  const note = stack.querySelector(".scout-note");
  const rival = createRival(host, { skin: bot ? "bot" : "moss", name });
  host.classList.add("has-rival");
  let chess = new Chess(), step = 0, onScript = true, ticket = 0, busy = false;

  const place = () => {
    const box = host.getBoundingClientRect(), b = board.board.getBoundingClientRect();
    if (!b.width) return;
    const wide = box.right - b.right > 260;
    rival.el.style.setProperty("--rival-w", wide ? "150px" : "92px");
    if (wide) Object.assign(rival.el.style, { left: `${b.right - box.left + 40}px`, top: `${b.top - box.top + 6}px`, right: "", bottom: "" });
    else Object.assign(rival.el.style, { left: "", right: "4px", top: `${b.bottom - box.top + 34}px`, bottom: "" });
  };
  new ResizeObserver(place).observe(board.board);

  function show(lastMove = null, { carried = false, back = false } = {}) {
    const fen = chess.fen();
    board.setPosition({ fen, lastMove, carried, back, legalMoves: chess.turn() === "w" && !chess.isGameOver() && !busy ? localBoardInfo(fen).legal_moves : [] });
    tell(chess);
    showTaken(chess);
    if (chess.isCheckmate()) { rival.mood(chess.turn() === "b" ? "beaten" : "confident"); void finale.mate(chess, { won: chess.turn() === "b" }).catch(() => {}); }
    else if (chess.isCheck()) void finale.check(chess.board().flat().find((man) => man?.type === "k" && man.color === chess.turn()).square);
  }
  const say = (text, ms = 3200) => {
    note.textContent = text;
    note.hidden = !text;
    note.classList.remove("is-in");
    void note.offsetWidth;
    note.classList.add("is-in");
    if (text && ms) { const mine = ticket; void wait(ms).then(() => { if (mine === ticket && note.textContent === text) note.hidden = true; }); }
  };
  const suggest = () => board.setBranchArrows(onScript && SCRIPT[step] && chess.turn() === "w" ? [SCRIPT[step].you] : [], onScript && SCRIPT[step] ? SCRIPT[step].you : null);
  const lookAt = (square) => { const { x, y } = centerOf(square); rival.look((x - 4) / 4, (y - 4) / 4); };

  // ----- Reading its games ------------------------------------------------------
  async function scout() {
    busy = true;
    show();
    rival.mood("idle");
    if (stillMotion()) { busy = false; show(); return reveal(); }
    await wait(700);
    // Its games fly out of it and across the board.
    const from = rival.el.getBoundingClientRect(), b = board.board.getBoundingClientRect(), sq = b.width / 8;
    const start = { x: (from.left + from.width / 2 - b.left) / sq, y: (from.top + from.height / 2 - b.top) / sq };
    const cards = Array.from({ length: 9 }, (_, i) => {
      const g = svgEl("g", { class: "scout-card" }, fx);
      svgEl("rect", { x: -0.42, y: -0.55, width: 0.84, height: 1.1, rx: 0.08 }, g);
      for (let k = 0; k < 3; k++) svgEl("path", { d: `M-0.26 ${-0.3 + k * 0.22} H${0.1 + (k % 2) * 0.14}` }, g);
      return { g, to: { x: 1 + (i % 5) * 1.5, y: 1.3 + Math.floor(i / 5) * 1.7 }, spin: (i - 4) * 7 };
    });
    rival.mood("thinking");
    await tween(1100, (_, raw) => cards.forEach(({ g, to, spin }, i) => {
      const t = Math.max(0, Math.min(1, raw * 1.6 - i * 0.07)), e = inOut(t);
      g.setAttribute("transform", `translate(${lerp(start.x, to.x, e)} ${lerp(start.y, to.y, e) - Math.sin(Math.PI * e) * 1.4}) rotate(${spin * e}) scale(${0.4 + 0.6 * e})`);
      g.style.opacity = String(Math.min(1, t * 3));
    }), { ease: (k) => k });
    // The lens reads them, then goes over the board.
    const lens = svgEl("g", { class: "scout-lens" }, fx);
    svgEl("circle", { r: 0.95 }, lens);
    svgEl("path", { d: "M0.68 0.68 L1.5 1.5" }, lens);
    const path = [{ x: 1, y: 1.4 }, { x: 7, y: 1.4 }, { x: 7, y: 3.2 }, { x: 1.5, y: 3.2 }, { x: 4.5, y: 5.5 }, { x: 6.5, y: 0.5 }];
    await tween(2000, (k) => {
      const at = k * (path.length - 1), i = Math.min(path.length - 2, Math.floor(at)), f = at - i, p = { x: lerp(path[i].x, path[i + 1].x, inOut(f)), y: lerp(path[i].y, path[i + 1].y, inOut(f)) };
      lens.setAttribute("transform", `translate(${p.x} ${p.y})`);
      for (const { g, to } of cards) g.style.opacity = String(Math.hypot(to.x - p.x, to.y - p.y) < 1.1 ? 1 : 0.55 - k * 0.4);
    });
    for (const { g } of cards) g.remove();
    // It stops on the pin.
    const pin = centerOf("g4");
    await tween(500, (k) => lens.setAttribute("transform", `translate(${lerp(6.5, pin.x, inOut(k))} ${lerp(0.5, pin.y, inOut(k))}) scale(${1 + 0.3 * inOut(k)})`));
    lookAt("g4");
    rival.mood("worried");
    await wait(400);
    lens.remove();
    busy = false;
    await reveal();
  }

  // Its habit, drawn: the plan that walks into it, and where it cracks.
  async function reveal() {
    const marks = svgEl("g", { class: "scout-plan" }, fx);
    PLAN.forEach((uci, i) => {
      const a = centerOf(uci.slice(0, 2)), b = centerOf(uci.slice(2, 4));
      const g = svgEl("g", { class: "plan-step", style: `--i:${i}` }, marks);
      svgEl("path", { d: `M${a.x} ${a.y} L${b.x} ${b.y}` }, g);
      svgEl("circle", { cx: b.x, cy: b.y, r: 0.2 }, g);
      const t = svgEl("text", { x: b.x + 0.26, y: b.y - 0.2 }, g);
      t.textContent = String(i + 1);
    });
    const crack = svgEl("g", { class: "scout-crack" }, fx), g4 = centerOf("g4");
    svgEl("circle", { cx: g4.x, cy: g4.y, r: 0.46 }, crack);
    svgEl("path", { d: `M${g4.x - 0.3} ${g4.y - 0.38} l0.18 0.26 -0.12 0.16 0.2 0.24 -0.08 0.2` }, crack);
    say(`Scouted from its games: ${name} always pins with …Bg4, then loses its way after dxe5.`, 0);
    rival.mood("idle");
    rival.look(0, 0);
    await wait(stillMotion() ? 0 : 3400);
    marks.classList.add("is-going");
    await wait(stillMotion() ? 0 : 400);
    marks.remove();
    note.hidden = true;
    suggest();
    show();
  }

  // ----- The game -------------------------------------------------------------
  async function play(uci) {
    if (busy) return;
    const mine = ++ticket;
    chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
    board.setBranchArrows([]);
    lookAt(uci.slice(2, 4));
    const planned = onScript && SCRIPT[step];
    if (planned && uci.slice(0, 4) !== planned.you) {
      onScript = false;
      say(`Off its habit, ${name} is at home.`);
    }
    busy = true;
    show(uci);
    if (chess.isGameOver()) { busy = false; return; }
    let reply;
    if (onScript && planned) {
      // It walks into its own habit, and feels it.
      rival.mood(MOODS[planned.nerves]);
      if (planned.say) rival.speak(planned.say, 2200);
      await wait(stillMotion() ? 0 : THINK[planned.nerves]);
      reply = planned.it;
      step += 1;
    } else {
      // Nothing it fears here: a quick look, its best move, and pleased with it.
      rival.mood(onScript ? "thinking" : "confident");
      const best = await soon(weigh(chess.fen()), 1400);
      await wait(stillMotion() ? 0 : onScript ? 700 : 260);
      reply = onScript ? pickReply(await answersTo(chess.fen())).uci : best?.[0]?.uci || pickReply(repliesTo(chess.fen())).uci;
    }
    if (mine !== ticket) return;
    chess.move({ from: reply.slice(0, 2), to: reply.slice(2, 4), promotion: reply[4] });
    busy = false;
    lookAt(reply.slice(2, 4));
    show(reply, { carried: true });
    const done = SCRIPT[step - 1];
    if (onScript && done?.threats && done.it === reply) {
      rival.mood("shocked");
      for (const square of done.threats) {
        const { x, y } = centerOf(square), ring = svgEl("circle", { class: "scout-threat", cx: x, cy: y, r: 0.45 }, fx);
        void wait(3200).then(() => ring.remove());
      }
      say(`Two threats at once. ${name} never saw this coming in its games either.`);
      void wait(1600).then(() => { if (mine === ticket) rival.mood("worried"); });
    } else if (!onScript) void wait(900).then(() => { if (mine === ticket) rival.mood("idle"); });
    else if (!SCRIPT[step]) rival.mood("worried");
    else void wait(500).then(() => { if (mine === ticket && onScript) rival.mood(step >= 3 ? "worried" : "idle"); });
    suggest();
  }

  // Back: as far as asked, and back onto its habit if the moves still fit.
  function rewind(plies) {
    ticket += 1;
    busy = false;
    board.setBranchArrows([]);
    void walk(chess, plies, () => {
      finale.clear();
      for (let i = 0; i < plies; i++) chess.undo();
      const sans = chess.history({ verbose: true }).map((move) => move.from + move.to);
      step = 0;
      onScript = true;
      for (let i = 0; i < sans.length; i += 2) {
        if (SCRIPT[step]?.you === sans[i] && (sans[i + 1] === undefined || SCRIPT[step].it === sans[i + 1])) step += 1;
        else { onScript = false; break; }
      }
      rival.mood("idle");
      const last = chess.history({ verbose: true }).at(-1);
      show(last ? last.from + last.to : null, { back: true });
      suggest();
    });
  }

  place();
  void scout();
  return { play: (uci) => void play(uci), undo: () => rewind(chess.turn() === "b" ? 1 : 2), again: () => rewind(chess.history().length) };
}
