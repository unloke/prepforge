// Device-local engine choice. This localStorage record is the only place a
// hardware-sized value lives — net, workers, the probe's result and its
// measurements describe the device that produced them, so they are never posted
// to the settings API and never arrive from another device. Each device therefore
// keeps its own setup: the store here, and the ladder that measured it. Depth and
// Maia strength are user settings; those sync through /api/settings.
import { loadEngineNet, removeEngineAsset, EngineAssetError, engineAssetState, subscribeEngineAsset } from "./engine-assets.js";
import { stockfishBudget } from "./compute-budget.js";
import { maiaWorkload, holdHeadroom, FEN } from "./detect-peak.js";
import { createCrashMark } from "./crash-mark.js";
import { MAX_WORKERS, ENGINE_PHASE_KEY, stepDownProfile, ladderStep, heldBelow, maxWorkers } from "./engine-ladder.js";
export const PROFILE_KEY = "prepforge.engine-profile";
export const CRASH_KEY = "prepforge.engine-starting";
export const PROBE_NODES = 200000;
// The heap one engine on this net holds once its net is loaded. Detect reserves the full
// net's to learn whether the device could hold it, before a byte is downloaded.
export function reserveEngineMemory(net, Memory = WebAssembly.Memory) {
  return new Memory({ initial: globalThis.__STOCKFISH__[net].heapPages });
}
const FALLBACK = { net: "lite", workers: 1, source: "fallback" };
const valid = p => p && ["big", "lite"].includes(p.net) && Number.isInteger(p.workers) && p.workers >= 1 && p.workers <= MAX_WORKERS;
// What this device can hold, applied to any profile that is loaded or written.
const fitWorkers = (p, limit) => ({ ...p, workers: Math.min(p.workers, limit) });
// A failure that says the device ran out of room for its engines (or could not start them).
const OUT_OF_MEMORY = /\bRangeError\b|\bOOM\b|out of memory|abort|could not start|timed out starting|startup timed out|worker.*(?:failed|crash|load)/i;
// Workers this device completed on each net in its last Detect ({lite, big}).
const validProven = p => !!p && ["lite", "big"].every(net => Number.isInteger(p[net]) && p[net] >= 0 && p[net] <= MAX_WORKERS);

// An extra worker is kept when it adds at least half of one worker's speed. Below that it
// mostly costs memory and heat (shared or efficiency cores, throttling).
export const MIN_GAIN = 0.5;
// A detected profile is measured on one build; a new engine build or probe is measured again.
const PROBE_ID = `6:${globalThis.__STOCKFISH__?.big?.id}`;

// The unmanaged Stockfish that Detect measures. stockfish-provider.js depends on the
// profile, so it hands this factory in when it loads (it is in the boot bundle)
// rather than this module importing it back.
let probeEngine = () => { throw new Error("Browser engine not loaded"); };
export function setProbeEngine(create) { probeEngine = create; }

// Inject only browser boundaries for deterministic tests; production owns one manager.
export function createEngineProfileManager({
  storage = () => globalThis.localStorage,
  device = () => globalThis.navigator || {},
  now = () => performance.now(),
  probeId = PROBE_ID,
  probeBudget = opts => stockfishBudget.acquireProbe(opts),
  beginSession = () => stockfishBudget.beginSession(),
  reserveMemory = reserveEngineMemory,
  loadNet = loadEngineNet,
  removeAsset = removeEngineAsset,
  assetState = engineAssetState,
  subscribeAsset = subscribeEngineAsset,
  page = globalThis.document,
  lifecycle = globalThis.window,
  createEngine = opts => probeEngine(opts),
  maiaLoad = maiaWorkload,
  headroom = holdHeadroom,
} = {}) {
  let loaded = false, broken = false, profile = FALLBACK, detected = null, measurements = null, proven = null;
  let ceiling = null; // lowest ladder step that killed this tab; Detect stays below it
  let lastCrash = null; // the run that killed this tab, and the phase it was in, until a run completes
  // This device's answer on the 94 MB full net: null until it answers, "yes"
  // after a download, "no" after "keep lite" or a step down. It is a decision,
  // not a measurement, so it outlives a new engine build.
  let consent = null;
  // Whether this device reserved the full net's heap (a probe step that ran
  // without loading a byte): the device that is offered the choice at all.
  // fitKnown: whether bigFits was measured on this build (before Detect it is unknown, not false).
  let bigFits = false, fitKnown = false;
  let probing = null, cancelProbe = null, revision = 0;
  const listeners = new Set();
  const usableListeners = new Set(), setupListeners = new Set();
  let activeRuns = 0, heldUsable = null, publishPending = null, started = false, watching = false;
  let lastUsable = null;
  let setup = { phase: "idle", fraction: 0, loaded: 0, total: 0, stage: null, done: 0, probeTotal: 0, label: "" };
  function setupState(changes) {
    setup = { ...setup, ...changes };
    for (const fn of [...setupListeners]) { try { fn({ ...setup }); } catch { /* consumer error */ } }
  }
  function usable() {
    if (heldUsable) return { ...heldUsable };
    const p = current();
    return (p.source === "user" || detected) && assetState(p.net).phase === "ready" ? p : { ...FALLBACK };
  }
  function emitUsable() {
    if (activeRuns) return;
    const p = usable();
    const key = `${p.net}:${p.workers}`;
    if (key === lastUsable) return;
    lastUsable = key;
    for (const fn of [...usableListeners]) { try { fn(p); } catch { /* consumer error */ } }
  }
  function watchAssets() {
    if (watching) return;
    watching = true;
    for (const net of ["lite", "big"]) subscribeAsset(net, a => {
      if (["download", "error"].includes(a.phase)) {
        setupState({ phase: a.phase, loaded: a.loaded, total: a.total,
          fraction: a.total ? Math.min(1, a.loaded / a.total) : 0,
          label: a.phase === "download" ? `Downloading ${net === "big" ? "full" : "lite"} engine…`
            : a.error.message });
      } else if (a.phase === "ready" && !probing) {
        setupState({ phase: "ready", fraction: 1, loaded: a.loaded, total: a.total, label: "Engine ready" });
      }
      emitUsable();
    });
  }
  function publishDetection(candidate, epoch) {
    const publish = () => {
      detected = candidate;
      if (epoch === revision) change(detected);
      else persist();
    };
    if (activeRuns) publishPending = publish;
    else publish();
  }
  const armCrashMark = createCrashMark({ page, lifecycle, write: entry => access(s => entry
    ? s.setItem(CRASH_KEY, JSON.stringify({ ...entry.attempt, probe: entry.sticky })) : s.removeItem(CRASH_KEY)) });
  function access(fn) {
    try { return fn(storage()); } catch {
      const changed = profile.net !== FALLBACK.net || profile.workers !== FALLBACK.workers;
      broken = true;
      profile = { ...FALLBACK };
      consent = null;
      bigFits = fitKnown = false;
      if (changed) emit();
      return null;
    }
  }
  const record = () => JSON.stringify({ profile, detected, measurements, proven, ceiling, lastCrash, consent, bigFits: fitKnown ? bigFits : null, probe: probeId });
  function persist() {
    access(s => s.setItem(PROFILE_KEY, record()));
  }
  function emit() {
    for (const fn of [...listeners]) { try { fn({ ...profile }); } catch { /* consumer error */ } }
    emitUsable();
  }
  function load() {
    if (loaded) return;
    loaded = true;
    access(s => {
      const saved = JSON.parse(s.getItem(PROFILE_KEY) || "null");
      const fresh = saved?.probe === probeId;
      if (valid(saved?.profile) && (saved.profile.source === "user" || fresh)) profile = saved.profile;
      if (fresh && valid(saved.detected)) detected = saved.detected;
      if (fresh) measurements = saved.measurements || null;
      if (fresh && validProven(saved.proven)) proven = saved.proven;
      if (fresh && Number.isInteger(saved.ceiling)) ceiling = saved.ceiling;
      if (fresh && saved.lastCrash) lastCrash = saved.lastCrash;
      // The answer is this device's own decision and outlives a new engine
      // build; whether the net fits was measured, so a new build measures again.
      if (saved?.consent === "yes" || saved?.consent === "no") consent = saved.consent;
      if (fresh && typeof saved.bigFits === "boolean") [bigFits, fitKnown] = [saved.bigFits, true];
      const crash = JSON.parse(s.getItem(CRASH_KEY) || "null");
      let dropBig = saved?.profile?.net === "big";
      if (valid(crash)) {
        profile = stepDownProfile(crash);
        detected = profile;
        if (crash.probe) {
          // Only a probe step measures the engines alone. A run that died also held
          // Maia and the page, so it steps down without ruling a step out: Settings
          // still offers what Detect measured.
          // The steps below the one that died completed; the one that died and
          // everything above it did not. Settings offers only the completed ones.
          proven = heldBelow(crash);
          const died = ladderStep(crash.net, crash.workers);
          if (died >= 0) ceiling = Math.min(ceiling ?? died, died);
          if (crash.net === "big") {
            // A crash inside the full net's heap: the first step still held big,
            // so the net fits; from lite it does not.
            [bigFits, fitKnown] = [crash.workers > 1, true];
            if (profile.net !== "big") consent = "no";
            dropBig = true;
          }
        } else [dropBig, lastCrash] = [false, { net: crash.net, workers: crash.workers, phase: s.getItem(ENGINE_PHASE_KEY) || null }];
        s.setItem(PROFILE_KEY, record());
        s.removeItem(CRASH_KEY);
      }
      // A device that the probe stepped down to lite does not keep the full net's 94 MB.
      if (dropBig && profile.net !== "big") void removeAsset("big");
    });
  }
  // The most engines this device has shown it can hold on each net; 0 means the
  // ladder never got as far as that net's first step. Before the first Detect only
  // a real signal bounds it. Lite x1 is the floor every device starts from.
  function choices() {
    load();
    const core = maxWorkers(device());
    if (!proven) return { lite: core, big: core };
    // A device that held n big heaps holds n lite heaps: the lite heap is smaller.
    // A full heap this device reserved but never measured counts once it is the
    // user's answer: the first full worker is what the yes starts.
    const reserved = bigFits && consent === "yes" ? 1 : 0;
    return { lite: Math.min(core, Math.max(proven.lite, proven.big, 1)), big: Math.min(core, Math.max(proven.big, reserved)) };
  }
  // What this device can actually run: the measured net, or the signal bound before
  // its first Detect. A net the ladder never held is the one that failed.
  function current() {
    load();
    const limit = choices()[profile.net];
    return limit > 0 ? fitWorkers({ ...profile }, limit) : { ...FALLBACK };
  }
  // The full net's 94 MB are this user's to accept, once per device: "ask" while
  // the device has not answered, "download" once it has said no (Settings keeps
  // one action for it), null while the net is here or the device cannot hold it.
  function fullNetChoice() {
    load();
    const phase = assetState("big").phase;
    if (!bigFits || ["ready", "download"].includes(phase)) return null;
    return consent === null ? "ask" : "download";
  }
  // The selection itself. Choosing the full net is this device's yes: it is the
  // one thing that fetches the 94 MB. Leaving it deletes them.
  function change(next) {
    if (next.net === "big") consent = "yes";
    const limit = choices()[next.net];
    // A net the ladder never held is not a choice: the device stays on the floor.
    next = limit > 0 ? fitWorkers(next, limit) : { ...FALLBACK };
    const left = profile.net === "big" && next.net !== "big";
    revision++;
    profile = next;
    // Only the user picking the full net fetches it: Detect's own choice is a
    // measured step whose bytes the probe already loaded.
    if (next.net === "big" && next.source === "user") void prepareFull().catch(() => {});
    else if (left) {
      // Off the full net: its 94 MB leave the disk, and coming back is the
      // download, which asks the same question again.
      consent = "no";
      void removeAsset("big");
    }
    persist();
    emit();
    return current();
  }
  // The ladder's own record: the workers each net held, so Settings can offer
  // exactly those.
  const recordProven = (run, net, workers) => { run[net] = Math.max(run[net] || 0, workers); };
  function failure(attempt) {
    load();
    if (profile.net !== attempt.net || profile.workers !== attempt.workers) return current();
    const next = stepDownProfile(attempt);
    if (next.net === profile.net && next.workers === profile.workers) return current();
    if (proven) {
      proven = { lite: 0, big: 0, ...proven };
      proven[next.net] = Math.min(proven[next.net] || 0, next.workers);
    }
    detected = next;
    return change(detected);
  }
  // Arms the crash mark for `attempt` (see crash-mark.js); `sticky` for a probe step.
  function guard(attempt = current(), { sticky = false } = {}) {
    const done = armCrashMark(attempt, sticky);
    return { done, fail() { done(); return failure(attempt); } };
  }
  function createAnalysisRun() {
    // The session owns this choice through the main pass and every Maia follow-up.
    let mark, attempt = usable(), retried = false, error = null, ended = false;
    const pool = [];
    const closePool = () => { while (pool.length) Promise.resolve(pool.pop().close?.()).catch(() => {}); };
    heldUsable ||= attempt;
    activeRuns++;
    const endSession = beginSession();
    return {
      start() {
        if (error) throw error;
        if (!mark) mark = guard(attempt);
        return { ...attempt };
      },
      // One fresh start per run, whatever lost the engine. A run out of memory starts
      // with one worker fewer when it can; anything else, and a device already on its
      // smallest step, starts again as it was: finished positions are kept either way.
      retry(failed) {
        closePool();
        if (error) return false;
        const outOfMemory = OUT_OF_MEMORY.test(`${failed.name}: ${failed.message}`);
        const next = outOfMemory && mark ? mark.fail() : attempt;
        mark?.done();
        mark = null;
        if (retried) {
          error = Object.assign(new Error("The engine stopped twice", { cause: failed }), { engineStopped: true });
          return false;
        }
        retried = true;
        if (next.net === attempt.net && next.workers < attempt.workers) attempt = next;
        return true;
      },
      takeWorker: () => pool.pop() || null,
      parkWorker(provider) {
        if (!provider) return;
        if (ended) Promise.resolve(provider.close?.()).catch(() => {});
        else pool.push(provider);
      },
      closePool,
      profile: () => ({ ...attempt }),
      get error() { return error; },
      done() {
        closePool();
        mark?.done(); mark = null;
        if (ended) return;
        ended = true;
        activeRuns--;
        if (lastCrash && !error) { lastCrash = null; persist(); }
        // The phase belongs to this run: a later kill outside a run must not name it.
        access(s => s.removeItem(ENGINE_PHASE_KEY));
        if (!activeRuns) { heldUsable = null; const publish = publishPending; publishPending = null; publish?.(); emitUsable(); }
        endSession();
      },
    };
  }
  async function detect({ signal } = {}) {
    load();
    watchAssets();
    if (probing) return probing;
    if (broken) return { ...current(), measurements };
    const epoch = revision;
    // One stop for the probe, whoever started it: the caller's signal or Settings' Cancel.
    const stop = new AbortController();
    const forward = () => stop.abort();
    signal?.addEventListener("abort", forward, { once: true });
    if (signal?.aborted) stop.abort();
    cancelProbe = forward;
    const stopped = stop.signal;
    probing = Promise.resolve().then(async () => {
      try {
        if (stopped.aborted) throw new DOMException("Detection stopped", "AbortError");
        for (;;) {
          const controller = new AbortController();
          const abort = () => controller.abort();
          stopped.addEventListener("abort", abort, { once: true });
          if (stopped.aborted) controller.abort();
          let yielded = false;
          try {
            return await probeOnce(controller.signal, () => { yielded = true; controller.abort(); },
              loadNet, epoch);
          } catch (error) {
            if (!yielded || stopped.aborted) throw error;
            setupState({ phase: "waiting", label: "Waiting for engine…" });
          } finally { stopped.removeEventListener("abort", abort); }
        }
      } catch (error) {
        setupState({ phase: error.name === "AbortError" ? "idle" : "error", label: error.name === "AbortError" ? "" : error.message });
        throw error;
      } finally {
        probing = null; cancelProbe = null;
        signal?.removeEventListener("abort", forward);
        setupState({}); // listeners see that no Detect is running any more
      }
    });
    return probing;
  }
  async function probeOnce(signal, onDemand, loadNet, epoch) {
    const abort = () => { if (signal?.aborted) throw new DOMException("Detection stopped", "AbortError"); };
    abort();
    // Steps in ladder order: each one learns the net's module plus two timed rounds.
    // The full net's steps run only on this device's yes: its 94 MB are never
    // fetched to find out what the ladder would have said without them.
    const measured = consent === "yes";
    const steps = [["lite", 1]];
    if (measured) for (let n = 1; n <= maxWorkers(device()); n++) steps.push(["big", n]);
    while (ceiling !== null && steps.length > 1 && ladderStep(...steps.at(-1)) >= ceiling) steps.pop();
    const units = steps.length * 3 + (measured ? 0 : 1);
    let done = 0;
    // The label names the step being measured: the net and how many workers.
    const progress = (stage, step = 0, workers = null, net = null) => {
      done = stage === "complete" || stage === "fallback" ? units : Math.max(done, step);
      const name = net === "big" ? "Full" : "Lite";
      setupState({ phase: stage === "complete" || stage === "fallback" ? "ready" : "probe",
        stage, done, probeTotal: units, fraction: done / units,
        label: stage === "memory" ? "Checking memory for Full…" : stage === "loading" ? `Loading ${name}…`
          : stage === "workers" ? `Measuring ${name} ×${workers}…` : stage === "speed" ? `Measuring ${name}…` : "Engine ready" });
    };
    const engines = [];
    let resume;
    let mark;
    let candidate = { ...FALLBACK };
    // Each net's bytes are loaded once per Detect, when a step first reaches it.
    const nets = new Map();
    const netFor = net => {
      if (!nets.has(net)) nets.set(net, loadNet(net));
      return nets.get(net);
    };
    const hardware = device();
    const previous = measurements; // what a cancelled run leaves in place
    measurements = { scaling: { lite: [], big: [] }, hardwareConcurrency: hardware.hardwareConcurrency ?? null,
      deviceMemory: hardware.deviceMemory ?? null };
    const held = { lite: 0, big: 0 };
    // Every engine searches the same node budget at once; throughput = total nodes / wall time.
    async function round() {
      const start = now();
      const done = await Promise.all(engines.map(async engine => {
        // A fresh hash for every engine, every round: a warm table would favour the old workers.
        await engine.open({ fen: FEN, depth: 60, multipv: 1, newGame: true });
        return engine.waitForSearchComplete({ targetDepth: 60, timeoutMs: 15000, cancelled: () => signal?.aborted, acceptShallowOnTimeout: false });
      }));
      const nodes = done.reduce((sum, s) => sum + (s.nodes || 0), 0);
      if (!(nodes > 0)) throw new Error("Device probe returned no nodes");
      return { nodes, ms: Math.max(1, now() - start) };
    }
    const close = () => Promise.all(engines.splice(0).map(e => e.close()));
    signal?.addEventListener("abort", close, { once: true });
    try {
      abort();
      setupState({ phase: "waiting", fraction: 0, label: "Waiting for the engine…" });
      resume = await probeBudget({ signal, onDemand });
      abort();
      const maiaRound = await maiaLoad().catch(() => null);
      measurements.maia = !!maiaRound;
      let step = 0;
      let net = null;
      if (!measured) {
        // Without a yes the full net is only ever reserved, never fetched: the
        // device learns whether it could hold the net, and the answer waits for
        // the user. A held reservation is address space, not resident memory.
        // The mark makes a tab killed by the reservation step down next load.
        progress("memory", 0);
        mark = guard({ net: "big", workers: 1 }, { sticky: true });
        try { reserveMemory("big"); bigFits = true; } catch { bigFits = false; }
        fitKnown = true;
        mark.done();
        mark = null;
        step = 1;
      }
      for (const [nextNet, n] of steps) {
        if (nextNet !== net) {
          await close(); // Never hold both nets, even during big's reservation.
          net = nextNet;
          abort();
          // A device that cannot hold this net must not download and cache it — 94 MB
          // for the full net — on the way to finding that out: one engine's heap is
          // reserved first, and that is what fails. The mark below is not armed yet,
          // so a refusal ends the ladder at the step before.
          reserveMemory(net);
        }
        const scaling = measurements.scaling[net];
        abort();
        const attempt = { net, workers: n, source: "detected" };
        // Armed before the engines start: if this step kills the tab, the next
        // load starts below it instead of retrying what died.
        mark = guard(attempt, { sticky: true });
        const stage = n === 1 ? "speed" : "workers";
        const loadingAt = now();
        progress("loading", step, n, net);
        const nnue = await netFor(net);
        abort();
        progress(stage, step, n, net);
        const engine = await createEngine({ net, nnue, maxDepth: 60, maxNodes: PROBE_NODES });
        engines.push(engine);
        abort();
        await engine.prepare();
        const loadMs = now() - loadingAt;
        abort();
        // Faster of two rounds: a fresh module's first search runs on baseline code while
        // the optimizing tier compiles (big 1 read 289k nodes/s, then 370-418k), and one
        // round alone swung big 3 between 817k and 1103k.
        progress(stage, step + 1, n, net);
        const first = await round();
        abort();
        progress(stage, step + 2, n, net);
        const second = await round();
        // The page's normal peak while this step's engines still hold their heaps: a Maia
        // batch, then a margin for the page itself. A tab that cannot hold it all dies here,
        // under this step's mark, and the next load starts below it; a refused block ends
        // the ladder at the step before.
        if (maiaRound) await maiaRound().catch(() => {});
        headroom();
        step += 3;
        const r = first.nodes / first.ms > second.nodes / second.ms ? first : second;
        abort();
        mark.done();
        mark = null;
        scaling.push(r.nodes * 1000 / r.ms);
        // Every completed step was held by this device, whether or not it wins:
        // Settings may offer it, and the faster one stays the chosen profile.
        recordProven(held, net, n);
        if (net === "big") { bigFits = true; fitKnown = true; }
        if (n > 1 && scaling[n - 1] - scaling[n - 2] < MIN_GAIN * scaling[0]) break;
        candidate = attempt;
        Object.assign(measurements, { nodes: r.nodes, searchMs: r.ms, loadMs, nodesPerSecond: scaling[n - 1] });
      }
      proven = held;
      abort();
      await close();
      abort();
      publishDetection(candidate, epoch);
      progress("complete");
      return { ...current(), measurements: { ...measurements } };
    } catch (error) {
      mark?.done();
      if (signal?.aborted || error.name === "AbortError") {
        measurements = previous;
        throw new DOMException("Detection stopped", "AbortError");
      }
      if (error instanceof EngineAssetError) throw error;
      measurements = { ...measurements, error: error.message };
      // The steps that completed before this failure are what this device holds.
      proven = held;
      await close();
      abort();
      publishDetection(candidate, epoch);
      progress("fallback");
      return { ...current(), measurements: { ...measurements } };
    } finally {
      await close();
      resume?.();
      signal?.removeEventListener("abort", close);
    }
  }
  // The full net's bytes, fetched only after this device said yes (see
  // allowFullEngine; the probe and Detect call this too).
  function prepareFull() {
    watchAssets();
    return loadNet("big");
  }
  // The device's answer on the 94 MB net, from Settings or the engine card. A
  // yes turns the full net on for this device and fetches it; a no keeps lite
  // and remembers the answer, so the question is asked once per device.
  async function decide(full) {
    load();
    const was = consent;
    consent = full ? "yes" : "no";
    if (full) return change({ net: "big", workers: Math.max(1, proven?.big || 0), source: "user" });
    if (profile.net === "big") return change({ net: "lite", workers: profile.workers, source: "user" });
    persist();
    if (was !== consent) emit();
    return current();
  }
  // A run fixes its net and workers when it starts, and only a net whose bytes are here
  // counts, so the chosen one is loaded first. The full net is waited for when this device
  // has it in Cache Storage (a quick read), never as a download: that run starts on lite.
  async function readyForRun() {
    load();
    const p = current();
    if (p.net !== "big") { await loadNet("lite").catch(() => {}); return; }
    if (!(p.source === "user" || detected) || device().connection?.saveData) return;
    const ready = prepareFull();
    let off = null;
    const phase = await Promise.race([
      new Promise(resolve => { off = subscribeAsset("big", a => { if (a.phase !== "idle") resolve(a.phase); }); }),
      ready.then(() => "ready", () => "error"),
    ]);
    off?.();
    if (phase === "ready") await ready.catch(() => {});
    else ready.catch(() => {});
  }
  return {
    engineProfile: current,
    usableEngineProfile: usable,
    engineSetupState: () => ({ ...setup }),
    subscribeEngineSetup(fn) { watchAssets(); setupListeners.add(fn); fn({ ...setup }); return () => setupListeners.delete(fn); },
    subscribeUsableEngineProfile(fn) { watchAssets(); lastUsable ??= `${usable().net}:${usable().workers}`; usableListeners.add(fn); return () => usableListeners.delete(fn); },
    prepareFullEngine: prepareFull,
    readyForRun,
    engineStarted() {
      if (started) return;
      started = true;
      load();
      if (device().connection?.saveData || broken) return;
      // Only a net this device is known to hold is fetched ahead of a run, and
      // the full net only after its yes. Detect reserves the full heap first and
      // learns whether the device could hold it, which is what the choice reads.
      const known = detected || (profile.source === "user" ? profile : null);
      if (!known) { void detect().catch(() => {}); return; }
      if (known.net !== "big" || consent !== "yes") return;
      void prepareFull().then(() => {
        if (!detected && profile.source !== "user") return detect();
      }).catch(() => {});
    },
    engineMeasurements() { load(); return measurements ? { ...measurements } : null; },
    lastEngineCrash() { load(); return lastCrash ? { ...lastCrash } : null; },
    // What Settings needs to say why Detect chose this: the measured pick, the
    // step that killed this tab (a ladder index), this device's worker cap, and
    // whether a Detect is running now.
    engineDetection() { load(); return { detected: detected ? { ...detected } : null, ceiling, cap: maxWorkers(device()), consent, running: !!probing }; },
    // Stops a running Detect, whoever started it; the last result stays.
    cancelEngineDetect() { cancelProbe?.(); },
    // The workers each net can use on this device; Settings disables the rest.
    engineWorkerChoices: choices,
    // "ask" | "download" | null: whether this device still has to answer for the
    // full net's 94 MB, and how Settings offers it (see fullNetChoice).
    fullEngineChoice: fullNetChoice,
    fullEngineFits() { load(); return fitKnown ? bigFits : null; },
    chooseFullEngine: decide,
    setEngineProfile(p) { load(); if (!valid(p)) throw new RangeError("Choose big/lite and 1–3 workers"); return change({ net: p.net, workers: p.workers, source: "user" }); },
    resetEngineProfile() { load(); return change(detected || { ...FALLBACK }); },
    detectEngineProfile: detect,
    subscribeEngineProfile(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    guardEngineStartup: guard,
    reportEngineFailure: failure,
    createEngineAnalysisRun: createAnalysisRun,
  };
}

const manager = createEngineProfileManager();
export const { engineProfile, engineMeasurements, lastEngineCrash, engineDetection, cancelEngineDetect, engineWorkerChoices, setEngineProfile, resetEngineProfile, detectEngineProfile,
  usableEngineProfile, subscribeUsableEngineProfile, engineSetupState, subscribeEngineSetup, prepareFullEngine, engineStarted,
  readyForRun, fullEngineChoice, fullEngineFits, chooseFullEngine,
  subscribeEngineProfile, guardEngineStartup, reportEngineFailure, createEngineAnalysisRun } = manager;
stockfishBudget.configure(usableEngineProfile().workers);
subscribeUsableEngineProfile(p => stockfishBudget.configure(p.workers));
