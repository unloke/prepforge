# Training flow and I/O

A default Due session takes 12 to 30 targets according to the number of
due and urgent weak moves. Explicit sizes and branch drills keep their own
limits. New moves are ranked by the product of recorded opponent Maia
probabilities along the path, then by depth. At each opponent turn, enabled replies
without a recorded probability split the remaining mass equally. A lone
unmeasured reply receives the full mass. This estimates relative reach
within the tree. Once Maia is on the device, opening or editing an owned
repertoire in Build, or signing in, reads the missing opponent probabilities of
every active repertoire in the background, the open one first
(`web-src/reply-measure.js`). It never downloads Maia, waits while a job runs,
and on a phone uses only a Maia that is already loaded. Each repertoire keeps the
rating it was read at (`repertoires.odds_rating`) and is read again once yours is
200 points or more away. The update changes neither revision nor undo history; it
raises `odds_rev`, so a browser's cached tree is replaced.

Each review schedules the next one for when recall odds fall to that move's
target, moved by up to a tenth of the wait (one day for a short one) so that an
evening's new moves do not all come back together. The target follows reach: `0.99 + 0.05 * log10(reach)`, kept between
0.75 and 0.97 (`srs.target_retention`). Common positions come back sooner and rare
ones later. A move behind an unmeasured reply keeps the plain 0.90 target, since
an even split is only a guess. In a simulation (random trees of 150 and 400 own
moves, FSRS default parameters as the true memory, 240 days) this took 3-7% fewer
reviews than a flat 0.90. The chance that a game reaches a prepared move after an
earlier one was forgotten fell from 15-17% to 8-9%. Real review logs have not
confirmed it yet.

A due queue left for more than eight hours is planned again on the next Start,
because other moves have come due since. Unanswered moves keep their due times.
A rehearsal has no due order, so it resumes whenever.

Each trainer has one FSRS state and review history per position and UCI move,
including across shared repertoires. The position uses the first four FEN
fields with legal en passant only. The planner prefers an explicitly selected
occurrence, then higher reach and shorter paths. The node still identifies
the line for playback, sync receipts and resuming. Mixed totals count each
reachable card once. Every individual repertoire shows its own reachable cards.

Deleting a line removes it from scheduling. Adding the same position and
move again restores the trainer's progress. Account exports identify progress
and reviews by `card_key`. Migration b3d5f7091a2c maps existing progress
and reviews to position cards. Duplicate cards keep the latest review's FSRS
state and sum the counters. Unmappable progress or review rows stop the
migration before any table changes. Inspect the reported records before retrying.

Scheduling uses the highest measured reach across active and shared trees
for each position and move. Changing the answering tree cannot change that
target. A late offline answer retains its original timestamp. The card's
reviews are applied in time order, preserving a later outstanding game miss.

Selected cards are presented in repertoire/tree order, so related lines stay
together. The browser keeps the common opening prefix between adjacent lines,
uses bundled FENs for run-in moves, and advances after local grading while its
existing outbox saves attempts in batches. Correct answers no longer incur the
extra one-second pause at the end of a line. The header and Rehearse resume count track individual moves
within each card. Skipping a line counts only its remaining moves.

Library recall estimates the share of prepared moves remembered now.
It weights FSRS retrievability by reach and counts each position and move
once at its highest reach within the repertoire. Unseen moves contribute
zero. Only practiced repertoires need a batched read of the node links and
memory fields. Train shows the target move count for Start or Resume.
Library and Train home say the same number: what the next round would hold, weak
moves that can be asked now and new moves up to the room left in Learning. With
nothing to ask both say "All caught up". The Result's last line reads the due
forecast, cut at the end of the player's day. Sync includes the target index
within the current card so a second device can continue a partially played
line. The server validates the target against the live, accessible nodes
before saving its ID.

## The player's day

Each answer carries its time and the UTC offset of the clock it was given under.
The day streak is worked out from those local days, inside the sync's transaction,
so an answer that syncs late counts for the day it was given and fills its own gap
(`services/streak.py`). Spacing is counted in the same days, which start at 04:00:
a review is due from the start of its day, not from the minute of the last answer,
and never within six hours of it. No review waits longer than 180 days.

## Preview and recall

Library previews use the upcoming card’s `repertoire_id` and `node_id` to open
the position before the requested move. Train lists the upcoming positions
without changing the queue scope. Mixed queues count a shared move once.
Blitz times only the first recall. Demonstrations and immediate retries are untimed.

Completed runs in History belong to the current browser and account. Signing
into an existing account merges server-side progress but leaves guest History
under the guest identity.

## Rehearse

Rehearse is a smart session with scope `rehearse`: every own move of one
repertoire, grouped into lines and served in tree order like the Due queue. It
shares the Due queue's card bundle, local grading, outbox and resume, so it
needs no request per answer and keeps answers played offline. New moves are
demonstrated and recalled a few cards later; Blitz does not apply. The session
is its own row beside the repertoire's Due session, and Start over rebuilds it.

## What a session holds

Due and urgent weak moves are one pool, ordered by reach multiplied by the FSRS
probability of forgetting. They come first. New moves take the room they leave,
up to twelve minus those still in Learning, so one miss holds back one new move and
the next session teaches the next batch instead of re-drilling the moves that were
just learned. Moves that are not
due join only when there is nothing else to train. A session of one new move also
gets one ungraded move that is not due, so its recall is not asked in the position
it was just shown in.

A session counts moves. A new move's demonstration and its recall, and a missed
move's retry, are cards that ask the same move again: Train home, the header and
the Result all count it once. The synced queue distinguishes a retry, first
recall after a reveal, confirmation and ungraded spacer. On resume, retry
targets rebuild the missed list. Spacers never enter it. Mixed drills use
`mixed_targets` and leave the regular `all` queue and cursor intact.

Across all repertoires, a card lists the moves other active repertoires of the
same colour keep at its position. Played, such a move is prep, not a miss: it
slides back and the card asks again, ungraded.

A new move is shown with its arrow and played along it. That demonstration is
not a recall, so it writes no spaced-repetition state. When the line's last new
move has been shown, the same line is queued a few cards later as an ordinary
review card (`train-retry.js::scheduleRecallCard`), and that answer is each
move's first FSRS review. A session left before the recall leaves the moves
untrained, and they are taught again.

An extra round holds learning or mastered moves that are not due. Train home never
offers it: the day is done, and Rehearse is there for more. It is served when a
session is asked for anyway with nothing weak, due or new. It leaves
out moves reviewed within the last day while any other is left: a second same-day
success leaves the FSRS stability and due date as they were.

## Product references

Reviewed on 2026-10-30:

- [Chessbook recommended moves](https://wiki.chessbook.com/recommended-moves)
  separates urgency-based selection from presentation in repertoire order.
  PrepForge follows that ordering principle while keeping its own scheduler.
- [ChessTempo opening training manual](https://chesstempo.com/manual/en/manual.html#openingtraining)
  documents automatic advancement, pause controls and candidate move arrows.
  PrepForge reduces pauses and makes candidate arrows solid with contrasting
  outlines; selected branches receive stronger emphasis.

Repertoire choices now overlay the tree with a border and dismiss button, without
resizing it. Local deletion rebuilds the tree immediately. The compact
Undo control restores the entire subtree immediately; hover or keyboard focus
pauses its countdown. The delete is sent when that window closes; see
[the edit queue](repertoire-collaboration.md).

## Measured database work

A local SQLite/SQLAlchemy probe used six small real repertoires, three mixed
starts, and batches of 4, 8 and 12 correct attempts. SQL event hooks counted every
statement sent through SQLAlchemy's cursor hooks. These measurements describe
the small local fixture, not production latency or a network speed guarantee.

| Operation | Before SQL statements | After SQL statements | Before local time | After local time |
| --- | ---: | ---: | ---: | ---: |
| Mixed start, first run | 62 | 10 | 14.3 ms | 8.2 ms |
| Mixed start, second run | 65 | 13 | 12.5 ms | 5.5 ms |
| Mixed start, third run | 63 | 13 | 11.3 ms | 5.6 ms |
| Sync 4 attempts | 56 | 29 | 13.8 ms | 7.0 ms |
| Sync 8 attempts | 92 | 49 | 21.4 ms | 10.0 ms |
| Sync 12 attempts | 128 | 69 | 26.9 ms | 14.3 ms |

Queue creation batches tree and progress reads. Sync fetches receipt IDs once and writes the session once per batch.
Each attempt retains its receipt, locked progress update and review record in
the same transaction. No schema changes or additional cache were needed.

## Regression checks

`tests/test_training_io.py` checks batched reads, read-only preview, one session
write per sync, preserved attempts and no tree hydration during saves.
`web-src/train-flow.test.js` checks shared-prefix and continuation playback.
`tests/e2e/train_repertoire_flow_smoke.mjs` uses the real API and built app to
check immediate deletion/Undo, overlay layout at 1440/768/390 pixels, and session
completion while sync responses are held. Run it against an isolated database:

```powershell
npm run build
$env:E2E_BASE_URL = 'http://127.0.0.1:9876'
node tests/e2e/train_repertoire_flow_smoke.mjs
```

Browser captures go to `out/train-repertoire-flow/`.

## Practice opponent and review handoff

Practice indexes the API’s `fen_after` for each node reachable through enabled
ancestors. A transposition can resume a prepared line even when the moves were
played in a different order.

A successful Explorer read with no usable book reply hands the rest of the game
to Maia. Later positions skip Explorer; taking back resets that out-of-book
state so an earlier position can use the database again. Sign-in/link failures
retain their distinct status. Repertoire replies still take precedence when a
local branch is available. This removes a serial network round-trip before each
Maia reply without adding another cache.

Selecting Maia starts its shared model initialization when Play opens the board,
without blocking the player's first turn. Other opponent types load Maia only
when it is actually needed. Localhost and production keep separate origin-scoped
weight caches even on the same computer.

Practice's Analyze game action loads the PGN at the start and calls the same
whole-game review entry point as Last game. Source epochs and account generation
fence delayed handoffs; PGN normalization by the move tree does not cancel the
review. A failed load reports an error instead of analyzing a previous game.

`train-play-async.test.js` covers ongoing book reads, the Maia takeover and
rechecking after takeback. `controllers/train-session-handoff.test.js` covers
automatic review, load failures, normalized PGN and ownership changes.
The [browser measurements](https://github.com/unloke/prepforge/tree/archive/pre-cleanup-pr-307/designs/atlas-analysis/real) include a
controlled 2-second Explorer response: only the initial miss queries Explorer;
three subsequent replies take 75–86 ms. The auto-review smoke imports the game
and saves the locally graded result without pressing Review a second time. These
are local measurements with a controlled Explorer feed, not a production SLA.

## Offline checks

Run `node scripts/measure-opening-analysis.mjs` to compare direct Stockfish
search with the shared position store in Chromium. Pass one PGN file per
game to use other lines. The measurement uses a warm worker at depth 14 and
counts the first 12 positions. It excludes startup and network time.

For an offline FSRS experiment, use one account's JSON export. In a separate
Python environment install the project's FSRS version with the optimizer
extra (`pip install "fsrs[optimizer]>=6.3,<7"`). From the repository root run
`PYTHONPATH=src python scripts/fit_fsrs.py prepforge-export.json`.
The script sorts reviews by timestamp, trains on the oldest 80% and compares
log loss on later recalls at least a day apart. A smaller loss is better.
The optimizer needs 512 delayed recalls in the training split. The script
never changes production settings or uploads account data.
