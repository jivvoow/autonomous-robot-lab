"""Compare two exports of ml/train_policy.py (e.g. models/ and a second run's --models-dir).

    analysis/.venv/Scripts/python ml/check_reproducible.py models <other-models-dir>

Model files contain measured wall times (training.wall_times_s), which differ between runs; every
other field, including all weights and val metrics, must be identical, and parity fixtures must
be byte-identical.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

MODEL_IDS = ("policy-mlp-v1", "policy-logreg-v1")
VOLATILE_TRAINING_KEYS = ("wall_times_s",)


def load_model(path: Path) -> dict:
    model = json.loads(path.read_text(encoding="utf-8"))
    for key in VOLATILE_TRAINING_KEYS:
        model["training"].pop(key, None)
    return model


def max_weight_diff(a: dict, b: dict) -> float:
    diff = 0.0
    for la, lb in zip(a["layers"], b["layers"]):
        for ra, rb in zip(la["weights"], lb["weights"]):
            diff = max(diff, max(abs(x - y) for x, y in zip(ra, rb)))
        diff = max(diff, max(abs(x - y) for x, y in zip(la["bias"], lb["bias"])))
    return diff


def main() -> int:
    left, right = Path(sys.argv[1]), Path(sys.argv[2])
    ok = True
    for model_id in MODEL_IDS:
        a, b = load_model(left / f"{model_id}.json"), load_model(right / f"{model_id}.json")
        same_model = a == b
        same_parity = (left / f"{model_id}.parity.json").read_bytes() == (right / f"{model_id}.parity.json").read_bytes()
        print(f"{model_id}: model identical except wall times = {same_model}, parity byte-identical = {same_parity}, "
              f"max |weight diff| = {max_weight_diff(a, b):g}")
        ok &= same_model and same_parity
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
