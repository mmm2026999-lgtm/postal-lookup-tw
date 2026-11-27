#!/usr/bin/env python3
"""Update the recognition-only national road directory from the 115 CSV.

This small updater uses only Python's standard library, so it can refresh the
road-name helper index without rebuilding the XLS/PDF-derived datasets.
"""
from __future__ import annotations

import argparse
import csv
import hashlib
import json
import re
from collections import Counter
from datetime import datetime
from pathlib import Path


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("csv_file", nargs="?", type=Path, default=Path("data/raw/opendata115road.csv"))
    parser.add_argument("--data-dir", type=Path, default=Path("data/parsed"))
    args = parser.parse_args()
    src = args.csv_file
    data_dir = args.data_dir
    index_path = data_dir / "search-index.json"
    report_path = data_dir / "coverage-report.json"
    if not src.is_file():
        raise FileNotFoundError(f"CSV not found: {src}")
    if not index_path.is_file() or not report_path.is_file():
        raise FileNotFoundError("Build the existing postal/village datasets first.")

    rows = []
    seen = set()
    duplicate_rows = malformed_rows = 0
    with src.open(encoding="utf-8-sig", newline="") as f:
        reader = csv.DictReader(f)
        required = {"city", "site_id", "road"}
        if not required.issubset(reader.fieldnames or []):
            raise ValueError(f"Expected CSV columns city,site_id,road; got {reader.fieldnames}")
        for row in reader:
            city, district, road = ((row.get(k) or "").strip() for k in ("city", "site_id", "road"))
            if not city or not district or not road:
                malformed_rows += 1
                continue
            key = (city, district, road)
            if key in seen:
                duplicate_rows += 1
                continue
            seen.add(key)
            rows.append({"county": city, "district": district, "name": road})

    counties = sorted({r["county"] for r in rows})
    district_count = len({(r["county"], r["district"]) for r in rows})
    sha = hashlib.sha256(src.read_bytes()).hexdigest()
    index = json.loads(index_path.read_text(encoding="utf-8"))
    report = json.loads(report_path.read_text(encoding="utf-8"))
    index["roadDirectory"] = [[r["name"], r["county"], r["district"]] for r in rows]
    index["sources"] = [s for s in index.get("sources", []) if not s.startswith("全國路名資料")]
    index["sources"].append("全國路名資料 · 115 CSV · UTF-8 · city/site_id/road")
    data_dir.mkdir(parents=True, exist_ok=True)
    (data_dir / "road-directory.json").write_text(json.dumps(rows, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    index_path.write_text(json.dumps(index, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")

    report["generatedAt"] = datetime.now().astimezone().isoformat(timespec="seconds")
    report["sources"] = [s for s in report.get("sources", []) if s.get("file") != src.name]
    report["sources"].append({"file": src.name, "sha256": sha, "bytes": src.stat().st_size})
    def norm(value: str) -> str:
        return re.sub(r"\s+", "", value).replace("台", "臺")

    def area_key(value: str) -> str:
        return re.sub(r"(市|區|鎮|鄉)$", "", norm(value))

    postal = json.loads((data_dir / "postal-prefixes.json").read_text(encoding="utf-8"))
    postal_keys = {(norm(row["county"]), area_key(row["areaName"])) for row in postal}
    county_rows: dict[str, set[str]] = {}
    for row in postal:
        if norm(row["areaName"]) == norm(row["county"]):
            county_rows.setdefault(norm(row["county"]), set()).add(row["postalCode"])
    direct = fallback = unmapped = 0
    for row in rows:
        local = row["district"][len(row["county"]):] if row["district"].startswith(row["county"]) else row["district"]
        if (norm(row["county"]), area_key(local)) in postal_keys:
            direct += 1
        elif len(county_rows.get(norm(row["county"]), set())) == 1:
            fallback += 1
        else:
            unmapped += 1

    report["nationalRoadDirectory"] = {
        "source": src.name,
        "sha256": sha,
        "bytes": src.stat().st_size,
        "encoding": "UTF-8 with optional BOM",
        "headers": ["city", "site_id", "road"],
        "recordCount": len(rows),
        "malformedRows": malformed_rows,
        "duplicateRows": duplicate_rows,
        "countyCount": len(counties),
        "counties": counties,
        "townshipDistrictCount": district_count,
        "postalTableJoin": {"directNameMatchRoadRows": direct,
                            "singleCountyCodeFallbackRoadRows": fallback,
                            "unmappedRoadRows": unmapped,
                            "method": "Match county + normalized township/district name to the supplied 103.12.25 postal table; when that table contains exactly one row named as the county itself, use that source row as-is. No code is derived."},
        "countyCounts": dict(sorted(Counter(r["county"] for r in rows).items())),
        "schemaNote": "city=縣市、site_id=縣市+鄉鎮市區、road=路名；無門牌範圍、路段幾何、郵遞區號或快捷區規則。",
    }
    report.setdefault("coverage", {})["nationalRoadDirectory"] = (
        f"{len(rows)} unique road-name records across {len(counties)} counties/cities and "
        f"{district_count} townships/districts; used only to recognize road names and suggest their administrative district."
    )
    report["coverage"]["roadCountyMissingFrom22CountyList"] = sorted(set(index.get("counties", [])) - set(counties))
    report_path.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(json.dumps({"records": len(rows), "counties": len(counties), "districts": district_count,
                      "malformed": malformed_rows, "duplicates": duplicate_rows, "sha256": sha}, ensure_ascii=True))


if __name__ == "__main__":
    main()
