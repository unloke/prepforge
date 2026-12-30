import { appState } from "./core/state.js";

// The Library a visitor opens on: the intro (views/shared/library-intro.js) lies over
// the opening start, turns into its board, and can be gone back to from there. The
// chunk is only fetched once the Library is on screen for somebody not signed in.

const LINES_TO_TABS = { build: '[data-view="build"]', train: '[data-view="train"]', games: '[data-replay-section="games"]', scout: '[data-replay-section="scout"]', teams: '[data-view="teams"]' };
const page = () => document.getElementById("view-dashboard");

export function createWelcome({ start }) {
  let wanted = false, covered = false, intro = null, loading = false, watch = null;

  // Whatever page a line of the text stands for is pointed out in the navigation. On a
  // phone some of them are behind More.
  function call(name) {
    for (const tab of document.querySelectorAll(".tab.is-called")) tab.classList.remove("is-called");
    if (!name) return;
    const inside = (id) => document.getElementById(id)?.querySelector(LINES_TO_TABS[name]);
    inside("app-rail")?.classList.add("is-called");
    (inside("app-tabbar") || document.getElementById("more-nav-btn"))?.classList.add("is-called");
  }
  function cover(how) {
    covered = Boolean(how);
    page().toggleAttribute("data-intro", covered);
    if (how) page().dataset.intro = how;
    page().querySelector(".start-stage").inert = covered;
    if (!covered) call(null);
  }
  async function load() {
    if (loading || intro) return;
    loading = true;
    const made = await import("./views/shared/library-intro.js").catch(() => null);
    loading = false;
    if (!wanted) return;
    if (!made) { // without it, the board is there at once
      cover(null);
      start().resume();
      return;
    }
    cover("on");
    if (!watch) (watch = new MutationObserver(() => intro?.repaint())).observe(document.documentElement, { attributes: true }); // another theme
    intro = made.mountLibraryIntro(page(), {
      board: document.getElementById("start-board"),
      title: "Play your opening",
      titleAt: () => page().querySelector(".start-title"),
      black: () => start().side === "black",
      onCall: call,
      onBoard({ focus }) {
        cover(null);
        if (focus) page().querySelector('.start-row[aria-checked="true"]')?.focus({ preventScroll: true });
        start().resume();
      },
      onLeave() {
        cover("on");
        start().open();
      },
    });
  }

  return {
    get covered() { return covered; },
    want(on) {
      if (on === wanted) return;
      wanted = on;
      intro?.stop();
      intro = null;
      cover(on ? "loading" : null);
      if (on && appState.currentView === "dashboard") void load();
    },
    // Library, pressed while it is open, leads back to the text, as long as nobody has
    // made a move on its board.
    follow(name, again) {
      if (name !== "dashboard") call(null);
      else if (wanted && !intro) void load();
      else if (again && intro && !covered && !start().begun) intro.back();
    },
  };
}
