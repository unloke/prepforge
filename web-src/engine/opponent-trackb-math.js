// Pure math primitives for Track B (PGK4-q4 + X2_ord + i8mem + FP16 weight decode).
// Zero TF.js / DOM / WebGPU imports — 100% unit-testable in Vitest and shared by the worker.

export const NC = 13; // 0=empty, 1..12=piece classes
export const AD_HID = 16; // rank-16 per piece class -> 13 * 16 = 208
export const NUM_LAYERS = 8;
export const DIM_VIT = 256;
export const MEM_DIM = 512;
export const MEM_TOP_R = 16; // top-16 sparse residual entries per memory row
export const MEM_TOP_K = 128;
export const MEM_TEMP = 0.1;
export const MEM_SCALE = 8.0;

// Occupancy-conditioned X2_ord layer gains (Maia4All Research E34 / Scout-ML v4).
export const X2_A = new Float32Array([
  0.24920688569545746, -0.426179975271225, -0.007709931582212448, 0.4151979684829712,
  -0.14947126805782318, -0.1859215795993805, -0.911536455154419, -0.9602039456367493,
]);
export const X2_B = new Float32Array([
  1.2870032787322998, 1.2536344528198242, 1.5742874145507812, 1.596888542175293,
  1.5687893629074097, 1.4563957452774048, 1.4728329181671143, 1.1440821886062622,
]);

/** Decode IEEE-754 float16 (Uint16Array) into Float32Array. */
export function decodeFloat16(srcU16) {
  const n = srcU16.length;
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const h = srcU16[i];
    const s = (h & 0x8000) ? -1 : 1;
    const e = (h >>> 10) & 0x1f;
    const f = h & 0x03ff;
    if (e === 0) {
      out[i] = f === 0 ? s * 0 : s * 5.960464477539063e-8 * f; // 2^-24 * f
    } else if (e === 31) {
      out[i] = f === 0 ? s * Infinity : NaN;
    } else {
      out[i] = s * Math.pow(2, e - 15) * (1 + f / 1024);
    }
  }
  return out;
}

/** Encode one JS number into IEEE-754 float16 uint16 (round-to-nearest-even). */
export function floatToHalf(val) {
  const f32 = floatToHalf._f32 || (floatToHalf._f32 = new Float32Array(1));
  const u32 = floatToHalf._u32 || (floatToHalf._u32 = new Uint32Array(f32.buffer));
  f32[0] = val;
  const x = u32[0];
  const sign = (x >>> 16) & 0x8000;
  let exp = ((x >>> 23) & 0xff) - 127 + 15;
  let mant = x & 0x007fffff;
  if (exp <= 0) {
    if (exp < -10) return sign;
    mant = (mant | 0x00800000) >>> (1 - exp);
    return sign | ((mant + 0x00001000) >>> 13);
  }
  if (exp >= 31) return sign | 0x7c00;
  return sign | (exp << 10) | ((mant + 0x00001000) >>> 13);
}

/** Fast deterministic PRNG (Mulberry32) + Box-Muller standard normal generator. */
export function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function seededNormal(count, seed, scale = 1.0) {
  const rng = mulberry32(seed);
  const out = new Float32Array(count);
  for (let i = 0; i < count; i += 2) {
    const u1 = Math.max(1e-12, rng());
    const u2 = rng();
    const r = Math.sqrt(-2 * Math.log(u1)) * scale;
    const th = 2 * Math.PI * u2;
    out[i] = r * Math.cos(th);
    if (i + 1 < count) out[i + 1] = r * Math.sin(th);
  }
  return out;
}

/** Deterministic training orders for TB_M2_FINAL: m0 = shuffled(0..n-1), m1 = reverse(m0). */
export function memberOrders(n, seed = 1001, nMembers = 2) {
  const rng = mulberry32(seed);
  const m0 = new Int32Array(n);
  for (let i = 0; i < n; i++) m0[i] = i;
  for (let i = n - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = m0[i];
    m0[i] = m0[j];
    m0[j] = tmp;
  }
  if (nMembers <= 1) return [m0];
  const m1 = new Int32Array(n);
  for (let i = 0; i < n; i++) m1[i] = m0[n - 1 - i];
  return [m0, m1];
}

/**
 * Group-64 symmetric 4-bit quantization (signed int4 in [-7, +7], packed 2 nibbles/byte + FP16 scale/group).
 * ~4.25 bits/weight -> 5.1M host deltas + adapters compress to ~2.7 MB!
 */
export function qGroup4Pack(f32, groupSize = 64) {
  const n = f32.length;
  const nGroups = Math.ceil(n / groupSize);
  const scales = new Uint16Array(nGroups);
  const data = new Uint8Array(Math.ceil(n / 2));
  const qmax = 7;

  for (let g = 0; g < nGroups; g++) {
    const start = g * groupSize;
    const end = Math.min(n, start + groupSize);
    let amax = 0;
    for (let i = start; i < end; i++) {
      const a = Math.abs(f32[i]);
      if (a > amax) amax = a;
    }
    const rawScale = amax / qmax;
    const halfScale = floatToHalf(rawScale);
    scales[g] = halfScale;
    const scale = decodeFloat16(scales.subarray(g, g + 1))[0];
    const inv = scale > 1e-30 ? 1 / scale : 0;

    for (let i = start; i < end; i++) {
      const q = inv > 0 ? Math.max(-qmax, Math.min(qmax, Math.round(f32[i] * inv))) : 0;
      const nib = (q + 8) & 0x0f; // bias +8 -> [1..15]
      const byteIdx = i >>> 1;
      if ((i & 1) === 0) data[byteIdx] |= nib;
      else data[byteIdx] |= nib << 4;
    }
  }
  return { n, groupSize, scales, data };
}

export function qGroup4Unpack({ n, groupSize = 64, scales, data }) {
  const out = new Float32Array(n);
  const fScales = decodeFloat16(scales);
  for (let i = 0; i < n; i++) {
    const g = Math.floor(i / groupSize);
    const b = data[i >>> 1];
    const nib = (i & 1) === 0 ? (b & 0x0f) : ((b >>> 4) & 0x0f);
    out[i] = (nib - 8) * fScales[g];
  }
  return out;
}

/** Compute X2_ord per-layer occupancy gains for a batch of B packed 8x64 boards. Returns Float32Array(NUM_LAYERS * B). */
export function x2LayerGains(boardsInt8, batchSize) {
  const out = new Float32Array(NUM_LAYERS * batchSize);
  for (let b = 0; b < batchSize; b++) {
    const curOff = b * 512 + 7 * 64; // latest board frame (h = 7)
    let occCount = 0;
    for (let sq = 0; sq < 64; sq++) if (boardsInt8[curOff + sq] !== 0) occCount += 1;
    const occ = occCount / 64 - 0.35;
    for (let l = 0; l < NUM_LAYERS; l++) {
      const v = Math.max(-1.0, Math.min(1.0, X2_A[l] + X2_B[l] * occ));
      out[l * batchSize + b] = Math.exp(v);
    }
  }
  return out;
}

/**
 * Quantize L2-normalized float32 memory keys (N x D) into int8 + FP16 row scale.
 */
export function quantizeKeysInt8(keysF32, nRows, dim = MEM_DIM) {
  const q = new Int8Array(nRows * dim);
  const scales = new Uint16Array(nRows);
  for (let r = 0; r < nRows; r++) {
    const off = r * dim;
    let norm2 = 0;
    for (let d = 0; d < dim; d++) norm2 += keysF32[off + d] * keysF32[off + d];
    const invNorm = norm2 > 1e-24 ? 1 / Math.sqrt(norm2) : 0;
    let amax = 0;
    for (let d = 0; d < dim; d++) {
      const v = keysF32[off + d] * invNorm;
      keysF32[off + d] = v;
      const a = Math.abs(v);
      if (a > amax) amax = a;
    }
    const sc = amax / 127;
    scales[r] = floatToHalf(sc);
    const scDec = decodeFloat16(scales.subarray(r, r + 1))[0];
    const inv = scDec > 1e-30 ? 1 / scDec : 0;
    for (let d = 0; d < dim; d++) {
      q[off + d] = inv > 0 ? Math.max(-127, Math.min(127, Math.round(keysF32[off + d] * inv))) : 0;
    }
  }
  return { nRows, dim, q, scales };
}

/**
 * Pack sparse top-16 residuals per memory row: (one_hot(move) - softmax(zS)) -> { idx: Uint16Array(N*16), val: Uint16Array(N*16 fp16) }.
 */
export function packSparseResiduals(zS, moves, legalIdx, legalOff, nRows, vocabSize = 4352) {
  const idxOut = new Uint16Array(nRows * MEM_TOP_R);
  const valOut = new Uint16Array(nRows * MEM_TOP_R);
  const topIdx = new Int32Array(MEM_TOP_R);
  const topVal = new Float32Array(MEM_TOP_R);
  const topAbs = new Float32Array(MEM_TOP_R);

  for (let r = 0; r < nRows; r++) {
    const zOff = r * vocabSize;
    const lStart = legalOff[r];
    const lEnd = legalOff[r + 1];
    const played = moves[r];
    let maxZ = -Infinity;
    for (let k = lStart; k < lEnd; k++) {
      const v = zS[zOff + legalIdx[k]];
      if (v > maxZ) maxZ = v;
    }
    let sumExp = 0;
    for (let k = lStart; k < lEnd; k++) sumExp += Math.exp(zS[zOff + legalIdx[k]] - maxZ);
    const invSum = sumExp > 0 ? 1 / sumExp : 0;

    let count = 0;
    for (let k = lStart; k < lEnd; k++) {
      const mv = legalIdx[k];
      const p = Math.exp(zS[zOff + mv] - maxZ) * invSum;
      const res = (mv === played ? 1 : 0) - p;
      const a = Math.abs(res);
      if (count < MEM_TOP_R) {
        topIdx[count] = mv;
        topVal[count] = res;
        topAbs[count] = a;
        count += 1;
      } else {
        // Replace smallest abs if larger
        let minI = 0;
        for (let j = 1; j < MEM_TOP_R; j++) if (topAbs[j] < topAbs[minI]) minI = j;
        if (a > topAbs[minI]) {
          topIdx[minI] = mv;
          topVal[minI] = res;
          topAbs[minI] = a;
        }
      }
    }
    const outOff = r * MEM_TOP_R;
    for (let j = 0; j < count; j++) {
      idxOut[outOff + j] = topIdx[j];
      valOut[outOff + j] = floatToHalf(topVal[j]);
    }
  }
  return { nRows, topR: MEM_TOP_R, idx: idxOut, val: valOut };
}

/**
 * Retrieve i8mem residual logit deltas for a single normalized query key `kQ` (Float32Array(512))
 * over legal move columns `legalCols`. Exact match to scout_ml_v4_final.py (K=128, T=0.10, scale=8.0).
 */
export function retrieveMemoryDelta(kQ, mem, legalCols, { topK = MEM_TOP_K, temp = MEM_TEMP, scale = MEM_SCALE } = {}) {
  const out = new Float32Array(legalCols.length);
  const nS = mem?.nRows || 0;
  if (!nS || !legalCols.length) return out;

  const dim = mem.dim || MEM_DIM;
  const kS = mem.kSq;
  const sS = mem.kSscalesF32 || decodeFloat16(mem.kSscales);
  const kEff = Math.min(topK, nS);

  // Dot products against all nS memory keys (nS <= 3200, dim = 512 -> ~1.6M MACs = <1ms in JS!).
  const sims = new Float32Array(nS);
  for (let r = 0; r < nS; r++) {
    const off = r * dim;
    let dot = 0;
    for (let d = 0; d < dim; d++) dot += kQ[d] * kS[off + d];
    sims[r] = dot * sS[r];
  }

  // Partial top-K selection
  const bestIdx = new Int32Array(kEff);
  const bestSim = new Float32Array(kEff);
  bestSim.fill(-Infinity);
  for (let r = 0; r < nS; r++) {
    const v = sims[r];
    if (v <= bestSim[kEff - 1]) continue;
    let pos = kEff - 1;
    while (pos > 0 && v > bestSim[pos - 1]) {
      bestSim[pos] = bestSim[pos - 1];
      bestIdx[pos] = bestIdx[pos - 1];
      pos -= 1;
    }
    bestSim[pos] = v;
    bestIdx[pos] = r;
  }

  const ref = bestSim[0];
  const weights = new Float64Array(kEff);
  let wSum = 0;
  for (let j = 0; j < kEff; j++) {
    const e = Math.exp((bestSim[j] - ref) / temp);
    weights[j] = e;
    wSum += e;
  }
  const invW = wSum > 0 ? scale / wSum : 0;

  // Map legalCols -> slot in `out`
  const colToSlot = new Map();
  for (let i = 0; i < legalCols.length; i++) colToSlot.set(legalCols[i], i);

  const raIdx = mem.raIdx;
  const raVal = mem.raValF32 || decodeFloat16(mem.raVal);
  const topR = mem.topR || MEM_TOP_R;
  for (let j = 0; j < kEff; j++) {
    const row = bestIdx[j];
    const w = weights[j] * invW;
    const base = row * topR;
    for (let t = 0; t < topR; t++) {
      const val = raVal[base + t];
      if (val === 0) continue;
      const slot = colToSlot.get(raIdx[base + t]);
      if (slot !== undefined) out[slot] += w * val;
    }
  }
  return out;
}
