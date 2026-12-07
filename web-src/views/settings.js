import { detectEngineProfile, engineMeasurements, engineProfile, setEngineProfile, subscribeEngineProfile, resetEngineProfile,
  engineSetupState, subscribeEngineSetup, engineWorkerChoices, lastEngineCrash, engineDetection, cancelEngineDetect,
  fullEngineChoice } from "../engine/engine-profile.js";
import { BUSY, engineSummary, disabledReason } from "./settings-engine-summary.js";
import { isBrowserEngineAvailable } from "../engine/stockfish-provider.js";
import { html } from "../html.js";
import { isPopoverOpen, menuKeys, openPopover } from "../core/dialog.js";
import { createSettingsDownloads } from "./settings-downloads.js";
import { createSettingsOpponentModels } from "./settings-opponent.js";
import { subscribeDownloads } from "../engine/engine-downloads.js";
// Settings tab rendering (lazy-loaded from app.js).

import "./settings.css";
import { renderPrefsToggles } from "../board/ui.js";
import { createAccountSection } from "./settings-account.js";
import { createSettingsRouter } from "./settings-router.js";
import { createAppearanceSection } from "./settings-appearance.js";

export function createSettingsView({
  appState, settingsState,
  setStatus,
  saveSettings,
  loadSettings,
  pref,
  setPref,
  effectiveMaiaRating,
  showConfirmModal,
  api,
  postJson,
  startLichessOAuth = () => {},
  onAccountsChanged = () => {},
  signOut,
  openAuthModal,
  refreshAuthStatus,
}) {
  let eventsBound = false;
  const unsubscribers = [];
  let stockfishManifest = null;
  const accountSection = createAccountSection({
    appState,
    api,
    postJson,
    setStatus,
    showConfirmModal,
    signOut,
    openAuthModal,
    refreshAuthStatus,
  });
  const downloads = createSettingsDownloads({ showConfirmModal, setPref });
  const opponentModels = createSettingsOpponentModels({ showConfirmModal });
  const appearanceSection = createAppearanceSection({ pref, setPref, setStatus });
  const router = createSettingsRouter({
    showArea: showSettingsArea,
    navEl: document.querySelector(".settings-nav"),
  });

  function paintSwitch(el, on) {
    if (!el) return;
    el.classList.toggle("is-on", !!on);
    el.setAttribute("aria-checked", String(!!on));
  }

  function readSwitch(el) {
    return !!el?.classList.contains("is-on");
  }

  function bindSwitch(el, initial, onChange) {
    if (!el) return;
    paintSwitch(el, initial);
    if (el.dataset.bound === "1") return;
    el.dataset.bound = "1";
    el.addEventListener("click", () => {
      if (el.disabled) return;
      const next = !readSwitch(el);
      paintSwitch(el, next);
      onChange(next);
    });
    el.addEventListener("keydown", (event) => {
      if (event.key === " " || event.key === "Enter") {
        event.preventDefault();
        el.click();
      }
    });
  }

  function renderStrengthControls() {
    const depthEl = document.getElementById("settings-depth");
    const depthOut = document.getElementById("settings-depth-readout");
    const autoEl = document.getElementById("settings-maia-auto");
    const ratingEl = document.getElementById("settings-maia-rating");
    const ratingOut = document.getElementById("settings-maia-rating-readout");
    if (!depthEl || !autoEl || !ratingEl) return;
    const settings = settingsState.settings || {};
    if (Number.isFinite(settings.stockfish_depth)) {
      depthEl.value = String(settings.stockfish_depth);
    }
    if (depthOut) depthOut.textContent = depthEl.value;
    const auto = !Number.isFinite(appState.maiaRatingPinned);
    paintSwitch(autoEl, auto);
    const effective = effectiveMaiaRating();
    ratingEl.value = String(effective);
    // The range snaps to its 50-point step (2377 -> 2400); while Auto drives the
    // rating, the readout shows the real value Maia uses, not the snapped thumb.
    if (ratingOut) ratingOut.textContent = auto ? String(effective) : ratingEl.value;
  }

  // The one way this card changes the color theme; the app's pref writer then
  // repaints this control, so both stay on one value.
  function pickTheme(value) {
    setPref("theme", value);
    renderThemeControl();
  }

  function renderThemeControl() {
    const themeEl = document.getElementById("settings-theme");
    const current = String(pref("theme") || "system");
    if (themeEl) themeEl.value = current;
    const seg = document.getElementById("settings-theme-seg");
    if (seg) {
      seg.querySelectorAll(".seg-btn").forEach((btn) => {
        btn.classList.toggle("is-active", btn.dataset.themeValue === current);
        btn.setAttribute("aria-pressed", String(btn.dataset.themeValue === current));
      });
    }
  }

  function renderBrowserEngineStatus() {
    const browserStatusEl = document.getElementById("settings-browser-engine-status");
    const note = document.getElementById("settings-stockfish-status");
    if (browserStatusEl) {
      if (isBrowserEngineAvailable()) {
        browserStatusEl.textContent = "available";
        browserStatusEl.className = "status-pill ok";
        if (note) note.textContent = "";
      } else {
        browserStatusEl.textContent = "unavailable";
        browserStatusEl.className = "status-pill err";
        if (note) {
          note.textContent =
            "This browser is not cross-origin isolated (COOP/COEP). Use a supported browser to run analysis locally.";
        }
      }
    }
    downloads.render();
  }

  const NET_TITLE = { big: "Stronger. 99 MB download, about 450 MB of memory per worker", lite: "2 MB download, little memory" };
  function renderEngineProfile() {
    const profile = engineProfile();
    const setup = engineSetupState();
    const busy = BUSY.includes(setup.phase);
    const detection = engineDetection();
    const paint = (id, key, value) => document.getElementById(id)?.querySelectorAll(".seg-btn").forEach((btn) => {
      const active = btn.dataset[key] === String(value);
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-pressed", String(active));
    });
    paint("settings-net-seg", "net", profile.net);
    paint("settings-workers-seg", "workers", profile.workers);
    // Only the steps this device measured are offered: asking for a count it never
    // ran, or for the net the ladder stopped at, would start heaps Detect could not
    // hold. A greyed segment says which step Detect held.
    const choices = engineWorkerChoices();
    const why = { choices, net: profile.net, fullChoice: fullEngineChoice() };
    document.getElementById("settings-net-seg")?.querySelectorAll(".seg-btn").forEach((btn) => {
      btn.disabled = choices[btn.dataset.net] < 1;
      btn.title = btn.disabled ? disabledReason("net", btn.dataset.net, why) : NET_TITLE[btn.dataset.net];
    });
    document.getElementById("settings-workers-seg")?.querySelectorAll(".seg-btn").forEach((btn) => {
      // A count past what this device could ever hold (a phone's two) is not shown at all.
      btn.hidden = Number(btn.dataset.workers) > detection.cap;
      btn.disabled = Number(btn.dataset.workers) > choices[profile.net];
      btn.title = btn.disabled ? disabledReason("workers", btn.dataset.workers, why) : "";
    });
    // While Detect runs, its button stops it.
    const detectBtn = document.getElementById("settings-detect");
    if (detectBtn) {
      const probing = detection.running;
      detectBtn.textContent = probing ? "Cancel" : "Detect";
      detectBtn.dataset.action = probing ? "cancel" : "detect";
      detectBtn.disabled = busy && !probing;
      detectBtn.title = probing ? "Stop measuring; the last setup stays" : "Measure this device and pick the net and workers";
    }
    const resetRow = document.getElementById("settings-engine-reset-row");
    if (resetRow) resetRow.hidden = !(profile.source === "user" && detection.detected && detection.detected.source !== "fallback");
    const line = document.getElementById("settings-engine-line");
    const status = document.getElementById("settings-profile-status");
    if (line || status) {
      const summary = engineSummary({ profile, setup, measurements: engineMeasurements(), crash: lastEngineCrash(), detection,
        available: isBrowserEngineAvailable() });
      if (line) line.textContent = summary.line;
      if (status) [status.textContent, status.title] = [summary.detail, summary.title];
    }
    const bar = document.getElementById("settings-profile-progress");
    if (bar) {
      bar.hidden = !busy;
      // One bar for the whole setup: getting the net fills the first half, measuring the second,
      // so it never runs backwards between them. A small floor keeps a fresh start visible.
      const share = setup.phase === "download" ? setup.fraction / 2
        : setup.phase === "probe" ? 0.5 + setup.fraction / 2 : 0.5;
      bar.firstElementChild.style.setProperty("--progress", String(Math.max(0.03, share)));
    }
  }

  async function renderStockfishVersion() {
    const versionEl = document.getElementById("settings-stockfish-version");
    if (!versionEl) return;
    try {
      stockfishManifest ||= fetch("/static/engine/stockfish.manifest.json").then(async response => {
        if (!response.ok) throw new Error(`manifest ${response.status}`);
        return response.json();
      });
      const net = engineProfile().net;
      const manifest = await stockfishManifest;
      if (!manifest.engines?.[net]?.id || !manifest.source) throw new Error("invalid manifest");
      versionEl.textContent = `Stockfish 19 ${net === "big" ? "full" : "lite"} (WASM)`;
      // Stockfish is GPL-3.0: the exact source of the files this page runs.
      const source = document.getElementById("settings-stockfish-source");
      if (source) [source.href, source.hidden] = [manifest.source, false];
    } catch {
      versionEl.textContent = "Stockfish version unavailable";
    }
  }

  // Refresh re-checks BOTH halves of this card: the server's saved settings
  // (loadSettings) and the browser engine the rows above report — availability,
  // the engine this device's profile loads, and its net/worker choice. It used
  // to reload /api/settings only, leaving a stale "checking…"/"unavailable"
  // browser row next to a fresh server read.
  async function refreshEngineCard() {
    renderBrowserEngineStatus();
    renderEngineProfile();
    stockfishManifest = null;
    await Promise.allSettled([loadSettings(), renderStockfishVersion(), downloads.refresh()]);
  }

  // Resolves once the async Connections list has rendered too, so callers
  // (e.g. Library's "Link Lichess") can jump to a section on a settled layout.
  function renderSettings(payload) {
    void payload;
    renderBrowserEngineStatus();
    renderEngineProfile();
    void renderStockfishVersion();
    renderStrengthControls();
    appearanceSection.render();
    router.open();
    let connections = Promise.resolve();
    try {
      connections = Promise.resolve(renderConnections()).catch(() => {});
    } catch {
      /* signed-out: connections list stays at its static markup */
    }
    renderMaiaAnalysis();
    paintSwitch(document.getElementById("settings-engine-build"), !!pref("engineBuild"));
    paintSwitch(document.getElementById("settings-engine-analyze"), !!pref("engineAnalyze"));
    const account = Promise.resolve(accountSection.refresh()).catch(() => {});
    return Promise.all([connections, account]);
  }

  // "Ready" on the Maia3 card means the model is downloaded; whether analysis
  // USES it is the separate Maia analysis switch. Report both states.
  function renderMaiaAnalysis() {
    const on = !!pref("maiaAnalysis");
    const maiaToggle = document.getElementById("settings-maia-analysis");
    if (maiaToggle) paintSwitch(maiaToggle, on);
    const usage = document.getElementById("settings-maia-usage");
    if (usage) {
      // Train's practice opponent and Build's Generate use Maia either way; the
      // switch only covers the analysis layer, so "Not in use" was untrue.
      usage.textContent = on ? "On in Analyze and Scout" : "";
      usage.title = "";
    }
  }

  function connectionAccounts() {
    const accounts = appState.lichessAccounts;
    if (Array.isArray(accounts)) return accounts;
    return [];
  }

  // Signed in but the /api/lichess answer hasn't landed yet: rendering the
  // empty "Link a Lichess account" state here flashed for seconds before the
  // linked accounts appeared. Show a loading line and fetch once instead.
  let connectionsFetchTried = false;
  let connectionsError = false;
  let connectionsLoading = false;
  function connectionsUnknown() {
    return !!appState.signedIn && !Array.isArray(appState.lichessAccounts);
  }

  async function renderConnections() {
    const list = document.getElementById("settings-lichess-accounts");
    if (!list) return;
    const linkBtn = document.getElementById("settings-link-lichess");
    if (appState.signedIn === false) {
      // Linking attaches Lichess to a PrepForge account: the button leads to
      // sign-in (startLichessOAuth gates it) and says so up front.
      if (linkBtn) {
        linkBtn.hidden = false;
        linkBtn.textContent = "Sign in to link Lichess";
        linkBtn.title = "Sign in to PrepForge first, then connect your Lichess account";
      }
      // The button already says what to do; no standing explanation.
      list.innerHTML = "";
      return;
    }
    if (connectionsUnknown() && !connectionsFetchTried) {
      return refreshConnections();
    }
    const accounts = connectionAccounts();
    if (linkBtn) linkBtn.hidden = connectionsError || connectionsLoading;
    if (linkBtn) {
      linkBtn.textContent = accounts.length ? "Link another Lichess account" : "Link a Lichess account";
      linkBtn.title = "Connect a Lichess account via OAuth";
    }
    const feedback = connectionsLoading
      ? html`<div class="conn-feedback muted" data-testid="settings-connections-loading" role="status" aria-busy="true">Checking linked accounts…</div>`
      : connectionsError
        ? html`<div class="conn-feedback" role="status"><span>Couldn't load linked accounts.</span><button type="button" class="btn sm" data-conn-action="retry">Retry</button></div>`
        : "";
    if (!accounts.length && !feedback) {
      list.innerHTML =
        html`<p class="muted hint">No Lichess account linked yet.</p>`;
      return;
    }

    list.innerHTML = html`${feedback}${accounts
      .map(
        (account) =>
          html`<div class="conn-row" data-account-id="${account.id}"><span class="conn-name"><a class="conn-user" href="https://lichess.org/@/${encodeURIComponent(account.username)}" target="_blank" rel="noopener">${account.username}</a>${account.is_primary ? html` <span class="conn-primary">Primary</span>` : ""}</span><span class="conn-actions"><button type="button" class="btn ghost icon sm conn-menu-btn" data-conn-action="menu" aria-label="Account actions for ${account.username}" aria-haspopup="menu" aria-expanded="false">⋯</button><span class="conn-menu" role="menu" popover>${account.is_primary
            ? ""
            : html`<button type="button" class="conn-menu-item" role="menuitem" data-conn-action="primary">Set primary</button>`}<button type="button" class="conn-menu-item is-danger" role="menuitem" data-conn-action="unlink">Unlink</button></span></span></div>`,
      )}`;
  }

  async function refreshConnections() {
    if (typeof api !== "function" || connectionsLoading) return;
    connectionsFetchTried = true;
    connectionsLoading = true;
    connectionsError = false;
    void renderConnections();
    try {
      const status = await api("/api/lichess");
      appState.lichessAccounts = Array.isArray(status.accounts) ? status.accounts : [];
      const primary = appState.lichessAccounts.find((account) => account.is_primary)
        || appState.lichessAccounts[0];
      appState.lichessUsername = primary ? primary.username : null;
    } catch {
      connectionsError = true;
    }
    connectionsLoading = false;
    await renderConnections();
  }

  async function setPrimaryAccount(accountId) {
    await postJson("/api/lichess/primary", { account_id: accountId });
    await refreshConnections();
    onAccountsChanged();
  }

  async function unlinkAccount(accountId) {
    const confirmed = await showConfirmModal({
      title: "Unlink this Lichess account?",
      body: "This browser keeps working; game imports for that identity stop.",
      okLabel: "Unlink",
      cancelLabel: "Cancel",
    });
    if (!confirmed) return;
    await api(`/api/lichess/${encodeURIComponent(accountId)}`, { method: "DELETE" });
    await refreshConnections();
    onAccountsChanged();
  }

  // One area is one view: its cards show and the rest hide. renderSettings
  // loads the data on every open, so a switch only moves the frame.
  function showSettingsArea(area) {
    document.querySelectorAll("#view-settings .settings-content > .card").forEach((card) => {
      card.hidden = card.dataset.area !== area;
    });
    if (area === "engine") void opponentModels.render();
    renderPrefsToggles();
  }

  // One info pop is open at most: opening one closes the rest.
  function closeInfoPops() {
    for (const pop of document.querySelectorAll("#view-settings .pf-info-pop")) pop.hidden = true;
    for (const btn of document.querySelectorAll("#view-settings .pf-info")) btn.setAttribute("aria-expanded", "false");
  }

  function toggleInfoPop(btnId, popId) {
    const btn = document.getElementById(btnId);
    const pop = document.getElementById(popId);
    if (!btn || !pop) return;
    btn.setAttribute("aria-controls", popId);
    document.addEventListener("keydown", (event) => {
      if (event.key !== "Escape" || pop.hidden) return;
      event.stopPropagation();
      pop.hidden = true;
      btn.setAttribute("aria-expanded", "false");
      btn.focus();
    }, true);
    btn.addEventListener("click", (event) => {
      event.stopPropagation();
      const open = pop.hidden;
      closeInfoPops();
      pop.hidden = !open;
      btn.setAttribute("aria-expanded", String(open));
    });
  }

  function bind() {
    if (eventsBound) return;
    eventsBound = true;
    window.addEventListener("hashchange", router.hashChanged);
    window.addEventListener("popstate", router.hashChanged);

    accountSection.bind();
    appearanceSection.bind();

    // Segmented theme control: direct buttons (no select needed). The hidden
    // native #settings-theme select is still synced for assistive tech that
    // expects a select element.
    const themeSeg = document.getElementById("settings-theme-seg");
    if (themeSeg) {
      themeSeg.querySelectorAll(".seg-btn").forEach((btn) => {
        btn.addEventListener("click", () => pickTheme(btn.dataset.themeValue));
      });
    }
    // The hidden select is a second door to the same pref: apply it through the
    // control's own pick (see pickTheme).
    const themeEl = document.getElementById("settings-theme");
    if (themeEl) {
      themeEl.addEventListener("change", () => pickTheme(themeEl.value));
    }

    document.getElementById("settings-net-seg")?.querySelectorAll(".seg-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        setEngineProfile({ net: btn.dataset.net, workers: engineProfile().workers });
      });
    });
    document.getElementById("settings-workers-seg")?.querySelectorAll(".seg-btn").forEach((btn) => {
      btn.addEventListener("click", () => setEngineProfile({ net: engineProfile().net, workers: Number(btn.dataset.workers) }));
    });
    unsubscribers.push(downloads.bind(), opponentModels.bind(), subscribeDownloads(renderMaiaAnalysis));

    const detectBtn = document.getElementById("settings-detect");
    detectBtn?.addEventListener("click", () => {
      if (detectBtn.dataset.action === "cancel") cancelEngineDetect();
      else void detectEngineProfile().catch(() => {});
    });
    document.getElementById("settings-engine-reset")?.addEventListener("click", () => resetEngineProfile());
    unsubscribers.push(subscribeEngineProfile(() => { renderEngineProfile(); void renderStockfishVersion(); }),
      subscribeEngineSetup(renderEngineProfile));

    toggleInfoPop("engine-info", "engine-info-pop");
    toggleInfoPop("maia-info", "maia-info-pop");
    toggleInfoPop("opponent-info", "opponent-info-pop");
    toggleInfoPop("strength-info", "strength-info-pop");
    toggleInfoPop("maia-analysis-info", "maia-analysis-info-pop");
    toggleInfoPop("connections-info", "connections-info-pop");
    document.getElementById("view-settings")?.addEventListener("click", (event) => {
      if (event.target.closest(".pf-info, .pf-info-pop")) return;
      closeInfoPops();
    });

    const refreshBtn = document.getElementById("settings-refresh");
    if (refreshBtn) refreshBtn.addEventListener("click", () => refreshEngineCard().catch(() => {}));

    const maiaToggle = document.getElementById("settings-maia-analysis");
    bindSwitch(maiaToggle, !!pref("maiaAnalysis"), (next) => {
      setPref("maiaAnalysis", next);
      renderMaiaAnalysis();
    });
    bindSwitch(document.getElementById("settings-engine-build"), !!pref("engineBuild"), (next) => {
      setPref("engineBuild", next);
    });
    bindSwitch(document.getElementById("settings-engine-analyze"), !!pref("engineAnalyze"), (next) => {
      setPref("engineAnalyze", next);
    });

    const depthSlider = document.getElementById("settings-depth");
    if (depthSlider) {
      depthSlider.addEventListener("input", () => {
        const out = document.getElementById("settings-depth-readout");
        if (out) out.textContent = depthSlider.value;
      });
      depthSlider.addEventListener("change", () =>
        saveSettings({ stockfish_depth: Number(depthSlider.value) }).catch(() => {}),
      );
    }

    const maiaAuto = document.getElementById("settings-maia-auto");
    const maiaSlider = document.getElementById("settings-maia-rating");
    if (maiaAuto && maiaSlider) {
      bindSwitch(maiaAuto, !Number.isFinite(appState.maiaRatingPinned), (next) => {
        appState.maiaRatingPinned = next ? null : Number(maiaSlider.value);
        renderStrengthControls();
        saveSettings({ maia_rating: next ? "auto" : appState.maiaRatingPinned }).catch(() => {});
      });
      maiaSlider.addEventListener("input", () => {
        appState.maiaRatingPinned = Number(maiaSlider.value);
        paintSwitch(maiaAuto, false);
        const out = document.getElementById("settings-maia-rating-readout");
        if (out) out.textContent = maiaSlider.value;
      });
      maiaSlider.addEventListener("change", () => {
        saveSettings({ maia_rating: Number(maiaSlider.value) }).catch(() => {});
      });
    }

    const linkBtn = document.getElementById("settings-link-lichess");
    if (linkBtn) linkBtn.addEventListener("click", () => startLichessOAuth());

    const accountsList = document.getElementById("settings-lichess-accounts");
    if (accountsList) {
      accountsList.addEventListener("click", (event) => {
        const button = event.target.closest("[data-conn-action]");
        if (button?.dataset.connAction === "retry") {
          void refreshConnections();
          return;
        }
        const row = event.target.closest("[data-account-id]");
        if (!button || !row) return;
        const accountId = row.dataset.accountId;
        const menu = row.querySelector?.(".conn-menu");
        if (button.dataset.connAction === "menu") {
          if (!menu) return;
          if (isPopoverOpen(menu)) return menu.hidePopover();
          const close = openPopover(menu, { opener: button });
          const anchor = button.getBoundingClientRect();
          const width = menu.offsetWidth;
          menu.style.left = `${Math.max(8, anchor.right - width)}px`;
          menu.style.top = `${anchor.bottom + 4}px`;
          menuKeys(menu, close);
          menu.querySelector(".conn-menu-item")?.focus();
          return;
        }
        if (isPopoverOpen(menu)) menu.hidePopover();
        if (button.dataset.connAction === "primary") {
          setPrimaryAccount(accountId).catch((error) => setStatus(String(error.message || error)));
        } else if (button.dataset.connAction === "unlink") {
          unlinkAccount(accountId).catch((error) => setStatus(String(error.message || error)));
        }
      });
    }
  }

  return {
    bind,
    dispose() { for (const unsubscribe of unsubscribers.splice(0)) unsubscribe(); },
    renderSettings,
    refreshEngineCard,
    renderBrowserEngineStatus,
    renderDownloads: downloads.render,
    renderStrengthControls,
    renderThemeControl,
    renderMaiaAnalysis,
    renderConnections,
    refreshConnections,
    renderAccount: () => accountSection.render(),
  };
}
