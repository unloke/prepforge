import { hexLab, hexSample } from "./board-arrow-colors.js";
import { gradeSquareTones } from "./board-grade-colors.js";

// Two highlights are fitted to whatever the user has picked, instead of being
// fixed colours that only suit the default theme:
//   --here / --here-ink   the current move in every list: the accent's hue,
//                         one clear step off the panel, its ink at 7:1.
//   --last-move-light/-dark  the board's last-move wash: a hue kept away from
//                         the accent and from both squares, so it never
//                         reads as a selection or as the board itself.

function labToRgb([L, a, b]) {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.2914855480 * b) ** 3;
  const lin = [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s,
  ];
  return lin.map((v) => (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055));
}

const inGamut = (rgb) => rgb.every((v) => v >= -0.0005 && v <= 1.0005);
const toHex = (rgb) => `#${rgb.map((v) => Math.round(Math.max(0, Math.min(1, v)) * 255).toString(16).padStart(2, "0")).join("")}`;

// The most saturated in-gamut colour at this lightness and hue, up to `chroma`.
function lch(L, chroma, hue) {
  for (let c = chroma; c >= 0; c -= 0.0025) {
    const rgb = labToRgb([L, c * Math.cos(hue), c * Math.sin(hue)]);
    if (inGamut(rgb)) return toHex(rgb);
  }
  return toHex(labToRgb([L, 0, 0]));
}

const contrast = (x, y) => {
  const [a, b] = [hexSample(x).y, hexSample(y).y];
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
};

export function pickHereTint(groundHex, accentHex, dark) {
  const ground = hexLab(groundHex);
  const accent = hexLab(accentHex);
  const hue = Math.atan2(accent[2], accent[1]);
  const accentChroma = Math.hypot(accent[1], accent[2]);
  // A step the eye catches on a moving list: wider on dark grounds, where
  // the same lightness difference reads smaller.
  const L = Math.max(0.2, Math.min(0.95, ground[0] + (dark ? 0.15 : -0.085)));
  const bg = lch(L, Math.min(accentChroma, dark ? 0.085 : 0.05), hue);
  const inkChroma = Math.min(accentChroma, dark ? 0.1 : 0.16);
  let ink = dark ? "#ffffff" : "#000000";
  for (let i = 0; i <= 40; i += 1) {
    const candidate = lch(dark ? 0.82 + i * 0.0045 : 0.5 - i * 0.0075, inkChroma, hue);
    if (contrast(candidate, bg) >= 7) { ink = candidate; break; }
  }
  return { bg, ink };
}

const HUE_DEG = (lab) => ((Math.atan2(lab[2], lab[1]) * 180) / Math.PI + 360) % 360;
const hueGap = (x, y) => { const d = Math.abs(x - y) % 360; return Math.min(d, 360 - d); };

// Warm first: yellow is what players expect; the others take over when the
// accent or the board already owns that hue.
const LAST_MOVE_INKS = ["#e8c33a", "#cdd447", "#f2a23c", "#4cc4c4", "#c98cf2"];

export function pickLastMoveTones(lightHex, darkHex, accentHex) {
  const accent = hexLab(accentHex);
  const squares = [hexLab(lightHex), hexLab(darkHex)];
  let best = null;
  LAST_MOVE_INKS.forEach((ink, index) => {
    let tones;
    try { tones = gradeSquareTones(lightHex, darkHex, ink); } catch { return; }
    const lab = hexLab(ink);
    const hue = HUE_DEG(lab);
    let cost = index * 0.15;
    if (Math.hypot(accent[1], accent[2]) > 0.04) cost += Math.max(0, 1 - hueGap(hue, HUE_DEG(accent)) / 45) * 2;
    for (const sq of squares) {
      const weight = Math.min(1, Math.hypot(sq[1], sq[2]) / 0.05);
      cost += weight * Math.max(0, 1 - hueGap(hue, HUE_DEG(sq)) / 30) * 0.8;
    }
    if (!best || cost < best.cost) best = { cost, tones };
  });
  return best?.tones || null;
}

const hex = (value) => /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(value);

export function applyTints(root, styles) {
  const read = (name) => (styles.getPropertyValue(name) || "").trim();
  const panel = read("--panel");
  const accent = read("--accent");
  if (hex(panel) && hex(accent)) {
    const { bg, ink } = pickHereTint(panel, accent, root.dataset?.theme === "dark");
    root.style.setProperty("--here", bg);
    root.style.setProperty("--here-ink", ink);
  }
  const light = read("--square-light");
  const dark = read("--square-dark");
  const tones = hex(light) && hex(dark) && hex(accent) ? pickLastMoveTones(light, dark, accent) : null;
  if (tones) {
    root.style.setProperty("--last-move-light", tones.light);
    root.style.setProperty("--last-move-dark", tones.dark);
  }
}
