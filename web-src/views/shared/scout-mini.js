import "./scout-mini.css";
import { Chess } from "chess.js";
import { html, raw } from "../../html.js";
import { pieceSvg } from "../../board/ui.js";
import { createRival } from "./rival-figure.js";
import { inOut, lerp, stillMotion } from "./stage.js";

// Prototype (?demo=scout-shell / scout-trail / scout-tell): Scout as a one-tap
// mini-game against Moss. No real game and nothing to know about chess: Scout
// shows Moss's weakness, Moss tries to get away with it, one tap finds it. Hit
// it and Moss goes to pieces; miss and Moss gloats. Three rounds, then again.
//
//   shell: Scout lights up Moss's cracked piece; Moss shuffles its pieces to
//          hide it; tap the cracked one.
//   trail: Scout shows where Moss's knight always jumps; tap the square it will
//          land on, and the trap is waiting.
//   tell:  Moss's eyes give away the piece it is worried about; tap that one.

const ROUNDS = 3;
const EMPTY_FEN = "8/8/8/8/8/8/8/8 w - - 0 1";
const at = (square) => ({ x: "abcdefgh".indexOf(square[0]), y: 8 - Number(square[1]) });
const name = (x, y) => "abcdefgh"[x] + (8 - y);

export function mountShow({ host, board, clock, stack, tell, variant }) {
  const { tween, wait } = clock;
  const kind = { "scout-shell": "shell", "scout-trail": "trail", "scout-tell": "tell" }[variant] || "shell";
  const rival = createRival(host, { skin: "moss", name: "Moss" });
  host.classList.add("has-rival");
  host.dataset.mini = kind;
  board.setPosition({ fen: EMPTY_FEN, legalMoves: [] });
  tell(new Chess()); // no name under the board: this is not a game of chess
  const layer = document.createElement("div");
  layer.className = `mini mini-${kind}`;
  stack.append(layer);
  const pips = document.createElement("div");
  pips.className = "mini-pips";
  pips.innerHTML = Array.from({ length: ROUNDS }, () => "<i></i>").join("");
  rival.el.append(pips);
  let ticket = 0, round = 0, hits = 0, sure = 0.9, onTap = null;

  const place = () => {
    const box = host.getBoundingClientRect(), b = board.board.getBoundingClientRect();
    if (!b.width) return;
    const wide = box.right - b.right > 260;
    rival.el.classList.toggle("is-row", !wide);
    rival.el.style.setProperty("--rival-w", wide ? "190px" : "84px");
    if (wide) Object.assign(rival.el.style, { left: `${b.right - box.left + 44}px`, top: `${b.top - box.top + b.height * 0.66}px`, right: "", bottom: "" });
    else Object.assign(rival.el.style, { left: "14px", right: "", top: `${b.bottom - box.top + 40}px`, bottom: "" });
  };
  new ResizeObserver(place).observe(board.board);

  // ----- Pieces of its own, so they can be shuffled, cracked and broken -------
  function token(piece, square, extra = "") {
    const el = document.createElement("button");
    el.type = "button";
    el.className = `mini-piece ${extra}`;
    // eslint-disable-next-line local/trusted-raw -- the piece art is our own pieceSvg output
    el.innerHTML = html`${raw(pieceSvg(piece))}<span class="mini-crack" aria-hidden="true"><svg viewBox="0 0 10 10"><path d="M3 1 l1.6 2.6 -1.2 1.4 1.8 2 -0.6 2"/><path d="M7.4 2.2 l-1.2 1.6 0.9 1.3 -1.1 1.4"/></svg></span>`;
    el.setAttribute("aria-label", "Moss's piece");
    layer.append(el);
    moveTo(el, square);
    return el;
  }
  function moveTo(el, square) {
    const { x, y } = at(square);
    el.dataset.square = square;
    el.style.setProperty("--x", String(x));
    el.style.setProperty("--y", String(y));
  }
  // Slide a piece to a square along an arc.
  async function glide(el, square, ms, lift = 0.6) {
    const a = at(el.dataset.square), b = at(square);
    el.dataset.square = square;
    await tween(ms, (k) => {
      const e = inOut(k);
      el.style.setProperty("--x", String(lerp(a.x, b.x, e)));
      el.style.setProperty("--y", String(lerp(a.y, b.y, e) - Math.sin(Math.PI * e) * lift));
    });
    moveTo(el, square);
  }
  function burst(el) {
    el.classList.add("is-broken");
    for (let i = 0; i < 8; i++) {
      const bit = document.createElement("i");
      bit.className = "mini-bit";
      bit.style.setProperty("--a", `${i * 45 + 10}deg`);
      el.append(bit);
    }
  }
  const tappable = (els, on) => { for (const el of els) el.disabled = !on; layer.classList.toggle("is-yours", on); };
  layer.addEventListener("click", (event) => {
    const el = event.target.closest(".mini-piece, .mini-spot");
    if (el && !el.disabled && onTap) { const fn = onTap; onTap = null; fn(el); }
  });
  const choose = (els) => new Promise((resolve) => { tappable(els, true); onTap = (el) => { tappable(els, false); resolve(el); }; });

  // ----- What a hit and a miss look like --------------------------------------
  async function hit(el, mine) {
    hits += 1;
    sure = Math.max(0.04, sure - 0.3);
    pips.children[round].className = "is-hit";
    burst(el);
    rival.confidence(sure);
    rival.mood("panic");
    rival.speak(["No no no!", "How did you…", "Stop reading me!"][hits - 1] || "No!", 1600);
    await wait(1500);
    if (mine === ticket) rival.mood(hits >= 2 ? "worried" : "thinking");
  }
  async function miss(el, right, mine) {
    sure = Math.min(1, sure + 0.12);
    pips.children[round].className = "is-miss";
    el?.classList.add("is-wrong");
    rival.confidence(sure);
    rival.mood("confident");
    rival.speak(["Hah! Wrong one.", "Too slow!", "Nope!"][round] || "Hah!", 1400);
    await wait(700);
    right?.classList.add("is-shown");
    await wait(900);
    if (mine === ticket) rival.mood("idle");
  }
  function clear() { layer.innerHTML = ""; layer.className = `mini mini-${kind}`; }

  // ===== Shell: find the cracked piece after the shuffle ======================
  async function shellRound(mine) {
    const squares = ["c5", "e5", "g5"], pieces = squares.map((sq) => token("n", sq, "is-shell"));
    const weak = pieces[(round + 1) % 3];
    weak.dataset.mark = "w"; // for the review tour only
    await wait(400);
    // Scout's lens finds the crack.
    const lens = document.createElement("i");
    lens.className = "mini-lens";
    layer.append(lens);
    for (const el of [...pieces, weak]) {
      const { x, y } = at(el.dataset.square);
      lens.style.setProperty("--x", String(x));
      lens.style.setProperty("--y", String(y));
      await wait(320);
    }
    weak.classList.add("is-weak");
    rival.mood("worried");
    rival.look((at(weak.dataset.square).x - 3.5) / 4, 0.2);
    await wait(1100);
    lens.remove();
    weak.classList.remove("is-weak");
    if (mine !== ticket) return;
    // Moss hides it.
    rival.mood("confident");
    rival.speak(round ? "Again? Watch this." : "Bet you can't find it now.", 1500);
    const swaps = [3, 5, 7][round], ms = [460, 360, 290][round];
    for (let i = 0; i < swaps; i++) {
      const a = (i * 2 + round) % 3, b = (a + 1 + (i % 2)) % 3, ea = pieces[a], eb = pieces[b], sa = ea.dataset.square, sb = eb.dataset.square;
      await Promise.all([glide(ea, sb, ms, 0.7), glide(eb, sa, ms, -0.7)]);
      if (mine !== ticket) return;
      rival.look((Math.random() - 0.5) * 1.6, 0.2);
    }
    rival.mood("idle");
    const picked = await choose(pieces);
    if (mine !== ticket) return;
    if (picked === weak) { weak.classList.add("is-weak"); await hit(weak, mine); }
    else await miss(picked, weak, mine);
  }

  // ===== Trail: guess where its knight lands ==================================
  // Moss always jumps up and to the right when it can, never down: Scout shows
  // the last three jumps, then you pick its next square.
  const JUMPS = [[1, -2], [2, -1], [-1, -2], [-2, -1], [1, 2], [2, 1], [-1, 2], [-2, 1]];
  const habit = (from) => JUMPS.map(([dx, dy]) => ({ x: at(from).x + dx, y: at(from).y + dy })).filter(({ x, y }) => x >= 0 && x < 8 && y >= 0 && y < 8);
  function best(from) {
    const options = habit(from);
    return options.reduce((top, o) => (o.y * 3 - o.x < top.y * 3 - top.x ? o : top), options[0]);
  }
  async function trailRound(mine) {
    // Its last three jumps, as numbered footprints: always up and to the right.
    let here = ["a1", "b1", "c1"][round];
    const knight = token("n", here, "is-knight");
    await wait(400);
    rival.mood("thinking");
    for (let i = 0; i < 3; i++) {
      const to = best(here), sq = name(to.x, to.y), print = document.createElement("i");
      print.className = "mini-print";
      print.style.setProperty("--x", String(at(here).x));
      print.style.setProperty("--y", String(at(here).y));
      print.textContent = String(i + 1);
      layer.append(print);
      await glide(knight, sq, 420, 0.9);
      here = sq;
      if (mine !== ticket) return;
    }
    const from = here;
    // Where it could go now; it will take the same way.
    const options = habit(from), target = best(from);
    const spots = options.map(({ x, y }) => {
      const spot = document.createElement("button");
      spot.type = "button";
      spot.className = "mini-spot";
      spot.dataset.square = name(x, y);
      spot.style.setProperty("--x", String(x));
      spot.style.setProperty("--y", String(y));
      spot.setAttribute("aria-label", `Set a trap on ${name(x, y)}`);
      layer.append(spot);
      return spot;
    });
    spots.find((spot) => spot.dataset.square === name(target.x, target.y))?.setAttribute("data-mark", "w"); // for the review tour only
    rival.mood("confident");
    rival.speak(round ? "You'll never guess." : "Where will I jump?", 1500);
    const picked = await choose(spots);
    if (mine !== ticket) return;
    picked.classList.add("is-trap");
    await wait(300);
    const land = name(target.x, target.y);
    rival.mood("thinking");
    await glide(knight, land, 480, 1);
    if (mine !== ticket) return;
    if (picked.dataset.square === land) { picked.classList.add("is-sprung"); await hit(knight, mine); }
    else await miss(picked, spots.find((spot) => spot.dataset.square === land), mine);
  }

  // ===== Tell: its eyes give it away ==========================================
  async function tellRound(mine) {
    const squares = [["c6", "e4", "g6"], ["b5", "e6", "g4"], ["c4", "e6", "h5"]][round], kinds = ["r", "b", "q"];
    const pieces = squares.map((sq, i) => token(kinds[(i + round) % 3], sq, "is-guarded"));
    const weak = pieces[(round * 2 + 1) % 3];
    weak.dataset.mark = "w"; // for the review tour only
    await wait(500);
    rival.speak(round ? "I'm not nervous." : "Pick one. They're all safe.", 1600);
    rival.mood("idle");
    await wait(900);
    if (mine !== ticket) return;
    // Scout watches its eyes: they keep sliding to the one it fears for.
    const glances = [3, 2, 1][round], hold = [700, 480, 320][round];
    const gaze = document.createElement("i");
    gaze.className = "mini-gaze";
    host.append(gaze);
    for (let i = 0; i < glances; i++) {
      const { x, y } = at(weak.dataset.square);
      rival.look((x - 3.5) / 3, (y - 3.5) / 3);
      rival.el.classList.add("is-sweating");
      aim(gaze, weak);
      gaze.classList.add("is-on");
      await wait(hold);
      gaze.classList.remove("is-on");
      rival.look(0, 0);
      rival.el.classList.remove("is-sweating");
      await wait(420);
      if (mine !== ticket) return gaze.remove();
    }
    gaze.remove();
    const picked = await choose(pieces);
    if (mine !== ticket) return;
    if (picked === weak) await hit(weak, mine);
    else { picked.classList.add("is-bonk"); await miss(picked, weak, mine); }
  }
  // A dotted line from Moss's eyes to a piece.
  function aim(gaze, el) {
    const h = host.getBoundingClientRect(), r = rival.el.querySelector(".rival-eyes")?.getBoundingClientRect() || rival.el.getBoundingClientRect(), p = el.getBoundingClientRect();
    const x1 = r.left + r.width / 2 - h.left, y1 = r.top + r.height / 2 - h.top, x2 = p.left + p.width / 2 - h.left, y2 = p.top + p.height / 2 - h.top;
    Object.assign(gaze.style, { left: `${x1}px`, top: `${y1}px`, width: `${Math.hypot(x2 - x1, y2 - y1)}px`, transform: `rotate(${Math.atan2(y2 - y1, x2 - x1)}rad)` });
  }

  // ----- Rounds, then the end -------------------------------------------------
  const ROUND = { shell: shellRound, trail: trailRound, tell: tellRound };
  async function game() {
    const mine = ++ticket;
    round = 0; hits = 0; sure = 0.9;
    for (const pip of pips.children) pip.className = "";
    rival.confidence(sure);
    rival.mood("idle");
    await wait(stillMotion() ? 0 : 600);
    for (round = 0; round < ROUNDS; round++) {
      if (mine !== ticket) return;
      clear();
      pips.children[round].className = "is-now";
      await ROUND[kind](mine);
      if (mine !== ticket) return;
      await wait(500);
    }
    clear();
    const won = hits >= 2;
    rival.mood(won ? "beaten" : "confident");
    rival.confidence(won ? 0.02 : 1);
    rival.speak(won ? "You've scouted me. Fine." : "Told you. Again?", 3000);
    layer.insertAdjacentHTML("beforeend", html`<div class="mini-end${won ? " is-won" : ""}"><b>${hits} / ${ROUNDS}</b><button type="button" class="btn primary onward" data-mini="again">Play again</button></div>`);
    layer.querySelector('[data-mini="again"]').addEventListener("click", () => void game());
  }

  place();
  void game();
  return { play: () => {}, undo: () => {}, again: () => void game() };
}
