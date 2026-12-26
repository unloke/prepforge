import { deleteOwnerCheckpoints } from "./analyze-checkpoint.js";
import { clearScoutRuns } from "./scout-history.js";
import { deleteOwnerOutbox } from "./outbox-db.js";
import { storedSession, storeSession } from "./controllers/session-store.js";
import { LAST_BUILD_KEY, LAST_BUILD_SIDE_KEY } from "./build-layout-prefs.js";
import { historyKey, memoPrefix, rehearsalPrefix, previewPrefix, shapePrefix, playKey, gamesKey,
  caughtUpPrefix, tasksKey, returnPrefix, teamKey } from "./account-keys.js";

function removeKeys(storage, keys, prefixes) {
  for (let i = storage.length - 1; i >= 0; i--) {
    const key = storage.key(i);
    if (keys.includes(key) || prefixes.some(prefix => key.startsWith(prefix))) storage.removeItem(key);
  }
}

// Run every store even when one storage API is disabled or blocked.
export async function eraseAccountData(owner) {
  if (!owner) throw new Error("Missing account");
  const results = await Promise.allSettled([
    async () => {
      const keys = [historyKey(owner), playKey(owner), gamesKey(owner), tasksKey(owner)];
      if (storedSession()?.id === owner) {
        keys.push(LAST_BUILD_KEY, LAST_BUILD_SIDE_KEY, "prepforge.lichess_username", "prepforge.maia_auto_rating");
        storeSession(null);
        if (storedSession()?.id === owner) throw new Error("Session removal failed");
      }
      removeKeys(localStorage, keys, [memoPrefix(owner), rehearsalPrefix(owner), previewPrefix(owner), shapePrefix(owner), caughtUpPrefix(owner)]);
    },
    async () => removeKeys(sessionStorage, [teamKey(owner)], [returnPrefix(owner)]),
    () => deleteOwnerCheckpoints(owner),
    () => clearScoutRuns(owner),
    () => deleteOwnerOutbox(owner),
  ].map(run => run()));
  return results.every(result => result.status === "fulfilled" && result.value !== false);
}
