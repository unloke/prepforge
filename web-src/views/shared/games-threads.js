import "./games-concepts.css";
import { Chess } from "chess.js";
import { createConcept, seeded } from "./concept-stage.js";
import { repliesTo } from "./position-marks.js";
import { out, stillMotion, svgEl } from "./stage.js";

// Prototype (?demo=games-threads): Games' idea, many games against one prep.
// The prep runs across as a line of moves; sample games come in one by one as
// threads along it, and each peels off where it left. Where most of them leave,
// a bubble grows. Pressing a move shows that position on the board.

export const PREP = "e4 e5 Nf3 Nc6 Bc4 Bc5 c3 Nf6 d4 exd4 cxd4 Bb4+".split(" ");
// Where the sample games leave the prep, by ply: most at 4.c3 and 5.d4.
const LEAVE = [0, 0, 1, 1, 2, 1, 7, 2, 5, 1, 2, 1];

export function sampleGames(count, seed = 7) {
  const rand = seeded(seed), total = LEAVE.reduce((a, b) => a + b, 0), games = [];
  for (let j = 0; j < count; j++) {
    let r = rand() * total, ply = 0;
    while ((r -= LEAVE[ply]) > 0) ply++;
    const chess = new Chess();
    for (const san of PREP.slice(0, ply)) chess.move(san);
    const prep = chess.move(PREP[ply]).san;
    chess.undo();
    const fen = chess.fen(), others = repliesTo(fen).map(({ uci }) => new Chess(fen).move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] }));
    const away = others.filter((move) => move.san !== prep);
    const fallback = chess.moves().filter((san) => san !== prep);
    games.push({ ply, played: away.length ? away[Math.floor(rand() * Math.min(2, away.length))].san : fallback[Math.floor(rand() * fallback.length)], side: rand() < 0.5 ? -1 : 1, spread: rand() * 2 - 1, reach: rand() });
  }
  return games;
}

const label = (san, ply) => (ply % 2 ? `${(ply >> 1) + 1}…${san}` : `${(ply >> 1) + 1}.${san}`);

export function mountShow({ board, clock, stack, title, line }) {
  const stage = createConcept(stack, "threads"), { svg } = stage;
  const games = sampleGames(28), x = (ply) => 9 + ply * (82 / (PREP.length - 1)), Y = 44;
  title("28 games, one prep");
  const counts = PREP.map(() => 0), plays = PREP.map(() => new Map());
  const layer = svgEl("g", {}, svg), nodes = svgEl("g", {}, svg), callout = svgEl("g", { class: "callout", opacity: 0 }, svg);
  svgEl("path", { class: "spine", d: `M${x(0)} ${Y} H${x(PREP.length - 1)}` }, nodes);
  const bubbles = PREP.map((san, ply) => {
    const g = svgEl("g", { class: "node hit", tabindex: 0, role: "button", "aria-label": label(san, ply) }, nodes);
    svgEl("circle", { cx: x(ply), cy: Y, r: 1.3, class: "dot" }, g);
    svgEl("rect", { x: x(ply) - 3.4, y: Y - 16, width: 6.8, height: 26, class: "node-hit" }, g);
    const bubble = svgEl("circle", { cx: x(ply), cy: Y - 5, r: 0, class: "bubble" }, g);
    const number = svgEl("text", { x: x(ply), y: Y - 3.9, "text-anchor": "middle", class: "bubble-n" }, g);
    const text = svgEl("text", { x: x(ply), y: ply % 2 ? Y + 8 : Y + 4.6, "text-anchor": "middle", class: "node-san" }, g);
    text.textContent = label(san, ply);
    g.addEventListener("click", () => openAt(ply));
    return { g, bubble, number };
  });
  const head = svgEl("text", { x: 50, y: 12, "text-anchor": "middle", class: "callout-head serif" }, callout);
  const sub = svgEl("text", { x: 50, y: 18.5, "text-anchor": "middle", class: "callout-sub" }, callout);
  const pointer = svgEl("path", { class: "callout-line" }, callout);

  function grow(ply) {
    const n = counts[ply], r = n ? Math.min(3.3, 1.4 + Math.sqrt(n) * 0.62) : 0, { bubble, number } = bubbles[ply];
    bubble.setAttribute("cy", Y - 2.2 - r);
    number.setAttribute("y", Y - 1.2 - r);
    bubble.animate?.([{ r: `${r * 1.25}px` }, { r: `${r}px` }], { duration: 320, easing: "cubic-bezier(.2,1.4,.4,1)" });
    bubble.setAttribute("r", r);
    number.textContent = n > 1 ? String(n) : "";
    number.style.fontSize = `${Math.min(3, 1.4 + r * 0.45)}px`;
  }

  function tell(ply) {
    const n = counts[ply], [top] = [...plays[ply]].sort((a, b) => b[1] - a[1]);
    head.textContent = `${n} of ${games.length} left the prep here`;
    sub.textContent = top ? `Prep: ${label(PREP[ply], ply)} · most played: ${label(top[0], ply)}` : "";
    pointer.setAttribute("d", `M${x(ply)} 22 V${Y - 3 - Math.min(3.3, 1.4 + Math.sqrt(n) * 0.62) * 2}`);
    callout.setAttribute("opacity", 1);
    for (const [i, b] of bubbles.entries()) b.g.classList.toggle("is-picked", i === ply);
  }

  // A thread runs along the prep from the left and peels away where it left.
  function thread(game) {
    const { ply, spread, reach } = game, lane = spread * 1.1, endX = Math.min(98, x(ply) + 4 + reach * 9), endY = Y + 14 + reach * 40;
    const along = `M1 ${Y + spread * 9} C6 ${Y + spread * 9} 6 ${Y + lane} ${x(0)} ${Y + lane} L${x(ply)} ${Y + lane}`;
    const away = `M${x(ply)} ${Y + lane} C${x(ply) + 1.5} ${Y + lane + 6} ${endX - 3} ${endY - 14} ${endX} ${endY}`;
    const a = svgEl("path", { class: "thread", d: along }, layer), b = svgEl("path", { class: "thread peel", d: away }, layer);
    const end = svgEl("circle", { cx: endX, cy: endY, r: 0.9, class: "thread-end", opacity: 0 }, layer);
    const la = a.getTotalLength?.() || 50, lb = b.getTotalLength?.() || 20;
    for (const [p, l] of [[a, la], [b, lb]]) { p.style.strokeDasharray = `${l}`; p.style.strokeDashoffset = `${l}`; }
    return clock.tween(380 + la * 9, (k) => { a.style.strokeDashoffset = String(la * (1 - k)); }, { ease: (k) => k })
      .then(() => {
        counts[ply] += 1;
        plays[ply].set(game.played, (plays[ply].get(game.played) || 0) + 1);
        grow(ply);
        return clock.tween(360, (k) => { b.style.strokeDashoffset = String(lb * (1 - out(k))); end.setAttribute("opacity", k); });
      });
  }

  // The position at a move, with the prep's move and the most played one.
  function openAt(ply) {
    const chess = new Chess();
    for (const san of PREP.slice(0, ply)) chess.move(san);
    const prep = chess.move(PREP[ply]);
    chess.undo();
    const [top] = [...plays[ply]].sort((a, b) => b[1] - a[1]), played = top ? chess.move(top[0]) : null;
    if (played) chess.undo();
    stage.away();
    board.setPosition({ fen: chess.fen(), back: true });
    board.setBranchArrows([prep.from + prep.to, ...(played ? [played.from + played.to] : [])], prep.from + prep.to);
    title(`${label(PREP[ply], ply)} is the prep${played ? ` · ${label(played.san, ply)} was played` : ""}`);
  }
  board.board.addEventListener("pointerdown", () => { if (!stage.here) { board.setBranchArrows([]); stage.back(); title("28 games, one prep"); } });

  (async () => {
    if (stillMotion()) {
      for (const game of games) { counts[game.ply] += 1; plays[game.ply].set(game.played, (plays[game.ply].get(game.played) || 0) + 1); }
      counts.forEach((_, ply) => grow(ply));
    } else {
      await clock.wait(500);
      await Promise.all(games.map((game, j) => clock.wait(j * 210).then(() => thread(game))));
    }
    const most = counts.indexOf(Math.max(...counts));
    tell(most);
    bubbles[most].g.classList.add("is-most");
  })();
  for (const [ply, b] of bubbles.entries()) {
    b.g.addEventListener("pointerenter", () => { if (counts[ply]) tell(ply); });
  }
  void line;
  return { play() {}, undo() {}, again() {} };
}
