// IndexedDB cache for personalized Track B opponent digital twins (~2.7 MB each).
// Shared by Scout (instant reload on re-open) and Train -> Play (sparring against a
// scouted opponent's personalized neural policy).
// Best-effort & dependency-injectable (`idb`), unit-tested with fake-indexeddb.

const DB_NAME = "prepforge-opponent-twins";
const STORE = "twins";
const WEIGHTS_STORE = "weights";
const DB_VERSION = 1;
export const MAX_CACHED_TWINS = 12;

function defaultIdb() {
  return typeof indexedDB !== "undefined" ? indexedDB : null;
}

export function opponentTwinKey({ username, speed = "all", modelId = "maia3-5m" } = {}) {
  return `${String(modelId || "maia3-5m")}|${String(username || "").trim().toLowerCase()}|${String(speed || "all")}`;
}

function openDb(idb) {
  return new Promise((resolve, reject) => {
    let req;
    try {
      req = idb.open(DB_NAME, DB_VERSION);
    } catch (err) {
      reject(err);
      return;
    }
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
      if (!db.objectStoreNames.contains(WEIGHTS_STORE)) db.createObjectStore(WEIGHTS_STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error("opponent twin IDB open failed"));
    req.onblocked = () => reject(new Error("opponent twin IDB open blocked"));
  });
}

function runTx(db, mode, fn, storeName = STORE) {
  return new Promise((resolve, reject) => {
    let tx;
    try {
      tx = db.transaction(storeName, mode);
    } catch (err) {
      reject(err);
      return;
    }
    const store = tx.objectStore(storeName);
    let holder;
    try {
      holder = fn(store);
    } catch (err) {
      reject(err);
      return;
    }
    tx.oncomplete = () => resolve(holder && holder.value !== undefined ? holder.value : undefined);
    tx.onerror = () => reject(tx.error || new Error("opponent twin IDB tx failed"));
    tx.onabort = () => reject(tx.error || new Error("opponent twin IDB tx aborted"));
  });
}

function reqValue(store, op, ...args) {
  const holder = { value: undefined };
  const r = store[op](...args);
  r.onsuccess = () => {
    holder.value = r.result;
  };
  return holder;
}

export async function getCachedOpponentTwin(key, { idb = defaultIdb() } = {}) {
  if (!idb || !key) return null;
  let db = null;
  try {
    db = await openDb(idb);
    const rec = await runTx(db, "readonly", (store) => reqValue(store, "get", key));
    return rec || null;
  } catch {
    return null;
  } finally {
    try { db?.close(); } catch { /* ignore */ }
  }
}

export async function listCachedOpponentTwins({ idb = defaultIdb() } = {}) {
  if (!idb) return [];
  let db = null;
  try {
    db = await openDb(idb);
    const all = await runTx(db, "readonly", (store) => reqValue(store, "getAll"));
    return (all || [])
      .map((r) => ({
        key: r.key,
        username: r.username,
        speed: r.speed,
        modelId: r.modelId,
        gamesHash: r.gamesHash,
        elo: r.elo,
        tier: r.tier,
        nMoves: r.nMoves,
        gameCount: r.gameCount,
        createdAt: r.createdAt,
        bytes: r.bytes || 0,
      }))
      .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  } catch {
    return [];
  } finally {
    try { db?.close(); } catch { /* ignore */ }
  }
}

export async function putCachedOpponentTwin(record, { idb = defaultIdb(), maxEntries = MAX_CACHED_TWINS } = {}) {
  if (!idb || !record?.key) return false;
  let db = null;
  try {
    db = await openDb(idb);
    const all = await runTx(db, "readonly", (store) => reqValue(store, "getAll"));
    const others = (all || [])
      .filter((r) => r.key !== record.key)
      .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    const toEvict = others.slice(Math.max(0, maxEntries - 1)).map((r) => r.key);
    await runTx(db, "readwrite", (store) => {
      for (const oldKey of toEvict) store.delete(oldKey);
      store.put({ ...record, createdAt: record.createdAt || Date.now() }, record.key);
    });
    return true;
  } catch {
    return false;
  } finally {
    try { db?.close(); } catch { /* ignore */ }
  }
}

export async function deleteCachedOpponentTwin(key, { idb = defaultIdb() } = {}) {
  if (!idb || !key) return false;
  let db = null;
  try {
    db = await openDb(idb);
    await runTx(db, "readwrite", (store) => { store.delete(key); });
    return true;
  } catch {
    return false;
  } finally {
    try { db?.close(); } catch { /* ignore */ }
  }
}

export async function clearOpponentTwinCache({ idb = defaultIdb() } = {}) {
  if (!idb) return false;
  let db = null;
  try {
    db = await openDb(idb);
    await runTx(db, "readwrite", (store) => { store.clear(); });
    return true;
  } catch {
    return false;
  } finally {
    try { db?.close(); } catch { /* ignore */ }
  }
}

/** Every base-weights blob kept here: [{ key, bytes }]. */
export async function listCachedOpponentWeights({ idb = defaultIdb() } = {}) {
  if (!idb) return [];
  let db = null;
  try {
    db = await openDb(idb);
    const keys = await runTx(db, "readonly", (store) => reqValue(store, "getAllKeys"), WEIGHTS_STORE);
    const bufs = await runTx(db, "readonly", (store) => reqValue(store, "getAll"), WEIGHTS_STORE);
    return (keys || []).map((key, i) => ({ key, bytes: bufs?.[i]?.byteLength || 0 }));
  } catch {
    return [];
  } finally {
    try { db?.close(); } catch { /* ignore */ }
  }
}

export async function getCachedOpponentWeights(key, { idb = defaultIdb() } = {}) {
  if (!idb || !key) return null;
  let db = null;
  try {
    db = await openDb(idb);
    const buf = await runTx(db, "readonly", (store) => reqValue(store, "get", key), WEIGHTS_STORE);
    return buf instanceof ArrayBuffer ? buf : null;
  } catch {
    return null;
  } finally {
    try { db?.close(); } catch { /* ignore */ }
  }
}

export async function putCachedOpponentWeights(key, buffer, { idb = defaultIdb() } = {}) {
  if (!idb || !key || !(buffer instanceof ArrayBuffer)) return false;
  let db = null;
  try {
    db = await openDb(idb);
    await runTx(db, "readwrite", (store) => {
      store.clear();
      store.put(buffer, key);
    }, WEIGHTS_STORE);
    return true;
  } catch {
    return false;
  } finally {
    try { db?.close(); } catch { /* ignore */ }
  }
}

export async function deleteCachedOpponentWeights(key, { idb = defaultIdb() } = {}) {
  if (!idb || !key) return false;
  let db = null;
  try {
    db = await openDb(idb);
    await runTx(db, "readwrite", (store) => { store.delete(key); }, WEIGHTS_STORE);
    return true;
  } catch {
    return false;
  } finally {
    try { db?.close(); } catch { /* ignore */ }
  }
}
