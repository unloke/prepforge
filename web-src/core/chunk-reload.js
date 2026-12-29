import { reportGivenUp } from "./problem-report.js";

// A deploy renames every hashed chunk, so a tab opened before it fails its next
// lazy import. It reloads once to pick up the new build, but only when the server
// really has one: a dropped connection fails the same way, and a reload then
// would replace the page with the browser's own error.
const KEY = "prepforge.chunk_reload_at";
let background = 0;

// An import nobody is waiting for (warm-ups, idle work): its failure stays quiet
// and the real visit asks again.
export async function importInBackground(load) {
  background++;
  try { return await load(); } finally { background--; }
}

export function reloadOnNewBuild({
  win = window,
  entry = () => document.querySelector('script[type="module"][src]')?.getAttribute("src"),
  page = () => fetch("/", { cache: "no-store" }),
} = {}) {
  win.addEventListener("vite:preloadError", async (e) => {
    if (background) return;
    try {
      const mine = entry(), answer = await page();
      if (!mine || !answer.ok) return;
      // The timestamp stops a loop; no storage means no reload.
      if ((await answer.text()).includes(mine)
        || Date.now() - (Number(win.sessionStorage.getItem(KEY)) || 0) < 60_000) {
        return reportGivenUp("chunk-missing", e?.payload);
      }
      win.sessionStorage.setItem(KEY, String(Date.now()));
      win.location.reload();
    } catch { /* no connection: the page stays, and says so itself */ }
  });
}
