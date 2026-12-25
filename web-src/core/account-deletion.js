// Fence asynchronous writes from a deleted session until this document unloads.
const deletedOwners = new Set();
export const wasDeleted = owner => deletedOwners.has(owner);
const DELETED_KEY = "prepforge.account-deleted";

export function endDeletedSession(state, owner, broadcast = true) {
  deletedOwners.add(owner);
  if (state.accountUserId === owner) {
    state.signedIn = false;
    state.ownerGeneration = (state.ownerGeneration || 0) + 1;
  }
  if (broadcast) {
    try {
      localStorage.setItem(DELETED_KEY, owner);
      localStorage.removeItem(DELETED_KEY);
    } catch { /* storage may be blocked */ }
  }
}

export function watchAccountDeletion(state, cleanup) {
  window.addEventListener("storage", async event => {
    if (event.key !== DELETED_KEY || !event.newValue) return;
    const owner = event.newValue;
    endDeletedSession(state, owner, false);
    await cleanup(owner);
    if (state.accountUserId === owner) window.location.reload();
  });
}
