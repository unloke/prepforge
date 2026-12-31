// Settings Appearance area: theme, surface tone, contrast, accent preset/custom,
// board colours/custom, frame, corners, arrow opacity, typography, density,
// corner radius, motion override, and preset copy/import/reset.
// Every choice applies at once; no standing explanations.

import {
  ACCENT_MODES,
  BOARD_FRAME_MODES,
  BOARD_MODES,
  BOARD_RADIUS_MODES,
  CONTRAST_MODES,
  DEFAULT_ARROW_OPACITY,
  DEFAULT_BOARD_THEME,
  DEFAULT_CUSTOM_ACCENT,
  DEFAULT_CUSTOM_BOARD_DARK,
  DEFAULT_CUSTOM_BOARD_LIGHT,
  DEFAULT_SURFACE,
  DENSITY_MODES,
  MOTION_MODES,
  RADIUS_MODES,
  SURFACE_MODES,
  THEME_MODES,
  UI_FONT_MODES,
  normalizeHex,
} from "../theme.js";
import { APPEARANCE_DEFAULTS, resetAppearancePrefs } from "../core/prefs.js";
import { html } from "../html.js";
import { buildArrowPath } from "../board-arrows.js";
import { inkArrow, inkRing } from "../board/ink.js";
import { PIECE_SETS, setPieceStyle } from "../board/ui.js";
import { appState } from "../core/state.js";
import { showUndoToast } from "../undo.js";

const ACCENT_LABELS = {
  blue: "Blue",
  amber: "Amber",
  orange: "Orange",
  emerald: "Emerald",
  rose: "Rose",
  violet: "Violet",
  teal: "Teal",
  custom: "Custom",
};

const BOARD_LABELS = {
  sheet: "Sheet",
  wood: "Wood",
  classic: "Classic",
  green: "Green",
  walnut: "Walnut",
  marble: "Marble",
  dusk: "Dusk",
  rosewood: "Rosewood",
  ocean: "Ocean",
  custom: "Custom",
};

const SURFACE_LABELS = {
  paper: "Paper",
  pure: "Pure",
  slate: "Slate",
  sepia: "Sepia",
  forest: "Forest",
};

const SEG_BINDINGS = [
  ["settings-contrast-seg", "contrast"],
  ["settings-board-frame-seg", "boardFrame"],
  ["settings-board-radius-seg", "boardRadius"],
  ["settings-mark-style-seg", "markStyle"],
  ["settings-ui-font-seg", "uiFont"],
  ["settings-density-seg", "density"],
  ["settings-radius-seg", "radius"],
  ["settings-motion-seg", "motion"],
];

// What a pasted preset may hold. Anything else would leave its control with
// nothing chosen, so it is left out; a preset with nothing usable is no preset.
const hex = (value) => /^#[0-9a-f]{6}$/i.test(value);
const oneOf = (modes) => (value) => modes.includes(value);
const PRESET_VALUES = {
  theme: oneOf(THEME_MODES), surface: oneOf(SURFACE_MODES), contrast: oneOf(CONTRAST_MODES), accent: oneOf(ACCENT_MODES),
  customAccent: hex, boardTheme: oneOf(BOARD_MODES), customBoardLight: hex, customBoardDark: hex,
  boardFrame: oneOf(BOARD_FRAME_MODES), boardRadius: oneOf(BOARD_RADIUS_MODES),
  arrowOpacity: (value) => Number.isInteger(value) && value >= 35 && value <= 95,
  markStyle: oneOf(["ink", "plain"]), uiFont: oneOf(UI_FONT_MODES), density: oneOf(DENSITY_MODES),
  radius: oneOf(RADIUS_MODES), motion: oneOf(MOTION_MODES), pieceStyle: (value) => Object.hasOwn(PIECE_SETS, value),
};
export function readPreset(raw) {
  let parsed;
  try { parsed = JSON.parse(raw); } catch { return null; }
  const entries = Object.entries(parsed || {}).filter(([key, value]) => Object.hasOwn(PRESET_VALUES, key) && PRESET_VALUES[key](value));
  return entries.length ? Object.fromEntries(entries) : null;
}

export function createAppearanceSection({ pref, setPref, setStatus = () => {} }) {
  let bound = false;

  function renderTheme() {
    const themeSeg = document.getElementById("settings-theme-seg");
    if (!themeSeg) return;

    const current = String(pref("theme") || "system");
    themeSeg.querySelectorAll(".seg-btn").forEach((btn) => {
      const isActive = btn.dataset.themeValue === current;
      btn.classList.toggle("is-active", isActive);
      btn.setAttribute("aria-pressed", String(isActive));
    });

    const nativeSelect = document.getElementById("settings-theme");
    if (nativeSelect) nativeSelect.value = current;
  }

  function renderSegmentedControls() {
    for (const [id, key] of SEG_BINDINGS) {
      const seg = document.getElementById(id);
      if (!seg) continue;
      const current = String(pref(key) ?? APPEARANCE_DEFAULTS[key]);
      seg.querySelectorAll(".seg-btn").forEach((btn) => {
        const active = btn.dataset.prefValue === current;
        btn.classList.toggle("is-active", active);
        btn.setAttribute("aria-pressed", String(active));
      });
    }
  }

  function renderSurfacePresets() {
    const container = document.getElementById("settings-surface-pickers");
    if (!container) return;

    const current = pref("surface") || DEFAULT_SURFACE;
    container.innerHTML = "";

    SURFACE_MODES.forEach((surface) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "surface-swatch";
      btn.dataset.surface = surface;
      btn.setAttribute("aria-pressed", String(surface === current));

      const chip = document.createElement("span");
      chip.className = "surface-chip";
      chip.setAttribute("aria-hidden", "true");
      btn.append(chip, SURFACE_LABELS[surface] || surface);
      btn.addEventListener("click", () => {
        setPref("surface", surface);
        renderSurfacePresets();
      });
      container.append(btn);
    });
  }

  function renderAccentPresets() {
    const container = document.getElementById("settings-accent-pickers");
    if (!container) return;

    const current = pref("accent");
    const customHex = normalizeHex(pref("customAccent"), DEFAULT_CUSTOM_ACCENT);
    container.innerHTML = "";

    ACCENT_MODES.forEach((accent) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "accent-swatch";
      btn.dataset.accent = accent;
      btn.setAttribute("aria-pressed", String(accent === current));
      if (accent === "custom") btn.style.setProperty("--swatch", customHex);

      const dot = document.createElement("span");
      dot.className = "accent-dot";
      btn.append(dot, ACCENT_LABELS[accent] || accent);
      btn.addEventListener("click", () => {
        setPref("accent", accent);
        renderAccentPresets();
      });
      container.append(btn);
    });

    const customRow = document.getElementById("settings-custom-accent-row");
    const colorInput = document.getElementById("settings-custom-accent");
    const hexOut = document.getElementById("settings-custom-accent-hex");
    if (customRow) customRow.hidden = current !== "custom";
    if (colorInput) colorInput.value = customHex;
    if (hexOut) hexOut.textContent = customHex;
  }

  function renderBoardColors() {
    const container = document.getElementById("settings-board-colors");
    if (!container) return;

    const current = pref("boardTheme") || DEFAULT_BOARD_THEME;
    const customLight = normalizeHex(pref("customBoardLight"), DEFAULT_CUSTOM_BOARD_LIGHT);
    const customDark = normalizeHex(pref("customBoardDark"), DEFAULT_CUSTOM_BOARD_DARK);
    container.innerHTML = "";

    BOARD_MODES.forEach((board) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "board-color-swatch";
      btn.dataset.board = board;
      btn.setAttribute("aria-pressed", String(board === current));
      if (board === "custom") {
        btn.style.setProperty("--square-light", customLight);
        btn.style.setProperty("--square-dark", customDark);
      }

      const mini = document.createElement("span");
      mini.className = "board-mini";
      for (const tone of ["light", "dark", "dark", "light"]) {
        const square = document.createElement("span");
        square.className = `board-square ${tone}`;
        mini.append(square);
      }
      btn.append(mini, BOARD_LABELS[board] || board);
      btn.addEventListener("click", () => {
        setPref("boardTheme", board);
        renderBoardColors();
      });
      container.append(btn);
    });

    const customRow = document.getElementById("settings-custom-board-row");
    const lightInput = document.getElementById("settings-custom-board-light");
    const darkInput = document.getElementById("settings-custom-board-dark");
    if (customRow) customRow.hidden = current !== "custom";
    if (lightInput) lightInput.value = customLight;
    if (darkInput) darkInput.value = customDark;
  }

  function renderArrowOpacity() {
    const slider = document.getElementById("settings-arrow-opacity");
    const out = document.getElementById("settings-arrow-opacity-readout");
    const val = Number.isFinite(Number(pref("arrowOpacity")))
      ? Number(pref("arrowOpacity"))
      : DEFAULT_ARROW_OPACITY;
    if (slider) slider.value = String(val);
    if (out) out.textContent = `${val}%`;
  }

  function renderAll() {
    renderTheme();
    renderSurfacePresets();
    renderAccentPresets();
    renderBoardColors();
    renderArrowOpacity();
    renderSegmentedControls();
  }

  function exportPreset() {
    const out = { pieceStyle: appState.pieceStyle || "berlin" };
    for (const key of Object.keys(APPEARANCE_DEFAULTS)) {
      out[key] = pref(key);
    }
    return JSON.stringify(out);
  }

  function importPreset(raw) {
    const preset = readPreset(raw);
    if (!preset) {
      setStatus("That is not an appearance preset.", { severity: "error" });
      return false;
    }
    for (const key of Object.keys(APPEARANCE_DEFAULTS)) {
      if (preset[key] !== undefined) setPref(key, preset[key]);
    }
    if (preset.pieceStyle) setPieceStyle(preset.pieceStyle);
    renderAll();
    setStatus("Appearance preset applied.", { severity: "success" });
    return true;
  }

  function bind() {
    if (bound) return;
    bound = true;

    const themeSeg = document.getElementById("settings-theme-seg");
    themeSeg?.querySelectorAll(".seg-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        setPref("theme", btn.dataset.themeValue);
        renderTheme();
      });
    });

    // Each mark style shows its own ring and arrow.
    const ring = { x: 7, y: 8 }, arrow = [{ x: 17, y: 8 }, { x: 39, y: 8 }];
    for (const svg of document.querySelectorAll("#settings-mark-style-seg .mark-sample")) {
      svg.innerHTML = svg.parentElement.dataset.prefValue === "ink"
        ? html`<path d="${inkRing(ring)}${inkArrow({ from: arrow[0], to: arrow[1] })}"/>`
        : html`<circle cx="${ring.x}" cy="${ring.y}" r="5.4"/><path d="${buildArrowPath(arrow[0], arrow[1], "user")}"/>`;
    }

    for (const [id, key] of SEG_BINDINGS) {
      document.getElementById(id)?.querySelectorAll(".seg-btn").forEach((btn) => {
        btn.addEventListener("click", () => {
          setPref(key, btn.dataset.prefValue);
          renderSegmentedControls();
        });
      });
    }

    const customAccent = document.getElementById("settings-custom-accent");
    customAccent?.addEventListener("input", () => {
      const hex = normalizeHex(customAccent.value, DEFAULT_CUSTOM_ACCENT);
      setPref("customAccent", hex);
      if (pref("accent") !== "custom") setPref("accent", "custom");
      renderAccentPresets();
    });

    const customLight = document.getElementById("settings-custom-board-light");
    customLight?.addEventListener("input", () => {
      setPref("customBoardLight", normalizeHex(customLight.value, DEFAULT_CUSTOM_BOARD_LIGHT));
      if (pref("boardTheme") !== "custom") setPref("boardTheme", "custom");
      renderBoardColors();
    });

    const customDark = document.getElementById("settings-custom-board-dark");
    customDark?.addEventListener("input", () => {
      setPref("customBoardDark", normalizeHex(customDark.value, DEFAULT_CUSTOM_BOARD_DARK));
      if (pref("boardTheme") !== "custom") setPref("boardTheme", "custom");
      renderBoardColors();
    });

    const arrowSlider = document.getElementById("settings-arrow-opacity");
    arrowSlider?.addEventListener("input", () => {
      const val = Number(arrowSlider.value);
      setPref("arrowOpacity", val);
      const out = document.getElementById("settings-arrow-opacity-readout");
      if (out) out.textContent = `${val}%`;
    });

    const copyBtn = document.getElementById("settings-appearance-copy");
    copyBtn?.addEventListener("click", async () => {
      const json = exportPreset();
      try {
        await navigator.clipboard.writeText(json);
        setStatus("Appearance preset copied.", { severity: "success" });
      } catch {
        globalThis.prompt?.("Copy appearance preset:", json);
      }
    });

    const importBtn = document.getElementById("settings-appearance-import");
    importBtn?.addEventListener("click", () => {
      const raw = globalThis.prompt?.("Paste appearance preset JSON:");
      if (raw) importPreset(raw);
    });

    const resetBtn = document.getElementById("settings-appearance-reset");
    resetBtn?.addEventListener("click", () => {
      const before = exportPreset();
      resetAppearancePrefs();
      setPieceStyle("berlin");
      renderAll();
      showUndoToast({ title: "Appearance reset", message: "", onUndo: () => importPreset(before), onCommit: () => {} });
    });
  }

  return {
    render: renderAll,
    bind,
  };
}
