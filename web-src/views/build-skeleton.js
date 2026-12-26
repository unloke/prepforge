import { paintShape, rememberShape } from "../shape.js";
import { LAST_BUILD_KEY, LAST_BUILD_SIDE_KEY, readLayoutPref } from "../build-layout-prefs.js";

const REGIONS = ["build-rep-name", "build-atlas", "build-branchbar", "builder-tree"];

export const rememberBuildShape = () => rememberShape("build", REGIONS);

export function paintBuildSkeleton() {
  if (paintShape("build", REGIONS)) return;
  for (const id of REGIONS) {
    const el = document.getElementById(id);
    if (el) el.innerHTML = "";
  }
}

// The side the board will face, so it does not turn over when the tree lands.
export const loadingSide = (id, list) => (list || []).find((rep) => String(rep.id) === String(id))?.color
  || (!id || String(id) === readLayoutPref(LAST_BUILD_KEY) ? readLayoutPref(LAST_BUILD_SIDE_KEY) : null);
