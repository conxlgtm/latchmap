"""Check the fixed digest vectors offline with Python rfc8785 0.1.4."""

import hashlib
import json
from datetime import datetime, timezone
from importlib.metadata import version
from itertools import chain
from pathlib import Path

import rfc8785


ROOT = Path(__file__).resolve().parents[1]
VECTORS = ROOT / "fixtures/contracts/digest-vectors.json"
REGISTRY = ROOT / "data/registry/initial.json"


def fingerprint(frame, domain, lines):
    digest = hashlib.sha256(f"latchmap:{frame}:v1:{domain}\n".encode("ascii"))
    for line in lines:
        digest.update(line)
        digest.update(b"\n")
    return digest.hexdigest()


def check(label, actual, expected):
    if actual != expected:
        raise SystemExit(f"Reference mismatch: {label}")


def registry_digest(registry):
    def utc(value):
        return datetime.fromisoformat(value).astimezone(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")

    entries = []
    for record in registry["capabilities"]:
        entries.append({
            **record, "at": utc(record["at"]),
            "expiresAt": utc(record["expiresAt"]) if record["expiresAt"] is not None else None,
            "steps": sorted(record["steps"]),
        })
    payload = {
        "revision": registry["revision"],
        "sources": sorted(registry["sources"], key=lambda s: s["id"]),
        "algorithms": sorted(registry["algorithms"], key=lambda a: a["alg"]),
        "capabilities": sorted(entries, key=lambda e: e["id"]),
    }
    return fingerprint("payload", "registry", [rfc8785.dumps(payload)])


def main():
    check("rfc8785 version", version("rfc8785"), "0.1.4")
    vectors = json.loads(VECTORS.read_text(encoding="utf-8"))
    for index, case in enumerate(vectors["payloads"]):
        jcs = rfc8785.dumps(json.loads(case["input"]))
        check(f"payload {index} bytes", jcs.hex(), case["canonicalUtf8Hex"])
        check(f"payload {index} SHA-256", fingerprint("payload", "policy", [jcs]), case["policySha256"])

    jcs = rfc8785.dumps(vectors["domainInput"])
    for index, (domain, expected) in enumerate(vectors["domains"].items()):
        check(f"domain {index}", fingerprint("payload", domain, [jcs]), expected)

    header = rfc8785.dumps(vectors["streamHeader"])
    for index, case in enumerate(vectors["streams"]):
        lines = chain([header], map(rfc8785.dumps, case["records"]))
        check(f"stream {index}", fingerprint("records", "inventory", lines), case["sha256"])
    print("Digest vectors match Python rfc8785 0.1.4 and hashlib.")
    registry = json.loads(REGISTRY.read_text(encoding="utf-8"))
    check("curated registry", registry_digest(registry), registry["contentDigest"])
    print(f"Registry digest matches: {registry['contentDigest']}")
    anchors = json.loads((ROOT / "fixtures/policy/head-oracles.json").read_text(encoding="utf-8"))
    for name, anchor in anchors.items():
        policy = json.loads((ROOT / f"examples/{name}.json").read_text(encoding="utf-8"))
        check(f"{name} scope", policy["rp"], anchor["rp"])
        head = None
        for entry in policy["incidents"]:
            check(f"{name} prior", entry["priorDigest"], head)
            event = {"purpose": "incident", "rp": policy["rp"], "entry": entry}
            head = fingerprint("payload", "policy", [rfc8785.dumps(event)])
        check(f"{name} head", head, anchor["head"])
        check(f"{name} policy", fingerprint("payload", "policy", [rfc8785.dumps(policy)]), anchor["policyDigest"])
    print("Planned and emergency policy digests and incident heads match the synthetic anchors.")


if __name__ == "__main__":
    main()
