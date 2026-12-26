import { storedSession } from "./controllers/session-store.js";
import { wasDeleted } from "./core/account-deletion.js";
import { shapePrefix } from "./account-keys.js";

// A loading page draws the boxes it had when it last settled, so nothing moves
// when the data lands. The boxes are read off the real page after each load:
// there is no second copy of the markup to keep in step. Letters become one
// of three of like width and digits "0", and no attribute that names a record is kept.
const KEEP = /^(class|style|type|viewBox|hidden|data-(count|lit|kind|tone))$/;
const PASSING = /^(is-(enter|selected|current|active|added)|on-path)$/;
const BOARD = ".position-thumbnail, .scout-miniboard, .chessboard";
const MOST = 500; // elements in one region: more than any screen shows

const letter = (c) => (c > "⺀" ? "口" : /[fijlrtI]/.test(c) ? "i" : /[mwMW]/.test(c) ? "m" : "n");
const mask = (text) => text.replace(/\s+/g, " ").replace(/\p{L}/gu, letter).replace(/\p{N}/gu, "0");

function read(node, left) {
  if (node.nodeType === 3) return node.data.trim() ? mask(node.data) : null;
  if (node.nodeType !== 1 || left.n-- <= 0) return null;
  if (node.getBoundingClientRect().top > innerHeight * 1.5) return null;
  const board = node.matches(BOARD);
  const attrs = [...node.attributes].filter((a) => KEEP.test(a.name)).map((a) => [a.name, a.name === "class"
    ? [...node.classList].filter((c) => !PASSING.test(c)).concat(board ? "skeleton-board" : []).join(" ") : a.value]);
  const svg = node.localName === "svg";
  return [node.localName, attrs, board || svg ? [] : [...node.childNodes].map((child) => read(child, left)).filter(Boolean)];
}

function build(shape) {
  if (typeof shape === "string") {
    const text = document.createElement("span");
    text.className = "skeleton-text";
    text.textContent = shape;
    return text;
  }
  const [name, attrs, children] = shape;
  const node = name === "svg" ? document.createElementNS("http://www.w3.org/2000/svg", name) : document.createElement(name);
  for (const [key, value] of attrs) node.setAttribute(key, value);
  if (children.length && children.every((child) => typeof child === "string")) {
    node.textContent = children.join("");
    node.classList.add("skeleton-text");
  } else node.append(...children.map(build));
  return node;
}

const keyOf = (name) => { const id = storedSession()?.id; return id && !wasDeleted(id) ? shapePrefix(id) + name : null; };

// `ids` are the regions a load fills. A button only comes and goes.
export function rememberShape(name, ids) {
  (globalThis.requestIdleCallback || setTimeout)(() => {
    const key = keyOf(name), shape = {};
    if (!key) return;
    for (const id of ids) {
      const host = document.getElementById(id);
      // Left for another page before it settled: keep the last good shape.
      if (!host?.checkVisibility || !(host.closest(".view") || host).checkVisibility() || host.querySelector(".is-skeleton, :scope > [role=alert]")) return;
      const left = { n: MOST };
      shape[id] = [host.hidden, host.localName === "button" || host.hidden ? [] : [...host.childNodes].map((node) => read(node, left)).filter(Boolean)];
    }
    try { localStorage.setItem(key, JSON.stringify(shape)); } catch { /* private mode or quota */ }
  });
}

export function readShape(name) {
  try { return JSON.parse(localStorage.getItem(keyOf(name) || "") || "null"); } catch { return null; }
}

// False when this device has not seen the page settle yet. `suffix` draws into
// a stand-in beside the region instead.
export function paintShape(name, ids, suffix = "") {
  const shape = readShape(name);
  if (!shape || !ids.some(id => shape[id])) return false;
  for (const id of ids) {
    const host = document.getElementById(id + suffix);
    if (!host || !shape[id]) continue;
    const [hidden, nodes] = shape[id];
    host.hidden = hidden;
    if (host.localName === "button") continue;
    host.replaceChildren(...nodes.map((node) => {
      const el = build(node);
      el.classList.add("is-skeleton");
      el.setAttribute("aria-hidden", "true");
      el.inert = true;
      return el;
    }));
    host.dataset.skeleton = "1";
  }
  return true;
}
