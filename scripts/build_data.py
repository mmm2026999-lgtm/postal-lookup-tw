#!/usr/bin/env python3
"""Build the local search index from the supplied Taiwanese address sources.

Usage: python scripts/build_data.py [--input-dir data/raw] [--output-dir data/parsed]
Requires openpyxl and pypdf (bundled with Codex's Python runtime).
"""
from __future__ import annotations

import argparse
import csv
import hashlib
import json
import re
from collections import Counter
from datetime import date, datetime
from pathlib import Path

from openpyxl import load_workbook
from pypdf import PdfReader
from parse_postal_xls import parse_postal_prefixes


COUNTIES = [
    "基隆市", "臺北市", "新北市", "桃園市", "新竹市", "新竹縣", "苗栗縣",
    "臺中市", "彰化縣", "南投縣", "雲林縣", "嘉義市", "嘉義縣", "臺南市",
    "高雄市", "屏東縣", "宜蘭縣", "花蓮縣", "臺東縣", "澎湖縣", "金門縣",
    "連江縣",
]


def json_write(path: Path, value: object) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def json_write_compact(path: Path, value: object) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(value, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")


def sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for block in iter(lambda: f.read(1024 * 1024), b""):
            h.update(block)
    return h.hexdigest()


def extract_villages(pdf: Path, out: Path) -> tuple[list[dict], str]:
    reader = PdfReader(str(pdf))
    rows: dict[tuple[str, str, str], dict] = {}
    pages_text: list[str] = []
    malformed = 0
    for page_no, page in enumerate(reader.pages, 1):
        text = page.extract_text() or ""
        pages_text.append(text)
        for line in text.splitlines():
            line = line.strip()
            if not line:
                continue
            m = re.fullmatch(r"(\d{11})[,，\s]+(\d{8})[,，\s]+(.+?)", line)
            if not m:
                malformed += 1
                continue
            village_code, district_code, name = m.groups()
            key = (village_code, district_code, name)
            rows[key] = {"villageCode": village_code, "districtCode": district_code,
                         "name": name, "sourcePage": page_no}
    extracted = "\n".join(f"--- 第 {i + 1} 頁 ---\n{t}" for i, t in enumerate(pages_text))
    (out / "村里代碼檔-115年9月-抽取原文.txt").write_text(extracted, encoding="utf-8")
    if len(pages_text) != 142:
        raise ValueError(f"Expected 142 PDF pages, got {len(pages_text)}")
    return list(rows.values()), f"pages={len(pages_text)}, malformed_nonempty_lines={malformed}"


def extract_regions(txt: Path) -> tuple[list[dict], int]:
    raw = txt.read_bytes()
    decoded = raw.decode("big5")
    rows = []
    malformed = 0
    for line in decoded.splitlines():
        if not line.strip():
            continue
        m = re.fullmatch(r"([^=]+)=(.+)", line)
        if not m:
            malformed += 1
            continue
        code, name = m.groups()
        rows.append({"code": code, "name": name, "sourceEncoding": "Big5"})
    return rows, malformed


def extract_roads(xlsx: Path) -> tuple[list[dict], dict]:
    ws = load_workbook(xlsx, read_only=True, data_only=True).active
    iterator = ws.iter_rows(values_only=True)
    headers = list(next(iterator))
    rows = []
    county_counts: Counter[str] = Counter()
    all_count = 0
    for row in iterator:
        if not row or not row[2] or not row[5]:
            continue
        all_count += 1
        name, county = str(row[2]).strip(), str(row[5]).strip()
        if not name or not county:
            continue
        rows.append({"name": name, "county": county, "roadId": str(row[1] or ""),
                     "roadClass": str(row[3] or ""), "version": str(row[14] or ""),
                     "updateDate": row[15].date().isoformat() if isinstance(row[15], datetime) else str(row[15] or "")})
        county_counts[county] += 1
    meta = {"headers": headers, "worksheetRows": ws.max_row - 1, "usableRows": all_count,
            "countyCounts": dict(sorted(county_counts.items())),
            "versions": sorted({r["version"] for r in rows if r["version"]}),
            "updateDates": sorted({r["updateDate"] for r in rows if r["updateDate"]}),
            "schemaNote": "Used only RoadName, CityName, RoadID, RoadClass, Version and UpdateDate columns; street list does not contain town/district or postal code."}
    return rows, meta


def extract_national_road_directory(csv_path: Path) -> tuple[list[dict], dict]:
    """Read the household-registration national road-name file (UTF-8 CSV)."""
    rows: list[dict] = []
    malformed = 0
    with csv_path.open("r", encoding="utf-8-sig", newline="") as f:
        reader = csv.DictReader(f)
        headers = reader.fieldnames or []
        required = {"city", "site_id", "road"}
        if not required.issubset(headers):
            raise ValueError(f"Unexpected national road CSV columns: {headers}")
        seen: set[tuple[str, str, str]] = set()
        duplicates = 0
        for row in reader:
            city = (row.get("city") or "").strip()
            district = (row.get("site_id") or "").strip()
            road = (row.get("road") or "").strip()
            if not city or not district or not road:
                malformed += 1
                continue
            key = (city, district, road)
            if key in seen:
                duplicates += 1
                continue
            seen.add(key)
            rows.append({"county": city, "district": district, "name": road})
    county_counts = Counter(r["county"] for r in rows)
    district_pairs = {(r["county"], r["district"]) for r in rows}
    meta = {
        "source": csv_path.name,
        "encoding": "UTF-8 with optional BOM",
        "headers": headers,
        "recordCount": len(rows),
        "malformedRows": malformed,
        "duplicateRows": duplicates,
        "countyCount": len(county_counts),
        "counties": sorted(county_counts),
        "townshipDistrictCount": len(district_pairs),
        "countyCounts": dict(sorted(county_counts.items())),
        "schemaNote": "city=縣市、site_id=縣市+鄉鎮市區、road=路名；無門牌範圍、路段幾何、郵遞區號或快捷區規則。",
    }
    return rows, meta


def name_key(s: str) -> str:
    return re.sub(r"\s+", "", s).replace("台", "臺")


def link_villages_to_prefixes(villages: list[dict], regions: list[dict], prefixes: list[dict]) -> dict:
    # Only name-and-county matches are used. Explicit legacy county aliases reflect the
    # known municipal mergers; every unmatched/ambiguous name remains unlinked.
    legacy_counties = {"臺北縣": "新北市", "桃園縣": "桃園市", "臺中縣": "臺中市",
                       "臺南縣": "臺南市", "高雄縣": "高雄市"}
    prefix_keys = {}
    def area_key(s: str) -> str:
        key = name_key(s)
        return re.sub(r"(市|區|鎮|鄉)$", "", key)
    for p in prefixes:
        for area in {name_key(p["areaName"]), area_key(p["areaName"])}:
            key = (name_key(p["county"]), area)
            prefix_keys.setdefault(key, []).append(p["postalCode"])
    parent_codes: dict[str, set[str]] = {}
    for p in prefixes:
        if name_key(p["areaName"]) == name_key(p["county"]):
            parent_codes.setdefault(name_key(p["county"]), set()).add(p["postalCode"])
    region_by_code: dict[str, list[str]] = {}
    for r in regions:
        region_by_code.setdefault(r["code"], []).append(r["name"])
    resolved = {}
    review = []
    processed = set()
    parent_fallbacks = set()
    for v in villages:
        if v["districtCode"] in processed:
            continue
        processed.add(v["districtCode"])
        candidates = set()
        for full in region_by_code.get(v["districtCode"], []):
            text = full
            for prefix in ("臺灣省", "福建省"):
                text = text.replace(prefix, "")
            found_county = None
            county_text = ""
            for old, current in legacy_counties.items():
                if old in text:
                    found_county, county_text = current, old
                    break
            if found_county is None:
                for c in COUNTIES:
                    if c in text:
                        found_county, county_text = c, c
                        break
            if not found_county:
                continue
            area = text.split(county_text, 1)[-1]
            if area.startswith(county_text):
                area = area[len(county_text):]
            candidates.update(prefix_keys.get((name_key(found_county), name_key(area)), []))
            candidates.update(prefix_keys.get((name_key(found_county), area_key(area)), []))
        if len(candidates) == 1:
            resolved[v["districtCode"]] = next(iter(candidates))
        elif not candidates:
            fallback = parent_codes.get(name_key(found_county or ""), set())
            if len(fallback) == 1:
                resolved[v["districtCode"]] = next(iter(fallback))
                parent_fallbacks.add((found_county, next(iter(fallback))))
            else:
                review.append({"districtCode": v["districtCode"], "districtNames": region_by_code.get(v["districtCode"], []),
                               "candidatePostalCodes": sorted(candidates), "reason": "no exact name match"})
        else:
            review.append({"districtCode": v["districtCode"], "districtNames": region_by_code.get(v["districtCode"], []),
                           "candidatePostalCodes": sorted(candidates), "reason": "no exact name match" if not candidates else "multiple matching postal codes"})
    per_village = sum(v["districtCode"] in resolved for v in villages)
    return {"postalCodeByDistrictCode": resolved, "unmatchedDistrictCodes": review,
            "matchedDistrictCount": len(resolved), "allVillageRows": len(villages),
            "villageRowsWithPostalCodeLink": per_village,
            "legacyCountyAliasesApplied": legacy_counties,
            "parentCountyFallbacksApplied": [{"county": c, "postalCode": p}
                                              for c, p in sorted(parent_fallbacks)],
            "method": "Exact normalized county + area-name join through RSCD0103; five historical county aliases applied. Where a city has no district-specific source rows and exactly one postal-code row for the city itself, that printed city-level code is linked to its district codes. Unmatched or ambiguous joins remain for review."}


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--input-dir", type=Path, default=Path("data/raw"))
    ap.add_argument("--output-dir", type=Path, default=Path("data/parsed"))
    args = ap.parse_args()
    inp, out = args.input_dir, args.output_dir
    out.mkdir(parents=True, exist_ok=True)
    road_file = inp / "道路路名表-總表.xlsx"
    national_road_file = inp / "opendata115road.csv"
    village_file = inp / "村里代碼檔-115年9月（UTF8）.pdf"
    region_file = inp / "省市縣市鄉鎮市區代碼（RSCD0103）.txt"
    postal_file = inp / "103.12.25-臺灣地區郵遞區號前3碼一覽表.xls"
    shortcut_file = inp / "國內快捷投遞區域.xlsx"
    for p in (road_file, village_file, region_file, postal_file):
        if not p.exists():
            raise FileNotFoundError(f"Missing supplied source: {p}")

    roads, road_meta = extract_roads(road_file)
    road_directory = None
    road_directory_meta = None
    if national_road_file.exists():
        road_directory, road_directory_meta = extract_national_road_directory(national_road_file)
    villages, pdf_note = extract_villages(village_file, out)
    regions, region_malformed = extract_regions(region_file)
    postal = parse_postal_prefixes(postal_file, COUNTIES)
    prefixes = postal["records"]
    village_links = link_villages_to_prefixes(villages, regions, prefixes)
    json_write(out / "roads.json", roads)
    if road_directory is not None:
        json_write(out / "road-directory.json", road_directory)
    json_write(out / "villages.json", villages)
    json_write(out / "administrative-codes.json", regions)
    json_write(out / "postal-prefixes.json", prefixes)
    json_write(out / "village-postal-links.json", village_links)
    distinct_roads = {}
    for r in roads:
        distinct_roads.setdefault((r["county"], r["name"]), r)
    json_write_compact(out / "search-index.json", {
        "counties": COUNTIES,
        "roads": [[r["name"], r["county"], r["roadClass"]] for r in distinct_roads.values()],
        "roadDirectory": [[r["name"], r["county"], r["district"]] for r in (road_directory or [])],
        "villages": [[v["name"], v["districtCode"], v["villageCode"]] for v in villages],
        "regions": [[r["name"], r["code"]] for r in regions],
        "postalCodes": [[p["postalCode"], p["county"], p["areaName"], p["rawAreaName"]] for p in prefixes],
        "villagePostalCodes": village_links["postalCodeByDistrictCode"],
        "expressRules": [],
        "lastDataUpdate": date.today().isoformat(),
        "sources": [
            "道路路名表-總表.xlsx · 26.10.1 · 2026-10-30",
            *(["全國路名資料 · 115年 CSV · UTF-8"] if road_directory is not None else []),
            "村里代碼檔-115年9月（UTF8）.pdf · extracted original text retained beside index",
            "省市縣市鄉鎮市區代碼（RSCD0103）.txt · Big5; includes historical names",
        ],
    })
    road_pairs = {(r["county"], r["name"]) for r in roads}
    region_codes = {r["code"] for r in regions}
    road_counties = set(road_meta["countyCounts"])
    village_names = Counter(v["name"] for v in villages)
    if road_directory is not None:
        def road_norm(value: str) -> str:
            return re.sub(r"\s+", "", value).replace("台", "臺")
        def road_area_key(value: str) -> str:
            return re.sub(r"(市|區|鎮|鄉)$", "", road_norm(value))
        postal_keys = {(road_norm(p["county"]), road_area_key(p["areaName"])) for p in prefixes}
        county_code_rows: dict[str, set[str]] = {}
        for p in prefixes:
            if road_norm(p["areaName"]) == road_norm(p["county"]):
                county_code_rows.setdefault(road_norm(p["county"]), set()).add(p["postalCode"])
        direct = fallback = unmapped = 0
        for road in road_directory:
            local = road["district"][len(road["county"]):] if road["district"].startswith(road["county"]) else road["district"]
            if (road_norm(road["county"]), road_area_key(local)) in postal_keys:
                direct += 1
            elif len(county_code_rows.get(road_norm(road["county"]), set())) == 1:
                fallback += 1
            else:
                unmapped += 1
        road_directory_meta["postalTableJoin"] = {
            "directNameMatchRoadRows": direct,
            "singleCountyCodeFallbackRoadRows": fallback,
            "unmappedRoadRows": unmapped,
            "method": "Match county + normalized township/district name to the supplied 103.12.25 postal table; when that table contains exactly one row named as the county itself, use that source row as-is. No code is derived.",
        }
    report = {
        "generatedAt": datetime.now().astimezone().isoformat(timespec="seconds"),
        "sources": [
            {"file": p.name, "sha256": sha256(p), "bytes": p.stat().st_size}
            for p in (postal_file, road_file, *((national_road_file,) if road_directory is not None else ()), village_file, region_file)
        ],
        "roads": {**road_meta, "uniqueCountyRoadPairs": len(road_pairs),
                  "countyCount": len(road_meta["countyCounts"]),
                  "distinctRoadNames": len({r["name"] for r in roads})},
        "nationalRoadDirectory": road_directory_meta,
        "villages": {"pdfPageCount": 142, "extraction": pdf_note,
                     "recordCount": len(villages), "distinctNames": len(village_names),
                     "duplicateNames": sum(n > 1 for n in village_names.values())},
        "administrativeCodes": {"sourceEncoding": "Big5", "recordCount": len(regions),
                                "malformedLines": region_malformed,
                                "historicalNamesPresent": True,
                                "usableAsCurrentCanonicalNames": False},
        "postalCodeTable": {
            "sourceTitle": "臺灣地區郵遞區號前3碼一覽表",
            "sourceActivationDate": "103.12.25",
            "sheetCount": len(postal["workbook"]["sheets"]),
            "populatedSheets": [s["name"] for s in postal["workbook"]["sheets"] if s["nonemptyRows"]],
            "sourceRecordCount": len(prefixes),
            "distinctPostalCodes": len({p["postalCode"] for p in prefixes}),
            "countyCount": len({p["county"] for p in prefixes if p["county"] in COUNTIES}),
            "countiesCovered": sorted({p["county"] for p in prefixes if p["county"] in COUNTIES}),
            "unresolvedRows": postal["unresolved"],
            "duplicatePostalCodes": postal["duplicatePostalCodes"],
        },
        "villagePostalCrossReference": {k: v for k, v in village_links.items() if k != "postalCodeByDistrictCode"},
        "missingSources": ([] if shortcut_file.exists() else [shortcut_file.name]),
        "coverage": {"postalCodeMapping": f"{len(prefixes)} source area/code rows; activated 103.12.25",
                     "expressDeliveryRules": "Shortcut rules are imported from the user-provided workbook when present; missing rows do not establish non-coverage.",
                     "roads": ("national road directory links road names to county and township/district for recognition; it has no house-number range or postal code" if road_directory is not None else "county-level road candidates only; no town/district in this source"),
                     "villages": "extracted current village/borough code and district code"},
        "crossReferences": {
            "villageDistrictCodesFoundInAdministrativeCodeFile": sum(v["districtCode"] in region_codes for v in villages),
            "villageRecords": len(villages),
            "roadCountiesPresent": sorted(road_counties),
            "roadCountiesMissingFrom22CountyList": sorted(set(COUNTIES) - road_counties),
            "note": "Village district codes match RSCD code strings, but the RSCD names include historical forms and are not asserted as current canonical names. Road source lacks county records for any listed areas shown as missing.",
        },
        "publicationGate": "Three-digit postal codes come only from the supplied 103.12.25 table. Shortcut rules come only from the user-provided workbook; retain original text, match by three-digit code, classify only exact whole-cell statements, and leave missing or nonmatching data undetermined.",
    }
    json_write(out / "coverage-report.json", report)
    if shortcut_file.exists():
        import subprocess
        import sys
        subprocess.run([sys.executable, str(Path(__file__).with_name("import_shortcut_workbook.py")),
                        str(shortcut_file), "--data-dir", str(out)], check=True)
    print(json.dumps({"roads": len(roads), "villages": len(villages), "administrativeCodes": len(regions),
                      "roadVersion": road_meta["versions"], "roadUpdateDate": road_meta["updateDates"],
                      "report": str(out / "coverage-report.json")}, ensure_ascii=False))


if __name__ == "__main__":
    main()
