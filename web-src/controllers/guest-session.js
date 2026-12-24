import { storeSession } from "./session-store.js";

// Somewhere to keep a visitor's work. The first action that saves anything
// starts a guest session in place: nothing to fill in, no reload.
export function createGuestSession({
  appState, postJson, setStatus, applySession, renderAccountChip, onExpired, onGuestStarted, saveDeviceStrength,
}) {
  let starting = null;

  async function start() {
    try {
      const me = await postJson("/api/auth/guest");
      applySession(me);
      storeSession(me);
      appState.authKnown = true;
      appState.ownerGeneration = (appState.ownerGeneration || 0) + 1;
      if (appState.guest) await saveDeviceStrength();
      renderAccountChip();
      await onGuestStarted();
      return true;
    } catch (error) {
      setStatus(error.message, { severity: "error" });
      return false;
    }
  }

  // True once there is a session to save to.
  return async function ensureSession() {
    if (appState.signedIn && !appState.sessionExpired) return true;
    if (appState.signedIn) {
      onExpired();
      return false;
    }
    starting ||= start().finally(() => { starting = null; });
    return starting;
  };
}
