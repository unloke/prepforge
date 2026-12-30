// Phone Games and Scout: the list fills the screen and a tapped row raises its
// detail (board, line, actions) as a bottom sheet, drawn like Analyze's sheet
// (phone/study.css). Done, a tap above the sheet, Escape, the phone's Back or
// widening the window lowers it. The flag sits on the panel, which outlives
// the detail's re-renders. A raised sheet is a history entry of its own, so Back
// lowers it instead of leaving the page, and Back from Analyze returns to it.
import { html } from "../html.js";
import { PHONE_QUERY, closeSheetOffPhone } from "../phone-layout.js";

export const onPhone = (win = globalThis) => Boolean(win.matchMedia?.(PHONE_QUERY).matches);

export function openDetailSheet(panel, win = globalThis) {
  if (!panel || !onPhone(win) || panel.dataset.detailOpen) return;
  panel.dataset.detailOpen = win.location.href;
  win.history.pushState({ ...win.history.state, detailSheet: panel.dataset.replayPanel }, "");
}

// Set while a sheet lowered by hand takes its history entry with it.
let droppingEntry = null;

// The app's popstate asks this first. True when only the sheet moved: the page
// under it then stays as it is, scroll and all.
export function lowerSheetOnBack(state) {
  let only = droppingEntry === location.href;
  droppingEntry = null;
  for (const panel of document.querySelectorAll("[data-detail-open]")) {
    if (state?.detailSheet === panel.dataset.replayPanel) continue;
    only ||= panel.dataset.detailOpen === location.href && panel.checkVisibility();
    delete panel.dataset.detailOpen;
  }
  return only;
}

export const detailBarHtml = (title) =>
  html`<div class="sheet-bar detail-bar"><b>${title}</b><button type="button" class="sheet-done" data-detail-close>Done</button></div>`;

export function bindDetailSheet(panel, paneSelector) {
  if (!panel) return;
  const close = () => {
    if (!panel.dataset.detailOpen) return;
    delete panel.dataset.detailOpen;
    if (history.state?.detailSheet !== panel.dataset.replayPanel) return;
    droppingEntry = location.href;
    history.back();
  };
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
  closeSheetOffPhone(close);
}
