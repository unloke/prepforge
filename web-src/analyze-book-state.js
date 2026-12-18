import { analysisState, appState } from "./core/state.js";
import { api, currentOwnerId, postJson, setStatus, setStatusError } from "./core/api.js";
import { rememberHandoff, takeHandoff } from "./handoff-context.js";
import { preloadCoach, _coachReady } from "./coach/coach-loader.js";
import { bookRepFromTree } from "./analyze-book-tree.js";
import { onRepertoireChanged } from "./repertoire-changes.js";

// Analyze ↔ repertoire sync ("the book"). The module is lazy; this is the one
// cached copy of the active repertoire trees the Analyze coach walks.
//   - opponent leaves the book → "Add it in Build" inline action at the
//     departure node
//   - the player leaves their own book → "Add to training" records one recall miss
//     (POST /api/train/record-miss) so the move leads the next smart session

let editRepertoire, analysisSelfSide, getBuildNode, isBuildReadOnly, localBoardInfo, onBuildBoardMove, setBuildEngineArrow;

export function createBook(deps) {
  ({ editRepertoire, analysisSelfSide, getBuildNode, isBuildReadOnly, localBoardInfo, onBuildBoardMove, setBuildEngineArrow } = deps);
  return { ensureBookLoaded, updateBookline };
}

// ---------------------------------------------------------------------------
// Analyze ↔ repertoire sync ("the book"). Lazily loads the user's ACTIVE
// repertoire trees once per visit and, on every Analyze position change, walks
// the explored move path against them (path-based, like the recap's departure
// detection — transpositions intentionally don't count). The coach only speaks
// on the in-book → out-of-book TRANSITION: if a branch was never prepped the
// in-book state never held, so nothing nags (and in-book shows nothing at all).
//   - opponent leaves the book → "Add it in Build" inline action at the
//     departure node
//   - the player leaves their own book → "Add to training" records one recall miss
//     (POST /api/train/record-miss) so the move leads the next smart session
// ---------------------------------------------------------------------------
const bookState = {
  generation: 0,
  loaded: false,
  loading: null,
  reps: [], // { id, name, color, rootId, children: Map("parentId|uci" -> node), kids: Map(parentId -> [node]) }
};

// Repertoire changes make this copy stale. A change that carries the tree just
// loaded (what /api/build/load returns) for a repertoire the loaded book already
// holds swaps it in place, so the next Analyze look does not refetch every active
// repertoire after each Build save. Anything else (a repertoire the book does not
// hold, a load in flight, an activation change or a delete) drops the copy so the
// next Analyze look refetches.
function invalidateBook(hydrated = null) {
  const at = hydrated && bookState.loaded
    ? bookState.reps.findIndex((rep) => String(rep.id) === String(hydrated.repertoire_id)) : -1;
  const fresh = at >= 0
    ? bookRepFromTree({ id: hydrated.repertoire_id, name: hydrated.name, color: hydrated.color, root_fen: hydrated.nodes?.find((node) => !node.parent_id)?.fen, nodes: hydrated.nodes })
    : null;
  if (fresh) {
    bookState.reps = bookState.reps.map((rep, index) => (index === at ? fresh : rep));
    return;
  }
  bookState.generation++;
  bookState.loaded = false;
  bookState.loading = null;
  bookState.reps = [];
}
onRepertoireChanged(({ tree }) => invalidateBook(tree));

let bookActionsPromise = null;
function loadBookActions() {
  bookActionsPromise ||= import("./analyze-book.js").then(({ createBookActions }) => createBookActions({
    bookState, appState, analysisState, currentOwnerId, api, loadCoach: () => (_coachReady || preloadCoach()),
    rememberHandoff, takeHandoff, postJson, setStatus, setStatusError, editRepertoire, analysisSelfSide,
    getBuildNode, isBuildReadOnly, localBoardInfo, onBuildBoardMove, setBuildEngineArrow,
  })).catch((error) => { bookActionsPromise = null; throw error; });
  return bookActionsPromise;
}

export async function ensureBookLoaded() {
  return (await loadBookActions()).ensureBookLoaded();
}

export async function updateBookline() {
  return (await loadBookActions()).updateBookline();
}


// The loaded repertoire trees, for the Analyze report's "left prep at" row. The
// cache above is this module's own (analyze-book.js fills it), so a reader never
// loads it twice.
export function getBookReps() {
  return bookState.reps;
}
