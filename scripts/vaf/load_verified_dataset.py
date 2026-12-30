#!/usr/bin/env python3
"""Load only Verified instance ids from the pinned Hugging Face revision."""
from __future__ import annotations

import argparse
import json
import sys

from datasets import load_dataset

DATASET_ID = "SWE-bench/SWE-bench_Verified"
DEFAULT_REVISION = "78f471bf655a3137b2e8a75af1501690ec009ec3"


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--revision", default=DEFAULT_REVISION)
    args = parser.parse_args()
    dataset = load_dataset(DATASET_ID, split="test", revision=args.revision)
    rows = [{"instance_id": row["instance_id"]} for row in dataset]
    json.dump(rows, sys.stdout, ensure_ascii=False, separators=(",", ":"))
    sys.stdout.write("\n")


if __name__ == "__main__":
    main()
