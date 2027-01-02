// The Build view: the open repertoire, its tree and the local-first sync queue.
// Written by the Build controllers (build-entry.js, controllers/build-session.js, controllers/sync.js) and views/build*.js.
export const buildState = {
  build: null,
  buildLoading: false,
  buildLoadTarget: null,
  buildFailed: false,
  deadLink: false, // a share link that no longer opens
  buildLoadRequest: null,
  buildNodeById: new Map(),
  buildCurrentNodeId: null,
  // The owner's per-node mastery for the open tree (build-mastery.js):
  // { repertoireId, revision, byNode: Map(nodeId -> state) }, or null.
  buildMastery: null,
  buildBranchChoiceId: null,
  // The node a move just created, so the tree can show it arriving once. Cleared
  // on the next add (or on a fresh tree), never persisted: it is a cue, not state.
  buildJustAddedId: null,
  // Changes made here, newest last, for Ctrl/Cmd+Z: { op, inverse }.
  buildEdits: [],
  // Opening names the Explorer reported, by position (FEN without the clocks).
  buildOpeningByFen: new Map(),
  // ---- The edit queue (build-ops.js) ------------------------------------------
  buildOps: [], // edits not saved yet, in the order they were made
  buildSending: new Set(), // ids of the edits a request is carrying now
  buildSettled: [], // ids of edits that left the queue in this session
  buildCuts: new Map(), // queued delete's id -> the nodes it took out of the open tree
  buildRevisions: {}, // saved delete's id -> the logged write that did it
  buildUndoCard: null, // closes the open Undo card, letting its delete go out
  buildTmpCounter: 0, // monotonic source of `tmp-N` provisional ids
  buildIdMap: {}, // tmp -> real id, accumulated across reconciles this session
  buildFlushTimer: null, // idle-debounce handle
  buildFlushing: null, // in-flight flush promise (hard flush awaits it)
  buildSyncState: "saved", // saved | dirty | syncing | error
  buildSyncRetry: 0, // exponential-backoff attempt counter
};
