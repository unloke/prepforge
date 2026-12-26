import { enterOnce } from "../list-enter.js";
import { html, raw } from "../html.js";
import { pieceSvg } from "../board/ui.js";
// Practice's setup on Home: the opponents as a list, the picked one in the
// accent, an unusable one disabled with the reason, then every opponent scouted
// on this device; and your color as two squares of the board. Home itself is two
// panes, Drill and Practice; the open one is #view-train[data-train-pane].

const ICONS = {
  // Maia plays like a person: a head and shoulders.
  maia: '<circle cx="12" cy="8" r="3.5"/><path d="M5 20c.8-3.8 3.6-6 7-6s6.2 2.2 7 6"/>',
  // The Lichess explorer is a database of games: stacked discs.
  explorer: '<ellipse cx="12" cy="6" rx="7" ry="2.5"/><path d="M5 6v6c0 1.4 3.1 2.5 7 2.5s7-1.1 7-2.5V6M5 12v6c0 1.4 3.1 2.5 7 2.5s7-1.1 7-2.5v-6"/>',
  // Your repertoires: a book.
  repertoire: '<path d="M5 4.5h9.5A2.5 2.5 0 0 1 17 7v12.5H7.5A2.5 2.5 0 0 1 5 17zM5 17a2.5 2.5 0 0 1 2.5-2.5H17"/>',
  // A scouted player: a person under the glass.
  twin: '<circle cx="11" cy="11" r="7"/><path d="M16.2 16.2 20.5 20.5"/><circle cx="11" cy="9.4" r="1.9"/><path d="M7.4 14.6c.7-1.6 2-2.4 3.6-2.4s2.9.8 3.6 2.4"/>',
};
// The one that always works comes first.
const BOOKS = [["maia", "Maia"], ["explorer", "Lichess"], ["repertoire", "Repertoire"]];

export function trainBotsHtml({ usable, selected, reasons, twins = [] }) {
  const rows = [
    ...BOOKS.map(([id, name]) => ({ id, name, icon: id, off: !usable[id], sub: usable[id] ? "" : reasons[id] })),
    ...twins.map(({ key, username, elo, speed }) => ({ id: `twin:${key}`, name: username || "Scouted opponent", icon: "twin", sub: `${Math.round(elo || 1500)} · ${speed || "all"}` })),
  ];
  return rows.map(({ id, name, icon, off, sub }) => {
    const on = id === selected;
    // eslint-disable-next-line local/trusted-raw -- ICONS holds this module's own static SVG paths.
    const mark = raw(ICONS[icon]);
    return html`<button type="button" class="train-bot${on ? " is-on" : ""}" data-book="${id}" aria-pressed="${String(on)}" ${off ? "disabled" : ""}>
      <svg class="train-bot-icon" viewBox="0 0 24 24" aria-hidden="true">${mark}</svg>
      <span class="train-bot-name">${name}</span>
      ${sub ? html`<span class="train-bot-sub">${sub}</span>` : ""}
    </button>`;
  });
}

// A repaint keeps the keyboard where it was.
export function paintPracticeSetup(options) {
  const box = document.getElementById("train-bots"), held = box.contains?.(document.activeElement) && document.activeElement.dataset.book;
  box.innerHTML = html`${trainBotsHtml(options)}`;
  if (held) box.querySelector(`[data-book="${CSS.escape(held)}"]`)?.focus();
  document.querySelectorAll("#train-play-color .train-side").forEach((side) => { side.innerHTML = pieceSvg(side.dataset.color === "black" ? "k" : "K"); });
}

const PANE_KEY = "prepforge.train-pane";

// `idle` is the pane shown until the user has picked one themself.
export function trainPane(idle = "drill") {
  try { return localStorage.getItem(PANE_KEY) || idle; } catch { return idle; }
}

export function setTrainPane(pane) {
  const want = pane === "play" ? "play" : "drill";
  try { localStorage.setItem(PANE_KEY, want); } catch { /* private mode */ }
  paintTrainPane(want);
}

export function paintTrainPane(pane = trainPane()) {
  const view = document.getElementById("view-train");
  if (view) view.dataset.trainPane = pane;
  document.querySelectorAll("#train-tabs .train-tab").forEach((btn) => {
    const on = btn.dataset.pane === pane;
    btn.classList.toggle("is-active", on);
    btn.setAttribute("aria-pressed", String(on));
  });
}

// Wires Home: a tap on an opponent picks it, a tap on a tab switches the pane. An actual switch is reported, so the pane being
// left can release what its in-flight work owns; retapping the current tab is
// not a switch.
export function bindTrainPanes(onBook, onPane) {
  document.getElementById("train-bots").addEventListener("click", (e) => {
    const card = e.target.closest(".train-bot");
    if (card && !card.disabled) onBook(card.dataset.book);
  });
  document.getElementById("train-tabs").addEventListener("click", (e) => {
    const tab = e.target.closest(".train-tab");
    if (!tab) return;
    const visible = document.getElementById("view-train")?.dataset.trainPane;
    const before = visible === "play" || visible === "drill" ? visible : trainPane();
    const now = tab.dataset.pane === "play" ? "play" : "drill";
    setTrainPane(now);
    if (now === before) return;
    onPane?.(before, now);
    document.querySelectorAll("#train-home .train-row").forEach(enterOnce);
  });
  paintTrainPane();
}
