import "./scout-list.css";
import { html } from "../html.js";
import { currentOwnerId } from "../core/api.js";
import { lookupLichessUser, normalizeUsername } from "./shared/source-composer.js";
import { glyph } from "../glyph.js";
import { isSubmitEnter } from "../enter-key.js";

// Scout's opening page: one opponent, by every account they play on, written one
// to a line like a scoresheet. Enter writes a name and moves to the next line; the
// arrow at the end of the blank line sets off with the list, and with a name still
// being typed. Several names pasted at once each get their own line.

const SIDES = [["both", "Both colors"], ["white", "White"], ["black", "Black"]];

export const scoutListHtml = () => html`<div class="first-ask scout-ask"><h2>Who’s next?</h2><form class="scout-list" novalidate><ol class="scout-names" aria-label="Their accounts"></ol><div class="written-line"><input type="text" name="username" aria-label="Lichess username" autocomplete="off" autocapitalize="none" spellcheck="false" /><button type="submit" class="btn go" title="Scout">Scout</button></div><p class="field-error" role="alert"></p></form><div class="scout-list-foot"><div class="seg" role="group" aria-label="Their color">${SIDES.map(([side, label]) => html`<button type="button" class="seg-btn" data-list-side="${side}">${side === "both" ? "" : html`<span class="color-dot ${side}"></span>`}${label}</button>`)}</div></div></div>`;

const lineHtml = (name) => html`<li><span class="scout-name">${name}</span><button type="button" class="scout-strike" data-list-remove="${name}" aria-label="Remove ${name}" title="Remove">${glyph("cross")}</button></li>`;

export function createScoutList({ host, names, setNames, color, setColor, onStart, ensureSession, lookup = lookupLichessUser }) {
  const $ = (selector) => host.querySelector(selector);

  function paint() {
    const list = $(".scout-names");
    if (!list) return;
    const now = names();
    const markup = String(html`${now.map(lineHtml)}`);
    if (list.dataset.markup !== markup) list.innerHTML = list.dataset.markup = markup;
    $("input").placeholder = now.length ? "Their other account" : "Lichess username";
    for (const button of host.querySelectorAll("[data-list-side]")) {
      const on = button.dataset.listSide === color();
      button.classList.toggle("is-active", on);
      button.setAttribute("aria-pressed", String(on));
    }
  }

  // Writes what is typed onto the list. False when a name on it is no account:
  // that name stays in the field, under the reason.
  async function write() {
    const input = $("input"), arrow = $(".btn.go"), error = $(".field-error");
    const typed = input.value.split(/[\s,;]+/).map(normalizeUsername).filter(Boolean);
    if (arrow.disabled) return false;
    error.textContent = "";
    if (!typed.length) return true;
    input.readOnly = arrow.disabled = true;
    const owner = currentOwnerId(), missing = [], valid = [];
    let silent = false;
    for (const name of typed) {
      try {
        const found = await lookup(name);
        if (!found) missing.push(name);
        else valid.push(found);
      } catch {
        missing.push(name);
        silent = true;
      }
      if ($("input") !== input) return false;
      if (owner !== currentOwnerId()) {
        input.value = "";
        input.readOnly = arrow.disabled = false;
        return false;
      }
    }
    // The list is the owner's: a visitor needs one before a name can be kept.
    const kept = !valid.length || await ensureSession();
    input.readOnly = arrow.disabled = false;
    if (!kept || $("input") !== input) return false;
    const current = names(), next = [...current];
    for (const name of valid) {
      if (!next.some((other) => other.toLowerCase() === name.toLowerCase())) next.push(name);
    }
    if (next.length !== current.length) setNames(next);
    input.value = missing.join(", ");
    if (missing.length) error.textContent = silent ? "Lichess did not answer. Try again." : `No Lichess account named ${missing.join(", ")}`;
    paint();
    input.focus();
    $(".scout-names").scrollTop = $(".scout-names").scrollHeight;
    return !missing.length;
  }

  host.addEventListener("submit", async (event) => {
    event.preventDefault();
    if ((await write()) && names().length) onStart();
  });
  host.addEventListener("keydown", (event) => {
    if (!isSubmitEnter(event) || event.target.name !== "username" || !event.target.value.trim()) return;
    event.preventDefault();
    void write();
  });
  host.addEventListener("click", (event) => {
    const remove = event.target.closest("[data-list-remove]");
    const side = event.target.closest("[data-list-side]");
    if (remove) {
      setNames(names().filter((name) => name !== remove.dataset.listRemove));
      $("input").focus();
    } else if (side) setColor(side.dataset.listSide);
    else return;
    paint();
  });
  return { paint };
}
