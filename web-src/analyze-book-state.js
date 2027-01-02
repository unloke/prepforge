import { analysisState, appState } from "./core/state.js";
import { api, currentOwnerId, postJson, setStatus, setStatusError } from "./core/api.js";
import { rememberHandoff } from "./handoff-context.js";
import { preloadCoach, _coachReady } from "./coach/coach-loader.js";
import { bookRepFromTree } from "./analyze-book-tree.js";
import { preparedMove } from "./prep-match.js";
import { onRepertoireChanged } from "./repertoire-changes.js";

// Analyze ↔ repertoire sync ("the book"). The module is lazy; this is the one
// cached copy of the active repertoire trees the Analyze coach walks.
//   - opponent leaves the book → "Add it in Build" inline action at the
//     departure node
//   - the player leaves their own book → "Add to training" records one recall miss
//     (POST /api/train/record-miss) so the move leads the next smart session

let editRepertoire, analysisSelfSide, onBookReady;

export function createBook(deps) {
  ({ editRepertoire, analysisSelfSide, onBookReady } = deps);
  return { ensureBookLoaded, updateBookline };
}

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
    rememberHandoff, postJson, setStatus, setStatusError, editRepertoire, analysisSelfSide, onBookReady,
  })).catch((error) => { bookActionsPromise = null; throw error; });
  return bookActionsPromise;
}

export async function ensureBookLoaded(refresh = false) {
  return (await loadBookActions()).ensureBookLoaded(refresh);
}

export async function updateBookline() {
  return (await loadBookActions()).updateBookline();
}


// The loaded repertoire trees, for the Analyze report's "left prep at" row. The
// cache above is this module's own (analyze-book.js fills it), so a reader never
// loads it twice.
export function getBookReps() {
  return appState.signedIn && bookState.owner === currentOwnerId() && bookState.loaded ? bookState.reps : [];
}

// What the reader's repertoires answer in a position, for the coach's advice.
export const preparedReply = (fen, played) => preparedMove(fen, getBookReps(), analysisSelfSide(), played);

// Runs `say` when the repertoires come in after the coach first spoke without them.
export function onBookArrival(say) {
  if (getBookReps().length) return;
  void ensureBookLoaded().then(() => { if (getBookReps().length) say(); }).catch(() => {});
}
