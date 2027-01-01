import { html } from "../html.js";
import { enterRows } from "../list-enter.js";
import { countOf } from "../plural.js";
import { coverageTreeKey, runCoverageScan } from "../coverage.js";
import { encodeLine } from "../move-text.js";
import { maiaInitMessage } from "../maia-init-notice.js";
import { downloadState, formatMB } from "../engine/engine-downloads.js";

// A share that rounds to nothing but is not nothing reads "<0.1%": a real
// 0.05% remainder printed as "0.0%" made the summary look like it did not add up.
function formatMass(value) {
  if (value > 0 && value < 0.05) return "<0.1%";
  return `${value.toFixed(1)}%`;
}

// Scope, horizon and Scan live in the inspector header row (like Explorer's
// database switch; app.js wires them); the panel body only shows the scan
// state and its gaps. The controls are the source of truth for scope/horizon.
export function createCoverageController({
  getContext, getProvider, selectNode,
  canAutoScan, onScanned, previewReplies, getJob, onError, rescanDelayMs = 250,
}) {
  let result = null;
  let identity = null;
  let active = null;
  let scopeNodeId = null;
  let scannedRepertoire = null;
  let rescanTimer = null;
  // Maia's reads, kept between scans of one model and rating (see runCoverageScan).
  const PREDICTION_CAP = 4000;
  let predictions = new Map(), predictionsFor = null;
  const scope = () =>
    document.querySelector("#coverage-scope .is-active")?.dataset.scope === "branch" ? "branch" : "repertoire";
  const maxDepth = () => Number(document.getElementById("coverage-depth")?.value) || 16;
  const host = () => document.getElementById("coverage-gaps");
  // A rare but real gap reads "<0.1%", never a misleading "0.0%".
  const pct = (n) => formatMass(n * 100);

  function key() {
    const c = getContext();
    return JSON.stringify([c.ownerId, c.ownerGeneration, c.build?.repertoire_id,
      c.build?.revision, c.rating, c.modelVersion, scope(), scopeNodeId, maxDepth(),
      coverageTreeKey(c.build?.nodes)]);
  }
  // Inspecting a gap can move down inside its branch without changing the scan.
  function outsideScan() {
    const c = getContext();
    if (scannedRepertoire !== c.build?.repertoire_id) return true;
    if (!scopeNodeId) return false;
    let id = c.selectedNodeId;
    while (id && id !== scopeNodeId) id = c.nodeById.get(id)?.parent_id;
    return id !== scopeNodeId;
  }
  function selectionChanged() {
    if (identity && outsideScan()) sync();
  }
  function valid() { return !!result && !active && !outsideScan() && identity === key(); }
  function invalidate() {
    scopeNodeId = scope() === "branch" ? getContext().selectedNodeId : null;
    sync();
  }
  // A result follows the tree: once one scan has run, an edit or a changed
  // option scans again by itself, and the previous gaps stay until it lands.
  function sync() {
    if (identity && getContext().build && outsideScan()) {
      result = null;
      // Returning to the same key during the debounce still needs a new result.
      identity = "stale";
      scopeNodeId = scope() === "branch" ? getContext().selectedNodeId : null;
    }
    if (identity && identity !== key() && getContext().build) {
      if (active) active.controller.abort();
      paint();
      clearTimeout(rescanTimer);
      rescanTimer = setTimeout(() => {
        rescanTimer = null;
        if (identity && identity !== key() && (!active || active.key !== key())) void scan({ quiet: true });
      }, rescanDelayMs);
    } else if (rescanTimer !== null) {
      clearTimeout(rescanTimer);
      rescanTimer = null;
      paint();
    }
  }
  function clear() {
    clearTimeout(rescanTimer);
    if (active) { active.controller.abort(); if (!active.quiet) getJob().cancelJob("Scan stopped"); }
    active = null;
    result = null;
    identity = null;
    rescanTimer = null;
    scopeNodeId = null;
    paint();
    sync();
  }
  function shares() {
    // Reserve one tenth for each positive remainder before rounding the
    // dominant share. A non-empty category must never disappear into 100%.
    const masses = [result.coveredMass, result.gapMass, result.unknownMass, result.checkmatedMass || 0];
    const tenths = masses.map((mass) => mass > 0 ? Math.max(1, Math.round(mass * 1000)) : 0);
    const largest = tenths.indexOf(Math.max(...tenths));
    tenths[largest] += 1000 - tenths.reduce((sum, value) => sum + value, 0);
    const [prepared, missing, unchecked, lost] = tenths.map((value, i) =>
      masses[i] > 0 && masses[i] < 0.0005 ? "<0.1%" : `${(value / 10).toFixed(1)}%`);
    const hasUnknown = result.unknownMass > 0;
    return { prepared, missing, lost: result.checkmatedMass ? lost : "", unchecked: hasUnknown ? unchecked : "",
      aria: `${prepared} prepared${result.rareMass ? ` including ${pct(result.rareMass)} too rare to check` : ""}, ${missing} missing` + (hasUnknown ? `, ${unchecked} unchecked` : "") + (result.checkmatedMass ? `, ${lost} checkmated` : "") };
  }
  // What the gaps are, in the same words the rows use: the number on the tab
  // is their total.
  function gapKinds() {
    const missingReply = result.gaps.filter((g) => g.kind === "missing_reply").length;
    const missingBranch = result.gaps.length - missingReply;
    const parts = [];
    if (missingReply) parts.push(countOf(missingReply, "missing reply", "missing replies"));
    if (missingBranch) parts.push(countOf(missingBranch, "missing branch", "missing branches"));
    if (result.omittedGapCount) parts.push(`${result.omittedGapCount} not listed`);
    return parts.join(" · ");
  }
  function summary() {
    const status = result.scannedNodes ? countOf(result.scannedNodes, "position") : "No opponent positions";
    const s = shares();
    const rare = result.rareMass ? html`<span>incl. ${pct(result.rareMass)} too rare to check</span>` : "";
    const unchecked = s.unchecked ? html`<span>${s.unchecked} unchecked</span>` : "";
    return html`<div class="coverage-summary" aria-live="polite"><div><b>${s.prepared} prepared</b><span>${status}</span></div>
      <div class="coverage-mass" role="img" aria-label="${s.aria}"><i class="is-covered" style="width:${(result.coveredMass - result.rareMass) * 100}%"></i><i class="is-rare" style="width:${result.rareMass * 100}%"></i><i class="is-gap" style="width:${result.gapMass * 100}%"></i><i class="is-gap" style="width:${(result.checkmatedMass || 0) * 100}%"></i><i class="is-unknown" style="width:${result.unknownMass * 100}%"></i></div>
      <div class="coverage-totals"><span>${s.missing} missing</span>${s.lost ? html`<span>${s.lost} checkmated</span>` : ""}${rare}${unchecked}</div>
      ${result.totalGapCount ? html`<div class="coverage-kinds">${gapKinds()}</div>` : ""}</div>`;
  }
  function gapRows(readOnly) {
    let markup = readOnly ? "" : html`<div class="coverage-complete-bar"><label class="coverage-selall"><input type="checkbox" id="coverage-selectall" />Select all</label><button type="button" class="btn primary" id="coverage-complete" data-testid="coverage-complete" disabled>Preview replies</button></div>`;
    markup = html`${markup}${result.gaps.map((gap, i) => {
      const path = gap.pathSans.join(" ") || "Start";
      const state = gap.kind === "missing_reply" ? "No reply" : "Missing branch";
      const check = readOnly ? "" : html`<label class="coverage-gap-select"><input type="checkbox" class="coverage-gap-check" data-index="${i}" aria-label="Select ${path + " " + gap.moveSan}" /></label>`;
      return html`<div class="coverage-gap${readOnly ? " is-readonly" : ""}" data-index="${i}">${check}
        <button type="button" class="coverage-gap-body" data-gap="${i}" title="Preview this opponent move"><span class="coverage-gap-path">${path}</span><span class="coverage-gap-line"><b class="coverage-gap-move" data-mt="${encodeLine(gap.fen, [gap.moveUci])}" data-p="0">${gap.moveSan}</b><span class="coverage-gap-meta">${state}</span><b class="coverage-gap-impact">${pct(gap.impact)}</b></span><span class="coverage-gap-track"><i style="width:${gap.impact * 100}%"></i></span></button></div>`;
    })}`;
    return markup;
  }
  // Before the first position the only thing to report is the Maia cold init
  // itself (it fetches ~46 MB), which must show up here instead of leaving the
  // panel at "0 positions" with no explanation.
  function liveText() {
    if (!active) return "";
    return active.init ? maiaInitMessage(active.init) : `Scanning · ${countOf(active.scanned, "position")}`;
  }
  function paint() {
    const el = host();
    if (!el) return;
    const badge = document.getElementById("build-coverage-count");
    if (badge) {
      // The tab's count is what is left to prepare: the gaps the last scan
      // found, which the one line above them spells out ("2 missing replies ·
      // 1 missing branch") so a bare number never stands alone.
      const n = result ? result.totalGapCount || 0 : 0;
      badge.hidden = !n;
      badge.textContent = String(n);
      const text = n ? `${countOf(n, "gap")} from the last scan` : "";
      badge.title = text;
      badge.setAttribute("aria-label", text);
    }
    const c = getContext();
    let body = "";
    if (!c.build) body = "";
    else if (active && !(active.quiet && result)) body = html`<div class="coverage-live" role="status" aria-live="polite">${liveText()}</div>`;
    else if (result) {
      body = summary();
      if (!result.gaps.length) {
        body = html`${body}<div class="coverage-live" role="status">${result.checkmatedMass ? "Checkmate · revise an earlier move" : result.unknownMass + result.rareMass > 0 ? "No gaps in checked positions" : "No gaps"}</div>`;
      } else body = html`${body}${gapRows(c.readOnly)}`;
    } else {
      const maia = downloadState("maia");
      body = html`<div class="coverage-first"><p>Which replies have you not prepared?</p><button type="button" class="btn primary" data-coverage-start data-testid="coverage-start" title="Maia plays your opponents at ${c.rating}">Find gaps${maia.phase === "absent" ? html` <small>${formatMB(maia.bytes)}</small>` : ""}</button></div>`;
    }
    el.innerHTML = body;
    el.querySelector("[data-coverage-start]")?.addEventListener("click", () => void scan().catch(onError));
    // Gaps the panel already showed stay put through a repaint; a new scan's enter.
    enterRows(el, { key: (row) => row.dataset.index != null ? `${row.textContent}` : row.className });
    let preview = null;
    let busy = false;
    const checks = () => [...el.querySelectorAll(".coverage-gap-check")].filter(n => !n.disabled);
    const practice = document.createElement("button");
    practice.className = "btn";
    practice.type = "button";
    practice.textContent = "Add & practice";
    const selectAll = el.querySelector("#coverage-selectall");
    const complete = el.querySelector("#coverage-complete");
    const update = () => {
      const all = checks(), selected = all.filter((n) => n.checked).length;
      if (complete) {
        complete.disabled = practice.disabled = busy || !selected || !valid();
        complete.textContent = selected ? `${preview ? "Add" : "Preview"} ${selected} repl${selected === 1 ? "y" : "ies"}` : preview ? "Select replies" : "Preview replies";
      }
      if (selectAll) { selectAll.checked = selected > 0 && selected === all.length; selectAll.indeterminate = selected > 0 && selected < all.length; }
    };
    selectAll?.addEventListener("change", () => { checks().forEach((n) => { n.checked = selectAll.checked; }); update(); });
    checks().forEach((n) => n.addEventListener("change", update));
    async function submit(train) {
      if (busy) return;
      if (!valid()) { sync(); return; }
      const scanResult = result;
      const isValid = () => result === scanResult && valid() && complete.isConnected;
      const chosen = checks().filter(n => n.checked).map(n => result.gaps[Number(n.dataset.index)]);
      busy = true;
      update();
      try {
        if (preview) {
          const selected = chosen.map(gap => preview.ready.find(item => item.gap === gap));
          await preview.save(selected, train);
          return;
        }
        preview = await previewReplies(chosen, { isValid });
        if (!preview || !isValid()) return;
        for (const box of checks()) {
          const gap = result.gaps[Number(box.dataset.index)];
          const reply = preview.ready.find(item => item.gap === gap);
          const failure = preview.failures.find(item => item.gap === gap);
          box.checked = !!reply;
          box.disabled = !reply;
          if (!reply && !failure) continue;
          const line = document.createElement("div");
          line.className = "coverage-gap-path coverage-reply";
          line.textContent = reply?.line || failure.message;
          box.closest(".coverage-gap").append(line);
        }
        complete.after(practice);
        const reset = document.createElement("button");
        reset.type = "button";
        reset.className = "btn";
        reset.textContent = "Cancel";
        reset.onclick = () => { if (!busy) paint(); };
        practice.after(reset);
      } catch (error) { onError(error); }
      finally { busy = false; update(); }
    }
    complete?.addEventListener("click", () => void submit(false));
    practice.addEventListener("click", () => void submit(true));
    el.querySelectorAll("[data-gap]").forEach((n) => n.addEventListener("click", async () => {
      if (!valid()) { sync(); return; }
      try {
        const gap = result.gaps[Number(n.dataset.gap)];
        await selectNode(gap.nodeId, { previewUci: gap.moveUci });
      } catch (error) { onError(error); }
    }));
  }
  // `quiet` is the rescan after an edit: it keeps the previous result on screen,
  // takes no job card, and reads only the positions the last scan did not.
  async function scan({ quiet = false } = {}) {
    clearTimeout(rescanTimer);
    rescanTimer = null;
    if (!getContext().build) return;
    if (active) {
      if (!quiet) return;
      // The run being replaced no longer reports: close its job card here.
      active.controller.abort();
      if (!active.quiet) getJob().cancelJob("Scan stopped");
    }
    const silent = { startJob() {}, updateJob() {}, completeJob() {}, failJob() {}, cancelJob() {} };
    const job = quiet ? silent : getJob();
    if (!quiet) {
      const requested = key();
      const branch = scope() === "branch" ? getContext().selectedNodeId : null;
      if (job.queueJob("Coverage scan", () => {
        if (requested === key() && (!branch || branch === getContext().selectedNodeId)) return scan();
      })) return;
      scopeNodeId = branch;
    }
    const c = getContext();
    scannedRepertoire = c.build.repertoire_id;
    identity = key();
    if (!quiet) result = null;
    const model = `${c.rating}|${c.modelVersion}`;
    if (predictionsFor !== model || predictions.size > PREDICTION_CAP) predictions = new Map();
    predictionsFor = model;
    const run = { controller: new AbortController(), scanned: 0, key: identity, init: { phase: "session" }, quiet };
    active = run;
    const nodes = c.build.nodes.map((n) => ({ ...n }));
    job.startJob({ id: `coverage-${Date.now()}`, title: "Scanning coverage", tab: "build",
      dock: document.getElementById("coverage-job-dock"), total: 0, onCancel: () => run.controller.abort() });
    // No denominator exists (positions are only known as they are read), so the
    // card's bar stays indeterminate until the first position lands.
    job.updateJob({ phase: "init", message: maiaInitMessage(run.init), current: 0, total: 0 });
    paint(); sync();
    // The first position needs a warm provider. A cold Maia spends seconds to
    // minutes fetching ~46 MB before it answers anything, and that wait used to
    // be invisible: the panel said "Scanning · 0 positions" until the first
    // reply. Watch the provider's own init progress and report the real step.
    const provider = getProvider();
    let unwatchInit = null;
    if (provider && typeof provider.subscribeInitProgress === "function") {
      unwatchInit = provider.subscribeInitProgress((progress) => {
        if (active !== run || !maiaInitMessage(progress)) return;
        run.init = progress;
        job.updateJob({ phase: `init:${progress.phase}`, message: maiaInitMessage(progress) });
        paint();
      });
    }
    try {
      const next = await runCoverageScan({ nodes, myColor: c.build.color, rating: c.rating,
        rootNodeId: scopeNodeId, maxDepth: maxDepth(),
        provider, signal: run.controller.signal, predictions,
        onProgress: ({ scanned }) => {
          if (active !== run) return;
          run.scanned = scanned;
          run.init = null;
          job.updateJob({ phase: "scan", current: scanned, total: 0, message: countOf(scanned, "position") });
          paint();
        } });
      if (active !== run) return;
      if (run.key !== key() || run.controller.signal.aborted) { job.cancelJob("Scan discarded"); return; }
      result = next;
      job.completeJob({ title: "Coverage scanned", message: `${shares().prepared} prepared` });
      onScanned?.();
    } catch (error) {
      if (active !== run) return;
      // The gaps on screen belong to a tree that is gone: a rescan that cannot
      // finish leaves the panel at its Scan prompt.
      if (run.key === key() && identity === run.key) {
        result = null;
        identity = null;
      }
      if (error.name === "AbortError") job.cancelJob("Scan stopped");
      else { job.failJob(error.message); onError(error); }
    } finally {
      unwatchInit?.();
      if (active === run) { active = null; paint(); sync(); }
    }
  }
  function scanIfWarm() {
    if (identity || active || !getContext().build || !canAutoScan?.()) return;
    scopeNodeId = scope() === "branch" ? getContext().selectedNodeId : null;
    void scan({ quiet: true });
  }
  function stopAutomatic() {
    if (active?.quiet) clear();
    clearTimeout(rescanTimer);
    rescanTimer = null;
  }
  return { scan, sync, selectionChanged, clear, paint, invalidate, scanIfWarm, stopAutomatic, isValid: valid };
}
