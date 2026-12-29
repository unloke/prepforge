import { appState, settingsState, boards } from "./state.js";
import { hooks } from "./hooks.js";
import {
  BOARD_FRAME_MODES,
  BOARD_RADIUS_MODES,
  CONTRAST_MODES,
  DEFAULT_ACCENT,
  DEFAULT_ARROW_OPACITY,
  DEFAULT_BOARD_FRAME,
  DEFAULT_BOARD_RADIUS,
  DEFAULT_BOARD_THEME,
  DEFAULT_CONTRAST,
  DEFAULT_CUSTOM_ACCENT,
  DEFAULT_CUSTOM_BOARD_DARK,
  DEFAULT_CUSTOM_BOARD_LIGHT,
  DEFAULT_DENSITY,
  DEFAULT_FONT_SCALE,
  DEFAULT_MOTION,
  DEFAULT_RADIUS,
  DEFAULT_SURFACE,
  DEFAULT_UI_FONT,
  DENSITY_MODES,
  FONT_SCALE_MODES,
  MOTION_MODES,
  PREFS_KEY,
  RADIUS_MODES,
  SURFACE_MODES,
  UI_FONT_MODES,
  applyAccent,
  applyGradeTones,
  applyAppearanceAttr,
  applyArrowOpacity,
  applyBoardTheme,
  applyTheme,
  readStoredAccent,
  readStoredPrefs,
  readStoredTheme,
  setAccent,
  storeTheme,
} from "../theme.js";
import { fetchLichessProfile } from "../lichess-profile.js";
import { queueLichess } from "../lichess-queue.js";

export const APPEARANCE_DEFAULTS = Object.freeze({
  theme: "system",
  surface: DEFAULT_SURFACE,
  contrast: DEFAULT_CONTRAST,
  accent: DEFAULT_ACCENT,
  customAccent: DEFAULT_CUSTOM_ACCENT,
  boardTheme: DEFAULT_BOARD_THEME,
  customBoardLight: DEFAULT_CUSTOM_BOARD_LIGHT,
  customBoardDark: DEFAULT_CUSTOM_BOARD_DARK,
  boardFrame: DEFAULT_BOARD_FRAME,
  boardRadius: DEFAULT_BOARD_RADIUS,
  arrowOpacity: DEFAULT_ARROW_OPACITY,
  markStyle: "ink", // the player's own arrows and circles: "ink" brush strokes or "plain"
  uiFont: DEFAULT_UI_FONT,
  fontScale: DEFAULT_FONT_SCALE,
  density: DEFAULT_DENSITY,
  radius: DEFAULT_RADIUS,
  motion: DEFAULT_MOTION,
});

const DEFAULT_PREFS = {
  ...APPEARANCE_DEFAULTS,
  coordinates: true,
  legalMoves: true,
  lastMoveHighlight: true,
  lastMovePulse: true,
  moveBadges: true,
  branchArrows: true,
  autoQueen: false,
  flipAnim: true,
  moveAnim: true,
  moveAnimSpeed: "normal",
  sounds: true,
  soundVolume: 80,
  bestArrow: true,
  // Live engine on/off, remembered per view: Build shows it inside the
  // Explorer (an eval per candidate), Analyze inside the Evaluation card.
  engineBuild: false,
  engineAnalyze: false,
  // Analysis-layer gate for the Maia3 human model. OFF by default: the Analyze
  // pipeline skips its Maia pass (classifier / human probability / coach
  // intuition / brilliant signals) and no analysis-layer Maia inference runs —
  // Stockfish analysis runs either way. Independent product capabilities that
  // ARE Maia by design (Train Play opponent fallback, Build human-like
  // branches) keep their existing behavior and never consult this.
  // Replaces the old "Detect brilliant moves" toggle: with Maia analysis ON,
  // brilliant signals ride the analysis pipeline.
  maiaAnalysis: false,
  // The account the live-engine and Maia switches were set by.
  engineOwner: null,
  // A guest's strength settings (an account's are server settings).
  maiaRating: null,
  stockfishDepth: null,
};
export const PREF_LABELS = {
  coordinates: "Coordinates",
  legalMoves: "Legal moves",
  lastMoveHighlight: "Last move",
  lastMovePulse: "Move pulse",
  moveBadges: "Grade badges",
  branchArrows: "Branch arrows",
  autoQueen: "Auto-queen",
  flipAnim: "Flip animation",
  moveAnim: "Animation",
  sounds: "Sound effects",
  bestArrow: "Best-move arrow",
};

// The stored blob is merged over the defaults, and the theme and accent are
// normalized in place: a hand-written or unknown value must not survive as
// `undefined` and then fail to match the control it is painted next to.
export function loadPrefs(storage = globalThis.localStorage) {
  return {
    ...DEFAULT_PREFS,
    ...readStoredPrefs(storage),
    theme: readStoredTheme(storage),
    accent: readStoredAccent(storage),
  };
}

export function pref(name) {
  return appState.prefs ? appState.prefs[name] : DEFAULT_PREFS[name];
}

// Analysis-layer gate for the Maia3 human model. When OFF, the Analyze
// pipeline skips its Maia pass and no analysis-layer caller (classifier /
// human probability / coach intuition / brilliant signals) initializes the
// provider or runs inference. Independent product capabilities that ARE Maia
// by design (Train Play opponent fallback, Build human-like branches) keep
// their existing behavior. Stockfish paths never consult this.
export function maiaAnalysisEnabled() {
  return !!pref("maiaAnalysis");
}

export function setPref(name, value) {
  appState.prefs[name] = value;
  if (name === "theme") {
    // One writer for the persisted theme, shared with the rail toggle.
    appState.prefs.theme = storeTheme(value, localStorage);
  } else if (name === "accent") {
    // One writer for the persisted accent (theme.js setAccent), so the Settings
    // picker and any other caller keep the rest of the blob.
    appState.prefs.accent = setAccent(value, { storage: localStorage });
  } else {
    try {
      localStorage.setItem(PREFS_KEY, JSON.stringify(appState.prefs));
    } catch (_) {
      // ignore storage errors
    }
  }
  applyPref(name);
}

export function applyAllAppearancePrefs() {
  for (const key of Object.keys(APPEARANCE_DEFAULTS)) {
    applyPref(key);
  }
}

export function resetAppearancePrefs() {
  for (const [key, value] of Object.entries(APPEARANCE_DEFAULTS)) {
    setPref(key, value);
  }
}

export function applyPref(name) {
  if (name === "theme") {
    applyTheme(pref("theme"));
    if (pref("accent") === "custom") {
      applyAccent("custom", { customHex: pref("customAccent") });
    }
    syncThemeToggle();
    // Settings owns the full System / Light / Dark control; it must show the
    // rail toggle's pick, whichever control made it.
    hooks.settingsPainted?.();
  }
  if (name === "surface") applyAppearanceAttr("surface", pref("surface"), SURFACE_MODES, DEFAULT_SURFACE);
  if (name === "contrast") applyAppearanceAttr("contrast", pref("contrast"), CONTRAST_MODES, DEFAULT_CONTRAST);
  if (name === "accent" || name === "customAccent") {
    applyAccent(pref("accent"), { customHex: pref("customAccent") });
    hooks.settingsPainted?.();
  }
  // The fitted highlights (theme.js / ui-tints.js) follow every colour pick.
  if (["theme", "surface", "contrast", "accent", "customAccent"].includes(name)) applyGradeTones(document.documentElement);
  if (name === "boardTheme" || name === "customBoardLight" || name === "customBoardDark") {
    applyBoardTheme(pref("boardTheme"), {
      customLight: pref("customBoardLight"),
      customDark: pref("customBoardDark"),
    });
  }
  if (name === "arrowOpacity") {
    applyArrowOpacity(pref("arrowOpacity"));
    applyBoardTheme(pref("boardTheme"), {
      customLight: pref("customBoardLight"),
      customDark: pref("customBoardDark"),
    });
  }
  if (name === "boardFrame") applyAppearanceAttr("boardFrame", pref("boardFrame"), BOARD_FRAME_MODES, DEFAULT_BOARD_FRAME);
  if (name === "boardRadius") applyAppearanceAttr("boardRadius", pref("boardRadius"), BOARD_RADIUS_MODES, DEFAULT_BOARD_RADIUS);
  if (name === "uiFont") applyAppearanceAttr("uiFont", pref("uiFont"), UI_FONT_MODES, DEFAULT_UI_FONT);
  if (name === "fontScale") applyAppearanceAttr("fontScale", pref("fontScale"), FONT_SCALE_MODES, DEFAULT_FONT_SCALE);
  if (name === "density") applyAppearanceAttr("density", pref("density"), DENSITY_MODES, DEFAULT_DENSITY);
  if (name === "radius") applyAppearanceAttr("radius", pref("radius"), RADIUS_MODES, DEFAULT_RADIUS);
  if (name === "motion") applyAppearanceAttr("motion", pref("motion"), MOTION_MODES, DEFAULT_MOTION);
  if (name === "coordinates") {
    Object.values(boards).forEach((b) => b && b.applyCoordinates && b.applyCoordinates());
  }
  if (name === "legalMoves" || name === "lastMoveHighlight" || name === "moveBadges") {
    Object.values(boards).forEach((b) => b && b._updateClasses && b._updateClasses());
  }
  if (name === "branchArrows" || name === "markStyle") {
    Object.values(boards).forEach((b) => b && b._renderArrows && b._renderArrows());
  }
  if (name === "bestArrow" && !pref("bestArrow")) {
    Object.values(boards).forEach((b) => {
      if (b && b.setEngineArrow) b.setEngineArrow(null);
      if (b && b.setBetterArrow) b.setBetterArrow(null);
    });
  }
  // Build repaints its inspector when the Maia gate changes; it owns the
  // decision (the coverage tab is the only one that reads this pref).
  hooks.prefApplied?.(name);
}

// Rail (and phone More sheet) theme toggle: flips the effective theme (an
// explicit light/dark choice). Settings keeps the full System / Light / Dark control.
export function syncThemeToggle() {
  const btn = document.getElementById("theme-toggle");
  if (!btn) return;
  const dark = document.documentElement.dataset.theme === "dark";
  const label = dark ? "Switch to light theme" : "Switch to dark theme";
  btn.title = label;
  btn.setAttribute("aria-label", label);
}

export function toggleTheme() {
  const dark = document.documentElement.dataset.theme === "dark";
  setPref("theme", dark ? "light" : "dark");
  hooks.settingsPainted?.();
}

// ---- Maia3 strength resolution ---------------------------------------------------
// A pinned Settings value wins; otherwise AUTO matches the player's own Lichess
// rating (public profile, cached locally for a day); otherwise the model default.
// Personalizes the coach's human-feel reads and the Build → Generate default.
const MAIA_FALLBACK_RATING = 1500; // mirrors engine/maia3-provider DEFAULT_RATING
const MAIA_AUTO_CACHE_KEY = "prepforge.maia_auto_rating";
const MAIA_AUTO_TTL_MS = 24 * 60 * 60 * 1000;

export function effectiveMaiaRating() {
  if (Number.isFinite(appState.maiaRatingPinned)) return appState.maiaRatingPinned;
  if (!appState.signedIn && Number.isFinite(pref("maiaRating"))) return pref("maiaRating");
  if (Number.isFinite(appState.maiaAutoRating)) return appState.maiaAutoRating;
  return MAIA_FALLBACK_RATING;
}

// False while the player's own strength may still arrive: the settings, or the
// linked Lichess profile, have not been read.
export function maiaRatingKnown() {
  return Boolean(settingsState.settings)
    && (Number.isFinite(appState.maiaRatingPinned) || Number.isFinite(appState.maiaAutoRating) || !appState.lichessUsername);
}

// ---- Stockfish depth resolution -------------------------------------------------
// Settings is the single source of truth for how deep each browser-Stockfish search
// runs — the PER-POSITION search depth, NOT the Build tree's ply depth. Every local
// Stockfish consumer (Engine widget, Position coach, Build → Generate, Coverage
// complete) reads this so the slider in Settings actually steers them. Mirrors the
// Settings slider clamp (1-30) and falls back to 16 when unset.
const STOCKFISH_FALLBACK_DEPTH = 16;
export const STOCKFISH_MIN_DEPTH = 1;
export const STOCKFISH_MAX_DEPTH = 30;

export function effectiveStockfishDepth() {
  const raw = appState.signedIn ? Number(settingsState.settings?.stockfish_depth) : pref("stockfishDepth");
  const depth = Number.isFinite(raw) ? raw : STOCKFISH_FALLBACK_DEPTH;
  return Math.max(STOCKFISH_MIN_DEPTH, Math.min(STOCKFISH_MAX_DEPTH, Math.round(depth)));
}

// The strength picked before this browser had a session goes with the new one.
// Best-effort: a miss leaves the server's defaults, which Settings shows.
export async function saveDeviceStrength(postJson) {
  const depth = pref("stockfishDepth"), rating = pref("maiaRating");
  const patch = { ...(Number.isFinite(depth) && { stockfish_depth: depth }), ...(Number.isFinite(rating) && { maia_rating: rating }) };
  if (!Object.keys(patch).length) return;
  // Handed over once: the next person to sign up here starts from the defaults.
  await postJson("/api/settings", patch).then(() => {
    setPref("stockfishDepth", null);
    setPref("maiaRating", null);
  }).catch(() => {});
}

// Which engines run is one person's choice, kept on the device: another account
// signing in here starts from the defaults.
export function claimEnginePrefs(accountId) {
  const owner = pref("engineOwner");
  if (!appState.prefs || owner === accountId) return;
  if (owner) for (const name of ["engineBuild", "engineAnalyze", "maiaAnalysis"]) setPref(name, DEFAULT_PREFS[name]);
  setPref("engineOwner", accountId);
}

// Best-effort: resolve the player's strength from the linked Lichess account's public
// profile (CORS-open, no token, one tiny GET a day thanks to the cache). Uses the
// most-played live perf so a blitz player gets their blitz number, not a provisional
// classical one. Failure just leaves AUTO at the fallback — never throws.
export async function refreshAutoMaiaRating() {
  const username = appState.lichessUsername;
  if (!username) {
    appState.maiaAutoRating = null;
    return;
  }
  try {
    const cached = JSON.parse(localStorage.getItem(MAIA_AUTO_CACHE_KEY) || "null");
    if (cached && cached.username === username && Date.now() - cached.at < MAIA_AUTO_TTL_MS) {
      appState.maiaAutoRating = cached.rating;
      hooks.strengthPainted?.();
      return;
    }
  } catch (_) { /* corrupt cache — refetch */ }
  try {
    // In line with the page's other Lichess reads, which asks for one at a time.
    const profile = await queueLichess(() => fetchLichessProfile(username, { signal: AbortSignal.timeout(10_000) }));
    if (!Number.isFinite(profile.maiaRating)) return;
    appState.maiaAutoRating = profile.maiaRating;
    try {
      localStorage.setItem(
        MAIA_AUTO_CACHE_KEY,
        JSON.stringify({ username, rating: profile.maiaRating, at: Date.now() }),
      );
    } catch (_) { /* storage full — fine, refetch next time */ }
    hooks.strengthPainted?.();
  } catch (_) { /* offline or blocked — AUTO falls back silently */ }
}
