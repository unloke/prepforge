import "./scout-concepts.css";
import { Chess } from "chess.js";
import { createConcept, seeded } from "./concept-stage.js";
import { inOut, lerp, out, stillMotion, svgEl } from "./stage.js";

// Prototype (?demo=scout-piles): Scout's idea, someone's games sorted into their
// habits. A sample player's games come in as cards and fall into piles by the
// reply they chose; the biggest pile then splits by their next move, and the
// line to prepare is written out. Another sample player sorts the same cards
// into other piles.

export const PLAYERS = [
  { name: "Player A", note: "1900 blitz", vs: "e4", replies: [["c5", 55, "Nf3", [["d6", 48], ["Nc6", 34], ["e6", 18]]], ["e6", 24, "d4", [["d5", 90], ["c5", 10]]], ["e5", 13, "Nf3", [["Nc6", 75], ["Nf6", 25]]], ["c6", 8, "d4", [["d5", 100]]]] },
  { name: "Player B", note: "1650 rapid", vs: "e4", replies: [["e5", 62, "Nf3", [["Nc6", 70], ["d6", 18], ["Nf6", 12]]], ["c6", 22, "d4", [["d5", 100]]], ["d5", 16, "exd5", [["Qxd5", 70], ["Nf6", 30]]]] },
  { name: "Player C", note: "2100 bullet", vs: "e4", replies: [["d6", 38, "d4", [["Nf6", 80], ["g6", 20]]], ["e6", 32, "d4", [["d5", 85], ["b6", 15]]], ["g6", 18, "d4", [["Bg7", 100]]], ["c5", 12, "Nf3", [["g6", 60], ["d6", 40]]]] },
];
const CARDS = 60, COLS = 5, TILE = 2.5, GAP = 0.6;

export function mountShow({ board, clock, stack, title }) {
  const stage = createConcept(stack, "piles"), { svg } = stage, rand = seeded(5);
  let who = 0, run = 0;
  const chips = svgEl("g", {}, svg), head = svgEl("text", { x: 50, y: 21, "text-anchor": "middle", class: "piles-head serif" }, svg);
  const plan = svgEl("text", { x: 50, y: 28, "text-anchor": "middle", class: "piles-plan", opacity: 0 }, svg);
  const flows = svgEl("g", { class: "flows" }, svg), cardsLayer = svgEl("g", { class: "cards" }, svg), piles = svgEl("g", {}, svg);
  const cards = Array.from({ length: CARDS }, () => ({ el: svgEl("rect", { width: TILE, height: TILE * 1.25, rx: 0.4, class: "card", opacity: 0 }, cardsLayer), x: 80 + rand() * 16, y: 34 + rand() * 18, turn: rand() * 40 - 20 }));
  const place = (card) => card.el.setAttribute("transform", `translate(${card.x} ${card.y}) rotate(${card.turn})`);
  cards.forEach(place);
  PLAYERS.forEach((player, i) => {
    const g = svgEl("g", { class: "chip hit", tabindex: 0, role: "button", "aria-label": player.name }, chips), w = 22, x0 = 50 - (PLAYERS.length * w + (PLAYERS.length - 1) * 2) / 2 + i * (w + 2);
    svgEl("rect", { x: x0, y: 3, width: w, height: 7, rx: 3.5, class: "chip-box" }, g);
    svgEl("text", { x: x0 + w / 2, y: 7.9, "text-anchor": "middle", class: "chip-name" }, g).textContent = player.name;
    g.addEventListener("click", () => { if (who !== i) { who = i; void sort(); } });
  });

  async function sort() {
    const mine = ++run, player = PLAYERS[who], total = player.replies.reduce((a, [, share]) => a + share, 0);
    for (const [i, chip] of [...chips.children].entries()) chip.classList.toggle("is-on", i === who);
    title(`${player.name} · ${player.note} · as Black against 1.e4`);
    head.textContent = `${player.name}'s ${CARDS} games against 1.e4`;
    plan.setAttribute("opacity", 0);
    flows.innerHTML = piles.innerHTML = "";
    // How many cards each reply gets, and where its pile stands.
    const counts = player.replies.map(([, share]) => Math.round((share / total) * CARDS));
    counts[0] += CARDS - counts.reduce((a, b) => a + b, 0);
    const width = COLS * (TILE + GAP), span = player.replies.length * width + (player.replies.length - 1) * 5, x0 = 50 - span / 2;
    const slots = [];
    player.replies.forEach(([san], k) => {
      const px = x0 + k * (width + 5);
      for (let n = 0; n < counts[k]; n++) slots.push({ k, x: px + (n % COLS) * (TILE + GAP), y: 88 - (Math.floor(n / COLS) + 1) * (TILE * 1.25 + GAP) });
      const g = svgEl("g", { class: "pile hit", tabindex: 0, role: "button", "aria-label": `1…${san}` }, piles);
      svgEl("rect", { x: px - 1, y: 88 - Math.ceil(counts[k] / COLS) * (TILE * 1.25 + GAP) - 1.5, width: width + 1.4, height: Math.ceil(counts[k] / COLS) * (TILE * 1.25 + GAP) + 9, rx: 1, class: "pile-hit" }, g);
      svgEl("text", { x: px + width / 2 - GAP / 2, y: 93, "text-anchor": "middle", class: "pile-san" }, g).textContent = `1…${san}`;
      svgEl("text", { x: px + width / 2 - GAP / 2, y: 88 - Math.ceil(counts[k] / COLS) * (TILE * 1.25 + GAP) - 2.5, "text-anchor": "middle", class: "pile-share", opacity: 0 }, g).textContent = `${Math.round((counts[k] / CARDS) * 100)}%`;
      g.addEventListener("click", () => openAt(k));
      slots.at(-1).pile = g;
    });
    // The cards fly to their piles, the first ones first.
    const moves = cards.map((card, i) => ({ card, from: { x: card.x, y: card.y, turn: card.turn }, to: slots[i] }));
    const fly = (k) => moves.forEach(({ card, from, to }, i) => {
      const t = Math.max(0, Math.min(1, k * 1.6 - (i / CARDS) * 0.6)), e = inOut(t), lift = Math.sin(Math.PI * t) * 6;
      Object.assign(card, { x: lerp(from.x, to.x, e), y: lerp(from.y, to.y, e) - lift, turn: lerp(from.turn, 0, e) });
      card.el.setAttribute("opacity", Math.min(1, t * 4 + Number(from.x < 79)));
      card.el.setAttribute("class", `card pile-${to.k}`);
      place(card);
    });
    if (stillMotion()) fly(1);
    else await clock.tween(1900, fly, { ease: (k) => k });
    if (mine !== run) return;
    for (const share of piles.querySelectorAll(".pile-share")) share.setAttribute("opacity", 1);
    // The biggest pile splits by what came next.
    const [first, , second, next] = player.replies[0];
    const px = x0 + width / 2, py = 88 - Math.ceil(counts[0] / COLS) * (TILE * 1.25 + GAP) - 6;
    const sum = next.reduce((a, [, s]) => a + s, 0);
    next.forEach(([san, share], i) => {
      const tx = 50 + (i - (next.length - 1) / 2) * 24, ty = 40, h = 3 + (share / sum) * 10;
      const ribbon = svgEl("path", { class: "flow", d: `M${px} ${py} C${px} ${py - 9} ${tx} ${ty + h + 9} ${tx} ${ty + h}`, "stroke-width": 0.5 + (share / sum) * 3.2 }, flows);
      const len = ribbon.getTotalLength?.() || 40;
      ribbon.style.strokeDasharray = `${len}`;
      ribbon.style.strokeDashoffset = `${len}`;
      const bar = svgEl("rect", { x: tx - 7, y: ty, width: 14, height: h, rx: 1, class: `next-bar${i ? "" : " is-top"}`, opacity: 0 }, flows);
      const text = svgEl("text", { x: tx, y: ty - 1.8, "text-anchor": "middle", class: "next-san", opacity: 0 }, flows);
      text.textContent = `2.${second} ${san} · ${Math.round((share / sum) * 100)}%`;
      void clock.wait(i * 140).then(() => clock.tween(520, (k) => { ribbon.style.strokeDashoffset = String(len * (1 - out(k))); bar.setAttribute("opacity", k); text.setAttribute("opacity", k); }));
    });
    await clock.wait(900);
    if (mine !== run) return;
    plan.textContent = `Prepare for 1.e4 ${first} 2.${second} ${next[0][0]}`;
    await clock.tween(400, (k) => plan.setAttribute("opacity", k));
  }

  function openAt(k) {
    const player = PLAYERS[who], [san, , second, next] = player.replies[k], chess = new Chess();
    chess.move(player.vs);
    chess.move(san);
    const moves = next.map(([reply]) => { const c = new Chess(chess.fen()); c.move(second); const m = c.move(reply); return m.from + m.to; });
    chess.move(second);
    stage.away();
    board.setPosition({ fen: chess.fen(), back: true });
    board.setBranchArrows(moves, moves[0]);
    title(`${player.name} after 1.e4 ${san} 2.${second}: ${next.map(([s, n]) => `${s} ${n}%`).join(", ")}`);
  }
  board.board.addEventListener("pointerdown", () => { if (!stage.here) { board.setBranchArrows([]); stage.back(); title(`${PLAYERS[who].name} · ${PLAYERS[who].note} · as Black against 1.e4`); } });

  void sort();
  return { play() {}, undo() {}, again() {} };
}
