// The phone shell: the title row and the bottom bar. The title was set at the
// desktop settings size (32/800) on every phone page, where it out-shouted the
// content it named, and the bottom bar carried a floating shadow and painted
// the open destination in ink-blue — the one accent belongs to the screen's
// action, not to the chrome.
import { expect, it } from "vitest";
import { cssSource, eagerCss } from "./test-styles-source.js";

const phone = cssSource("phone.css");
const body = phone.slice(phone.indexOf("@media (max-width: 760px)"));

it("keeps Analyze controls in flow and docks Key Moves + Retry in the bottom bar instead of Review", () => {
  expect(phone).toMatch(/#view-analyze \.board-bar \{ position: relative; bottom: auto; \}/);
  expect(phone).toMatch(/#run-analysis \{ display: none; \}/);
  const analyze = cssSource("views/analyze-chart.css");
  expect(analyze).toMatch(/#view-analyze \.board-bar \{ anchor-name: --analyze-controls; \}/);
  expect(analyze).toMatch(/#view-analyze:not\(\[data-review-replay\]\) #analysis-explain > \.coach-review:not\(\[hidden\]\) \{[^}]*position-anchor: --analyze-controls;[^}]*bottom: calc\(anchor\(bottom\)/s);
});

function rule(selector) {
  const start = body.indexOf(`\n  ${selector}`);
  expect(start, selector).toBeGreaterThan(-1);
  const open = body.indexOf("{", start);
  return body.slice(open, body.indexOf("}", open));
}

it("sets the phone page title in the serif voice at the app-title size, not a display size", () => {
  const title = rule(".page-head h1");
  expect(title).toMatch(/font-size:\s*20px/);
  expect(title).toMatch(/font-family:\s*var\(--serif\)/);
});

it("draws the page header's action at 36px with a 44px hit area, in ink", () => {
  const button = rule(".page-head-btn {");
  expect(button).toMatch(/width:\s*36px/);
  expect(button).toMatch(/height:\s*36px/);
  expect(button).toMatch(/color:\s*var\(--text\)/);
  expect(rule(".page-head-btn::after")).toMatch(/inset:\s*-4px/);
});

// The title row is the top of the page, not a band: at 56px tall with a 20px
// margin inside a container that also gapped its children by 20px, Library,
// Games, Scout and Teams opened with ~50px of dead ground under the title.
it("the page title row is the action's height and adds no margin of its own", () => {
  const head = rule(".page-head {");
  expect(head).toMatch(/min-height:\s*calc\(44px \+ env\(safe-area-inset-top\)\)/);
  expect(head).toMatch(/margin:\s*0 calc\(-1 \* var\(--phone-gutter\)\);/);
  expect(head).not.toMatch(/margin:\s*0 0 var\(--phone-gap\)/);
  // A page that stacks blocks in normal flow still gets one gap from the shell.
  expect(rule(".view > .page-head {")).toMatch(/margin-bottom:\s*var\(--phone-gap\)/);
});

// A phone browser keeps up to 180px for its own bars: the title docks at the
// top as a nav bar once the page scrolls (the iOS large title), rather than
// leaving a scrolled page unnamed, and list pages step their blocks 12px apart.
it("docks the page title as a nav bar on scroll and tightens the list rhythm", () => {
  const head = rule(".page-head {");
  expect(head).toMatch(/position:\s*sticky/);
  expect(head).toMatch(/top:\s*0/);
  expect(head).toMatch(/background:\s*var\(--bg\)/);
  expect(body).toMatch(/animation-timeline:\s*scroll\(root\)/);
  expect(body).toMatch(/@keyframes page-title-dock \{ to \{ transform: scale\(0\.773\); \} \}/);
  expect(body).toMatch(/:is\(#view-dashboard, #view-replay, #view-teams, #view-settings\) \{ --phone-gap: 12px; \}/);
  // Settings docks its section strip instead; two docked bars would stack.
  expect(cssSource("views/settings.css")).toMatch(/#view-settings \.page-head \{ position: static; \}/);
});

it("draws the bottom bar as chrome: a tone step and a hairline, no shadow, ink selection", () => {
  const bar = rule(".tabbar {");
  expect(bar).toMatch(/border-top:\s*0/);
  expect(bar).toMatch(/box-shadow:\s*inset 0 1px 0 var\(--line\)/);
  const item = rule(".tabbar .tabbar-item.is-active");
  expect(item).toMatch(/color:\s*var\(--text\)/);
  expect(item).not.toMatch(/--accent/);
});

it("keeps every bottom bar destination the bar's full height (48px, iOS's 49pt)", () => {
  const item = rule(".tabbar .tabbar-item {");
  expect(item).toMatch(/height:\s*var\(--phone-bar-h\)/);
});

// The top rule is an inset shadow, not a border: a border is drawn inside the
// border-box height, so a 56px bar pushed its 56px rows' last pixel past the
// bottom of the screen (measured: item bottom 845 at a 844 viewport).
it("the bottom bar holds its rows inside the screen", () => {
  const bar = rule(".tabbar {");
  expect(bar).toMatch(/height:\s*calc\(var\(--phone-bar-h\) \+ env\(safe-area-inset-bottom\)\)/);
  expect(phone).toMatch(/--phone-bar-h:\s*48px/);
});

it("stops a departing study navigation bar from covering the incoming controls", () => {
  expect(rule("body:has(.view.is-active:is(#view-analyze, #view-build, #view-train)) .tabbar {")).toMatch(/pointer-events: none;/);
  expect(rule("body.phone-nav-open:has(.view.is-active:is(#view-analyze, #view-build, #view-train)) .tabbar {")).toMatch(/pointer-events: auto;/);
  expect(rule('body:has(#view-train.is-active:is([data-train-screen="home"], [data-train-screen="result"])) .tabbar {')).toMatch(/pointer-events: auto;/);
});

// Every custom property a phone rule reads must be one the app defines. The
// disabled board pill named `--faint`, which exists nowhere: the declaration was
// dropped at computed-value time, so the pill fell back to inherited ink and read
// as a live button (measured at 390: rgb(27,28,30) on rgb(239,239,236)).
it("reads only tokens the app defines, and keeps mobile Retry icon-only with a disabled state", () => {
  const tokens = new Set(
    [eagerCss, ...["views/settings.css", "views/analyze-chart.css", "views/teams.css", "views/scout.css", "views/replay.css"]
      .map(cssSource)]
      .join("\n")
      .match(/--[a-z0-9-]+\s*:/g)
      ?.map((decl) => decl.replace(/\s*:$/, "")) || [],
  );
  // A property a rule sets for its own subtree (a button's own --pill-left) and
  // anything with a fallback is legitimate; a bare read of an unknown token dies.
  const locals = new Set(
    (body.match(/--[a-z0-9-]+\s*:/g) || []).map((decl) => decl.replace(/\s*:$/, "")),
  );
  const reads = [...body.matchAll(/var\((--[a-z0-9-]+)(\s*,)?/g)];
  const undefinedReads = [...new Set(
    reads.filter(([, name, fallback]) => !fallback && !tokens.has(name) && !locals.has(name)).map(([, name]) => name),
  )];
  expect(undefinedReads).toEqual([]);

  const analyze = cssSource("views/analyze-chart.css");
  expect(analyze).toMatch(/\.cr-retry \{[^}]*border: 0;[^}]*background: transparent;/s);
  expect(analyze).toMatch(/\.cr-retry span \{\s*display: none;/);
  expect(analyze).toMatch(/\.cr-retry:disabled \{\s*color: var\(--label\);/);
  expect(analyze).not.toMatch(/--faint/);
});
