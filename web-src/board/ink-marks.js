import { DEFAULT_BRUSH, eventBrushCode, parseArrowToken, parseCircleToken, squareCenter } from "../board-arrows.js";
import { createClock, createSpring, lerp, out, stillMotion, svgEl } from "../views/shared/stage.js";
import { follow } from "./follow.js";
import { RING, inkArrow, inkRing, isHop, rimOf } from "./ink.js";
import { createCoat, createPalette, reachOf } from "./ink-palette.js";

// The player's marks while they move. Pressing charges a ring; pulled off its
// square it is a sprung wire that leans to the middle of the square it is over
// and swings into place when let go. While Ctrl is down and the pointer rests,
// the palette is open: over a drop the mark takes its color, off it the color
// runs back, and letting go of either button there keeps it. One stroke lives
// from the press until it rests, so nothing is ever swapped for a new shape.
// The board keeps the rules and draws every mark that is at rest.

const CHARGE_MS = 420, UNCHARGE_MS = 150, REST_MS = 110, NEAR = 19;
const gap = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const same = (a, b) => gap(a, b) < 0.01;

export function createInkMarks(board) {
  const clock = createClock(board.board);
  const layer = svgEl("svg", { class: "annotations ink-live", viewBox: "0 0 100 100", "aria-hidden": "true" });
  const bench = svgEl("svg", { class: "annotations ink-bench", viewBox: "0 0 100 100", "aria-hidden": "true" });
  board.overlay.after(layer, bench);
  const moving = new Map(); // key -> stop, for marks this layer draws instead of the board
  let pull = null;

  const read = (token) => {
    const { from, to, square, brush } = parseArrowToken(token) || parseCircleToken(token), center = (name) => squareCenter(name, board.orientation);
    return { key: from ? from + to : square, ink: brush, from: from && center(from), to: center(to || square) };
  };
  const spotOf = ({ clientX, clientY }) => {
    const box = board.board.getBoundingClientRect();
    return { x: ((clientX - box.left) / box.width) * 100, y: ((clientY - box.top) / box.height) * 100 };
  };
  // An arrow with others on its line has a lane beside them.
  const laneOf = (mark, lanes = board.userLanes) => {
    const { from = mark.from, to = mark.to, scale = 1, short = 0 } = (mark.from && lanes?.get(mark.key)) || {};
    return { from, to, scale, short };
  };
  const run = (step) => {
    let last = null;
    clock.every((now) => {
      const passed = now - (last ?? now);
      last = now;
      return step(passed);
    });
  };

  // A mark as something physical: its ends, its bend and its size are springs.
  function createStroke(ink, home, tip = home) {
    const group = svgEl("g", {}, layer), coat = createCoat(group, ink), soft = (value) => createSpring(value, 420, 41);
    const s = {
      fx: soft(home.x), fy: soft(home.y), tx: createSpring(tip.x, 900, 54), ty: createSpring(tip.y, 900, 54),
      bow: createSpring(0, 280, 15), elbow: createSpring(0, 520, 34), scale: soft(1), short: soft(0), pop: createSpring(1, 420, 24),
    };
    const stroke = {
      group, coat, home, s, charge: 0,
      send(from, to, more = {}) {
        Object.assign(s.fx, { to: from.x }); Object.assign(s.fy, { to: from.y });
        Object.assign(s.tx, { to: to.x }); Object.assign(s.ty, { to: to.y });
        for (const [name, value] of Object.entries(more)) s[name].to = value;
      },
      // Lands with a little swing.
      loosen() { for (const spring of [s.tx, s.ty]) Object.assign(spring, { pull: 420, drag: 25 }); },
      step(passed) {
        const still = Object.values(s).map((spring) => spring.step(passed)).every(Boolean);
        s.bow.at = Math.max(-0.24, Math.min(0.24, s.bow.at));
        const from = { x: s.fx.at, y: s.fy.at }, to = { x: s.tx.at, y: s.ty.at };
        const ring = stroke.charge > 0 ? inkRing(home, out(stroke.charge)) : "";
        const wire = gap(from, to) > 1.2 ? inkArrow({ from, to, bow: s.bow.at, elbow: s.elbow.at, scale: s.scale.at, short: s.short.at }) : "";
        group.setAttribute("transform", s.pop.at === 1 ? "" : `translate(${home.x} ${home.y}) scale(${s.pop.at}) translate(${-home.x} ${-home.y})`);
        return coat.paint([ring, wire], passed) && still;
      },
    };
    return stroke;
  }

  // Draws one mark until `step` says it rests, then hands it back to the board.
  function take(key, stroke, step) {
    moving.get(key)?.();
    let live = true;
    const stop = () => { live = false; stroke.group.remove(); if (moving.get(key) === stop) moving.delete(key); };
    moving.set(key, stop);
    run((passed) => {
      if (!live) return false;
      if (!step(passed)) return true;
      stop();
      board._renderArrows();
      return false;
    });
  }

  function land(mark, stroke = createStroke(mark.ink, mark.from || mark.to)) {
    const elbow = mark.from && isHop(mark) ? 1 : 0, whole = stroke.charge >= 1;
    if (stroke.coat.ink !== mark.ink) stroke.coat.pour(mark.ink, mark.to, 90);
    stroke.coat.keep();
    stroke.group.setAttribute("class", "");
    stroke.group.style.opacity = "";
    stroke.loosen();
    take(mark.key, stroke, (passed) => {
      const { from, to, scale, short } = laneOf(mark);
      if (mark.from) stroke.send(from, to, { elbow, scale, short });
      stroke.charge = mark.from ? Math.max(0, stroke.charge - passed / UNCHARGE_MS) : stillMotion() ? 1 : Math.min(1, stroke.charge + passed / (CHARGE_MS * 0.6));
      if (!mark.from && !whole && stroke.charge === 1 && !stroke.popped) {
        stroke.popped = true;
        stroke.s.pop.speed = stillMotion() ? 0 : 2.4;
      }
      return stroke.step(passed) && (mark.from ? !stroke.charge : stroke.charge === 1);
    });
  }
  // A mark at rest that gets another color, or has to move over for another arrow.
  function restIn(mark, lane, ink = mark.ink) {
    const stroke = createStroke(ink, mark.from ? lane.from : mark.to, mark.from ? lane.to : mark.to), { s } = stroke;
    if (mark.from) for (const [spring, value] of [[s.elbow, isHop(mark) ? 1 : 0], [s.scale, lane.scale], [s.short, lane.short]]) spring.at = spring.to = value;
    else stroke.charge = 1;
    return stroke;
  }
  function dye(mark, was) {
    const stroke = restIn(mark, laneOf(mark), was), at = mark.from ? mark.to : rimOf(mark.to, 0);
    stroke.coat.pour(mark.ink, at, reachOf(at, mark.from || mark.to));
    land(mark, stroke);
  }
  // Taken back, it goes the way it came.
  function windUp(mark) {
    moving.get(mark.key)?.();
    const { from, to, scale, short } = laneOf(mark), coat = createCoat(layer, mark.ink), long = from && gap(from, to) * (isHop(mark) ? 1.35 : 1);
    const seen = getComputedStyle(board.overlay).opacity / getComputedStyle(layer).opacity || 1; // marks may have faded already
    void clock.tween(from ? 200 + 1.4 * long : 260, (k) => {
      coat.fade(seen);
      coat.paint([from ? inkArrow({ from, to, elbow: isHop(mark) ? 1 : 0, scale, short: lerp(short, long, k) }) : inkRing(to, 1 - k)], 0);
    }).then(coat.remove);
  }
  // Let go where it means nothing, it springs back to where it began.
  function retreat(stroke) {
    stroke.group.style.opacity = 0;
    stroke.send(stroke.home, stroke.home, { elbow: 0 });
    run((passed) => {
      stroke.charge = Math.max(0, stroke.charge - passed / UNCHARGE_MS);
      if (!stroke.step(passed) && !stillMotion()) return true;
      stroke.group.remove();
      return false;
    });
  }

  // ----- The press ------------------------------------------------------------

  const inDrop = (spot) => pull?.palette?.under(spot)?.ink.toUpperCase() || null;
  const waits = (spot) => !!pull?.palette && gap(pull.palette.at, spot) < NEAR;
  function shut() {
    if (!pull.palette) return;
    pull.palette.close();
    pull.palette = null;
    pull.rest = 0;
  }
  // Ends the press and gives back its stroke.
  function release() {
    if (!pull) return null;
    const { stroke, off } = pull;
    shut();
    off();
    pull = null;
    return stroke;
  }

  function begin(event) {
    const left = release();
    if (left) retreat(left);
    const { orig, brush } = board.annotationDraft, home = squareCenter(orig, board.orientation), stroke = createStroke(brush, home), { s } = stroke;
    stroke.group.setAttribute("class", "is-held");
    const mine = pull = { stroke, home, spot: spotOf(event), ctrl: event.ctrlKey, keys: event, picked: null, palette: null, goal: home, rest: 0 };
    const redraft = () => board._redraft(board._draftAt(mine.keys));
    const track = (e) => {
      const next = spotOf(e), { spot } = mine, long = gap(home, next) || 1;
      if (gap(spot, next) > 0.35) mine.rest = 0;
      if (!waits(next) && board.annotationDraft?.dest !== orig) {
        // The part that follows the pointer does so at once; swung sideways, the wire lags.
        for (const [axis, spring] of [["x", s.tx], ["y", s.ty]]) spring.at += (next[axis] - spot[axis]) / 2;
        s.bow.speed -= (((next.x - spot.x) * (home.y - next.y) + (next.y - spot.y) * (next.x - home.x)) / long / 12.5) * 5;
      }
      Object.assign(mine, { spot: next, keys: e, ctrl: e.ctrlKey });
    };
    const key = (e) => {
      if (e.key !== "Control" || e.repeat) return;
      const { clientX, clientY } = mine.keys, { altKey, metaKey } = e;
      mine.ctrl = e.type === "keydown";
      mine.keys = { clientX, clientY, altKey, metaKey, ctrlKey: mine.ctrl };
      if (!mine.ctrl) {
        mine.picked = inDrop(mine.spot) || mine.picked;
        if (mine.picked === stroke.coat.ink) stroke.coat.keep();
        shut();
      }
      redraft();
    };
    mine.off = follow({ pointermove: track, keydown: key, keyup: key });
    run((passed) => {
      if (pull !== mine) return false;
      const draft = board.annotationDraft;
      if (!draft) { retreat(release()); return false; }
      const away = draft.dest !== orig;
      mine.rest += passed;
      if (mine.palette && !waits(mine.spot)) { shut(); redraft(); }
      if (mine.ctrl && !mine.palette && draft.dest && (mine.rest > REST_MS || stillMotion())) {
        mine.palette = Object.assign(createPalette(clock, bench, mine.spot), { dest: draft.dest });
      }
      if (!mine.palette) {
        const { x, y } = mine.spot, middle = draft.dest && squareCenter(draft.dest, board.orientation);
        mine.goal = !away ? home : middle ? { x: (x + middle.x) / 2, y: (y + middle.y) / 2 } : mine.spot;
        stroke.send(home, mine.goal, { elbow: away && middle && isHop({ from: home, to: middle }) ? 1 : 0 });
      } else {
        mine.palette.over(inDrop(mine.spot)?.toLowerCase() || null);
        if (draft.brush !== board._draftAt(mine.keys).brush) redraft();
      }
      stroke.charge = stillMotion() ? Number(!away) : Math.max(0, Math.min(1, stroke.charge + passed / (away ? -UNCHARGE_MS : CHARGE_MS)));
      // The ink runs in from the side of its drop, and back out the same way.
      const { brush: ink, dest } = board.annotationDraft;
      if (ink !== stroke.coat.ink) {
        const { x, y } = mine.spot, far = gap(home, mine.spot) || 1, at = away ? mine.goal : { x: home.x + ((x - home.x) / far) * RING, y: home.y + ((y - home.y) / far) * RING };
        stroke.coat.pour(ink, at, reachOf(at, home, mine.goal));
      }
      stroke.step(passed);
      // Off the board it will be dropped; over its like, the board shows that one leaving.
      const twin = (away ? board.arrows : [...board.highlights]).includes(ink + (away ? orig + dest : orig));
      stroke.group.style.opacity = !dest ? 0.35 : twin && !mine.palette ? 0 : 1;
      return true;
    });
  }

  return {
    begin,
    get moving() { return new Set(moving.keys()); },
    // The color of a press: Alt and Cmd have their own, Ctrl asks the palette.
    // Not Shift: with it, Firefox opens its own menu and no page can stop it.
    brush: (event) => (event.altKey || event.metaKey ? eventBrushCode(event, { isMac: board._isMac }) : inDrop(spotOf(event)) || pull?.picked || DEFAULT_BRUSH),
    // The square a mark stays on while its color is chosen.
    dest: (event) => (waits(spotOf(event)) ? pull.palette.dest : undefined),
    // The player changed the marks: play what became of each one.
    changed(before, after) {
      const was = new Map(before.map(read).map((mark) => [mark.key, mark])), now = new Map(after.map(read).map((mark) => [mark.key, mark]));
      let held = release();
      for (const [key, mark] of was) if (!now.has(key)) windUp(mark);
      for (const [key, mark] of now) {
        const old = was.get(key);
        if (old?.ink === mark.ink) continue;
        if (held && same(held.home, mark.from || mark.to)) {
          land(mark, held);
          held = null;
        } else if (old) dye(mark, old.ink);
        else land(mark);
      }
      held?.group.remove();
    },
    // Arrows that share a line make room for each other; true if one is on its way.
    reflow(before) {
      let any = false;
      for (const [key, lane] of board.userLanes || []) {
        const old = before?.get(key);
        if (!old || moving.has(key) || stillMotion() || (same(old.from, lane.from) && same(old.to, lane.to) && old.scale === lane.scale && old.short === lane.short) || gap(old.from, lane.from) > 9) continue;
        const mark = read(board.arrows.find((token) => token.endsWith(key)));
        land(mark, restIn(mark, old));
        any = true;
      }
      return any;
    },
    // Marks that are gone from the board have nothing left to play.
    keep(tokens) {
      const keys = new Set(tokens.map((token) => read(token).key));
      for (const [key, stop] of [...moving]) if (!keys.has(key)) stop();
    },
  };
}
