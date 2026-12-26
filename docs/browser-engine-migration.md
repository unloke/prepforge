# Browser engine implementation

[Documentation](README.md) · [Model setup](DEPLOYMENT.md#hugging-face-asset-pin-required-in-production)

Stockfish evaluates positions. Maia3 predicts human choices. Scout uses a separate
opponent policy. All three run in browser workers.

- Stockfish: `web-src/engine/stockfish-provider.js`; assets and manifest are synced
  by `scripts/sync-stockfish.mjs` from the installed Stockfish package.
- Maia3: `maia3-provider.js` owns the worker; `maia3-worker.js` and
  `maia3-inference.js` run ONNX inference; the tokenizer prepares chess inputs.
- Model fetch, verification and cache: `maia3-weights-loader.js` and
  `maia3-weight-cache.js`, using the current model manifest and IndexedDB.
- Whole-game analysis: `game-analyzer.js` computes evaluations and `local-review.js` grades the moves.
  For guest and registered sessions the API validates the submitted move sequence and stores the browser's grades. Per-position depth and nodes reflect actual search.
- Repertoire generation: `build-generator.js` and `build-generate-runner.js`
  produce a browser plan which the API validates and applies.
- Export and parity tooling: `scripts/export_maia3_onnx.py`, the provider harness,
  and the existing engine tests/smokes.

Scout reads [opponent-model.manifest.json](../web-src/public/maia3/opponent-model.manifest.json)
through `opponent-model-worker.js`. Its pinned asset URL is independent of the
Maia3 ONNX base. Both manifests ship in the app. The browser downloads model
weights separately.

Engine glue/worker lifecycle and cross-origin asset behavior are covered by
provider and browser smoke checks. See `package.json`, CI, and
[deployment configuration](DEPLOYMENT.md) for commands and environment variables.
Large model/runtime assets are hosted separately from the server package.

Engine startup uses lite ×1 at the selected depth until the device's chosen net
is compiled and ready. `engine-assets.js` owns one compiled module per immutable
URL; `engine-profile.js` separates the saved recommendation from the usable
profile and publishes replayable setup progress for Settings. Analyze's job card
reports only the analysis work.

Opening the site does not run device detection. On first Stockfish use, a device
without a saved setup requests an idle window from `compute-budget.js` to
detect; Settings can also start it explicitly. Foreground work cancels the
probe; it retries after that work finishes. A whole-game session pins its net
through all Maia follow-ups and holds the batch budget through checkpointing,
cloud persistence and rendering. The Engine card reads the pass's saved results
throughout that session; live workers resume when it ends. This prevents a live
heap from reopening between passes beside Maia or during persistence.
Worker-count recovery stays on that net; a failure
requiring another net ends the session and records the next run's choice.
Remembered lite fallback skips automatic full preparation on later visits.
`navigator.connection.saveData` also skips automatic full preparation; Settings'
Full and Detect actions remain explicit ways to prepare it.

Analyze records checkpoint start/completion, archive request/response and
render start in its engine lifecycle phase marker. If a tab dies after compute,
the next load can distinguish those boundaries instead of attributing the kill
to the last Stockfish or Maia search. The marker identifies the last boundary;
it does not establish whether the OS killed the tab for memory pressure.

## Review and offline loading

The tab parses moves and grades each game. Single-game Review starts the
engine while the account archive imports the PGN through `/api/analyze/prepare`.
Saved evaluations can replace searches still in the queue. Batch imports
wait for the selected game and per-game status before parsing its PGN.
The browser applies the live grades and Maia upgrades, builds the
graph and report, and renders while `/api/analyze/save` stores the snapshot.
The archive validates move order and evaluations. Retry uses the checkpoint's
grades and original request ID. An unreachable import can be retried with the
selected game's PGN.

The production build emits `/sw.js` for the root scope. Its cache name hashes
the built HTML, asset list and worker source. Installation requires an isolated
shell and all listed JS, CSS and WOFF2 files. Navigation to `/` tries the
network first and uses the stored response on connection failure. Hash routes
share that shell. Query strings, authentication, APIs, ranges and engine/model
downloads bypass the worker. Offline loading therefore does not guarantee
that an engine or model is available.

An update waits for all tabs using the previous worker to close. Activation
removes only earlier PrepForge shell caches. No tab is forcibly refreshed.
Cached responses retain the original COOP, COEP, CORP and CSP headers.
