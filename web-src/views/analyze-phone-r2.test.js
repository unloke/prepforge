// Analyze on a phone, round 2 (composition): the board, a one-line move strip
// under it, the open pane, 44px pane tabs and the thumb bar. The grading switch
// leaves the coach's head row (the review bar's line there) for the engine
// pane's head on a phone, and comes back on a wider screen.
import { afterEach, describe, expect, it } from "vitest";
import { cssSource } from "../test-styles-source.js";

const css = cssSource("views/analyze-chart.css");
const phoneR2 = css.slice(css.indexOf("/* ---- Phone, round 2: composition"));

// A small element tree: enough of the DOM for installAnalyzePanes.
class El {
  constructor(id = "", cls = "") {
    this.id = id;
    this.classList = new Set(cls.split(" ").filter(Boolean));
    this.children = [];
    this.parentElement = null;
    this.dataset = {};
    this.attrs = {};
    this.listeners = {};
  }
  add(...kids) {
    for (const k of kids) {
      k.parentElement?.children.splice(k.parentElement.children.indexOf(k), 1);
      k.parentElement = this;
      this.children.push(k);
    }
    return this;
  }
  append(...kids) { this.add(...kids); }
  before(...nodes) {
    const p = this.parentElement;
    for (const n of nodes) {
      n.parentElement?.children.splice(n.parentElement.children.indexOf(n), 1);
      n.parentElement = p;
      p.children.splice(p.children.indexOf(this), 0, n);
    }
  }
  after(node) {
    const p = this.parentElement;
    node.parentElement?.children.splice(node.parentElement.children.indexOf(node), 1);
    node.parentElement = p;
    p.children.splice(p.children.indexOf(this) + 1, 0, node);
  }
  get previousElementSibling() { const s = this.parentElement?.children; return s ? s[s.indexOf(this) - 1] || null : null; }
  all() { return this.children.flatMap((c) => [c, ...c.all()]); }
  matches(sel) { return sel.startsWith("#") ? this.id === sel.slice(1) : sel.startsWith(".") ? this.classList.has(sel.slice(1)) : sel === "[data-toggle-summary]" ? this.attrs["data-toggle-summary"] !== undefined : sel === "[role=tab]" && this.attrs.role === "tab"; }
  querySelector(sel) { const last = sel.split(" ").pop(); return this.all().find((e) => e.matches(last)) || null; }
  querySelectorAll(sel) { return this.all().filter((e) => e.matches(sel)); }
  contains(node) { return node === this || this.all().includes(node); }
  getAttribute(k) { return this.attrs[k]; }
  setAttribute(k, v) { this.attrs[k] = v; }
  addEventListener(type, fn) { this.listeners[type] = fn; }
}

function analyzeView() {
  const view = new El("view-analyze");
  const boardArea = new El("", "board-area").add(new El("", "board-bar"));
  const tabs = new El("analyze-tabs");
  for (const p of ["coach", "engine", "report"]) { const t = new El(`an-tab-${p}`); t.attrs.role = "tab"; t.dataset.pane = p; tabs.add(t); }
  const label = new El("explain-engine-label");
  const toggle = new El("explain-engine-toggle");
  const actions = new El("analyze-actions");
  const coach = new El("analysis-explain").add(new El("", "cc-head").add(label, toggle, actions));
  const engineHead = new El("", "an-pane-head").add(new El("open-engine-widget"));
  const engine = new El("analysis-engine-pane").add(engineHead);
  const main = new El("analyze-main").add(coach, new El("analysis-eval-card"), new El("analyze-panes").add(tabs, engine));
  view.add(boardArea, main);
  return { view, label, toggle, actions, engineHead };
}

function install(phone, desktop = { value: false }) {
  const dom = analyzeView();
  const listeners = [];
  globalThis.document = { getElementById: (id) => (dom.view.id === id ? dom.view : dom.view.all().find((e) => e.id === id) || null), querySelector: (sel) => dom.view.querySelector(sel) };
  globalThis.window = { matchMedia: (q) => ({ get matches() { return q === "(min-width: 1180px)" ? desktop.value : phone.value && q === "(max-width: 760px) and (orientation: portrait), (max-width: 760px) and (min-height: 521px)"; }, addEventListener: (_, fn) => listeners.push(fn) }) };
  globalThis.localStorage = { getItem: () => null, setItem: () => {} };
  return { dom, relayout: () => listeners.forEach((fn) => fn()) };
}

afterEach(() => {
  delete globalThis.document;
  delete globalThis.window;
  delete globalThis.localStorage;
});

describe("Analyze phone, round 2", () => {
  it("uses the Report tab as disclosure and enables folding only in the wide layout", async () => {
    const { installAnalyzePanes } = await import("./analyze-panes.js");
    const desktop = { value: false };
    const { dom } = install({ value: true }, desktop);
    const tabs = dom.view.querySelector("#analyze-tabs");
    tabs.offsetParent = dom.view;
    const summary = new El();
    summary.attrs["data-toggle-summary"] = "";
    const report = new El("analysis-summary").add(summary);
    dom.view.add(report);
    const panes = installAnalyzePanes();
    panes.select("report");
    expect(report.dataset.open).toBe("true");
    expect(summary.disabled).toBe(true);
    expect(summary.attrs["aria-expanded"]).toBe("true");
    tabs.offsetParent = null;
    panes.syncReport();
    expect(summary.disabled).toBe(false);
    desktop.value = true;
    panes.syncReport();
    expect(summary.disabled).toBe(true);
    expect(report.dataset.open).toBe("true");
    desktop.value = false;
    // A freshly rendered summary must regain the tab's disclosure state too.
    report.dataset.open = "false";
    tabs.offsetParent = dom.view;
    panes.syncReport();
    expect(report.dataset.open).toBe("true");
  });

  it("moves the grading switch to the engine pane's head on a phone and back on a wider screen", async () => {
    const { installAnalyzePanes } = await import("./analyze-panes.js");
    const phone = { value: true };
    const { dom, relayout } = install(phone);
    installAnalyzePanes();
    expect(dom.engineHead.children.map((c) => c.id)).toEqual(["open-engine-widget", "explain-engine-label", "explain-engine-toggle"]);
    phone.value = false;
    relayout();
    expect(dom.actions.parentElement.children.map((c) => c.id)).toEqual(["explain-engine-label", "explain-engine-toggle", "analyze-actions"]);
    expect(dom.engineHead.contains(dom.toggle)).toBe(false);
  });

  it("shows the game as a one-line move strip under the board, not a tab", () => {
    expect(phoneR2).toMatch(/#view-analyze:has\(#analysis-results:not\(\[hidden\]\)\) \.an-panes \{ display: contents; \}/);
    expect(phoneR2).toMatch(/#view-analyze #analysis-results\.moves-pane:not\(\[hidden\]\) \{[^}]*order: 2;[^}]*height: var\(--phone-strip-h\);/);
    expect(phoneR2).toMatch(/\.mtree-line\.is-main \{[^}]*flex-wrap: nowrap;/);
    expect(phoneR2).toMatch(/#analysis-moves \{[^}]*overflow-x: auto;/);
    // Every move in the strip is a 44px target.
    expect(phoneR2).toMatch(/#analysis-moves \.mtree-move \{[^}]*min-width: 44px;[^}]*height: 44px;/);
  });

  it("draws the pane tabs as 36px underline tabs with a 44px hit area (round 5)", () => {
    expect(phoneR2).toMatch(/--phone-tabs-h: 36px;/);
    expect(phoneR2).toMatch(/#view-analyze \.an-tab \{ height: var\(--phone-tabs-h\); border-bottom: 2px solid transparent;/);
    // From the 34px padding box: 2px up, 8px down, the tab row above the pane.
    expect(phoneR2).toMatch(/#view-analyze \.an-tab::after \{ content: ""; position: absolute; inset: -2px 0 -8px; \}/);
    expect(phoneR2).toMatch(/#view-analyze \.an-panes > \.an-tabs \{ position: relative; z-index: 2; \}/);
  });
});
