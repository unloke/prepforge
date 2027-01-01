import { appState, trainState } from "../core/state.js";
import { currentOwnerId } from "../core/api.js";
import { countOf } from "../plural.js";
import { openTrainPicker, trainRepertoireItems } from "../train-picker.js";
import { loadRehearsal } from "../train-rehearsal.js";
import { roundWaits } from "./train-due.js";

// Home's other way to drill: a whole repertoire, move by move.

// Every move of one repertoire: the one in scope, the only one there is, or the
// one a rehearsal was left in. With none of those, the button asks which.
function rehearsed(reps) {
  const scope = trainState.trainScope?.repertoireId;
  const drillable = reps.filter((r) => r.health?.trainable !== 0);
  const paused = (rep) => loadRehearsal(currentOwnerId(), rep.id);
  const rep = scope ? drillable.find((r) => String(r.id) === scope) : drillable.length === 1 ? drillable[0] : drillable.find(paused);
  return { rep, paused: rep ? paused(rep) : null, some: drillable.length > 0 };
}

export function paintRehearse(reps, next) {
  const { rep, paused, some } = rehearsed(reps), button = document.getElementById("start-rehearse");
  const name = rep && !trainState.trainScope?.repertoireId && reps.length > 1 ? `${rep.name} · ` : "";
  button.textContent = paused ? `Resume ${name || "rehearsal "}${paused.done + 1} / ${paused.total}`
    : rep?.health ? `Rehearse all ${countOf(rep.health.trainable, "move")}` : "Rehearse";
  // A round that already asks every move has nothing to add to.
  const covered = roundWaits(next) && !next.resumed && next.targets >= (rep?.health?.trainable || Infinity);
  document.querySelector(".train-rehearse")?.toggleAttribute("hidden", !some || (covered && !paused));
  document.getElementById("restart-rehearse").hidden = !paused;
}

export async function rehearse(button, reps, openTrain, fresh = false) {
  const { rep } = rehearsed(reps);
  if (rep) return openTrain({ mode: "all_lines", repertoireId: String(rep.id), fresh });
  openTrainPicker(button, { label: "Rehearse", items: trainRepertoireItems(appState), onChange: ([id]) => void openTrain({ mode: "all_lines", repertoireId: id }) });
}
