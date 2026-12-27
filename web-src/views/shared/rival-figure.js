import "./rival-figure.css";
import { html } from "../../html.js";

// Prototype (review branch only): the one across the board, drawn. Two skins,
// a moss creature and a small robot, with the same moods: idle, confident,
// thinking, worried, panic, shocked, greedy and beaten. Mood changes are CSS classes;
// the face's shapes change with them.

const FACES = {
  moss: {
    idle: { mouth: "M50 79 Q60 84 70 79", brow: [0, 0] },
    confident: { mouth: "M47 77 Q60 89 73 77", brow: [-8, 8] },
    thinking: { mouth: "M53 81 Q60 79 67 81", brow: [6, -2] },
    worried: { mouth: "M50 83 Q55 79 60 83 Q65 87 70 83", brow: [12, -12] },
    panic: { mouth: "M52 84 Q60 74 68 84 Z", brow: [16, -16] },
    shocked: { mouth: "M56 80 a4 5 0 1 0 8 0 a4 5 0 1 0 -8 0", brow: [-4, 4] },
    beaten: { mouth: "M50 85 Q60 77 70 85", brow: [14, -14] },
    greedy: { mouth: "M45 76 Q60 94 75 76 Z", brow: [-10, 10] },
  },
  bot: {
    idle: { mouth: "M48 82 H72", brow: [0, 0] },
    confident: { mouth: "M46 79 Q60 88 74 79", brow: [-8, 8] },
    thinking: { mouth: "M52 82 H68", brow: [4, -4] },
    worried: { mouth: "M46 83 L51 80 L56 83 L61 80 L66 83 L71 80 L74 82", brow: [12, -12] },
    panic: { mouth: "M46 84 L51 79 L56 84 L61 79 L66 84 L71 79 L74 84", brow: [16, -16] },
    shocked: { mouth: "M55 78 h10 v8 h-10 Z", brow: [-4, 4] },
    beaten: { mouth: "M48 86 Q60 78 72 86", brow: [14, -14] },
    greedy: { mouth: "M45 77 Q60 92 75 77 Z", brow: [-10, 10] },
  },
};

const MOSS = html`<svg class="rival-art" viewBox="0 0 120 120" aria-hidden="true">
  <ellipse class="rival-shadow" cx="60" cy="112" rx="34" ry="5"/>
  <g class="rival-body">
    <path class="moss-horn" d="M36 34 Q28 16 38 10 Q38 24 46 30Z"/><path class="moss-horn" d="M84 34 Q92 16 82 10 Q82 24 74 30Z"/>
    <path class="moss-fur" d="M60 22 C88 22 102 42 102 70 C102 96 86 108 60 108 C34 108 18 96 18 70 C18 42 32 22 60 22Z"/>
    <path class="moss-belly" d="M60 62 C78 62 88 74 88 88 C88 101 76 106 60 106 C44 106 32 101 32 88 C32 74 42 62 60 62Z"/>
    <ellipse class="moss-arm arm-l" cx="22" cy="78" rx="7" ry="11"/><ellipse class="moss-arm arm-r" cx="98" cy="78" rx="7" ry="11"/>
    <g class="rival-eyes"><ellipse class="eye-white" cx="46" cy="56" rx="10" ry="12"/><ellipse class="eye-white" cx="74" cy="56" rx="10" ry="12"/>
      <g class="pupils"><circle class="pupil" cx="47" cy="58" r="5"/><circle class="pupil" cx="73" cy="58" r="5"/><circle class="glint" cx="49" cy="55" r="1.6"/><circle class="glint" cx="75" cy="55" r="1.6"/></g>
      <path class="lid" d="M34 44 H58 V50 H34Z M62 44 H86 V50 H62Z"/></g>
    <path class="brow brow-l" d="M36 40 H56"/><path class="brow brow-r" d="M64 40 H84"/>
    <circle class="cheek" cx="34" cy="72" r="5"/><circle class="cheek" cx="86" cy="72" r="5"/>
    <path class="rival-mouth" d=""/>
  </g>
  <g class="rival-sweat"><path d="M95 34 q4 7 0 10 q-4 -3 0 -10Z"/><path d="M24 44 q3 5 0 8 q-3 -3 0 -8Z"/></g>
  <g class="rival-steam"><circle cx="40" cy="12" r="5"/><circle cx="80" cy="8" r="6"/><circle cx="60" cy="4" r="4"/></g>
</svg>`;

const BOT = html`<svg class="rival-art" viewBox="0 0 120 120" aria-hidden="true">
  <ellipse class="rival-shadow" cx="60" cy="112" rx="32" ry="5"/>
  <g class="rival-body">
    <path class="bot-antenna" d="M60 22 V8"/><circle class="bot-bulb" cx="60" cy="7" r="4.5"/>
    <rect class="bot-head" x="24" y="22" width="72" height="72" rx="16"/>
    <rect class="bot-screen" x="32" y="34" width="56" height="50" rx="10"/>
    <rect class="bot-ear" x="16" y="46" width="9" height="22" rx="3"/><rect class="bot-ear" x="95" y="46" width="9" height="22" rx="3"/>
    <rect class="bot-base" x="38" y="94" width="44" height="14" rx="5"/><circle class="bot-dial" cx="60" cy="101" r="3.4"/>
    <g class="rival-eyes"><g class="pupils"><rect class="bot-eye" x="40" y="50" width="12" height="12" rx="3"/><rect class="bot-eye" x="68" y="50" width="12" height="12" rx="3"/></g>
      <path class="lid" d="M38 44 H54 V50 H38Z M66 44 H82 V50 H66Z"/></g>
    <path class="brow brow-l" d="M39 44 H53"/><path class="brow brow-r" d="M67 44 H81"/>
    <path class="rival-mouth" d=""/>
  </g>
  <g class="rival-sweat"><path d="M100 30 q4 7 0 10 q-4 -3 0 -10Z"/><path d="M20 36 q3 5 0 8 q-3 -3 0 -8Z"/></g>
  <g class="rival-steam"><circle cx="38" cy="14" r="5"/><circle cx="84" cy="12" r="6"/><circle cx="72" cy="4" r="4"/></g>
</svg>`;

export function createRival(host, { skin = "moss", name = "Moss" } = {}) {
  const el = document.createElement("div");
  el.className = `rival rival-${skin} is-idle`;
  el.innerHTML = html`${skin === "bot" ? BOT : MOSS}<div class="rival-name">${name}</div><div class="rival-meter" aria-label="Confidence"><span class="rival-meter-label">Confidence</span><span class="rival-meter-bar"><i></i></span></div><div class="rival-bubble" hidden><span></span><span></span><span></span></div><div class="rival-say" hidden></div>`;
  host.append(el);
  const mouth = el.querySelector(".rival-mouth"), brows = el.querySelectorAll(".brow"), bubble = el.querySelector(".rival-bubble"), say = el.querySelector(".rival-say");
  const pupils = el.querySelector(".pupils");
  let current = "idle", sayTimer = 0;
  const face = FACES[skin === "bot" ? "bot" : "moss"];
  function mood(next) {
    current = next;
    const keep = ["is-shaken", "is-row", "is-sweating"].filter((it) => el.classList.contains(it)).join(" ");
    el.className = `rival rival-${skin} is-${next}${keep ? ` ${keep}` : ""}`;
    const { mouth: d, brow: [l, r] } = face[next] || face.idle;
    mouth.setAttribute("d", d);
    brows[0].setAttribute("transform", `rotate(${l} 46 40)`);
    brows[1].setAttribute("transform", `rotate(${r} 74 40)`);
    bubble.hidden = next !== "thinking" && next !== "worried" && next !== "panic";
  }
  // Where it looks: -1..1 across, -1..1 down.
  function look(x = 0, y = 0) { pupils.style.transform = `translate(${x * 4}px, ${y * 3}px)`; }
  function speak(text, ms = 2600) {
    clearTimeout(sayTimer);
    say.textContent = text || "";
    say.hidden = !text;
    if (text && ms) sayTimer = setTimeout(() => { say.hidden = true; }, ms);
  }
  // How sure of itself it is, 0..1: the bar under its name.
  const bar = el.querySelector(".rival-meter-bar i");
  function confidence(value) {
    const v = Math.max(0.04, Math.min(1, value));
    bar.style.width = `${Math.round(v * 100)}%`;
    el.style.setProperty("--sure", v.toFixed(2));
    el.classList.toggle("is-shaken", v < 0.35);
  }
  mood("idle");
  confidence(0.9);
  return { el, mood, look, speak, confidence, get mood_() { return current; } };
}
