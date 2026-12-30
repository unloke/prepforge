from dataclasses import dataclass

# Stored ``training_progress.state``: 0 before the first review, then FSRS's State values.
STATE_NEW = 0
STATE_LEARNING = 1
STATE_REVIEW = 2
STATE_RELEARNING = 3


@dataclass(frozen=True)
class SRConfig:
    # FSRS schedules each move so it is due when recall odds fall to its target.
    # The plain target, for a move whose reach Maia has not measured:
    desired_retention: float = 0.9
    # A measured move: the target at reach 1, how much it drops per tenfold
    # rarer position, and its bounds (srs.target_retention).
    retention_at_full_reach: float = 0.99
    retention_per_decade: float = 0.05
    min_retention: float = 0.75
    max_retention: float = 0.97
    # However well a move is known, it is asked again within half a year.
    max_interval_days: int = 180
    # Reviews fall due when the player's day starts (their local clock), yet never
    # sooner than this after the last answer: a late night is not a new day.
    day_starts_at_hour: int = 4
    min_rest_hours: int = 6
    # A first miss (or a lapse) comes back after this many minutes.
    learning_step_minutes: int = 10
    # Review-state moves this stable (days) count as mastered.
    mastered_stability_days: float = 21.0
    # Moves tried twice whose stability is still under a day (or that just lapsed) are weak.
    weak_stability_days: float = 1.0


SR_CONFIG = SRConfig()
