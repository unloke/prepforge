// Phone Games and Scout: the list fills the screen and a tapped row raises its
// detail (board, line, actions) as a bottom sheet, drawn like Analyze's sheet
// (phone/study.css). Done, a tap above the sheet, Escape, leaving the page or
// widening the window lowers it. The flag sits on the panel, which outlives
// the detail's re-renders.
import { html } from "../html.js";
import { PHONE_QUERY, closeSheetOffPhone } from "../phone-layout.js";

export const onPhone = (win = globalThis) => Boolean(win.matchMedia?.(PHONE_QUERY).matches);

export function openDetailSheet(panel, win = globalThis) {
  if (panel && onPhone(win)) panel.dataset.detailOpen = "true";
}

export function closeDetailSheet(panel) {
  if (panel) delete panel.dataset.detailOpen;
}

export const detailBarHtml = (title) =>
  html`<div class="sheet-bar detail-bar"><b>${title}</b><button type="button" class="sheet-done" data-detail-close>Done</button></div>`;

export function bindDetailSheet(panel, paneSelector) {
  if (!panel) return;
  const close = () => closeDetailSheet(panel);
  panel.addEventListener("click", (event) => {
    if (!panel.dataset.detailOpen) return;
    if (event.target.closest?.("[data-detail-close]")) return close();
    // The dim is the pane's own ::before, so a tap on it lands on the pane, above its top.
    const pane = event.target.closest?.(paneSelector);
    if (pane && event.target === pane && event.clientY < pane.getBoundingClientRect().top) close();
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") close();
  });
  addEventListener("hashchange", close);
  closeSheetOffPhone(close);
}
