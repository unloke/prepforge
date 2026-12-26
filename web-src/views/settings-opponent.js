import { html } from "../html.js";
import { toolFace } from "../glyph.js";
import { formatMB } from "../engine/engine-downloads.js";
import {
  clearOpponentTwinCache,
  deleteCachedOpponentTwin,
  deleteCachedOpponentWeights,
  listCachedOpponentTwins,
  listCachedOpponentWeights,
} from "../engine/opponent-twin-cache.js";

// What Scout keeps in this browser: the base opponent model and one model per
// scouted opponent. Each row frees its space; Scout rebuilds on the next run.

const day = (ms) => (ms ? new Date(ms).toLocaleDateString("en", { month: "short", day: "numeric" }) : "");

export function opponentModelsHtml({ weights = [], twins = [] } = {}) {
  if (!weights.length && !twins.length) return html`<p class="faint small" data-testid="settings-opponent-empty">Nothing downloaded yet.</p>`;
  const base = weights.map((w) => html`<div class="dl-row"><div class="dl-head"><span class="dl-text"><b>Base model</b><span class="dl-size">${formatMB(w.bytes)}</span></span><span class="dl-state"><span class="status-pill ok">Ready</span><button type="button" class="btn tool danger" data-opp-weights="${w.key}">${toolFace("bin", "Delete")}</button></span></div></div>`);
  const rows = twins.map((t) => html`<div class="dl-row"><div class="dl-head"><span class="dl-text"><b>${t.username}</b><span class="dl-size">${t.speed === "all" ? "" : `${t.speed} · `}${t.gameCount || 0} games · ${formatMB(t.bytes)} · ${day(t.createdAt)}</span></span><span class="dl-state"><button type="button" class="btn tool danger" data-opp-twin="${t.key}">${toolFace("bin", "Delete")}</button></span></div></div>`);
  const all = twins.length > 1 ? html`<div class="set-row"><span></span><button type="button" class="btn sm danger" data-opp-twins-clear>Delete all ${twins.length}</button></div>` : "";
  return html`${base}${rows}${all}`;
}

export function createSettingsOpponentModels({ showConfirmModal }) {
  const el = () => document.getElementById("settings-opponent-models");

  async function render() {
    const host = el();
    if (!host) return;
    const [weights, twins] = await Promise.all([listCachedOpponentWeights(), listCachedOpponentTwins()]);
    host.innerHTML = String(opponentModelsHtml({ weights, twins }));
  }

  async function onClick(event) {
    const t = event.target.closest("button");
    if (!t) return;
    if (t.dataset.oppWeights) {
      const ok = await showConfirmModal({
        title: "Delete the base opponent model?",
        body: "Scout downloads it again when it needs it.",
        okLabel: "Delete",
        tone: "danger",
      });
      if (!ok) return;
      await deleteCachedOpponentWeights(t.dataset.oppWeights);
    } else if (t.dataset.oppTwin) {
      await deleteCachedOpponentTwin(t.dataset.oppTwin);
    } else if ("oppTwinsClear" in t.dataset) {
      await clearOpponentTwinCache();
    } else return;
    await render();
  }

  let bound = false;
  function bind() {
    if (bound) return () => {};
    bound = true;
    el()?.addEventListener("click", (event) => void onClick(event));
    return () => {};
  }

  return { render, bind };
}
