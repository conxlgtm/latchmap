#!/usr/bin/env python3
"""Check synthetic draw vectors without importing the simulator."""

import hashlib
import json
from collections import Counter
from fractions import Fraction
from pathlib import Path


def canonical(value):
    # The fixture uses ASCII strings, small integers and ASCII object keys.
    return json.dumps(value, separators=(",", ":"), sort_keys=True).encode("ascii")


def digest(key):
    fields = [
        "pml-draw-v1",
        key["seed"],
        key["replicate"],
        key["rp"],
        key["account"],
        ":" if key["subject"] is None else key["subject"],
        key["eventKind"],
        key["opportunityIndex"],
        key["attemptIndex"],
    ]
    return hashlib.sha256(canonical(fields)).digest()


def decide(value, basis_points):
    return Fraction(value, 2**64) < Fraction(basis_points, 10_000)


def replay(seed, accounts):
    rows = []
    planned = Counter({"T": 0, "O": 0, "N": 0})
    emergency = planned.copy()
    for account in sorted(map(str, range(accounts))):
        key = {"seed": seed, "replicate": 0, "rp": "demo", "account": account,
               "opportunityIndex": 0, "attemptIndex": 0}

        def trial(subject, event, rate):
            raw = digest({**key, "subject": subject, "eventKind": event})
            return decide(int.from_bytes(raw[:8], "big"), rate)

        alternative = trial("account", "alternative", 6000)
        completes = (trial("account", "return", 8500)
                     and trial("device1", "compatible", 7500)
                     and trial("device1", "create", 9500))
        baseline = "O" if alternative else "N"
        planned_bucket = "T" if completes else baseline
        rows.append([account, alternative, planned_bucket])
        planned[planned_bucket] += 1
        emergency[baseline] += 1

    return {"drawVersion": "1", "seed": seed, "accounts": accounts,
            "assignmentSha256": hashlib.sha256(canonical(rows)).hexdigest(),
            "planned": dict(planned), "emergency": dict(emergency)}


def main():
    file = Path(__file__).resolve().parent.parent / "examples" / "draw-v1-vectors.json"
    fixture = json.loads(file.read_text(encoding="utf-8"))
    for vector in fixture["vectors"]:
        raw = digest(vector["key"])
        assert raw.hex() == vector["sha256"], vector["id"]
        assert int.from_bytes(raw[:8], "big") == int(vector["leading"]), vector["id"]
    for threshold in fixture["thresholds"]:
        assert decide(int(threshold["draw"]), threshold["basisPoints"]) == threshold["wins"], threshold
    expected = fixture["replay"]
    assert replay(expected["seed"], expected["accounts"]) == expected
    print(canonical(expected).decode("ascii"))


if __name__ == "__main__":
    main()
