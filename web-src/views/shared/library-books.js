import "./library-concepts.css";
import { createConcept } from "./concept-stage.js";
import { createClock, inOut, lerp, out, stillMotion, svgEl } from "./stage.js";

// Prototype (?demo=library-books): the Library as a shelf. Each named opening is
// a book, as thick as the lines in it, with a bookmark that says how well it is
// kept. One at a time a book comes off the shelf and opens to its moves, then
// goes back. A book pressed opens its opening on the board.

const STATES = ["due", "learning", "mastered"];
const numbered = (sans) => sans.map((san, i) => (i % 2 ? san : `${(i >> 1) + 1}.${san}`));

export function mountBooks({ stack, openings, onPick }) {
  const stage = createConcept(stack, "books"), clock = createClock(stack);
  const { svg } = stage;
  let run = 0;

  function paint() {
    const mine = ++run;
    svg.innerHTML = "";
    svgEl("rect", { class: "shelf", x: 4, y: 86, width: 92, height: 2.6, rx: 0.6 }, svg);
    svgEl("rect", { class: "shelf-shadow", x: 5, y: 88.6, width: 90, height: 1.4 }, svg);
    const n = openings.length, gap = 2.2, width = Math.min(12.5, (86 - gap * (n - 1)) / n), start = 50 - (n * width + (n - 1) * gap) / 2;
    const books = openings.map((opening, i) => {
      const tall = 30 + Math.min(18, opening.lines * 1.6), x = start + i * (width + gap), y = 86 - tall;
      const g = svgEl("g", { class: `book book-${i % 6} hit`, tabindex: 0, role: "button", "aria-label": opening.name }, svg);
      svgEl("rect", { class: "book-spine", x, y, width, height: tall, rx: 0.8 }, g);
      svgEl("rect", { class: "book-band", x, y: y + 4, width, height: 1 }, g);
      svgEl("rect", { class: "book-band", x, y: 86 - 5, width, height: 1 }, g);
      const state = STATES[(i * 2 + 1) % 3];
      svgEl("path", { class: `book-mark is-${state}`, d: `M${x + width - 3.6} ${y} h2.4 v6 l-1.2 -1.3 l-1.2 1.3Z` }, g);
      const title = svgEl("text", { class: "book-title serif", transform: `translate(${x + width / 2 + 1.1} ${86 - 7}) rotate(-90)` }, g);
      title.textContent = opening.name;
      // A long name on a thin book is set smaller, to fit between the bands.
      title.style.fontSize = `${Math.min(3.4, (tall - 14) / (opening.name.length * 0.5))}px`;
      g.addEventListener("click", () => onPick(i));
      g.addEventListener("keydown", (event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); onPick(i); } });
      return { g, x, y, tall, opening };
    });
    // The open book, over the shelf.
    const open = svgEl("g", { class: "open-book", opacity: 0 }, svg);
    svgEl("path", { class: "page", d: "M10 12 Q30 9 49.6 13 V60 Q30 56 10 59Z" }, open);
    svgEl("path", { class: "page", d: "M90 12 Q70 9 50.4 13 V60 Q70 56 90 59Z" }, open);
    svgEl("path", { class: "page-fold", d: "M50 13 V60" }, open);
    const name = svgEl("text", { x: 14, y: 26, class: "page-name serif" }, open);
    const lines = svgEl("text", { x: 14, y: 33, class: "page-sub" }, open);
    const moves = svgEl("g", { class: "page-moves" }, open);

    (async () => {
      if (stillMotion()) return;
      for (const [i, b] of books.entries()) {
        b.g.style.transform = "translateY(30px)";
        b.g.style.opacity = "0";
        void clock.wait(i * 70).then(() => clock.tween(520, (k) => { b.g.style.transform = `translateY(${(1 - out(k)) * 30}px)`; b.g.style.opacity = String(k); }));
      }
      await clock.wait(1200);
      for (let turn = 0; mine === run; turn++) {
        const b = books[turn % books.length], { opening } = b;
        // Off the shelf, a little up and out.
        await clock.tween(420, (k) => { b.g.style.transform = `translateY(${-8 * out(k)}px) rotate(${-4 * out(k)}deg)`; });
        name.textContent = opening.name;
        lines.textContent = `${opening.lines} ${opening.lines === 1 ? "line" : "lines"}`;
        moves.innerHTML = "";
        const words = numbered(opening.sans);
        words.forEach((word, k) => {
          const t = svgEl("text", { x: 55 + (k % 2) * 16, y: 22 + Math.floor(k / 2) * 6.2, class: "page-move", opacity: 0 }, moves);
          t.textContent = word;
        });
        await clock.tween(380, (k) => { open.setAttribute("opacity", String(k)); open.setAttribute("transform", `translate(50 36) scale(${lerp(0.6, 1, out(k))} ${lerp(0.2, 1, out(k))}) translate(-50 -36)`); });
        for (const t of moves.children) { await clock.wait(170); t.setAttribute("opacity", "1"); }
        await clock.wait(1700);
        if (mine !== run) return;
        await clock.tween(320, (k) => { open.setAttribute("opacity", String(1 - k)); open.setAttribute("transform", `translate(50 36) scale(${lerp(1, 0.7, inOut(k))} ${lerp(1, 0.3, inOut(k))}) translate(-50 -36)`); });
        await clock.tween(380, (k) => { b.g.style.transform = `translateY(${-8 * (1 - inOut(k))}px) rotate(${-4 * (1 - inOut(k))}deg)`; });
        await clock.wait(300);
      }
    })();
  }

  paint();
  return { stage, setOpenings(next) { openings = next; paint(); } };
}
