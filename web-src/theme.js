import { pickBoardArrowColors } from "./board-arrow-colors.js";
import { gradeSquareTones } from "./board-grade-colors.js";
import { applyTints } from "./ui-tints.js";

export const THEME_MODES = Object.freeze(["system", "light", "dark"]);

export const DEFAULT_ACCENT = "blue";
export const DEFAULT_BOARD_THEME = "sheet";
export const DEFAULT_SURFACE = "paper";
export const DEFAULT_CONTRAST = "normal";
export const DEFAULT_UI_FONT = "geist";
export const DEFAULT_FONT_SCALE = "md";
export const DEFAULT_DENSITY = "default";
export const DEFAULT_RADIUS = "default";
export const DEFAULT_BOARD_FRAME = "thin";
export const DEFAULT_BOARD_RADIUS = "subtle";
export const DEFAULT_MOTION = "system";
export const DEFAULT_CUSTOM_ACCENT = "#2859d9";
export const DEFAULT_CUSTOM_BOARD_LIGHT = "#e8e4dc";
export const DEFAULT_CUSTOM_BOARD_DARK = "#7c8c9e";
export const DEFAULT_ARROW_OPACITY = 68;

// The accent presets. Blue is the default and carries no override in
// styles.css; every named preset has a `:root[data-accent="…"]` block
// (light) and a dark counterpart, each measured to 4.5:1. "custom" derives
// contrast-safe tokens on <html> from the user's picked hex colour.
export const ACCENT_MODES = Object.freeze([DEFAULT_ACCENT, "amber", "orange", "emerald", "rose", "violet", "teal", "custom"]);

// The board's square colours. Slate is the default and carries no override;
// every named preset has a `:root[data-board="…"]` block in styles.css.
export const BOARD_MODES = Object.freeze([DEFAULT_BOARD_THEME, "wood", "classic", "green", "walnut", "marble", "dusk", "rosewood", "ocean", "custom"]);

export const SURFACE_MODES = Object.freeze([DEFAULT_SURFACE, "pure", "slate", "sepia", "forest"]);
export const CONTRAST_MODES = Object.freeze([DEFAULT_CONTRAST, "high"]);
export const UI_FONT_MODES = Object.freeze([DEFAULT_UI_FONT, "system", "serif", "mono"]);
export const FONT_SCALE_MODES = Object.freeze(["sm", DEFAULT_FONT_SCALE, "lg", "xl"]);
export const DENSITY_MODES = Object.freeze(["compact", DEFAULT_DENSITY, "comfortable"]);
export const RADIUS_MODES = Object.freeze(["sharp", DEFAULT_RADIUS, "rounded"]);
export const BOARD_FRAME_MODES = Object.freeze(["none", DEFAULT_BOARD_FRAME, "thick"]);
export const BOARD_RADIUS_MODES = Object.freeze(["square", DEFAULT_BOARD_RADIUS, "rounded"]);
export const MOTION_MODES = Object.freeze([DEFAULT_MOTION, "normal", "reduce"]);

// The persisted color theme, kept in the shared prefs blob. Writing the blob
// rewrites every other pref as well, so a first paint reads it without writing
// (a never-written blob is the defaults, not an edit), while a user choice
// stores the pick. Read-modify-write keeps the prefs that outlive a reset.
export const PREFS_KEY = "prepforge.prefs";

export function readStoredTheme(storage = globalThis.localStorage) {
  return normalizeTheme(readStoredPrefs(storage).theme);
}

export function readStoredPrefs(storage = globalThis.localStorage) {
  try {
    return JSON.parse(storage?.getItem(PREFS_KEY) || "{}") || {};
  } catch (_) {
    return {};
  }
}

// The stored blob is read, not the in-memory prefs, so one pref write keeps
// every other pref that outlives a reset.
export function storeTheme(value, storage = globalThis.localStorage) {
  const theme = normalizeTheme(value);
  try {
    storage.setItem(PREFS_KEY, JSON.stringify({ ...readStoredPrefs(storage), theme }));
  } catch (_) {
    /* storage unavailable: the theme still applies for this session */
  }
  return theme;
}

export function normalizeTheme(value) {
  return THEME_MODES.includes(value) ? value : "system";
}

export function normalizeAccent(value) {
  return ACCENT_MODES.includes(value) ? value : DEFAULT_ACCENT;
}

export function readStoredAccent(storage = globalThis.localStorage) {
  return normalizeAccent(readStoredPrefs(storage).accent);
}

export function systemPrefersDark(matchMedia = globalThis.matchMedia) {
  try {
    return typeof matchMedia === "function" && !!matchMedia("(prefers-color-scheme: dark)").matches;
  } catch (_) {
    return false;
  }
}

export function effectiveTheme(value, matchMedia = globalThis.matchMedia) {
  const theme = normalizeTheme(value);
  return theme === "system" ? (systemPrefersDark(matchMedia) ? "dark" : "light") : theme;
}


const GRADE_TOKEN_OF = Object.freeze({
  good: "--good",
  great: "--great",
  brilliant: "--brilliant",
  inaccuracy: "--inaccuracy",
  mistake: "--warn",
  blunder: "--danger",
  missed: "--missed",
});

function fallbackReadStyles(el) {
  return globalThis.getComputedStyle?.(el) || { getPropertyValue: () => "" };
}

// WebKit can run the app module before its stylesheet applies (WebKit bug
// 261655), so the squares read empty at boot. The page's load event waits for
// every stylesheet: run again then.
function whenStylesheetsLoad(run) {
  if (globalThis.document?.readyState === "complete") return;
  globalThis.addEventListener?.("load", run, { once: true });
}

// Derive the two opaque last-move square tones for every semantic grade from
// the active board and theme. No accent token participates in this calculation.
export function applyGradeTones(root, readStyles = fallbackReadStyles) {
  const styles = readStyles(root);
  applyTints(root, styles);
  const light = (styles.getPropertyValue("--square-light") || "").trim();
  const dark = (styles.getPropertyValue("--square-dark") || "").trim();
  const hex = (value) => /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(value);
  const clear = (group) => {
    root.style.removeProperty?.(`--grade-${group}-light`);
    root.style.removeProperty?.(`--grade-${group}-dark`);
  };
  if (!hex(light) || !hex(dark)) {
    for (const group of Object.keys(GRADE_TOKEN_OF)) clear(group);
    return false;
  }
  let wrote = false;
  for (const [group, token] of Object.entries(GRADE_TOKEN_OF)) {
    const ink = (styles.getPropertyValue(token) || "").trim();
    if (!hex(ink)) {
      clear(group);
      continue;
    }
    const tones = gradeSquareTones(light, dark, ink);
    root.style.setProperty(`--grade-${group}-light`, tones.light);
    root.style.setProperty(`--grade-${group}-dark`, tones.dark);
    wrote = true;
  }
  return wrote;
}

// Undoes the current "system" subscription, if any.
let unfollowSystem = null;

export function applyTheme(value, { root = document.documentElement, matchMedia = globalThis.matchMedia, readStyles = fallbackReadStyles } = {}) {
  const theme = normalizeTheme(value);
  unfollowSystem?.();
  unfollowSystem = null;
  root.dataset.theme = effectiveTheme(theme, matchMedia);
  root.style.colorScheme = theme === "system" ? "light dark" : root.dataset.theme;
  applyGradeTones(root, readStyles);
  if (theme === "system") {
    try {
      const media = matchMedia("(prefers-color-scheme: dark)");
      const update = (event) => {
        root.dataset.theme = event.matches ? "dark" : "light";
        applyGradeTones(root, readStyles);
      };
      media.addEventListener("change", update);
      unfollowSystem = () => media.removeEventListener("change", update);
    } catch (_) {
      /* no matchMedia: stay on the resolved theme */
    }
  }
  return theme;
}

const CUSTOM_ACCENT_VARS = [
  "--accent",
  "--accent-soft",
  "--accent-line",
  "--accent-strong",
  "--accent-text",
  "--accent-ink",
];
const CUSTOM_BOARD_VARS = [
  "--square-light",
  "--square-dark",
  "--coord-on-light",
  "--coord-on-dark",
  "--board-frame",
];

export function normalizeHex(value, fallback) {
  if (typeof value !== "string") return fallback;
  const trimmed = value.trim();
  if (/^#[0-9a-f]{6}$/i.test(trimmed)) return trimmed.toLowerCase();
  if (/^#[0-9a-f]{3}$/i.test(trimmed)) {
    const [, r, g, b] = trimmed;
    return `#${r}${r}${g}${g}${b}${b}`.toLowerCase();
  }
  return fallback;
}

function hexToRgb(hex) {
  const n = normalizeHex(hex, "#000000").slice(1);
  return [parseInt(n.slice(0, 2), 16), parseInt(n.slice(2, 4), 16), parseInt(n.slice(4, 6), 16)];
}

function rgbToHex([r, g, b]) {
  const clamp = (v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0");
  return `#${clamp(r)}${clamp(g)}${clamp(b)}`;
}

function mixHex(a, b, t) {
  const [r1, g1, b1] = hexToRgb(a);
  const [r2, g2, b2] = hexToRgb(b);
  return rgbToHex([r1 * (1 - t) + r2 * t, g1 * (1 - t) + g2 * t, b1 * (1 - t) + b2 * t]);
}

function relLuminance(hex) {
  const f = (c) => {
    const v = c / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  const [r, g, b] = hexToRgb(hex);
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}

function contrastRatio(a, b) {
  const x = relLuminance(a);
  const y = relLuminance(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

// Shift `hex` toward `target` just enough to clear `minRatio` against `bg`.
function ensureContrast(hex, bg, target, minRatio = 4.5) {
  if (contrastRatio(hex, bg) >= minRatio) return hex;
  for (let step = 1; step <= 20; step += 1) {
    const candidate = mixHex(hex, target, step / 20);
    if (contrastRatio(candidate, bg) >= minRatio) return candidate;
  }
  return target;
}

export function deriveCustomAccentTokens(rawHex, dark = false) {
  const base = normalizeHex(rawHex, DEFAULT_CUSTOM_ACCENT);
  const ink = contrastRatio("#ffffff", base) >= contrastRatio("#111111", base) ? "#ffffff" : "#111111";
  if (dark) {
    const accent = ensureContrast(base, "#181715", "#ffffff", 4.5);
    const accentInk = contrastRatio("#ffffff", accent) >= contrastRatio("#111111", accent) ? "#ffffff" : "#111111";
    const strong = mixHex(accent, "#ffffff", 0.25);
    return {
      "--accent": accent,
      "--accent-soft": mixHex(base, "#181715", 0.78),
      "--accent-line": mixHex(base, "#181715", 0.56),
      "--accent-strong": strong,
      "--accent-text": ensureContrast(strong, "#181715", "#ffffff", 4.5),
      "--accent-ink": accentInk,
    };
  }
  const strong = ensureContrast(mixHex(base, "#000000", 0.16), "#f4f2ee", "#000000", 4.5);
  return {
    "--accent": base,
    "--accent-soft": mixHex(base, "#ffffff", 0.88),
    "--accent-line": mixHex(base, "#ffffff", 0.65),
    "--accent-strong": strong,
    "--accent-text": strong,
    "--accent-ink": ink,
  };
}

export function deriveCustomBoardTokens(rawLight, rawDark) {
  const light = normalizeHex(rawLight, DEFAULT_CUSTOM_BOARD_LIGHT);
  const dark = normalizeHex(rawDark, DEFAULT_CUSTOM_BOARD_DARK);
  const coordLight = contrastRatio("#1c1a17", light) >= contrastRatio("#ffffff", light)
    ? ensureContrast(mixHex(dark, "#111111", 0.45), light, "#111111", 4.5)
    : ensureContrast(mixHex(dark, "#ffffff", 0.45), light, "#ffffff", 4.5);
  const coordDark = contrastRatio("#111111", dark) >= contrastRatio("#ffffff", dark)
    ? ensureContrast(mixHex(light, "#111111", 0.55), dark, "#111111", 4.5)
    : ensureContrast(mixHex(light, "#ffffff", 0.55), dark, "#ffffff", 4.5);
  return {
    "--square-light": light,
    "--square-dark": dark,
    "--coord-on-light": coordLight,
    "--coord-on-dark": coordDark,
    "--board-frame": mixHex(dark, "#141414", 0.35),
  };
}

// Applies the accent preset the same way the theme is applied: one attribute
// on <html>, read by the `:root[data-accent="…"]` blocks in styles.css.
export function applyAccent(value, { root = document.documentElement, customHex = DEFAULT_CUSTOM_ACCENT } = {}) {
  const accent = normalizeAccent(value);
  for (const prop of CUSTOM_ACCENT_VARS) root.style?.removeProperty?.(prop);
  if (accent === DEFAULT_ACCENT) {
    delete root.dataset.accent;
  } else if (accent === "custom") {
    root.dataset.accent = "custom";
    const dark = root.dataset.theme === "dark";
    for (const [prop, color] of Object.entries(deriveCustomAccentTokens(customHex, dark))) {
      root.style?.setProperty?.(prop, color);
    }
  } else {
    root.dataset.accent = accent;
  }
  return accent;
}

// Board colours: one attribute on <html>, like the accent. Unknown names fall
// back to the default, so a hand-edited pref cannot leave the board unpainted.
export function applyBoardTheme(
  value,
  {
    root = document.documentElement,
    readStyles = fallbackReadStyles,
    customLight = DEFAULT_CUSTOM_BOARD_LIGHT,
    customDark = DEFAULT_CUSTOM_BOARD_DARK,
    whenStyled = whenStylesheetsLoad,
  } = {},
) {
  const board = BOARD_MODES.includes(value) ? value : DEFAULT_BOARD_THEME;
  for (const prop of CUSTOM_BOARD_VARS) root.style?.removeProperty?.(prop);
  if (board === DEFAULT_BOARD_THEME) {
    delete root.dataset.board;
  } else if (board === "custom") {
    root.dataset.board = "custom";
    for (const [prop, color] of Object.entries(deriveCustomBoardTokens(customLight, customDark))) {
      root.style?.setProperty?.(prop, color);
    }
  } else {
    root.dataset.board = board;
  }
  const styles = readStyles(root);
  const light = (board === "custom" ? normalizeHex(customLight, DEFAULT_CUSTOM_BOARD_LIGHT) : (styles.getPropertyValue("--square-light") || "").trim());
  const dark = (board === "custom" ? normalizeHex(customDark, DEFAULT_CUSTOM_BOARD_DARK) : (styles.getPropertyValue("--square-dark") || "").trim());
  if (!light || !dark) {
    whenStyled(() => applyBoardTheme(value, { root, readStyles, customLight, customDark, whenStyled: () => {} }));
    return board;
  }
  const alpha = Number.parseFloat(styles.getPropertyValue("--board-arrow-opacity"));
  for (const [role, color] of Object.entries(pickBoardArrowColors(light, dark, Number.isFinite(alpha) ? alpha : 0.68))) {
    root.style.setProperty(`--arrow-${role}`, color);
  }
  applyGradeTones(root, readStyles);
  return board;
}

export function applyAppearanceAttr(datasetKey, value, allowed, defaultValue, { root = document.documentElement } = {}) {
  const next = allowed.includes(value) ? value : defaultValue;
  if (next === defaultValue) delete root.dataset[datasetKey];
  else root.dataset[datasetKey] = next;
  return next;
}

export function applyArrowOpacity(pct, { root = document.documentElement } = {}) {
  const clamped = Math.max(35, Math.min(95, Number.isFinite(Number(pct)) ? Math.round(Number(pct)) : DEFAULT_ARROW_OPACITY));
  if (clamped === DEFAULT_ARROW_OPACITY) root.style?.removeProperty?.("--board-arrow-opacity");
  else root.style?.setProperty?.("--board-arrow-opacity", (clamped / 100).toFixed(2));
  return clamped;
}

// The one call the Settings picker makes next round: setAccent("orange").
// Writes the pref (through the shared blob, so the theme and every other pref
// survive) and applies it. The storage and root are injectable for tests.
export function setAccent(value, { storage = globalThis.localStorage, root } = {}) {
  const accent = normalizeAccent(value);
  try {
    storage.setItem(PREFS_KEY, JSON.stringify({ ...readStoredPrefs(storage), accent }));
  } catch (_) {
    /* storage unavailable: the accent still applies for this session */
  }
  return root ? applyAccent(accent, { root }) : applyAccent(accent);
}
