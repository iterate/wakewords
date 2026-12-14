"""One sandbox invocation. No listening socket, credential, or audio in argv."""
import base64
import json
import sys

from server import BASE_TRUNK_BYTES, NEG_BANK_BYTES, evaluate_bundle, run_train


def invoke(command):
    if command == "health":
        return dict(ok=True, c99_ready=True, neg_bank_bytes=len(NEG_BANK_BYTES),
                    base_trunk_bytes=len(BASE_TRUNK_BYTES), version="wakewords-iterate")
    payload = json.load(sys.stdin)
    if command == "evaluate":
        metrics = evaluate_bundle(base64.b64decode(payload["ikww_b64"]), payload.get("eval_samples", []))
        return dict(ok=True, metrics=metrics)
    if command == "train":
        return run_train(payload)
    raise ValueError("Unknown operation")


if __name__ == "__main__":
    json.dump(invoke(sys.argv[1]), sys.stdout)
