#!/usr/bin/env python3
"""Normalize CRLF in the pinned SWE-bench Verified parquet dataset."""
from __future__ import annotations

import argparse
import hashlib
import json
import os
from pathlib import Path

import pandas as pd


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def crlf_columns(frame: pd.DataFrame) -> list[str]:
    columns: list[str] = []
    for column in frame.columns:
        series = frame[column]
        if pd.api.types.is_object_dtype(series.dtype) or pd.api.types.is_string_dtype(series.dtype):
            if series.map(lambda value: isinstance(value, str) and "\r\n" in value).any():
                columns.append(str(column))
    return columns


def normalize(frame: pd.DataFrame) -> pd.DataFrame:
    result = frame.copy()
    for column in result.columns:
        series = result[column]
        if pd.api.types.is_object_dtype(series.dtype) or pd.api.types.is_string_dtype(series.dtype):
            result[column] = series.map(lambda value: value.replace("\r\n", "\n") if isinstance(value, str) else value)
    return result


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--source", type=Path)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    if args.source is None and not args.output.exists():
        raise SystemExit("--source is required when --output does not exist")
    source_frame = pd.read_parquet(args.source) if args.source else None
    output_frame = pd.read_parquet(args.output) if args.output.exists() else None
    reusable = output_frame is not None and not crlf_columns(output_frame)
    if source_frame is not None and output_frame is not None:
        reusable = reusable and list(source_frame.columns) == list(output_frame.columns) and len(source_frame) == len(output_frame)
    changed = False
    if not reusable:
        if source_frame is None:
            raise SystemExit("existing output is invalid and no --source was supplied")
        normalized = normalize(source_frame)
        if crlf_columns(normalized):
            raise SystemExit("normalization left CRLF values")
        args.output.parent.mkdir(parents=True, exist_ok=True)
        temporary = args.output.with_name(args.output.name + ".tmp")
        normalized.to_parquet(temporary, index=False)
        os.replace(temporary, args.output)
        output_frame = pd.read_parquet(args.output)
        changed = True
    remaining = crlf_columns(output_frame)
    if remaining:
        raise SystemExit(f"CRLF remains in columns: {remaining}")
    print(json.dumps({
        "changed": changed,
        "source": str(args.source) if args.source else None,
        "sourceSha256": sha256(args.source) if args.source else None,
        "output": str(args.output),
        "outputSha256": sha256(args.output),
        "rows": len(output_frame),
        "columns": len(output_frame.columns),
        "crlfColumns": remaining,
    }))


if __name__ == "__main__":
    main()
