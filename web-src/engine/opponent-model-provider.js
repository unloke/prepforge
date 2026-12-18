// Main-thread provider for the Client-Side Opponent Model (Scout-ML v4 Final).
// Orchestrates:
//   - Instant zero-GPU HPOS_HYB model (preview & mobile/non-WebGPU fallback)
//   - Lazy WebGPU OpponentModelWorker (TB_M2_FINAL / TB_M1_FINAL training + batched inference)
//   - IndexedDB Twin Cache (~3-5 MB per opponent, shared between Scout and Train -> Play)
//
// Zero TF.js imports on the main thread — all WebGPU work stays inside the lazy worker.

import { isHandheld } from "./engine-ladder.js";
import {
  extractOpponentDataset,
  historyBoardsForLine,
  legalColsAndUcis,
  posKey,
} from "./opponent-model-encoding.js";
import { HPosModel } from "./opponent-hpos.js";
import {
  opponentTwinKey,
  getCachedOpponentTwin,
  putCachedOpponentTwin,
  listCachedOpponentTwins,
} from "./opponent-twin-cache.js";

const MANIFEST_URL = "/static/maia3/opponent-model.manifest.json";
const DEFAULT_MODEL_ID = "maia3-5m";
const MIN_MOVES_FOR_TRACK_B = 80;

/** Stable lightweight FNV-1a hash of the opponent's game list for IndexedDB twin cache validation. */
export function hashScoutGames(games) {
  let h = 0x811c9dc5;
  const list = games || [];
  for (let i = 0; i < list.length; i++) {
    const g = list[i];
    const sig = `${g.gameId || g.id || ""}|${g.datestamp || 0}|${g.color || ""}|${g.ucis?.length || 0}|${g.ucis?.[0] || ""}|${g.ucis?.[g.ucis.length - 1] || ""}`;
    for (let j = 0; j < sig.length; j++) {
      h ^= sig.charCodeAt(j);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
  }
  return `${list.length}:${h.toString(16).padStart(8, "0")}`;
}

/** Deterministic integer seed per username so PGK4 I0 & member order are reproducible. */
export function seedForUsername(username) {
  const s = String(username || "opponent").trim().toLowerCase();
  let h = 1001;
  for (let i = 0; i < s.length; i++) {
    h = (Math.imul(h, 31) + s.charCodeAt(i)) >>> 0;
  }
  return (h % 100000) + 1;
}

/** Sample one UCI move from { ucis, probs } using optional temperature (1.0 = exact personalized distribution). */
export function sampleMoveFromPolicy(ucis, probs, { temperature = 1.0, rng = Math.random } = {}) {
  if (!ucis?.length || !probs?.length) return null;
  if (temperature <= 0.05) {
    let best = 0;
    for (let i = 1; i < probs.length; i++) if (probs[i] > probs[best]) best = i;
    return ucis[best];
  }
  const weights = new Float64Array(probs.length);
  let sum = 0;
  for (let i = 0; i < probs.length; i++) {
    const w = Math.pow(Math.max(1e-9, probs[i]), 1 / temperature);
    weights[i] = w;
    sum += w;
  }
  let r = rng() * sum;
  for (let i = 0; i < weights.length; i++) {
    r -= weights[i];
    if (r <= 0) return ucis[i];
  }
  return ucis[ucis.length - 1];
}

export class OpponentModelProvider {
  constructor({ workerFactory = null, manifestUrl = MANIFEST_URL } = {}) {
    this._workerFactory = workerFactory;
    this._manifestUrl = manifestUrl;
    this._worker = null;
    this._nextId = 1;
    this._pending = new Map();
    this._progressListeners = new Set();
    this._initPromise = null;
    this._info = null;
    this._activeTwinMeta = null;
    this._modelId = DEFAULT_MODEL_ID;
  }

  get activeTwinMeta() {
    return this._activeTwinMeta;
  }

  get info() {
    return this._info;
  }

  onProgress(fn) {
    this._progressListeners.add(fn);
    return () => this._progressListeners.delete(fn);
  }

  _emitProgress(ev) {
    for (const fn of this._progressListeners) {
      try { fn(ev); } catch { /* ignore */ }
    }
  }

  _ensureWorker() {
    if (this._worker) return this._worker;
    const w = this._workerFactory
      ? this._workerFactory()
      : new Worker(new URL("./opponent-model-worker.js", import.meta.url), { type: "module" });
    w.onmessage = (event) => {
      const msg = event.data || {};
      if (msg.type === "progress") {
        this._emitProgress(msg);
        return;
      }
      const entry = this._pending.get(msg.id);
      if (!entry) return;
      this._pending.delete(msg.id);
      if (msg.ok) entry.resolve(msg.result);
      else entry.reject(new Error(msg.error || "Opponent worker error"));
    };
    w.onerror = (err) => {
      const e = new Error(err?.message || "Opponent worker crashed");
      this._failAll(e);
      this.dispose();
    };
    this._worker = w;
    return w;
  }

  _failAll(err) {
    for (const entry of this._pending.values()) entry.reject(err);
    this._pending.clear();
  }

  _request(cmd, payload = {}, transfer = []) {
    const w = this._ensureWorker();
    const id = this._nextId++;
    return new Promise((resolve, reject) => {
      this._pending.set(id, { resolve, reject });
      w.postMessage({ id, cmd, payload }, transfer);
    });
  }

  async init() {
    if (this._info) return this._info;
    if (this._initPromise) return this._initPromise;
    this._initPromise = (async () => {
      // A phone's WebGPU kills the tab on the first batch (iOS 18 Brave, 2026-12-06):
      // handhelds run the base model on WebGL and never train a twin.
      const webgpu = !isHandheld(globalThis.navigator ?? {});
      const info = await this._request("init", { manifestUrl: this._manifestUrl, webgpu });
      this._info = info;
      this._modelId = info.modelId || DEFAULT_MODEL_ID;
      return info;
    })().catch((err) => {
      this._initPromise = null;
      throw err;
    });
    return this._initPromise;
  }

  /** True when the worker runs on WebGPU and can train a twin; WebGL only serves the base model. */
  get canTrainTwin() {
    return this._info?.backend === "webgpu";
  }

  /**
   * HPOS_HYB as benched: the opponent's opening statistics tilt the Maia3-5M base policy.
   * The base is read for every opening row, so it needs the worker (WebGPU or WebGL).
   */
  async buildHPos(games, { speedFilter = "all", openingPly = 24 } = {}) {
    await this.init();
    const ds = extractOpponentDataset(games, { maxMoves: 3200, openingPly, speedFilter, openingOnly: true });
    const wRows = ds.openingRows.white;
    const bRows = ds.openingRows.black;
    const combined = [...wRows, ...bRows];
    const baseAll = combined.length
      ? await this.predictBatch(combined, { oppoElo: ds.medianElo, selfElo: ds.medianElo, useBaseOnly: true })
      : [];
    const hposWhite = new HPosModel(8.0);
    hposWhite.fit(wRows, baseAll.slice(0, wRows.length).map((r) => r.lpBase));
    const hposBlack = new HPosModel(8.0);
    hposBlack.fit(bRows, baseAll.slice(wRows.length).map((r) => r.lpBase));
    const posCounts = new HPosModel(8.0);
    for (const r of combined) posCounts.pos.add(r.key, r.cols, null, r.played, r.w ?? 1);
    return { dataset: ds, medianElo: ds.medianElo, hposWhite, hposBlack, posCounts: posCounts.exportPosCounts() };
  }

  /**
   * Ensure a personalized Track B twin for (username, speed, games) is loaded in the WebGPU worker.
   * Uses IndexedDB cache when `gamesHash` matches; otherwise trains TB_M2_FINAL (or TB_M1_FINAL)
   * on WebGPU and persists the ~3-5 MB twin to IndexedDB.
   */
  async prepareTwin({
    username,
    speed = "all",
    games,
    tier = "TB_M2_FINAL",
    onProgress = null,
    idb = undefined,
    preExtracted = null,
  }) {
    await this.init();
    const gamesHash = hashScoutGames(games);
    const key = opponentTwinKey({ username, speed, modelId: this._modelId });

    // Fast path: already loaded in worker with exact same gamesHash
    if (this._activeTwinMeta?.key === key && this._activeTwinMeta?.gamesHash === gamesHash) {
      return { source: "memory", ...this._activeTwinMeta };
    }

    // Check IndexedDB cache
    const cached = await getCachedOpponentTwin(key, idb !== undefined ? { idb } : {});
    if (cached && cached.gamesHash === gamesHash && cached.modelId === this._modelId) {
      const { loadMs } = await this._request("loadTwin", { record: cached });
      this._activeTwinMeta = {
        key,
        username: cached.username,
        speed: cached.speed,
        modelId: cached.modelId,
        gamesHash: cached.gamesHash,
        elo: cached.elo,
        tier: cached.tier,
        nMoves: cached.nMoves,
        gameCount: cached.gameCount,
        bytes: cached.bytes,
        loadMs,
      };
      return { source: "cache", ...this._activeTwinMeta };
    }

    const built = preExtracted || await this.buildHPos(games, { speedFilter: speed });
    // buildHPos only extracts opening rows (its boards/moves are empty), so the twin needs the full set.
    const ds = built.dataset?.openingOnly
      ? extractOpponentDataset(games, { maxMoves: 3200, speedFilter: speed })
      : built.dataset;
    if (ds.n < MIN_MOVES_FOR_TRACK_B) {
      throw new Error(`Need at least ${MIN_MOVES_FOR_TRACK_B} opponent moves for neural personalization (got ${ds.n})`);
    }

    const unsub = onProgress ? this.onProgress(onProgress) : () => {};
    try {
      const seed = seedForUsername(username);
      const { record, trainMs, bytes } = await this._request("trainTwin", {
        key,
        username,
        speed,
        elo: ds.medianElo,
        tier,
        seed,
        gamesHash,
        gameCount: ds.gameCount,
        posCounts: built.posCounts,
        dataset: {
          n: ds.n,
          boards: ds.boards,
          moves: ds.moves,
          oppoElos: ds.oppoElos,
          legalIdx: ds.legalIdx,
          legalOff: ds.legalOff,
        },
      });
      await putCachedOpponentTwin(record, idb !== undefined ? { idb } : {});
      this._activeTwinMeta = {
        key,
        username,
        speed,
        modelId: record.modelId,
        gamesHash,
        elo: ds.medianElo,
        tier,
        nMoves: ds.n,
        gameCount: ds.gameCount,
        bytes,
        trainMs,
      };
      return { source: "trained", ...this._activeTwinMeta };
    } finally {
      unsub();
    }
  }

  /** Load an already-cached twin from IndexedDB by key (used by Train -> Play sparring). */
  async loadCachedTwin(key, { idb = undefined } = {}) {
    await this.init();
    if (this._activeTwinMeta?.key === key) {
      return { source: "memory", ...this._activeTwinMeta };
    }
    const cached = await getCachedOpponentTwin(key, idb !== undefined ? { idb } : {});
    if (!cached) throw new Error(`Cached opponent twin not found: ${key}`);
    const { loadMs } = await this._request("loadTwin", { record: cached });
    this._activeTwinMeta = {
      key: cached.key,
      username: cached.username,
      speed: cached.speed,
      modelId: cached.modelId,
      gamesHash: cached.gamesHash,
      elo: cached.elo,
      tier: cached.tier,
      nMoves: cached.nMoves,
      gameCount: cached.gameCount,
      bytes: cached.bytes,
      loadMs,
    };
    return { source: "cache", ...this._activeTwinMeta };
  }

  async listCachedTwins({ idb = undefined } = {}) {
    return listCachedOpponentTwins(idb !== undefined ? { idb } : {});
  }

  /**
   * Predict personalized + base log-probabilities for a batch of items:
   * items = [{ boards: Int8Array(512), cols: Int32Array, key?: string, oppoElo?: number }]
   */
  async predictBatch(items, { oppoElo = null, useBaseOnly = false, selfElo = 1500 } = {}) {
    if (!items?.length) return [];
    await this.init();
    // The same move order recurs across their games (every 1.e4 e5 2.Nf3): the model
    // reads each distinct input once. A phone on WebGL pays for every position.
    const slot = new Map();
    const unique = [];
    const at = items.map((it) => {
      const key = `${it.oppoElo ?? ""}|${it.key ?? ""}|${hashBoardBytes(it.boards)}`;
      if (!slot.has(key)) { slot.set(key, unique.length); unique.push(it); }
      return slot.get(key);
    });
    const { results } = await this._request("predictBatch", {
      items: unique,
      oppoElo,
      useBaseOnly,
      selfElo,
    });
    return at.map((i) => results[i]);
  }

  /** Convenience single-position prediction for a UCI line (used by Train -> Play). */
  async predictForLine(ucis, { oppoElo = null } = {}) {
    const { chess, boards } = historyBoardsForLine(ucis);
    const { cols, ucis: legalUcis } = legalColsAndUcis(chess);
    if (!cols.length) return { ucis: [], probs: [], baseProbs: [], nPos: 0 };
    const key = posKey(chess);
    const [res] = await this.predictBatch([{ boards, cols, key, oppoElo }], { oppoElo });
    const probs = Array.from(res.lpFinal, (v) => Math.exp(v));
    const baseProbs = Array.from(res.lpBase, (v) => Math.exp(v));
    return { ucis: legalUcis, probs, baseProbs, nPos: res.nPos || 0 };
  }

  /** HPOS_HYB over prep-tree items ({ boards, cols, key, kpf, own, opp }) with the base model as prior. */
  async predictHPos(hposModel, items, { oppoElo, selfElo = oppoElo }) {
    const base = await this.predictBatch(items, { oppoElo, selfElo, useBaseOnly: true });
    return items.map((it, i) => {
      const out = hposModel.predict({ key: it.key, own: it.own ?? null, opp: it.opp ?? null, kpf: it.kpf }, it.cols, base[i].lpBase);
      return { lpBase: base[i].lpBase, lpFinal: out.lpHyb, nPos: out.nPos };
    });
  }

  async status() {
    if (!this._worker) return { ready: false, activeTwin: this._activeTwinMeta };
    return this._request("status");
  }

  dispose() {
    if (this._worker) {
      try { this._worker.terminate(); } catch { /* ignore */ }
      this._worker = null;
    }
    this._initPromise = null;
    this._info = null;
    this._activeTwinMeta = null;
  }
}

function hashBoardBytes(boards) {
  if (!boards || !boards.length) return "0";
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < boards.length; i++) {
    const b = boards[i] & 0xff;
    h1 = Math.imul(h1 ^ b, 0x01000193);
    h2 = Math.imul(h2 ^ ((b + i) & 0xff), 0x85ebca6b);
  }
  return `${h1 >>> 0}:${h2 >>> 0}`;
}

let sharedProvider = null;
export function getOpponentModelProvider() {
  if (!sharedProvider) sharedProvider = new OpponentModelProvider();
  return sharedProvider;
}
