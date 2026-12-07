// Serializes Scout session initialization — prevents parallel initScoutState runs.

/**
 * What a new Start may reuse from a previous same-username session.
 * Deep-scan and explorer rows are bound to the previous game set; a new Start
 * rebuilds games from newest, so those must not leak into the next report.
 * The Stockfish prep-tree cache is FEN-keyed and safe to keep.
 */
export function scoutStateCarryover(prevState, username) {
  const sameUser = prevState?.username === username;
  return {
    activeSpeed: sameUser ? prevState.activeSpeed : "all",
    ecoCache: sameUser ? prevState.ecoCache || new Map() : new Map(),
    sfTreeCaches: sameUser && prevState.sfTreeCaches ? prevState.sfTreeCaches : { single: new Map(), mpv: new Map() },
    engineByColor: {},
    explorerByColor: {},
  };
}

export function createScoutInitGuard() {
  let generation = 0;
  let initializing = false;

  return {
    get isInitializing() {
      return initializing;
    },
    get generation() {
      return generation;
    },
    tryBegin() {
      if (initializing) return null;
      initializing = true;
      return ++generation;
    },
    finish(token) {
      if (token === generation) initializing = false;
    },
    invalidate() {
      generation += 1;
      initializing = false;
    },
    isCurrent(token) {
      return token === generation;
    },
  };
}