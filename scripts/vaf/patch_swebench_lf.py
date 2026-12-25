#!/usr/bin/env python3
"""Idempotently force LF writes in the pinned Windows SWE-bench harness."""
from __future__ import annotations

import argparse
import json
from pathlib import Path

PATCHES = [
    (
        'patch_file.write_text(pred["model_patch"] or "")',
        'patch_file.write_text(pred["model_patch"] or "", newline="\\n")',
    ),
    (
        'eval_file.write_text(_inject_asset_restore(test_spec.eval_script, restore_cmds))',
        'eval_file.write_text(_inject_asset_restore(test_spec.eval_script, restore_cmds), newline="\\n")',
    ),
]


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--harness-root", required=True)
    args = parser.parse_args()
    target = Path(args.harness_root) / "swebench" / "harness" / "run_evaluation.py"
    content = target.read_text(encoding="utf-8")
    changed = False
    for original, patched in PATCHES:
        if patched in content:
            continue
        if original not in content:
            raise SystemExit(f"LF patch site not found: {original}")
        content = content.replace(original, patched, 1)
        changed = True
    if changed:
        target.write_text(content, encoding="utf-8", newline="\n")
    verified = target.read_text(encoding="utf-8")
    if "\r\n" in verified or any(patched not in verified for _, patched in PATCHES):
        raise SystemExit("LF patch validation failed")
    print(json.dumps({"changed": changed, "path": str(target), "patchedSites": len(PATCHES)}))


if __name__ == "__main__":
    main()
