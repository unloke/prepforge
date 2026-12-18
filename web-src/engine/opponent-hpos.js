// Zero-gradient HPOS hierarchical move-tilt model + Elo-aware Bayesian Dirichlet EMP posterior.
// Exact JS port of the lockbox-verified v4 Final formulation (scout_ml_v4_final.py):
//   - HPOS_HYB: instant (<20ms) mobile/preview opponent policy (EMP on FAM, HPOS on NEW).
//   - bayesFuse(logProbs, cx, nPos, tau): Dirichlet-Multinomial posterior over Track B prior.
//   - eloAlpha(elo): 0.95 (<1900) / 0.85 (1900-2200) / 0.70 (>=2200).
//   - eloTau(elo):   12.0 (<1400) / 4.0 (>=1400).
import { VOCAB_SIZE } from "./opponent-model-encoding.js";

export function eloAlpha(elo) {
  const r = Number(elo) || 1500;
  if (r < 1900) return 0.95;
  if (r < 2200) return 0.85;
  return 0.7;
}

export function eloTau(elo) {
  const r = Number(elo) || 1500;
  return r < 1400 ? 12.0 : 4.0;
}

export function logSumExp(arr) {
  let m = -Infinity;
  for (let i = 0; i < arr.length; i++) if (arr[i] > m) m = arr[i];
  if (!Number.isFinite(m)) return -Infinity;
  let s = 0;
  for (let i = 0; i < arr.length; i++) s += Math.exp(arr[i] - m);
  return m + Math.log(s);
}

export function normalizeLogProbs(logits) {
  const out = new Float64Array(logits.length);
  const z = logSumExp(logits);
  for (let i = 0; i < logits.length; i++) out[i] = logits[i] - z;
  return out;
}

/** Dirichlet-Multinomial posterior: (cx + tau * p_prior) / (nPos + tau). Exact no-op when nPos === 0. */
export function bayesFuse(lpPrior, cx, nPos, tau) {
  if (!nPos || nPos <= 0 || !Number.isFinite(tau) || tau <= 0) return lpPrior;
  const n = lpPrior.length;
  const probs = new Float64Array(n);
  let sum = 0;
  const denom = nPos + tau;
  for (let i = 0; i < n; i++) {
    const p = Math.max(1e-12, (cx[i] + tau * Math.exp(lpPrior[i])) / denom);
    probs[i] = p;
    sum += p;
  }
  const out = new Float64Array(n);
  for (let i = 0; i < n; i++) out[i] = Math.log(probs[i] / sum);
  return out;
}

export class TiltTable {
  constructor() {
    this.c = new Map(); // key -> Map<moveId, count>
    this.e = new Map(); // key -> Map<moveId, expectedSum>
    this.n = new Map(); // key -> visitCount
  }

  add(key, cols, probs, played, w = 1) {
    if (key == null) return;
    this.n.set(key, (this.n.get(key) || 0) + w);
    let ck = this.c.get(key);
    if (!ck) {
      ck = new Map();
      this.c.set(key, ck);
    }
    ck.set(played, (ck.get(played) || 0) + w);
    if (probs) {
      let ek = this.e.get(key);
      if (!ek) {
        ek = new Map();
        this.e.set(key, ek);
      }
      for (let i = 0; i < cols.length; i++) {
        const col = cols[i];
        ek.set(col, (ek.get(col) || 0) + w * probs[i]);
      }
    }
  }

  get(key, cols) {
    const len = cols.length;
    const cArr = new Float64Array(len);
    const eArr = new Float64Array(len);
    if (key == null || !this.n.has(key)) return { c: cArr, e: eArr, n: 0 };
    const ck = this.c.get(key);
    const ek = this.e.get(key);
    for (let i = 0; i < len; i++) {
      const col = cols[i];
      if (ck) cArr[i] = ck.get(col) || 0;
      if (ek) eArr[i] = ek.get(col) || 0;
    }
    return { c: cArr, e: eArr, n: this.n.get(key) || 0 };
  }
}

export class HPosModel {
  constructor(alpha = 8.0) {
    this.alpha = alpha;
    this.wF = new Float64Array(VOCAB_SIZE);
    this.wF.fill(1.0);
    this.own = new TiltTable();
    this.both = new TiltTable();
    this.kpf = new TiltTable();
    this.pos = new TiltTable();
  }

  /**
   * Fit HPOS on opening rows.
   * `baseLogProbsList` may be omitted (falls back to uniform prior for exact EMP counts only).
   */
  fit(rows, baseLogProbsList = null) {
    const c = new Float64Array(VOCAB_SIZE);
    const e = new Float64Array(VOCAB_SIZE);
    for (let idx = 0; idx < rows.length; idx++) {
      const r = rows[idx];
      const cols = r.cols;
      let probs = null;
      if (baseLogProbsList && baseLogProbsList[idx]) {
        const lp = baseLogProbsList[idx];
        probs = new Float64Array(cols.length);
        for (let j = 0; j < cols.length; j++) probs[j] = Math.exp(lp[j]);
      } else if (cols.length > 0) {
        probs = new Float64Array(cols.length);
        probs.fill(1 / cols.length);
      }
      const w = Number.isFinite(r.w) && r.w > 0 ? r.w : 1;
      c[r.played] += w;
      if (probs) {
        for (let j = 0; j < cols.length; j++) e[cols[j]] += w * probs[j];
      }
      this.own.add(r.own, cols, probs, r.played, w);
      this.both.add(r.own != null || r.opp != null ? `${r.own ?? ""}|${r.opp ?? ""}` : null, cols, probs, r.played, w);
      this.kpf.add(r.kpf, cols, probs, r.played, w);
      this.pos.add(r.key, cols, probs, r.played, w);
    }
    const A = this.alpha;
    for (let i = 0; i < VOCAB_SIZE; i++) {
      this.wF[i] = (c[i] + A) / (e[i] + A);
    }
  }

  /** Predict { lpEmp, lpHpos, lpHyb, cx, nPos } over legal move indices `cols`. */
  predict(ctx, cols, lpBase) {
    const A = this.alpha;
    const len = cols.length;
    const own = this.own.get(ctx.own, cols);
    const both = this.both.get(ctx.own != null || ctx.opp != null ? `${ctx.own ?? ""}|${ctx.opp ?? ""}` : null, cols);
    const kpf = this.kpf.get(ctx.kpf, cols);
    const pos = this.pos.get(ctx.key, cols);

    const zHpos = new Float64Array(len);
    const pEmp = new Float64Array(len);
    let empSum = 0;
    for (let i = 0; i < len; i++) {
      const wF = this.wF[cols[i]];
      const wO = (own.c[i] + A * wF) / (own.e[i] + A);
      const wB = (both.c[i] + A * wO) / (both.e[i] + A);
      const wP = (kpf.c[i] + A * wB) / (kpf.e[i] + A);
      const wX = (pos.c[i] + A * wP) / (pos.e[i] + A);
      zHpos[i] = lpBase[i] + Math.log(Math.max(wX, 1e-12));
      const pe = Math.max(1e-12, (pos.c[i] + Math.exp(lpBase[i])) / (pos.n + 1));
      pEmp[i] = pe;
      empSum += pe;
    }
    const lpHpos = normalizeLogProbs(zHpos);
    const lpEmp = new Float64Array(len);
    for (let i = 0; i < len; i++) lpEmp[i] = Math.log(pEmp[i] / empSum);
    // Smooth Dirichlet fusion over hierarchical prior instead of a hard tau=1 cliff at n=1.
    const lpHyb = pos.n > 0 ? bayesFuse(lpHpos, pos.c, pos.n, 4.0) : lpHpos;
    return {
      lpEmp,
      lpHpos,
      lpHyb,
      cx: pos.c,
      nPos: pos.n,
    };
  }

  /** Compact serialization of exact position counts (pos key -> [[moveId, count], ...]) for IndexedDB twins. */
  exportPosCounts() {
    const out = {};
    for (const [key, ck] of this.pos.c.entries()) {
      const n = this.pos.n.get(key) || 0;
      if (n <= 0) continue;
      out[key] = { n, m: [...ck.entries()] };
    }
    return out;
  }

  static fromPosCounts(countsObj) {
    const model = new HPosModel();
    if (!countsObj) return model;
    for (const [key, entry] of Object.entries(countsObj)) {
      model.pos.n.set(key, entry.n || 0);
      const ck = new Map();
      for (const [mv, cnt] of entry.m || []) ck.set(Number(mv), Number(cnt));
      model.pos.c.set(key, ck);
    }
    return model;
  }

  /** Fast exact-position lookup only (used when Track B twin is loaded from IndexedDB). */
  getPosCounts(key, cols) {
    return this.pos.get(key, cols);
  }
}
