#!/usr/bin/env python3
"""Import explicit postal shortcut notes from the supplied XLSX workbook.

Uses only Python's standard library. The workbook is a rule source, not a
replacement for the historical three-digit postal code table.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import re
import zipfile
from datetime import date
from pathlib import Path
from xml.etree import ElementTree as ET

NS = {
    "m": "http://schemas.openxmlformats.org/spreadsheetml/2006/main",
    "r": "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
}


def read_xlsx_rows(path: Path) -> tuple[str, list[dict[str, str]]]:
    with zipfile.ZipFile(path) as archive:
        workbook = ET.fromstring(archive.read("xl/workbook.xml"))
        rels_root = ET.fromstring(archive.read("xl/_rels/workbook.xml.rels"))
        rels = {e.attrib["Id"]: e.attrib["Target"] for e in rels_root}
        shared: list[str] = []
        if "xl/sharedStrings.xml" in archive.namelist():
            strings = ET.fromstring(archive.read("xl/sharedStrings.xml"))
            shared = ["".join(t.text or "" for t in si.findall(".//m:t", NS))
                      for si in strings.findall("m:si", NS)]
        sheet = workbook.find("m:sheets/m:sheet", NS)
        if sheet is None:
            raise ValueError("Workbook has no worksheet")
        target = rels[sheet.attrib[f"{{{NS['r']}}}id"]].lstrip("/")
        if not target.startswith("xl/"):
            target = "xl/" + target
        root = ET.fromstring(archive.read(target))
        rows: list[dict[str, str]] = []
        for row in root.findall(".//m:sheetData/m:row", NS):
            values: dict[str, str] = {}
            for cell in row.findall("m:c", NS):
                value = cell.find("m:v", NS)
                text = value.text if value is not None else ""
                if cell.attrib.get("t") == "s" and text:
                    text = shared[int(text)]
                elif cell.attrib.get("t") == "inlineStr":
                    text = "".join(t.text or "" for t in cell.findall(".//m:t", NS))
                col = re.match(r"[A-Z]+", cell.attrib["r"]).group(0)
                values[col] = (text or "").strip()
            rows.append(values)
        return sheet.attrib["name"], rows


def write_json(path: Path, data: object) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("workbook", nargs="?", default="data/raw/國內快捷投遞區域.xlsx", type=Path)
    parser.add_argument("--data-dir", type=Path, default=Path("data/parsed"))
    args = parser.parse_args()
    source = args.workbook
    sheet, rows = read_xlsx_rows(source)
    if not rows or [rows[0].get(c) for c in "ABCDE"] != ["郵遞區號", "縣市", "區域", "縣市區域", "投遞"]:
        raise ValueError("Unexpected workbook headers; no rules were imported")

    index_path = args.data_dir / "search-index.json"
    index = json.loads(index_path.read_text(encoding="utf-8"))
    valid_codes = {row[0] for row in index["postalCodes"]}
    rules = []
    blank_rows = []
    invalid_rows = []
    code_only_matches = 0
    for row_number, row in enumerate(rows[1:], 2):
        if not any(row.values()):
            blank_rows.append(row_number)
            continue
        code, county, area, full_area, raw = (row.get(col, "") for col in "ABCDE")
        if not code or not county or not area or not raw:
            invalid_rows.append({"sourceRow": row_number, "values": row})
            continue
        if not re.fullmatch(r"\d{3}", code):
            invalid_rows.append({"sourceRow": row_number, "reason": "郵遞區號不是三碼", "values": row})
            continue
        matches_postal_table = code in valid_codes
        if matches_postal_table:
            code_only_matches += 1
        # Lienchiang rows 209–211 begin with an explicit 全區開辦 statement,
        # followed by operational notes and cross-code exclusions. Keep that
        # source wording intact while preserving its stated base coverage.
        lienchiang_full_open = (county == "連江縣馬祖" and code in {"209", "210", "211"}
                                and raw.startswith("全區開辦"))
        status = ("review" if not matches_postal_table else
                  "fast" if raw == "全區開辦" or lienchiang_full_open else
                  "no_fast" if raw == "全區未開辦" else "pending")
        rules.append({
            "postalCode": code, "county": county, "areaName": area,
            "areaLabel": full_area, "officialRuleText": raw,
            "status": status, "sourceName": source.name,
            "sourceSheet": sheet, "sourceRow": row_number,
            "sourceDate": date.today().isoformat(),
            "postalTableCodeMatch": matches_postal_table,
        })
    index["expressRules"] = rules
    index["lastDataUpdate"] = date.today().isoformat()
    write_json(index_path, index)
    write_json(args.data_dir / "express-rules.json", {
        "source": source.name,
        "sourceSha256": hashlib.sha256(source.read_bytes()).hexdigest(),
        "sourceSheet": sheet,
        "importedAt": date.today().isoformat(),
        "sourceRowCount": len(rows) - 1,
        "importedRuleCount": len(rules),
        "blankRows": blank_rows,
        "invalidRows": invalid_rows,
        "postalTableCodeMatches": code_only_matches,
        "postalTableDistinctCodes": len(valid_codes),
        "rules": rules,
    })
    report_path = args.data_dir / "coverage-report.json"
    if report_path.exists():
        report = json.loads(report_path.read_text(encoding="utf-8"))
        distinct_codes = {r["postalCode"] for r in rules}
        missing_codes = valid_codes - distinct_codes
        report["generatedAt"] = date.today().isoformat()
        report["shortcutWorkbook"] = {
            "source": source.name,
            "sourceSha256": hashlib.sha256(source.read_bytes()).hexdigest(),
            "sourceSheet": sheet,
            "header": ["郵遞區號", "縣市", "區域", "縣市區域", "投遞"],
            "worksheetRows": len(rows) - 1,
            "nonemptyRuleRows": len(rules),
            "blankRows": blank_rows,
            "invalidRows": len(invalid_rows),
            "distinctPostalCodes": len(distinct_codes),
            "rulesMatchingHistoricalPostalTableByCode": code_only_matches,
            "historicalPostalTableDistinctCodes": len(valid_codes),
            "codesWithoutShortcutRow": len(missing_codes),
            "ruleTextPreservedVerbatim": True,
            "classificationPolicy": "Exact 全區開辦 / 全區未開辦 cells are classified directly. Lienchiang rows 209–211 whose E-column text starts with 全區開辦 retain that base classification while preserving attached operating notes and exclusions verbatim. Other elaborated rules remain pending address-level confirmation; missing rows imply neither status.",
            "importedAt": date.today().isoformat(),
        }
        report.setdefault("coverage", {})["expressDeliveryRules"] = (
            f"User-provided {source.name}: {len(rules)} explicit rules across "
            f"{len(distinct_codes)} three-digit codes; {len(missing_codes)} of the "
            f"{len(valid_codes)} historical postal codes have no row and are left undetermined."
        )
        for key in ("officialExpressSourceLinks", "officialExpressPages", "unparsedOfficialRuleSources"):
            report.pop(key, None)
        write_json(report_path, report)
    print(json.dumps({"sheet": sheet, "sourceRows": len(rows)-1,
                      "importedRules": len(rules), "blankRows": blank_rows,
                      "invalidRows": len(invalid_rows),
                      "postalTableCodeMatches": code_only_matches,
                      "codesWithoutShortcutRule": len(valid_codes - {r['postalCode'] for r in rules})},
                     ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
