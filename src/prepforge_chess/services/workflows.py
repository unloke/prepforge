"""Application services: the named places where one domain's change reaches another.

Each function here is a workflow that spans stores (repertoire tree, training,
settings, sharing) on ONE transaction from the shared unit of work, so the
atomicity of the old repository methods is unchanged. Storage modules no longer
reach across domains themselves; when a tree write must touch training state,
it happens here, under a name that says so.
"""
from __future__ import annotations

from dataclasses import replace
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional

from fsrs import Rating

from prepforge_chess.core.models import Color, Repertoire, TrainingProgress
from prepforge_chess.core.sr_config import STATE_NEW
from prepforge_chess.services.lichess_games import GameMatchSummary, determine_user_color, game_finish
from prepforge_chess.services.progress import scheduling_reach
from prepforge_chess.services.srs import is_flagged_miss, review
from prepforge_chess.services.training_colour import owner_training_colour
from prepforge_chess.services.workspace_view import build_workspace_payload
from prepforge_chess.storage.ports import (
    BuildStore, MissStore, RepertoireReader, RevertStore, TrainingColourStore,
)
from prepforge_chess.storage.repositories.repertoires import ROLE_RANK

# ----------------------------------------------------------------- Build payload


def build_payload_for_viewer(
    store: RepertoireReader, meta: Dict[str, Any], **kwargs: Any
) -> Dict[str, Any]:
    """The Build tree payload as the caller may see it: the tree plus the caller's
    ``role``, whether they may write, and ``shared`` when it isn't theirs. The tree
    holds nothing personal, so sharing redacts nothing here; the owner's training
    colour is a separate read (``training_colour``) that only the owner gets."""
    payload = build_workspace_payload(store, meta["id"], **kwargs)
    payload["role"] = meta["role"]
    payload["writable"] = ROLE_RANK[meta["role"]] >= ROLE_RANK["edit"]
    if meta["role"] != "owner":
        payload["shared"] = True
    return payload


def refresh_health_badge_after_tree_edit(
    store: TrainingColourStore, meta: Dict[str, Any], repertoire: Optional[Repertoire] = None
) -> None:
    """A tree edit changes what the owner has to train, so the owner's cached
    Library badge is recomputed against the owner's progress, whoever edited.
    ``repertoire`` is the tree the edit left, when the caller already holds it."""
    repertoire = repertoire or store.load_repertoire(
        meta["id"], hydrate=False, include_evaluations=False
    )
    if repertoire is None:
        return
    owner_training_colour(
        store, repertoire, store.repertoire_reply_revision(meta["id"]), meta["owner_user_id"]
    )


# ------------------------------------------------------- Tree deletes and training


def delete_repertoire_subtree(
    store: BuildStore,
    repertoire_id: str,
    node_ids: List[str],
    *,
    receipt: Optional[tuple] = None,
) -> None:
    """Release session cursors before deleting nodes. Cards belong to the trainer."""
    if not node_ids:
        if receipt is not None:
            with store.edit_transaction() as conn:
                store.write_user_setting(conn, *receipt)
        return
    with store.edit_transaction() as conn:
        store.release_session_cursors(conn, node_ids)
        store.remove_opening_nodes(conn, repertoire_id, node_ids)
        if receipt is not None:
            store.write_user_setting(conn, *receipt)


def delete_repertoire_and_archive_training(store: BuildStore, repertoire_id: str) -> None:
    """Preserve the session count before deleting a repertoire."""
    with store.engine.begin() as conn:
        store.archive_repertoire_training(conn, repertoire_id)
        store.remove_repertoire(conn, repertoire_id)


def revert_repertoire_edit(store: RevertStore, repertoire_id: str, revision: int) -> None:
    """Apply the inverse of one logged edit under the repertoire's write lock.

    Nodes the inverse removes give up their training state first, exactly like a
    Build delete. Raises the store's ``EditNotFound`` / ``RevertConflict``."""
    with store.repertoire_edit(repertoire_id) as conn:
        store.revert_op(conn, repertoire_id, revision, before_delete=store.release_session_cursors)


# ---------------------------------------------------------- Recall misses (Train)


def _write_miss(store: MissStore, conn, owner_user_id: str,
                progress: TrainingProgress, *, now: Optional[datetime] = None) -> TrainingProgress:
    """Record one miss from outside a session on ``progress`` and return it.

    An in-session miss retries after 10 minutes; a miss from a REAL game (or one
    spotted in Analyze) should land in the very next session, so it is due now.
    A move never trained was not forgotten: it gets no review, only the due time
    that makes it the next new move taught."""
    now = now or datetime.now(timezone.utc)
    if progress.state == STATE_NEW:
        return replace(progress, due_at=now)
    updated = review(progress, Rating.Again, now=now)
    store.write_review(conn, owner_user_id=owner_user_id, card_key=progress.card_key,
                       rating=Rating.Again, reviewed_at=updated.last_reviewed_at)
    return replace(updated, due_at=updated.last_reviewed_at)


def record_forgotten_move_as_training_miss(
    store: MissStore, repertoire_id: str, node_id: str, owner_user_id: str
) -> None:
    """One explicit "you left your prep here" miss on a node, due immediately."""
    with store.engine.begin() as conn:
        progress = store.lock_training_progress(
            conn, repertoire_id=repertoire_id, node_id=node_id, owner_user_id=owner_user_id
        )
        updated = _write_miss(store, conn, owner_user_id, progress)
        store.write_training_progress(
            conn, progress=updated, owner_user_id=owner_user_id
        )


# Per-owner list of lichess game ids already used for training,
# so re-running compare on the same games never double-counts. Capped: 50 games is the
# compare fetch maximum, so 300 remembered ids is several full pages of history.
GAME_INGESTED_KEY = "lichess.training_games_ingested"
_GAME_INGESTED_CAP = 300


def _departure_status(summary, progress, finished):
    summary.training_queued = is_flagged_miss(progress)
    summary.reviewed_since = bool(not summary.training_queued and progress.last_reviewed_at
                                  and progress.last_reviewed_at >= finished)


def record_game_training_evidence(
    store: MissStore,
    summaries: List[GameMatchSummary],
    *,
    owner_user_id: Optional[str] = None,
    verified_usernames: frozenset[str] = frozenset(),
    read_only: bool = False,
) -> int:
    """Apply matched moves and departures in game order. Return only the number
    of misses for the Games UI. A correct move must postdate the last review.

    Nothing teaches the move between two games of one batch, so a card takes at
    most one miss from it, the newest, and none while an earlier miss still
    waits to be trained.

    Only identities verified for this authenticated owner may supply automatic
    evidence. Callers must obtain verified_usernames server-side, never from the
    request selection. Missing provenance fails closed. Filter before locking
    the ledger, since the lock helper can insert its initial row.

    Atomic: the progress write and the ingested-id ledger commit in ONE
    transaction with the ledger row locked (``lock_user_setting``). A failure
    mid-batch rolls back everything and a retry applies each game exactly once —
    the old write-then-ledger order could leave a progress miss committed while
    its ledger id was lost, so the retried compare deducted the same game again.
    """
    if owner_user_id is None:
        return 0
    verified = {name.strip().lower() for name in verified_usernames}
    summaries = [
        summary for summary in summaries
        if summary.source_account
        and summary.source_account.strip().lower() in verified
        and determine_user_color(summary.white, summary.black, summary.source_account)
        == Color(summary.user_color)
    ]
    if not summaries:
        return 0
    if read_only:
        # A cached PGN can have a different match after an edit. Redisplaying
        # it must never turn the new match into fresh training evidence.
        misses = [s for s in summaries if s.departure_reason == "user_left_preparation" and s.expected_node_id]
        grouped = store.list_training_progress_for_repertoires(
            list({s.repertoire_id for s in misses if s.repertoire_id}), owner_user_id=owner_user_id)
        progress = {p.node_id: p for rows in grouped.values() for p in rows}
        for game in misses:
            end = game_finish(game.finished_at)
            if end and game.expected_node_id in progress:
                _departure_status(game, progress[game.expected_node_id], end)
        return 0
    recorded = 0
    with store.engine.begin() as conn:
        stored = store.lock_user_setting(
            conn, owner_user_id, GAME_INGESTED_KEY, []
        )
        ingested = [str(item) for item in stored] if isinstance(stored, list) else []
        initial_count = len(ingested)
        seen = set(ingested)
        keys = {}
        updates = {}
        departures = []
        dirty = set()

        def key_for(repertoire_id, node_id):
            if node_id not in keys:
                locked = store.lock_training_progress(
                    conn, repertoire_id=repertoire_id, node_id=node_id,
                    owner_user_id=owner_user_id,
                )
                keys[node_id] = locked.card_key
                updates.setdefault(locked.card_key, locked)
            return keys[node_id]

        reach = None
        now = datetime.now(timezone.utc)
        games = []
        newest_miss = {}
        for finished, summary in sorted(
            ((game_finish(game.finished_at), game) for game in summaries), key=lambda pair: pair[0] or now
        ):
            summary.training_recorded = summary.training_queued = summary.reviewed_since = False
            if not summary.lichess_id or not summary.repertoire_id or not finished or finished > now:
                continue
            missed = None
            if summary.departure_reason == "user_left_preparation" and summary.expected_node_id:
                missed = key_for(summary.repertoire_id, summary.expected_node_id)
                departures.append((summary, missed, finished))
            if summary.lichess_id not in seen:
                games.append((finished, summary, missed))
                if missed:
                    newest_miss[missed] = summary.lichess_id
        for finished, summary, missed in games:
            if summary.lichess_id in seen:
                continue
            targets = {key_for(rid, n): Rating.Good for rid, n in summary.recalled}
            if missed:
                targets[missed] = Rating.Again
            changed = False
            for target, rating in targets.items():
                progress = updates[target]
                # A never-trained miss only sets due_at. An older game must
                # not erase that newer flag on a later import.
                last = progress.last_reviewed_at or progress.due_at
                if last and finished <= last:
                    continue
                changed = True
                if rating == Rating.Again and (newest_miss[target] != summary.lichess_id or is_flagged_miss(progress)):
                    continue
                dirty.add(target)
                if rating == Rating.Good:
                    if reach is None:
                        reach = scheduling_reach(store.scheduling_rows(owner_user_id, conn=conn))
                    updates[target] = review(
                        progress, rating, now=finished, reach=reach.get(target),
                    )
                    store.write_review(conn, owner_user_id=owner_user_id, card_key=target,
                                       rating=rating, reviewed_at=finished)
                else:
                    updates[target] = _write_miss(store, conn, owner_user_id, progress, now=finished)
                    summary.training_recorded = True
                    recorded += 1
            if changed:
                seen.add(summary.lichess_id)
                ingested.append(summary.lichess_id)
        # The locked ledger serializes this owner's ingest. Repeated misses on
        # one target need one locked read and one final write, not SQL per game.
        for summary, key, finished in departures:
            _departure_status(summary, updates[key], finished)
        for target in dirty:
            progress = updates[target]
            store.write_training_progress(
                conn, progress=progress, owner_user_id=owner_user_id
            )
        if len(ingested) > initial_count:
            store.write_user_setting(
                conn,
                owner_user_id,
                GAME_INGESTED_KEY,
                ingested[-_GAME_INGESTED_CAP:],
            )
    return recorded
