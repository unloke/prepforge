// How a man acts out what a move does to it: small movements over and over, each
// kind its own, so that the reason can be seen. A pose is { x, y, turn, tall },
// in squares and degrees, for a man at `spot`; `ms` runs from the moment the
// pressure reaches it and `far` says how strongly it feels it.

const TAU = Math.PI * 2;
const smooth = (k) => { const c = Math.max(0, Math.min(1, k)); return c * c * (3 - 2 * c); };
// Rises between a and b, falls between c and d.
const hump = (k, a, b, c, d) => smooth((k - a) / (b - a)) * (1 - smooth((k - c) / (d - c)));
const unit = (a, b) => { const x = b.x - a.x, y = b.y - a.y, long = Math.hypot(x, y) || 1; return { x: x / long, y: y / long, long }; };
const still = { x: 0, y: 0, turn: 0, tall: 0 };
const along = (way, much, more = {}) => ({ ...still, x: way.x * much, y: way.y * much, ...more });
const side = (n) => (n < -0.01 ? -1 : 1);

// It tries for a square, meets something there, and comes back.
const bump = (spot, goal, ms, far, reach, every = 1500) => {
  const k = (ms % every) / every, way = unit(spot, goal), go = hump(k, 0.02, 0.2, 0.26, 0.5), hit = hump(k, 0.18, 0.22, 0.24, 0.42);
  return along(way, Math.min(reach, way.long * 0.6) * go * far, { turn: side(way.x) * (9 * go - 24 * hit) * far, tall: -0.2 * hit * far });
};

// Each kind of pressure: the man it bears on, those tied to it, and White's own
// where it takes part. `cast` holds the spots: { by, on, ties, square }.
export const ACTS = {
  // Attacked: it leans away, and its guard comes closer.
  hit: {
    on: (spot, ms, far, { by }) => { const away = unit(by, spot), k = 0.65 + 0.35 * Math.sin(ms / 260); return along(away, 0.24 * k * far, { turn: side(away.x) * 17 * k * far + Math.sin(ms / 34) * 2.4 * far, tall: -0.1 * far }); },
    ties: (spot, ms, far, { on }) => along(unit(spot, on[0]), 0.3 * (0.6 + 0.4 * Math.sin(ms / 260)) * far, { turn: side(on[0].x - spot.x) * 8 * far }),
  },
  // Pinned: it makes to leave, and is pulled back to the man behind it.
  pin: {
    on: (spot, ms, far, { by }) => { const line = unit(by, spot), k = (ms % 1500) / 1500, flip = Math.abs(line.x) > 0.3 && Math.abs(line.y) > 0.3 ? -side(line.x * line.y) : 1, go = hump(k, 0.05, 0.32, 0.36, 0.44), snap = hump(k, 0.4, 0.46, 0.48, 0.7); return { x: (-line.y * flip * 0.46 * go + line.x * 0.12 * snap) * far, y: (line.x * flip * 0.46 * go + line.y * 0.12 * snap) * far, turn: (14 * go - 20 * snap) * far, tall: (0.08 * go - 0.16 * snap) * far }; },
    ties: (spot, ms, far, { by }) => { const k = (ms % 1500) / 1500, snap = hump(k, 0.4, 0.46, 0.48, 0.7); return along(unit(by, spot), 0.12 * snap * far, { turn: Math.sin(ms / 30) * 5 * snap * far, tall: -0.14 * snap * far }); },
    bound: true,
  },
  // Two attacked at once: now the one starts, now the other.
  fork: {
    on: (spot, ms, far, { by }, i) => { const away = unit(by, spot), k = Math.max(0, Math.sin((ms / 1100) * TAU + i * Math.PI)); return along(away, (0.08 + 0.26 * k) * far, { y: away.y * (0.08 + 0.26 * k) * far - 0.16 * k * far, turn: side(away.x) * (6 + 16 * k) * far + Math.sin(ms / 30) * 3 * far }); },
  },
  // A square is no longer to be had, or something is there: it bumps against it.
  shut: { on: (spot, ms, far, { square }) => bump(spot, square, ms, far, 0.62) },
  spoil: { on: (spot, ms, far, { square }) => bump(spot, square, ms, far, 0.55, 1700) },
  block: { on: (spot, ms, far, { square }) => bump(spot, square, ms, far, 0.3, 1100) },
  // The king is looked in on: it ducks, and the men beside it close the gap.
  king: {
    on: (spot, ms, far, { by }) => { const away = unit(by, spot), k = 0.75 + 0.25 * Math.sin(ms / 240); return along(away, 0.1 * k * far, { y: 0.06 * k * far, turn: Math.sin(ms / 40) * 4 * far, tall: -0.28 * k * far }); },
    ties: (spot, ms, far, { square, on }) => { const goal = square.x === on[0].x && square.y === on[0].y ? on[0] : square, way = unit(spot, goal), k = 0.7 + 0.3 * Math.sin(ms / 240); return along(way, 0.3 * k * far, { turn: side(way.x) * 9 * k * far }); },
  },
  // One man with two to hold: it is drawn to the one, then to the other.
  torn: {
    on: (spot, ms, far, { ties }) => { const k = Math.sin((ms / 1300) * TAU), way = unit(spot, ties[k > 0 ? 0 : 1] || ties[0]), much = Math.abs(k) ** 0.7; return along(way, 0.34 * much * far, { turn: side(way.x) * 18 * much * far, tall: 0.12 * much * far }); },
    ties: (spot, ms, far, _, i) => { const k = Math.max(0, -Math.sin((ms / 1300) * TAU + i * Math.PI)); return { ...still, turn: Math.sin(ms / 32) * 6 * k * far, tall: -0.12 * k * far }; },
    bound: true,
  },
  // Two pawns push against each other.
  clash: {
    on: (spot, ms, far, { by }) => { const k = Math.sin(ms / 300), way = unit(spot, by); return along(way, (0.2 + 0.09 * k) * far, { turn: side(way.x) * (9 + 5 * k) * far + Math.sin(ms / 26) * 1.6 * far, tall: -0.05 * far }); },
    by: (spot, ms, far, { on }) => { const k = Math.sin(ms / 300), way = unit(spot, on[0]); return along(way, (0.16 - 0.09 * k) * far, { turn: side(way.x) * (8 - 5 * k) * far + Math.sin(ms / 27) * 1.6 * far }); },
  },
  // Something will come at it next: it turns to look, and edges off.
  loom: { on: (spot, ms, far, { square }) => { const away = unit(square, spot), k = (ms % 1900) / 1900, look = hump(k, 0, 0.16, 0.4, 0.55), off = hump(k, 0.42, 0.58, 0.8, 1); return along(away, (0.2 * off - 0.1 * look) * far, { turn: side(away.x) * (12 * off - 15 * look) * far, tall: 0.1 * look * far }); } },
};
