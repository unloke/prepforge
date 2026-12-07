// Maia3-5M + PGK4 + X2_ord forward graph and batch helpers for TF.js WebGPU.
// Pure functional builders that take the worker's `tf` instance — zero worker state.

import { BOARD_STRIDE, VOCAB_SIZE } from "./opponent-model-encoding.js";
import { normalizeLogProbs, bayesFuse } from "./opponent-hpos.js";
import { NC, AD_HID, NUM_LAYERS, DIM_VIT, MEM_DIM, MEM_TOP_R, floatToHalf, qGroup4Pack, qGroup4Unpack, seededNormal, x2LayerGains, retrieveMemoryDelta } from "./opponent-trackb-math.js";

export const TRAIN_BATCH = 64;

function lin(tf, x, prefix, W) {
  const sh = x.shape;
  const y = tf.matMul(x.reshape([-1, sh[sh.length - 1]]), W[`${prefix}.weight`]);
  const b = W[`${prefix}.bias`];
  return (b ? y.add(b) : y).reshape([...sh.slice(0, -1), y.shape[1]]);
}

function gelu(tf, x) {
  return x.mul(0.5).mul(tf.erf(x.div(Math.SQRT2)).add(1));
}

function layerNorm(tf, x, prefix, W) {
  const { mean, variance } = tf.moments(x, -1, true);
  return x
    .sub(mean)
    .mul(variance.add(1e-5).rsqrt())
    .mul(W[`${prefix}.weight`])
    .add(W[`${prefix}.bias`]);
}

function rmsNorm(tf, x, prefix, W) {
  return x
    .mul(x.square().mean(-1, true).add(1.1920928955078125e-7).rsqrt())
    .mul(W[`${prefix}.weight`]);
}

export function interpolateEloTensor(tf, eloTensor, W) {
  const ratio = eloTensor.clipByValue(0, 5000).div(5000).reshape([-1, 1]);
  return ratio
    .mul(W["elo_embedding_low.weight"])
    .add(tf.scalar(1).sub(ratio).mul(W["elo_embedding_high.weight"]));
}

/**
 * Forward policy returning { logits: [B, 4352], normX?: [B, 64, 256] }.
 * Attaches PGK4 piece-gated adapters when `adapter` is passed, and X2_ord when `x2GainsT` is passed.
 * `tidyLayers` frees each layer's intermediates as soon as it is done: inference only (a
 * gradient tape needs them). Without it a 64-position batch holds ~1.5 GB until the end,
 * which kills a phone's tab.
 */
export function forwardPolicy(tf, boardsT, selfEmbT, oppoT, W, adapter = null, x2GainsT = null, returnNormX = false, tidyLayers = false) {
  const B = boardsT.shape[0];
  const tokens = tf
    .oneHot(boardsT, 13)
    .toFloat()
    .slice([0, 0, 0, 1], [B, 8, 64, 12])
    .transpose([0, 2, 1, 3])
    .reshape([B, 64, 96]);
  const opp = interpolateEloTensor(tf, oppoT, W);
  let x = lin(
    tf,
    tf.concat(
      [
        tokens,
        selfEmbT.reshape([1, 1, 128]).tile([B, 64, 1]),
        opp.expandDims(1).tile([1, 64, 1]),
      ],
      -1,
    ),
    "token_projection",
    W,
  );

  let clsOneHot = null;
  if (adapter) {
    const curBoard = boardsT.slice([0, 7, 0], [B, 1, 64]).reshape([B, 64]);
    clsOneHot = tf.oneHot(curBoard, NC).toFloat().expandDims(-1);
  }

  const layer = (x, i) => {
    const n = `transformer.layers.${i}`;
    const a = `${n}.self_attn`;
    let g = layerNorm(tf, gelu(tf, lin(tf, x.mean(1), `${a}.sm2`, W)), `${a}.ln1`, W);
    g = layerNorm(tf, gelu(tf, lin(tf, g, `${a}.sm3`, W)), `${a}.ln2`, W).reshape([B * 8, 64]);
    const bias = tf.matMul(g, W.gab_shared_weight).reshape([B * 8, 64, 64]);
    const qkv = tf.matMul(x.reshape([B * 64, DIM_VIT]), W[`${a}.mha.in_proj_weight`]).reshape([B, 64, 3, 8, 32]);
    const heads = tf.unstack(qkv, 2).map((v) => v.transpose([0, 2, 1, 3]).reshape([B * 8, 64, 32]));
    const att = tf.softmax(tf.matMul(heads[0], heads[1], false, true).div(Math.sqrt(32)).add(bias), -1);
    const sa = tf.matMul(att, heads[2]).reshape([B, 8, 64, 32]).transpose([0, 2, 1, 3]).reshape([B, 64, DIM_VIT]);
    x = rmsNorm(tf, x.add(lin(tf, sa, `${a}.mha.out_proj`, W)), `${n}.norm1`, W);

    const mlpOut = lin(tf, gelu(tf, lin(tf, x, `${n}.linear1`, W)), `${n}.linear2`, W);
    let ffnOut = mlpOut;
    if (adapter) {
      const hRaw = gelu(tf, tf.matMul(x.reshape([B * 64, DIM_VIT]), adapter.W1[i])).reshape([B, 64, NC, AD_HID]);
      const hGated = hRaw.mul(clsOneHot).reshape([B * 64, NC * AD_HID]);
      let o = tf.matMul(hGated, adapter.W2[i]).reshape([B, 64, DIM_VIT]);
      if (x2GainsT) {
        const gainL = x2GainsT.slice([i, 0, 0, 0], [1, B, 1, 1]).reshape([B, 1, 1]);
        o = o.mul(gainL);
      }
      ffnOut = mlpOut.add(o);
    }
    return rmsNorm(tf, x.add(ffnOut), `${n}.norm2`, W);
  };
  for (let i = 0; i < NUM_LAYERS; i++) {
    const prev = x;
    x = tidyLayers ? tf.tidy(() => layer(prev, i)) : layer(prev, i);
  }

  x = layerNorm(tf, x, "transformer.norm", W);
  const fr = lin(tf, x, "proj_sq_from", W);
  const to = lin(tf, x, "proj_sq_to", W);
  const sb = tf.matMul(fr, to, false, true).div(16);
  const pb = lin(tf, to.slice([0, 56, 0], [B, 8, DIM_VIT]), "promo_bias_proj", W).mul(16);
  const promo = sb.slice([0, 48, 56], [B, 8, 8]).expandDims(-1).add(pb.expandDims(1)).reshape([B, 256]);
  const logits = tf.concat([sb.reshape([B, 4096]), promo], 1);
  return returnNormX ? { logits, normX: x } : { logits };
}

export function buildTrainBatch(tf, ids, ds, padTo = TRAIN_BATCH) {
  const actual = ids.length;
  const B = padTo;
  const boards = new Int32Array(B * BOARD_STRIDE);
  const oppo = new Float32Array(B);
  const mask = new Float32Array(B * VOCAB_SIZE);
  const labels = new Float32Array(B * VOCAB_SIZE);
  mask.fill(-1e4);
  for (let j = 0; j < B; j++) {
    const r = j < actual ? ids[j] : ids[0];
    const srcOff = r * BOARD_STRIDE;
    const dstOff = j * BOARD_STRIDE;
    for (let k = 0; k < BOARD_STRIDE; k++) boards[dstOff + k] = ds.boards[srcOff + k];
    oppo[j] = ds.oppoElos[r];
    if (j < actual) labels[j * VOCAB_SIZE + ds.moves[r]] = 1;
    const lStart = ds.legalOff[r];
    const lEnd = ds.legalOff[r + 1];
    for (let k = lStart; k < lEnd; k++) mask[j * VOCAB_SIZE + ds.legalIdx[k]] = 0;
  }
  return {
    actual,
    B,
    boards: tf.tensor(boards, [B, 8, 64], "int32"),
    oppo: tf.tensor1d(oppo, "float32"),
    mask: tf.tensor2d(mask, [B, VOCAB_SIZE], "float32"),
    labels: tf.tensor2d(labels, [B, VOCAB_SIZE], "float32"),
  };
}

export function buildI0Arrays(seed) {
  const out = [];
  for (let l = 0; l < NUM_LAYERS; l++) {
    out.push(seededNormal(DIM_VIT * NC * AD_HID, (seed + 1700 + l * 31) >>> 0, 1 / 16.0));
  }
  return out;
}

export function packTwinDeltasQ4(tensorNames, hostDeltaAccum, adW1Accum, adW2Accum, i0Arrays) {
  const hostQ4 = {};
  for (const name of tensorNames) hostQ4[name] = qGroup4Pack(hostDeltaAccum[name], 64);
  const adW1Q4 = [];
  const adW2Q4 = [];
  for (let l = 0; l < NUM_LAYERS; l++) {
    const dw1 = new Float32Array(adW1Accum[l].length);
    const i0 = i0Arrays[l];
    for (let k = 0; k < dw1.length; k++) dw1[k] = adW1Accum[l][k] - i0[k];
    adW1Q4.push(qGroup4Pack(dw1, 64));
    adW2Q4.push(qGroup4Pack(adW2Accum[l], 64));
  }
  return { hostQ4, adW1Q4, adW2Q4 };
}

export function reconstructAdaptedGpuWeights(tf, manifest, tensorNames, baseWeights, hostQ4, adW1Q4, adW2Q4, i0Arrays) {
  const adaptedW = {};
  for (const name of tensorNames) {
    const spec = manifest.tensors[name];
    const dArr = qGroup4Unpack(hostQ4[name]);
    adaptedW[name] = tf.tidy(() => baseWeights[name].add(tf.tensor(dArr, spec.shape, "float32")));
  }
  const adaptedAD = {
    W1: adW1Q4.map((q, l) => {
      const dw = qGroup4Unpack(q), i0 = i0Arrays[l], w = new Float32Array(dw.length);
      for (let k = 0; k < w.length; k++) w[k] = i0[k] + dw[k];
      return tf.tensor2d(w, [DIM_VIT, NC * AD_HID]);
    }),
    W2: adW2Q4.map((q) => tf.tensor2d(qGroup4Unpack(q), [NC * AD_HID, DIM_VIT])),
  };
  return { adaptedW, adaptedAD };
}

export function packBatchSparseResiduals(zArr, dataset, startRow, actual, raIdx, raVal) {
  const topIdx = new Int32Array(MEM_TOP_R);
  const topVal = new Float32Array(MEM_TOP_R);
  const topAbs = new Float32Array(MEM_TOP_R);
  for (let j = 0; j < actual; j++) {
    const r = startRow + j, zOff = j * VOCAB_SIZE, lStart = dataset.legalOff[r], lEnd = dataset.legalOff[r + 1], played = dataset.moves[r];
    let maxZ = -Infinity;
    for (let k = lStart; k < lEnd; k++) { const v = zArr[zOff + dataset.legalIdx[k]]; if (v > maxZ) maxZ = v; }
    let sumExp = 0;
    for (let k = lStart; k < lEnd; k++) sumExp += Math.exp(zArr[zOff + dataset.legalIdx[k]] - maxZ);
    const invSum = sumExp > 0 ? 1 / sumExp : 0;
    let count = 0;
    for (let k = lStart; k < lEnd; k++) {
      const mv = dataset.legalIdx[k];
      const resid = (mv === played ? 1 : 0) - Math.exp(zArr[zOff + mv] - maxZ) * invSum;
      const a = Math.abs(resid);
      if (count < MEM_TOP_R) {
        topIdx[count] = mv; topVal[count] = resid; topAbs[count] = a; count += 1;
      } else {
        let minI = 0;
        for (let t = 1; t < MEM_TOP_R; t++) if (topAbs[t] < topAbs[minI]) minI = t;
        if (a > topAbs[minI]) { topIdx[minI] = mv; topVal[minI] = resid; topAbs[minI] = a; }
      }
    }
    const outOff = r * MEM_TOP_R;
    for (let t = 0; t < count; t++) { raIdx[outOff + t] = topIdx[t]; raVal[outOff + t] = floatToHalf(topVal[t]); }
  }
}

export async function runPredictBatch({ tf, baseWeights, projT, twin, items, oppoElo, selfElo = 1500, infBatch = 64 }) {
  const n = items?.length || 0;
  if (!n) return [];
  const selfEmbT = twin
    ? twin.selfEmb
    : tf.tidy(() => interpolateEloTensor(tf, tf.tensor1d([Number(selfElo) || 1500]), baseWeights));
  const results = new Array(n);
  try {
    for (let s = 0; s < n; s += infBatch) {
      const actual = Math.min(infBatch, n - s);
      const B = actual;
      const bInt32 = new Int32Array(B * BOARD_STRIDE);
      const bInt8 = new Int8Array(B * BOARD_STRIDE);
      const oppo = new Float32Array(B);
      for (let j = 0; j < B; j++) {
        const it = items[s + j], src = it.boards, off = j * BOARD_STRIDE;
        for (let k = 0; k < BOARD_STRIDE; k++) { bInt32[off + k] = src[k]; bInt8[off + k] = src[k]; }
        oppo[j] = Number(it.oppoElo ?? oppoElo ?? twin?.meta.elo ?? selfElo) || 1500;
      }
      const { z0Arr, z1Arr, projArr } = await (async () => {
        const res = tf.tidy(() => {
          const bT = tf.tensor(bInt32, [B, 8, 64], "int32");
          const oT = tf.tensor1d(oppo, "float32");
          const baseOut = forwardPolicy(tf, bT, selfEmbT, oT, baseWeights, null, null, false, true);
          if (!twin) return { z0: baseOut.logits };
          const gT = tf.tensor(x2LayerGains(bInt8, B), [NUM_LAYERS, B, 1, 1], "float32");
          const adOut = forwardPolicy(tf, bT, selfEmbT, oT, twin.W, twin.AD, gT, true, true);
          const proj = tf.matMul(adOut.normX.reshape([B, 64 * DIM_VIT]), projT);
          return { z0: baseOut.logits, z1: adOut.logits, proj };
        });
        if (!twin) {
          const z0A = await res.z0.data();
          res.z0.dispose();
          return { z0Arr: z0A, z1Arr: null, projArr: null };
        }
        const [z0A, z1A, pA] = await Promise.all([res.z0.data(), res.z1.data(), res.proj.data()]);
        tf.dispose([res.z0, res.z1, res.proj]);
        return { z0Arr: z0A, z1Arr: z1A, projArr: pA };
      })();

      for (let j = 0; j < actual; j++) {
        const idx = s + j, it = items[idx], cols = it.cols, m = cols.length, zOff = j * VOCAB_SIZE;
        const z0Legal = new Float64Array(m);
        for (let k = 0; k < m; k++) z0Legal[k] = z0Arr[zOff + cols[k]];
        const lpBase = normalizeLogProbs(z0Legal);
        if (!twin) { results[idx] = { lpBase, lpFinal: lpBase, nPos: 0 }; continue; }
        const kQ = new Float32Array(MEM_DIM), pOff = j * MEM_DIM;
        let norm2 = 0;
        for (let d = 0; d < MEM_DIM; d++) { const v = projArr[pOff + d] - twin.muProj[d]; kQ[d] = v; norm2 += v * v; }
        const invNorm = norm2 > 1e-24 ? 1 / Math.sqrt(norm2) : 0;
        for (let d = 0; d < MEM_DIM; d++) kQ[d] *= invNorm;
        const dz = retrieveMemoryDelta(kQ, twin.mem, cols);
        const zBlend = new Float64Array(m), alpha = twin.alpha;
        for (let k = 0; k < m; k++) {
          const z1k = z1Arr[zOff + cols[k]] + dz[k];
          zBlend[k] = z0Legal[k] + alpha * (z1k - z0Legal[k]);
        }
        const lpPrior = normalizeLogProbs(zBlend);
        const posStats = it.key ? twin.posModel.getPosCounts(it.key, cols) : { c: null, n: 0 };
        const lpFinal = posStats.n > 0 ? bayesFuse(lpPrior, posStats.c, posStats.n, twin.tau) : lpPrior;
        results[idx] = { lpBase, lpPrior, lpFinal, nPos: posStats.n };
      }
    }
  } finally {
    if (!twin) selfEmbT.dispose();
  }
  return results;
}
