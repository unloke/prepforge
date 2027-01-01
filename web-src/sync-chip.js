// Google-Docs style save chip shown under the Repertoire and Train boards.
import { buildState, trainState } from "./core/state.js";
import { hooks } from "./core/hooks.js";

const SYNC_CHIP_VARIANTS = {
  saved: { cls: "is-saved", text: "Saved" },
  dirty: { cls: "is-syncing", text: "Saving…" },
  syncing: { cls: "is-syncing", text: "Saving…" },
  error: { cls: "is-error", text: "Offline" },
  rejected: { cls: "is-error", text: "Some not saved" },
  // R-01/R-04: unconfirmed work is never claimed as Saved.
  blocked: { cls: "is-error", text: "Sign in to save edits" },
};

// On Train an answer saves itself: the chip speaks only when one could not.
export function syncChipVariant(state, scope = "repertoire") {
  const base = SYNC_CHIP_VARIANTS[state] || SYNC_CHIP_VARIANTS.saved;
  if (scope !== "training") return base;
  return { ...base, text: { saved: "", dirty: "", syncing: "", blocked: "Sign in to save progress" }[state] ?? base.text };
}

export function renderSyncChip(el, state, scope = "repertoire") {
  const v = syncChipVariant(state, scope);
  el.hidden = false;
  el.className = `build-sync ${v.cls}`;
  el.textContent = v.text;
  el.title = state === "blocked" ? `${v.text} — click to sign in` : v.text;
  // Only the blocked chip acts (it opens sign-in), so only it is a keyboard stop.
  if (state === "blocked") {
    el.setAttribute?.("role", "button");
    el.tabIndex = 0;
  } else {
    el.removeAttribute?.("role");
    el.removeAttribute?.("tabindex");
  }
  if (el.dataset && !el.dataset.authBound && typeof el.addEventListener === "function") {
    el.dataset.authBound = "true";
    const signIn = () => {
      const current = scope === "training" ? trainState.trainSyncState : buildState.buildSyncState;
      if (current === "blocked") hooks.authRequired?.();
    };
    el.addEventListener("click", signIn);
    el.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      signIn();
    });
  }
}
