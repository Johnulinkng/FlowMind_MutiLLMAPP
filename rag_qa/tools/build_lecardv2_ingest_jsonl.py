#!/usr/bin/env python3
"""
Build LeCaRDv2 candidate records into ingest-ready JSONL for FlowMind RAG.

Usage:
  python rag_qa/tools/build_lecardv2_ingest_jsonl.py \
    --input rag_qa/测试数据/LeCaRDv2/candidate_55192/0.json \
    --output rag_qa/测试数据/LeCaRDv2/lecardv2_candidates_ingest.jsonl
"""

from __future__ import annotations

import argparse
import json
import re
from collections import Counter
from pathlib import Path
from typing import Any, Dict, Iterable, Iterator, List, Tuple


MAX_TEXT_LEN = 2200
LIMITS = {
    "fact": 700,
    "reason": 700,
    "result": 300,
    "qw": 400,
    "charge_joined": 120,
    "article_joined": 120,
}


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Convert LeCaRDv2 candidate JSON/JSONL into ingest JSONL."
    )
    parser.add_argument("--input", required=True, help="Input .json or .jsonl path")
    parser.add_argument(
        "--output",
        default="lecardv2_candidates_ingest.jsonl",
        help="Output JSONL path (default: lecardv2_candidates_ingest.jsonl)",
    )
    return parser.parse_args()


def clean_text(value: Any) -> str:
    if value is None:
        return ""
    text = str(value)
    text = re.sub(r"\s+", " ", text).strip()
    return text


def truncate_text(text: str, limit: int) -> Tuple[str, bool]:
    if limit <= 0:
        return "", bool(text)
    if len(text) <= limit:
        return text, False
    if limit <= 3:
        return text[:limit], True
    return text[: limit - 3] + "...", True


def load_records(input_path: Path) -> Tuple[List[Dict[str, Any]], int]:
    ext = input_path.suffix.lower()
    parse_errors = 0

    if ext == ".jsonl":
        records: List[Dict[str, Any]] = []
        with input_path.open("r", encoding="utf-8") as f:
            for line_num, raw in enumerate(f, start=1):
                line = raw.strip()
                if not line:
                    continue
                try:
                    item = json.loads(line)
                    if isinstance(item, dict):
                        records.append(item)
                    else:
                        parse_errors += 1
                        print(f"[WARN] line {line_num}: JSONL item is not an object, skipped")
                except json.JSONDecodeError:
                    parse_errors += 1
                    print(f"[WARN] line {line_num}: invalid JSON, skipped")
        return records, parse_errors

    if ext == ".json":
        try:
            data = json.loads(input_path.read_text(encoding="utf-8"))
        except json.JSONDecodeError as exc:
            raise ValueError(f"Invalid JSON file: {input_path}") from exc

        if isinstance(data, dict):
            return [data], 0
        if isinstance(data, list):
            records = [item for item in data if isinstance(item, dict)]
            dropped = len(data) - len(records)
            if dropped:
                print(f"[WARN] {dropped} non-object items in JSON array were dropped")
            return records, 0
        raise ValueError("JSON root must be an object or an array of objects")

    raise ValueError("Unsupported input extension. Please use .json or .jsonl")


def normalize_charge(raw_charge: Any) -> List[str]:
    if not isinstance(raw_charge, list):
        return []
    cleaned = []
    for item in raw_charge:
        text = clean_text(item)
        if text:
            cleaned.append(text)
    return cleaned


def normalize_article(raw_article: Any) -> List[int]:
    if not isinstance(raw_article, list):
        return []
    values = []
    for item in raw_article:
        try:
            values.append(int(item))
        except (TypeError, ValueError):
            continue
    return sorted(set(values))


def _squeeze_for_total(text: str, new_limit: int) -> str:
    if new_limit <= 0:
        return ""
    return text if len(text) <= new_limit else truncate_text(text, new_limit)[0]


def build_text_and_flags(
    pid: int,
    fact: str,
    reason: str,
    result: str,
    qw: str,
    charge: List[str],
    article: List[int],
) -> Tuple[str, Dict[str, bool]]:
    charge_joined = "、".join(charge) if charge else "未知"
    article_joined = "、".join(str(x) for x in article) if article else "未知"

    charge_joined, charge_trimmed = truncate_text(charge_joined, LIMITS["charge_joined"])
    article_joined, article_trimmed = truncate_text(article_joined, LIMITS["article_joined"])
    fact_for_text, fact_trimmed = truncate_text(fact, LIMITS["fact"])
    reason_for_text, reason_trimmed = truncate_text(reason, LIMITS["reason"])
    result_for_text, result_trimmed = truncate_text(result, LIMITS["result"])
    qw_for_text, qw_trimmed = truncate_text(qw, LIMITS["qw"])

    def compose() -> str:
        return "\n".join(
            [
                f"PID:{pid}",
                f"罪名:{charge_joined}",
                f"法条:{article_joined}",
                f"事实:{fact_for_text or '未知'}",
                f"裁判理由:{reason_for_text or '未知'}",
                f"裁判结果:{result_for_text or '未知'}",
                f"案情摘要:{qw_for_text or '未知'}",
            ]
        )

    text = compose()
    if len(text) > MAX_TEXT_LEN:
        # Secondary trimming order: qw -> reason -> fact
        overflow = len(text) - MAX_TEXT_LEN

        if overflow > 0 and len(qw_for_text) > 20:
            new_limit = max(20, len(qw_for_text) - overflow)
            qw_for_text = _squeeze_for_total(qw_for_text, new_limit)
            text = compose()
            overflow = len(text) - MAX_TEXT_LEN

        if overflow > 0 and len(reason_for_text) > 40:
            new_limit = max(40, len(reason_for_text) - overflow)
            reason_for_text = _squeeze_for_total(reason_for_text, new_limit)
            text = compose()
            overflow = len(text) - MAX_TEXT_LEN

        if overflow > 0 and len(fact_for_text) > 40:
            new_limit = max(40, len(fact_for_text) - overflow)
            fact_for_text = _squeeze_for_total(fact_for_text, new_limit)
            text = compose()

    # Final hard guard in case label overhead still exceeds.
    if len(text) > MAX_TEXT_LEN:
        text = truncate_text(text, MAX_TEXT_LEN)[0]

    quality_flags = {
        "result_empty": (result == ""),
        "fact_short": (len(fact) < 80),
        "reason_short": (len(reason) < 30),
        "qw_truncated": qw_trimmed,
        "fact_truncated": fact_trimmed,
        "reason_truncated": reason_trimmed,
        "result_truncated": result_trimmed,
        "charge_truncated": charge_trimmed,
        "article_truncated": article_trimmed,
    }
    return text, quality_flags


def convert_record(record: Dict[str, Any], source_path: str) -> Tuple[Dict[str, Any], str]:
    pid_raw = record.get("pid")
    try:
        pid = int(pid_raw)
    except (TypeError, ValueError):
        return {}, "missing_pid"

    fact = clean_text(record.get("fact", ""))
    reason = clean_text(record.get("reason", ""))
    result = clean_text(record.get("result", ""))
    qw = clean_text(record.get("qw", ""))
    charge = normalize_charge(record.get("charge"))
    article = normalize_article(record.get("article"))

    text, quality_flags = build_text_and_flags(
        pid=pid,
        fact=fact,
        reason=reason,
        result=result,
        qw=qw,
        charge=charge,
        article=article,
    )

    text = text.strip()
    if not text:
        return {}, "empty_text_after_clean"

    output = {
        "id": f"lecardv2-candidate-{pid}",
        "dataset": "LeCaRDv2",
        "split": "candidate",
        "pid": pid,
        "text": text,
        "fact": fact,
        "reason": reason,
        "result": result,
        "charge": charge,
        "article": article,
        "source_path": source_path,
        "quality_flags": quality_flags,
    }
    return output, ""


def iter_outputs(
    records: Iterable[Dict[str, Any]],
    input_path: Path,
) -> Iterator[Tuple[Dict[str, Any], str]]:
    source_path = str(input_path)
    for record in records:
        yield convert_record(record, source_path)


def main() -> None:
    args = parse_args()
    input_path = Path(args.input).expanduser().resolve()
    output_path = Path(args.output).expanduser().resolve()

    if not input_path.exists():
        raise FileNotFoundError(f"Input path not found: {input_path}")
    if input_path.suffix.lower() not in {".json", ".jsonl"}:
        raise ValueError("Input must be a .json or .jsonl file")

    records, parse_errors = load_records(input_path)

    total = len(records)
    skipped = 0
    written = 0
    text_lengths: List[int] = []
    skip_reasons = Counter()

    output_path.parent.mkdir(parents=True, exist_ok=True)
    with output_path.open("w", encoding="utf-8") as f_out:
        for row, reason in iter_outputs(records, input_path):
            if reason:
                skipped += 1
                skip_reasons[reason] += 1
                continue
            f_out.write(json.dumps(row, ensure_ascii=False) + "\n")
            written += 1
            text_lengths.append(len(row["text"]))

    avg_len = (sum(text_lengths) / len(text_lengths)) if text_lengths else 0.0
    min_len = min(text_lengths) if text_lengths else 0
    max_len = max(text_lengths) if text_lengths else 0

    print("=== Build Stats ===")
    print(f"input: {input_path}")
    print(f"output: {output_path}")
    print(f"total: {total}")
    print(f"written: {written}")
    print(f"skipped: {skipped}")
    print(f"parse_errors: {parse_errors}")
    if skip_reasons:
        print(f"skip_reasons: {dict(skip_reasons)}")
    print(f"avg_text_len: {avg_len:.2f}")
    print(f"min_text_len: {min_len}")
    print(f"max_text_len: {max_len}")


if __name__ == "__main__":
    main()
