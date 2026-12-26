import { html } from "./html.js";

// The drawings of index.html's sprite. A tool is one of them with its short name:
// the name shows under a pointer or a focus, and stands under the glyph on touch.
export const glyph = (name) => html`<svg class="glyph" viewBox="0 0 24 24" aria-hidden="true"><use href="#g-${name}"/></svg>`;
export const toolFace = (name, label) => html`${glyph(name)}<span class="tip">${label}</span>`;
