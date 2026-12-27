import "./scout-rival.css";
import "./scout-target.css";
import { Chess } from "chess.js";
import { localBoardInfo } from "../../chess-local.js";
import { createFinale } from "./finale.js";
import { createWalk } from "./men.js";
import { centerOf, gainOn, pickReply, repliesTo } from "./position-marks.js";
import { createRival } from "./rival-figure.js";
import { soon, weigh } from "./sparring.js";
import { stillMotion, svgEl } from "./stage.js";
import { createTaken } from "./taken.js";

// Prototype (?demo=scout-target): Scout's idea in a normal game of chess
// against Moss. Scout finds one weak square, the one beside Moss's king that it
// guards least, and locks onto it. That is the whole weakness. Aim a piece at
// it and it takes a hit: a beam, a jolt, a deeper crack. Moss panics, thinks
// too long and plays a worse move. Three hits and the square breaks, and with
// it Moss's defence. Play anywhere else and Moss is sure of itself and plays
// its best. The game is real and the moves are legal; only Moss's choices
// change.

const FILES = "abcdefgh";
const HP = 3;

// The squares beside a king, and the one its side guards least.
function ring(chess, color = "b") {
  const king = chess.board().flat().find((man) => man?.type === "k" && man.color === color)?.square;
  if (!king) return { king: null, squares: [] };
  const f = FILES.indexOf(king[0]), r = Number(king[1]), out = [];
  for (let df = -1; df <= 1; df++) for (let dr = -1; dr <= 1; dr++) {
    const ff = f + df, rr = r + dr;
    if ((df || dr) && ff >= 0 && ff < 8 && rr >= 1 && rr <= 8) out.push(FILES[ff] + rr);
  }
  return { king, squares: out };
}
function weakSquare(chess) {
  const { king, squares } = ring(chess);
  if (!king) return null;
  // Toward White: the squares in front of the king, then the rest.
  const ahead = squares.filter((sq) => Number(sq[1]) < Number(king[1]));
  const pool = ahead.length ? ahead : squares;
  const score = (sq) => chess.attackers(sq, "b").length - chess.attackers(sq, "w").length * 1.5 + Math.abs(FILES.indexOf(sq[0]) - 5) * 0.15;
  return pool.slice().sort((a, b) => score(a) - score(b))[0];
}

export function mountShow({ host, board, clock, stack, line, tell }) {
  const { wait } = clock, finale = createFinale({ board, clock }), showTaken = createTaken({ board, line, clock }), walk = createWalk({ board, clock });
  const fx = svgEl("svg", { class: "scout-fx target-fx", viewBox: "0 0 8 8", "aria-hidden": "true" });
  stack.append(fx);
  const rival = createRival(host, { skin: "moss", name: "Moss" });
  host.classList.add("has-rival");
  const hearts = document.createElement("div");
  hearts.className = "target-hp";
  hearts.innerHTML = Array.from({ length: HP }, () => "<i></i>").join("");
  rival.el.append(hearts);
  let chess = new Chess(), ticket = 0, busy = false, intro = false, hp = HP, sure = 0.9, weak = null, target = null;

  const place = () => {
    const box = host.getBoundingClientRect(), b = board.board.getBoundingClientRect();
    if (!b.width) return;
    const wide = box.right - b.right > 260;
    rival.el.classList.toggle("is-row", !wide);
    rival.el.style.setProperty("--rival-w", wide ? "180px" : "76px");
    if (wide) Object.assign(rival.el.style, { left: `${b.right - box.left + 44}px`, top: `${b.top - box.top + b.height * 0.66}px`, right: "", bottom: "" });
    else Object.assign(rival.el.style, { left: "14px", right: "", top: `${b.bottom - box.top + 44}px`, bottom: "" });
  };
  new ResizeObserver(place).observe(board.board);
  const lookAt = (square) => { const { x, y } = centerOf(square); rival.look((x - 4) / 4, (y - 4) / 4); };
  const note = () => { host.dataset.fen = chess.fen(); host.dataset.target = weak || ""; }; // read by the review tour only

  function show(lastMove = null, { carried = false, back = false } = {}) {
    const fen = chess.fen();
    board.setPosition({ fen, lastMove, carried, back, legalMoves: chess.turn() === "w" && !chess.isGameOver() && !busy ? localBoardInfo(fen).legal_moves : [] });
    tell(chess);
    showTaken(chess);
    note();
    if (chess.isCheckmate()) {
      const won = chess.turn() === "b";
      rival.mood(won ? "beaten" : "confident");
      rival.confidence(won ? 0 : 1);
      if (won) rival.speak("You found it. Well played.", 3000);
      void finale.mate(chess, { won }).catch(() => {});
    } else if (chess.isCheck()) void finale.check(chess.board().flat().find((man) => man?.type === "k" && man.color === chess.turn()).square);
  }

  // ----- The target: one square, locked on ------------------------------------
  function drawTarget(square, { born = false, king = false } = {}) {
    weak = square;
    if (!square) { target?.remove(); target = null; return; }
    const { x, y } = centerOf(square);
    if (!target) {
      target = svgEl("g", { class: "target" }, fx);
      svgEl("circle", { class: "target-glow", r: 0.62 }, target);
      svgEl("circle", { class: "target-core", r: 0.36 }, target);
      const crack = svgEl("g", { class: "target-crack" }, target);
      svgEl("path", { class: "c1", d: "M-0.05 -0.38 L0.06 -0.12 L-0.08 0.04 L0.1 0.22" }, crack);
      svgEl("path", { class: "c2", d: "M0.06 -0.12 L0.26 -0.18 M-0.08 0.04 L-0.28 0.1" }, crack);
      svgEl("path", { class: "c3", d: "M0.1 0.22 L0.02 0.38 M0.1 0.22 L0.3 0.3 M-0.05 -0.38 L-0.24 -0.26" }, crack);
      const brackets = svgEl("g", { class: "target-lock" }, target);
      for (const [sx, sy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) svgEl("path", { d: `M${sx * 0.48} ${sy * 0.22} L${sx * 0.48} ${sy * 0.48} L${sx * 0.22} ${sy * 0.48}` }, brackets);
    }
    target.style.setProperty("--tx", `${x}px`);
    target.setAttribute("transform", `translate(${x} ${y})`);
    target.dataset.hp = String(hp);
    target.classList.toggle("is-born", born);
    target.classList.toggle("is-king", king);
  }
  // Once the square has broken, what is left to aim at is the king itself.
  const kingOf = () => chess.board().flat().find((man) => man?.type === "k" && man.color === "b")?.square;
  const follow = () => { if (hp > 0) drawTarget(weakSquare(chess)); else if (!chess.isGameOver()) drawTarget(kingOf(), { king: true }); };

  // ----- Scout reads Moss: a sweep over its side, a lock onto the square -------
  async function scout() {
    intro = true;
    show();
    rival.mood("idle");
    rival.confidence(sure);
    if (stillMotion()) return finishIntro();
    await wait(500);
    if (!intro) return;
    const sweep = document.createElement("div");
    sweep.className = "target-sweep";
    stack.append(sweep);
    rival.mood("thinking");
    lookAt("d6");
    await wait(1500);
    sweep.remove();
    if (!intro) return;
    drawTarget(weakSquare(chess), { born: true });
    rival.mood("shocked");
    lookAt(weak);
    rival.speak("Hey! Don't look there.", 1800);
    await wait(1600);
    finishIntro();
  }
  function finishIntro() {
    if (!intro) return;
    intro = false;
    stack.querySelector(".target-sweep")?.remove();
    if (!target) drawTarget(weakSquare(chess));
    target?.classList.remove("is-born");
    rival.mood("idle");
    rival.look(0, 0);
    show();
  }

  // ----- Effects ---------------------------------------------------------------
  function beam(from, to) {
    const a = centerOf(from), b = centerOf(to), g = svgEl("g", { class: "target-beam" }, fx);
    svgEl("line", { x1: a.x, y1: a.y, x2: b.x, y2: b.y }, g);
    svgEl("line", { class: "core", x1: a.x, y1: a.y, x2: b.x, y2: b.y }, g);
    void wait(700).then(() => g.remove());
  }
  function sparks(square, many = 10, cls = "") {
    const { x, y } = centerOf(square), g = svgEl("g", { class: `target-sparks ${cls}` }, fx);
    for (let i = 0; i < many; i++) {
      const a = (i / many) * Math.PI * 2 + Math.random() * 0.4, d = 0.5 + Math.random() * 0.6;
      svgEl("circle", { cx: x, cy: y, r: 0.06 + Math.random() * 0.05, style: `--dx:${(Math.cos(a) * d).toFixed(2)}px;--dy:${(Math.sin(a) * d).toFixed(2)}px` }, g);
    }
    void wait(900).then(() => g.remove());
  }
  function jolt(strong = false) {
    stack.classList.remove("is-jolted", "is-jolted-hard");
    void stack.offsetWidth;
    stack.classList.add(strong ? "is-jolted-hard" : "is-jolted");
  }
  function float(square, text, cls = "") {
    const { x, y } = centerOf(square), el = document.createElement("span");
    el.className = `target-float ${cls}`;
    el.textContent = text;
    el.style.left = `${x * 12.5}%`;
    el.style.top = `${y * 12.5}%`;
    stack.append(el);
    void wait(1100).then(() => el.remove());
  }
  function shield(square) {
    const { x, y } = centerOf(square), g = svgEl("circle", { class: "target-shield", cx: x, cy: y, r: 0.5 }, fx);
    void wait(800).then(() => g.remove());
  }
  function paintHearts() {
    [...hearts.children].forEach((el, i) => el.classList.toggle("is-gone", i >= hp));
  }

  // ----- Thinking, drawn ------------------------------------------------------
  const arrowTo = (uci, cls) => {
    const a = centerOf(uci.slice(0, 2)), b = centerOf(uci.slice(2, 4)), g = svgEl("g", { class: cls }, fx);
    const len = Math.hypot(b.x - a.x, b.y - a.y), ux = (b.x - a.x) / len, uy = (b.y - a.y) / len;
    svgEl("path", { d: `M${a.x + ux * 0.25} ${a.y + uy * 0.25} L${b.x - ux * 0.18} ${b.y - uy * 0.18}` }, g);
    svgEl("circle", { cx: b.x, cy: b.y, r: 0.13 }, g);
    return { g, end: b };
  };
  async function struggle(moves, pick, mine) {
    if (stillMotion()) return;
    const looks = (moves || []).map(({ uci }) => uci).filter((uci) => uci !== pick).slice(0, 3);
    for (const uci of looks) {
      const { g, end } = arrowTo(uci, "rival-cand");
      lookAt(uci.slice(2, 4));
      await wait(330);
      if (mine !== ticket) return g.remove();
      const no = svgEl("g", { class: "rival-no" }, g);
      svgEl("path", { d: `M${end.x - 0.17} ${end.y - 0.17} L${end.x + 0.17} ${end.y + 0.17} M${end.x + 0.17} ${end.y - 0.17} L${end.x - 0.17} ${end.y + 0.17}` }, no);
      g.classList.add("is-no");
      void wait(400).then(() => g.remove());
      await wait(170);
    }
    const last = arrowTo(pick, "rival-cand is-settle");
    await wait(420);
    last.g.remove();
  }
  async function glance(uci) {
    if (stillMotion()) return;
    await wait(220);
    const { g } = arrowTo(uci, "rival-cand is-sure");
    await wait(280);
    g.remove();
  }
  // Hit: a move a person could play, worse than its best. Broken: its worst.
  // Broken: it falls apart, and a piece is left hanging where one can be.
  function collapse(moves, fen) {
    const here = new Chess(fen), WORTH = { p: 1, n: 3, b: 3, r: 5, q: 9 };
    let pick = null, most = 1.5;
    for (const move of here.moves({ verbose: true })) {
      here.move(move);
      const loose = Math.max(0, ...here.board().flat().filter((man) => man?.color === "b" && man.type !== "k").map((man) => Math.min(WORTH[man.type], gainOn(here, man.square, "w"))));
      if (!here.isCheckmate() && loose > most) { most = loose; pick = move.lan; }
      here.undo();
    }
    return pick || moves?.at(-1)?.uci || pickReply(repliesTo(fen)).uci;
  }
  function worse(moves, fen, broken) {
    if (broken) return collapse(moves, fen);
    if (!moves?.length) return pickReply(repliesTo(fen)).uci;
    const [best] = moves, aim = best.score - 1.6;
    const near = moves.filter(({ score }) => score <= best.score - 0.5 && score >= best.score - 3.5);
    return (near.sort((a, b) => Math.abs(a.score - aim) - Math.abs(b.score - aim))[0] || moves[1] || best).uci;
  }

  // ----- The game -------------------------------------------------------------
  async function play(uci) {
    if (busy || chess.turn() !== "w") return;
    finishIntro();
    const mine = ++ticket, before = new Chess(chess.fen()), aimed = weak;
    try { chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] }); } catch { return; }
    busy = true;
    show(uci);
    if (chess.isGameOver()) { busy = false; return; }
    const thinking = weigh(chess.fen());
    if (hp <= 0) {
      // So far behind that it gives up, as anyone would.
      const now = await soon(thinking, 1800);
      if (mine !== ticket) return;
      if (now?.[0] && now[0].score < -6) return resign();
    }
    // Did the move aim at the weak square? More attackers on it, or a check.
    const hitIt = aimed && (hp > 0 ? chess.attackers(aimed, "w").length > before.attackers(aimed, "w").length || chess.isCheck() : chess.isCheck());
    let reply;
    if (hitIt || hp <= 0) {
      if (hitIt && hp <= 0) {
        // The king, in check: Moss has nothing left to hold it with.
        beam(uci.slice(2, 4), aimed);
        sparks(aimed, 14, "is-big");
        jolt(true);
        float(aimed, "Check!", "is-big");
      } else if (hitIt) {
        hp -= 1;
        paintHearts();
        beam(uci.slice(2, 4), aimed);
        await wait(stillMotion() ? 0 : 160);
        sparks(aimed, hp ? 10 : 22, hp ? "" : "is-big");
        jolt(!hp);
        float(aimed, hp ? "Hit!" : "Broken!", hp ? "" : "is-big");
        drawTarget(aimed);
        if (!hp) {
          const broken = target;
          target = null;
          broken?.classList.add("is-shattering");
          void wait(700).then(() => broken?.remove());
          void wait(800).then(() => { if (mine === ticket && hp <= 0 && !chess.isGameOver()) drawTarget(kingOf(), { king: true, born: true }); });
        }
      }
      sure = hp <= 0 ? 0.05 : Math.max(0.1, sure - 0.27);
      rival.confidence(sure);
      rival.mood(hp <= 0 ? "panic" : "worried");
      rival.speak(hp <= 0 ? "My defence…!" : ["Ow! Not there!", "Stop that!"][HP - 1 - hp] || "", 1500);
      const moves = await soon(thinking, 2600);
      if (mine !== ticket) return;
      reply = worse(moves, chess.fen(), hp <= 0);
      await struggle(moves, reply, mine);
    } else {
      // Not its weak spot: Moss shrugs it off and plays its best.
      if (aimed) shield(aimed);
      sure = Math.min(1, sure + 0.1);
      rival.confidence(sure);
      rival.mood("thinking");
      const moves = await soon(thinking, 1600);
      reply = moves?.[0]?.uci || pickReply(repliesTo(chess.fen())).uci;
      if (mine !== ticket) return;
      await glance(reply);
      rival.mood("confident");
    }
    if (mine !== ticket) return;
    chess.move({ from: reply.slice(0, 2), to: reply.slice(2, 4), promotion: reply[4] });
    busy = false;
    lookAt(reply.slice(2, 4));
    show(reply, { carried: true });
    follow();
    if (!chess.isGameOver()) void wait(700).then(() => { if (mine === ticket) rival.mood(hp <= 0 ? "panic" : sure < 0.4 ? "worried" : "idle"); });
    void weigh(chess.fen());
  }

  function resign() {
    busy = true;
    drawTarget(null);
    rival.mood("beaten");
    rival.confidence(0);
    rival.speak("I resign. You scouted me.", 4000);
    jolt(true);
    const king = kingOf();
    if (king) { sparks(king, 26, "is-big"); float(king, "Resigns", "is-big"); }
    const end = document.createElement("div");
    end.className = "target-end";
    end.innerHTML = '<b>You win</b><span>Moss resigned</span><button type="button" class="btn primary onward">Play again</button>';
    end.querySelector("button").addEventListener("click", () => { end.remove(); busy = false; rewind(chess.history().length, true); });
    stack.append(end);
  }

  function rewind(plies, fresh = false) {
    ticket += 1;
    busy = false;
    void walk(chess, plies, () => {
      finale.clear();
      for (let i = 0; i < plies; i++) chess.undo();
      if (fresh) { hp = HP; sure = 0.9; paintHearts(); rival.confidence(sure); target?.remove(); target = null; stack.querySelector(".target-end")?.remove(); }
      follow();
      rival.mood("idle");
      const last = chess.history({ verbose: true }).at(-1);
      show(last ? last.from + last.to : null, { back: true });
    });
  }

  place();
  void scout();
  return { play: (uci) => void play(uci), undo: () => rewind(chess.turn() === "b" ? 1 : 2), again: () => rewind(chess.history().length, true) };
}
