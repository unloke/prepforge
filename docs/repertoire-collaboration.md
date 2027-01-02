# Repertoire activity and position discussions

The repertoire’s More menu is one list: move options, generation and added lines,
then discussions, Activity and owner sharing, then naming, export, activation and
deletion. The Atlas opens from the small tree beside the repertoire’s name.
Export PGN and Export backup require an owner, copy or edit grant on the
signed-in account. Public links expose Atlas. A copy link lets the recipient
sign in and use Copy to my account, then export the resulting repertoire. The same menu supports keyboard navigation and phone action sheets.

Build uses the existing revision log for synchronization and its recent activity
list. It retains the last 100 edits and, apart from them, the last 100 discussion
events, trimmed every 20 revisions; Activity is recent history, not a permanent
audit archive. A per-user repertoire cursor records the
last explicitly acknowledged revision. Only another user's operations mark moves
as unread. Mark read advances monotonically and never acknowledges future writes.

Mutations capture the touched node rows before and after their write in the same
transaction. Updates retain only changed fields; additions and deletions retain
complete rows. This costs two batched point reads, independent of tree size.
SQL regression tests hold each route to a small number of point reads and tell
them apart from a complete tree hydration.

Every change made in Build is one edit in one queue, in the order the player made
them: add, delete, note, draw, enable, mainline (`web-src/build-ops.js`). It shows at
once, is kept on the device, and `POST /api/build/edits` applies the queue in that
order under the repertoire's write lock (`services/build_edits.py`), reading only the
lines the edits touch. Each edit is answered by its own id: a refused one is told once
and holds nothing else back, one on a move deleted elsewhere is dropped, and a repeated
request finds its receipts and changes nothing. Consecutive edits of one kind are one
entry in Activity; every delete is its own, so each can be restored by itself.

- A note carries the text the player started from. When somebody else changed it
  meanwhile both texts stand.
- Switching a line off marks the move itself; Train, Analyze, Scout, export and Atlas
  leave out everything under a move that is off. Switching it on brings back what is
  under it, except lines that were switched off by themselves.
- A delete waits while its Undo card is open, also across a reload or another
  repertoire. Ctrl/Cmd+Z takes back the last edit, whatever it was; a delete that is
  already saved is restored the way Activity does it.

Owners can invert an operation with a recorded difference. Restoration checks
that the affected fields still equal the operation's result; unrelated later
fields survive. Removing an added node is refused if a later continuation would
be cascaded away. Deleted parents are restored before children, and a missing
parent blocks restoration. A deleted move that was played again since joins the
one that is there now: the two notes stand together and the restored line goes on
from it. The inverse is itself logged. Training history is
not reconstructed. Events without a stored inverse have no Restore action.

The moves of one position keep the order they were added in: `sibling_order` counts
from the second move on, and empty means first. One of them at most is the main
move; when it is deleted the next enabled one takes over in the same edit.

`position_threads` is scoped by repertoire and canonical position, and has no
node foreign key. The key uses piece placement, side to move, castling rights
and legal en-passant; move counters are excluded. The original full FEN renders
the board even when its path is deleted. This identifies a board position for
conversation, not a game's repetition or fifty-move adjudication state.

An author can delete their own message and the repertoire's owner any; a discussion
ends with its last message. Authenticated readers can participate, including members who have access through
a team. Thread authors and repertoire owners can resolve/reopen. Editors and
owners can reattach to a position in the current tree. A conflicting existing
discussion is reported rather than silently merged. Public-token views expose
neither discussion data nor activity. Message bodies are rendered as escaped text.

The message thread index was measured with 20,000 messages across 500 threads:
the repertoire query dropped from 3.09 ms with a message scan to 0.15 ms with
`ix_position_messages_thread_id` in an in-memory SQLite run. No cache or data cap
was added.

## Atlas

Open [Atlas](assets/repertoire-atlas.png) from the tree beside the repertoire name
or **More → Explore**. It shows the Preparation index, a five-axis radar, up to
five major branches and totals for routes, moves and depth. Select a move before
opening Atlas to switch between **Whole repertoire** and **Current position**.
Disabled subtrees are excluded.

A cancellable worker validates legal moves and merges equivalent positions only
within scope. It reads prepared/mainline flags and no annotations, engine, LLM or
network. Each occurrence selects its best own priority tier; tied chapter plans
coexist. Core traversal follows preferred tiers for both sides, while other
opponent responses can establish answered breadth without diluting core depth.

The existing gamePhase detector bounds opening content after consecutive
non-opening positions and two quiet plies without check. Later model-game moves
earn nothing. A 32-ply relative limit applies when no completion is detected;
a scope already outside opening uses the limit. Repetition and stored losses stop
progress; winning mate/stalemate complete it. This does not prove tactical safety.

Replies estimates response preparation; Reach measures supported opponent plans;
Depth estimates opening handover from core survival and endpoint development.
The five facets were calibrated against 225 frozen move-content judgments across
38 studies / 45 sides, with opening-family development validation. Preparation
combines supported breadth and route/deployment adequacy. Consistency describes
alternative-choice burden and repeated-position agreement; Ease describes
reusable two-action plans under matched pawn structures and development stage,
quiet-action share and choice burden. These learning-load profiles do not reduce
the total. Intentional systems are legitimate alternatives.

The fits approximate one qualitative reviewer, not independent chess quality.
Author intent and short instructional demonstrations remain ambiguous. Missing
Ease comparisons display a dash; unrecorded opponent moves remain unknown.
[Atlas research](https://github.com/unloke/prepforge/blob/archive/pre-cleanup-pr-307/research/atlas-quality/facet-calibration-review.md) records
per-facet rationales, frozen targets, fitted/held-out results, failed trials and
remaining errors. No fitting, annotation processing, engine or LLM runs when
opening Atlas.

Tree PGN import/export preserves starting-position prose and drawings. Variation
introductions are retained with the corresponding branch's move note, using the
existing single annotation field, so those annotations are retained on import.

The research also retains source PGNs, move-tree examples, direct instructional
reviews and observed likes. Earlier course-clarity labels are not repertoire
quality labels and cannot validate this move-only profile. High likes are
positive-unlabeled reception evidence; low or missing likes remain unknown.

Move counts are the player's own enabled moves, one per position, as in the
Library. **Recall** is the Library's figure for the whole repertoire; shared
repertoires, public links and a single branch omit it.

[Migration 8e4a6c2d0f91](../migrations/versions/8e4a6c2d0f91_position_discussions.py) introduced position discussions.
