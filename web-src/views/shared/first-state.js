import "./first-state.css";
import { html } from "../../html.js";
import { lookupLichessUser, normalizeUsername } from "./source-composer.js";

// Games and Scout before they have a Lichess name to read: one question, one
// field, one button. The page's toolbar waits until there is a source to steer.
// `kind`: "name", or "" once the page has something to show.

export function paintFirstState(panel, kind, { page, title, action, link = "" }) {
  const host = panel?.querySelector(".first-state");
  if (!host || (host.dataset.kind || "") === kind) return; // a repaint must not clear a half-typed name
  host.dataset.kind = kind;
  panel.toggleAttribute("data-first", !!kind);
  host.innerHTML = !kind ? "" : html`<div class="first-ask"><h2>${title}</h2><form class="first-form"><input type="text" name="username" aria-label="Lichess username" placeholder="Lichess username" autocomplete="off" autocapitalize="none" spellcheck="false" required /><button type="submit" class="btn primary lg">${action}</button><p class="field-error" role="alert" hidden></p></form>${link ? html`<button type="button" class="btn ghost" data-first="link">${link}</button>` : ""}</div>`;
  if (kind) return import("./first-board.js").then((mod) => host.dataset.kind && mod.mountFirstBoard(host, page));
}

export function bindFirstState(panel, { onName, onLink }) {
  const host = panel?.querySelector(".first-state");
  if (!host) return;
  host.addEventListener("click", (event) => {
    if (event.target.closest('[data-first="link"]')) onLink();
  });
  host.addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = event.target;
    const typed = normalizeUsername(form.elements.username.value);
    const button = form.querySelector("button"), error = form.querySelector(".field-error");
    if (!typed || button.disabled) return;
    error.hidden = button.disabled = true;
    try {
      const name = await lookupLichessUser(typed);
      if (name) return onName(name);
      error.textContent = `No Lichess account named ${typed}`;
    } catch {
      error.textContent = "Lichess did not answer. Try again.";
    } finally {
      button.disabled = false;
    }
    error.hidden = false;
  });
}
