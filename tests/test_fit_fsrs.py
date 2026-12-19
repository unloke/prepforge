from pathlib import Path
from runpy import run_path


def test_fitting_requires_delayed_recalls_and_holds_out_latest_events():
    script = run_path(str(Path(__file__).resolve().parents[1] / "scripts" / "fit_fsrs.py"))
    logs = script["review_logs"]([
        {"card_key": "a", "rating": 3, "reviewed_at": f"2026-01-0{day}T00:00:00Z"}
        for day in (5, 2, 3, 1, 4)
    ])
    result = script["fit"](logs)
    assert result["training_recalls"] == 3
    assert result["validation_recalls"] == 1
    assert result["default_log_loss"] > 0
    assert "parameters" not in result
