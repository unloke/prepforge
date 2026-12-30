// Settings areas: one view per area, reached by the app's own route
// (#/settings/engine; the workspace codec reads the view and ignores the rest).
// The nav link and the hash name the same area; the view's title stays
// "Settings". The app
// opens the view at #/settings: the last area shown, which then goes in the hash.

import { enterOnce } from "../list-enter.js";

export const SETTINGS_AREAS = ["account", "appearance", "board", "engine"];

/**
 * @param {Object} options
 * @param {(area: string) => void} options.showArea - shows the area's cards and hides the rest
 * @param {HTMLElement} options.navEl - the .settings-nav element
 */
export function createSettingsRouter({ showArea, navEl }) {
  let current;
  const areaFromHash = () => {
    const area = location.hash.match(/^#\/settings\/(\w+)$/)?.[1];
    return SETTINGS_AREAS.includes(area) ? area : null;
  };

  function show(area) {
    const changed = current && current !== area;
    current = area;
    // The address names the area shown, so Back has a page to come back to.
    if (location.hash === "#/settings") history.replaceState(history.state, "", `#/settings/${area}`);
    navEl.querySelectorAll(".settings-nav-link").forEach((link) => {
      const active = link.dataset.area === area;
      link.classList.toggle("is-active", active);
      if (!active) return link.removeAttribute("aria-current");
      link.setAttribute("aria-current", "true");
    });
    showArea(area);
    if (changed) enterOnce(navEl.parentElement?.querySelector(".settings-content"));
  }

  navEl.addEventListener("click", (event) => {
    const link = event.target.closest(".settings-nav-link");
    if (!link) return;
    event.preventDefault();
    history.pushState(null, "", link.getAttribute("href"));
    show(link.dataset.area);
  });

  return {
    open: () => show(areaFromHash() || current || "account"),
    // Back and forward (the view wires this to the window; pushState does not fire hashchange).
    hashChanged: () => {
      const area = areaFromHash();
      if (area) show(area);
    },
  };
}
