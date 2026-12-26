import "./library-tome.css";
import { html } from "../../html.js";

// Prototype (?demo=library-tome): the Library as a book that writes itself.
// Every move played is inked onto the page; the name of the opening heads the
// chapter, and a new name turns the page. A game played again opens the same
// book: what was written before is printed, the move written there is shown
// on the board, and an answer the book has not met grows a branch.

const OWN = "Your own moves";

// What the book knows of a line: for each ply, whether an earlier game wrote
// it, and where the game left what was written (the moves written there).
export function readBook(lines, sans) {
  return sans.map((san, ply) => {
    const before = lines.filter((line) => line.length > ply && sans.slice(0, ply).every((s, k) => line[k] === s));
    const known = before.some((line) => line[ply] === san);
    const others = known ? [] : [...new Set(before.map((line) => line[ply]))];
    return { san, known, others };
  });
}

// The move the book has for the position after `sans`, when it is `side`'s.
export function bookMove(lines, sans) {
  const next = lines.find((line) => line.length > sans.length && sans.every((s, k) => line[k] === s));
  return next ? next[sans.length] : null;
}

const quill = html`<svg class="tome-quill" viewBox="0 0 24 24" aria-hidden="true"><path d="M20.5 2.5c-6 1-11 5.5-13 12l-2 6 3-4.5c4.5-.5 9-4.5 12-13.5Z"/><path d="M5.5 20.5 9 15" /></svg>`;

function moveHtml(read, ply, fresh) {
  const { san, known, others } = read[ply];
  const newest = ply === read.length - 1 && fresh;
  const fork = others.length ? html`<span class="tome-fork" title="Written before"><span class="tome-fork-was">${others.join(", ")}</span></span>` : "";
  return html`<span class="tome-cell">${fork}<span class="tome-move${known ? " is-printed" : " is-written"}${newest ? " is-ink" : ""}">${san}${newest ? quill : ""}</span></span>`;
}

// One row a move, as on a score sheet: the number, White's, Black's.
function movesHtml(read, fresh) {
  const rows = [];
  for (let ply = 0; ply < read.length; ply += 2) {
    rows.push(html`<div class="tome-row"><span class="tome-num">${(ply >> 1) + 1}.</span>${moveHtml(read, ply, fresh)}${ply + 1 < read.length ? moveHtml(read, ply + 1, fresh) : html`<span class="tome-cell"></span>`}</div>`);
  }
  return rows;
}

// One spread: the chapter and the contents on the left, the moves on the right.
export function tomeHtml({ side, depth, chapter, chapterNo, contents, read, fresh, turning, games, forked }) {
  const seg = (value, label) => html`<button type="button" class="seg-btn${side === value ? " is-active" : ""}" data-side="${value}" aria-pressed="${side === value}"><span class="color-dot ${value}"></span>${label}</button>`;
  const name = chapter || OWN, drop = name[0], rest = name.slice(1);
  const empty = !read.length;
  return html`<header class="start-head"><h2 class="start-title">Your opening book</h2><div class="start-tools"><div class="seg" role="group" aria-label="Your color">${seg("white", "White")}${seg("black", "Black")}</div><button type="button" class="btn icon" data-start="back" aria-label="Take back" title="Take back"${depth ? "" : " disabled"}><svg class="bi" viewBox="0 0 24 24" aria-hidden="true"><path d="M15 6l-6 6 6 6"/></svg></button></div></header>
<div class="tome${turning ? " is-turning" : ""}${forked ? " is-forked" : ""}" aria-label="Your opening book">
  <div class="tome-cover" aria-hidden="true"></div><div class="tome-edges" aria-hidden="true"></div>
  <section class="tome-page tome-left">
    <span class="tome-kicker">${empty ? "A blank book" : `Chapter ${chapterNo}`}</span>
    <h3 class="tome-chapter${chapter ? "" : " is-own"}"><span class="tome-drop">${empty ? "" : drop}</span>${empty ? "Play a move" : rest}</h3>
    <ol class="tome-toc">${contents.map(({ name: title, now, fresh: added }) => html`<li class="${now ? "is-now" : ""}${added ? " is-new" : ""}"><span>${title}</span><i></i></li>`)}</ol>
    <span class="tome-games">${games > 1 ? `Game ${games}` : ""}</span>
  </section>
  <div class="tome-spine" aria-hidden="true"></div>
  <section class="tome-page tome-right">
    <div class="tome-moves">${empty ? html`<span class="tome-hint">Every move you play is written here.</span>` : movesHtml(read, fresh)}</div>
    ${forked ? html`<span class="tome-branch-note">New branch</span>` : ""}
    <span class="tome-ribbon" aria-hidden="true"></span>
  </section>
  ${turning ? html`<div class="tome-sheet" aria-hidden="true"><i></i></div>` : ""}
</div>
<footer class="start-foot"><button type="button" class="btn primary onward lg" data-start="go" data-testid="start-go">Start</button><button type="button" class="btn lg" data-start="again"${depth ? "" : " disabled"}>Play it again</button></footer>`;
}
