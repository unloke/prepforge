# Scout production ranking

Scoring version **13** (`SCOUT_SCORING_VERSION = 13`). Module B identity remains `scout-v2`.

The plan comes from the prep tree below. The opponent's observed opening lines are
ranked separately by the evidence that follows (`rankedOpeningBranches`,
`scout-preparation-value.js`).

## Personalized Prep Tree and Path Guard (v13)

Production personalizes opening recommendations with Scout-ML v4 (`web-src/scout-personalize.js`
and `web-src/scout-prep-tree.js`):

1. **HPOS_HYB opponent policy**: recency-weighted opening counts tilt the Maia3 base policy.
2. **Best-First B4 Discounted Expectimax prep tree**: expands up to `maxPly = 10` (`maxYouNodes = 18`)
   ordered by discounted reach priority (`reachEst * 0.75^floor(ply / 2)`), evaluating batches
   across a pooled browser Stockfish worker pool (`createPrepTreeSfClient`) that also reuses
   deeper depth-12 hits from `scoutState.scanEvalCache`. Phones keep that pool to one worker.
   At your turns it plays your repertoires' moves while they hold the row floor below, asked
   by position (`prep-answers.js`). Only where they have none does it take Stockfish's sound
   choices, and among equal ones (20 cp) those that lead to a position at least three of their games
   reached.
3. **Habits** (`scout-habits.js`): a move they have played in at least three games from one
   position, more often than the base policy gives their level, where the extra share is worth
   at least `HABIT_GAIN = 0.015` win probability to you. Only positions your repertoires allow.
4. **Row path guard (`verifyPlanRow`)**: every user move along a published plan row must hold
   at or above `PLAN_USER_FLOOR_CP = -90`, and opponent-ending rows receive an answer: your
   repertoire's when it is sound, else the engine's. Missing or nonfinite scores withhold the
   row. A different book reply cannot replace a checked move under its score.
5. **Order**: at most three habits, then the tree's lines by utility, then their most played
   lines. Rows your repertoires already answer only fill what is left.

The search normalizes its shortlist for expectimax. Reported reply probabilities use the full legal-move distribution. A displayed line multiplies those probabilities only on opponent turns, conditional on the specified player moves. If paths transpose, the report shows the most probable path with its own probability.

The former `web-src/scout-path-guard.js` and `?scoutV13=1` experimental runtime were retired
and moved to the `history` branch. Historical material on the `history` branch does not
constrain current production ranking.

## Reading the report

**Chance** is one thing on every row: how likely they are to play their moves of
the line when you play yours. A dash means the value is unavailable. **Add all lines** takes unprepared lines matching the active
opening prefix and colour. **Find mistakes** checks both colours for the
selected time control.

A missing GPU backend makes the plan unavailable. Model or engine failures
offer a retry. Either way the rows show the lines they have played most, without
an evaluation. **Find mistakes** puts each mistake they repeat (three games, one
in ten at that position) at the top of the plan (`scout-mistakes.js`).

## Anchors

A line's evidence is its **anchor**: the deepest prefix ending on an opponent
move with raw `n >= 3` and `n_eff >= 2`. The rest of the line is the observed
continuation and is not charged as depth. `routeSupportGames`, `routeWdl`,
`routeScorePct` and `selectionWdl` describe the anchor; `exactGames` counts games
that played the whole line, `pathGames` the games behind each move. A line with
no supported anchor has support 0 and ranks last.

## Evidence and utility

Historical results estimate one thing: **reach**, how likely the opponent is to
be on this line at all. How well they play from the end of the opening is
**Maia's** leaf score at that position. Stockfish stays the safety check on our
side. Whole-game results never enter the utility directly, so two lines with the
same reach and the same engine safety are ordered only by what Maia expects of
them there.

The colour/speed-filtered cohort holds every game. A quick resignation counts:
falling into the same trap again looks exactly like one. Each full prefix carries raw W/D/L, raw support `n`, and selection-weighted W/D/L.
Weights have a 90-day half-life anchored at the newest eligible game. Undated
games have weight one. Streaming display tries are rebuilt for selection when
their anchor or depth differs; a fixed-strength prior requires normalized counts.
The baseline uses exactly the same cohort and weights.

The baseline `b` is the recency-weighted cohort score (Dirichlet-smoothed, strength 8).
It is the reference Maia's score is measured against; it is not a weakness of its
own. Let `m` be Maia's leaf score for the opponent's play from the line's end,
and `E` the engine term:

```
weakness = max(0, b - m)          // zero when m is missing: no read, no claim
U = R * weakness * (1 + 0.2 E) / (1 + 0.03 max(0, ceil(anchorPlies / 2) - 4))
```

A weak spot requires anchor `n >= 3`, whole-route `R >= 0.10`, a Maia read, and
positive utility. Maia's probability is used as a probability: it is never added
to the W/D/L counts as a pseudo-game, and a candidate with no read is never
treated as 50% — it has value 0 and ranks by `softValue = R (1 + (b - m) / b) (1 + 0.2 E) / cost`
with `m = b`, i.e. pure reach and engine safety.

`R` multiplies weighted child/parent support only at opponent decisions;
our chosen moves multiply by one. Require whole-route `R >= 0.10` and the
existing weakest-choice Jeffreys estimate >= 0.10. Raw reach, Wilson frequency
and decision coverage remain diagnostics; coverage earns no selection reward.

## Backtest

`scripts/scout-backtest.mjs <games.pgn> <username>` is the chronological
held-out check: it fits the opponent-history model (HPOS) on a player's older
games and scores the newest 20% of their opening moves (log-loss and top-1),
once per recency half-life (30, 90, 180 days, none). Maia does not run in
Node, so the base policy is uniform there: it measures what history adds,
which is what the half-life tunes. Change the half-life only on what it shows
across several players.

With `--stockfish <binary>` (any UCI build) it also checks the plan: it builds
the page's plan from the older games and counts how many of the newest games
came to its first row, its first three and all of them, beside the lines the
player had repeated most. A row's percentage is held against the games in which
the other side did play your moves of it: how often the player then played
theirs. No repertoire is read, so your moves are the engine's, and the newest
games are against people who chose their own; few games testing a row says
little about it. With the uniform base policy the percentages past the player's
own games are far too flat. Compare two versions of the plan on the same files,
several players at once, not the numbers on their own.
