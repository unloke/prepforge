// app.js plus the session modules it lazy-loads, as one source text (LF line endings).
// Tests that run real app functions extracted from source read this, so moving code
// between app.js and a lazy module doesn't change what they find.
import { readFileSync } from "node:fs";

const FILES = [
  "./app.js",
  "./core/state.js",
  "./core/api.js",
  "./core/prefs.js",
  "./core/modals.js",
  "./core/dialog.js",
  "./core/engine.js",
  "./coach/coach-loader.js",
  "./board/ui.js",
  "./controllers/engine-widget.js",
  "./notices.js",
  "./board/board-controller.js",
  "./engine-eval.js",
  "./controllers/train-session.js",
  "./train-play-book.js",
  "./controllers/sync.js",
  "./controllers/build-sync.js",
  "./controllers/train-sync.js",
  "./build-write.js",
  "./controllers/build-session.js",
  "./controllers/analyze-session.js",
  "./controllers/analyze-restore.js",
  "./views/teams-controller.js",
  "./views/games-controller.js",
  "./views/scout-controller.js",
  "./views/settings-controller.js",
  "./account-entry.js",
  "./analyze-own-side.js",
  "./build-entry.js",
  "./palette.js",
  "./train-entry.js",
  "./analyze-book-state.js",
  "./views/analyze-loader.js",
  "./shared-viewer.js",
  "./coverage-entry.js",
  "./library-entry.js",
  "./e2e-hooks.js",
  "./phone-entry.js",
  "./undo.js",
  "./controllers/analyze-entry.js",
  "./analyze-recovery.js",
  "./train-banner.js",
  "./explorer-client.js",
  "./sync-chip.js",
  "./views/shared/source-store.js",
];

export function appSource() {
  return FILES
    .map((path) => readFileSync(new URL(path, import.meta.url), "utf8").replace(/\r\n/g, "\n"))
    .join("\n");
}
