import { wasDeleted } from "./core/account-deletion.js";
export const OUTBOX_DATABASE = "prepforge-sync-outbox";
const STORE = "owners";
const ownerKey = (owner) => String(owner || "anon");

let cachedDbPromise = null;
let cachedIndexedDb = null;

function openDatabase() {
  if (cachedDbPromise && cachedIndexedDb === indexedDB) return cachedDbPromise;
  const idb = indexedDB;
  cachedIndexedDb = idb;
  cachedDbPromise = new Promise((resolve, reject) => {
    const request = idb.open(OUTBOX_DATABASE, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onerror = () => { cachedDbPromise = null; reject(request.error); };
    request.onblocked = () => { cachedDbPromise = null; reject(new Error("Outbox database blocked; close other tabs")); };
    request.onsuccess = () => {
      const db = request.result;
      const drop = () => { if (cachedIndexedDb === idb) cachedDbPromise = null; };
      db.onversionchange = () => { drop(); db.close(); };
      db.onclose = drop;
      resolve(db);
    };
  });
  return cachedDbPromise;
}

// One read/merge/write transaction per save, so concurrent tabs never lose
// each other's ops. ``merge`` is the caller's (outbox-state.js composes one from
// each feature's rules): this store knows no feature's shape. Tombstones are
// kept: there is no enforced server replay horizon, and a suspended tab may
// still hold settled work.
async function update(owner, incoming, settled, merge) {
  const writing = incoming !== null || settled !== null;
  const db = await openDatabase();
  if (writing && wasDeleted(owner)) return;
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, writing ? "readwrite" : "readonly");
    const store = tx.objectStore(STORE);
    let value;
    let failure;
    tx.oncomplete = () => resolve(value);
    tx.onabort = tx.onerror = () => reject(failure || tx.error || new Error("Outbox transaction aborted"));
    const read = store.get(ownerKey(owner));
    read.onsuccess = () => {
      try {
        value = merge(read.result?.state ?? null, incoming, settled);
        if (writing) store.put({ version: 1, state: value }, ownerKey(owner));
      } catch (error) {
        failure = error;
        tx.abort();
      }
    };
  });
}

export async function deleteOwnerOutbox(owner) {
  const db = await openDatabase();
  await new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, "readwrite");
    tx.oncomplete = () => resolve();
    tx.onabort = tx.onerror = () => reject(tx.error);
    tx.objectStore(STORE).delete(ownerKey(owner));
  });
}

/** A guest who signs in to an account keeps the edits not sent yet: the server
 * moved the repertoires and sessions they belong to. */
export async function moveOwnerOutbox(from, to, merge) {
  const db = await openDatabase();
  await new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, "readwrite");
    const store = tx.objectStore(STORE);
    tx.oncomplete = () => resolve();
    tx.onabort = tx.onerror = () => reject(tx.error);
    store.get(ownerKey(from)).onsuccess = ({ target: { result: left } }) => {
      if (!left) return;
      store.get(ownerKey(to)).onsuccess = ({ target: { result: kept } }) => {
        const settled = Object.fromEntries(Object.entries(left.state).map(([key, slice]) => [key, slice.settled]));
        store.put({ version: 1, state: merge(kept?.state ?? null, left.state, settled) }, ownerKey(to));
        store.delete(ownerKey(from));
      };
    };
  });
}

export function loadDurableOutbox(owner, merge) { return update(owner, null, null, merge); }

export function saveDurableOutbox(owner, state, settled, merge, { cloned = false } = {}) {
  // Snapshot before the async open: callers may clear their live queues next.
  return update(owner, cloned ? state : structuredClone(state), cloned ? (settled ?? null) : structuredClone(settled ?? null), merge);
}

/** Confirmed history is retained; clearing never deletes another tab's work. */
export function clearDurableOutbox(owner, merge) { return loadDurableOutbox(owner, merge); }
