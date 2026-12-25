// What the first screens' drawings share: a clock that stops while nobody can
// see it, and shapes drawn as a brush would leave them.

const NS = "http://www.w3.org/2000/svg";
export const TAU = Math.PI * 2;
export const lerp = (a, b, k) => a + (b - a) * k;
export const inOut = (k) => (k < 0.5 ? 4 * k ** 3 : 1 - (2 - 2 * k) ** 3 / 2);
export const out = (k) => 1 - (1 - k) ** 3;
export const back = (k) => 1 + 2.4 * (k - 1) ** 3 + 1.4 * (k - 1) ** 2;
export const stillMotion = () => globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches || document.documentElement.dataset.motion === "reduce";

// A number on a spring: set `to` and every `step` takes `at` closer. It can be
// sent elsewhere at any moment without a jolt. A step says whether it has come
// to rest. Critical drag is 2√pull; less than that swings past.
export function createSpring(start, pull, drag) {
  const spring = {
    at: start, to: start, speed: 0, pull, drag,
    step(ms) {
      if (stillMotion()) {
        spring.at = spring.to;
        spring.speed = 0;
        return true;
      }
      for (let left = Math.min(64, ms); left > 0; left -= 4) {
        const s = Math.min(4, left) / 1000;
        spring.speed += ((spring.to - spring.at) * spring.pull - spring.speed * spring.drag) * s;
        spring.at += spring.speed * s;
      }
      if (Math.abs(spring.to - spring.at) > 0.005 || Math.abs(spring.speed) > 0.1) return false;
      spring.at = spring.to;
      spring.speed = 0;
      return true;
    },
  };
  return spring;
}

export function svgEl(name, attributes = {}, parent = null) {
  const el = document.createElementNS(NS, name);
  for (const [key, value] of Object.entries(attributes)) el.setAttribute(key, value);
  parent?.append(el);
  return el;
}

export function createClock(host) {
  const jobs = new Set();
  let now = 0, last = 0, raf = 0, seen = false;
  const frame = (at) => {
    now += Math.min(250, Math.max(0, at - last));
    last = at;
    for (const job of [...jobs]) job(now);
    raf = seen && jobs.size ? requestAnimationFrame(frame) : 0;
  };
  const wake = () => {
    if (raf || !seen || !jobs.size) return;
    last = performance.now();
    raf = requestAnimationFrame(frame);
  };
  new IntersectionObserver((entries) => {
    seen = entries.at(-1).isIntersecting;
    if (!seen) { cancelAnimationFrame(raf); raf = 0; }
    wake();
  }).observe(host);
  // Runs until step returns false, or the returned function is called.
  const every = (step) => {
    const job = (at) => { if (step(at) === false) jobs.delete(job); };
    jobs.add(job);
    wake();
    return () => jobs.delete(job);
  };
  // Rejects with the signal's reason once the signal aborts.
  const tween = (ms, step = () => {}, { ease = inOut, signal } = {}) => new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    let start = null;
    every((at) => {
      if (signal?.aborted) { reject(signal.reason); return false; }
      start ??= at;
      const k = stillMotion() ? 1 : Math.min(1, (at - start) / ms);
      step(ease(k), k);
      if (k < 1) return true;
      resolve();
      return false;
    });
  });
  return { every, tween, wait: (ms, signal) => tween(ms, undefined, { signal }) };
}

const at = (n) => n.toFixed(3);
const outline = (points) => points.map(([x, y], i) => `${i ? "L" : "M"}${at(x)} ${at(y)}`).join("");

// A stroke through points whose width follows `width(k)`, as one filled shape.
export function ribbon(points, width) {
  if (points.length < 2) return "";
  const left = [], right = [];
  points.forEach(([x, y], i) => {
    const [ax, ay] = points[Math.max(0, i - 1)], [bx, by] = points[Math.min(points.length - 1, i + 1)];
    const long = Math.hypot(bx - ax, by - ay) || 1, half = width(i / (points.length - 1)) / 2;
    left.push([x - (by - ay) / long * half, y + (bx - ax) / long * half]);
    right.unshift([x + (by - ay) / long * half, y - (bx - ax) / long * half]);
  });
  return `${outline([...left, ...right])}Z`;
}

// Points along the curve from a to b whose middle is pulled `bow` to one side.
export function curve(a, b, bow = 0, steps = 16, upto = 1) {
  const cx = (a.x + b.x) / 2 - (b.y - a.y) * bow, cy = (a.y + b.y) / 2 + (b.x - a.x) * bow;
  return Array.from({ length: steps + 1 }, (_, i) => {
    const k = (i / steps) * upto, j = 1 - k;
    return [j * j * a.x + 2 * j * k * cx + k * k * b.x, j * j * a.y + 2 * j * k * cy + k * k * b.y];
  });
}
