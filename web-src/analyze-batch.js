export function createBatchSwitcher({ openLocalReport, analysisState, recallAnalysis, runAnalysis, invalidateAnalysisSource, sourceIsCurrent, isBusy, setStatus, running = () => null }) {
  return async (summary, index, host) => {
    const batchPgn = analysisState.analysisMultiPgn;
    if (!batchPgn) {
      host.hidden = true;
      host.innerHTML = "";
      setStatus("Paste the games again to switch between them", { severity: "warning" });
      return;
    }
    const game = summary.games?.find(game => game.index === index);
    if (!game || game.status === "failed") return;
    const select = host.querySelector("select");
    // A finished game opens at any time; the batch goes on with the others behind it.
    const run = running();
    const ready = game.review === "ready" || !!game.result;
    if (isBusy() && !(ready && (!run || run.free()))) {
      if (select) select.value = String(summary.selected_index);
      setStatus(run && !ready ? `Game ${index + 1} is not reviewed yet` : "Another job is already running");
      return;
    }
    if (summary.local && !game.result) return runAnalysis({ mode: "multi", selectIndex: index, fromBatch: true, priorGames: summary.games });
    if (!game.game_id && !game.result) return;
    const seq = invalidateAnalysisSource();
    run?.follow(seq);
    analysisState.analysisMultiPgn = batchPgn;
    host.setAttribute("aria-busy", "true");
    if (select) select.disabled = true;
    let missing = false;
    try {
      const loaded = game.result ? await openLocalReport(game.result, seq) : await recallAnalysis(game.game_id, game, { sourceSeq: seq, onMissing: () => { missing = true; } });
      if (!sourceIsCurrent(seq)) return;
      if (loaded) {
        summary.selected_index = index;
        summary.selected_game_id = game.game_id;
        analysisState.analysisSourcePgn = analysisState.analysis.pgn;
        setStatus("");
      } else if (missing) {
        host.setAttribute("aria-busy", "false");
        if (select) { select.disabled = false; select.value = String(summary.selected_index); }
        await runAnalysis({ mode: "multi", selectIndex: index, fromBatch: true, priorGames: summary.games });
      } else if (select) {
        select.value = String(summary.selected_index);
      }
    } finally {
      if (sourceIsCurrent(seq)) {
        host.setAttribute("aria-busy", "false");
        if (select) select.disabled = false;
      }
    }
  };
}
