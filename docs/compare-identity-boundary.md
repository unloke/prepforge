# Compare identity boundary

Automatic personal training evidence requires the authenticated owner's linked
Lichess identity. Fetching and comparing public external games remains allowed.

## Enforcement

- The browser reads the public game export from Lichess
  (`web-src/lichess-games.js`) and posts each identity's PGN to
  `POST /api/lichess/compare`. The server never requests Lichess for games or
  opening statistics. Its only Lichess calls complete the OAuth link.
- The watcher probes each linked identity's latest game. An incomplete
  export leaves the newest game unknown. For each changed identity it posts
  up to ten games with `purpose=catch_up`. Deduplication keeps the full union.
  Each local marker advances only when that source was fetched and the
  comparison includes its dated latest game. Acknowledging a notice leaves
  comparison independent. A failed source is retried on the next probe.
- Manual Check takes the newest N games across sources after deduplication.
  Reopening Games can reuse source PGNs for the same owner, selection and
  usernames. A `purpose=refresh` comparison reads current preparation and
  training status without writing progress, reviews or ledger entries.
- `api/routers/lichess.py::compare` resolves the verified usernames from
  server-side `LinkedAccount` rows scoped to `owner`. The posted sources say
  whose games these are, never who may write training. The PGN is the
  browser's word: a signed-in user can only affect their own training queue
  with it.
- `services/lichess_games.py::_summarize_fetched` retains `source_account` on
  each summary. The source must actually be a player; comparison uses that
  player's color.
- `compare_games` resolves each duplicate game before truncation:
  verified self perspective wins; canonical username breaks equal-status ties.
  Source collection order cannot substitute an external opponent's perspective.
- `record_game_training_evidence` checks each summary's source against the verified
  identities and its player/color attribution before opening a transaction.
  Missing provenance defaults to ineligible. External-only batches never lock
  the ledger (its lock helper can insert a row), nor write progress.
- Eligible summaries retain the existing ledger-row lock, progress-row lock,
  atomic progress + ledger transaction, and bounded 300-game dedupe history.
  No schema changes or historical data cleanup are included.

## Game evidence

The browser requests NDJSON with PGN and carries Lichess `lastMoveAt` into
the PGN as `LastMoveAt`. Missing, invalid or future finish times exclude
both credits and misses from automatic grading. Only actual matches of the player's own moves
earn Good. Moves skipped before a transposition and opponent moves do not.
The server processes games oldest first and checks the last review for the
same trainer, position and move across all repertoires. A repeated card earns
at most one rating per game. A departure takes precedence over a match.
A game may credit several moves and still have one departure. The Games
miss count and `training_recorded` refer to new departures in this request.
`training_queued` reports an outstanding priority flag. A repeated comparison
checks the current card even if the game ID is already in the ledger.

## Preparation scope

The mixed queue, Games and Analyze include active owned trees and direct or
team grants at view level or higher. A public link grants no account access.
Scout compares routes against owned write targets. Hotspots group by normalized
source account after Games deduplicates perspectives.

Games and Analyze match enabled nodes by position, including turn, castling and
legal en passant. Move clocks do not matter. Retry accepts the union of replies
for that colour. The demonstration move prioritizes mainlines, then repertoire
ID and node ID in ascending order. The credited moves retain their own source
trees regardless of which book supplied the example.

Scout passes the preparing player's colour to Analyze in the PGN header
`PrepForgeSide`. Flipping the board leaves that colour unchanged. A repertoire
departure needs a known side to become a Retry question. The header grants no
linked-account credit.

## What counts as a miss

- Matching follows the game by position (`services/repertoire_matching.py`): a
  move order the tree does not hold is not a departure when it reaches a
  prepared position, and matching resumes there. The departure is the first
  move after which the game never returns to the tree; `reentry_ply` names the
  last transposition before it.
- The player's own first move (White's first, or Black's reply to it) chooses the
  opening. A book that holds another first move says nothing about that game:
  Games shows it as not covered, and nothing is recorded.
- Nothing teaches the move between two games, so a move takes at most one miss
  from a comparison, the newest, and none while an earlier miss still waits to
  be trained.
- If no enabled continuation exists at any matching node, Games reports
  `line_ended` for either side. Extend line opens the last matched position.
  This event adds no miss or hotspot. Earlier matched moves can still earn Good.
- A game that finished at or before the move's last review is skipped
  (`reviewed_since`): the player has answered that move since.
- A move never trained was not forgotten. It gets no review and no failed
  attempt, only a due time that makes it the next new move taught
  (`srs.is_flagged_miss`). `POST /api/train/record-miss` follows the same rule.

## Write behavior

| Input | Before | After |
| --- | --- | --- |
| Linked self departure | Progress miss + ledger entry | Same; retry counted once |
| External departure, no linked account | Progress miss + ledger entry | Neither write |
| External departure, unrelated linked account | Progress miss + ledger entry | Neither write |
| Mixed self/external departures | Both could write | Only self writes |
| Shared game from self/external | First collected perspective won | Self perspective wins in either order |
| External compare followed by account linking | External could consume dedupe ID | First linked compare ingests once |

## Explicit adoption contract

`web-src/analyze-book.js` calls `POST /api/train/record-miss` only from the Analyze
"Add to training" click handler. This is explicit adoption of a repertoire-node miss,
not automatic proof that the viewed game was played by the owner. It requires
a trainable repertoire and a valid node. A linked account is optional. Each call records
a new miss, due immediately; it does not touch the compare ledger or promise
game-id idempotency. This behavior is preserved and documented on the endpoint.

## Regression matrix

| Contract | Coverage |
| --- | --- |
| Linked self exactly once | POST; retries and case-normalized identities |
| External-only without/with other linked account | POST; zero progress and ledger calls |
| Mixed self + external | POST, both source orders; DB attempts and ledger IDs |
| Shared game, opposite player perspectives | POST, both source orders and reverse-order retries |
| External preserves existing mastery | Actual progress equality, health equality, nonempty session queue equality |
| Missing source / verification / wrong player color | Persistence boundary returns before any repository call |
| Failed transaction then retry | Existing rollback and interleaving tests plus mixed-evidence rollback |
| Explicit adoption | Unlinked owner allowed; repeated calls count; invalid node / other owner rejected |
| PostgreSQL races | Existing eight-racer exactly-once test retained; added to PostgreSQL CI job |

## Validation

Run the [validation checks](development.md#validation) from the current checkout.
The [CI workflow](../.github/workflows/ci.yml) exercises PostgreSQL concurrency.
