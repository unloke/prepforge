// Runs the Track B weak-spot finder (scout-tilt.js) once per finished game set and
// speed, both colours, on the shared Maia3 worker. Result: state.tilt =
// { scope, state: "loading" | "ready" | "failed", targets: { white, black } }.

import { createEnrichPipeline } from "../enrich-pipeline.js";
import { hashGameIdsForScope } from "../scout.js";

const BATCH = 32;

export function createTiltRun({ getState, ready, games, rating, onProgress, render, debounceMs = 300 }) {
  const pipeline = createEnrichPipeline({ debounceMs, run });
  const scopeOf = (s) => `${s.activeSpeed || "all"}|${s.games.length}|${hashGameIdsForScope(s.games)}`;

  async function run(gen) {
    const state = getState();
    if (!state?.games?.length || !ready()) return;
    const scope = scopeOf(state);
    if (state.tilt?.scope === scope) return;
    const tilt = { scope, state: "loading", targets: {} };
    state.tilt = tilt;
    onProgress({ phase: "maia", done: 0, total: 0 });
    const live = () => gen === pipeline.generation && getState() === state && state.tilt === tilt;
    try {
      const [{ getSharedMaia3Provider }, { findTiltTargets }] = await Promise.all([
        import("../engine/maia3-provider.js"),
        import("../scout-tilt.js"),
      ]);
      const provider = getSharedMaia3Provider();
      for (const color of ["white", "black"]) {
        const list = games(color);
        if (!list.length) continue;
        const read = async (fens, progress) => {
          const out = [];
          for (let i = 0; i < fens.length; i += BATCH) {
            if (!live()) throw new Error("superseded");
            out.push(...(await provider.batch("positionReadBatch", { fens: fens.slice(i, i + BATCH), rating: rating(color) })));
            progress(out.length);
          }
          return out;
        };
        tilt.targets[color] = await findTiltTargets(list, color, read, {
          onProgress: (p) => live() && onProgress({ phase: "maia", ...p }),
        });
      }
      if (live()) tilt.state = "ready";
    } catch {
      if (live()) tilt.state = "failed";
    } finally {
      // A superseded run leaves no scope behind, so the next schedule runs again.
      if (tilt.state === "loading" && state.tilt === tilt) state.tilt = null;
      pipeline.settled(gen);
      if (live()) render();
    }
  }

  return pipeline;
}
