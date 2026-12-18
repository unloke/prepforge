import { describe, it, expect } from "vitest";
import { Chess } from "chess.js";

import {
  BOARD_STRIDE,
  HISTORY_LEN,
  VOCAB_SIZE,
  encodeBoardInt8,
  packHistory8,
  pushBoardHistory8,
  posKey,
  pawnFileKey,
  legalColsAndUcis,
  historyFensForLine,
  historyBoardsForLine,
  extractOpponentDataset,
} from "./opponent-model-encoding.js";

import {
  eloAlpha,
  eloTau,
  normalizeLogProbs,
  bayesFuse,
  HPosModel,
} from "./opponent-hpos.js";

import {
  MEM_DIM,
  MEM_TOP_R,
  NUM_LAYERS,
  decodeFloat16,
  floatToHalf,
  seededNormal,
  memberOrders,
  qGroup4Pack,
  qGroup4Unpack,
  x2LayerGains,
  quantizeKeysInt8,
  packSparseResiduals,
  retrieveMemoryDelta,
} from "./opponent-trackb-math.js";

import {
  opponentTwinKey,
  getCachedOpponentTwin,
  listCachedOpponentTwins,
  putCachedOpponentTwin,
  deleteCachedOpponentTwin,
  clearOpponentTwinCache,
  getCachedOpponentWeights,
  putCachedOpponentWeights,
  deleteCachedOpponentWeights,
} from "./opponent-twin-cache.js";

function makeFakeIndexedDB() {
  const dbs = new Map();
  function makeDb(rec) {
    return {
      objectStoreNames: { contains: (n) => rec.stores.has(n) },
      createObjectStore(n) {
        rec.stores.set(n, new Map());
        return {};
      },
      transaction(storeName) {
        const map = rec.stores.get(storeName);
        const tx = { oncomplete: null, onerror: null, onabort: null, error: null };
        const ops = [];
        const store = {
          get(key) {
            const r = { result: undefined, onsuccess: null };
            ops.push(() => { r.result = map.get(key); if (r.onsuccess) r.onsuccess(); });
            return r;
          },
          getAll() {
            const r = { result: undefined, onsuccess: null };
            ops.push(() => { r.result = [...map.values()]; if (r.onsuccess) r.onsuccess(); });
            return r;
          },
          put(value, key) {
            const r = { onsuccess: null };
            ops.push(() => { map.set(key, value); if (r.onsuccess) r.onsuccess(); });
            return r;
          },
          delete(key) {
            const r = { onsuccess: null };
            ops.push(() => { map.delete(key); if (r.onsuccess) r.onsuccess(); });
            return r;
          },
          clear() {
            const r = { onsuccess: null };
            ops.push(() => { map.clear(); if (r.onsuccess) r.onsuccess(); });
            return r;
          },
        };
        queueMicrotask(() => {
          for (const run of ops) run();
          if (tx.oncomplete) tx.oncomplete();
        });
        return {
          objectStore: () => store,
          get oncomplete() { return tx.oncomplete; },
          set oncomplete(f) { tx.oncomplete = f; },
          get onerror() { return tx.onerror; },
          set onerror(f) { tx.onerror = f; },
          get onabort() { return tx.onabort; },
          set onabort(f) { tx.onabort = f; },
          get error() { return tx.error; },
        };
      },
      close() {},
    };
  }
  return {
    open(name, version) {
      const req = { onupgradeneeded: null, onsuccess: null, onerror: null, onblocked: null, result: null };
      queueMicrotask(() => {
        let rec = dbs.get(name);
        const needsUpgrade = !rec || rec.version < version;
        if (!rec) {
          rec = { version, stores: new Map() };
          dbs.set(name, rec);
        }
        req.result = makeDb(rec);
        if (needsUpgrade) {
          rec.version = version;
          if (req.onupgradeneeded) req.onupgradeneeded({ target: req });
        }
        if (req.onsuccess) req.onsuccess({ target: req });
      });
      return req;
    },
  };
}

describe("opponent-model-encoding", () => {
  it("encodes start position and black-to-move mirrored canonical frame accurately", () => {
    const c = new Chess();
    const b0 = encodeBoardInt8(c);
    expect(b0.length).toBe(64);
    expect(b0[0]).toBe(4); // a1 = White rook (own=4)
    expect(b0[4]).toBe(6); // e1 = White king (own=6)
    expect(b0[8]).toBe(1); // a2 = White pawn (own=1)
    expect(b0[56]).toBe(10); // a8 = Black rook (opp=10)
    expect(b0[60]).toBe(12); // e8 = Black king (opp=12)

    c.move("e4");
    const b1 = encodeBoardInt8(c);
    // Black to move: black king at e8 maps to sq 60^56 = 4 as own king (6);
    // white pawn on e4 (sq 28) maps to 28^56 = 36 (e5 from Black's POV) as opp pawn (7).
    expect(b1[4]).toBe(6);
    expect(b1[36]).toBe(7);
    expect(b1[60]).toBe(12);
  });

  it("left-pads packHistory8 with oldest frame and shifts with pushBoardHistory8", () => {
    const f0 = new Int8Array(64).fill(1);
    const f1 = new Int8Array(64).fill(2);
    const f2 = new Int8Array(64).fill(3);
    const packed = packHistory8([f0, f1]);
    expect(packed.length).toBe(BOARD_STRIDE);
    // First 7 slots should be f0 (pad=6 + f0), last slot f1
    expect(packed[0]).toBe(1);
    expect(packed[6 * 64]).toBe(1);
    expect(packed[7 * 64]).toBe(2);

    const shifted = pushBoardHistory8(packed, f2);
    expect(shifted[5 * 64]).toBe(1);
    expect(shifted[6 * 64]).toBe(2);
    expect(shifted[7 * 64]).toBe(3);
  });

  it("normalizes non-legal en passant in posKey and computes pawnFileKey + legalCols", () => {
    const c = new Chess();
    c.move("e4");
    // After 1.e4 there is no legal en passant capture, so posKey must end with "-"
    expect(posKey(c).endsWith(" -")).toBe(true);
    expect(pawnFileKey(c)).toBe("1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1");

    const { cols, ucis } = legalColsAndUcis(c);
    expect(cols.length).toBe(20);
    expect(ucis.length).toBe(20);
    expect(ucis).toContain("e7e5");
  });

  it("extracts chronological opponent moves capped to maxMoves and builds openingRows", () => {
    const games = [
      {
        color: "white",
        speed: "blitz",
        rating: 1750,
        opponentRating: 1720,
        datestamp: 200,
        ucis: ["e2e4", "e7e5", "g1f3", "b8c6", "f1b5", "a7a6"],
      },
      {
        color: "black",
        speed: "blitz",
        rating: 1700,
        opponentRating: 1710,
        datestamp: 100,
        ucis: ["d2d4", "d7d5", "c2c4", "e7e6"],
      },
    ];
    const ds = extractOpponentDataset(games, { maxMoves: 4, openingPly: 10 });
    expect(ds.gameCount).toBe(2);
    expect(ds.medianElo).toBe(1750);
    // Total opponent moves = 2 (black game, oldest) + 3 (white game, newest) = 5 -> capped to latest 4
    expect(ds.n).toBe(4);
    expect(ds.boards.length).toBe(4 * BOARD_STRIDE);
    expect(ds.legalOff[4]).toBe(ds.legalIdx.length);
    expect(ds.openingRows.black.length).toBe(2);
    expect(ds.openingRows.white.length).toBe(3);

    const fens = historyFensForLine(["e2e4", "e7e5", "g1f3"]);
    expect(fens.length).toBe(4);
    const { boards } = historyBoardsForLine(["e2e4", "e7e5"]);
    expect(boards.length).toBe(HISTORY_LEN * 64);
  });
});

describe("opponent-hpos", () => {
  it("matches locked v4 Elo schedules for alpha and tau", () => {
    expect(eloAlpha(1200)).toBe(0.95);
    expect(eloAlpha(1899)).toBe(0.95);
    expect(eloAlpha(1900)).toBe(0.85);
    expect(eloAlpha(2199)).toBe(0.85);
    expect(eloAlpha(2200)).toBe(0.7);
    expect(eloTau(1399)).toBe(12.0);
    expect(eloTau(1400)).toBe(4.0);
  });

  it("bayesFuse is an exact no-op when nPos === 0 and shifts toward empirical when nPos > 0", () => {
    const lp = normalizeLogProbs(new Float64Array([0, 0, 0]));
    expect(bayesFuse(lp, new Float64Array([0, 0, 0]), 0, 4.0)).toBe(lp);

    const fused = bayesFuse(lp, new Float64Array([8, 0, 0]), 8, 4.0);
    // p0 = (8 + 4*(1/3)) / 12 = (28/3)/12 = 7/9
    expect(Math.exp(fused[0])).toBeCloseTo(7 / 9, 6);
    expect(Math.exp(fused[1])).toBeCloseTo(1 / 9, 6);
  });

  it("HPosModel fits opening rows, predicts EMP on FAM & HPOS on NEW, and round-trips posCounts", () => {
    const cols = new Int32Array([10, 20, 30]);
    const lpBase = normalizeLogProbs(new Float64Array([0, 0, 0]));
    const rows = Array.from({ length: 6 }, () => ({
      key: "posA",
      cols,
      played: 20,
      own: "e2e4",
      opp: "e7e5",
      kpf: "1,1",
    }));
    const model = new HPosModel(8.0);
    model.fit(rows, rows.map(() => lpBase));

    const fam = model.predict({ key: "posA", own: "e2e4", opp: "e7e5", kpf: "1,1" }, cols, lpBase);
    expect(fam.nPos).toBe(6);
    expect(fam.lpHyb).not.toBe(fam.lpHpos);
    expect(Math.exp(fam.lpHyb[1])).toBeGreaterThan(0.85);

    const unseen = model.predict({ key: "posB", own: "e2e4", opp: "e7e5", kpf: "1,1" }, cols, lpBase);
    expect(unseen.nPos).toBe(0);
    expect(unseen.lpHyb).toBe(unseen.lpHpos);
    // Hierarchical backoff still favors move 20 over 10 & 30!
    expect(Math.exp(unseen.lpHyb[1])).toBeGreaterThan(Math.exp(unseen.lpHyb[0]));

    const counts = model.exportPosCounts();
    const restored = HPosModel.fromPosCounts(counts);
    const got = restored.getPosCounts("posA", cols);
    expect(got.n).toBe(6);
    expect(got.c[1]).toBe(6);
  });
});

describe("opponent-trackb-math", () => {
  it("round-trips IEEE-754 float16 accurately", () => {
    const vals = [0, -0, 1, -1, 0.5, 0.001953125, 3.140625, -42.5, 1e-4];
    const u16 = new Uint16Array(vals.map(floatToHalf));
    const dec = decodeFloat16(u16);
    for (let i = 0; i < vals.length; i++) {
      expect(dec[i]).toBeCloseTo(vals[i], 3);
    }
  });

  it("packs and unpacks group-64 4-bit weights within 1 quantization step", () => {
    const src = seededNormal(512, 42, 0.05);
    const packed = qGroup4Pack(src, 64);
    expect(packed.data.length).toBe(256);
    expect(packed.scales.length).toBe(8);
    const out = qGroup4Unpack(packed);
    let maxErr = 0;
    for (let i = 0; i < src.length; i++) maxErr = Math.max(maxErr, Math.abs(src[i] - out[i]));
    expect(maxErr).toBeLessThan(0.02);
  });

  it("generates reversed 2-member orders deterministically", () => {
    const [m0, m1] = memberOrders(100, 1001, 2);
    expect(m0.length).toBe(100);
    expect(m1.length).toBe(100);
    for (let i = 0; i < 100; i++) expect(m1[i]).toBe(m0[99 - i]);
  });

  it("computes X2_ord layer gains clamped in [exp(-1), exp(1)]", () => {
    const { boards } = historyBoardsForLine([]);
    const gains = x2LayerGains(boards, 1);
    expect(gains.length).toBe(NUM_LAYERS);
    for (let l = 0; l < NUM_LAYERS; l++) {
      expect(gains[l]).toBeGreaterThanOrEqual(Math.exp(-1) - 1e-6);
      expect(gains[l]).toBeLessThanOrEqual(Math.exp(1) + 1e-6);
    }
  });

  it("quantizes memory keys, packs sparse residuals, and retrieves matching delta", () => {
    const nRows = 4;
    const keys = new Float32Array(nRows * MEM_DIM);
    // Make row 2 identical to query direction (1, 0, 0, ...)
    keys[0 * MEM_DIM + 1] = 1;
    keys[1 * MEM_DIM + 2] = 1;
    keys[2 * MEM_DIM + 0] = 1;
    keys[3 * MEM_DIM + 3] = 1;
    const qk = quantizeKeysInt8(keys, nRows, MEM_DIM);

    const zS = new Float32Array(nRows * VOCAB_SIZE);
    const moves = new Int32Array([5, 5, 17, 5]);
    const legalIdx = new Int32Array([5, 17, 5, 17, 5, 17, 5, 17]);
    const legalOff = new Int32Array([0, 2, 4, 6, 8]);
    const sparse = packSparseResiduals(zS, moves, legalIdx, legalOff, nRows, VOCAB_SIZE);
    expect(sparse.idx.length).toBe(nRows * MEM_TOP_R);

    const kQ = new Float32Array(MEM_DIM);
    kQ[0] = 1;
    const delta = retrieveMemoryDelta(
      kQ,
      { nRows, dim: MEM_DIM, kSq: qk.q, kSscales: qk.scales, raIdx: sparse.idx, raVal: sparse.val, topR: MEM_TOP_R },
      new Int32Array([5, 17]),
    );
    // Query matches row 2 (where played move was 17 -> positive residual +0.5, move 5 -> -0.5)
    expect(delta[1]).toBeGreaterThan(3.5);
    expect(delta[0]).toBeLessThan(-3.5);
  });
});

describe("opponent-twin-cache", () => {
  it("stores, lists, enforces LRU cap, and caches opponent weights separately", async () => {
    const idb = makeFakeIndexedDB();
    const k1 = opponentTwinKey({ username: "Alice", speed: "blitz" });
    const k2 = opponentTwinKey({ username: "Bob", speed: "rapid" });
    const k3 = opponentTwinKey({ username: "Cara", speed: "blitz" });

    await putCachedOpponentTwin({ key: k1, username: "Alice", speed: "blitz", elo: 1800, createdAt: 10 }, { idb, maxEntries: 2 });
    await putCachedOpponentTwin({ key: k2, username: "Bob", speed: "rapid", elo: 1900, createdAt: 20 }, { idb, maxEntries: 2 });
    await putCachedOpponentTwin({ key: k3, username: "Cara", speed: "blitz", elo: 2000, createdAt: 30 }, { idb, maxEntries: 2 });

    expect(await getCachedOpponentTwin(k1, { idb })).toBe(null); // evicted (oldest)
    expect((await getCachedOpponentTwin(k3, { idb }))?.username).toBe("Cara");
    const list = await listCachedOpponentTwins({ idb });
    expect(list.map((r) => r.username)).toEqual(["Cara", "Bob"]);

    expect(await deleteCachedOpponentTwin(k2, { idb })).toBe(true);
    expect(await getCachedOpponentTwin(k2, { idb })).toBe(null);
    expect(await clearOpponentTwinCache({ idb })).toBe(true);
    expect(await listCachedOpponentTwins({ idb })).toEqual([]);

    const wBuf = Uint8Array.from([9, 8, 7]).buffer;
    expect(await putCachedOpponentWeights("w1.bin", wBuf, { idb })).toBe(true);
    const gotW = await getCachedOpponentWeights("w1.bin", { idb });
    expect([...new Uint8Array(gotW)]).toEqual([9, 8, 7]);
    expect(await deleteCachedOpponentWeights("w1.bin", { idb })).toBe(true);
    expect(await getCachedOpponentWeights("w1.bin", { idb })).toBe(null);
  });
});

describe("opponent-model-provider twin training data", () => {
  it("trains the twin on full move tensors, not on the opening-only HPOS extract", async () => {
    const { OpponentModelProvider } = await import("./opponent-model-provider.js");
    const line = ["e2e4", "e7e5", "g1f3", "b8c6", "f1b5", "a7a6", "b5a4", "g8f6", "e1g1", "f8e7"];
    const games = Array.from({ length: 40 }, (_, i) => ({
      color: i % 2 ? "black" : "white", speed: "blitz", rating: 1700, opponentRating: 1700,
      datestamp: i + 1, gameId: `g${i}`, ucis: line,
    }));
    const opening = extractOpponentDataset(games, { openingOnly: true });
    expect(opening.openingOnly).toBe(true);
    expect(opening.boards.length).toBe(0);

    const provider = new OpponentModelProvider({ workerFactory: () => ({}) });
    provider.init = async () => ({ backend: "webgpu" });
    provider._modelId = "test-model";
    let sent = null;
    provider._request = async (cmd, payload) => {
      if (cmd === "trainTwin") {
        sent = payload.dataset;
        return { record: { key: payload.key, modelId: "test-model" }, trainMs: 1, bytes: 1 };
      }
      return {};
    };
    await provider.prepareTwin({
      username: "alice", speed: "all", games, idb: makeFakeIndexedDB(),
      preExtracted: { dataset: opening, posCounts: {} },
    });
    expect(sent.n).toBeGreaterThanOrEqual(80);
    expect(sent.boards.length).toBe(sent.n * BOARD_STRIDE);
    expect(sent.moves.length).toBe(sent.n);
    expect(sent.legalOff.length).toBe(sent.n + 1);
  });
});
