import { stockfishBudget } from "../engine/compute-budget.js";
import { prepareCoverageReply } from "../coverage-plan.js";

export async function previewCoverageReplies(gaps, { isValid }, deps) {
  const { isBuildReadOnly, isBrowserEngineAvailable, unavailableMessage, notices,
    hardFlushBuild, captureBuildContext, getBuild, effectiveMaiaRating, effectiveStockfishDepth,
    getGenerator, getProvider, showConfirmModal, postBuildWrite, classifySyncError, hydrateBuild,
    trainRepertoire } = deps;
  if (isBuildReadOnly()) throw new Error("Copy this repertoire to add replies");
  if (!isBrowserEngineAvailable()) throw new Error(unavailableMessage);
  if (notices.isBusy()) throw new Error("Another job is running");
  await hardFlushBuild();
  if (!isValid()) throw new Error("Preparation changed; check again");
  const isCurrent = captureBuildContext();
  const snapshot = getBuild();
  const controller = new AbortController();
  const ready = [], failures = [];
  const rating = effectiveMaiaRating();
  notices.startJob({ id: `coverage-preview-${Date.now()}`, title: "Previewing replies",
    tab: "build", dock: document.getElementById("coverage-job-dock"), total: gaps.length,
    onCancel: () => controller.abort() });
  try {
    const [{ runBrowserBuildGenerate }, { createEngineProvider }] = await Promise.all([
      getGenerator(), import("../engine/stockfish-provider.js"),
    ]);
    const depth = effectiveStockfishDepth();
    const pending = gaps.values();
    async function worker() {
      const engine = createEngineProvider({ maxDepth: depth, maxMultipv: 8 });
      try {
        for (const gap of pending) {
          if (controller.signal.aborted || !isCurrent() || !isValid()) return;
          try {
            ready.push(await prepareCoverageReply({
              build: snapshot, gap, signal: controller.signal, rating, depth,
              generate: options => runBrowserBuildGenerate({
                ...options, maiaProvider: getProvider(), engineProvider: engine,
              }),
            }));
          } catch (error) {
            if (error.name === "AbortError") { controller.abort(); return; }
            failures.push({ gap, message: error.message });
          }
          notices.updateJob({ current: ready.length + failures.length, total: gaps.length,
            message: `${ready.length} ready, ${failures.length} failed` });
        }
      } finally {
        await engine.close?.();
      }
    }
    const count = Math.min(gaps.length, stockfishBudget.snapshot().limit);
    const results = await Promise.allSettled(Array.from({ length: count }, worker));
    const failed = results.find(result => result.status === "rejected");
    if (failed) throw failed.reason;
    if (controller.signal.aborted || !isCurrent() || !isValid()) {
      notices.cancelJob("Reply preview stopped");
      return;
    }
    if (!ready.length) throw new Error(failures.map(f => f.message).join("; ") || "No replies generated");
    notices.completeJob({ title: "Replies previewed", message: `${ready.length} ready, ${failures.length} failed` });
    return { ready, failures, save };
  } catch (error) {
    if (error.name === "AbortError") notices.cancelJob("Reply preview stopped");
    else { if (notices.isBusy()) notices.failJob(error.message); throw error; }
  }

  async function save(selected, train) {
    if (!selected.length || selected.some(item => !ready.includes(item))) throw new Error("Invalid selection");
    await hardFlushBuild();
    if (!isCurrent() || !isValid() || isBuildReadOnly()) throw new Error("Preparation changed; check again");
    // The API validates every parent against this subtree, even after a
    // concurrent edit. Keep the scan's anchor through preview and commit.
    const scope = selected[0].gap.scopeId;
    if (selected.some(row => row.gap.scopeId !== scope)) throw new Error("Mixed scan branches");
    const root = snapshot.nodes.find((n) => scope == null ? n.depth === 0 : n.id === scope);
    if (!root || root.is_enabled === false) throw new Error("Preparation changed; check again");
    const changes = selected.flatMap((r, index) => r.plan.changes.map((change) => {
      const renamed = { ...change };
      for (const field of ["tempId", "parentRef", "nodeRef"]) {
        if (typeof renamed[field] === "string" && renamed[field].startsWith("tmp-")) {
          renamed[field] = `tmp-coverage-${index}-${renamed[field].slice(4)}`;
        }
      }
      return renamed;
    }));
    const request = {
      repertoire_id: snapshot.repertoire_id,
      root_node_id: root.id, plan: { rootNodeId: root.id, changes },
      operation_id: crypto.randomUUID(),
    };
    let payload;
    try { payload = await postBuildWrite("/api/build/generate/apply-plan", request); }
    catch (error) {
      if (!classifySyncError(error).retriable || !isCurrent()) throw error;
      const retry = await showConfirmModal({ title: "Save not confirmed",
        body: error.message, okLabel: "Retry same save" });
      if (!retry || !isCurrent()) throw error;
      payload = await postBuildWrite("/api/build/generate/apply-plan", request);
    }
    if (isCurrent()) {
      await hydrateBuild(payload, selected[0].rootNodeId);
      if (train && isCurrent()) {
        const targets = selected.flatMap((r, index) => r.ownNodeRefs.map((ref) =>
          payload.id_map?.[`tmp-coverage-${index}-${ref.slice(4)}`]));
        if (!targets.length || targets.some(id => !id)) throw new Error("Saved replies could not be located; reopen training");
        await trainRepertoire(snapshot.repertoire_id, { targetNodeIds: targets, fresh: true, onlyTargetNodes: true });
      }
    }
  }
}
