import { html } from "./html.js";
// Engine-unavailable banner model. Analyze and Build engine actions use this
// instead of failing silently when browser Stockfish cannot run.

export function engineUnavailableBanner({
  available = false,
  isolated = false,
  reason = "",
} = {}) {
  if (available) return { visible: false, title: "", why: "", action: "" };
  return {
    visible: true,
    title: "Engine unavailable",
    why: String(reason || ""),
    action: isolated ? "Reload, or open in Chrome or Edge" : "Open in Chrome or Edge",
  };
}

export function engineBannerHtml(model) {
  if (!model || !model.visible) return "";
  return html`<div class="engine-banner-title">${model.title}</div>${model.why ? html`<p class="engine-banner-why">${model.why}</p>` : ""}<p class="engine-banner-action">${model.action}</p>`;
}
