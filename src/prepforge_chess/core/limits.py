from dataclasses import dataclass


@dataclass(frozen=True)
class PgnLimits:
    max_chars: int = 1_000_000
    max_analysis_games: int = 20


PGN_LIMITS = PgnLimits()


class TooLarge(ValueError):
    """More than PrepForge keeps in one place; says what the limit is."""


def check_size(what: str, size: int, limit: int, unit: str) -> None:
    if size > limit:
        raise TooLarge("{0} can hold up to {1:,} {2}.".format(what, limit, unit))


MAX_REPERTOIRE_PACKAGE_CHARS = 5_000_000
# Moves in one PGN, and in one repertoire: memory and time follow these, not characters.
MAX_MOVES = 20_000
MAX_NAME_CHARS = 200
MAX_NOTE_CHARS = 50_000
MAX_BUILD_EDITS = 500
# The tree code recurses once per move. No real line comes near this.
MAX_LINE_PLIES = 600
MAX_ANNOTATIONS_PER_KIND = 64
MAX_ANALYSIS_POSITIONS = 1_000
MAX_PLAN_CHANGES = 2000
MAX_PLAN_DEPTH = 64
MAX_PLAN_PV_LENGTH = 64
MAX_SYNC_ATTEMPTS = 500
MAX_SYNC_QUEUE = 2000
MAX_FETCH = 50
MAX_IDENTITIES = 8
MAX_EVAL_PV_LENGTH = 64
MAX_EVAL_MATE_IN = 200
MAX_EVAL_DEPTH = 64
MAX_EVAL_NODES = 10**12
MAX_EVAL_SCORE_CP = 10**7
