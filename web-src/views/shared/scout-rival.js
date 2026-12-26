import "./scout-rival.css";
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

// Prototype (?demo=scout-rival / scout-bot): Scout's idea as a game against
// someone you have scouted. Scout turns up three of its games: each time it was
// offered the queen it took it, and each time it was mated a few moves later
// (Légal's trap). That is the weakness: it cannot leave a free queen. Play the
// line that offers it, and it agonises over the queen, gives in, and is mated.
// Play anything else and it is at home, sure of itself, and plays its best.

// Three of its games, stopped where it grabbed the queen.
const GAMES = [
  { sans: "e4 e5 Nf3 d6 Bc4 Bg4 Nc3 h6 Nxe5", grab: "g4d1", lost: 7 },
  { sans: "e4 e5 Nf3 d6 Bc4 Nc6 Nc3 Bg4 h3 Bh5 Nxe5", grab: "h5d1", lost: 8 },
  { sans: "e4 e5 Nf3 d6 Bc4 Bg4 Nc3 g6 Nxe5", grab: "g4d1", lost: 7 },
];
// The same trap, against you.
const SCRIPT = [
  { you: "e2e4", it: "e7e5", sure: 0.86 },
  { you: "g1f3", it: "d7d6", sure: 0.86 },
  { you: "f1c4", it: "c8g4", sure: 0.92, say: "The pin. Always the pin." },
  { you: "b1c3", it: "h7h6", sure: 0.9, say: "Not today, knight." },
  { you: "f3e5", it: "g4d1", sure: 1, tempt: true },
  { you: "c4f7", it: "e8e7", sure: 0.1, shock: true },
  { you: "c3d5", it: null },
];
const PLAN = ["e2e4", "g1f3", "f1c4", "b1c3", "f3e5"];

// A small board of one of its games, with the capture it made drawn on it.
function gameCard({ sans, grab, lost }, i) {
  const chess = new Chess();
  for (const san of sans.split(" ")) chess.move(san);
  const cells = chess.board().flat().map((man, k) => {
    const dark = ((k >> 3) + (k & 7)) % 2 === 1;
    // eslint-disable-next-line local/trusted-raw -- the piece art is our own pieceSvg output
    return html`<i class="${dark ? "is-dark" : ""}">${man ? raw(pieceSvg(man.color === "w" ? man.type.toUpperCase() : man.type)) : ""}</i>`;
  });
  const a = centerOf(grab.slice(0, 2)), b = centerOf(grab.slice(2, 4));
  return html`<div class="scout-game" style="--i:${i}"><span class="scout-game-head">Game ${i + 1}</span><div class="scout-game-board">${cells}<svg class="game-arrows" viewBox="0 0 8 8" aria-hidden="true"><path class="grab" d="M${a.x} ${a.y} L${b.x} ${b.y}"/><circle class="grab-end" cx="${b.x}" cy="${b.y}" r="0.42"/></svg></div><span class="scout-game-stamp">Took the queen · lost in ${lost}</span></div>`;
}

export function mountShow({ host, board, clock, stack, line, tell, variant }) {
  const { tween, wait } = clock, finale = createFinale({ board, clock }), showTaken = createTaken({ board, line, clock }), walk = createWalk({ board, clock });
  const bot = variant === "scout-bot", name = bot ? "Bolt-7" : "Moss";
  const fx = svgEl("svg", { class: "scout-fx", viewBox: "0 0 8 8", "aria-hidden": "true" });
  stack.append(fx);
  const rival = createRival(host, { skin: bot ? "bot" : "moss", name });
  host.classList.add("has-rival");
  let chess = new Chess(), step = 0, onScript = true, ticket = 0, busy = false, intro = false, easy = false;
  let marks = null; // the bait on the queen and the crack on f7

  const place = () => {
    const box = host.getBoundingClientRect(), b = board.board.getBoundingClientRect();
    if (!b.width) return;
    const wide = box.right - b.right > 260;
    rival.el.classList.toggle("is-row", !wide);
    rival.el.style.setProperty("--rival-w", wide ? "180px" : "76px");
    if (wide) Object.assign(rival.el.style, { left: `${b.right - box.left + 44}px`, top: `${b.top - box.top + b.height * 0.7}px`, right: "", bottom: "" });
    else Object.assign(rival.el.style, { left: "14px", right: "", top: `${b.bottom - box.top + 46}px`, bottom: "" });
  };
  new ResizeObserver(place).observe(board.board);

  function show(lastMove = null, { carried = false, back = false } = {}) {
    const fen = chess.fen();
    board.setPosition({ fen, lastMove, carried, back, legalMoves: chess.turn() === "w" && !chess.isGameOver() && !busy ? localBoardInfo(fen).legal_moves : [] });
    tell(chess);
    showTaken(chess);
    if (chess.isCheckmate()) {
      const won = chess.turn() === "b";
      rival.mood(won ? "beaten" : "confident");
      if (won) { rival.confidence(0); rival.speak(bot ? "Error. Error." : "Not again…", 2600); }
      void finale.mate(chess, { won }).catch(() => {});
    } else if (chess.isCheck()) void finale.check(chess.board().flat().find((man) => man?.type === "k" && man.color === chess.turn()).square);
  }
  const suggest = () => board.setBranchArrows(onScript && SCRIPT[step] && chess.turn() === "w" ? [SCRIPT[step].you] : [], onScript && SCRIPT[step] ? SCRIPT[step].you : null);
  const lookAt = (square) => { const { x, y } = centerOf(square); rival.look((x - 4) / 4, (y - 4) / 4); };

  // ----- On the board: where the habit can be hit ---------------------------------
  // The queen it cannot leave, and f7, where it is mated once it has taken it.
  function drawMarks() {
    clearMarks();
    marks = svgEl("g", { class: "scout-marks" }, fx);
    const q = centerOf("d1"), f7 = centerOf("f7");
    const bait = svgEl("g", { class: "scout-bait" }, marks);
    svgEl("circle", { cx: q.x, cy: q.y, r: 0.46 }, bait);
    const crack = svgEl("g", { class: "scout-crack" }, marks);
    svgEl("circle", { cx: f7.x, cy: f7.y, r: 0.46 }, crack);
    svgEl("path", { d: `M${f7.x - 0.3} ${f7.y - 0.38} l0.18 0.26 -0.12 0.16 0.2 0.24 -0.08 0.2` }, crack);
  }
  function clearMarks() { marks?.remove(); marks = null; }
  function breakMarks() {
    const old = marks;
    marks = null;
    if (!old) return;
    old.classList.add("is-breaking");
    void wait(600).then(() => old.remove());
  }

  // ----- Thinking, drawn ------------------------------------------------------
  const arrowTo = (uci, cls, parent = fx) => {
    const a = centerOf(uci.slice(0, 2)), b = centerOf(uci.slice(2, 4)), g = svgEl("g", { class: cls }, parent);
    const len = Math.hypot(b.x - a.x, b.y - a.y), ux = (b.x - a.x) / len, uy = (b.y - a.y) / len;
    svgEl("path", { d: `M${a.x + ux * 0.25} ${a.y + uy * 0.25} L${b.x - ux * 0.18} ${b.y - uy * 0.18}` }, g);
    svgEl("circle", { cx: b.x, cy: b.y, r: 0.13 }, g);
    return g;
  };
  // A quick look, then the move: what it plays when nothing troubles it.
  async function glance(uci, ms) {
    if (stillMotion()) return;
    rival.mood("thinking");
    await wait(ms * 0.6);
    const g = arrowTo(uci, "rival-cand is-sure");
    await wait(ms * 0.4);
    g.remove();
  }
  // The queen, offered: it looks at the sound move and at the queen, back and
  // forth, sweating, and the queen wins.
  async function tempted(mine) {
    const sound = "d6e5", greed = "g4d1";
    if (stillMotion()) return;
    rival.mood("thinking");
    lookAt("d1");
    rival.speak(bot ? "Queen… unguarded?" : "A free queen…?", 2400);
    for (let round = 0; round < 3; round++) {
      const s = arrowTo(sound, "rival-cand");
      rival.mood("worried");
      lookAt("e5");
      await wait(520 - round * 80);
      if (mine !== ticket) { s.remove(); return; }
      s.classList.add("is-no");
      void wait(300).then(() => s.remove());
      const q = arrowTo(greed, "rival-cand is-greed");
      rival.mood(round === 2 ? "greedy" : "panic");
      lookAt("d1");
      await wait(560 + round * 120);
      q.remove();
      if (mine !== ticket) return;
    }
    rival.mood("greedy");
    rival.speak(bot ? "Queen acquired." : "Mine!", 1600);
    const g = arrowTo(greed, "rival-cand is-greed is-final");
    await wait(420);
    g.remove();
  }

  // ----- Reading its games ----------------------------------------------------
  // The reading never holds the board: a move made during it cuts it short.
  async function scout() {
    intro = true;
    show();
    rival.mood("idle");
    if (stillMotion()) return finishIntro();
    const layer = document.createElement("div");
    layer.className = "scout-games";
    layer.innerHTML = GAMES.map((game, i) => gameCard(game, i)).join("");
    stack.append(layer);
    const cards = [...layer.children], from = rival.el.getBoundingClientRect(), s = stack.getBoundingClientRect();
    await wait(500);
    // Its games, one at a time, out of it and onto the board.
    for (const [i, card] of cards.entries()) {
      if (!intro) return;
      const box = card.getBoundingClientRect(), dx = from.left + from.width / 2 - (box.left + box.width / 2), dy = from.top + from.height / 2 - (box.top + box.height / 2);
      rival.mood("thinking");
      card.classList.add("is-in");
      await tween(560, (k) => { card.style.transform = `translate(${lerp(dx, 0, out(k))}px, ${lerp(dy, 0, out(k))}px) scale(${lerp(0.2, 1, out(k))}) rotate(${lerp(-14, (i - 1) * 4, out(k))}deg)`; });
      if (!intro) return;
      lookAt(["c6", "e6", "g6"][i]);
      card.classList.add("is-read");
      await wait(700);
      rival.mood("worried");
      await wait(520);
    }
    if (!intro) return;
    // The same capture in all three.
    layer.classList.add("is-same");
    rival.speak(bot ? "Those games were… outliers." : "Those were… flukes.", 2000);
    await wait(1500);
    if (!intro) return;
    // They fold into the one square that matters: the queen it will be offered.
    const q = centerOf("d1"), sq = s.width / 8;
    await tween(620, (k) => cards.forEach((card) => {
      const box = card.getBoundingClientRect(), tx = s.left + q.x * sq - (box.left + box.width / 2), ty = s.top + q.y * sq - (box.top + box.height / 2);
      card.style.transform = `translate(${tx * inOut(k)}px, ${ty * inOut(k)}px) scale(${lerp(1, 0.12, inOut(k))})`;
      card.style.opacity = String(1 - inOut(k) * 0.9);
    }));
    layer.remove();
    if (!intro) return;
    drawMarks();
    // The line that offers it, step by step.
    const plan = svgEl("g", { class: "scout-plan" }, fx);
    PLAN.forEach((uci, i) => {
      const a = centerOf(uci.slice(0, 2)), b = centerOf(uci.slice(2, 4));
      const g = svgEl("g", { class: `plan-step${i === PLAN.length - 1 ? " is-key" : ""}`, style: `--i:${i}` }, plan);
      svgEl("path", { d: `M${a.x} ${a.y} L${b.x} ${b.y}` }, g);
      svgEl("circle", { cx: b.x, cy: b.y, r: 0.2 }, g);
      const t = svgEl("text", { x: b.x + 0.26, y: b.y - 0.2 }, g);
      t.textContent = i === PLAN.length - 1 ? `${i + 1}!` : String(i + 1);
    });
    rival.mood("idle");
    rival.look(0, 0);
    await wait(3000);
    if (!intro) return;
    plan.classList.add("is-going");
    await wait(400);
    plan.remove();
    rival.speak(bot ? "Begin." : "Let's play.", 1400);
    finishIntro();
  }
  function finishIntro() {
    intro = false;
    if (!marks && onScript && step < 5) drawMarks();
    suggest();
    show();
  }
  // A move before the reading is done: it ends at once, with what it found.
  function cutIntro() {
    if (!intro) return;
    intro = false;
    stack.querySelector(".scout-games")?.remove();
    fx.querySelectorAll(".scout-plan").forEach((el) => el.remove());
    if (!marks) drawMarks();
    rival.look(0, 0);
  }

  // ----- The game -------------------------------------------------------------
  async function play(uci) {
    if (busy) return;
    cutIntro();
    const mine = ++ticket;
    chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
    board.setBranchArrows([]);
    lookAt(uci.slice(2, 4));
    const planned = onScript && SCRIPT[step];
    if (planned && uci.slice(0, 4) !== planned.you) {
      // Off its habit: nothing to fear.
      onScript = false;
      clearMarks();
      rival.confidence(1);
    }
    busy = true;
    show(uci);
    if (chess.isGameOver()) { busy = false; return; }
    let reply;
    if (onScript && planned) {
      if (planned.tempt) {
        rival.confidence(0.5);
        await tempted(mine);
      } else if (planned.shock) {
        breakMarks();
        rival.mood("shocked");
        rival.confidence(planned.sure);
        rival.speak(bot ? "Wait. Recalculating." : "Wait— what?", 1800);
        await wait(stillMotion() ? 0 : 1400);
        rival.mood("panic");
        await wait(stillMotion() ? 0 : 500);
      } else {
        rival.confidence(planned.sure);
        await glance(planned.it, 520);
        if (planned.say) rival.speak(planned.say, 2000);
      }
      if (mine !== ticket) return;
      reply = planned.it;
      if (planned.tempt) rival.confidence(1);
      step += 1;
    } else {
      // Nothing it fears: a quick look, its best move, and pleased with it.
      const best = await soon(weigh(chess.fen()), 1400);
      reply = best?.[0]?.uci || pickReply(repliesTo(chess.fen())).uci;
      if (mine !== ticket) return;
      await glance(reply, 360);
      rival.mood("confident");
      if (!easy) { easy = true; rival.speak(bot ? "Predictable." : "Ha. Easy.", 1400); }
    }
    if (mine !== ticket || !reply) { busy = false; show(uci); return; }
    chess.move({ from: reply.slice(0, 2), to: reply.slice(2, 4), promotion: reply[4] });
    busy = false;
    lookAt(reply.slice(2, 4));
    show(reply, { carried: true });
    if (onScript && SCRIPT[step - 1]?.tempt) {
      // It has the queen and thinks the game is won; the bait is gone, f7 is left.
      marks?.querySelector(".scout-bait")?.remove();
      void wait(900).then(() => { if (mine === ticket) rival.mood("confident"); });
    } else if (onScript && SCRIPT[step - 1]?.shock) rival.mood("panic");
    else void wait(500).then(() => { if (mine === ticket) rival.mood(onScript ? "idle" : "confident"); });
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
      if (onScript && step < 5) drawMarks();
      else clearMarks();
      rival.mood("idle");
      rival.confidence(onScript ? SCRIPT[Math.max(0, step - 1)].sure : 1);
      const last = chess.history({ verbose: true }).at(-1);
      show(last ? last.from + last.to : null, { back: true });
      suggest();
    });
  }

  place();
  void scout();
  return { play: (uci) => void play(uci), undo: () => rewind(chess.turn() === "b" ? 1 : 2), again: () => rewind(chess.history().length) };
}
