"""Train's projection over a repertoire tree: the owner's per-node mastery.

The Build tree payload carries none of this. The Build view reads it on its own
(``/api/train/mastery``). Only the owner's progress colours a
tree, so there is nothing here to redact for anyone else: they never get it.
"""
from __future__ import annotations

from datetime import datetime, timezone
from typing import Any, Dict

from prepforge_chess.services.progress import MASTERY_UNTRAINED, node_mastery
from prepforge_chess.storage.ports import TrainingColourStore


def repertoire_mastery(
    store: TrainingColourStore, repertoire_id: str, owner_user_id: str
) -> Dict[str, Any]:
    """The Build view's training overlay: ``{repertoire_id, revision, mastery}``,
    where ``mastery`` maps each node the owner has practised to its state. The
    browser already holds the tree, so it knows which own moves are trainable and
    reads a missing one as untrained: this reads progress rows, never the tree.
    Raises ``ValueError`` if the repertoire does not exist."""
    revision = store.repertoire_reply_revision(repertoire_id)
    if revision is None:
        raise ValueError("repertoire not found: {0}".format(repertoire_id))
    now = datetime.now(timezone.utc)
    mastery: Dict[str, str] = {}
    for progress in store.list_training_progress(repertoire_id, owner_user_id=owner_user_id):
        state = node_mastery(progress, now=now)
        if state != MASTERY_UNTRAINED:
            mastery[progress.node_id] = state
    return {"repertoire_id": repertoire_id, "revision": revision, "mastery": mastery}
