"""Fit candidate FSRS parameters offline from one account export. Never writes to the app."""
import argparse
import json
import math
from datetime import datetime, timezone
from pathlib import Path

from fsrs import Card, Optimizer, Rating, ReviewLog, Scheduler

from prepforge_chess.services.srs import SCHEDULER


def review_logs(rows):
    ids = {}
    logs = []
    for row in rows:
        when = datetime.fromisoformat(row["reviewed_at"].replace("Z", "+00:00"))
        if when.tzinfo is None:
            raise ValueError("Expected timezone-aware review times")
        card_id = ids.setdefault(row["card_key"], len(ids))
        logs.append(ReviewLog(card_id, Rating(row["rating"]), when.astimezone(timezone.utc), None))
    return sorted(logs, key=lambda log: log.review_datetime)


def score(logs, split, scheduler):
    """Replay history in order. Score only delayed recalls after the split."""
    cards = {}
    losses = []
    for i, log in enumerate(logs):
        when = log.review_datetime
        card = cards.get(log.card_id)
        if card is None:
            card = Card(card_id=log.card_id, due=when)
        elif i >= split and (when - card.last_review).days >= 1:
            p = scheduler.get_card_retrievability(card, when)
            losses.append(-math.log(max(1e-12, 1 - p if log.rating == Rating.Again else p)))
        cards[log.card_id], _ = scheduler.review_card(card, log.rating, review_datetime=when)
    return len(losses), sum(losses) / len(losses) if losses else None


def fit(logs):
    split = len(logs) * 4 // 5
    train = logs[:split]
    count, _ = score(train, 0, SCHEDULER)
    held_out, baseline = score(logs, split, SCHEDULER)
    report = {"training_recalls": count, "validation_recalls": held_out, "default_log_loss": baseline}
    # fsrs 6 uses 512 delayed reviews per optimizer batch.
    if count < 512 or not held_out:
        return {**report, "status": "insufficient delayed reviews"}
    params = Optimizer(train).compute_optimal_parameters()
    candidate = Scheduler(parameters=params, desired_retention=SCHEDULER.desired_retention,
                          learning_steps=SCHEDULER.learning_steps, relearning_steps=SCHEDULER.relearning_steps,
                          enable_fuzzing=False)
    _, loss = score(logs, split, candidate)
    return {**report, "candidate_log_loss": loss, "parameters": params,
            "status": "lower validation loss" if loss < baseline else "keep defaults"}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("export", type=Path)
    args = parser.parse_args()
    rows = json.loads(args.export.read_text(encoding="utf8"))["train_reviews"]
    try:
        print(json.dumps(fit(review_logs(rows)), indent=2))
    except ImportError as error:
        parser.error(str(error))
