import { appState, buildState, notices } from "./core/state.js";
import { BROWSER_ENGINE_UNAVAILABLE, currentOwnerId, postJson, setStatusError } from "./core/api.js";
import { MAX_PLAN_CHANGES } from "./generated/shared-constants.js";
import { buildRole } from "./share-roles.js";
import { postBuildWrite } from "./build-write.js";
import { effectiveMaiaRating, effectiveStockfishDepth } from "./core/prefs.js";
import { showConfirmModal } from "./core/modals.js";
import { isHandheld } from "./engine/engine-ladder.js";
import { buildDockFolded, buildDockTab, hasPendingBuildOpsFor, isBuildReadOnly } from "./build-entry.js";
import { isBrowserEngineAvailable } from "./engine/stockfish-provider.js";
import { getSharedMaia3Provider, peekSharedMaia3Provider } from "./engine/maia3-provider.js";
import { classifySyncError } from "./sync-errors.js";

// Coverage, the Build inspector's second tool: the lazy controller, the scan
// button, and the reply preview run that fills the gaps. The shell wires the
// header controls; this module owns what they drive.

let selectBuildNode, hardFlushBuild, captureBuildContext, hydrateBuild, trainRepertoire,
  preloadBuildGen;

export function createCoverage(deps) {
  ({ selectBuildNode, hardFlushBuild, captureBuildContext, hydrateBuild, trainRepertoire,
    preloadBuildGen } = deps);
  return { ensureCoverageView, runCoverageScanUI, previewCoverageReplies,
    get coverageView() { return coverageView; } };
}

// ----- Coverage workbench (Build inspector) ------------------------------------
export let coverageView = null;
let coverageViewReady = null;

export function ensureCoverageView() {
  if (!coverageViewReady) {
    coverageViewReady = import("./controllers/coverage.js").then(({ createCoverageController }) => {
      coverageView = createCoverageController({
        getContext: () => ({ build: buildState.build, ownerId: currentOwnerId(),
          ownerGeneration: appState.ownerGeneration, rating: effectiveMaiaRating(),
          selectedNodeId: buildState.buildCurrentNodeId, readOnly: isBuildReadOnly() }),
        getProvider: () => getSharedMaia3Provider(), selectNode: selectBuildNode,
        canAutoScan: () => buildDockTab === "coverage" && !buildDockFolded() &&
          appState.currentView === "build" && !document.hidden && !notices.isBusy() &&
          !isHandheld(navigator) && !navigator.connection?.saveData &&
          !!peekSharedMaia3Provider()?.isAvailable(),
        saveMeasurements, previewReplies: previewCoverageReplies, getJob: () => notices,
        onError: (error) => setStatusError(error.message),
      });
      return coverageView;
    }).catch((error) => { coverageViewReady = null; throw error; });
  }
  return coverageViewReady;
}

async function saveMeasurements({ build }, measured, isCurrent) {
  if (buildRole(build) !== "owner" || !Number.isInteger(build.revision) || hasPendingBuildOpsFor(build.repertoire_id)) return;
  if (!measured.size) return;
  const updates = [...measured];
  for (let i = 0; i < updates.length && isCurrent(); i += MAX_PLAN_CHANGES) {
    const probabilities = Object.fromEntries(updates.slice(i, i + MAX_PLAN_CHANGES));
    const { saved } = await postJson("/api/build/reply-probabilities", {
      repertoire_id: build.repertoire_id, revision: build.revision, probabilities,
    });
    if (!isCurrent()) return;
    for (const id of saved) {
      const node = buildState.buildNodeById.get(id);
      if (node && node.maia_probability == null) node.maia_probability = probabilities[id];
    }
  }
}

export async function runCoverageScanUI() {
  try { await (await ensureCoverageView()).scan(); }
  catch (error) { setStatusError(error.message); }
}

export async function previewCoverageReplies(gaps, options) {
  const owner = currentOwnerId(), generation = appState.ownerGeneration;
  const mod = await import("./controllers/coverage-replies.js");
  if (owner !== currentOwnerId() || generation !== appState.ownerGeneration || !options.isValid()) return;
  return mod.previewCoverageReplies(gaps, options, {
    isBuildReadOnly, isBrowserEngineAvailable, unavailableMessage: BROWSER_ENGINE_UNAVAILABLE,
    notices, hardFlushBuild, captureBuildContext, getBuild: () => buildState.build,
    effectiveMaiaRating, effectiveStockfishDepth, getGenerator: () => preloadBuildGen(),
    getProvider: getSharedMaia3Provider, showConfirmModal, postBuildWrite, classifySyncError,
    hydrateBuild, trainRepertoire,
  });
}

