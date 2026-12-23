import { html } from "../html.js";
import { TRAINING_SYNC_TEXT } from "../sync-chip.js";
import { START_FEN, moveTextHtml } from "../move-text.js";
import { sessionMoves } from "../train-moves.js";
// Train tab rendering (lazy-loaded from app.js).

// The last plies of a numbered line ("1.e4 c6 2.d4 d5" → "2.d4 d5"): which
// position a card asks about, without its answer.
export function lineTail(line, plies = 2) {
  const tokens = String(line || "").split(" ").filter(Boolean);
  const from = Math.max(0, tokens.length - plies);
  const tail = tokens.slice(from);
  if (tail.length && !/^\d+\./.test(tail[0])) {
    const number = from > 0 && /^(\d+)\./.exec(tokens[from - 1]);
    if (number) tail[0] = `${number[1]}...${tail[0]}`;
  }
  return tail.join(" ");
}

// One tail per line, each long enough to tell it from the other lines: two that
// end alike ("2.d4 d5") start at the move where they part ("1...c6", "1...e6").
export function distinctTails(lines) {
  return lines.map((line) => {
    const length = String(line || "").split(" ").length;
    let plies = 2;
    while (plies < length && lines.some((other) => other !== line && lineTail(other, plies) === lineTail(line, plies))) plies++;
    return lineTail(line, plies);
  });
}

export function createTrainView({
  trainState,
  boards,
  renderSyncChip,
  setTrainBanner,
  updateTrainTurnBadge,
  onStreakRendered,
}) {
  // The coach sub line is clamped to two lines; a tap on the banner, or Enter
  // or Space once it has keyboard focus, shows the rest. The full text also
  // sits in the element title for hover.
  const banner = document.getElementById("train-banner");
  const toggleBannerSub = () => document.getElementById("train-banner-sub")?.classList.toggle("expanded");
  if (banner) banner.tabIndex = 0;
  banner?.addEventListener("click", toggleBannerSub);
  banner?.addEventListener("keydown", (event) => {
    if (event.target !== banner || (event.key !== "Enter" && event.key !== " ")) return;
    event.preventDefault();
    toggleBannerSub();
  });
  document.getElementById("train-line-path")?.addEventListener("click", (event) => {
    const el = event.currentTarget;
    el.setAttribute("aria-expanded", String(el.getAttribute("aria-expanded") !== "true"));
  });

  function renderTrainSync() {
    const el = document.getElementById("train-sync");
    if (!el) return;
    const quiet = !TRAINING_SYNC_TEXT.includes(trainState.trainSyncState);
    renderSyncChip(el, trainState.trainSyncState, "training");
    el.hidden = quiet;
    if (quiet) el.textContent = "";
  }

  // One stats line: the run and the misses, first answers only.
  function renderTrainStats() {
    const s = trainState.trainStats || { correct: 0, mistakes: 0, streak: 0 };
    onStreakRendered(s.streak);
    const parts = [];
    if (s.streak) parts.push(`${s.streak} in a row`);
    if (s.mistakes) parts.push(`${s.mistakes} missed`);
    const line = document.getElementById("train-stats-line");
    line.textContent = parts.join(" · ");
    line.title = "This session, first tries only";
  }

  // The header's one progress figure and the one bar under it.
  function paintProgress(done, at, total) {
    total = Math.max(1, total);
    const current = Math.max(1, Math.min(at, total));
    const label = document.getElementById("train-line-label");
    label.textContent = `${current} / ${total}`;
    label.title = `Move ${current} of ${total}`;
    document.getElementById("train-progress-fill").style.width = `${Math.round((done / total) * 100)}%`;
    const bar = document.getElementById("train-progress");
    // A short session reads as one tick per item.
    bar.toggleAttribute("data-ticks", total <= 30);
    bar.style.setProperty("--n", String(total));
    bar.style.setProperty("--done", String(Math.min(done, total)));
    bar.setAttribute("aria-valuemin", "0");
    bar.setAttribute("aria-valuemax", String(total));
    bar.setAttribute("aria-valuenow", String(Math.max(0, Math.min(done, total))));
  }

  // How the card's position arose. One line showing its end; a tap shows it all.
  function renderLinePath(line) {
    const el = document.getElementById("train-line-path");
    if (!el) return;
    el.hidden = !line;
    el.setAttribute("aria-expanded", "false");
    el.title = line || "";
    // The path is one control (it expands); its moves only peek.
    el.innerHTML = line ? html`<bdi>${moveTextHtml(line, { fen: START_FEN }, { focusable: false })}</bdi>` : "";
  }

  function renderSmartProgress(prompt) {
    // The header's count and bar are the session's one progress figure; a
    // second "Move 1 / 2" for the card's own moves read as the same count twice.
    renderLinePath(prompt.target?.line || "");
    const moves = sessionMoves(trainState.smart?.queue, prompt.card_index, prompt.target_index);
    paintProgress(moves.done, moves.at, moves.total);
  }

  return {
    renderTrainSync,
    renderTrainStats,
    renderSmartProgress,
  };
}
