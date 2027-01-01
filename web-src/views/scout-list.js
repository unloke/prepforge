import "./scout-list.css";
import { html } from "../html.js";
import { currentOwnerId } from "../core/api.js";
import { lookupLichessUser, normalizeUsername } from "./shared/source-composer.js";

// Scout's opening page: who you play next, in one field. Enter or the arrow sets off.
// A player with several accounts is written with commas between them; coming back,
// the field holds the last player, selected, so the next name simply replaces it.

const SIDES = [["both", "Both colors"], ["white", "White"], ["black", "Black"]];

export const scoutListHtml = () => html`<div class="first-ask scout-ask"><h2>Who’s next?</h2><form class="scout-list" novalidate><div class="written-line"><input type="text" name="username" aria-label="Lichess username" placeholder="Lichess username" title="Several accounts of one player: put commas between them" autocomplete="off" autocapitalize="none" spellcheck="false" /><button type="submit" class="btn go" title="Scout">Scout</button></div><p class="field-error" role="alert"></p></form><div class="scout-list-foot"><div class="seg" role="group" aria-label="Their color">${SIDES.map(([side, label]) => html`<button type="button" class="seg-btn" data-list-side="${side}">${side === "both" ? "" : html`<span class="color-dot ${side}"></span>`}${label}</button>`)}</div></div></div>`;

export function createScoutList({ host, names, setNames, color, setColor, onStart, ensureSession, lookup = lookupLichessUser }) {
  const $ = (selector) => host.querySelector(selector);

  const same = (a, b) => a.toLowerCase() === b.toLowerCase();

  function paint() {
    const input = $("input");
    if (!input) return;
    // The chosen player, unless another is being written or a refused name waits for its fix.
    const now = names().join(", ");
    if (input.dataset.names !== now) input.value = input.dataset.names = now;
    for (const button of host.querySelectorAll("[data-list-side]")) {
      const on = button.dataset.listSide === color();
      button.classList.toggle("is-active", on);
      button.setAttribute("aria-pressed", String(on));
    }
  }

  // Chooses the player in the field. False when one of the names is no account:
  // the field keeps what was written, over the reason.
  async function choose() {
    const input = $("input"), arrow = $(".btn.go"), error = $(".field-error");
    const typed = input.value.split(/[\s,;]+/).map(normalizeUsername).filter(Boolean);
    if (arrow.disabled) return false;
    error.textContent = "";
    if (!typed.length) {
      input.focus();
      return false;
    }
    input.readOnly = arrow.disabled = true;
    const owner = currentOwnerId(), before = names(), missing = [], valid = [];
    let silent = false;
    for (const name of typed) {
      let found = before.find((known) => same(known, name));
      try {
        found ||= await lookup(name);
      } catch {
        silent = true;
      }
      if ($("input") !== input) return false;
      if (owner !== currentOwnerId()) {
        input.value = "";
        input.readOnly = arrow.disabled = false;
        return false;
      }
      if (!found) missing.push(name);
      else if (!valid.some((other) => same(other, found))) valid.push(found);
    }
    // The choice is the owner's: a visitor needs one before a name can be kept.
    const kept = missing.length || await ensureSession();
    input.readOnly = arrow.disabled = false;
    if (!kept || $("input") !== input) return false;
    if (missing.length) {
      error.textContent = silent ? "Lichess did not answer. Try again." : `No Lichess account named ${missing.join(", ")}`;
      input.focus();
      return false;
    }
    if (valid.length !== before.length || valid.some((name, i) => !same(name, before[i]))) setNames(valid);
    input.value = input.dataset.names = names().join(", ");
    return true;
  }

  host.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (await choose()) onStart();
  });
  host.addEventListener("click", (event) => {
    const side = event.target.closest("[data-list-side]");
    if (!side) return;
    setColor(side.dataset.listSide);
    paint();
  });
  return { paint };
}
