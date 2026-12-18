// WebGPU Opponent Model Worker: trains & serves locked Scout-ML v4 Track B twins
// (TB_M2_FINAL / TB_M1_FINAL: PGK4-q4 + X2_ord + i8mem + Elo-scheduled alpha & Bayesian EMP).
//
// Lazily loaded via dynamic Worker() only when Scout personalization or Train -> Play
// opponent sparring is requested. TF.js core + WebGPU backend are bundled into this
// worker chunk (ESM, no eval, so the app CSP allows them).

import { loadVerifiedWeights } from "./maia3-weights-loader.js";
import {
  getCachedOpponentWeights,
  putCachedOpponentWeights,
  deleteCachedOpponentWeights,
} from "./opponent-twin-cache.js";
import {
  BOARD_STRIDE,
  VOCAB_SIZE,
} from "./opponent-model-encoding.js";
import {
  eloAlpha,
  eloTau,
  HPosModel,
} from "./opponent-hpos.js";
import {
  NC,
  AD_HID,
  NUM_LAYERS,
  DIM_VIT,
  MEM_DIM,
  MEM_TOP_R,
  decodeFloat16,
  seededNormal,
  memberOrders,
  x2LayerGains,
  quantizeKeysInt8,
} from "./opponent-trackb-math.js";
import {
  TRAIN_BATCH,
  interpolateEloTensor,
  forwardPolicy,
  buildTrainBatch,
  buildI0Arrays,
  packTwinDeltasQ4,
  reconstructAdaptedGpuWeights,
  packBatchSparseResiduals,
  runPredictBatch,
} from "./opponent-model-net.js";

const INF_BATCH = 64;
const PROJ_SEED = 12345;

let tf = null;
let gradientsReady = null;
let manifest = null;
let tensorNames = [];
let baseWeights = null; // name -> tf.Tensor (FP32)
let projTensor = null;  // [16384, 512] FP32
let adapterInfo = {};
let initPromise = null;

// Active loaded twin state on GPU/CPU for fast inference
let activeTwin = null;
// activeTwin = {
//   meta: { key, modelId, username, speed, elo, tier, seed, nMoves },
//   W: { [name]: tf.Tensor },
//   AD: { W1: tf.Tensor[], W2: tf.Tensor[] },
//   selfEmb: tf.Tensor [1, 128],
//   muProj: Float32Array(512),
//   mem: { nRows, dim, kSq, kSscalesF32, raIdx, raValF32, topR },
//   posModel: HPosModel,
//   alpha: number,
//   tau: number,
// }

async function syncGpu() {
  if (!tf) return;
  const be = tf.backend();
  if (be?.device) {
    if (be.commandEncoder) {
      be.endComputePassEncoder();
      be.submitQueue();
    }
    await be.device.queue.onSubmittedWorkDone();
  }
}

// WebGPU trains and serves twins. Without it the base model still runs on WebGL for
// inference only (HPOS_HYB), which is what a phone gets. WebGL and autograd gradients
// are loaded lazily so WebGPU desktop skips the WebGL backend and pure HPOS inference
// skips gradient registration entirely.
async function ensureTf({ webgpu }) {
  if (tf) return tf;
  const core = await import("@tensorflow/tfjs-core");
  await import("@tensorflow/tfjs-core/dist/public/chained_ops/register_all_chained_ops");
  const useGpu = webgpu && !!self.navigator?.gpu;
  let ok = false;
  if (useGpu) {
    await import("@tensorflow/tfjs-backend-webgpu");
    core.env().set("WEBGPU_MATMUL_PROGRAM_TYPE", 3);
    core.env().set("WEBGPU_CPU_FORWARD", false);
    ok = await core.setBackend("webgpu").catch(() => false);
  }
  if (!ok) {
    await import("@tensorflow/tfjs-backend-webgl");
    ok = await core.setBackend("webgl").catch(() => false);
  }
  if (!ok) throw new Error("Neither WebGPU nor WebGL is available");
  await core.ready();
  tf = core;
  const info = tf.backend()?.device?.adapterInfo;
  adapterInfo = info
    ? { vendor: info.vendor || "", architecture: info.architecture || "", device: info.device || "", description: info.description || "" }
    : {};
  return tf;
}

function ensureGradients() {
  gradientsReady ??= import("@tensorflow/tfjs-core/dist/register_all_gradients").catch((err) => { gradientsReady = null; throw err; });
  return gradientsReady;
}

function getProjTensor() {
  if (!projTensor || projTensor.isDisposed) {
    const arr = seededNormal(64 * DIM_VIT * MEM_DIM, PROJ_SEED, 1 / Math.sqrt(MEM_DIM));
    projTensor = tf.keep(tf.tensor2d(arr, [64 * DIM_VIT, MEM_DIM]));
  }
  return projTensor;
}

function disposeActiveTwin() {
  if (!activeTwin) return;
  try {
    for (const t of Object.values(activeTwin.W || {})) t.dispose();
    for (const t of activeTwin.AD?.W1 || []) t.dispose();
    for (const t of activeTwin.AD?.W2 || []) t.dispose();
    activeTwin.selfEmb?.dispose();
  } catch { /* ignore */ }
  activeTwin = null;
}

async function handleInit({ manifestUrl, webgpu = false }) {
  if (baseWeights) {
    return {
      backend: tf.getBackend(),
      modelId: manifest.model_id,
      totalParams: manifest.total_params,
      adapter: adapterInfo,
    };
  }
  if (initPromise) return initPromise;

  initPromise = (async () => {
    postProgress("runtime", 0, 1);
    const loadWeights = (async () => {
      const mResp = await fetch(manifestUrl || "/static/maia3/opponent-model.manifest.json");
      if (!mResp.ok) throw new Error(`opponent manifest ${mResp.status}`);
      const loadedManifest = await mResp.json();
      // The weights live on the public model host, never on our server; the manifest
      // pins the exact revision.
      const url = `${loadedManifest.asset_base}${loadedManifest.file}`;
      const { buf } = await loadVerifiedWeights({
        entry: { file: loadedManifest.file, bytes: loadedManifest.bytes, sha256: loadedManifest.sha256 },
        url, report: (stage, loaded, total) => postProgress(stage, loaded, total),
        cache: { get: getCachedOpponentWeights, put: putCachedOpponentWeights, del: deleteCachedOpponentWeights },
      });
      return { loadedManifest, buf };
    })();
    const [, { loadedManifest, buf }] = await Promise.all([ensureTf({ webgpu }), loadWeights]);
    manifest = loadedManifest;

    postProgress("decode", 0, 1);
    const u16 = new Uint16Array(buf);
    baseWeights = {};
    tensorNames = Object.keys(manifest.tensors);
    for (const name of tensorNames) {
      const spec = manifest.tensors[name];
      const f32 = decodeFloat16(u16.subarray(spec.offset, spec.offset + spec.size));
      baseWeights[name] = tf.tensor(f32, spec.shape, "float32");
    }
    postProgress("decode", 1, 1);
    return {
      backend: tf.getBackend(),
      modelId: manifest.model_id,
      totalParams: manifest.total_params,
      adapter: adapterInfo,
    };
  })().catch((err) => {
    initPromise = null;
    throw err;
  });

  return initPromise;
}

// ---------------------------------------------------------------------------
// Training: TB_M2_FINAL (2 members, 0-val) / TB_M1_FINAL (1 member)
// ---------------------------------------------------------------------------

async function handleTrainTwin(payload) {
  const {
    key,
    username = "",
    speed = "all",
    elo = 1500,
    tier = "TB_M2_FINAL",
    seed = 1001,
    gamesHash = "",
    gameCount = 0,
    posCounts = {},
    dataset, // { n, boards: Int8Array, moves: Int32Array, oppoElos: Float32Array, legalIdx: Int32Array, legalOff: Int32Array }
  } = payload;

  if (!baseWeights) throw new Error("Opponent model worker not initialized");
  if (tf.getBackend() !== "webgpu") throw new Error("Twin training needs WebGPU");
  await ensureGradients();
  const n = dataset.n;
  if (!n || n < 1) throw new Error("Empty opponent dataset");

  const nMembers = tier === "TB_M1_FINAL" ? 1 : 2;
  const hostLr = elo >= 2150 ? 7.5e-6 : 3e-5;
  const adLr = elo >= 2150 ? 5e-4 : 2e-3;
  const wd = elo >= 2150 ? 0.01 : 0.0;

  const t0 = performance.now();
  const selfEmbT = tf.tidy(() => interpolateEloTensor(tf, tf.tensor1d([Number(elo) || 1500]), baseWeights));
  const i0Arrays = buildI0Arrays(seed);
  const orders = memberOrders(n, seed, nMembers);

  const hostDeltaAccum = {};
  for (const name of tensorNames) hostDeltaAccum[name] = new Float32Array(manifest.tensors[name].size);
  const adW1Accum = Array.from({ length: NUM_LAYERS }, () => new Float32Array(DIM_VIT * NC * AD_HID));
  const adW2Accum = Array.from({ length: NUM_LAYERS }, () => new Float32Array(NC * AD_HID * DIM_VIT));

  const stepsPerMember = Math.ceil(n / TRAIN_BATCH);
  const totalSteps = stepsPerMember * nMembers;
  let globalStep = 0;

  // Allocate trainable variables & AdamW slots once and reset between members to avoid VRAM fragmentation.
  const Wvar = {};
  const hostVars = [];
  for (const name of tensorNames) {
    const v = baseWeights[name].variable(true, name);
    Wvar[name] = v;
    hostVars.push(v);
  }
  const adW1Vars = i0Arrays.map((arr, l) => tf.tensor2d(arr, [DIM_VIT, NC * AD_HID]).variable(true, `ad_w1_${l}`));
  const adW2Vars = Array.from({ length: NUM_LAYERS }, (_, l) =>
    tf.zeros([NC * AD_HID, DIM_VIT]).variable(true, `ad_w2_${l}`),
  );
  const allVars = [...hostVars, ...adW1Vars, ...adW2Vars];
  const slots = tf.tidy(() => allVars.map((w) => ({ m: tf.zerosLike(w).variable(false), v: tf.zerosLike(w).variable(false) })));
  const adapterObj = { W1: adW1Vars, W2: adW2Vars };

  try {
    for (let mi = 0; mi < nMembers; mi++) {
      if (mi > 0) {
        tf.tidy(() => {
          for (let i = 0; i < tensorNames.length; i++) hostVars[i].assign(baseWeights[tensorNames[i]]);
          for (let l = 0; l < NUM_LAYERS; l++) {
            adW1Vars[l].assign(tf.tensor2d(i0Arrays[l], [DIM_VIT, NC * AD_HID]));
            adW2Vars[l].assign(tf.zeros([NC * AD_HID, DIM_VIT]));
          }
          for (let i = 0; i < slots.length; i++) {
            slots[i].m.assign(tf.zerosLike(allVars[i]));
            slots[i].v.assign(tf.zerosLike(allVars[i]));
          }
        });
        await syncGpu();
      }

      const ord = orders[mi];
      let adamStep = 0;
      for (let s = 0; s < n; s += TRAIN_BATCH) {
        const slice = ord.subarray(s, Math.min(n, s + TRAIN_BATCH));
        const batch = buildTrainBatch(tf, slice, dataset, TRAIN_BATCH);
        const scaleLoss = batch.B / batch.actual;
        adamStep += 1;
        const bc1 = 1 - Math.pow(0.9, adamStep);
        const bc2 = 1 - Math.pow(0.999, adamStep);

        tf.tidy(() => {
          const { grads } = tf.variableGrads(() => {
            const { logits } = forwardPolicy(tf, batch.boards, selfEmbT, batch.oppo, Wvar, adapterObj, null, false);
            return tf.logSoftmax(logits.add(batch.mask), -1).mul(batch.labels).sum(-1).neg().mean().mul(scaleLoss);
          }, allVars);

          for (let i = 0; i < allVars.length; i++) {
            const w = allVars[i];
            const g = grads[w.name];
            if (!g) continue;
            const lr = i < hostVars.length ? hostLr : adLr;
            const st = slots[i];
            st.m.assign(st.m.mul(0.9).add(g.mul(0.1)));
            st.v.assign(st.v.mul(0.999).add(g.square().mul(0.001)));
            const delta = st.m.div(bc1).div(st.v.div(bc2).sqrt().add(1e-8)).mul(lr);
            if (wd > 0) w.assign(w.mul(1 - lr * wd).sub(delta));
            else w.assign(w.sub(delta));
          }
        });

        tf.dispose([batch.boards, batch.oppo, batch.mask, batch.labels]);
        await syncGpu();

        globalStep += 1;
        postProgress("train", globalStep, totalSteps, { member: mi + 1, nMembers });
      }

      // Accumulate deltas on CPU
      const invM = 1 / nMembers;
      for (let i = 0; i < tensorNames.length; i++) {
        const name = tensorNames[i];
        const diffT = tf.tidy(() => hostVars[i].sub(baseWeights[name]));
        const arr = await diffT.data();
        diffT.dispose();
        const acc = hostDeltaAccum[name];
        for (let k = 0; k < acc.length; k++) acc[k] += arr[k] * invM;
      }
      for (let l = 0; l < NUM_LAYERS; l++) {
        const w1Arr = await adW1Vars[l].data();
        const w2Arr = await adW2Vars[l].data();
        const a1 = adW1Accum[l];
        const a2 = adW2Accum[l];
        for (let k = 0; k < a1.length; k++) a1[k] += w1Arr[k] * invM;
        for (let k = 0; k < a2.length; k++) a2[k] += w2Arr[k] * invM;
      }
    }
  } finally {
    for (const v of allVars) v.dispose();
    for (const s of slots) {
      s.m.dispose();
      s.v.dispose();
    }
  }

  postProgress("compress", 0, 1);
  const { hostQ4, adW1Q4, adW2Q4 } = packTwinDeltasQ4(tensorNames, hostDeltaAccum, adW1Accum, adW2Accum, i0Arrays);
  const { adaptedW, adaptedAD } = reconstructAdaptedGpuWeights(tf, manifest, tensorNames, baseWeights, hostQ4, adW1Q4, adW2Q4, i0Arrays);

  postProgress("memory", 0, Math.ceil(n / INF_BATCH));
  const projT = getProjTensor();
  const sumX = new Float64Array(DIM_VIT);
  const rawProj = new Float32Array(n * MEM_DIM);
  const raIdx = new Uint16Array(n * MEM_TOP_R);
  const raVal = new Uint16Array(n * MEM_TOP_R);

  let memBatchIdx = 0;
  for (let s = 0; s < n; s += INF_BATCH) {
    const actual = Math.min(INF_BATCH, n - s);
    const B = INF_BATCH;
    const bInt32 = new Int32Array(B * BOARD_STRIDE);
    const bInt8 = new Int8Array(B * BOARD_STRIDE);
    const oppo = new Float32Array(B);
    for (let j = 0; j < B; j++) {
      const r = j < actual ? s + j : s;
      const srcOff = r * BOARD_STRIDE;
      const dstOff = j * BOARD_STRIDE;
      for (let k = 0; k < BOARD_STRIDE; k++) {
        const v = dataset.boards[srcOff + k];
        bInt32[dstOff + k] = v;
        bInt8[dstOff + k] = v;
      }
      oppo[j] = dataset.oppoElos[r];
    }
    const gains = x2LayerGains(bInt8, B);

    const { zArr, pArr, xSumArr } = await (async () => {
      const res = tf.tidy(() => {
        const bT = tf.tensor(bInt32, [B, 8, 64], "int32");
        const oT = tf.tensor1d(oppo, "float32");
        const gT = tf.tensor(gains, [NUM_LAYERS, B, 1, 1], "float32");
        const { logits, normX } = forwardPolicy(tf, bT, selfEmbT, oT, adaptedW, adaptedAD, gT, true, true);
        const validX = normX.slice([0, 0, 0], [actual, 64, DIM_VIT]);
        const xSum = validX.sum([0, 1]);
        const proj = tf.matMul(validX.reshape([actual, 64 * DIM_VIT]), projT);
        const validZ = logits.slice([0, 0], [actual, VOCAB_SIZE]);
        return { validZ, proj, xSum };
      });
      const [zA, pA, xsA] = await Promise.all([res.validZ.data(), res.proj.data(), res.xSum.data()]);
      tf.dispose([res.validZ, res.proj, res.xSum]);
      return { zArr: zA, pArr: pA, xSumArr: xsA };
    })();

    for (let d = 0; d < DIM_VIT; d++) sumX[d] += xSumArr[d];
    rawProj.set(pArr, s * MEM_DIM);
    packBatchSparseResiduals(zArr, dataset, s, actual, raIdx, raVal);
    memBatchIdx += 1;
    postProgress("memory", memBatchIdx, Math.ceil(n / INF_BATCH));
  }

  // Compute mu = sumX / (n * 64) and muProj = tile(mu, 64) @ PROJ
  const mu = new Float32Array(DIM_VIT);
  const denom = n * 64;
  for (let d = 0; d < DIM_VIT; d++) mu[d] = sumX[d] / denom;

  const muProj = await computeMuProj(mu);
  for (let r = 0; r < n; r++) {
    const off = r * MEM_DIM;
    for (let d = 0; d < MEM_DIM; d++) rawProj[off + d] -= muProj[d];
  }
  const qk = quantizeKeysInt8(rawProj, n, MEM_DIM);

  const memSerialized = {
    nRows: n,
    dim: MEM_DIM,
    topR: MEM_TOP_R,
    mu,
    kSq: qk.q,
    kSscales: qk.scales,
    raIdx,
    raVal,
  };

  // Compute serialized byte size for UI diagnostics / cache telemetry
  let twinBytes = mu.byteLength + qk.q.byteLength + qk.scales.byteLength + raIdx.byteLength + raVal.byteLength;
  for (const name of tensorNames) twinBytes += hostQ4[name].data.byteLength + hostQ4[name].scales.byteLength;
  for (let l = 0; l < NUM_LAYERS; l++) {
    twinBytes += adW1Q4[l].data.byteLength + adW1Q4[l].scales.byteLength + adW2Q4[l].data.byteLength + adW2Q4[l].scales.byteLength;
  }

  disposeActiveTwin();
  activeTwin = {
    meta: { key, modelId: manifest.model_id, username, speed, elo, tier, seed, nMoves: n },
    W: adaptedW,
    AD: adaptedAD,
    selfEmb: selfEmbT,
    muProj,
    mem: {
      nRows: n,
      dim: MEM_DIM,
      topR: MEM_TOP_R,
      kSq: qk.q,
      kSscalesF32: decodeFloat16(qk.scales),
      raIdx,
      raValF32: decodeFloat16(raVal),
    },
    posModel: HPosModel.fromPosCounts(posCounts),
    alpha: eloAlpha(elo),
    tau: eloTau(elo),
  };

  const trainMs = Math.round(performance.now() - t0);
  const record = {
    version: 1,
    key,
    username,
    speed,
    modelId: manifest.model_id,
    gamesHash,
    elo,
    tier,
    seed,
    nMoves: n,
    gameCount,
    bytes: twinBytes,
    trainMs,
    createdAt: Date.now(),
    hostQ4,
    adW1Q4,
    adW2Q4,
    mem: memSerialized,
    posCounts,
  };
  return { record, trainMs, bytes: twinBytes, memory: tf.memory() };
}

async function computeMuProj(mu) {
  const resT = tf.tidy(() => {
    const muT = tf.tensor1d(mu, "float32").reshape([1, 1, DIM_VIT]).tile([1, 64, 1]).reshape([1, 64 * DIM_VIT]);
    return tf.matMul(muT, getProjTensor()).reshape([MEM_DIM]);
  });
  const arr = Float32Array.from(await resT.data());
  resT.dispose();
  return arr;
}

// ---------------------------------------------------------------------------
// Load Cached Twin (~30ms unpack onto GPU)
// ---------------------------------------------------------------------------

async function handleLoadTwin({ record }) {
  if (!baseWeights) throw new Error("Opponent model worker not initialized");
  if (!record || record.modelId !== manifest.model_id) {
    throw new Error("Cached twin model mismatch");
  }
  const t0 = performance.now();
  disposeActiveTwin();

  const i0Arrays = buildI0Arrays(record.seed || 1001);
  const { adaptedW, adaptedAD } = reconstructAdaptedGpuWeights(tf, manifest, tensorNames, baseWeights, record.hostQ4, record.adW1Q4, record.adW2Q4, i0Arrays);
  const selfEmb = tf.tidy(() => interpolateEloTensor(tf, tf.tensor1d([Number(record.elo) || 1500]), baseWeights));
  const muProj = await computeMuProj(record.mem.mu);

  activeTwin = {
    meta: {
      key: record.key,
      modelId: record.modelId,
      username: record.username,
      speed: record.speed,
      elo: record.elo,
      tier: record.tier,
      seed: record.seed,
      nMoves: record.nMoves,
    },
    W: adaptedW,
    AD: adaptedAD,
    selfEmb,
    muProj,
    mem: {
      nRows: record.mem.nRows,
      dim: record.mem.dim || MEM_DIM,
      topR: record.mem.topR || MEM_TOP_R,
      kSq: record.mem.kSq,
      kSscalesF32: decodeFloat16(record.mem.kSscales),
      raIdx: record.mem.raIdx,
      raValF32: decodeFloat16(record.mem.raVal),
    },
    posModel: HPosModel.fromPosCounts(record.posCounts),
    alpha: eloAlpha(record.elo),
    tau: eloTau(record.elo),
  };

  await syncGpu();
  return { key: record.key, loadMs: Math.round(performance.now() - t0) };
}

// ---------------------------------------------------------------------------
// Batched Prediction: BASE + Adapted Track B + i8mem + alpha + Bayesian EMP
// ---------------------------------------------------------------------------

async function handlePredictBatch({ items, oppoElo, useBaseOnly = false, selfElo = 1500 }) {
  if (!baseWeights) throw new Error("Opponent model worker not initialized");
  const twin = useBaseOnly ? null : activeTwin;
  const results = await runPredictBatch({
    tf,
    baseWeights,
    projT: twin ? getProjTensor() : null,
    twin,
    items,
    oppoElo,
    selfElo,
    // WebGL (phones, browsers without WebGPU): small batches keep its pooled textures small.
    infBatch: tf.getBackend() === "webgpu" ? INF_BATCH : 16,
  });
  return { results };
}

function postProgress(stage, done, total, extra = null) {
  self.postMessage({ type: "progress", stage, done, total, ...(extra || {}) });
}

self.onmessage = async (event) => {
  const { id, cmd, payload } = event.data || {};
  try {
    let result;
    if (cmd === "init") result = await handleInit(payload || {});
    else if (cmd === "trainTwin") result = await handleTrainTwin(payload || {});
    else if (cmd === "loadTwin") result = await handleLoadTwin(payload || {});
    else if (cmd === "predictBatch") result = await handlePredictBatch(payload || {});
    else if (cmd === "status") {
      result = {
        ready: !!baseWeights,
        backend: tf ? tf.getBackend() : null,
        adapter: adapterInfo,
        activeTwin: activeTwin?.meta || null,
        memory: tf ? tf.memory() : null,
      };
    } else if (cmd === "disposeTwin") {
      disposeActiveTwin();
      result = { ok: true };
    } else {
      throw new Error(`Unknown opponent worker command: ${cmd}`);
    }
    self.postMessage({ id, ok: true, result });
  } catch (err) {
    self.postMessage({
      id,
      ok: false,
      error: String(err?.message || err),
      stack: err?.stack || "",
    });
  }
};
